import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';

export class UsageError extends Error {}

function portableKey(relative) {
  return relative.normalize('NFC').toLowerCase();
}

export function assetSelection({ assets, preset }) {
  if (preset !== undefined && preset !== 'angular') {
    throw new UsageError(`Unknown --preset ${JSON.stringify(preset)}. Available preset: angular.`);
  }
  const scopes = [...new Set(assets ?? (preset ? [] : ['assets']))].sort();
  for (const scope of scopes) {
    if (!scope.split('/').every((part) =>
      /^[a-zA-Z0-9._-]+$/.test(part) && part !== '.' && part !== '..'
    )) {
      throw new UsageError(`Invalid --assets directory: ${JSON.stringify(scope)}`);
    }
  }

  function matches(relative) {
    if (scopes.some((scope) => relative.startsWith(scope + '/'))) return true;
    if (preset !== 'angular') return false;

    // Angular's application builder emits bundles at the browser output root.
    // Its default CSS media directory uses the same eight-character hash suffix.
    return /^[^/]+-[a-zA-Z0-9_-]{8}\.(?:js|mjs|css)$/.test(relative)
      || /^media\/[^/]+-[a-zA-Z0-9_-]{8}\.[a-zA-Z0-9]+$/.test(relative);
  }

  return { scopes, preset, matches };
}

export async function planRelease({ next, previous, assets, preset, maxBytes }) {
  if (!next || !previous?.length || previous.includes('')) {
    throw new UsageError('A candidate and at least one previous build are required.');
  }

  const selection = assetSelection({ assets, preset });
  const budget = maxBytes === undefined ? null : Number(maxBytes);
  if (budget !== null && (!/^\d+$/.test(maxBytes) || !Number.isSafeInteger(budget))) {
    throw new UsageError('The retention budget requires a non-negative safe integer.');
  }

  const candidate = await inventory(next, selection);
  const history = [];
  for (const directory of previous) history.push(await inventory(directory, selection));
  const plan = await compare(candidate, history, selection, budget);
  return { ...plan, roots: [candidate, ...history].map(({ absolute }) => absolute) };
}

async function inventory(root, selection) {
  const absolute = await realpath(root);
  if (!(await lstat(absolute)).isDirectory()) {
    throw new UsageError(`Build must be a directory: ${JSON.stringify(root)}`);
  }

  const entries = new Map();
  async function visit(directory) {
    const children = await readdir(path.join(absolute, directory), { withFileTypes: true });
    for (const child of children) {
      const relative = directory ? `${directory}/${child.name}` : child.name;
      if (child.name.includes('\\')) {
        throw new UsageError(`Backslash in build path: ${JSON.stringify(relative)}`);
      }
      if (!child.isDirectory() && !child.isFile()) {
        throw new UsageError(`Expected a regular file or directory in ${JSON.stringify(root)}: ${JSON.stringify(relative)}`);
      }
      const key = portableKey(relative);
      if (entries.has(key)) {
        throw new UsageError(`Case or Unicode collision in ${JSON.stringify(root)}: ${JSON.stringify(entries.get(key).relative)} and ${JSON.stringify(relative)}`);
      }
      const source = path.join(absolute, relative);
      entries.set(key, { relative, source, directory: child.isDirectory() });
      if (child.isDirectory()) await visit(relative);
    }
  }

  await visit('');
  const assets = [...entries.values()]
    .filter((entry) => !entry.directory && selection.matches(entry.relative))
    .sort((a, b) => (a.relative > b.relative) - (a.relative < b.relative));
  return { absolute, entries, assets };
}

async function fingerprint(file) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  return { bytes, sha256: hash.digest('hex') };
}

export async function buildFingerprints(builds, selection) {
  const files = new Map();
  for (const directory of builds) {
    const build = await inventory(directory, selection);
    if (!build.assets.length) {
      throw new UsageError(`No files match the selected assets in build ${JSON.stringify(directory)}`);
    }
    for (const file of build.assets) {
      const digest = await fingerprint(file.source);
      const existing = files.get(file.relative);
      if (existing && existing.sha256 !== digest.sha256) {
        throw new UsageError(`Builds disagree on the contents of ${JSON.stringify(file.relative)}`);
      }
      files.set(file.relative, { path: file.relative, ...digest });
    }
  }
  return [...files.keys()].sort().map((key) => files.get(key));
}

