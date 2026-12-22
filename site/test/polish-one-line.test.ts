// @vitest-environment happy-dom
// Polish: the bar draws one status line. The gate (A6), the order (A13), the sources (A25, A30) and the tones.
// No test here records an answer by pressing Confirm: answers are given through `confirmTap` and the hold harness.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { ANSWERING_ON, HOLD, answeringState, fakeDeps, rejects, setVisibility } from './fake-answering.ts';
import type { FakeOpts } from './fake-answering.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor } from './fake-hold.ts';
import { switchDeps } from './fake-switch.ts';
import { h } from '../public/app/h.js';
import { heldPut, useIdbFactory } from '../public/app/device-key.js';
import {
  addCardLines, checkHeld, heldEntriesForTests, holdAnswer, keepState, lineFor, lineForRefusal, plugAnswering, receiptLineFor, resetCardLines, resetHoldState,
  sendHeld, setCoordinatorForTests, undo, useHold,
} from '../public/app/answer.js';
import { W14 } from '../public/app/view-answers.js';
import { W11, W35, W36, answeringChanged, cardLineOf, confirmFace, confirmTap, gateLineOf, openView, resetCardState, useAnswering, oneLine } from '../public/app/view-confirm.js';
import { W13, W37, w31 } from '../public/app/view-held.js';
import { renderConfirm } from '../public/app/view-confirm.js';
import { renderItem } from '../public/app/view-item.js';
import { renderRun } from '../public/app/view-run.js';
import { W25, plugSwitch, resetSwitchState, switchHeader } from '../public/app/view-switch.js';
import { slot as switchSlot } from '../public/app/slots/switch.js';

// The real timer, kept before the fake clock replaces it: the fake IndexedDB finishes in real time.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);


const NOW = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const SESSION = { session: 's-open', mode: 'on' as const, until: '2026-12-02T23:30:00Z' };
const GATE = 'Made-up gate words';
const HOLDING = 'Made-up holding words';
const LATER = 'Made-up later words';
const COORDINATOR = exampleDisplayV2.vocab.coordinator;
const BLOCKED_TEXT = 'Made-up blocked words';
/** A refusal source that gives a line withholding Confirm for `read-back`. */
const BLOCKED = { lineForRefusal: () => ({ line: h('p', null, BLOCKED_TEXT), confirm: false }) };

type L = { line: Node; confirm: boolean } | null;
const p = (text: string, cls?: string) => h('p', cls === undefined ? null : { class: cls }, text);
const line = (text: string, confirm: boolean, cls?: string): L => ({ line: p(text, cls), confirm });

/** What the made-up gate and the made-up chain give for the item, read when drawn. */
let gate: L = null;
let later: L = null;

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  resetCardState();
  resetCardLines();
  resetHoldState();
  gate = null;
  later = null;
  addCardLines({ lineFor: (item) => (item === ITEM ? gate : null), gate: true });
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  useAnswering(null);
  resetCardState();
  resetCardLines();
  resetHoldState();
  setVisibility('visible');
  vi.useRealTimers();
});

type Kind = 'item' | 'run' | 'confirm';
const KEYS: Record<Kind, string> = { item: 'item:' + ITEM, run: 'run:' + ITEM, confirm: 'confirm:' + ITEM + '/proposed' };

/** Plugs the card, opens its view, draws the screen, and lets the opening asks land and the guard end. */
async function draw(kind: Kind, o: FakeOpts & { state?: any } = {}) {
  const { state: given, ...opts } = o;
  const f = await fakeDeps({ current: SESSION, lineFor: () => later, ...opts });
  useAnswering(f.deps);
  const state = given ?? answeringState();
  const view = openView(state, ITEM, { key: KEYS[kind], from: null })!;
  expect(view).not.toBeNull();
  const node = (kind === 'item' ? renderItem(state, ITEM, NOW) : kind === 'run' ? renderRun(state, ITEM, null, NOW) : renderConfirm(state, ITEM, 'proposed', null)) as HTMLElement;
  app().replaceChildren(node);
  await flush();
  await advance(600);
  return { f, view, node, state };
}

