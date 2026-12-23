// The optional keys the dashboard's look reads: the goal's pieces, past goals, an area's place and who decided what.
import { ID_RE, validateDisplay } from './display.ts';
import { exampleDisplay } from './example-display.ts';
import { exampleDisplayV2 } from './example-display-v2.ts';
import { screenDisplay } from './screen.ts';

const OLD_PLAN = {
  now: { id: 'first-cup', title: 'A customer orders one cup', done: 1, total: 3 },
  next: [{ id: 'card-payments', title: 'Paying by card' }],
  later: ['A loyalty card'],
};
const PLAN = {
  now: {
    ...OLD_PLAN.now,
    short: 'First cup',
    pieces: [
      { id: 'menu-board', title: 'The menu board', group: 'alpha', state: 'done', day: '2026-11-30', waits: [] },
      { id: 'order-form', title: 'The order form', group: 'beta', state: 'building', day: null, waits: ['v2-tap'] },
      { id: 'receipt', title: 'The receipt', group: null, state: 'todo', day: null, waits: [] },
    ],
  },
  next: OLD_PLAN.next,
  later: OLD_PLAN.later,
  past: [
    { id: 'the-stand', title: 'The stand is built', day: '2026-11-20' },
    { id: 'the-kettle', title: 'The kettle boils', day: '2026-11-10' },
  ],
  asks: ['v2-confirm'],
};

/** The version-2 example with two areas, each with a place, a plan holding every new key and one decision saying who and why. */
const full = (): any => {
  const d: any = structuredClone(exampleDisplayV2);
  d.groups = d.groups.slice(0, 2);
  d.groups[0].place = 0;
  d.groups[1].place = 1;
  Object.assign(d.decided[0], { by: 'principal', question: 'One page or two?', why: 'One page is read to the end.' });
  d.plan = structuredClone(PLAN);
  return d;
};
const edited = (edit: (d: any) => unknown): any => {
  const d = full();
  edit(d);
  return d;
};
const ok = (d: unknown) => {
  const r = validateDisplay(d);
  if (!r.ok) throw new Error(r.error);
  return r.display;
};
const refused = (edit: (d: any) => unknown): string => {
  const r = validateDisplay(edited(edit));
  return r.ok ? 'accepted' : r.error;
};
const refusedPlan = (edit: (p: any) => unknown): string => refused((d) => edit(d.plan));

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => `w${i}`);
const fill = (p: any, n: number): void => {
  p.now.pieces = ids(n).map((id) => ({ id, title: 'T', group: null, state: 'todo', day: null, waits: [] }));
  p.now.done = 0;
  p.now.total = n;
};
const fillPast = (p: any, n: number): void => {
  p.past = ids(n).map((id) => ({ id, title: 'T', day: '2026-11-01' }));
};

describe('the new keys of format 2', () => {
  it('takes every new key and gives it back as it was', () => {
    expect(ok(full())).toEqual(full());
  });

  it('writes the keys in the order of the interfaces', () => {
    expect(JSON.stringify(ok(full()))).toBe(JSON.stringify(full()));
  });

  it('a display without them comes back without them', () => {
    const d = ok({ ...structuredClone(exampleDisplayV2), plan: structuredClone(OLD_PLAN) });
    expect(Object.keys(d.plan!)).toEqual(['now', 'next', 'later']);
    expect(Object.keys(d.plan!.now!)).toEqual(['id', 'title', 'done', 'total']);
    expect(d.groups.some((g) => 'place' in g)).toBe(false);
    expect(Object.keys(d.decided[0]!)).toEqual(['id', 'group', 'text', 'day']);
  });
});

