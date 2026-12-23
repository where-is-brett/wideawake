// @vitest-environment happy-dom
// The new look's one-tap answers, on the real engine with a made-up plug.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Item } from '../../format/display.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeFetch, fullPreparedFor } from './fake-hold.ts';
import { ANSWERING_ON, HOLD, answeringState, fakeDeps, rejects, setVisibility } from './fake-answering.ts';
import type { FakeOpts } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { holdAnswer, lineFor, resetHoldState, setCoordinatorForTests, useHold } from '../public/app/answer.js';
import {
  UNDO_OFF_WARNING, W11, W35, W36, W_BUSY, answeringChanged, beginDraw, heldFace, openView, resetCardState, useAnswering, w30,
} from '../public/app/view-confirm.js';
import { aboveMoved, placeStrip } from '../public/app/view-held.js';
import { renderItem, resetPageMemory } from '../public/app/view-item.js';
import { renderRun } from '../public/app/view-run.js';
import { offers } from '../public/app/model.js';
import { dressAnswers, freshView } from '../public/app/look/answers.js';

const T0 = new Date('2026-12-02T20:00:00Z');
const SESSION = { session: 's-open', mode: 'on' as const, until: '2026-12-02T23:30:00Z' };
const NONE = 'None of these';
/** W30 with no time, as a live result draws it. */
const HELD_HERE = w30(null, exampleDisplayV2.vocab.coordinator, T0);

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const until = async (label: string, cond: () => boolean) => {
  // By the real clock, which is not faked: a busy machine takes more rounds.
  for (const end = performance.now() + 5000; !cond() && performance.now() < end; ) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((res) => setImmediate(res));
  }
  expect(cond(), label).toBe(true);
};

const answers = () => [...app().querySelectorAll<HTMLButtonElement>('.plain-answers button')];
const answer = (key: string) => app().querySelector<HTMLButtonElement>(`.plain-answers button[data-key="${key}"]`)!;
const textOf = (b: Element) => b.querySelector('.option-text')!.textContent;
const marked = () => answers().filter((b) => b.classList.contains('selected')).map((b) => b.dataset.key);
const dead = () => answers().map((b) => b.getAttribute('aria-disabled') === 'true');
const allLive = () => answers().length > 0 && dead().every((d) => !d);
const allDead = () => answers().length > 0 && dead().every((d) => d);
const status = () => app().querySelector('.row-b .status-line')?.textContent ?? null;
const seen = (selector: string) => [...app().querySelectorAll(selector)].filter((n) => !n.closest('[hidden]'));
const tap = (key: string) => click(answer(key), () => {});
const pointer = (target: Element, type: string, x: number, y = 0) =>
  target.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }));
const signs = (log: string[]) => log.filter((l) => l.startsWith('sign:'));
/** A signature is real signing: waited for by its result, then settled once more so that a second one would show. */
const signed = async (log: string[], count = 1) => {
  await until('signed', () => signs(log).length >= count);
  await new Promise((res) => setImmediate(res));
  await flush();
};
/** A pointer event or a click at a time of the test's own. */
const timed = (target: Element, type: string, timeStamp: number, x = 0) => {
  const e = new MouseEvent(type, { clientX: x, bubbles: true });
  Object.defineProperty(e, 'timeStamp', { value: timeStamp });
  target.dispatchEvent(e);
};

type Opts = FakeOpts & { id?: string; over?: Record<string, unknown>; run?: boolean; early?: boolean; redraw?: () => void };

/** Today's card drawn, dressed and in the page, on a fresh fake plug. */
async function card(o: Opts = {}) {
  const id = o.id ?? 'v2-tap';
  const f = await fakeDeps({ current: SESSION, ...o });
  const gives: [any, number | undefined][] = [];
  const inner = f.deps.give;
  f.deps.give = (signed: any, wait?: number) => {
    gives.push([signed, wait]);
    return inner(signed);
  };
  useAnswering(f.deps);
  let state = answeringState({ answering: { ...ANSWERING_ON, undoWait: 10 }, ...(o.over ?? {}) });
  /** What `dressAnswers` is handed to draw the whole screen again. */
  const redraw = vi.fn(o.redraw ?? (() => void draw()));
  const draw = (next: any = state) => {
    state = next;
    beginDraw(state);
    const node = (o.run ? renderRun(state, id, null, new Date(), undefined) : renderItem(state, id, new Date(), undefined)) as HTMLElement;
    const view = openView(state, id, null as never)!;
    dressAnswers(node, state, view, redraw);
    app().replaceChildren(node);
    return { node, view };
  };
  const drawn = draw();
  await flush();
  if (!o.early) await advance(600);
  return { ...f, ...drawn, gives, draw, redraw, id, state: () => state };
}

