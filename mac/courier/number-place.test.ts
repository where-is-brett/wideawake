import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateDisplay, type Display } from '../../format/display.ts';
import { fakeBin, runZsh, testCopy } from './harness.ts';
import { realisticDisplay } from './realistic-display.ts';

// A number is let through only where the format holds one. Where it holds a text, a list or a dictionary the number
// is refused, and at any other place its digits are screened.
const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-number-place-'));
const home = join(dir, 'home');
mkdirSync(home);
// No case in this file asserts "late", so the one copy has the clock lifted.
const copy = testCopy(script, join(dir, 'bin'), 'lifted');
const fakes = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let counter = 0;
function verdict(content: unknown): string {
  const file = join(dir, `f${counter++}.json`);
  writeFileSync(file, JSON.stringify(content));
  const r = runZsh(copy, ['--check', file, '--kind', 'display'], { path: fakes, home, cwd: dir });
  return `${r.code} ${r.out.trimEnd()}`;
}

const TEN = 2025550143;

// A made-up display with a plan and an allowance, so that every number the format has is in it.
// A new number in the format is added here and to the courier's number_place.
function full(): Display {
  const d = realisticDisplay(3, 2);
  d.groups.forEach((g, i) => (g.place = i));
  d.usage!.allowance = { usedPercent: 41.5, at: '2026-12-02T09:30:00Z' };
  d.plan = {
    now: {
      id: 'now-1',
      title: 'First stage',
      done: 1,
      total: 2,
      pieces: [
        { id: 'piece-1', title: 'First piece', group: 'group-a', state: 'done', day: '2026-12-01', waits: [] },
        { id: 'piece-2', title: 'Second piece', group: null, state: 'todo', day: null, waits: ['item-1'] },
      ],
    },
    next: [{ id: 'next-1', title: 'Second stage' }],
    later: ['A later step'],
    past: [{ id: 'past-1', title: 'A past step', day: '2026-11-30' }],
    asks: ['item-2'],
  };
  return d;
}

type Loose = Record<string, unknown>;
/** Sets the value at a dotted path, numbers standing for places in a list. */
function set(d: unknown, path: string, value: unknown): unknown {
  const keys = path.split('.');
  const last = keys.pop()!;
  let at = d as Loose;
  for (const k of keys) at = at[k] as Loose;
  at[last] = value;
  return d;
}
/** Every path that holds a number. */
function numberPaths(v: unknown, path: string): string[] {
  if (typeof v === 'number') return [path];
  if (typeof v !== 'object' || v === null) return [];
  return Object.entries(v).flatMap(([k, x]) => numberPaths(x, path ? `${path}.${k}` : k));
}

describe('a number where a text belongs', () => {
  it.each([
    ["a group's title", 'groups.0.name', 'groups[0].name'],
    ["an item's field", 'items.0.fields.0.text', 'items[0].fields[0].text'],
    ['a piece', 'plan.now.pieces.0.title', 'plan.now.pieces[0].title'],
    ['a past step', 'plan.past.0.title', 'plan.past[0].title'],
    ['a later step', 'plan.later.0', 'plan.later[0]'],
  ])('is refused as %s', (_what, path, place) => {
    expect(verdict(set(full(), path, TEN))).toBe(`1 refused ${place} shape`);
  });

  it('is refused when it is small, broken or negative', () => {
    expect(verdict(set(full(), 'groups.0.name', 7))).toBe('1 refused groups[0].name shape');
    expect(verdict(set(full(), 'items.0.fields.0.text', 1.5))).toBe('1 refused items[0].fields[0].text shape');
    expect(verdict(set(full(), 'vocab.coordinator', -3))).toBe('1 refused vocab.coordinator shape');
  });

  it('is refused where a list or a dictionary belongs', () => {
    expect(verdict(set(full(), 'groups', 5))).toBe('1 refused groups shape');
    expect(verdict(set(full(), 'items.0.fields', 5))).toBe('1 refused items[0].fields shape');
    expect(verdict(set(full(), 'vocab', 5))).toBe('1 refused vocab shape');
    expect(verdict(set(full(), 'plan.now', 5))).toBe('1 refused plan.now shape');
  });

  it('leaves a null as it was', () => {
    expect(verdict(set(full(), 'groups.0.name', null))).toBe('0 ok');
  });
});

describe('a number at a place the format does not have', () => {
  it('is screened as a text is', () => {
    expect(verdict(set(full(), 'groups.0.other', TEN))).toBe('1 refused groups[0].other phone');
    expect(verdict(set(full(), 'groups.0.other', TEN + 0.5))).toBe('1 refused groups[0].other phone');
  });

  it('passes when it is small', () => {
    expect(verdict(set(full(), 'groups.0.other', 12))).toBe('0 ok');
    expect(verdict(set(full(), 'groups.0.other', 0.5))).toBe('0 ok');
  });
});

