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

async function setup(t, builds, handle, directory = 'assets') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'assetcarry-verify-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [build, files] of Object.entries(builds)) {
    await mkdir(path.join(root, build, directory), { recursive: true });
    for (const [file, content] of Object.entries(files)) {
      await writeFile(path.join(root, build, directory, file), content);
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

test('catches combined asset cache rules, cached HTML, and a missing asset masked by SPA fallback', async (t) => {
  const run = await setup(t, { old: { 'good.js': javascript, 'bad.js': javascript } }, (request, response) => {
    if (request.url === '/preview/') {
      response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'max-age=0, s-maxage=300' }).end('<title>SPA</title>');
    } else if (request.url === '/preview/assets/good.js') {
      response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=31536000, immutable' }).end(javascript);
    } else if (request.url === '/preview/assets/bad.js') {
      response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': ['no-cache', 'public, max-age=31536000, immutable'] }).end(javascript);
    } else {
      response.writeHead(200, { 'content-type': 'text/html' }).end('<title>SPA fallback</title>');
    }
  });

  const result = await run(['--check-cache', '--min-max-age', '31536000', '--expect-404', 'assets/does-not-exist.js']);
  assert.equal(result.status, 5, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.passed, 1);
  assert.deepEqual(report.probes, { checked: 2, passed: 0 });
  assert.deepEqual(report.failures.map(({ path, reason }) => [path, reason]), [
    ['/', 'html-cache-policy'],
    ['assets/bad.js', 'asset-cache-policy'],
    ['assets/does-not-exist.js', 'html-instead-of-404'],
  ]);
  assert.match(report.failures[1].cacheControl, /no-cache/);
  assert.equal(report.failures[1].minMaxAge, 31536000);
});

test('accepts flag directives repeated across header lines but keeps repeated max-age strict', async (t) => {
  const run = await setup(t, { old: { 'good.js': javascript, 'repeated-age.js': javascript } }, (request, response) => {
    if (request.url === '/preview/') {
      response.writeHead(200, { 'content-type': 'text/html', 'cache-control': ['no-store', 'no-store'] }).end('<title>SPA</title>');
    } else if (request.url === '/preview/assets/good.js') {
      response.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': ['public, max-age=31536000', 'immutable, immutable'] }).end(javascript);
    } else if (request.url === '/preview/assets/repeated-age.js') {
      response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': ['public, immutable, max-age=31536000', 'max-age=60'] }).end(javascript);
    } else {
      response.writeHead(404).end();
    }
  });
  const result = await run(['--check-cache', '--min-max-age', '31536000']);
  assert.equal(result.status, 5, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.passed, 1);
  assert.deepEqual(report.probes, { checked: 1, passed: 1 });
  assert.deepEqual(report.failures.map(({ path, reason }) => [path, reason]), [
    ['assets/repeated-age.js', 'asset-cache-policy'],
  ]);
});

test('accepts revalidated HTML, immutable assets and separate 404s under a URL prefix', async (t) => {
  const run = await setup(t, { old: { 'good.js': javascript } }, (request, response) => {
    if (request.url === '/preview/') {
      response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-cache' }).end('<title>SPA</title>');
    } else if (request.url === '/preview/assets/good.js') {
      response.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'PUBLIC, MAX-AGE="31536000", IMMUTABLE' }).end(javascript);
    } else {
      response.writeHead(404, { 'content-type': 'text/html' }).end('<title>Not Found</title>');
    }
  });

  const result = await run(['--check-cache', '--min-max-age', '31536000',
    '--expect-404', 'assets/missing.js', '--expect-404', 'assets/missing.css']);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.passed, 1);
  assert.deepEqual(report.probes, { checked: 3, passed: 3 });

  const stricter = await run(['--check-cache', '--min-max-age', '31536001']);
  assert.equal(stricter.status, 5);
  assert.equal(JSON.parse(stricter.stdout).failures[0].reason, 'asset-cache-policy');
});

