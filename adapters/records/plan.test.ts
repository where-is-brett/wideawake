import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { validateDisplay } from '../../format/display.ts';
import type { Display, Plan } from '../../format/display.ts';
import { screenDisplay } from '../../format/screen.ts';
import { mapRecords } from './map.ts';
import { planFromStatus } from './plan.ts';
import { readFolder } from './read.ts';
import { commitProject, fixtureFiles, memoryTree } from './test-kit.ts';

const BUILT = { commit: '0123456789abcdef0123456789abcdef01234567', at: '2026-12-21T09:00:00Z' };
const NOW = new Date('2026-12-21T09:00:00Z');

// Made-up personal details, built at run time so no file holds one whole.
const EMAIL = ['sam', 'harbor.invalid'].join(String.fromCharCode(0x40));
const PHONE = ['555', '0100', '0199'].join(' ');
const PHONE_ID = ['555', '0100', '0199'].join('-');

const piece = (name: string, status: string) => ({ piece: name, status });
const leg = (stream: string, pieces: unknown[]) => ({ stream, leg: `The ${stream} leg`, pieces });
const nowOf = (o: Record<string, unknown> = {}) => ({
  id: 'first-order',
  title: 'The first order',
  has_page: true,
  legs: [leg('shop', [piece('p1', 'landed'), piece('p2', 'agreed')]), leg('orders', [piece('p3', 'next')])],
  proof: 'One order seen.',
  ...o,
});
const nextOf = (id: string, title = `Title of ${id}`) => ({ id, title, has_page: false });
const statusOf = (o: { now?: unknown; next?: unknown; later?: unknown }) => ({
  plan: {
    has_roadmap: true,
    destination: 'Somewhere good.',
    now: o.now === undefined ? null : o.now,
    next: o.next === undefined ? [] : o.next,
    later: o.later === undefined ? [] : o.later,
    done: [],
    in_design: [],
    warnings: [],
  },
});

function run(status: unknown): { plan: Plan | null; notes: string[] } {
  const notes: string[] = [];
  const plan = planFromStatus(status, (line) => notes.push(line));
  return { plan, notes };
}

describe('a whole block maps', () => {
  const status = statusOf({
    now: nowOf({
      legs: [
        leg('shop', [piece('p1', 'landed'), piece('p2', 'agreed')]),
        leg('orders', [piece('p3', 'next'), piece('p2', 'agreed')]),
      ],
    }),
    next: [nextOf('n-b', 'Second'), nextOf('n-a', 'First')],
    later: ['One day', 'Another day'],
  });

  it('counts each piece once and drops what the display does not carry', () => {
    const { plan, notes } = run(status);
    expect(plan).toEqual({
      now: { id: 'first-order', title: 'The first order', done: 1, total: 3 },
      next: [{ id: 'n-b', title: 'Second' }, { id: 'n-a', title: 'First' }],
      later: ['One day', 'Another day'],
    });
    expect(Object.keys(plan!)).toEqual(['now', 'next', 'later']);
    expect(Object.keys(plan!.now!)).toEqual(['id', 'title', 'done', 'total']);
    expect(notes).toEqual([]);
  });

  it('passes the format and the screen inside a display', () => {
    const base = mapRecords(memoryTree(fixtureFiles('quiet')), BUILT);
    if ('refusal' in base) throw new Error(base.refusal);
    const display = { ...base.display, plan: run(status).plan } as Display;
    const checked = validateDisplay(display);
    expect(checked.ok).toBe(true);
    expect(screenDisplay(display)).toEqual([]);
  });
});

describe('no block', () => {
  it('gives null and no note when there is no plan, or it is not an object', () => {
    for (const status of [{}, null, undefined, 'x', 5, { plan: null }, { plan: 'x' }, { plan: 5 }, { plan: [] }]) {
      expect(run(status)).toEqual({ plan: null, notes: [] });
    }
  });

  it('gives null when now is null and next and later are empty', () => {
    expect(run(statusOf({}))).toEqual({ plan: null, notes: [] });
  });
});

