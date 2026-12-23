import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/assetcarry.mjs', import.meta.url));

async function fixture(t, builds) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'assetcarry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [build, files] of Object.entries(builds)) {
    await mkdir(path.join(root, build));
    for (const [file, content] of Object.entries(files)) {
      const destination = path.join(root, build, file);
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, content);
    }
  }
  return root;
}

function run(cwd, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

const inputs = ['--previous', 'old', '--next', 'new', '--json'];

test('check lists what old tabs will lose and stage retains it alongside the candidate', async (t) => {
  const root = await fixture(t, {
    old: { 'index.html': 'old', 'assets/lazy-old.js': 'old chunk', 'assets/core.js': 'shared', 'sw.js': 'old SW' },
    new: { 'index.html': 'new', 'assets/lazy-new.js': 'new chunk', 'assets/core.js': 'shared', 'sw.js': 'new SW' },
  });

  const check = run(root, 'check', ...inputs);
  assert.equal(check.status, 1, check.stderr);
  const report = JSON.parse(check.stdout);
  assert.equal(report.status, 'needs-carry');
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.candidateAssetCount, 2);
  assert.equal(report.unchanged, 1);
  assert.equal(report.carryBytes, 9);
  assert.deepEqual(report.carry.map((item) => item.path), ['assets/lazy-old.js']);
  assert.match(report.carry[0].sha256, /^[a-f0-9]{64}$/);

  const stage = run(root, 'stage', ...inputs, '--out', 'release');
  assert.equal(stage.status, 0, stage.stderr);
  assert.equal(JSON.parse(stage.stdout).status, 'staged');
  for (const [file, body] of Object.entries({
    'index.html': 'new',
    'sw.js': 'new SW',
    'assets/lazy-old.js': 'old chunk',
    'assets/lazy-new.js': 'new chunk',
    'assets/core.js': 'shared',
  })) {
    assert.equal(await readFile(path.join(root, 'release', file), 'utf8'), body);
  }
  await assert.rejects(lstat(path.join(root, 'new/assets/lazy-old.js')), { code: 'ENOENT' });

  const verified = run(root, 'check', '--next', 'release', '--previous', 'old', '--json');
  assert.equal(verified.status, 0);
  assert.equal(JSON.parse(verified.stdout).status, 'clean');
});

test('retains a shared old asset once when given multiple prior builds and custom scopes', async (t) => {
  const root = await fixture(t, {
    old: { 'js/a.js': 'a', 'style/a.css': 'aa', 'unselected.js': 'ignore' },
    older: { 'js/a.js': 'a', 'js/b.js': 'b' },
    new: { 'index.html': 'new' },
  });

  const check = run(root, 'check', ...inputs, '--previous', 'older', '--assets', 'style', '--assets', 'js', '--max-bytes', '4');
  assert.equal(check.status, 1, check.stderr);
  const report = JSON.parse(check.stdout);
  assert.equal(report.previousBuilds, 2);
  assert.equal(report.carryBytes, 4);
  assert.deepEqual(report.carry.map((entry) => entry.path), ['js/a.js', 'js/b.js', 'style/a.css']);
});

test('reports byte conflicts in candidate and prior builds without creating output', async (t) => {
  const root = await fixture(t, {
    old: { 'assets/live.js': 'abc', 'assets/legacy.js': 'a' },
    older: { 'assets/legacy.js': 'b' },
    new: { 'assets/live.js': 'xyz' },
  });
  const result = run(root, 'stage', ...inputs, '--previous', 'older', '--out', 'release');
  assert.equal(result.status, 3, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).conflicts, [
    { path: 'assets/legacy.js', reason: 'different-content' },
    { path: 'assets/live.js', reason: 'different-content' },
  ]);
  await assert.rejects(lstat(path.join(root, 'release')), { code: 'ENOENT' });
});

