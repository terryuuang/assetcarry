import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const cli = fileURLToPath(new URL('../bin/assetcarry.mjs', import.meta.url));
const previous = fileURLToPath(new URL('./previous/', import.meta.url));
const next = fileURLToPath(new URL('./next/', import.meta.url));
const temporary = await mkdtemp(path.join(os.tmpdir(), 'assetcarry-demo-'));
const release = path.join(temporary, 'release');

let active = previous;
let spaFallback = false;
const routes = new Set(['/', '/assets/gallery-8a17c2.js', '/assets/gallery-c863a4.js']);
const server = createServer(async (request, response) => {
  if (!routes.has(request.url)) {
    response.writeHead(404).end();
    return;
  }
  try {
    const file = request.url === '/' ? 'index.html' : request.url.slice(1);
    const content = await readFile(path.join(active, file));
    const type = file.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8';
    response.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(content);
  } catch (error) {
    if (error.code === 'ENOENT' && spaFallback) {
      response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>SPA fallback</title>');
      return;
    }
    response.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
  }
});

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}`;
  const buildOne = await (await fetch(url)).text();
  assert.match(buildOne, /Build 1/);
  const originalChunk = new URL('./assets/gallery-8a17c2.js', url);
  assert.match(buildOne, /gallery-8a17c2\.js/);
  console.log('1. A tab loads Build 1 and has yet to request its gallery chunk.');

  active = next;
  const broken = await fetch(originalChunk);
  assert.equal(broken.status, 404);
  console.log('2. Deploy Build 2 alone    → old chunk returns HTTP 404.');

  spaFallback = true;
  const masked = await fetch(originalChunk);
  assert.equal(masked.status, 200);
  assert.equal(masked.headers.get('content-type'), 'text/html');
  await masked.text();
  const run = promisify(execFile);
  await assert.rejects(run(process.execPath, [cli, 'verify', '--build', previous, '--base-url', url, '--json']), (error) => {
    assert.equal(error.code, 5, error.stderr);
    const { failures } = JSON.parse(error.stdout);
    assert.equal(failures[0].reason, 'html-instead-of-asset');
    return true;
  });
  console.log('3. With SPA fallback     → HTTP 200 hides the failure. AssetCarry flags the HTML.');

  execFileSync(process.execPath, [cli, 'stage', '--previous', previous, '--next', next, '--out', release]);
  active = release;
  const [oldTab, freshTab, newChunk] = await Promise.all([
    fetch(originalChunk),
    fetch(url),
    fetch(new URL('./assets/gallery-c863a4.js', url)),
  ]);
  assert.equal(oldTab.status, 200);
  assert.match(await oldTab.text(), /Gallery loaded from build 1/);
  assert.match(await freshTab.text(), /Build 2/);
  assert.equal(newChunk.status, 200);
  assert.match(await newChunk.text(), /Gallery loaded from build 2/);
  const verified = await run(process.execPath, [
    cli, 'verify', '--build', previous, '--build', next, '--base-url', url, '--json',
  ]);
  assert.equal(JSON.parse(verified.stdout).passed, 2);
  console.log('4. Deploy staged Build 2  → both generations pass verification.');
} finally {
  server.close();
  await rm(temporary, { recursive: true, force: true });
}
