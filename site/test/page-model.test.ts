import { exampleDisplay } from '../../format/example-display.ts';
import { homeModel, itemModel, listModel, otherOptions, relativeTime, runOrder, staleLine, statusLine } from '../public/app/model.js';

const NOW = new Date('2026-12-02T10:00:00Z');
const state = (over = {}) => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display: { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T09:30:00Z' } },
  receivedAt: '2026-12-02T09:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
  ...over,
});

describe('homeModel', () => {
  it('counts items and splits groups by whether they have items', () => {
    const m = homeModel(state(), NOW);
    expect(m.count).toBe(8);
    expect(m.needs.map((g) => g.id)).toEqual(['alpha', 'beta', 'gamma', '#loose']);
    expect(m.needs.map((g) => g.count)).toEqual([3, 2, 2, 1]);
    expect(m.needs[3]!.name).toBe('Not in a lane');
    expect(m.moving).toEqual([]);
  });

  it('puts groups with no items under moving, with stage details', () => {
    const display = { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.group !== 'gamma') };
    const m = homeModel(state({ display }), NOW);
    expect(m.moving.map((g) => g.id)).toEqual(['gamma']);
    expect(m.moving[0]).toMatchObject({ stage: '', stageIndex: -1, count: 0 });
    expect(m.needs[0]).toMatchObject({ stage: 'Build', stageIndex: 2, working: 'Building the intake form' });
    expect(m.needs[0]!.news).toEqual(['Form layout agreed', 'First draft of the copy']);
  });

  it('marks news after the previous visit, or all news when there is none', () => {
    expect([...homeModel(state(), NOW).newsDot].sort()).toEqual(['alpha', 'beta']);
    const m = homeModel(state({ previousVisit: '2026-12-01T08:00:00Z' }), NOW);
    expect([...m.newsDot].sort()).toEqual(['alpha', 'beta']);
    expect(homeModel(state({ previousVisit: '2026-12-02T08:00:00Z' }), NOW).newsDot.size).toBe(0);
    const m2 = homeModel(state({ previousVisit: '2026-11-30T20:00:00Z' }), NOW);
    expect([...m2.newsDot].sort()).toEqual(['alpha', 'beta']);
    expect(m2.decidedNew).toBe(0);
    expect(homeModel(state({ previousVisit: '2026-11-28T08:00:00Z' }), NOW).decidedNew).toBe(1);
    expect(homeModel(state({ previousVisit: '2026-11-29T08:00:00Z' }), NOW).decidedNew).toBe(1);
    expect(homeModel(state({ previousVisit: '2026-11-30T08:00:00Z' }), NOW).decidedNew).toBe(0);
    expect(homeModel(state(), NOW).decidedNew).toBe(2);
  });

  it('gives the allowance and the stale line', () => {
    expect(homeModel(state(), NOW).allowance).toBeNull();
    const usage = { ...exampleDisplay.usage!, allowance: { usedPercent: 42, at: '2026-12-02T07:00:00Z' } };
    expect(homeModel(state({ display: { ...exampleDisplay, usage } }), NOW).allowance).toBe(42);
    expect(homeModel(state(), NOW).stale).toBeNull();
  });

  it('is empty when there is no display', () => {
    const m = homeModel(state({ display: null }), NOW);
    expect(m).toMatchObject({ count: 0, needs: [], moving: [], decidedNew: 0, allowance: null, stale: null });
    expect(m.newsDot.size).toBe(0);
  });
});

