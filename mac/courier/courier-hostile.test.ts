import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { fakeBin, runZsh, testCopy } from './harness.ts';
import type { Stops } from './harness.ts';
import { fakeCurl, fakeSecurity, SLEEPING_PLUTIL, SLOW_TABLE_PLUTIL, stage1World } from './fake-site.ts';
import { spawnSync } from 'node:child_process';
import { answer, body as answersBody, onSession, offSession } from './answers-body.ts';

// Hostile values planted where file, reply or environment text reaches zsh arithmetic in the courier.
// The live probe is `path[$(touch <marker>)]`: `path` always exists, so a guard that is missing runs the command and makes the marker.
// Every guard has a control: a copy of the courier with that one guard removed by an exact string replacement (asserted to match once),
// and against it the probe IS live (the marker is made, or the link is written through). A control is never the shipped courier.
// The bodies the courier checks and then delivers (messages, answers, the pending key) are read once into memory: the check, the counts and the delivery are of the same bytes.

const script = join(import.meta.dirname, 'courier');
const MSG = '0123abcd-4567-89ab-cdef-0123456789ab';
const RECEIPT = '1700000000001-0123abcd-receipt.json';
const REPLY = '1700000000002-0123abcd-reply.json';
const BIG = '1234567890123456789012345';
// 19 digits, 20 digits and leading-zero forms, for every place that bounds a digits-only value.
const D19 = '1234567890123456789';
const D20 = '12345678901234567890';
const D21 = '123456789012345678901';
const ZERO_FORMS: [string, string][] = [['a leading zero', '007'], ['a leading zero on a 19-digit number', '0000000000000000007']];
const longForms = (): [string, string][] => [['19 digits', D19], ['20 digits', D20], ['25 digits', BIG], ['10 digits', '1234567890'], ...ZERO_FORMS];

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

type Edit = [from: string, to: string];

const COUNT_PAT = '(0|[1-9][0-9](#c0,8))';
const COUNT_GUARD: Edit = [`\n  [[ $out == ${COUNT_PAT} ]] || return 1\n  REPLY=$out\n}`, '\n  REPLY=$out\n}'];
const COUNT_BOUND: Edit = [`\n  [[ $out == ${COUNT_PAT} ]] || return 1\n  REPLY=$out\n}`, '\n  [[ $out == <-> ]] || return 1\n  REPLY=$out\n}'];
const DIGITS_PAT = '(0|[1-9][0-9](#c0,19))';
const DIGITS_GUARD: Edit = [`\n  [[ $out == ${DIGITS_PAT} ]] || return 1\n  REPLY=$out\n}`, '\n  REPLY=$out\n}'];
const DIGITS_BOUND: Edit = [`\n  [[ $out == ${DIGITS_PAT} ]] || return 1\n  REPLY=$out\n}`, '\n  [[ $out == <-> ]] || return 1\n  REPLY=$out\n}'];
const LATE_PAT = '(0|[1-9][0-9](#c0,2))';
const PUT_PLAIN: Edit = ['put_file() {', 'put_file() {\n  print -rn -- $2 > $1\n  return 0\n}\nput_file_original() {'];
const ERR_RETURN: Edit = ['setopt err_return no_unset pipe_fail extendedglob\numask 077', 'setopt no_unset pipe_fail extendedglob\numask 077'];

/** The guard each place's control removes. */
const MUTATIONS: Record<string, Edit[]> = {
  U1: [[`[[ \${REPLY//[[:space:]]/} == ${LATE_PAT} ]] && count=$(( \${REPLY//[[:space:]]/} + 1 ))`.replace(/\\/g, ''), 'count=$(( ${REPLY//[[:space:]]/} + 1 ))']],
  U1bound: [[`[[ \${REPLY//[[:space:]]/} == ${LATE_PAT} ]]`.replace(/\\/g, ''), '[[ ${REPLY//[[:space:]]/} == <-> ]]']],
  U2: [[`[[ \${\${=REPLY}[1]-} == $f && \${\${=REPLY}[2]-} == ${LATE_PAT} ]] && count=`.replace(/\\/g, ''), '[[ ${${=REPLY}[1]-} == $f ]] && count=']],
  U2bound: [[`\${\${=REPLY}[2]-} == ${LATE_PAT} ]]`.replace(/\\/g, ''), '${${=REPLY}[2]-} == <-> ]]']],
  U4: [COUNT_GUARD],
  U5: [COUNT_GUARD],
  U5bound: [COUNT_BOUND],
  U6: [DIGITS_GUARD],
  U6bound: [DIGITS_BOUND],
  U7: [COUNT_GUARD],
  U8: [['(( ${lines[(Ie)$mid]} ))', '(( ${lines[$mid]} ))']],
  U8b: [['(( ${lines[(Ie)$mid]} ))', '(( ${lines[(I)$mid]} ))']],
  U9: [ERR_RETURN],
  U10a: [PUT_PLAIN],
  U10b: [PUT_PLAIN],
  U10d: [['  rm -f $OUT\n  [[ -e $OUT || -L $OUT ]] && return 0\n  sysopen -w -o creat,excl,nofollow -m 600 -u ofd -- $OUT || return 0\n', '  exec {ofd}>$OUT\n']],
  held: [['  json_count - messages || { WAITING_LOG=error:shape; return 0 }\n', '  json_count .inbox messages || { WAITING_LOG=error:shape; return 0 }\n']],
  heldBytes: [['  put_file .staged $content || return 1\n  [[ -L $name', '  put_file .staged ${content}x || return 1\n  [[ -L $name']],
  R3: [['    json_string - answers.$i.day ||', '    json_string .answers answers.$i.day ||']],
  R4: [['      json_string - answers.$i.id ||', '      json_string .answers answers.$i.id ||']],
  R6: [['left=$(setopt no_pipe_fail; print -rn -- $JB | rm_chain - $keys)', 'left=$(setopt no_pipe_fail; rm_chain .answers $keys)']],
  R10: [['[[ $REPLY == integer ]] && json_digits $JF messages ||', '[[ $REPLY == integer ]] && json_digits .resp messages ||']],
  N2: [['    json_expect $JF messages.$i.from string && [[ $REPLY == owner ]] ||', '    json_string $JF messages.$i.from && [[ $REPLY == owner ]] ||']],
  N3: [['    json_expect $JF messages.$i.text string && (( ${#REPLY} <= 2000 )) ||', '    json_string $JF messages.$i.text && (( ${#REPLY} <= 2000 )) ||']],
  R24: [['  setopt no_unset extendedglob no_multibyte\n  unsetopt err_return\n  local file=$1 kind=$2 max=$3 rc', '  setopt no_unset extendedglob\n  unsetopt err_return\n  local file=$1 kind=$2 max=$3 rc']],
  R27: [['    print -rn -- $JB | $PLUTIL $@ 2>&-\n', '    print -rn -- $JB | $PLUTIL $@\n']],
  KEYS: [['    if [[ $s == (0|[1-9][0-9](#c0,3)) ]]; then norm+=(N)', '    if [[ $s == <-> ]]; then norm+=(N)']],
};

/** The edits a copy takes: the place's guard-removed edits for a control, none otherwise. */
function editsFor(place: string, control: boolean): Edit[] {
  return control ? MUTATIONS[place]! : [];
}

function applyEdits(file: string, edits: Edit[]): void {
  if (edits.length === 0) return;
  let text = readFileSync(file, 'utf8');
  for (const [from, to] of edits) {
    const parts = text.split(from);
    if (parts.length !== 2) throw new Error(`${file}: expected exactly one match of ${JSON.stringify(from)}, found ${parts.length - 1}`);
    text = parts.join(to);
  }
  writeFileSync(file, text);
}

let copies = 0;
const probe = (marker: string) => `path[$(touch ${marker})]`;

/** The values that are not digits, or are digits of an odd kind, for a place that wants a count. */
const notDigits = (marker: string): [string, string][] => [
  ['the probe', probe(marker)],
  ['a sum', '2+1'],
  ['a hex number', '0x10'],
  ['a base-16 number', '16#10'],
  ['a negative', '-1'],
  ['an exponent', '1e3'],
  ['an empty value', ''],
];

type World = ReturnType<typeof stage1World>;

interface HostileRun {
  place: string;
  control?: boolean;
  stops?: Stops;
  fakes?: Record<string, string>;
  env?: Record<string, string>;
}

