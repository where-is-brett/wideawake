// @vitest-environment happy-dom
// Walk 1.3: a row of Your answers says "Sent · time" from this load's own 201, and a row that said "Sent" keeps it on
// this load when the Worker stops listing it (the schema guard tripped: no rows from the Worker, the held ask refused).
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { answeringState } from './fake-answering.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor } from './fake-hold.ts';
import { fakeIdb } from './fake-idb.ts';
import { useIdbFactory } from '../public/app/device-key.js';
import { holdAnswer, resetHoldState, sentOfLoad, useHold } from '../public/app/answer.js';
import { shortTime } from '../public/app/model.js';
import { deps, openYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { h } from '../public/app/h.js';


const NOW = new Date('2026-12-02T12:00:00Z');
const MIN = 60_000;
const display = { ...exampleDisplayV2, items: exampleDisplayV2.items.map((i) => ({ ...i, answerAt: `${i.id} desk` })) };
const stateWith = (yourAnswers: unknown) => answeringState({ display, yourAnswers });
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

type Rec = { id: string; item: string; choice: 'proposed'; text: string; at: number; state: 'held' | 'sending' };
const rec = (n: number, item: string, minutes: number): Rec => ({ id: ID(n), item, choice: 'proposed', text: `window ${n}`, at: Date.now() - minutes * MIN, state: 'sending' });
const workerRow = (r: Rec) => ({
  id: r.id,
  item: r.item,
  kind: 'tap',
  choice: 'proposed',
  text: r.text,
  day: '2026-12-02',
  at: new Date(r.at).toISOString(),
  sessionFrom: '2026-12-02T09:30:00Z',
  receipt: null,
});

let posts = 0;
function fakeWindow(records: Rec[], reply: unknown) {
  posts = 0;
  deps.ownList = async () => records.map((r) => ({ ...r }));
  deps.post = () => {
    posts++;
    return Promise.resolve(reply as { status: number; body: unknown });
  };
}
/** This load's hold, as the two read-only views give it. */
function fakeLoad(live: string[], sent: [string, number | null][]) {
  deps.liveIds = () => new Set(live);
  (deps as Record<string, unknown>).sentOfLoad = () => new Map(sent);
}
async function opened(state: unknown) {
  openYourAnswers();
  const node = renderYourAnswers(state as never) as Element;
  document.getElementById('app')!.replaceChildren(node);
  await flush();
  return node;
}
/** Each row's answer and its status line ('' for none). */
const lines = (node: Element) =>
  [...node.querySelectorAll('section.answer-entry')].map((c) => `${c.querySelector('.answer-text')!.textContent}|${c.querySelector('.answer-status')?.textContent ?? ''}`);
const sentAt = (r: Rec) => `Sent · ${shortTime(new Date(r.at).toISOString(), NOW)}`;
const sentAtTime = (ms: number) => `Sent · ${shortTime(new Date(ms).toISOString(), NOW)}`;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  resetYourAnswers();
});
afterEach(() => {
  resetYourAnswers();
  vi.useRealTimers();
});

