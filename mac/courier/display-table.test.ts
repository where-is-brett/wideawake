import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { SLOW_TABLE_PLUTIL, stage1World } from './fake-site.ts';
import { fakeBin, passThroughPlutil, runZsh, testCopy } from './harness.ts';
import { smallDisplay } from './small-display.ts';

// The courier reads a display's places from one start of `plutil`: the whole file written out again, one element a line.
const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-display-table-'));
const home = join(dir, 'home');
mkdirSync(home);
// The shared copy has the clock lifted. The cases that assert "late" run copies of their own.
const copy = testCopy(script, join(dir, 'bin'), 'lifted');
const real = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
function put(content: unknown): string {
  const file = join(dir, `f${n++}.json`);
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
  return file;
}
function check(file: string, path = real): string {
  const r = runZsh(copy, ['--check', file, '--kind', 'display'], { path, home, cwd: dir });
  return `${r.code} ${r.out.trimEnd()}${r.err}`;
}
const verdict = (content: unknown) => check(put(content));

/** A check through a `plutil` that logs its starts, one a line. */
function counted(content: unknown, plutil?: (log: string) => string) {
  const log = join(dir, `starts${n++}.log`);
  const bin = fakeBin(join(dir, `counted${n++}`), { plutil: (plutil ?? passThroughPlutil)(log) });
  const out = check(put(content), bin);
  return { out, starts: readFileSync(log, 'utf8').split('\n').filter((l) => l !== '') };
}

// The display's table and the courier's sample are both given to `plutil` by a pipe, so a stand-in reads what it is given
// and tells the sample by how it begins.
const READ = `in=$(cat)\n  case $in in '{"a":['*) sample=yes ;; *) sample=no ;; esac`;

/** A `plutil` stand-in that passes what it writes for the display's table through `filter`; with `sample`, the courier's own sample too. */
const spoil = (filter: string, o: { sample?: boolean; log?: string } = {}) => `#!/bin/sh
${o.log === undefined ? '' : `printf '%s\\n' "$*" >> '${o.log}'\n`}if [ "$1" = -convert ] && [ "$3" = -r ]; then
  ${READ}
${o.sample ? '' : `  if [ $sample = yes ]; then printf '%s' "$in" | /usr/bin/plutil "$@"; exit; fi\n`}  printf '%s' "$in" | /usr/bin/plutil "$@" | ${filter}
  exit 0
fi
exec /usr/bin/plutil "$@"
`;
const spoiled = (content: unknown, filter: string) => counted(content, (log) => spoil(filter, { log }));

type Loose = Record<string, any>;
const example = (): Loose => structuredClone(exampleDisplay) as unknown as Loose;

/** The places the walk counts: every value below the root but `format`. */
function places(d: unknown): number {
  const count = (v: unknown): number => (typeof v === 'object' && v !== null ? Object.values(v).reduce<number>((a, x) => a + count(x), 1) : 1);
  return Object.entries(d as Loose).reduce((a, [k, v]) => (k === 'format' ? a : a + count(v)), 0);
}

/** A display of 4,978 places with 158 nulls. */
function big(): Loose {
  const d = example();
  d.decided = Array.from({ length: 156 }, (_, i) => ({ id: `d-${i}`, group: null, text: 'He said "yes",\nthen no / later.', day: '2026-12-01' }));
  const group = (i: number) => ({ ...structuredClone(exampleDisplay.groups[0]!), id: `g-${i}`, working: 'A plain line of a usual length, for the page.' });
  d.groups = [];
  while (places(d) < 4_900) d.groups.push(group(d.groups.length));
  const stages: string[] = d.groups[0].track.stages;
  while (places(d) < 4_978) stages.push('One more stage');
  return d;
}

