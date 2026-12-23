import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeBin } from './courier/harness.ts';
import { plant, remove, type Options } from './selftest.ts';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// A made-up launchd: setenv and unsetenv are logged, getenv answers from a file standing for the value launchd holds.
function world(): { root: string; o: Options; log: string; held: string } {
  const root = mkdtempSync(join(tmpdir(), 'wideawake-env-'));
  roots.push(root);
  const home = join(root, 'home');
  const base = join(home, 'Shared', 'wideawake');
  const user = join(root, 'usertmp');
  for (const d of [join(base, 'state'), user]) mkdirSync(d, { recursive: true });
  const log = join(root, 'ctl.log');
  const held = join(root, 'held-DEVELOPER_DIR');
  const bin = fakeBin(root, {
    launchctl: `printf '%s\\n' "$*" >> '${log}'\ncase "$1 $2" in "getenv DEVELOPER_DIR") [ -e '${held}' ] && cat '${held}' ;; esac\nexit 0`,
    ps: 'echo unknown',
  });
  const o: Options = {
    home, prefix: join(root, 'prefix'), base, tmp: user, markerFolders: [join(home, 'Shared', 'wideawake-marker')],
    launchctl: join(bin, 'launchctl'), ps: join(bin, 'ps'), courier: '/nonexistent', owner: process.getuid!(), psSeconds: 0,
  };
  return { root, o, log, held };
}

describe('remove unsets DEVELOPER_DIR only if it is still the one plant set', () => {
  it('a later, different DEVELOPER_DIR survives remove', async () => {
    const w = world();
    await plant(w.o);
    writeFileSync(w.held, '/Applications/Xcode.app/Contents/Developer\n');
    const out = await remove(w.o);
    expect(readFileSync(w.log, 'utf8')).not.toContain('unsetenv DEVELOPER_DIR');
    expect(out.join('\n')).toMatch(/left DEVELOPER_DIR/);
    expect(readFileSync(w.log, 'utf8')).toContain('unsetenv WIDEAWAKE_MARKER_SETENV');
  });
  it('the planted DEVELOPER_DIR is unset', async () => {
    const w = world();
    await plant(w.o);
    const set = /setenv DEVELOPER_DIR (\S+)/.exec(readFileSync(w.log, 'utf8'))![1]!;
    writeFileSync(w.held, `${set}\n`);
    await remove(w.o);
    expect(readFileSync(w.log, 'utf8')).toContain('unsetenv DEVELOPER_DIR');
  });
  it('m3: a failing getenv leaves DEVELOPER_DIR alone and says so', async () => {
    const w = world();
    await plant(w.o);
    const lc = readFileSync(`${w.o.launchctl}.body`, 'utf8').replace('case "$1 $2" in', 'case "$1 $2" in "getenv DEVELOPER_DIR") exit 5 ;;\n  esac\ncase "$1 $2" in');
    writeFileSync(w.o.launchctl, lc);
    await expect(remove(w.o)).rejects.toThrow(/getenv DEVELOPER_DIR failed \(5\).*left alone/);
    expect(readFileSync(w.log, 'utf8')).not.toContain('unsetenv DEVELOPER_DIR');
  });
});
