// @vitest-environment happy-dom
// The Undo strip names its answer: the option on its own card, the option and the question anywhere else.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { addCardLines, holdAnswer, lineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { heldLine, w12, w12First } from '../public/app/view-held.js';
import { answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OPTION = 'No, email only.';
const QUESTION = 'Should the form ask for a phone number?';
const FAR: Mode = MODES[0]!;

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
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
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetAnnouncerForTests();
  useMotion(null);
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', net.fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  stateNow = answeringState({ chat: true, answering: { ...ANSWERING_ON, mode: 'on' } });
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

const start = async () => {
  useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(FAR), answeringChanged: vi.fn(answeringChanged) });
  const f = await fakeDeps({
    current: { session: ID(900), mode: FAR.mode, until: FAR.until },
    prepareAnswers: [fullPreparedFor(itemById(ITEM), FAR, 1)],
    signs: [SIG],
  });
  f.deps.give = holdAnswer;
  f.deps.lineFor = lineFor;
  useAnswering(f.deps);
  await load(loader, () => {}, withHold());
  await advance(0);
};
const gateOver = () => addCardLines({ lineFor: (i) => (i === ITEM ? { line: h('p', null, 'Made-up gate words'), confirm: false } : null), gate: true });
const holdIt = () => holdAnswer(signedFor(itemById(ITEM), 'proposed', FAR, 1));
const seconds = () => strips()[0]!.querySelector('.held-seconds')!.textContent;

describe('heldLine with names', () => {
  it('on its own card names the option', () => {
    const line = heldLine(60, () => {}, true, false, true, { option: OPTION, question: null });
    expect(line.node.querySelector('.held-seconds')!.textContent).toBe(`Sending "${OPTION}" in 60 s`);
    expect(line.node.textContent).toBe(`Sending "${OPTION}" in 60 sUndo`);
    expect(line.node.querySelector('.held-question')).toBeNull();
  });
  it('on another card names option and question, the question in a span of its own', () => {
    const line = heldLine(60, () => {}, true, false, true, { option: OPTION, question: QUESTION });
    expect(line.node.querySelector('.held-seconds')!.textContent).toBe(`Sending "${OPTION}" for "${QUESTION}" in 60 s`);
    expect(line.node.querySelector('.held-question')!.textContent).toBe(`"${QUESTION}"`);
  });
  it('seconds still change in place, and the question span stays the same node', () => {
    const line = heldLine(60, () => {}, true, false, true, { option: OPTION, question: QUESTION });
    const q = line.node.querySelector('.held-question');
    line.setSeconds(59);
    expect(line.node.querySelector('.held-seconds')!.textContent).toBe(`Sending "${OPTION}" for "${QUESTION}" in 59 s`);
    expect(line.node.querySelector('.held-question')).toBe(q);
    line.setNear(true);
    expect(line.node.querySelector('.held-seconds')!.textContent).toBe('Sending now');
    expect(line.node.querySelector('button')).toBeNull();
    line.setNear(false);
    expect(line.node.querySelector('.held-seconds')!.textContent).toBe(`Sending "${OPTION}" for "${QUESTION}" in 59 s`);
  });
  it('no option text known keeps today\'s words', () => {
    for (const names of [undefined, null, { option: '', question: QUESTION }] as const) {
      const line = heldLine(42, () => {}, true, false, true, names as any);
      expect(line.node.textContent).toBe('Sending in 42 sUndo');
    }
  });
  it('the card\'s own held line, with names given, keeps today\'s words', () => {
    const line = heldLine(42, () => {}, false, false, true, { option: OPTION, question: QUESTION });
    expect(line.node.textContent).toBe('Sending in 42 s · Undo. If your phone does not send it, this page says so when you come back.');
    expect(w12(42)).toBe('Sending in 42 s · Undo. If your phone does not send it, this page says so when you come back.');
    expect(w12First(42)).toBe('Sending in 42 s · Undo.');
  });
  it('the question sits in a span of its own and is never cut in the string', () => {
    const long = 'q'.repeat(3000);
    const line = heldLine(60, () => {}, true, false, true, { option: OPTION, question: long });
    expect(line.node.querySelector('.held-question')!.textContent).toBe(`"${long}"`);
  });
  it('the question is cut to one line by style on its own span, a long option is cut after it, and the tail never shrinks', () => {
    // hold.css and card.css are pinned, so the few properties are set on the spans themselves (CSP allows CSSOM).
    const line = heldLine(60, () => {}, true, false, true, { option: OPTION, question: QUESTION });
    const seconds = line.node.querySelector('.held-seconds') as HTMLElement;
    const q = line.node.querySelector('.held-question') as HTMLElement;
    const head = line.node.querySelector('.held-head') as HTMLElement;
    const tail = line.node.querySelector('.held-tail') as HTMLElement;
    expect([seconds.style.display, seconds.style.minWidth, seconds.style.flex]).toEqual(['flex', '0px', '1 1 auto']);
    // the question gives way first (shrink 1000 against the head's 1); the head is cut only once the question is gone
    expect([q.style.flex, q.style.overflow, q.style.textOverflow, q.style.whiteSpace, q.style.minWidth]).toEqual(['0 1000 auto', 'hidden', 'ellipsis', 'nowrap', '0px']);
    expect([head.style.flex, head.style.overflow, head.style.textOverflow, head.style.whiteSpace, head.style.minWidth]).toEqual(['0 1 auto', 'hidden', 'ellipsis', 'pre', '0px']);
    expect([tail.style.flex, tail.style.whiteSpace]).toEqual(['0 0 auto', 'pre']);
    // Sending now, and today's words, carry none of it.
    line.setNear(true);
    expect([seconds.style.display, seconds.style.minWidth, seconds.style.flex]).toEqual(['', '', '']);
    const plain = heldLine(60, () => {}, true, false, true);
    expect((plain.node.querySelector('.held-seconds') as HTMLElement).getAttribute('style')).toBeNull();
  });
});

