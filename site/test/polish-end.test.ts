// @vitest-environment happy-dom
// Polish: the end screen. With answering on the face has four cases, each a title and one action.
// Made-up data only. Direct draws with the sources plugged; no Confirm is pressed.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { answeringState } from './fake-answering.ts';
import { runOrder } from '../public/app/model.js';
import { h } from '../public/app/h.js';
import { answeringChanged, resetCardState } from '../public/app/view-confirm.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { markFocusNext, renderRun, useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const END = '#end';
// The all-groups order is C, T (alpha), S, K (beta), B (loose); held cards go last.
const C = 'v2-confirm';
const T = 'v2-tap';
const S = 'v2-session';
const K = 'v2-check';
const B = 'v2-bare';
const ALL = [C, T, S, K, B];

let needs: { item: string; at: number }[] = [];
let answeredSet = new Set<string>();

const app = () => document.getElementById('app')!;
const active = () => document.activeElement;
const tick = () => new Promise<void>((r) => setImmediate(r));
/** Waits for the condition, at most 50 rounds of the event loop, then asserts it under the wait's label. */
const until = async (cond: () => boolean, label: string) => {
  for (let i = 0; i < 50 && !cond(); i++) await tick();
  expect(cond(), label).toBe(true);
};
const hrefOf = (id: string) => '#/run/' + encodeURIComponent(id);
const stateOf = (holds: string[] = []) => answeringState({ chat: true, holds });

/** Draws the end screen into the page, as the router would, and returns the pieces. */
const draw = (holds: string[] = [], over: Record<string, unknown> = {}) => {
  const st = { ...stateOf(holds), ...over };
  const root = renderRun(st, null, END, T0) as HTMLElement;
  app().replaceChildren(root);
  return view(root);
};
const view = (root: HTMLElement) => {
  const face = root.querySelector('section.run-end') as HTMLElement;
  return {
    root,
    face,
    // A stand-in with no words when there is no title, so a missing title fails on its text.
    title: (face.querySelector('h2.run-end-title') ?? document.createElement('h2')) as HTMLElement,
    action: face.querySelector('.role-primary') as HTMLAnchorElement | null,
    head: root.querySelector('.run-head') as HTMLElement,
    count: root.querySelector('.run-count')!.textContent!,
  };
};
const plug = (n: { item: string; at: number }[], answered: string[]) => {
  needs = n;
  answeredSet = new Set(answered);
};

beforeEach(() => {
  needs = [];
  answeredSet = new Set();
  useNeedsYou(() => needs);
  useAnsweredNow((x) => answeredSet.has(x));
  resetCardState();
  resetPageMemory();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  useNeedsYou(null);
  useAnsweredNow(null);
  resetCardState();
});

describe('the end screen: needs him', () => {
  it('one: the trouble title and Open it, to that answer', () => {
    plug([{ item: T, at: 5 }], []);
    const v = draw();
    expect(v.title.textContent).toBe('1 answer needs you');
    expect(v.title.classList.contains('tone-trouble')).toBe(true);
    expect(v.action?.textContent).toBe('Open it');
    expect(v.action?.getAttribute('href')).toBe(hrefOf(T));
  });

  it('many: the plural title and Open the first, to the oldest', () => {
    plug(
      [
        { item: T, at: 5 },
        { item: C, at: 2 },
        { item: B, at: 9 },
      ],
      [],
    );
    const v = draw();
    expect(v.title.textContent).toBe('3 answers need you');
    expect(v.title.classList.contains('tone-trouble')).toBe(true);
    expect(v.action?.textContent).toBe('Open the first');
    expect(v.action?.getAttribute('href')).toBe(hrefOf(C));
  });

  it('wins over cards left and put aside', () => {
    plug([{ item: T, at: 5 }], [C]);
    const v = draw([K]);
    expect(v.title.textContent).toBe('1 answer needs you');
    expect(v.action?.textContent).toBe('Open it');
  });
});

