import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { stage1World } from './fake-site.ts';
import { runZsh } from './harness.ts';
import { realisticDisplay } from './realistic-display.ts';

// What leaves the Mac is the text that was checked: `plutil` writes the file again as JSON, and that one text is read
// by the check and sent. A comment or the first of two equal keys is not in it.

const ADDRESS = ['robin', 'example.invalid'].join('@');
const DIGITS = '2025550143';
const F = '\ufeff';
const ID = '0123abcd-4567-89ab-cdef-0123456789ab';

type Kind = 'display' | 'reply' | 'settle' | 'receipt' | 'outcome';
const KINDS: Kind[] = ['display', 'reply', 'settle', 'receipt', 'outcome'];
const ROUTE: Record<Kind, string> = { display: 'PUT display', reply: 'POST replies', settle: 'POST settle', receipt: 'POST receipts', outcome: 'POST answer-receipts' };
const GOOD: Record<Kind, string> = {
  display: JSON.stringify(exampleDisplay),
  reply: JSON.stringify({ item: 'q-1', text: 'Yes, please.' }),
  settle: JSON.stringify({ item: 'q-1' }),
  receipt: JSON.stringify({ ids: [ID] }),
  outcome: JSON.stringify({ receipts: [{ id: '0'.repeat(26), state: 'picked-up', commit: null, reason: null }] }),
};

/** `text` with `from`, which is in it, replaced once by `to`. */
function swap(text: string, from: string, to: string): string {
  const at = text.indexOf(from);
  if (at < 0) throw new Error(`no ${from}`);
  return text.slice(0, at) + to + text.slice(at + from.length);
}

const plutil = (text: string) => spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: text, encoding: 'utf8', maxBuffer: 1 << 25 }).stdout;

// `plutil` writes a dictionary's keys in an order of its own, which a second rewriting may change. With -r it sorts them.
const sorted = (text: string) => spawnSync('/usr/bin/plutil', ['-convert', 'json', '-r', '-o', '-', '-'], { input: text, encoding: 'utf8', maxBuffer: 1 << 25 }).stdout;
/** `plutil` reads `got` and writes it again with nothing lost, added or spelled another way. */
function writtenAgain(got: string, as = got): void {
  const again = plutil(got);
  expect(Buffer.byteLength(again)).toBe(Buffer.byteLength(as));
  expect(sorted(again)).toBe(sorted(as));
}

type World = ReturnType<typeof stage1World>;
const bodies = (w: World) => w.logFile('bodies.log').split('\n---\n').slice(0, -1);

/** One run of a new world with `text` as the kind's file, and `--check` of the same file. */
function sent(kind: Kind, text: string, fakes?: (w: World) => Record<string, string>) {
  const w = stage1World({ stops: 'lifted' });
  const file = join(w.root, 'body.json');
  writeFileSync(file, text);
  const c = runZsh(w.copy, ['--check', file, '--kind', kind], { path: w.path, home: w.home, cwd: w.root });
  const check = `${c.code} ${c.out.trimEnd()}${c.err}`;
  if (kind === 'display') w.display(text);
  else w.outbox(`1700000000001-0123abcd-${kind}.json`, text);
  const r = fakes ? w.runAs('lifted', fakes(w)) : w.run();
  expect(r).toMatchObject({ code: 0, out: '', err: '' });
  const arrived = bodies(w);
  expect(w.count(ROUTE[kind])).toBe(arrived.length);
  return { w, check, arrived };
}

/** The body passes, `--check` says so too, and exactly one body arrives. */
function passes(kind: Kind, text: string): string {
  const r = sent(kind, text);
  expect(r.check).toBe('0 ok');
  expect(r.arrived).toHaveLength(1);
  return r.arrived[0]!;
}

/** The body is refused with `said` (`<keypath> <rule>`), by `--check` and by a run alike, and nothing arrives. */
function refused(kind: Kind, text: string, said: string): void {
  const r = sent(kind, text);
  expect(r.check).toBe(`1 refused ${said}`);
  expect(r.arrived).toEqual([]);
  if (kind === 'display') expect(r.w.field('display')).toBe(`refused:${said.replace(' ', ':')}`);
  else expect(r.w.field('outbox')).toBe('0/0/1');
}

/** For each kind: [a key of the body, the text to put it in front of]. */
const FIRST_KEY: Record<Kind, string> = { display: 'format', reply: 'text', settle: 'item', receipt: 'ids', outcome: 'receipts' };

