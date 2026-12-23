import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { checkInstalled } from '../../scripts/installed-files.ts';
import { LIFTED_SECONDS, STOPS_LINE, fakeBin, runZsh, testCopy } from './harness.ts';
import type { Stops } from './harness.ts';

const repo = join(import.meta.dirname, '..', '..');
const adapterName = 'tea-stand';
const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-courier-stops-'));
const home = join(dir, 'home');
mkdirSync(home);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const TABLE_LINE = 'readonly CURL=/usr/bin/curl SECURITY=/usr/bin/security PLUTIL=/usr/bin/plutil ID=/usr/bin/id LAUNCHCTL=/bin/launchctl';
const shipped = readFileSync(script, 'utf8').split('\n');
let n = 0;
const copyOf = (stops?: Stops) => readFileSync(stops === undefined ? testCopy(script, join(dir, `c${n++}`)) : testCopy(script, join(dir, `c${n++}`), stops), 'utf8').split('\n');

describe('the stops line', () => {
  it('the shipped stops line', () => {
    const at = shipped.flatMap((l, i) => (l === 'readonly STOP_DISPLAY=20 STOP_BODY=20' ? [i] : []));
    expect(at).toHaveLength(1);
    expect(shipped[at[0]! - 1]).toBe(TABLE_LINE);
    expect(STOPS_LINE).toBe('readonly STOP_DISPLAY=20 STOP_BODY=20');
    expect(shipped.filter((l) => l.includes('STOP_DISPLAY=') || l.includes('STOP_BODY='))).toEqual([STOPS_LINE]);
  });

  it('the copy changes the program table, path=(), the wake folder and the stops line, and nothing else', () => {
    const table = shipped.indexOf(TABLE_LINE);
    const empty = shipped.indexOf('path=()');
    const agents = shipped.indexOf('readonly WAKE_AGENTS=/Library/LaunchAgents');
    const stops = shipped.indexOf(STOPS_LINE);
    const cases: [string, string[], string][] = [
      ['default', copyOf(), STOPS_LINE],
      ['real', copyOf('real'), STOPS_LINE],
      ['lifted', copyOf('lifted'), `readonly STOP_DISPLAY=${LIFTED_SECONDS} STOP_BODY=${LIFTED_SECONDS}`],
      ['given', copyOf({ display: 3, body: 4 }), 'readonly STOP_DISPLAY=3 STOP_BODY=4'],
    ];
    expect(LIFTED_SECONDS).toBe(600);
    for (const [name, copy, line] of cases) {
      expect(copy.length, name).toBe(shipped.length);
      const differ = shipped.flatMap((l, i) => (l === copy[i] ? [] : [i]));
      const want = name === 'default' || name === 'real' ? [table, empty, agents] : [table, empty, agents, stops];
      expect(differ, name).toEqual(want.sort((a, b) => a - b));
      expect(copy[stops], name).toBe(line);
    }
  });

  it('the default is the shipped clock', () => {
    const a = readFileSync(testCopy(script, join(dir, 'da')), 'utf8');
    const b = readFileSync(testCopy(script, join(dir, 'db'), 'real'), 'utf8');
    expect(a).toBe(b);
  });

  it('a bad stops value throws', () => {
    expect(() => testCopy(script, join(dir, 'b0'), { display: 0, body: 5 })).toThrow();
    expect(() => testCopy(script, join(dir, 'b1'), { display: 1.5, body: 5 })).toThrow();
    const bare = join(dir, 'bare');
    mkdirSync(bare);
    const nostops = join(bare, 'courier');
    writeFileSync(nostops, shipped.filter((l) => l !== STOPS_LINE).join('\n'));
    expect(() => testCopy(nostops, join(dir, 'b2'), 'lifted')).toThrow();
    expect(() => testCopy(nostops, join(dir, 'b3'), 'real')).not.toThrow();
  });

  it('the checks see the shipped file', () => {
    expect(checkInstalled(repo, ['mac/courier/courier'])).toEqual([]);
    const sha = createHash('sha256').update(readFileSync(script)).digest('hex');
    // A scratch checkout: the installer reads the adapter's Mac files under the checkout it is given.
    const checkout = join(dir, 'checkout');
    mkdirSync(join(checkout, 'mac', 'courier'), { recursive: true });
    mkdirSync(join(checkout, 'adapters', adapterName, 'deploy', 'mac'), { recursive: true });
    for (const f of ['courier', 'wake', 'empty-mcp.json']) copyFileSync(join(repo, 'mac', 'courier', f), join(checkout, 'mac', 'courier', f));
    for (const f of ['settings', 'courier.plist', 'wake.plist']) {
      copyFileSync(join(repo, 'examples', 'adapters', adapterName, 'deploy', 'mac', f), join(checkout, 'adapters', adapterName, 'deploy', 'mac', f));
    }
    const r = spawnSync('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', `TMPDIR=${dir}`, `HOME=${home}`, '/bin/zsh', '-f', join(repo, 'mac/install/wideawake-install'), '--hash-only', checkout, adapterName], { encoding: 'utf8', timeout: 60_000 });
    expect(r.status).toBe(0);
    const line = r.stdout.split('\n').find((l) => l.endsWith('/courier'));
    expect(line?.slice(0, 64)).toBe(sha);
  });

  it('the stops are used', () => {
    const log = join(dir, 'plutil.log');
    const bin = fakeBin(dir, { plutil: `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nsleep 0.2\nexec /usr/bin/plutil "$@"\n` });
    const short = testCopy(script, join(dir, 'short'), { display: 1, body: 600 });
    const file = join(dir, 'd.json');
    writeFileSync(file, JSON.stringify(exampleDisplay));
    const t0 = Date.now();
    const a = runZsh(short, ['--check', file, '--kind', 'display'], { path: bin, home, cwd: dir });
    expect(Date.now() - t0).toBeLessThan(6_000);
    expect(a.code).toBe(1);
    expect(a.out.trimEnd()).toMatch(/^refused \S+ late$/);
  }, 60_000);
});