const barOf = (node: Element) => (node.matches('.answer-bar') ? node : (node.querySelector('.answer-bar') ?? node));
const statuses = (node: Element) => [...barOf(node).querySelectorAll('.status-line')];
const statusTexts = (node: Element) => statuses(node).map((s) => s.textContent);
const count = (root: Element, text: string) => (root.textContent ?? '').split(text).length - 1;
const confirmButtons = (node: Element) => [...node.querySelectorAll('.answer-bar button.confirm, button.confirm-this')];
/** A redraw of the open view, as a later change would make. */
const redraw = async () => {
  answeringChanged();
  await flush();
};
const tap = async (view: any, key = 'proposed') => {
  const result = await confirmTap(view, key);
  await flush();
  return result;
};

const CHAINS: [string, L][] = [
  ['W31 (Confirm kept)', line(w31(COORDINATOR), true)],
  ['W13 (Confirm kept)', line(W13, true)],
  ['a refused line (Confirm kept)', line('Made-up refusal words', true)],
  ['W37 (Confirm kept)', line(W37, true)],
  ['Not recorded (Confirm kept)', line('Not recorded: made-up reason', true)],
  ['Sent (Confirm withheld)', line('Sent', false)],
  ['nothing', null],
];

describe('A6: the gate is read on its own', () => {
  for (const kind of ['item', 'run', 'confirm'] as Kind[]) {
    it(`(i) ${kind}: with a gate line, whatever the chain gives, Confirm is not drawn and the gate's words are on screen once`, async () => {
      // A control, so an absence cannot pass on a screen that never draws Confirm.
      const control = await draw(kind);
      expect(confirmButtons(control.node)).toHaveLength(1);
      useAnswering(null);
      resetCardState();
      for (const [name, chain] of CHAINS) {
        gate = line(GATE, false);
        later = chain;
        const { node, view } = await draw(kind);
        expect(confirmFace(view), name).toBe('hidden');
        expect(confirmButtons(node), name).toHaveLength(0);
        expect(count(node, GATE), name).toBe(1);
        if (kind !== 'confirm') expect(barOf(node).textContent, name).toContain(GATE);
        useAnswering(null);
        resetCardState();
      }
    });
  }

  it('(ii) the next draw after the gate gives null: Confirm is drawn again and its words are gone', async () => {
    gate = line(GATE, false);
    const { node, view } = await draw('item');
    expect(confirmButtons(node)).toHaveLength(0);
    expect(count(node, GATE)).toBe(1);
    gate = null;
    await redraw();
    expect(confirmFace(view)).toBe('enabled');
    expect(confirmButtons(node)).toHaveLength(1);
    expect(count(node, GATE)).toBe(0);
  });

  it('a gate source is read on its own, never through the chain the plug builds', async () => {
    gate = line(GATE, false);
    const asked: string[] = [];
    addCardLines({ lineFor: (item) => (asked.push(item), null) });
    plugAnswering({ give: async () => ({ ok: true as const }) });
    expect(gateLineOf(ITEM)?.line.textContent).toBe(GATE);
    expect(gateLineOf('another-item')).toBeNull();
    // The plug's chain asks the source added as a chain source, and never the gate: its line is not in the chain.
    expect(cardLineOf(ITEM)).toBeNull();
    expect(asked).toEqual([ITEM]);
    plugAnswering(null);
  });

  describe('the real switch gate', () => {
    const until = async (cond: () => boolean) => {
      for (;;) {
        await flush();
        if (cond()) return true;
        await new Promise<void>((resolve) => realSetTimeout(resolve, 2));
      }
    };
    const offState = () => answeringState({ answering: { ...ANSWERING_ON, mode: 'off', offOffered: true } });
    beforeEach(async () => {
      resetSwitchState();
      const sw = await switchDeps();
      plugSwitch(sw.deps as any);
      switchSlot.beforeDraw!(offState() as never);
      // The device key's read lands, with no key of this window's own: W25.
      expect(await until(() => (gateLineOf(ITEM)?.line.textContent ?? '') === W25)).toBe(true);
    });
    afterEach(() => {
      plugSwitch(null);
      resetSwitchState();
      useIdbFactory(null);
    });

    for (const kind of ['item', 'run', 'confirm'] as Kind[]) {
      it(`(i) ${kind}: W25 is on screen once and Confirm is not drawn, whatever the chain gives`, async () => {
        for (const [name, chain] of CHAINS) {
          later = chain;
          const { node, view } = await draw(kind, { state: offState() });
          expect(confirmFace(view), name).toBe('hidden');
          expect(confirmButtons(node), name).toHaveLength(0);
          expect(count(node, W25), name).toBe(1);
          if (kind !== 'confirm') expect(barOf(node).textContent, name).toContain(W25);
          useAnswering(null);
          resetCardState();
        }
      });
    }

    it('(ii) once the switch gives null, Confirm is drawn again and W25 is gone', async () => {
      const { node, view } = await draw('item', { state: offState() });
      expect(confirmButtons(node)).toHaveLength(0);
      switchSlot.beforeDraw!(answeringState() as never);
      await redraw();
      expect(gateLineOf(ITEM)).toBeNull();
      expect(confirmFace(view)).toBe('enabled');
      expect(confirmButtons(node)).toHaveLength(1);
      expect(count(node, W25)).toBe(0);
    });

    it('(iii) Home keeps the header\'s own W25, once', () => {
      location.hash = '#/';
      const header = switchHeader(offState() as never) as HTMLElement;
      expect(header).not.toBeNull();
      expect(count(header, W25)).toBe(1);
    });

    it('the switch\'s source is added once: after three draw hooks, one gate read asks it once', () => {
      // The switch's source reads the state's `me` once each time it is asked, so the reads are the asks.
      let reads = 0;
      const counting = () => {
        const state = answeringState();
        const me = state.me;
        Object.defineProperty(state, 'me', { get: () => (reads += 1, me), enumerable: true, configurable: true });
        return state;
      };
      for (let i = 0; i < 3; i++) switchSlot.beforeDraw!(counting() as never);
      reads = 0;
      expect(gateLineOf(ITEM)).toBeNull();
      expect(reads).toBe(1);
    });

    it('W25 is drawn in the tone of trouble', async () => {
      const { node } = await draw('item', { state: offState() });
      expect(statuses(node)).toHaveLength(1);
      expect((statuses(node)[0] as HTMLElement).className).toContain('tone-trouble');
    });
  });
});