describe('what plutil does not read does not leave', { timeout: 300_000 }, () => {
  it.each(KINDS)('%s: an address in a comment after the end', (kind) => {
    const got = passes(kind, `${GOOD[kind]} // ${ADDRESS}`);
    expect(got).not.toContain('example.invalid');
    expect(JSON.parse(got)).toEqual(JSON.parse(GOOD[kind]));
  });

  it.each(KINDS)('%s: an address in a comment inside', (kind) => {
    const got = passes(kind, swap(GOOD[kind], '{', `{/* ${ADDRESS} */`));
    expect(got).not.toContain('example.invalid');
    expect(JSON.parse(got)).toEqual(JSON.parse(GOOD[kind]));
  });

  it.each(KINDS)('%s: an address in the first of two equal keys', (kind) => {
    const got = passes(kind, swap(GOOD[kind], '{', `{"${FIRST_KEY[kind]}":"${ADDRESS}",`));
    expect(got).not.toContain('example.invalid');
    expect(JSON.parse(got)).toEqual(JSON.parse(GOOD[kind]));
  });

  it.each([
    ['a doubled key deep in an item', swap(GOOD.display, '{"name":"question",', `{"name":"${ADDRESS}","name":"question",`)],
    ['a doubled root key', swap(GOOD.display, '"built":', `"built":{"commit":"${ADDRESS}"},"built":`)],
    ['digits in a number too small to hold', swap(GOOD.display, '"id":"alpha",', `"id":"alpha","other":${DIGITS}e-400,`)],
  ])('display: %s', (_what, text) => {
    const got = passes('display', text);
    expect(got).not.toContain('example.invalid');
    expect(got).not.toContain(DIGITS);
  });
});

/** A display with nulls, empty lists, characters of many sorts and numbers at the edges. */
function odd(): string {
  const d = structuredClone(exampleDisplay);
  d.project.name = 'Caf\u00e9 \u{1F600} \u{20000} a/b \u2028 \u0085 end';
  d.groups[0]!.news = [];
  d.items[0]!.group = null;
  d.usage!.allowance = { usedPercent: 41.5, at: '2026-12-02T09:30:00Z' };
  const m = d.usage!.byModel[0]!;
  m.input = 111;
  m.cachedRead = 222;
  m.cacheWrite = 333;
  m.output = 444;
  let t = JSON.stringify(d);
  t = swap(t, '"input":111', '"input":9007199254740993');
  t = swap(t, '"cachedRead":222', '"cachedRead":18446744073709551615');
  t = swap(t, '"cacheWrite":333', '"cacheWrite":1e300');
  return swap(t, '"output":444', '"output":5e-324');
}

describe('the meaning stays', { timeout: 300_000 }, () => {
  it.each([
    ['format 1', GOOD.display],
    ['format 2 with a plan', JSON.stringify(exampleDisplayV2)],
    ['12 items at format 2', JSON.stringify(realisticDisplay(12, 2))],
    ['a display of odd values', odd()],
  ])('%s arrives as it was, and plutil writes what arrives as it is', (_what, text) => {
    const got = passes('display', text);
    expect(JSON.parse(got)).toEqual(JSON.parse(text));
    writtenAgain(got);
  });

  it('the long whole numbers arrive digit for digit', () => {
    const got = passes('display', odd());
    expect(got).toContain('"input":9007199254740993');
    expect(got).toContain('"cachedRead":18446744073709551615');
  });

  it.each(KINDS.filter((k) => k !== 'display'))('%s: plutil writes what arrives as the same bytes', (kind) => {
    const got = passes(kind, GOOD[kind]);
    expect(plutil(got)).toBe(got);
  });

  it.each(['-0', '-0.0'])('%s arrives as zero', (v) => {
    const got = passes('display', swap(GOOD.display, '"input":1000', `"input":${v}`));
    expect(JSON.parse(got).usage.byModel[0].input === 0).toBe(true);
    writtenAgain(got, got.replace('"input":-0', '"input":0'));
  });
});

/** The format 2 display with a plan that has one later line. */
function laterLine(): string {
  const d = structuredClone(exampleDisplayV2);
  d.plan = { now: null, next: [], later: ['A later step'], past: [], asks: [] };
  return JSON.stringify(d);
}

