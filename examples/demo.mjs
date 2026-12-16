import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/assetcarry.mjs', import.meta.url));
const previous = fileURLToPath(new URL('./previous/', import.meta.url));
const next = fileURLToPath(new URL('./next/', import.meta.url));
const temporary = await mkdtemp(path.join(os.tmpdir(), 'assetcarry-demo-'));
const release = path.join(temporary, 'release');

let active = previous;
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
  console.log('3. Deploy staged Build 2   → old chunk returns HTTP 200.');
  console.log('4. A new tab gets Build 2  → new chunk also returns HTTP 200.');
} finally {
  server.close();
  await rm(temporary, { recursive: true, force: true });
}
