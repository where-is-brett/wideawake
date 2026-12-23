import { readFileSync } from 'node:fs';
import { validateDisplay } from '../../../format/display.ts';
import type { Display } from '../../../format/display.ts';
import { screenDisplay } from '../../../format/screen.ts';
import { mapStatus, planFrom } from './map.ts';
import type { PlanPart, StatusRecord } from './map.ts';

const fixtureText = readFileSync(new URL('./fixtures/status.json', import.meta.url), 'utf8');
const built = { commit: '0123456789abcdef0123456789abcdef01234567', at: '2026-12-02T09:30:00Z' };

type Area = StatusRecord['areas'][number];
type Step = NonNullable<PlanPart['current']>['steps'][number];

const fixture = (): StatusRecord => JSON.parse(fixtureText) as StatusRecord;
const shown = (r: StatusRecord = fixture()): Display => mapStatus(r, built, 2);
const planOf = (r: StatusRecord): PlanPart => r.plan!;
const stepsOf = (r: StatusRecord): Step[] => planOf(r).current!.steps;

// The fixture with every new part taken out, so that each case below adds only what it is about.
function bare(): StatusRecord {
  const r = fixture();
  for (const a of r.areas) delete a.place;
  for (const d of r.decided) {
    delete d.by;
    delete d.about;
    delete d.why;
  }
  delete planOf(r).past;
  delete planOf(r).asks;
  delete planOf(r).current!.short;
  for (const s of stepsOf(r)) {
    delete s.id;
    delete s.area;
    delete s.state;
    delete s.day;
    delete s.waits;
  }
  return r;
}

// The bare record with an id on every step, the least that sends pieces.
function withIds(): StatusRecord {
  const r = bare();
  stepsOf(r).forEach((s, i) => (s.id = `step-${i}`));
  return r;
}

function withPlaces(menu: number, counter: number): StatusRecord {
  const r = bare();
  r.areas[0]!.place = menu;
  r.areas[1]!.place = counter;
  return r;
}

const placesOf = (d: Display) => d.groups.map((g) => [g.id, g.place]);
const NO_PLACES = [
  ['menu', undefined],
  ['counter', undefined],
  ['loose', undefined],
];
const placeKeys = (d: Display) => d.groups.filter((g) => 'place' in g).map((g) => g.id);

// Where a display holds any of the new keys.
function newKeys(d: Display): string[] {
  const out: string[] = [];
  d.groups.forEach((g, i) => {
    if ('place' in g) out.push(`groups[${i}].place`);
  });
  d.decided.forEach((x, i) => {
    for (const k of ['by', 'question', 'why']) if (k in x) out.push(`decided[${i}].${k}`);
  });
  for (const k of ['past', 'asks']) if (d.plan && k in d.plan) out.push(`plan.${k}`);
  for (const k of ['short', 'pieces']) if (d.plan?.now && k in d.plan.now) out.push(`plan.now.${k}`);
  return out;
}

const PIECES = [
  { id: 'menu-board', title: 'The menu board', group: 'menu', state: 'done', day: '2026-11-20', waits: [] },
  { id: 'order-slip', title: 'The order slip', group: 'counter', state: 'done', day: '2026-11-24', waits: [] },
  { id: 'order-list', title: "Robin's order list", group: 'counter', state: 'done', day: '2026-11-28', waits: [] },
  { id: 'taking-money', title: 'Taking the money', group: 'counter', state: 'building', day: null, waits: ['q2'] },
  { id: 'one-order', title: 'One order followed from slip to list', group: null, state: 'todo', day: null, waits: [] },
];

