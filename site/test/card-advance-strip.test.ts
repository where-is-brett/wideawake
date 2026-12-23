// @vitest-environment happy-dom
// Card advance: the strip's one transient line (held, Sent, Undone), its priority read, its guard, no role.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { STRIP_UNDONE_MS, heldEntriesForTests, holdAnswer, lineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { W13, w12First } from '../public/app/view-held.js';
import { W14 } from '../public/app/view-answers.js';
import { answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';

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
/** The item of the card or sheet drawn, from the page itself. */
const drawnItem = () => app().querySelector('[data-item]')?.getAttribute('data-item') ?? null;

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

describe.each(MODES)('the strip, $mode', (m) => {
  /** The hold with the test's fakes. */
  const holdFakes = () => {
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn(answeringChanged) });
  };
  /** Piece 7's card plugged with its fakes, giving through holdAnswer and drawing lineFor. */
  const plugCard = async (items: string[]) => {
    const f = await fakeDeps({
      current: { session: ID(900), mode: m.mode, until: m.until },
      prepareAnswers: items.map((id, i) => fullPreparedFor(itemById(id), m, i + 1)),
      signs: items.map(() => SIG),
    });
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
    useAnswering(f.deps);
  };
  const holdApi = (n: number, item = ITEM) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));
  /** The page on `#/`, the hold on and the card plugged. */
  const start = async () => {
    holdFakes();
    await plugCard([ITEM, OTHER]);
    const r = await load(loader, () => {}, withHold());
    await advance(0);
    return r;
  };
  /** A refresh of /api/state to `next`, which differs so the router draws. */
  let fresh = 0;
  const refreshTo = async (r: { refresh: () => Promise<void> }, next: any) => {
    fresh++;
    stateNow = { ...next, receivedAt: `2026-12-02T11:${String(30 + fresh).padStart(2, '0')}:00Z` };
    await r.refresh();
    await advance(0);
  };

  beforeEach(() => {
    fresh = 0;
    stateNow = onState(m);
  });

  it("on the item's chat screen the strip shows", async () => {
    stateNow = { ...onState(m), chat: true, chats: {} };
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(0);
    await go('#/chat/v2-tap');
    expect(app().querySelector('article.sheet.chat')?.getAttribute('data-item')).toBe(ITEM);
    // No held line is drawn on the chat, so the strip's Undo is the only one reachable here.
    expect(app().querySelector('.held-line')).toBeNull();
    expect(texts()).toEqual(['Sending "No, email only." in 60 sUndo']);
  });

  it("answering off then on again: the strip's Undo is guarded afresh", async () => {
    const r = await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(5_000);
    expect(texts()).toEqual(['Sending "No, email only." for "Should the form ask for a phone number?" in 55 sUndo']);
    await refreshTo(r, answeringState({ answering: null }));
    await advance(2_000);
    expect(strips()).toEqual([]);
    await refreshTo(r, onState(m));
    expect(texts()).toHaveLength(1);
    press(stripUndo());
    await advance(0);
    // Confirm sent it at once: held at the site, drawn as held.
    expect(states()).toEqual([[ITEM, 'atSite']]);
    await advance(598);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite']]);
    await advance(2);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone']]);
  });

  it("a line Undo leaves the strip's W13 timer alone", async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(5_000);
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    await go('#/item/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite'], [OTHER, 'undone']]);
    expect(texts()).toEqual([W13]);
    await advance(1_000);
    press(buttonIn(app().querySelector('.answer-rows .held-line')!, 'Undo'));
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone'], [OTHER, 'undone']]);
    expect(texts()).toEqual([W13]);
    await advance(STRIP_UNDONE_MS - 1_000 - 1);
    expect(texts()).toEqual([W13]);
    await advance(1);
    expect(strips()).toEqual([]);
  });

  it('strip shows Sent for 3 s after a 201, then nothing', async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(0);
    expect(texts()).toEqual(['Sending "No, email only." for "Should the form ask for a phone number?" in 60 sUndo']);
    await advance(60_000);
    expect(sends()).toHaveLength(1);
    expect(texts()).toEqual([W14.sent]);
    await advance(STRIP_UNDONE_MS - 1);
    expect(texts()).toEqual([W14.sent]);
    await advance(1);
    expect(strips()).toEqual([]);
  });

  it("an older answer's Sent never covers a running hold", async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(5_000);
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    await advance(0);
    const later = strips()[0]!;
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 60 sUndo1 more can still be undone']);
    await advance(55_000);
    expect(states()).toEqual([[ITEM, 'sent'], [OTHER, 'atSite']]);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 5 sUndo']);
    expect(strips()[0]).toBe(later);
    await advance(STRIP_UNDONE_MS - 1);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 3 sUndo']);
    expect(strips()[0]).toBe(later);
  });

  it('after the earlier is sent by its timer, the later hold keeps the strip, its Undo and its count, and the line is spoken once', async () => {
    resetAnnouncerForTests();
    /** Every text the announcer's region stood at, in order, sampled each 50 ms (each write stands longer). */
    const seen: string[] = [];
    const sample = () => {
      const now = document.body.querySelector('[aria-live]')?.textContent ?? '';
      if (seen.length === 0 || seen[seen.length - 1] !== now) seen.push(now);
    };
    const watch = async (ms: number) => {
      for (let t = 0; t < ms; t += 50) {
        sample();
        await advance(Math.min(50, ms - t));
      }
      sample();
    };
    const heard = () => seen.filter((x) => x !== '');
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await watch(10_000);
    // The second answer is held while the first still runs: the strip moves to it.
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite'], [OTHER, 'atSite']]);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 60 sUndo1 more can still be undone']);
    // The first answer's minute ends: it is Sent. Each Confirm sent its answer at once, and nothing else is sent.
    await watch(50_000);
    expect(states()).toEqual([[ITEM, 'sent'], [OTHER, 'atSite']]);
    expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1), ID(2)]);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 10 sUndo']);
    expect(strips()).toHaveLength(1);
    await watch(STRIP_UNDONE_MS - 1);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 8 sUndo']);
    expect(strips()).toHaveLength(1);
    // Spoken through the announcer: each hold's line once, the later's line once and never again when the earlier is
    // sent, and no Sent for the earlier, which is not the latest.
    expect(heard()).toEqual([w12First(60), w12First(60)]);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'sent'], [OTHER, 'undone']]);
    // The entry undone from the strip takes the strip for W13's time.
    expect(texts()).toEqual([W13]);
    await advance(STRIP_UNDONE_MS);
    expect(strips()).toEqual([]);
  });

  /** Two answers: the earlier is sent by its timer while the later still runs; the later holds the strip. */
  const earlierOnStrip = async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(10_000);
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    await advance(50_000);
    expect(states()).toEqual([[ITEM, 'sent'], [OTHER, 'atSite']]);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 10 sUndo']);
    await advance(600);
  };

  it('when the newest becomes held the strip moves to it in the same draw, and the earlier hold keeps counting and is sent at its own 60 s', async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(5_000);
    const first = strips()[0]!;
    expect(first.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 55 sUndo');
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    // No advance: the draw that made the newest held is the one that moved the strip.
    expect(strips()).toHaveLength(1);
    expect(strips()[0]).not.toBe(first);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 60 sUndo1 more can still be undone']);
    await advance(54_999);
    // Each Confirm sent its answer at once; the earlier is still held at the site, a millisecond short of its minute.
    expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1), ID(2)]);
    expect(states()).toEqual([[ITEM, 'atSite'], [OTHER, 'atSite']]);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 6 sUndo1 more can still be undone']);
    await advance(1);
    // At its own 60 s the earlier one is Sent, and nothing more is sent.
    expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1), ID(2)]);
    expect(states()).toEqual([[ITEM, 'sent'], [OTHER, 'atSite']]);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 5 sUndo']);
  });

  it('undo of the later hold from the strip, once the earlier is sent, shows W13 there', async () => {
    await earlierOnStrip();
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'sent'], [OTHER, 'undone']]);
    expect(texts()).toEqual([W13]);
    await advance(STRIP_UNDONE_MS - 1);
    expect(texts()).toEqual([W13]);
    await advance(1);
    expect(strips()).toEqual([]);
  });

  it("a newer hold's Undo is reachable again after W13 clears", async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(texts()).toEqual([W13]);
    await advance(1_000);
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    await advance(0);
    expect(texts()).toEqual([`${W13}1 more can still be undone`]);
    await advance(STRIP_UNDONE_MS - 1_000);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 58 sUndo']);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone'], [OTHER, 'atSite']]);
    await advance(598);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone'], [OTHER, 'atSite']]);
    await advance(2);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone'], [OTHER, 'undone']]);
  });

  it("W13 for the later entry, once the earlier is sent, never hides a newer hold's Undo for longer than W13's own time", async () => {
    await earlierOnStrip();
    press(stripUndo());
    await advance(0);
    expect(texts()).toEqual([W13]);
    await advance(1_000);
    expect(await holdApi(3, OTHER)).toEqual({ ok: true });
    await advance(0);
    expect(texts()).toEqual([`${W13}1 more can still be undone`]);
    await advance(STRIP_UNDONE_MS - 1_001);
    expect(texts()).toEqual([`${W13}1 more can still be undone`]);
    await advance(1);
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain('Sending "Green" for "Which colour for the submit button?" in');
    expect(buttonIn(strips()[0]!, 'Undo')).toBeDefined();
  });

  it('a card-line Undo puts no W13 on the strip', async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await go('#/run/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    await advance(600);
    const line = app().querySelector('.answer-rows .held-line')!;
    expect(line.textContent).toContain('Sending in');
    press(buttonIn(line, 'Undo'));
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone']]);
    expect(strips()).toEqual([]);
    await go('#/');
    expect(strips()).toEqual([]);
    await advance(STRIP_UNDONE_MS);
    expect(strips()).toEqual([]);
    await advance(120_000);
    // Confirm sent it at once; nothing is sent after the Undo.
    expect(sends().map((c) => c.body.answer.id)).toEqual([ID(1)]);
  });

  it('slow write: the strip Undo is refused for 600 ms from its appearing', async () => {
    await start();
    const release = idb.stallNext();
    const writing = holdApi(1);
    await advance(2_000);
    expect(states()).toEqual([[ITEM, 'writing']]);
    expect(strips()).toEqual([]);
    release();
    expect(await writing).toEqual({ ok: true });
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite']]);
    expect(texts()).toHaveLength(1);
    // The answer is 2 s old, but the strip is not: a tap meant for the old strip does nothing.
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite']]);
    await advance(598);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite']]);
    await advance(2);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone']]);
    expect(texts()).toEqual([W13]);
  });

  it('own card hides the strip; leaving it shows the earlier hold, guarded', async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(5_000);
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    await advance(0);
    // He is on the earlier hold's card; the strip is the later one's.
    await go('#/item/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    expect(texts()).toEqual(['Sending "Green" for "Which colour for the submit button?" in 60 sUndo']);
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite'], [OTHER, 'undone']]);
    expect(texts()).toEqual([W13]);
    await advance(STRIP_UNDONE_MS);
    // The earlier hold is the one left running, and its card is the one on screen: the card speaks.
    expect(strips()).toEqual([]);
    await go('#/');
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain('Sending "No, email only." for "Should the form ask for a phone number?" in');
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite'], [OTHER, 'undone']]);
    await advance(598);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite'], [OTHER, 'undone']]);
    await advance(2);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone'], [OTHER, 'undone']]);
  });

  it("the strip's Undo is guarded again after the strip was hidden on its own card and shown again", async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(5_000);
    expect(texts()).toHaveLength(1);
    await go('#/run/v2-tap');
    expect(drawnItem()).toBe(ITEM);
    expect(strips()).toEqual([]);
    await advance(2_000);
    await go('#/');
    expect(texts()).toHaveLength(1);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite']]);
    await advance(598);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'atSite']]);
    await advance(2);
    press(stripUndo());
    await advance(0);
    expect(states()).toEqual([[ITEM, 'undone']]);
  });

  describe.each([
    ['held', 'a held answer'],
    ['undone', 'W13 after an Undo on the strip, done elsewhere'],
    ['sent', 'a sent answer'],
  ])('no strip on its own item: %s', (kind) => {
    /** The strip's text for the state, away from the item's own screens. */
    const WORD: Record<string, string> = { held: 'Sending "No, email only." for "Should the form ask for a phone number?" in 60 sUndo', undone: W13, sent: W14.sent };
    it.each([
      ['a run card', '#/run/v2-tap'],
      ['a sheet', '#/item/v2-tap'],
    ])('%s', async (_name, screen) => {
      await start();
      expect(await holdApi(1)).toEqual({ ok: true });
      await advance(0);
      if (kind === 'undone') {
        await advance(600);
        press(stripUndo());
        await advance(0);
        expect(states()).toEqual([[ITEM, 'undone']]);
      }
      if (kind === 'sent') {
        await advance(60_000);
        expect(states()).toEqual([[ITEM, 'sent']]);
      }
      const word = WORD[kind]!;
      expect(texts()).toEqual([word]);
      await go(screen);
      expect(drawnItem()).toBe(ITEM);
      expect(strips()).toEqual([]);
      // The strip stays away, however often the page is read, while the item is on screen.
      await advance(1_000);
      expect(strips()).toEqual([]);
      await go('#/');
      expect(texts()).toEqual([kind === 'held' ? 'Sending "No, email only." for "Should the form ask for a phone number?" in 59 sUndo' : word]);
    });
  });

  it('no strip node has a role', async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(0);
    expect(strips()).toHaveLength(1);
    expect(strips()[0]!.hasAttribute('role')).toBe(false);
    expect(strips()[0]!.querySelector('[role]')).toBeNull();
    await advance(600);
    press(stripUndo());
    await advance(0);
    expect(texts()).toEqual([W13]);
    expect(strips()[0]!.hasAttribute('role')).toBe(false);
    await advance(STRIP_UNDONE_MS);
    expect(strips()).toEqual([]);
    expect(await holdApi(2, OTHER)).toEqual({ ok: true });
    await advance(60_000);
    expect(texts()).toEqual([W14.sent]);
    expect(strips()[0]!.hasAttribute('role')).toBe(false);
  });

  it("the strip's text changes in place (the same node, new text)", async () => {
    await start();
    expect(await holdApi(1)).toEqual({ ok: true });
    await advance(0);
    const node = strips()[0]!;
    expect(node.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 60 sUndo');
    await advance(1_000);
    expect(strips()).toEqual([node]);
    expect(node.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 59 sUndo');
    // A router draw does not replace it either: the same node is put back in place.
    window.dispatchEvent(new Event('hashchange'));
    await advance(0);
    await advance(1_000);
    expect(strips()).toEqual([node]);
    expect(node.textContent).toBe('Sending "No, email only." for "Should the form ask for a phone number?" in 58 sUndo');
  });
});