/** The display with one item changed; `vocab` adds to the display's words. */
function displayWith(id: string, change: (i: Item) => Item, vocab: Record<string, string> = {}) {
  return {
    ...exampleDisplayV2,
    vocab: { ...exampleDisplayV2.vocab, ...vocab },
    items: exampleDisplayV2.items.map((i) => (i.id === id ? change(i) : i)),
  };
}
const withNone = () =>
  displayWith('v2-tap', (i) => ({ ...i, offersNone: true, fields: [...i.fields, { name: 'option', text: NONE }] }), { noneOption: NONE });

/** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
const go = async (hash: string) => {
  const moved = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  location.hash = hash;
  await moved;
};

beforeEach(async () => {
  // A move each way, so that nothing of the row before is still on its way when this one begins.
  await go('#/before');
  await go('#/');
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetCardState();
  resetPageMemory();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  placeStrip(null);
  resetHoldState();
  useHold(null);
  useIdbFactory(null);
  resetCardState();
  resetPageMemory();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setVisibility('visible');
  vi.useRealTimers();
});

describe('what is drawn', () => {
  it('stands right after today\'s options, which are hidden and inert, as is today\'s Confirm row', async () => {
    const { node } = await card();
    const options = node.querySelector<HTMLElement>('.options')!;
    const row = node.querySelector<HTMLElement>('.row-a')!;
    for (const n of [options, row]) {
      expect(n.hidden).toBe(true);
      expect(n.hasAttribute('inert')).toBe(true);
      expect(n.classList.contains('plain-hidden')).toBe(true);
    }
    expect(options.nextElementSibling?.classList.contains('plain-answers')).toBe(true);
    expect(node.querySelector('.row-b')!.closest('[hidden]')).toBeNull();
    expect(node.querySelector('.answer-bar')!.classList.contains('plain-answers-bar')).toBe(true);
    expect(seen('button.confirm')).toHaveLength(0);
  });

  it('draws the answers in today\'s order with today\'s three words and each offer\'s whole text', async () => {
    const long = 'A made-up answer that goes on and on. '.repeat(12).trim();
    const display = displayWith('v2-tap', (i) => ({ ...i, fields: [...i.fields, { name: 'option', text: long }] }));
    const { node, view } = await card({ over: { display } });
    expect(answers().map((b) => b.dataset.key)).toEqual(offers(view.item).map((o) => o.key));
    expect(answers().map(textOf)).toEqual(offers(view.item).map((o) => o.text));
    const words = (root: string) => [...node.querySelectorAll(`${root} .pill, ${root} .options-title`)].map((n) => n.textContent);
    expect(words('.plain-answers')).toEqual(['Recommended', 'Other options']);
    expect(words('.plain-answers')).toEqual(words('.options'));
  });

  it('with no proposal says "Options", as today', async () => {
    const display = displayWith('v2-tap', (i) => ({ ...i, fields: [...i.fields.filter((f) => f.name !== 'proposal'), { name: 'option', text: 'Later' }] }));
    const { node } = await card({ over: { display } });
    expect(node.querySelector('.plain-answers .options-title')!.textContent).toBe('Options');
    expect(node.querySelector('.options .options-title')!.textContent).toBe('Options');
  });

  it('leaves alone a root without both parts, and a card that is answered elsewhere than the page', async () => {
    const { view, state } = await card();
    const lone = h('div', null, h('div', { class: 'options' }));
    dressAnswers(lone, state(), view, () => {});
    expect(lone.querySelector('.plain-answers')).toBeNull();
    expect(lone.querySelector<HTMLElement>('.options')!.hidden).toBe(false);
    const both = () => h('div', null, h('div', { class: 'options' }), h('div', { class: 'row-a' }));
    const session = both();
    dressAnswers(session, state(), { ...view, item: exampleDisplayV2.items.find((i) => i.id === 'v2-session')! }, () => {});
    expect(session.querySelector('.plain-answers')).toBeNull();
  });

  it('after any number of draws and redraws one set of answers can be seen, and never today\'s Confirm', async () => {
    const c = await card();
    for (let n = 0; n < 3; n++) {
      c.draw(structuredClone(c.state()));
      await flush();
      answeringChanged();
      answeringChanged();
      expect(seen('.options, .plain-answers')).toHaveLength(1);
      expect(app().querySelectorAll('.plain-answers')).toHaveLength(1);
      expect(seen('button.confirm')).toHaveLength(0);
      expect(app().querySelector('.row-a')!.hasAttribute('inert')).toBe(true);
    }
    const node = app().firstElementChild!;
    dressAnswers(node, c.state(), openView(c.state(), c.id, null as never)!, c.redraw);
    expect(node.querySelectorAll('.plain-answers')).toHaveLength(1);
  });

  it('dresses a run\'s card, whose bar stands outside the article', async () => {
    const c = await card({ run: true });
    expect(seen('.options, .plain-answers')).toHaveLength(1);
    expect(seen('button.confirm')).toHaveLength(0);
    tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
  });
});

describe('asking for the ids', () => {
  it('draws the answers not tappable, with no line, and a tap does nothing', async () => {
    const c = await card({ prepareAnswers: [HOLD] });
    expect(allDead()).toBe(true);
    expect(answers().map((b) => b.disabled)).toEqual([false, false]);
    expect(status()).toBeNull();
    tap('proposed');
    await flush();
    expect(signs(c.log)).toEqual([]);
    c.settle('prepareAnswer');
    await flush();
    expect(allLive()).toBe(true);
    expect(marked()).toEqual([]);
  });

  const asked = (log: string[]) => log.filter((l) => l === 'prepareAnswer').length;

  it('that failed: the answers are tappable under the engine\'s line; a tap asks once, draws once and signs nothing', async () => {
    const c = await card({ prepareAnswers: [rejects(), HOLD] });
    expect(allLive()).toBe(true);
    expect(status()).toBe(W36);
    tap('proposed');
    await flush();
    expect(asked(c.log)).toBe(2);
    expect(c.redraw).toHaveBeenCalledTimes(1);
    expect(allDead()).toBe(true);
    c.settle('prepareAnswer');
    await flush();
    await advance(600);
    expect(allLive()).toBe(true);
    expect(marked()).toEqual([]);
    expect(signs(c.log)).toEqual([]);
    expect(c.gives).toEqual([]);
    tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h2-proposed']);
    expect(c.gives).toHaveLength(1);
  });

  it('taps during the new ask make no other', async () => {
    const c = await card({ prepareAnswers: [rejects(), HOLD] });
    tap('proposed');
    tap('proposed');
    await advance(600);
    tap('option-1');
    await flush();
    expect(asked(c.log)).toBe(2);
    expect(c.redraw).toHaveBeenCalledTimes(1);
  });

  it('the view a tap opens anew keeps its key and place, before anything is drawn', async () => {
    const c = await card({ prepareAnswers: [rejects()], redraw: () => {} });
    const { key, from } = c.view;
    expect(from).not.toBeNull();
    tap('proposed');
    const fresh = openView(c.state(), c.id, null as never)!;
    expect(fresh).not.toBe(c.view);
    expect(fresh).toMatchObject({ key, from });
  });

  it('the new ask fails too: the line stands and a tap asks once more', async () => {
    const c = await card({ prepareAnswers: [rejects(), rejects()] });
    tap('proposed');
    await flush();
    expect(status()).toBe(W36);
    expect(allLive()).toBe(true);
    await advance(600);
    tap('proposed');
    await flush();
    expect(asked(c.log)).toBe(3);
    expect(c.redraw).toHaveBeenCalledTimes(2);
    expect(signs(c.log)).toEqual([]);
  });

  it('refused, and the next ask fails: a tap asks once more and sends nothing again', async () => {
    const c = await card({ prepareAnswers: [undefined, rejects()], gives: [{ error: 'later' }] });
    tap('proposed');
    await until('refused', () => status() === W35 && allLive());
    await advance(600);
    tap('proposed');
    await flush();
    expect(asked(c.log)).toBe(3);
    expect(c.redraw).toHaveBeenCalledTimes(1);
    expect(signs(c.log)).toHaveLength(1);
    expect(c.gives).toHaveLength(1);
  });

  it('a tap within 600 ms of the line asks nothing', async () => {
    const c = await card({ prepareAnswers: [rejects()], early: true });
    await advance(599);
    tap('proposed');
    await flush();
    expect(asked(c.log)).toBe(1);
    await advance(1);
    tap('proposed');
    await flush();
    expect(asked(c.log)).toBe(2);
  });

  it('a pointer that went 11 px asks nothing', async () => {
    const c = await card({ prepareAnswers: [rejects()] });
    pointer(answer('proposed'), 'pointerdown', 0);
    pointer(answer('proposed'), 'pointerup', 11);
    tap('proposed');
    await flush();
    expect(asked(c.log)).toBe(1);
    expect(c.redraw).not.toHaveBeenCalled();
  });

  it('locked answers ask nothing, failed or not', async () => {
    const c = await card({ prepareAnswers: [rejects()], lineFor: () => ({ line: h('p', null, 'Made-up: waiting'), confirm: false }) });
    expect(allDead()).toBe(true);
    tap('proposed');
    await flush();
    expect(asked(c.log)).toBe(1);
  });

  it('a confirming card asks again the same way', async () => {
    const c = await card({ id: 'v2-confirm', prepareAnswers: [rejects()] });
    tap('proposed');
    await flush();
    expect(asked(c.log)).toBe(2);
    expect(signs(c.log)).toEqual([]);
  });

  it('a draw that throws leaves the page as it is', async () => {
    const c = await card({
      prepareAnswers: [rejects(), HOLD],
      redraw: () => {
        throw new Error('made up');
      },
    });
    const errors = vi.fn();
    window.addEventListener('error', errors);
    const before = app().innerHTML;
    tap('proposed');
    await flush();
    window.removeEventListener('error', errors);
    expect(app().innerHTML).toBe(before);
    expect(errors).not.toHaveBeenCalled();
    expect(asked(c.log)).toBe(2);
  });

  it('freshView drops the open view, opens it anew and asks again', async () => {
    const c = await card({ prepareAnswers: [rejects()] });
    const fresh = freshView(c.state(), c.id, { key: c.view.key, from: c.view.from })!;
    expect(fresh).not.toBe(c.view);
    expect(fresh.key).toBe(c.view.key);
    expect(c.view.from).not.toBeNull();
    expect(fresh.from).toBe(c.view.from);
    await flush();
    expect(c.log.filter((l) => l === 'prepareAnswer')).toHaveLength(2);
    expect(freshView(c.state(), 'no-such-item', { key: '', from: null })).toBeNull();
  });
});

describe('the tap', () => {
  it('ready: none marked; one tap signs that answer\'s hash once and gives it once with the wait in milliseconds', async () => {
    const c = await card();
    expect(allLive()).toBe(true);
    expect(marked()).toEqual([]);
    expect(status()).toBeNull();
    tap('option-1');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-option-1']);
    expect(c.gives.map(([s, w]) => [s.key, w])).toEqual([['option-1', 10_000]]);
  });

  it('with no session open the one tap starts it and then signs once', async () => {
    const c = await card({ current: null });
    tap('proposed');
    await until('given', () => c.gives.length === 1);
    expect(signs(c.log)).toEqual(['sign:h2-proposed']);
  });

  it('two taps 80 ms apart sign once', async () => {
    const c = await card();
    tap('proposed');
    await advance(80);
    tap('proposed');
    tap('option-1');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
    expect(c.gives).toHaveLength(1);
  });

  it('counts for nothing within 600 ms of the first draw', async () => {
    const c = await card({ early: true });
    await advance(599);
    tap('proposed');
    await flush();
    expect(signs(c.log)).toEqual([]);
    await advance(1);
    tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toHaveLength(1);
  });

  it.each([
    ['a strip coming', () => placeStrip(h('div', { class: 'hold-strip' }))],
    ['aboveMoved', () => aboveMoved()],
  ])('counts for nothing within 600 ms of %s', async (_name, move) => {
    const c = await card();
    move();
    await advance(599);
    tap('proposed');
    await flush();
    expect(signs(c.log)).toEqual([]);
    await advance(1);
    tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toHaveLength(1);
  });

  it('counts for nothing within 600 ms of a strip going', async () => {
    const c = await card();
    placeStrip(h('div', { class: 'hold-strip' }));
    await advance(600);
    placeStrip(null);
    await advance(599);
    tap('proposed');
    await flush();
    expect(signs(c.log)).toEqual([]);
  });

  it('a refresh that changes nothing leaves the face, and a tap right after it counts', async () => {
    const c = await card();
    const face = heldFace();
    c.draw(structuredClone(c.state()));
    await flush();
    expect(heldFace()).toBe(face);
    tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toHaveLength(1);
  });

  it('a pointer that went 11 px does not count; one that went 9 px does', async () => {
    const c = await card();
    pointer(answer('proposed'), 'pointerdown', 0);
    pointer(answer('proposed'), 'pointerup', 11);
    tap('proposed');
    await flush();
    expect(signs(c.log)).toEqual([]);
    pointer(answer('proposed'), 'pointerdown', 0);
    pointer(answer('proposed'), 'pointerup', 0, 9);
    tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toHaveLength(1);
  });

  it('a click with no pointer press of its own counts, also after an earlier press elsewhere', async () => {
    const c = await card();
    pointer(answer('option-1'), 'pointerdown', 0);
    pointer(answer('option-1'), 'pointerup', 40);
    tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
  });

  it('a key press on an answer whose own press went far counts', async () => {
    const c = await card();
    pointer(answer('proposed'), 'pointerdown', 0);
    pointer(answer('proposed'), 'pointerup', 40);
    answer('proposed').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toHaveLength(1);
  });

  it('a press that moved away does not take a later click without a pointer', async () => {
    const c = await card();
    timed(answer('proposed'), 'pointerdown', 1000);
    timed(answer('proposed'), 'pointerup', 1000, 40);
    timed(answer('proposed'), 'click', 1600);
    await signed(c.log);
    expect(signs(c.log)).toHaveLength(1);
  });

  it.each([
    [1001, 0],
    [1499, 0],
    [1500, 1],
  ])('a far press up at 1000 and a click at %i: %i signature', async (when, count) => {
    const c = await card();
    timed(answer('proposed'), 'pointerdown', 900);
    timed(answer('proposed'), 'pointerup', 1000, 40);
    timed(answer('proposed'), 'click', when);
    await flush();
    if (count > 0) await signed(c.log);
    expect(signs(c.log)).toHaveLength(count);
  });

  it('after minutes away, a tap while the new start is asked deadens the answers; the next tap once ready sends, once', async () => {
    const c = await card({ current: null, prepares: [undefined, HOLD] });
    setVisibility('hidden');
    vi.setSystemTime(Date.now() + 600_000);
    setVisibility('visible');
    await flush();
    expect(allLive()).toBe(true);
    tap('proposed');
    await flush();
    expect(allDead()).toBe(true);
    expect(c.log.filter((l) => l.startsWith('start:'))).toEqual([]);
    c.settle('prepare');
    await flush();
    expect(allLive()).toBe(true);
    expect(c.gives).toEqual([]);
    tap('proposed');
    await until('given', () => c.gives.length === 1);
    tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toHaveLength(1);
  });

  it('nothing held, no session and no ask running: the tap makes one ask and signs nothing; the next tap once ready sends once', async () => {
    const c = await card({ current: null, prepares: [undefined, HOLD] });
    // The held start grows old with no timer and no event: nothing asks by itself.
    vi.setSystemTime(Date.now() + 600_000);
    const asks = () => c.log.filter((l) => l === 'prepare').length;
    expect(asks()).toBe(1);
    tap('proposed');
    await flush();
    expect(asks()).toBe(2);
    expect(allDead()).toBe(true);
    expect(signs(c.log)).toEqual([]);
    expect(c.log.filter((l) => l.startsWith('start:'))).toEqual([]);
    c.settle('prepare');
    await flush();
    await advance(600);
    expect(allLive()).toBe(true);
    expect(marked()).toEqual([]);
    tap('proposed');
    await until('given', () => c.gives.length === 1);
    tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toHaveLength(1);
    expect(c.gives).toHaveLength(1);
  });

  it('a decision with no proposal, where the engine opens with nothing selected: one tap signs', async () => {
    const display = displayWith('v2-tap', (i) => ({ ...i, fields: [...i.fields.filter((f) => f.name !== 'proposal'), { name: 'option', text: 'Later' }] }));
    const c = await card({ over: { display } });
    expect(c.view.selected).toBeNull();
    tap('option-2');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-option-2']);
  });

  it('a view that is no longer the open one takes no tap', async () => {
    const c = await card();
    openView(c.state(), 'v2-confirm', { key: 'item:v2-confirm', from: null });
    tap('proposed');
    await flush();
    expect(signs(c.log)).toEqual([]);
  });

  it('the text changes in the state while the view stays: button and signature hold the old text', async () => {
    const c = await card();
    const old = textOf(answer('proposed'));
    const display = displayWith('v2-tap', (i) => ({ ...i, fields: i.fields.map((f) => (f.name === 'proposal' ? { ...f, text: 'Another made-up text' } : f)) }));
    c.draw({ ...c.state(), display });
    await flush();
    await advance(600);
    expect(textOf(answer('proposed'))).toBe(old);
    tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
    expect(c.askArgs.every((a: any) => a[1].items[0].fields.every((f: any) => f.text !== 'Another made-up text'))).toBe(true);
    expect(textOf(answer('proposed'))).toBe(old);
  });

  it('a confirming card draws the answers and calls nothing on a tap', async () => {
    const c = await card({ id: 'v2-confirm' });
    expect(seen('button.confirm')).toHaveLength(0);
    expect(allLive()).toBe(true);
    tap('proposed');
    await flush();
    expect(signs(c.log)).toEqual([]);
    expect(c.gives).toEqual([]);
    expect(marked()).toEqual([]);
  });
});

describe('after the tap', () => {
  it('in flight: the tapped one is marked, all are locked and the focus stays', async () => {
    const c = await card({ signs: [new Promise(() => {})] });
    answer('option-1').focus();
    tap('option-1');
    await flush();
    expect(marked()).toEqual(['option-1']);
    expect(answer('option-1').getAttribute('aria-pressed')).toBe('true');
    expect(answer('option-1').querySelector('.selected-mark')).not.toBeNull();
    expect(allDead()).toBe(true);
    expect(document.activeElement).toBe(answer('option-1'));
    expect(c.gives).toEqual([]);
  });

  it('a mark is drawn only while the engine says locked', async () => {
    const c = await card();
    c.view.selected = 'option-1';
    answeringChanged();
    expect(marked()).toEqual([]);
  });

  it('a full draw keeps the focus on the same answer', async () => {
    const c = await card();
    answer('option-1').focus();
    c.draw(structuredClone(c.state()));
    await flush();
    expect(document.activeElement).toBe(answer('option-1'));
  });

  it('dressing the same screen again keeps the focus and draws one set', async () => {
    const c = await card();
    answer('option-1').focus();
    dressAnswers(c.node, c.state(), openView(c.state(), c.id, null as never)!, c.redraw);
    await flush();
    answeringChanged();
    expect(app().querySelectorAll('.plain-answers')).toHaveLength(1);
    expect(document.activeElement).toBe(answer('option-1'));
  });

  it('the focus is not carried to an answer of another decision', async () => {
    const c = await card();
    answer('proposed').focus();
    const node = renderItem(c.state(), 'v2-confirm', new Date(), undefined) as HTMLElement;
    dressAnswers(node, c.state(), openView(c.state(), 'v2-confirm', null as never)!, c.redraw);
    app().replaceChildren(node);
    await flush();
    expect(answers().length).toBeGreaterThan(0);
    expect(answers()).not.toContain(document.activeElement);
  });

  it('a dismissed Face ID: no line, nothing marked, the answers live', async () => {
    const c = await card({ current: null, starts: [{ error: 'dismissed' }] });
    tap('proposed');
    await until('live again', () => allLive());
    expect(marked()).toEqual([]);
    expect(status()).toBeNull();
    expect(c.gives).toEqual([]);
  });

  it.each([
    ['the start refused', { current: null, starts: [{ error: 'later' }] }, W36],
    ['the give refused', { gives: [{ error: 'later' }] }, W35],
    ['closed', { gives: [{ error: 'ended' }] }, W11],
    ['busy', { gives: [{ busy: true }] }, W_BUSY],
  ])('%s: the engine\'s line, nothing marked, the answers live', async (_name, o, words) => {
    await card(o as Opts);
    tap('proposed');
    await until('settled', () => status() === words && allLive());
    expect(marked()).toEqual([]);
  });

  it('a live result: its line, nothing marked, all locked', async () => {
    await card({ gives: [{ error: 'live' }] });
    tap('proposed');
    await until('the line', () => status() !== null);
    expect(status()).toBe(HELD_HERE);
    expect(marked()).toEqual([]);
    expect(allDead()).toBe(true);
  });

  it('answered elsewhere: its line, all locked', async () => {
    const at = '2026-12-02T19:00:00Z';
    await card({ over: { liveAnswers: [{ item: 'v2-tap', at }] } });
    expect(status()).toBe(w30(at, exampleDisplayV2.vocab.coordinator, new Date()));
    expect(allDead()).toBe(true);
    expect(marked()).toEqual([]);
  });

  it('waiting, sent or refused for good: the line\'s answer is marked and all are locked, the focus kept', async () => {
    const c = await card();
    answer('option-1').focus();
    for (const words of ['Made-up: waiting', 'Made-up: sent', 'Made-up: refused']) {
      c.setLineFor(() => ({ line: h('p', { class: 'held-line' }, words), confirm: false, key: 'option-1' }));
      answeringChanged();
      expect(status()).toBe(words);
      expect(marked()).toEqual(['option-1']);
      expect(allDead()).toBe(true);
      expect(document.activeElement).toBe(answer('option-1'));
    }
    c.setLineFor(undefined);
    answeringChanged();
    expect(marked()).toEqual([]);
    expect(allLive()).toBe(true);
  });

  it('Undo off: the warning is today\'s line under the answers', async () => {
    await card({ over: { answering: { ...ANSWERING_ON, undoWait: 0 } } });
    expect(app().querySelector('.row-b')!.textContent).toBe(UNDO_OFF_WARNING);
    expect(allLive()).toBe(true);
    expect(marked()).toEqual([]);
  });

  it('the first 600 ms of the wait\'s line: a click on its Undo does nothing', async () => {
    const idb = fakeIdb();
    useIdbFactory(idb.factory);
    const net = fakeFetch();
    vi.stubGlobal('fetch', net.fetcher);
    const item = exampleDisplayV2.items.find((i) => i.id === 'v2-tap')!;
    const c = await card({ current: { session: ID(900), mode: 'on', until: MODES[0]!.until }, prepareAnswers: [fullPreparedFor(item, MODES[0]!, 1)], signs: [SIG] });
    useHold({ fetcher: net.fetcher, visitKey: c.deps.visitKey, answeringChanged });
    setCoordinatorForTests(exampleDisplayV2.vocab.coordinator);
    c.deps.give = holdAnswer;
    c.deps.lineFor = lineFor;
    tap('proposed');
    const undo = () => app().querySelector<HTMLButtonElement>('.row-b .held-undo');
    await until('the wait\'s line', () => undo() !== null);
    expect(marked()).toEqual(['proposed']);
    expect(allDead()).toBe(true);
    await advance(599);
    click(undo()!, () => {});
    await flush();
    expect(undo()).not.toBeNull();
    await advance(1);
    click(undo()!, () => {});
    await until('undone', () => allLive());
    expect(marked()).toEqual([]);
  });
});

describe('None of these', () => {
  it('stands last, and after it is given the chat opens', async () => {
    const c = await card({ over: { display: withNone(), chat: true } });
    const last = answers().at(-1)!;
    expect(last.classList.contains('none-control')).toBe(true);
    expect(textOf(last)).toBe(NONE);
    tap(last.dataset.key!);
    await until('the chat', () => location.hash === '#/chat/v2-tap');
    expect(c.gives).toHaveLength(1);
  });

  it('is marked as today\'s node is, so today\'s rules for it hold', async () => {
    const { node } = await card({ over: { display: withNone(), chat: true } });
    expect(node.querySelector('.options [data-none]')!.getAttribute('data-none')).toBe('true');
    expect(answers().at(-1)!.getAttribute('data-none')).toBe('true');
    expect(answers().filter((b) => b.hasAttribute('data-none'))).toHaveLength(1);
  });

  it('refused: no chat', async () => {
    await card({ over: { display: withNone(), chat: true }, gives: [{ error: 'later' }] });
    tap(answers().at(-1)!.dataset.key!);
    await until('refused', () => status() === W35);
    await flush();
    expect(location.hash).toBe('#/');
  });

  it('given after the page moved on: no chat', async () => {
    let settle = (_v: unknown) => {};
    const c = await card({ over: { display: withNone(), chat: true }, gives: [new Promise((r) => (settle = r))] });
    tap(answers().at(-1)!.dataset.key!);
    await until('asked to give', () => c.gives.length === 1);
    location.hash = '#/list';
    settle({ ok: true });
    await flush();
    expect(location.hash).toBe('#/list');
  });

  it('with chat off is an ordinary answer and the page stays', async () => {
    const c = await card({ over: { display: withNone(), chat: false } });
    const last = answers().at(-1)!;
    expect(last.classList.contains('none-control')).toBe(false);
    tap(last.dataset.key!);
    await until('given', () => c.gives.length === 1);
    await flush();
    expect(location.hash).toBe('#/');
  });
});

describe('base.css', () => {
  const css = () => readFileSync('site/public/app/look/base.css', 'utf8');

  it('a chosen answer takes the ring from the recommended one', async () => {
    const rule = '.plain-answers:has(.selected) .option.recommended:not(.selected)';
    expect(css()).toContain(`${rule} { box-shadow: none; }`);
    await card({ signs: [new Promise(() => {})] });
    expect(answer('proposed').matches(rule)).toBe(false);
    tap('option-1');
    await flush();
    expect(answer('proposed').matches(rule)).toBe(true);
  });

  it('hides the hidden parts, gives locked answers no press effect', () => {
    expect(css()).toContain('.plain-hidden[hidden] { display: none; }');
    expect(css()).toContain('.plain-answers button[aria-disabled="true"]:active { transform: none; opacity: 1; cursor: default; }');
  });

  it('shows the bar only while it holds a line, a strip or a failure', () => {
    expect(css()).toContain('.plain-answers-bar:has(> .answer-rows > .row-b:empty):not(:has(> :not(.answer-rows))) { display: none; }');
    // happy-dom misreads `:empty` inside `:has`, so the rule's two halves are matched apart.
    const hidden = (b: Element) => b.querySelector('.answer-rows > .row-b')!.matches(':empty') && b.matches(':not(:has(> :not(.answer-rows)))');
    const bar =(...more: Node[]) => {
      const b = h('div', { class: 'answer-bar plain-answers-bar' }, h('div', { class: 'answer-rows' }, h('div', { class: 'answer-row row-a' }), h('div', { class: 'answer-row row-b' })), ...more);
      app().replaceChildren(b);
      return b;
    };
    expect(hidden(bar())).toBe(true);
    expect(hidden(bar(h('div', { class: 'hold-strip' })))).toBe(false);
    expect(hidden(bar(h('div', { class: 'later-box' })))).toBe(false);
    const lined = bar();
    lined.querySelector('.row-b')!.append(h('p', null, 'A line'));
    expect(hidden(lined)).toBe(false);
  });
});
