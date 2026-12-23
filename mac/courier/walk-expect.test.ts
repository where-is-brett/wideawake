import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import type { Display } from '../../format/display.ts';
import { fakeBin, passThroughPlutil, runZsh, testCopy } from './harness.ts';

const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-walk-expect-'));
const home = join(dir, 'home');
mkdirSync(home);
// No case in this file asserts "late" or a deadline, so the one copy has the clock lifted: the suite's load cannot make a case late.
const copy = testCopy(script, join(dir, 'bin'), 'lifted');
const fakes = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let counter = 0;
function put(content: unknown, raw = false): string {
  const file = join(dir, `f${counter++}.json`);
  writeFileSync(file, raw ? (content as string) : JSON.stringify(content));
  return file;
}
function check(file: string, path = fakes) {
  return runZsh(copy, ['--check', file, '--kind', 'display'], { path, home, cwd: dir });
}
const verdict = (content: unknown, raw = false) => {
  const r = check(put(content, raw));
  return `${r.code} ${r.out.trimEnd()}`;
};
const display = (): Display => structuredClone(exampleDisplay);
type Loose = Record<string, unknown>;

describe('the same verdicts as the cases already pinned', () => {
  it('H8: an email in an option, a phone in a news line, text that only looks like an escape', () => {
    const d = display();
    d.items[0]!.fields[2]!.text = 'mail x@y.z please';
    expect(verdict(d)).toBe('1 refused items[0].fields[2].text email');
    const e = display();
    e.groups[0]!.news[1]!.text = 'ring 202 555 0143';
    expect(verdict(e)).toBe('1 refused groups[0].news[1].text phone');
    const f = display();
    f.items[0]!.fields[2]!.text = 'x\\u0040y.z';
    expect(verdict(f)).toBe('0 ok');
  });

  it('H8: dates, prices, a 40-character commit, a token figure and its own ids pass', () => {
    const d = display();
    d.built.commit = 'a'.repeat(40);
    d.items[0]!.fields[0]!.text = 'Asked 2026-11-27 about $1,299.00 a year, due 2026-12-02.';
    d.usage!.byModel[0]!.input = 123456789;
    d.usage!.allowance = { usedPercent: 41.5, at: '2026-12-02T09:30:00.250+05:30' };
    d.items[1]!.id = 'q-2.a#b-c';
    expect(verdict(d)).toBe('0 ok');
    expect(verdict(exampleDisplay)).toBe('0 ok');
  }, 20_000);

  it('decodes before screening', () => {
    const text = JSON.stringify(display()).replace('Form layout agreed', 'mail x\\u0040y.z now').replace('Is the footer text final?', 'call \\uff12\\uff10\\uff12 555 0143');
    expect(verdict(text, true)).toBe('1 refused groups[0].news[0].text email');
    const text2 = JSON.stringify(display()).replace('Is the footer text final?', 'call \\uff12\\uff10\\uff12 555 0143');
    expect(verdict(text2, true)).toMatch(/^1 refused items\[\d+\]\.fields\[0\]\.text phone$/);
  });

  it('refuses the outer shape', () => {
    expect(verdict({ ...display(), more: 1 })).toBe('1 refused display shape');
    const { usage: _u, ...lacking } = display();
    expect(verdict(lacking)).toBe('1 refused display shape');
    expect(verdict({ ...display(), format: 3 })).toBe('1 refused format shape');
    expect(verdict({ ...display(), format: '1' })).toBe('1 refused format shape');
    expect(verdict({ ...display(), project: { id: 'p', name: 'n', 'a.b': 1 } })).toBe('1 refused project shape');
    expect(verdict({ ...display(), project: { id: 'p', name: 'n', 'a b': 1 } })).toBe('1 refused project shape');
    expect(verdict({ ...display(), project: { id: 'p', name: 'n', [`${'a'.repeat(41)}`]: 1 } })).toBe('1 refused project shape');
    const flag = display();
    (flag.usage!.byModel[0] as unknown as Loose).input = true;
    expect(verdict(flag)).toBe('1 refused usage.byModel[0].input shape');
    expect(verdict('[1]', true)).toBe('1 refused display shape');
    expect(verdict('{"format":', true)).toBe('1 refused display shape');
    expect(verdict('', true)).toBe('1 refused display shape');
  });

  it('refuses depth 7 and allows depth 6', () => {
    const six = JSON.stringify(display()).replace('"group":"lane"', '"group":[[[[1]]]]');
    expect(verdict(six, true)).toBe('0 ok');
    const seven = JSON.stringify(display()).replace('"group":"lane"', '"group":[[[[[1]]]]]');
    expect(verdict(seven, true)).toBe('1 refused vocab.group[0][0][0][0] shape');
  });

  it('refuses 1001 entries and allows 1000', () => {
    const many = (n: number) => ({ ...display(), vocab: { ...display().vocab, group: Array.from({ length: n }, () => 1) } });
    expect(verdict(many(1001))).toBe('1 refused vocab.group shape');
    expect(verdict(many(1000))).toBe('0 ok');
    expect(verdict({ ...display(), groups: Array.from({ length: 1001 }, () => ({})) })).toBe('1 refused groups shape');
  }, 120_000);

  it('refuses a file over 1,048,576 bytes and a link', () => {
    const base = JSON.stringify(display());
    expect(verdict(base + ' '.repeat(1_048_577 - Buffer.byteLength(base)), true)).toBe('1 refused display size');
    expect(verdict(base + ' '.repeat(1_048_576 - Buffer.byteLength(base)), true)).toBe('0 ok');
    const link = join(dir, `link${counter++}.json`);
    symlinkSync(put(display()), link);
    expect(check(link)).toMatchObject({ code: 1, out: 'refused display link\n' });
  });

  it('holds the id and figure places by shape, never screened', () => {
    const at = (edit: (d: Display) => void) => {
      const d = display();
      edit(d);
      return verdict(d);
    };
    expect(at((d) => (d.project.id = 'Upper'))).toBe('1 refused project.id shape');
    expect(at((d) => (d.items[1]!.id = 'x@y.example'))).toBe('1 refused items[1].id shape');
    expect(at((d) => (d.groups[0]!.id = 'a'.repeat(97)))).toBe('1 refused groups[0].id shape');
    expect(at((d) => (d.groups[0]!.id = 'a'.repeat(96)))).toBe('0 ok');
    expect(at((d) => (d.items[0]!.group = 'bad id'))).toBe('1 refused items[0].group shape');
    expect(at((d) => (d.decided[0]!.id = '2025550143'))).toBe('0 ok');
    expect(at((d) => (d.built.commit = 'abc123'))).toBe('1 refused built.commit shape');
    expect(at((d) => (d.built.at = '2026-12-02 09:30'))).toBe('1 refused built.at shape');
    expect(at((d) => (d.usage!.allowance = { usedPercent: 1, at: 'x@y.example' }))).toBe('1 refused usage.allowance.at shape');
    expect(at((d) => (d.groups[0]!.news[0]!.day = '2026-12-0'))).toBe('1 refused groups[0].news[0].day shape');
    expect(at((d) => (d.decided[0]!.day = '2026-12-02\n'))).toBe('1 refused decided[0].day shape');
    expect(at((d) => (d.usage!.weekStart = '20261202'))).toBe('1 refused usage.weekStart shape');
    expect(at((d) => (d.usage!.outputByDay[1]!.day = 'soon'))).toBe('1 refused usage.outputByDay[1].day shape');
    expect(at((d) => ((d.built as unknown as Loose).commit = null))).toBe('1 refused built.commit shape');
    expect(at((d) => ((d.built as unknown as Loose).commit = 1234567))).toBe('1 refused built.commit shape');
    expect(at((d) => (d.usage = null))).toBe('0 ok');
  }, 120_000);

  it('screens field names as any other string', () => {
    const d = display();
    (d.items[0]!.fields[0] as unknown as Loose).name = 'notOneOfTheNine';
    expect(verdict(d)).toBe('0 ok');
    (d.items[0]!.fields[0] as unknown as Loose).name = 'x@y.z';
    expect(verdict(d)).toBe('1 refused items[0].fields[0].name email');
  });

  it('is not fooled by an empty key, a key with a newline, or a duplicate', () => {
    const base = JSON.stringify(display());
    expect(verdict(base.replace('"vocab":{', '"vocab":{"":"x@y.example",'), true)).toBe('1 refused vocab shape');
    expect(verdict(base.replace(/"project":\{[^}]*\}/, '"project":{"":"x@y.example"}'), true)).toBe('1 refused project shape');
    expect(verdict(base.replace(/"project":\{[^}]*\}/, '"project":{}'), true)).toBe('0 ok');
    expect(verdict(base.replace('"vocab":{', '"vocab":{"a\\nvocab":"x@y.example","a":1,"vocab":2,'), true)).toBe('1 refused vocab shape');
    expect(verdict(base.replace(/^\{/, '{"a\\nb":"x@y.example",'), true)).toBe('1 refused display shape');
  });

  it('carries text as data, not code', () => {
    const marker = join(dir, 'MARKER-display');
    const d = display();
    // The text names the marker by itself, for the run's own folder is `dir`: a temp path in it may hold digits enough for a phone number.
    d.items[0]!.fields[0]!.text = `$(touch MARKER-display) \`touch MARKER-display\` %s %d\n"q" \\n $MARKER \${HOME}`;
    expect(verdict(d)).toBe('0 ok');
    expect(existsSync(marker)).toBe(false);
  });
});