describe("the goal's pieces, past goals and asks", () => {
  it.each<[string, (p: any) => unknown, string]>([
    ['no piece', (p) => (p.now.pieces = []), 'plan.now.pieces: must hold 1 to 40'],
    ['41 pieces', (p) => fill(p, 41), 'plan.now.pieces: must hold 1 to 40'],
    ['one piece fewer than total', (p) => p.now.pieces.pop(), 'plan.now.pieces: are not as many as total'],
    ['one done more than done', (p) => (p.now.done -= 1), 'plan.now.pieces: are not as many done as done'],
    ['an unknown state', (p) => (p.now.pieces[1].state = 'waits'), 'plan.now.pieces[1].state: must be done, building or todo'],
    ['a day on a piece under way', (p) => (p.now.pieces[1].day = '2026-12-01'), 'plan.now.pieces[1].day: must be null until it is done'],
    ['a day off the calendar', (p) => (p.now.pieces[0].day = '2026-02-30'), 'plan.now.pieces[0].day: is not a day on the calendar'],
    ["the goal's id on a piece", (p) => (p.now.pieces[0].id = p.now.id), 'plan.now.pieces[0].id: duplicate id'],
    ["a piece's id in past", (p) => (p.past[0].id = p.now.pieces[0].id), 'plan.past[0].id: duplicate id'],
    ['11 waits', (p) => (p.now.pieces[1].waits = ids(11)), 'plan.now.pieces[1].waits: more than 10 entries'],
    ['the same id twice in waits', (p) => (p.now.pieces[1].waits = ['a', 'a']), 'plan.now.pieces[1].waits[1]: duplicate id'],
    ['21 past goals', (p) => fillPast(p, 21), 'plan.past: more than 20 entries'],
    ['a short name of 29', (p) => (p.now.short = 'x'.repeat(29)), 'plan.now.short: longer than 28 characters'],
    ['a short name of spaces', (p) => (p.now.short = '  '), 'plan.now.short: must hold a visible character'],
    ['11 asks', (p) => (p.asks = ids(11)), 'plan.asks: more than 10 entries'],
    ['the same id twice in asks', (p) => (p.asks = ['a', 'a']), 'plan.asks[1]: duplicate id'],
    ['a key a piece does not know', (p) => (p.now.pieces[0].extra = 1), 'plan.now.pieces[0].extra: unexpected key'],
    ['a piece with no waits', (p) => delete p.now.pieces[0].waits, 'plan.now.pieces[0].waits: missing'],
    ['a key a past goal does not know', (p) => (p.past[0].extra = 1), 'plan.past[0].extra: unexpected key'],
    ['a past goal with no day', (p) => delete p.past[0].day, 'plan.past[0].day: missing'],
    ["a piece's title of spaces", (p) => (p.now.pieces[1].title = '  '), 'plan.now.pieces[1].title: must hold a visible character'],
    ["a piece's title of 201", (p) => (p.now.pieces[1].title = 'x'.repeat(201)), 'plan.now.pieces[1].title: longer than 200 characters'],
    ["a past goal's title of spaces", (p) => (p.past[0].title = '  '), 'plan.past[0].title: must hold a visible character'],
    ["a past goal's title of 201", (p) => (p.past[0].title = 'x'.repeat(201)), 'plan.past[0].title: longer than 200 characters'],
    ["a piece's group of the wrong shape", (p) => (p.now.pieces[0].group = 'Bad Id'), `plan.now.pieces[0].group: does not match ${ID_RE}`],
    ["a past goal's day off the calendar", (p) => (p.past[0].day = '2026-02-30'), 'plan.past[0].day: is not a day on the calendar'],
  ])('refuses %s', (_n, edit, error) => {
    expect(refusedPlan(edit)).toBe(error);
  });

  it('accepts 40 pieces and a short name of 28 characters', () => {
    const d = ok(edited((x) => (fill(x.plan, 40), (x.plan.now.short = 'x'.repeat(28))))) as any;
    expect(d.plan.now.pieces).toHaveLength(40);
    expect(d.plan.now.short).toBe('x'.repeat(28));
  });

  it('accepts a done piece with no day', () => {
    const d = ok(edited((x) => (x.plan.now.pieces[0].day = null))) as any;
    expect(d.plan.now.pieces[0]).toMatchObject({ state: 'done', day: null });
  });

  it('accepts waits and asks that name no item, and a group that names no area', () => {
    const d = ok(
      edited((x) => {
        x.plan.now.pieces[1].waits = ['no-such-item'];
        x.plan.now.pieces[1].group = 'no-such-area';
        x.plan.asks = ['no-such-item'];
      }),
    ) as any;
    expect(d.plan.now.pieces[1].waits).toEqual(['no-such-item']);
    expect(d.plan.now.pieces[1].group).toBe('no-such-area');
    expect(d.plan.asks).toEqual(['no-such-item']);
  });

  it('accepts two pieces that wait on the same item, and that item in asks too', () => {
    const d = ok(
      edited((x) => {
        x.plan.now.pieces[1].waits = ['v2-tap'];
        x.plan.now.pieces[2].waits = ['v2-tap'];
        x.plan.asks = ['v2-tap'];
      }),
    ) as any;
    expect(d.plan.now.pieces[1].waits).toEqual(['v2-tap']);
    expect(d.plan.now.pieces[2].waits).toEqual(['v2-tap']);
    expect(d.plan.asks).toEqual(['v2-tap']);
  });

  it('accepts past goals out of order and keeps their order', () => {
    const d = ok(edited((x) => x.plan.past.reverse())) as any;
    expect(d.plan.past.map((g: any) => g.id)).toEqual(['the-kettle', 'the-stand']);
  });

  it.each<[string, (p: any) => unknown, (p: any) => unknown]>([
    ['a piece', (p) => (p.now.pieces[0].id = 'order-20261130-17'), (p) => p.now.pieces[0].id],
    ["a piece's waits", (p) => (p.now.pieces[1].waits = ['order-20261130-17']), (p) => p.now.pieces[1].waits[0]],
    ['asks', (p) => (p.asks = ['order-20261130-17']), (p) => p.asks[0]],
    ['past', (p) => (p.past[0].id = 'order-20261130-17'), (p) => p.past[0].id],
  ])('holds an id with digits by its shape and does not screen it, in %s', (_n, edit, read) => {
    const d = ok(edited((x) => edit(x.plan)));
    expect(read(d.plan)).toBe('order-20261130-17');
    expect(screenDisplay(d)).toEqual([]);
  });
});

