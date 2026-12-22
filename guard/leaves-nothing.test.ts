import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { cleanTmp, makeTmp } from './test-tmp.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Named one by one, so this file never runs itself.
const others = ['guard/sign.test.ts', 'guard/ledger.test.ts', 'guard/pins.test.ts', 'guard/safe-path.test.ts', 'guard/main-reader.test.ts', 'guard/watch.test.ts', 'guard/landing.test.ts', 'guard/copy.test.ts', 'guard/daemon.test.ts', 'guard/client.test.ts', 'guard/restore.test.ts', 'guard/cli.test.ts', 'mac/install/guard-install.test.ts'];

test('the other guard test files leave nothing in the temp folder', () => {
  const tmp = makeTmp('leaves');
  try {
    const run = spawnSync('npx', ['vitest', 'run', ...others], {
      cwd: root,
      env: { ...process.env, TMPDIR: tmp, NODE_DISABLE_COMPILE_CACHE: '1' },
      encoding: 'utf8',
      timeout: 280_000,
    });
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    expect(readdirSync(tmp)).toEqual([]);
  } finally {
    cleanTmp();
  }
}, 300_000);