/** A plan as large as the format allows in its number of entries. */
function largestPlan(): Loose {
  const list = <T>(length: number, one: (i: number) => T) => Array.from({ length }, (_, i) => one(i));
  const d = example();
  d.format = 2;
  d.plan = {
    now: {
      id: 'now-1',
      title: 'First stage',
      done: 1,
      total: 40,
      short: 'First',
      pieces: list(40, (i) => ({ id: `piece-${i}`, title: 'A piece', group: i % 2 ? 'alpha' : null, state: 'done', day: i % 2 ? '2026-12-01' : null, waits: list(10, (w) => `q-${w}`) })),
    },
    next: list(20, (i) => ({ id: `next-${i}`, title: 'A next step' })),
    later: list(20, () => 'A later step'),
    past: list(20, (i) => ({ id: `past-${i}`, title: 'A past step', day: '2026-11-30' })),
    asks: list(10, (i) => `q-${i}`),
  };
  return d;
}

describe('the starts of plutil', () => {
  it.each([
    ['the example display', example, 13],
    ['the largest plan', largestPlan, 23],
    ['a display of 4,978 places with 158 nulls', big, 13],
  ])('%s passes with exactly the fixed number', (_what, make, starts) => {
    const r = counted(make());
    expect(r.out).toBe('0 ok');
    expect(r.starts).toHaveLength(starts);
  }, 300_000);

  it('the big display is what it says', () => {
    const d = big();
    expect(places(d)).toBe(4_978);
    expect(JSON.stringify(d).split(':null').length - 1).toBe(158);
  });

  it('passes 4,978 places in under 10 seconds', () => {
    const file = put(big());
    const t0 = Date.now();
    expect(check(file)).toBe('0 ok');
    const took = Date.now() - t0;
    console.log(`4,978 places: ${took} ms`);
    if (process.env.WIDEAWAKE_QUIET === '1') expect(took).toBeLessThan(10_000);
  }, 300_000);

  it('never asks for the list of groups', () => {
    const r = counted(example());
    expect(r.out).toBe('0 ok');
    expect(r.starts.filter((l) => l.startsWith('-extract groups raw'))).toEqual([]);
  }, 60_000);
});

const EMAIL = 'x@y.z';
const PHONE = '202 555 0143';
const WIDE_EMAIL = 'x\uff20y.z';
const WIDE_PHONE = '\uff12\uff10\uff12 555 0143';
/** The phone number with its spaces replaced. */
const apart = (by: string) => (hit: string) => hit.replaceAll(' ', by);
/** [what the address or number is behind, rule, what is hidden, the text around it] */
const HIDDEN: [string, 'email' | 'phone', string, (hit: string) => string][] = [
  ['a quotation mark', 'email', EMAIL, (h) => `say "${h}" now`],
  ['a quotation mark before a number', 'phone', PHONE, (h) => `say "${h}" now`],
  ['a slash', 'phone', PHONE, (h) => `a/${h}`],
  ['a slash after it', 'email', EMAIL, (h) => `${h}/path`],
  ['a line break', 'phone', PHONE, (h) => `a\n${h}`],
  ['a line break before an address', 'email', EMAIL, (h) => `q\n${h}`],
  ['a tab', 'email', EMAIL, (h) => `a\t${h}`],
  ['line breaks inside it', 'phone', PHONE, apart('\n')],
  ['tabs inside it', 'phone', PHONE, apart('\t')],
  ['a backslash', 'email', EMAIL, (h) => `a\\${h}`],
  ['two backslashes', 'email', EMAIL, (h) => `\\\\${h}`],
  ['a backslash and the letter n', 'email', EMAIL, (h) => `q\\n${h}`],
  ['a comma at the end', 'email', EMAIL, (h) => `${h},`],
  ['a quotation mark and a comma at the end', 'email', EMAIL, (h) => `${h}",`],
  ['a backslash at the end', 'email', EMAIL, (h) => `${h}\\`],
  ['a backslash and a quotation mark at the end', 'phone', PHONE, (h) => `${h}\\"`],
  ['a brace at the start', 'email', EMAIL, (h) => `{${h}`],
  ['a closing brace and a comma', 'phone', PHONE, (h) => `}, ${h}`],
  ['a control character', 'email', EMAIL, (h) => `a\u0001${h}`],
  ['a carriage return', 'phone', PHONE, (h) => `a\r${h}`],
  ['wide digits', 'phone', WIDE_PHONE, (h) => h],
  ['a wide at sign', 'email', WIDE_EMAIL, (h) => h],
  ['a line separator', 'phone', PHONE, (h) => `a\u2028${h}`],
];
const withText = (text: string) => {
  const d = example();
  d.items[0].fields[0].text = text;
  return d;
};

