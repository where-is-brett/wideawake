// @vitest-environment happy-dom
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Display, Reworked } from '../../format/display.ts';
import { renderGroup } from '../public/app/view-group.js';
import { renderHome } from '../public/app/view-home.js';
import { renderItem, resetPageMemory } from '../public/app/view-item.js';
import { renderList } from '../public/app/view-list.js';
import { renderRun, waitingOf } from '../public/app/view-run.js';
import { LOOSE_ID, dayLabel, groupModel, homeModel, listModel, runOrder } from '../public/app/model.js';
import { answeringState } from './fake-answering.ts';
import { readFileSync } from 'node:fs';

beforeEach(() => resetPageMemory());

const NOW = new Date(2026, 11, 3, 15, 0, 0);
/** The coordinator word the display carries, lower case as the page's own vocabulary has it. */
const COORD = 'the lead';

const state = (over: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display: exampleDisplayV2 as Display,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
  ...over,
});
const text = (n: Element) => n.textContent ?? '';

const entry = (id: string, over: Partial<Reworked> = {}): Reworked => ({
  id,
  group: 'alpha',
  text: `Old question of ${id}?`,
  day: '2026-12-01',
  replaces: null,
  replacedBy: null,
  ...over,
});

/** The v2 example with entries added, and `replaces` set on the named items. */
const withReworked = (reworked: Reworked[], replaces: Record<string, string> = {}): Display => {
  const d = structuredClone(exampleDisplayV2) as Display;
  d.reworked = reworked;
  d.vocab = { ...d.vocab, coordinator: COORD };
  d.items = d.items.map((i) => (replaces[i.id] === undefined ? i : { ...i, replaces: replaces[i.id]! }));
  return d;
};

const lineOfBeing = 'You said none of these fit. The lead is writing a new version.';
const lineOfReplaced = (day: string) => `Earlier version. You said none of these fit, ${dayLabel(day)}.`;
const hasLine = (row: Element, line: string) => [...row.querySelectorAll('*')].some((e) => text(e) === line);
const rowOf = (root: Element, id: string) => root.querySelector(`[data-reworked="${id}"]`)!;
/** Item rows and reworked rows, in the order they are drawn. */
const drawnIds = (root: Element) =>
  [...root.querySelectorAll('[data-item], [data-reworked]')].map((e) => e.getAttribute('data-item') ?? e.getAttribute('data-reworked'));
const noControl = (row: Element) => {
  expect(row.querySelector('button, input, select, textarea, .option, .pill, .row-p')).toBeNull();
  expect(text(row)).not.toContain('Recommended');
};

// X -> Y -> v2-tap (the head), all in the first group.
const CHAIN = [
  entry('rw-x', { day: '2026-12-02', replacedBy: 'rw-y' }),
  entry('rw-y', { day: '2026-12-04', replaces: 'rw-x', replacedBy: 'v2-tap' }),
];

describe('Being reworked row', () => {
  it('is drawn after the waiting rows, held ones included, with its tag, question and line, and no options', () => {
    const display = withReworked([entry('rw-a', { text: 'Which footer wording?', day: '2026-12-05' })]);
    const root = renderGroup(state({ display, holds: ['v2-confirm'] }), 'alpha');
    expect(drawnIds(root)).toEqual(['v2-tap', 'v2-confirm', 'rw-a']);
    const row = rowOf(root, 'rw-a');
    expect(row.getAttribute('data-state')).toBe('reworked');
    expect(row.closest('.card.rows')).not.toBeNull();
    expect(text(row)).toContain('Being reworked');
    expect(text(row)).not.toContain('Replaced');
    expect(text(row)).toContain('Which footer wording?');
    expect(hasLine(row, lineOfBeing)).toBe(true);
    noControl(row);
    expect(row.tagName).toBe('A');
    expect(row.getAttribute('href')).toBe('#/chat/rw-a');
  });

  it('encodes its id in the chat link, and never links to the item sheet', () => {
    const display = withReworked([entry('rw b/c')]);
    const root = renderGroup(state({ display }), 'alpha');
    expect(rowOf(root, 'rw b/c').getAttribute('href')).toBe('#/chat/' + encodeURIComponent('rw b/c'));
    expect(root.querySelector('a[href^="#/item/rw"]')).toBeNull();
  });

  it('shows the question as text, not as markup', () => {
    const display = withReworked([entry('rw-a', { text: 'Use <b>bold</b> here?' })]);
    const row = rowOf(renderGroup(state({ display }), 'alpha'), 'rw-a');
    expect(text(row)).toContain('Use <b>bold</b> here?');
    expect(row.querySelector('b')).toBeNull();
  });
});

