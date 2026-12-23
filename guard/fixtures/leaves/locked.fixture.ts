import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

// As the guard's installer leaves its folders: nothing in it can be removed.
test('leaves a read-only folder with a file in it in the temp folder', () => {
  const dir = join(tmpdir(), 'locked-and-left-behind');
  mkdirSync(dir);
  writeFileSync(join(dir, 'file'), '');
  chmodSync(dir, 0o555);
});