describe('a text is screened as the text it is', () => {
  it('has 23 cases', () => expect(HIDDEN).toHaveLength(23));

  it.each(HIDDEN)('behind %s: refused as %s, and passes without it', (_what, rule, hit, around) => {
    expect(verdict(withText(around(hit)))).toBe(`1 refused items[0].fields[0].text ${rule}`);
    expect(verdict(withText(around('a b c')))).toBe('0 ok');
  }, 60_000);

  it.each([
    ['a control character', `a\u0001 ${EMAIL}`],
    ['more than 2,000 characters and a backslash', `\\${'a'.repeat(2_000)} ${EMAIL}`],
  ])('with %s is asked of plutil, one start more', (_what, text) => {
    const r = counted(withText(text));
    expect(r.out).toBe('1 refused items[0].fields[0].text email');
    expect(r.starts).toContainEqual(expect.stringContaining('-extract items.0.fields.0.text raw'));
  }, 60_000);

  it('of 2,000 characters as plutil writes it, with a backslash, is not asked', () => {
    const r = counted(withText(`${'a'.repeat(1_998)}\\`));
    expect(r.out).toBe('0 ok');
    expect(r.starts).toHaveLength(13);
  }, 60_000);

  it.each(['{', '}', '[', ']', 'null', '', ',', '"', '\\'])('that is only %j passes', (text) => {
    expect(verdict(withText(text))).toBe('0 ok');
  });
});

describe('a key that is not letters', () => {
  it.each([
    ['holds a quotation mark, a colon and a brace', 'a" : {'],
    ['holds a dot', 'id.x'],
    ['holds a line break', 'a\nb'],
    ['is empty', ''],
    ['is 41 letters', 'a'.repeat(41)],
  ])('%s: its dictionary is refused, and nothing in it is taken for another place', (_what, key) => {
    for (const value of [EMAIL, { id: EMAIL }, [EMAIL, [PHONE]], {}, []]) {
      const d = example();
      d.groups[0] = { [key]: value, ...d.groups[0] };
      expect(verdict(d)).toBe('1 refused groups[0] shape');
      const after = example();
      after.groups[0][key] = value;
      expect(verdict(after)).toBe('1 refused groups[0] shape');
    }
  }, 60_000);

  it('a key of 40 letters is a key', () => {
    const d = example();
    d.groups[0]['a'.repeat(40)] = EMAIL;
    expect(verdict(d)).toBe(`1 refused groups[0].${'a'.repeat(40)} email`);
  });

  it('two keys that differ only in case are two places', () => {
    const d = example();
    d.groups[0].other = 'fine';
    d.groups[0].Other = EMAIL;
    expect(verdict(d)).toBe('1 refused groups[0].Other email');
  });
});

