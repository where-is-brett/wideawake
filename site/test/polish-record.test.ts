// @vitest-environment happy-dom
// Polish: one tap records. On a tap card, Confirm past the guard records; no second step is drawn.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD as NET_HOLD, ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, HOLD, answeringState, fakeDeps, rejects, setVisibility } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import { h } from '../public/app/h.js';
import { heldPut, useIdbFactory } from '../public/app/device-key.js';
import {
  STRIP_UNDONE_MS, addCardLines, heldEntriesForTests, holdAnswer, lineFor, needsYou, plugAnswering, resetCardLines, resetHoldState, sendHeld, undo, useHold,
} from '../public/app/answer.js';
import { W11, W35, W36, answeringChanged, confirmTap, inFlightKey, openView, resetCardState, tapOk, useAnswering } from '../public/app/view-confirm.js';
import { renderItem } from '../public/app/view-item.js';
import { renderRun, useNeedsYou } from '../public/app/view-run.js';
import { resetChatState } from '../public/app/view-chat.js';
import { resetSwitchState } from '../public/app/view-switch.js';
import { closeMenu } from '../public/app/menu.js';
import { useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';
import { slot as switchSlot } from '../public/app/slots/switch.js';

// Confirm's own calls to confirmTap are watched: each call's key, and whether the mode-off caption stood under
// the Confirm button in the page at the moment of the call. The last plug given to useAnswering is kept, so a case
// can read the page's own chain of line sources from it. Every other export of view-confirm.js is the real one.
const seen = vi.hoisted(() => ({ taps: [] as { key: string; captionUnder: boolean }[], plugged: null as any }));
vi.mock('../public/app/view-confirm.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../public/app/view-confirm.js')>();
  return {
    ...real,
    confirmTap: (v: any, key: string) => {
      const button = document.querySelector('.answer-bar button.confirm');
      const caption = document.querySelector('.answer-bar .answer-caption');
      const under = button !== null && caption !== null && caption.textContent === 'Face ID check off' && (button.compareDocumentPosition(caption) & 4) !== 0;
      seen.taps.push({ key, captionUnder: under });
      return real.confirmTap(v, key);
    },
    useAnswering: (d: Parameters<typeof real.useAnswering>[0]) => {
      seen.plugged = d;
      return real.useAnswering(d);
    },
  };
});


const T0 = new Date('2026-12-02T22:00:00Z');
const NOW = T0;
const GUARD = 600;
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const NEXT = 'v2-session';
const SESSION = { session: 's-open', mode: 'on' as const, until: '2026-12-02T23:30:00Z' };
/** An `until` far enough off that the last minute is not near. */
const FAR = MODES[0]!;
const OFF = MODES[1]!;

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const text = (n: Element) => n.textContent ?? '';
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  click(b!, () => {});
};
const confirmIn = (root: Element) => root.querySelector('button.confirm') as HTMLButtonElement | null;
const confirm = () => confirmIn(app());
const optionOf = (key: string) => app().querySelector(`.option[data-key="${key}"]`) as HTMLButtonElement;
const buttonIn = (root: Element, label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label);
const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
const texts = () => strips().map((s) => s.textContent);
const states = () => heldEntriesForTests().map((e) => e.state);
/** The longest wait on a condition, by the real clock: only Date and the timeouts are faked. A busy machine takes many rounds. */
const WAIT_MS = 5000;
/**
 * Waits on a condition, for at most WAIT_MS, in rounds of a zero-ms fake-timer step and one real macrotask (the passkey's
 * own crypto settles on real macrotasks), and ends in a labelled expect.
 */
const settle = async (label: string, cond: () => boolean) => {
  for (const end = performance.now() + WAIT_MS; performance.now() < end && !cond(); ) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((res) => setImmediate(res));
  }
  expect(cond(), label).toBe(true);
};
/** Waits on a condition with settle's own bound (A106), and ends in a labelled expect. */
const until = async (label: string, cond: () => boolean) => {
  for (const end = performance.now() + WAIT_MS; performance.now() < end && !cond(); ) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((res) => setImmediate(res));
  }
  expect(cond(), label).toBe(true);
};
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
/**
 * The items with a tap still in flight, read through `inFlightKey` for every item of the example display (every
 * display in this file has the same ids, and a view opens only on an item its display holds).
 */
const flightsNow = () => exampleDisplayV2.items.map((i) => i.id).filter((id) => inFlightKey(id) !== null);
/** The flights left when the last case returned, taken before the cleanup clears the map (A116). */
let flightsLeft: string[] = [];
/**
 * Registers the leak check in a describe (hooks run last-registered first): call it once before the describe's own
 * cleanup, and once after it. The later one takes the flights left before the cleanup; the earlier one, which runs
 * after the cleanup, fails the case on any.
 */
const checkNoFlightLeft = () => {
  // Relies on every display in this file using the example display's ids: a later case with its own ids must extend the list.
  afterEach(() => {
    const left = flightsLeft;
    flightsLeft = [];
    expect(left, 'no tap left in flight when the case returns').toEqual([]);
  });
};
const takeFlightsLeft = () => {
  afterEach(() => {
    flightsLeft = flightsNow();
  });
};

// ---- plain cards: the card's own engine, with no hold ----

