// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { webcryptoSha256 } from '../src/passkey.ts';
import { HOST } from './answer-chains.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeFetch, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { offers } from '../public/app/model.js';
import { rev } from '../public/app/contract.js';
import { heldPut, useIdbFactory } from '../public/app/device-key.js';
import { heldEntriesForTests, holdAnswer, lineFor, prepareAnswer, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { noteState, resetVisitKey } from '../public/app/visit-key.js';
import { W13, w12, w12First, w31 } from '../public/app/view-held.js';
import { CONFIRM, W11, answeringChanged, resetCardState, useAnswering, w30 } from '../public/app/view-confirm.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';

// Piece 7's card, watched: the router's draws are counted through the card slot's beforeDraw, and the card's own
// redraws through each open view's `redraw`. Every other export of view-confirm.js is the real one.
const seen = vi.hoisted(() => {
  const s = { draws: 0, redraws: 0 };
  const watched = new WeakSet<object>();
  const watch = (v: any) => {
    if (v === null || typeof v !== 'object' || watched.has(v)) return;
    watched.add(v);
    let fn: unknown = v.redraw;
    Object.defineProperty(v, 'redraw', {
      configurable: true,
      enumerable: true,
      get: () =>
        typeof fn === 'function'
          ? () => {
              s.redraws++;
              return (fn as () => void)();
            }
          : fn,
      set: (next: unknown) => {
        fn = next;
      },
    });
  };
  return { s, watch };
});
vi.mock('../public/app/view-confirm.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../public/app/view-confirm.js')>();
  return {
    ...real,
    beginDraw: (state: Parameters<typeof real.beginDraw>[0]) => {
      seen.s.draws++;
      return real.beginDraw(state);
    },
    openView: (...args: Parameters<typeof real.openView>) => {
      const v = real.openView(...args);
      seen.watch(v);
      return v;
    },
  };
});


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const ASKED = '/api/answers/held';
const COORDINATOR = exampleDisplayV2.vocab.coordinator;

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
/** Listeners added to window and document, to take off again. */
const added: [EventTarget, string, any][] = [];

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
const rows = () => app().querySelector('.answer-rows') as HTMLElement;
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  b!.dispatchEvent(new Event('click', { bubbles: true }));
};
const buttonIn = (root: Element, label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label);
const confirms = (root: Element) => [...root.querySelectorAll('button')].filter((b) => (b.textContent ?? '').startsWith('Confirm'));
const confirmIn = (root: Element) => [...root.querySelectorAll('button.confirm')][0] as HTMLButtonElement | undefined;
const sends = () => net.calls.filter((c) => c.url === '/api/answers');
const count = (log: string[], name: string) => log.filter((l) => l === name).length;
const entries = () => heldEntriesForTests().map((e) => [e.id, e.state]);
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
/** A post that gives one answer to every call, and counts them: page-answer-prepare.test.ts's `answers`, as 8a fakes the ids route. */
const answers = (status: number, body: unknown) => vi.fn(async (_path: string, _body: object) => ({ status, body }));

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
  resetVisitKey();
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
  resetVisitKey();
  unload();
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(MODES)("piece 7's card against the real hold, $mode", (m) => {
  let f: Awaited<ReturnType<typeof fakeDeps>>;
  /** The hold's change call: piece 7's own, watched. */
  let changes: ReturnType<typeof vi.fn>;
  let fresh = 0;
  const full = (n: number, item = ITEM) => fullPreparedFor(itemById(item), m, n);
  const asks = () => count(f.log, 'prepareAnswer');

  /** Piece 7's fakes, its card giving through holdAnswer and drawing lineFor, and the hold with its own fakes. */
  const plug = async (prepareAnswers: unknown[]) => {
    f = await fakeDeps({
      current: { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers,
      signs: Array.from({ length: 8 }, () => SIG),
    });
    useAnswering({ ...f.deps, give: holdAnswer, lineFor });
    changes = vi.fn(answeringChanged);
    useHold({ fetcher: net.fetcher, visitKey: f.deps.visitKey, answeringChanged: changes });
  };
  /** Loads the page on the hash with the card and the hold slots only. */
  const open = async (hash: string) => {
    await go(hash);
    const r = await load(loader, () => {}, [{}, cardSlot, {}, holdSlot, {}, {}]);
    await advance(0);
    return r;
  };
  /** A refresh of /api/state whose state differs, so the router draws. */
  const refreshed = async (r: { refresh: () => Promise<void> }) => {
    fresh++;
    stateNow = { ...onState(m), receivedAt: `2026-12-02T11:${String(30 + fresh).padStart(2, '0')}:00Z` };
    await r.refresh();
    await advance(0);
  };
  /** On a tap card: Confirm, past the guard. */
  const confirmYes = async () => {
    await advance(600);
    press(confirmIn(rows()));
    await advance(0);
  };

  beforeEach(() => {
    fresh = 0;
    stateNow = onState(m);
  });

  it('a held answer withholds Confirm on its card, also on a view opened afresh', async () => {
    await plug([full(1), full(2)]);
    await open('#/item/v2-tap');
    await confirmYes();
    expect(f.log).toContain('sign:h1-proposed');
    // Sent at Confirm, and held at the site for its minute.
    expect(entries()).toEqual([[ID(1), 'atSite']]);
    const sheet = () => app().querySelector('article.sheet') as HTMLElement;
    const line = rows().querySelector('.held-line');
    expect(line?.textContent).toBe(w12(60));
    expect(confirms(sheet())).toEqual([]);
    expect(asks()).toBe(1);
    await go('#/list');
    await go('#/item/v2-tap');
    // The view is opened afresh: it made its own ids ask.
    expect(asks()).toBe(2);
    expect(sheet().getAttribute('data-item')).toBe(ITEM);
    const again = rows().querySelector('.held-line');
    expect(again).toBe(lineFor(ITEM)!.line);
    expect(again?.textContent).toBe(w12(60));
    expect(confirms(sheet())).toEqual([]);
  });

  it('no ids ask while held, however many seconds tick', async () => {
    await plug([full(1), full(2), full(3)]);
    const r = await open('#/item/v2-tap');
    await confirmYes();
    expect(entries()).toEqual([[ID(1), 'atSite']]);
    const heldAt = heldEntriesForTests()[0]!.heldAt;
    const line = lineFor(ITEM)!.line;
    const asked = asks();
    const draws = seen.s.draws;
    const redraws = seen.s.redraws;
    await advance(10_000);
    await refreshed(r);
    await advance(10_000);
    await go('#/list');
    await go('#/item/v2-tap');
    await advance(10_000);
    await refreshed(r);
    await advance(10_000);
    await refreshed(r);
    await advance(heldAt + 59_000 - Date.now());
    expect(Date.now()).toBe(heldAt + 59_000);
    // Only the reopened view's own ask.
    expect(asks() - asked).toBe(1);
    expect(entries()).toEqual([[ID(1), 'atSite']]);
    // The one send was made at Confirm, and none since.
    expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1)]);
    const drawn = rows().querySelector('.held-line');
    expect(drawn).toBe(line);
    expect(drawn?.textContent).toBe(w12(1));
    expect(confirms(app())).toEqual([]);
    const routerDraws = seen.s.draws - draws;
    const cardRedraws = seen.s.redraws - redraws;
    expect(routerDraws).toBeGreaterThanOrEqual(5);
    expect(cardRedraws).toBeLessThanOrEqual(routerDraws);
  });

  it('one Undo, one fresh ids ask, however many redraws follow', async () => {
    await plug([full(1), full(2)]);
    const r = await open('#/item/v2-tap');
    await confirmYes();
    expect(entries()).toEqual([[ID(1), 'atSite']]);
    await advance(600);
    const asked = asks();
    changes.mockClear();
    // Held at the site: Undo asks the site to withdraw it, and W13 is drawn when the site says withdrawn.
    press(rows().querySelector('.held-line button'));
    await advance(0);
    expect(entries()).toEqual([[ID(1), 'undone']]);
    const w13 = rows().querySelector('.held-line');
    expect(w13?.textContent).toBe(W13);
    expect(lineFor(ITEM)!.line).toBe(w13);
    expect(lineFor(ITEM)!.confirm).toBe(true);
    expect(confirmIn(rows())).toBeDefined();
    expect(asks() - asked).toBe(1);
    const t = Date.now();
    await advance(2_000);
    await refreshed(r);
    expect(await holdAnswer(signedFor(itemById(OTHER), 'proposed', m, 3))).toEqual({ ok: true });
    await advance(0);
    await advance(2_000);
    await refreshed(r);
    // A second Confirm on the same item would be told busy while the first is held at the site: another item takes it.
    expect(await holdAnswer(signedFor(itemById('v2-check'), 'proposed', m, 4))).toEqual({ ok: true });
    await advance(0);
    await advance(2_000);
    await refreshed(r);
    await advance(t + 10_000 - Date.now());
    // The Undo's change calls (cancelling, W13, the withdraw's end: three) and the two other holds' (held, sending, held
    // at the site: three each), no more: lineFor itself calls none.
    expect(changes).toHaveBeenCalledTimes(9);
    expect(asks() - asked).toBe(1);
    // The same node and the same confirm on every call and every draw, for one state.
    expect(rows().querySelector('.held-line')).toBe(w13);
    expect(lineFor(ITEM)!.line).toBe(w13);
    expect(lineFor(ITEM)!.confirm).toBe(true);
    const at = f.log.length;
    await confirmYes();
    expect(f.log.slice(at).filter((l) => l.startsWith('sign:'))).toEqual(['sign:h2-proposed']);
    expect(heldEntriesForTests().filter((e) => e.item === ITEM).map((e) => [e.id, e.state])).toEqual([
      [ID(1), 'undone'],
      [ID(2), 'atSite'],
    ]);
    expect(asks() - asked).toBe(1);
  });

  it('the run moves on, and the card left keeps its W12 and Undo', async () => {
    await plug([full(1)]);
    await open('#/run/v2-tap');
    await advance(600);
    const next = app().querySelector('a.run-next')!.getAttribute('href');
    press(confirmIn(rows()));
    const moved = hashChanged();
    await advance(0);
    await moved;
    await advance(0);
    expect(location.hash).toBe(next);
    expect(app().querySelector('.run-card')?.getAttribute('data-item') ?? null).not.toBe(ITEM);
    expect(entries()).toEqual([[ID(1), 'atSite']]);
    expect(strips()).toHaveLength(1);
    expect(strips()[0]!.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 60 sUndo');
    await go('#/run/v2-tap');
    expect(app().querySelector('.run-card')!.getAttribute('data-item')).toBe(ITEM);
    const line = rows().querySelector('.held-line') as HTMLElement;
    expect(line.textContent).toBe(w12(60));
    expect(line).toBe(lineFor(ITEM)!.line);
    expect(confirms(rows())).toEqual([]);
    await advance(600);
    press(buttonIn(line, 'Undo'));
    await advance(0);
    expect(entries()).toEqual([[ID(1), 'undone']]);
    expect(rows().querySelector('.held-line')?.textContent).toBe(W13);
    expect(confirmIn(rows())).toBeDefined();
    await advance(120_000);
    // The one send was made at Confirm and withdrawn by the Undo; nothing is sent after it.
    expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1)]);
    expect(entries()).toEqual([[ID(1), 'undone']]);
  });

  it("after the send, a fresh view's ids ask meets the live answer", async () => {
    await plug([full(1), { error: 'live' }]);
    await open('#/item/v2-tap');
    await confirmYes();
    expect(entries()).toEqual([[ID(1), 'atSite']]);
    await advance(60_000);
    expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1)]);
    expect(entries()).toEqual([[ID(1), 'sent']]);
    expect(asks()).toBe(1);
    await go('#/list');
    await go('#/item/v2-tap');
    expect(asks()).toBe(2);
    const live = rows().querySelector('.live-line');
    expect(live?.textContent).toBe(w30(null, COORDINATOR, new Date()));
    // This piece drew none.
    expect(lineFor(ITEM)).toBeNull();
    expect(app().querySelector('.held-line')).toBeNull();
    expect(strips()).toEqual([]);
    expect(confirms(app())).toEqual([]);
  });

  it("a held answer's send refused ended: the key dropped, W11 drawn, Confirm back", async () => {
    net.answers.push({ status: 409, body: { error: 'ended' } });
    await plug([full(1), full(2)]);
    const r = await open('#/item/v2-tap');
    const asked = asks();
    const at = f.log.length;
    // Refused at once: the send is made at Confirm.
    await confirmYes();
    expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1)]);
    await advance(60_000);
    expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1)]);
    expect(entries()).toEqual([[ID(1), 'refused']]);
    expect(f.log.slice(at).filter((l) => l === 'drop:ended' || l === 'prepareAnswer')).toEqual(['drop:ended', 'prepareAnswer']);
    const line = rows().querySelector('.held-line');
    expect(line?.textContent).toBe(`${W11} Dismiss`);
    expect(rows().textContent!.split(W11)).toHaveLength(2);
    expect(confirmIn(rows())).toBeDefined();
    expect(asks() - asked).toBe(1);
    for (let i = 0; i < 3; i++) {
      await advance(1_000);
      await refreshed(r);
    }
    expect(asks() - asked).toBe(1);
    expect(rows().querySelector('.held-line')).toBe(line);
    expect(confirmIn(rows())).toBeDefined();
  });

  it('W31 on the card keeps Confirm', async () => {
    net.held.push({ status: 200, body: { held: [] } });
    await plug([full(1)]);
    const offer = offers(itemById(ITEM)).find((o) => o.key === 'proposed')!;
    expect(await heldPut({ id: ID(50), item: ITEM, choice: 'proposed', text: offer.text, at: T0.getTime() - 200_000, state: 'held' })).toBe(true);
    await open('#/item/v2-tap');
    await advance(0);
    expect(net.calls.filter((c) => c.url === ASKED).map((c) => c.body.ids)).toEqual([[ID(50)]]);
    const line = rows().querySelector('.held-line');
    expect(line?.textContent).toBe(w31(COORDINATOR));
    expect(lineFor(ITEM)!.line).toBe(line);
    expect(lineFor(ITEM)!.confirm).toBe(true);
    const confirm = confirmIn(rows());
    expect(confirm).toBeDefined();
    expect(confirm!.disabled).toBe(false);
  });

  it("8a's real prepareAnswer result is what holdAnswer reads", async () => {
    await plug([]);
    noteState({ answering: { mode: m.mode } });
    const route = { answer: ID(7), day: '2026-12-03', builtFrom: 'c'.repeat(40), rpId: HOST };
    const post = answers(201, route);
    const r = (await prepareAnswer(ITEM, exampleDisplayV2, post, webcryptoSha256)) as any;
    expect(post.mock.calls.map((c) => [c[0], c[1]])).toEqual([['/api/answers/ids', { item: ITEM }]]);
    expect(r.error).toBeUndefined();
    expect(r.id).toBe(ID(7));
    expect(r.kind).toBe(m.tap);
    const worked = await rev(exampleDisplayV2.project.id, ITEM, itemById(ITEM).fields, webcryptoSha256);
    expect(r.rev).toBe(worked);
    const offer = offers(itemById(ITEM)).find((o) => o.key === 'proposed')!;
    expect(await holdAnswer({ item: ITEM, answer: r, key: 'proposed', session: ID(900), signature: SIG })).toEqual({ ok: true });
    await advance(0);
    expect(entries()).toEqual([[ID(7), 'atSite']]);
    const body = { answer: { id: ID(7), item: ITEM, kind: m.tap, choice: offer.choice, text: offer.text, rev: worked, session: ID(900), signature: SIG } };
    // Sent at Confirm, once; nothing more at the minute's end.
    expect(sends().map((c) => c.body)).toEqual([body]);
    await advance(60_000);
    expect(sends().map((c) => c.body)).toEqual([body]);
  });

  it('the double tap that holds an answer does not undo it', async () => {
    await plug([full(1)]);
    await open('#/item/v2-tap');
    await confirmYes();
    expect(entries()).toEqual([[ID(1), 'atSite']]);
    const heldAt = heldEntriesForTests()[0]!.heldAt;
    expect(Date.now()).toBe(heldAt);
    expect(strips()).toEqual([]);
    await advance(599);
    press(rows().querySelector('.held-line button'));
    await advance(0);
    expect(entries()).toEqual([[ID(1), 'atSite']]);
    expect(strips()).toEqual([]);
    expect(rows().querySelector('.held-line')?.textContent).toBe(w12(60));
    expect(asks()).toBe(1);
    await advance(60_000 - 599);
    expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1)]);
  });
});
