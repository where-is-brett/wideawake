// A Vitest setup file: each test file runs with a temp folder of its own, which must be empty after its last row.
// It is not in guard/ itself: every guard/*.ts there is installed as part of the guard.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect } from 'vitest';

const before = { TMPDIR: process.env.TMPDIR, NODE_DISABLE_COMPILE_CACHE: process.env.NODE_DISABLE_COMPILE_CACHE };
// Not its real path: a temp folder behind a link (/tmp, /var) stays one, as in a run without this file.
const own = mkdtempSync(join(tmpdir(), 'own-'));
process.env.TMPDIR = own;
process.env.NODE_DISABLE_COMPILE_CACHE = '1';

// A setup file's afterAll runs after the test file's own, so what a file tidies there is not counted.
afterAll(() => {
  const left = readdirSync(own);
  for (const [name, value] of Object.entries(before)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  // A read-only folder left behind is opened first, or its file could not be removed. Links are not followed.
  if (left.length > 0) spawnSync('/bin/chmod', ['-R', 'u+rwx', own]);
  try {
    rmSync(own, { recursive: true, force: true });
  } finally {
    // Also when something cannot be removed, the message is the name of what was left.
    expect(left, `left in the temp folder: ${left.join(', ')}`).toEqual([]);
  }
});
