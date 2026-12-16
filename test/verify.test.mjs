import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const cli = fileURLToPath(new URL('../bin/assetcarry.mjs', import.meta.url));
const javascript = 'export const report = "here";\n';

async function setup(t, builds, handle) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'assetcarry-verify-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [build, files] of Object.entries(builds)) {
    await mkdir(path.join(root, build, 'assets'), { recursive: true });
    for (const [file, content] of Object.entries(files)) {
      await writeFile(path.join(root, build, 'assets', file), content);
    }
  }

  const server = createServer(handle);
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await once(server, 'listening');

  const base = `http://127.0.0.1:${server.address().port}/preview`;
  return (args = []) => new Promise((resolve, reject) => {
    execFile(process.execPath, [cli, 'verify', '--build', 'old', '--json', '--base-url', base, ...args], { cwd: root }, (error, stdout, stderr) => {
      if (error && typeof error.code !== 'number') {
        reject(error);
      } else {
        resolve({ status: error?.code ?? 0, stdout, stderr, base });
      }
    });
  });
}

test('fails a real HTTP 200 SPA fallback, a 404, wrong MIME, redirect and same-length wrong bytes', async (t) => {
  const files = Object.fromEntries([
    'fallback.js', 'missing.js', 'wrong.js', 'redirect.js', 'changed.js', 'good.js',
  ].map((file) => [file, javascript]));
  const run = await setup(t, { old: files }, (request, response) => {
    switch (request.url) {
      case '/preview/assets/fallback.js':
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>SPA</title>');
        break;
      case '/preview/assets/missing.js':
        response.writeHead(404).end();
        break;
      case '/preview/assets/wrong.js':
        response.writeHead(200, { 'content-type': 'text/plain' }).end(javascript);
        break;
      case '/preview/assets/redirect.js':
        response.writeHead(302, { location: '/preview/assets/good.js' }).end();
        break;
      case '/preview/assets/changed.js':
        response.writeHead(200, { 'content-type': 'text/javascript' }).end(javascript.replace('here', 'gone'));
        break;
      case '/preview/assets/good.js':
        response.writeHead(200, { 'content-type': 'text/javascript' }).end(javascript);
        break;
      default:
        response.writeHead(500).end();
    }
  });
  const result = await run();
  assert.equal(result.status, 5, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'failed');
  assert.equal(report.baseUrl, result.base + '/');
  assert.equal(report.checked, 6);
  assert.equal(report.passed, 1);
  assert.deepEqual(report.failures.map(({ path, reason, httpStatus }) => [path, reason, httpStatus]), [
    ['assets/changed.js', 'different-content', 200],
    ['assets/fallback.js', 'html-instead-of-asset', 200],
    ['assets/missing.js', 'missing', 404],
    ['assets/redirect.js', 'redirect', 302],
    ['assets/wrong.js', 'wrong-content-type', 200],
  ]);
  assert.notEqual(report.failures[0].expectedSha256, report.failures[0].actualSha256);
});

test('checks both builds, deduplicates shared paths, and decodes gzip under a URL prefix', async (t) => {
  const requests = [];
  const css = 'body { color: green; }\n';
  const run = await setup(t, {
    old: { 'a b #.js': javascript, 'shared.css': css },
    new: { 'new.mjs': javascript, 'shared.css': css },
  }, (request, response) => {
    requests.push(request.url);
    if (request.url.endsWith('/shared.css')) {
      response.writeHead(200, { 'content-type': 'text/css; charset=utf-8' }).end(css);
    } else {
      response.writeHead(200, { 'content-type': 'application/javascript', 'content-encoding': 'gzip' }).end(gzipSync(javascript));
    }
  });
  const result = await run(['--build', 'new']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'verified');
  assert.equal(report.passed, 3);
  assert.deepEqual(requests.sort(), [
    '/preview/assets/a%20b%20%23.js', '/preview/assets/new.mjs', '/preview/assets/shared.css',
  ]);
});

test('returns a timeout result when a host never finishes sending a file', async (t) => {
  const run = await setup(t, { old: { 'stall.js': javascript } }, (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/javascript' });
    response.write('export ');
  });
  const result = await run(['--timeout-ms', '200']);
  assert.equal(result.status, 5, result.stderr);
  assert.equal(JSON.parse(result.stdout).failures[0].reason, 'timeout');
});

test('rejects disagreeing expected builds before requesting the site', async (t) => {
  let hits = 0;
  const run = await setup(t, {
    old: { 'same.js': 'one' },
    new: { 'same.js': 'two' },
  }, (_request, response) => {
    hits++;
    response.writeHead(500).end();
  });
  const result = await run(['--build', 'new']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Builds disagree/);
  assert.equal(hits, 0);
});
