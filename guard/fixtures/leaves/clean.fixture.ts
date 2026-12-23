import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

const file = join(tmpdir(), 'made-and-removed');

// Tidied in the file's own afterAll, so it passes only while the setup file's check comes after that.
afterAll(() => rmSync(file));

test('makes a file in the temp folder and removes it at the end', () => {
  writeFileSync(file, '');
});