describe('the sample fills the new keys', () => {
  it('holds the five pieces of the goal', () => {
    expect(shown().plan?.now?.pieces).toEqual(PIECES);
  });

  it('holds the short name', () => {
    expect(shown().plan?.now?.short).toBe('One cup, start to end');
  });

  it('holds the past goal', () => {
    expect(shown().plan?.past).toEqual([{ id: 'a-place', title: 'The stand has a place', day: '2026-11-10' }]);
  });

  it('asks the first question, by the id of its item', () => {
    const d = shown();
    expect(d.plan?.asks).toEqual(['q1']);
    expect(d.items.map((i) => i.id)).toContain('q1');
  });

  it('places the menu at 0, the counter at 1 and the loose group at 2', () => {
    expect(placesOf(shown())).toEqual([
      ['menu', 0],
      ['counter', 1],
      ['loose', 2],
    ]);
  });

  it('says who decided, and for the second decision the question and the reason', () => {
    expect(shown().decided).toEqual([
      { id: 'd1', group: 'counter', text: 'The stand sells hot tea only.', day: '2026-11-28', by: 'coordinator' },
      {
        id: 'd2',
        group: 'counter',
        text: 'The stand opens on Saturdays.',
        day: '2026-11-29',
        by: 'principal',
        question: 'Which day does the stand open first?',
        why: 'The market is on Saturdays.',
      },
    ]);
  });

  it('passes validateDisplay and comes back whole', () => {
    const d = shown();
    expect(d.plan?.now?.pieces).toHaveLength(5);
    const r = validateDisplay(JSON.parse(JSON.stringify(d)));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.display).toEqual(d);
  });

  it('gives the screen nothing to find', () => {
    const d = shown();
    expect(d.plan?.now?.pieces).toHaveLength(5);
    expect(screenDisplay(d)).toEqual([]);
  });

  it('has planFrom itself write the question ids small', () => {
    const p = planFrom(planOf(fixture()));
    expect(p.now?.pieces?.[3]?.waits).toEqual(['q2']);
    expect(p.asks).toEqual(['q1']);
  });
});

