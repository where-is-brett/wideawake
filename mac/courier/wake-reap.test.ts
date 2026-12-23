import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runZsh } from './harness.ts';

// Two sides can stop the program: the read loop at the deadline, and the watchdog. Each also has the
// other to stop: the script stops the watchdog once the program is reaped. Under load either side can
// come second and find its target already ended and reaped by the shell, so its kill fails with
// "no such process". That message must go nowhere: on a closed standard error zsh marks standard error
// failed and, after the last command, prints "write error" and exits 1; on an open one it is stray text.
// Here each late order is made certain by wrapping commands of the script (`wait`, or `kill` and
// `zselect`) so that the script goes on only after the shell has reaped the other side's target.

const script = join(import.meta.dirname, 'wake');
const TABLE_LINE = 'readonly ENV=/usr/bin/env ID=/usr/bin/id LIMIT=120';
const NAME = 'Product lead session';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// The program: 'closed' closes its output at once and keeps running; 'sleep' keeps its output open and runs on.
const PROGRAM = {
  closed: '#!/bin/sh\nexec >&- 2>&-\nexec sleep 200\n',
  sleep: '#!/bin/sh\nexec sleep 200\n',
};

// pid and wd are run_claude's locals, seen in these wrappers through zsh's dynamic scope.
// Polls (at most 10 s) until the process in $1 has ended and the shell's child handler has reaped it.
const GONE = (marker: string) => [
  'gone() {',
  '  local n=0',
  '  while builtin kill -0 $1 2>/dev/null && (( ++n <= 1000 )); do builtin zselect -t 1; done',
  `  builtin kill -0 $1 2>/dev/null || print -r -- reaped >> '${marker}'`,
  '}',
  `stopped_by() { print -r -- $1 >> '${marker}-by' }`,
];
// Once the program is reaped, the script goes on only after the watchdog has ended and been reaped too.
const LATE_STOP_OF_WATCHDOG = [
  'wait() {',
  '  setopt local_options no_err_return no_unset',
  '  builtin wait "$@"',
  '  local r=$?',
  '  if [[ $# == 1 && $1 == ${pid-} && -n ${wd-} ]]; then gone $wd; fi',
  '  return $r',
  '}',
];
// The read loop's wait for output runs out at once, so the end of the output, which the watchdog's kill brings, can
// never come before it. The loop's kill of the program is then held until the watchdog has killed it and it is reaped.
// The watchdog runs in a subshell: its own kill is not held, and is noted when it finds the program still there.
const LATE_DEADLINE_KILL = [
  'zselect() {',
  '  if (( ${argv[(I)-r]} > 0 )); then return 1; fi',
  '  builtin zselect "$@"',
  '}',
  'kill() {',
  '  setopt local_options no_err_return no_unset',
  '  if [[ -n ${pid-} && "$*" == "-KILL $pid" ]]; then',
  '    if (( ZSH_SUBSHELL == 0 )); then gone $pid; elif builtin kill -0 $pid 2>/dev/null; then stopped_by watchdog; fi',
  '  fi',
  '  builtin kill "$@"',
  '}',
];

function world(program: keyof typeof PROGRAM, wrappers: string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wideawake-wake-reap-')));
  roots.push(root);
  const home = join(root, 'home');
  const base = join(home, 'wideawake');
  const bin = join(root, 'bin');
  mkdirSync(join(home, '.local', 'bin'), { recursive: true });
  mkdirSync(join(bin, 'empty'), { recursive: true });
  for (const d of ['spool', 'state', 'log']) mkdirSync(join(base, d), { recursive: true, mode: 0o700 });
  copyFileSync(join(import.meta.dirname, 'empty-mcp.json'), join(bin, 'empty-mcp.json'));
  writeFileSync(join(home, '.local', 'bin', 'claude'), PROGRAM[program]);
  chmodSync(join(home, '.local', 'bin', 'claude'), 0o755);
  const text = readFileSync(script, 'utf8');
  if (text.split('\n').filter((l) => l === TABLE_LINE).length !== 1) throw new Error('program-table line not found');
  const copy = join(bin, 'wake');
  writeFileSync(copy, text.replace(TABLE_LINE, TABLE_LINE.replace('LIMIT=120', 'LIMIT=2')));
  chmodSync(copy, 0o755);
  const settings = join(bin, 'settings');
  writeFileSync(settings, `${[
    `uid=${process.getuid!()}`, 'user=tester', `home=${home}`, `base=${base}`, 'host=dashboard.example.test', `claude=${home}/.local/bin/claude`,
  ].join('\n')}\n`);
  chmodSync(settings, 0o644);
  writeFileSync(join(base, 'spool', 'lead'), `name=${NAME}\nquiet=0\n`);
  writeFileSync(join(base, 'spool', 'flag'), '');
  const marker = join(root, 'reaped');
  const driver = join(root, 'driver');
  writeFileSync(driver, [`source '${copy}'`, ...GONE(marker), ...wrappers, 'run', ''].join('\n'));
  return {
    run() { return runZsh(driver, [], { path: '/usr/bin:/bin', home, cwd: root }); },
    reaped() { return existsSync(marker) ? readFileSync(marker, 'utf8') : ''; },
    stoppedBy() { return existsSync(`${marker}-by`) ? readFileSync(`${marker}-by`, 'utf8') : ''; },
    log() { return readFileSync(join(base, 'log', 'wake.log'), 'utf8'); },
  };
}