const spelled = (text: string, how: 'raw' | 'escaped') => (how === 'raw' ? text : text.replaceAll(F, '\\ufeff'));
const SPELLINGS = ['raw', 'escaped'] as const;

describe('U+FEFF at the start of a text', { timeout: 300_000 }, () => {
  it.each(SPELLINGS)('%s: the display passes and arrives without it', (how) => {
    const got = passes('display', spelled(swap(GOOD.display, '"Example Project"', `"${F}Example Project"`), how));
    expect(got).not.toContain(F);
    expect(JSON.parse(got)).toEqual(exampleDisplay);
  });

  it.each(SPELLINGS)('%s: in the middle and at the end it arrives', (how) => {
    const got = passes('display', spelled(swap(GOOD.display, '"Example Project"', `"Exam${F}ple Project${F}"`), how));
    expect(JSON.parse(got).project.name).toBe(`Exam${F}ple Project${F}`);
  });

  it.each(KINDS.filter((k) => k !== 'display'))('%s: it passes and arrives without it', (kind) => {
    // The receipt's one text is in its list.
    const from = kind === 'receipt' ? '["' : ':"';
    const got = passes(kind, swap(GOOD[kind], from, `${from}${F}`));
    expect(got).not.toContain(F);
    expect(JSON.parse(got)).toEqual(JSON.parse(GOOD[kind]));
  });

  // Either the value with the address is dropped or it is the one that is checked.
  it.each([
    ['before', (t: string) => swap(t, '{', `{"${F}item":"${ADDRESS}",`)],
    ['after', (t: string) => `${t.slice(0, -1)},"${F}item":"${ADDRESS}"}`],
  ])('a key that begins with it, %s the same key without it, holding an address: the address does not arrive', (_where, make) => {
    const r = sent('settle', make(GOOD.settle));
    expect(r.arrived.join('')).not.toContain('example.invalid');
    expect(r.check).toBe(r.arrived.length ? '0 ok' : '1 refused item shape');
  });

  const doubled: [string, Kind, (marks: string) => string][] = [
    ['settle', 'settle', (m) => `{"item":"q-1","${m}item":"${ADDRESS}"}`],
    ['reply', 'reply', (m) => `{"item":"q-1","text":"Yes.","${m}text":"${ADDRESS}"}`],
    ['receipt', 'receipt', (m) => `{"ids":["${ID}"],"${m}ids":["${ADDRESS}"]}`],
    ['outcome', 'outcome', (m) => swap(GOOD.outcome, '"reason":null', `"reason":null,"${m}reason":"${ADDRESS}"`)],
    ['the display, at the root', 'display', (m) => swap(GOOD.display, '"project":', `"${m}project":"${ADDRESS}","project":`)],
    ['the display, deep in an item', 'display', (m) => swap(GOOD.display, '{"name":"question",', `{"${m}name":"${ADDRESS}","name":"question",`)],
  ];
  describe.each(doubled)('a doubled key in %s', (_what, kind, make) => {
    it.each([
      [2, 'raw'], [2, 'escaped'], [3, 'raw'], [3, 'escaped'],
    ] as const)('with %i in front, %s: refused', (count, how) => {
      refused(kind, spelled(make(F.repeat(count)), how), `${kind} shape`);
    });
  });

  it.each([
    ['a text of the display', 'display' as Kind, swap(GOOD.display, '"Example Project"', `"${F}${F}Example Project"`)],
    ["a list's element", 'display' as Kind, swap(laterLine(), '"later":["', `"later":["${F}${F}`)],
    ['a later element of a list', 'display' as Kind, swap(GOOD.display, ',"Plan",', `,"${F}${F}Plan",`)],
    ["a reply's text", 'reply' as Kind, swap(GOOD.reply, '"Yes', `"${F}${F}Yes`)],
  ])('two in front of %s pass, and arrive as one or none', (_what, kind, text) => {
    for (const how of SPELLINGS) {
      const got = passes(kind, spelled(text, how));
      expect(got.split(F).length).toBeLessThanOrEqual(2);
      expect(JSON.parse(got.replaceAll(F, ''))).toEqual(JSON.parse(text.replaceAll(F, '')));
    }
  });

  it.each([
    ['reply' as Kind, JSON.stringify({ item: 'q-1', text: `a,"${F}x": and {"${F}y":1}` })],
    ['display' as Kind, swap(GOOD.display, '"Example Project"', JSON.stringify(`a,"${F}x": b`))],
  ])('%s: a text that holds the look of such a key inside itself passes', (kind, text) => {
    expect(JSON.parse(passes(kind, text))).toEqual(JSON.parse(text));
  });
});

