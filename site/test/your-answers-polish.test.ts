// @vitest-environment happy-dom
// Polish Home, Your answers: the row's parts, the refused row, the redraw in place, the empty state, the Home entry.
import { readFileSync } from 'node:fs';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { answeringState } from './fake-answering.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor } from './fake-hold.ts';
import { useIdbFactory } from '../public/app/device-key.js';
import { holdAnswer, liveIds, refusedOfLoad, resetHoldState, undo, useAnswersChanged, useHold } from '../public/app/answer.js';
import { w31 } from '../public/app/view-held.js';
import { W33, deps, openYourAnswers, redrawYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { renderHome } from '../public/app/view-home.js';
import { h } from '../public/app/h.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';


const NOW = new Date('2026-12-02T10:00:00Z'); // 23:00 on 2 December in the tests' zone
const MIN = 60_000;
const display = {
  ...exampleDisplayV2,
  items: exampleDisplayV2.items.map((i) => ({ ...i, answerAt: `${i.id} desk` })),
};
const COORD = (display.vocab as { coordinator: string }).coordinator;
const W31_TEXT = w31(COORD);
const GONE = 'A decision no longer on the dashboard';
const TAP_Q = 'Should the form ask for a phone number?';

const row = (over: Record<string, unknown> = {}) => ({
  id: '00000000000000000000000001',
  item: 'v2-tap',
  kind: 'tap',
  choice: 'proposed',
  text: 'Yes',
  day: '2026-12-02',
  at: '2026-12-02T08:00:00Z',
  sessionFrom: '2026-12-02T07:30:00Z',
  receipt: null,
  ...over,
});
const stateWith = (yourAnswers: unknown) => answeringState({ display, yourAnswers });
const cards = (node: Node) => [...(node as Element).querySelectorAll('section.card')];
const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

type Rec = { id: string; item: string; choice: 'proposed' | 'option'; text: string; at: number; state: 'held' | 'sending' };
const rec = (n: number, item: string, minutes: number, state: Rec['state'] = 'sending'): Rec => ({
  id: ID(n),
  item,
  choice: 'proposed',
  text: `window ${n}`,
  at: Date.now() - minutes * MIN,
  state,
});

let lists = 0;
let posts: { path: string; body: any }[] = [];
/** Replaces the window's list and the held ask. */
function fakeWindow(records: Rec[], reply: unknown = { status: 200, body: { held: [] } }) {
  lists = 0;
  posts = [];
  deps.ownList = async () => {
    lists++;
    return records.map((r) => ({ ...r }));
  };
  deps.post = (path: string, body: unknown) => {
    posts.push({ path, body });
    return Promise.resolve(reply as { status: number; body: unknown });
  };
}
/** Counts each draw of the list's content: every one reads the undone ids. */
function countDraws() {
  let n = 0;
  const real = deps.undoneIds;
  deps.undoneIds = () => {
    n++;
    return real();
  };
  return () => n;
}
async function opened(state: unknown) {
  openYourAnswers();
  const node = renderYourAnswers(state as any) as Element;
  app().replaceChildren(node);
  await flush();
  return node;
}
function freshPage() {
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  resetYourAnswers();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(NOW);
  freshPage();
});
afterEach(() => {
  resetYourAnswers();
  vi.useRealTimers();
});

/** The parts of a row, in order, as class and text. */
const parts = (card: Element) => [...card.children].map((c) => `${c.tagName.toLowerCase()}.${[...c.classList].join('.')}|${c.textContent}`);

