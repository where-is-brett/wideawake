import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { validateDisplay } from '../../format/display.ts';
import type { Display } from '../../format/display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { mapStatus, planFrom } from '../../examples/adapters/tea-stand/map.ts';
import type { PlanPart, StatusRecord } from '../../examples/adapters/tea-stand/map.ts';
import { fakeBin, runZsh, testCopy } from './harness.ts';

const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-courier-plan-'));
const home = join(dir, 'home');
mkdirSync(home);
// No case here asserts "late" or a deadline, so the copy has the clock lifted.
const copy = testCopy(script, join(dir, 'bin'), 'lifted');
const fakes = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const fixtureText = readFileSync(new URL('../../examples/adapters/tea-stand/fixtures/status.json', import.meta.url), 'utf8');
const record = JSON.parse(fixtureText) as StatusRecord;
// A made-up part, so cases (a)-(e) do not depend on the fixture; case (g) reads the shipped fixture.
const partOf = (): PlanPart => ({
  current: {
    id: 'first-cup',
    title: 'A customer orders one cup and Robin sees the order',
    steps: [
      { text: 'The menu board', done: true },
      { text: 'The order slip', done: true },
      { text: "Robin's order list", done: true },
      { text: 'Taking the money', done: false },
      { text: 'One order followed from slip to list', done: false },
    ],
  },
  upcoming: [
    { id: 'card-payments', title: 'Paying by card at the counter' },
    { id: 'pre-orders', title: 'Orders placed the day before' },
  ],
  someday: ['A loyalty card', 'A second stand at the market'],
});

let counter = 0;
function put(content: unknown): string {
  const file = join(dir, `f${counter++}.json`);
  writeFileSync(file, JSON.stringify(content));
  return file;
}
const verdict = (content: unknown) => {
  const r = runZsh(copy, ['--check', put(content), '--kind', 'display'], { path: fakes, home, cwd: dir });
  return `${r.code} ${r.out.trimEnd()}`;
};
type Loose = Record<string, unknown>;
// The courier's own eight keys, set to format 2, with the tea stand's plan.
const display = (): Display => ({ ...structuredClone(exampleDisplay), format: 2 }) as Display;
const withPlan = (): Loose => ({ ...display(), plan: planFrom(partOf()) });

describe('the optional plan key on format 2', () => {
  it('(a) a format-2 display with the tea stand plan passes', () => {
    expect(verdict(withPlan())).toBe('0 ok');
  });

  it('(b) a plan whose now is null passes', () => {
    const d = withPlan();
    (d.plan as Loose).now = null;
    expect(verdict(d)).toBe('0 ok');
  });

  it('(c) a plan on format 1 is refused as the display shape', () => {
    expect(verdict({ ...withPlan(), format: 1 })).toBe('1 refused display shape');
  });

  it('(d) a screened plan string is refused with its place', () => {
    const d = withPlan();
    ((d.plan as Loose).next as Loose[])[1]!.title = 'mail x@y.z please';
    expect(verdict(d)).toBe('1 refused plan.next[1].title email');
    const e = withPlan();
    ((e.plan as Loose).later as string[])[0] = 'ring 202 555 0143';
    expect(verdict(e)).toBe('1 refused plan.later[0] phone');
  });

  it('(e) an id place holds the id shape', () => {
    const d = withPlan();
    ((d.plan as Loose).now as Loose).id = 'Bad Id';
    expect(verdict(d)).toBe('1 refused plan.now.id shape');
  });

  it('(e2) the id shape holds in the next list too', () => {
    const d = withPlan();
    ((d.plan as Loose).next as Loose[])[0]!.id = 'Bad Id';
    expect(verdict(d)).toBe('1 refused plan.next[0].id shape');
  });

  it('(e3) a plan on format 3 or on a string "2" is refused as the display shape', () => {
    expect(verdict({ ...withPlan(), format: 3 })).toBe('1 refused display shape');
    expect(verdict({ ...withPlan(), format: '2' })).toBe('1 refused display shape');
  });

  it('(f) heavy and reworked pass on format 2, and stay refused on format 1', () => {
    expect(verdict({ ...display(), heavy: [] })).toBe('0 ok');
    expect(verdict({ ...display(), reworked: [] })).toBe('0 ok');
    expect(verdict({ ...display(), format: 1, heavy: [] })).toBe('1 refused display shape');
    expect(verdict({ ...display(), format: 1, reworked: [] })).toBe('1 refused display shape');
  });

  it('(g) the display mapStatus builds at format 2 from the shipped fixture passes', () => {
    const built = { commit: '0123456789abcdef0123456789abcdef01234567', at: '2026-12-02T09:30:00Z' };
    const d = mapStatus(JSON.parse(fixtureText) as StatusRecord, built, 2);
    expect(verdict(d)).toBe('0 ok');
  });
});

