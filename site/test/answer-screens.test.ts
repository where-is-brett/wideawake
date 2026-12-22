// @vitest-environment happy-dom
// The answer screens: every outbox line and control on the card, in Your answers and on the switch screen; Dismiss across a
// reload; the tap guard; the Mac's reasons in words. These pin what is drawn, never how.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, setVisibility } from './fake-answering.ts';
import { switchDeps } from './fake-switch.ts';
import { useIdbFactory } from '../public/app/device-key.js';
import {
  holdAnswer, keepState, lineFor, needsYou, receiptLineFor, resetCardLines, resetHoldState, setCoordinatorForTests, startHold, undo, useAnswersChanged, useHold,
} from '../public/app/answer.js';
import { TAP_GUARD_MS, offers } from '../public/app/model.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { resetCardState } from '../public/app/view-confirm.js';
import { deps as answersDeps, openYourAnswers, receiptText, redrawYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { plugSwitch, renderSwitch, resetSwitchState } from '../public/app/view-switch.js';
import '../public/app/slots/hold.js';
import { h } from '../public/app/h.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const COORD = exampleDisplayV2.vocab.coordinator;

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let mode: Mode;
let reach: { up: boolean };

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const waitFor = async (label: string, cond: () => boolean, step = 1000) => {
  for (let rounds = 0; rounds < 50 && !cond(); rounds++) await advance(step);
  expect(cond(), label).toBe(true);
};
const sends = () => net.calls.filter((c) => c.url === '/api/answers');
const fetcher = (url: string, init?: any): Promise<any> => (reach.up ? net.fetcher(url, init) : Promise.reject(new Error('down')));
const deps = () => ({ fetcher, visitKey: fakeVisitKey(mode), answeringChanged: vi.fn() });
const display = () => ({ ...exampleDisplayV2, items: exampleDisplayV2.items.map((i) => ({ ...i, answerAt: `${i.id} desk` })) });
const stateOf = (over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode: mode.mode }, display: display(), ...over });
const draw = async (state: unknown = stateOf()) => {
  startHold(state as never);
  keepState(state as never);
  await advance(0);
};
const freshLoad = async (state: unknown = stateOf()) => {
  resetHoldState();
  resetYourAnswers();
  useHold(deps());
  setCoordinatorForTests(COORD);
  await draw(state);
};
const hold = (n = 1, item = ITEM) => {
  const it = itemById(item);
  const key = (offers(it as any) as any[])[0].key as string;
  return holdAnswer(signedFor(it, key, mode, n));
};
const cardWords = (item = ITEM) => [lineFor(item), receiptLineFor(item)].map((x) => (x === null ? '' : (x.line.textContent ?? ''))).join(' | ');
const cardLine = (item = ITEM) => (lineFor(item)?.line ?? null) as HTMLElement | null;
const buttonIn = (root: Element | null, label: string) => (root === null ? undefined : [...root.querySelectorAll('button')].find((b) => b.textContent === label));
const yourAnswers = async (state: unknown = stateOf()) => {
  answersDeps.post = async () => ({ status: 200, body: { held: [] } }) as never;
  openYourAnswers();
  const node = renderYourAnswers(state as never) as Element;
  app().replaceChildren(node);
  await advance(0);
  return node;
};
/** An answer sent while the Worker is down, then waiting to send. */
const waiting = async () => {
  // The Worker is down at the Confirm, which is when the send goes: it fails and the answer waits to send.
  reach.up = false;
  await hold();
  await advance(5_000);
  resetHoldState();
  vi.setSystemTime(T0.getTime() + 120_000);
  await freshLoad();
  await advance(5_000);
  expect(cardWords(), 'it waits to send').toContain('Waiting to send');
};
const NR = (reason: string) => ({ state: 'not-recorded', commit: null, reason, at: '2026-12-02T22:05:00Z' });
const macRow = (reason: string) => ({
  id: ID(7), item: ITEM, kind: 'tap', choice: 'proposed', text: 'No, email only.', day: '2026-12-03', at: '2026-12-02T22:00:00Z', sessionFrom: '2026-12-02T21:30:00Z', receipt: NR(reason),
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
  reach = { up: true };
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  plugSwitch(null);
  resetSwitchState();
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(MODES)('the answer screens, $mode', (m: Mode) => {
  beforeEach(() => {
    mode = m;
    useHold(deps());
    setCoordinatorForTests(COORD);
    // As the answers slot wires it: the list is drawn again when the hold changes.
    useAnswersChanged(redrawYourAnswers);
  });
  afterEach(() => useAnswersChanged(null));

  it('a held answer is drawn in Your answers with its seconds and Undo; Undo there takes it back and nothing is sent', async () => {
    await hold();
    await draw();
    await advance(10_000);
    const list = await yourAnswers();
    expect(list.textContent, 'the held line').toContain('Sending in 50 s');
    expect(list.textContent, 'it is not said to be sent or to wait').not.toContain('Waiting to send');
    const undoButton = buttonIn(list, 'Undo');
    expect(undoButton, 'Undo in Your answers').toBeTruthy();
    expect(list.textContent, 'the old sentence is gone').not.toContain('Leaving this page');
    await advance(1_000);
    undoButton!.click();
    await advance(1_000);
    expect(buttonIn(app(), 'Undo'), 'no Undo once taken back').toBeUndefined();
    await advance(10 * 60_000);
    expect(sends(), 'it went once, at the Confirm, and nothing is sent after the Undo').toHaveLength(1);
    expect(net.calls.filter((c) => c.url === '/api/answers/withdraw'), 'the Undo asked the site to withdraw it').toHaveLength(1);
  });

  it('the card line of a held answer has no "Leaving this page" sentence', async () => {
    await hold();
    await advance(1_000);
    expect(cardLine()?.textContent ?? '').toContain('Sending in 59 s');
    expect(cardLine()?.textContent ?? '').not.toContain('Leaving this page');
  });

  it('Cancelling… is drawn in Your answers too, with no Cancel or Dismiss', async () => {
    net.withdraw[0] = { status: 503, body: { error: 'guard' } };
    await waiting();
    await advance(1_000);
    buttonIn(cardLine(), 'Cancel')!.click();
    await advance(1_000);
    reach.up = true;
    const list = await yourAnswers();
    expect(list.textContent).toContain('Cancelling…');
    expect(list.textContent, 'no Cancel while cancelling').not.toContain('Waiting to send');
    expect(buttonIn(list, 'Cancel')).toBeUndefined();
    expect(buttonIn(list, 'Dismiss')).toBeUndefined();
  });

  it('Cancel in Your answers on a waiting answer works as it does on the card: nothing is sent, and the row goes', async () => {
    await waiting();
    const list = await yourAnswers();
    const cancel = buttonIn(list, 'Cancel');
    expect(cancel, 'Cancel in Your answers').toBeTruthy();
    await advance(1_000);
    cancel!.click();
    await advance(1_000);
    reach.up = true;
    window.dispatchEvent(new Event('online'));
    await advance(10 * 60_000);
    expect(sends(), 'nothing is ever sent').toHaveLength(0);
    expect(cardWords()).not.toContain('Waiting to send');
  });

  it('a cancel that lost the race to the site reads "Sent: it arrived before you cancelled" on the card, and Your answers no longer shows it as waiting', async () => {
    net.withdraw[0] = { status: 200, body: { state: 'held' } };
    await waiting();
    await advance(1_000);
    buttonIn(cardLine(), 'Cancel')!.click();
    await advance(1_000);
    reach.up = true;
    window.dispatchEvent(new Event('online'));
    await waitFor('the line says it arrived', () => cardWords().includes('Sent: it arrived before you cancelled'));
    expect(cardWords(), 'it is not Cancelling any more').not.toContain('Cancelling…');
    const list = await yourAnswers();
    expect(list.textContent).not.toContain('Cancelling…');
    expect(list.textContent).not.toContain('Waiting to send');
    expect(sends(), 'it was not sent again').toHaveLength(0);
  });

  it('Cancel and Dismiss take the tap guard: a tap inside it does nothing, one after it does', async () => {
    // The send is at the Confirm; its retries (3, 13 and 43 s) fail too, so it is still waiting past the minute.
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    await hold();
    await draw();
    await advance(60_000);
    await waitFor('it waits to send', () => cardWords().includes('Waiting to send'), 10);
    const cancel = buttonIn(cardLine(), 'Cancel');
    expect(cancel, 'Cancel is drawn').toBeTruthy();
    cancel!.click();
    await advance(0);
    expect(cardWords(), 'a tap inside the guard did nothing').toContain('Waiting to send');
    await advance(TAP_GUARD_MS + 1);
    buttonIn(cardLine(), 'Cancel')!.click();
    await advance(1_000);
    expect(cardWords(), 'a tap after the guard cancels').not.toContain('Waiting to send');

    resetHoldState();
    resetYourAnswers();
    idb = fakeIdb();
    useIdbFactory(idb.factory);
    useHold(deps());
    net = fakeFetch();
    net.answers[0] = { status: 422, body: { error: 'barred' } };
    await hold(2);
    await draw();
    // The refusal comes at the Confirm now, so Dismiss is drawn then and its guard runs from there.
    await waitFor('the refusal is drawn', () => cardWords().includes('Not delivered'), 10);
    const dismiss = buttonIn(cardLine(), 'Dismiss');
    expect(dismiss, 'Dismiss is drawn').toBeTruthy();
    dismiss!.click();
    await advance(0);
    expect(cardWords(), 'a tap inside the guard did nothing').toContain('Not delivered');
    await advance(TAP_GUARD_MS + 1);
    buttonIn(cardLine(), 'Dismiss')!.click();
    await advance(1_000);
    expect(cardWords(), 'a tap after the guard dismisses').not.toContain('Not delivered');
  });

  it('a refusal row in Your answers has Dismiss; Dismiss takes it from the card and the list, and it stays gone after a reload', async () => {
    net.answers[0] = { status: 422, body: { error: 'barred' } };
    await hold();
    await draw();
    await advance(60_000);
    await waitFor('the refusal is drawn', () => cardWords().includes('Not delivered'));
    let list = await yourAnswers();
    expect(list.textContent).toMatch(/Not delivered: \S/);
    await advance(1_000);
    buttonIn(list, 'Dismiss')!.click();
    await advance(1_000);
    expect(cardWords(), 'gone from the card').not.toContain('Not delivered');
    expect(app().textContent ?? '', 'gone from the list').not.toContain('Not delivered');
    await freshLoad();
    list = await yourAnswers();
    expect(list.textContent, 'still gone after a reload').not.toContain('Not delivered');
    expect(cardWords()).not.toContain('Not delivered');
    expect(sends(), 'sent once').toHaveLength(1);
  });

  it("the Mac's refusal: the card and Your answers read Not delivered with the reason and offer Dismiss; Dismiss clears the card line and the count, and the Worker's row stays without Dismiss", async () => {
    const state = stateOf({ yourAnswers: [macRow('changed')] });
    await freshLoad(state);
    expect(cardWords(), 'the card line').toMatch(/Not delivered: \S/);
    expect(needsYou().map((x) => x.item), 'it needs him again').toContain(ITEM);
    let list = await yourAnswers(state);
    expect(list.textContent, "the Worker's row").toMatch(/Not delivered: \S/);
    expect(buttonIn(list, 'Dismiss'), 'Your answers offers Dismiss').toBeTruthy();
    await advance(1_000);
    buttonIn(list, 'Dismiss')!.click();
    await advance(1_000);
    await freshLoad(state);
    expect(cardWords(), 'no card line after Dismiss, across a reload').not.toContain('Not delivered');
    expect(needsYou().map((x) => x.item), 'no longer counted').not.toContain(ITEM);
    list = await yourAnswers(state);
    expect(list.textContent, "the Worker's row is still the record").toMatch(/Not delivered: \S/);
    expect(buttonIn(list, 'Dismiss'), 'with no Dismiss left').toBeUndefined();
  });

  it('Cancel and Dismiss in Your answers take the tap guard too', async () => {
    net.answers[0] = { status: 422, body: { error: 'barred' } };
    await hold();
    await draw();
    await advance(60_000);
    await waitFor('the refusal is drawn', () => cardWords().includes('Not delivered'), 10);
    const list = await yourAnswers();
    buttonIn(list, 'Dismiss')!.click();
    await advance(0);
    expect(list.textContent, 'a tap inside the guard did nothing').toContain('Not delivered');
    await advance(TAP_GUARD_MS + 1);
    buttonIn(list, 'Dismiss')!.click();
    await advance(1_000);
    expect(app().textContent ?? '', 'a tap after the guard dismisses').not.toContain('Not delivered');
  });

  it('a Mac row that is Picked up or Done offers no Dismiss', async () => {
    for (const state of ['picked-up', 'landed']) {
      resetYourAnswers();
      const row = { ...macRow('barred'), receipt: { state, commit: state === 'landed' ? 'c0ffee' : null, reason: null, at: '2026-12-02T22:05:00Z' } };
      const list = await yourAnswers(stateOf({ yourAnswers: [row] }));
      expect(buttonIn(list, 'Dismiss'), state).toBeUndefined();
    }
  });

});

describe.each(MODES)('R5: the switch screen tells him what switching sends, $mode', (m: Mode) => {
  beforeEach(() => {
    mode = m;
    useHold(deps());
    setCoordinatorForTests(COORD);
    location.hash = '#/switch';
  });
  const screen = async (switchMode: 'on' | 'off') => {
    const f = await switchDeps();
    // The switch fake brings its own store for the device key: the answers' store is put back.
    useIdbFactory(idb.factory);
    plugSwitch(f.deps as any);
    const node = renderSwitch(stateOf({ answering: { ...ANSWERING_ON, mode: switchMode, offOffered: true } }), f.actions as any) as Element;
    await advance(0);
    return node;
  };
  const ONE = '1 answer is still in its Undo minute. Switching sends it now.';
  const MANY = (n: number) => `${n} answers are still in their Undo minute. Switching sends them now.`;

  it.each(['on', 'off'] as const)('no line with nothing held, the singular line with one, the plural with two (screen mode %s)', async (switchMode) => {
    expect((await screen(switchMode)).textContent, 'nothing held').not.toContain('Undo minute');
    // Confirmed on a hidden page, so the answers are held on the phone: a shown page sends at once.
    setVisibility('hidden');
    await hold(1, ITEM);
    await advance(1_000);
    const one = (await screen(switchMode)).textContent ?? '';
    expect(one, 'one held').toContain(ONE);
    expect(one).not.toContain('answers are still');
    await hold(2, OTHER);
    await advance(1_000);
    const two = (await screen(switchMode)).textContent ?? '';
    expect(two, 'two held').toContain(MANY(2));
    expect(two).not.toContain(ONE);
  });

  it('an answer taken back, or already sent, is not counted', async () => {
    // Confirmed on a hidden page, so the answers are held on the phone: a shown page sends at once.
    setVisibility('hidden');
    await hold(1, ITEM);
    await hold(2, OTHER);
    await advance(1_000);
    expect(((await screen('on')).textContent ?? '')).toContain(MANY(2));
    expect(await undo(ID(2), 'line')).toBe(true);
    await advance(0);
    expect((await screen('on')).textContent ?? '', 'one left').toContain(ONE);
    expect(sends(), 'nothing sent while hidden').toHaveLength(0);
    setVisibility('visible');
    await advance(0);
    expect(sends(), 'the one left is sent at the show').toHaveLength(1);
    expect((await screen('on')).textContent ?? '', 'none left: the one sent is at the site').not.toContain('Undo minute');
    await advance(60_000);
    expect(sends(), 'the one left was sent at the show, and none later').toHaveLength(1);
    expect(net.calls.filter((c) => c.url === '/api/answers/withdraw'), 'the one taken back was held on the phone: nothing to withdraw').toHaveLength(0);
    expect((await screen('on')).textContent ?? '', 'none left').not.toContain('Undo minute');
  });

  it('an answer confirmed on a shown page is at the site: the switch screen draws no Undo minute line for it', async () => {
    await hold(1, ITEM);
    await advance(1_000);
    expect(sends(), 'sent at its Confirm').toHaveLength(1);
    expect((await screen('on')).textContent ?? '', 'no line').not.toContain('Undo minute');
    expect((await screen('off')).textContent ?? '', 'no line').not.toContain('Undo minute');
  });
});

describe('the eight Mac reasons that have words', () => {
  const VOCAB = { coordinator: 'the lead', answerPlace: 'the lead session' };
  it.each(['answer-signature', 'outside-session', 'check-off', 'changed', 'session', 'answered', 'behind', 'too-old'])('%s reads "Not delivered: <words>"', (reason) => {
    expect(receiptText(NR(reason), VOCAB), reason).toMatch(/^Not delivered: \S.*[.]$/);
  });
  it('one exact line', () => {
    expect(receiptText(NR('changed'), VOCAB)).toBe('Not delivered: the question changed since you saw it.');
  });
});