describe('your answers (polish): the row', () => {
  it('each row: the question as title, W33 under it, his answer in a capsule, one status line in its tone', async () => {
    // A Worker row, sent with no receipt, and one refused by the Mac's report.
    const refused = row({
      id: '00000000000000000000000002',
      item: 'v2-confirm',
      kind: 'confirmed',
      choice: 'option',
      text: 'Blue',
      at: '2026-12-02T09:00:00Z',
      receipt: { state: 'not-recorded', commit: null, reason: 'answered', at: '2026-12-02T09:30:00Z' },
    });
    const picked = row({ id: '00000000000000000000000003', text: 'Maybe', at: '2026-12-02T07:00:00Z', receipt: { state: 'picked-up', commit: null, reason: null, at: '2026-12-02T07:30:00Z' } });
    const node = renderYourAnswers(stateWith([row(), refused, picked])) as Element;
    const [r2, r1, r3] = cards(node);
    expect(parts(r1!).slice(0, 4)).toEqual([
      `h2.answer-q|${TAP_Q}`,
      `p.answer-foot|${W33}`,
      'p.answer-text|Yes',
      'p.answer-status.tone-neutral|Sent · 21:00',
    ]);
    expect(r1!.matches('section.card.answer-entry')).toBe(true);
    expect(r1!.querySelector('p.answer-text > span.capsule')?.textContent).toBe('Yes');
    expect(r2!.querySelector('h2.answer-q')?.textContent).toBe('Which colour for the submit button?');
    expect(r2!.querySelector('p.answer-status')?.classList.contains('tone-trouble')).toBe(true);
    expect(r2!.querySelector('p.answer-status')?.textContent).toBe('Not delivered: already answered. Dismiss · 22:00');
    expect(r3!.querySelector('p.answer-status')?.classList.contains('tone-neutral')).toBe(true);
    expect(r3!.querySelector('p.answer-status')?.textContent).toBe('Picked up · 20:00');

    // A window entry the Worker holds, and one it does not: the same parts, in the tone of their line.
    freshPage();
    fakeWindow([rec(2, 'v2-tap', 4), rec(3, 'v2-confirm', 5)], { status: 200, body: { held: [ID(2)] } });
    const list = await opened(stateWith([]));
    const [sent, w31Row] = cards(list);
    expect(parts(sent!)).toEqual([
      `h2.answer-q|${TAP_Q}`,
      `p.answer-foot|${W33}`,
      'p.answer-text|window 2',
      'p.answer-status.tone-neutral|Sent · 22:56',
    ]);
    expect(sent!.querySelector('p.answer-text > span.capsule')?.textContent).toBe('window 2');
    expect(w31Row!.querySelector('p.answer-status')?.classList.contains('tone-trouble')).toBe(true);
    expect(w31Row!.querySelector('p.answer-status')?.textContent).toBe(`${W31_TEXT} · 22:55`);
  });

  it('A decision no longer on the dashboard when the display dropped the item, never the raw id', async () => {
    const node = renderYourAnswers(stateWith([row({ item: 'v2-gone' })])) as Element;
    const [card] = cards(node);
    expect(card!.querySelector('h2.answer-q')?.textContent).toBe(GONE);
    expect(card!.textContent).not.toContain('v2-gone');
    expect(card!.querySelector('p.answer-foot')).toBeNull();

    freshPage();
    fakeWindow([rec(1, 'item-gone', 2)]);
    const list = await opened(stateWith([]));
    const [entry] = cards(list);
    expect(entry!.querySelector('h2.answer-q')?.textContent).toBe(GONE);
    expect(entry!.textContent).not.toContain('item-gone');
    expect(entry!.querySelector('p.answer-foot')).toBeNull();
  });

  it('M4: an item still on the dashboard with no question field is not drawn as gone: its title is its answerAt', () => {
    const noQuestion = {
      ...display,
      items: display.items.map((i) => (i.id === 'v2-tap' ? { ...i, fields: i.fields.filter((f) => f.name !== 'question') } : i)),
    };
    const node = renderYourAnswers(answeringState({ display: noQuestion, yourAnswers: [row()] }) as any) as Element;
    const [card] = cards(node);
    expect(card!.querySelector('h2.answer-q')?.textContent).not.toBe(GONE);
    expect(card!.querySelector('h2.answer-q')?.textContent).toBe('v2-tap desk');
    expect(card!.textContent).not.toContain(GONE);
    expect(card!.querySelector('p.answer-text > span.capsule')?.textContent).toBe('Yes');
  });

  it('M3: a long answer capsule wraps with its corners whole: overflow visible, a 14 px radius', () => {
    const css = readFileSync(process.cwd() + '/site/public/app/slots/answers.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const bodies = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => m[1]!.split(',').map((s) => s.trim()).includes('.answer-text .capsule'))
      .map((m) => m[2]!.replace(/\s+/g, ' '));
    const decl = (prop: string) => {
      let out: string | undefined;
      for (const b of bodies)
        for (const d of b.split(';')) {
          const i = d.indexOf(':');
          if (i >= 0 && d.slice(0, i).trim() === prop) out = d.slice(i + 1).trim();
        }
      return out;
    };
    expect(decl('overflow')).toBe('visible');
    expect(decl('border-radius')).toBe('14px');
  });

  it('an earlier load\'s window entry the site does not name reads W31 in trouble tone at once, never Sent', async () => {
    // Two minutes old and not this load's own: asked about at once, and not named.
    fakeWindow([rec(1, 'v2-tap', 2)]);
    const list = await opened(stateWith([]));
    expect(posts).toEqual([{ path: '/api/answers/held', body: { ids: [ID(1)] } }]);
    const [entry] = cards(list);
    expect(entry).toBeDefined();
    expect(entry!.querySelector('p.answer-text > span.capsule')?.textContent).toBe('window 1');
    // The ask names nothing, so the entry reads W31 (the ruled residual); it never reads Sent.
    expect(entry!.querySelector('p.answer-status')?.classList.contains('tone-trouble')).toBe(true);
    expect(entry!.querySelector('p.answer-status')?.textContent).toContain(W31_TEXT);
    expect(entry!.textContent).not.toContain('Sent');
  });
});

describe('your answers (polish): the refused row', () => {
  let idb: ReturnType<typeof fakeIdb>;
  let net: ReturnType<typeof fakeFetch>;
  const m = MODES[0]!;
  const hold = (n: number, item: string, key = 'proposed') => holdAnswer(signedFor(itemById(item), key, m, n));
  /** Holds, then sends and settles with the reply. */
  async function refusedWith(error: string, n = 1) {
    net.answers.push({ status: 409, body: { error } });
    expect(await hold(n, 'v2-tap')).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
  }

  beforeEach(() => {
    idb = fakeIdb();
    net = fakeFetch();
    resetHoldState();
    useIdbFactory(idb.factory);
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: () => {} });
  });
  afterEach(() => {
    resetHoldState();
    useHold(null);
    useIdbFactory(null);
  });

  it('an answer sent from this load and refused (not live) keeps its row, with Not recorded in tone-trouble; a live refusal draws its row too', async () => {
    await refusedWith('answered');
    expect([...liveIds()]).toEqual([]);
    fakeWindow([]);
    const list = await opened(stateWith([]));
    const [card] = cards(list);
    expect(card).toBeDefined();
    expect(card!.querySelector('h2.answer-q')?.textContent).toBe(TAP_Q);
    expect(card!.querySelector('p.answer-text > span.capsule')?.textContent).toBe('No, email only.');
    const status = card!.querySelector('p.answer-status')!;
    expect(status.classList.contains('tone-trouble')).toBe(true);
    // Pinned as drawn today: the words, then the time the answer was given (heldAt, 23:00 here).
    expect(status.textContent).toBe('Not delivered: the site refused it (no reason given) Dismiss · 23:00');
    expect(list.textContent).not.toContain('No answers yet.');

    // A live refusal: the Worker holds an answer, which is its own row, and his is drawn as a row of its own too.
    resetHoldState();
    net = fakeFetch();
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: () => {} });
    freshPage();
    await refusedWith('live', 2);
    fakeWindow([]);
    const none = await opened(stateWith([]));
    // Now it is Not recorded where it was made, so its row is drawn as the refused row.
    const [liveCard] = cards(none);
    expect(cards(none)).toHaveLength(1);
    const liveStatus = liveCard!.querySelector('p.answer-status')!;
    expect(liveStatus.classList.contains('tone-trouble')).toBe(true);
    // The time is the answer's heldAt, which in this second case the clock puts a minute after the first case's.
    expect(liveStatus.textContent).toBe('Not delivered: this was already answered on another device Dismiss · 23:01');
    expect(none.textContent).not.toContain('No answers yet.');
  });

  it("a refused answer that is also a Worker's row is drawn once, as the Worker's row", async () => {
    await refusedWith('answered');
    fakeWindow([]);
    const list = await opened(stateWith([row({ id: ID(1), text: 'No, email only.' })]));
    expect(cards(list)).toHaveLength(1);
    expect(list.querySelector('p.answer-status')?.textContent).toBe('Sent · 21:00');
  });

  it('refusedOfLoad gives fresh objects: changing one changes nothing in the hold', async () => {
    expect(typeof refusedOfLoad).toBe('function');
    expect(refusedOfLoad()).toEqual([]);
    await refusedWith('answered');
    const first = refusedOfLoad();
    expect(first).toEqual([{ id: ID(1), item: 'v2-tap', text: 'No, email only.', at: NOW.getTime() }]);
    first[0]!.text = 'changed';
    first[0]!.id = 'x';
    first.push({ id: 'y', item: 'z', text: 't', at: 1 });
    const second = refusedOfLoad();
    expect(second).not.toBe(first);
    expect(second).toEqual([{ id: ID(1), item: 'v2-tap', text: 'No, email only.', at: NOW.getTime() }]);
    expect(second[0]).not.toBe(first[0]);
    // A live refusal is in it (Not recorded where it was made); a sent answer is not.
    net.answers.push({ status: 409, body: { error: 'live' } });
    await hold(2, 'v2-confirm', 'option-1');
    net.answers.push({ status: 201, body: {} });
    await hold(3, 'v2-tap');
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(refusedOfLoad().map((r) => r.id)).toEqual([ID(1), ID(2)]);
  });
});