describe('Your answers after the walk (G1)', () => {
  it("a send of this load the Worker took with its 201 says Sent · time, before any state lists it; held and sending ones say nothing yet", async () => {
    const sent = rec(1, 'v2-tap', 2);
    const sending = rec(2, 'v2-confirm', 1);
    fakeWindow([sent, sending], { status: 200, body: { held: [] } });
    // The 201 came a minute after the answer was made: the row shows the 201's time.
    const took = sent.at + MIN;
    fakeLoad([sent.id, sending.id], [[sent.id, took]]);
    const node = await opened(stateWith([]));
    expect(sentAtTime(took)).not.toBe(sentAt(sent));
    expect(lines(node).sort()).toEqual([`window 1|${sentAtTime(took)}`, `window 2|`]);
    // This load's own answers are never asked about.
    expect(posts).toBe(0);
  });

  it('a row the Worker listed as Sent keeps Sent on this load when the Worker stops listing it and the held ask is refused', async () => {
    const r = rec(3, 'v2-tap', 10);
    fakeWindow([r], { status: 422, body: { error: 'guard' } });
    fakeLoad([], []);
    const first = await opened(stateWith([workerRow(r)]));
    expect(lines(first)).toEqual([`window 3|${sentAt(r)}`]);
    // The guard trips: the next state has no rows from the Worker, and the ask about the record is refused.
    const after = await opened(stateWith([]));
    expect(posts).toBe(1);
    expect(lines(after)).toEqual([`window 3|${sentAt(r)}`]);
  });

  it('a send of this load that said Sent keeps it with the guard tripped, after it leaves the hold', async () => {
    const r = rec(4, 'v2-tap', 1);
    fakeWindow([r], { status: 422, body: { error: 'guard' } });
    const took = r.at + 30_000;
    fakeLoad([r.id], [[r.id, took]]);
    expect(lines(await opened(stateWith([])))).toEqual([`window 4|${sentAtTime(took)}`]);
    fakeLoad([], []);
    expect(lines(await opened(stateWith([])))).toEqual([`window 4|${sentAtTime(took)}`]);
  });

  it('a row the Worker later reports Not recorded is not drawn Sent again when the guard trips', async () => {
    const r = rec(8, 'v2-tap', 10);
    fakeWindow([r], { status: 422, body: { error: 'guard' } });
    fakeLoad([], []);
    expect(lines(await opened(stateWith([workerRow(r)])))).toEqual([`window 8|${sentAt(r)}`]);
    const refused = { ...workerRow(r), receipt: { state: 'not-recorded', commit: null, reason: 'answered', at: '2026-12-02T11:55:00Z' } };
    expect(lines(await opened(stateWith([refused])))[0]).toMatch(/^window 8\|Not delivered/);
    expect(lines(await opened(stateWith([])))).toEqual([`window 8|`]);
  });

  it('a send of this load the Worker reports Not recorded is not drawn Sent from the hold either', async () => {
    const r = rec(9, 'v2-tap', 1);
    fakeWindow([r], { status: 422, body: { error: 'guard' } });
    fakeLoad([r.id], [[r.id, r.at + 30_000]]);
    const refused = { ...workerRow(r), receipt: { state: 'not-recorded', commit: null, reason: 'answered', at: '2026-12-02T11:59:00Z' } };
    expect(lines(await opened(stateWith([refused])))[0]).toMatch(/^window 9\|Not delivered/);
    expect(lines(await opened(stateWith([])))).toEqual([`window 9|`]);
  });

  it('a sent entry with no time on this load (sentOfLoad gives null) says Sent with no time', async () => {
    const r = rec(7, 'v2-tap', 1);
    fakeWindow([r], { status: 200, body: { held: [] } });
    fakeLoad([r.id], [[r.id, null]]);
    expect(lines(await opened(stateWith([])))).toEqual([`window 7|Sent`]);
  });

  it('a record never said Sent on this load is not made Sent by the refused ask', async () => {
    const r = rec(5, 'v2-tap', 10);
    fakeWindow([r], { status: 422, body: { error: 'guard' } });
    fakeLoad([], []);
    expect(lines(await opened(stateWith([])))).toEqual([`window 5|`]);
  });

  it('a reset (a fresh load) forgets what was said Sent', async () => {
    const r = rec(6, 'v2-tap', 10);
    fakeWindow([r], { status: 422, body: { error: 'guard' } });
    fakeLoad([], []);
    expect(lines(await opened(stateWith([workerRow(r)])))).toEqual([`window 6|${sentAt(r)}`]);
    resetYourAnswers();
    fakeWindow([r], { status: 422, body: { error: 'guard' } });
    fakeLoad([], []);
    expect(lines(await opened(stateWith([])))).toEqual([`window 6|`]);
  });
});

describe('sentOfLoad, the hold\'s read-only view of this load\'s sent answers', () => {
  const m = MODES[0]!;
  let net: ReturnType<typeof fakeFetch>;
  beforeEach(() => {
    net = fakeFetch();
    resetHoldState();
    useIdbFactory(fakeIdb().factory);
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: () => {} });
  });
  afterEach(() => {
    resetHoldState();
    useHold(null);
    useIdbFactory(null);
  });

  it('gives each sent id with its 201 time; a held, a refused one are not in it; a new Map each call', async () => {
    expect(sentOfLoad()).toEqual(new Map());
    expect(await holdAnswer(signedFor(itemById('v2-tap'), 'proposed', m, 1))).toEqual({ ok: true });
    expect(sentOfLoad().size).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    const first = sentOfLoad();
    const took = first.get(ID(1));
    expect(typeof took).toBe('number');
    expect(took!).toBeGreaterThanOrEqual(NOW.getTime() + 60_000);
    first.clear();
    expect(sentOfLoad()).not.toBe(first);
    expect(sentOfLoad().get(ID(1))).toBe(took);
    // The second send to the answer route is refused (the queue is read by the route's call count).
    net.answers[1] = { status: 409, body: { error: 'answered' } };
    expect(await holdAnswer(signedFor(itemById('v2-confirm'), 'option-1', m, 2))).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect([...sentOfLoad().keys()]).toEqual([ID(1)]);
  });

  it('Your answers draws a real send of this load "Sent" with the 201 time, its record still in the window', async () => {
    expect(await holdAnswer(signedFor(itemById('v2-tap'), 'proposed', m, 1))).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    const took = sentOfLoad().get(ID(1))!;
    fakeWindow([{ id: ID(1), item: 'v2-tap', choice: 'proposed', text: 'window 1', at: NOW.getTime(), state: 'sending' }], { status: 200, body: { held: [] } });
    expect(lines(await opened(stateWith([])))).toEqual([`window 1|${sentAtTime(took)}`]);
  });
});