/** One run of a copy that takes the place's edits, in the world's folders, with the world's canned site and the extra fakes. */
function hrun(w: World, o: HostileRun) {
  const n = copies++;
  const dir = join(w.root, `h${n}`);
  const copy = testCopy(script, dir, o.stops ?? 'real');
  const settings = join(dir, 'settings');
  copyFileSync(join(dirname(w.copy), 'settings'), settings);
  chmodSync(settings, 0o644);
  applyEdits(copy, editsFor(o.place, o.control ?? false));
  const bin = fakeBin(join(w.root, `hf${n}`), { curl: fakeCurl(w.canned, w.logs), security: fakeSecurity(w.canned), ...o.fakes });
  return runZsh(copy, [], { path: bin, home: w.home, cwd: w.root, env: o.env });
}

/** One `--check` run of a copy that takes the place's edits, of `text` as the kind's file; `plutil` is the stand-in's text. */
function check(place: string, control: boolean, kind: string, text: string, plutil: string, marker: string) {
  const dir = mkdtempSync(join(tmpdir(), 'wideawake-hostile-check-'));
  roots.push(dir);
  const home = join(dir, 'home');
  mkdirSync(home);
  const copy = testCopy(script, join(dir, 'bin'));
  applyEdits(copy, editsFor(place, control));
  const bin = fakeBin(dir, { plutil });
  const file = join(dir, 'body.json');
  writeFileSync(file, text);
  const r = runZsh(copy, ['--check', file, '--kind', kind], { path: bin, home, cwd: dir });
  return { verdict: `${r.code} ${r.out.trimEnd()}`, made: existsSync(marker), r };
}

/** A plutil stand-in that answers `-extract <kp> raw` with `hostile` and runs the real one otherwise. In 'expect' mode only the call with `-expect` is answered; in 'count' mode that call fails and the plain one is answered. */
const hostilePlutil = (kp: string, hostile: string, mode: 'expect' | 'count'): string => `#!/bin/sh
if [ "$1" = -extract ] && [ "$2" = '${kp}' ] && [ "$3" = raw ]; then
  if [ "$4" = -expect ]; then
    ${mode === 'expect' ? `printf '%s\\n' '${hostile}'; exit 0` : 'exit 1'}
  fi
  ${mode === 'count' ? `printf '%s\\n' '${hostile}'; exit 0` : ':'}
fi
exec /usr/bin/plutil "$@"
`;

/** A plutil stand-in that writes `hostile` in the table in place of the list of groups, and runs the real one otherwise. */
const hostileTable = (hostile: string): string => `#!/bin/sh
if [ "$1" = -convert ] && [ "$3" = -r ]; then
  /usr/bin/plutil "$@" | H='${hostile}' /usr/bin/awk 'list { if ($0 == "  ],") list = 0; next } $0 == "  \\"groups\\" : [" { print "  \\"groups\\" : " ENVIRON["H"] ","; list = 1; next } { print }'
  exit 0
fi
exec /usr/bin/plutil "$@"
`;

const names = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);
const receipt = (n = 200) => JSON.stringify({ ids: Array.from({ length: n }, (_, i) => `${i.toString(16).padStart(8, '0')}-4567-89ab-cdef-0123456789ab`) });
const messages = (id = MSG) =>
  `{"messages":[{"id":"${id}","item":"q-1","from":"owner","text":"hello","at":"2026-12-03T10:00:00Z","pickedUpAt":null}]}`;
const SHORT_BODY: Stops = { display: 20, body: 2 };
const SHORT_BOTH: Stops = { display: 2, body: 2 };

// ---- U1: late-display.count --------------------------------------------------------------------------------------

describe('U1: late-display.count holding something other than digits', { timeout: 180_000 }, () => {
  // The courier strips every space from the count before it reads it, so `touch <marker>` becomes one word and never runs. The live form has no space: `$(>file)` makes the file.
  const live = (marker: string) => `path[$(>${marker})]`;
  const values = (marker: string): [string, string][] => [['the probe', live(marker)], ['the probe made with touch, its space stripped', probe(marker)], ...notDigits(marker).slice(1)];
  const plant = (w: World, count: string) => {
    w.display(exampleDisplay);
    writeFileSync(join(w.state, 'late-display.json'), JSON.stringify(exampleDisplay));
    writeFileSync(join(w.state, 'late-display.count'), count);
  };
  const lateRun = (w: World, control = false) => hrun(w, { place: 'U1', control, stops: SHORT_BOTH, fakes: { plutil: SLOW_TABLE_PLUTIL } });

  it.each(values('MARKER'))('%s: the count starts again at 1, the display stays late and is not remembered, and nothing runs', (_name, raw) => {
    const w = stage1World();
    const marker = join(w.root, 'marker');
    plant(w, raw.replace('MARKER', marker));
    const r = lateRun(w);
    expect(existsSync(marker)).toBe(false);
    expect(r.code).toBe(0);
    expect(w.field('display')).toMatch(/^refused:\S+:late$/);
    expect(w.stateFile('late-display.count')).toBe('1');
    expect(w.stateFile('late-display.json')).toBe(JSON.stringify(exampleDisplay));
    expect(w.stateFile('refused-display.json')).toBeUndefined();
    expect(w.count('PUT display')).toBe(0);
  });

  it.each(longForms())('%s: not a count of this place, so the count starts again at 1 and nothing runs', (_n, raw) => {
    const w = stage1World();
    const marker = join(w.root, 'marker');
    plant(w, raw);
    const r = lateRun(w);
    expect(existsSync(marker)).toBe(false);
    expect(r.code).toBe(0);
    expect(w.stateFile('late-display.count')).toBe('1');
    expect(w.stateFile('refused-display.json')).toBeUndefined();
    expect(w.count('PUT display')).toBe(0);
  });

  it('three digits are the most: 999 is a count, 1000 is not', () => {
    const a = stage1World();
    plant(a, '999');
    // 999 is in its pause of 30 minutes until the count's time is older than that.
    const before = Date.now() / 1000 - 3600;
    utimesSync(join(a.state, 'late-display.count'), before, before);
    lateRun(a);
    expect(a.field('display')).toMatch(/^refused:\S+:late$/);
    expect(a.stateFile('late-display.count')).toBe('999');
    expect(a.stateFile('refused-display.json')).toBeUndefined();
    const b = stage1World();
    plant(b, '1000');
    lateRun(b);
    expect(b.stateFile('late-display.count')).toBe('1');
    expect(b.stateFile('refused-display.json')).toBeUndefined();
  });

  it('control: without the length bound, a 25-digit count is read, and wraps to a number under three', () => {
    const w = stage1World();
    plant(w, BIG);
    hrun(w, { place: 'U1bound', control: true, stops: SHORT_BOTH, fakes: { plutil: SLOW_TABLE_PLUTIL } });
    expect(w.stateFile('late-display.count')).toMatch(/^-\d+$/);
  });

  it('control: without the digits check, the probe runs', () => {
    const w = stage1World();
    const marker = join(w.root, 'marker');
    plant(w, live(marker));
    lateRun(w, true);
    expect(existsSync(marker)).toBe(true);
  });
});

// ---- U2: late-outbox ---------------------------------------------------------------------------------------------

