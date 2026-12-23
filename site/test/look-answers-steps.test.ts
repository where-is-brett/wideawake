// @vitest-environment happy-dom
// The new look's answers that take a step of their own: Undo off, and the confirming kind. On the real engine.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Item } from '../../format/display.ts';
import { HOLD, answeringState, ANSWERING_ON, fakeDeps, rejects, setVisibility } from './fake-answering.ts';
import type { FakeOpts } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { resetHoldState, useHold } from '../public/app/answer.js';
import { UNDO_OFF_WARNING, W35, W36, answeringChanged, beginDraw, openView, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { placeStrip } from '../public/app/view-held.js';
import { renderItem, resetPageMemory } from '../public/app/view-item.js';
import { dressAnswers } from '../public/app/look/answers.js';

const T0 = new Date('2026-12-02T20:00:00Z');
const SESSION = { session: 's-open', mode: 'on' as const, until: '2026-12-02T23:30:00Z' };
const NONE = 'None of these';
const AGAIN = 'Tap again to send';
const OFF = { ...ANSWERING_ON, undoWait: 0 };
const TEN = { ...ANSWERING_ON, undoWait: 10 };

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
const tap = async (key: string) => {
  click(answer(key), () => {});
  await flush();
};
/** A tap, then the guard's 600 ms and no more. */
const tapAndWait = async (key: string) => {
  await tap(key);
  await advance(600);
};
/** What a screen reader is given of a button: its text without the parts hidden from it. */
const spoken = (b: Element) => {
  const copy = b.cloneNode(true) as Element;
  for (const n of copy.querySelectorAll('[aria-hidden="true"]')) n.remove();
  return copy.textContent!;
};
const classed = () => answers().filter((b) => b.classList.contains('plain-marked')).map((b) => b.dataset.key);
const saying = () => answers().filter((b) => spoken(b).includes(AGAIN)).map((b) => b.dataset.key);
/** The mark stands on this answer alone, seen and spoken; or on none. */
const expectMark = (key: string | null) => {
  expect(classed()).toEqual(key === null ? [] : [key]);
  expect(saying()).toEqual(key === null ? [] : [key]);
};
const signs = (log: string[]) => log.filter((l) => l.startsWith('sign:'));
/** A signature is real signing: waited for by its result, then settled once more so that a second one would show. */
const signed = async (log: string[], count = 1) => {
  await until('signed', () => signs(log).length >= count);
  await new Promise((res) => setImmediate(res));
  await flush();
};
const starts = (log: string[]) => log.filter((l) => l.startsWith('start:'));
const asks = (log: string[], name: 'prepare' | 'prepareAnswer') => log.filter((l) => l === name).length;
const status = () => app().querySelector('.row-b .status-line')?.textContent ?? null;
/** happy-dom fires hashchange from its own timer, which the fake clock does not hold: this waits for it. */
const go = async (hash: string) => {
  const moved = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  location.hash = hash;
  await moved;
};
const pointer = (target: Element, type: string, x: number) => target.dispatchEvent(new MouseEvent(type, { clientX: x, bubbles: true }));

type Opts = FakeOpts & { id?: string; wait?: typeof OFF; over?: Record<string, unknown>; early?: boolean };

/** Today's card drawn, dressed and in the page, on a fresh fake plug. Undo is off unless `wait` says otherwise. */
async function card(o: Opts = {}) {
  const first = o.id ?? 'v2-tap';
  const f = await fakeDeps({ current: SESSION, ...o });
  const gives: [string, number | undefined][] = [];
  const inner = f.deps.give;
  f.deps.give = (signed: any, wait?: number) => {
    gives.push([signed.key, wait]);
    return inner(signed);
  };
  useAnswering(f.deps);
  let state = answeringState({ answering: o.wait ?? OFF, ...(o.over ?? {}) });
  const draw = (next: any = state, id = first) => {
    state = next;
    beginDraw(state);
    const node = renderItem(state, id, new Date(), undefined) as HTMLElement;
    const view = openView(state, id, null as never)!;
    dressAnswers(node, state, view, () => void draw());
    app().replaceChildren(node);
    return view;
  };
  const view = draw();
  await flush();
  if (!o.early) await advance(600);
  return { ...f, view, gives, draw, state: () => state, open: () => openView(state, first, null as never)! };
}

/** The display with one item changed; `vocab` adds to the display's words. */
function displayWith(id: string, change: (i: Item) => Item, vocab: Record<string, string> = {}) {
  return {
    ...exampleDisplayV2,
    vocab: { ...exampleDisplayV2.vocab, ...vocab },
    items: exampleDisplayV2.items.map((i) => (i.id === id ? change(i) : i)),
  };
}
const noProposal = (id: string) =>
  displayWith(id, (i) => ({ ...i, fields: [...i.fields.filter((f) => f.name !== 'proposal'), { name: 'option', text: 'Later' }] }));

/** Held results grow old with no timer and no event, so nothing asks by itself and nothing is ready. */
const grownOld = () => vi.setSystemTime(Date.now() + 600_000);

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

describe('Undo off: the first tap only marks', () => {
  it('from the start: today\'s warning under the answers, the words\' room in every button, none marked or said', async () => {
    await card();
    expect(app().querySelector('.row-b')!.textContent).toBe(UNDO_OFF_WARNING);
    expect(answers().map((b) => b.querySelector('.plain-again')?.textContent)).toEqual([AGAIN, AGAIN]);
    expectMark(null);
  });

  it('one tap on the recommended answer starts and signs nothing; it marks, and is no selection of the engine\'s', async () => {
    const c = await card({ current: null });
    await tap('proposed');
    expect(starts(c.log)).toEqual([]);
    expect(signs(c.log)).toEqual([]);
    expectMark('proposed');
    const b = answer('proposed');
    expect(b.hasAttribute('aria-pressed')).toBe(false);
    expect(b.classList.contains('selected')).toBe(false);
    expect(b.querySelector('.selected-mark')).toBeNull();
    expect(spoken(b)).toContain(b.querySelector('.option-text')!.textContent!);
    expect(b.querySelector('.option-text')!.nextElementSibling?.parentElement).toBe(b);
    expect(b.lastElementChild!.classList.contains('plain-again')).toBe(true);
  });

  it('a tap on another answer leaves the engine\'s selection as it was', async () => {
    const c = await card();
    await tap('option-1');
    expect(c.view.selected).toBe('proposed');
  });

  it('a double tap of 80 ms sends nothing', async () => {
    const c = await card({ current: null });
    await tap('proposed');
    await advance(80);
    await tap('proposed');
    expect(starts(c.log)).toEqual([]);
    expect(signs(c.log)).toEqual([]);
    expectMark('proposed');
  });

  it('the second tap at 599 ms does nothing; at 600 ms it signs once, with no wait, and the words go', async () => {
    const c = await card({ current: null });
    await tap('proposed');
    await advance(599);
    await tap('proposed');
    expect(starts(c.log)).toEqual([]);
    expect(signs(c.log)).toEqual([]);
    await advance(1);
    await tap('proposed');
    await until('given', () => c.gives.length === 1);
    expect(signs(c.log)).toEqual(['sign:h2-proposed']);
    expect(c.gives).toEqual([['proposed', 0]]);
    expectMark(null);
  });

  it('a tap on another answer moves the mark and starts the 600 ms again', async () => {
    const c = await card();
    await tapAndWait('proposed');
    await tap('option-1');
    expectMark('option-1');
    await advance(599);
    await tap('option-1');
    expect(signs(c.log)).toEqual([]);
    await advance(1);
    await tap('option-1');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-option-1']);
  });

  it('back on the first answer after another one only marks again', async () => {
    const c = await card();
    await tapAndWait('proposed');
    await tapAndWait('option-1');
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
    expectMark('proposed');
  });

  it('the second tap keeps the guard: after something moved it does nothing and the mark stays', async () => {
    const c = await card();
    await tapAndWait('proposed');
    placeStrip(h('div', { class: 'hold-strip' }));
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
    expectMark('proposed');
    await advance(600);
    await tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toHaveLength(1);
  });

  it('counts for nothing within 600 ms of the first draw, or for a pointer that went 11 px', async () => {
    await card({ early: true });
    await tap('proposed');
    expectMark(null);
    await advance(600);
    pointer(answer('proposed'), 'pointerdown', 0);
    pointer(answer('proposed'), 'pointerup', 11);
    await tap('proposed');
    expectMark(null);
  });

  it('a refresh keeps the mark, and the tap after it signs once', async () => {
    const c = await card();
    await tapAndWait('proposed');
    c.draw(structuredClone(c.state()));
    await flush();
    expectMark('proposed');
    await tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
  });

  it('the wait is read at the tap, not when the screen was dressed', async () => {
    const c = await card({ wait: TEN });
    c.view.wait = 0;
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
  });

  it('a wait of 10 s set by another device: the mark and the room go, and the next tap sends at once', async () => {
    const c = await card();
    await tapAndWait('proposed');
    c.draw({ ...c.state(), answering: TEN });
    await flush();
    expectMark(null);
    expect(app().querySelector('.plain-again')).toBeNull();
    await advance(600);
    await tap('option-1');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-option-1']);
    expect(c.gives).toEqual([['option-1', 10_000]]);
  });

  it('two taps again after the wait went to 10 s and back to off', async () => {
    const c = await card();
    await tapAndWait('proposed');
    c.draw({ ...c.state(), answering: TEN });
    await flush();
    c.draw({ ...c.state(), answering: OFF });
    await flush();
    expectMark(null);
    await advance(600);
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
  });

  it('a decision with no proposal: the first tap marks and the second signs', async () => {
    const c = await card({ over: { display: noProposal('v2-tap') } });
    await tapAndWait('option-2');
    expect(signs(c.log)).toEqual([]);
    await tap('option-2');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-option-2']);
  });

  it('"None of these" opens the chat after the second tap only', async () => {
    const display = displayWith('v2-tap', (i) => ({ ...i, offersNone: true, fields: [...i.fields, { name: 'option', text: NONE }] }), { noneOption: NONE });
    const c = await card({ over: { display, chat: true } });
    const key = answers().at(-1)!.dataset.key!;
    await tapAndWait(key);
    expect(location.hash).toBe('#/');
    expect(c.gives).toEqual([]);
    expectMark(key);
    await tap(key);
    await until('the chat', () => location.hash === '#/chat/v2-tap');
    expect(c.gives).toHaveLength(1);
  });
});

describe('Undo off: two taps are needed again', () => {
  /** After the move the first tap on the marked answer only marks. */
  const onlyMarks = async (log: string[]) => {
    await advance(600);
    await tap('proposed');
    expect(signs(log)).toEqual([]);
    expectMark('proposed');
  };

  it('after another decision and back', async () => {
    const c = await card();
    await tapAndWait('proposed');
    c.draw(c.state(), 'v2-confirm');
    c.draw(c.state(), 'v2-tap');
    await flush();
    expectMark(null);
    await onlyMarks(c.log);
  });

  it('after the chat and back', async () => {
    const c = await card();
    await tapAndWait('proposed');
    beginDraw(c.state());
    c.draw();
    await flush();
    expectMark(null);
    await onlyMarks(c.log);
  });

  it('after the panel, the card and back, where the engine keeps the view', async () => {
    const c = await card();
    await tapAndWait('proposed');
    await go('#/item/v2-tap');
    const kept = c.draw();
    expect(kept).toBe(c.view);
    await flush();
    expectMark(null);
    await go('#/');
    c.draw();
    await flush();
    await onlyMarks(c.log);
  });

  it('after the hash went away and came back with nothing drawn between', async () => {
    const c = await card();
    await tapAndWait('proposed');
    await go('#/list');
    await go('#/');
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
  });

  it('after the hash changed and the card was drawn before the page heard of it', async () => {
    const c = await card();
    await tapAndWait('proposed');
    location.hash = '#/item/v2-tap';
    c.draw();
    expectMark(null);
  });

  it('after a dismissed Face ID', async () => {
    const c = await card({ current: null, starts: [{ error: 'dismissed' }] });
    await tapAndWait('proposed');
    await tap('proposed');
    await until('live again', () => answers().every((b) => !b.hasAttribute('aria-disabled')));
    expect(starts(c.log)).toHaveLength(1);
    expectMark(null);
    await advance(600);
    await tap('proposed');
    expectMark('proposed');
    expect(starts(c.log)).toHaveLength(1);
  });

  it('after a refused send; the mark made under its line holds, and the second tap sends', async () => {
    const c = await card({ gives: [{ error: 'later' }] });
    await tapAndWait('proposed');
    await tap('proposed');
    await until('refused', () => status() === W35 && answers().every((b) => !b.hasAttribute('aria-disabled')));
    expectMark(null);
    await advance(600);
    await tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toHaveLength(1);
    c.draw(structuredClone(c.state()));
    await flush();
    expectMark('proposed');
    await advance(600);
    await tap('proposed');
    await signed(c.log, 2);
    expect(signs(c.log)).toHaveLength(2);
  });

  it('after a refusal that no tap of an answer made', async () => {
    const c = await card({ current: null, prepares: [undefined, rejects()] });
    await tapAndWait('proposed');
    setVisibility('hidden');
    grownOld();
    setVisibility('visible');
    await until('the line', () => status() === W36);
    expectMark(null);
    expect(signs(c.log)).toEqual([]);
  });

  it('after the answers were locked from elsewhere, also once they are free again', async () => {
    const c = await card();
    await tapAndWait('proposed');
    c.setLineFor(() => ({ line: h('p', null, 'Made-up: waiting'), confirm: false }));
    answeringChanged();
    expectMark(null);
    c.setLineFor(undefined);
    answeringChanged();
    expectMark(null);
    await onlyMarks(c.log);
  });
});

describe('Undo off: a tap with nothing ready never signs', () => {
  it('the ids failed: the tap asks again and marks nothing; the next one only marks', async () => {
    const c = await card({ prepareAnswers: [rejects()] });
    await tap('proposed');
    expect(asks(c.log, 'prepareAnswer')).toBe(2);
    expectMark(null);
    expect(signs(c.log)).toEqual([]);
    await advance(600);
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
    expectMark('proposed');
  });

  it('nothing held: the tap makes one ask and marks nothing; the next one only marks', async () => {
    const c = await card({ current: null, prepares: [undefined, HOLD] });
    grownOld();
    await tap('proposed');
    expect(asks(c.log, 'prepare')).toBe(2);
    expectMark(null);
    await tap('proposed');
    expect(asks(c.log, 'prepare')).toBe(2);
    c.settle('prepare');
    await flush();
    await advance(600);
    await tap('proposed');
    expect(starts(c.log)).toEqual([]);
    expect(signs(c.log)).toEqual([]);
    expectMark('proposed');
  });

  it('the second tap with nothing held asks and signs nothing; the mark stays and the next tap sends once', async () => {
    const c = await card({ current: null });
    await tapAndWait('proposed');
    grownOld();
    await tap('proposed');
    expect(asks(c.log, 'prepare')).toBe(2);
    expect(starts(c.log)).toEqual([]);
    expectMark('proposed');
    await advance(600);
    await tap('proposed');
    await until('given', () => c.gives.length === 1);
    expect(signs(c.log)).toHaveLength(1);
  });

  it('a tap on another answer with nothing held takes the mark away and sets none', async () => {
    const c = await card({ current: null });
    await tapAndWait('proposed');
    grownOld();
    await tap('option-1');
    expectMark(null);
    await advance(600);
    await tap('proposed');
    expect(starts(c.log)).toEqual([]);
    expect(signs(c.log)).toEqual([]);
  });
});

const pointerAt = (key: string, type: 'pointerdown' | 'pointerup') => pointer(answer(key), type, 0);
/** What a browser does with a key pressed on a focused button: Enter clicks at each keydown that is not cancelled. */
const keydown = async (key: string, name = 'Enter', repeat = false) => {
  const e = new KeyboardEvent('keydown', { key: name, repeat, bubbles: true, cancelable: true });
  answer(key).dispatchEvent(e);
  if (name === 'Enter' && !e.defaultPrevented) await tap(key);
  return e;
};
/** Enter held down for 2 seconds: the first keydown, then the repeats. */
const holdEnter = async (key: string) => {
  await keydown(key);
  for (let ms = 0; ms < 2000; ms += 100) {
    await advance(100);
    await keydown(key, 'Enter', true);
  }
};

describe('Undo off: the second touch must begin after the 600 ms', () => {
  it('down at 80 ms, up at 650: nothing is sent and the mark stays; a fresh tap then sends once', async () => {
    const c = await card();
    await tap('proposed');
    await advance(80);
    pointerAt('proposed', 'pointerdown');
    await advance(570);
    pointerAt('proposed', 'pointerup');
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
    expectMark('proposed');
    pointerAt('proposed', 'pointerdown');
    pointerAt('proposed', 'pointerup');
    await tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
  });

  it('down at 599 ms sends nothing', async () => {
    const c = await card();
    await tap('proposed');
    await advance(599);
    pointerAt('proposed', 'pointerdown');
    await advance(100);
    pointerAt('proposed', 'pointerup');
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
  });

  it('down at 600 ms, up at 700: sent once', async () => {
    const c = await card();
    await tap('proposed');
    await advance(600);
    pointerAt('proposed', 'pointerdown');
    await advance(100);
    pointerAt('proposed', 'pointerup');
    await tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
  });

  it('a press that began before the mark was made sends nothing when it lifts late', async () => {
    const c = await card();
    pointerAt('proposed', 'pointerdown');
    // The mark is made by a click that is not this press's own.
    await tap('proposed');
    expectMark('proposed');
    await advance(700);
    pointerAt('proposed', 'pointerup');
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
    expectMark('proposed');
  });

  it('a press outlives a redraw: down at 80 ms, drawn anew, up at 650: nothing is sent and the mark stays', async () => {
    const c = await card();
    await tap('proposed');
    await advance(80);
    pointerAt('proposed', 'pointerdown');
    c.draw(structuredClone(c.state()));
    await flush();
    await advance(570);
    pointerAt('proposed', 'pointerup');
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
    expectMark('proposed');
  });

  it('a press never passes to another answer', async () => {
    const c = await card();
    await tap('proposed');
    await advance(80);
    pointerAt('option-1', 'pointerdown');
    c.draw(structuredClone(c.state()));
    await flush();
    await advance(570);
    await tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
  });

  it('a press never passes to another decision', async () => {
    const c = await card({ wait: TEN });
    pointer(answer('proposed'), 'pointerdown', 0);
    pointer(answer('proposed'), 'pointerup', 40);
    c.draw(c.state(), 'v2-confirm');
    await flush();
    await advance(600);
    const e = new MouseEvent('click', { bubbles: true });
    // Within the time a far press holds its own click.
    Object.defineProperty(e, 'timeStamp', { value: 0 });
    const moved = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
    answer('proposed').dispatchEvent(e);
    expect(location.hash).toBe('#/confirm/v2-confirm/proposed');
    // Both moves are heard here: a hashchange still on its way would drop the next row's mark.
    await moved;
    await go('#/');
  });

  it('a click without a press counts by its own time, also after a far press that never clicked', async () => {
    const c = await card();
    await tap('proposed');
    pointer(answer('proposed'), 'pointerdown', 0);
    pointer(answer('proposed'), 'pointerup', 40);
    await advance(600);
    const e = new MouseEvent('click', { bubbles: true });
    Object.defineProperty(e, 'timeStamp', { value: performance.now() + 100_000 });
    answer('proposed').dispatchEvent(e);
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
  });
});

describe("a press that began in the guard's 600 ms", () => {
  /** The card just drawn, and a press on the answer held from `from` to `to` ms after it. */
  const held = async (c: Awaited<ReturnType<typeof card>>, from: number, to: number, between = async () => {}) => {
    await advance(from);
    pointerAt('proposed', 'pointerdown');
    await between();
    await advance(to - from);
    pointerAt('proposed', 'pointerup');
    await tap('proposed');
    return c;
  };
  const fresh = async () => {
    pointerAt('proposed', 'pointerdown');
    pointerAt('proposed', 'pointerup');
    await tap('proposed');
  };

  it.each([[100, 650], [599, 5000]])('with Undo on: down at %i ms, up at %i: nothing is sent; the next tap sends once', async (from, to) => {
    const c = await held(await card({ wait: TEN, early: true }), from, to);
    expect(signs(c.log)).toEqual([]);
    expect(c.view.busy).toBe(false);
    await fresh();
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
    expect(c.gives).toHaveLength(1);
  });

  it('with Undo on: down at 600 ms counts', async () => {
    const c = await held(await card({ wait: TEN, early: true }), 600, 700);
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
  });

  it('with Undo off it marks nothing; the next tap marks', async () => {
    const c = await held(await card({ early: true }), 100, 650);
    expectMark(null);
    await fresh();
    expectMark('proposed');
    expect(signs(c.log)).toEqual([]);
  });

  it('it outlives a redraw', async () => {
    const c = await card({ wait: TEN, early: true });
    await held(c, 100, 650, async () => {
      c.draw(structuredClone(c.state()));
      await flush();
    });
    expect(signs(c.log)).toEqual([]);
  });

  it('a confirming one opens no screen, and after a failed ask it asks nothing', async () => {
    await held(await card({ wait: TEN, early: true, id: 'v2-confirm' }), 100, 650);
    expect(location.hash).toBe('#/');
    const c = await card({ wait: TEN, early: true, prepareAnswers: [rejects()] });
    const before = asks(c.log, 'prepareAnswer');
    await held(c, 100, 650);
    expect(asks(c.log, 'prepareAnswer')).toBe(before);
  });

  it('one that never lifted here holds back no click of another kind, as a screen reader gives it', async () => {
    const c = await card({ wait: TEN, early: true });
    await advance(100);
    pointerAt('proposed', 'pointerdown');
    await advance(550);
    await tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
  });

  it('a key pressed after it counts', async () => {
    const c = await card({ wait: TEN, early: true });
    await advance(100);
    pointerAt('proposed', 'pointerdown');
    await advance(550);
    await keydown('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
  });
});

describe('a held key', () => {
  it.each(['Enter', ' '])('a repeated keydown of %j on an answer is cancelled, a first one is not', async (name) => {
    await card();
    expect((await keydown('proposed', name)).defaultPrevented).toBe(false);
    expect((await keydown('proposed', name, true)).defaultPrevented).toBe(true);
  });

  it('a repeated key of another name is left alone', async () => {
    await card();
    expect((await keydown('proposed', 'Tab', true)).defaultPrevented).toBe(false);
  });

  it('with Undo off a key held for 2 seconds only marks; a second press after 600 ms sends once', async () => {
    const c = await card();
    await holdEnter('proposed');
    expect(signs(c.log)).toEqual([]);
    expectMark('proposed');
    await advance(600);
    await keydown('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
  });

  it('with Undo on a held key sends once', async () => {
    const c = await card({ wait: TEN });
    await holdEnter('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
    expect(c.gives).toHaveLength(1);
  });
});

describe('answers that move restart the guard', () => {
  /** With the Face ID check off today's caption stands either way, so today's guard sees no change. */
  const faceOff = async (wait: typeof OFF) =>
    card({ current: { ...SESSION, mode: 'off' as never }, wait: { ...wait, mode: 'off' } });
  const to = async (c: Awaited<ReturnType<typeof card>>, wait: typeof OFF) => {
    c.draw({ ...c.state(), answering: { ...wait, mode: 'off' } });
    await flush();
  };

  it('Undo off to 10 s from another device: a tap within 600 ms sends nothing, one after them counts', async () => {
    const c = await faceOff(OFF);
    await to(c, TEN);
    await advance(599);
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
    await advance(1);
    await tap('proposed');
    await signed(c.log);
    expect(signs(c.log)).toEqual(['sign:h-proposed']);
  });

  it('10 s to Undo off: a tap within 600 ms marks nothing, one after them marks', async () => {
    const c = await faceOff(TEN);
    await to(c, OFF);
    await advance(599);
    await tap('proposed');
    expectMark(null);
    await advance(1);
    await tap('proposed');
    expectMark('proposed');
  });

  it.each([
    ['off', OFF],
    ['10 s', TEN],
  ])('a draw that changes no room does not restart it: Undo %s', async (_name, wait) => {
    const c = await faceOff(wait);
    await to(c, wait);
    await tap('proposed');
    if (wait === OFF) expectMark('proposed');
    else {
      await signed(c.log);
      expect(signs(c.log)).toEqual(['sign:h-proposed']);
    }
  });
});

describe('Undo off: a tap that only asks', () => {
  it('starts the mark\'s 600 ms again, so that its echo sends nothing', async () => {
    const c = await card({ current: null, over: { display: noProposal('v2-tap') } });
    await tapAndWait('option-2');
    grownOld();
    await tap('option-2');
    expect(asks(c.log, 'prepare')).toBe(2);
    await advance(80);
    await tap('option-2');
    expect(starts(c.log)).toEqual([]);
    expect(signs(c.log)).toEqual([]);
    expectMark('option-2');
    await advance(520);
    await tap('option-2');
    await until('given', () => c.gives.length === 1);
    expect(signs(c.log)).toHaveLength(1);
  });
});

describe('Undo off: a mark ends when the page is hidden', () => {
  it('the mark and its words go at once, with no new draw and no ask', async () => {
    const c = await card({ current: null });
    await tapAndWait('proposed');
    const button = answer('proposed');
    const before = [asks(c.log, 'prepare'), asks(c.log, 'prepareAnswer')];
    setVisibility('hidden');
    expect(answer('proposed')).toBe(button);
    expectMark(null);
    expect([asks(c.log, 'prepare'), asks(c.log, 'prepareAnswer')]).toEqual(before);
  });

  it('hidden and shown: no words, and two taps are needed again', async () => {
    const c = await card();
    await tapAndWait('proposed');
    setVisibility('hidden');
    vi.setSystemTime(Date.now() + 3_600_000);
    setVisibility('visible');
    await flush();
    expectMark(null);
    c.draw(structuredClone(c.state()));
    await flush();
    expectMark(null);
    await advance(600);
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
    expectMark('proposed');
  });

  it('a page that stays visible keeps the mark', async () => {
    await card();
    await tapAndWait('proposed');
    setVisibility('visible');
    await flush();
    expectMark('proposed');
  });

  it('also when the block was not in the page as it was hidden', async () => {
    const c = await card();
    await tapAndWait('proposed');
    const block = app().firstElementChild!;
    block.remove();
    setVisibility('hidden');
    setVisibility('visible');
    app().replaceChildren(block);
    await tap('proposed');
    expect(signs(c.log)).toEqual([]);
  });
});

describe('the confirming kind', () => {
  const CONFIRM = '#/confirm/v2-confirm/';
  const nothingSent = (c: { log: string[]; gives: unknown[] }) => {
    expect(starts(c.log)).toEqual([]);
    expect(signs(c.log)).toEqual([]);
    expect(c.gives).toEqual([]);
  };

  it.each([
    ['off', OFF],
    ['10 s', TEN],
  ])('with Undo %s: one tap opens the confirming screen with that key; no mark, no room, nothing sent', async (_name, wait) => {
    const c = await card({ id: 'v2-confirm', wait });
    expect(app().querySelector('.plain-again')).toBeNull();
    await tap('proposed');
    expect(location.hash).toBe(CONFIRM + 'proposed');
    expectMark(null);
    nothingSent(c);
  });

  it('opens with the key of the answer tapped', async () => {
    await card({ id: 'v2-confirm' });
    const other = answers()[1]!.dataset.key!;
    expect(other).not.toBe('proposed');
    await tap(other);
    expect(location.hash).toBe(CONFIRM + other);
  });

  it('a decision with no proposal opens too', async () => {
    const c = await card({ id: 'v2-confirm', over: { display: noProposal('v2-confirm') } });
    expect(c.view.selected).toBeNull();
    const key = answers()[0]!.dataset.key!;
    await tap(key);
    expect(location.hash).toBe(CONFIRM + key);
  });

  it('not within 600 ms of a draw, nor for a pointer that went 11 px', async () => {
    await card({ id: 'v2-confirm', early: true });
    await advance(599);
    await tap('proposed');
    expect(location.hash).toBe('#/');
    await advance(1);
    pointer(answer('proposed'), 'pointerdown', 0);
    pointer(answer('proposed'), 'pointerup', 11);
    await tap('proposed');
    expect(location.hash).toBe('#/');
  });

  it('not while nothing is ready, as today\'s button is dead then', async () => {
    const c = await card({ id: 'v2-confirm', current: null });
    grownOld();
    await tap('proposed');
    expect(location.hash).toBe('#/');
    expect(asks(c.log, 'prepare')).toBe(1);
    nothingSent(c);
  });

  it('not while the answers are locked', async () => {
    await card({ id: 'v2-confirm', lineFor: () => ({ line: h('p', null, 'Made-up: waiting'), confirm: false }) });
    await tap('proposed');
    expect(location.hash).toBe('#/');
  });
});

describe('where there is no view', () => {
  it.each([
    ['only at the Mac', 'v2-session', {}],
    ['answering off', 'v2-tap', { answering: null }],
    ['not the owner\'s phone', 'v2-tap', { me: { label: 'Other', owner: false } }],
  ])('%s: today\'s card stands untouched', async (_name, id, over) => {
    useAnswering((await fakeDeps({ current: SESSION })).deps);
    const state = answeringState(over);
    beginDraw(state);
    const node = renderItem(state, id, new Date(), undefined) as HTMLElement;
    expect(openView(state, id, null as never)).toBeNull();
    expect(node.querySelector('.plain-answers, .plain-hidden')).toBeNull();
  });
});

describe('base.css', () => {
  const css = () => readFileSync('site/public/app/look/base.css', 'utf8');

  it('keeps the words\' room unseen until the mark, on its own line under the text', () => {
    expect(css()).toContain('.plain-answers button:has(> .plain-again) { position: relative; flex-wrap: wrap; }');
    expect(css()).toContain('.plain-answers button:has(> .plain-again) > .option-text { flex: 1 1 0; min-width: 0; }');
    expect(css()).toContain('.plain-again { flex-basis: 100%; visibility: hidden; font-size: 13px; font-weight: 600; }');
    expect(css()).toContain('.plain-marked > .plain-again { visibility: visible; }');
  });

  it('draws the mark with a dashed line of its own, told apart from the chosen answer\'s ring', () => {
    expect(css()).toContain('.plain-marked::after { content: ""; position: absolute; inset: 4px; border: 2px dashed var(--text); border-radius: inherit; pointer-events: none; }');
    expect(css()).toContain('.plain-marked[data-none] { border-radius: 16px; }');
  });
});
