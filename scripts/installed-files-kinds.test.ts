import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkInstalled } from './installed-files.ts';

const SETTINGS = 'uid=501\nuser=someone\nhome=/Users/someone\nbase=/Users/someone/data/spool-home\nhost=host.example.test\nclaude=/Users/someone/.local/bin/claude\n';
const DIR = '/usr/local/libexec/wideawake';
const BASE = '/Users/someone/data/spool-home';
const ARGV = (job: string) => ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', `HOME=${DIR}/empty`, '/bin/zsh', '-f', `${DIR}/${job}`];
const str = (s: string) => `  <string>${s}</string>`;
const entry = (k: string, v: string) => `  <key>${k}</key>\n${v}\n`;
const arr = (a: string[]) => `  <array>\n${a.map((x) => '  ' + str(x)).join('\n')}\n  </array>`;
/** A plist as the install step expects it; `over` replaces or adds raw XML entries, null removes a key. */
function plist(job: 'courier' | 'wake', over: Record<string, string | null> = {}, argv = ARGV(job)): string {
  const e: Record<string, string> = {
    Label: str(`local.wideawake.${job}`), ProgramArguments: arr(argv), WorkingDirectory: str(`${DIR}/empty`),
    StandardOutPath: str('/dev/null'), StandardErrorPath: str('/dev/null'),
    ...(job === 'courier' ? { StartInterval: '  <integer>60</integer>', RunAtLoad: '  <true/>' } : { WatchPaths: arr([`${BASE}/spool/flag`]) }),
  };
  for (const [k, v] of Object.entries(over)) { if (v === null) delete e[k]; else e[k] = v; }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n${Object.entries(e).map(([k, v]) => entry(k, v)).join('')}</dict>\n</plist>\n`;
}

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'kinds-'));
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  return dir;
}
const A = 'adapters/x/deploy/mac/';

const S = { [A + 'settings']: SETTINGS };
const refused = (plistText: string, name = 'courier.plist') => checkInstalled(tree({ ...S, [A + name]: plistText })).join('\n');

test('the two good plists pass', () => {
  expect(checkInstalled(tree({ ...S, [A + 'courier.plist']: plist('courier'), [A + 'wake.plist']: plist('wake') }))).toEqual([]);
});

test('a Program key is refused, even one naming a file under the base', () => {
  expect(refused(plist('courier', { Program: str(`${BASE}/spool/run`) }))).toContain('key Program is not allowed');
});

test('/bin/zsh -c with a script text is refused', () => {
  const argv = ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', `HOME=${DIR}/empty`, '/bin/zsh', '-c', '. spool/run', `${DIR}/courier`];
  expect(refused(plist('courier', {}, argv))).toContain('ProgramArguments is');
});

test('an XML entity standing for a slash is read as the slash, and refused', () => {
  const argv = ARGV('courier'); argv[4] = '&#47;bin/sh';
  expect(refused(plist('courier', {}, argv))).toContain('ProgramArguments is');
});

test('a program outside the lists, a folder off the lists, an extra or missing key, and a wrong watch path are refused', () => {
  for (const bad of ['/opt/homebrew/bin/x', '/Users/someone/.local/bin/x']) { const a = ARGV('courier'); a[4] = bad; expect(refused(plist('courier', {}, a)), bad).toContain('ProgramArguments is'); }
  const h = ARGV('courier'); h[3] = 'HOME=/Users/someone'; expect(refused(plist('courier', {}, h))).toContain('ProgramArguments is');
  expect(refused(plist('courier', { KeepAlive: '  <true/>' }))).toContain('key KeepAlive is not allowed');
  expect(refused(plist('courier', { RunAtLoad: null }))).toContain('key RunAtLoad is missing');
  expect(refused(plist('courier', { StandardOutPath: str(`${BASE}/log`) }))).toContain('StandardOutPath is');
  for (const p of ['/etc/flag', `${BASE}/../x`, '/Users/someone/other/flag']) {
    expect(refused(plist('wake', { WatchPaths: arr([p]) }), 'wake.plist'), p).toContain('WatchPaths is');
  }
  expect(refused(plist('wake', { RunAtLoad: '  <true/>' }), 'wake.plist')).toContain('key RunAtLoad is not allowed');
});

test('a plist that is not a plist, or has a wrong last argument, is refused', () => {
  expect(refused('not xml at all')).toContain('not a readable plist');
  const a = ARGV('courier'); a[6] = `${DIR}/other`;
  expect(refused(plist('courier', {}, a))).toContain('must end in the courier or the wake script');
});

test('a plist with no settings file beside it is refused when it is the wake job', () => {
  const r = checkInstalled(tree({ [A + 'wake.plist']: plist('wake') }));
  expect(r.join('\n')).toContain("the adapter's settings file cannot be read");
});

test('the settings file: a stray key, a repeated key, a missing key and a bad line are refused', () => {
  expect(checkInstalled(tree({ [A + 'settings']: SETTINGS + 'extra=1\n' })).join('\n')).toContain('not one of the six key=value lines');
  expect(checkInstalled(tree({ [A + 'settings']: SETTINGS + 'uid=1\n' })).join('\n')).toContain('key uid repeated');
  expect(checkInstalled(tree({ [A + 'settings']: SETTINGS.replace('uid=501\n', '') })).join('\n')).toContain('key uid is missing');
  expect(checkInstalled(tree({ [A + 'settings']: SETTINGS + 'oops\n' })).join('\n')).toContain('not one of the six');
});

test('the settings file: a base outside home, a path with .., and a claude outside home or not named claude are refused', () => {
  const r = (from: string, to: string) => checkInstalled(tree({ [A + 'settings']: SETTINGS.replace(from, to) })).join('\n');
  expect(r('base=/Users/someone/data/spool-home', 'base=/etc/x')).toContain('base is not under home');
  expect(r('base=/Users/someone/data/spool-home', 'base=/Users/someone/../x')).toContain('base is not a plain absolute path');
  expect(r('claude=/Users/someone/.local/bin/claude', 'claude=/opt/bin/claude')).toContain('claude is not a program under home');
  expect(r('claude=/Users/someone/.local/bin/claude', 'claude=/Users/someone/bin/other')).toContain('claude is not a program under home');
  expect(r('uid=501', 'uid=0')).toContain('below 501');
  expect(r('claude=/Users/someone/.local/bin/claude', 'claude=/Users/someone/x/claude')).toContain('claude is not a program under home');
  expect(r('host=host.example.test', 'host=bad/host')).toContain('host is misshapen');
});

test('the forbidden words are still read in plists and settings', () => {
  expect(checkInstalled(tree({ [A + 'settings']: SETTINGS, [A + 'job.plist']: plist('courier', { Comment: str('git') }) })).join('\n')).toContain('names git');
});

test('first-run.txt may name the kept copy and the checkout placeholder, but no other path', () => {
  const line = '/bin/cp -P <checkout>/mac/install/wideawake-install ~/wideawake-install && /bin/test -f ~/wideawake-install -a ! -h ~/wideawake-install && /sbin/sha256 -q ~/wideawake-install\n';
  expect(checkInstalled(tree({ 'mac/install/first-run.txt': line }))).toEqual([]);
  expect(checkInstalled(tree({ 'mac/install/first-run.txt': line + '/etc/passwd\n' })).join('\n')).toContain('path /etc/passwd is not on the lists');
});
