import { appendFile } from 'node:fs/promises';
import { planRelease, stage } from './lib/build.mjs';

function input(name) {
  return (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim();
}

function pathList(value) {
  return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

try {
  const output = input('out') || 'release';
  if (/[\r\n]/.test(output)) throw new Error('out must contain one path on a single line.');
  const outputFile = process.env.GITHUB_OUTPUT;
  if (!outputFile) throw new Error('GITHUB_OUTPUT is required.');

  const assets = input('assets');
  const plan = await planRelease({
    previous: pathList(input('previous')),
    next: input('next'),
    assets: assets ? pathList(assets) : undefined,
    preset: input('preset') || undefined,
    maxBytes: input('max-bytes') || undefined,
  });
  const { report } = plan;

  if (report.status === 'blocked') {
    console.error(JSON.stringify(report, null, 2));
    process.exitCode = 1;
  } else {
    const staged = await stage(plan, output);
    const outputs = [
      `output-dir=${output}`,
      `retained-files=${report.carry.length}`,
      `retained-bytes=${report.carryBytes}`,
    ];
    await appendFile(outputFile, outputs.join('\n') + '\n', 'utf8');
    console.log(`Staged ${JSON.stringify(staged)} with ${report.carry.length} retained asset(s) (${report.carryBytes} bytes).`);
  }
} catch (error) {
  console.error(`assetcarry: ${JSON.stringify(error.message)}`);
  process.exitCode = 1;
}
