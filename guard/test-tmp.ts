import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Every guard test makes its files under a folder with this prefix, so they can all be found and proven gone. */
export const TMP_BASE = 'guard-test-';

const made = new Set<string>();

/** Makes one folder under the temp folder and registers it for cleanTmp. */
export function makeTmp(tag: string): string {
  const dir = mkdtempSync(join(tmpdir(), `${TMP_BASE}${tag}-`));
  made.add(dir);
  return dir;
}

/** Removes every registered folder, pipes included (rm unlinks a pipe, it never opens it). Call from afterEach. */
export function cleanTmp(): void {
  for (const dir of made) {
    rmSync(dir, { recursive: true, force: true });
    made.delete(dir);
  }
}