describe('Replaced chain and the New version tag', () => {
  it('tags the head, then draws each Replaced row after it, oldest last, each linking to its chat', () => {
    const display = withReworked(CHAIN, { 'v2-tap': 'rw-y' });
    const root = renderGroup(state({ display }), 'alpha');
    expect(drawnIds(root)).toEqual(['v2-confirm', 'v2-tap', 'rw-y', 'rw-x']);
    const head = root.querySelector('[data-item="v2-tap"]')!;
    expect(text(head)).toContain('New version');
    expect(text(root.querySelector('[data-item="v2-confirm"]')!)).not.toContain('New version');
    for (const [id, day] of [['rw-y', '2026-12-04'], ['rw-x', '2026-12-02']] as const) {
      const row = rowOf(root, id);
      expect(row.getAttribute('data-state')).toBe('replaced');
      expect(text(row)).toContain('Replaced');
      expect(text(row)).not.toContain('Being reworked');
      expect(text(row)).toContain(`Old question of ${id}?`);
      expect(hasLine(row, lineOfReplaced(day))).toBe(true);
      noControl(row);
      expect(row.tagName).toBe('A');
      expect(row.getAttribute('href')).toBe('#/chat/' + id);
    }
  });

  it('follows the chain from the head whatever order the entries are listed in', () => {
    const display = withReworked([...CHAIN].reverse(), { 'v2-tap': 'rw-y' });
    expect(drawnIds(renderGroup(state({ display }), 'alpha'))).toEqual(['v2-confirm', 'v2-tap', 'rw-y', 'rw-x']);
  });

  it('draws a Replaced row with its head, not in its own group', () => {
    const display = withReworked(
      [entry('rw-x', { group: 'gamma', day: '2026-12-02', replacedBy: 'rw-y' }), entry('rw-y', { group: 'beta', day: '2026-12-04', replaces: 'rw-x', replacedBy: 'v2-tap' })],
      { 'v2-tap': 'rw-y' },
    );
    expect(drawnIds(renderGroup(state({ display }), 'alpha'))).toEqual(['v2-confirm', 'v2-tap', 'rw-y', 'rw-x']);
    expect(drawnIds(renderGroup(state({ display }), 'beta'))).toEqual(['v2-session', 'v2-check']);
    expect(renderGroup(state({ display }), 'gamma').querySelector('[data-reworked]')).toBeNull();
  });

  it('stops at a missing link and at the number of entries', () => {
    // A broken record: the head names an entry that is not listed, and two entries name each other.
    const missing = withReworked([entry('rw-y', { replaces: 'rw-gone', replacedBy: 'v2-tap' })], { 'v2-tap': 'rw-y' });
    expect(drawnIds(renderGroup(state({ display: missing }), 'alpha'))).toEqual(['v2-confirm', 'v2-tap', 'rw-y']);
    const loop = withReworked(
      [entry('rw-p', { replaces: 'rw-q', replacedBy: 'rw-q' }), entry('rw-q', { replaces: 'rw-p', replacedBy: 'v2-tap' })],
      { 'v2-tap': 'rw-q' },
    );
    const ids = drawnIds(renderGroup(state({ display: loop }), 'alpha'));
    expect(ids.slice(0, 3)).toEqual(['v2-confirm', 'v2-tap', 'rw-q']);
    expect(ids.length).toBeLessThanOrEqual(2 + 2);
  });

  it('puts a Being-reworked head with its own Replaced entry in the tail, head first', () => {
    const display = withReworked([
      entry('rw-a1', { group: 'beta', day: '2026-12-02', replacedBy: 'rw-a2' }),
      entry('rw-a2', { day: '2026-12-04', replaces: 'rw-a1' }),
      entry('rw-b'),
    ]);
    const root = renderGroup(state({ display }), 'alpha');
    expect(drawnIds(root)).toEqual(['v2-confirm', 'v2-tap', 'rw-a2', 'rw-a1', 'rw-b']);
    expect(rowOf(root, 'rw-a2').getAttribute('data-state')).toBe('reworked');
    expect(rowOf(root, 'rw-a1').getAttribute('data-state')).toBe('replaced');
    expect(hasLine(rowOf(root, 'rw-a1'), lineOfReplaced('2026-12-02'))).toBe(true);
    // The Replaced entry goes with its head's group, not its own.
    expect(drawnIds(renderGroup(state({ display }), 'beta'))).toEqual(['v2-session', 'v2-check']);
  });

  it('moves the Replaced rows of an answered head to the end of the tail', () => {
    const display = withReworked(
      [entry('rw-x', { day: '2026-12-02', replacedBy: 'v2-confirm' }), entry('rw-b')],
      { 'v2-confirm': 'rw-x' },
    );
    const answered = answeringState({ chat: true, display, liveAnswers: [{ item: 'v2-confirm', at: '2026-12-03T10:00:00Z' }] });
    const root = renderGroup(answered, 'alpha');
    expect(root.querySelector('[data-item="v2-confirm"]')).toBeNull();
    expect(drawnIds(root)).toEqual(['v2-tap', 'rw-b', 'rw-x']);
    // Not answered: the Replaced row follows its head at once.
    const open = answeringState({ chat: true, display });
    expect(drawnIds(renderGroup(open, 'alpha'))).toEqual(['v2-confirm', 'rw-x', 'v2-tap', 'rw-b']);
  });

  it('tags the head on the list page, and the list draws no reworked rows', () => {
    const display = withReworked(CHAIN, { 'v2-tap': 'rw-y' });
    const root = renderList(state({ display }));
    expect(text(root.querySelector('[data-item="v2-tap"]')!)).toContain('New version');
    expect(text(root.querySelector('[data-item="v2-confirm"]')!)).not.toContain('New version');
    expect(root.querySelector('[data-reworked]')).toBeNull();
  });
});

