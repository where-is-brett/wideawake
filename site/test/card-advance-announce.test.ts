// @vitest-environment happy-dom
// Card advance: one polite announcer outside the page, written on changes only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { ANNOUNCE_GAP_MS, announce, resetAnnouncerForTests } from '../public/app/announce.js';
import { STRIP_UNDONE_MS, heldEntriesForTests, holdAnswer, keepState, lineFor, needsYou, resetCardLines, resetHoldState, setCoordinatorForTests, startHold, useHold } from '../public/app/answer.js';
import { W13, w12First } from '../public/app/view-held.js';
import { W14 } from '../public/app/view-answers.js';
import { answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
/** Listeners added to window and document, to take off again. */
const added: [EventTarget, string, any][] = [];
/** What the region said, in order, each change once (see `watch`). */
let seen: string[] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
/** The router's real slot order (router.js SLOTS): the hold slot's beforeDraw runs before the answers slot's keepState. */
const withHold = () => [{}, cardSlot, {}, holdSlot, answersSlot, {}];
const regions = () => [...document.body.querySelectorAll('[aria-live]')] as HTMLElement[];
const region = () => regions()[0] ?? null;
const text = () => region()?.textContent ?? null;
/** Samples the region every 50 ms for `ms`, so each write of 100 ms or more shows; every change is added to `seen`. */
const watch = async (ms: number) => {
  for (let t = 0; t < ms; t += 50) {
    const now = text() ?? '';
    if (seen.length === 0 || seen[seen.length - 1] !== now) seen.push(now);
    await advance(50);
  }
  const last = text() ?? '';
  if (seen.length === 0 || seen[seen.length - 1] !== last) seen.push(last);
};
/** What was announced: the changes that set a text, each once. */
const heard = () => seen.filter((x) => x !== '');
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  b!.dispatchEvent(new Event('click', { bubbles: true }));
};
const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
const stripUndo = () => strips()[0]?.querySelector('button');
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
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
  seen = [];
  resetAnnouncerForTests();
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
afterEach(() => {
  resetAnnouncerForTests();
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

describe('the announcer', () => {
  it('the gap is 100 ms', () => {
    expect(ANNOUNCE_GAP_MS).toBe(100);
  });

  it('is made only on first use, as one polite node outside #app', () => {
    expect(regions()).toEqual([]);
    announce('A');
    expect(regions()).toHaveLength(1);
    const node = region()!;
    expect(node.getAttribute('aria-live')).toBe('polite');
    expect(node.parentElement).toBe(document.body);
    expect(app().contains(node)).toBe(false);
    announce('B');
    announce('C');
    expect(regions()).toHaveLength(1);
    expect(region()).toBe(node);
  });

  it('is made again when it was taken out of the body', async () => {
    announce('A');
    await advance(500);
    const first = region()!;
    first.remove();
    expect(regions()).toEqual([]);
    announce('B');
    await advance(ANNOUNCE_GAP_MS);
    expect(regions()).toHaveLength(1);
    expect(region()).not.toBe(first);
    expect(text()).toBe('B');
  });

  it('same text twice announces twice (a clear between, 0 / 100 / 200 / 300 ms)', async () => {
    announce('A');
    announce('A');
    const at: string[] = [];
    for (let t = 0; t <= 400; t += 50) {
      at.push(`${t}:${text()}`);
      await advance(50);
    }
    expect(at).toEqual(['0:', '50:', '100:A', '150:A', '200:', '250:', '300:A', '350:A', '400:A']);
  });

  it('different texts come in order, each standing at least the gap, none lost or merged', async () => {
    announce('A');
    announce('B');
    announce('C');
    const stood: [string, number][] = [];
    let last = text() ?? '';
    let since = 0;
    for (let t = 0; t <= 700; t += 10) {
      const now = text() ?? '';
      if (now !== last) {
        if (last !== '') stood.push([last, t - since]);
        last = now;
        since = t;
      }
      await advance(10);
    }
    expect(stood).toEqual([
      ['A', 100],
      ['B', 100],
    ]);
    expect(text()).toBe('C');
  });

  it("a write made while a text stands clears no sooner than the gap after that text was set", async () => {
    announce('A');
    await advance(150);
    expect(text()).toBe('A');
    announce('B');
    await advance(49);
    expect(text()).toBe('A');
    await advance(1);
    expect(text()).toBe('');
    await advance(99);
    expect(text()).toBe('');
    await advance(1);
    expect(text()).toBe('B');
  });

  it('a write after it has been idle clears at once and sets its text a gap later', async () => {
    announce('A');
    await advance(5_000);
    expect(text()).toBe('A');
    announce('B');
    expect(text()).toBe('');
    await advance(ANNOUNCE_GAP_MS - 1);
    expect(text()).toBe('');
    await advance(1);
    expect(text()).toBe('B');
  });

  it('a value that is not text never throws and writes nothing', async () => {
    expect(() => announce(undefined as never)).not.toThrow();
    expect(() => announce(7 as never)).not.toThrow();
    await advance(500);
    expect(text() ?? '').toBe('');
    announce('A');
    await advance(ANNOUNCE_GAP_MS);
    expect(text()).toBe('A');
  });
});

describe.each(MODES)('what the page writes to it, $mode', (m: Mode) => {
  const onState = (over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode: m.mode }, ...over });
  const holdFakes = () => {
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
    setCoordinatorForTests('the coordinator');
  };
  const plugCard = async (items: string[]) => {
    const f = await fakeDeps({
      current: { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: items.map((id, i) => fullPreparedFor(itemById(id), m, i + 1)),
      signs: items.map(() => SIG_),
    });
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
    useAnswering(f.deps);
  };
  const SIG_ = 'A'.repeat(86);
  const hold = (n: number, item = ITEM) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));
  const start = async () => {
    holdFakes();
    await plugCard([ITEM, OTHER]);
    stateNow = onState();
    const r = await load(loader, () => {}, withHold());
    await advance(0);
    return r;
  };
  const refusing = (send: number) => {
    net.answers[send] = { status: 422, body: { error: 'rev' } };
  };
  const row = (id: string, item: string, receiptState: string) => ({
    id,
    item,
    kind: m.tap,
    choice: 'proposed',
    text: 't',
    day: '2026-12-03',
    at: '2026-12-02T21:00:00.000Z',
    sessionFrom: null,
    receipt: { state: receiptState, commit: null, reason: null, at: '2026-12-02T21:00:00.000Z' },
  });

  it('nothing is made until something is said: a page load and a draw make no region', async () => {
    await start();
    expect(regions()).toEqual([]);
    await hold(1);
    await advance(0);
    expect(regions()).toHaveLength(1);
  });

  it('one write per state, none per second over 60 s: the held sentence once, then Sent once on the 201', async () => {
    await start();
    expect(await hold(1)).toEqual({ ok: true });
    await advance(0);
    await watch(60_000 + 500);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(1);
    expect(heard()).toEqual([w12First(60), W14.sent]);
  });

  it("an older answer's Sent is not announced; the latest one's is", async () => {
    await start();
    expect(await hold(1)).toEqual({ ok: true });
    await advance(0);
    await watch(5_000);
    expect(await hold(2, OTHER)).toEqual({ ok: true });
    await advance(0);
    await watch(60_000 - 5_000 + 500);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(2);
    expect(heard()).toEqual([w12First(60), w12First(60)]);
    await watch(5_000);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(2);
    expect(heard()).toEqual([w12First(60), w12First(60), W14.sent]);
  });

  it('Undo on the strip announces W13 once; the held sentence stays once', async () => {
    await start();
    expect(await hold(1)).toEqual({ ok: true });
    await advance(0);
    await watch(1_000);
    expect(strips()).toHaveLength(1);
    press(stripUndo());
    await watch(1_000);
    expect(heard()).toEqual([w12First(60), W13]);
  });

  it('Undo on the card line announces W13 once (design section 5)', async () => {
    await start();
    expect(await hold(1)).toEqual({ ok: true });
    await advance(0);
    await go('#/item/v2-tap');
    await watch(1_000);
    expect(strips()).toEqual([]);
    const line = app().querySelector('.answer-rows .held-line button');
    press(line);
    await watch(1_000);
    expect(heard()).toEqual([w12First(60), W13]);
    // Pressed again, it undoes nothing more and says nothing more.
    press(app().querySelector('.answer-rows .held-line button') ?? app());
    await watch(1_000);
    expect(heard()).toEqual([w12First(60), W13]);
  });

  it('a strip Undo that brings the card back, where the card line also reads W13, announces W13 once, not twice', async () => {
    await start();
    await go('#/run/v2-confirm');
    expect(await hold(1, OTHER)).toEqual({ ok: true });
    await advance(0);
    await go('#/run/v2-tap');
    await watch(1_000);
    expect(strips()).toHaveLength(1);
    // The move's hashchange is the page's own event, not a fake timer: wait for it, then for the draw.
    const moved = hashChanged();
    press(stripUndo());
    await moved;
    await watch(1_000);
    expect(location.hash).toBe('#/run/v2-confirm');
    expect(strips()).toEqual([]);
    expect(app().querySelector('.answer-rows .held-line, .held-line')?.textContent).toContain(W13);
    expect(heard()).toEqual([w12First(60), W13]);
  });

  it('a refresh that brings a not-recorded receipt speaks "1 not recorded" in that same draw, once, and not again at the next redraw', async () => {
    const r = await start();
    await watch(500);
    expect(heard()).toEqual([]);
    stateNow = onState({ yourAnswers: [row('r-1', ITEM, 'not-recorded')], receivedAt: '2026-12-02T11:31:00Z' });
    await r.refresh();
    await watch(500);
    expect(heard()).toEqual(['1 not delivered']);
    stateNow = { ...stateNow, receivedAt: '2026-12-02T11:32:00Z' };
    await r.refresh();
    await watch(500);
    await go('#/list');
    await watch(500);
    expect(heard()).toEqual(['1 not delivered']);
  });

  it('an item gone from the display is silent, though needsYou names it', async () => {
    const r = await start();
    stateNow = onState({ yourAnswers: [row('r-1', 'v2-gone', 'not-recorded')], receivedAt: '2026-12-02T11:31:00Z' });
    await r.refresh();
    await watch(500);
    expect(needsYou().map((x) => x.item)).toEqual(['v2-gone']);
    stateNow = { ...stateNow, receivedAt: '2026-12-02T11:32:00Z' };
    await r.refresh();
    await watch(500);
    expect(heard()).toEqual([]);
  });

  it('answering off is silent: a refusal that lands while the state drawn has answering off says nothing', async () => {
    const r = await start();
    refusing(0);
    // Hidden at Confirm: nothing leaves until the page shows again, so the refusal lands after answering is off.
    setVisibility('hidden');
    expect(await hold(1)).toEqual({ ok: true });
    await advance(0);
    await watch(1_000);
    stateNow = onState({ answering: null, receivedAt: '2026-12-02T11:31:00Z' });
    await r.refresh();
    await watch(60_000);
    setVisibility('visible');
    await advance(0);
    await watch(1_000);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(1);
    expect(needsYou().map((x) => x.item)).toEqual([ITEM]);
    expect(heard()).toEqual([w12First(60)]);
  });

  it("on a group run it speaks Home's total, while the run's own control shows its group's count", async () => {
    const r = await start();
    await go('#/run/alpha/v2-tap');
    // A kept display where v2-session carries ITEM's fields, so it is an answerable tap card.
    const twin = onState({ yourAnswers: [row('r-1', ITEM, 'not-recorded'), row('r-2', 'v2-session', 'not-recorded')], receivedAt: '2026-12-02T11:31:00Z' });
    twin.display = structuredClone(twin.display);
    const items = twin.display.items;
    items.find((i: any) => i.id === 'v2-session').fields = structuredClone(items.find((i: any) => i.id === ITEM).fields);
    stateNow = twin;
    await r.refresh();
    await watch(500);
    expect(app().querySelector('a.run-attention')?.textContent).toBe('1 not delivered');
    expect(heard()).toEqual(['2 not delivered']);
  });

  it('a waiting send whose retry is told used and then found held: Sent on the strip for 3 s and spoken once, as after a 201', async () => {
    await start();
    net.answers[0] = 'reject';
    net.answers[1] = { status: 409, body: { error: 'used' } };
    // Hidden at Confirm: the first send comes when the page shows again, after the minute.
    setVisibility('hidden');
    expect(await hold(1)).toEqual({ ok: true });
    await advance(0);
    await watch(60_000);
    setVisibility('visible');
    await advance(0);
    await watch(500);
    expect(heard()).toEqual([w12First(60)]);
    net.held[0] = { status: 200, body: { held: [ID(1)] } };
    await advance(2_500);
    expect(net.calls.filter((c) => c.url === '/api/answers/held')).toHaveLength(1);
    expect(strips().map((s) => s.textContent)).toEqual([W14.sent]);
    await watch(1_000);
    expect(heard()).toEqual([w12First(60), W14.sent]);
    await watch(STRIP_UNDONE_MS);
    expect(strips()).toEqual([]);
    expect(heard()).toEqual([w12First(60), W14.sent]);
  });

  it('a waiting send whose later try is told used and then found held: Sent on the strip for 3 s and spoken once', async () => {
    await start();
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    net.answers[4] = { status: 409, body: { error: 'used' } };
    // Hidden at Confirm: the first send comes when the page shows again, after the minute.
    setVisibility('hidden');
    expect(await hold(1)).toEqual({ ok: true });
    await advance(0);
    await watch(60_000);
    setVisibility('visible');
    await advance(0);
    // The send at 60 s and the three retries (3, 10 and 30 s on) all fail; nothing is asked.
    await watch(3_000 + 10_000 + 30_000 + 500);
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(4);
    expect(net.calls.filter((c) => c.url === '/api/answers/held')).toHaveLength(0);
    net.held[0] = { status: 200, body: { held: [ID(1)] } };
    // The try 60 s after the last: told used, then the ask names it.
    await watch(60_000);
    expect(net.calls.filter((c) => c.url === '/api/answers/held')).toHaveLength(1);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['sent']);
    expect(strips().map((s) => s.textContent)).toEqual([W14.sent]);
    await watch(1_000);
    expect(heard()).toEqual([w12First(60), W14.sent]);
    await watch(STRIP_UNDONE_MS);
    expect(strips()).toEqual([]);
  });

  it('found held by its retry when it is no longer the latest: no Sent on the strip, nothing said', async () => {
    await start();
    net.answers[0] = 'reject';
    // The second answer's own send (index 1) takes the default 201; the first one's retry (index 2) is told used.
    net.answers[2] = { status: 409, body: { error: 'used' } };
    // Hidden at Confirm: the first send comes when the page shows again, after the minute.
    setVisibility('hidden');
    expect(await hold(1)).toEqual({ ok: true });
    await advance(0);
    await watch(60_000);
    setVisibility('visible');
    await advance(0);
    await watch(500);
    expect(await hold(2, OTHER)).toEqual({ ok: true });
    await advance(0);
    net.held[0] = { status: 200, body: { held: [ID(1)] } };
    const texts: string[] = [];
    for (let t = 0; t < 4_000; t += 50) {
      for (const s of strips()) texts.push(s.textContent ?? '');
      await watch(50);
    }
    expect(net.calls.filter((c) => c.url === '/api/answers/held')).toHaveLength(1);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['sent', 'atSite']);
    expect(texts).not.toContain(W14.sent);
    expect(heard()).toEqual([w12First(60), w12First(60)]);
  });

  it('a count rise announces once, a fall says nothing, a later rise announces again', async () => {
    await start();
    refusing(0);
    refusing(1);
    // Hidden at Confirm: both leave when the page shows again, after the minute.
    setVisibility('hidden');
    expect(await hold(1)).toEqual({ ok: true });
    expect(await hold(2, OTHER)).toEqual({ ok: true });
    await advance(0);
    await watch(60_000);
    setVisibility('visible');
    await advance(0);
    await watch(500);
    expect(needsYou().map((x) => x.item).sort()).toEqual([OTHER, ITEM].sort());
    expect(heard()).toEqual([w12First(60), w12First(60), '1 not delivered', '2 not delivered']);
    // He answers the first again: that card leaves the count (1), and the fall is not spoken.
    refusing(2);
    setVisibility('hidden');
    expect(await hold(3, ITEM)).toEqual({ ok: true });
    await advance(0);
    await watch(1_000);
    expect(needsYou().map((x) => x.item)).toEqual([OTHER]);
    expect(heard()).toEqual([w12First(60), w12First(60), '1 not delivered', '2 not delivered', w12First(60)]);
    // It is refused again: the count rises from 1 to 2, and that is spoken.
    await watch(60_000);
    setVisibility('visible');
    await advance(0);
    await watch(500);
    expect(heard().slice(5)).toEqual(['2 not delivered']);
  });

  it('the count is also checked when the page starts the hold: a not-recorded receipt in the state announces once', async () => {
    holdFakes();
    const st = onState({ yourAnswers: [row('r-1', ITEM, 'not-recorded')] });
    keepState(st);
    expect(needsYou().map((x) => x.item)).toEqual([ITEM]);
    startHold(st);
    await watch(500);
    expect(heard()).toEqual(['1 not delivered']);
    startHold(st);
    await watch(500);
    expect(heard()).toEqual(['1 not delivered']);
  });

  it('the region is the same node after a router draw, and it is not in #app', async () => {
    const r = await start();
    expect(await hold(1)).toEqual({ ok: true });
    await advance(0);
    await advance(ANNOUNCE_GAP_MS);
    const node = region()!;
    expect(node).toBeTruthy();
    expect(text()).toBe(w12First(60));
    stateNow = { ...onState(), receivedAt: '2026-12-02T11:31:00Z' };
    const marker = document.createElement('i');
    app().appendChild(marker);
    await r.refresh();
    await advance(0);
    expect(marker.isConnected, 'the refresh drew the page again').toBe(false);
    await go('#/item/v2-tap');
    expect(regions()).toHaveLength(1);
    expect(region()).toBe(node);
    expect(node.isConnected).toBe(true);
    expect(node.parentElement).toBe(document.body);
    expect(app().contains(node)).toBe(false);
    expect(text()).toBe(w12First(60));
  });
});
