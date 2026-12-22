// @vitest-environment happy-dom
// The live card shows the answer's receipt under W30; from the 201 until the state holds the answer, "Sent".
// The real page (router, card, session key, hold, answers slot) with its fetches routed in process to the real Worker.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST, idOf, put } from './answer-chains.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { setVisibility } from './fake-answering.ts';
import { fakeIdb } from './fake-idb.ts';
import { sessionWorld } from './session-world.ts';
import type { SessionWorld } from './session-world.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { addCardLines, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { CONFIRM, CONFIRM_MORE, CONFIRM_THIS, resetCardState } from '../public/app/view-confirm.js';
import { GONE_TITLE, resetYourAnswers } from '../public/app/view-answers.js';
import { SLOTS, load } from '../public/app/router.js';


const T0 = new Date('2026-12-03T10:00:00Z'); // a whole second: the Worker cuts its time to seconds
const ITEM = 'v2-tap';
const COMMIT = 'c'.repeat(40);
const W30_START = 'This dashboard holds your answer to this item';

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

const app = () => document.getElementById('app')!;
const realSetTimeout = globalThis.setTimeout;
/** Lets the real crypto and the in-process Worker answer, and the fake clock's due timers run. */
const settle = async (rounds = 12) => {
  for (let i = 0; i < rounds; i++) {
    await new Promise((r) => realSetTimeout(r, 5));
    await vi.advanceTimersByTimeAsync(0);
  }
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await settle();
};
const buttons = (label: string) => [...app().querySelectorAll('button')].filter((x) => x.textContent === label) as HTMLButtonElement[];
const buttonOf = (label: string) => {
  const b = buttons(label)[0];
  expect(b, 'the button ' + label).toBeDefined();
  return b!;
};
const press = (label: string) => click(buttonOf(label), () => {});
const confirmsIn = (root: Element) => [...root.querySelectorAll('button.confirm')] as HTMLButtonElement[];
const confirmIn = (root: Element) => confirmsIn(root)[0] as HTMLButtonElement | undefined;
/** The card's answer rows: the text of each line drawn, in order. */
const rows = () => {
  const r = app().querySelector('.answer-rows');
  expect(r, 'the answer rows').not.toBeNull();
  return r!;
};
const lines = () => [...rows().querySelectorAll('p')].map((p) => p.textContent);
const confirms = () => [...app().querySelectorAll('button.confirm, button.confirm-this')] as HTMLButtonElement[];

// The router adds listeners to the window and the document on each load; they are taken away after each test.
const added: [EventTarget, string, any][] = [];
let idb: ReturnType<typeof fakeIdb>;

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
  vi.stubGlobal('Request', OriginRequest);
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
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** The real page on `hash`, every fetch it makes answered by the world's Worker as the owner. */
async function page(w: SessionWorld, hash: string) {
  const real = w.fetcherFor('owner');
  const paths: string[] = [];
  vi.stubGlobal('fetch', (path: string, init?: object) => {
    paths.push(path);
    return real(path, init as never);
  });
  vi.stubGlobal('navigator', { ...globalThis.navigator, credentials: fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key }) });
  location.hash = hash;
  const handle = await load((url, init) => fetch(url, init as RequestInit), () => {}, SLOTS);
  await settle();
  return { handle, paths };
}

/** On the tap card: Confirm, past the guard; then the hold runs out and the answer is sent (201). */
async function answerAndSend(w: SessionWorld) {
  const p = await page(w, '#/item/' + ITEM);
  await advance(600);
  click(confirmIn(app())!, () => {});
  await settle(30);
  await advance(60_000);
  expect(p.paths.filter((x) => x === '/api/answers')).toEqual(['/api/answers']);
  const ids = (w.raw.prepare('SELECT id FROM answers').all() as { id: string }[]).map((r) => r.id);
  expect(ids).toHaveLength(1);
  return { ...p, id: ids[0]! };
}