describe('the watchdog already reaped when the script stops it', () => {
  it('the run still ends cleanly: exit 0, nothing on standard error, run=timeout', () => {
    const w = world('closed', LATE_STOP_OF_WATCHDOG);
    const r = w.run();
    expect(w.reaped()).toBe('reaped\n');
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.log()).toMatch(/ lead=ok sent=unknown waited=\d+ run=timeout seconds=\d+\n$/);
  }, 60_000);
});

describe('the two kills of the program at the limit, in either order', () => {
  it('the watchdog fires after the read loop has killed the program and it is reaped: nothing on standard error', () => {
    const w = world('sleep', LATE_STOP_OF_WATCHDOG);
    const r = w.run();
    expect(w.reaped()).toBe('reaped\n');
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.log()).toMatch(/ lead=ok sent=unknown waited=\d+ run=timeout seconds=\d+\n$/);
  }, 60_000);

  it('the read loop reaches the deadline after the watchdog has killed the program and it is reaped: nothing on standard error', () => {
    const w = world('sleep', LATE_DEADLINE_KILL);
    const r = w.run();
    expect(w.stoppedBy()).toBe('watchdog\n');
    expect(w.reaped()).toBe('reaped\n');
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.log()).toMatch(/ lead=ok sent=unknown waited=\d+ run=timeout seconds=\d+\n$/);
  }, 60_000);
});