describe("an area's place", () => {
  it('accepts the places 0 and 39', () => {
    const d = ok(edited((x) => (x.groups[1].place = 39))) as any;
    expect(d.groups.map((g: any) => g.place)).toEqual([0, 39]);
  });

  it.each([40, -1, 1.5, '1'])('refuses the place %j', (place) => {
    expect(refused((d) => (d.groups[1].place = place))).toBe('groups[1].place: must be a whole number from 0 to 39');
  });

  it('refuses the same place twice', () => {
    expect(refused((d) => (d.groups[1].place = 0))).toBe('groups[1].place: is used twice');
  });

  it('refuses a place on one area of two', () => {
    expect(refused((d) => delete d.groups[1].place)).toBe('groups: some have a place and some do not');
  });
});

describe('who decided, what was asked and why', () => {
  it('refuses a by that is neither of the two', () => {
    expect(refused((d) => (d.decided[0].by = 'lead'))).toBe('decided[0].by: must be principal or coordinator');
  });

  it('gives back a by of coordinator as given', () => {
    const d = ok(edited((x) => (x.decided[0].by = 'coordinator'))) as any;
    expect(d.decided[0].by).toBe('coordinator');
  });

  it.each<[string, string, unknown, string]>([
    ['question', 'no string', 5, 'must be a string'],
    ['question', 'of 8001 characters', 'x'.repeat(8001), 'longer than 8000 characters'],
    ['why', 'no string', 5, 'must be a string'],
    ['why', 'of 8001 characters', 'x'.repeat(8001), 'longer than 8000 characters'],
  ])('refuses a %s that is %s', (key, _n, value, error) => {
    expect(refused((d) => (d.decided[0][key] = value))).toBe(`decided[0].${key}: ${error}`);
  });

  it('accepts a question without a why', () => {
    const d = ok(edited((x) => delete x.decided[0].why)) as any;
    expect(d.decided[0].question).toBe('One page or two?');
    expect('why' in d.decided[0]).toBe(false);
  });
});

describe('format 1 takes none of them', () => {
  const v1 = (edit: (d: any) => unknown): string => {
    const d: any = structuredClone(exampleDisplay);
    edit(d);
    const r = validateDisplay(d);
    return r.ok ? 'accepted' : r.error;
  };

  it.each<[string, (d: any) => unknown, string]>([
    ['the plan that holds short, pieces, past and asks', (d) => (d.plan = structuredClone(PLAN)), 'plan: unexpected key'],
    ['place', (d) => (d.groups[0].place = 0), 'groups[0].place: unexpected key'],
    ['by', (d) => (d.decided[0].by = 'principal'), 'decided[0].by: unexpected key'],
    ['question', (d) => (d.decided[0].question = 'One page or two?'), 'decided[0].question: unexpected key'],
    ['why', (d) => (d.decided[0].why = 'One page is read to the end.'), 'decided[0].why: unexpected key'],
  ])('refuses %s', (_n, edit, error) => {
    expect(v1(edit)).toBe(error);
  });
});

describe('the screen reads the new texts', () => {
  // Put together at run time: no address stands whole in this file.
  const MAIL = ['someone', 'example.test'].join('@');

  it.each<[string, (d: any) => unknown]>([
    ['plan.now.short', (d) => (d.plan.now.short = MAIL)],
    ['plan.now.pieces[1].title', (d) => (d.plan.now.pieces[1].title = MAIL)],
    ['plan.past[0].title', (d) => (d.plan.past[0].title = MAIL)],
    ['decided[0].question', (d) => (d.decided[0].question = MAIL)],
    ['decided[0].why', (d) => (d.decided[0].why = MAIL)],
  ])('finds an address in %s', (path, edit) => {
    expect(screenDisplay(ok(edited(edit)))).toEqual([{ path, rule: 'email' }]);
  });
});