describe('your answers (polish): redraw in place', () => {
  let idb: ReturnType<typeof fakeIdb>;
  let net: ReturnType<typeof fakeFetch>;
  const m = MODES[0]!;
  const hold = (n: number, item: string) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));

  beforeEach(() => {
    idb = fakeIdb();
    net = fakeFetch();
    resetHoldState();
    useIdbFactory(idb.factory);
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: () => {} });
  });
  afterEach(() => {
    resetHoldState();
    useHold(null);
    useIdbFactory(null);
  });

  it('with the list open, a send settling redraws it in place, and a refusal adds the refused row in place', async () => {
    // Settling as sent.
    // The send goes at the Confirm now, so the list is open first and the send's reply is held back.
    fakeWindow([]);
    const draws = countDraws();
    net.answers.push('hold');
    const node = await opened(stateWith([]));
    const base = draws();
    expect(await hold(1, 'v2-tap')).toEqual({ ok: true });
    await flush();
    const started = draws();
    expect(started).toBeGreaterThan(base);
    net.release(0);
    await flush();
    expect(draws()).toBeGreaterThan(started);
    expect(app().firstElementChild).toBe(node);
    // The minute at the site ends: the answer is Sent and its record is gone, so the same item takes a new hold below.
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();

    // A refusal, not live: the row appears in the same node, with no router draw.
    freshPage();
    resetHoldState();
    net = fakeFetch();
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: () => {} });
    fakeWindow([]);
    const open = await opened(stateWith([]));
    expect(cards(open)).toHaveLength(0);
    net.answers.push({ status: 409, body: { error: 'answered' } });
    expect(await hold(2, 'v2-tap')).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(app().firstElementChild).toBe(open);
    const [added] = cards(open);
    expect(added).toBeDefined();
    expect(added!.querySelector('p.answer-status')?.classList.contains('tone-trouble')).toBe(true);
    expect(added!.querySelector('p.answer-status')?.textContent).toMatch(/^Not delivered/);
  });

  it('an Undo with the list open redraws it, and a hold change draws no new ask', async () => {
    fakeWindow([rec(9, 'v2-confirm', 4)], { status: 200, body: { held: [ID(9)] } });
    const node = await opened(stateWith([]));
    expect([lists, posts.length]).toEqual([1, 1]);
    const draws = countDraws();
    const base = draws();
    expect(await hold(1, 'v2-tap')).toEqual({ ok: true });
    expect(draws()).toBeGreaterThan(base);
    // The send went at the Confirm: let the site's 201 land, then Undo asks the site to withdraw (its stub says withdrawn).
    await flush();
    const afterHold = draws();
    expect(await undo(ID(1))).toBe(true);
    await flush();
    expect(draws()).toBeGreaterThan(afterHold);
    expect(app().firstElementChild).toBe(node);
    // One ask per opening still holds: nothing was fetched by any redraw.
    expect([lists, posts.length]).toEqual([1, 1]);
  });

  it('a failed resend redraws twice, once when the try is taken and once when it settles', async () => {
    net.answers.push('reject', 'reject');
    expect(await hold(1, 'v2-tap')).toEqual({ ok: true });
    fakeWindow([]);
    const draws = countDraws();
    await opened(stateWith([]));
    await flush();
    // The first send went at the Confirm and failed.
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(1);
    const base = draws();
    // The first retry resends the same body, which fails again: Cancel is held back while the try is out, then comes back.
    await vi.advanceTimersByTimeAsync(3_000);
    await flush();
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(2);
    expect(draws()).toBe(base + 2);
  });

  it('a new state with the Worker\'s row replaces the window entry on the router\'s draw', async () => {
    fakeWindow([rec(7, 'v2-tap', 4)], { status: 200, body: { held: [ID(7)] } });
    const first = await opened(stateWith([]));
    expect(cards(first)).toHaveLength(1);
    expect(first.querySelector('p.answer-meta')).toBeNull();
    const second = renderYourAnswers(stateWith([row({ id: ID(7), text: 'Yes' })])) as Element;
    app().replaceChildren(second);
    expect(cards(second)).toHaveLength(1);
    expect(second.querySelector('p.answer-meta')?.textContent).toBe('Signed on this dashboard, in a session opened at 20:30');
    expect(second.querySelector('p.answer-text > span.capsule')?.textContent).toBe('Yes');
  });

  it('an id the list opened holding as sending, then refused (not live), is drawn once, as the refused row', async () => {
    fakeWindow([rec(1, 'v2-tap', 4, 'sending')], { status: 200, body: { held: [] } });
    const node = await opened(stateWith([]));
    expect(cards(node).map((c) => c.textContent)).toHaveLength(1);
    expect(node.textContent).toContain('window 1');
    deps.refusedOfLoad = () => [{ id: ID(1), item: 'v2-tap', text: 'refused text', at: Date.now() - 4 * MIN }];
    redrawYourAnswers();
    const all = cards(node);
    expect(all).toHaveLength(1);
    expect(all[0]!.querySelector('p.answer-text > span.capsule')?.textContent).toBe('refused text');
    expect(all[0]!.querySelector('p.answer-status')?.textContent).toMatch(/^Not delivered/);
    expect(node.textContent).not.toContain('window 1');
  });

  it('a plug that throws changes nothing: the hold still tells the page, and nothing throws out', async () => {
    const told = vi.fn();
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: told });
    useAnswersChanged(() => {
      throw new Error('plug');
    });
    try {
      await expect(hold(1, 'v2-tap')).resolves.toEqual({ ok: true });
      expect(told).toHaveBeenCalled();
    } finally {
      useAnswersChanged(redrawYourAnswers);
    }
  });

  it('a time out of range draws no time and throws nothing', async () => {
    // A held window entry at an `at` no Date can hold, and a refused row at one.
    fakeWindow([rec(1, 'v2-tap', 4, 'sending')], { status: 200, body: { held: [ID(1)] } });
    deps.ownList = async () => [{ ...rec(1, 'v2-tap', 4, 'sending'), at: -9e15 }];
    const node = await opened(stateWith([]));
    expect(() => renderYourAnswers(stateWith([]))).not.toThrow();
    expect(node.querySelector('p.answer-status')?.textContent).toBe('Sent');
    deps.refusedOfLoad = () => [{ id: ID(2), item: 'v2-tap', text: 'late', at: 9e15 }];
    let again: Element | null = null;
    expect(() => (again = renderYourAnswers(stateWith([])) as Element)).not.toThrow();
    expect(again!.textContent).toContain('late');
    expect(again!.textContent).toContain('Not delivered');
  });

  it('a hold change with Your answers not on screen changes nothing and throws nothing', async () => {
    const draws = countDraws();
    // Never drawn.
    await expect(hold(1, 'v2-tap')).resolves.toEqual({ ok: true });
    expect(draws()).toBe(0);
    // Drawn, and then another screen took its place.
    fakeWindow([]);
    const countAfter = countDraws();
    await opened(stateWith([]));
    const base = countAfter();
    app().replaceChildren(h('p', null, 'elsewhere'));
    await expect(hold(2, 'v2-confirm')).resolves.toEqual({ ok: true });
    // The send went at the Confirm: let the site's 201 land, then Undo withdraws it.
    await flush();
    expect(await undo(ID(2))).toBe(true);
    expect(countAfter()).toBe(base);
    expect(app().textContent).toBe('elsewhere');
  });
});