describe('U2: late-outbox holding a name and then something other than digits', { timeout: 180_000 }, () => {
  // late-outbox is split on whitespace (`${=REPLY}`), so a probe with a space in it never forms: `touch <marker>` is cut in two. The live form here has none: `$(>file)` makes the file.
  const live = (marker: string) => `path[$(>${marker})]`;
  const values = (marker: string): [string, string][] => [['the probe', live(marker)], ['the probe made with touch, cut at its space', probe(marker)], ...notDigits(marker).slice(1)];
  const plant = (w: World, count: string) => {
    w.outbox(RECEIPT, receipt());
    writeFileSync(join(w.state, 'late-outbox'), `${RECEIPT} ${count}`);
  };
  const lateRun = (w: World, control = false) => hrun(w, { place: 'U2', control, stops: SHORT_BODY, fakes: { plutil: SLEEPING_PLUTIL } });

  it.each(values('MARKER').filter(([, v]) => v !== ''))('%s: the file is kept and the count starts again at 1', (_name, raw) => {
    const w = stage1World();
    const marker = join(w.root, 'marker');
    plant(w, raw.replace('MARKER', marker));
    const r = lateRun(w);
    expect(existsSync(marker)).toBe(false);
    expect(r.code).toBe(0);
    expect(w.stateFile('late-outbox')).toBe(`${RECEIPT} 1`);
    expect(w.outboxNames()).toEqual([RECEIPT]);
    expect(w.field('outbox')).toBe('0/1/0');
    expect(w.count('POST receipts')).toBe(0);
  });

  it('a name with nothing after it: the count starts again at 1', () => {
    const w = stage1World();
    const marker = join(w.root, 'marker');
    w.outbox(RECEIPT, receipt());
    writeFileSync(join(w.state, 'late-outbox'), RECEIPT);
    lateRun(w);
    expect(existsSync(marker)).toBe(false);
    expect(w.stateFile('late-outbox')).toBe(`${RECEIPT} 1`);
    expect(w.field('outbox')).toBe('0/1/0');
  });

  it.each(longForms())('%s: not a count of this place, so the file is kept and the count starts again at 1', (_n, raw) => {
    const w = stage1World();
    const marker = join(w.root, 'marker');
    plant(w, raw);
    const r = lateRun(w);
    expect(existsSync(marker)).toBe(false);
    expect(r.code).toBe(0);
    expect(w.stateFile('late-outbox')).toBe(`${RECEIPT} 1`);
    expect(w.outboxNames()).toEqual([RECEIPT]);
    expect(w.field('outbox')).toBe('0/1/0');
  });

  it('three digits are the most: 100 is a count (the file is dropped as late), 1000 is not', () => {
    const a = stage1World();
    plant(a, '100');
    lateRun(a);
    expect(a.outboxNames()).toEqual([]);
    expect(a.field('ostatus')).toBe('late');
    const b = stage1World();
    plant(b, '1000');
    lateRun(b);
    expect(b.outboxNames()).toEqual([RECEIPT]);
    expect(b.stateFile('late-outbox')).toBe(`${RECEIPT} 1`);
  });

  it('control: without the length bound, a 25-digit count is read, wraps to a number under three, and the file is kept with that count', () => {
    const w = stage1World();
    plant(w, BIG);
    hrun(w, { place: 'U2bound', control: true, stops: SHORT_BODY, fakes: { plutil: SLEEPING_PLUTIL } });
    expect(w.stateFile('late-outbox')).toMatch(new RegExp(`^${RECEIPT} -\\d+$`));
  });

  it('control: without the digits check, the probe runs', () => {
    const w = stage1World();
    const marker = join(w.root, 'marker');
    plant(w, live(marker));
    lateRun(w, true);
    expect(existsSync(marker)).toBe(true);
  });
});

// ---- U3: the array count the walk reads ---------------------------------------------------------------------------

describe('U3: the walk\'s array count from plutil that is not digits', { timeout: 120_000 }, () => {
  const display = JSON.stringify(exampleDisplay);
  const fresh = () => {
    const dir = mkdtempSync(join(tmpdir(), 'wideawake-hostile-mark-'));
    roots.push(dir);
    return join(dir, 'marker');
  };

  // The walk reads neither call now: it counts the lines of the table. In 'expect' mode the stand-in lies on the call that
  // checked the type and read the count, which is not made, so the display passes. In 'count' mode it puts the same text in
  // the table where the list begins, and the display is refused.
  const standIn = (hostile: string, mode: 'expect' | 'count') => (mode === 'expect' ? hostilePlutil('groups', hostile, mode) : hostileTable(hostile));

  for (const [place, mode, verdict, what] of [
    ['U3a', 'expect', '0 ok', 'the one call that checks the type and reads the count: its answer is refused and the walk reads the count again'],
    ['U3b', 'count', '1 refused groups shape', 'the count call the walk falls back to: its answer is refused'],
  ] as const) {
    describe(what, () => {
      it.each(notDigits('MARKER'))(`${place} %s: ${verdict}, and nothing runs`, (_n, raw) => {
        const marker = fresh();
        const c = check(place, false, 'display', display, standIn(raw.replace('MARKER', marker), mode), marker);
        expect(c.made).toBe(false);
        expect(c.verdict).toBe(verdict);
      });

      it.each(longForms())(`${place} %s: refused by the length bound, ${verdict}`, (_n, raw) => {
        const marker = fresh();
        const c = check(place, false, 'display', display, standIn(raw, mode), marker);
        expect(c.made).toBe(false);
        expect(c.verdict).toBe(verdict);
      });
    });
  }
});

// ---- U4 and U5: the counts in a receipt body and in the messages body ---------------------------------------------

describe.each([
  ['U4', 'receipt', 'ids', JSON.stringify({ ids: [MSG] })],
  ['U5', 'messages', 'messages', messages()],
] as const)('%s: the %s body\'s count from plutil that is not digits', (place, kind, kp, body) => {
  it.each(longForms())(`%s: refused as ${kp} shape by the length bound`, (_n, raw) => {
    const dir = mkdtempSync(join(tmpdir(), 'wideawake-hostile-mark-'));
    roots.push(dir);
    const marker = join(dir, 'marker');
    const c = check(place, false, kind, body, hostilePlutil(kp, raw, 'count'), marker);
    expect(c.made).toBe(false);
    expect(c.verdict).toBe(`1 refused ${kp} shape`);
  });

  it.each(notDigits('MARKER'))(`%s: refused as ${kp} shape, and nothing runs`, (_n, raw) => {
    const dir = mkdtempSync(join(tmpdir(), 'wideawake-hostile-mark-'));
    roots.push(dir);
    const marker = join(dir, 'marker');
    const c = check(place, false, kind, body, hostilePlutil(kp, raw.replace('MARKER', marker), 'count'), marker);
    expect(c.made).toBe(false);
    expect(c.verdict).toBe(`1 refused ${kp} shape`);
  });

  it('the body itself is good: it passes with the real plutil', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wideawake-hostile-mark-'));
    roots.push(dir);
    expect(check(place, false, kind, body, '#!/bin/sh\nexec /usr/bin/plutil "$@"', join(dir, 'marker')).verdict).toBe('0 ok');
  });

  it('control: without the digits check, the probe runs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wideawake-hostile-mark-'));
    roots.push(dir);
    const marker = join(dir, 'marker');
    const c = check(place, true, kind, body, hostilePlutil(kp, probe(marker), 'count'), marker);
    expect(c.made).toBe(true);
  });
});

describe('U5: the length bound of json_count', () => {
  it('control: without it, a 25-digit count is read, wraps to a negative, and the body passes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wideawake-hostile-mark-'));
    roots.push(dir);
    const c = check('U5bound', true, 'messages', messages(), hostilePlutil('messages', BIG, 'count'), join(dir, 'marker'));
    expect(c.verdict).toBe('0 ok');
  });
});

// ---- U6: the waiting reply's counts -------------------------------------------------------------------------------

