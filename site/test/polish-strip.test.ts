// @vitest-environment happy-dom
// Polish: the strip's look (a span and an Undo), the guard restart, A15/A23, and "Sending now" in the last minute.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fakeIdb } from './fake-idb.ts';
import { afterAdvanceLeft } from '../public/app/view-item.js';
import { HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { STRIP_UNDONE_MS, addCardLines, heldEntriesForTests, holdAnswer, lineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { W13, heldLine, w12First } from '../public/app/view-held.js';
import { W14 } from '../public/app/view-answers.js';
import { answeringChanged, resetCardState, showFace, tapOk, useAnswering } from '../public/app/view-confirm.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const GUARD = 600;

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
/** Listeners added to window and document, to take off again. */
const added: [EventTarget, string, any][] = [];
/** Every text the announcer's region stood at, in order, sampled by `watch`. */
let seen: string[] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const region = () => document.body.querySelector('[aria-live]') as HTMLElement | null;
const text = () => region()?.textContent ?? '';
/** Moves the clock `ms` in 50 ms steps, adding every change of the announcer's region to `seen`. */
const watch = async (ms: number) => {
  for (let t = 0; t < ms; t += 50) {
    const now = text();
    if (seen.length === 0 || seen[seen.length - 1] !== now) seen.push(now);
    await advance(50);
  }
  const last = text();
  if (seen.length === 0 || seen[seen.length - 1] !== last) seen.push(last);
};
const heard = () => seen.filter((x) => x !== '');
const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
const withHold = () => [{}, cardSlot, {}, holdSlot, {}, {}];
const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
const texts = () => strips().map((s) => s.textContent);
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  b!.dispatchEvent(new Event('click', { bubbles: true }));
};
const buttonIn = (root: Element, label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label);
const stripUndo = () => buttonIn(strips()[0]!, 'Undo');
const sends = () => net.calls.filter((c) => c.url === '/api/answers');
const states = () => heldEntriesForTests().map((e) => [e.item, e.state]);
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
/** Goes to the hash, and waits for its hashchange and the draw it makes. */
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};
const unload = () => {
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
};
const drawnItem = () => app().querySelector('[data-item]')?.getAttribute('data-item') ?? null;
/** The visit's mode with its `until` this many ms after T0. */
const until = (ms: number): Mode => ({ ...MODES[0]!, until: new Date(T0.getTime() + ms).toISOString() });
/** An `until` far enough off that the last minute is not near. */
const FAR = MODES[0]!;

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
  resetAnnouncerForTests();
  seen = [];
  useMotion(null);
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  stateNow = answeringState({ answering: { ...ANSWERING_ON, mode: 'on' } });
  await go('#/');
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetAnnouncerForTests();
  unload();
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The hold, the card plugged, and the page on `#/`. */
const start = async (m: Mode = FAR) => {
  useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
  const f = await fakeDeps({
    current: { session: ID(900), mode: m.mode, until: m.until },
    prepareAnswers: [ITEM, OTHER].map((id, i) => fullPreparedFor(itemById(id), m, i + 1)),
    signs: [ITEM, OTHER].map(() => SIG),
  });
  f.deps.give = holdAnswer;
  f.deps.lineFor = lineFor;
  useAnswering(f.deps);
  const r = await load(loader, () => {}, withHold());
  await advance(0);
  return r;
};
/** A made-up gate source for the item: a line that withholds Confirm, drawn by its card over the held line (A15, A23). Cleared by `resetCardLines`. */
const gateOver = (item = ITEM) =>
  addCardLines({ lineFor: (i) => (i === item ? { line: h('p', null, 'Made-up gate words'), confirm: false } : null), gate: true });
const holdApi = (n: number, item = ITEM, m: Mode = FAR) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));