/** Posts one receipt from the Mac, then refreshes the page. */
async function receipt(w: SessionWorld, p: Awaited<ReturnType<typeof answerAndSend>>, r: { state: string; commit: string | null; reason: string | null }) {
  const res = await w.call('mac', 'POST', '/mac/answer-receipts', { receipts: [{ id: p.id, ...r }] });
  expect(res.status).toBe(200);
  await p.handle.refresh();
  await settle();
}

describe('the card from the 201 until the state holds the answer', { timeout: 120_000 }, () => {
  it('draws "Sent" and offers no Confirm', async () => {
    const w = await sessionWorld();
    await answerAndSend(w);
    expect(lines().at(-1)).toBe('Sent');
    expect(lines().some((l) => l!.startsWith(W30_START))).toBe(false);
    expect(confirms()).toHaveLength(0);
  });
});

describe('the live card shows the receipt under W30', { timeout: 120_000 }, () => {
  it('W30, then "Sent" under it, with no receipt', async () => {
    const w = await sessionWorld();
    const p = await answerAndSend(w);
    await p.handle.refresh();
    await settle();
    const ps = [...rows().querySelectorAll('p')];
    expect(ps).toHaveLength(2);
    expect(ps[0]!.classList.contains('live-line')).toBe(true);
    expect(ps[0]!.textContent!.startsWith(W30_START)).toBe(true);
    expect(ps[1]!.textContent).toBe('Sent');
    expect(confirms()).toHaveLength(0);
  });

  it('W30, then "Picked up" under it', async () => {
    const w = await sessionWorld();
    const p = await answerAndSend(w);
    await receipt(w, p, { state: 'picked-up', commit: null, reason: null });
    const ps = [...rows().querySelectorAll('p')];
    expect(ps).toHaveLength(2);
    expect(ps[0]!.textContent!.startsWith(W30_START)).toBe(true);
    expect(ps[1]!.textContent).toBe('Picked up');
    expect(confirms()).toHaveLength(0);
  });

  it('W30, then "Done" with its commit as text under it', async () => {
    const w = await sessionWorld();
    const p = await answerAndSend(w);
    await receipt(w, p, { state: 'landed', commit: COMMIT, reason: null });
    const ps = [...rows().querySelectorAll('p')];
    expect(ps).toHaveLength(2);
    expect(ps[0]!.textContent!.startsWith(W30_START)).toBe(true);
    expect(ps[1]!.textContent).toBe(`Done ${COMMIT}`);
    expect([...ps[1]!.children].map((c) => c.textContent)).toEqual(['Done', COMMIT]);
    expect(confirms()).toHaveLength(0);
  });

  it('a line from the plug that keeps Confirm is not drawn under W30', async () => {
    addCardLines({ lineFor: () => ({ line: h('p', null, 'a line that keeps Confirm'), confirm: true }) });
    const w = await sessionWorld();
    const p = await answerAndSend(w);
    await p.handle.refresh();
    await settle();
    const ps = [...rows().querySelectorAll('p')];
    expect(ps.map((x) => x.textContent)).not.toContain('a line that keeps Confirm');
    expect(ps).toHaveLength(1);
    expect(ps[0]!.textContent!.startsWith(W30_START)).toBe(true);
    expect(confirms()).toHaveLength(0);
  });
});

describe('a not-recorded answer is not live', { timeout: 120_000 }, () => {
  it('"Not recorded: <reason>" as before: no W30, Confirm kept', async () => {
    const w = await sessionWorld();
    const p = await answerAndSend(w);
    await receipt(w, p, { state: 'not-recorded', commit: null, reason: 'answered' });
    const ls = lines();
    expect(ls.at(-1)).toBe('Not delivered: already answered. Dismiss');
    expect(ls.some((l) => l!.startsWith(W30_START))).toBe(false);
    expect(confirmsIn(app())).toHaveLength(1);
  });
});