// Put together at run time: neither an address nor a long number stands whole in this file.
const DIGITS = ['20255', '50143'].join('');
const MAIL = ['robin', 'example.test'].join(String.fromCharCode(64));

type Sizes = { pieces: number; waits: number; past: number; next: number; later: number; asks: number };
/** The example display of format 2 with every key of the look, its lists as long as asked. */
function lookDisplay(n: Sizes): Loose {
  const d = structuredClone(exampleDisplayV2);
  const areas = d.groups.map((g) => g.id);
  const seq = <T>(length: number, one: (i: number) => T): T[] => Array.from({ length }, (_, i) => one(i));
  const pieces = seq(n.pieces, (i) => {
    const state = (['done', 'building', 'todo'] as const)[i % 3]!;
    return {
      id: `piece-${i}`,
      title: `Piece ${i} of the stand`,
      group: i % 5 === 4 ? null : areas[i % areas.length]!,
      state,
      day: state === 'done' ? '2026-12-01' : null,
      waits: seq(n.waits, (j) => `q-${j}`),
    };
  });
  return {
    ...d,
    groups: d.groups.map((g, i) => ({ ...g, place: i })),
    decided: d.decided.map((e) => ({ ...e, by: 'principal', question: 'One page or two?', why: 'Fewer taps for the customer.' })),
    plan: {
      now: {
        id: 'first-cup',
        title: 'A customer orders one cup and Robin sees the order',
        short: 'The first cup',
        done: pieces.filter((p) => p.state === 'done').length,
        total: pieces.length,
        pieces,
      },
      next: seq(n.next, (i) => ({ id: `next-${i}`, title: `Goal ${i} to come` })),
      later: seq(n.later, (i) => `Idea ${i} for later`),
      past: seq(n.past, (i) => ({ id: `past-${i}`, title: `Goal ${i} reached`, day: '2026-11-20' })),
      asks: seq(n.asks, (i) => `q-${i}`),
    },
  };
}
/** The largest plan the format allows in its number of entries. */
const largest = (): Loose => lookDisplay({ pieces: 40, waits: 10, past: 20, next: 20, later: 20, asks: 10 });
/** The same keys with short lists, for the cases that need one place only. */
const small = (): Loose => lookDisplay({ pieces: 4, waits: 1, past: 2, next: 1, later: 1, asks: 2 });

/** A copy of `content` with `value` at the place `at`, which must be there already. */
function setAt(content: Loose, at: string, value: unknown): Loose {
  const out = structuredClone(content);
  const keys = at.split(/[.[\]]+/).filter(Boolean);
  const last = keys.pop()!;
  const holder = keys.reduce<Loose | undefined>((o, k) => o?.[k] as Loose | undefined, out);
  if (holder === undefined || !Object.prototype.hasOwnProperty.call(holder, last)) throw new Error(`no place ${at}`);
  holder[last] = value;
  return out;
}

describe('the keys of the look', () => {
  it('the site would take both displays these cases send', () => {
    for (const d of [largest(), small()]) {
      const r = validateDisplay(d);
      expect(r.ok ? 'ok' : r.error).toBe('ok');
    }
  });

  it('(h) the largest plan passes, null group and null day included', () => {
    expect(verdict(largest())).toBe('0 ok');
  }, 120_000);

  // The last places of each list, so a pattern that takes one digit only fails; piece 39 has no group, so 38 stands for it.
  it.each(['plan.now.pieces[39].id', 'plan.now.pieces[39].waits[9]', 'plan.past[19].id', 'plan.asks[9]', 'plan.now.pieces[38].group'])(
    '(i) %s may hold a long number',
    (at) => {
      expect(verdict(setAt(largest(), at, 'order-' + DIGITS))).toBe('0 ok');
    },
    120_000,
  );

  it('(j) an id place holds the id shape', () => {
    expect(verdict(setAt(small(), 'plan.now.pieces[0].id', 'Bad Id'))).toBe('1 refused plan.now.pieces[0].id shape');
  });

  it.each(['plan.now.short', 'plan.now.pieces[0].title', 'plan.now.pieces[0].state', 'plan.now.pieces[0].day', 'plan.past[0].title', 'decided[0].by', 'decided[0].question', 'decided[0].why'])(
    '(k) %s is screened',
    (at) => {
      expect(verdict(setAt(small(), at, MAIL))).toBe(`1 refused ${at} email`);
    },
  );

  it('(l) a day is held by shape', () => {
    expect(verdict(setAt(small(), 'plan.past[0].day', 'soon'))).toBe('1 refused plan.past[0].day shape');
  });
});
