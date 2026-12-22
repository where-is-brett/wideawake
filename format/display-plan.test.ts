import { ID_RE, validateDisplay } from './display.ts';
import { exampleDisplay } from './example-display.ts';
import { exampleDisplayV2 } from './example-display-v2.ts';
import { screenDisplay } from './screen.ts';
import { prepareDisplayWrite } from './store-sql.ts';

const PLAN = {
  now: { id: 'first-cup', title: 'A customer orders one cup', done: 3, total: 5 },
  next: [
    { id: 'card-payments', title: 'Paying by card' },
    { id: 'pre-orders', title: 'Orders the day before' },
  ],
  later: ['A loyalty card', 'A second stand'],
};
const withPlan = (plan: unknown): any => ({ ...structuredClone(exampleDisplayV2), plan });
const plan = (over: (p: any) => void): any => {
  const p = structuredClone(PLAN);
  over(p);
  return withPlan(p);
};
const nexts = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `n${i}`, title: 'T' }));

function refusedAs(d: any, error: string) {
  const r = validateDisplay(d);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toBe(error);
}

describe('the plan block', () => {
  it('accepts a plan and keeps it as given', () => {
    const r = validateDisplay(withPlan(PLAN));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.display.plan).toEqual(PLAN);
  });

  it('accepts no current piece, no next and no later', () => {
    const r = validateDisplay(withPlan({ now: null, next: [], later: [] }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.display.plan).toEqual({ now: null, next: [], later: [] });
  });

  it('refuses an extra key at plan', () => {
    refusedAs(plan((p) => (p.extra = 1)), 'plan.extra: unexpected key');
  });

  it('refuses an extra key at plan.now', () => {
    refusedAs(plan((p) => (p.now.extra = 1)), 'plan.now.extra: unexpected key');
  });

  it('refuses an extra key at plan.next[0]', () => {
    refusedAs(plan((p) => (p.next[0].extra = 1)), 'plan.next[0].extra: unexpected key');
  });

  it.each(['now', 'next', 'later'])('refuses a plan with no %s', (k) => {
    refusedAs(plan((p) => delete p[k]), `plan.${k}: missing`);
  });

  it('refuses a plan on format 1', () => {
    refusedAs({ ...structuredClone(exampleDisplay), plan: PLAN }, 'plan: unexpected key');
  });

  it('gives no plan key when the display has none', () => {
    const r = validateDisplay(structuredClone(exampleDisplayV2));
    expect(r.ok).toBe(true);
    if (r.ok) expect('plan' in r.display).toBe(false);
  });

  it('refuses a next of 21 entries and accepts 20', () => {
    refusedAs(plan((p) => (p.next = nexts(21))), 'plan.next: more than 20 entries');
    expect(validateDisplay(plan((p) => (p.next = nexts(20)))).ok).toBe(true);
  });

  it('refuses a later of 21 lines and accepts exactly 20', () => {
    refusedAs(plan((p) => (p.later = Array.from({ length: 21 }, () => 'L'))), 'plan.later: more than 20 entries');
    const r = validateDisplay(plan((p) => (p.later = Array.from({ length: 20 }, (_, i) => `L${i}`))));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.display.plan!.later).toHaveLength(20);
  });

  it('refuses a title of 201 characters', () => {
    const long = 'a'.repeat(201);
    refusedAs(plan((p) => (p.now.title = long)), 'plan.now.title: longer than 200 characters');
    refusedAs(plan((p) => (p.next[0].title = long)), 'plan.next[0].title: longer than 200 characters');
    refusedAs(plan((p) => (p.later[0] = long)), 'plan.later[0]: longer than 200 characters');
  });

  it('accepts a title and a line of exactly 200 characters', () => {
    const edge = 'a'.repeat(200);
    const r = validateDisplay(plan((p) => ((p.now.title = edge), (p.next[1].title = edge), (p.later[1] = edge))));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.display.plan!.now!.title).toBe(edge);
      expect(r.display.plan!.next[1]!.title).toBe(edge);
      expect(r.display.plan!.later[1]).toBe(edge);
    }
  });

  it('refuses an empty title', () => {
    refusedAs(plan((p) => (p.now.title = '')), 'plan.now.title: must hold a visible character');
    refusedAs(plan((p) => (p.next[1].title = '')), 'plan.next[1].title: must hold a visible character');
  });

  it('refuses a title of spaces only', () => {
    refusedAs(plan((p) => (p.now.title = '   ')), 'plan.now.title: must hold a visible character');
    refusedAs(plan((p) => (p.next[0].title = '   ')), 'plan.next[0].title: must hold a visible character');
  });

  it('refuses an empty later line', () => {
    refusedAs(plan((p) => (p.later[1] = '')), 'plan.later[1]: must hold a visible character');
  });

  it('refuses a later line of spaces only', () => {
    refusedAs(plan((p) => (p.later[0] = '   ')), 'plan.later[0]: must hold a visible character');
  });

  it('refuses a later entry that is not a string', () => {
    refusedAs(plan((p) => (p.later[1] = 5)), 'plan.later[1]: must be a string');
  });

  it('refuses a next entry that is not an object', () => {
    refusedAs(plan((p) => (p.next[0] = 'x')), 'plan.next[0]: must be an object');
  });

  it('refuses done above total', () => {
    refusedAs(plan((p) => ((p.now.done = 6), (p.now.total = 5))), 'plan.now.done: is more than total');
  });

  it('refuses a total of 10001 and accepts 10000', () => {
    refusedAs(plan((p) => (p.now.total = 10_001)), 'plan.now.total: more than 10000');
    expect(validateDisplay(plan((p) => ((p.now.total = 10_000), (p.now.done = 3)))).ok).toBe(true);
  });

  it('refuses a done that is not a whole number', () => {
    refusedAs(plan((p) => (p.now.done = 1.5)), 'plan.now.done: must be a whole number');
  });

  it('refuses a negative done', () => {
    refusedAs(plan((p) => (p.now.done = -1)), 'plan.now.done: must not be negative');
  });

  it('refuses a done that is a string', () => {
    refusedAs(plan((p) => (p.now.done = '3')), 'plan.now.done: must be a whole number');
  });

  it('refuses an id that is not an id', () => {
    refusedAs(plan((p) => (p.now.id = 'Bad Id')), `plan.now.id: does not match ${ID_RE}`);
    refusedAs(plan((p) => (p.next[0].id = 'Bad Id')), `plan.next[0].id: does not match ${ID_RE}`);
  });

  it('refuses the same id in now and next', () => {
    refusedAs(plan((p) => (p.next[1].id = 'first-cup')), 'plan.next[1].id: duplicate id');
  });

  it('refuses the same id twice in next', () => {
    refusedAs(plan((p) => (p.next[1].id = 'card-payments')), 'plan.next[1].id: duplicate id');
  });

  it('refuses a plan that is an array', () => {
    refusedAs(withPlan([]), 'plan: must be an object');
  });

  it('refuses a now that is a string', () => {
    refusedAs(plan((p) => (p.now = 'x')), 'plan.now: must be an object');
  });
});

describe('the screen reads the plan', () => {
  const MAIL = 'write to someone@example.test';
  const mailed = (): any => {
    const d = validateDisplay(plan((p) => ((p.now.title = MAIL), (p.next[1].title = MAIL), (p.later[0] = MAIL))));
    if (!d.ok) throw new Error(d.error);
    return d.display;
  };
  const FINDINGS = [
    { path: 'plan.now.title', rule: 'email' },
    { path: 'plan.next[1].title', rule: 'email' },
    { path: 'plan.later[0]', rule: 'email' },
  ];

  it('finds each of the three paths', () => {
    expect(screenDisplay(mailed())).toEqual(FINDINGS);
  });

  it('is refused by prepareDisplayWrite, with the screen as the cause', async () => {
    const r = await prepareDisplayWrite(JSON.stringify(mailed()), '2026-12-21T10:00:00Z');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(422);
      expect(r.error).toBe('display holds an email address or phone number');
      expect(r.findings).toEqual(FINDINGS);
    }
  });
});