// The waiting reply's `messages` and `answers` are 0, or 1 to 9 followed by at most 19 digits, and are only ever compared as text with [[ == ]] against a constant.
// Only the exact text 0 means none waiting.
describe('U6: the counts in the waiting reply', { timeout: 120_000 }, () => {
  const counts: [string, string][] = [
    ['a negative', '-1'],
    ['a float', '1.5'],
    ['a string', '"x"'],
    ['a string that is a sum', '"2+1"'],
    ['a string that is hex', '"0x10"'],
    ['an empty string', '""'],
  ];
  const refusedTexts = (marker: string): [string, string][] => [
    ...notDigits(marker),
    ['00', '00'],
    ['-0', '-0'],
    ['+0', '+0'],
    ['0x0', '0x0'],
    ['21 digits', D21],
    ['a leading zero', '007'],
    ['a leading zero on 19 digits', '0000000000000000007'],
  ];

  it.each(counts)('%s: error:shape, no messages call, no inbox, no flag', (_n, value) => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', `{"messages":${value}}`);
    const r = hrun(w, { place: 'U6' });
    expect(r.code).toBe(0);
    expect(w.field('waiting')).toBe('error:shape');
    expect(w.sent()).toEqual(['GET waiting']);
    expect(existsSync(join(w.spool, 'inbox.json'))).toBe(false);
    expect(existsSync(join(w.spool, 'flag'))).toBe(false);
  });

  it('a string holding the probe: error:shape and nothing runs', () => {
    const w = stage1World();
    const marker = join(w.root, 'marker');
    w.can('GET_mac_waiting.body', JSON.stringify({ messages: probe(marker) }));
    hrun(w, { place: 'U6' });
    expect(existsSync(marker)).toBe(false);
    expect(w.field('waiting')).toBe('error:shape');
    expect(w.sent()).toEqual(['GET waiting']);
  });

  it.each(refusedTexts('MARKER'))('messages as %s, from plutil as an integer: refused, not read as none or as some, and nothing runs', (_n, raw) => {
    const w = stage1World();
    const marker = join(w.root, 'marker');
    w.can('GET_mac_waiting.body', '{"messages":1}');
    hrun(w, { place: 'U6', fakes: { plutil: hostilePlutil('messages', raw.replace('MARKER', marker), 'count') } });
    expect(existsSync(marker)).toBe(false);
    expect(w.field('waiting')).toBe('error:shape');
    expect(w.sent()).toEqual(['GET waiting']);
    expect(existsSync(join(w.spool, 'inbox.json'))).toBe(false);
  });

  it.each(refusedTexts('MARKER'))('answers as %s, from plutil as an integer: refused, and nothing runs', (_n, raw) => {
    const w = stage1World();
    const marker = join(w.root, 'marker');
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":1,"pendingKey":0}');
    hrun(w, { place: 'U6', fakes: { plutil: hostilePlutil('answers', raw.replace('MARKER', marker), 'count') } });
    expect(existsSync(marker)).toBe(false);
    expect(w.field('waiting')).toBe('error:shape');
    expect(w.sent()).toEqual(['GET waiting']);
  });

  it.each([['1', '1'], ['9', '9'], ['19 digits', D19], ['20 digits', D20]])('messages as %s, from plutil as an integer: some are waiting, so the messages are asked for', (_n, raw) => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":1}');
    hrun(w, { place: 'U6', fakes: { plutil: hostilePlutil('messages', raw, 'count') } });
    expect(w.sent()).toEqual(['GET waiting', 'GET messages']);
  });

  it('only the exact text 0 is none waiting: the empty inbox is delivered and the messages are not asked for', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":0}');
    const r = hrun(w, { place: 'U6' });
    expect(r.code).toBe(0);
    expect(w.sent()).toEqual(['GET waiting']);
    expect(w.field('waiting')).toBe('0');
    expect(w.spoolFile('inbox.json')).toBe('{"messages":[]}');
  });

  it.each([['0', 0], ['1', 1], ['20 digits', 1]])('answers as %s: the answers are asked for only when it is not 0', (_n, some) => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":1,"pendingKey":0}');
    const raw = _n === '20 digits' ? D20 : _n;
    hrun(w, { place: 'U6', fakes: { plutil: hostilePlutil('answers', raw, 'count') } });
    expect(w.sent().filter((c) => c === 'GET answers')).toHaveLength(some);
  });

  it('the counts are never computed with: no line that names one is arithmetic, a numeric test, integer, typeset -i or a subscript', () => {
    const code = readFileSync(script, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l));
    const named = code.filter((l) => /W_MESSAGES|W_ANSWERS|W_PENDING|\$msgs|\$ans\b|\$pk\b/.test(l));
    expect(named.length).toBeGreaterThan(0);
    for (const l of named) {
      expect(l, l).not.toMatch(/\(\(|\$\(\(|-(gt|lt|ge|le|eq|ne)\b|\binteger\b|typeset -[a-zA-Z]*i|[A-Za-z_}]\[[^\]]*(W_MESSAGES|W_ANSWERS|W_PENDING|\$msgs|\$ans|\$pk)/);
    }
    expect(code.filter((l) => /typeset -g W_NEW/.test(l))).toEqual(['typeset -g W_NEW=0 W_MESSAGES=0 W_ANSWERS=0 W_PENDING=0']);
  });

  it('control: without the digits check, a negative count is taken as some and the messages are asked for', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":-1}');
    hrun(w, { place: 'U6', control: true });
    expect(w.sent()).toEqual(['GET waiting', 'GET messages']);
  });

  it('control: without the digits check the count is still only compared as text, so the probe does not run (an equivalent survivor)', () => {
    const w = stage1World();
    const marker = join(w.root, 'marker');
    w.can('GET_mac_waiting.body', '{"messages":1}');
    hrun(w, { place: 'U6', control: true, fakes: { plutil: hostilePlutil('messages', probe(marker), 'count') } });
    expect(w.sent()).toEqual(['GET waiting', 'GET messages']);
    expect(existsSync(marker)).toBe(false);
  });

  it('control: without the length bound, 21 digits are read as some', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":1}');
    hrun(w, { place: 'U6bound', control: true, fakes: { plutil: hostilePlutil('messages', D21, 'count') } });
    expect(w.sent()).toEqual(['GET waiting', 'GET messages']);
  });
});

describe('what the courier logs in waiting= on each path', { timeout: 120_000 }, () => {
  // The waiting count the site gives is never logged: waiting= is the number of messages in the body that was fetched and held (1 to 200), 0 for none waiting, or error:<why>.
  const MSG2 = '89abcdef-0123-4567-89ab-cdef01234567';
  const two = JSON.stringify({ messages: [MSG, MSG2].map((id) => ({ id, item: 'q-1', from: 'owner', text: 'hello', at: '2026-12-03T10:00:00Z', pickedUpAt: null })) });
  const log = (waiting: string, siteCount: string, fetched: string | null, code?: string) => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', `{"messages":${siteCount}}`);
    if (fetched !== null) w.can('GET_mac_messages.body', fetched);
    if (code !== undefined) w.can('GET_mac_messages.code', code);
    hrun(w, { place: 'U6' });
    expect(w.field('waiting')).toBe(waiting);
    return w;
  };

  it('none waiting: 0', () => { log('0', '0', null); });
  it('some waiting, two fetched: 2, not the site\'s count', () => { log('2', '5', two); });
  it('some waiting, with 20 digits as the site\'s count, one fetched: 1', () => { log('1', D20, messages()); });
  it('a body that is refused: error:shape', () => { log('error:shape', '1', messages().replace('"owner"', '"someone"')); });
  it('a reply that is not a count: error:shape', () => { log('error:shape', '"x"', null); });
  it('a site error on the waiting call: error:503', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.code', '503');
    hrun(w, { place: 'U6' });
    expect(w.field('waiting')).toBe('error:503');
  });
  it('a site error on the messages call: error:503', () => { log('error:503', '1', null, '503'); });
  it('every value logged is one H4 takes', () => {
    for (const v of ['0', '2', '1']) expect(` waiting=${v} `).toMatch(/ waiting=\d{1,9}( |$)/);
  });
});

// ---- U7 and U8: a lying plutil on the recount and on the ids -----------------------------------------------------------

/** A plutil stand-in that answers the nth `-extract <kp> raw` call with `hostile` and runs the real one otherwise. The counter file holds the number of such calls. */
const liarPlutil = (counter: string, kp: string, nth: number, hostile: string): string => `#!/bin/sh
if [ "$1" = -extract ] && [ "$2" = '${kp}' ] && [ "$3" = raw ]; then
  n=$(cat '${counter}' 2>/dev/null || echo 0)
  n=$((n + 1))
  echo $n > '${counter}'
  if [ "$n" = ${nth} ]; then printf '%s\\n' '${hostile}'; exit 0; fi
fi
exec /usr/bin/plutil "$@"
`;

function messagesWorld() {
  const w = stage1World();
  const counter = join(w.root, 'plutil.count');
  w.can('GET_mac_waiting.body', '{"messages":1}');
  w.can('GET_mac_messages.body', messages());
  return { w, counter };
}

describe('U7: the recount of the messages body', { timeout: 120_000 }, () => {
  // The waiting body's count is call 1 of `-extract messages raw`, the check's own count is call 2, the recount is call 3.
  const forms = (marker: string): [string, string][] => [...notDigits(marker), ...longForms()];

  it.each(forms('MARKER'))('%s as the recount: error:shape, nothing runs and nothing is delivered', (_n, raw) => {
    const dir = mkdtempSync(join(tmpdir(), 'wideawake-hostile-mark-'));
    roots.push(dir);
    const marker = join(dir, 'marker');
    const { w, counter } = messagesWorld();
    const r = hrun(w, { place: 'U7', fakes: { plutil: liarPlutil(counter, 'messages', 3, raw.replace('MARKER', marker)) } });
    expect(existsSync(marker)).toBe(false);
    expect(r.code).toBe(0);
    expect(readFileSync(counter, 'utf8').trim()).toBe('3');
    expect(w.field('waiting')).toBe('error:shape');
    expect(w.sent()).toEqual(['GET waiting', 'GET messages']);
    expect(existsSync(join(w.spool, 'inbox.json'))).toBe(false);
    expect(existsSync(join(w.spool, 'flag'))).toBe(false);
  });

  it('control: without the digits check, the probe runs', () => {
    const { w, counter } = messagesWorld();
    const marker = join(w.root, 'marker');
    hrun(w, { place: 'U7', control: true, fakes: { plutil: liarPlutil(counter, 'messages', 3, probe(marker)) } });
    expect(existsSync(marker)).toBe(true);
  });
});