// Closing standard error for a zsh builtin is the same trap: if the builtin ever prints, zsh marks standard
// error failed and the script ends with "write error" and status 1. Only an external program (named by a
// program-table variable such as $PLUTIL, or by an absolute path) may run with standard error closed;
// a builtin sends its message to /dev/null instead.
const SEPARATORS = /\$\(|\|\||&&|\||;|\{ |\( |\bcoproc\s/;
function closedStderrCommands(text: string) {
  const found: Array<{ line: number; word: string }> = [];
  text.split('\n').forEach((l, i) => {
    if (/^\s*#/.test(l)) return;
    for (let at = l.indexOf('2>&-'); at !== -1; at = l.indexOf('2>&-', at + 1)) {
      const pieces = l.slice(0, at).split(SEPARATORS);
      const simple = pieces[pieces.length - 1]!.trim().replace(/^(?:!\s+)?(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*/, '');
      found.push({ line: i + 1, word: simple.split(/\s+/)[0] ?? '' });
    }
  });
  return found;
}
const external = (word: string) => /^\$[A-Z][A-Z_]*$/.test(word) || /^\/[A-Za-z0-9._/-]+$/.test(word);

describe('no zsh builtin runs with standard error closed', () => {
  it('the scan tells a builtin from an external program', () => {
    const words = closedStderrCommands([
      '  kill $wd 2>&-',
      '  [[ -z $x ]] || syswrite -o $FI -- $x 2>&-',
      '  out=$($PLUTIL -extract $2 raw -o - $1 2>&- && print -rn -- X) || return 1',
      '  $PLUTIL -remove $k -o - $src 2>&- | $PLUTIL -convert json -o - - 2>&-',
      '  coproc $SECURITY find-generic-password -w x 2>&-',
      '  [[ $($ID -u 2>&-) == $S_UID ]] || return 0',
      '  ( zselect -t 1; print -r -- x 2>&- ) &',
      '  # a comment: kill $wd 2>&-',
    ].join('\n')).map((f) => `${f.line}:${f.word}:${external(f.word)}`);
    expect(words).toEqual(['1:kill:false', '2:syswrite:false', '3:$PLUTIL:true', '4:$PLUTIL:true', '4:$PLUTIL:true', '5:$SECURITY:true', '6:$ID:true', '7:print:false']);
  });

  for (const name of ['wake', 'courier']) {
    it(`${name}: every command with standard error closed is an external program`, () => {
      const found = closedStderrCommands(readFileSync(join(import.meta.dirname, name), 'utf8'));
      expect(found.length).toBeGreaterThan(0);
      expect(found.filter((f) => !external(f.word)).map((f) => `${name}:${f.line}: ${f.word}`)).toEqual([]);
    });
  }
});

// A stricter scan of the same rule. It also catches the other spellings of a closed standard error (2<&-, 2>& -),
// takes a lone & as a separator (a builtin after it is a builtin), and accepts only the program-table names the
// script itself defines as an absolute path.
const SEPARATORS_2 = /\$\(|\|\||&&|\||;|\{ |\( |(?<![&>0-9])&(?![&>])|\bcoproc\s/;
const CLOSED = /2\s*[<>]&\s*-/g;
function closedStderr(text: string) {
  const found: Array<{ line: number; word: string }> = [];
  text.split('\n').forEach((l, i) => {
    if (/^\s*#/.test(l)) return;
    for (const m of l.matchAll(CLOSED)) {
      const pieces = l.slice(0, m.index).split(SEPARATORS_2);
      const simple = pieces[pieces.length - 1]!.trim().replace(/^(?:!\s+)?(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*/, '');
      found.push({ line: i + 1, word: simple.split(/\s+/)[0] ?? '' });
    }
  });
  return found;
}
function definedPrograms(text: string): Set<string> {
  const names = new Set<string>();
  for (const l of text.split('\n')) {
    if (!l.startsWith('readonly ')) continue;
    for (const m of l.matchAll(/\b([A-Z][A-Z_]*)=(\/[A-Za-z0-9._/-]+)(?=\s|$)/g)) names.add(m[1]!);
  }
  return names;
}
const externalIn = (word: string, defined: Set<string>) =>
  (/^\$[A-Z][A-Z_]*$/.test(word) && defined.has(word.slice(1))) || /^\/[A-Za-z0-9._/-]+$/.test(word);

describe('the stricter scan for a builtin with standard error closed', () => {
  const sample = [
    'readonly CURL=/usr/bin/curl SECURITY=/usr/bin/security',
    'readonly SEND_TOOL=SendMessage',
    '  kill $wd 2<&-',
    '  print -r -- x 2>& -',
    '  sleep 1 & kill $x 2>&-',
    '  $CURL -q x 2>&-',
    '  $CURL -q x 2<&-',
    '  $UPPER foo 2>&-',
    '  $SEND_TOOL foo 2>&-',
    '  /usr/bin/id 2>& -',
    '  print x >&2 && $CURL y 2>&-',
    '  # kill $wd 2<&-',
  ].join('\n');

  it('tells each spelling, a builtin after a lone &, and a name the script does not define', () => {
    const defined = definedPrograms(sample);
    expect([...defined].sort()).toEqual(['CURL', 'SECURITY']);
    const verdict = closedStderr(sample).map((f) => `${f.line}:${f.word}:${externalIn(f.word, defined)}`);
    expect(verdict).toEqual([
      '3:kill:false', '4:print:false', '5:kill:false', '6:$CURL:true', '7:$CURL:true', '8:$UPPER:false', '9:$SEND_TOOL:false', '10:/usr/bin/id:true', '11:$CURL:true',
    ]);
  });

  for (const name of ['wake', 'courier']) {
    it(`${name}: every command with standard error closed is an external program from its own table`, () => {
      const text = readFileSync(join(import.meta.dirname, name), 'utf8');
      const defined = definedPrograms(text);
      expect(defined.size).toBeGreaterThan(0);
      const found = closedStderr(text);
      expect(found.length).toBeGreaterThan(0);
      expect(found.filter((f) => !externalIn(f.word, defined)).map((f) => `${name}:${f.line}: ${f.word}`)).toEqual([]);
    });
  }
});
