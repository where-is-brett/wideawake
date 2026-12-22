// @vitest-environment happy-dom
// The page counts each answer's own Undo wait (red tests, written before the code): a record without `wait` counts 60 s,
// Off draws nothing to undo, and the 201's own `wait` is the last word.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, setVisibility } from './fake-answering.ts';
import { HELD_STORE, outboxAll, useIdbFactory } from '../public/app/device-key.js';
import {
  cancel, heldEntriesForTests, holdAnswer, keepState, lineFor, outboxRowsOfLoad, resetCardLines, resetHoldState, sentOfLoad, setCoordinatorForTests, startHold,
  stripNode, undoneIds, useHold,
} from '../public/app/answer.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { offers, undoWaitOf } from '../public/app/model.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { resetCardState } from '../public/app/view-confirm.js';
import { resetYourAnswers } from '../public/app/view-answers.js';
import '../public/app/slots/hold.js';
import { h } from '../public/app/h.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const ITEM = 'v2-tap';
const COORD = exampleDisplayV2.vocab.coordinator;
const ON: Mode = MODES[0]!;
const WITHDRAW = '/api/answers/withdraw';

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let vk: ReturnType<typeof fakeVisitKey>;
let reach: { up: boolean };
let attempts: { send: number };
/** What the site's 201 carries besides the id; `null` leaves the fake's own reply ({ id }). */
let siteSays: Record<string, unknown> | null;
/** While set, a send is left pending until it is called. */
let gate: (() => void) | null;

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const withdraws = () => net.calls.filter((c) => c.url === WITHDRAW);

const fetcher = (url: string, init?: any): Promise<any> => {
  if (url === '/api/answers') attempts.send += 1;
  if (!reach.up) return Promise.reject(new Error('down'));
  if (url === '/api/answers' && siteSays !== null) {
    const id = JSON.parse(init.body).answer.id;
    const reply = { ok: true, status: 201, type: 'basic', json: async () => ({ id, ...siteSays }) };
    if (gate === null) return Promise.resolve(reply);
    return new Promise((resolve) => {
      gate = () => resolve(reply);
    });
  }
  return net.fetcher(url, init);
};
const deps = () => ({ fetcher, visitKey: vk, answeringChanged: vi.fn() });
const hold = (waitMs?: number, n = 1) => {
  const it = itemById(ITEM);
  const key = (offers(it as any) as any[])[0].key as string;
  return holdAnswer(signedFor(it, key, ON, n), waitMs);
};
const display = () => ({ ...exampleDisplayV2, items: exampleDisplayV2.items.map((i) => ({ ...i, answerAt: `${i.id} desk` })) });
const stateOf = (over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, mode: ON.mode }, display: display(), ...over });
const draw = async (state: unknown = stateOf()) => {
  startHold(state as never);
  keepState(state as never);
  await advance(0);
};
/** The old page is gone and a new one opens over the same stored records. */
const freshLoad = async () => {
  resetHoldState();
  resetYourAnswers();
  useHold(deps());
  setCoordinatorForTests(COORD);
  await draw();
};
const cardLine = () => (lineFor(ITEM)?.line ?? null) as HTMLElement | null;
const cardText = () => cardLine()?.textContent ?? '';
const buttonIn = (root: Element | null, label: string) => (root === null ? undefined : [...root.querySelectorAll('button')].find((b) => b.textContent === label));
const stored = async () => (await outboxAll()).find((r) => r.id === ID(1)) as any;

const record = (over: Record<string, unknown> = {}) => ({
  id: ID(1), item: ITEM, choice: 'proposed', text: 'No', at: T0.getTime(), state: 'held', body: '{"a":1}', tries: 0, claim: null, claimAt: null, reason: null, ...over,
});