describe('numbers, line breaks and NUL', () => {
  const base = JSON.stringify(exampleDisplay);
  const swap = (from: string, to: string) => {
    const at = base.indexOf(from);
    if (at < 0) throw new Error(`no ${from}`);
    return base.slice(0, at) + to + base.slice(at + from.length);
  };
  const input = (v: string) => swap('"input":1000', `"input":${v}`);
  const text = (v: string) => swap('"Is the footer text final?"', `"${v}"`);

  it.each(['1.0', '9007199254740993', '18446744073709551615', '18446744073709551616', '0.1', '1e-7', '1e22', '1.5e300'])('%s passes at a number\'s place', (v) => {
    expect(verdict(input(v))).toBe('0 ok');
  });

  it.each(['1e400', 'NaN', '007'])('%s refuses the display', (v) => {
    expect(verdict(input(v))).toBe('1 refused display shape');
  });

  it.each(['0.2025550143', '5.00000002025550143'])('%s at a place the courier does not know is refused as a phone number', (v) => {
    expect(verdict(swap('"id":"alpha"', `"id":"alpha","other":${v}`))).toBe('1 refused groups[0].other phone');
  });

  it('the escape of a line break is screened as a line break, and an address after it is found', () => {
    expect(verdict(text('a\\nb'))).toBe('0 ok');
    expect(verdict(text(`a\\n${EMAIL}`))).toBe('1 refused items[6].fields[0].text email');
  });

  it.each([
    ['a raw line break', 'a\nb'],
    ['a raw tab', 'a\tb'],
    ['the escape for NUL', 'a\\u0000b'],
    ['a raw NUL', 'a\u0000b'],
  ])('%s in a text refuses the display', (_what, v) => {
    expect(verdict(text(v))).toBe('1 refused display shape');
  });

  it.each(['1.0', '2.0', '1e0'])('format written as %s is refused', (v) => {
    expect(verdict(swap('"format":1', `"format":${v}`))).toBe('1 refused format shape');
  });
});

describe('the most lines a display can have', () => {
  const linesOf = (file: string) => spawnSync('/usr/bin/plutil', ['-convert', 'json', '-r', '-o', '-', file], { encoding: 'utf8' }).stdout.split('\n').length;
  /** The example display with `groups` a list of `count` numbers, which takes `count` lines and two more. */
  const numbers = (count: number) => ({ ...example(), groups: Array.from({ length: count }, () => 1) });
  const fileOfLines = (lines: number) => {
    const file = put(numbers(lines - linesOf(put(numbers(1))) + 1));
    expect(linesOf(file)).toBe(lines);
    return file;
  };

  it('15,003 lines are read, and 15,004 are too large', () => {
    expect(check(fileOfLines(15_003))).toBe('1 refused groups shape');
    expect(check(fileOfLines(15_004))).toBe('1 refused display too-large');
  }, 60_000);

  it('a display of exactly 5,000 places, nearly all empty lists, passes', () => {
    const empties = (count: number) => Array.from({ length: count }, () => []);
    const d = { ...smallDisplay, project: {}, built: {}, vocab: {}, usage: {}, groups: [empties(1_000), empties(1_000), empties(1_000), empties(1_000), empties(988)] };
    expect(places(d)).toBe(5_000);
    const file = put(d);
    expect(linesOf(file)).toBe(14_997);
    expect(check(file)).toBe('0 ok');
    d.groups[4]!.push([]);
    expect(verdict(d)).toBe('1 refused usage too-large');
  }, 300_000);
});

// awk programs on the lines `plutil` writes.
const awk = (program: string) => `/usr/bin/awk '${program}'`;