describe('the end screen: left', () => {
  it('one: 1 left and Go back to it, to that card', () => {
    plug([], [C, T, S, K]);
    const v = draw();
    expect(v.title.textContent).toBe('1 left');
    expect(v.title.classList.contains('tone-trouble')).toBe(false);
    expect(v.action?.textContent).toBe('Go back to it');
    expect(v.action?.getAttribute('href')).toBe(hrefOf(B));
  });

  it('many: the count and Go to the first, to the first card in the run order', () => {
    plug([], []);
    const v = draw();
    expect(v.title.textContent).toBe('5 left');
    expect(v.action?.textContent).toBe('Go to the first');
    expect(v.action?.getAttribute('href')).toBe(hrefOf(C));
  });

  it('the first card is the first neither held nor answered', () => {
    plug([], [C]);
    const v = draw([K]);
    expect(v.title.textContent).toBe('3 left');
    expect(v.action?.getAttribute('href')).toBe(hrefOf(T));
  });

  it('the title is the head count\'s left part, with cards put aside as well', () => {
    plug([], [C]);
    const v = draw([K]);
    expect(v.count).toBe('3 left · 1 not now');
    expect(v.title.textContent).toBe(v.count.split(' · ')[0]);
  });
});

describe('the end screen: not now', () => {
  it('one: the head\'s not now words and Go to it, to that card', () => {
    plug([], [C, T, K, B]);
    const v = draw([S]);
    expect(v.title.textContent).toBe('1 not now');
    expect(v.action?.textContent).toBe('Go to it');
    expect(v.action?.getAttribute('href')).toBe(hrefOf(S));
  });

  it('many: Go to the first, to the first held card in the run order', () => {
    plug([], [C, T, B]);
    const v = draw([K, S]);
    expect(v.title.textContent).toBe('2 not now');
    expect(v.action?.textContent).toBe('Go to the first');
    // The held cards come last, in the run's own order.
    expect(v.action?.getAttribute('href')).toBe(hrefOf(S));
  });

  it('a card both held and answered is not one of them', () => {
    plug([], [C, T, B, S]);
    const v = draw([S, K]);
    expect(v.title.textContent).toBe('1 not now');
    expect(v.action?.textContent).toBe('Go to it');
    expect(v.action?.getAttribute('href')).toBe(hrefOf(K));
  });

  it('the title is the head count\'s not now part', () => {
    plug([], [C, T, B]);
    const v = draw([K, S]);
    expect(v.count).toBe('0 left · 2 not now');
    expect(v.title.textContent).toBe(v.count.split(' · ')[1]);
  });
});

describe('the end screen: done', () => {
  it('All done, and Home as the one primary action', () => {
    plug([], ALL);
    const v = draw();
    expect(v.title.textContent).toBe('All done');
    expect(v.title.classList.contains('tone-trouble')).toBe(false);
    expect(v.action?.textContent).toBe('Home');
    expect(v.action?.getAttribute('href')).toBe('#/');
    expect(v.action?.tagName).toBe('A');
    expect(v.action?.classList.contains('start-home')).toBe(false);
    expect(v.face.querySelectorAll('.role-primary')).toHaveLength(1);
    expect(v.count).toBe('0 left');
  });

  it('a card held and also answered still leaves All done', () => {
    plug([], ALL);
    const v = draw([S]);
    expect(v.title.textContent).toBe('All done');
    expect(v.action?.textContent).toBe('Home');
  });

  it('All done shows only with nothing left and nothing put aside', () => {
    const states: { answered: string[]; held: string[]; done: boolean }[] = [
      { answered: ALL, held: [], done: true },
      { answered: ALL, held: [K], done: true },
      { answered: [C, T, S, K], held: [], done: false },
      { answered: [C, T, S], held: [K], done: false },
      { answered: [C, T, S, B], held: [K], done: false },
      { answered: [], held: [], done: false },
      { answered: [], held: ALL, done: false },
    ];
    for (const s of states) {
      plug([], s.answered);
      const v = draw(s.held);
      expect(v.title.textContent === 'All done', JSON.stringify(s)).toBe(s.done);
    }
  });
});

describe('the end screen: head and face', () => {
  it('agree in every case: what the head counts, the face names', () => {
    const cases: { answered: string[]; held: string[]; head: string; title: string }[] = [
      { answered: [C, T, S, K], held: [], head: '1 left', title: '1 left' },
      { answered: [], held: [], head: '5 left', title: '5 left' },
      { answered: [C], held: [K], head: '3 left · 1 not now', title: '3 left' },
      { answered: [C, T, B], held: [S, K], head: '0 left · 2 not now', title: '2 not now' },
      { answered: ALL, held: [], head: '0 left', title: 'All done' },
    ];
    for (const c of cases) {
      plug([], c.answered);
      const v = draw(c.held);
      expect(v.count, JSON.stringify(c)).toBe(c.head);
      expect(v.title.textContent, JSON.stringify(c)).toBe(c.title);
    }
  });

  it('the trouble case keeps the head\'s count, and the face names the trouble', () => {
    plug([{ item: T, at: 1 }], [C]);
    const v = draw([K]);
    expect(v.count).toBe('3 left · 1 not now');
    expect(v.title.textContent).toBe('1 answer needs you');
  });
});

