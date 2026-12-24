// Seeded property tests for the staging invariants that the product promise rests on:
// staging a release never loses bytes, never rewrites candidate files, never carries a
// path the candidate already owns, and leaves a release that re-checks clean.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/assetcarry.mjs', import.meta.url));

function randomSource(seed) {
  let a = seed >>> 0;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function populate(root, files) {
  for (const [relative, body] of Object.entries(files)) {
    const destination = path.join(root, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, body);
  }
}

async function snapshot(root, directory = '') {
  const files = {};
  for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
    const relative = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(files, await snapshot(root, relative));
    else files[relative] = await readFile(path.join(root, relative));
  }
  return files;
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex');
const run = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });

test('staged releases keep candidate bytes, carry proven bytes, and re-check clean', async (t) => {
  const names = ['assets/a.js', 'assets/b.js', 'assets/deep/c.js', 'assets/Styles.css', 'js/app.js', 'index.html', 'assets/logo.png'];
  const bodies = ['one', 'two', 'three', 'four', ''];
  let planned = 0;
  let staged = 0;
  let blocked = 0;
  for (let seed = 1; seed <= 25; seed++) {
    const rand = randomSource(seed);
    const pick = (items) => items[Math.floor(rand() * items.length)];
    const root = await mkdtemp(path.join(os.tmpdir(), 'assetcarry-property-'));
    t.after(() => rm(root, { recursive: true, force: true }));

    // Immutable names keep one stable body so cross-build agreement is the norm and
    // drift or file/directory flips appear only as deliberate baits.
    const stable = Object.fromEntries(names.map((name) => [name, pick(bodies)]));
    const shared = names.filter(() => rand() < 0.7);
    const member = { old: [], older: [], new: [] };
    for (const name of shared) {
      const origin = rand() < 0.9 ? 'new' : pick(['old', 'older']);
      member[origin].push(name);
      if (origin !== 'new') member.old.push(name);
    }
    for (const name of names.filter((item) => !shared.includes(item))) member[pick(['old', 'older'])].push(name);
    for (const build of ['old', 'older', 'new']) {
      const files = {};
      for (const name of member[build]) files[name] = stable[name];
      if (build === 'new' && rand() < 0.2 && member.new.length) files[pick(member.new)] = 'drift';
      if (build !== 'new' && rand() < 0.2) files[pick(names)] = 'olddrift';
      if (build === 'new' && rand() < 0.15) { delete files['assets/deep/c.js']; files['assets/deep'] = 'flipnew'; }
      if (build === 'old' && rand() < 0.15) { delete files['assets/deep/c.js']; files['assets/deep'] = 'flip'; }
      await populate(path.join(root, build), files);
    }
    const previous = rand() < 0.5 ? ['--previous', 'old'] : ['--previous', 'old', '--previous', 'older'];
    const assets = rand() < 0.5 ? [] : ['--assets', 'assets', '--assets', 'js'];
    const budget = rand() < 0.4 ? ['--max-bytes', String(Math.floor(rand() * 20))] : [];

    const check = run(root, 'check', ...previous, ...assets, ...budget, '--next', 'new', '--json');
    if (check.status === 2) continue; // builds with no selected assets or flip-induced usage errors
    assert.ok([0, 1, 3, 4].includes(check.status), `seed ${seed}: unexpected check status ${check.status}`);
    planned++;
    const plan = JSON.parse(check.stdout);
    assert.equal(plan.carryBytes, plan.carry.reduce((total, file) => total + file.bytes, 0), `seed ${seed}: carryBytes`);
    const candidate = await snapshot(path.join(root, 'new'));
    for (const file of plan.carry) assert.ok(!(file.path in candidate), `seed ${seed}: carry overlaps candidate ${file.path}`);

    const stage = run(root, 'stage', ...previous, ...assets, ...budget, '--next', 'new', '--out', 'release', '--json');
    if (stage.status === 3 || stage.status === 4) {
      blocked++;
      await assert.rejects(lstat(path.join(root, 'release')), { code: 'ENOENT' }, `seed ${seed}: blocked stage must not create release`);
      continue;
    }
    assert.equal(stage.status, 0, `seed ${seed}: ${stage.stderr}`);
    staged++;
    const report = JSON.parse(stage.stdout);
    const release = await snapshot(path.join(root, 'release'));
    for (const [file, body] of Object.entries(candidate)) {
      assert.deepEqual(release[file], body, `seed ${seed}: candidate file ${file} altered in release`);
    }
    const sources = previous.includes('older')
      ? [await snapshot(path.join(root, 'old')), await snapshot(path.join(root, 'older'))]
      : [await snapshot(path.join(root, 'old'))];
    for (const file of report.carry) {
      assert.ok(file.path in release, `seed ${seed}: carried ${file.path} missing from release`);
      assert.equal(sha256(release[file.path]), file.sha256, `seed ${seed}: carried ${file.path} bytes differ from report`);
      assert.ok(sources.some((source) => file.path in source && sha256(source[file.path]) === file.sha256),
        `seed ${seed}: carried ${file.path} matches no previous build`);
    }
    const recheck = run(root, 'check', ...previous, ...assets, '--next', 'release', '--json');
    assert.equal(recheck.status, 0, `seed ${seed}: release re-check: ${recheck.stdout}${recheck.stderr}`);
    assert.equal(JSON.parse(recheck.stdout).status, 'clean', `seed ${seed}: release must re-check clean`);
  }
  assert.ok(planned >= 10 && staged >= 5 && blocked >= 3,
    `corpus must exercise both outcomes (planned ${planned}, staged ${staged}, blocked ${blocked})`);
});