describe('heavy strip and outbox rows unchanged', () => {
  it('the heavy strip is built as today, with no names', () => {
    const src = readFileSync(process.cwd() + '/site/public/app/view-heavy.js', 'utf8');
    expect(src).toContain('heldLine(secondsLeft(), () => void undo(held.id), true)');
    expect(heldLine(50, () => {}, true).node.textContent).toBe('Sending in 50 sUndo');
  });
  it('the outbox rows of Your answers are built as today, with no names', () => {
    const src = readFileSync(process.cwd() + '/site/public/app/view-answers.js', 'utf8');
    const call = /heldLine\(secs\(\), \(\) => \{[\s\S]*?\}, false[^)]*\)/.exec(src);
    expect(call).not.toBeNull();
    expect(call![0]).not.toContain('names');
    expect(heldLine(50, () => {}, false, false, false).node.textContent).toBe('Sending in 50 s · Undo.');
  });
});

describe('the strip in the page', () => {
  it('on another screen names option and question, and the seconds change in place', async () => {
    await start();
    expect(await holdIt()).toEqual({ ok: true });
    await advance(0);
    expect(strips()).toHaveLength(1);
    expect(seconds()).toBe(`Sending "${OPTION}" for "${QUESTION}" in 60 s`);
    expect(strips()[0]!.textContent).toBe(`Sending "${OPTION}" for "${QUESTION}" in 60 sUndo`);
    const node = strips()[0]!;
    await advance(1_000);
    expect(strips()).toEqual([node]);
    expect(seconds()).toBe(`Sending "${OPTION}" for "${QUESTION}" in 59 s`);
  });
  it('on its own card, with the held line hidden, names the option only', async () => {
    await start();
    expect(await holdIt()).toEqual({ ok: true });
    await go('#/item/v2-tap');
    gateOver();
    await advance(1_000);
    expect(strips()).toHaveLength(1);
    expect(seconds()).toBe(`Sending "${OPTION}" in 59 s`);
  });
  it('on its own chat sheet names the option only, and on another one names the question too', async () => {
    await start();
    expect(await holdIt()).toEqual({ ok: true });
    await go('#/chat/v2-tap');
    await advance(1_000);
    expect(app().querySelector('article.sheet[data-screen="chat"]')).not.toBeNull();
    expect(seconds()).toBe(`Sending "${OPTION}" in 59 s`);
    await go('#/chat/v2-confirm');
    await advance(1_000);
    expect(seconds()).toBe(`Sending "${OPTION}" for "${QUESTION}" in 58 s`);
  });
  it('the card\'s own held line keeps today\'s words', async () => {
    await start();
    expect(await holdIt()).toEqual({ ok: true });
    await go('#/item/v2-tap');
    const line = lineFor(ITEM)!.line as HTMLElement;
    expect(line.textContent).toBe(w12(60));
    expect(line.textContent).not.toContain(OPTION);
  });
});