function ancestry(entry, sourceEntries) {
  const parts = entry.relative.split('/');
  return parts.map((_, index) => {
    const key = portableKey(parts.slice(0, index + 1).join('/'));
    return [key, sourceEntries.get(key)];
  });
}

async function compare(next, previous, selection, maxBytes) {
  const destination = new Map(next.entries);
  const carried = new Map();
  const unchanged = new Set();
  const conflicts = new Map();
  const hashes = new Map();
  const digest = (file) => {
    if (!hashes.has(file)) hashes.set(file, fingerprint(file));
    return hashes.get(file);
  };

  for (const build of previous) {
    if (!build.assets.length) {
      throw new UsageError(`No files match the selected assets in previous build ${JSON.stringify(build.absolute)}`);
    }
    for (const entry of build.assets) {
      const parents = ancestry(entry, build.entries);
      const incompatible = parents.find(([key, incoming]) => {
        const existing = destination.get(key);
        return existing && (existing.relative !== incoming.relative || existing.directory !== incoming.directory);
      });
      if (incompatible) {
        const [key] = incompatible;
        conflicts.set(entry.relative, { path: entry.relative, reason: 'path-collision', against: destination.get(key).relative });
        continue;
      }

      const key = portableKey(entry.relative);
      const existing = destination.get(key);
      const original = await digest(entry.source);
      if (existing) {
        if ((await digest(existing.source)).sha256 !== original.sha256) {
          conflicts.set(entry.relative, { path: entry.relative, reason: 'different-content' });
        } else if (!carried.has(entry.relative)) {
          unchanged.add(entry.relative);
        }
        continue;
      }

      carried.set(entry.relative, { path: entry.relative, ...original });
      for (const [parentKey, item] of parents) {
        if (!destination.has(parentKey)) destination.set(parentKey, item);
      }
    }
  }

  const sortByPath = (a, b) => (a.path > b.path) - (a.path < b.path);
  const carry = [...carried.values()].sort(sortByPath);
  const carryBytes = carry.reduce((total, file) => total + file.bytes, 0);
  const report = {
    schemaVersion: 1,
    status: 'clean',
    assets: selection.scopes,
    ...(selection.preset && { preset: selection.preset }),
    previousBuilds: previous.length,
    candidateAssetCount: next.assets.length,
    unchanged: unchanged.size,
    carry,
    carryBytes,
    conflicts: [...conflicts.values()].sort(sortByPath),
    maxBytes,
    overBudget: maxBytes !== null && carryBytes > maxBytes,
  };
  if (report.conflicts.length || report.overBudget) report.status = 'blocked';
  else if (carry.length) report.status = 'needs-carry';

  return { report, files: [...destination.values()].filter((entry) => !entry.directory) };
}

function within(candidate, root) {
  const relative = path.relative(root, candidate);
  return !relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

export async function stage({ report, files, roots }, output) {
  const requested = path.resolve(output);
  const parent = path.dirname(requested);
  let resolvedParent;
  try {
    resolvedParent = await realpath(parent);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new UsageError(`--out parent directory does not exist: ${JSON.stringify(parent)}. Choose a directory below an existing one.`);
    }
    throw error;
  }
  const target = path.join(resolvedParent, path.basename(requested));
  if (roots.some((root) => within(target, root))) {
    throw new UsageError('--out must be outside all input builds');
  }

  try {
    await mkdir(target);
  } catch (error) {
    if (error.code === 'EEXIST') throw new UsageError('--out already exists. Choose a fresh directory.');
    throw error;
  }

  try {
    const checksums = new Map(report.carry.map((entry) => [entry.path, entry.sha256]));
    for (const file of files) {
      const destination = path.join(target, file.relative);
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(file.source, destination, constants.COPYFILE_EXCL);
      const expected = checksums.get(file.relative);
      if (expected && (await fingerprint(destination)).sha256 !== expected) {
        throw new Error(`Input changed during staging: ${JSON.stringify(file.relative)}`);
      }
    }
  } catch (error) {
    await rm(target, { recursive: true, force: true });
    throw error;
  }

  return target;
}