describe('A13: the order, one case per adjacent pair', () => {
  it('1 over 2: W30 over the gate', async () => {
    gate = line(GATE, false);
    const state = answeringState({ liveAnswers: [{ item: ITEM, at: '2026-12-02T21:00:00Z' }] });
    const { node } = await draw('item', { state });
    expect(statusTexts(node)).toHaveLength(1);
    expect(statusTexts(node)[0]).toContain('This dashboard holds your answer');
    expect(count(node, GATE)).toBe(0);
  });

  it('2 over 3: the gate over a line that withholds Confirm', async () => {
    gate = line(GATE, false);
    later = line(HOLDING, false);
    const { node } = await draw('item');
    expect(statusTexts(node)).toEqual([GATE]);
  });

  it('3 over 4: a withholding later line over his tap\'s W35', async () => {
    const { node, view } = await draw('item', { gives: [{ error: 'site' }] });
    expect(await tap(view)).toBe('refused');
    expect(view.line).toBe(W35);
    expect(view.lineFrom).toBe('tap');
    expect(statusTexts(node)).toEqual([W35]);
    later = line(HOLDING, false);
    await redraw();
    expect(statusTexts(node)).toEqual([HOLDING]);
  });

  it('3 over 4: a withholding later line over the view\'s own withholding refusal, and the refusal over his tap\'s W35', async () => {
    // The give is refused with a withholding line; the follow-up ids ask from his tap then comes back bad, so the view holds both.
    const { node, view } = await draw('item', { gives: [{ error: 'read-back' }], prepareAnswers: [undefined, { error: 'site' }], ...BLOCKED });
    expect(await tap(view)).toBe('refused');
    expect(view.refusal?.line.textContent).toBe(BLOCKED_TEXT);
    expect(view.refusal?.confirm).toBe(false);
    expect(view.line).toBe(W35);
    expect(view.lineFrom).toBe('tap');
    expect(statusTexts(node)).toEqual([BLOCKED_TEXT]);
    expect(count(barOf(node), BLOCKED_TEXT)).toBe(1);
    expect(count(barOf(node), W35)).toBe(0);
    later = line(HOLDING, false);
    await redraw();
    expect(statusTexts(node)).toEqual([HOLDING]);
  });

  for (const [name, text] of [['W37', W37], ['W31', w31(COORDINATOR)]] as const) {
    it(`3 over 5: the withholding refusal over his tap's W35 and over a later ${name} that keeps Confirm`, async () => {
      const { node, view } = await draw('item', { gives: [{ error: 'read-back' }], prepareAnswers: [undefined, { error: 'site' }], ...BLOCKED });
      expect(await tap(view)).toBe('refused');
      expect(view.line).toBe(W35);
      expect(view.lineFrom).toBe('tap');
      later = line(text, true);
      await redraw();
      expect(statusTexts(node)).toEqual([BLOCKED_TEXT]);
      expect(count(barOf(node), BLOCKED_TEXT)).toBe(1);
      expect(count(barOf(node), W35)).toBe(0);
      expect(count(barOf(node), text)).toBe(0);
    });
  }

  it('4 over 5: his tap\'s W11 over a send in doubt (W37)', async () => {
    const { node, view } = await draw('item', { gives: [{ error: 'ended' }] });
    expect(await tap(view)).toBe('refused');
    expect(view.line).toBe(W11);
    later = line(W37, true);
    await redraw();
    expect(statusTexts(node)).toEqual([W11]);
  });

  it('5 over 6: W37 over the opening\'s W36 (the reviewer\'s F5 case)', async () => {
    later = line(W37, true);
    const { node, view } = await draw('item', { prepareAnswers: [{ error: 'site' }] });
    expect(view.line).toBe(W36);
    expect(view.lineFrom).toBe('open');
    expect(statusTexts(node)).toEqual([W37]);
  });

  it('5 over 6: W31 over the opening\'s W36, and W37 is drawn at step 5', async () => {
    later = line(w31(COORDINATOR), true);
    const { node, view } = await draw('item', { prepareAnswers: [{ error: 'site' }] });
    expect(view.line).toBe(W36);
    expect(statusTexts(node)).toEqual([w31(COORDINATOR)]);
    // Step 5's own order, through the pure draw: W37 over W31 is one line each, and a doubt over the rest.
    const w37 = oneLine(view, line(W37, true), null)!;
    expect(w37.textContent).toBe(W37);
  });

  it('6 over 7: the opening\'s W36 over the rest of the later line', async () => {
    later = line(W13, true);
    const { node, view } = await draw('item', { prepareAnswers: [{ error: 'site' }] });
    expect(view.line).toBe(W36);
    expect(statusTexts(node)).toEqual([W36]);
  });

  it('7: the rest of the later line is drawn when nothing is above it', async () => {
    later = line(W13, true);
    const { node } = await draw('item');
    expect(statusTexts(node)).toEqual([W13]);
  });

  it('the opening refusal that keeps Confirm sits at step 6, over step 7', async () => {
    later = line(W13, true);
    const { node, view } = await draw('item', { gives: [{ error: 'site' }] });
    view.refusal = line('Made-up opening refusal', true);
    await redraw();
    expect(statusTexts(node)).toEqual(['Made-up opening refusal']);
  });
});

