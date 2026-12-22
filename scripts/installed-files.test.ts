import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { INSTALLED_GLOBS, MUST_EXIST, SHIMS, ZSH_FILES, checkInstalled, findCommandShims, findForbidden, findUnlisted, normalizePath } from './installed-files.ts';

test('findForbidden finds git, python, xcrun, DEVELOPER_DIR, node and npx', () => {
  expect(findForbidden('/usr/bin/git status')).toEqual(['git']);
  expect(findForbidden('/usr/bin/python3 x')).toEqual(['python']);
  expect(findForbidden('Python')).toEqual(['python']);
  expect(findForbidden('xcrun clang')).toEqual(['xcrun', 'clang']);
  expect(findForbidden('node x.js')).toEqual(['node']);
  expect(findForbidden('npx vitest')).toEqual(['npx']);
  expect(findForbidden('export DEVELOPER_DIR=/x')).toEqual(['DEVELOPER_DIR']);
  expect(findForbidden('git-upload-pack')).toEqual(['git']);
});

test('findForbidden passes digit, legitimate and nodes', () => {
  expect(findForbidden('digit legitimate nodes pythonic gitlab')).toEqual([]);
});

test('the globs are the installed files, and MUST_EXIST is exactly the full final list of four installed scripts', () => {
  expect(INSTALLED_GLOBS).toEqual([
    'mac/courier/courier', 'mac/courier/wake', 'mac/courier/empty-mcp.json', 'mac/install/wideawake-install',
    'mac/install/first-run.txt', 'mac/keychain-prompt', 'adapters/*/deploy/mac/*',
    'examples/adapters/*/deploy/mac/*',
  ]);
  expect(MUST_EXIST).toEqual(['mac/courier/courier', 'mac/courier/wake', 'mac/install/wideawake-install', 'mac/keychain-prompt']);
});

function root(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'inst-'));
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  return dir;
}

test('a clean zsh file passes; a forbidden word fails', () => {
  expect(checkInstalled(root({ 'mac/courier/wake': '#!/bin/zsh -f\npath=()\nprint ok\n' }))).toEqual([]);
  const bad = checkInstalled(root({ 'mac/courier/wake': '#!/bin/zsh -f\npath=()\n/usr/bin/git x\n' }));
  expect(bad.filter((m) => /names git/.test(m))).toHaveLength(1);
  expect(bad[0]).toMatch(/mac\/courier\/wake:3.*git/);
});

test('zsh -n on a syntax error fails the check', () => {
  const bad = checkInstalled(root({ 'mac/courier/courier': '#!/bin/zsh -f\nif then fi (\n' }));
  expect(bad.some((m) => /mac\/courier\/courier.*zsh -n/.test(m))).toBe(true);
});

