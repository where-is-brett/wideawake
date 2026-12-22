// @vitest-environment happy-dom
// Home's Start keeps its place: the lines that come and go are drawn in a status area after it.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { renderHome } from '../public/app/view-home.js';
import { useAnswerPhase, useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';
import { answeringChanged } from '../public/app/view-confirm.js';
import { ANSWERING_ON, answeringState } from './fake-answering.ts';


const NOW = new Date('2026-12-02T12:00:00Z');
const base = exampleDisplayV2.items[0]!;

/** A made-up display of three items, all in one group. */
const display = {
  ...exampleDisplayV2,
  items: Array.from({ length: 3 }, (_, i) => ({
    ...base,
    id: 'i' + (i + 1),
    group: 'alpha',
    order: i + 1,
    fields: base.fields.map((f) => (f.name === 'question' ? { ...f, text: `Question number ${i + 1}?` } : f)),
  })),
  built: { ...exampleDisplayV2.built, at: '2026-12-02T11:30:00Z' },
};

type Lines = { held: boolean; pending: boolean; attention: boolean };
const NONE: Lines = { held: false, pending: false, attention: false };
const HELD_ITEM = 'i3';
const PENDING_ITEM = 'i1';
const ATTENTION_ITEM = 'i2';

/** What the page knows right now, changed between draws and refreshes by `set`. */
let state: any;
let pendingIds = new Set<string>();
let needIds: string[] = [];
const set = (lines: Lines) => {
  state.holds.length = 0;
  if (lines.held) state.holds.push(HELD_ITEM);
  pendingIds = new Set(lines.pending ? [PENDING_ITEM] : []);
  needIds = lines.attention ? [ATTENTION_ITEM] : [];
};
const fresh = (lines: Lines = NONE) => {
  state = answeringState({ answering: ANSWERING_ON, receivedAt: '2026-12-02T11:30:00Z', display, chat: true, holds: [] });
  useAnsweredNow((x) => pendingIds.has(x));
  useNeedsYou(() => needIds.map((item, i) => ({ item, at: i + 1 })));
  set(lines);
};
/** Home drawn into the page, as the router leaves it. */
const mount = () => {
  const app = document.createElement('main');
  app.id = 'app';
  const root = renderHome(state, NOW);
  app.append(root);
  document.body.replaceChildren(app);
  return root;
};

const KINDS = ['hero-held', 'hero-pending', 'run-attention'] as const;
const kindOf = (el: Element) => KINDS.find((k) => el.classList.contains(k)) ?? el.className;
const main = (root: ParentNode) => root.querySelector('.hero-main')!;
const status = (root: ParentNode) => root.querySelector('.hero-status');
const startPlace = (root: ParentNode) => {
  const m = main(root);
  const start = m.querySelector('a.start');
  expect(start, 'Start is drawn').not.toBeNull();
  expect([...m.children].indexOf(start!)).toBe(3);
  expect(start!.previousElementSibling?.classList.contains('hero-sub')).toBe(true);
};

afterEach(() => {
  useAnsweredNow(null);
  useAnswerPhase(null);
  useNeedsYou(null);
  document.body.replaceChildren();
});

describe('Home draws Start above the lines that come and go', () => {
  it('draws Start right after the order line, with the status area after it', () => {
    fresh();
    const root = renderHome(state, NOW);
    expect([...main(root).children].map((c) => c.classList[0])).toEqual(['hero-label', 'hero-count', 'hero-sub', 'start', 'hero-status']);
  });

  it('keeps the held, pending and not-recorded lines in the status area', () => {
    fresh({ held: true, pending: true, attention: true });
    const root = renderHome(state, NOW);
    const area = status(root);
    expect(area, 'the status area').not.toBeNull();
    expect([...area!.children].map(kindOf)).toEqual(['hero-held', 'hero-pending', 'run-attention']);
    expect(area!.querySelector('a.run-attention')).not.toBeNull();
    for (const k of KINDS) expect(main(root).querySelector(':scope > .' + k), k + ' is not a direct child of the hero').toBeNull();
  });

  it('Start keeps its place with and without each line, on draw', () => {
    const cases: Lines[] = [
      NONE,
      { ...NONE, held: true },
      { ...NONE, pending: true },
      { ...NONE, attention: true },
      { held: true, pending: true, attention: true },
    ];
    for (const lines of cases) {
      fresh(lines);
      startPlace(renderHome(state, NOW));
    }
  });

  it('Start keeps its place on the in-place refresh, and each line lands in the status area', () => {
    fresh();
    const root = mount();
    startPlace(root);
    const checks: [keyof Lines, string][] = [
      ['held', 'hero-held'],
      ['pending', 'hero-pending'],
      ['attention', 'run-attention'],
    ];
    for (const [key, cls] of checks) {
      set({ ...NONE, [key]: true });
      answeringChanged();
      startPlace(root);
      expect(status(root)!.querySelector('.' + cls), 'added ' + key).not.toBeNull();
      expect(main(root).querySelector(':scope > .' + cls)).toBeNull();
      set(NONE);
      answeringChanged();
      startPlace(root);
      expect(root.querySelector('.' + cls), 'removed ' + key).toBeNull();
    }
    // All three at once, in order, then taken away one by one.
    set({ held: true, pending: true, attention: true });
    answeringChanged();
    startPlace(root);
    expect([...status(root)!.children].map(kindOf)).toEqual(['hero-held', 'hero-pending', 'run-attention']);
    set({ held: true, pending: false, attention: true });
    answeringChanged();
    startPlace(root);
    expect([...status(root)!.children].map(kindOf)).toEqual(['hero-held', 'run-attention']);
    set(NONE);
    answeringChanged();
    startPlace(root);
    expect(status(root)!.children.length).toBe(0);
  });

  it('the status area is drawn even when empty', () => {
    fresh();
    const area = status(renderHome(state, NOW));
    expect(area).not.toBeNull();
    expect(area!.children.length).toBe(0);
  });

  it('the status area holds one line\'s height when empty', () => {
    const css = readFileSync('site/public/app.css', 'utf8');
    const rule = [...css.matchAll(/(^|\})\s*\.hero-status\s*\{([^}]*)\}/g)].map((m) => m[2]).join(';');
    expect(rule).toMatch(/min-height:\s*1lh/);
  });
});