describe('one line, the same text, and the empty line', () => {
  it('the reviewer\'s case, red first: two W36 sources are one line', async () => {
    later = line(W36, true);
    const { node, view } = await draw('item', { prepareAnswers: [{ error: 'site' }] });
    expect(view.line).toBe(W36);
    expect(statusTexts(node)).toEqual([W36]);
    expect(count(barOf(node), W36)).toBe(1);
  });

  it('the gate and a withholding line with the same text are one line', async () => {
    gate = line(GATE, false);
    later = line(GATE, false);
    const { node } = await draw('item');
    expect(statusTexts(node)).toEqual([GATE]);
    expect(count(barOf(node), GATE)).toBe(1);
  });

  it('his tap\'s W35 and a later line with the same text are one line', async () => {
    const { node, view } = await draw('item', { gives: [{ error: 'site' }] });
    expect(await tap(view)).toBe('refused');
    later = line(W35, true);
    await redraw();
    expect(statusTexts(node)).toEqual([W35]);
    expect(count(barOf(node), W35)).toBe(1);
  });

  it('an empty gate line is skipped in choosing and still withholds Confirm', async () => {
    gate = { line: document.createDocumentFragment(), confirm: false };
    later = line(LATER, true);
    const { node, view } = await draw('item');
    expect(statusTexts(node)).toEqual([LATER]);
    expect(confirmFace(view)).toBe('hidden');
    expect(confirmButtons(node)).toHaveLength(0);
    later = null;
    await redraw();
    expect(statusTexts(node)).toEqual([]);
    expect(confirmButtons(node)).toHaveLength(0);
  });

  it('an empty later line is skipped too', async () => {
    later = { line: p('   '), confirm: true };
    const { node } = await draw('item');
    expect(statusTexts(node)).toEqual([]);
  });
});