describe('the end screen: no message, one action', () => {
  const setups: { name: string; needs: { item: string; at: number }[]; answered: string[]; held: string[] }[] = [
    { name: 'needs him', needs: [{ item: T, at: 1 }], answered: [], held: [] },
    { name: 'left', needs: [], answered: [C], held: [] },
    { name: 'not now', needs: [], answered: [C, T, B], held: [S, K] },
    { name: 'done', needs: [], answered: ALL, held: [] },
  ];

  it.each(setups)('$name: the face is the title and the one action, and no message element', (s) => {
    plug(s.needs, s.answered);
    const v = draw(s.held);
    expect([...v.face.children].map((c) => c.tagName)).toEqual(['H2', 'A']);
    expect(v.face.querySelector('p')).toBeNull();
    expect(v.face.textContent).toBe(v.title.textContent! + (v.action?.textContent ?? ''));
    expect(v.face.querySelectorAll('a')).toHaveLength(1);
    expect(v.face.querySelectorAll('.role-primary')).toHaveLength(1);
    expect(v.face.textContent).not.toContain("That's all of them");
    expect(v.face.textContent).not.toContain('not recorded');
  });
});

describe('the end screen: the head (A68) and no run-attention', () => {
  const setups: { name: string; needs: { item: string; at: number }[]; answered: string[]; held: string[] }[] = [
    { name: 'needs him', needs: [{ item: T, at: 1 }], answered: [], held: [] },
    { name: 'left', needs: [], answered: [C], held: [] },
    { name: 'not now', needs: [], answered: [C, T, B], held: [S, K] },
    { name: 'done', needs: [], answered: ALL, held: [] },
  ];

  it.each(setups)('$name: nothing carries a.run-attention; the head keeps Back and a disabled Next', (s) => {
    plug(s.needs, s.answered);
    const v = draw(s.held);
    expect(v.root.querySelectorAll('a.run-attention')).toHaveLength(0);
    const back = v.head.querySelector('a.run-back');
    const order = runOrder(exampleDisplayV2, null, new Set(s.held));
    expect(back?.getAttribute('href')).toBe(hrefOf(order[order.length - 1]!));
    const next = v.head.querySelector('span.run-next');
    expect(next?.getAttribute('aria-disabled')).toBe('true');
    expect(v.head.querySelector('a.run-next')).toBeNull();
  });
});