describe('a group holding only reworked entries', () => {
  const only = withReworked([entry('rw-g', { group: 'gamma' }), entry('rw-h', { group: 'gamma', day: '2026-12-03' })]);

  it('draws the rows with no Needs you heading, no run link and no empty line', () => {
    const root = renderGroup(state({ display: only }), 'gamma');
    expect(drawnIds(root)).toEqual(['rw-g', 'rw-h']);
    expect(rowOf(root, 'rw-g').closest('div.card.rows')).not.toBeNull();
    expect([...root.querySelectorAll('h2')].map(text)).not.toContain('Needs you');
    expect(root.querySelector('a.run-start, a[href^="#/run"]')).toBeNull();
    expect(root.querySelector('.group-empty')).toBeNull();
  });

  it('does the same for the loose group', () => {
    const d = withReworked([entry('rw-l', { group: null })]);
    d.items = d.items.filter((i) => i.group !== null);
    const root = renderGroup(state({ display: d }), LOOSE_ID);
    expect(drawnIds(root)).toEqual(['rw-l']);
    expect([...root.querySelectorAll('h2')].map(text)).not.toContain('Needs you');
    expect(root.querySelector('a[href^="#/run"]')).toBeNull();
    expect(root.querySelector('.group-empty')).toBeNull();
  });

  it('is not waiting on him: counts, the list and the run are as without the entries', () => {
    const bare = structuredClone(exampleDisplayV2) as Display;
    const asJson = (d: Display) => {
      const s = state({ display: d });
      const hm = homeModel(s, NOW);
      return JSON.stringify({
        home: { ...hm, newsDot: [...hm.newsDot] },
        list: listModel(d),
        run: runOrder(d, 'gamma'),
        runAll: runOrder(d, null),
        waiting: waitingOf(s, runOrder(d, 'gamma')),
        waitingAll: waitingOf(s, runOrder(d, null)),
        group: groupModel(s, 'gamma')!.items,
      });
    };
    expect(asJson(only)).toBe(asJson(bare));
    const hm = homeModel(state({ display: only }), NOW);
    expect(hm.needs.map((n: { id: string }) => n.id)).not.toContain('gamma');
    expect(hm.count).toBe(bare.items.length);
  });

  it('still says nothing waits when there are no items, no news and no reworked rows', () => {
    const none = structuredClone(exampleDisplayV2) as Display;
    none.reworked = [];
    expect(text(renderGroup(state({ display: none }), 'gamma').querySelector('.group-empty')!)).toBe('Nothing waits on you here, and nothing new.');
  });
});