test('blocks file-to-directory and case collisions on all filesystems', async (t) => {
  const root = await fixture(t, {
    old: { 'assets/gallery/picture.png': 'picture', 'assets/Styles/theme.css': 'white' },
    new: { 'assets/gallery': 'plain file', 'assets/styles/page.css': 'blue' },
  });
  const result = run(root, 'check', ...inputs);
  assert.equal(result.status, 3, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).conflicts, [
    { path: 'assets/Styles/theme.css', reason: 'path-collision', against: 'assets/styles' },
    { path: 'assets/gallery/picture.png', reason: 'path-collision', against: 'assets/gallery' },
  ]);
});

test('respects the exact retention budget and blocks an over-budget stage', async (t) => {
  const root = await fixture(t, { old: { 'assets/a.js': 'one' }, new: {} });
  const blocked = run(root, 'stage', ...inputs, '--max-bytes', '2', '--out', 'release');
  assert.equal(blocked.status, 4, blocked.stderr);
  assert.equal(JSON.parse(blocked.stdout).overBudget, true);
  await assert.rejects(lstat(path.join(root, 'release')), { code: 'ENOENT' });

  assert.equal(run(root, 'stage', ...inputs, '--max-bytes', '3', '--out', 'release').status, 0);
});

test('rejects missing or wrong asset scopes and option typos', async (t) => {
  const root = await fixture(t, { old: { 'assets/a.js': 'one' }, new: {} });
  for (const args of [['--assets', 'wrong'], ['--assets', '../assets'], ['--max-bytes', ''], ['--unknown']]) {
    const result = run(root, 'check', ...inputs, ...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^assetcarry:/);
  }
});

test('rejects a single-value option given more than once', async (t) => {
  const root = await fixture(t, { old: { 'assets/a.js': 'one' }, new: { 'assets/b.js': 'two' } });
  for (const args of [
    ['check', '--previous', 'old', '--next', 'new', '--next', 'old'],
    ['stage', '--previous', 'old', '--next', 'new', '--out', 'first', '--out', 'second'],
    ['check', '--previous', 'old', '--next', 'new', '--max-bytes', '10', '--max-bytes', '20'],
    ['check', '--previous', 'old', '--next', 'new', '--preset', 'angular', '--preset', 'angular'],
    ['verify', '--build', 'new', '--base-url', 'http://127.0.0.1:9/', '--base-url', 'http://127.0.0.1:8/'],
  ]) {
    const result = run(root, ...args);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /^assetcarry: --.* may only be given once\./);
  }
  for (const untouched of ['first', 'second']) {
    await assert.rejects(lstat(path.join(root, untouched)), { code: 'ENOENT' });
  }
});

test('rejects output inside a source or on top of an existing directory', async (t) => {
  const root = await fixture(t, {
    old: { 'assets/a.js': 'original' },
    new: {},
    release: { 'keep.txt': 'keep' },
  });
  const source = run(root, 'stage', ...inputs, '--out', 'new/inside');
  assert.equal(source.status, 2);
  assert.match(source.stderr, /outside all input builds/);
  const existing = run(root, 'stage', ...inputs, '--out', 'release');
  assert.equal(existing.status, 2);
  assert.match(existing.stderr, /already exists/);
  const missingParent = run(root, 'stage', ...inputs, '--out', 'no-such-parent/release');
  assert.equal(missingParent.status, 2);
  assert.match(missingParent.stderr, /--out parent directory does not exist: .*no-such-parent/);
  assert.equal(await readFile(path.join(root, 'release/keep.txt'), 'utf8'), 'keep');
});

test('rejects symbolic links in candidate or selected history', { skip: process.platform === 'win32' }, async (t) => {
  const root = await fixture(t, { old: { 'assets/a.js': 'one' }, new: {} });
  await symlink(path.join(root, 'old/assets/a.js'), path.join(root, 'new/link.js'));
  const result = run(root, 'stage', ...inputs, '--out', 'release');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /regular file or directory/);
  await assert.rejects(lstat(path.join(root, 'release')), { code: 'ENOENT' });
});

