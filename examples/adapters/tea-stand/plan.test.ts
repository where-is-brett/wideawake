import { readFileSync } from 'node:fs';
import { validateDisplay } from '../../../format/display.ts';
import { mapStatus, planFrom } from './map.ts';
import type { PlanPart, StatusRecord } from './map.ts';

const fixtureText = readFileSync(new URL('./fixtures/status.json', import.meta.url), 'utf8');
const rec = JSON.parse(fixtureText) as StatusRecord;
const built40 = { commit: '0123456789abcdef0123456789abcdef01234567', at: '2026-12-02T09:30:00Z' };
const fixturePart = rec.plan as PlanPart;

it('the sample part maps to now, next and later', () => {
  expect(mapStatus(rec, built40, 2).plan).toEqual({
    now: {
      id: 'first-cup',
      title: 'A customer orders one cup and Robin sees the order',
      done: 3,
      total: 5,
      short: 'One cup, start to end',
      pieces: [
        { id: 'menu-board', title: 'The menu board', group: 'menu', state: 'done', day: '2026-11-20', waits: [] },
        { id: 'order-slip', title: 'The order slip', group: 'counter', state: 'done', day: '2026-11-24', waits: [] },
        { id: 'order-list', title: "Robin's order list", group: 'counter', state: 'done', day: '2026-11-28', waits: [] },
        { id: 'taking-money', title: 'Taking the money', group: 'counter', state: 'building', day: null, waits: ['q2'] },
        { id: 'one-order', title: 'One order followed from slip to list', group: null, state: 'todo', day: null, waits: [] },
      ],
    },
    next: [
      { id: 'card-payments', title: 'Paying by card at the counter' },
      { id: 'pre-orders', title: 'Orders placed the day before' },
    ],
    later: ['A loyalty card', 'A second stand at the market'],
    past: [{ id: 'a-place', title: 'The stand has a place', day: '2026-11-10' }],
    asks: ['q1'],
  });
});

it('a display with the plan passes validateDisplay', () => {
  const r = validateDisplay(mapStatus(rec, built40, 2));
  expect(r.ok).toBe(true);
  if (r.ok) expect(r.display.plan).toEqual(planFrom(fixturePart));
});

it('the shipped fixture gives a display whose plan is planFrom of its plan part, now 3 of 5', () => {
  const d = mapStatus(JSON.parse(fixtureText) as StatusRecord, built40, 2);
  expect(d.plan).toEqual(planFrom(fixturePart));
  expect(d.plan?.now).toMatchObject({ done: 3, total: 5 });
});

it('no current gives now: null', () => {
  const part: PlanPart = { ...fixturePart, current: null };
  expect(planFrom(part).now).toBeNull();
});

it('a current with no steps gives done 0 and total 0', () => {
  const part: PlanPart = { ...fixturePart, current: { id: 'x', title: 'Y', steps: [] } };
  expect(planFrom(part).now).toEqual({ id: 'x', title: 'Y', done: 0, total: 0 });
});

it('format 1 gives no plan key', () => {
  expect('plan' in mapStatus(rec, built40, 1)).toBe(false);
});

it('the plan shares nothing with the part', () => {
  const part = structuredClone(fixturePart);
  const p = planFrom(part);
  expect(p.next).not.toBe(part.upcoming);
  expect(p.later).not.toBe(part.someday);
  expect(p.next[0]).not.toBe(part.upcoming[0]);
});