describe('what a hand-written record may hold', () => {
  it('a record with none of the new parts gives none of the new keys', () => {
    const d = shown(bare());
    expect(newKeys(d)).toEqual([]);
    expect(validateDisplay(JSON.parse(JSON.stringify(d))).ok).toBe(true);
  });

  it('a step without an id sends no pieces, and the counts stand', () => {
    const r = withIds();
    delete stepsOf(r)[4]!.id;
    const now = shown(r).plan!.now!;
    expect('pieces' in now).toBe(false);
    expect(now).toMatchObject({ done: 3, total: 5 });
  });

  it('a record with a place on one area only sends no place', () => {
    const r = bare();
    r.areas[0]!.place = 0;
    const d = shown(r);
    expect(placesOf(d)).toEqual(NO_PLACES);
    expect(placeKeys(d)).toEqual([]);
  });

  it('more than 40 steps send no pieces, and the counts stand', () => {
    const r = bare();
    planOf(r).current!.steps = Array.from({ length: 41 }, (_, i): Step => ({ id: `step-${i}`, text: `Step ${i}`, done: i < 2 }));
    const now = shown(r).plan!.now!;
    expect('pieces' in now).toBe(false);
    expect(now).toMatchObject({ done: 2, total: 41 });
  });

  it('format 1 gets none of it', () => {
    const r = withPlaces(0, 1);
    r.decided[0]!.by = 'principal';
    r.decided[0]!.about = 'Which day does the stand open first?';
    r.decided[0]!.why = 'The market is on Saturdays.';
    planOf(r).current!.short = 'One cup';
    planOf(r).past = [{ id: 'a-place', title: 'The stand has a place', day: '2026-11-10' }];
    planOf(r).asks = ['Q1'];
    stepsOf(r).forEach((s, i) => (s.id = `step-${i}`));
    const d = mapStatus(r, built, 1);
    expect('plan' in d).toBe(false);
    expect(newKeys(d)).toEqual([]);
    expect(validateDisplay(JSON.parse(JSON.stringify(d))).ok).toBe(true);
  });

  it('a goal with no steps sends no pieces, 0 of 0 stands, and the display is taken', () => {
    const r = bare();
    stepsOf(r).length = 0;
    const d = shown(r);
    expect('pieces' in d.plan!.now!).toBe(false);
    expect(d.plan!.now).toMatchObject({ done: 0, total: 0 });
    expect(validateDisplay(JSON.parse(JSON.stringify(d))).ok).toBe(true);
  });

  it('a place below 0 puts no place on any', () => {
    const d = shown(withPlaces(-1, 1));
    expect(placeKeys(d)).toEqual([]);
    expect(validateDisplay(JSON.parse(JSON.stringify(d))).ok).toBe(true);
  });

  it('a place that is not a whole number puts no place on any', () => {
    const d = shown(withPlaces(0.5, 1));
    expect(placeKeys(d)).toEqual([]);
    expect(validateDisplay(JSON.parse(JSON.stringify(d))).ok).toBe(true);
  });

  it('done alone decides done, whatever the state says or does not say', () => {
    const r = withIds();
    stepsOf(r)[0]!.state = 'building';
    const d = shown(r);
    expect(d.plan?.now?.pieces?.slice(0, 3).map((p) => [p.state, p.day])).toEqual([
      ['done', null],
      ['done', null],
      ['done', null],
    ]);
    expect(validateDisplay(JSON.parse(JSON.stringify(d))).ok).toBe(true);
  });

  it('a question named twice in waits or asks is sent once, in the order first named', () => {
    const r = withIds();
    stepsOf(r)[3]!.waits = ['Q2', 'q1', 'q2', 'Q1'];
    planOf(r).asks = ['Q2', 'Q1', 'q2', 'Q1'];
    const d = shown(r);
    expect(d.plan?.now?.pieces?.[3]?.waits).toEqual(['q2', 'q1']);
    expect(d.plan?.asks).toEqual(['q2', 'q1']);
    expect(validateDisplay(JSON.parse(JSON.stringify(d))).ok).toBe(true);
  });

  it('of 21 past goals the first 20 are sent, as the record has them', () => {
    const r = bare();
    const past = Array.from({ length: 21 }, (_, i) => ({ id: `goal-${i}`, title: `Goal ${i}`, day: `2026-10-${String(28 - i).padStart(2, '0')}` }));
    planOf(r).past = past;
    const d = shown(r);
    expect(d.plan?.past).toEqual(past.slice(0, 20));
    expect(validateDisplay(JSON.parse(JSON.stringify(d))).ok).toBe(true);
  });

  it('40 steps with ids send 40 pieces', () => {
    const r = bare();
    planOf(r).current!.steps = Array.from({ length: 40 }, (_, i): Step => ({ id: `step-${i}`, text: `Step ${i}`, done: i < 2 }));
    const d = shown(r);
    expect(d.plan?.now?.pieces).toHaveLength(40);
    expect(validateDisplay(JSON.parse(JSON.stringify(d))).ok).toBe(true);
  });

  it('a record with no areas puts no place on the loose group', () => {
    const r = bare();
    r.areas = [];
    const d = shown(r);
    expect(d.groups.map((g) => g.id)).toEqual(['loose']);
    expect(placeKeys(d)).toEqual([]);
    expect(validateDisplay(JSON.parse(JSON.stringify(d))).ok).toBe(true);
  });

  it('done false with state done gives todo', () => {
    const r = withIds();
    stepsOf(r)[3]!.state = 'done';
    const now = shown(r).plan!.now!;
    expect(now.pieces?.[3]?.state).toBe('todo');
    expect(now.done).toBe(3);
  });

  it('a day on a step that is not done gives null', () => {
    const r = withIds();
    stepsOf(r)[3]!.day = '2026-12-01';
    expect(shown(r).plan?.now?.pieces?.[3]?.day).toBeNull();
  });

  it('two areas with the same place put no place on any', () => {
    const d = shown(withPlaces(1, 1));
    expect(placesOf(d)).toEqual(NO_PLACES);
    expect(placeKeys(d)).toEqual([]);
  });

  it('a place above 39 puts no place on any', () => {
    const d = shown(withPlaces(0, 40));
    expect(placesOf(d)).toEqual(NO_PLACES);
    expect(placeKeys(d)).toEqual([]);
  });

  it('the loose group gets 2 when places 0 and 1 are taken', () => {
    expect(placesOf(shown(withPlaces(0, 1)))).toEqual([
      ['menu', 0],
      ['counter', 1],
      ['loose', 2],
    ]);
  });

  it('the loose group gets 0 when 39 is taken and 0 is free', () => {
    expect(placesOf(shown(withPlaces(39, 1)))).toEqual([
      ['menu', 39],
      ['counter', 1],
      ['loose', 0],
    ]);
  });

  it('40 areas with a place each leave none free, so no place on any', () => {
    const r = bare();
    const one = r.areas[0]!;
    r.areas = Array.from({ length: 40 }, (_, i): Area => ({ ...one, id: `area-${i}`, name: `Area ${i}`, place: i }));
    const d = shown(r);
    expect(d.groups).toHaveLength(41);
    expect(placeKeys(d)).toEqual([]);
  });
});