describe('the held strip: a span and an Undo', () => {
  it('the held strip is a span and an Undo button with class exactly held-undo, and nothing else', () => {
    const { node } = heldLine(42, () => {}, true);
    expect(node.className).toBe('hold-strip');
    const p = node.querySelector('p')!;
    expect(p.childNodes).toHaveLength(2);
    const [span, button] = [...p.childNodes] as HTMLElement[];
    expect(span!.tagName).toBe('SPAN');
    expect(span!.textContent).toBe('Sending in 42 s');
    expect(button!.tagName).toBe('BUTTON');
    expect(button!.getAttribute('class')).toBe('held-undo');
    expect(button!.textContent).toBe('Undo');
    expect(node.textContent).toBe('Sending in 42 sUndo');
  });

  it('setSeconds rewrites only the span', () => {
    const { node, setSeconds } = heldLine(42, () => {}, true);
    const p = node.querySelector('p')!;
    const before = [...p.childNodes];
    setSeconds(41);
    expect([...p.childNodes]).toEqual(before);
    expect(before[0]!.textContent).toBe('Sending in 41 s');
    expect(before[1]!.textContent).toBe('Undo');
    expect(node.textContent).toBe('Sending in 41 sUndo');
  });

  it('the announcer says w12First(n) once', async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await watch(3_000);
    expect(heard()).toEqual([w12First(60)]);
  });

  it('Sent and W13 are each one line', async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(GUARD);
    press(stripUndo());
    await advance(0);
    expect(texts()).toEqual([W13]);
    const w13 = strips()[0]!.querySelector('p')!;
    expect(w13.childNodes).toHaveLength(1);
    expect(w13.firstChild!.nodeType).toBe(3);
    await advance(STRIP_UNDONE_MS);
    expect(strips()).toEqual([]);
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    await advance(60_000);
    expect(texts()).toEqual([W14.sent]);
    const sent = strips()[0]!.querySelector('p')!;
    expect(sent.childNodes).toHaveLength(1);
    expect(sent.firstChild!.nodeType).toBe(3);
  });
});

describe('the guard restarts when the strip changes', () => {
  it('a strip added, removed or swapped restarts the guard; the per-second restrip does not', async () => {
    await start();
    showFace('probe');
    await advance(GUARD);
    expect(tapOk()).toBe(true);
    // Added.
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(100);
    expect(texts()).toHaveLength(1);
    expect(tapOk()).toBe(false);
    await advance(GUARD - 100);
    expect(tapOk()).toBe(true);
    // The per-second restrip: past the guard, 100 ms after a seconds tick, still true.
    await advance(1_000 - GUARD);
    expect(texts()).toEqual(['Sending "No, email only." for "Should the form ask for a phone number?" in 59 sUndo']);
    await advance(100);
    expect(tapOk()).toBe(true);
    // Swapped: a newer hold takes the strip.
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    await advance(100);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 60 sUndo1 more can still be undone']);
    expect(tapOk()).toBe(false);
    await advance(GUARD - 100);
    expect(tapOk()).toBe(true);
  });

  it('a strip taken away restarts the guard', async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(60_000);
    expect(texts()).toEqual([W14.sent]);
    showFace('probe');
    await advance(STRIP_UNDONE_MS - 1);
    expect(tapOk()).toBe(true);
    await advance(1);
    expect(strips()).toEqual([]);
    await advance(100);
    expect(tapOk()).toBe(false);
    await advance(GUARD - 100);
    expect(tapOk()).toBe(true);
  });
});

describe('hold.css', () => {
  it('hold.css matches its new pin, with the 24 px gap', () => {
    const css = readFileSync(process.cwd() + '/site/public/app/slots/hold.css', 'utf8');
    expect(css.replace(/\s+/g, ' ').trim()).toBe(
      '.hold-strip { margin: 0; } .answer-bar > .hold-strip { margin-bottom: 24px; } .hold-strip > p { display: flex; align-items: center; justify-content: space-between; min-height: 44px; margin: 0; font-size: 15px; color: var(--muted); font-variant-numeric: tabular-nums; } .hold-strip .held-undo { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 8px; border: 0; background: none; color: var(--accent); font: inherit; font-size: 17px; font-weight: 600; line-height: 1.2; text-decoration: none; } @media (max-width: 1023px) { #app > .hold-strip { position: fixed; left: 0; right: 0; bottom: 0; z-index: 12; padding: 8px 20px max(8px, env(safe-area-inset-bottom)); background: var(--card); } .answer-bar > .hold-strip { position: static; } }',
    );
  });
});

