// How many places a list may hold: the build and the courier count alike. A place is each value of the list, each list and
// each group of values, all but `format` and the list as a whole.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Display, NewsLine } from '../format/display.ts';
import { exampleDisplay } from '../format/example-display.ts';
import { runBuild } from './build.ts';
import { realisticDisplay } from './courier/realistic-display.ts';
import { fakeBin, runZsh, testCopy } from './courier/harness.ts';

const dir = mkdtempSync(join(tmpdir(), 'wideawake-places-'));
const home = join(dir, 'home');
const spool = join(dir, 'spool');
for (const made of [home, spool]) mkdirSync(made);
// About the count, not the speed: on a busy Mac the shipped clock can stop a list this long.
const courier = testCopy(join(import.meta.dirname, 'courier', 'courier'), join(dir, 'lifted'), 'lifted');
const fakes = fakeBin(dir, {});

const before = { adapters: process.env['WIDEAWAKE_ADAPTERS'], spool: process.env['WIDEAWAKE_SPOOL'] };
beforeAll(() => {
  process.env['WIDEAWAKE_SPOOL'] = spool;
});
afterAll(() => {
  if (before.adapters === undefined) delete process.env['WIDEAWAKE_ADAPTERS'];
  else process.env['WIDEAWAKE_ADAPTERS'] = before.adapters;
  if (before.spool === undefined) delete process.env['WIDEAWAKE_SPOOL'];
  else process.env['WIDEAWAKE_SPOOL'] = before.spool;
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => rmSync(join(spool, 'display.json'), { force: true }));

// A folder of its own for each list, since an adapter is read once in a process.
const build = (display: Display) => {
  const adapters = mkdtempSync(join(dir, 'adapters-'));
  mkdirSync(join(adapters, 'made-up'));
  process.env['WIDEAWAKE_ADAPTERS'] = adapters;
  writeFileSync(join(adapters, 'made-up', 'index.ts'), `export const timeZone = 'UTC';\nexport const build = () => ({ display: ${JSON.stringify(display)} });\n`);
  return runBuild({ project: 'made-up', repo: '/made/up/repo', now: new Date('2026-12-02T09:00:00Z'), projectsDir: join(dir, 'projects') });
};
const courierSays = (display: Display) => {
  const file = join(dir, 'display.json');
  writeFileSync(file, JSON.stringify(display));
  // The lifted clock is 600 s, so the run itself is given 600 s and the case a minute more.
  const r = runZsh(courier, ['--check', file, '--kind', 'display'], { path: fakes, home, cwd: dir, timeout: 600_000 });
  return `${r.code} ${r.out.trimEnd()}`;
};

const line = (n: number): NewsLine => ({ day: '2026-12-01', text: `Made-up line ${n}` });
const lines = (n: number) => Array.from({ length: n }, (_, i) => line(i));

const example = (): Display => ({ ...structuredClone(exampleDisplay), built: { ...exampleDisplay.built, commit: 'a'.repeat(40) } });

// Every kind of value the courier takes: a text, a number, null, an empty list, and the names that may be left out. It
// refuses `heavy`, `reworked` and an item's `offersNone`, however short the list is.
function everyKind(): Display {
  const d = realisticDisplay(12, 2);
  d.vocab.noneOption = 'None of these';
  d.groups.forEach((g, i) => { g.place = i; });
  d.groups[2]!.news = [];
  Object.assign(d.decided[0]!, { by: 'principal', question: 'One page or two?', why: 'It is short.' });
  d.plan = {
    now: { id: 'p-1', title: 'The form', done: 1, total: 2, short: 'The form', pieces: [{ id: 'p-1a', title: 'The fields', group: null, state: 'done', day: '2026-12-01', waits: [] }, { id: 'p-1b', title: 'The button', group: 'group-a', state: 'building', day: null, waits: ['p-1a'] }] },
    next: [{ id: 'p-2', title: 'The list' }],
    later: ['A second page'],
    past: [{ id: 'p-0', title: 'The name', day: '2026-11-20' }],
    asks: ['q-1'],
  };
  return d;
}

const PLACES_OF_ALL_KINDS = 880;
// Filled with news, three places each, and with stages, one place each, to exactly this many.
function filledTo(places: number): Display {
  const d = everyKind();
  const left = places - PLACES_OF_ALL_KINDS;
  d.groups[0]!.news.push(...lines(700));
  d.groups[1]!.news.push(...lines(Math.floor(left / 3) - 700));
  for (let i = 0; i < left % 3; i += 1) d.groups[0]!.track.stages.push(`stage ${i}`);
  return d;
}

describe('the build and the courier count alike', { timeout: 660_000 }, () => {
  test('5000 places, of every kind of value: the build writes the list, and the courier takes it', async () => {
    const d = filledTo(5000);
    expect(await build(d)).toEqual({ sha256: expect.any(String) as string, path: join(spool, 'display.json') });
    expect(courierSays(d)).toBe('0 ok');
  });

  test('one place more: the build writes nothing, and the courier refuses it too', async () => {
    const d = filledTo(5001);
    expect(await build(d)).toEqual({ error: expect.stringContaining('display refused (413): 5001 places') as string });
    expect(existsSync(join(spool, 'display.json'))).toBe(false);
    expect(courierSays(d)).toMatch(/^1 refused \S+ too-large$/);
  });
});

describe('one list holds at most 1000 entries, in the build as in the courier', { timeout: 660_000 }, () => {
  const newsOf = (n: number): Display => {
    const d = everyKind();
    d.groups[1]!.news = lines(n);
    return d;
  };

  test('1000 entries: the build writes the list, and the courier takes it', async () => {
    const d = newsOf(1000);
    expect(await build(d)).toEqual({ sha256: expect.any(String) as string, path: join(spool, 'display.json') });
    expect(courierSays(d)).toBe('0 ok');
  });

  test('one more: the build writes nothing and names the list, and the courier refuses it too', async () => {
    const d = newsOf(1001);
    expect(await build(d)).toEqual({ error: 'display refused (413): groups[1].news has 1001 entries, and the script that sends from the Mac takes at most 1000 in one list' });
    expect(existsSync(join(spool, 'display.json'))).toBe(false);
    expect(courierSays(d)).toBe('1 refused groups[1].news shape');
  });

  test('each such list is named, and too many places are said beside them', async () => {
    const d = example();
    d.groups[0]!.news = lines(1001);
    d.decided = Array.from({ length: 1200 }, (_, i) => ({ id: `d-${i}`, group: null, text: 'Yes.', day: '2026-12-01' }));
    expect(await build(d)).toEqual({
      error: expect.stringMatching(/^display refused \(413\): groups\[0\]\.news has 1001 entries, and the script that sends from the Mac takes at most 1000 in one list; decided has 1200 entries, and [^;]*; \d+ places, and [^;]* decided takes the most of them: 6001 places for 1200 entries$/) as string,
    });
  });
});

describe('the refusal says how many, and what takes the most', () => {
  const MOST = (places: number, most: string) => ({ error: `display refused (413): ${places} places, and the script that sends from the Mac takes at most 5000. ${most}` });

  test('small questions', async () => {
    const d = example();
    d.items = Array.from({ length: 600 }, (_, i) => ({ id: `q-${i}`, group: null, order: i, answerAt: 'here', fields: [{ name: 'question', text: 'Which?' }], waiting: 0 }));
    expect(await build(d)).toEqual(MOST(6103, 'items takes the most of them: 6001 places for 600 entries'));
  });

  test('news, which is counted apart from the groups that hold it, over all of them', async () => {
    const d = example();
    for (const g of d.groups) g.news = lines(600);
    expect(await build(d)).toEqual(MOST(5610, 'news takes the most of them: 5403 places for 1800 entries'));
  });

  test('decisions', async () => {
    const d = example();
    d.decided = Array.from({ length: 999 }, (_, i) => ({ id: `d-${i}`, group: null, text: 'Yes.', day: '2026-12-01' }));
    expect(await build(d)).toEqual(MOST(5204, 'decided takes the most of them: 4996 places for 999 entries'));
  });

  test('one entry is said as one', async () => {
    const d = example();
    d.groups = [{ ...d.groups[0]!, track: { stages: Array.from({ length: 5000 }, (_, i) => `stage ${i}`), current: 0 }, news: [] }];
    d.items = [];
    d.decided = [];
    expect(await build(d)).toEqual({ error: expect.stringMatching(/ groups takes the most of them: 5009 places for 1 entry$/) as string });
  });

  test('a list that is refused for its form is not blamed for its size', async () => {
    const d = example();
    d.decided = Array.from({ length: 2000 }, () => ({ id: 'd-1', group: 'nowhere', text: 'Yes.', day: '2026-12-01' }));
    expect(await build(d)).toEqual({ error: expect.stringContaining('display refused (422)') as string });
  });
});