describe('a live mark past the budget', { timeout: 120_000 }, () => {
  it('a false row past the budget hides Confirm on its item and draws W30 alone, no receipt line; warm, Confirm comes back', async () => {
    const w = await sessionWorld();
    // 20 honest answers, newest, to other items; one older row to the card's item, its text changed after signing.
    for (let i = 0; i <= 20; i++) {
      const s = await w.chains.onSession(idOf(100 + i));
      put(w.raw, 'sessions', s.row);
      const at = new Date(Date.parse('2026-12-03T09:00:00Z') + (i + 1) * 1000).toISOString();
      const a = await w.chains.answer(idOf(300 + i), s.row, s.sessionKey, { item: i === 0 ? ITEM : `q-${i}` }, { at });
      put(w.raw, 'answers', i === 0 ? { ...a, text: 'changed' } : a);
    }
    const p = await page(w, '#/item/' + ITEM);
    const cold = lines();
    expect(cold).toHaveLength(1);
    expect(cold[0]!.startsWith(W30_START)).toBe(true);
    expect(confirms()).toHaveLength(0);
    // The cache warms over later calls; the false row is then verified, and found false.
    for (let call = 0; call < 3; call++) expect((await w.call('owner', 'GET', '/api/state')).status).toBe(200);
    await p.handle.refresh();
    await settle();
    expect(lines().some((l) => l!.startsWith(W30_START))).toBe(false);
    expect(confirmsIn(app())).toHaveLength(1);
  });

  it("under an unverified mark, an answer held for the item draws W30 alone, held and then refused; once the mark heals, 8b's line is drawn", async () => {
    const w = await sessionWorld();
    const real = w.fetcherFor('owner');
    const sent: { status: number; body: string }[] = [];
    vi.stubGlobal('fetch', async (path: string, init?: { method?: string }) => {
      const r = await real(path, init as never);
      if (path === '/api/answers' && init?.method === 'POST') sent.push({ status: r.status, body: await r.clone().text() });
      return r;
    });
    vi.stubGlobal('navigator', { ...globalThis.navigator, credentials: fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key }) });
    location.hash = '#/item/' + ITEM;
    const handle = await load((url, init) => fetch(url, init as RequestInit), () => {}, SLOTS);
    await settle();
    await advance(600);
    // Confirmed on a hidden page, which claims and sends nothing: the answer is held until the page is shown. (The page's
    // visibility is set without the visibilitychange event, which would also refresh the state and so the mark.)
    const showPage = () => Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    click(confirmIn(app())!, () => {});
    await settle(30);
    expect(sent).toEqual([]);
    expect(confirms()).toHaveLength(0);
    // While the answer is held: one older row to the item, its text changed after signing, past the budget of 20 newer.
    for (let i = 0; i <= 20; i++) {
      const s = await w.chains.onSession(idOf(100 + i));
      put(w.raw, 'sessions', s.row);
      const at = new Date(Date.parse('2026-12-03T09:00:00Z') + (i + 1) * 1000).toISOString();
      const a = await w.chains.answer(idOf(300 + i), s.row, s.sessionKey, { item: i === 0 ? ITEM : `q-${i}` }, { at });
      put(w.raw, 'answers', i === 0 ? { ...a, text: 'changed' } : a);
    }
    await handle.refresh();
    await settle();
    const markHeld = lines();
    expect(markHeld).toHaveLength(1);
    expect(markHeld[0]!.startsWith(W30_START)).toBe(true);
    expect(confirms()).toHaveLength(0);
    // The page is shown: the answer is sent at once and refused, and the card still draws W30 alone.
    showPage();
    window.dispatchEvent(new Event('online'));
    await settle(30);
    expect(sent).toEqual([{ status: 422, body: JSON.stringify({ error: 'read-back' }) }]);
    const markSent = lines();
    expect(markSent).toHaveLength(1);
    expect(markSent[0]!.startsWith(W30_START)).toBe(true);
    expect(confirms()).toHaveLength(0);
    // Warm: the false row is verified and its mark goes; the refused answer's own line (8b's) is drawn, with Confirm.
    for (let call = 0; call < 3; call++) expect((await w.call('owner', 'GET', '/api/state')).status).toBe(200);
    await handle.refresh();
    await settle();
    expect(lines().some((l) => l!.startsWith(W30_START))).toBe(false);
    // A read-back is asked about as a 409 used is: the Worker does not hold it, so the site could not store it.
    expect(lines().at(-1)).toBe('Not delivered: the site could not store it. Confirm again. Dismiss');
    // The line says Confirm again, so Confirm is there.
    expect(confirms()).toHaveLength(1);
    // "Your answers" lists the 20 honest answers, each under the gone title, and one row for the refused one, "Not
    // recorded": an answer of this load refused other than `live` keeps its row (design section 7, P4).
    location.hash = '#/answers';
    await settle(30);
    const shown = [...app().querySelectorAll('section.card')].map((c) => c.textContent!);
    expect(shown).toHaveLength(21);
    const cards = [...app().querySelectorAll('section.card')];
    const partOf = (c: Element, sel: string) => c.querySelector(sel)?.textContent ?? null;
    const notRecorded = cards.filter((c) => (partOf(c, 'p.answer-status.tone-trouble') ?? '').startsWith('Not delivered'));
    expect(notRecorded).toHaveLength(1);
    expect(partOf(notRecorded[0]!, 'h2.answer-q')).toBe('Should the form ask for a phone number?');
    expect(partOf(notRecorded[0]!, 'p.answer-text .capsule')).toBe('No, email only.');
    const honest = cards.filter(
      (c) => partOf(c, 'h2.answer-q') === GONE_TITLE && partOf(c, 'p.answer-text .capsule') === 'yes' && (partOf(c, 'p.answer-status') ?? '').startsWith('Sent'),
    );
    expect(honest).toHaveLength(20);
  });

  it('the honest path is unchanged: a real live answer with a receipt draws W30, then its receipt line', async () => {
    const w = await sessionWorld();
    const p = await answerAndSend(w);
    await receipt(w, p, { state: 'picked-up', commit: null, reason: null });
    const ls = lines();
    expect(ls).toHaveLength(2);
    expect(ls[0]!.startsWith(W30_START)).toBe(true);
    expect(ls[1]).toBe('Picked up');
    expect(confirms()).toHaveLength(0);
  });
});