test('rejects existing files, paths outside the asset scope, and invalid caching arguments', async (t) => {
  let hits = 0;
  const run = await setup(t, { old: { 'existing.js': javascript } }, (_request, response) => {
    hits++;
    response.writeHead(500).end();
  });
  for (const args of [
    ['--expect-404', 'assets/existing.js'], ['--expect-404', 'assets/../index.html'],
    ['--expect-404', 'index.html'], ['--min-max-age', '42'], ['--check-cache', '--min-max-age', '0'],
  ]) {
    const result = await run(args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /requires/);
  }
  assert.equal(hits, 0);
});

test('maps 410 and server errors to documented reasons and rejects invalid timeouts', async (t) => {
  const run = await setup(t, { old: { 'gone.js': javascript, 'err.js': javascript } }, (request, response) => {
    if (request.url.endsWith('/gone.js')) response.writeHead(410).end();
    else response.writeHead(500).end('busy');
  });
  const result = await run();
  assert.equal(result.status, 5, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).failures.map(({ path, reason, httpStatus }) => [path, reason, httpStatus]), [
    ['assets/err.js', 'http-status', 500],
    ['assets/gone.js', 'missing', 410],
  ]);
  for (const value of ['0', '1.5', 'abc', '2147483648']) {
    const invalid = await run(['--timeout-ms', value]);
    assert.equal(invalid.status, 2);
    assert.match(invalid.stderr, /--timeout-ms requires an integer from 1 to 2147483647/);
  }
});

test('reports a network failure when the connection dies mid-body', async (t) => {
  const run = await setup(t, { old: { 'half.js': javascript } }, (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/javascript' });
    response.write(javascript.slice(0, 8));
    setTimeout(() => response.destroy(), 50);
  });
  const result = await run();
  assert.equal(result.status, 5, result.stderr);
  const failure = JSON.parse(result.stdout).failures[0];
  assert.equal(failure.reason, 'network-error');
  assert.equal(failure.httpStatus, 200);
});

test('stops reading early and reports byte bounds when the response is already larger', async (t) => {
  const run = await setup(t, { old: { 'large.js': javascript } }, (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/javascript' }).end(javascript + 'x'.repeat(4096));
  });
  const result = await run();
  assert.equal(result.status, 5, result.stderr);
  const [failure] = JSON.parse(result.stdout).failures;
  assert.equal(failure.reason, 'different-content');
  assert.equal(failure.expectedBytes, Buffer.byteLength(javascript));
  assert.ok(failure.receivedAtLeastBytes > Buffer.byteLength(javascript), JSON.stringify(failure));
  assert.equal(failure.actualSha256, undefined);
});

test('asset cache policy contract accepts documented immutability and rejects weaker or malformed headers', async (t) => {
  const policies = {
    'canonical.js': 'public, max-age=31536000, immutable',
    'quoted.js': 'MAX-AGE="3600",IMMUTABLE',
    'spaces.js': 'max-age=31536000  ,  immutable',
    'zeros.js': 'max-age=003600, immutable',
    'quoted-comma.js': 'public, max-age=31536000, immutable, foo="a,b,c"',
    'below-min.js': 'public, max-age=60, immutable',
    'no-immutable.js': 'public, max-age=31536000',
    'no-store.js': 'no-store, public, max-age=31536000, immutable',
    'no-cache.js': 'PUBLIC, MAX-AGE=31536000, IMMUTABLE, NO-CACHE',
    'semicolon.js': 'public, max-age=31536000, immutable;x',
  };
  const accepted = ['canonical.js', 'quoted.js', 'spaces.js', 'zeros.js', 'quoted-comma.js'];
  const run = await setup(t, { old: Object.fromEntries(Object.keys(policies).map((f) => [f, javascript])) }, (request, response) => {
    const name = request.url.split('/').pop();
    if (!(name in policies)) {
      response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-cache' }).end('<title>index</title>');
      return;
    }
    response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': policies[name] }).end(javascript);
  });
  const result = await run(['--check-cache', '--min-max-age', '3600']);
  assert.equal(result.status, 5, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.failures.map(({ path, reason }) => [path, reason]),
    Object.keys(policies).filter((f) => !accepted.includes(f)).sort().map((f) => [`assets/${f}`, 'asset-cache-policy']));
  assert.deepEqual(report.probes, { checked: 1, passed: 1 });
});

