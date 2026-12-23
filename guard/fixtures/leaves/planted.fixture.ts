import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

test('leaves a file in the temp folder', () => {
  writeFileSync(join(tmpdir(), 'left-behind-by-the-planted-file'), '');
});
