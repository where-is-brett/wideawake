// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { heldPut, useIdbFactory } from '../public/app/device-key.js';
import { STRIP_UNDONE_MS, heldEntriesForTests, holdAnswer, lineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { W13, w12 } from '../public/app/view-held.js';
import { W14 } from '../public/app/view-answers.js';
import { answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';

// Piece 7's useAnswering, watched: every other export of view-confirm.js is the real one.
vi.mock('../public/app/view-confirm.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../public/app/view-confirm.js')>();
  return { ...real, useAnswering: vi.fn(real.useAnswering) };
});


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const ASKED = '/api/answers/held';

/** Piece 7's off states. */
const OFF: [string, () => any][] = [
  ['answering undefined', () => answeringState({ answering: undefined })],
  ['answering null', () => answeringState({ answering: null })],
  ['answering []', () => answeringState({ answering: [] })],
  ["answering 'on'", () => answeringState({ answering: 'on' })],
  ['another reader', () => answeringState({ me: { label: 'Me', owner: false } })],
  ['me missing', () => answeringState({ me: undefined })],
  ['a version-1 display', () => answeringState({ display: { ...exampleDisplayV2, format: 1 } })],
];

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
/** Every url the router's own fetcher was called with. */
let loadCalls: string[];
/** Listeners added to window and document, to take off again; and every type added in this test. */
const added: [EventTarget, string, any][] = [];
let types: string[];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const loader = async (url: string) => {
  loadCalls.push(url);
  return { ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) };
};
const withHold = () => [{}, cardSlot, {}, holdSlot, {}, {}];
const withoutHold = () => [{}, cardSlot, {}, {}, {}, {}];
const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
const serial = () => [...app().childNodes].map((n) => new XMLSerializer().serializeToString(n)).join('');
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  b!.dispatchEvent(new Event('click', { bubbles: true }));
};
const buttonIn = (root: Element, label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label);
const confirmIn = (root: Element) => [...root.querySelectorAll('button.confirm')][0] as HTMLButtonElement | undefined;
const sends = () => net.calls.filter((c) => c.url === '/api/answers');
const answersCalls = () => [...net.calls.map((c) => c.url), ...loadCalls].filter((u) => u.startsWith('/api/answers'));
/** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
/** Goes to the hash, and waits for its hashchange and the draw it makes. */
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};
/** Takes the router's listeners of the loads so far off the page. */
const unload = () => {
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
};
const onState = (m: Mode) => answeringState({ answering: { ...ANSWERING_ON, mode: m.mode } });