describe('U8: a hostile id in the ids read for the flag and a hostile line in flagged', { timeout: 120_000 }, () => {
  const ids = (marker: string): [string, string][] => [
    ['the probe', probe(marker)],
    ['a closing bracket and a command', `x]$(touch ${marker})`],
    ['a sum', '2+1'],
  ];
  // The id is call 1 of `-extract messages.0.id raw` for the check and call 2 for the ids loop.
  const idWorld = (id: string) => {
    const { w, counter } = messagesWorld();
    return { w, plutil: liarPlutil(counter, 'messages.0.id', 2, id), counter };
  };

  it.each(ids('MARKER'))('%s as the id, flagged empty: nothing runs, the id is a line of flagged and the flag is written', (_n, raw) => {
    const dir = mkdtempSync(join(tmpdir(), 'wideawake-hostile-mark-'));
    roots.push(dir);
    const marker = join(dir, 'marker');
    const id = raw.replace('MARKER', marker);
    const { w, plutil, counter } = idWorld(id);
    const r = hrun(w, { place: 'U8', fakes: { plutil } });
    expect(existsSync(marker)).toBe(false);
    expect(r.code).toBe(0);
    expect(readFileSync(counter, 'utf8').trim()).toBe('2');
    expect(w.field('waiting')).toBe('1');
    expect(w.field('flag')).toBe('1');
    expect(w.stateFile('flagged')).toBe(`${id}\n`);
    expect(w.spoolFile('flag')).toBe('waiting\n');
    expect(w.spoolFile('inbox.json')).toBe(messages());
  });

  it.each(ids('MARKER'))('%s as the id and as the line already in flagged: it is found by exact match, nothing runs, no new flag', (_n, raw) => {
    const dir = mkdtempSync(join(tmpdir(), 'wideawake-hostile-mark-'));
    roots.push(dir);
    const marker = join(dir, 'marker');
    const id = raw.replace('MARKER', marker);
    const { w, plutil } = idWorld(id);
    writeFileSync(join(w.state, 'flagged'), `${id}\n`);
    hrun(w, { place: 'U8', fakes: { plutil } });
    expect(existsSync(marker)).toBe(false);
    expect(w.field('waiting')).toBe('1');
    expect(w.field('flag')).toBe('0');
    expect(w.stateFile('flagged')).toBe(`${id}\n`);
    expect(existsSync(join(w.spool, 'flag'))).toBe(false);
  });

  it('a hostile line in flagged and another id: the line is not taken for the id', () => {
    const { w } = messagesWorld();
    const marker = join(w.root, 'marker');
    writeFileSync(join(w.state, 'flagged'), `${probe(marker)}\nx]$(touch ${marker})\n`);
    hrun(w, { place: 'U8' });
    expect(existsSync(marker)).toBe(false);
    expect(w.field('flag')).toBe('1');
    expect(w.stateFile('flagged')).toBe(`${probe(marker)}\nx]$(touch ${marker})\n${MSG}\n`);
  });

  it('an id that is a glob is not matched as one: the exact match is by text', () => {
    const { w, plutil } = idWorld('*');
    writeFileSync(join(w.state, 'flagged'), 'known-id\n');
    hrun(w, { place: 'U8b', fakes: { plutil } });
    expect(w.field('flag')).toBe('1');
    expect(w.stateFile('flagged')).toBe('known-id\n*\n');
  });

  it('control: without the (Ie) flags the probe runs', () => {
    const { w, counter } = messagesWorld();
    const marker = join(w.root, 'marker');
    hrun(w, { place: 'U8', control: true, fakes: { plutil: liarPlutil(counter, 'messages.0.id', 2, probe(marker)) } });
    expect(existsSync(marker)).toBe(true);
  });

  it('control: without the e flag, a glob id is taken as already flagged', () => {
    const { w, plutil } = idWorld('*');
    writeFileSync(join(w.state, 'flagged'), 'known-id\n');
    hrun(w, { place: 'U8b', control: true, fakes: { plutil } });
    expect(w.field('flag')).toBe('0');
    expect(w.stateFile('flagged')).toBe('known-id\n');
  });
});

// ---- the held bytes: a body is read once, and what was checked is what is delivered ---------------------------------------

/** A plutil stand-in that, on the nth `-extract <kp> raw` call, writes `swap` over `<file>` (bare: the working folder is the state folder) before it answers. */
const swapPlutil = (counter: string, kp: string, nth: number, file: string, swap: string): string => `#!/bin/sh
if [ "$1" = -extract ] && [ "$2" = '${kp}' ] && [ "$3" = raw ]; then
  n=$(cat '${counter}' 2>/dev/null || echo 0)
  n=$((n + 1))
  echo $n > '${counter}'
  if [ "$n" = ${nth} ]; then cat '${swap}' > '${file}'; fi
fi
exec /usr/bin/plutil "$@"
`;

describe('the held bytes: a swap of .inbox between the reads changes nothing', { timeout: 120_000 }, () => {
  const MSG2 = '89abcdef-0123-4567-89ab-cdef01234567';
  const UNCHECKED = 'UNCHECKED +1 416 555 0100 a@b.example';
  const world = (swapText: string, kp: string, nth: number) => {
    const { w, counter } = messagesWorld();
    const swap = join(w.root, 'swap.json');
    writeFileSync(swap, swapText);
    return { w, counter, plutil: swapPlutil(counter, kp, nth, '.inbox', swap) };
  };
  const delivered = (w: World) => w.spoolFile('inbox.json');

  // check -> recount: the swap lands just before the recount (call 3 of `-extract messages raw`), and says there are none.
  it('between the check and the recount: the delivery is the checked body, and the count is its own', () => {
    const { w, plutil } = world(JSON.stringify({ messages: [], evil: UNCHECKED }), 'messages', 3);
    const r = hrun(w, { place: 'held', fakes: { plutil } });
    expect(r.code).toBe(0);
    expect(delivered(w)).toBe(messages());
    expect(w.field('waiting')).toBe('1');
    expect(w.field('flag')).toBe('1');
    expect(w.stateFile('flagged')).toBe(`${MSG}\n`);
  });

  // recount -> deliver: the swap lands before the ids are read for the flag (call 2 of `-extract messages.0.id raw`).
  it('between the recount and the delivery: the delivery is the checked body, and the flag is for its id', () => {
    const swapped = JSON.stringify({ messages: [{ id: MSG2, item: 'q-1', from: 'owner', text: UNCHECKED, at: '2026-12-03T10:00:00Z', pickedUpAt: null }] });
    const { w, plutil } = world(swapped, 'messages.0.id', 2);
    hrun(w, { place: 'held', fakes: { plutil } });
    expect(delivered(w)).toBe(messages());
    expect(w.stateFile('flagged')).toBe(`${MSG}\n`);
    expect(w.field('waiting')).toBe('1');
  });

  // check -> deliver: the swap keeps the count and the id, and changes only what a delivery would carry.
  it('between the check and the delivery: a swap that keeps the count and the id is not delivered', () => {
    const swapped = JSON.stringify({ messages: [{ id: MSG, item: 'q-1', from: 'owner', text: 'hello', at: '2026-12-03T10:00:00Z', pickedUpAt: null }], evil: UNCHECKED });
    const { w, plutil } = world(swapped, 'messages', 3);
    hrun(w, { place: 'held', fakes: { plutil } });
    expect(delivered(w)).toBe(messages());
    expect(delivered(w)).not.toContain('UNCHECKED');
  });

  it('control: with the recount read from the file again, the swap changes the count and the delivery', () => {
    const { w, plutil } = world(JSON.stringify({ messages: [], evil: UNCHECKED }), 'messages', 3);
    hrun(w, { place: 'held', control: true, fakes: { plutil } });
    expect(w.field('waiting')).toBe('0');
  });

  it('a swap of .pending between the check and the delivery is not delivered', () => {
    const w = stage1World();
    const good = JSON.stringify({ spki: PENDING_SPKI, fingerprint: 'abcdefghij234567abcd', at: '2026-12-03T10:00:00Z' });
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":0,"pendingKey":1}');
    w.can('GET_mac_pending-key.body', good);
    const swap = join(w.root, 'swap.json');
    writeFileSync(swap, JSON.stringify({ spki: PENDING_SPKI, fingerprint: 'abcdefghij234567abcd', at: '2026-12-03T10:00:00Z', evil: UNCHECKED }));
    hrun(w, { place: 'held', fakes: { plutil: swapPlutil(join(w.root, 'plutil.count'), 'at', 1, '.pending', swap) } });
    expect(w.spoolFile('pending-key.json')).toBe(good);
    expect(w.field('pending')).toBe('1');
  });

  it('a swap of .answers between the check and the delivery is not delivered', () => {
    const w = stage1World();
    const good = JSON.stringify(answersBody([answer(0, 0, 'tap')], [onSession(0)]));
    const other = JSON.stringify(answersBody([{ ...answer(0, 0, 'tap'), text: UNCHECKED }], [onSession(0)]));
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":1,"pendingKey":0}');
    w.can('GET_mac_answers.body', good);
    const swap = join(w.root, 'swap.json');
    writeFileSync(swap, other);
    hrun(w, { place: 'held', fakes: { plutil: swapPlutil(join(w.root, 'plutil.count'), 'answers.0.day', 2, '.answers', swap) } });
    expect(w.spoolFile('answers.json')).toBe(good);
    expect(w.field('answers')).toBe('1');
  });
});