describe('the size bound holds for the text that is sent', { timeout: 300_000 }, () => {
  it('a display under the bound whose rewritten text is over it', () => {
    const d = structuredClone(exampleDisplay);
    d.groups[0]!.news = Array.from({ length: 80 }, () => ({ day: '2026-12-01', text: '/'.repeat(8_000) }));
    const text = JSON.stringify(d);
    expect(Buffer.byteLength(text)).toBeLessThan(1_048_576);
    expect(Buffer.byteLength(plutil(text))).toBeGreaterThan(1_048_576);
    refused('display', text, 'display size');
  });

  it('a reply under the bound whose rewritten text is over it', () => {
    const text = JSON.stringify({ item: 'q-1', text: '/'.repeat(9_000) });
    expect(Buffer.byteLength(text)).toBeLessThan(16_384);
    refused('reply', text, 'reply size');
  });
});

describe('what was checked is what is sent, and what is remembered is the file', { timeout: 300_000 }, () => {
  it("sent-display.json holds the file's own bytes, and the next run says same", () => {
    const text = `${swap(GOOD.display, '{', '{ ')} // a note`;
    const r = sent('display', text);
    expect(r.arrived).toHaveLength(1);
    expect(r.arrived[0]).not.toBe(text);
    expect(r.w.stateFile('sent-display.json')).toBe(text);
    r.w.run();
    expect(r.w.field('display')).toBe('same');
    expect(r.w.count('PUT display')).toBe(1);
  });

  /** A `plutil` that keeps what it is given at the first read of the text that begins with `key`: the text the check holds. */
  const keeping = (key: string) => (w: World) => ({
    plutil: `#!/bin/sh
if [ "$1" = -remove ] && [ "$2" = ${key} ] && [ ! -e '${w.root}/held' ]; then
  /bin/cat > '${w.root}/held'
  exec /usr/bin/plutil "$@" < '${w.root}/held'
fi
exec /usr/bin/plutil "$@"
`,
  });

  it.each([
    ['display' as Kind, 'format', swap(GOOD.display, '"Example Project"', `"${F}${F}Example Project"`)],
    ['reply' as Kind, 'item', swap(GOOD.reply, '"Yes', `"${F}${F}Yes`)],
  ])('%s: a text with two U+FEFF in front arrives byte for byte as the check held it', (kind, key, text) => {
    const r = sent(kind, text, keeping(key));
    expect(r.arrived).toHaveLength(1);
    const held = readFileSync(join(r.w.root, 'held'));
    expect(Buffer.from(r.arrived[0]!)).toEqual(held);
    expect(held.toString().split(F)).toHaveLength(2);
  });

  /** A `plutil` that at its second start puts `other` over the file in the spool and over .send. */
  const changing = (name: string, other: string) => (w: World) => {
    writeFileSync(join(w.root, 'other'), other);
    return {
      plutil: `#!/bin/sh
if [ -e '${w.root}/second' ]; then
  :
elif [ -e '${w.root}/first' ]; then
  : > '${w.root}/second'
  cat '${w.root}/other' > '${join(w.spool, name)}'
  cat '${w.root}/other' > '${join(w.state, '.send')}'
elif [ -e '${join(w.state, '.send')}' ]; then
  : > '${w.root}/first'
fi
exec /usr/bin/plutil "$@"
`,
    };
  };

  it.each([
    ['display' as Kind, 'display.json', swap(GOOD.display, '"Example Project"', `"${ADDRESS}"`)],
    ['reply' as Kind, 'outbox/1700000000001-0123abcd-reply.json', JSON.stringify({ item: 'q-1', text: ADDRESS })],
  ])('%s: a file that changes on the way changes nothing', (kind, name, other) => {
    // --check runs first in this world and leaves no .send, so the stand-in counts the run's starts only.
    const r = sent(kind, GOOD[kind], changing(name, other));
    expect(r.arrived).toHaveLength(1);
    expect(JSON.parse(r.arrived[0]!)).toEqual(JSON.parse(GOOD[kind]));
    expect(existsSync(join(r.w.root, 'second'))).toBe(true);
  });
});
