// @vitest-environment happy-dom
// The outbox's last fixes: an undone answer held in memory alone is never sent later, a Sent whose store write failed
// stays Sent, the refusal table's own words, the switch screen's count kept right while it is open, and a failed claim
// that waits before it is tried again. These pin what is drawn, spoken and sent, never how.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, setVisibility } from './fake-answering.ts';
import { switchDeps } from './fake-switch.ts';
import { useIdbFactory } from '../public/app/device-key.js';
import {
  answerPhase, cancel, holdAnswer, keepState, lineFor, receiptLineFor, resetCardLines, resetHoldState, setCoordinatorForTests, startHold, undo,
  useAnswersChanged, useHold,
} from '../public/app/answer.js';
import { offers } from '../public/app/model.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { resetCardState } from '../public/app/view-confirm.js';
import { deps as answersDeps, openYourAnswers, redrawYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { plugSwitch, renderSwitch, resetSwitchState } from '../public/app/view-switch.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { W14 } from '../public/app/view-answers.js';
import '../public/app/slots/hold.js';
import { WRITE_TIMEOUT_MS } from '../public/app/write.js';
import { h } from '../public/app/h.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const OTHER = 'v2-confirm';
const COORD = exampleDisplayV2.vocab.coordinator;
const LOSE = 'Closing this page will lose this answer.';
const CHANGED = 'Not delivered: the question changed. Answer it again.';
const ROW8 = (words: string) => `Not delivered: the site refused it (${words})`;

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
/** Waits on a condition in at most 50 rounds of `step` ms, and ends in a labelled expect. */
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
const stored = () => idb.dump('held') as any[];
const yourAnswers = async (state: unknown = stateOf()) => {
  answersDeps.post = async () => ({ status: 200, body: { held: [] } }) as never;
  openYourAnswers();
  const node = renderYourAnswers(state as never) as Element;
  app().replaceChildren(node);
  await advance(0);
  return node;
};
/** The text of the one status line of Your answers' row for the item's question. */
const rowStatus = (list: Element) => list.querySelector('section.card p.answer-status')?.textContent ?? '';
/** What the announcer has said, each change once: sampled every 50 ms, which each write stands longer than. */
let seen: string[] = [];
const region = () => (document.body.querySelector('[aria-live]')?.textContent ?? '');
const sample = () => {
  const now = region();
  if (seen.length === 0 || seen[seen.length - 1] !== now) seen.push(now);
};
const heard = () => seen.filter((x) => x !== '');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
  reach = { up: true };
  seen = [];
  resetAnnouncerForTests();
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
  resetAnnouncerForTests();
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

describe.each(MODES)('the outbox, last fixes, $mode', (m: Mode) => {
  beforeEach(() => {
    mode = m;
    useHold(deps());
    setCoordinatorForTests(COORD);
    useAnswersChanged(redrawYourAnswers);
  });
  afterEach(() => useAnswersChanged(null));

  describe('F2: an answer he undid is never sent later', () => {
    /** A hold whose write hangs past the write timeout, so it is held in memory alone; then the write commits late. */
    const lateWrite = async (deleteFailures: number) => {
      const release = idb.stallNext();
      const p = hold();
      await advance(WRITE_TIMEOUT_MS);
      expect(await p, 'held in memory').toEqual({ ok: true });
      expect(cardWords(), 'it warns that closing loses it').toContain(LOSE);
      for (let i = 0; i < deleteFailures; i++) idb.failNext('delete');
      release();
      await advance(0);
      expect(stored().map((r) => r.id), 'the late write landed, and its clean-up delete failed').toContain(ID(1));
    };

    it('a write that hangs, then commits late; the clean-up delete fails once; Undo: a fresh load sends nothing and draws nothing', async () => {
      await hold(2, OTHER);
      await advance(0);
      await lateWrite(1);
      expect(sends(), 'each Confirm sent its answer at once').toHaveLength(2);
      expect(await undo(ID(1)), 'Undo took').toBe(true);
      await advance(0);
      expect(stored().map((r) => r.id), "Undo deleted its own late record at once, and only that one").toEqual([ID(2)]);
      expect(await undo(ID(2)), 'the other answer is taken back too, so nothing is due').toBe(true);
      await advance(1_000);
      await freshLoad();
      await advance(10 * 60_000);
      expect(sends(), 'nothing is sent after the two Confirm sends').toHaveLength(2);
      expect(lineFor(ITEM), 'nothing is drawn').toBeNull();
    });

    it('the clean-up delete of a late write that failed is tried again at the retry gaps while the page lives', async () => {
      await lateWrite(2);
      await advance(2_900);
      expect(stored().map((r) => r.id), 'not tried again before the first gap').toEqual([ID(1)]);
      await advance(200);
      expect(stored().map((r) => r.id), 'the first retry failed too').toEqual([ID(1)]);
      await advance(9_800);
      expect(stored().map((r) => r.id), 'not before the second gap').toEqual([ID(1)]);
      await advance(200);
      expect(stored(), 'deleted at the second gap').toEqual([]);
      expect(cardWords(), 'still held in memory, with its warning').toContain(LOSE);
    });

    it('Cancel of a memory-only answer whose late record outlived every clean-up delete deletes that record at once: a fresh load sends nothing', async () => {
      reach.up = false;
      // The clean-up delete and its retries at +3, +13 and +43 s all fail.
      await lateWrite(4);
      await advance(60_000 - WRITE_TIMEOUT_MS + 1_000);
      expect(cardWords(), 'its try failed: it waits to send').toContain('Waiting to send');
      expect(stored().map((r) => r.id), 'the late record is still stored').toEqual([ID(1)]);
      expect(await cancel(ID(1)), 'Cancel took').toBe(true);
      await advance(0);
      expect(stored(), 'Cancel deleted the record at once').toEqual([]);
      reach.up = true;
      await freshLoad();
      await advance(10 * 60_000);
      expect(sends(), 'nothing is sent').toHaveLength(0);
      expect(lineFor(ITEM), 'nothing is drawn').toBeNull();
    });
  });

  it('S1: a 201 whose store write then fails stays Sent: Sent said once, never Waiting to send, the count never rises, the record goes at a retry gap, nothing is sent again', async () => {
    // Confirm sends at once and the first four tries fail (at +0, +3, +13 and +43 s), so the fifth, held in flight, is
    // the first to reach the site after the minute: its 201 marks Sent at once.
    for (let i = 0; i < 4; i++) net.answers[i] = 'reject';
    net.answers[4] = HOLD;
    await hold();
    await draw();
    await advance(60_000);
    await waitFor('the fifth send is in flight', () => sends().length === 5);
    for (let t = 0; t < 1_000; t += 50) {
      sample();
      await advance(50);
    }
    idb.failNext('delete');
    net.release(4);
    let deleted = false;
    for (let t = 0; t < 40_000; t += 50) {
      await advance(50);
      sample();
      expect(cardWords(), `Sent at +${t} ms`).toContain('Sent');
      expect(cardWords(), `never Waiting to send at +${t} ms`).not.toContain('Waiting to send');
      expect(answerPhase(ITEM), `the count never rises at +${t} ms`).not.toBe('sending');
      if (stored().length === 0) deleted = true;
    }
    expect(deleted, 'the record was deleted at a retry gap').toBe(true);
    expect(heard().filter((x) => x === W14.sent), 'Sent is said once').toHaveLength(1);
    await advance(10 * 60_000);
    expect(sends(), 'nothing is sent again after the 201').toHaveLength(5);
  });

  it('A: a claim the store keeps refusing is not tried again for 3 s, and is by 3 s', async () => {
    // Confirm sends at once while the page is shown, so the claim is first made at the show of a page that was hidden.
    setVisibility('hidden');
    await hold();
    await draw();
    await advance(1_000);
    expect(sends(), 'a hidden page claims and sends nothing').toHaveLength(0);
    const before = idb.transactions.filter((t) => t.mode === 'readwrite').length;
    for (let i = 0; i < 40; i++) idb.failNext('put');
    const claims = () => idb.transactions.filter((t) => t.mode === 'readwrite').length - before;
    setVisibility('visible');
    await advance(0);
    expect(claims(), 'the show claims once').toBe(1);
    await advance(2_900);
    expect(claims(), 'no second claim before 3 s').toBe(1);
    await advance(200);
    expect(claims(), 'one more claim by 3 s').toBe(2);
    expect(sends(), 'nothing is sent while the claim fails').toHaveLength(0);
  });

  describe("the refusal table's words", () => {
    /** A send refused with this reply: the card's line and Your answers' row once it is drawn. */
    const refusedWith = async (reply: unknown) => {
      net.answers[0] = reply as never;
      await hold();
      await draw();
      await advance(60_000);
      await waitFor('the refusal is drawn', () => cardWords().includes('Not delivered'), 10);
    };

    it.each([
      ['barred', { status: 422, body: { error: 'barred' } }, 'this item does not take answers from here'],
      ['kind', { status: 422, body: { error: 'kind' } }, 'the wrong kind of answer'],
      ['text', { status: 422, body: { error: 'text' } }, 'the text is too long'],
      ['too-large', { status: 413, body: { error: 'too-large' } }, 'the answer is too large'],
      ['answer-signature', { status: 422, body: { error: 'answer-signature' } }, "this phone's key did not check"],
      ['version', { status: 422, body: { error: 'version' } }, 'this page is out of date: reload it'],
      ['not-issued', { status: 422, body: { error: 'not-issued' } }, 'this page was out of step: reload it'],
      ['mode', { status: 422, body: { error: 'mode' } }, 'the Face ID setting did not match'],
      ['session', { status: 422, body: { error: 'session' } }, 'your sign-in had ended'],
      ['guard', { status: 422, body: { error: 'guard' } }, 'the site could not check it'],
      ['400', { status: 400, body: { error: 'Bad request' } }, 'the site could not read it'],
      ['404 off', { status: 404, body: { error: 'Not found' } }, 'answering is switched off'],
    ])('row 8, %s: "Not delivered: the site refused it (<reason>)" with Dismiss, Confirm kept, the same words in Your answers', async (_name, reply, words) => {
      await refusedWith(reply);
      const line = lineFor(ITEM)!;
      expect(line.line.textContent).toBe(`${ROW8(words)} Dismiss`);
      expect(line.confirm, 'Confirm is kept').toBe(true);
      const list = await yourAnswers();
      expect(rowStatus(list)).toMatch(new RegExp('^' + ROW8(words).replace(/[()]/g, '\\$&') + ' Dismiss'));
      expect(list.textContent ?? '').not.toContain('try again later');
    });

    it('a word the page does not know, on a 422: "Not delivered: the site refused it (no reason given)" with Dismiss and Confirm', async () => {
      await refusedWith({ status: 422, body: { error: 'made-up-word' } });
      expect(lineFor(ITEM)!.line.textContent).toBe(`${ROW8('no reason given')} Dismiss`);
      expect(lineFor(ITEM)!.confirm).toBe(true);
      expect(rowStatus(await yourAnswers())).toMatch(/^Not delivered: the site refused it \(no reason given\) Dismiss/);
    });

    it('row 6, a 422 rev with the item still listed: "Not delivered: the question changed. Answer it again." with Dismiss and Confirm, after the next state too', async () => {
      await refusedWith({ status: 422, body: { error: 'rev' } });
      expect(lineFor(ITEM)!.line.textContent).toBe(`${CHANGED} Dismiss`);
      expect(lineFor(ITEM)!.confirm).toBe(true);
      // The next state still lists the item: the refusal stays, with the same words.
      await draw(stateOf());
      await advance(1_000);
      expect(lineFor(ITEM)!.line.textContent).toBe(`${CHANGED} Dismiss`);
      expect(lineFor(ITEM)!.confirm).toBe(true);
      expect(rowStatus(await yourAnswers())).toMatch(/^Not delivered: the question changed\. Answer it again\. Dismiss/);
    });
  });

  describe('R5: the switch screen keeps its count right while it is open', () => {
    beforeEach(() => {
      location.hash = '#/switch';
    });
    const screen = async () => {
      const f = await switchDeps();
      useIdbFactory(idb.factory);
      plugSwitch(f.deps as any);
      const node = renderSwitch(stateOf({ answering: { ...ANSWERING_ON, mode: m.mode, offOffered: true } }), f.actions as any) as Element;
      await advance(0);
      return node;
    };
    const ONE = '1 answer is still in its Undo minute. Switching sends it now.';
    const MANY = (n: number) => `${n} answers are still in their Undo minute. Switching sends them now.`;

    it('one answer held on a hidden page: the line goes at the minute end, with no new draw by the test, and the answer is sent at the show', async () => {
      // Confirmed on a hidden page, so the answer is held on the phone: a shown page sends at once.
      setVisibility('hidden');
      await hold();
      await advance(1_000);
      const node = await screen();
      expect(node.textContent, 'one held').toContain(ONE);
      await advance(59_000);
      expect(sends(), 'nothing sent while hidden').toHaveLength(0);
      expect(node.textContent, 'the line is gone at the minute end, before the show').not.toContain('Undo minute');
      setVisibility('visible');
      await waitFor('sent when due', () => sends().length === 1);
      expect(node.textContent, 'the line is gone').not.toContain('Undo minute');
    });

    it('an Undo made elsewhere changes the count in place', async () => {
      // Confirmed on a hidden page, so the answers are held on the phone: a shown page sends at once.
      setVisibility('hidden');
      await hold(1, ITEM);
      await hold(2, OTHER);
      await advance(1_000);
      const node = await screen();
      expect(node.textContent).toContain(MANY(2));
      expect(await undo(ID(2), 'line')).toBe(true);
      await advance(0);
      expect(node.textContent, 'one left').toContain(ONE);
      expect(node.textContent).not.toContain(MANY(2));
    });

    it('the minute running out while hidden: nothing is sent, and the line goes', async () => {
      // Confirm on a hidden page claims nothing (a shown page sends at once), so the answer waits in its minute.
      setVisibility('hidden');
      await hold();
      await advance(1_000);
      const node = await screen();
      expect(node.textContent).toContain(ONE);
      await advance(60_000);
      expect(sends(), 'nothing sent while hidden').toHaveLength(0);
      expect(node.textContent, 'no longer in its minute').not.toContain('Undo minute');
    });

    it('an answer still being written is counted', async () => {
      // Confirmed on a hidden page, so the answer is held on the phone once written: a shown page sends at once.
      setVisibility('hidden');
      const release = idb.stallNext();
      void hold();
      await advance(0);
      const node = await screen();
      expect(node.textContent, 'counted while its write is out').toContain(ONE);
      release();
      await advance(0);
      expect(node.textContent, 'still counted once held').toContain(ONE);
    });

    it('an answer confirmed on a shown page is at the site: the switch screen draws no Undo minute line for it', async () => {
      await hold();
      await advance(1_000);
      expect(sends(), 'sent at its Confirm').toHaveLength(1);
      const node = await screen();
      expect(node.textContent, 'no line').not.toContain('Undo minute');
      await advance(59_000);
      expect(node.textContent, 'still no line').not.toContain('Undo minute');
      expect(sends(), 'sent once only').toHaveLength(1);
    });
  });
});