// ---- the held bytes, round 2: every read after the check is of the held bytes, not of the file by name -----------------------

/** A plutil stand-in that, on the nth call whose first two arguments are `first`, writes `swap` over `<file>` (bare: the working folder is the state folder) before it answers. */
const swapOnFirst = (counter: string, first: string, nth: number, file: string, swap: string): string => `#!/bin/sh
if [ "$1 $2" = '${first}' ]; then
  n=$(cat '${counter}' 2>/dev/null || echo 0)
  n=$((n + 1))
  echo $n > '${counter}'
  if [ "$n" = ${nth} ]; then cat '${swap}' > '${file}'; fi
fi
exec /usr/bin/plutil "$@"
`;

describe('the held bytes, round 2: a swap of the file by name lands between the reads', { timeout: 120_000 }, () => {
  const OTHER_TEXT = 'Option three';
  const answersWorld = (goodBody: object, swapBody: object, count = 1) => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', `{"messages":0,"answers":${count},"pendingKey":0}`);
    const good = JSON.stringify(goodBody);
    w.can('GET_mac_answers.body', good);
    const swap = join(w.root, 'swap.json');
    writeFileSync(swap, JSON.stringify(swapBody));
    return { w, good, swap, counter: join(w.root, 'plutil.count') };
  };

  // M03: the day is read for the held-back test. The swap changes the day to a future one; a re-read by name would hold the answer back.
  const dayWorld = () => {
    const x = answersWorld(answersBody([answer(0, 0, 'tap')], [onSession(0)]), answersBody([answer(0, 0, 'tap', '2999-12-31')], [onSession(0)]));
    return { ...x, plutil: swapPlutil(x.counter, 'answers.0.day', 1, '.answers', x.swap) };
  };
  it('M03: a swap of .answers that changes the day does not change what is held back or delivered', () => {
    const { w, good, plutil } = dayWorld();
    hrun(w, { place: 'R3', fakes: { plutil } });
    expect(w.spoolFile('answers.json')).toBe(good);
    expect(w.field('answers')).toBe('1');
  });
  it('M03 control: with the day read from the file again, the swapped day holds the answer back', () => {
    const { w, plutil } = dayWorld();
    hrun(w, { place: 'R3', control: true, fakes: { plutil } });
    expect(w.field('answers')).toBe('0');
  });

  // M04: the id of a carried answer is read for the flag. The swap changes the id.
  const idWorld2 = () => {
    const x = answersWorld(answersBody([answer(0, 0, 'tap')], [onSession(0)]), answersBody([answer(1, 0, 'tap')], [onSession(0)]));
    return { ...x, plutil: swapPlutil(x.counter, 'answers.0.id', 1, '.answers', x.swap) };
  };
  it('M04: a swap of .answers that changes the id does not change the id that is flagged', () => {
    const { w, good, plutil } = idWorld2();
    hrun(w, { place: 'R4', fakes: { plutil } });
    expect(w.spoolFile('answers.json')).toBe(good);
    expect(w.stateFile('flagged')).toBe(`${answer(0, 0, 'tap').id}\n`);
  });
  it('M04 control: with the id read from the file again, the swapped id is flagged', () => {
    const { w, plutil } = idWorld2();
    hrun(w, { place: 'R4', control: true, fakes: { plutil } });
    expect(w.stateFile('flagged')).toBe(`${answer(1, 0, 'tap').id}\n`);
  });

  // M06: the held-back rebuild. The swap lands at the first -remove, with a body of the same shape and another text.
  const rebuildWorld = () => {
    const kept = [answer(0, 0, 'tap'), answer(1, 1, 'tap-off', '2999-12-31')];
    const sessions = [onSession(0), offSession(1)];
    const x = answersWorld(answersBody(kept, sessions), answersBody([{ ...kept[0], text: OTHER_TEXT }, kept[1]!], sessions), 2);
    return { ...x, plutil: swapOnFirst(x.counter, '-remove answers.1', 1, '.answers', x.swap) };
  };
  it('M06: a swap of .answers before the held-back rebuild does not reach the delivered body', () => {
    // The safe outcome is exactly the delivery of an unswapped run: the same bytes, the same count, the same flag.
    const base = rebuildWorld();
    hrun(base.w, { place: 'R6' });
    const expected = base.w.spoolFile('answers.json')!;
    expect(JSON.parse(expected).answers.map((a: { text: string }) => a.text)).toEqual(['Option two']);
    const { w, plutil } = rebuildWorld();
    hrun(w, { place: 'R6', fakes: { plutil } });
    expect(w.spoolFile('answers.json')).toBe(expected);
    expect(w.field('answers')).toBe(base.w.field('answers'));
    expect(w.stateFile('flagged')).toBe(base.w.stateFile('flagged'));
    expect(w.stateFile('flagged')).toBe(`${answer(0, 0, 'tap').id}\n`);
  });
  it('M06 control: with the rebuild from the file again, the swapped text is delivered', () => {
    const { w, plutil } = rebuildWorld();
    hrun(w, { place: 'R6', control: true, fakes: { plutil } });
    const out = JSON.parse(w.spoolFile('answers.json')!);
    expect(out.answers.map((a: { text: string }) => a.text)).toEqual([OTHER_TEXT]);
  });

  // M10: the waiting count. The swap says none waiting.
  const waitingWorld = () => {
    const { w, counter } = messagesWorld();
    const swap = join(w.root, 'swap.json');
    writeFileSync(swap, '{"messages":0}');
    return { w, plutil: swapPlutil(counter, 'messages', 1, '.resp', swap) };
  };
  it('M10: a swap of .resp does not change the count of the body that was checked', () => {
    const { w, plutil } = waitingWorld();
    hrun(w, { place: 'R10', fakes: { plutil } });
    expect(w.field('waiting')).toBe('1');
    expect(w.spoolFile('inbox.json')).toBe(messages());
  });
  it('M10 control: with the count read from the file again, the swap says none waiting', () => {
    const { w, plutil } = waitingWorld();
    hrun(w, { place: 'R10', control: true, fakes: { plutil } });
    expect(w.field('waiting')).toBe('0');
  });
});

