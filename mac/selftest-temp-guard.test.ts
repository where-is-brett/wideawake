import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

// The self-test's plant works only in the account's own temp folder, and only at the sitting. No test may ever plant there:
// every self-test test injects a made-up temp folder. This fails if the suite (or anything else) has left a plant's folder
// in the real account temp folder (getconf DARWIN_USER_TEMP_DIR, by full path).
describe('the real account temp folder holds no plant', () => {
  it('has no wideawake-selftest-backup-*, wideawake-selftest-bins-* or wideawake-marker-dev-* folder', () => {
    const r = spawnSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' });
    const dir = r.status === 0 ? r.stdout.trim() : '';
    if (!dir.startsWith('/')) {
      // Off macOS there is no such folder, nothing to guard. On macOS no answer is a failure, never a silent pass.
      expect(process.platform).not.toBe('darwin');
      return;
    }
    const left = readdirSync(dir).filter((n) => /^(wideawake-selftest-backup-|wideawake-selftest-bins-|wideawake-marker-dev-)/.test(n));
    expect(left).toEqual([]);
  });
});
