import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const { STAGED_DIR, RETAINED_FILES, RETAINED_BYTES } = process.env;
assert.equal(STAGED_DIR, 'release with spaces');
assert.equal(RETAINED_FILES, '1');
for (const [source, relative] of [
  ['previous', 'assets/gallery-8a17c2.js'],
  ['next', 'assets/gallery-c863a4.js'],
  ['next', 'index.html'],
]) {
  const original = await readFile(path.join('examples', source, relative));
  assert.deepEqual(await readFile(path.join(STAGED_DIR, relative)), original);
  if (source === 'previous') assert.equal(Number(RETAINED_BYTES), original.length);
}
