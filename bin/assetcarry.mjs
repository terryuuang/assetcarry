#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { planRelease, stage, UsageError } from '../lib/build.mjs';
import { verifyDeployment } from '../lib/verify.mjs';

const help = `AssetCarry · Keep old chunks reachable after a static deploy.

Usage
  assetcarry check --next DIR --previous DIR [options]
  assetcarry stage --next DIR --previous DIR --out DIR [options]
  assetcarry verify --build DIR --base-url URL [options]

Options
  --build DIR      Expected build directory (verify only, repeatable)
  --base-url URL   Deployed site, including any URL prefix (verify only)
  --timeout-ms N   Timeout for each HTTP request (verify only, default: 10000)
  --check-cache    Require immutable asset caching and revalidated HTML (verify only)
  --min-max-age N  Minimum asset max-age in seconds with --check-cache (default: 1)
  --expect-404 P   Require HTTP 404 for a missing asset path (verify only, repeatable)
  --next DIR       Candidate build directory
  --previous DIR   Previous build directory (repeat for older builds)
  --assets DIR     Immutable asset directory inside each build (repeatable, default: assets)
  --preset NAME    Select a build layout (angular); --assets can add directories
  --max-bytes N    Block if retained files would add more than N bytes
  --out DIR        Fresh output directory with an existing parent (stage only)
  --json           Emit the versioned JSON report on stdout
  --version        Print the package version
  --help           Show this help

Exit codes: 0 success, 1 files need carrying (check only), 2 usage or I/O error,
3 conflicting paths or bytes, 4 retention budget exceeded, 5 deployed assets failed verification.
`;

function printReport(report, json) {
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (report.output) console.log(`Staged deployment: ${JSON.stringify(report.output)}`);
  if (report.status === 'clean') console.log('All selected previous assets are already present.');
  if (report.carry.length) {
    console.log(`${report.carry.length} asset(s) to retain across deploys (${report.carryBytes} bytes):`);
    for (const entry of report.carry) console.log(`  + ${JSON.stringify(entry.path)}`);
  }
  for (const conflict of report.conflicts) {
    const detail = conflict.against ? ` with ${JSON.stringify(conflict.against)}` : '';
    console.log(`  ! ${JSON.stringify(conflict.path)} (${conflict.reason}${detail})`);
  }
  if (report.overBudget) {
    console.log(`Retention budget exceeded: ${report.carryBytes} > ${report.maxBytes} bytes.`);
  }
  if (report.status === 'needs-carry') console.log('Run stage and deploy its output to keep these URLs available.');
  if (report.status === 'blocked') console.log('Resolve the reported conflicts or budget limit before staging.');
}

async function verify(values) {
  if (!values.build?.length || values.build.includes('') || !values['base-url']) {
    throw new UsageError('Pass --build DIR and --base-url URL to verify.');
  }
  if (['next', 'previous', 'out', 'max-bytes'].some((key) => values[key] !== undefined)) {
    throw new UsageError('--next, --previous, --out, and --max-bytes apply only to check or stage.');
  }
  const report = await verifyDeployment({
    baseUrl: values['base-url'],
    builds: values.build,
    assets: values.assets,
    preset: values.preset,
    timeoutMs: values['timeout-ms'],
    checkCache: values['check-cache'],
    minMaxAge: values['min-max-age'],
    expect404: values['expect-404'],
  });
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`${report.passed}/${report.checked} asset(s) verified at ${report.baseUrl}`);
    if (report.probes) console.log(`${report.probes.passed}/${report.probes.checked} HTTP probe(s) passed`);
    for (const failure of report.failures) {
      const { path, httpStatus, contentType, reason, cacheControl, minMaxAge } = failure;
      const response = httpStatus ? ` (HTTP ${httpStatus}${contentType ? ` ${JSON.stringify(contentType)}` : ''})` : '';
      const cache = cacheControl !== undefined ? ` Cache-Control: ${JSON.stringify(cacheControl)}` : '';
      const target = minMaxAge !== undefined ? ` (expected immutable, max-age >= ${minMaxAge})` : '';
      console.log(`  ! ${JSON.stringify(path)}: ${reason}${response}${cache}${target}`);
    }
  }
  return report.failures.length ? 5 : 0;
}

// Options that intentionally accept repeated flags. Every other string
// option accepts exactly one value and must not silently keep the last one.
const repeatableOptions = new Set(['build', 'previous', 'assets', 'expect-404']);

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      build: { type: 'string', multiple: true },
      'base-url': { type: 'string', multiple: true },
      'timeout-ms': { type: 'string', multiple: true },
      'check-cache': { type: 'boolean' },
      'min-max-age': { type: 'string', multiple: true },
      'expect-404': { type: 'string', multiple: true },
      next: { type: 'string', multiple: true },
      previous: { type: 'string', multiple: true },
      out: { type: 'string', multiple: true },
      assets: { type: 'string', multiple: true },
      preset: { type: 'string', multiple: true },
      'max-bytes': { type: 'string', multiple: true },
      json: { type: 'boolean' },
      version: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.version) {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(pkg.version);
    return 0;
  }
  if (values.help || process.argv.length === 2) {
    console.log(help);
    return 0;
  }

  const [command] = positionals;
  if (positionals.length !== 1 || !['check', 'stage', 'verify'].includes(command)) {
    throw new UsageError('Expected check, stage, or verify. See --help.');
  }
  for (const [name, items] of Object.entries(values)) {
    if (!Array.isArray(items) || repeatableOptions.has(name)) continue;
    if (items.length > 1) throw new UsageError(`--${name} may only be given once.`);
    values[name] = items[0];
  }
  if (command === 'verify') return verify(values);
  if (['build', 'base-url', 'timeout-ms', 'check-cache', 'min-max-age', 'expect-404'].some((key) => values[key] !== undefined)) {
    throw new UsageError('Build, URL, and HTTP verification options require the verify command.');
  }
  if (!values.next || !values.previous?.length || values.previous.includes('')) {
    throw new UsageError('Pass --next DIR and at least one --previous DIR.');
  }
  if (command === 'stage' ? !values.out : values.out !== undefined) {
    throw new UsageError('--out DIR is required for stage and only accepted by stage.');
  }

  const plan = await planRelease({
    next: values.next,
    previous: values.previous,
    assets: values.assets,
    preset: values.preset,
    maxBytes: values['max-bytes'],
  });
  const { report } = plan;
  if (command === 'stage' && report.status !== 'blocked') {
    report.output = await stage(plan, values.out);
    report.status = 'staged';
  }
  printReport(report, values.json);

  if (report.conflicts.length) return 3;
  if (report.overBudget) return 4;
  return report.status === 'needs-carry' ? 1 : 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(`assetcarry: ${error.message}`);
  process.exitCode = 2;
}
