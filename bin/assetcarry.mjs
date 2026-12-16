#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { compare, inventory, stage, UsageError, validateScopes } from '../lib/build.mjs';

const help = `AssetCarry · Keep old chunks reachable after a static deploy.

Usage
  assetcarry check --next DIR --previous DIR [options]
  assetcarry stage --next DIR --previous DIR --out DIR [options]

Options
  --next DIR       Candidate build directory
  --previous DIR   Previous build directory (repeat for older builds)
  --assets DIR     Immutable asset directory inside each build (repeatable, default: assets)
  --max-bytes N    Block if retained files would add more than N bytes
  --out DIR        Fresh output directory with an existing parent (stage only)
  --json           Emit the versioned JSON report on stdout
  --version        Print the package version
  --help           Show this help

Exit codes: 0 success, 1 files need carrying (check only), 2 usage or I/O error,
3 conflicting paths or bytes, 4 retention budget exceeded.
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

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      next: { type: 'string' },
      previous: { type: 'string', multiple: true },
      out: { type: 'string' },
      assets: { type: 'string', multiple: true },
      'max-bytes': { type: 'string' },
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
  if (positionals.length !== 1 || !['check', 'stage'].includes(command)) {
    throw new UsageError('Expected either check or stage. See --help.');
  }
  if (!values.next || !values.previous?.length || values.previous.includes('')) {
    throw new UsageError('Pass --next DIR and at least one --previous DIR.');
  }
  if (command === 'stage' ? !values.out : values.out !== undefined) {
    throw new UsageError('--out DIR is required for stage and only accepted by stage.');
  }

  const scopes = [...new Set(values.assets ?? ['assets'])].sort();
  validateScopes(scopes);
  let maxBytes = null;
  if (values['max-bytes'] !== undefined) {
    maxBytes = Number(values['max-bytes']);
    if (!/^\d+$/.test(values['max-bytes']) || !Number.isSafeInteger(maxBytes)) {
      throw new UsageError('--max-bytes requires a non-negative safe integer.');
    }
  }

  const next = await inventory(values.next, scopes);
  const previous = [];
  for (const directory of values.previous) previous.push(await inventory(directory, scopes));
  const plan = await compare(next, previous, scopes, maxBytes);
  const { report } = plan;
  if (command === 'stage' && report.status !== 'blocked') {
    const roots = [next, ...previous].map(({ absolute }) => absolute);
    report.output = await stage(plan, values.out, roots);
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