describe('the place the record names for the loose group', () => {
  const named = (place: number): StatusRecord => {
    const r = withPlaces(0, 1);
    r.loose = { place };
    return r;
  };
  const taken = (d: Display) => validateDisplay(JSON.parse(JSON.stringify(d))).ok;

  it('is kept when an area is added', () => {
    const r = named(5);
    expect(placesOf(shown(r))).toEqual([
      ['menu', 0],
      ['counter', 1],
      ['loose', 5],
    ]);
    r.areas.push({ ...r.areas[0]!, id: 'stall', name: 'Stall', place: 2 });
    const d = shown(r);
    expect(placesOf(d)).toEqual([
      ['menu', 0],
      ['counter', 1],
      ['stall', 2],
      ['loose', 5],
    ]);
    expect(taken(d)).toBe(true);
  });

  it('may be 39', () => {
    const d = shown(named(39));
    expect(placesOf(d)).toEqual([
      ['menu', 0],
      ['counter', 1],
      ['loose', 39],
    ]);
    expect(taken(d)).toBe(true);
  });

  it.each([
    ['no loose part', undefined],
    ['a loose part without a place', {}],
  ])('with %s the loose group takes the smallest free place', (_, loose) => {
    const r = withPlaces(0, 2);
    if (loose) r.loose = loose;
    const d = shown(r);
    expect(placesOf(d)).toEqual([
      ['menu', 0],
      ['counter', 2],
      ['loose', 1],
    ]);
    expect(taken(d)).toBe(true);
  });

  it.each([
    ['not a whole number', 2.5],
    ['below 0', -1],
    ['above 39', 40],
    ["an area's", 1],
  ])('when it is %s, no place is sent', (_, place) => {
    const d = shown(named(place));
    expect(placesOf(d)).toEqual(NO_PLACES);
    expect(placeKeys(d)).toEqual([]);
    expect(taken(d)).toBe(true);
  });

  it('is not sent when an area has no place', () => {
    const r = named(5);
    delete r.areas[1]!.place;
    const d = shown(r);
    expect(placeKeys(d)).toEqual([]);
    expect(taken(d)).toBe(true);
  });

  it('is not sent when it names 0 and an area uses 0', () => {
    const d = shown(named(0));
    expect(placeKeys(d)).toEqual([]);
    expect(taken(d)).toBe(true);
  });

  it('may be 0 when no area uses it', () => {
    const r = withPlaces(1, 2);
    r.loose = { place: 0 };
    const d = shown(r);
    expect(placesOf(d)).toEqual([
      ['menu', 1],
      ['counter', 2],
      ['loose', 0],
    ]);
    expect(taken(d)).toBe(true);
  });

  it('written as null, no place is sent', () => {
    const r = withPlaces(0, 1);
    r.loose = { place: null } as unknown as StatusRecord['loose'];
    const d = shown(r);
    expect(placeKeys(d)).toEqual([]);
    expect(taken(d)).toBe(true);
  });

  it('is kept when there are no areas', () => {
    const r = named(5);
    r.areas = [];
    const d = shown(r);
    expect(placesOf(d)).toEqual([['loose', 5]]);
    expect(taken(d)).toBe(true);
  });

  it('is not sent in format 1', () => {
    const d = mapStatus(named(5), built, 1);
    expect(newKeys(d)).toEqual([]);
    expect(taken(d)).toBe(true);
  });
});