describe('unexpected types get today\'s verdict', () => {
  it('a null where a string is expected, a figure for a name, a bool for a text, a dictionary for a list', () => {
    const a = display();
    (a.items[0] as unknown as Loose).group = null;
    expect(verdict(a)).toBe('0 ok');
    const b = display();
    (b.usage as unknown as Loose).allowance = null;
    expect(verdict(b)).toBe('0 ok');
    const c = display();
    (c.project as unknown as Loose).name = 12;
    expect(verdict(c)).toBe('1 refused project.name shape');
    // Today a dictionary where a list is expected is simply walked as a dictionary; a bool is refused.
    expect(verdict({ ...display(), groups: { a: 1 } })).toBe('0 ok');
    expect(verdict({ ...display(), groups: true })).toBe('1 refused groups shape');
    const e = display();
    (e.items[0]!.fields[0] as unknown as Loose).text = true;
    expect(verdict(e)).toBe('1 refused items[0].fields[0].text shape');
    const f = display();
    (f.vocab as unknown as Loose).group = { a: 'x@y.example' };
    expect(verdict(f)).toBe('1 refused vocab.group.a email');
    (f.vocab as unknown as Loose).group = { a: 'fine' };
    expect(verdict(f)).toBe('0 ok');
  }, 120_000);
});

describe('fewer calls', () => {
  it('checks the example display in at most 60% of the calls the shipped courier made', () => {
    const before = (JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'calls-before.json'), 'utf8')) as { exampleDisplay: number }).exampleDisplay;
    expect(before).toBeGreaterThan(0);
    const log = join(dir, 'plutil.log');
    writeFileSync(log, '');
    const logged = fakeBin(join(dir, 'logged'), { plutil: passThroughPlutil(log) });
    expect(check(put(exampleDisplay), logged)).toMatchObject({ code: 0, out: 'ok\n' });
    const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
    expect(calls).toBeLessThanOrEqual(before * 0.6);
  });
});