describe('the test resets leave no receipt line behind', () => {
  // A state with one landed answer to the item: kept, it gives "Done" with its commit under W30.
  const landed = {
    me: { label: 'Me', owner: true },
    answering: {},
    display: { format: 2, vocab: { coordinator: 'the lead', answerPlace: 'the place' }, items: [] },
    yourAnswers: [
      { id: idOf(400), item: ITEM, kind: 'tap', choice: 'proposed', text: 't', day: '2026-12-03', at: '2026-12-03T10:00:00.000Z', sessionFrom: null, receipt: { state: 'landed', commit: COMMIT, reason: null, at: '2026-12-03T10:05:00.000Z' } },
    ],
  };
  const kept = async () => {
    const { keepState } = await import('../public/app/answer.js');
    const { receiptLineOf } = await import('../public/app/view-confirm.js');
    keepState(landed as never);
    expect(receiptLineOf(ITEM)?.line.textContent).toBe('Done ' + COMMIT);
    return receiptLineOf;
  };

  it('resetCardState takes the receipt source away', async () => {
    const receiptLineOf = await kept();
    resetCardState();
    expect(receiptLineOf(ITEM)).toBeNull();
  });

  it('resetHoldState forgets the kept state', async () => {
    const receiptLineOf = await kept();
    resetHoldState();
    expect(receiptLineOf(ITEM)).toBeNull();
  });

  it('after resetCardState alone (the card-lines sources kept), the next keepState sets the receipt source again', async () => {
    const receiptLineOf = await kept();
    resetCardState();
    const { keepState } = await import('../public/app/answer.js');
    keepState(landed as never);
    expect(receiptLineOf(ITEM)?.line.textContent).toBe('Done ' + COMMIT);
  });
});