describe('a line outside the layout', () => {
  it.each([
    ['a line outside the layout in a list', awk('{print} /"stages" : \\[$/ {print "what"}')],
    ['a line outside the layout in a dictionary', awk('{print} /"project" : \\{$/ {print "    what"}')],
    ['a line indented too far', awk('/"name" : "Alpha"/ {print " " $0; next} {print}')],
    ['an empty line where no list or dictionary is empty', awk('{print} /"name" : "Alpha"/ {print ""}')],
    ['the last line missing', awk('NR > 1 {print last} {last = $0}')],
    ['the last element of a list missing', awk('/"Ship"$/ {next} {print}')],
    ['a comma missing', awk('/"name" : "Alpha",$/ {sub(/,$/, "")} {print}')],
    ['one closing line too many', awk('{print} END {print "}"}')],
    ['a second root', awk('{print} END {print "{"; print "}"}')],
    ['an empty list without its empty line', awk('NF')],
    ['a list closed as a dictionary', awk('!seen && /^ +\\],?$/ {sub(/\\]/, "}"); seen = 1} {print}')],
    ['a bad key at the root', awk('NR == 2 {print "  \\"a b\\" : 1,"} {print}')],
    ['a key twice at the root', awk('/^  "format" : / {print} {print}')],
    ['nothing at all', '/usr/bin/true'],
  ])('%s refuses the display', (_what, filter) => {
    const r = spoiled(example(), filter);
    expect(r.out).toBe('1 refused display shape');
    expect(r.starts).toHaveLength(14);
  }, 60_000);

  it('a display with a plan has 24 starts when refused so', () => {
    const r = spoiled(largestPlan(), awk('{print} END {print "}"}'));
    expect(r.out).toBe('1 refused display shape');
    expect(r.starts).toHaveLength(24);
  }, 60_000);

  it.each(['007', '1.', '--1', '1e5', '1x', 'nul', 'truex', '{}', '"a', '"a"b"', '"a\\\\x" "', ''])('a value written as %j refuses its place', (value) => {
    const r = spoiled(example(), awk(`/"order" : 1,$/ {sub(/: 1,$/, ": ${value.replaceAll('"', '\\"')},")} {print}`));
    expect(r.out).toBe('1 refused items[0].order shape');
  }, 60_000);

  it.each([
    ['a line outside the layout', awk('{print} /"stages" : \\[$/ {print "what"}')],
    ['one line too few', awk('NR > 1 {print last} {last = $0}')],
    ['one closing line too many', awk('{print} END {print "}"}')],
  ])('%s: nothing is sent', (_what, filter) => {
    const w = stage1World({ fakes: { plutil: spoil(filter) } });
    w.display(exampleDisplay);
    w.run();
    expect(w.field('display')).toBe('refused:display:shape');
    expect(w.count('PUT display')).toBe(0);
  }, 60_000);
});

describe('the clock and what a check leaves behind', () => {
  // The clock has run out by the time the table is written, and the table is long enough for the look at every 256 lines.
  it('the clock is looked at while the table is read', () => {
    const hurried = testCopy(script, join(dir, 'hurried'), { display: 2, body: 2 });
    const slow = fakeBin(join(dir, 'slow-table'), { plutil: SLOW_TABLE_PLUTIL });
    const r = runZsh(hurried, ['--check', put(exampleDisplay), '--kind', 'display'], { path: slow, home, cwd: dir });
    expect(`${r.code} ${r.out.trimEnd()}${r.err}`).toBe('1 refused display late');
  }, 60_000);

  it.each([
    ['passes', example(), 0, 'ok'],
    ['is refused', withText(EMAIL), 1, 'refused items[0].fields[0].text email'],
  ])('a display that %s leaves no table behind', (_what, d, code, said) => {
    const peeking = testCopy(script, join(dir, `peek${n++}`), 'lifted');
    const call = 'display) if check_display $check_file; then ok=1; else ok=0; fi';
    const parts = readFileSync(peeking, 'utf8').split(call);
    expect(parts).toHaveLength(2);
    writeFileSync(peeking, parts.join(`${call}; print -r -- "\${#DT} \${#DV}"`));
    const r = runZsh(peeking, ['--check', put(d), '--kind', 'display'], { path: real, home, cwd: dir });
    expect(`${r.code} ${r.out.trimEnd()}${r.err}`).toBe(`${code} 0 0\n${said}`);
  }, 60_000);
});