describe('the line\'s source (A25, A30)', () => {
  it('A30: an ask at the card\'s opening that sets W36 is cleared by a good ids ask', async () => {
    const { f, node, view } = await draw('item', { current: null, prepares: [rejects()], prepareAnswers: [HOLD] });
    expect(view.line).toBe(W36);
    expect(view.lineFrom).toBe('open');
    expect(statusTexts(node)).toEqual([W36]);
    f.settle('prepareAnswer');
    await flush();
    expect(view.line).toBeNull();
    expect(statusTexts(node)).toEqual([]);
  });

  it('a good ids ask does not clear a line from his tap', async () => {
    const { node, view } = await draw('item', { gives: [{ error: 'site' }] });
    expect(await tap(view)).toBe('refused');
    expect(view.lineFrom).toBe('tap');
    expect(view.line).toBe(W35);
    expect(statusTexts(node)).toEqual([W35]);
  });

  it('the ids ask from the Undo path passes the opening\'s source: its W35 sits under W37', async () => {
    const { node, view } = await draw('item', { prepareAnswers: [undefined, { error: 'site' }] });
    expect(await tap(view)).toBe('given');
    expect(view.given).toBe(true);
    later = line(W37, true);
    await redraw();
    expect(view.line).toBe(W36);
    expect(view.lineFrom).toBe('open');
    expect(statusTexts(node)).toEqual([W37]);
  });

  it('a refused prepare at his tap carries his tap\'s source', async () => {
    const { node, view } = await draw('item', { current: null, prepares: [{ tag: 'p1' }], starts: [{ error: 'site' }] });
    expect(view.line).toBeNull();
    expect(await tap(view)).toBe('refused');
    expect(view.line).toBe(W36);
    expect(view.lineFrom).toBe('tap');
    expect(statusTexts(node)).toEqual([W36]);
  });

  it('an ask made from his ignored tap carries his tap\'s source: its line sits over a later W37', async () => {
    // A session is current while the card opens, so the opening asks no prepare; then it ends, and his tap finds nothing ready.
    const { f, node, view } = await draw('item', { prepares: [{ error: 'site' }] });
    expect(view.line).toBeNull();
    f.setCurrent(null);
    expect(await tap(view)).toBe('ignored');
    while (view.line === null) await new Promise<void>((r) => setImmediate(r));
    expect(view.line).toBe(W36);
    expect(view.lineFrom).toBe('tap');
    expect(statusTexts(node)).toEqual([W36]);
    later = line(W37, true);
    await redraw();
    expect(view.lineFrom).toBe('tap');
    expect(statusTexts(node)).toEqual([W36]);
  });
});

describe('confirmFace', () => {
  const CASES: [string, (v: any) => void, string][] = [
    ['nothing', () => {}, 'enabled'],
    ['a later line that keeps Confirm', () => (later = line(LATER, true)), 'enabled'],
    ['a later line that withholds it', () => (later = line(LATER, false)), 'hidden'],
    ['a refusal that withholds it', (v) => (v.refusal = line(LATER, false)), 'hidden'],
    ['a refusal that keeps it', (v) => (v.refusal = line(LATER, true)), 'enabled'],
    ['nothing selected', (v) => (v.selected = null), 'disabled'],
    ['a busy view', (v) => (v.busy = true), 'disabled'],
    ['a given view with no line', (v) => (v.given = true), 'hidden'],
    ['a live view', (v) => (v.live = { at: null }), 'hidden'],
  ];
  for (const [name, set, want] of CASES) {
    it(`the same as before with no gate line: ${name}`, async () => {
      const { view } = await draw('item');
      set(view);
      expect(confirmFace(view)).toBe(want);
    });
  }

  it('a gate line withholds Confirm in every one of those cases', async () => {
    for (const [name, set] of CASES) {
      later = null;
      gate = null;
      const { view } = await draw('item');
      set(view);
      gate = line(GATE, false);
      expect(confirmFace(view), name).toBe('hidden');
      useAnswering(null);
      resetCardState();
    }
  });
});