beforeEach(async () => {
  types = [];
  loadCalls = [];
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      types.push(type);
      real(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetHoldState();
  resetCardState();
  resetCardLines();
  vi.mocked(useAnswering).mockClear();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  await go('#/');
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  unload();
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('off', () => {
  it.each(OFF)('off: the hold opens nothing and asks nothing (%s)', async (_name, make) => {
    const open = vi.spyOn(idb.factory, 'open');
    let loads = 0;
    for (const hash of ['#/', '#/run/v2-tap', '#/item/v2-tap']) {
      stateNow = make();
      await go(hash);
      await load(loader, () => {}, withHold());
      loads++;
      await advance(0);
      const drawn = serial();
      unload();
      app().replaceChildren();
      await load(loader, () => {}, withoutHold());
      loads++;
      await advance(0);
      expect(serial(), hash).toBe(drawn);
      unload();
    }
    stateNow = make();
    await load(loader, () => {}, withHold());
    loads++;
    await advance(0);
    setVisibility('hidden');
    window.dispatchEvent(new Event('pagehide'));
    await advance(0);
    setVisibility('visible');
    await advance(130_000);
    expect(idb.transactions).toEqual([]);
    expect(open).not.toHaveBeenCalled();
    expect(answersCalls()).toEqual([]);
    expect(net.calls).toEqual([]);
    // The router adds one visibilitychange listener a load; the hold and the card add none, and no pagehide.
    expect(types.filter((t) => t === 'visibilitychange')).toHaveLength(loads);
    expect(types.filter((t) => t === 'pagehide')).toEqual([]);
    expect(useAnswering).not.toHaveBeenCalled();
    expect(strips()).toEqual([]);
  });
});

describe.each(MODES)('the hold slot, $mode', (m) => {
  let vk: ReturnType<typeof fakeVisitKey>;
  /** useHold with its fakes; its change call is piece 7's own, watched. */
  const holdFakes = () => {
    vk = fakeVisitKey(m);
    useHold({ fetcher: net.fetcher, visitKey: vk, answeringChanged: vi.fn(answeringChanged) });
  };
  /** Piece 7's card plugged with piece 7's fakes, giving through holdAnswer and drawing lineFor. */
  const plugCard = async (items: string[]) => {
    const f = await fakeDeps({
      current: { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: items.map((id, i) => fullPreparedFor(itemById(id), m, i + 1)),
      signs: items.map(() => SIG),
    });
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
    useAnswering(f.deps);
    return f;
  };
  const holdApi = (n: number, item = ITEM) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));
  /** On a run's tap card: Confirm; the answer is given and the run moves on. */
  const tapThrough = async () => {
    await advance(600);
    const next = app().querySelector('a.run-next')!.getAttribute('href');
    press(confirmIn(app().querySelector('.answer-bar')!));
    const moved = hashChanged();
    await advance(0);
    await moved;
    await advance(0);
    return next;
  };

  beforeEach(() => {
    stateNow = onState(m);
  });

  it('on: the first draw asks the Worker about old records, once', async () => {
    holdFakes();
    await heldPut({ id: ID(1), item: ITEM, choice: 'proposed', text: 'No, email only.', at: T0.getTime() - 200_000, state: 'held' });
    const r = await load(loader, () => {}, withHold());
    await advance(0);
    expect(net.calls.filter((c) => c.url === ASKED).map((c) => c.body.ids)).toEqual([[ID(1)]]);
    const before = app().lastElementChild;
    stateNow = { ...onState(m), receivedAt: '2026-12-02T11:31:00Z' };
    await r.refresh();
    await advance(0);
    expect(app().lastElementChild).not.toBe(before); // the refresh drew
    expect(net.calls.filter((c) => c.url === ASKED)).toHaveLength(1);
  });

  it('on: the first on draw plugs the card once, with holdAnswer and lineFor', async () => {
    const r = await load(loader, () => {}, withHold());
    await advance(0);
    const spy = vi.mocked(useAnswering);
    expect(spy).toHaveBeenCalledTimes(1);
    const plugged = spy.mock.calls[0]![0] as any;
    expect(plugged.give).toBe(holdAnswer);
    // 8a's plugAnswering wraps lineFor: the plugged one gives this piece's very node for a held item, and null with no entry.
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(0);
    const own = lineFor(ITEM);
    expect(own).not.toBeNull();
    expect(plugged.lineFor(ITEM).line).toBe(own!.line);
    expect(plugged.lineFor(ITEM).confirm).toBe(false);
    expect(plugged.lineFor(OTHER)).toBeNull();
    stateNow = { ...onState(m), receivedAt: '2026-12-02T11:31:00Z' };
    await r.refresh();
    await advance(0);
    expect(spy).toHaveBeenCalledTimes(1);
    // With every off state, it is never called.
    for (const [name, make] of OFF) {
      resetHoldState();
      useHold(null);
      resetCardState();
      unload();
      spy.mockClear();
      stateNow = make();
      const o = await load(loader, () => {}, withHold());
      await advance(0);
      stateNow = { ...make(), receivedAt: '2026-12-02T11:31:00Z' };
      await o.refresh();
      await advance(0);
      expect(spy, name).not.toHaveBeenCalled();
    }
  });

  it('the strip shows the latest held answer with its seconds and Undo, above the answer buttons', async () => {
    holdFakes();
    await plugCard([ITEM]);
    await go('#/run/v2-tap');
    await load(loader, () => {}, withHold());
    await advance(0);
    const next = await tapThrough();
    expect(heldEntriesForTests().map((e) => [e.item, e.state])).toEqual([[ITEM, 'atSite']]);
    expect(location.hash).toBe(next);
    expect(strips()).toHaveLength(1);
    const strip = strips()[0]!;
    expect(app().querySelector('.answer-bar')!.firstElementChild).toBe(strip);
    expect(strip.getAttribute('role')).toBeNull();
    expect(strip.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 60 sUndo');
    expect(buttonIn(strip, 'Undo')).toBeDefined();
    const screen = app().lastElementChild;
    await advance(1_000);
    expect(app().lastElementChild).toBe(screen); // no router draw
    expect(strips()).toEqual([strip]);
    expect(strip.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 59 sUndo');
  });

  it('the strip covers the latest one only', async () => {
    holdFakes();
    await plugCard([ITEM, ITEM]);
    await go('#/run/v2-tap');
    await load(loader, () => {}, withHold());
    await advance(0);
    await tapThrough();
    await advance(5_000);
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    await advance(0);
    expect(strips()).toHaveLength(1);
    const strip = strips()[0]!;
    expect(strip.textContent).toBe('Sending "Green" for "Which colour for the submit button?" in 60 sUndo1 more can still be undone');
    await go('#/run/v2-tap');
    expect(app().querySelector('.run-card')!.getAttribute('data-item')).toBe(ITEM);
    expect(strips()).toEqual([strip]);
    const line = app().querySelector('.answer-rows .held-line')!;
    expect(line.textContent).toBe(w12(55));
    press(line.querySelector('button'));
    await advance(0);
    expect(heldEntriesForTests().map((e) => [e.item, e.state])).toEqual([[ITEM, 'undone'], [OTHER, 'atSite']]);
    expect(strips()).toEqual([strip]);
    expect(strip.textContent).toBe('Sending "Green" for "Which colour for the submit button?" in 60 sUndo');
  });

  it('after Undo the strip says W13, then goes', async () => {
    holdFakes();
    await go('#/');
    await load(loader, () => {}, withHold());
    await advance(0);
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(600);
    press(strips()[0]?.querySelector('button'));
    await advance(0);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['undone']);
    expect(strips()).toHaveLength(1);
    expect(strips()[0]!.textContent).toBe(W13);
    expect(strips()[0]!.getAttribute('role')).toBeNull();
    await advance(STRIP_UNDONE_MS - 1);
    expect(strips().map((s) => s.textContent)).toEqual([W13]);
    await advance(1);
    expect(strips()).toEqual([]);
    await advance(120_000);
    // The one send was made at Confirm and withdrawn by the Undo: nothing is sent after it.
    expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1)]);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['undone']);
  });

  it('it goes when the 60 seconds pass', async () => {
    holdFakes();
    await go('#/');
    await load(loader, () => {}, withHold());
    await advance(0);
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(0);
    expect(strips()).toHaveLength(1);
    await advance(60_000 - 1);
    expect(strips()).toHaveLength(1);
    // Sent at Confirm, held at the site for the minute: one send, and the pill goes on.
    expect(sends()).toHaveLength(1);
    await advance(1);
    expect(strips().map((s) => s.textContent)).toEqual([W14.sent]);
    await advance(STRIP_UNDONE_MS);
    expect(strips()).toEqual([]);
    expect(sends()).toHaveLength(1);
  });

  it("the strip carries only W12's first sentence; the rest stays on the card", async () => {
    holdFakes();
    await plugCard([ITEM]);
    await go('#/item/v2-tap');
    await load(loader, () => {}, withHold());
    await advance(0);
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(0);
    expect(strips()).toEqual([]);
    const line = app().querySelector('.answer-rows .held-line');
    expect(line?.textContent).toBe(w12(60));
    expect(line?.textContent).toContain('If your phone does not send it, this page says so when you come back.');
    expect(line?.textContent).not.toContain('Leaving this page');
  });

  it('with no answer bar the strip is at the top of the page, and still one', async () => {
    holdFakes();
    await go('#/');
    await load(loader, () => {}, withHold());
    await advance(0);
    expect(app().querySelector('.answer-bar')).toBeNull();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(0);
    expect(strips()).toHaveLength(1);
    expect(app().firstElementChild).toBe(strips()[0]);
    const screen = app().lastElementChild;
    window.dispatchEvent(new Event('hashchange'));
    await advance(0);
    expect(app().lastElementChild).not.toBe(screen); // the router drew
    expect(strips()).toHaveLength(1);
    expect(app().firstElementChild).toBe(strips()[0]);
  });
});

describe('the strip\'s place', () => {
  it('hold.css places the strip and gives it its look', () => {
    const css = readFileSync(process.cwd() + '/site/public/app/slots/hold.css', 'utf8');
    const flat = css.replace(/\s+/g, ' ').trim();
    expect(flat).toBe(
      '.hold-strip { margin: 0; } .answer-bar > .hold-strip { margin-bottom: 24px; } .hold-strip > p { display: flex; align-items: center; justify-content: space-between; min-height: 44px; margin: 0; font-size: 15px; color: var(--muted); font-variant-numeric: tabular-nums; } .hold-strip .held-undo { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 8px; border: 0; background: none; color: var(--accent); font: inherit; font-size: 17px; font-weight: 600; line-height: 1.2; text-decoration: none; } @media (max-width: 1023px) { #app > .hold-strip { position: fixed; left: 0; right: 0; bottom: 0; z-index: 12; padding: 8px 20px max(8px, env(safe-area-inset-bottom)); background: var(--card); } .answer-bar > .hold-strip { position: static; } }',
    );
    expect(css).not.toMatch(/@import|url\(/i);
  });
});
