// @vitest-environment happy-dom
// Held at the site, as the page draws and sends it: Confirm sends at once, a 201 inside the minute is held at the
// site, and Undo then withdraws it from there (red tests, written before the code).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, setVisibility } from './fake-answering.ts';
import { outboxAll, outboxAtSiteDone, outboxCancel, outboxCancelDone, useIdbFactory } from '../public/app/device-key.js';
import {
  WORDS, answerPhase, heldEntriesForTests, heldInMinute, holdAnswer, keepState, lineFor, liveIds, outboxRowsOfLoad, resetCardLines, resetHoldState, sentOfLoad,
  setCoordinatorForTests, startHold, stripNode, undo, undoneIds, useHold,
} from '../public/app/answer.js';
import { offers } from '../public/app/model.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { resetCardState } from '../public/app/view-confirm.js';
import { deps as answersDeps, openYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { W13 } from '../public/app/view-held.js';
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
let attempts: { withdraw: number; send: number };

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const sends = () => net.calls.filter((c) => c.url === '/api/answers');
const withdraws = () => net.calls.filter((c) => c.url === WITHDRAW);

/** The one fetch: while the Worker is unreachable nothing reaches it, but the attempts are counted. */
const fetcher = (url: string, init?: any): Promise<any> => {
  if (url === WITHDRAW) attempts.withdraw += 1;
  if (url === '/api/answers') attempts.send += 1;
  return reach.up ? net.fetcher(url, init) : Promise.reject(new Error('down'));
};
const deps = () => ({ fetcher, visitKey: vk, answeringChanged: vi.fn() });
const hold = (n = 1) => {
  const it = itemById(ITEM);
  const key = (offers(it as any) as any[])[0].key as string;
  return holdAnswer(signedFor(it, key, ON, n));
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
const yourAnswers = async () => {
  answersDeps.post = async () => ({ status: 200, body: { held: [] } }) as never;
  openYourAnswers();
  const node = renderYourAnswers(stateOf() as never) as Element;
  app().replaceChildren(node);
  await advance(0);
  return node;
};

/**
 * The page is hidden as the claim's own transaction is made (the second write of the Confirm: the hold's put is the
 * first), so the claim commits while the page is hidden and nothing may be fetched.
 */
function hideAtClaim() {
  let writes = 0;
  const dbs = new WeakMap<object, unknown>();
  const wrapDb = (db: any) => {
    const known = dbs.get(db);
    if (known) return known;
    const wrapped = new Proxy(db, {
      get(t, p) {
        if (p === 'transaction') {
          return (names: unknown, mode: string, options?: unknown) => {
            if (mode === 'readwrite') {
              writes += 1;
              if (writes === 2) setVisibility('hidden');
            }
            return t.transaction(names, mode, options);
          };
        }
        const v = t[p];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    dbs.set(db, wrapped);
    return wrapped;
  };
  const factory = {
    open(name: string, version?: number) {
      const real: any = (idb.factory as any).open(name, version);
      return new Proxy(real, {
        get(t, p) {
          if (p === 'result') return t.result ? wrapDb(t.result) : t.result;
          const v = t[p];
          return typeof v === 'function' ? v.bind(t) : v;
        },
      });
    },
  };
  useIdbFactory(factory as never);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] });
  vi.setSystemTime(T0);
  reach = { up: true };
  attempts = { withdraw: 0, send: 0 };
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

describe('Confirm sends at once', () => {
  it('Confirm sends at once', async () => {
    await hold();
    await advance(0);
    expect(sends(), 'one send, before any timer').toHaveLength(1);
    expect(sends()[0]!.body.answer.id).toBe(ID(1));
  });

  it('a Confirm on a hidden page sends nothing until the next show', async () => {
    setVisibility('hidden');
    await hold();
    await advance(5_000);
    expect(attempts.send, 'nothing fetched while hidden').toBe(0);
    setVisibility('visible');
    await advance(0);
    expect(sends(), 'sent at the show').toHaveLength(1);
  });

  it('a Confirm that is hidden before its claim commits sends nothing, and is sent at the next show', async () => {
    hideAtClaim();
    await hold();
    await advance(1_000);
    expect(attempts.send, 'nothing fetched: the page was hidden when the claim committed').toBe(0);
    expect((await stored())?.state, 'the claim was given back').toBe('waiting');
    useIdbFactory(idb.factory);
    setVisibility('visible');
    await advance(0);
    expect(sends(), 'sent at the next show').toHaveLength(1);
  });
});

describe('a 201 holds at the site', () => {
  it('a 201 inside the minute holds at the site', async () => {
    await hold();
    await advance(2_000);
    const rec = await stored();
    expect(rec?.state, 'held at the site').toBe('atSite');
    expect(rec.body, 'the body is gone').toBeNull();
    expect(cardText(), 'W12 with seconds counted from Confirm').toContain('Sending in 58 s');
    expect(buttonIn(cardLine(), 'Undo'), 'with Undo').toBeTruthy();
    expect(sentOfLoad().has(ID(1)), 'not Sent yet').toBe(false);
    await advance(59_000);
    expect(await stored(), 'at the minute the record is gone').toBeUndefined();
    expect(sentOfLoad().has(ID(1)), 'and it is Sent').toBe(true);
    expect(((await yourAnswers()).textContent ?? ''), 'Your answers shows Sent').toContain('Sent');
    expect(sends(), 'sent once').toHaveLength(1);
  });

  it('a 201 after the minute marks Sent at once', async () => {
    // Confirmed on a page that was hidden: the send starts at +55 s and its reply comes at +61 s, inside the write limit.
    net.answers[0] = HOLD;
    setVisibility('hidden');
    await hold();
    await advance(55_000);
    setVisibility('visible');
    await advance(6_000);
    expect(sentOfLoad().has(ID(1)), 'not Sent while the send is out').toBe(false);
    net.release(0);
    await advance(0);
    expect(sentOfLoad().has(ID(1)), 'Sent at once').toBe(true);
    expect(await stored()).toBeUndefined();
  });

  it('a failed first send keeps the pill', async () => {
    net.answers[0] = 'reject';
    await hold();
    await advance(2_000);
    const rec = await stored();
    expect(rec?.state).toBe('waiting');
    expect(rec.tries).toBe(1);
    expect(cardText(), 'the pill, with its seconds').toContain('Sending in 58 s');
    expect(cardText()).not.toContain('Waiting to send');
    const button = buttonIn(cardLine(), 'Undo');
    expect(button, 'Undo is offered').toBeTruthy();
    button!.click();
    await advance(0);
    expect(await withdraws().length, 'a withdraw is asked').toBe(1);
    expect(undoneIds().has(ID(1)), 'the withdraw answered withdrawn: undone').toBe(true);
    expect(cardText()).toContain(W13);
    expect(await outboxAll(), 'only the withdrawn marker is left').toEqual([{ id: ID(1), state: 'withdrawn', at: T0.getTime() + 2_000 }]);
  });

  it('a failed first send keeps the pill: Undo with no try deletes the record and shows W13', async () => {
    hideAtClaim();
    await hold();
    await advance(2_000);
    expect((await stored())?.tries, 'never tried').toBe(0);
    expect(cardText(), 'the pill').toContain('Sending in 58 s');
    buttonIn(cardLine(), 'Undo')!.click();
    await advance(0);
    expect(await stored(), 'the record is deleted').toBeUndefined();
    expect(cardText()).toContain(W13);
    expect(withdraws(), 'no withdraw is asked').toHaveLength(0);
    useIdbFactory(idb.factory);
    setVisibility('visible');
    await advance(120_000);
    expect(sends(), 'nothing is ever sent').toHaveLength(0);
  });
});

describe('Undo at the site', () => {
  it('Undo at the site withdraws', async () => {
    net.withdraw[0] = HOLD;
    await hold();
    await advance(2_000);
    buttonIn(cardLine(), 'Undo')!.click();
    await advance(0);
    expect((await stored())?.state, 'cancelling').toBe('cancelling');
    expect(cardText(), 'the line says it is being undone').toBe(WORDS.undoing);
    expect(WORDS.undoing).toBe('Undoing…');
    expect(withdraws(), 'one withdraw asked').toHaveLength(1);
    expect(withdraws()[0]!.body).toEqual({ id: ID(1) });
    net.release(net.calls.indexOf(withdraws()[0]!));
    await advance(0);
    expect(cardText(), 'withdrawn: W13, drawn as an Undo').toContain(W13);
    expect(lineFor(ITEM), 'not gone').not.toBeNull();
    expect(undoneIds().has(ID(1))).toBe(true);
    expect(await outboxAll(), 'only the withdrawn marker is left').toEqual([{ id: ID(1), state: 'withdrawn', at: T0.getTime() + 2_000 }]);
  });

  it('Undo at the site: a withdraw answered held reads arrived, and Sent', async () => {
    net.withdraw[0] = { status: 200, body: { state: 'held' } };
    await hold();
    await advance(2_000);
    buttonIn(cardLine(), 'Undo')!.click();
    await advance(0);
    expect(cardText()).toContain(WORDS.arrived);
    expect(cardText()).not.toContain(W13);
    expect(sentOfLoad().has(ID(1))).toBe(true);
    expect(undoneIds().has(ID(1))).toBe(false);
    const rows = outboxRowsOfLoad();
    expect(rows.find((r) => r.id === ID(1))?.words).toBe(WORDS.arrived);
    expect(await stored()).toBeUndefined();
  });

  it('Undo at the site from the strip puts W13 on the strip', async () => {
    await hold();
    await advance(2_000);
    expect(await undo(ID(1), 'strip')).toBe(true);
    await advance(0);
    expect(undoneIds().has(ID(1))).toBe(true);
    expect(stripNode()?.textContent ?? '').toContain(W13);
  });

  it('an Undo that has not reached the site says so, and Try again asks at once', async () => {
    await hold();
    await advance(2_000);
    reach.up = false;
    buttonIn(cardLine(), 'Undo')!.click();
    await advance(100);
    expect(attempts.withdraw, 'the first ask').toBe(1);
    expect(cardText()).toContain(WORDS.undoNotReached);
    expect(WORDS.undoNotReached).toBe('Undo has not reached the site yet.');
    await advance(700);
    const again = buttonIn(cardLine(), 'Try again');
    expect(again, 'Try again is offered').toBeTruthy();
    const before = attempts.withdraw;
    again!.click();
    await advance(0);
    expect(attempts.withdraw, 'it asks at once').toBe(before + 1);
    const asked = attempts.withdraw;
    await advance(35_000);
    expect(attempts.withdraw, 'the automatic retries go on').toBeGreaterThan(asked);
  });

  it('an Undo tapped offline says after the minute that it is still trying, and a held verdict reads arrived, never undone', async () => {
    await hold();
    await advance(2_000);
    reach.up = false;
    buttonIn(cardLine(), 'Undo')!.click();
    await advance(100);
    expect(cardText()).toContain(WORDS.undoNotReached);
    await advance(61_000);
    expect(cardText(), 'after the minute: still trying').toBe('Undo has not reached the site yet. Still trying.');
    expect(sentOfLoad().has(ID(1)), 'not Sent without a verdict').toBe(false);
    net.withdraw[0] = { status: 200, body: { state: 'held' } };
    reach.up = true;
    await advance(61_000);
    expect(cardText()).toContain(WORDS.arrived);
    expect(cardText()).not.toContain(W13);
    expect(undoneIds().has(ID(1))).toBe(false);
    expect(sentOfLoad().has(ID(1))).toBe(true);
  });

  it('a hidden page withdraws nothing', async () => {
    await hold();
    await advance(2_000);
    buttonIn(cardLine(), 'Undo')!.click();
    setVisibility('hidden');
    await advance(5_000);
    expect(attempts.withdraw, 'no withdraw while hidden').toBe(0);
    expect((await stored())?.state).toBe('cancelling');
    expect(cardText()).toBe(WORDS.undoing);
    setVisibility('visible');
    await advance(0);
    expect(withdraws(), 'asked at the show').toHaveLength(1);
    expect(undoneIds().has(ID(1))).toBe(true);
  });
});

describe('a reload during the hold', () => {
  it('a reload during the hold draws the pill from the stored Confirm time, never Sent', async () => {
    await hold();
    await advance(20_000);
    expect((await stored())?.state).toBe('atSite');
    await freshLoad();
    expect(cardText(), 'W12 counted from Confirm').toContain('Sending in 40 s');
    expect(buttonIn(cardLine(), 'Undo'), 'with Undo').toBeTruthy();
    expect(sentOfLoad().has(ID(1)), 'never Sent').toBe(false);
    expect(sends(), 'nothing is sent again').toHaveLength(1);
    buttonIn(cardLine(), 'Undo')!.click();
    await advance(1_000);
    expect(withdraws(), 'Undo withdraws it').toHaveLength(1);
  });

  it('a reload past the minute marks the held record Sent and deletes it', async () => {
    await hold();
    await advance(2_000);
    vi.setSystemTime(T0.getTime() + 70_000);
    await freshLoad();
    await advance(1_000);
    expect(await stored(), 'deleted').toBeUndefined();
    expect(sentOfLoad().has(ID(1)), 'Sent').toBe(true);
    expect(sends(), 'sent once only').toHaveLength(1);
  });
});

describe('counts', () => {
  it('counts: answerPhase, liveIds and the rows of Your answers treat held at the site as held; heldInMinute does not count it, the switch leaves it alone', async () => {
    await hold();
    await advance(2_000);
    expect((await stored())?.state).toBe('atSite');
    expect(answerPhase(ITEM)).toBe('sending');
    expect(liveIds().has(ID(1))).toBe(true);
    expect(heldInMinute()).toBe(0);
    const row = outboxRowsOfLoad().find((r) => r.id === ID(1));
    expect(row?.state).toBe('held');
    await advance(59_000);
    expect(heldInMinute()).toBe(0);
  });

  it('counts: an answer confirmed on a hidden page is held on the phone, and heldInMinute counts it until its minute ends', async () => {
    setVisibility('hidden');
    await hold();
    await advance(2_000);
    expect(attempts.send, 'nothing sent while hidden').toBe(0);
    expect(heldInMinute()).toBe(1);
    await advance(59_000);
    expect(heldInMinute()).toBe(0);
  });
});

describe('another tab withdrew it while this one still holds it at the site', () => {
  /** What another tab's Undo leaves in the store: its cancel, then the withdrawn verdict's delete and marker. */
  const otherTabWithdraws = async () => {
    expect(await outboxCancel(ID(1))).toBe('cancelling');
    expect(await outboxCancelDone(ID(1), Date.now())).toBe(true);
    expect(await stored(), 'only the marker is left').toEqual({ id: ID(1), state: 'withdrawn', at: Date.now() });
  };

  it('inside the minute, its next read draws it undone, never Sent', async () => {
    await hold();
    await advance(2_000);
    expect((await stored())?.state).toBe('atSite');
    await otherTabWithdraws();
    // Not read yet: this tab still draws the pill.
    expect(cardText()).toContain('Sending in 58 s');
    setVisibility('hidden');
    setVisibility('visible');
    await advance(0);
    expect(undoneIds().has(ID(1)), 'undone').toBe(true);
    expect(cardText()).toContain(W13);
    expect(sentOfLoad().has(ID(1)), 'not Sent').toBe(false);
    await advance(120_000);
    expect(sentOfLoad().has(ID(1)), 'never Sent').toBe(false);
    expect(undoneIds().has(ID(1))).toBe(true);
    expect(((await yourAnswers()).textContent ?? ''), 'Your answers never shows Sent').not.toMatch(/\bSent\b/);
    expect(sends(), 'nothing is sent again').toHaveLength(1);
  });

  it('with no read before its own minute ends, the minute does not mark it Sent: it is drawn undone', async () => {
    await hold();
    await advance(2_000);
    await otherTabWithdraws();
    await advance(58_000);
    expect(sentOfLoad().has(ID(1)), 'not Sent at the minute').toBe(false);
    expect(undoneIds().has(ID(1)), 'undone').toBe(true);
    expect(cardText()).toContain(W13);
    await advance(120_000);
    expect(sentOfLoad().has(ID(1)), 'never Sent').toBe(false);
    expect(((await yourAnswers()).textContent ?? ''), 'Your answers never shows Sent').not.toMatch(/\bSent\b/);
    expect(await stored(), 'the marker stays').toEqual({ id: ID(1), state: 'withdrawn', at: T0.getTime() + 2_000 });
  });

  it('another tab that finished it at the minute leaves no marker: this tab reads Sent', async () => {
    await hold();
    await advance(59_500);
    expect(await outboxAtSiteDone(ID(1))).toBe(true);
    expect(await stored()).toBeUndefined();
    await advance(1_000);
    expect(sentOfLoad().has(ID(1)), 'Sent').toBe(true);
    expect(undoneIds().has(ID(1))).toBe(false);
  });

  it('two tabs withdrawing it: the one whose record delete loses draws W13 when the withdrawn marker is there, not gone', async () => {
    net.withdraw[0] = HOLD;
    await hold();
    await advance(2_000);
    // Another tab's Undo moves the record to cancelling; this tab reads it at the next show, as a cancel it did not make.
    expect(await outboxCancel(ID(1))).toBe('cancelling');
    setVisibility('hidden');
    setVisibility('visible');
    await advance(0);
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['cancelling']);
    expect(withdraws(), 'this tab asks too').toHaveLength(1);
    // The other tab's withdraw comes back first: its delete and marker land.
    expect(await outboxCancelDone(ID(1), Date.now())).toBe(true);
    net.release(net.calls.indexOf(withdraws()[0]!));
    await advance(0);
    expect(undoneIds().has(ID(1)), 'undone, not gone').toBe(true);
    expect(cardText()).toContain(W13);
    expect(sentOfLoad().has(ID(1))).toBe(false);
    expect(await outboxAll()).toEqual([{ id: ID(1), state: 'withdrawn', at: T0.getTime() + 2_000 }]);
  });
});

describe('the atSite write fails', () => {
  /** Confirm; the send's 201 lands with the atSite write failing `fails` times (the first, then its retries). */
  const atSiteWriteFails = async (fails: number) => {
    net.answers[0] = HOLD;
    await hold();
    await advance(0);
    expect(sends()).toHaveLength(1);
    for (let i = 0; i < fails; i++) idb.failNext('put');
    net.release(0);
    await advance(0);
    const rec = await stored();
    expect(rec?.state, 'the store still has it sending under this page').toBe('sending');
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['atSite']);
  };
  /** A show: the store is read again. */
  const show = async () => {
    setVisibility('hidden');
    setVisibility('visible');
    await advance(0);
  };

  it('a read after it keeps it held at the site, and Undo inside the minute withdraws it', async () => {
    await atSiteWriteFails(1);
    await show();
    expect(heldEntriesForTests().map((e) => e.state), 'still held at the site').toEqual(['atSite']);
    expect(cardText()).toContain('Sending in 60 s');
    await advance(1_000);
    buttonIn(cardLine(), 'Undo')!.click();
    await advance(0);
    expect(cardText()).not.toContain('already being sent');
    expect(withdraws(), 'one withdraw').toHaveLength(1);
    expect(undoneIds().has(ID(1))).toBe(true);
    expect(cardText()).toContain(W13);
    await advance(120_000);
    expect(sends(), 'no second fetch').toHaveLength(1);
    expect(withdraws()).toHaveLength(1);
    expect(sentOfLoad().has(ID(1))).toBe(false);
    expect(await outboxAll()).toEqual([{ id: ID(1), state: 'withdrawn', at: T0.getTime() + 1_000 }]);
  });

  it('with every write of it failing until the minute ends, a read keeps it held at the site, no second fetch, and the minute marks it Sent and deletes the record', async () => {
    // The first write and its retries at +3, +13 and +43 s all fail.
    await atSiteWriteFails(4);
    await show();
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['atSite']);
    await advance(30_000);
    await show();
    expect(heldEntriesForTests().map((e) => e.state)).toEqual(['atSite']);
    expect((await stored())?.state, 'still sending in the store').toBe('sending');
    expect(cardText()).not.toContain('Waiting to send');
    expect(sends(), 'no second fetch').toHaveLength(1);
    await advance(30_000);
    expect(sentOfLoad().has(ID(1)), 'Sent at the minute').toBe(true);
    expect(await stored(), 'the record is deleted, body and all').toBeUndefined();
    await advance(120_000);
    expect(sends(), 'sent once').toHaveLength(1);
    expect(sentOfLoad().has(ID(1))).toBe(true);
  });
});