describe('the text plutil writes is read in pieces', () => {
  /** A check with a `plutil` that runs `writer` in its own place for the display's table, and the stand-in's pid. */
  function writing(writer: string, stops: 'lifted' | { display: number; body: number } = 'lifted') {
    const at = join(dir, `writing${n++}`);
    const cwd = join(at, 'cwd');
    mkdirSync(cwd, { recursive: true });
    const pid = join(at, 'pid');
    const bin = fakeBin(at, { plutil: `#!/bin/sh\nif [ "$1" = -convert ] && [ "$3" = -r ]; then\n  ${READ}\n  if [ $sample = yes ]; then printf '%s' "$in" | /usr/bin/plutil "$@"; exit; fi\n  echo $$ > '${pid}'\n  exec ${writer}\nfi\nexec /usr/bin/plutil "$@"\n` });
    const t0 = Date.now();
    const r = runZsh(testCopy(script, join(at, 'bin'), stops), ['--check', put(exampleDisplay), '--kind', 'display'], { path: bin, home, cwd });
    return { out: `${r.code} ${r.out.trimEnd()}${r.err}`, took: Date.now() - t0, pid: Number(readFileSync(pid, 'utf8')), left: readdirSync(cwd) };
  }
  const gone = (pid: number) => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/);

  it.each([
    ['writes without end', '/usr/bin/yes'],
    ['writes 6,000,000 bytes and then stays', `/usr/bin/perl -e '$| = 1; print "x" x 6000000; sleep 60'`],
  ])('a plutil that %s is stopped as too large, and is gone', (_what, writer) => {
    const r = writing(writer);
    expect(r.out).toBe('1 refused display too-large');
    expect(r.took).toBeLessThan(20_000);
    gone(r.pid);
    expect(r.left).toEqual([]);
  }, 60_000);

  it('a plutil that writes nothing and stays is stopped by the clock, and is gone', () => {
    const r = writing('/bin/sleep 60', { display: 2, body: 2 });
    expect(r.out).toBe('1 refused display late');
    expect(r.took).toBeLessThan(20_000);
    gone(r.pid);
    expect(r.left).toEqual([]);
  }, 60_000);

  it('a file that would be written out as 200,000,000 bytes is too large', () => {
    const d = JSON.stringify({ ...smallDisplay, groups: '@' }).replace('"@"', () => `${'['.repeat(500)}${'[],'.repeat(99_999)}[]${']'.repeat(500)}`);
    expect(d.length).toBeLessThan(1_048_576);
    expect(verdict(d)).toBe('1 refused display too-large');
  }, 120_000);

  // 5,000 places, the rest slashes, which plutil writes as two bytes each: the text that is held and sent is exactly the
  // 1,048,576 bytes a display may be, and one byte more is refused.
  it('the largest text a passing display makes is under the 4,000,000 bytes', () => {
    const key = (i: number) => 'k'.repeat(37) + [0, 1, 2].map((p) => String.fromCharCode(97 + (Math.floor(i / 26 ** p) % 26))).join('');
    const made = (value: string, more = '') => {
      const leaves = Object.fromEntries(Array.from({ length: 4_989 }, (_, i) => [key(i), i === 0 ? value + more : value]));
      return { ...smallDisplay, project: {}, built: {}, vocab: {}, usage: { [key(0)]: { [key(1)]: { [key(2)]: { [key(3)]: leaves } } } } };
    };
    const convert = (file: string, ...args: string[]) => spawnSync('/usr/bin/plutil', ['-convert', 'json', ...args, '-o', '-', file], { maxBuffer: 1 << 25 }).stdout.length;
    const each = '/'.repeat(Math.floor((1_048_576 - convert(put(made('')))) / (2 * 4_989)));
    const left = 1_048_576 - convert(put(made(each)));
    const rest = '/'.repeat(Math.floor(left / 2)) + 'a'.repeat(left % 2);
    const d = made(each, rest);
    expect(places(d)).toBe(5_000);
    const file = put(d);
    expect(convert(file)).toBe(1_048_576);
    const written = convert(file, '-r');
    console.log(`the largest text: the file ${readFileSync(file).length} bytes, sent 1048576, the table's ${written}`);
    expect(written).toBeGreaterThan(1_048_576);
    expect(written).toBeLessThan(1_300_000);
    expect(check(file)).toBe('0 ok');
    expect(verdict(made(each, `${rest}a`))).toBe('1 refused display size');
  }, 300_000);

  // The stand-in writes up to the first byte of the first wide digit, waits, and writes the rest.
  const split = `/usr/bin/perl -e 'local $/; $t = <STDIN>; $i = index($t, "\\xef\\xbc\\x92") + 1; syswrite STDOUT, substr($t, 0, $i); select(undef, undef, undef, 0.3); syswrite STDOUT, substr($t, $i)'`;

  it.each([
    ['a wide phone number is found', WIDE_PHONE, '1 refused items[0].fields[0].text phone'],
    ['a text of 8,000 wide characters is 8,000 long', `\uff12${'\uff21'.repeat(7_999)}`, '0 ok'],
  ])('across the edge of a piece, %s', (_what, text, said) => {
    const r = spoiled(withText(text), split);
    expect(r.out).toBe(said);
  }, 60_000);

  it('a long text of wide characters, many pieces long, passes', () => {
    expect(verdict(withText('\uff21'.repeat(8_000)))).toBe('0 ok');
    expect(verdict(withText('\uff21'.repeat(8_001)))).toBe('1 refused items[0].fields[0].text too-long');
  }, 60_000);
});