describe('itemModel', () => {
  it('builds the decision with proposal, other options and more rows', () => {
    const m = itemModel(exampleDisplay, 'q-1')!;
    expect(m).toMatchObject({ id: 'q-1', groupName: 'Alpha', question: 'Should the form ask for a phone number?', proposal: 'No, email only.', waiting: 2 });
    expect(m.others).toEqual([]);
    expect(m.more).toEqual([
      { label: 'Why', text: 'Fewer fields, more completed forms.' },
      { label: 'What waits on it', text: '2 waiting' },
    ]);
  });

  it('lists options and orders more rows', () => {
    const m = itemModel(exampleDisplay, 'q-2')!;
    expect(m.proposal).toBeNull();
    expect(m.others).toEqual(['Green', 'Blue', 'Black', 'Orange']);
    expect(m.more).toEqual([{ label: 'If otherwise', text: 'Keep the current grey.' }]);
    expect(itemModel(exampleDisplay, 'q-6')!.more.map((r) => r.label)).toEqual(['Asked', 'What waits on it']);
  });

  it('uses the loose group name and returns null for an unknown id', () => {
    expect(itemModel(exampleDisplay, 'q-8')!.groupName).toBe('Not in a lane');
    expect(itemModel(exampleDisplay, 'nope')).toBeNull();
  });
});

describe('otherOptions', () => {
  it('drops an option equal to the proposal once case and a mark at the end are ignored', () => {
    expect(otherOptions('Yes, do it.', ['yes, do it', 'No'])).toEqual(['No']);
  });
  it('keeps an option that only contains the proposal', () => {
    expect(otherOptions('Keep A', ['Keep A and B'])).toEqual(['Keep A and B']);
  });
  it('keeps everything with no proposal', () => {
    expect(otherOptions(null, ['A', 'B'])).toEqual(['A', 'B']);
  });
});

describe('runOrder and listModel', () => {
  it('lists item ids in display order, all or for one group', () => {
    expect(runOrder(exampleDisplay, null)).toEqual(['q-1', 'q-2', 'q-7', 'q-3', 'q-4', 'q-5', 'q-6', 'q-8']);
    expect(runOrder(exampleDisplay, 'alpha')).toEqual(['q-1', 'q-2', 'q-7']);
    expect(runOrder(exampleDisplay, '#loose')).toEqual(['q-8']);
  });
  it('omits groups with no items', () => {
    const display = { ...exampleDisplay, items: exampleDisplay.items.filter((i) => i.group !== 'gamma') };
    const l = listModel(display);
    expect(l.map((g) => g.group.id)).toEqual(['alpha', 'beta', '#loose']);
    expect(l[0]!.items.map((i) => i.id)).toEqual(['q-1', 'q-2', 'q-7']);
    expect(l[0]!.items[0]).toEqual({ id: 'q-1', question: 'Should the form ask for a phone number?', proposal: 'No, email only.', held: false });
  });
});