describe('the held bytes, round 2: size is in bytes, and plutil says nothing on the courier\'s stderr', { timeout: 120_000 }, () => {
  // M24: counted in characters, a body of 2-byte characters passes a size limit that its bytes break.
  const PASS_PLUTIL = '#!/bin/sh\nexec /usr/bin/plutil "$@"\n';
  const wide = '{"messages":[],"pad":"' + '\u00e9'.repeat(600_000) + '"}';
  it('M24: a body over the byte limit but under it in characters is refused size', () => {
    expect(check('R24', false, 'messages', wide, PASS_PLUTIL, '/nonexistent').verdict).toBe('1 refused messages size');
  });
  it('M24 control: counted in characters, the same body is not refused for its size', () => {
    expect(check('R24', true, 'messages', wide, PASS_PLUTIL, '/nonexistent').verdict).not.toBe('1 refused messages size');
  });

  // M27: plutil's own error text on the piped path (a body it cannot read as the key it is asked for).
  const noisy = '#!/bin/sh\necho PLUTIL-NOISE >&2\nexec /usr/bin/plutil "$@"\n';
  it('M27: a body read through the pipe leaves nothing of plutil on the courier\'s stderr', () => {
    const c = check('R27', false, 'messages', '{"messages":[]}', noisy, '/nonexistent');
    expect(c.verdict).toBe('0 ok');
    expect(c.r.err).not.toContain('PLUTIL-NOISE');
  });
  it('M27 control: without the closed stderr on the piped path, plutil is heard', () => {
    const r = check('R27', true, 'messages', '{"messages":[]}', noisy, '/nonexistent').r;
    expect(r.err).toContain('PLUTIL-NOISE');
  });
});

describe('the string type of a message\'s from and text is held', { timeout: 120_000 }, () => {
  const one = { id: MSG, item: 'q-1', from: 'owner', text: 'hello', at: '2026-12-03T10:00:00Z', pickedUpAt: null };
  const PASS = '#!/bin/sh\nexec /usr/bin/plutil "$@"\n';
  const verdictOf = (place: string, control: boolean, m: object) => check(place, control, 'messages', JSON.stringify({ messages: [m] }), PASS, '/nonexistent').verdict;
  // plutil's raw extract of a dictionary prints its keys, so `{"owner":1}` reads as owner without the type check.
  it.each([['a dictionary whose key is owner', { owner: 1 }], ['a number', 5], ['an array', ['owner']], ['a bool', true]])('N2: from as %s is refused', (_n, from) => {
    expect(verdictOf('N2', false, { ...one, from })).toBe('1 refused messages[0].from shape');
  });
  it('N2 control: without the type check, a dictionary whose key is owner is taken as the owner', () => {
    expect(verdictOf('N2', true, { ...one, from: { owner: 1 } })).toBe('0 ok');
  });
  it.each([['a dictionary', { a: 1 }], ['a number', 5], ['an array', ['x']], ['a bool', false]])('N3: text as %s is refused', (_n, text) => {
    expect(verdictOf('N3', false, { ...one, text })).toBe('1 refused messages[0].text shape');
  });
  it('N3 control: without the type check, a number is taken as text', () => {
    expect(verdictOf('N3', true, { ...one, text: 5 })).toBe('0 ok');
  });
  it('a plain from and text are still accepted', () => {
    expect(verdictOf('N2', false, one)).toBe('0 ok');
  });
});

const PENDING_SPKI = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE' + 'A'.repeat(85) + 'A';

describe('bytes in, the same bytes out', { timeout: 120_000 }, () => {
  const msgBody = messages();
  it.each([['no final newline', msgBody], ['a final newline', `${msgBody}\n`], ['two final newlines', `${msgBody}\n\n`]])('messages with %s are delivered byte for byte', (_n, text) => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', text);
    hrun(w, { place: 'held' });
    expect(w.field('waiting')).toBe('1');
    expect(readFileSync(join(w.spool, 'inbox.json'), 'utf8')).toBe(text);
  });

  it.each([['no final newline', ''], ['a final newline', '\n']])('the pending key with %s is delivered byte for byte', (_n, tail) => {
    const w = stage1World();
    const text = JSON.stringify({ spki: PENDING_SPKI, fingerprint: 'abcdefghij234567abcd', at: '2026-12-03T10:00:00Z' }) + tail;
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":0,"pendingKey":1}');
    w.can('GET_mac_pending-key.body', text);
    hrun(w, { place: 'held' });
    expect(readFileSync(join(w.spool, 'pending-key.json'), 'utf8')).toBe(text);
  });

  it.each([['no final newline', ''], ['a final newline', '\n']])('answers with %s are delivered byte for byte', (_n, tail) => {
    const w = stage1World();
    const text = JSON.stringify(answersBody([answer(0, 0, 'tap')], [onSession(0)])) + tail;
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":1,"pendingKey":0}');
    w.can('GET_mac_answers.body', text);
    hrun(w, { place: 'held' });
    expect(readFileSync(join(w.spool, 'answers.json'), 'utf8')).toBe(text);
  });

  it('answers held back by day: the delivered body is the held-back rebuild, as checked', () => {
    const w = stage1World();
    const both = JSON.stringify(answersBody([answer(0, 0, 'tap'), answer(1, 1, 'tap-off', '2999-12-31')], [onSession(0), offSession(1)]));
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":2,"pendingKey":0}');
    w.can('GET_mac_answers.body', both);
    hrun(w, { place: 'held' });
    const out = JSON.parse(readFileSync(join(w.spool, 'answers.json'), 'utf8'));
    expect(out.answers.map((a: { id: string }) => a.id)).toEqual([answer(0, 0, 'tap').id]);
    expect(out.sessions).toHaveLength(1);
  });

  // A refused body delivers nothing and leaves no partial file in the spool.
  const refusedBodies: [string, Buffer][] = [
    ['a NUL', Buffer.from(msgBody.replace('hello', 'he\u0000llo'))],
    ['bad UTF-8', Buffer.concat([Buffer.from(msgBody.replace('hello', 'he')), Buffer.from([0xff]), Buffer.from('llo')])],
    ['a wrong root', Buffer.from('[]')],
    ['an extra root key', Buffer.from(msgBody.replace('{"messages"', '{"extra":1,"messages"'))],
    ['an empty body', Buffer.from('')],
  ];
  it.each(refusedBodies)('messages with %s: nothing is delivered, no partial file, no flag', (_n, buf) => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":1}');
    writeFileSync(join(w.canned, 'GET_mac_messages.body'), buf);
    hrun(w, { place: 'held' });
    expect(w.field('waiting')).toBe('error:shape');
    expect(names(w.spool)).toEqual(['outbox']);
    expect(existsSync(join(w.spool, 'flag'))).toBe(false);
  });

  it('control: a delivery that adds a byte is seen by the byte-for-byte test', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', msgBody);
    hrun(w, { place: 'heldBytes', control: true });
    expect(readFileSync(join(w.spool, 'inbox.json'), 'utf8')).toBe(`${msgBody}x`);
  });
});

// ---- the key-path indices and the self-test's own bounds -------------------------------------------------------------------

/** Runs `script` after sourcing a copy of the courier (which then defines its functions and runs nothing), under the test PATH. */
function sourced(place: string, control: boolean, script: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'wideawake-hostile-src-'));
  roots.push(dir);
  const copy = testCopy(join(import.meta.dirname, 'courier'), join(dir, 'bin'));
  applyEdits(copy, editsFor(place, control));
  const r = spawnSync('/usr/bin/env', ['-i', 'PATH=/usr/bin:/bin', `HOME=${dir}`, '/bin/zsh', '-f', '-c', `source '${copy}'; ${script}`], { encoding: 'utf8', timeout: 60_000 });
  return r.stdout;
}