describe('a layout that has changed is not blamed on the display', () => {
  const far = () => {
    const d = example();
    d.usage.byModel[0].input = 1e22;
    return d;
  };
  it.each([
    ['writes an empty list and dictionary on one line', `/usr/bin/perl -0pe 's/([\\[{])\\n\\n *([\\]}])/$1$2/g'`],
    ['writes E+22 for e+22', `/usr/bin/sed 's/e+/E+/g'`],
    ['writes extra blank lines', awk('{print; for (i = 0; i < 100; i++) print ""}')],
    ['pads every line past the size bound', awk('{printf "%s%20000s\\n", $0, ""}')],
  ])('a plutil that %s: plutil-layout, and nothing is remembered', (_what, filter) => {
    const w = stage1World({ fakes: { plutil: spoil(filter, { sample: true }) } });
    w.display(far());
    w.run();
    expect(w.field('display')).toBe('refused:display:plutil-layout');
    expect(w.count('PUT display')).toBe(0);
    expect(existsSync(join(w.state, 'refused-display.json'))).toBe(false);
    w.runAs('real');
    expect(w.field('display')).toBe('sent');
  }, 120_000);
});

describe('a layout that has changed', () => {
  // Every `-convert json -r` writes its keys another way, the courier's sample among them.
  const sed = "/usr/bin/sed 's/\" : /\": /'";
  const changed = spoil(sed, { sample: true });

  it('is said by --check', () => {
    const r = counted(example(), (log) => spoil(sed, { sample: true, log }));
    expect(r.out).toBe('1 refused display plutil-layout');
    expect(r.starts).toHaveLength(14);
  }, 60_000);

  it('is said in the log of a run, which sends nothing and records nothing; the same display goes out once the reader fits', () => {
    const w = stage1World({ fakes: { plutil: changed } });
    w.display();
    writeFileSync(join(w.state, 'late-display.count'), '2');
    writeFileSync(join(w.state, 'late-display.json'), JSON.stringify(smallDisplay));
    w.run();
    expect(w.field('display')).toBe('refused:display:plutil-layout');
    expect(w.count('PUT display')).toBe(0);
    expect(existsSync(join(w.state, 'refused-display.json'))).toBe(false);
    expect(w.stateFile('late-display.count')).toBe('2');
    expect(w.stateFile('late-display.json')).toBe(JSON.stringify(smallDisplay));
    w.runAs('real');
    expect(w.field('display')).toBe('sent');
    expect(w.count('PUT display')).toBe(1);
  }, 120_000);
});