describe('each refusal leaves out only its own entry', () => {
  const keep = ['A kept line'];

  it('Now: an id that cannot be one', () => {
    const { plan, notes } = run(statusOf({ now: nowOf({ id: 'Bad Id' }), later: keep }));
    expect(plan).toEqual({ now: null, next: [], later: keep });
    expect(notes).toEqual(['plan: Now: left out: the name cannot be an id']);
  });

  it('Now: a blank title', () => {
    const { plan, notes } = run(statusOf({ now: nowOf({ title: '  ' }), later: keep }));
    expect(plan).toEqual({ now: null, next: [], later: keep });
    expect(notes).toEqual(['plan: Now: left out: the text is blank']);
  });

  it('Now: a title over 200 characters', () => {
    const { plan, notes } = run(statusOf({ now: nowOf({ title: 'x'.repeat(201) }), later: keep }));
    expect(plan).toEqual({ now: null, next: [], later: keep });
    expect(notes).toEqual(['plan: Now: left out: a text is too long']);
  });

  it('Now: a title of exactly 200 characters is kept', () => {
    const { plan, notes } = run(statusOf({ now: nowOf({ title: 'x'.repeat(200) }) }));
    expect(plan!.now!.title).toHaveLength(200);
    expect(notes).toEqual([]);
  });

  it('Now: a title holding an email address', () => {
    const { plan, notes } = run(statusOf({ now: nowOf({ title: `Write to ${EMAIL}` }), later: keep }));
    expect(plan).toEqual({ now: null, next: [], later: keep });
    expect(notes).toEqual(['plan: Now: left out: a text holds an email address or phone number']);
  });

  it('Now: legs adding up to 10,001 distinct pieces', () => {
    const pieces = Array.from({ length: 10_001 }, (_, i) => piece(`piece-${i}`, 'next'));
    const { plan, notes } = run(statusOf({ now: nowOf({ legs: [leg('shop', pieces)] }), later: keep }));
    expect(plan).toEqual({ now: null, next: [], later: keep });
    expect(notes).toEqual(['plan: Now: left out: the counts are too large']);
  });

  it('Now: 10,000 distinct pieces are kept', () => {
    const pieces = Array.from({ length: 10_000 }, (_, i) => piece(`piece-${i}`, i === 0 ? 'landed' : 'next'));
    const { plan, notes } = run(statusOf({ now: nowOf({ legs: [leg('shop', pieces)] }) }));
    expect(plan!.now).toMatchObject({ done: 1, total: 10_000 });
    expect(notes).toEqual([]);
  });

  it('Next: an id equal to the one under Now', () => {
    const { plan, notes } = run(statusOf({ now: nowOf(), next: [nextOf('first-order'), nextOf('n-ok')] }));
    expect(plan!.next).toEqual([{ id: 'n-ok', title: 'Title of n-ok' }]);
    expect(plan!.now).not.toBeNull();
    expect(notes).toEqual(['plan: Next first-order: left out: the id is used twice']);
  });

  it('Next: two entries with one id keep the first', () => {
    const { plan, notes } = run(statusOf({ next: [nextOf('n-a', 'First'), nextOf('n-a', 'Again'), nextOf('n-b')] }));
    expect(plan!.next).toEqual([{ id: 'n-a', title: 'First' }, { id: 'n-b', title: 'Title of n-b' }]);
    expect(notes).toEqual(['plan: Next n-a: left out: the id is used twice']);
  });

  it('Next: a blank title, a long title and a screened title each leave out their own entry', () => {
    const { plan, notes } = run(
      statusOf({
        next: [nextOf('n-blank', ''), nextOf('n-long', 'y'.repeat(201)), nextOf('n-mail', EMAIL), nextOf('n-ok')],
      }),
    );
    expect(plan!.next).toEqual([{ id: 'n-ok', title: 'Title of n-ok' }]);
    expect(notes).toEqual([
      'plan: Next n-blank: left out: the text is blank',
      'plan: Next n-long: left out: a text is too long',
      'plan: Next n-mail: left out: a text holds an email address or phone number',
    ]);
  });

  it('Now: an id that is a phone number is left out, and the note names no id', () => {
    const { plan, notes } = run(statusOf({ now: nowOf({ id: PHONE_ID }), later: keep }));
    expect(plan).toEqual({ now: null, next: [], later: keep });
    expect(notes).toEqual(['plan: Now: left out: a text holds an email address or phone number']);
  });

  it('Next: an id that is a phone number is left out, and the note names no id', () => {
    const { plan, notes } = run(statusOf({ next: [nextOf(PHONE_ID), nextOf('n-ok')] }));
    expect(plan!.next).toEqual([{ id: 'n-ok', title: 'Title of n-ok' }]);
    expect(notes).toEqual(['plan: Next: left out: a text holds an email address or phone number']);
  });

  it('Next: an id that cannot be one is left out, and the note names no id', () => {
    const { plan, notes } = run(statusOf({ next: [nextOf('Bad Id'), nextOf('n-ok')] }));
    expect(plan!.next).toEqual([{ id: 'n-ok', title: 'Title of n-ok' }]);
    expect(notes).toEqual(['plan: Next: left out: the name cannot be an id']);
  });

  it('Later: a line with a phone number', () => {
    const { plan, notes } = run(statusOf({ later: ['Before', `Ring ${PHONE}`, 'After'] }));
    expect(plan).toEqual({ now: null, next: [], later: ['Before', 'After'] });
    expect(notes).toEqual(['plan: a Later line: left out: a text holds an email address or phone number']);
  });

  it('Later: a blank line and a long line', () => {
    const { plan, notes } = run(statusOf({ later: ['', 'z'.repeat(201), 'Kept'] }));
    expect(plan!.later).toEqual(['Kept']);
    expect(notes).toEqual(['plan: a Later line: left out: the text is blank', 'plan: a Later line: left out: a text is too long']);
  });

  it('Next: 25 entries keep the first 20 and give one note', () => {
    const next = Array.from({ length: 25 }, (_, i) => nextOf(`n-${i}`));
    const { plan, notes } = run(statusOf({ next }));
    expect(plan!.next.map((e) => e.id)).toEqual(next.slice(0, 20).map((e) => e.id));
    expect(notes).toEqual(['plan: Next: left out: past 20 entries']);
  });

  it('Next: the cut at 20 is on the core list, before the checks', () => {
    const next = Array.from({ length: 25 }, (_, i) => nextOf(`n-${i}`, i === 2 ? '' : undefined));
    const { plan, notes } = run(statusOf({ next }));
    expect(plan!.next).toHaveLength(19);
    expect(plan!.next.map((e) => e.id)).not.toContain('n-2');
    expect(plan!.next.map((e) => e.id)).not.toContain('n-20');
    expect(notes).toEqual(['plan: Next n-2: left out: the text is blank', 'plan: Next: left out: past 20 entries']);
  });

  it('Next: an id equal to a Now that was left out is kept', () => {
    const { plan, notes } = run(statusOf({ now: nowOf({ title: ' ' }), next: [nextOf('first-order')] }));
    expect(plan).toEqual({ now: null, next: [{ id: 'first-order', title: 'Title of first-order' }], later: [] });
    expect(notes).toEqual(['plan: Now: left out: the text is blank']);
  });

  it('Later: 25 lines keep the first 20 and give one note', () => {
    const later = Array.from({ length: 25 }, (_, i) => `Line ${i}`);
    const { plan, notes } = run(statusOf({ later }));
    expect(plan!.later).toEqual(later.slice(0, 20));
    expect(notes).toEqual(['plan: Later: left out: past 20 entries']);
  });
});