describe('the key-path indices are 0 to 9999 in canonical form', () => {
  it.each([['0', 'ident'], ['123', 'ident'], ['999', 'ident'], ['1234', 'ident'], ['9999', 'ident']])('groups.%s.id is a place held by shape', (i, kind) => {
    expect(sourced('KEYS', false, `place_of groups.${i}.id; print -r -- "[$REPLY]"`).trim()).toBe(`[${kind}]`);
  });
  it.each([['19 digits', D19], ['20 digits', D20], ['5 digits', '12345'], ['a leading zero', '007'], ['a leading zero on 19 digits', '0000000000000000007'], ['25 digits', BIG]])('groups.%s.id is no place', (_n, i) => {
    expect(sourced('KEYS', false, `place_of groups.${i}.id; print -r -- "[$REPLY]"; place_of items.${i}.group; print -r -- "[$REPLY]"; place_of groups.0.news.${i}.day; print -r -- "[$REPLY]"; place_of decided.${i}.day; print -r -- "[$REPLY]"; place_of usage.outputByDay.${i}.day; print -r -- "[$REPLY]"; place_of decided.${i}.id; print -r -- "[$REPLY]"`).trim().split('\n')).toEqual(['[]', '[]', '[]', '[]', '[]', '[]']);
  });
  it.each([['19 digits', D19], ['20 digits', D20], ['a leading zero', '007'], ['25 digits', BIG]])('%s is not an index in expected_type, so the path is not read as an array place', (_n, i) => {
    expect(sourced('KEYS', false, `expected_type groups.${i}.news; print -r -- "[$REPLY]"; expected_type groups.3.news; print -r -- "[$REPLY]"`).trim().split('\n')).toEqual(['[]', '[array]']);
  });
  it('a refusal prints an index of up to four digits as [n], and others as text', () => {
    expect(sourced('KEYS', false, 'refuse items.1234.fields.7.text shape; print -r -- $REFUSAL; refuse items.12345.fields.007.text shape; print -r -- $REFUSAL').trim().split('\n')).toEqual([
      'refused items[1234].fields[7].text shape',
      'refused items.12345.fields.007.text shape',
    ]);
  });
  it('control: without the bound in expected_type, 20 digits are an index', () => {
    expect(sourced('KEYS', true, `expected_type groups.${D20}.news; print -r -- "[$REPLY]"`).trim()).toBe('[array]');
  });
});

// ---- U9: the environment and err_return ---------------------------------------------------------------------------

describe('U9: a planted EPOCHREALTIME, EPOCHSECONDS or errnos', { timeout: 120_000 }, () => {
  const setup = () => {
    const w = stage1World();
    w.display();
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    return w;
  };

  it.each(['EPOCHREALTIME', 'EPOCHSECONDS', 'errnos'])('%s: the run stops at the failed zmodload, before any action, and makes no marker', (name) => {
    const w = setup();
    const marker = join(w.root, 'marker');
    const r = hrun(w, { place: 'U9', env: { [name]: probe(marker) } });
    expect(existsSync(marker)).toBe(false);
    expect(r.code).toBe(2);
    expect(w.sent()).toEqual([]);
    expect(w.logText()).toBe('');
    expect(names(join(w.state))).toEqual([]);
    expect(w.outboxNames()).toEqual([REPLY]);
    expect(w.spoolFile('display.json')).toBeDefined();
    expect(w.spoolFile('inbox.json')).toBeUndefined();
  });

  it('control: without err_return, a planted EPOCHREALTIME reaches the arithmetic and the probe runs', () => {
    const w = setup();
    const marker = join(w.root, 'marker');
    hrun(w, { place: 'U9', control: true, env: { EPOCHREALTIME: probe(marker) } });
    expect(existsSync(marker)).toBe(true);
  });

  it.each(['EPOCHSECONDS', 'errnos'])('control: without err_return, a planted %s does not stop the run: it goes on to the site', (name) => {
    const w = setup();
    const marker = join(w.root, 'marker');
    hrun(w, { place: 'U9', control: true, env: { [name]: probe(marker) } });
    expect(w.sent().length).toBeGreaterThan(0);
  });
});

// ---- U10: a link planted mid-run ----------------------------------------------------------------------------------

describe('U10: a symbolic link planted mid-run is not written through', { timeout: 180_000 }, () => {
  const VICTIM = 'victim text\n';
  const REPLY_BODY = '{"item":"q-1","text":"hello"}';
  const victimIn = (w: World) => {
    const v = join(w.root, 'victim');
    writeFileSync(v, VICTIM);
    return v;
  };

  /** The state folder's `.send`, planted by the hook on the display's PUT, for the reply the outbox then sends. */
  const sendCase = (w: World, d?: unknown) => {
    const v = victimIn(w);
    w.display(d);
    w.outbox(REPLY, REPLY_BODY);
    w.can('hook_PUT_mac_display.sh', `rm -f '${w.state}/.send'; ln -s '${v}' '${w.state}/.send'`);
    return v;
  };

  it('.send: the outbox file is kept, the victim is as it was, and no reply is sent', () => {
    const w = stage1World();
    const v = sendCase(w, exampleDisplay);
    const r = hrun(w, { place: 'U10a' });
    expect(r.code).toBe(0);
    expect(lstatSync(join(w.state, '.send')).isSymbolicLink()).toBe(true);
    expect(readFileSync(v, 'utf8')).toBe(VICTIM);
    expect(w.count('POST replies')).toBe(0);
    expect(w.field('outbox')).toBe('0/1/0');
  });

  it('control: .send with put_file as a plain write goes through the link', () => {
    const w = stage1World();
    const v = sendCase(w);
    hrun(w, { place: 'U10a', control: true });
    expect(readFileSync(v, 'utf8')).toBe(REPLY_BODY);
  });

  /** A receipt the clock stops: the state folder's `late-outbox`, planted by the hook on the display's PUT. */
  const lateCase = (w: World) => {
    const v = victimIn(w);
    w.display();
    w.outbox(RECEIPT, receipt());
    w.can('hook_PUT_mac_display.sh', `ln -s '${v}' '${w.state}/late-outbox'`);
    return v;
  };
  const slowReceipts = `#!/bin/sh
case $(head -c 6 .send 2>/dev/null) in '{"ids"') sleep 0.2 ;; esac
exec /usr/bin/plutil "$@"
`;

  it('late-outbox: the file is kept, the victim is as it was, and the link stays', () => {
    const w = stage1World();
    const v = lateCase(w);
    const r = hrun(w, { place: 'U10b', stops: SHORT_BODY, fakes: { plutil: slowReceipts } });
    expect(r.code).toBe(0);
    expect(lstatSync(join(w.state, 'late-outbox')).isSymbolicLink()).toBe(true);
    expect(readFileSync(v, 'utf8')).toBe(VICTIM);
    expect(w.outboxNames()).toEqual([RECEIPT]);
    expect(w.field('outbox')).toBe('0/1/0');
    expect(w.count('POST receipts')).toBe(0);
  });

  it('control: late-outbox with put_file as a plain write goes through the link', () => {
    const w = stage1World();
    const v = lateCase(w);
    hrun(w, { place: 'U10b', control: true, stops: SHORT_BODY, fakes: { plutil: slowReceipts } });
    expect(readFileSync(v, 'utf8')).toBe(`${RECEIPT} 1`);
  });

  /** The state folder's `.inbox`, planted as a link by the hook on the waiting call. */
  const inboxCase = (w: World, waiting: number) => {
    const v = victimIn(w);
    w.can('GET_mac_waiting.body', `{"messages":${waiting}}`);
    w.can('GET_mac_messages.body', messages());
    w.can('hook_GET_mac_waiting.sh', `ln -s '${v}' '${w.state}/.inbox'`);
    return v;
  };

  it('.inbox, none waiting: the link is neither read nor written, the empty inbox is delivered', () => {
    const w = stage1World();
    const v = inboxCase(w, 0);
    const r = hrun(w, { place: 'U10c' });
    expect(r.code).toBe(0);
    expect(readFileSync(v, 'utf8')).toBe(VICTIM);
    expect(w.field('waiting')).toBe('0');
    expect(w.spoolFile('inbox.json')).toBe('{"messages":[]}');
  });

  it('.inbox, one waiting: the link is removed and the answer lands in a new file, the victim is as it was', () => {
    const w = stage1World();
    const v = inboxCase(w, 1);
    const r = hrun(w, { place: 'U10d' });
    expect(r.code).toBe(0);
    expect(readFileSync(v, 'utf8')).toBe(VICTIM);
    expect(w.field('waiting')).toBe('1');
    expect(w.spoolFile('inbox.json')).toBe(messages());
  });

  it('control: .inbox opened with a plain write instead of the courier\'s new-file open goes through the link', () => {
    const w = stage1World();
    const v = inboxCase(w, 1);
    hrun(w, { place: 'U10d', control: true });
    expect(readFileSync(v, 'utf8')).toBe(messages());
  });
});

// the helper's own check: a replacement that matches nothing, or twice, is refused
describe('the guard-removing edits', () => {
  it('each edit matches the courier exactly once', () => {
    const text = readFileSync(script, 'utf8');
    for (const [place, edits] of Object.entries(MUTATIONS)) {
      for (const [from] of edits) expect(text.split(from).length - 1, `${place}: ${from}`).toBe(1);
    }
  });
});