describe('your answers (polish): the empty state', () => {
  it('the empty state says No answers yet and its note', () => {
    for (const state of [stateWith([]), null as any]) {
      const node = renderYourAnswers(state) as Element;
      const [title, note] = [...node.children].slice(1);
      expect(title!.textContent).toBe('No answers yet.');
      expect(note!.textContent).toBe('Answers you give on this dashboard are listed here, with what happened to each.');
      expect(title!.classList.contains('tone-neutral')).toBe(true);
      expect(note!.classList.contains('tone-neutral')).toBe(true);
    }
  });

  const EMPTY = 'No answers yet.';

  it('read pending: no empty sentence, until the read settles', async () => {
    let settle: (v: Rec[]) => void = () => {};
    deps.ownList = () => new Promise((resolve) => (settle = resolve as (v: Rec[]) => void));
    deps.post = async () => ({ status: 200, body: { held: [] } });
    const node = await opened(stateWith([]));
    expect(node.textContent).not.toContain(EMPTY);
    expect(node.querySelector('.answer-empty-title')).toBeNull();
    settle([]);
    await flush();
    expect(node.textContent).toContain(EMPTY);
  });

  it('read settled empty: the empty sentence', async () => {
    fakeWindow([]);
    const node = await opened(stateWith([]));
    expect(node.textContent).toContain(EMPTY);
  });

  it('read settled with a record: the record and no sentence', async () => {
    fakeWindow([rec(1, 'v2-tap', 2)]);
    const node = await opened(stateWith([]));
    expect(cards(node)).toHaveLength(1);
    expect(node.textContent).not.toContain(EMPTY);
  });

  it('a read that fails outright: no empty sentence, and nothing in its place', async () => {
    deps.ownList = () => Promise.reject(new Error('no store'));
    deps.post = async () => ({ status: 200, body: { held: [] } });
    const node = await opened(stateWith([]));
    expect(node.textContent).not.toContain(EMPTY);
    expect(node.querySelector('.answer-empty-title, .answer-empty-note')).toBeNull();
    expect([...node.children].map((c) => c.tagName.toLowerCase())).toEqual(['header']);
  });

  it('a failed read with a Worker row: the row draws, no empty sentence', async () => {
    deps.ownList = () => Promise.reject(new Error('no store'));
    deps.post = async () => ({ status: 200, body: { held: [] } });
    const node = await opened(stateWith([row()]));
    expect(cards(node)).toHaveLength(1);
    expect(node.querySelector('p.answer-text > span.capsule')?.textContent).toBe('Yes');
    expect(node.textContent).not.toContain(EMPTY);
  });

  it('a row, or a cut list, draws no empty state', () => {
    expect(renderYourAnswers(stateWith([row()])).textContent).not.toContain('No answers yet.');
    const cut = renderYourAnswers({ ...stateWith([]), yourAnswersCut: true } as any);
    expect(cut.textContent).not.toContain('No answers yet.');
  });
});