/** Puts records straight into the fake's store, as an earlier load would have left them. */
async function seed(...records: unknown[]): Promise<void> {
  const db: any = await new Promise((resolve, reject) => {
    const req = idb.factory.open('answering', 1);
    req.addEventListener('upgradeneeded', () => {
      if (!req.result.objectStoreNames.contains(HELD_STORE)) req.result.createObjectStore(HELD_STORE, { keyPath: 'id' });
    });
    req.addEventListener('success', () => resolve(req.result));
    req.addEventListener('error', () => reject(req.error));
  });
  await new Promise<void>((resolve) => {
    const tx = db.transaction(HELD_STORE, 'readwrite');
    tx.addEventListener('complete', () => resolve());
    const s = tx.objectStore(HELD_STORE);
    for (const r of records) s.put(r);
  });
  db.close();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
  reach = { up: true };
  attempts = { send: 0 };
  siteSays = null;
  gate = null;
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetVisitKey();
  resetYourAnswers();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vk = fakeVisitKey(ON);
  vi.stubGlobal('fetch', fetcher);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  useHold(deps());
  setCoordinatorForTests(COORD);
});
afterEach(() => {
  resetHoldState();
  useHold(null);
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

describe('undoWaitOf', () => {
  it('reads the state wait in seconds, and is 60 for anything absent or odd', () => {
    const of = (undoWait: unknown) => undoWaitOf({ answering: { ...ANSWERING_ON, undoWait } } as never);
    expect(of(0)).toBe(0);
    expect(of(10)).toBe(10);
    expect(of(30)).toBe(30);
    expect(of(60)).toBe(60);
    for (const odd of [undefined, null, 5, 61, -1, '10', 10.5, NaN, {}, [10]]) expect(of(odd), String(odd)).toBe(60);
    expect(undoWaitOf(answeringState())).toBe(60);
    expect(undoWaitOf({ answering: null } as never)).toBe(60);
    expect(undoWaitOf(null as never)).toBe(60);
    expect(undoWaitOf({} as never)).toBe(60);
  });
});

describe('a record counts its own wait', () => {
  it('a record without wait counts 60 s; with wait 10000 counts 10 s; reload keeps it', async () => {
    // Without: the default, and no `wait` is written.
    await hold();
    await advance(2_000);
    let rec = await stored();
    expect(rec?.state).toBe('atSite');
    expect('wait' in rec, 'a 60 s answer writes no wait').toBe(false);
    expect(cardText()).toContain('Sending in 58 s');
    await freshLoad();
    expect(cardText(), 'reload counts 60 s').toContain('Sending in 58 s');

    // With: 10 s, kept by the record and by a reload.
    resetHoldState();
    resetYourAnswers();
    useIdbFactory(null);
    idb = fakeIdb();
    useIdbFactory(idb.factory);
    useHold(deps());
    setCoordinatorForTests(COORD);
    vi.setSystemTime(T0);
    siteSays = { wait: 10 };
    await hold(10_000);
    await advance(2_000);
    rec = await stored();
    expect(rec?.state).toBe('atSite');
    expect(rec.wait, 'the record carries its wait').toBe(10_000);
    expect(cardText(), 'ten seconds, two spent').toContain('Sending in 8 s');
    await freshLoad();
    expect(cardText(), 'reload keeps the 10 s count').toContain('Sending in 8 s');
    await advance(8_000);
    expect(await stored(), 'gone at the tenth second').toBeUndefined();
    expect(sentOfLoad().has(ID(1))).toBe(true);
  });

  it('a 201 wait outside the choices is ignored: the answer keeps the wait it was given', async () => {
    siteSays = { wait: 5 };
    await hold(10_000);
    await advance(2_000);
    expect((await stored()).wait).toBe(10_000);
    expect(cardText()).toContain('Sending in 8 s');
  });

  it('captured 60, a 201 of wait 10: the pill ends at 10 s, and the answer is Sent', async () => {
    siteSays = { wait: 10 };
    await hold();
    await advance(2_000);
    expect(cardText()).toContain('Sending in 8 s');
    await advance(9_000);
    expect(cardText(), 'no pill at 11 s').not.toMatch(/Undo|Sending in/);
    expect(buttonIn(cardLine(), 'Undo')).toBeUndefined();
    expect(await stored(), 'finishAtSite has run').toBeUndefined();
    expect(sentOfLoad().has(ID(1))).toBe(true);
  });

  it('captured 10, a 201 without wait (60): the pill is still there at 20 s', async () => {
    await hold(10_000);
    await advance(2_000);
    await advance(18_000);
    expect(cardText()).toContain('Sending in 40 s');
    expect(buttonIn(cardLine(), 'Undo')).toBeTruthy();
    expect((await stored())?.state).toBe('atSite');
  });

  it('a hold with a wait of 60000 writes no wait field', async () => {
    await hold(60_000);
    const rec = await stored();
    expect(rec, 'a record is written').toBeDefined();
    expect('wait' in rec).toBe(false);
  });
});

describe('isOutbox takes the 11 fields, or those plus a wait of 0, 10000 or 30000', () => {
  it.each([
    ['no wait', {}, true],
    ['wait 0', { wait: 0 }, true],
    ['wait 10000', { wait: 10_000 }, true],
    ['wait 30000', { wait: 30_000 }, true],
    ['wait 60000', { wait: 60_000 }, false],
    ['wait 5000', { wait: 5_000 }, false],
    ['wait as a string', { wait: '10000' }, false],
    ['wait null', { wait: null }, false],
    ['wait -1', { wait: -1 }, false],
    ['a 13th field', { wait: 10_000, extra: 1 }, false],
    ['a 12th field that is not wait', { extra: 1 }, false],
  ])('%s', async (_name, over, ok) => {
    await seed(record(over));
    expect((await outboxAll()).filter((r) => r.id === ID(1)).length).toBe(ok ? 1 : 0);
  });
});

describe('under Off', () => {
  it('Confirm draws no pill and no strip at any point, the 201 draws Sent, and there is no Undo', async () => {
    siteSays = { wait: 0 };
    gate = () => {};
    await hold(0);
    await advance(0);
    expect(cardText(), 'no pill while the send is out').not.toContain('Sending in');
    expect(buttonIn(cardLine(), 'Undo'), 'no Undo while the send is out').toBeUndefined();
    expect(stripNode(), 'no strip').toBeNull();
    expect(attempts.send, 'sent at once').toBe(1);
    gate();
    await advance(0);
    expect(sentOfLoad().has(ID(1)), 'the 201 draws Sent').toBe(true);
    expect(await stored(), 'nothing left to undo').toBeUndefined();
    expect(cardText()).not.toContain('Sending in');
    expect(buttonIn(cardLine(), 'Undo')).toBeUndefined();
    // The strip is the 201's Sent, with nothing to undo in it.
    expect(stripNode()?.textContent ?? '').toBe('Sent');
    expect((stripNode() as Element | null)?.querySelector('button') ?? null).toBeNull();
    await advance(5_000);
    expect(withdraws()).toHaveLength(0);
    expect(heldEntriesForTests().every((e) => e.state !== 'atSite')).toBe(true);
  });

  it('under Off, hidden: the answer waits with Cancel, no pill; Cancel deletes it from the phone', async () => {
    // Not left the phone: the page is hidden, so nothing is tried (a send that was tried and failed may have arrived,
    // and its Cancel asks the site).
    setVisibility('hidden');
    await hold(0);
    await advance(2_000);
    const rec = await stored();
    expect(rec?.state).toBe('held');
    expect(rec.wait).toBe(0);
    expect(attempts.send, 'nothing left the phone').toBe(0);
    expect(cardText()).toContain('Waiting to send');
    expect(cardText()).not.toContain('Sending in');
    expect(buttonIn(cardLine(), 'Undo')).toBeUndefined();
    expect(stripNode()).toBeNull();
    const cancel = buttonIn(cardLine(), 'Cancel');
    expect(cancel, 'Cancel is offered').toBeTruthy();
    const tried = attempts.send;
    cancel!.click();
    await advance(0);
    expect(await stored(), 'deleted from the phone').toBeUndefined();
    expect(withdraws(), 'nothing is asked of the site').toHaveLength(0);
    await advance(180_000);
    expect(attempts.send, 'never sent').toBe(tried);
  });

  it('under Off, offline and visible: a tried and failed answer takes the cancelling withdraw, with no Undo countdown', async () => {
    reach.up = false;
    await hold(0);
    await advance(2_000);
    const rec = await stored();
    expect(rec?.state).toBe('waiting');
    expect(rec.tries).toBe(1);
    expect(cardText()).toContain('Waiting to send');
    expect(cardText()).not.toMatch(/Undo|Sending in/);
    const cancel = buttonIn(cardLine(), 'Cancel');
    expect(cancel).toBeTruthy();
    cancel!.click();
    await advance(0);
    expect((await stored())?.state, 'it may have arrived: the withdraw is asked').toBe('cancelling');
    expect(cardText()).not.toMatch(/Undo(?!ing)|Sending in/);
  });

  it('Confirm under Off announces no Undo and no countdown', async () => {
    resetAnnouncerForTests();
    const said: string[] = [];
    const watch = new MutationObserver(() => said.push(document.querySelector('.announcer')?.textContent ?? ''));
    watch.observe(document.body, { subtree: true, childList: true, characterData: true });
    siteSays = { wait: 0 };
    await hold(0);
    await advance(1_000);
    watch.disconnect();
    expect(said.join(' | '), 'nothing said offers Undo').not.toMatch(/Undo|Sending in/);
  });

  it('Your answers draws a held Off answer as the waiting row with Cancel, never as Undo', async () => {
    setVisibility('hidden');
    await hold(0);
    await advance(2_000);
    const rows = outboxRowsOfLoad().filter((r) => r.id === ID(1));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.state).toBe('waiting');
  });

  it('Cancel on a held Off answer deletes it with the cancel outcome: gone, and no Undo words', async () => {
    setVisibility('hidden');
    await hold(0);
    await advance(2_000);
    expect(await cancel(ID(1)), 'the cancel works on a held Off answer').toBe(true);
    expect(await stored()).toBeUndefined();
    expect(heldEntriesForTests().find((e) => e.id === ID(1))?.state).toBe('gone');
    expect(undoneIds().has(ID(1)), 'not drawn as an Undo').toBe(false);
    expect(withdraws()).toHaveLength(0);
  });

  it('a stale Off tab against a site at 60: the 201 without wait puts the pill back with the time left', async () => {
    await hold(0);
    await advance(2_000);
    const rec = await stored();
    expect(rec?.state).toBe('atSite');
    expect('wait' in rec, 'the 201 set 60 s, which is written as absent').toBe(false);
    expect(cardText()).toContain('Sending in 58 s');
    expect(buttonIn(cardLine(), 'Undo')).toBeTruthy();
    await advance(58_000);
    expect(sentOfLoad().has(ID(1))).toBe(true);
  });
});

describe('an entry follows its record\'s wait', () => {
  const pageshow = async () => {
    window.dispatchEvent(new Event('pageshow'));
    await advance(0);
  };

  it('two tabs: an entry made at 60 whose record is rewritten with wait 0 draws no pill and offers no Undo', async () => {
    setVisibility('hidden');
    await hold();
    await advance(2_000);
    expect(cardText(), 'the pill at first').toContain('Sending in');
    await seed(record({ wait: 0, state: 'held' }));
    await pageshow();
    expect(cardText()).not.toMatch(/Undo|Sending in/);
    expect(buttonIn(cardLine(), 'Undo')).toBeUndefined();
    expect(cardText()).toContain('Waiting to send');
  });

  it('two tabs: an Off entry whose record is rewritten as held at the site at 60 draws the pill and is not finished early', async () => {
    setVisibility('hidden');
    await hold(0);
    await advance(2_000);
    await seed(record({ state: 'atSite', body: null }));
    await pageshow();
    expect(cardText(), 'the pill with the time left').toContain('Sending in 58 s');
    expect(buttonIn(cardLine(), 'Undo')).toBeTruthy();
    await advance(5_000);
    expect((await stored())?.state, 'not deleted early').toBe('atSite');
  });

  it('two tabs: an atSite entry at 60 whose record is rewritten with wait 10000 at 5 s ends at 10 s', async () => {
    await hold();
    await advance(5_000);
    expect((await stored())?.state).toBe('atSite');
    expect(cardText()).toContain('Sending in 55 s');
    await seed(record({ state: 'atSite', body: null, wait: 10_000 }));
    await pageshow();
    await advance(5_100);
    expect(cardText(), 'no pill at its own end').not.toMatch(/Undo|Sending in/);
    expect(buttonIn(cardLine(), 'Undo')).toBeUndefined();
    expect(await stored(), 'finishAtSite has run').toBeUndefined();
    expect(sentOfLoad().has(ID(1))).toBe(true);
  });

  it('two tabs: an atSite entry at 10 whose record is rewritten without wait at 5 s keeps its pill at 20 s', async () => {
    siteSays = { wait: 10 };
    await hold(10_000);
    await advance(5_000);
    expect((await stored())?.state).toBe('atSite');
    await seed(record({ state: 'atSite', body: null }));
    await pageshow();
    await advance(15_000);
    expect(cardText()).toContain('Sending in 40 s');
    expect(buttonIn(cardLine(), 'Undo')).toBeTruthy();
    expect((await stored())?.state).toBe('atSite');
  });

  it('Cancel on a held Off answer that fails says the cancel words, never the Undo words', async () => {
    // A visible answer is claimed at once, so the held one is the page hidden before the claim: nothing was sent.
    setVisibility('hidden');
    await hold(0);
    await advance(2_000);
    idb.failNext('get');
    idb.failNext('get');
    buttonIn(cardLine(), 'Cancel')!.click();
    await advance(0);
    expect(cardText()).toContain('Cancel did not work. Try again.');
    expect(cardText()).not.toContain('Undo did not work');
    expect((await stored())?.state, 'the record is still there').toBe('held');
  });

  it('a record held at the site with no time left draws no pill node when read', async () => {
    await seed(record({ state: 'atSite', body: null, at: T0.getTime() - 70_000 }));
    const seen: string[] = [];
    resetHoldState();
    resetYourAnswers();
    useHold({ fetcher, visitKey: vk, answeringChanged: () => seen.push(cardText()) } as never);
    setCoordinatorForTests(COORD);
    await draw();
    await advance(0);
    expect(seen.join(' | ')).not.toContain('Sending in');
  });
});

describe('the older windows stay at the longest', () => {
  it('a 10 s answer is sendable and cleaned on its own wait', async () => {
    siteSays = { wait: 10 };
    const made = await hold(10_000);
    expect(made, 'sendable').toEqual({ ok: true });
    await advance(0);
    expect(attempts.send).toBe(1);
    await advance(2_000);
    expect(buttonIn(cardLine(), 'Undo')).toBeTruthy();
    await advance(8_000);
    expect(await stored(), 'cleaned at ten seconds, not sixty').toBeUndefined();
    expect(buttonIn(cardLine(), 'Undo'), 'no Undo after its wait').toBeUndefined();
  });

  it('an old-shape record sending 140 s ago still keeps its item busy, whatever the new answer waits', async () => {
    await seed({ id: ID(7), item: ITEM, choice: 'proposed', text: 'No', at: T0.getTime() - 140_000, state: 'sending' });
    expect(await hold(10_000, 1), 'busy: that record came from a page that counted 60 s').toEqual({ busy: true });
    expect(attempts.send).toBe(0);
  });
});

describe('new page, old site', () => {
  it('no undoWait and a 201 of { id } count 60 s', async () => {
    expect(undoWaitOf(stateOf())).toBe(60);
    await hold(undoWaitOf(stateOf()) * 1000);
    await advance(2_000);
    const rec = await stored();
    expect(rec?.state).toBe('atSite');
    expect('wait' in rec).toBe(false);
    expect(cardText()).toContain('Sending in 58 s');
    await advance(58_000);
    expect(sentOfLoad().has(ID(1))).toBe(true);
  });
});