describe('one tap, on a card drawn straight into the page', () => {
  beforeEach(() => {
    seen.taps = [];
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    resetCardState();
    document.body.replaceChildren(document.createElement('main'));
    document.body.firstElementChild!.id = 'app';
    location.hash = '#/';
  });
  checkNoFlightLeft();
  afterEach(() => {
    resetCardState();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  takeFlightsLeft();

  /** Plugs a fresh fake, draws the card straight into the page, lets the asks come and passes the guard. */
  async function card(kind: 'item' | 'run', o: Parameters<typeof fakeDeps>[0] = {}, id = ITEM, state: any = answeringState()) {
    const f = await fakeDeps(o);
    useAnswering(f.deps);
    const node = (kind === 'item' ? renderItem(state, id, NOW) : renderRun(state, id, null, NOW)) as HTMLElement;
    app().replaceChildren(node);
    await flush();
    await advance(GUARD);
    return { ...f, node };
  }
  const kinds: ['item' | 'run', string][] = [['item', 'the sheet'], ['run', "a run's card"]];

  for (const [kind, name] of kinds) {
    it(`(f) ${name}: no .w6, no "Record this answer?", no "Yes, record it", before the tap, after it, and while it is sent`, async () => {
      const c = await card(kind, { current: SESSION });
      const gone = () => {
        expect(app().querySelector('.w6')).toBeNull();
        expect(text(app())).not.toContain('Record this answer?');
        expect(buttonIn(app(), 'Yes, record it')).toBeUndefined();
      };
      gone();
      press(confirmIn(c.node));
      gone();
      // Waits on the give, so the last look is after the path has finished.
      await settle('the tap gives', () => c.log.some((x) => x.startsWith('give:')));
      gone();
      // The tap itself went to the engine: signed and given.
      expect(c.log.slice(-2)).toEqual(['sign:h-proposed', 'give:proposed']);
    });

    it(`(h) ${name}: with no session, Confirm asks for the passkey inside the tap, with the same prepare and start calls`, async () => {
      const c = await card(kind, {});
      const prepares = () => c.log.filter((x) => x === 'prepare').length;
      const starts = () => c.log.filter((x) => x.startsWith('start:'));
      expect(prepares()).toBe(1);
      expect(starts()).toEqual([]);
      expect(c.calls).toEqual([]);
      press(confirmIn(c.node));
      expect(c.calls).toEqual([{ method: 'get', sync: true }]);
      expect(starts()).toEqual(['start:p1']);
      expect(prepares()).toBe(1);
      // The same tap goes on past the passkey: the passkey's own crypto settles in a few macrotasks, then sign and give.
      await settle('the tap gives once the passkey settles', () => c.log.some((x) => x.startsWith('give:')));
      expect(c.log.slice(-2)).toEqual(['sign:h2-proposed', 'give:proposed']);
      expect(starts()).toEqual(['start:p1']);
    });
  }

  it('(g) a confirm-kind card: Confirm… opens the confirmation screen as today, and records nothing', async () => {
    const c = await card('item', { current: SESSION }, OTHER);
    expect(text(confirmIn(c.node)!).endsWith('…')).toBe(true);
    press(confirmIn(c.node));
    await advance(0);
    expect(location.hash).toBe('#/confirm/' + OTHER + '/proposed');
    expect(seen.taps).toEqual([]);
    expect(c.log.filter((x) => x.startsWith('sign:') || x.startsWith('give:'))).toEqual([]);
  });

  describe('a live answer ticks nothing (A111)', () => {
    const options = () => [...app().querySelectorAll('.option[data-key]')] as HTMLButtonElement[];
    /** What the card shows as ticked: the keys with aria-pressed "true", with the selected class, and with the ✓. */
    const tickedKeys = () => options().filter((o) => o.getAttribute('aria-pressed') === 'true').map((o) => o.getAttribute('data-key'));
    const noTick = () => {
      expect(tickedKeys(), 'no option has aria-pressed "true"').toEqual([]);
      expect(app().querySelectorAll('.option.selected').length, 'no option has the selected class').toBe(0);
      expect(app().querySelectorAll('.selected-mark').length, 'no ✓').toBe(0);
      for (const o of options()) expect(o.getAttribute('aria-pressed'), 'aria-pressed "false"').toBe('false');
    };
    const locked = () => options().length > 0 && options().every((o) => o.disabled);
    const placeOf = (kind: 'item' | 'run') => ({ key: `${kind}:${ITEM}`, from: `#/${kind}/${ITEM}` });

    for (const [kind, name] of kinds) {
      it(`(A111 live, opened) ${name}: an item in liveAnswers ticks no option, and a press on an option changes nothing`, async () => {
        const state = answeringState({ liveAnswers: [{ item: ITEM, at: '2026-12-02T10:00:00Z' }] });
        await card(kind, { current: SESSION }, ITEM, state);
        const v = openView(state, ITEM, placeOf(kind))!;
        expect(v.live, 'the view is live').not.toBeNull();
        noTick();
        expect(locked(), 'the options are locked').toBe(true);
        const before = v.selected;
        press(optionOf('option-1'));
        await advance(0);
        expect(v.selected, 'the press changed nothing').toBe(before);
        noTick();
        expect(locked(), 'the options are still locked').toBe(true);
      });
    }
  });
});

// ---- the real hold, the router and the card slot ----

describe('one tap, with the real hold', () => {
  let idb: ReturnType<typeof fakeIdb>;
  let net: ReturnType<typeof fakeFetch>;
  let stateNow: any;
  let f: Awaited<ReturnType<typeof fakeDeps>>;
  let r: Awaited<ReturnType<typeof load>>;
  /** Listeners added to window and document, to take off again. */
  const added: [EventTarget, string, any][] = [];
  const unload = () => {
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  };
  const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
  const withHold = () => [{}, cardSlot, {}, holdSlot, {}, {}];
  const signs = () => f.log.filter((x) => x.startsWith('sign:'));
  const go = async (hash: string) => {
    if (location.hash === hash) return;
    const changed = hashChanged();
    location.hash = hash;
    await changed;
    await advance(0);
  };
  const holdApi = (n: number, item = OTHER, m: Mode = FAR) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));
  /** The example display with the run's next card made a tap card too. */
  const tapNext = () => {
    const d = structuredClone(exampleDisplayV2) as any;
    d.items.find((i: any) => i.id === NEXT).fields.find((x: any) => x.name === 'by').text = 'tap';
    return d;
  };

  beforeEach(async () => {
    seen.taps = [];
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
    useMotion(null);
    idb = fakeIdb();
    useIdbFactory(idb.factory);
    net = fakeFetch();
    vi.stubGlobal('fetch', net.fetcher);
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    await go('#/');
  });
  checkNoFlightLeft();
  afterEach(() => {
    closeMenu();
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
  takeFlightsLeft();

  /** The hold, the card plugged, and the page on `#/`; `asks` are the items the cards ask ids for, in order. */
  const start = async (
    o: { m?: Mode; session?: boolean; chat?: boolean; display?: any; asks?: string[]; prepareAnswers?: unknown[]; starts?: unknown[]; tweak?: (f: Awaited<ReturnType<typeof fakeDeps>>) => void } = {},
  ) => {
    const m = o.m ?? FAR;
    stateNow = answeringState({ chat: o.chat ?? false, display: o.display ?? exampleDisplayV2, answering: { ...ANSWERING_ON, mode: m.mode } });
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
    f = await fakeDeps({
      current: o.session === false ? null : { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: o.prepareAnswers ?? (o.asks ?? [ITEM, ITEM, ITEM, ITEM]).map((id, i) => fullPreparedFor(itemById(id), m, 11 + i)),
      starts: o.starts,
      signs: Array.from({ length: 8 }, () => SIG),
    });
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
    if (o.session === false) {
      // The passkey opens the session the hold's own visit key knows, so a record made after it is accepted.
      const realStart = f.deps.visitKey.start;
      f.deps.visitKey.start = (p: unknown, cred: unknown) =>
        realStart(p, cred).then((r: any) => {
          if (r && r.error === undefined) f.setCurrent({ session: ID(900), mode: m.mode, until: m.until });
          return r;
        });
    }
    o.tweak?.(f);
    useAnswering(f.deps);
    r = await load(loader, () => {}, withHold());
    await advance(0);
  };
  /** Waits until the card of `id` is the one drawn (the hashchange of a move arrives on happy-dom's own timer). */
  const drawnItem = () => app().querySelector('[data-item]')?.getAttribute('data-item') ?? null;
  const arrivedAt = async (id: string) => {
    while (drawnItem() !== id) await new Promise((res) => setImmediate(res));
    await advance(0);
    expect(drawnItem()).toBe(id);
  };

  it('(a) one click on Confirm past the guard calls confirmTap once with the selected key, and the answer is held', async () => {
    await start();
    await go('#/item/' + ITEM);
    await advance(GUARD);
    optionOf('option-1').click();
    await advance(GUARD);
    expect(optionOf('option-1').getAttribute('aria-pressed')).toBe('true');
    expect(seen.taps).toEqual([]);
    press(confirm());
    await advance(0);
    expect(seen.taps.map((t) => t.key)).toEqual(['option-1']);
    expect(signs()).toEqual(['sign:h11-option-1']);
    expect(states()).toEqual(['atSite']);
  });

  it('(b) a click within 600 ms of the card’s draw records nothing; the click at 600 ms records', async () => {
    await start();
    await go('#/item/' + ITEM);
    await advance(GUARD - 1);
    press(confirm());
    await advance(0);
    expect(signs()).toEqual([]);
    expect(states()).toEqual([]);
    await advance(1);
    press(confirm());
    await advance(0);
    expect(signs()).toEqual(['sign:h11-proposed']);
    expect(states()).toEqual(['atSite']);
  });

  it('(c) after a record in a run, a click at the same place on the next card within 600 ms records nothing; past it, it records', async () => {
    await start({ display: tapNext(), asks: [ITEM, NEXT] });
    await go('#/run/' + ITEM);
    await advance(GUARD);
    press(confirm());
    await advance(0);
    expect(states()).toEqual(['atSite']);
    await arrivedAt(NEXT);
    expect(strips()).toHaveLength(1);
    expect(confirm()).toBeTruthy();
    await advance(100);
    press(confirm());
    await advance(0);
    expect(signs()).toEqual(['sign:h11-proposed']);
    expect(states()).toEqual(['atSite']);
    await advance(GUARD - 100 - 1);
    press(confirm());
    await advance(0);
    expect(signs()).toEqual(['sign:h11-proposed']);
    await advance(1);
    press(confirm());
    await advance(0);
    expect(signs()).toEqual(['sign:h11-proposed', 'sign:h12-proposed']);
    expect(states()).toEqual(['atSite', 'atSite']);
  });

  it('(d) a strip placed restarts the guard: a click 100 ms later records nothing; past 600 ms it records', async () => {
    await start();
    await go('#/item/' + ITEM);
    await advance(GUARD);
    expect(tapOk()).toBe(true);
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(100);
    expect(texts()).toHaveLength(1);
    press(confirm());
    await advance(0);
    expect(signs()).toEqual([]);
    expect(states()).toEqual(['atSite']);
    await advance(GUARD - 100);
    press(confirm());
    await advance(0);
    expect(signs()).toEqual(['sign:h11-proposed']);
    expect(states()).toEqual(['atSite', 'atSite']);
  });

  it('(d) a strip removed restarts the guard: a click 100 ms later records nothing; past 600 ms it records', async () => {
    await start();
    await go('#/item/' + ITEM);
    await advance(GUARD);
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(60_000);
    expect(strips()).toHaveLength(1);
    await advance(STRIP_UNDONE_MS);
    expect(strips()).toEqual([]);
    await advance(100);
    press(confirm());
    await advance(0);
    expect(signs()).toEqual([]);
    await advance(GUARD - 100);
    press(confirm());
    await advance(0);
    expect(signs()).toEqual(['sign:h11-proposed']);
  });

  it('(d) the per-second restrip does not restart it: past the guard, a click 100 ms after a seconds tick records', async () => {
    await start();
    await go('#/item/' + ITEM);
    await advance(GUARD);
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(GUARD);
    await advance(1_000 - GUARD);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 59 sUndo']);
    await advance(100);
    expect(tapOk()).toBe(true);
    press(confirm());
    await advance(0);
    expect(signs()).toEqual(['sign:h11-proposed']);
    expect(states()).toEqual(['atSite', 'atSite']);
  });

  it('(e) a mode switch that changes only the caption restarts the guard', async () => {
    await start({ session: false });
    await go('#/item/' + ITEM);
    await advance(GUARD);
    expect(tapOk()).toBe(true);
    expect(text(app())).not.toContain('Face ID check off');
    stateNow = answeringState({ display: exampleDisplayV2, answering: { ...ANSWERING_ON, mode: 'off' }, receivedAt: '2026-12-02T11:45:00Z' });
    await r.refresh();
    await advance(0);
    expect(text(app())).toContain('Face ID check off');
    expect(tapOk()).toBe(false);
    press(confirm());
    await advance(GUARD - 1);
    expect(f.calls).toEqual([]);
    expect(tapOk()).toBe(false);
    await advance(1);
    expect(tapOk()).toBe(true);
  });

  it('with the mode off, the caption “Face ID check off” stands under Confirm at the moment of the recording tap', async () => {
    await start({ m: OFF });
    await go('#/item/' + ITEM);
    await advance(GUARD);
    const caption = app().querySelector('.answer-caption');
    expect(caption!.textContent).toBe('Face ID check off');
    press(confirm());
    await advance(0);
    expect(seen.taps).toEqual([{ key: 'proposed', captionUnder: true }]);
    expect(signs()).toEqual(['sign:h11-proposed']);
    expect(states()).toEqual(['atSite']);
  });

  it('(e2) a double click on Confirm in an item sheet records once and undoes nothing', async () => {
    await start();
    await go('#/item/' + ITEM);
    await advance(GUARD);
    press(confirm());
    press(confirm());
    await advance(0);
    expect(signs()).toEqual(['sign:h11-proposed']);
    expect(states()).toEqual(['atSite']);
    const line = app().querySelector('.held-line');
    expect(line).toBeTruthy();
    await advance(599);
    press(buttonIn(line!, 'Undo'));
    await advance(0);
    expect(signs()).toEqual(['sign:h11-proposed']);
    expect(states()).toEqual(['atSite']);
    expect(heldEntriesForTests()).toHaveLength(1);
  });

  it('(A74b) after More closes and its guard ends, an unchanged redraw of the bar does not restart the guard, and a Confirm tap records', async () => {
    await start({ chat: true });
    await go('#/item/' + ITEM);
    await advance(GUARD);
    const more = () => app().querySelector('button.menu-more') as HTMLButtonElement;
    more().dispatchEvent(new Event('click', { bubbles: true }));
    await flush();
    await advance(GUARD);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(document.querySelectorAll('.menu')).toHaveLength(0);
    expect(tapOk()).toBe(false);
    await advance(GUARD);
    expect(tapOk()).toBe(true);
    answeringChanged();
    await flush();
    expect(tapOk()).toBe(true);
    expect(signs()).toEqual([]);
    press(confirm());
    await advance(0);
    expect(signs()).toEqual(['sign:h11-proposed']);
    expect(states()).toEqual(['atSite']);
  });

  describe('with no session (A106)', () => {
    /** The status row under Confirm. */
    const bar = () => text(app().querySelector('.answer-row.row-b')!);
    const live = () => confirm() !== null && !confirm()!.disabled;
    const startsOf = () => f.log.filter((x) => x.startsWith('start:'));

    for (const kind of ['item', 'run'] as const) {
      it(`(h) ${kind === 'item' ? 'the sheet' : "a run's card"}: one Confirm tap asks for the passkey inside the tap, then records once, with the Undo shown`, async () => {
        await start({ session: false });
        await go(`#/${kind}/${ITEM}`);
        await advance(GUARD);
        press(confirm());
        // Inside the tap: one passkey request, one start.
        expect(f.calls).toEqual([{ method: 'get', sync: true }]);
        expect(startsOf()).toEqual(['start:p1']);
        // Waits until the tap's path has ended, its one entry held (an entry still being written is not the end): the
        // passkey, the fresh ids, the sign and the give all happen after the tap returns.
        await settle('the answer is held', () => states().length === 1 && states()[0] === 'atSite');
        expect(states()).toEqual(['atSite']);
        expect(signs()).toEqual(['sign:h12-proposed']);
        if (kind === 'item') {
          const line = app().querySelector('.held-line');
          expect(line, 'the held line').toBeTruthy();
          expect(buttonIn(line!, 'Undo')).toBeTruthy();
        } else {
          await arrivedAt(NEXT);
          await settle('the strip is placed', () => strips().length === 1);
          expect(buttonIn(strips()[0]!, 'Undo')).toBeTruthy();
        }
        // No second prompt, no second start, no second record.
        expect(f.calls).toEqual([{ method: 'get', sync: true }]);
        expect(startsOf()).toEqual(['start:p1']);
        expect(signs()).toEqual(['sign:h12-proposed']);
        expect(states()).toEqual(['atSite']);
      });
    }

    it('the passkey dismissed: nothing signed or held, no line, and Confirm live again', async () => {
      await start({
        session: false,
        tweak: (x) => {
          const real = x.deps.credentials.get;
          x.deps.credentials.get = (o: any) => {
            void real(o);
            return Promise.reject(new Error('dismissed'));
          };
        },
      });
      await go('#/item/' + ITEM);
      await advance(GUARD);
      press(confirm());
      expect(confirm()!.disabled).toBe(true);
      // Waits on Confirm being live again, which is when the tap's path has ended.
      await settle('Confirm is live again', live);
      expect(f.calls).toEqual([{ method: 'get', sync: true }]);
      expect(startsOf()).toEqual(['start:p1']);
      expect(signs()).toEqual([]);
      expect(states()).toEqual([]);
      expect(bar()).toBe('');
    });

    it('start gives an error: W36 is drawn, and nothing is signed or held', async () => {
      await start({ session: false, starts: [{ error: 'used' }] });
      await go('#/item/' + ITEM);
      await advance(GUARD);
      press(confirm());
      // Waits on W36 being drawn.
      await settle('W36 is drawn', () => text(app()).includes(W36));
      expect(startsOf()).toEqual(['start:p1']);
      expect(signs()).toEqual([]);
      expect(states()).toEqual([]);
    });

    it('the ids ask says live: the path ends with nothing signed or held, the live-answer line drawn, and no refusal line', async () => {
      await start({ session: false, prepareAnswers: [fullPreparedFor(itemById(ITEM), FAR, 11), { error: 'live' }] });
      await go('#/item/' + ITEM);
      await advance(GUARD);
      press(confirm());
      // Waits on the second ids ask having been made and the tap's busy state having ended.
      await settle('the live answer has been drawn', () => f.log.filter((x) => x === 'prepareAnswer').length === 2 && confirm() === null);
      // The card draws the live-answer line (the answer is held on the dashboard already), with no Confirm.
      expect(bar()).toContain('This dashboard holds your answer to this item.');
      expect(confirm()).toBeNull();
      expect(startsOf()).toEqual(['start:p1']);
      expect(signs()).toEqual([]);
      expect(states()).toEqual([]);
      expect(text(app())).not.toContain(W35);
      expect(text(app())).not.toContain(W36);
    });

    it('the ids ask fails: W35 is drawn, and nothing is signed or held', async () => {
      await start({ session: false, prepareAnswers: [fullPreparedFor(itemById(ITEM), FAR, 11), rejects()] });
      await go('#/item/' + ITEM);
      await advance(GUARD);
      press(confirm());
      // Waits on W35 being drawn.
      await settle('W35 is drawn', () => text(app()).includes(W35));
      expect(startsOf()).toEqual(['start:p1']);
      expect(signs()).toEqual([]);
      expect(states()).toEqual([]);
    });

    it('two taps while the passkey sheet is up: one record, one passkey request', async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((res) => {
        release = res;
      });
      await start({
        session: false,
        tweak: (x) => {
          const real = x.deps.credentials.get;
          x.deps.credentials.get = (o: any) => {
            const p = real(o);
            return gate.then(() => p);
          };
        },
      });
      await go('#/item/' + ITEM);
      await advance(GUARD);
      press(confirm());
      expect(f.calls).toEqual([{ method: 'get', sync: true }]);
      await advance(GUARD);
      // The passkey is still up: nothing is signed, and the second tap meets a card whose tap is in flight.
      expect(signs()).toEqual([]);
      // What he sees when he taps again: Confirm is drawn, and disabled (soft, so a failure here does not hide the counts below).
      expect.soft(confirm(), 'Confirm is drawn').not.toBeNull();
      expect.soft(confirm()?.disabled, 'Confirm is disabled').toBe(true);
      // happy-dom blocks a disabled button's click only for a MouseEvent; `press` sends a plain Event (see fake-authenticator.ts),
      // so this second press does reach the button's listener. The listener's own confirmFace check, then the tap's own
      // (the busy flag, then the spent held result), are what hold it.
      press(confirm());
      await advance(0);
      release();
      // Waits on the held entry.
      await settle('the answer is held', () => states().length === 1);
      await advance(GUARD);
      expect(states()).toEqual(['atSite']);
      expect(signs()).toEqual(['sign:h12-proposed']);
      expect(f.calls).toEqual([{ method: 'get', sync: true }]);
      expect(startsOf()).toEqual(['start:p1']);
    });

    it('a second tap after the passkey, before the give: one record, one sign, one passkey request', async () => {
      let release: () => void = () => {};
      const gate = new Promise<void>((res) => {
        release = res;
      });
      let reached = false;
      await start({
        session: false,
        tweak: (x) => {
          const real = x.deps.visitKey.sign;
          x.deps.visitKey.sign = (hash: string) => {
            reached = true;
            const p = real(hash);
            return gate.then(() => p);
          };
        },
      });
      await go('#/item/' + ITEM);
      await advance(GUARD);
      press(confirm());
      // Waits on the sign being reached: the passkey, the start and the fresh ids are done, and the give is not.
      await settle('the sign is reached', () => reached);
      await advance(GUARD);
      expect(startsOf()).toEqual(['start:p1']);
      expect(states()).toEqual([]);
      // Confirm is drawn, and disabled: the tap is still in flight (soft, so a failure here does not hide the counts below).
      expect.soft(confirm(), 'Confirm is drawn').not.toBeNull();
      expect.soft(confirm()?.disabled, 'Confirm is disabled').toBe(true);
      // The press reaches the listener (a plain Event is not blocked on a disabled button); the busy flag holds it there.
      press(confirm());
      await advance(0);
      release();
      // Waits on the held entry.
      await settle('the answer is held', () => states().length === 1);
      await advance(GUARD);
      expect(states()).toEqual(['atSite']);
      expect(signs()).toEqual(['sign:h12-proposed']);
      expect(f.calls).toEqual([{ method: 'get', sync: true }]);
      expect(startsOf()).toEqual(['start:p1']);
    });
  });

  describe('one tap in flight per item (A109, A110)', () => {
    const live = () => confirm() !== null && !confirm()!.disabled;
    const asks = () => f.log.filter((x) => x === 'prepareAnswer').length;
    const ticked = () => app().querySelector('.option[aria-pressed="true"]')?.getAttribute('data-key') ?? null;
    const posts = () => net.calls.filter((c) => c.url === '/api/answers');
    const hrefOf = (sel: string) => app().querySelector(sel)!.getAttribute('href')!;
    const full = (id: string, n: number) => fullPreparedFor(itemById(id), FAR, n);
    /** The view open for ITEM now, read through openView with the card's own place, which keeps the open view as it is. */
    const viewOf = (kind: 'item' | 'run') => openView(stateNow, ITEM, { key: `${kind}:${ITEM}`, from: `#/${kind}/${ITEM}` })!;
    /** The passkey sheet dismissed: the credential request rejects. */
    const dismiss = (x: Awaited<ReturnType<typeof fakeDeps>>) => {
      const real = x.deps.credentials.get;
      x.deps.credentials.get = (o: any) => {
        void real(o);
        return Promise.reject(new Error('dismissed'));
      };
    };

    /**
     * v1: with no session, option-1 ticked and confirmed; the passkey succeeds, and its fresh ids ask is held until the
     * test settles it. Waits until that ask is reached. Returns v1.
     */
    const firstTap = async (kind: 'item' | 'run', o: Parameters<typeof start>[0] = {}) => {
      await start({ session: false, prepareAnswers: [full(ITEM, 11), HOLD, full(ITEM, 13), full(ITEM, 14)], ...o });
      await go(`#/${kind}/${ITEM}`);
      await advance(GUARD);
      press(optionOf('option-1'));
      await advance(GUARD);
      expect(ticked()).toBe('option-1');
      const v1 = viewOf(kind);
      press(confirm());
      expect(f.calls).toEqual([{ method: 'get', sync: true }]);
      await settle("v1's fresh ids ask is reached", () => asks() === 2);
      return v1;
    };

    /** He leaves and comes back: Next then Back on a run card, Close then open again on the sheet. Waits until v2 is drawn with its ids, and passes its guard. */
    const leaveAndReturn = async (kind: 'item' | 'run') => {
      if (kind === 'run') {
        await go(hrefOf('a.run-next'));
        await go(hrefOf('a.run-back'));
      } else {
        await go(hrefOf('a.close'));
        await go(`#/item/${ITEM}`);
      }
      await settle('v2 is drawn with its ids', () => asks() === 3 && drawnItem() === ITEM && confirm() !== null);
      await advance(GUARD);
    };

    for (const kind of ['item', 'run'] as const) {
      const name = kind === 'item' ? 'the sheet' : "a run's card";

      it(`(I1) ${name}: a card reopened while its tap is in flight holds Confirm and the options, shows v1's key, and one record lands`, async () => {
        const v1 = await firstTap(kind);
        await leaveAndReturn(kind);
        const v2 = viewOf(kind);
        expect(v2, 'v2 is a fresh view').not.toBe(v1);
        expect(confirm(), "v2's Confirm is drawn").not.toBeNull();
        expect(confirm()!.disabled, "v2's Confirm is disabled").toBe(true);
        expect(ticked(), "v2's tick is v1's key").toBe('option-1');
        // A press on v2's Confirm (a plain Event reaches a disabled button's listener): no tap path starts.
        const taps = seen.taps.length;
        press(confirm());
        await advance(0);
        expect(seen.taps.length, 'no tap from the press').toBe(taps);
        // The handler's path called straight: it refuses at entry. Waits until it has ended.
        let direct: string | undefined;
        void confirmTap(v2, 'option-1').then((r) => {
          direct = r;
        });
        await settle('the direct call has ended', () => direct !== undefined);
        expect(direct, 'the direct call').toBe('ignored');
        // A press on another option does nothing: the tick stays.
        press(optionOf('proposed'));
        await advance(0);
        expect(ticked(), 'the tick after a press on another option').toBe('option-1');
        expect(signs()).toEqual([]);
        expect(states()).toEqual([]);
        // Released: v1's path goes on to its sign and give. Waits on one held entry and v1's path ended.
        f.settle('prepareAnswer', full(ITEM, 12));
        await settle('one entry is held', () => states().includes('atSite') && v1.busy === false);
        expect(states()).toEqual(['atSite']);
        expect(heldEntriesForTests().map((e) => e.id)).toEqual([ID(12)]);
        // Sent at the Confirm: exactly one send, and the signed body it carried is this answer's.
        expect(posts().map((p) => p.body?.answer?.id)).toEqual([ID(12)]);
        expect(signs()).toEqual(['sign:h12-option-1']);
        expect(f.calls).toEqual([{ method: 'get', sync: true }]);
        // The reopened card shows the held answer as a card reopened on it does: the held line with Undo.
        await settle('the held line is drawn', () => app().querySelector('.held-line') !== null);
        expect(buttonIn(app().querySelector('.held-line')!, 'Undo'), 'Undo in the held line').toBeTruthy();
      });

      it(`(I1, refused) ${name}: v1 refused, v2's Confirm comes back live with its guard restarted, the options unlock and the tick stays`, async () => {
        const v1 = await firstTap(kind);
        await leaveAndReturn(kind);
        expect(confirm()!.disabled, "v2's Confirm is disabled").toBe(true);
        expect(ticked(), "v2's tick is v1's key").toBe('option-1');
        f.settle('prepareAnswer', { error: 'bad' });
        await settle("v1's path has ended", () => v1.busy === false);
        await settle("v2's Confirm is live", live);
        expect(optionOf('proposed').disabled, 'proposed unlocked').toBe(false);
        expect(optionOf('option-1').disabled, 'option-1 unlocked').toBe(false);
        expect(ticked(), 'the tick stays').toBe('option-1');
        // Inside 600 ms of Confirm turning live, a tap starts no path.
        await advance(GUARD - 1);
        const taps = seen.taps.length;
        press(confirm());
        await advance(0);
        expect(seen.taps.length, 'no tap inside the fresh guard').toBe(taps);
        expect(signs()).toEqual([]);
        expect(states()).toEqual([]);
        // A press on another option moves the tick.
        await advance(1);
        press(optionOf('proposed'));
        await advance(0);
        expect(ticked(), 'the tick moves').toBe('proposed');
        // Past a fresh guard, Confirm records once, with that key.
        await advance(GUARD);
        press(confirm());
        await settle('the answer is held', () => states().length === 1 && states()[0] === 'atSite');
        expect(seen.taps.slice(taps).map((t) => t.key)).toEqual(['proposed']);
        expect(signs()).toEqual(['sign:h13-proposed']);
      });

      it(`(I1, hidden) ${name}: the page hidden while v1 is in flight with v2 open: nothing is sent while hidden, and exactly one answer is sent once it is due`, async () => {
        const v1 = await firstTap(kind);
        await leaveAndReturn(kind);
        const v2 = viewOf(kind);
        press(confirm());
        // Waits until the press's path, if it started one, has ended: a tap that gets past its checks sets busy at once.
        await settle("the press's path has ended", () => v2.busy === false);
        setVisibility('hidden');
        await advance(0);
        f.settle('prepareAnswer', full(ITEM, 12));
        await settle("v1's path has ended", () => v1.busy === false && heldEntriesForTests().some((e) => e.id === ID(12)));
        // v1's answer came while the page was hidden, so it is only held; hiding sends nothing, however often.
        setVisibility('visible');
        setVisibility('hidden');
        await advance(0);
        expect(posts(), 'nothing is sent on a hide').toEqual([]);
        // Shown again, and due: it is sent, once.
        setVisibility('visible');
        await advance(60_000);
        await settle("v1's answer is sent", () => posts().some((p) => p.body?.answer?.id === ID(12)));
        expect(posts().map((p) => p.body?.answer?.id)).toEqual([ID(12)]);
      });

      it(`(M2) ${name}: the passkey dismissed, the guard runs again from the tap's flight ending`, async () => {
        await start({ session: false, tweak: dismiss });
        await go(`#/${kind}/${ITEM}`);
        await advance(GUARD);
        press(confirm());
        // Waits on Confirm being live again, which is when the tap's path has ended.
        await settle('Confirm is live again', live);
        await advance(GUARD - 1);
        const taps = seen.taps.length;
        press(confirm());
        await advance(0);
        expect(seen.taps.length, 'no tap inside the guard').toBe(taps);
        expect(f.calls, 'no second credential request').toEqual([{ method: 'get', sync: true }]);
        await advance(1);
        press(confirm());
        expect(f.calls, 'a second credential request').toEqual([
          { method: 'get', sync: true },
          { method: 'get', sync: true },
        ]);
        await settle('Confirm is live again', live);
      });

      it(`(M3) ${name}: sign throws with no current session: W11 is drawn, and nothing is held`, async () => {
        await start({
          tweak: (x) => {
            x.deps.visitKey.sign = (hash: string) => {
              x.log.push('sign:' + hash);
              x.setCurrent(null);
              return Promise.reject(new Error('ended'));
            };
          },
        });
        await go(`#/${kind}/${ITEM}`);
        await advance(GUARD);
        press(confirm());
        await settle('W11 is drawn', () => text(app()).includes(W11));
        expect(signs()).toEqual(['sign:h11-proposed']);
        expect(states()).toEqual([]);
        expect(text(app())).not.toContain(W35);
      });
    }

    it("(I1, another item) a run's card: with v1 in flight on one item, Confirm on the next card records", async () => {
      await firstTap('run', { display: tapNext(), prepareAnswers: [full(ITEM, 11), HOLD, full(NEXT, 13), full(NEXT, 14)] });
      await go(hrefOf('a.run-next'));
      await settle('the next card is drawn with its ids', () => asks() === 3 && drawnItem() === NEXT && live());
      await advance(GUARD);
      press(confirm());
      await settle("the next card's answer is held", () => states().length === 1 && states()[0] === 'atSite');
      expect(signs()).toEqual(['sign:h13-proposed']);
      expect(heldEntriesForTests().map((e) => e.item)).toEqual([NEXT]);
      // v1's held ask released, refused, so its tap ends inside this case (A117).
      f.settle('prepareAnswer', { error: 'bad' });
      await until("v1's flight has settled", () => inFlightKey(ITEM) === null);
    });

    for (const kind of ['item', 'run'] as const) {
      const name = kind === 'item' ? 'the sheet' : "a run's card";

      it(`(A112 refused flight) ${name}: v1's flight refused while v2 of the same item is open: v2 shows v1's line`, async () => {
        const v1 = await firstTap(kind);
        await leaveAndReturn(kind);
        expect(text(app()), 'no W35 before the refusal').not.toContain(W35);
        f.settle('prepareAnswer', { error: 'bad' });
        await until("v1's path has ended", () => v1.busy === false);
        await advance(0);
        expect(v1.line, "v1's own line").toBe(W35);
        expect(text(app()), "v2 shows v1's line").toContain(W35);
      });

      it(`(A112 stale tail) ${name}: the passkey dismissed after he moved to another item's card: no prepare is asked for that card`, async () => {
        let release: () => void = () => {};
        const gate = new Promise<void>((res) => {
          release = res;
        });
        let prepares = 0;
        const other = kind === 'run' ? NEXT : OTHER;
        await start({
          session: false,
          display: kind === 'run' ? tapNext() : undefined,
          prepareAnswers: [full(ITEM, 11), full(other, 12), full(other, 13), full(other, 14)],
          tweak: (x) => {
            const realGet = x.deps.credentials.get;
            x.deps.credentials.get = (o: any) => {
              void realGet(o);
              return gate.then(() => Promise.reject(new Error('dismissed')));
            };
            const realPrepare = x.deps.visitKey.prepare;
            // The other card's own prepare, at its open, is refused: the refusal mark is that card's.
            x.deps.visitKey.prepare = (post: unknown) => {
              prepares++;
              return prepares === 2 ? Promise.resolve({ error: 'refused' }) : realPrepare(post);
            };
          },
        });
        await go(`#/${kind}/${ITEM}`);
        await advance(GUARD);
        const v1 = viewOf(kind);
        press(confirm());
        expect(f.calls).toEqual([{ method: 'get', sync: true }]);
        expect(prepares).toBe(1);
        // He moves to another item's card while the passkey sheet is up.
        if (kind === 'run') await go(hrefOf('a.run-next'));
        else await go(`#/item/${OTHER}`);
        await until("the other card's prepare is refused", () => drawnItem() === other && prepares === 2 && text(app()).includes(W36));
        release();
        await until("v1's path has ended", () => v1.busy === false);
        await advance(0);
        expect(prepares, 'no prepare asked by the stale tap').toBe(2);
      });

      for (const [after, from] of [
        [300, 'the settle'],
        [900, 'the prepare'],
      ] as const) {
        for (const check of ['on', 'off'] as const) {
          it(`(A114 prepare at +${after} ms) ${name}, the check ${check}: the guard runs from ${from}; a tap at its 599 ms does nothing, at 600 ms it goes on`, async () => {
            let slow: () => void = () => {};
            let n = 0;
            await start({
              session: false,
              m: check === 'on' ? FAR : OFF,
              // The first start is refused (W36): the flight settles and its tail asks for a prepare, which is slow.
              starts: [{ error: 'used' }],
              tweak: (x) => {
                if (check === 'off') {
                  // The Face ID check off: no prompt. The start goes on without asking the authenticator.
                  const startOf = x.deps.visitKey.start;
                  const quiet = { get: () => Promise.resolve({}) };
                  x.deps.visitKey.start = (p: unknown) => startOf(p, quiet);
                }
                const real = x.deps.visitKey.prepare;
                x.deps.visitKey.prepare = (post: unknown) => {
                  n++;
                  if (n !== 2) return real(post);
                  return new Promise((res) => {
                    slow = () => res(real(post));
                  });
                };
              },
            });
            await go(`#/${kind}/${ITEM}`);
            await advance(GUARD);
            const v = viewOf(kind);
            press(confirm());
            await settle('the flight has settled and its prepare is asked', () => n === 2 && v.busy === false && text(app()).includes(W36));
            const settledAt = Date.now();
            const requests = f.calls.length;
            expect(requests, 'credential requests so far').toBe(check === 'on' ? 1 : 0);
            expect(confirm()!.disabled, 'Confirm waits on the prepare').toBe(true);
            await advance(after);
            slow();
            await settle('Confirm is live', live);
            const from0 = after < GUARD ? settledAt : settledAt + after;
            await advance(from0 + GUARD - 1 - Date.now());
            const taps = seen.taps.length;
            press(confirm());
            await advance(0);
            expect(seen.taps.length, 'no tap at 599 ms').toBe(taps);
            expect(f.calls.length, 'no credential request at 599 ms').toBe(requests);
            expect(states(), 'nothing recorded at 599 ms').toEqual([]);
            await advance(1);
            press(confirm());
            expect(seen.taps.length, 'the tap at 600 ms goes on').toBe(taps + 1);
            if (check === 'on') expect(f.calls.length, 'exactly one credential request').toBe(requests + 1);
            else expect(f.calls.length, 'no prompt with the check off').toBe(0);
            // The path ends inside this case, so nothing of it reaches the next.
            await settle('the answer is held', () => states().length === 1);
            expect(states(), 'recorded once').toEqual(['atSite']);
            expect(signs()).toHaveLength(1);
            expect(f.calls.length, 'still one request for the tap').toBe(check === 'on' ? requests + 1 : 0);
          });
        }
      }
    }

    it("(A112 strip Undo) a run's card: with its item in flight from an earlier view, a strip Undo of another item stays in place", async () => {
      const v1 = await firstTap('run');
      await leaveAndReturn('run');
      expect(v1.busy, 'v1 is in flight').toBe(true);
      expect(viewOf('run').busy, 'the drawn card is not the busy one').toBe(false);
      expect(await holdApi(1, OTHER)).toEqual({ ok: true });
      await advance(GUARD);
      const at = location.hash;
      expect(at).toBe('#/run/' + ITEM);
      press(buttonIn(strips()[0]!, 'Undo'));
      await advance(0);
      expect(states(), "the other item's answer is undone").toEqual(['undone']);
      expect(location.hash, 'he stays on the card').toBe(at);
      // v1's held ask released, refused, so its tap ends inside this case (A117).
      f.settle('prepareAnswer', { error: 'bad' });
      await until("v1's flight has settled", () => inFlightKey(ITEM) === null);
    });
  });

  describe('the tick shows the answer he gave while it is held (A110)', () => {
    const options = () => [...app().querySelectorAll('.option[data-key]')] as HTMLButtonElement[];
    const tickedKeys = () => options().filter((o) => o.getAttribute('aria-pressed') === 'true').map((o) => o.getAttribute('data-key'));
    const locked = () => options().length > 0 && options().every((o) => o.disabled);
    const free = () => options().length > 0 && options().every((o) => !o.disabled);
    const live = () => confirm() !== null && !confirm()!.disabled;
    const heldLine = () => app().querySelector('.held-line');
    const hrefOf = (sel: string) => app().querySelector(sel)!.getAttribute('href')!;
    const asks = [ITEM, ITEM, ITEM, ITEM, ITEM, ITEM];

    /** Opens ITEM as a sheet or a run's card, picks option-1 and confirms it past the guard; waits until it is held. */
    const giveOption1 = async (kind: 'item' | 'run') => {
      await start({ asks });
      await go(`#/${kind}/${ITEM}`);
      await advance(GUARD);
      press(optionOf('option-1'));
      await advance(GUARD);
      expect(tickedKeys()).toEqual(['option-1']);
      press(confirm());
      await settle('option-1 is held', () => states().length === 1 && states()[0] === 'atSite');
      expect(seen.taps.map((t) => t.key)).toEqual(['option-1']);
    };

    /** Close then open again on the sheet; on a run's card, which moved on after the give, Back. Waits until ITEM is drawn with its held line, and passes the guard. */
    const reopen = async (kind: 'item' | 'run') => {
      if (kind === 'item') {
        await go(hrefOf('a.close'));
        await go(`#/item/${ITEM}`);
      } else {
        await arrivedAt(NEXT);
        await go(hrefOf('a.run-back'));
      }
      await settle('ITEM is drawn again with its held line', () => drawnItem() === ITEM && heldLine() !== null);
      await advance(GUARD);
    };

    /** Undo on the held line, past its guard; waits until the entry is undone and Confirm is live again. */
    const undoIt = async () => {
      press(buttonIn(heldLine()!, 'Undo'));
      await settle('the answer is undone and Confirm is live', () => states().length === 1 && states()[0] === 'undone' && live());
    };

    it('(A110 held, same view) the sheet: after a give of option-1, the same view ticks option-1, and a press on another option does nothing', async () => {
      await giveOption1('item');
      await settle('the held line is drawn', () => heldLine() !== null);
      expect(tickedKeys(), 'the tick on the same view').toEqual(['option-1']);
      await advance(GUARD);
      press(optionOf('proposed'));
      await advance(0);
      expect(tickedKeys(), 'the tick after a press on another option').toEqual(['option-1']);
      expect(locked(), 'the options are locked').toBe(true);
    });

    for (const kind of ['item', 'run'] as const) {
      const name = kind === 'item' ? 'the sheet' : "a run's card";

      it(`(A110 held, reopened) ${name}: the card reopened on a held option-1 ticks it, and a press on another option does nothing`, async () => {
        await giveOption1(kind);
        await reopen(kind);
        expect(tickedKeys(), 'the tick on the reopened card').toEqual(['option-1']);
        expect(locked(), 'the options are locked').toBe(true);
        press(optionOf('proposed'));
        await advance(0);
        expect(tickedKeys(), 'the tick after a press on another option').toEqual(['option-1']);
        expect(locked(), 'the options are still locked').toBe(true);
      });

      it(`(A110 Undo) ${name}: after an Undo the options respond, option-1 stays ticked, and Confirm records option-1`, async () => {
        await giveOption1(kind);
        await reopen(kind);
        await undoIt();
        expect(free(), 'the options respond').toBe(true);
        expect(tickedKeys(), 'the tick after the Undo').toEqual(['option-1']);
        await advance(GUARD);
        const taps = seen.taps.length;
        press(confirm());
        await settle('a new answer is held', () => states().includes('atSite'));
        expect(seen.taps.slice(taps).map((t) => t.key)).toEqual(['option-1']);
        expect(signs().at(-1)).toMatch(/-option-1$/);
      });

      it(`(A110 Undo, a new pick) ${name}: after an Undo a press on another option moves the tick, and Confirm records that one`, async () => {
        await giveOption1(kind);
        await reopen(kind);
        await undoIt();
        expect(tickedKeys(), 'the tick after the Undo').toEqual(['option-1']);
        await advance(GUARD);
        press(optionOf('proposed'));
        await advance(0);
        expect(tickedKeys(), 'the tick moves').toEqual(['proposed']);
        await advance(GUARD);
        expect(tickedKeys(), 'the tick stays where he put it').toEqual(['proposed']);
        const taps = seen.taps.length;
        press(confirm());
        await settle('a new answer is held', () => states().includes('atSite'));
        expect(seen.taps.slice(taps).map((t) => t.key)).toEqual(['proposed']);
        expect(signs().at(-1)).toMatch(/-proposed$/);
      });

      it(`(A110 not held) ${name}: an item neither held nor live opens on the default, with the options free, while another item is held`, async () => {
        await start({ asks });
        await go(`#/${kind}/${ITEM}`);
        expect(await holdApi(1)).toEqual({ ok: true });
        await advance(0);
        expect(states()).toEqual(['atSite']);
        await advance(GUARD);
        expect(tickedKeys(), 'the default').toEqual(['proposed']);
        expect(free(), 'the options respond').toBe(true);
        press(optionOf('option-1'));
        await advance(0);
        expect(tickedKeys(), 'the tick moves').toEqual(['option-1']);
      });
    }
  });

  describe("the tick through the page's own chain of line sources (A112)", () => {
    const options = () => [...app().querySelectorAll('.option[data-key]')] as HTMLButtonElement[];
    /** The one key the card ticks, or null for none. The selected class, the ✓ and aria-pressed must all agree. */
    const tick = () => {
      const pressed = options().filter((o) => o.getAttribute('aria-pressed') === 'true').map((o) => o.getAttribute('data-key'));
      const classed = options().filter((o) => o.classList.contains('selected')).map((o) => o.getAttribute('data-key'));
      const marked = options().filter((o) => o.querySelector('.selected-mark') !== null).map((o) => o.getAttribute('data-key'));
      expect(classed, 'the selected class is on the pressed option only').toEqual(pressed);
      expect(marked, 'the ✓ is on the pressed option only').toEqual(pressed);
      for (const o of options()) if (!pressed.includes(o.getAttribute('data-key'))) expect(o.getAttribute('aria-pressed'), 'aria-pressed "false"').toBe('false');
      expect(pressed.length, 'at most one option ticked').toBeLessThanOrEqual(1);
      return pressed[0] ?? null;
    };
    const asks = () => f.log.filter((x) => x === 'prepareAnswer').length;
    const hrefOf = (sel: string) => app().querySelector(sel)!.getAttribute('href')!;
    const W30_START = 'This dashboard holds your answer to this item';
    /** A row of the kept state's `yourAnswers` for ITEM: its choice and text are option-1's, and it holds no offer key. */
    const kept = (receipt: unknown) => ({
      id: '00000000000000000000000001',
      item: ITEM,
      kind: 'tap',
      choice: 'option',
      text: 'Yes, optional',
      day: '2026-12-02',
      at: '2026-12-02T10:00:00Z',
      sessionFrom: '2026-12-02T09:30:00Z',
      receipt,
    });
    const receipt = (state: string, reason: string | null = null) => ({ state, commit: state === 'landed' ? 'c'.repeat(40) : null, reason, at: '2026-12-02T11:00:00Z' });
    const LIVE = [{ item: ITEM, at: '2026-12-02T10:00:00Z' }];

    afterEach(() => {
      resetSwitchState();
    });

    /**
     * The page's own registration: the hold's calls, then the plug startHold makes (the hold's give and its line first,
     * then every source added after it), read back from useAnswering and given to the card's engine with the made-up
     * passkey calls; then the router with the hold, answers and switch slots, whose beforeDraws add the kept state's
     * receipt lines and the switch's gate as the page does.
     */
    const startChain = async (o: { m?: Mode; state?: Record<string, unknown>; session?: boolean; prepareAnswers?: unknown[] } = {}) => {
      const m = o.m ?? FAR;
      stateNow = answeringState({ display: exampleDisplayV2, answering: { ...ANSWERING_ON, mode: m.mode }, ...o.state });
      resetSwitchState();
      useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
      seen.plugged = null;
      plugAnswering({ give: holdAnswer, lineFor });
      const chain = seen.plugged;
      expect(chain, "the page's plug").not.toBeNull();
      f = await fakeDeps({
        current: o.session === false ? null : { session: ID(900), mode: m.mode, until: m.until },
        prepareAnswers: o.prepareAnswers ?? Array.from({ length: 8 }, (_, i) => fullPreparedFor(itemById(ITEM), m, 11 + i)),
        signs: Array.from({ length: 8 }, () => SIG),
        lineFor: chain.lineFor,
        lineForRefusal: chain.lineForRefusal,
      });
      f.deps.give = chain.give;
      useAnswering(f.deps);
      r = await load(loader, () => {}, [{}, cardSlot, {}, holdSlot, answersSlot, switchSlot]);
      await advance(0);
    };
    /** Draws ITEM as a sheet or a run's card (a no-op when it is already the hash), and passes the guard. */
    const openCard = async (kind: 'item' | 'run') => {
      await go(`#/${kind}/${ITEM}`);
      await until('ITEM is drawn with its options', () => drawnItem() === ITEM && options().length === 2);
      await advance(GUARD);
    };
    /** Holds option-1 for ITEM through the hold's own entry point, the card's give. */
    const holdOption1 = async (m: Mode = FAR) => {
      expect(await holdAnswer(signedFor(itemById(ITEM), 'option-1', m, 1))).toEqual({ ok: true });
      expect(states()).toEqual(['held']);
    };
    const made = (receiptOf: unknown) => ({ state: { yourAnswers: [kept(receiptOf)] } });

    type Row = {
      name: string;
      /** The tick on a card drawn afresh: a key, or null for none. */
      tick: 'option-1' | 'proposed' | null;
      /** Whether a press on another option moves it. */
      moves: boolean;
      /** Whether the case also checks that the proposal still carries its "Recommended" pill. */
      pill?: boolean;
      chain?: Parameters<typeof startChain>[0];
      before?: () => Promise<void>;
      /** Puts the source in place, once the page is loaded at #/. */
      make?: (kind: 'item' | 'run') => Promise<void>;
    };
    const rows: Row[] = [
      { name: '1 held', tick: 'option-1', moves: false, make: () => holdOption1() },
      {
        name: '2 sending',
        tick: 'option-1',
        moves: false,
        make: async () => {
          net.answers.push(NET_HOLD);
          await holdOption1();
          // The send goes at the Confirm now, so it is in flight at once (a held reply times out long before a minute).
          await until('the send is in flight', () => states()[0] === 'sending');
        },
      },
      {
        name: '3 sent, this load (I-1)',
        tick: 'option-1',
        moves: false,
        make: async () => {
          await holdOption1();
          await vi.advanceTimersByTimeAsync(60_000);
          expect(states()).toEqual(['sent']);
        },
      },
      { name: '4a the kept state: sent', tick: null, moves: false, chain: made(null) },
      { name: '4b the kept state: picked up', tick: null, moves: false, chain: made(receipt('picked-up')) },
      { name: '4c the kept state: done', tick: null, moves: false, chain: made(receipt('landed')) },
      { name: '4d the kept state: not recorded', tick: 'proposed', moves: true, chain: made(receipt('not-recorded', 'too-old')) },
      {
        name: '5 undone',
        tick: 'proposed',
        moves: true,
        make: async () => {
          await holdOption1();
          await advance(0);
          expect(states()).toEqual(['atSite']);
          // The record is at the site, so Undo asks the site to withdraw it; the default stub answers withdrawn.
          expect(await undo(ID(1), 'line')).toBe(true);
          await advance(0);
          expect(states()).toEqual(['undone']);
        },
      },
      {
        name: '6 refused, withheld',
        tick: 'option-1',
        moves: false,
        make: async () => {
          // A live refusal is shown as "Not delivered", Confirm withheld (a read-back is now asked about, and keeps Confirm).
          net.answers.push({ status: 409, body: { error: 'live' } });
          await holdOption1();
          await vi.advanceTimersByTimeAsync(60_000);
          expect(states()).toEqual(['refused']);
        },
      },
      {
        name: '7 refused, not withheld',
        tick: 'proposed',
        moves: true,
        make: async () => {
          net.answers.push({ status: 422, body: { error: 'mode' } });
          await holdOption1();
          await vi.advanceTimersByTimeAsync(60_000);
          expect(states()).toEqual(['refused']);
        },
      },
      {
        // A failed send waits to send, with Cancel and no Confirm: withheld, so a press does not move the tick.
        name: '9 waiting, withheld',
        tick: 'option-1',
        moves: false,
        make: async () => {
          // The first send is at the Confirm and the retries at 3, 13 and 43 s all fail too, so it is still waiting past the minute.
          for (let i = 0; i < 4; i++) net.answers.push({ status: 500, body: {} });
          await holdOption1();
          await vi.advanceTimersByTimeAsync(60_000);
          expect(states()).toEqual(['waiting']);
        },
      },
      {
        name: '10 W31',
        tick: 'proposed',
        moves: true,
        // An earlier load's record of option-1, old enough to ask about; the Worker does not hold it.
        before: async () => {
          expect(await heldPut({ id: ID(1), item: ITEM, choice: 'option', text: 'Yes, optional', at: Date.now() - 180_000, state: 'held' })).toBe(true);
        },
        make: async () => {
          await until('the check has drawn W31', () => lineFor(ITEM) !== null);
        },
      },
      { name: '11 live', tick: null, moves: false, chain: { state: { liveAnswers: LIVE } } },
      {
        name: '12 in flight',
        tick: 'option-1',
        moves: false,
        chain: { session: false, prepareAnswers: [fullPreparedFor(itemById(ITEM), FAR, 11), HOLD, fullPreparedFor(itemById(ITEM), FAR, 13)] },
        // option-1 confirmed on a first view; its fresh ids ask is held, and he leaves and comes back to a fresh view.
        make: async (kind) => {
          await openCard(kind);
          press(optionOf('option-1'));
          await advance(GUARD);
          press(confirm());
          await until('the first view is in flight', () => asks() === 2);
          if (kind === 'run') {
            await go(hrefOf('a.run-next'));
            await go(hrefOf('a.run-back'));
          } else {
            await go(hrefOf('a.close'));
            await go(`#/item/${ITEM}`);
          }
          await until('a fresh view is drawn with its ids', () => asks() === 3 && drawnItem() === ITEM);
        },
      },
      {
        name: '13 the gate line',
        tick: null,
        moves: false,
        pill: true,
        chain: { m: OFF, state: { answering: { ...ANSWERING_ON, mode: 'off', offOffered: true } } },
      },
      {
        name: '14 a made-up line with confirm false and no key',
        tick: null,
        moves: false,
        make: async () => {
          addCardLines({ lineFor: (item: string) => (item === ITEM ? { line: h('p', null, 'A made-up line'), confirm: false } : null) });
        },
      },
    ];

    for (const row of rows) {
      for (const kind of ['item', 'run'] as const) {
        const name = kind === 'item' ? 'the sheet' : "a run's card";
        it(`(A112 table) ${row.name}, ${name}: ticks ${row.tick ?? 'nothing'}; a press ${row.moves ? 'moves' : 'does not move'} it`, async () => {
          await row.before?.();
          await startChain(row.chain);
          await row.make?.(kind);
          await openCard(kind);
          expect(tick(), 'the tick').toBe(row.tick);
          if (row.pill) expect(optionOf('proposed').querySelector('.pill')?.textContent, 'the proposal still says it is advised').toBe('Recommended');
          const other = row.tick === 'option-1' ? 'proposed' : 'option-1';
          press(optionOf(other));
          await advance(0);
          expect(tick(), 'the tick after a press on another option').toBe(row.moves ? other : row.tick);
          // Row 12's first view holds its ids ask: released, refused, so its tap ends inside this case (A117).
          if (row.name === '12 in flight') {
            f.settle('prepareAnswer', { error: 'bad' });
            await until("the first view's flight has settled", () => inFlightKey(ITEM) === null);
          }
        });
      }
    }

    for (const kind of ['item', 'run'] as const) {
      const name = kind === 'item' ? 'the sheet' : "a run's card";
      it(`(A111 becomes live, the state poll) ${name}: a refreshed state with the item in liveAnswers takes the tick away and locks the options`, async () => {
        await startChain();
        await openCard(kind);
        expect(tick(), 'the default before').toBe('proposed');
        stateNow = answeringState({ liveAnswers: LIVE, receivedAt: '2026-12-02T11:45:00Z' });
        await r.refresh();
        await advance(0);
        expect(text(app()), 'W30 is drawn').toContain(W30_START);
        expect(tick(), 'no tick').toBeNull();
        expect(options().every((o) => o.disabled), 'the options are locked').toBe(true);
        await advance(GUARD);
        press(optionOf('option-1'));
        await advance(0);
        expect(tick(), 'no tick after a press').toBeNull();
      });
    }

    it('(A112 screen, held) an older #/confirm/X/K2 opened while K1 is held: the row shows K1', async () => {
      await startChain({ prepareAnswers: Array.from({ length: 4 }, (_, i) => fullPreparedFor(itemById(OTHER), FAR, 11 + i)) });
      expect(await holdAnswer(signedFor(itemById(OTHER), 'option-1', FAR, 1))).toEqual({ ok: true });
      await go('#/confirm/' + OTHER + '/proposed');
      await until('the screen is drawn', () => app().querySelector('[data-screen="confirm"]') !== null);
      expect(app().querySelector('.answer-chosen')?.textContent, 'the row').toBe('✓Blue');
    });

    it('(A112 screen, live) the item turning live with the screen open, through the state poll: the "Your answer" title and row are gone', async () => {
      await startChain({ prepareAnswers: Array.from({ length: 4 }, (_, i) => fullPreparedFor(itemById(OTHER), FAR, 11 + i)) });
      await go('#/confirm/' + OTHER + '/proposed');
      await until('the screen is drawn', () => app().querySelector('[data-screen="confirm"]') !== null);
      expect(app().querySelector('.answer-chosen')?.textContent, 'the row before').toBe('✓Green');
      stateNow = answeringState({ liveAnswers: [{ item: OTHER, at: '2026-12-02T10:00:00Z' }], receivedAt: '2026-12-02T11:45:00Z' });
      await r.refresh();
      await advance(0);
      expect(text(app()), 'W30 is drawn').toContain(W30_START);
      expect(app().querySelector('.options-title'), 'no "Your answer" title').toBeNull();
      expect(app().querySelector('.answer-chosen'), 'no row').toBeNull();
    });
  });

  describe('the confirmation screen catches up with the card (A115)', () => {
    type Fake = Awaited<ReturnType<typeof fakeDeps>>;
    const W30_START = 'This dashboard holds your answer to this item';
    const SCREEN = '#/confirm/' + OTHER + '/proposed';
    const OTHERS = [OTHER, OTHER, OTHER, OTHER];
    const screen = () => app().querySelector('[data-screen="confirm"]');
    const confirmThis = () => app().querySelector('button.confirm-this') as HTMLButtonElement | null;
    const confirmLive = () => confirmThis() !== null && !confirmThis()!.disabled;
    /** The "Your answer" row as drawn: the ✓ and the offer's text, or null with no row. */
    const row = () => app().querySelector('.answer-chosen')?.textContent ?? null;
    const asks = () => f.log.filter((x) => x === 'prepareAnswer').length;
    const startsOf = () => f.log.filter((x) => x.startsWith('start:')).length;
    const full = (id: string, n: number) => fullPreparedFor(itemById(id), FAR, n);

    /** The Face ID check off: the start goes on without asking the authenticator. */
    const quiet = (x: Fake) => {
      const startOf = x.deps.visitKey.start;
      const none = { get: () => Promise.resolve({}) };
      x.deps.visitKey.start = (p: unknown) => startOf(p, none);
    };
    /** The passkey sheet dismissed: the credential request rejects. */
    const dismiss = (x: Fake) => {
      const real = x.deps.credentials.get;
      x.deps.credentials.get = (o: any) => {
        void real(o);
        return Promise.reject(new Error('dismissed'));
      };
    };
    /** The prepare calls made so far. */
    let n = 0;
    let slow: () => void = () => {};
    /** Counts the prepare calls. The one numbered `at` waits until the test calls `slow()`; `first`, when given, answers the first. */
    const slowPrepare = (x: Fake, at: number, first?: unknown) => {
      n = 0;
      slow = () => {};
      const real = x.deps.visitKey.prepare;
      x.deps.visitKey.prepare = (post: unknown) => {
        n++;
        if (n === 1 && first !== undefined) return Promise.resolve(first);
        if (n !== at) return real(post);
        return new Promise((res) => {
          slow = () => res(real(post));
        });
      };
    };

    /** Opens the screen as the page does, waits until Confirm this answer is live, and passes its guard. */
    const openScreen = async () => {
      await go(SCREEN);
      await until('Confirm this answer is live', confirmLive);
      await advance(GUARD);
    };

    /** Right after a tap that flies: the tap is in flight, and Confirm this answer is drawn disabled until it settles (A116). */
    const heldDuringFlight = (label: string) => {
      expect(inFlightKey(OTHER), `${label}: the tap is in flight`).not.toBeNull();
      expect(confirmThis(), `${label}: Confirm this answer is drawn`).not.toBeNull();
      expect(confirmThis()!.disabled, `${label}: Confirm this answer is disabled during the flight`).toBe(true);
    };

    /**
     * From `from0`: a tap at its 599 ms asks nothing, starts nothing and records nothing; the tap at 600 ms starts, with
     * one credential request when the check is on and none with it off, Confirm this answer is disabled during its
     * flight, and its answer is held once.
     */
    const guardFrom = async (from0: number, check: 'on' | 'off') => {
      await advance(from0 + GUARD - 1 - Date.now());
      const requests = f.calls.length;
      const starts = startsOf();
      press(confirmThis());
      await advance(0);
      expect(f.calls.length, 'no credential request at 599 ms').toBe(requests);
      expect(startsOf(), 'no start at 599 ms').toBe(starts);
      expect(states(), 'nothing recorded at 599 ms').toEqual([]);
      await advance(1);
      press(confirmThis());
      if (check === 'on') expect(f.calls.length, 'one credential request at 600 ms').toBe(requests + 1);
      else expect(f.calls.length, 'no prompt with the check off').toBe(0);
      expect(startsOf(), 'the tap at 600 ms starts').toBe(starts + 1);
      heldDuringFlight('the tap at 600 ms');
      // The path ends inside this case, so nothing of it reaches the next.
      await until('the answer is held and the flight has settled', () => states().length === 1 && inFlightKey(OTHER) === null);
      expect(states(), 'recorded once').toEqual(['atSite']);
    };

    it('(A115 1) the screen, the check on: the passkey dismissed, its prepare back at +300 ms; a tap at the settle’s 599 ms asks nothing, at 600 ms it asks', async () => {
      await start({
        session: false,
        asks: OTHERS,
        tweak: (x) => {
          dismiss(x);
          slowPrepare(x, 2);
        },
      });
      await openScreen();
      press(confirmThis());
      expect(f.calls, 'the passkey asked inside the tap').toEqual([{ method: 'get', sync: true }]);
      heldDuringFlight('the dismissed tap');
      await until('the flight has settled and its prepare is asked', () => n === 2 && inFlightKey(OTHER) === null);
      const settledAt = Date.now();
      expect(confirmThis()!.disabled, 'Confirm waits on the prepare').toBe(true);
      await advance(300);
      slow();
      await until('Confirm is live', confirmLive);
      await advance(settledAt + GUARD - 1 - Date.now());
      press(confirmThis());
      await advance(0);
      expect(f.calls.length, 'no credential request at 599 ms').toBe(1);
      expect(startsOf(), 'no start at 599 ms').toBe(1);
      await advance(1);
      press(confirmThis());
      expect(f.calls.length, 'a credential request at 600 ms').toBe(2);
      expect(startsOf(), 'the tap at 600 ms starts').toBe(2);
      heldDuringFlight('the tap at 600 ms');
      // Dismissed again: the path ends inside this case, with its own prepare back.
      await until('the second dismissal has settled', () => n === 3 && inFlightKey(OTHER) === null && confirmLive());
    });

    it('(A115 2) the screen, the check off with a session held: W35 over W35; a tap inside the settle’s 600 ms records nothing, at 600 ms it records once', async () => {
      let failing = 2;
      await start({
        m: OFF,
        asks: OTHERS,
        tweak: (x) => {
          // The first two signs fail with the session still current: W35, then W35 again.
          const real = x.deps.visitKey.sign;
          x.deps.visitKey.sign = (hash: string) => {
            if (failing === 0) return real(hash);
            failing--;
            x.log.push('sign:' + hash);
            return Promise.reject(new Error('down'));
          };
        },
      });
      await openScreen();
      press(confirmThis());
      heldDuringFlight('the first tap');
      await until('the first refusal draws W35', () => signs().length === 1 && inFlightKey(OTHER) === null && text(app()).includes(W35));
      await advance(GUARD);
      press(confirmThis());
      heldDuringFlight('the second tap');
      await until('the second refusal has settled', () => signs().length === 2 && inFlightKey(OTHER) === null);
      expect(text(app()), 'W35 still stands').toContain(W35);
      expect(confirmLive(), 'Confirm is live at the settle').toBe(true);
      await advance(GUARD - 1);
      press(confirmThis());
      await advance(0);
      expect(signs(), 'no sign at 599 ms').toHaveLength(2);
      expect(states(), 'nothing recorded at 599 ms').toEqual([]);
      await advance(1);
      press(confirmThis());
      heldDuringFlight('the tap at 600 ms');
      await until('the answer is held and the flight has settled', () => states().length === 1 && inFlightKey(OTHER) === null);
      expect(states(), 'recorded once').toEqual(['atSite']);
      expect(signs()).toHaveLength(3);
      expect(f.calls, 'no prompt with the check off').toEqual([]);
    });

    for (const check of ['on', 'off'] as const) {
      it(`(A115 3) the screen, the check ${check}: a second start refused "used" under W36, its prepare back at +300 ms; a tap at the settle’s 599 ms does nothing, at 600 ms it goes on`, async () => {
        await start({
          session: false,
          m: check === 'on' ? FAR : OFF,
          asks: OTHERS,
          starts: [{ error: 'used' }, { error: 'used' }],
          tweak: (x) => {
            if (check === 'off') quiet(x);
            slowPrepare(x, 3);
          },
        });
        await openScreen();
        press(confirmThis());
        heldDuringFlight('the first tap');
        await until('W36 is drawn and Confirm is live again', () => n === 2 && inFlightKey(OTHER) === null && text(app()).includes(W36) && confirmLive());
        await advance(GUARD);
        press(confirmThis());
        heldDuringFlight('the second tap');
        await until('the second refusal has settled and its prepare is asked', () => n === 3 && inFlightKey(OTHER) === null);
        const settledAt = Date.now();
        expect(startsOf(), 'two starts').toBe(2);
        expect(text(app()), 'W36 still stands').toContain(W36);
        expect(confirmThis()!.disabled, 'Confirm waits on the prepare').toBe(true);
        await advance(300);
        slow();
        await until('Confirm is live', confirmLive);
        await guardFrom(settledAt, check);
      });
    }

    for (const check of ['on', 'off'] as const) {
      it(`(A115 4) the screen, the check ${check}, a fresh load with no flight yet: a tap-asked prepare makes Confirm live; a tap at its 599 ms does nothing, at 600 ms it goes on`, async () => {
        await start({
          session: false,
          m: check === 'on' ? FAR : OFF,
          asks: OTHERS,
          tweak: (x) => {
            if (check === 'off') quiet(x);
            // The opening's prepare finds the passkey dropped: nothing held and no refusal, so Confirm is drawn disabled.
            slowPrepare(x, 2, { error: 'dismissed' });
          },
        });
        await go(SCREEN);
        await until('the screen is drawn', () => screen() !== null && n === 1);
        await advance(GUARD);
        expect(confirmThis(), 'Confirm this answer is drawn').not.toBeNull();
        expect(confirmLive(), 'Confirm this answer is not enabled').toBe(false);
        expect(n, 'one prepare before the tap').toBe(1);
        // `press` dispatches a synthetic click, which the test DOM runs on a disabled button. A real tap on a disabled
        // button fires no click, so no real tap reaches the tap-asked prepare this way. Its real route is case 5's edge:
        // the session gone between Confirm's own read of it and the tap's.
        press(confirmThis());
        expect(n, 'the tap asked for a prepare').toBe(2);
        expect(f.calls, 'no credential request').toEqual([]);
        await advance(100);
        const liveAt = Date.now();
        slow();
        await until('Confirm is live', confirmLive);
        await guardFrom(liveAt, check);
      });
    }

    it('(A115 M9) the screen, the check on: the session ends at its until with no tap and no line change; the declaration changes, a tap inside 600 ms of that does nothing, at 600 ms it goes on', async () => {
      const OPEN_LINE = 'Answering is open until';
      await start({
        session: false,
        asks: OTHERS,
        tweak: (x) => {
          x.setCurrent({ session: ID(900), mode: 'on', until: FAR.until });
        },
      });
      await openScreen();
      expect(text(app()), 'the session line is drawn').toContain(OPEN_LINE);
      expect(app().querySelectorAll('[data-screen="confirm"] .screen-line'), 'no status line').toHaveLength(0);
      // The visit key's own until timer drops the session and calls answeringChanged (no tap, no line).
      f.setCurrent(null);
      answeringChanged();
      const endedAt = Date.now();
      await until('Confirm is live again with the session gone', () => confirmLive() && !text(app()).includes(OPEN_LINE));
      expect(app().querySelectorAll('[data-screen="confirm"] .screen-line'), 'still no status line').toHaveLength(0);
      expect(f.calls, 'no credential request yet').toEqual([]);
      await guardFrom(endedAt, 'on');
    });

    it('(A115 5) the screen: a tap ignored after it set busy (the session gone between two reads) leaves the settle stamp alone; the prepare it asked for restarts the guard', async () => {
      let left = Infinity;
      const open = { session: ID(900), mode: 'on' as const, until: FAR.until };
      await start({
        session: false,
        asks: OTHERS,
        tweak: (x) => {
          x.setCurrent(() => (left-- > 0 ? open : null));
          slowPrepare(x, 1);
        },
      });
      await openScreen();
      expect(n, 'no prepare while a session is current').toBe(0);
      // The session ends between Confirm's own read of it and the tap's: one more read sees it, the next sees none.
      left = 1;
      press(confirmThis());
      expect(n, 'the tap asked for a prepare').toBe(1);
      expect(f.calls, 'no credential request').toEqual([]);
      expect(startsOf(), 'no start').toBe(0);
      await until('the tap has ended, Confirm waiting on the prepare', () => inFlightKey(OTHER) === null && confirmThis() !== null && confirmThis()!.disabled);
      await advance(100);
      const liveAt = Date.now();
      slow();
      await until('Confirm is live', confirmLive);
      await guardFrom(liveAt, 'on');
    });

    for (const kind of ['item', 'run'] as const) {
      const name = kind === 'item' ? 'the sheet' : "a run's card";
      it(`(A115 6) option-1 in flight from ${name}, then an older #/confirm/X/proposed: the row shows option-1, Confirm is not enabled; after the settle the row follows the held line`, async () => {
        await start({ session: false, prepareAnswers: [full(ITEM, 11), HOLD, full(ITEM, 13), full(ITEM, 14)] });
        await go(`#/${kind}/${ITEM}`);
        await advance(GUARD);
        press(optionOf('option-1'));
        await advance(GUARD);
        press(confirm());
        await until("the tap's fresh ids ask is reached", () => asks() === 2);
        await go('#/confirm/' + ITEM + '/proposed');
        await until('the screen is drawn', () => screen() !== null);
        expect(inFlightKey(ITEM), 'option-1 is in flight').toBe('option-1');
        expect(row(), "the row shows the flight's offer").toBe('✓Yes, optional');
        expect(confirmLive(), 'Confirm is not enabled').toBe(false);
        f.settle('prepareAnswer', full(ITEM, 12));
        await until('the answer is held and the flight has settled', () => states().length === 1 && states()[0] === 'atSite' && inFlightKey(ITEM) === null);
        await advance(0);
        expect(row(), "the row follows the held line's key").toBe('✓Yes, optional');
      });
    }

    it("(A115 7) v1's flight on the screen ends live from the ids ask while v2 of the same item is open: v2 shows the live answer, with no Confirm", async () => {
      await start({ session: false, prepareAnswers: [full(OTHER, 11), HOLD, full(OTHER, 13), full(OTHER, 14)] });
      await openScreen();
      press(confirmThis());
      expect(f.calls).toEqual([{ method: 'get', sync: true }]);
      await until("v1's fresh ids ask is reached", () => asks() === 2);
      // He leaves and comes back: the screen opens afresh, a second view of the same item.
      await go('#/');
      await go(SCREEN);
      await until('v2 is drawn with its ids', () => asks() === 3 && screen() !== null);
      expect(inFlightKey(OTHER), 'v1 is still in flight').toBe('proposed');
      expect(text(app()), 'no live answer before').not.toContain(W30_START);
      f.settle('prepareAnswer', { error: 'live' });
      await until("v1's flight has settled", () => inFlightKey(OTHER) === null);
      await advance(0);
      expect(text(app()), 'v2 shows the live answer').toContain(W30_START);
      expect(confirmThis(), 'no Confirm on v2').toBeNull();
    });

    it("(A115 7, another item) v1's flight on the sheet ends live while another item's screen is open: that screen is untouched", async () => {
      await start({ session: false, prepareAnswers: [full(ITEM, 11), HOLD, full(OTHER, 13), full(OTHER, 14)] });
      await go('#/item/' + ITEM);
      await advance(GUARD);
      press(confirm());
      await until("v1's fresh ids ask is reached", () => asks() === 2);
      await go(SCREEN);
      await until("the other item's screen is drawn with its ids and Confirm live", () => asks() === 3 && confirmLive());
      const before = row();
      f.settle('prepareAnswer', { error: 'live' });
      await until("v1's flight has settled", () => inFlightKey(ITEM) === null);
      await advance(0);
      expect(text(app()), 'no live answer on the other screen').not.toContain(W30_START);
      expect(confirmLive(), "the other screen's Confirm is still live").toBe(true);
      expect(row(), 'its row is unchanged').toBe(before);
    });
  });

  describe('what moves the answer buttons from outside the view’s own draw restarts the guard (A118)', () => {
    const SCREEN = '#/confirm/' + OTHER + '/proposed';
    const OTHERS = [OTHER, OTHER, OTHER, OTHER];
    const W30_START = 'This dashboard holds your answer to this item';
    const NOTICE = "Couldn't refresh just now";
    const UNREACHABLE = "Can't reach the dashboard right now.";
    const screen = () => app().querySelector('[data-screen="confirm"]');
    const confirmThis = () => app().querySelector('button.confirm-this') as HTMLButtonElement | null;
    const confirmLive = () => confirmThis() !== null && !confirmThis()!.disabled;
    const cardLive = () => confirm() !== null && !confirm()!.disabled;
    /** The router's notice above the page, or null. */
    const notice = () => app().querySelector('.notice[role="status"]');
    const asks = () => f.log.filter((x) => x === 'prepareAnswer').length;
    const full = (id: string, n: number) => fullPreparedFor(itemById(id), FAR, n);
    /** The check on: no session, so Confirm asks for the passkey. The check off: a session held, so Confirm records. */
    const how = (check: 'on' | 'off') => (check === 'on' ? { m: FAR, session: false } : { m: OFF });

    /** How the page's own GET of the state ends: answered, failed with no answer, or refused (the sign-in has ended). */
    let down: 'up' | 'failed' | 'refused' = 'up';
    /** A chat send's answer, held until the case lets it go. */
    let chatGo: (() => void) | null = null;
    /** A Not now's write, held until the case lets it fail with no answer. */
    let holdFail: (() => void) | null = null;
    /** The page's fetch: the state as `down` says, a chat send and a Not now held, and everything else as this describe's loader gives it. */
    const flaky = async (url: string) => {
      if (url === '/api/state' && down === 'failed') throw new Error('offline');
      if (url === '/api/state' && down === 'refused') return { ok: false, status: 403, json: async () => ({}) };
      if (url.startsWith('/api/chat/')) {
        return new Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>((res) => {
          chatGo = () => res({ ok: true, status: 201, json: async () => ({}) });
        });
      }
      if (url.startsWith('/api/holds/')) {
        return new Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>((_res, rej) => {
          holdFail = () => rej(new Error('offline'));
        });
      }
      return loader(url);
    };

    afterEach(() => {
      down = 'up';
      chatGo = null;
      holdFail = null;
      useNeedsYou(needsYou);
      resetChatState();
    });

    /** As `start`, with the page's fetch able to fail; `slots` replaces the page slots when given. */
    const startDown = async (o: { m?: Mode; session?: boolean; chat?: boolean; asks?: string[]; slots?: any[] } = {}) => {
      down = 'up';
      chatGo = null;
      holdFail = null;
      const m = o.m ?? FAR;
      stateNow = answeringState({ chat: o.chat ?? false, display: exampleDisplayV2, answering: { ...ANSWERING_ON, mode: m.mode } });
      useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
      f = await fakeDeps({
        current: o.session === false ? null : { session: ID(900), mode: m.mode, until: m.until },
        prepareAnswers: (o.asks ?? [ITEM, ITEM, ITEM, ITEM]).map((id, i) => fullPreparedFor(itemById(id), m, 11 + i)),
        signs: Array.from({ length: 8 }, () => SIG),
      });
      f.deps.give = holdAnswer;
      f.deps.lineFor = lineFor;
      if (o.session === false) {
        // The passkey opens the session the hold's own visit key knows, so a record made after it is accepted.
        const realStart = f.deps.visitKey.start;
        f.deps.visitKey.start = (p: unknown, cred: unknown) =>
          realStart(p, cred).then((res: any) => {
            if (res && res.error === undefined) f.setCurrent({ session: ID(900), mode: m.mode, until: m.until });
            return res;
          });
      }
      useAnswering(f.deps);
      r = await load(flaky, () => {}, o.slots ?? withHold());
      await advance(0);
    };

    /** One refresh of the page, its GET ending as `ends` says, and its draw. */
    const refreshAs = async (ends: 'up' | 'failed' | 'refused') => {
      down = ends;
      await r.refresh();
      await advance(0);
    };

    /**
     * From `from0`, when the buttons moved: a tap at its 599 ms asks nothing, signs nothing and records nothing; the tap
     * at 600 ms goes on, with one credential request when the check is on and none with it off, and its answer is held
     * once. The flight of `item` ends inside the case.
     */
    const tapsFrom = async (from0: number, check: 'on' | 'off', tap: () => void, item: string) => {
      await advance(from0 + GUARD - 1 - Date.now());
      const requests = f.calls.length;
      tap();
      await advance(0);
      expect(f.calls.length, 'no credential request at 599 ms').toBe(requests);
      expect(signs(), 'nothing signed at 599 ms').toEqual([]);
      expect(states(), 'nothing recorded at 599 ms').toEqual([]);
      await advance(1);
      tap();
      if (check === 'on') expect(f.calls.length, 'one credential request at 600 ms').toBe(requests + 1);
      else expect(f.calls.length, 'no prompt with the check off').toBe(0);
      await until('the answer is held and the flight has settled', () => states().length === 1 && inFlightKey(item) === null);
      expect(states(), 'one record').toEqual(['atSite']);
      expect(signs(), 'one sign, the tap at 600 ms').toHaveLength(1);
    };

    for (const check of ['on', 'off'] as const) {
      it(`(A118 screen, added) the confirmation screen at phone width, the check ${check}: a failed refresh puts the notice above it; a tap at its 599 ms does nothing, at 600 ms it goes on`, async () => {
        vi.stubGlobal('innerWidth', 390);
        await startDown({ ...how(check), asks: OTHERS });
        await go(SCREEN);
        await until('Confirm this answer is live', confirmLive);
        await advance(GUARD);
        expect(tapOk(), 'past the guard').toBe(true);
        await refreshAs('failed');
        expect(notice()?.textContent, 'the notice is drawn').toContain(NOTICE);
        expect(screen(), 'the screen is still drawn').not.toBeNull();
        await tapsFrom(Date.now(), check, () => press(confirmThis()), OTHER);
      });

      it(`(A118 screen, removed) the confirmation screen at phone width, the check ${check}: the next refresh answered takes the notice away; a tap at its 599 ms does nothing, at 600 ms it goes on`, async () => {
        vi.stubGlobal('innerWidth', 390);
        await startDown({ ...how(check), asks: OTHERS });
        await go(SCREEN);
        await until('Confirm this answer is live', confirmLive);
        await refreshAs('failed');
        expect(notice(), 'the notice is drawn').not.toBeNull();
        await advance(GUARD);
        await refreshAs('up');
        expect(notice(), 'the notice is gone').toBeNull();
        expect(screen(), 'the screen is still drawn').not.toBeNull();
        await tapsFrom(Date.now(), check, () => press(confirmThis()), OTHER);
      });
    }

    for (const kind of ['item', 'run'] as const) {
      const name = kind === 'item' ? 'the sheet' : "a run's card";
      for (const check of ['on', 'off'] as const) {
        it(`(A118 card, added) ${name} at 1024 px, the check ${check}: a failed refresh puts the notice above it; a tap at its 599 ms does nothing, at 600 ms it goes on`, async () => {
          vi.stubGlobal('innerWidth', 1024);
          await startDown(how(check));
          await go(`#/${kind}/${ITEM}`);
          await until('Confirm is live', cardLive);
          await advance(GUARD);
          expect(tapOk(), 'past the guard').toBe(true);
          await refreshAs('failed');
          expect(notice()?.textContent, 'the notice is drawn').toContain(NOTICE);
          await tapsFrom(Date.now(), check, () => press(confirm()), ITEM);
        });

        it(`(A118 card, removed) ${name} at 1024 px, the check ${check}: the next refresh answered takes the notice away; a tap at its 599 ms does nothing, at 600 ms it goes on`, async () => {
          vi.stubGlobal('innerWidth', 1024);
          await startDown(how(check));
          await go(`#/${kind}/${ITEM}`);
          await until('Confirm is live', cardLive);
          await refreshAs('failed');
          expect(notice(), 'the notice is drawn').not.toBeNull();
          await advance(GUARD);
          await refreshAs('up');
          expect(notice(), 'the notice is gone').toBeNull();
          await tapsFrom(Date.now(), check, () => press(confirm()), ITEM);
        });
      }
    }

    it('(A118 unchanged) the confirmation screen, the check off: the next refresh fails again with the notice drawn; nothing restarts, and a tap at once records', async () => {
      vi.stubGlobal('innerWidth', 390);
      await startDown({ m: OFF, asks: OTHERS });
      await go(SCREEN);
      await until('Confirm this answer is live', confirmLive);
      await refreshAs('failed');
      expect(notice(), 'the notice is drawn').not.toBeNull();
      await advance(GUARD);
      await refreshAs('failed');
      expect(notice()?.textContent, 'the same notice is drawn again').toContain(NOTICE);
      expect(tapOk(), 'nothing restarted').toBe(true);
      press(confirmThis());
      await until('the answer is held and the flight has settled', () => states().length === 1 && inFlightKey(OTHER) === null);
      expect(states(), 'one record').toEqual(['atSite']);
    });

    for (const [from, to] of [['failed', 'refused'], ['refused', 'failed']] as const) {
      it(`(A118 swap) the confirmation screen, the check off: the notice swapped from its ${from} form to its ${to} form; a tap at its 599 ms does nothing, at 600 ms it records`, async () => {
        vi.stubGlobal('innerWidth', 390);
        await startDown({ m: OFF, asks: OTHERS });
        await go(SCREEN);
        await until('Confirm this answer is live', confirmLive);
        await refreshAs(from);
        expect(notice(), `the ${from} notice is drawn`).not.toBeNull();
        await advance(GUARD);
        await refreshAs(to);
        expect(notice(), `the ${to} notice is drawn`).not.toBeNull();
        await tapsFrom(Date.now(), 'off', () => press(confirmThis()), OTHER);
      });
    }

    /** Types a made-up chat note for the screen's item, kept by the page as a draft. */
    const typeNote = async () => {
      await go('#/chat/' + OTHER);
      const field = app().querySelector('textarea[data-draft]') as HTMLTextAreaElement | null;
      expect(field, 'the chat composer').not.toBeNull();
      field!.value = 'A made-up note';
      field!.dispatchEvent(new Event('input'));
    };

    it('(A118 copy help) the confirmation screen, the check off: a chat send the site took while the refused notice stands takes the notice’s copy help away; a tap at its 599 ms does nothing, at 600 ms it records', async () => {
      vi.stubGlobal('innerWidth', 390);
      await startDown({ m: OFF, chat: true, asks: OTHERS });
      await typeNote();
      press(app().querySelector('button.send'));
      await advance(0);
      expect(chatGo, 'the chat send is in flight').not.toBeNull();
      await go(SCREEN);
      await until('Confirm this answer is live', confirmLive);
      await refreshAs('refused');
      expect(notice()?.querySelector('.copy-help'), 'the refused notice offers the kept text').not.toBeNull();
      await advance(GUARD);
      chatGo!();
      await until('the refused notice is drawn again with no copy help', () => notice() !== null && notice()!.querySelector('.copy-help') === null);
      await tapsFrom(Date.now(), 'off', () => press(confirmThis()), OTHER);
    });

    it('(A118 copy box) the confirmation screen, the check off: Copy in the refused notice, with the clipboard refused, adds its line and its box; a tap at its 599 ms does nothing, at 600 ms it records', async () => {
      vi.stubGlobal('innerWidth', 390);
      await startDown({ m: OFF, chat: true, asks: OTHERS });
      await typeNote();
      await go(SCREEN);
      await until('Confirm this answer is live', confirmLive);
      await refreshAs('refused');
      const copy = notice()?.querySelector('button.copy-draft') ?? null;
      expect(copy, "the notice's Copy").not.toBeNull();
      await advance(GUARD);
      vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('refused'));
      press(copy);
      await until("the notice's copy line and box are drawn", () => notice()!.querySelector('.copy-box') !== null);
      expect(notice()!.querySelector('.copy-status')?.textContent, 'the copy line').not.toBe('');
      await tapsFrom(Date.now(), 'off', () => press(confirmThis()), OTHER);
    });

    /** The notice's Copy, its status line's text (null with no notice) and its boxes. */
    const copyButton = () => notice()?.querySelector('button.copy-draft') ?? null;
    const copyLine = () => notice()?.querySelector('.copy-status')?.textContent ?? null;
    const boxes = () => [...(notice()?.querySelectorAll('.copy-box') ?? [])] as HTMLTextAreaElement[];

    /**
     * From `from0`, when the buttons moved: a tap at its 599 ms asks nothing, starts no flight, signs nothing and records
     * nothing. At its 600 ms, `between` runs first when given; then the tap goes on, with one credential request when the
     * check is on and none with it off, and its answer is held once. The flight of `item` ends inside the case.
     */
    const tapsGuarded = async (from0: number, check: 'on' | 'off', tap: () => void, item: string, between: (() => Promise<void>) | null = null) => {
      await advance(from0 + GUARD - 1 - Date.now());
      const requests = f.calls.length;
      tap();
      await advance(0);
      expect(f.calls.length, 'no credential request at 599 ms').toBe(requests);
      expect(inFlightKey(item), 'no flight at 599 ms').toBeNull();
      expect(signs(), 'nothing signed at 599 ms').toEqual([]);
      expect(states(), 'nothing recorded at 599 ms').toEqual([]);
      await advance(1);
      if (between !== null) await between();
      tap();
      if (check === 'on') expect(f.calls.length, 'one credential request at 600 ms').toBe(requests + 1);
      else expect(f.calls.length, 'no prompt with the check off').toBe(0);
      await until('the answer is held and the flight has settled', () => states().length === 1 && inFlightKey(item) === null);
      expect(states(), 'one record').toEqual(['atSite']);
      expect(signs(), 'one sign, the tap at 600 ms').toHaveLength(1);
    };

    const surfaces = [
      { name: 'the confirmation screen at phone width', width: 390, hash: SCREEN, live: confirmLive, tap: () => press(confirmThis()), item: OTHER, asks: OTHERS },
      { name: 'the sheet at 1024 px', width: 1024, hash: '#/item/' + ITEM, live: cardLive, tap: () => press(confirm()), item: ITEM, asks: undefined },
    ];
    for (const s of surfaces) {
      for (const check of ['on', 'off'] as const) {
        for (const clip of ['takes', 'refuses'] as const) {
          it(`(A119 copy lines) ${s.name}, the check ${check}: Copy in the refused notice, the clipboard ${clip} it; a refused refresh draws the notice again without the copy's lines; a tap at its 599 ms does nothing; at 600 ms a further refused refresh draws the same notice and restarts nothing, and the tap goes on`, async () => {
            vi.stubGlobal('innerWidth', s.width);
            await startDown({ ...how(check), chat: true, asks: s.asks });
            await typeNote();
            await go(s.hash);
            await until('Confirm is live', s.live);
            await refreshAs('refused');
            expect(copyButton(), "the notice's Copy").not.toBeNull();
            await advance(GUARD);
            const write = vi.spyOn(navigator.clipboard, 'writeText');
            if (clip === 'takes') write.mockResolvedValue(undefined);
            else write.mockRejectedValue(new Error('refused'));
            press(copyButton());
            if (clip === 'takes') await until('the copy line says Copied.', () => copyLine() === 'Copied.');
            else await until("the copy's line and box are drawn", () => copyLine() === 'Select and copy it' && boxes().length === 1);
            await advance(GUARD);
            await refreshAs('refused');
            expect(copyButton(), 'the refused notice is drawn again, with its Copy').not.toBeNull();
            expect(copyLine(), "the copy's line is gone").toBe('');
            expect(boxes(), 'no box').toEqual([]);
            await tapsGuarded(Date.now(), check, s.tap, s.item, async () => {
              await refreshAs('refused');
              expect(copyButton(), 'the same refused notice, with its Copy, is drawn again').not.toBeNull();
            });
          });
        }
      }
    }

    it("(A119 copy lines, then a good refresh) the confirmation screen at phone width, the check off: Copy, with the clipboard refused, adds the line and the box; the next refresh answered takes the notice away and restarts the guard once: a later draw at its 300 ms restarts nothing, so a tap at its 599 ms does nothing, at 600 ms it records", async () => {
      vi.stubGlobal('innerWidth', 390);
      await startDown({ m: OFF, chat: true, asks: OTHERS });
      await typeNote();
      await go(SCREEN);
      await until('Confirm this answer is live', confirmLive);
      await refreshAs('refused');
      expect(copyButton(), "the notice's Copy").not.toBeNull();
      await advance(GUARD);
      vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('refused'));
      press(copyButton());
      await until("the copy's line and box are drawn", () => boxes().length === 1);
      await advance(GUARD);
      await refreshAs('up');
      expect(notice(), 'the notice is gone').toBeNull();
      const gone = Date.now();
      await advance(GUARD / 2);
      // A changed state, so the next refresh draws the page again, still with no notice.
      stateNow = { ...stateNow, receivedAt: '2026-12-02T11:45:00Z' };
      const drawn = screen();
      await refreshAs('up');
      expect(screen(), 'the screen is drawn again').not.toBe(drawn);
      expect(notice(), 'still no notice').toBeNull();
      await tapsGuarded(gone, 'off', () => press(confirmThis()), OTHER);
    });

    it('(A119 one box) the sheet at 1024 px, the check off: the clipboard refuses three Copy taps; the first adds the line and the box and restarts the guard; the second gives the same box the text and restarts nothing, so a tap at the first’s 599 ms does nothing and at 600 ms it records; after the third there is one box, holding the text, selected', async () => {
      vi.stubGlobal('innerWidth', 1024);
      await startDown({ m: OFF, chat: true });
      await typeNote();
      await go('#/item/' + ITEM);
      await until('Confirm is live', cardLive);
      await refreshAs('refused');
      const help = notice();
      expect(copyButton(), "the notice's Copy").not.toBeNull();
      await advance(GUARD);
      const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('refused'));
      const first = Date.now();
      press(copyButton());
      await until('the first Copy adds the line and the box', () => boxes().length === 1);
      expect(copyLine(), 'the copy line').toBe('Select and copy it');
      expect(document.activeElement, 'the first box has the focus').toBe(boxes()[0]);
      await advance(GUARD / 2);
      press(copyButton());
      await until('the second Copy has been asked of the clipboard', () => write.mock.calls.length === 2);
      await advance(0);
      await tapsGuarded(first, 'off', () => press(confirm()), ITEM);
      // His tap elsewhere took the focus and the selection from the box.
      boxes()[0]!.setSelectionRange(0, 0);
      boxes()[0]!.blur();
      expect(document.activeElement, 'the box has lost the focus').not.toBe(boxes()[0]);
      press(copyButton());
      await until('the third Copy has been asked of the clipboard', () => write.mock.calls.length === 3);
      await advance(0);
      expect(notice(), 'the same notice, not drawn again').toBe(help);
      const all = boxes();
      expect(all, 'one box').toHaveLength(1);
      expect(all[0]!.value, 'holding the text').toContain('A made-up note');
      expect(all[0]!.readOnly, 'read-only').toBe(true);
      expect(document.activeElement, 'the box has the focus').toBe(all[0]);
      expect([all[0]!.selectionStart, all[0]!.selectionEnd], 'all its text selected').toEqual([0, all[0]!.value.length]);
    });

    it('(A118 unreachable) the confirmation screen, the check off: a draw that breaks puts the unreachable card in its place; when the screen comes back, a tap at its 599 ms does nothing, at 600 ms it records', async () => {
      vi.stubGlobal('innerWidth', 390);
      let breaks = false;
      const breaking = {
        ...cardSlot,
        screens: {
          confirm: (s: any, a: string[], act: any) => {
            const node = (cardSlot as any).screens.confirm(s, a, act);
            if (breaks) throw new Error('a draw that breaks');
            return node;
          },
        },
      };
      await startDown({ m: OFF, asks: OTHERS, slots: [{}, breaking, {}, holdSlot, {}, {}] });
      await go(SCREEN);
      await until('Confirm this answer is live', confirmLive);
      await advance(GUARD);
      breaks = true;
      stateNow = { ...stateNow, receivedAt: '2026-12-02T11:45:00Z' };
      await refreshAs('up');
      expect(text(app()), 'the unreachable card').toContain(UNREACHABLE);
      expect(screen(), 'no screen').toBeNull();
      await advance(GUARD);
      breaks = false;
      stateNow = { ...stateNow, receivedAt: '2026-12-02T11:50:00Z' };
      await refreshAs('up');
      expect(screen(), 'the screen is back').not.toBeNull();
      expect(confirmLive(), 'Confirm this answer is live').toBe(true);
      await tapsFrom(Date.now(), 'off', () => press(confirmThis()), OTHER);
    });

    it("(A118 run head) a run's card at 1024 px, the check off: another card of the run comes to need him outside a draw, and the head's control is added; a tap at its 599 ms does nothing, at 600 ms it records", async () => {
      vi.stubGlobal('innerWidth', 1024);
      await startDown({ m: OFF });
      await go('#/run/' + ITEM);
      await until('Confirm is live', cardLive);
      await advance(GUARD);
      expect(app().querySelector('.run-attention'), 'no control before').toBeNull();
      // The hold's list of answers that need him gains the next card, and the page is told outside a draw, as the hold
      // tells it after a send of that card's answer is refused.
      useNeedsYou(() => [{ item: NEXT, at: 1 }]);
      answeringChanged();
      await advance(0);
      expect(app().querySelector('.run-attention')?.textContent, "the head's control").toBe('1 not delivered');
      await tapsFrom(Date.now(), 'off', () => press(confirm()), ITEM);
    });

    it("(A118 run head, unchanged) a run's card at 1024 px, the check off: the control added outside a draw, the page's next draw keeps it; nothing restarts, and a tap at once records", async () => {
      vi.stubGlobal('innerWidth', 1024);
      await startDown({ m: OFF });
      await go('#/run/' + ITEM);
      await until('Confirm is live', cardLive);
      useNeedsYou(() => [{ item: NEXT, at: 1 }]);
      answeringChanged();
      await advance(0);
      expect(app().querySelector('.run-attention')?.textContent, "the head's control").toBe('1 not delivered');
      await advance(GUARD);
      stateNow = { ...stateNow, receivedAt: '2026-12-02T11:45:00Z' };
      await refreshAs('up');
      expect(app().querySelector('.run-attention')?.textContent, 'the control is drawn again').toBe('1 not delivered');
      expect(tapOk(), 'nothing restarted').toBe(true);
      press(confirm());
      await until('the answer is held and the flight has settled', () => states().length === 1 && inFlightKey(ITEM) === null);
      expect(states(), 'one record').toEqual(['atSite']);
    });

    for (const check of ['on', 'off'] as const) {
      it(`(A118 run head, drawn) a run's card at 1024 px, the check ${check}: the page's next refresh draws the head with its control added; a tap at its 599 ms does nothing, at 600 ms it goes on`, async () => {
        vi.stubGlobal('innerWidth', 1024);
        await startDown(how(check));
        await go('#/run/' + ITEM);
        await until('Confirm is live', cardLive);
        await advance(GUARD);
        expect(app().querySelector('.run-attention'), 'no control before').toBeNull();
        // The hold's list of answers that need him gains the next card, and the page is not told: its next refresh,
        // with a fresh state, draws the head with the control.
        useNeedsYou(() => [{ item: NEXT, at: 1 }]);
        stateNow = { ...stateNow, receivedAt: '2026-12-02T11:45:00Z' };
        await refreshAs('up');
        expect(app().querySelector('.run-attention')?.textContent, "the head's control").toBe('1 not delivered');
        expect(notice(), 'no notice').toBeNull();
        await tapsFrom(Date.now(), check, () => press(confirm()), ITEM);
      });

      it(`(A118 failure box) a run's card at phone width, the check ${check}: a Not now from More fails once the menu has closed, and its line is drawn in the bar; a tap at its 599 ms does nothing, at 600 ms it goes on`, async () => {
        vi.stubGlobal('innerWidth', 390);
        await startDown({ ...how(check), chat: true });
        await go('#/run/' + ITEM);
        await until('Confirm is live', cardLive);
        await advance(GUARD);
        press(app().querySelector('button.menu-more'));
        await advance(GUARD);
        const notNow = document.querySelector('.menu button.later-hold');
        expect(notNow, 'Not now in the menu').not.toBeNull();
        press(notNow);
        await advance(0);
        expect(holdFail, 'the Not now is in flight').not.toBeNull();
        expect(document.querySelectorAll('.menu'), 'the menu has closed').toHaveLength(0);
        await advance(GUARD);
        expect(tapOk(), 'past the guard the closing restarted').toBe(true);
        holdFail!();
        await until("the Not now's failure line is in the bar", () => app().querySelector('.answer-bar .later-box .write-failed') !== null);
        await tapsFrom(Date.now(), check, () => press(confirm()), ITEM);
      });
    }

    it("(A118 failure box, again) a run's card at phone width, the check off: a second Not now takes the first one's line away at its tap and fails the same way once the menu has closed; a tap at its 599 ms does nothing, at 600 ms it records", async () => {
      vi.stubGlobal('innerWidth', 390);
      await startDown({ m: OFF, chat: true });
      await go('#/run/' + ITEM);
      await until('Confirm is live', cardLive);
      const notNowFails = async () => {
        await advance(GUARD);
        press(app().querySelector('button.menu-more'));
        await advance(GUARD);
        press(document.querySelector('.menu button.later-hold'));
        await advance(0);
        expect(app().querySelector('.answer-bar .later-box .write-failed'), 'no line while the Not now is in flight').toBeNull();
        expect(document.querySelectorAll('.menu'), 'the menu has closed').toHaveLength(0);
        await advance(GUARD);
        expect(tapOk(), 'past the guard the closing restarted').toBe(true);
        holdFail!();
        await until("the Not now's failure line is in the bar", () => app().querySelector('.answer-bar .later-box .write-failed') !== null);
        return app().querySelector('.answer-bar .later-box .write-failed')!.textContent;
      };
      const first = await notNowFails();
      const second = await notNowFails();
      expect(second, 'the same line').toBe(first);
      await tapsFrom(Date.now(), 'off', () => press(confirm()), ITEM);
    });

    it("(A118 Minor 3) v1's live mark from the state, handed to v2 when v1's flight ends refused, still follows the state: once the state stops listing the item, v2 drops W30", async () => {
      await start({ session: false, prepareAnswers: [full(OTHER, 11), HOLD, full(OTHER, 13), full(OTHER, 14)] });
      await go(SCREEN);
      await until('Confirm this answer is live', confirmLive);
      await advance(GUARD);
      press(confirmThis());
      expect(f.calls, 'the passkey asked inside the tap').toEqual([{ method: 'get', sync: true }]);
      await until("v1's fresh ids ask is reached", () => asks() === 2);
      // The state poll lists the item live while v1 is open and in flight: v1's mark comes from the state.
      stateNow = answeringState({ liveAnswers: [{ item: OTHER, at: '2026-12-02T10:00:00Z' }], receivedAt: '2026-12-02T11:45:00Z' });
      await r.refresh();
      await advance(0);
      expect(text(app()), 'v1 shows W30').toContain(W30_START);
      // He leaves and comes back: v2 opens afresh, its mark from the state.
      await go('#/');
      await go(SCREEN);
      await until('v2 is drawn', () => screen() !== null);
      expect(inFlightKey(OTHER), 'v1 is still in flight').toBe('proposed');
      // v1's flight ends refused: its mark goes to v2.
      f.settle('prepareAnswer', { error: 'bad' });
      await until("v1's flight has settled", () => inFlightKey(OTHER) === null);
      await advance(0);
      expect(text(app()), 'v2 shows W30 while the state lists the item').toContain(W30_START);
      // The state stops listing the item.
      stateNow = answeringState({ receivedAt: '2026-12-02T11:50:00Z' });
      await r.refresh();
      await advance(0);
      expect(text(app()), 'v2 drops W30').not.toContain(W30_START);
    });
  });
});