describe('the end screen: focus', () => {
  const focused = (v: ReturnType<typeof view>) => active() === v.title;

  it('goes to the title on arrival, with tabindex -1, in every case', async () => {
    const setups: { needs: { item: string; at: number }[]; answered: string[]; held: string[] }[] = [
      { needs: [{ item: T, at: 1 }], answered: [], held: [] },
      { needs: [], answered: [C], held: [] },
      { needs: [], answered: [C, T, B], held: [S, K] },
      { needs: [], answered: ALL, held: [] },
    ];
    for (const s of setups) {
      plug(s.needs, s.answered);
      markFocusNext(null);
      const v = draw(s.held);
      expect(v.title.getAttribute('tabindex')).toBe('-1');
      await until(() => focused(v), 'focus is on the title on arrival');
    }
  });

  it('is kept on the new title when the case changes in place, and the section is kept', async () => {
    plug([{ item: T, at: 1 }], []);
    markFocusNext(null);
    const v = draw();
    expect(v.title.textContent).toBe('1 answer needs you');
    await until(() => focused(v), 'focus is on the trouble title on arrival');
    // The answer is recorded: the trouble goes, the left case takes its place.
    plug([], [T]);
    answeringChanged();
    await until(() => (app().querySelector('h2.run-end-title')?.textContent ?? '') === '4 left', 'the left title replaces the trouble title');
    const now = view(app().querySelector('.run') as HTMLElement);
    expect(now.face).toBe(v.face);
    expect(now.title.classList.contains('tone-trouble')).toBe(false);
    expect(now.action?.textContent).toBe('Go to the first');
    expect(now.title.getAttribute('tabindex')).toBe('-1');
    await until(() => focused(now), 'focus moves to the new left title');
    // Then everything answered: done, still on the title.
    plug([], ALL);
    answeringChanged();
    await until(() => (app().querySelector('h2.run-end-title')?.textContent ?? '') === 'All done', 'the done title replaces the left title');
    const last = view(app().querySelector('.run') as HTMLElement);
    expect(last.face).toBe(v.face);
    expect(last.action?.textContent).toBe('Home');
    expect(last.face.querySelectorAll('.role-primary')).toHaveLength(1);
    await until(() => focused(last), 'focus moves to the new done title');
  });

  const actionOf = () => app().querySelector('.run-end .role-primary') as HTMLAnchorElement | null;

  it('is kept on the action when the face is rebuilt in place to a case with the same action label', async () => {
    // Left (2 left, 2 put aside): "Go to the first"; then not now (2 not now): "Go to the first" again.
    plug([], [C]);
    const v = draw([S, K]);
    expect(v.title.textContent).toBe('2 left');
    expect(v.action?.textContent).toBe('Go to the first');
    v.action!.focus();
    expect(active()).toBe(v.action);
    plug([], [C, T, B]);
    answeringChanged();
    await until(() => (app().querySelector('h2.run-end-title')?.textContent ?? '') === '2 not now', 'the not-now title replaces the left title');
    const now = actionOf();
    expect(now?.textContent).toBe('Go to the first');
    expect(now).not.toBe(v.action);
    await until(() => active() === now, 'focus is on the new action (same label)');
  });

  it('is kept on the action when the rebuilt face has a different action label', async () => {
    plug([{ item: T, at: 1 }], []);
    const v = draw();
    expect(v.action?.textContent).toBe('Open it');
    v.action!.focus();
    expect(active()).toBe(v.action);
    plug([], [T]);
    answeringChanged();
    await until(() => (app().querySelector('h2.run-end-title')?.textContent ?? '') === '4 left', 'the left title replaces the trouble title');
    const now = actionOf();
    expect(now?.textContent).toBe('Go to the first');
    await until(() => active() === now, 'focus is on the new action (new label)');
  });

  it('moves no focus on a change in place when it was elsewhere, and the rebuilt face is the fresh draw', async () => {
    plug([], [C]);
    const v = draw();
    expect(v.title.textContent).toBe('4 left');
    const list = v.head.querySelector('a.run-home') as HTMLElement;
    list.focus();
    expect(active()).toBe(list);
    plug([{ item: T, at: 1 }], [C]);
    answeringChanged();
    await until(() => (app().querySelector('h2.run-end-title')?.textContent ?? '') === '1 answer needs you', 'the trouble title replaces the left title');
    expect(active()).toBe(list);
    const placed = view(app().querySelector('.run') as HTMLElement);
    const fresh = view(renderRun(stateOf(), null, END, T0) as HTMLElement);
    expect(placed.face.outerHTML).toBe(fresh.face.outerHTML);
  });
});

describe('the end screen: the action at desktop', () => {
  it('card.css has the rule .run-end > .role-primary with align-self: center; alone', () => {
    const css = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8');
    const rule = css.match(/(^|\n)\.run-end > \.role-primary\s*\{([^}]*)\}/);
    expect(rule, 'the .run-end > .role-primary rule').not.toBeNull();
    expect(rule![2]!.trim()).toBe('align-self: center;');
  });
});

describe('the end screen: answering off', () => {
  it('keeps its words: the line, See the list role-secondary, Home start-home role-text', () => {
    const v = draw([], { answering: null });
    expect(v.title.textContent).toBe("That's the end of the run.");
    expect(v.face.querySelector('p')?.textContent).toContain('still wait for your answer');
    const list = v.face.querySelector('a[href="#/list"]')!;
    expect(list.textContent).toBe('See the list');
    expect(list.classList.contains('role-secondary')).toBe(true);
    const home = v.face.querySelector('a.start-home')!;
    expect(home.textContent).toBe('Home');
    expect(home.classList.contains('role-text')).toBe(true);
    expect(v.face.querySelector('.role-primary')).toBeNull();
    expect(v.title.classList.contains('tone-trouble')).toBe(false);
  });

  it('draws no trouble face even when the source lists an answer', () => {
    plug([{ item: T, at: 1 }], []);
    const v = draw([], { answering: null });
    expect(v.title.textContent).toBe("That's the end of the run.");
    expect(v.face.querySelector('.role-primary')).toBeNull();
  });
});
