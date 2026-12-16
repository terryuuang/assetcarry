import { createHash } from 'node:crypto';
import path from 'node:path';
import { buildFingerprints, UsageError } from './build.mjs';

const javascriptTypes = new Set([
  'application/ecmascript', 'application/javascript', 'application/x-ecmascript',
  'application/x-javascript', 'text/ecmascript', 'text/javascript',
  'text/javascript1.0', 'text/javascript1.1', 'text/javascript1.2',
  'text/javascript1.3', 'text/javascript1.4', 'text/javascript1.5',
  'text/jscript', 'text/livescript', 'text/x-ecmascript', 'text/x-javascript',
]);

function validateBase(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new UsageError('--base-url requires an absolute http:// or https:// URL.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new UsageError('--base-url requires HTTP or HTTPS without credentials, query, or fragment.');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

function responseProblem(response, contentType, relative) {
  if (response.status === 404 || response.status === 410) return 'missing';
  if ([301, 302, 303, 307, 308].includes(response.status)) return 'redirect';
  if (response.status !== 200) return 'http-status';

  const extension = path.extname(relative).toLowerCase();
  if (['.js', '.mjs', '.css'].includes(extension) && /^(text\/html|application\/xhtml\+xml)$/.test(contentType)) {
    return 'html-instead-of-asset';
  }
  if (['.js', '.mjs'].includes(extension) && !javascriptTypes.has(contentType)) return 'wrong-content-type';
  if (extension === '.css' && contentType !== 'text/css') return 'wrong-content-type';
  return null;
}

async function verifyFile(base, file, timeout) {
  const relative = file.path.split('/').map(encodeURIComponent).join('/');
  const url = new URL(relative, base);
  const signal = AbortSignal.timeout(timeout);
  const failure = { path: file.path };

  try {
    const response = await fetch(url, { redirect: 'manual', signal });
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    Object.assign(failure, { httpStatus: response.status, contentType });
    const reason = responseProblem(response, contentType, file.path);
    if (reason) {
      await response.body?.cancel();
      return { ...failure, reason };
    }

    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      // Stop reading as soon as the response cannot match the known local file.
      if (bytes > file.bytes) {
        return { ...failure, reason: 'different-content', expectedBytes: file.bytes, receivedAtLeastBytes: bytes };
      }
      hash.update(chunk);
    }
    const actualSha256 = hash.digest('hex');
    if (actualSha256 !== file.sha256) {
      return { ...failure, reason: 'different-content', expectedSha256: file.sha256, actualSha256 };
    }
    return null;
  } catch (error) {
    return {
      ...failure,
      reason: signal.aborted ? 'timeout' : 'network-error',
      ...(error.cause?.code && { code: error.cause.code }),
    };
  }
}

export async function verifyDeployment({ baseUrl, builds, scopes = ['assets'], timeoutMs = '10000' }) {
  const base = validateBase(baseUrl);
  const timeout = Number(timeoutMs);
  if (!/^\d+$/.test(timeoutMs) || !Number.isInteger(timeout) || timeout === 0 || timeout > 2_147_483_647) {
    throw new UsageError('--timeout-ms requires an integer from 1 to 2147483647.');
  }

  const files = await buildFingerprints(builds, scopes);
  const results = new Array(files.length);
  let next = 0;
  async function worker() {
    while (next < files.length) {
      const index = next++;
      results[index] = await verifyFile(base, files[index], timeout);
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, files.length) }, worker));

  const failures = results.filter(Boolean);
  return {
    schemaVersion: 1,
    command: 'verify',
    status: failures.length ? 'failed' : 'verified',
    baseUrl: base.href,
    checked: files.length,
    passed: files.length - failures.length,
    failures,
  };
}
