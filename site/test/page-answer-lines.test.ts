// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST } from './answer-chains.ts';
import { click } from './fake-authenticator.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor } from './fake-hold.ts';
import { answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import {
  blockedLine, heldEntriesForTests, holdAnswer, keepState, lineFor, lineForRefusal, plugAnswering, receiptLineFor, resetCardLines,
  resetHoldState, sendHeld, useHold, addCardLines,
} from '../public/app/answer.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { W35, cardLineOf, confirmFace, confirmTap, openView, resetCardState, showFace, useAnswering } from '../public/app/view-confirm.js';

const ov = vi.hoisted(() => ({
  trace: [] as string[],
}));

// Piece 7's plug, watched: the last calls given to useAnswering are kept; every call is the real one.
const plugged = vi.hoisted(() => ({ deps: null as any }));
vi.mock('../public/app/view-confirm.js', async (original) => {
  const real = await original<typeof import('../public/app/view-confirm.js')>();
  return {
    ...real,
    useAnswering: (d: Parameters<typeof real.useAnswering>[0]) => {
      plugged.deps = d;
      return real.useAnswering(d);
    },
  };
});


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const ON = MODES[0]!;
const BLOCKED = "Not delivered: the site cannot take an answer to this item. Answer in the coordinator's session.";
const TOO_OLD = 'Not delivered: too old: please answer again. The coordinator will tell you which answer was recorded.';
const SESSION_ON = { session: ID(900), mode: 'on' as const, from: '2026-12-02T21:00:00Z', until: ON.until };

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** A card line as its text and its Confirm, or null. */
const seen = (l: { line: Node; confirm: boolean } | null | undefined) => (l === null || l === undefined ? null : [l.line.textContent, l.confirm]);

const row = (over: Record<string, unknown> = {}) => ({
  id: '00000000000000000000000001',
  item: ITEM,
  kind: 'tap',
  choice: 'proposed',
  text: 'Yes',
  day: '2026-12-02',
  at: '2026-12-02T10:00:00Z',
  sessionFrom: '2026-12-02T09:30:00Z',
  receipt: null,
  ...over,
});
const receipt = (state: string, reason: string | null = null) => ({ state, commit: state === 'landed' ? 'c'.repeat(40) : null, reason, at: '2026-12-02T11:00:00Z' });

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
const added: [EventTarget, string, any][] = [];

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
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
  ov.trace.length = 0;
  plugged.deps = null;
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetVisitKey();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch({ trace: ov.trace });
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(async () => {
  // Every fetch left unanswered is answered, so a send still running ends here and no later case meets it.
  for (let i = 0; i < net.calls.length; i++) net.release(i);
  for (let i = 0; i < 5; i++) await flush();
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('the words', () => {
  it("the blocked line, character for character", () => {
    expect(blockedLine("the coordinator's session")).toBe(BLOCKED);
  });
});

describe('the card lines', () => {
  it("8b's line wins; else the receipt line decides Confirm", () => {
    const mine = { line: h('p', null, 'held here'), confirm: false };
    let given: { line: Node; confirm: boolean } | null = mine;
    plugAnswering({ give: async () => ({ ok: true as const }), lineFor: () => given });
    keepState(answeringState({ yourAnswers: [row({ receipt: receipt('picked-up') })] }));
    expect(cardLineOf(ITEM)).toBe(mine);
    given = null;
    expect(seen(cardLineOf(ITEM))).toEqual(['Picked up', false]);
    keepState(answeringState({ yourAnswers: [row({ receipt: receipt('not-recorded', 'too-old') })] }));
    expect(seen(cardLineOf(ITEM))).toEqual([`${TOO_OLD} Dismiss`, true]);
    keepState(answeringState({ yourAnswers: [row({ receipt: receipt('landed') })] }));
    expect(seen(cardLineOf(ITEM))).toEqual([`Done ${'c'.repeat(40)}`, false]);
    keepState(answeringState({ yourAnswers: [row()] }));
    expect(seen(cardLineOf(ITEM))).toEqual(['Sent', false]);
    // the newest entry for the item decides
    keepState(answeringState({ yourAnswers: [row({ receipt: receipt('picked-up') }), row({ id: '00000000000000000000000002', at: '2026-12-02T11:00:00Z', receipt: receipt('not-recorded', 'too-old') })] }));
    expect(seen(cardLineOf(ITEM))).toEqual([`${TOO_OLD} Dismiss`, true]);
    // no entry for the item, and answering off: none
    keepState(answeringState({ yourAnswers: [row({ item: 'v2-confirm', receipt: receipt('picked-up') })] }));
    expect(cardLineOf(ITEM)).toBeNull();
    expect(receiptLineFor(ITEM)).toBeNull();
    keepState(answeringState({ answering: null, yourAnswers: [row({ receipt: receipt('picked-up') })] }));
    expect(receiptLineFor(ITEM)).toBeNull();
  });

  it('the plug carries lineForRefusal', () => {
    plugAnswering({ give: async () => ({ ok: true as const }), lineFor: () => null });
    keepState(answeringState({ yourAnswers: [row({ receipt: receipt('picked-up') })] }));
    const d = plugged.deps;
    expect(seen(d.lineForRefusal(ITEM, 'read-back'))).toEqual([BLOCKED, false]);
    expect(d.lineForRefusal(ITEM, 'mode')).toBeNull();
    expect(seen(d.lineFor(ITEM))).toEqual(['Picked up', false]);
    // this module's own, directly: no vocabulary, no line
    expect(seen(lineForRefusal(ITEM, 'read-back'))).toEqual([BLOCKED, false]);
    keepState(answeringState({ display: { ...answeringState().display, vocab: undefined } }));
    expect(lineForRefusal(ITEM, 'read-back')).toBeNull();
  });

  it.each([
    ['read-back', true],
    ['mode', false],
  ])('read-back draws the blocked line with no Confirm; any other word draws W35 through piece 7: %s', async (word, blocked) => {
    plugAnswering({ give: async () => ({ ok: true as const }), lineFor: () => null });
    keepState(answeringState());
    const hand = plugged.deps;
    const f = await fakeDeps({ current: SESSION_ON, gives: [{ error: word }], lineFor: hand.lineFor, lineForRefusal: hand.lineForRefusal });
    useAnswering(f.deps);
    const view = openView(answeringState(), ITEM, { key: 'item', from: null })!;
    expect(view).not.toBeNull();
    await flush();
    showFace('face');
    await advance(600);
    let result!: Promise<string>;
    click(document.createElement('button'), () => {
      result = confirmTap(view, 'proposed');
    });
    expect(await result).toBe('refused');
    await flush();
    if (blocked) {
      expect(seen(view.refusal)).toEqual([BLOCKED, false]);
      expect(confirmFace(view)).toBe('hidden');
    } else {
      expect(view.line).toBe(W35);
      expect(view.refusal).toBeNull();
      expect(confirmFace(view)).not.toBe('hidden');
    }
  });

  it.each(MODES)('through the real hold and send, $mode: a 422 read-back, asked about and not held, draws the could-not-store line with Confirm kept; a 422 mode draws W35 with Confirm kept', async (m) => {
    for (const [word, line, kept, error, urls] of [
      ['read-back', 'Not delivered: the site could not store it. Confirm again.', true, 'unstored', ['/api/answers', '/api/answers/held']],
      ['mode', 'Not delivered: the site refused it (the Face ID setting did not match)', true, 'mode', ['/api/answers']],
    ] as const) {
      resetHoldState();
      // A fresh store for each case: the earlier case's refusal keeps its record.
      const store = fakeIdb();
      useIdbFactory(store.factory);
      resetCardLines();
      resetCardState();
      net = fakeFetch({ trace: ov.trace });
      vi.stubGlobal('fetch', net.fetcher);
      net.answers.push({ status: 422, body: { error: word } });
      useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
      plugAnswering({ give: holdAnswer, lineFor });
      keepState(answeringState());
      expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
      await flush();
      // The page sends at the Confirm, as the design does; nothing is sent later.
      expect(net.calls.map((c) => c.url), word).toEqual(urls);
      await advance(59_999);
      expect(net.calls.map((c) => c.url), word).toEqual(urls);
      await advance(1);
      expect(net.calls.map((c) => c.url), word).toEqual(urls);
      expect(heldEntriesForTests().map((e) => [e.id, e.state]), word).toEqual([[ID(1), 'refused']]);
      // The refusal's word is kept with its record, and the body is gone.
      expect(store.dump('held'), word).toEqual([expect.objectContaining({ id: ID(1), state: 'refused', reason: error, body: null })]);
      expect(seen(cardLineOf(ITEM)), word).toEqual([`${line} Dismiss`, kept]);
      const view = openView(answeringState(), ITEM, { key: 'item', from: null })!;
      await flush();
      expect(confirmFace(view) === 'hidden', word).toBe(!kept);
    }
  });
});

describe('later cases 1', () => {
  it.each(MODES)('an entry is withheld only when its own source said confirm false, $mode', async (m) => {
    net.answers.push({ status: 422, body: { error: 'mode' } }, { status: 422, body: { error: 'mode' } });
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
    plugAnswering({ give: holdAnswer, lineFor });
    addCardLines({
      lineForRefusal: (item: string) => ({ line: h('p', null, 'from the source: ' + item), confirm: item !== ITEM }),
    });
    expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
    expect(await holdAnswer(signedFor(itemById('v2-confirm'), 'proposed', m, 2))).toEqual({ ok: true });
    await flush();
    // The due timer sends both, as the design does.
    await advance(60_000);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['refused', 'refused']);
    expect(seen(cardLineOf(ITEM))).toEqual(['from the source: ' + ITEM + ' Dismiss', false]);
    expect(seen(cardLineOf('v2-confirm'))).toEqual(['from the source: v2-confirm Dismiss', true]);
  });

  it("keepState adds its source once, however often it is called", () => {
    plugAnswering({ give: async () => ({ ok: true as const }), lineFor: () => null });
    let reads = 0;
    const state = answeringState();
    Object.defineProperty(state, 'yourAnswers', {
      get: () => {
        reads++;
        return [];
      },
    });
    keepState(state);
    keepState(state);
    keepState(state);
    reads = 0;
    expect(plugged.deps.lineFor(ITEM)).toBeNull();
    // one source asked once: the kept state's list read once
    expect(reads).toBe(1);
  });
});