test('keeps empty and binary files using byte counts rather than character counts', async (t) => {
  const data = Buffer.from([0, 255, 128, 42]);
  const root = await fixture(t, { old: { 'assets/a.bin': data, 'assets/b.bin': '' }, new: {} });
  const staged = run(root, 'stage', ...inputs, '--out', 'release');
  assert.equal(staged.status, 0, staged.stderr);
  assert.equal(JSON.parse(staged.stdout).carryBytes, 4);
  assert.deepEqual(await readFile(path.join(root, 'release/assets/a.bin')), data);
  assert.equal((await readFile(path.join(root, 'release/assets/b.bin'))).length, 0);
});

test('GitHub Action fails without deploy output when retention exceeds its budget', async (t) => {
  const root = await fixture(t, { old: { 'assets/a.js': 'one' }, new: {} });
  const action = fileURLToPath(new URL('../action.mjs', import.meta.url));
  const outputFile = path.join(root, 'github-output.txt');
  await writeFile(outputFile, '');
  const result = spawnSync(process.execPath, [action], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      GITHUB_OUTPUT: outputFile,
      INPUT_PREVIOUS: 'old',
      INPUT_NEXT: 'new',
      INPUT_OUT: 'release',
      INPUT_ASSETS: 'assets',
      'INPUT_MAX-BYTES': '2',
    },
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 1);
  assert.equal(JSON.parse(result.stderr).overBudget, true);
  assert.equal(await readFile(outputFile, 'utf8'), '');
  await assert.rejects(lstat(path.join(root, 'release')), { code: 'ENOENT' });
});

test('Angular preset stages root bundles and hashed media without carrying mutable app files', async (t) => {
  const root = await fixture(t, {
    old: {
      'main-QWJLBG44.js': 'old root',
      'chunk-g4V_W1-m.js': 'old chunk',
      'styles-aB12cd34.css': 'old stylesheet',
      'media/icon-ABCDEFGH.svg': 'old media',
      'media/logo.svg': 'mutable media',
      'ngsw-worker.js': 'old worker',
      'assets/settings.js': 'old config',
      'index.html': 'old HTML',
      'extra/pinned.wasm': 'selected extra',
    },
    new: {
      'main-ABCDEFGH.js': 'new root',
      'ngsw-worker.js': 'new worker',
      'assets/settings.js': 'new config',
      'index.html': 'new HTML',
    },
  });
  const result = run(root, 'stage', ...inputs, '--preset', 'angular', '--assets', 'extra', '--out', 'release');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.preset, 'angular');
  assert.deepEqual(report.carry.map(({ path }) => path), [
    'chunk-g4V_W1-m.js', 'extra/pinned.wasm', 'main-QWJLBG44.js',
    'media/icon-ABCDEFGH.svg', 'styles-aB12cd34.css',
  ]);
  assert.equal(await readFile(path.join(root, 'release/index.html'), 'utf8'), 'new HTML');
  assert.equal(await readFile(path.join(root, 'release/ngsw-worker.js'), 'utf8'), 'new worker');
  assert.equal(await readFile(path.join(root, 'release/assets/settings.js'), 'utf8'), 'new config');
  assert.equal(await readFile(path.join(root, 'release/chunk-g4V_W1-m.js'), 'utf8'), 'old chunk');
  await assert.rejects(lstat(path.join(root, 'release/media/logo.svg')), { code: 'ENOENT' });
});

test('Angular preset blocks a same-name root chunk whose debug ID changes', async (t) => {
  const root = await fixture(t, {
    old: { 'chunk-ABCD1234.js': 'export const value = 1;\n//# debugId=one' },
    new: { 'chunk-ABCD1234.js': 'export const value = 1;\n//# debugId=two' },
  });
  const result = run(root, 'stage', ...inputs, '--preset', 'angular', '--out', 'release');
  assert.equal(result.status, 3, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).conflicts, [
    { path: 'chunk-ABCD1234.js', reason: 'different-content' },
  ]);
  await assert.rejects(lstat(path.join(root, 'release')), { code: 'ENOENT' });
});