describe('Undo while the Confirm is being claimed', () => {
  it('no send leaves after it: the site is asked once, "Undone" stands only on its word, and the question can be answered again at once', async () => {
    // Held on a hidden page; the show claims it, and that claim's transaction is held open.
    setVisibility('hidden');
    await hold();
    await advance(2_000);
    let release: (() => void) | null = null;
    const dbs = new WeakMap<object, unknown>();
    const wrapDb = (db: any) => {
      const known = dbs.get(db);
      if (known) return known;
      const wrapped = new Proxy(db, {
        get(t, p) {
          if (p === 'transaction') {
            return (names: unknown, mode: string, options?: unknown) => {
              if (mode === 'readwrite' && release === null) release = idb.stallNext();
              return t.transaction(names, mode, options);
            };
          }
          const v = t[p];
          return typeof v === 'function' ? v.bind(t) : v;
        },
      });
      dbs.set(db, wrapped);
      return wrapped;
    };
    useIdbFactory({
      open(name: string, version?: number) {
        const real: any = (idb.factory as any).open(name, version);
        return new Proxy(real, {
          get(t, p) {
            if (p === 'result') return t.result ? wrapDb(t.result) : t.result;
            const v = t[p];
            return typeof v === 'function' ? v.bind(t) : v;
          },
        });
      },
    } as never);
    setVisibility('visible');
    await advance(0);
    expect(release, 'the claim is held open').not.toBeNull();
    expect(sends(), 'not sent before the claim commits').toHaveLength(0);
    net.withdraw[0] = HOLD;
    const took = undo(ID(1), 'line');
    await advance(0);
    release!();
    await advance(0);
    expect(await took).toBe(true);
    await advance(0);
    expect(cardText()).not.toContain('already being sent');
    expect(sends(), 'the claim sends nothing').toHaveLength(0);
    expect(withdraws(), 'the site is asked').toHaveLength(1);
    expect(undoneIds().has(ID(1)), 'not before its word').toBe(false);
    expect(cardText()).not.toContain(W13);
    net.release(net.calls.indexOf(withdraws()[0]!));
    await advance(0);
    expect(undoneIds().has(ID(1))).toBe(true);
    expect(cardText()).toContain(W13);
    // The claim is not left behind: the question is answered again at once, and that answer goes out.
    expect(await hold(2)).toEqual({ ok: true });
    await advance(0);
    expect(sends().map((c) => c.body.answer.id)).toEqual([ID(2)]);
    await advance(120_000);
    expect(sends(), 'the one taken back never goes').toHaveLength(1);
    expect(withdraws(), 'asked once').toHaveLength(1);
    expect(sentOfLoad().has(ID(1))).toBe(false);
    expect(sentOfLoad().has(ID(2))).toBe(true);
  });
});