describe('the tones', () => {
  const cls = (n: Node | null) => (n as HTMLElement | null)?.className ?? '';

  it('W35, W36 and W11 on the bar are trouble, and W30 is neutral', async () => {
    const a = await draw('item', { prepareAnswers: [{ error: 'site' }] });
    expect(cls(statuses(a.node)[0]!)).toContain('tone-trouble');
    expect(cls(statuses(a.node)[0]!)).not.toContain('tone-neutral');
    useAnswering(null);
    resetCardState();
    const b = await draw('item', { current: null, prepares: [{ error: 'site' }] });
    expect(b.view.line).toBe(W36);
    expect(cls(statuses(b.node)[0]!)).toContain('tone-trouble');
    useAnswering(null);
    resetCardState();
    const c = await draw('item', { gives: [{ error: 'ended' }] });
    expect(await tap(c.view)).toBe('refused');
    expect(statusTexts(c.node)).toEqual([W11]);
    expect(cls(statuses(c.node)[0]!)).toContain('tone-trouble');
    useAnswering(null);
    resetCardState();
    const d = await draw('item', { state: answeringState({ liveAnswers: [{ item: ITEM, at: '2026-12-02T21:00:00Z' }] }) });
    expect(cls(statuses(d.node)[0]!)).toContain('tone-neutral');
    expect(cls(statuses(d.node)[0]!)).not.toContain('tone-trouble');
  });

  it('the read-back blocked line is trouble', () => {
    keepState(answeringState());
    expect(cls(lineForRefusal(ITEM, 'read-back')!.line)).toContain('tone-trouble');
  });

  it('the receipt\'s Not recorded is trouble, and Done is neutral', () => {
    const row = (item: string, receipt: Record<string, unknown>, id: string) => ({
      id, item, kind: 'tap', choice: 'proposed', text: 'Yes', day: '2026-12-02', at: '2026-12-02T10:00:00Z', sessionFrom: '2026-12-02T09:30:00Z', receipt,
    });
    const receipt = (state: string, reason: string | null = null) => ({ state, commit: state === 'landed' ? 'c'.repeat(40) : null, reason, at: '2026-12-02T10:30:00Z' });
    keepState(answeringState({ yourAnswers: [row(ITEM, receipt('not-recorded', 'too-old'), '00000000000000000000000001'), row('v2-confirm', receipt('landed'), '00000000000000000000000002'), row('v2-session', receipt('picked-up'), '00000000000000000000000003')] }));
    expect(cls(receiptLineFor(ITEM)!.line)).toContain('tone-trouble');
    expect(cls(receiptLineFor('v2-confirm')!.line)).toContain('tone-neutral');
    expect(cls(receiptLineFor('v2-session')!.line)).toContain('tone-neutral');
  });

  describe('the hold\'s lines', () => {
    let net: ReturnType<typeof fakeFetch>;
    const m = MODES[0]!;
    beforeEach(() => {
      useIdbFactory(fakeIdb().factory);
      net = fakeFetch();
      vi.stubGlobal('fetch', net.fetcher);
      useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
      plugAnswering({ give: holdAnswer, lineFor });
      keepState(answeringState());
    });
    afterEach(() => {
      setCoordinatorForTests(null);
      useHold(null);
      plugAnswering(null);
      useIdbFactory(null);
      vi.unstubAllGlobals();
    });

    it('the held line is neutral', async () => {
      expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
      await flush();
      expect(cls(lineFor(ITEM)!.line)).toContain('tone-neutral');
    });

    it('a refused line (W35, W11) is trouble', async () => {
      for (const [word, text] of [['mode', 'Not delivered: the site refused it (the Face ID setting did not match)'], ['ended', W11]] as const) {
        resetHoldState();
        // A fresh store for each case: the earlier case's refusal keeps its record, and it would hold the item busy.
        useIdbFactory(fakeIdb().factory);
        net = fakeFetch();
        vi.stubGlobal('fetch', net.fetcher);
        useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
        net.answers.push({ status: 422, body: { error: word } });
        expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
        await flush();
        await advance(60_000);
        const l = lineFor(ITEM)!;
        expect(l.line.textContent, word).toBe(`${text} Dismiss`);
        expect(cls(l.line), word).toContain('tone-trouble');
      }
    });

    it('the waiting line is neutral and W13 is neutral', async () => {
      // The first send is at the Confirm; its retries at 3, 13 and 43 s fail too, so it is still waiting past the minute.
      for (let i = 0; i < 4; i++) net.answers.push({ status: 500, body: {} });
      expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
      await flush();
      await advance(60_000);
      const l = lineFor(ITEM)!;
      expect(l.line.textContent).toBe('Waiting to send No, email only. Cancel');
      expect(cls(l.line)).toContain('tone-neutral');
      // W13: an answer held, then taken back. A fresh store: the waiting answer's record would hold the item busy.
      resetHoldState();
      useIdbFactory(fakeIdb().factory);
      net = fakeFetch();
      vi.stubGlobal('fetch', net.fetcher);
      useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
      expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
      await flush();
      expect(await undo(heldEntriesForTests()[0]!.id, 'line')).toBe(true);
      await flush();
      const w13 = lineFor(ITEM)!;
      expect(w13.line.textContent).toBe(W13);
      expect(cls(w13.line)).toContain('tone-neutral');
    });

    it('W31 is trouble', async () => {
      setCoordinatorForTests(COORDINATOR);
      await heldPut({ id: ID(1), item: ITEM, choice: 'proposed', text: 'Made-up answer', at: Date.now() - 180_000, state: 'held' });
      let done = false;
      void checkHeld().then(() => {
        done = true;
      });
      while (!done) {
        await flush();
        await new Promise<void>((r) => realSetTimeout(r, 2));
      }
      expect(done).toBe(true);
      const l = lineFor(ITEM)!;
      expect(l.line.textContent).toBe(w31(COORDINATOR));
      expect(l.confirm).toBe(true);
      expect(cls(l.line)).toContain('tone-trouble');
    });

    it('Sent is neutral', async () => {
      expect(await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1))).toEqual({ ok: true });
      await flush();
      await advance(60_000);
      expect(heldEntriesForTests().map((e) => e.state)).toEqual(['sent']);
      const l = receiptLineFor(ITEM)!;
      expect(l.line.textContent).toBe(W14.sent);
      expect(l.confirm).toBe(false);
      expect(cls(l.line)).toContain('tone-neutral');
    });
  });
});

