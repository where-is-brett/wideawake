// @vitest-environment happy-dom
// "1 more can still be undone": the strip shows the newest answer's Undo, and one line under it says how many other
// answers can still be undone and leads to theirs. Made-up values only.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rulesOf, type Rule } from './css-rules.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { STRIP_UNDONE_MS, heldEntriesForTests, holdAnswer, lineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { W13, useHeavyMoved, useStripMoved } from '../public/app/view-held.js';
import { W14, resetYourAnswers } from '../public/app/view-answers.js';
import { answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { move, realMotion, useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';

// Read by a path in a variable, as the look's own tests read them.
const AREA_JS = '../public/app/look/area.js';
const PLAN_JS = '../public/app/look/plan.js';
const HOME_JS = '../public/app/look/home.js';

const M = MODES[0]!;
const T0 = new Date('2026-12-02T22:00:00Z');
const ONE = '1 more can still be undone';
const TWO = '2 more can still be undone';
const THREE = '3 more can still be undone';
const A = 'v2-tap';
const B = 'v2-confirm';
const C = 'v2-session';
const D = 'v2-check';

let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
/** Listeners added to window and document, to take off again. */
const added: [EventTarget, string, any][] = [];
/** Sends left without a reply, by item: each takes the site's status and the fields of its body. */
const waiting = new Map<string, (status: number, body: Record<string, unknown>) => void>();
/** The items whose send is left without a reply until the test gives one. */
let late: Set<string>;
/** The wait in seconds the fake site names for an item's answer. */
const waits = new Map<string, number>();
let asked = 0;

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
const links = () => [...app().querySelectorAll('.hold-more')] as HTMLElement[];
/** Each strip as it reads: its own line (none on a strip with the other line alone) and the count under it. */
const shown = () =>
  strips().map((s) => ({
    line: s.querySelector(':scope > p')?.textContent ?? null,
    more: s.querySelector(':scope > .hold-more:last-child')?.textContent ?? null,
  }));
const questionOf = (item: string) => (itemById(item) as any).fields.find((f: any) => f.name === 'question').text as string;
/** The held strip's own line for the item, whatever the option and the seconds. */
const sending = (item: string) => expect.stringMatching(new RegExp(`^Sending ".*${questionOf(item).replace(/[?.]/g, '\\$&')}" in \\d+ sUndo$`));
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  b!.dispatchEvent(new Event('click', { bubbles: true }));
};
const undoIn = (root: Element) => [...root.querySelectorAll('button')].find((b) => b.textContent === 'Undo');
const states = () => heldEntriesForTests().map((e) => [e.item, e.state]);
/** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};
const answer = async (item: string, waitMs?: number) => {
  asked++;
  if (waitMs !== undefined) waits.set(item, waitMs / 1000);
  expect(await holdAnswer(signedFor(itemById(item), 'proposed', M, asked), waitMs)).toEqual({ ok: true });
  await advance(0);
};
/** Gives the answers in order, `apart` ms between one and the next. */
const answerAll = async (items: string[], apart = 0) => {
  for (const [i, item] of items.entries()) {
    if (i > 0) await advance(apart);
    await answer(item);
  }
};

const fetcher = (url: string, init?: any): Promise<any> => {
  if (url === '/api/answers') {
    const sent = JSON.parse(init.body).answer;
    if (late.has(sent.item))
      return new Promise((resolve) => {
        waiting.set(sent.item, (status, body) =>
          resolve({ ok: status < 300, status, type: 'basic', json: async () => ({ id: sent.id, ...body }) }),
        );
      });
    // The site names the wait it gave an answer; a reply that names none means 60 s.
    const wait = waits.get(sent.item);
    if (wait !== undefined) return Promise.resolve({ ok: true, status: 201, type: 'basic', json: async () => ({ id: sent.id, wait }) });
  }
  return net.fetcher(url, init);
};

type Look = { screens: Record<string, unknown> } | null;
const lookScreens = async (): Promise<Look> => ({
  screens: {
    home: (await import(/* @vite-ignore */ HOME_JS)).mountedHome,
    group: (await import(/* @vite-ignore */ AREA_JS)).areaScreen,
    plan: (await import(/* @vite-ignore */ PLAN_JS)).planScreen,
  },
});

/** The page on `#/` with the hold on, the card plugged with its fakes, and Your answers. */
const start = async (look: Look = null) => {
  useHold({ fetcher, visitKey: fakeVisitKey(M), answeringChanged: vi.fn(answeringChanged) });
  const f = await fakeDeps({
    current: { session: ID(900), mode: M.mode, until: M.until },
    prepareAnswers: [A, B].map((id, i) => fullPreparedFor(itemById(id), M, i + 1)),
    signs: [A, B].map(() => SIG),
  });
  f.deps.give = holdAnswer;
  f.deps.lineFor = lineFor;
  useAnswering(f.deps);
  const r = await (load as any)(loader, () => {}, [{}, cardSlot, {}, holdSlot, answersSlot, {}], look);
  await advance(0);
  return r as { refresh: () => Promise<void> };
};

beforeEach(async () => {
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      real(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetYourAnswers();
  useMotion(null);
  useIdbFactory(fakeIdb().factory);
  net = fakeFetch();
  late = new Set();
  waiting.clear();
  asked = 0;
  waits.clear();
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  stateNow = answeringState({ answering: { ...ANSWERING_ON, mode: M.mode } });
  await go('#/');
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetYourAnswers();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the count under the strip', () => {
  it('row 1: one answer held: the strip as today, no line', async () => {
    await start();
    await answer(A);
    expect(shown()).toEqual([{ line: sending(A), more: null }]);
    expect(links()).toEqual([]);
  });
});

/** The rows of the new home's panel while it stands on B. */
const panelRows = () => app().querySelector('.plain-panel article[data-item="v2-confirm"] .answer-rows')!;

// `panel`: on `#/` the new home stands on B and has its Undo there, so the strip leaves B out.
describe.each([
  ['today\'s page', async (): Promise<Look> => null, false],
  ['a look (row 11)', lookScreens, true],
] as const)('two answers and more, on %s', (_name, look, panel) => {
  it('row 2: two held: the newest one\'s Undo, and one line to Your answers', async () => {
    await start(await look());
    await answerAll([A, B]);
    expect(shown()).toEqual([{ line: panel ? null : sending(B), more: ONE }]);
    expect(undoIn(panel ? panelRows() : strips()[0]!)).toBeDefined();
    expect(links()).toHaveLength(1);
    expect(links()[0]!.tagName).toBe('A');
    expect(links()[0]!.getAttribute('href')).toBe('#/answers');
    expect(links()[0]!.getAttribute('class')).toBe('hold-more');
    expect(links()[0]!.parentElement).toBe(strips()[0]);
  });

  it('row 3: three held say 2 more; each wait that ends takes one off, and at none the line is gone', async () => {
    await start(await look());
    await answerAll([A, B, C], 10_000);
    expect(shown()).toEqual([{ line: sending(C), more: panel ? ONE : TWO }]);
    if (panel) expect(undoIn(panelRows())).toBeDefined();
    const strip = strips()[0]!;
    await advance(40_000);
    expect(shown()).toEqual([{ line: sending(C), more: panel ? null : ONE }]);
    if (panel) expect(undoIn(panelRows())).toBeDefined();
    await advance(10_000);
    expect(shown()).toEqual([{ line: sending(C), more: null }]);
    expect(links()).toEqual([]);
    expect(strips()[0]).toBe(strip);
  });

  it('row 5: the card on screen draws one Undo and another answer waits: a strip with the line alone', async () => {
    await start(await look());
    await answer(A);
    await advance(10_000);
    await answer(B);
    // On the older answer's card, both Undos are on the screen: the card's and the strip's.
    await go('#/run/v2-tap');
    expect(app().querySelector('.answer-rows .held-line button.held-undo')).not.toBeNull();
    expect(shown()).toEqual([{ line: sending(B), more: null }]);
    // On the newest answer's card the strip has nothing of its own to show, and the older one is still to be undone.
    await go('#/run/v2-confirm');
    expect(app().querySelector('.answer-rows .held-line button.held-undo')).not.toBeNull();
    expect(shown()).toEqual([{ line: null, more: ONE }]);
    expect(strips()[0]!.childNodes).toHaveLength(1);
    const alone = strips()[0]!;
    await advance(1_000);
    expect(strips()[0]).toBe(alone);
    await advance(49_000);
    expect(strips()).toEqual([]);
  });

  it("three held: the card's own Undo is not counted, on the oldest one's card or on the newest one's", async () => {
    await start(await look());
    await answerAll([A, C, B], 5_000);
    expect(shown()).toEqual([{ line: panel ? null : sending(B), more: TWO }]);
    if (panel) expect(undoIn(panelRows())).toBeDefined();
    await go('#/run/v2-tap');
    expect(app().querySelector('.answer-rows .held-line button.held-undo')).not.toBeNull();
    expect(shown()).toEqual([{ line: sending(B), more: ONE }]);
    await go('#/run/v2-confirm');
    expect(app().querySelector('.answer-rows .held-line button.held-undo')).not.toBeNull();
    expect(shown()).toEqual([{ line: null, more: TWO }]);
  });
});

it("row 11: two held, and the new home's panel on one not answered: the newest one's Undo in the strip, and one line", async () => {
  await start(await lookScreens());
  await answerAll([A, C]);
  expect(undoIn(panelRows())).toBeUndefined();
  expect(shown()).toEqual([{ line: sending(C), more: ONE }]);
  expect(undoIn(strips()[0]!)).toBeDefined();
});

describe('what counts', () => {
  it('row 4: Undo in the strip with two held: it says so, the line still counts the other, then shows its Undo', async () => {
    await start();
    await answerAll([A, B]);
    await advance(600);
    press(undoIn(strips()[0]!));
    await advance(0);
    expect(states()).toEqual([[A, 'atSite'], [B, 'undone']]);
    expect(shown()).toEqual([{ line: W13, more: ONE }]);
    await advance(STRIP_UNDONE_MS);
    expect(shown()).toEqual([{ line: sending(A), more: null }]);
    expect(undoIn(strips()[0]!)).toBeDefined();
  });

  it('row 6: an answer under Off does not count', async () => {
    await start();
    // Its send is left without a reply, so it is still on its way, with no wait to undo it in.
    late.add(A);
    await answer(A, 0);
    await answerAll([B, C]);
    expect(states()).toEqual([[A, 'sending'], [B, 'atSite'], [C, 'atSite']]);
    expect(shown()).toEqual([{ line: sending(C), more: ONE }]);
  });

  it('row 6: a sent answer does not count', async () => {
    await start();
    await answer(A, 10_000);
    await answerAll([B, C]);
    expect(shown()).toEqual([{ line: sending(C), more: TWO }]);
    await advance(10_000);
    expect(states()).toEqual([[A, 'sent'], [B, 'atSite'], [C, 'atSite']]);
    expect(shown()).toEqual([{ line: sending(C), more: ONE }]);
  });

  it.each([
    ['undone', [] as unknown[], 'undone'],
    ['cancelling', [HOLD] as unknown[], 'cancelling'],
  ])('row 6: an answer that is %s does not count', async (_name, replies, state) => {
    await start();
    net.withdraw.push(...(replies as never[]));
    await answer(A);
    await advance(600);
    press(undoIn(strips()[0]!));
    await advance(0);
    expect(states()).toEqual([[A, state]]);
    await advance(STRIP_UNDONE_MS);
    await answerAll([B, C]);
    expect(shown()).toEqual([{ line: sending(C), more: ONE }]);
  });

  it('row 6: a refused answer does not count', async () => {
    await start();
    net.answers.push({ status: 422, body: { error: 'shape' } });
    await answerAll([A, B, C]);
    expect(states()).toEqual([[A, 'refused'], [B, 'atSite'], [C, 'atSite']]);
    expect(shown()).toEqual([{ line: sending(C), more: ONE }]);
  });

  it('row 7: a second answer to the same decision counts once', async () => {
    await start();
    // A hidden page sends nothing, so the second answer takes the first one's place.
    setVisibility('hidden');
    await answerAll([A, A, B]);
    expect(states()).toEqual([[A, 'dropped'], [A, 'held'], [B, 'held']]);
    expect(shown()).toEqual([{ line: sending(B), more: ONE }]);
  });

  const onConfirming = () => app().querySelector('section[data-screen="confirm"] button.held-undo');

  it("the confirming screen's own Undo is not counted: with two held there is no line", async () => {
    await start();
    await answerAll([B, A]);
    expect(shown()).toEqual([{ line: sending(A), more: ONE }]);
    await go('#/confirm/v2-confirm/proposed');
    expect(onConfirming()).not.toBeNull();
    expect(shown()).toEqual([{ line: sending(A), more: null }]);
    await advance(1_000);
    expect(links()).toEqual([]);
  });

  it("the confirming screen's own Undo is not counted: with three held the line says 1 more", async () => {
    await start();
    await answerAll([B, C, A]);
    expect(shown()).toEqual([{ line: sending(A), more: TWO }]);
    await go('#/confirm/v2-confirm/proposed');
    expect(onConfirming()).not.toBeNull();
    expect(shown()).toEqual([{ line: sending(A), more: ONE }]);
  });

  it("a sheet that draws no answer rows shows no Undo, so the line counts that item's answer", async () => {
    const r = await start();
    await answerAll([A, B]);
    // A new state gives the older item a text that cannot be answered on this page.
    const items = stateNow.display.items.map((i: any) =>
      i.id === A ? { ...i, fields: i.fields.map((f: any) => (f.name === 'why' ? { ...f, text: `Made up${String.fromCharCode(0x202e)}` } : f)) } : i,
    );
    stateNow = { ...stateNow, receivedAt: '2026-12-02T11:31:00Z', display: { ...stateNow.display, items } };
    await r.refresh();
    await advance(0);
    await go('#/item/v2-tap');
    expect(app().querySelector('article.sheet[data-item="v2-tap"]')).not.toBeNull();
    expect(app().querySelector('.answer-rows')).toBeNull();
    expect(app().querySelector('.held-line button.held-undo')).toBeNull();
    expect(shown()).toEqual([{ line: sending(B), more: ONE }]);
  });

  it('row 8: Your answers reached with a slash at the end has no line either', async () => {
    await start();
    await answerAll([A, B]);
    await go('#/answers/');
    expect(app().querySelectorAll('.answer-entry .held-line button.held-undo')).toHaveLength(2);
    expect(links()).toEqual([]);
    await advance(1_000);
    expect(links()).toEqual([]);
  });

  it('row 8: on Your answers there is no line, and each held answer has its Undo there', async () => {
    await start();
    await answerAll([A, B]);
    expect(shown()).toEqual([{ line: sending(B), more: ONE }]);
    await go('#/answers');
    expect(links()).toEqual([]);
    expect(app().querySelectorAll('.answer-entry .held-line button.held-undo')).toHaveLength(2);
    await advance(1_000);
    expect(links()).toEqual([]);
    await go('#/');
    expect(shown()).toEqual([{ line: sending(B), more: ONE }]);
  });
});

describe('the guard and the nodes (row 9)', () => {
  const spies = () => {
    const strip = vi.fn();
    const heavy = vi.fn();
    useStripMoved(strip);
    useHeavyMoved(heavy);
    return () => {
      const calls = [strip.mock.calls.length, heavy.mock.calls.length];
      strip.mockClear();
      heavy.mockClear();
      return calls;
    };
  };

  it('a line that comes to an unchanged strip calls each guard once, and its count rising calls none', async () => {
    await start();
    await answer(A);
    await advance(600);
    press(undoIn(strips()[0]!));
    await advance(0);
    const word = strips()[0]!;
    const calls = spies();
    await answer(B);
    // The strip keeps its word for the answer taken back; the line under it is new.
    expect(strips()[0]).toBe(word);
    expect(shown()).toEqual([{ line: W13, more: ONE }]);
    expect(calls()).toEqual([1, 1]);
    await answer(C);
    expect(strips()[0]).toBe(word);
    expect(shown()).toEqual([{ line: W13, more: TWO }]);
    expect(calls()).toEqual([0, 0]);
  });

  it('a wait that ends and takes the line off an unchanged strip calls each guard once', async () => {
    await start();
    await answerAll([A, B], 10_000);
    const strip = strips()[0]!;
    expect(shown()).toEqual([{ line: sending(B), more: ONE }]);
    const calls = spies();
    await advance(50_000);
    expect(strips()[0]).toBe(strip);
    expect(shown()).toEqual([{ line: sending(B), more: null }]);
    expect(calls()).toEqual([1, 1]);
  });

  it('the strip with the line alone comes and goes with one call of each guard', async () => {
    await start();
    await answer(B);
    await advance(10_000);
    await go('#/run/v2-tap');
    const calls = spies();
    await answer(A);
    expect(shown()).toEqual([{ line: null, more: ONE }]);
    expect(calls()).toEqual([1, 1]);
    await advance(50_000);
    expect(strips()).toEqual([]);
    expect(calls()).toEqual([1, 1]);
  });

  it('a count from 3 to 2 calls no guard, keeps the strip, the link and the focus', async () => {
    await start();
    await answerAll([A, B, C, D], 5_000);
    expect(shown()).toEqual([{ line: sending(D), more: THREE }]);
    const strip = strips()[0]!;
    const link = links()[0]!;
    const undo = undoIn(strip)!;
    link.focus();
    const calls = spies();
    await advance(45_000);
    expect(shown()).toEqual([{ line: sending(D), more: TWO }]);
    expect(strips()[0]).toBe(strip);
    expect(links()[0]).toBe(link);
    expect(undoIn(strips()[0]!)).toBe(undo);
    expect(document.activeElement).toBe(link);
    expect(calls()).toEqual([0, 0]);
  });
});

describe('at once, and never stale', () => {
  it('row 10: answering goes off: the strip and the line stay', async () => {
    const r = await start();
    await answerAll([A, B]);
    expect(shown()).toEqual([{ line: sending(B), more: ONE }]);
    stateNow = answeringState({ answering: null, receivedAt: '2026-12-02T11:31:00Z' });
    await r.refresh();
    await advance(0);
    expect(shown()).toEqual([{ line: sending(B), more: ONE }]);
    await advance(2_000);
    expect(shown()).toEqual([{ line: sending(B), more: ONE }]);
  });

  it('row 12: the site reports an older answer sent: the count falls with no second passing', async () => {
    await start();
    late.add(A);
    await answerAll([A, B, C]);
    await advance(12_000);
    expect(shown()).toEqual([{ line: sending(C), more: TWO }]);
    // The site's own wait for it has already passed.
    waiting.get(A)!(201, { wait: 10 });
    await flush();
    expect(states()).toEqual([[A, 'sent'], [B, 'atSite'], [C, 'atSite']]);
    expect(shown()).toEqual([{ line: sending(C), more: ONE }]);
  });

  it('row 12: an older answer is refused: the count falls with no second passing', async () => {
    await start();
    late.add(A);
    await answerAll([A, B, C]);
    expect(shown()).toEqual([{ line: sending(C), more: TWO }]);
    waiting.get(A)!(422, { error: 'shape' });
    await flush();
    expect(states()).toEqual([[A, 'refused'], [B, 'atSite'], [C, 'atSite']]);
    expect(shown()).toEqual([{ line: sending(C), more: ONE }]);
  });

  it('row 12: the newest is refused: the strip moves to the one before and the count falls with it', async () => {
    await start();
    late.add(C);
    await answerAll([A, B, C]);
    expect(shown()).toEqual([{ line: sending(C), more: TWO }]);
    waiting.get(C)!(422, { error: 'shape' });
    await flush();
    expect(shown()).toEqual([{ line: sending(B), more: ONE }]);
  });

  it('row 12: an older answer undone on Your answers is off the count at once', async () => {
    await start();
    await answerAll([A, B, C]);
    expect(shown()).toEqual([{ line: sending(C), more: TWO }]);
    await go('#/answers');
    await advance(600);
    const row = [...app().querySelectorAll('.answer-entry')].find((e) => e.textContent!.includes(questionOf(A)))!;
    press(undoIn(row));
    await advance(0);
    expect(states()).toEqual([[A, 'undone'], [B, 'atSite'], [C, 'atSite']]);
    await go('#/');
    expect(shown()).toEqual([{ line: sending(C), more: ONE }]);
  });

  it('row 12: a sent answer on the strip leaves the line for the ones that wait', async () => {
    await start();
    await answer(A);
    await answer(B, 10_000);
    await advance(10_000);
    expect(shown()).toEqual([{ line: W14.sent, more: ONE }]);
  });
});

// ------------------------------------------------------------------------------------------------------- the styles

const PHONE = '@media (max-width: 1023px)';
const INSET = 'env(safe-area-inset-bottom)';
const read = (path: string) => rulesOf(readFileSync(path, 'utf8'));
const appRules = () => read('site/public/app.css');
const slotRules = () => [...read('site/public/app/slots/hold.css'), ...read('site/public/app/slots/answers.css')];
const baseRules = () => read('site/public/app/look/base.css');
const value = (rules: Rule[], ctx: string, selector: string, prop: string) =>
  rules.filter((r) => r.ctx.join(' ') === ctx && r.selectors.includes(selector) && r.decls.has(prop)).at(-1)?.decls.get(prop);
/** A px length from CSS (px, calc, max, the bottom inset), with the inset given. */
function px(css: string | undefined, inset: number): number {
  expect(css).toBeDefined();
  const e = css!.replaceAll(INSET, `${inset}px`).replace(/(\d+(?:\.\d+)?)px/g, '$1').replaceAll('calc(', '(').replaceAll('max(', 'Math.max(');
  if (!/^[\d\s.+\-*/(),]*$/.test(e.replaceAll('Math.max', ''))) throw new Error('not a length: ' + css);
  return Function(`return (${e});`)() as number;
}
const STRIP = '#app:has(> .hold-strip)';
const WITH_MORE = '#app:has(> .hold-strip .hold-more)';
const WITH_BOTH = '#app:has(> .hold-strip .held-lose):has(> .hold-strip .hold-more)';
const CHAT = ' .sheet.chat.answering .sheet-body';
/** The line's own height, and the two lines the other warning takes. */
const LINE = 44;
const LOSE = 40;

describe.each([
  ['the slot stylesheets', slotRules],
  ["a look's stylesheet", baseRules],
])('row 13: the styles in %s', (_name, rules) => {
  /** Every declaration of the line's own rules. */
  const own = () => Object.fromEntries(rules().filter((r) => r.ctx.length === 0 && r.selectors.some((s) => /\.hold-more$/.test(s) && !s.includes(':has'))).flatMap((r) => [...r.decls]));

  it('the line is at least 44 px high, takes a line of its own, may wrap, and reads as a small muted link', () => {
    const d = own();
    expect(parseFloat(d['min-height'] ?? '0')).toBeGreaterThanOrEqual(LINE);
    expect(['block', 'flex']).toContain(d['display']);
    for (const cut of ['white-space', 'overflow', 'text-overflow', 'max-height', 'height', '-webkit-line-clamp']) expect(d[cut], cut).toBeUndefined();
    expect(d['color']).toBe('var(--muted)');
    expect(d['font-size']).toBe('15px');
    expect(d['text-decoration']).toContain('underline');
  });

  it.each([0, 20, 34, 48])('the page and the chat sheet end below the taller strip, at a bottom inset of %i px', (inset) => {
    const clear = px(value(appRules(), PHONE, STRIP, '--strip-clear'), inset);
    const chat = px(value(appRules(), PHONE, STRIP + CHAT, 'padding-bottom'), inset);
    expect(px(value(rules(), PHONE, WITH_MORE, '--strip-clear'), inset)).toBeGreaterThanOrEqual(clear + LINE);
    expect(px(value(rules(), PHONE, WITH_MORE + CHAT, 'padding-bottom'), inset)).toBeGreaterThanOrEqual(chat + LINE);
    expect(px(value(rules(), PHONE, WITH_BOTH, '--strip-clear'), inset)).toBeGreaterThanOrEqual(clear + LOSE + LINE);
    expect(px(value(rules(), PHONE, WITH_BOTH + CHAT, 'padding-bottom'), inset)).toBeGreaterThanOrEqual(chat + LOSE + LINE);
  });
});

/** The strip in the chat, a pill at the right above the composer. */
const PILL = '#app:has(.sheet.chat.answering) > .hold-strip';

describe.each([
  ['the stylesheets', () => [...slotRules(), ...appRules()]],
  ["a look's stylesheet", baseRules],
])('the line on the pill in the chat, in %s', (_name, rules) => {
  it("stands under the strip's text, on the same side, and the pill grows upwards", () => {
    expect(value(rules(), PHONE, `${PILL} > p`, 'justify-content')).toBe('flex-end');
    expect(value(rules(), PHONE, `${PILL} > .hold-more`, 'justify-content')).toBe('flex-end');
    // Its wrapped words keep that side, and end where Undo's word ends.
    expect(value(rules(), PHONE, `${PILL} > .hold-more`, 'text-align')).toBe('right');
    expect(value(rules(), PHONE, `${PILL} > .hold-more`, 'padding-right')).toBe('8px');
    // The pill stands on its bottom edge and nothing holds its height, so a second line raises its top.
    expect(value(rules(), PHONE, PILL, 'bottom')).toContain('var(--composer-h');
    for (const held of ['top', 'height', 'max-height']) expect(value(rules(), PHONE, PILL, held), held).toBeUndefined();
  });
});

/** Sends the strip out under a rule that reaches it only inside #app, and gives the line of its copy in the layer. */
const leavingLine = (strip: HTMLElement) => {
  const sheet = document.createElement('style');
  sheet.textContent = '#app > .hold-strip > .hold-more { justify-content: flex-end; text-align: right; padding-right: 8px; }';
  document.head.append(sheet);
  const animate = Element.prototype.animate;
  Element.prototype.animate = (() => ({ finished: new Promise<void>(() => {}), cancel() {} })) as never;
  useMotion(realMotion);
  try {
    move('strip-out', strip);
    const copy = [...document.querySelectorAll<HTMLElement>('body > .motion-layer .hold-more')].at(-1)!;
    expect(copy).toBeDefined();
    return copy;
  } finally {
    useMotion(null);
    Element.prototype.animate = animate;
    sheet.remove();
  }
};

describe('the line on the pill in the chat, in the page', () => {
  it("comes after the strip's text, and the pill's leaving copy keeps it on its side", async () => {
    stateNow = { ...stateNow, chat: true, chats: {} };
    await start();
    await answerAll([A, B]);
    await go('#/chat/v2-tap');
    expect(app().querySelector('article.sheet.chat.answering')).not.toBeNull();
    const strip = strips()[0]!;
    expect([...strip.children].map((c) => c.tagName)).toEqual(['P', 'A']);
    const copy = leavingLine(strip);
    expect(copy.style.justifyContent).toBe('flex-end');
    expect(copy.style.textAlign).toBe('right');
    expect(copy.style.paddingRight).toBe('8px');
  });

  it('a strip with the line alone keeps its shape on the leaving copy too', () => {
    const strip = h('div', { class: 'hold-strip' }, h('a', { class: 'hold-more', href: '#/answers' }, ONE));
    app().append(strip);
    const copy = leavingLine(strip as HTMLElement);
    expect(copy.style.justifyContent).toBe('flex-end');
    expect(copy.style.textAlign).toBe('right');
    expect(copy.style.paddingRight).toBe('8px');
  });
});

it('row 13: a look has the same rules for the line as the slot stylesheets', () => {
  const mine = (rules: Rule[]) =>
    rules.filter((r) => r.selectors.some((s) => s.includes('.hold-more'))).map((r) => [r.ctx.join(' '), r.selectors.join(', '), [...r.decls]]);
  expect(mine(slotRules()).length).toBeGreaterThan(0);
  expect(mine(baseRules())).toEqual(mine(slotRules()));
});