describe('the strip and the card on screen', () => {
  it('no strip for the item on screen while its card draws its held line', async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await go('#/item/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    await advance(1_000);
    expect(strips()).toEqual([]);
    expect(app().querySelector('.held-line')).not.toBeNull();
  });

  it('a gate line with no text leaves the card its held line and the strip no row, and Confirm is withheld', async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    // The switch's empty fragment while its key is read: a gate line with no text.
    addCardLines({ lineFor: (i) => (i === ITEM ? { line: document.createDocumentFragment(), confirm: false } : null), gate: true });
    await go('#/item/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    await advance(1_000);
    expect(app().querySelector('.held-line')).not.toBeNull();
    expect(strips()).toEqual([]);
    expect(app().querySelectorAll('button.confirm, button.confirm-this')).toHaveLength(0);
  });

  it("A15: with the card's held line hidden, the strip shows that item's entry and its Undo undoes it past the guard", async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await go('#/item/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    expect(strips()).toEqual([]);
    gateOver();
    await advance(1_000);
    expect(texts()).toEqual(['Sending "No, email only." in 59 sUndo']);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite']]);
    await advance(GUARD);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone']]);
  });

  it("A23: with a newer answer held elsewhere, the Undo on screen undoes this card's answer", async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(5_000);
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    await go('#/item/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    gateOver();
    await advance(1_000);
    expect(texts()).toEqual(['Sending "No, email only." in 54 sUndo1 more can still be undone']);
    await advance(GUARD);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone'], [OTHER, 'atSite']]);
  });

  it("A15 on a run card: the strip's Undo of its own card moves nothing and starts no advance guard; the strip keeps W13", async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await go('#/run/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    const kinds: string[] = [];
    useMotion({ move: (k: string) => void kinds.push(k) } as never);
    gateOver();
    await advance(1_000);
    expect(texts()).toEqual(['Sending "No, email only." in 59 sUndo']);
    await advance(GUARD);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone']]);
    expect(kinds).not.toContain('back');
    expect(afterAdvanceLeft()).toBe(0);
    expect(location.hash).toBe('#/run/v2-tap');
    expect(texts()).toEqual([W13]);
  });

  it("A15: another entry's Sent on the strip yields to the on-screen item's own held entry", async () => {
    await start();
    // The other item's answer is the earlier: its timer sends it while the on-screen item's, the later, still runs.
    expect(await holdApi(1, OTHER)).toEqual({ ok: true });
    await advance(5_000);
    expect(await holdApi(2)).toEqual({ ok: true });
    await advance(55_000);
    expect(states()).toEqual([[OTHER, 'sent'], [ITEM, 'atSite']]);
    expect(texts()).toEqual(['Sending "No, email only." for "Should the form ask for a phone number?" in 5 sUndo']);
    await go('#/item/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    gateOver();
    await advance(1_000);
    expect(texts()).toEqual(['Sending "No, email only." in 4 sUndo']);
    expect(stripUndo()).toBeDefined();
  });

  it("A15: another entry's W13 on the strip yields to the on-screen item's own held entry", async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(5_000);
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    await advance(GUARD);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite'], [OTHER, 'undone']]);
    expect(texts()).toEqual([`${W13}1 more can still be undone`]);
    await go('#/item/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    gateOver();
    await advance(1_000);
    expect(texts()).toEqual(['Sending "No, email only." in 54 sUndo']);
    expect(stripUndo()).toBeDefined();
  });
});

describe('Sending now, in the last minute', () => {
  it('a tick in the last minute gives the seconds and Undo, and the one send went at the Confirm', async () => {
    const m = until(30_000);
    await start(m);
    expect(await holdApi(1, ITEM, m)).toEqual({ ok: true });
    await advance(0);
    const node = strips()[0]!;
    expect(node.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 60 sUndo');
    expect(node.querySelector('button')).not.toBeNull();
    m.until = new Date(T0.getTime() + 3_600_000).toISOString();
    await go('#/run/v2-tap');
    await advance(1_000);
    expect(node.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 59 sUndo');
    expect(node.querySelector('button')).not.toBeNull();
    const line = app().querySelector('.answer-rows .held-line')!;
    expect(line.textContent).toContain('Sending in 59 s · Undo');
    expect(buttonIn(line, 'Undo')).toBeDefined();
    expect(sends()).toHaveLength(1);
    expect(states()).toEqual([[ITEM, 'atSite']]);
  });

  it('A59: an Undo pressed past its guard before the first tick inside the minute undoes it at the site, and no tick sends it again', async () => {
    const m = until(90_000);
    await start(m);
    expect(await holdApi(1, ITEM, m)).toEqual({ ok: true });
    await advance(30_500);
    expect(texts()).toEqual(['Sending "No, email only." for "Should the form ask for a phone number?" in 30 sUndo']);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone']]);
    await advance(70_000);
    // The one send went at the Confirm; the Undo asked the site to withdraw it, and nothing was sent again.
    expect(sends()).toHaveLength(1);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(1);
    expect(net.calls.filter((c) => c.url === '/api/answers/withdraw')).toHaveLength(1);
  });

  it('A59: with its send in flight, Undo is drawn in the strip and the held line inside the minute, and in neither once the minute is over', async () => {
    // The send goes at the Confirm, and its reply never comes (nor do the retries').
    for (let i = 0; i < 5; i++) net.answers.push(HOLD);
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(0);
    expect(sends()).toHaveLength(1);
    expect(states()).toEqual([[ITEM, 'sending']]);
    expect(buttonIn(strips()[0]!, 'Undo')).toBeDefined();
    await go('#/run/v2-tap');
    expect(buttonIn(app().querySelector('.answer-rows .held-line')!, 'Undo')).toBeDefined();
    // A reply that never comes ends the try at the write limit: the answer waits to send, and past the minute it has no Undo.
    await advance(60_000);
    expect(states()).toEqual([[ITEM, 'waiting']]);
    expect(buttonIn(app(), 'Undo')).toBeUndefined();
    await go('#/');
    expect(buttonIn(app(), 'Undo')).toBeUndefined();
    expect(states()).toEqual([[ITEM, 'waiting']]);
  });

  it('A20: in the last minute a recorded answer still shows the seconds and Undo, in the strip and the held line, and is sent when its minute ends', async () => {
    const m = until(30_000);
    await start(m);
    expect(await holdApi(1, ITEM, m)).toEqual({ ok: true });
    await advance(100);
    expect(texts()).toEqual(['Sending "No, email only." for "Should the form ask for a phone number?" in 60 sUndo']);
    expect(strips()[0]!.querySelector('button')).not.toBeNull();
    expect(text()).toBe(w12First(60));
    await go('#/run/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    const line = app().querySelector('.answer-rows .held-line')!;
    expect(line.textContent).toBe('Sending in 60 s · Undo. If your phone does not send it, this page says so when you come back.');
    expect(buttonIn(line, 'Undo')).toBeDefined();
    expect(strips()).toEqual([]);
    await advance(59_800);
    expect(sends()).toHaveLength(1);
    expect(states()).toEqual([[ITEM, 'atSite']]);
    await advance(100);
    expect(sends()).toHaveLength(1);
    expect(states()).toEqual([[ITEM, 'sent']]);
  });

  it('A29: an answer held when the last minute starts keeps its Undo and its whole minute; the announcer never says Sending now.', async () => {
    const m = until(90_000);
    await start(m);
    expect(await holdApi(1, ITEM, m)).toEqual({ ok: true });
    await advance(0);
    const node = strips()[0]!;
    expect(node.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 60 sUndo');
    await watch(30_000);
    expect(node.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 30 sUndo');
    expect(sends()).toHaveLength(1);
    await advance(999);
    expect(node.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 30 sUndo');
    expect(sends()).toHaveLength(1);
    await advance(1);
    expect(node.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 29 sUndo');
    expect(node.querySelector('button')).not.toBeNull();
    expect(sends()).toHaveLength(1);
    await watch(300);
    expect(heard().filter((x) => x.includes('Undo'))).toEqual([w12First(60)]);
    expect(heard().filter((x) => x === 'Sending now.')).toHaveLength(0);
    await advance(28_700);
    expect(sends()).toHaveLength(1);
  });

  it('the strip on the confirmation screen inside untilNear shows the seconds and Undo', async () => {
    const m = until(30_000);
    await start(m);
    expect(await holdApi(1, ITEM, m)).toEqual({ ok: true });
    await go('#/confirm/v2-confirm/proposed');
    expect(app().querySelector('[data-item]')).toBeNull();
    expect(texts()).toEqual(['Sending "No, email only." for "Should the form ask for a phone number?" in 60 sUndo']);
    expect(buttonIn(strips()[0]!, 'Undo')).toBeDefined();
  });
});