test('a script with no shebang, or another one, fails and is still syntax-checked', () => {
  const none = checkInstalled(root({ 'mac/courier/courier': 'if then fi (\n' }));
  expect(none.some((m) => /mac\/courier\/courier: first line must be exactly #!\/bin\/zsh -f/.test(m))).toBe(true);
  expect(none.some((m) => /mac\/courier\/courier: zsh -n failed/.test(m))).toBe(true);
  const env = checkInstalled(root({ 'mac/install/wideawake-install': '#!/usr/bin/env zsh\npath=()\nprint ok\n' }));
  expect(env).toEqual(['mac/install/wideawake-install: first line must be exactly #!/bin/zsh -f']);
});

test('a non-script file is not syntax-checked', () => {
  expect(checkInstalled(root({ 'mac/install/first-run.txt': 'if then fi (\n' }))).toEqual([]);
});

test('a file in the globs with some other shebang fails', () => {
  const bad = checkInstalled(root({ 'adapters/x/deploy/mac/tool': '#!/bin/sh\nprint ok\n' }));
  expect(bad).toContain('adapters/x/deploy/mac/tool: first line must be exactly #!/bin/zsh -f');
});

test('findForbidden pins env, command, xcrun and here-string forms', () => {
  expect(findForbidden('env git status')).toEqual(['git']);
  expect(findForbidden('command git status')).toEqual(['git']);
  expect(findForbidden('xcrun git status')).toEqual(['xcrun', 'git']);
  expect(findForbidden('read x <<< git')).toEqual(['git']);
  expect(findForbidden('=git')).toEqual(['git']);
  expect(findForbidden('pip3 install x')).toEqual(['pip']);
  expect(findForbidden('xcode-select -p')).toEqual(['xcode-select']);
});

test('every developer-tool shim is refused as a path or after env, and a plain word is not', () => {
  expect(SHIMS).toEqual([...SHIMS].sort((a, b) => (a < b ? -1 : 1)));
  expect(SHIMS).toContain('strings');
  for (const s of SHIMS) {
    expect(findForbidden(`/usr/bin/${s} x`)).toEqual([s]);
    expect(findForbidden(`env ${s} x`)).toEqual([s]);
  }
  expect(findForbidden('print the size of the strings and make a note; ld')).toEqual([]);
});

test('only listed programs may be named by absolute path', () => {
  expect(findUnlisted('readonly CURL=/usr/bin/curl; PATH=/usr/bin:/bin:/usr/sbin:/sbin /bin/zsh -f')).toEqual([]);
  expect(findUnlisted('/usr/bin/awk x; /bin/ls; /usr/bin/gi[t]')).toEqual(['/usr/bin/awk', '/bin/ls', '/usr/bin/gi']);
  const bad = checkInstalled(root({ 'mac/install/first-run.txt': 'ok\n/usr/bin/awk x\n' }));
  expect(bad).toEqual(['mac/install/first-run.txt:2: path /usr/bin/awk is not on the lists']);
});

test('a link, even a dangling one, is a finding and not a crash', () => {
  const dir = root({});
  mkdirSync(join(dir, 'mac/courier'), { recursive: true });
  symlinkSync(join(dir, 'nowhere'), join(dir, 'mac/courier/wake'));
  expect(checkInstalled(dir)).toEqual(['mac/courier/wake: is a link']);
});

test('each path in MUST_EXIST exists in this tree', () => {
  for (const p of MUST_EXIST) expect(existsSync(join(process.cwd(), p)), p).toBe(true);
});

test('path=() is the first statement after the shebang, comments allowed before it', () => {
  expect(checkInstalled(root({ 'mac/courier/wake': '#!/bin/zsh -f\n# note\n\npath=()\nprint ok\n' }))).toEqual([]);
  for (const body of ['print ok\n', 'print ok\npath=()\n', '']) {
    expect(checkInstalled(root({ 'mac/courier/wake': '#!/bin/zsh -f\n' + body }))).toContain(
      'mac/courier/wake: first statement after the shebang must be path=()');
  }
});

test('a shim in command position is refused in a script', () => {
  for (const l of ['strings x', '  make', 'x=$(size y)', 'exec ld', 'if nm x; then', 'a; strip b', 'a && cc', 'a || m4', 'a | lex']) {
    expect(findCommandShims(l), l).toHaveLength(1);
  }
  expect(findCommandShims('print the size of the strings; echo make')).toEqual([]);
  const bad = checkInstalled(root({ 'mac/courier/wake': '#!/bin/zsh -f\npath=()\nstrings x\n' }));
  expect(bad).toEqual(['mac/courier/wake:3: names strings as a command']);
});

test('paths are normalised, .. is refused, and data prefixes are allowed', () => {
  expect(normalizePath('//usr/./bin//curl')).toBe('/usr/bin/curl');
  expect(normalizePath('~/spool/x')).toBe('$HOME/spool/x');
  expect(findUnlisted('//usr/./bin//curl')).toEqual([]);
  expect(findUnlisted('/usr/bin//awk')).toEqual(['/usr/bin/awk']);
  expect(findUnlisted('/usr/bin/../bin/git')).toEqual(['/usr/bin/../bin/git (has ..)']);
  expect(findUnlisted('/x/../usr/bin/curl')).toEqual(['/x/../usr/bin/curl (has ..)']);
  expect(findUnlisted('/opt/homebrew/bin/jq /Applications/X /System/x /Library/x ~/x $HOME/x ${HOME}/x')).toEqual(
    ['/opt/homebrew/bin/jq', '/Applications/X', '/System/x', '/Library/x', '$HOME/x', '$HOME/x', '$HOME/x']);
  expect(findUnlisted([
    '/usr/local/libexec/wideawake/settings /usr/local/libexec/wideawake', '/Library/LaunchAgents/a.plist',
    '--cacert /etc/ssl/cert.pem', '/var/empty',
    'PATH=/usr/bin:/bin:/usr/sbin:/sbin', '${0:A:h}/settings', 'https://example.test/mac/waiting',
    '/sbin/sha256 /usr/bin/mktemp /bin/test',
  ].join(' '))).toEqual([]);
  expect(findUnlisted('/usr/bin/shasum')).toEqual(['/usr/bin/shasum']);
  // no home-folder literal is allowed, and every root is checked
  expect(findUnlisted('~/spool/x $HOME/spool/y ${HOME}/z')).toEqual(['$HOME/spool/x', '$HOME/spool/y', '$HOME/z']);
  expect(findUnlisted('/tmp/jq /private/tmp/x/jq /Users/Shared/bin/jq /Volumes/x/bin/jq /var/tmp/jq /etc/x')).toEqual(
    ['/tmp/jq', '/private/tmp/x/jq', '/Users/Shared/bin/jq', '/Volumes/x/bin/jq', '/var/tmp/jq', '/etc/x']);
  expect(findUnlisted('/u""sr/bin/awk')).toEqual(['/u""sr/bin/awk (quote or backslash)']);
  expect(findUnlisted('/usr/b\\in/awk')).toEqual(['/usr/b\\in/awk (quote or backslash)']);
});

const tracked = (p: string) => spawnSync('/usr/bin/git', ['ls-files', '--error-unmatch', p], { encoding: 'utf8' }).status === 0;
test.each(ZSH_FILES)('%s, once built, is in MUST_EXIST', (p) => {
  if (!tracked(p)) return;
  expect(MUST_EXIST).toContain(p);
});

test('path or PATH may not be set again after path=()', () => {
  for (const l of ['path=(/usr/bin)', 'path+=/bin', 'PATH=/usr/bin:/bin', 'export PATH=/bin', 'typeset -x PATH=/bin']) {
    expect(checkInstalled(root({ 'mac/courier/wake': '#!/bin/zsh -f\npath=()\n' + l + '\n' }))).toContain('mac/courier/wake: sets path or PATH after path=()');
  }
  expect(checkInstalled(root({ 'mac/courier/wake': '#!/bin/zsh -f\npath=()\n/usr/bin/env -i PATH=/usr/bin:/bin /bin/zsh -f x\n' }))).toEqual([]);
});

test('zsh substitution slashes and comment prose are not paths', () => {
  expect(findUnlisted('t=${t//"${A[i]}"/"${B[i]}"}')).toEqual([]);
  expect(checkInstalled(root({ 'mac/courier/wake': '#!/bin/zsh -f\npath=()\n# GET /mac/messages\n' }))).toEqual([]);
});

const CALL = 'node scripts/installed-files.ts';

test('scripts/check calls the entry point exactly once, as written here', () => {
  const lines = readFileSync(join(import.meta.dirname, 'check'), 'utf8').split('\n');
  expect(lines.filter((l) => l.includes('installed-files'))).toEqual([CALL]);
});

test('the entry point, run as scripts/check runs it in a git tree, names a missing MUST_EXIST script', () => {
  const tree = root({ 'adapters/example-adapter/deploy/mac/settings': 'uid=1\n' });
  mkdirSync(join(tree, 'scripts'));
  copyFileSync(join(import.meta.dirname, 'installed-files.ts'), join(tree, 'scripts', 'installed-files.ts'));
  spawnSync('/usr/bin/git', ['init', '-q'], { cwd: tree });
  const r = spawnSync('/bin/sh', ['-c', CALL], { cwd: tree, encoding: 'utf8', env: { ...process.env, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` } });
  expect(r.status).not.toBe(0);
  expect(MUST_EXIST.length).toBeGreaterThan(0);
  for (const p of MUST_EXIST) expect(r.stderr).toContain(`${p}: missing`);
});