describe('your answers (polish): the Home entry', () => {
  const OFF = [
    answeringState({ display, answering: null }),
    answeringState({ display, me: { label: 'Me', owner: false } }),
    answeringState({ display: { ...display, format: 1 } }),
  ];
  const entryOf = (state: any) => answersSlot.homeEntry!(state) as Element | null;

  it('the Home entry: k today, or None today; none while answering is off; it sits in .entries after Tokens', () => {
    expect(typeof answersSlot.homeEntry).toBe('function');
    // 21:00 on the 2nd, 00:30 on the 2nd, 01:30 on the 3rd, and the 1st, in the tests' zone.
    const today = [row({ at: '2026-12-02T08:00:00Z' }), row({ id: '2', at: '2026-12-01T11:30:00Z' })];
    const other = [row({ id: '3', at: '2026-12-02T12:30:00Z' }), row({ id: '4', at: '2026-12-01T08:00:00Z' })];
    const some = entryOf(stateWith([...today, ...other]))!;
    expect(some.matches('a.card.entry[href="#/answers"]')).toBe(true);
    expect(some.querySelector('span.entry-label')?.textContent).toBe('Your answers');
    expect(some.querySelector('span.entry-note')?.textContent).toBe('2 today');
    expect(some.querySelector('.entry-quiet')).toBeNull();
    const none = entryOf(stateWith(other))!;
    expect(none.querySelector('span.entry-quiet')?.textContent).toBe('None today');
    expect(none.querySelector('.entry-note')).toBeNull();
    expect(entryOf(stateWith([]))!.querySelector('span.entry-quiet')?.textContent).toBe('None today');
    for (const off of OFF) expect(entryOf(off)).toBeNull();

    const state = stateWith(today);
    const home = renderHome(state as any, NOW, [entryOf(state)!]) as Element;
    const entries = [...home.querySelector('.entries')!.children];
    const hrefs = entries.map((e) => e.getAttribute('href'));
    expect(hrefs.at(-1)).toBe('#/answers');
    expect(hrefs.at(-2)).toBe('#/tokens');
  });

  it('answers.js no longer draws a link above Home', () => {
    expect('header' in answersSlot).toBe(false);
  });
});