describe('a number where the format holds one', () => {
  it('passes in a display that holds every number the format has', () => {
    const d = full();
    expect(validateDisplay(d)).toMatchObject({ ok: true });
    const places = numberPaths(d, '').map((p) => p.replace(/\.\d+(?=\.|$)/g, '.N'));
    expect([...new Set(places)].sort()).toEqual([
      'format',
      'groups.N.place',
      'groups.N.track.current',
      'items.N.order',
      'items.N.waiting',
      'plan.now.done',
      'plan.now.total',
      'usage.allowance.usedPercent',
      'usage.byModel.N.cacheWrite',
      'usage.byModel.N.cachedRead',
      'usage.byModel.N.input',
      'usage.byModel.N.output',
      'usage.byPlace.N.cacheWrite',
      'usage.byPlace.N.cachedRead',
      'usage.byPlace.N.input',
      'usage.byPlace.N.output',
      'usage.outputByDay.N.output',
    ]);
    expect(verdict(d)).toBe('0 ok');
  });

  // The token counts have no bounds.
  it('passes with ten digits at each token count', () => {
    const d = full();
    const paths = numberPaths(d, '').filter((p) => /^usage\.(byModel|byPlace|outputByDay)\./.test(p));
    expect(paths.length).toBeGreaterThan(8);
    for (const p of paths) set(d, p, TEN);
    expect(verdict(d)).toBe('0 ok');
  });
});

// [the place as walk names it, as the refusal names it, the lowest and highest that pass, one beyond on each side, a broken number passes]
const BOUNDS: [string, string, number[], number[], boolean][] = [
  ['groups.0.place', 'groups[0].place', [0, 39], [-1, 40], false],
  ['groups.0.track.current', 'groups[0].track.current', [-1, 999], [-2, 1_000], false],
  ['plan.now.done', 'plan.now.done', [0, 10_000], [-1, 10_001], false],
  ['plan.now.total', 'plan.now.total', [0, 10_000], [-1, 10_001], false],
  ['items.0.order', 'items[0].order', [0, 9_999], [-1, 10_000], false],
  ['items.0.waiting', 'items[0].waiting', [0, 9_999], [-1, 10_000], false],
  ['usage.allowance.usedPercent', 'usage.allowance.usedPercent', [0, 0.01, 0.07, 999.99, 41.2], [-1, -0.5, 1_000, 1e300, 41.2025550143, 999.999999, 0.0000001, 0.005, 12.345], true],
];

describe('the bounds of seven numbers', () => {
  it.each(BOUNDS)('%s passes at its lowest and highest', (path, _place, inside) => {
    for (const v of inside) expect(`${v}: ${verdict(set(full(), path, v))}`).toBe(`${v}: 0 ok`);
  }, 60_000);

  it.each(BOUNDS)('%s is refused beyond them, and with ten digits', (path, place, _inside, beyond) => {
    for (const v of [...beyond, TEN]) expect(`${v}: ${verdict(set(full(), path, v))}`).toBe(`${v}: 1 refused ${place} shape`);
  }, 60_000);

  it.each(BOUNDS)('%s with a broken number', (path, place, _inside, _beyond, passes) => {
    expect(verdict(set(full(), path, 1.5))).toBe(passes ? '0 ok' : `1 refused ${place} shape`);
  });
});

// `plutil` writes a number with up to 17 digits: 41.2 comes back as 41.200000000000003, and 10.03 as 10.029999999999999.
// The rule is the script's own text, run on `plutil`'s own writing of every number of at most two decimal places.
describe('the share of the allowance as plutil writes it', () => {
  const rule = /^number_fits\(\) \{\n[\s\S]*?\n\}$/m.exec(readFileSync(script, 'utf8'))![0];
  const written = (values: number[]): string[] => {
    const from = join(dir, `n${counter++}.json`);
    writeFileSync(from, JSON.stringify({ a: values }));
    const out = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', from], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout;
    return out.slice(out.indexOf('[') + 1, out.indexOf(']')).split(',').map((t) => t.trim());
  };
  /** The numbers the rule refuses, as they are written. */
  const refused = (texts: string[]): string[] => {
    const at = join(dir, `t${counter++}.txt`);
    writeFileSync(at, texts.map((t) => `${t}\n`).join(''));
    const run = `setopt extendedglob\n${rule}\nwhile IFS= read -r t; do number_fits usage.allowance.usedPercent $t || print -r -- $t; done < $1`;
    const r = spawnSync('/bin/zsh', ['-f', '-c', run, 'rule', at], { encoding: 'utf8', maxBuffer: 1 << 26 });
    expect([r.status, r.stderr]).toEqual([expect.any(Number), '']);
    return r.stdout.split('\n').filter((l) => l !== '');
  };

  it('every number from 0 to 999.99 with at most two places passes', () => {
    const texts = written(Array.from({ length: 100_000 }, (_, i) => i / 100));
    expect(texts).toHaveLength(100_000);
    expect(texts.filter((t) => t.length > 10).length).toBeGreaterThan(50_000);
    expect(refused(texts)).toEqual([]);
  }, 120_000);

  it('a number with a third place is refused', () => {
    const values = Array.from({ length: 10_000 }, (_, i) => (i * 97 + 1) / 1000).filter((v) => Math.round(v * 100) / 100 !== v);
    const texts = written(values);
    expect(texts.length).toBeGreaterThan(8_000);
    expect(refused(texts)).toEqual(texts);
  }, 120_000);
});