describe('chat off', () => {
  it('draws the same rows as non-links, and nothing links to an item sheet for a reworked id', () => {
    const display = withReworked(CHAIN.concat(entry('rw-a', { text: 'Which footer wording?' })), { 'v2-tap': 'rw-y' });
    const root = renderGroup(state({ display, chat: false }), 'alpha');
    expect(drawnIds(root)).toEqual(['v2-confirm', 'v2-tap', 'rw-y', 'rw-x', 'rw-a']);
    for (const id of ['rw-y', 'rw-x', 'rw-a']) {
      const row = rowOf(root, id);
      expect(row.tagName).not.toBe('A');
      expect(row.querySelector('a')).toBeNull();
      expect(row.getAttribute('data-state')).toBe(id === 'rw-a' ? 'reworked' : 'replaced');
    }
    expect(hasLine(rowOf(root, 'rw-a'), lineOfBeing)).toBe(true);
    expect(hasLine(rowOf(root, 'rw-x'), lineOfReplaced('2026-12-02'))).toBe(true);
    expect(text(rowOf(root, 'rw-a'))).toContain('Which footer wording?');
    for (const id of ['rw-y', 'rw-x', 'rw-a']) {
      expect(root.querySelector(`a[href*="${id}"]`)).toBeNull();
    }
    expect(root.querySelector('a[href^="#/item/rw"]')).toBeNull();
  });

  it('is off for a reader who is not the owner too', () => {
    const display = withReworked([entry('rw-a')]);
    const root = renderGroup(state({ display, chat: true, me: { label: 'Guest', owner: false } }), 'alpha');
    expect(rowOf(root, 'rw-a').tagName).not.toBe('A');
  });
});

describe('the New version tag on the item sheet and the run card', () => {
  const display = withReworked(CHAIN, { 'v2-tap': 'rw-y' });
  const headOf = (root: Element) => root.querySelector('.sheet-head')!;

  it('is on the head item sheet and not on an item without replaces', () => {
    expect(text(headOf(renderItem(state({ display }), 'v2-tap')))).toContain('New version');
    expect(text(headOf(renderItem(state({ display }), 'v2-confirm')))).not.toContain('New version');
    expect(text(renderItem(state({ display }), 'v2-confirm'))).not.toContain('New version');
  });

  it('is on the head run card and not on another card', () => {
    expect(text(headOf(renderRun(state({ display }), 'v2-tap')))).toContain('New version');
    expect(text(headOf(renderRun(state({ display }), 'v2-confirm')))).not.toContain('New version');
  });

  it('is not drawn anywhere when the display has no replaces', () => {
    const plain = structuredClone(exampleDisplayV2) as Display;
    for (const root of [renderItem(state({ display: plain }), 'v2-tap'), renderRun(state({ display: plain }), 'v2-tap'), renderList(state({ display: plain }))]) {
      expect(text(root)).not.toContain('New version');
    }
  });

  it('is a plain tag: no link around it and none inside it, on the sheet, the run card and the list row', () => {
    const tags = [
      ...renderItem(state({ display }), 'v2-tap').querySelectorAll('.sheet-head .new-version-tag'),
      ...renderRun(state({ display }), 'v2-tap').querySelectorAll('.sheet-head .new-version-tag'),
    ];
    expect(tags.length).toBe(2);
    for (const tag of tags) {
      expect(tag.closest('a')).toBeNull();
      expect(tag.querySelector('a')).toBeNull();
      expect(text(tag)).toBe('New version');
    }
    // On the list row the whole row is the link, and the tag is one tag inside it, with no link of its own.
    const rowTag = renderList(state({ display })).querySelector('[data-item="v2-tap"] .new-version-tag')!;
    expect(rowTag.querySelector('a')).toBeNull();
    expect(rowTag.parentElement!.getAttribute('data-item')).toBe('v2-tap');
  });
});