describe('staleLine', () => {
  const fresh = { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T09:55:00Z' } };
  const at = (mins: number) => state({ display: fresh, receivedAt: new Date(NOW.getTime() - mins * 60000).toISOString() });
  it('is null at 1 h 59 min and set at 2 h 01 min', () => {
    expect(staleLine(at(119), NOW)).toBeNull();
    expect(staleLine(at(121), NOW)).toBe('Last brought up to date 2 hours ago');
  });
  it('is null with no display, and falls back to the build time without receivedAt', () => {
    expect(staleLine(state({ display: null }), NOW)).toBeNull();
    expect(staleLine(state({ display: exampleDisplay, receivedAt: null }), new Date('2026-12-02T12:00:00Z'))).toBe('Last brought up to date 2 hours ago');
  });
  it.each([
    ['a display that is a string', 'x'],
    ['an empty display', {}],
    ['a format-2 display without a build', { format: 2, items: [] }],
    ['a build that is not an object', { ...exampleDisplay, built: null }],
  ])('gives null and does not throw for %s', (_name, display) => {
    expect(staleLine(state({ display, receivedAt: '2026-12-02T09:59:00Z' }) as never, NOW)).toBeNull();
  });
  it('shows the line for an old build that arrived just now', () => {
    const old = { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T06:30:00Z' } };
    expect(staleLine(state({ display: old, receivedAt: '2026-12-02T09:59:00Z' }), NOW)).toBe('Last brought up to date 3 hours ago');
  });
});

describe('statusLine', () => {
  const at = (mins: number, over = {}) => state({ receivedAt: new Date(NOW.getTime() - mins * 60000).toISOString(), display: { ...exampleDisplay, built: { ...exampleDisplay.built, at: new Date(NOW.getTime() - mins * 60000).toISOString() } }, ...over });
  it('reads time and the first 7 of the commit, fresh', () => {
    expect(statusLine(at(5), NOW)).toEqual({ text: 'Brought up to date at 22:55, from build abc1234', stale: false });
  });
  it('cuts a long commit to 7', () => {
    const s = at(5);
    s.display = { ...s.display, built: { ...s.display.built, commit: 'abcdef0123456789' } };
    expect(statusLine(s, NOW)!.text).toBe('Brought up to date at 22:55, from build abcdef0');
  });
  it('takes the stale wording past two hours, and not at 1 h 59', () => {
    expect(statusLine(at(119), NOW)!.stale).toBe(false);
    expect(statusLine(at(121), NOW)).toEqual({ text: 'Last brought up to date 2 hours ago, from build abc1234', stale: true });
  });
  it('measures from the older of receivedAt and built.at', () => {
    const old = { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T06:30:00Z' } };
    expect(statusLine(state({ display: old, receivedAt: '2026-12-02T09:59:00Z' }), NOW)!.text).toContain('3 hours ago');
  });
  it('adds the day when the fresh time is not today (local)', () => {
    // 2 Dec 10:00Z is 23:00 local; 1 Dec 11:30Z is 2 Dec 00:30 local, so use 1 Dec 10:30Z = 1 Dec 23:30 local
    const now = new Date('2026-12-01T10:45:00Z');
    const s = state({ receivedAt: '2026-12-01T10:30:00Z', display: { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-01T10:30:00Z' } } });
    expect(statusLine(s, now)!.text).toBe('Brought up to date at 23:30, from build abc1234');
    expect(statusLine(s, new Date('2026-12-01T12:00:00Z'))!.text).toBe('Brought up to date on 1 Dec 2026 at 23:30, from build abc1234');
  });
  it('is null with no display', () => {
    expect(statusLine(state({ display: null }), NOW)).toBeNull();
  });
});

describe('relativeTime', () => {
  it('names the local day, not the UTC day', () => {
    const was = process.env.TZ;
    process.env.TZ = 'Pacific/Auckland';
    try {
      // 2 Dec 10:00Z is 2 Dec 23:00 local; 30 Nov 18:00Z is 1 Dec 07:00 local: yesterday.
      expect(relativeTime('2026-11-30T18:00:00Z', NOW)).toBe('yesterday');
      // 28 Nov 18:00Z is 29 Nov 07:00 local.
      expect(relativeTime('2026-11-28T18:00:00Z', NOW)).toBe('29 Nov 2026');
    } finally {
      if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
    }
  });
});

describe('relativeTime table', () => {
  it.each([
    ['2026-12-02T09:59:40Z', 'just now'],
    ['2026-12-02T09:55:00Z', '5 minutes ago'],
    ['2026-12-02T09:59:00Z', '1 minute ago'],
    ['2026-12-02T07:00:00Z', '3 hours ago'],
    ['2026-12-01T06:00:00Z', 'yesterday'],
    ['2026-11-28T07:00:00Z', '28 Nov 2026'],
  ])('%s -> %s', (iso, want) => {
    expect(relativeTime(iso, NOW)).toBe(want);
  });
});

describe('run order follows the list', () => {
  it('equals listModel flattened, even when a loose item comes first', () => {
    const items = exampleDisplay.items.map((i) => ({ ...i }));
    items.find((i) => i.id === 'q-8')!.order = 0;
    items.find((i) => i.id === 'q-5')!.order = -1;
    const display = { ...exampleDisplay, items };
    expect(runOrder(display, null)).toEqual(listModel(display).flatMap((g) => g.items.map((i) => i.id)));
    expect(runOrder(display, null).at(-1)).toBe('q-8');
  });
});

describe('robustness', () => {
  it('gives no text for an unparseable time', () => {
    expect(relativeTime('not a time', NOW)).toBe('');
  });
  it('trims and normalises before comparing options', () => {
    expect(otherOptions('Café ', ['café', 'Tea'])).toEqual(['Tea']);
  });
});