describe('a shape that cannot be read', () => {
  it('now a string: left out with a note', () => {
    expect(() => run(statusOf({ now: 'first-order', later: ['Kept'] }))).not.toThrow();
    const { plan, notes } = run(statusOf({ now: 'first-order', later: ['Kept'] }));
    expect(plan).toEqual({ now: null, next: [], later: ['Kept'] });
    expect(notes).toEqual(['plan: Now: left out: the shape cannot be read']);
  });

  it('a leg with no pieces: now left out with a note', () => {
    const { plan, notes } = run(statusOf({ now: nowOf({ legs: [{ stream: 'shop', leg: 'A leg' }] }), later: ['Kept'] }));
    expect(plan).toEqual({ now: null, next: [], later: ['Kept'] });
    expect(notes).toEqual(['plan: Now: left out: the shape cannot be read']);
  });

  it('a next entry with a numeric id: that entry left out with a note', () => {
    const { plan, notes } = run(statusOf({ next: [{ id: 5, title: 'Five', has_page: false }, nextOf('n-ok')] }));
    expect(plan!.next).toEqual([{ id: 'n-ok', title: 'Title of n-ok' }]);
    expect(notes).toEqual(['plan: Next: left out: the shape cannot be read']);
  });

  it('a later value that is not a list: left out with a note', () => {
    const { plan, notes } = run(statusOf({ next: [nextOf('n-ok')], later: 'Kept' }));
    expect(plan).toEqual({ now: null, next: [{ id: 'n-ok', title: 'Title of n-ok' }], later: [] });
    expect(notes).toEqual(['plan: Later: left out: the shape cannot be read']);
  });

  it('a later line that is not text: left out with a note', () => {
    const { plan, notes } = run(statusOf({ later: [7, 'Kept'] }));
    expect(plan!.later).toEqual(['Kept']);
    expect(notes).toEqual(['plan: a Later line: left out: the shape cannot be read']);
  });
});

// The block the planned project's records give, written out in full.
const EXPECTED: Plan = {
  now: { id: 'night-round', title: 'Every lamp lit on one night round', done: 1, total: 3 },
  next: [{ id: 'pier-lamps', title: 'Lamps along the pier' }],
  later: ['A lamp for every boat', 'A second harbour'],
};

describe('end to end, on the planned project', () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const r of roots) rmSync(r, { recursive: true, force: true });
  });

  it('the records in memory give the block and no plan note', () => {
    const r = mapRecords(memoryTree(fixtureFiles('planned')), BUILT);
    if ('refusal' in r) throw new Error(r.refusal);
    expect(r.display.plan).toEqual(EXPECTED);
    expect(r.notes.filter((n) => n.startsWith('plan:'))).toEqual([]);
    expect(validateDisplay(r.display).ok).toBe(true);
  });

  it('the records committed and read from the folder give the same block', () => {
    const repo = commitProject(fixtureFiles('planned'));
    roots.push(dirname(repo));
    const r = readFolder(repo, NOW);
    if ('refusal' in r) throw new Error(r.refusal);
    expect(r.display.plan).toEqual(EXPECTED);
  });
});