describe('a cycle in the records', () => {
  it('draws each reworked id at most once', () => {
    // b -> p -> q -> p: a walk bounded only by the count of entries would draw p twice.
    const display = withReworked([
      entry('rw-b', { replaces: 'rw-p' }),
      entry('rw-p', { replaces: 'rw-q', replacedBy: 'rw-q' }),
      entry('rw-q', { replaces: 'rw-p', replacedBy: 'rw-p' }),
      entry('rw-z', { group: 'gamma' }),
    ]);
    const ids = drawnIds(renderGroup(state({ display }), 'alpha'));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.slice(0, 2)).toEqual(['v2-confirm', 'v2-tap']);
    expect(ids).toContain('rw-b');
  });
});

describe('the new rules in card.css', () => {
  const css = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8');
  const body = (selector: string) => {
    const at = css.indexOf(selector + ' {');
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css.slice(at + selector.length + 2, css.indexOf('}', at));
  };

  it('the reworked tag is muted on the page colour, and the new version tag is accent on tint', () => {
    expect(body('.reworked-tag')).toContain('color: var(--muted)');
    expect(body('.reworked-tag')).toContain('background: var(--bg)');
    expect(body('.reworked-tag')).not.toContain('var(--hair)');
    expect(body('.new-version-tag')).toContain('color: var(--accent)');
    expect(body('.new-version-tag')).toContain('background: var(--tint)');
  });

  it('the reworked rows are at least 44 px tall', () => {
    const min = /min-height:\s*(\d+)px/.exec(body('.reworked-row'));
    expect(min).not.toBeNull();
    expect(Number(min![1])).toBeGreaterThanOrEqual(44);
  });

  it('on the head, New version packs beside the capsule when no held tag follows it', () => {
    expect(body('.sheet-head > .new-version-tag:not(:has(+ .held-tag))')).toContain('margin-right: auto');
  });

  it('on a narrow head the capsule gives way to the New version tag', () => {
    expect(body('.sheet-head > .capsule:has(~ .new-version-tag)')).toContain('max-width: 25%');
  });
});

describe('a display without reworked entries draws as before', () => {
  const plain = structuredClone(exampleDisplayV2) as Display;
  const withUnused = withReworked([entry('rw-g', { group: 'gamma' })]);
  const withEmpty = withReworked([]);
  const pages = (d: Display) => {
    const s = state({ display: d });
    resetPageMemory();
    return {
      group: ['alpha', 'beta', LOOSE_ID].map((g) => renderGroup(s, g).innerHTML),
      list: renderList(s).innerHTML,
      home: renderHome(s, NOW).innerHTML,
      item: ['v2-confirm', 'v2-tap', 'v2-bare'].map((i) => renderItem(s, i).innerHTML),
      run: ['alpha', 'v2-tap'].map((r) => renderRun(s, r).innerHTML),
    };
  };

  it('is the same with an empty reworked list', () => {
    expect(pages(withEmpty)).toEqual(pages(plain));
  });

  it('is the same on every page that does not draw the entries', () => {
    const a = pages(withUnused);
    const b = pages(plain);
    expect(a.list).toBe(b.list);
    expect(a.home).toBe(b.home);
    expect(a.item).toEqual(b.item);
    expect(a.run).toEqual(b.run);
    expect(a.group).toEqual(b.group);
  });

  it('draws no reworked row when the key is absent', () => {
    for (const g of ['alpha', 'beta', 'gamma', LOOSE_ID]) {
      expect(renderGroup(state({ display: plain }), g).querySelector('[data-reworked]')).toBeNull();
    }
  });
});
