import { createHash } from 'node:crypto';
import path from 'node:path';
import { assetSelection, buildFingerprints, UsageError } from './build.mjs';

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

async function request(base, relative, timeout, inspect) {
  const encoded = relative.split('/').map(encodeURIComponent).join('/');
  const url = new URL(encoded, base);
  const signal = AbortSignal.timeout(timeout);
  const details = { path: relative || '/' };
  let response;

  try {
    response = await fetch(url, { redirect: 'manual', signal });
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    Object.assign(details, { httpStatus: response.status, contentType });
    return await inspect(response, details);
  } catch (error) {
    return {
      ...details,
      reason: signal.aborted ? 'timeout' : 'network-error',
      ...(error.cause?.code && { code: error.cause.code }),
    };
  } finally {
    if (response && !response.bodyUsed) await response.body?.cancel().catch(() => {});
  }
}

function cacheDirectives(header) {
  const directives = new Map();
  for (const match of header.matchAll(/(?:^|,)\s*([\w-]+)\s*(?:=\s*("(?:[^"\\]|\\.)*"|[^,\s]+))?\s*(?=,|$)/g)) {
    const name = match[1].toLowerCase();
    const value = match[2]?.replace(/^"|"$/g, '') ?? '';
    directives.set(name, directives.has(name) ? null : value);
  }
  return directives;
}

function checkCacheControl(response, details, kind, minMaxAge = 1) {
  const cacheControl = response.headers.get('cache-control') ?? '';
  const directives = cacheDirectives(cacheControl);
  const maxAge = directives.get('max-age');
  const sharedAge = directives.get('s-maxage');
  // Flag-style directives are judged by presence, so a proxy that repeats a
  // directive across header lines still asserts it. Value directives such as
  // max-age stay strict: repeated values parse to null and fail below.
  const immutable = directives.has('immutable');
  const noStore = directives.has('no-store');
  const noCache = directives.has('no-cache');

  if (kind === 'asset') {
    if (immutable && /^\d+$/.test(maxAge) && Number(maxAge) >= minMaxAge
      && !noStore && !noCache) return null;
  } else if (!immutable && (noStore || noCache
    || (/^0+$/.test(maxAge) && (sharedAge === undefined || /^0+$/.test(sharedAge))
      && !directives.has('stale-while-revalidate') && !directives.has('stale-if-error')))) {
    return null;
  }

  return {
    ...details,
    reason: kind === 'asset' ? 'asset-cache-policy' : 'html-cache-policy',
    cacheControl,
    ...(kind === 'asset' && { minMaxAge }),
  };
}

function verifyFile(base, file, timeout, minMaxAge) {
  return request(base, file.path, timeout, async (response, details) => {
    const reason = responseProblem(response, details.contentType, file.path);
    if (reason) return { ...details, reason };
    if (minMaxAge !== null) {
      const invalid = checkCacheControl(response, details, 'asset', minMaxAge);
      if (invalid) return invalid;
    }

    const hash = createHash('sha256');
    let bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.length;
      // Stop reading as soon as the response cannot match the known local file.
      if (bytes > file.bytes) {
        return { ...details, reason: 'different-content', expectedBytes: file.bytes, receivedAtLeastBytes: bytes };
      }
      hash.update(chunk);
    }
    const actualSha256 = hash.digest('hex');
    if (actualSha256 !== file.sha256) {
      return { ...details, reason: 'different-content', expectedSha256: file.sha256, actualSha256 };
    }
    return null;
  });
}

function verify404(base, relative, timeout) {
  return request(base, relative, timeout, (response, details) => {
    if (response.status === 404) return null;
    const reason = response.status === 200 && /^(text\/html|application\/xhtml\+xml)$/.test(details.contentType)
      ? 'html-instead-of-404' : 'expected-404';
    return { ...details, reason };
  });
}

function verifyHtmlCache(base, timeout) {
  return request(base, '', timeout, (response, details) => {
    if (response.status !== 200) return { ...details, reason: 'http-status' };
    if (!/^(text\/html|application\/xhtml\+xml)$/.test(details.contentType)) {
      return { ...details, reason: 'wrong-content-type' };
    }
    return checkCacheControl(response, details, 'html');
  });
}

export async function verifyDeployment({
  baseUrl, builds, assets, preset, timeoutMs = '10000', checkCache = false, minMaxAge, expect404 = [],
}) {
  const base = validateBase(baseUrl);
  const timeout = Number(timeoutMs);
  if (!/^\d+$/.test(timeoutMs) || !Number.isInteger(timeout) || timeout === 0 || timeout > 2_147_483_647) {
    throw new UsageError('--timeout-ms requires an integer from 1 to 2147483647.');
  }
  const cacheFloor = checkCache ? Number(minMaxAge ?? '1') : null;
  if (minMaxAge !== undefined && (!checkCache || !/^\d+$/.test(minMaxAge) || !Number.isSafeInteger(cacheFloor) || cacheFloor < 1)) {
    throw new UsageError('--min-max-age requires --check-cache and a positive safe integer.');
  }

  const selection = assetSelection({ assets, preset });
  const files = await buildFingerprints(builds, selection);
  const known = new Set(files.map(({ path }) => path.toLowerCase()));
  const missingPaths = [...new Set(expect404)].sort();
  for (const relative of missingPaths) {
    const valid = relative.split('/').every((part) => /^[a-zA-Z0-9._-]+$/.test(part) && part !== '.' && part !== '..');
    if (!valid || !selection.matches(relative) || known.has(relative.toLowerCase())) {
      throw new UsageError(`--expect-404 requires a missing build-relative path matching the selected assets: ${JSON.stringify(relative)}`);
    }
  }

  const checks = files.map((file) => () => verifyFile(base, file, timeout, cacheFloor));
  const probes = missingPaths.map((relative) => () => verify404(base, relative, timeout));
  if (checkCache) probes.unshift(() => verifyHtmlCache(base, timeout));
  checks.push(...probes);
  const results = new Array(checks.length);
  let next = 0;
  async function worker() {
    while (next < checks.length) {
      const index = next++;
      results[index] = await checks[index]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, checks.length) }, worker));

  const failures = results.filter(Boolean).sort((a, b) => (a.path > b.path) - (a.path < b.path));
  const passed = results.slice(0, files.length).filter((item) => item === null).length;
  const passedProbes = results.slice(files.length).filter((item) => item === null).length;
  return {
    schemaVersion: 1,
    command: 'verify',
    status: failures.length ? 'failed' : 'verified',
    baseUrl: base.href,
    ...(preset && { preset }),
    checked: files.length,
    passed,
    ...(probes.length && { probes: { checked: probes.length, passed: passedProbes } }),
    failures,
  };
}