test('html cache probe accepts revalidation-only policies and rejects any policy that can serve stale HTML', async (t) => {
  const pages = {
    'no-cache': 'no-cache',
    'no-store': 'no-store',
    'zero-private': 'private, max-age=0',
    'zero-shared': 'max-age=0, s-maxage=0',
    'swr': 'max-age=0, stale-while-revalidate=60',
    'sie': 'max-age=0, stale-if-error=60',
    'shared-1': 'max-age=0, s-maxage=1',
    'immutable-zero': 'immutable, max-age=0',
    'sixty': 'max-age=60',
    'absent': null,
  };
  const acceptedPages = new Set(['no-cache', 'no-store', 'zero-private', 'zero-shared']);
  const root = await mkdtemp(path.join(os.tmpdir(), 'assetcarry-html-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'old', 'assets'), { recursive: true });
  await writeFile(path.join(root, 'old', 'assets', 'ok.js'), javascript);
  const server = createServer((request, response) => {
    if (request.url.endsWith('.js')) {
      response.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=31536000, immutable' }).end(javascript);
      return;
    }
    const tag = request.url.replace(/^\/preview\/|\/$/g, '');
    response.writeHead(200, { 'content-type': 'text/html', ...(pages[tag] ? { 'cache-control': pages[tag] } : {}) }).end('<title>index</title>');
  });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await once(server, 'listening');
  for (const [tag, header] of Object.entries(pages)) {
    const base = `http://127.0.0.1:${server.address().port}/preview/${tag}`;
    const result = await new Promise((resolve, reject) => {
      execFile(process.execPath, [cli, 'verify', '--build', 'old', '--json', '--base-url', base, '--check-cache', '--min-max-age', '3600'],
        { cwd: root }, (error, stdout, stderr) => {
          if (error && typeof error.code !== 'number') reject(error);
          else resolve({ status: error?.code ?? 0, stdout, stderr });
        });
    });
    if (acceptedPages.has(tag)) {
      assert.equal(result.status, 0, `${tag}: ${result.stderr}`);
      assert.deepEqual(JSON.parse(result.stdout).probes, { checked: 1, passed: 1 }, tag);
    } else {
      assert.equal(result.status, 5, `${tag}: ${result.stderr}`);
      assert.deepEqual(JSON.parse(result.stdout).failures.map(({ path, reason }) => [path, reason]),
        [['/', 'html-cache-policy']], `${tag}: header ${JSON.stringify(header)} must be rejected`);
    }
  }
});

test('Angular verification checks root bundles and rejects an HTML fallback for a missing root chunk', async (t) => {
  const run = await setup(t, { old: { 'main-ABCDEFGH.js': javascript, 'ngsw-worker.js': 'excluded' } }, (request, response) => {
    if (request.url === '/preview/main-ABCDEFGH.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' }).end(javascript);
    } else {
      response.writeHead(200, { 'content-type': 'text/html' }).end('<title>SPA shell</title>');
    }
  }, '');

  const result = await run(['--preset', 'angular', '--expect-404', 'chunk-00000000.js']);
  assert.equal(result.status, 5, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.preset, 'angular');
  assert.equal(report.passed, 1);
  assert.deepEqual(report.failures, [{
    path: 'chunk-00000000.js', httpStatus: 200, contentType: 'text/html', reason: 'html-instead-of-404',
  }]);
});