describe('the confirmation screen keeps its own lines', () => {
  it('draws the chain\'s line as before, and W36 from the opening, W35 and its own tap lines without a status line', async () => {
    later = line(LATER, true);
    const a = await draw('confirm');
    expect(count(a.node, LATER)).toBe(1);
    expect(a.node.querySelectorAll('.status-line')).toHaveLength(0);
    useAnswering(null);
    resetCardState();
    later = null;
    // W36 from the opening.
    const b = await draw('confirm', { prepareAnswers: [{ error: 'site' }] });
    expect(b.view.line).toBe(W36);
    expect(count(b.node, W36)).toBe(1);
    expect(b.node.querySelectorAll('.status-line')).toHaveLength(0);
    useAnswering(null);
    resetCardState();
    // W35 from his tap: the follow-up ids ask comes back bad after the give is refused.
    const c = await draw('confirm', { gives: [{ error: 'site' }], prepareAnswers: [undefined, { error: 'site' }] });
    expect(await tap(c.view)).toBe('refused');
    expect(c.view.lineFrom).toBe('tap');
    expect(count(c.node, W35)).toBe(1);
    expect(c.node.querySelectorAll('.status-line')).toHaveLength(0);
    useAnswering(null);
    resetCardState();
    // W11 from his tap.
    const d = await draw('confirm', { gives: [{ error: 'ended' }] });
    expect(await tap(d.view)).toBe('refused');
    expect(count(d.node, W11)).toBe(1);
    expect(d.node.querySelectorAll('.status-line')).toHaveLength(0);
    useAnswering(null);
    resetCardState();
    // W36 from his tap.
    const e = await draw('confirm', { current: null, prepares: [{ tag: 'p1' }], starts: [{ error: 'site' }] });
    expect(await tap(e.view)).toBe('refused');
    expect(count(e.node, W36)).toBe(1);
    expect(e.node.querySelectorAll('.status-line')).toHaveLength(0);
  });
});
