// @vitest-environment happy-dom
// The switch slot: W21 on Home, W9 in the session head, W23, W25, the device key's ending,
// the switch's drop, and the order of the card-line sources. The router's `load` runs the real slots over a
// fetcher that gives made-up owner states; `switchDeps()` is plugged.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateDisplay } from '../../format/display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { deviceKeyGet, deviceKeyMake, useIdbFactory } from '../public/app/device-key.js';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as sessionSlot } from '../public/app/slots/session.js';
import { slot as switchSlot } from '../public/app/slots/switch.js';
import { addCardLines, resetCardLines, resetHoldState } from '../public/app/answer.js';
import { modeNow, resetVisitKey } from '../public/app/visit-key.js';
import {
  CONFIRM_THIS, answeringChanged, gateLineOf, holdPrepared, resetCardState, takePrepared, useAnswering,
} from '../public/app/view-confirm.js';
import { plugAnswering } from '../public/app/answer.js';
import {
  SESSION_TITLE, SESSION_WARNING, W25, W28, formOf, keepDeviceKey, plugSwitch, resetSwitchState, switchHeader, switchLineFor,
} from '../public/app/view-switch.js';
import { madeUpKey } from '../../format/test-p256.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { fakeIdb } from './fake-idb.ts';
import { BEGIN_PATH, USE_PATH, W_LINES, switchDeps, switchIdOf, switchWorld } from './fake-switch.ts';
import type { SwitchDepsOptions } from './fake-switch.ts';

// An off session exists only when a test lays one over the real key, as the session slot's own test does.
const ov = vi.hoisted(() => ({ current: undefined as unknown, closed: undefined as unknown }));
vi.mock('../public/app/visit-key.js', async (original) => {
  const actual = await original<typeof import('../public/app/visit-key.js')>();
  return {
    ...actual,
    VisitKey: Object.freeze({
      ...actual.VisitKey,
      current: () => (ov.current !== undefined ? ov.current : actual.VisitKey.current()),
      drop: (reason: string) => {
        const c = ov.current as { mode?: 'on' | 'off' } | null | undefined;
        if (c !== undefined && c !== null) {
          ov.closed = c.mode;
          ov.current = null;
        }
        actual.VisitKey.drop(reason);
      },
    }),
    closedMode: () => (ov.closed !== undefined ? ov.closed : actual.closedMode()),
  };
});

const FROM = '2026-12-05T10:00:00Z';
const T0 = new Date(FROM);
const HOST = 'dash.example.test';
const plusSeconds = (iso: string, s: number) => new Date(Date.parse(iso) + s * 1000).toISOString().replace('.000Z', 'Z');
const OFF_BUTTON = W_LINES.W22_BUTTON;

// The real timer, kept before the fake clock replaces it: WebCrypto and the fake IndexedDB finish in real time.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const sleep = (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms));
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** Waits for a condition, with no cap of its own (the test's timeout bounds it); true once it holds. */
async function until(cond: () => boolean | Promise<boolean>): Promise<boolean> {
  for (;;) {
    await flush();
    if (await cond()) return true;
    await sleep(2);
  }
}
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await sleep(4);
    await advance(0);
  }
};

const app = () => document.getElementById('app')!;
const text = () => app().textContent ?? '';
const buttons = (label: string) => [...app().querySelectorAll('button')].filter((b) => b.textContent === label) as HTMLButtonElement[];
const confirmsIn = (root: Element) => [...root.querySelectorAll('button.confirm')] as HTMLButtonElement[];
const linkOf = (label: string) => [...app().querySelectorAll('a')].find((a) => a.textContent === label) as HTMLAnchorElement | undefined;
const press = (b: Element) => click(b, () => {});
const go = async (hash: string) => {
  location.hash = hash;
  await settle();
};

type Mode = 'on' | 'off';
const stateOf = (mode: Mode, answering: Record<string, unknown> = {}, over: Record<string, unknown> = {}) =>
  answeringState({ answering: { ...ANSWERING_ON, mode, offOffered: true, ...answering }, ...over });
const FAIL = Symbol('fail');
type Feed = { state: any; fail: boolean };

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

// The router adds listeners to the window and the document on each load; take them away after each test.
const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
let realWindowAdd: typeof window.addEventListener;
let realDocAdd: typeof document.addEventListener;

// The cases that need the page as a load gets it (the real plug, the order of the card-line sources) take a fresh copy
// of the modules (`freshPage`); what that copy plugged is unplugged here when the case ends.
const freshCleanups: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(T0);
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
  ov.current = undefined;
  ov.closed = undefined;
  resetVisitKey();
  resetCardState();
  resetSwitchState();
  resetHoldState();
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
  setVisibility('visible');
  realWindowAdd = window.addEventListener.bind(window);
  realDocAdd = document.addEventListener.bind(document);
  vi.spyOn(window, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
    if (t === 'hashchange') added.push([window, t, l]);
    realWindowAdd(t, l, o);
  }) as any);
  vi.spyOn(document, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
    if (l !== undefined && t === 'visibilitychange') added.push([document, t, l]);
    realDocAdd(t, l, o);
  }) as any);
});
afterEach(() => {
  for (const undo of freshCleanups.splice(0)) undo();
  plugSwitch(null);
  plugAnswering(null);
  useAnswering(null);
  resetCardLines();
  resetCardState();
  resetSwitchState();
  resetHoldState();
  resetVisitKey();
  vi.restoreAllMocks();
  for (const [target, t, l] of added.splice(0)) target.removeEventListener(t, l);
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  location.hash = '#/';
});

const realSlots = () => SLOTS.map((s) => (s === holdSlot ? {} : s));

/** Plugs a fresh switch fake, optionally keeps a device key from `keep`, and loads the page on a hash over the real slots. */
async function page(hash: string, feed: Feed | any, o: { sw?: SwitchDepsOptions; keep?: string } = {}) {
  const f = await switchDeps(o.sw);
  if (o.keep !== undefined) {
    const made = await deviceKeyMake();
    expect(await made!.keep(o.keep)).toBe(true);
  }
  plugSwitch(f.deps as any);
  const live: Feed = feed && 'fail' in feed ? feed : { state: feed, fail: false };
  location.hash = hash;
  const fetcher = async (url: string) => {
    if (url !== '/api/state') return ok({});
    return live.fail ? { ok: false, status: 500, json: async () => ({}) } : ok(live.state);
  };
  const handle = await load(fetcher as any, undefined, realSlots() as any);
  await settle();
  return { ...f, handle, feed: live };
}

const keyKept = async () => (await deviceKeyGet()) !== null;

/**
 * A fresh copy of the page's modules, as a new load of the page gets them: `slots/switch.js` runs its own `plugSwitch`
 * call again, and the card-line sources are only those this copy's modules add, whatever ran before in this file.
 * The device key's store is a fresh fake IndexedDB.
 */
async function freshPage() {
  vi.resetModules();
  const router = await import('../public/app/router.js');
  const hold = await import('../public/app/slots/hold.js');
  const answer = await import('../public/app/answer.js');
  const confirm = await import('../public/app/view-confirm.js');
  const sw = await import('../public/app/view-switch.js');
  const dk = await import('../public/app/device-key.js');
  dk.useIdbFactory(fakeIdb().factory);
  freshCleanups.push(() => {
    sw.plugSwitch(null);
    answer.plugAnswering(null);
    confirm.useAnswering(null);
    answer.resetCardLines();
    dk.useIdbFactory(null);
  });
  const slots = router.SLOTS.map((s) => (s === hold.slot ? {} : s));
  return { router, answer, confirm, sw, dk, slots };
}

// ---- the card-line sources ----

describe('the card-line sources', () => {
  // A fresh copy of the modules: a source a mutation adds at `slots/switch.js`'s import is seen whether this case runs
  // first, alone or after others.
  it('the card-line sources are asked 8b, 9, 10: the chain keeps "Not recorded" and the receipt as written, and the gate\'s W25 withholds Confirm, with or without an entry', async () => {
    const p = await freshPage();
    vi.stubGlobal('fetch', async () => ok({}));
    p.answer.plugAnswering({ give: async () => ({ ok: true as const }) });
    const row = (item: string, receipt: Record<string, unknown> | null, id: string) => ({
      id, item, kind: 'tap', choice: 'proposed', text: 'Yes', day: '2026-12-05', at: '2026-12-05T09:00:00Z', sessionFrom: '2026-12-05T08:30:00Z', receipt,
    });
    const receipt = (state: string, reason: string | null = null) => ({ state, commit: state === 'landed' ? 'c'.repeat(40) : null, reason, at: '2026-12-05T09:30:00Z' });
    const state = stateOf('off', {}, {
      yourAnswers: [
        row('v2-tap', receipt('not-recorded', 'too-old'), '00000000000000000000000001'),
        row('v2-confirm', receipt('landed'), '00000000000000000000000002'),
      ],
    });
    location.hash = '#/';
    await p.router.load((async (url: string) => ok(url === '/api/state' ? state : {})) as any, undefined, p.slots as any);
    await settle();
    const seen = (item: string) => {
      const l = p.confirm.cardLineOf(item);
      return l === null ? null : [l.line.textContent, l.confirm];
    };
    const gate = (item: string) => { const l = p.confirm.gateLineOf(item); return l === null ? null : [l.line.textContent, l.confirm]; };
    // the device key's read has landed (no key): the switch's line is W25
    expect(await until(() => gate('v2-session')?.[0] === W25)).toBe(true);
    // the order: piece 9's line with Confirm kept, not W25
    expect(seen('v2-tap')).toEqual(['Not delivered: too old: please answer again. The coordinator will tell you which answer was recorded. Dismiss', true]);
    expect(gate('v2-tap')).toEqual([W25, false]);
    // a receipt is kept as written
    expect(seen('v2-confirm')).toEqual([`Done ${'c'.repeat(40)}`, false]);
    // no entry: W25, Confirm withheld
    expect(seen('v2-session')).toBeNull();
    expect(gate('v2-session')).toEqual([W25, false]);
  });
});

// ---- keepDeviceKey ----

describe('keepDeviceKey', () => {
  const F = FROM;
  const REC = { from: F };
  const base = (over: Record<string, unknown>) => ({ offOffered: true, mode: 'off', switchFrom: F, ...over });
  const TABLE: [string, unknown, { from: string } | null, boolean][] = [
    ['no record', base({ mode: 'on', switchFrom: plusSeconds(F, 1) }), null, true],
    ['answering 5', 5, REC, true],
    ['answering []', [], REC, true],
    ['answering null', null, REC, true],
    ['answering a string', 'off', REC, true],
    ['mode {} (no word on offOffered)', { mode: {} }, REC, false],
    ['offOffered false', base({ offOffered: false }), REC, false],
    ['offOffered missing', { mode: 'off', switchFrom: F }, REC, false],
    ['mode misshapen', base({ mode: 'x' }), REC, false],
    ['mode {} with offOffered', base({ mode: {} }), REC, false],
    ['switchFrom a number', base({ switchFrom: 5 }), REC, false],
    ['switchFrom malformed', base({ switchFrom: 'garbage' }), REC, false],
    ['switchFrom undefined', base({ switchFrom: undefined }), REC, false],
    ['off at its own from', base({}), REC, true],
    ['off, a later switch', base({ switchFrom: plusSeconds(F, 1) }), REC, false],
    ['off, an earlier switch', base({ switchFrom: plusSeconds(F, -1) }), REC, true],
    ['off, no switch yet', base({ switchFrom: null }), REC, true],
    ['on, no switch yet', base({ mode: 'on', switchFrom: null }), REC, true],
    ['on, an earlier switch', base({ mode: 'on', switchFrom: plusSeconds(F, -1) }), REC, true],
    ['on at its own from (its own switch counting as on)', base({ mode: 'on' }), REC, false],
    ['on, a later switch', base({ mode: 'on', switchFrom: plusSeconds(F, 1) }), REC, false],
  ];
  it.each(TABLE)('%s', (_name, answering, record, keep) => {
    expect(keepDeviceKey(answering, record)).toBe(keep);
  });
  it('never throws', () => {
    for (const a of [5, [], { mode: {} }, null, undefined, 'x', { offOffered: true, mode: 'off', switchFrom: {} }]) {
      expect(() => keepDeviceKey(a, REC)).not.toThrow();
      expect(() => keepDeviceKey(a, null)).not.toThrow();
    }
  });
});

// ---- the device key's ending ----

describe('the device key', () => {
  it('a state older than this window\'s switch off keeps its key', async () => {
    for (const switchFrom of [null, plusSeconds(FROM, -1)]) {
      document.body.replaceChildren(document.createElement('main'));
      document.body.firstElementChild!.id = 'app';
      await page('#/', stateOf('on', { switchFrom }), { keep: FROM });
      await sleep(80);
      expect(await keyKept(), `switchFrom ${switchFrom}`).toBe(true);
      plugSwitch(null);
      resetSwitchState();
      await sleep(1);
    }
  });

  const ENDING: [string, Record<string, unknown>][] = [
    ['switched on elsewhere: on, a later switch', { mode: 'on', switchFrom: plusSeconds(FROM, 1) }],
    ['its own switch counting as on: on at its own from', { mode: 'on', switchFrom: FROM }],
    ['switched off in another window: off, a later switch', { mode: 'off', switchFrom: plusSeconds(FROM, 1) }],
    ['CHECK_OFF missing: offOffered false', { mode: 'on', switchFrom: null, offOffered: false }],
  ];
  it.each(ENDING)('the window deletes its device key when it sees the mode on (section 5): %s', async (_name, answering) => {
    await page('#/', stateOf('on', answering), { keep: FROM });
    expect(await until(async () => !(await keyKept()))).toBe(true);
    expect(await deviceKeyGet()).toBeNull();
  });

  it('R5: one unverified on row makes the window delete its key', async () => {
    // The Worker reads the latest signed `from`, so an unverified on row with a later `from` is the switch it reports.
    await page('#/', stateOf('on', { switchFrom: '2099-01-01T00:00:00Z' }), { keep: FROM });
    expect(await until(async () => !(await keyKept()))).toBe(true);
  });

  it('a state from a reader who is not the owner touches no key', async () => {
    await page('#/', stateOf('on', { switchFrom: plusSeconds(FROM, 1) }, { me: { label: 'Other', owner: false } }), { keep: FROM });
    await sleep(80);
    expect(await keyKept()).toBe(true);
  });
});

// ---- the drop ----

describe('the drop', () => {
  const SESSION = { session: 's-open', mode: 'on' as const, from: '2026-12-05T09:00:00Z', until: '2026-12-05T21:00:00Z' };
  /** A page whose switch fake sees a made-up current session; the drop is logged with the screen drawn at that moment. */
  async function withSession(first: any) {
    const f = await switchDeps();
    const seenAtDrop: (Element | null)[] = [];
    let current: typeof SESSION | null = SESSION;
    f.deps.visitKey.current = (() => current) as any;
    f.deps.visitKey.drop = ((reason: string) => {
      f.log.push('drop:' + reason);
      seenAtDrop.push(app().firstElementChild);
      current = null;
    }) as any;
    plugSwitch(f.deps as any);
    const feed: Feed = { state: first, fail: false };
    const fetcher = async (url: string) => (url !== '/api/state' ? ok({}) : ok(feed.state));
    const handle = await load(fetcher as any, undefined, realSlots() as any);
    await settle();
    return { f, feed, handle, seenAtDrop, again: () => (current = SESSION) };
  }

  it('the switch drops another page\'s session key at its next state (section 5), before the screen is drawn', async () => {
    const A = plusSeconds(SESSION.from, -60);
    const B = plusSeconds(SESSION.from, -30);
    const p = await withSession(stateOf('on', { switchFrom: A }));
    expect(p.f.log.filter((l) => l.startsWith('drop:'))).toEqual([]);
    const before = app().firstElementChild;
    p.feed.state = stateOf('on', { switchFrom: B });
    await p.handle.refresh();
    await settle();
    expect(p.f.log.filter((l) => l.startsWith('drop:'))).toEqual(['drop:switch']);
    // the screen then on the page was the earlier one: the drop came before the new screen's first node was made
    expect(p.seenAtDrop[0]).toBe(before);
    expect(app().firstElementChild).not.toBe(before);
    // the card is told, so it does not keep a Confirm for the dropped key
    await advance(5);
    expect(p.f.log).toContain('answeringChanged');
  });

  it('a state with the same values drops nothing', async () => {
    const A = plusSeconds(SESSION.from, -60);
    const p = await withSession(stateOf('on', { switchFrom: A }));
    p.feed.state = stateOf('on', { switchFrom: A }, { receivedAt: '2026-12-05T10:05:00Z' });
    await p.handle.refresh();
    await settle();
    expect(p.f.log.filter((l) => l.startsWith('drop:'))).toEqual([]);
  });

  it('a state whose mode is not the session\'s drops it', async () => {
    const A = plusSeconds(SESSION.from, -60);
    const p = await withSession(stateOf('on', { switchFrom: A }));
    p.feed.state = stateOf('off', { switchFrom: A });
    await p.handle.refresh();
    await settle();
    expect(p.f.log.filter((l) => l.startsWith('drop:'))).toEqual(['drop:switch']);
  });

  it('the drop and the device key\'s rule run even when the display is refused', async () => {
    const badDisplay = { ...exampleDisplayV2, format: 99 };
    expect(validateDisplay(badDisplay as never).ok).toBe(false);
    const A = plusSeconds(SESSION.from, -60);
    const B = plusSeconds(SESSION.from, -30);
    const f = await switchDeps();
    const made = await deviceKeyMake();
    await made!.keep(FROM);
    let current: typeof SESSION | null = SESSION;
    f.deps.visitKey.current = (() => current) as any;
    f.deps.visitKey.drop = ((reason: string) => {
      f.log.push('drop:' + reason);
      current = null;
    }) as any;
    plugSwitch(f.deps as any);
    switchSlot.beforeDraw!(stateOf('on', { switchFrom: A }) as never);
    await sleep(30);
    switchSlot.beforeDraw!(stateOf('on', { switchFrom: B }, { display: badDisplay }) as never);
    expect(f.log.filter((l) => l.startsWith('drop:'))).toEqual(['drop:switch']);
    switchSlot.beforeDraw!(stateOf('on', { switchFrom: plusSeconds(FROM, 1) }, { display: badDisplay }) as never);
    expect(await until(async () => !(await keyKept()))).toBe(true);
  });
});

// ---- W21, W25, W23 ----

describe('the mode on Home: the off row when off, nothing when on; the Face ID row on Settings', () => {
  it('on Home, mode on: nothing about the check, no W21 and no off row', async () => {
    await page('#/', stateOf('on'));
    expect(text()).not.toContain('Face ID check');
    expect(linkOf(W_LINES.W21_ON.button)).toBeUndefined();
    expect(app().querySelector('a.off-row')).toBeNull();
  });
  it('on Home, mode off: the off row to #/settings, exactly once, and no W21', async () => {
    await page('#/', stateOf('off'));
    const rows = [...app().querySelectorAll('a.off-row')];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.getAttribute('href')).toBe('#/settings');
    expect(rows[0]!.textContent).toBe('Face ID check off›');
    expect(text()).not.toContain(W_LINES.W21_OFF.text);
    expect(linkOf(W_LINES.W21_OFF.button)).toBeUndefined();
  });
  it.each(['#', '#/'])('Home is the hash %s too', async (hash) => {
    await page(hash, stateOf('off'));
    expect(app().querySelectorAll('a.off-row')).toHaveLength(1);
  });
  it('not on #/item/…', async () => {
    await page('#/item/v2-confirm', stateOf('off'));
    expect(app().querySelector('a.off-row')).toBeNull();
    expect(linkOf(W_LINES.W21_OFF.button)).toBeUndefined();
  });
  it.each([['on', 'On'], ['off', 'Off']] as const)('on Settings, mode %s: the Face ID row to #/switch, reading %s', async (mode, value) => {
    await page('#/settings', stateOf(mode));
    const row = app().querySelector('a.role-row[data-setting="face-id"]')!;
    expect(row.getAttribute('href')).toBe('#/switch');
    expect(row.querySelector('.row-label')!.textContent).toBe('Face ID check');
    expect(row.querySelector('.row-value')!.textContent).toBe(value);
  });
  it('nothing with offOffered false: on Settings no Face ID row, no fallback row and no link to #/switch; on Home nothing', async () => {
    await page('#/settings', stateOf('on', { offOffered: false }));
    expect(app().querySelector('a.role-row[data-setting="face-id"]')).toBeNull();
    expect(app().querySelector('a[href="#/switch"]')).toBeNull();
    expect([...app().querySelectorAll('a.role-row')].filter((a) => a.textContent === 'Face ID check›')).toHaveLength(0);
    await go('#/');
    expect(text()).not.toContain('Face ID check');
  });
});

describe('W25 and W23', () => {
  it('W25 while off with no key of this window\'s own: W25 exactly, no W23, and the session head draws no W9', async () => {
    await page('#/', stateOf('off', { switchFrom: FROM }));
    expect(await until(() => text().includes(W25))).toBe(true);
    expect(text()).not.toContain(SESSION_TITLE);
    const head = document.querySelector('.session-head')!;
    const row = head.querySelector('a.off-row')!;
    expect(row.getAttribute('href')).toBe('#/settings');
    expect(head.textContent).toBe(row.textContent);
    const nodes = [...app().querySelectorAll('p')].filter((p) => p.textContent === W25);
    expect(nodes.length).toBe(1);
    await go('#/list');
    expect(document.querySelector('.session-head')).toBeNull();
    expect([...app().querySelectorAll('p')].filter((p) => p.textContent === W25).length).toBe(1);
  });

  it('W25 when the key is of an earlier switch', async () => {
    await page('#/', stateOf('off', { switchFrom: plusSeconds(FROM, -1) }), { keep: FROM });
    expect(await until(() => text().includes(W25))).toBe(true);
    expect(text()).not.toContain(SESSION_TITLE);
  });

  it('W23 once a visit, until Continue', async () => {
    const p = await page('#/', stateOf('off', { switchFrom: FROM }), { keep: FROM });
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    expect(text()).toContain(formOf(SESSION_WARNING));
    expect(text()).not.toContain(W25);
    const cont = buttons('Continue');
    expect(cont.length).toBe(1);
    expect(linkOf('Switch the Face ID check on')!.getAttribute('href')).toBe('#/switch');
    await advance(700);
    press(cont[0]!);
    expect(text()).not.toContain(SESSION_TITLE);
    // the next draws do not bring it back
    p.feed.state = stateOf('off', { switchFrom: FROM }, { receivedAt: '2026-12-05T10:01:00Z' });
    await p.handle.refresh();
    await settle();
    expect(text()).not.toContain(SESSION_TITLE);
    await go('#/item/v2-confirm');
    expect(text()).not.toContain(SESSION_TITLE);
    // a back-forward restore is a new visit: W23 is drawn again
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    p.feed.state = stateOf('off', { switchFrom: FROM }, { receivedAt: '2026-12-05T10:02:00Z' });
    await p.handle.refresh();
    await settle();
    expect(text()).toContain(SESSION_TITLE);
  });

  it('W23\'s Continue is behind the tap guard: a tap within 600 ms of W23 being drawn does nothing, one past it dismisses W23', async () => {
    await page('#/', stateOf('off', { switchFrom: FROM }), { keep: FROM });
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    press(buttons('Continue')[0]!);
    expect(text()).toContain(SESSION_TITLE);
    await advance(590);
    press(buttons('Continue')[0]!);
    expect(text()).toContain(SESSION_TITLE);
    await advance(20);
    press(buttons('Continue')[0]!);
    expect(text()).not.toContain(SESSION_TITLE);
  });

  it('a pageshow that is not persisted changes nothing', async () => {
    const p = await page('#/', stateOf('off', { switchFrom: FROM }), { keep: FROM });
    expect(await until(() => text().includes(SESSION_TITLE))).toBe(true);
    await advance(700);
    press(buttons('Continue')[0]!);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    p.feed.state = stateOf('off', { switchFrom: FROM }, { receivedAt: '2026-12-05T10:03:00Z' });
    await p.handle.refresh();
    await settle();
    expect(text()).not.toContain(SESSION_TITLE);
  });

  it('after a switch off in this visit there is no W23 at all, until a back-forward restore', async () => {
    const begins = [{ status: 201, body: { switch: switchIdOf(1), from: FROM, rpId: HOST } }];
    const p = await page('#/switch', stateOf('on'), { sw: { begins } });
    const ready = await until(() => buttons(OFF_BUTTON).length === 1 && !buttons(OFF_BUTTON)[0]!.hasAttribute('disabled'));
    expect(ready).toBe(true);
    await advance(700);
    p.feed.state = stateOf('off', { switchFrom: FROM });
    press(buttons(OFF_BUTTON)[0]!);
    expect(await until(() => text().includes(W28))).toBe(true);
    expect(await keyKept()).toBe(true);
    await go('#/');
    expect(text()).not.toContain(SESSION_TITLE);
    expect(text()).not.toContain(W25);
    expect(app().querySelectorAll('a.off-row')).toHaveLength(1);
    expect(text()).not.toContain(W_LINES.W21_OFF.text);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    p.feed.state = stateOf('off', { switchFrom: FROM }, { receivedAt: '2026-12-05T10:04:00Z' });
    await p.handle.refresh();
    await settle();
    expect(text()).toContain(SESSION_TITLE);
  });

  it('a back-forward restore leaves #/switch drawing no W28 (R27 b)', async () => {
    const begins = [{ status: 201, body: { switch: switchIdOf(1), from: FROM, rpId: HOST } }];
    const p = await page('#/switch', stateOf('on'), { sw: { begins } });
    const ready = await until(() => buttons(OFF_BUTTON).length === 1 && !buttons(OFF_BUTTON)[0]!.hasAttribute('disabled'));
    expect(ready).toBe(true);
    await advance(700);
    p.feed.state = stateOf('off', { switchFrom: FROM });
    press(buttons(OFF_BUTTON)[0]!);
    expect(await until(() => text().includes(W28))).toBe(true);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    p.feed.state = stateOf('off', { switchFrom: FROM }, { receivedAt: '2026-12-05T10:04:00Z' });
    await p.handle.refresh();
    await settle();
    expect(location.hash).toBe('#/switch');
    expect(text()).not.toContain(W28);
  });
});

describe('off: the switch slot is Part A\'s', () => {
  const CASES: [string, Record<string, unknown>][] = [
    ['answering null', { answering: null }],
    ['answering undefined', { answering: undefined }],
    ['offOffered false', { answering: { ...ANSWERING_ON, offOffered: false } }],
    ["mode 'x'", { answering: { ...ANSWERING_ON, offOffered: true, mode: 'x' } }],
    ['another reader', { me: { label: 'Other', owner: false } }],
  ];
  it.each(CASES)('the header holds no node of this slot and nothing is posted: %s', async (_name, over) => {
    const f = await switchDeps();
    plugSwitch(f.deps as any);
    const state = { ...stateOf('on'), ...over };
    const node = switchHeader(state as never);
    expect(node === null || (node as Element).textContent === '').toBe(true);
    switchSlot.beforeDraw!(state as never);
    await advance(100);
    expect(switchHeader(state as never)).toBeNull();
    expect(f.posts).toEqual([]);
  });
});

// ---- W9 in the session head ----

describe('W9', () => {
  const OFF = { session: 'x', mode: 'off' as const, from: '2026-12-05T09:00:00Z', until: '-' };
  const ON = { session: 'x', mode: 'on' as const, from: '2026-12-05T09:00:00Z', until: '2026-12-05T21:00:00Z' };
  const headText = (state: unknown) => {
    const n = sessionSlot.header(state as never) as HTMLElement | null;
    return n === null ? null : n.textContent;
  };
  const offState = () => stateOf('off', { switchFrom: null });

  it('W9 is the session head\'s, while an off session is current, exactly', async () => {
    const f = await switchDeps();
    plugSwitch(f.deps as any);
    location.hash = '#/list';
    ov.current = OFF;
    expect(headText(offState())).toBe('Face ID check off');
    const head = sessionSlot.header(offState() as never) as HTMLElement;
    expect([...head.querySelectorAll('button')].map((b) => b.textContent)).toEqual([]);
    // the switch slot's header holds no W9, and never the session head's node or an off row
    const mine = switchHeader(offState() as never) as HTMLElement | null;
    expect(mine === null ? '' : mine.textContent).not.toContain('Face ID check off');
    expect(mine === null || (mine !== head && !mine.contains(head) && mine.querySelector('.off-row') === null)).toBe(true);
    // nor W25, nor W23
    expect(mine === null ? '' : mine.textContent).not.toContain(W25);
    expect(mine === null ? '' : mine.textContent).not.toContain(SESSION_TITLE);
    // with an on session, W8 (not W9); with none, nothing
    ov.current = ON;
    expect(headText(stateOf('on'))).not.toContain('Face ID check off');
    expect(headText(stateOf('on'))).toContain('Answering open until');
    ov.current = null;
    expect(headText(stateOf('on'))).toBeNull();
    // on Home the head is the off row, with no W9
    location.hash = '#/';
    ov.current = OFF;
    const home = sessionSlot.header(offState() as never) as HTMLElement;
    const row = home.querySelector('a.off-row')!;
    expect(row.getAttribute('href')).toBe('#/settings');
    expect(home.textContent).toBe(row.textContent);
    const mineHome = switchHeader(offState() as never) as HTMLElement | null;
    expect(mineHome === null || (!mineHome.contains(home) && mineHome.querySelector('.off-row') === null)).toBe(true);
  });

  it('an off session really started on the switch screen: the drawn head is W9 exactly, with no button', async () => {
    // The page as a load gets it (its own switch plug and off starter), every fetch answered by the Worker as the owner.
    // The world's display was built on 2 Dec; on this file's 5 Dec it is too old to answer, so the clock is the switch world's day.
    vi.setSystemTime(new Date('2026-12-03T10:00:00Z'));
    const p = await freshPage();
    const w = await switchWorld();
    // happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back.
    const RealRequest = Request;
    class OriginRequest extends RealRequest {
      constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
        super(input, init);
        const origin = new Headers(init?.headers).get('Origin');
        if (origin !== null) this.headers.set('Origin', origin);
      }
    }
    vi.stubGlobal('Request', OriginRequest);
    const real = w.fetcherFor('owner');
    vi.stubGlobal('fetch', (path: string, init?: object) => real(path, init as never));
    vi.stubGlobal('navigator', { ...globalThis.navigator, credentials: fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key }) });
    location.hash = '#/item/v2-tap';
    await p.router.load(((url: string, init?: RequestInit) => fetch(url, init)) as any, undefined, p.router.SLOTS as any);
    await settle();
    // The switch off, tapped on the switch screen: the mode is off and this window keeps the device key.
    await go('#/switch');
    expect(await until(() => buttons(OFF_BUTTON).length === 1 && !buttons(OFF_BUTTON)[0]!.hasAttribute('disabled'))).toBe(true);
    await advance(700);
    press(buttons(OFF_BUTTON)[0]!);
    expect(await until(() => text().includes(W28))).toBe(true);
    expect((await (await w.call('owner', 'GET', '/api/state')).json()).answering.mode).toBe('off');
    expect(await p.dk.deviceKeyGet()).not.toBeNull();
    // A session begun in the switch's own second is older than its use (the Worker cuts its time to seconds): the clock moves on.
    await advance(5_000);
    // The tap card's Confirm: the off session starts with the kept key, no prompt.
    await go('#/item/v2-tap');
    await advance(700);
    expect(await until(() => confirmsIn(app()).length === 1)).toBe(true);
    press(confirmsIn(app())[0]!);
    expect(await until(() => p.answer.heldEntriesForTests().length === 1)).toBe(true);
    expect(document.querySelector('.session-head')).toBeNull();
    await go('#/list');
    expect(await until(() => document.querySelectorAll('.session-head').length === 1)).toBe(true);
    await settle();
    const heads = document.querySelectorAll('.session-head');
    expect(heads.length).toBe(1);
    expect(heads[0]!.textContent).toBe('Face ID check off');
    expect(heads[0]!.querySelector('button')).toBeNull();
  });
});

// ---- the card across a switch ----

describe('the card across a switch', () => {
  const CARD = '#/confirm/v2-confirm/option-2';
  /** The card over a fake that follows the site's mode: a token made for the other mode is refused, as S3 does; a spent one is `used`. */
  async function across(feed: Feed, uses: SwitchDepsOptions['uses'] = undefined) {
    const f2 = await fakeDeps();
    const site = { mode: 'on' as Mode, epoch: 0 };
    let tokens = 0;
    // The real key sets a mark when its prepare is refused for the noted mode, and the session slot asks the card again once a
    // state passes it (`refusalLifted`). This stand-in keeps that mark and does the same, after the session slot's own draw.
    let refused = false;
    const lifted = { beforeDraw: () => {
      if (refused && site.mode === modeNow()) {
        refused = false;
        setTimeout(answeringChanged, 0);
      }
    } };
    f2.deps.visitKey.prepare = async () => {
      f2.log.push('prepare');
      if (site.mode !== modeNow()) {
        refused = true;
        return { error: 'dismissed' };
      }
      return { tag: 'p' + ++tokens, mode: site.mode, epoch: site.epoch };
    };
    f2.deps.visitKey.start = (p: any, cred: any) => {
      f2.log.push('start:' + p.tag);
      if (p.mode === 'off') {
        f2.setCurrent({ session: 's-off', mode: 'off', until: '-' });
        return Promise.resolve({});
      }
      const got = cred.get({ publicKey: { challenge: new Uint8Array(32) } });
      return got.then(
        () => {
          if (p.epoch !== site.epoch) return { error: 'used' };
          f2.setCurrent({ session: 's-on', mode: 'on', until: '2026-12-05T21:00:00Z' });
          return {};
        },
        () => ({ error: 'dismissed' }),
      );
    };
    useAnswering(f2.deps);
    const switchUse = () => {
      site.mode = site.mode === 'on' ? 'off' : 'on';
      site.epoch += 1;
      return { status: 204, body: null };
    };
    const begins = [{ status: 201, body: { switch: switchIdOf(1), from: FROM, rpId: HOST } }];
    const f = await switchDeps({ begins, uses: uses ?? [switchUse] });
    f.deps.card = { take: takePrepared, hold: holdPrepared } as any;
    f.deps.answeringChanged = answeringChanged;
    plugSwitch(f.deps as any);
    location.hash = CARD;
    let polls = 0;
    const fetcher = async (url: string) => {
      if (url !== '/api/state') return ok({});
      polls += 1;
      return feed.fail ? { ok: false, status: 500, json: async () => ({}) } : ok(feed.state);
    };
    const handle = await load(fetcher as any, undefined, [...realSlots(), lifted] as any);
    await settle();
    await advance(700);
    return { f, f2, site, handle, polls: () => polls };
  }
  const gets = (f2: Awaited<ReturnType<typeof across>>['f2']) => f2.calls.filter((c) => c.method === 'get').length;
  const starts = (f2: Awaited<ReturnType<typeof across>>['f2']) => f2.log.filter((l) => l.startsWith('start:')).length;

  /** The switch off from `#/switch`, the next state fetch failing. */
  async function switchOffWithFailingRefresh(p: Awaited<ReturnType<typeof across>>, feed: Feed) {
    await go('#/switch');
    expect(await until(() => buttons(OFF_BUTTON).length === 1 && !buttons(OFF_BUTTON)[0]!.hasAttribute('disabled'))).toBe(true);
    await advance(700);
    feed.fail = true;
    press(buttons(OFF_BUTTON)[0]!);
    expect(await until(() => text().includes(W28))).toBe(true);
    await settle();
    expect(p.f.posts.filter((x) => x.path === USE_PATH).length).toBe(1);
  }

  it('a refresh that fails after the 204 leaves a line, never a silent Confirm', async () => {
    const feed: Feed = { state: stateOf('on'), fail: false };
    const p = await across(feed);
    expect(p.f2.log.filter((l) => l === 'prepare').length).toBe(1);
    await switchOffWithFailingRefresh(p, feed);
    // until the 60 s poll: the router's line with Retry is on the screen, and #/switch shows W28
    expect(text()).toContain("Couldn't refresh just now");
    expect(buttons('Retry').length).toBe(1);
    expect(text()).toContain(W28);
    // the tap card: no W36, a tap past the guard asks for no prompt and posts no start, and the router's line is drawn over the card
    await go(CARD);
    await advance(700);
    expect(text()).toContain("Couldn't refresh just now");
    expect(text()).not.toContain('Answering could not open');
    const before = starts(p.f2);
    for (const b of buttons(CONFIRM_THIS)) press(b);
    await settle();
    await advance(700);
    expect(gets(p.f2)).toBe(0);
    expect(starts(p.f2)).toBe(before);
    expect(text()).not.toContain('Answering could not open');
    expect(text()).toContain("Couldn't refresh just now");
    // the 60 s poll gives the off state: the line goes, the card asks again, and a tap opens the off session with no prompt
    feed.fail = false;
    feed.state = stateOf('off', { switchFrom: FROM });
    await advance(60_000);
    await settle();
    await advance(700);
    expect(text()).not.toContain("Couldn't refresh just now");
    expect(p.f2.log.filter((l) => l === 'prepare').length).toBeGreaterThan(1);
    const confirm = buttons(CONFIRM_THIS);
    expect(confirm.length).toBe(1);
    press(confirm[0]!);
    await settle();
    expect(starts(p.f2)).toBe(before + 1);
    expect(p.f2.log.filter((l) => l.startsWith('start:')).at(-1)).toMatch(/^start:p\d+$/);
    expect(gets(p.f2)).toBe(0);
    expect(text()).not.toContain('Answering could not open');
  });

  it('an on token held across a switch, with the refresh failing, asks no Face ID and shows no W36', async () => {
    const feed: Feed = { state: stateOf('on'), fail: false };
    const p = await across(feed);
    // one prepare so far: the on token is held
    expect(p.f2.log.filter((l) => l === 'prepare').length).toBe(1);
    await switchOffWithFailingRefresh(p, feed);
    await go(CARD);
    await advance(700);
    expect(text()).toContain("Couldn't refresh just now");
    for (const b of buttons(CONFIRM_THIS)) press(b);
    await settle();
    await advance(700);
    expect(gets(p.f2)).toBe(0);
    expect(starts(p.f2)).toBe(0);
    expect(text()).not.toContain('Answering could not open');
    // a new begin after the switch is refused by S3: nothing was signed, so no token was made
    expect(p.f2.log.filter((l) => l.startsWith('start:'))).toEqual([]);
  });
});

// ---- the card while the device key is read (R28) ----

describe('the card while the device key is read (R28)', () => {
  const CARD = '#/confirm/v2-confirm/option-2';
  /**
   * The tap card with the mode off, over a device-key read the case controls. Every answer of the switch's card line
   * is logged by its text (`''` for no line), and every node drawn into the page is checked for W25.
   */
  async function offCard(get: () => Promise<unknown>) {
    const lines: (string | null)[] = [];
    const f2 = await fakeDeps({
      lineFor: (item: string) => {
        const l = switchLineFor(item);
        lines.push(l === null ? null : l.line.textContent);
        return l;
      },
    });
    useAnswering(f2.deps);
    const f = await switchDeps();
    f.deps.deviceKeys.get = get as any;
    // the card's own redraw, so the read's `answeringChanged()` reaches the card as on the page
    f.deps.answeringChanged = answeringChanged;
    plugSwitch(f.deps as any);
    let w25Drawn = false;
    const watch = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if ((n.textContent ?? '').includes(W25)) w25Drawn = true;
    });
    watch.observe(app(), { childList: true, subtree: true });
    location.hash = CARD;
    const feed: Feed = { state: stateOf('off', { switchFrom: FROM }), fail: false };
    const fetcher = async (url: string) => (url !== '/api/state' ? ok({}) : ok(feed.state));
    const handle = await load(fetcher as any, undefined, realSlots() as any);
    await settle();
    await advance(700);
    return { f, f2, lines, feed, handle, w25Drawn: () => w25Drawn, stop: () => watch.disconnect() };
  }
  const confirmShown = () => buttons(CONFIRM_THIS).length === 1;
  /** A read the case settles by hand. */
  const pendingRead = () => {
    let land!: (v: unknown) => void;
    let fail!: (e: unknown) => void;
    const promise = new Promise<unknown>((resolve, reject) => {
      land = resolve;
      fail = reject;
    });
    return { get: () => promise, land, fail };
  };
  const KEY = { publicKey: 'k', from: FROM, sign: async () => 's', keep: async () => true };

  it('before the read lands: no line and no Confirm', async () => {
    const read = pendingRead();
    const p = await offCard(read.get);
    expect(p.lines.length).toBeGreaterThan(0);
    expect(p.lines.every((l) => l === '')).toBe(true);
    expect(confirmShown()).toBe(false);
    expect(text()).not.toContain(W25);
    expect(p.w25Drawn()).toBe(false);
    p.stop();
  });

  it('after a read that finds a current key: Confirm is offered, and W25 was never drawn at any point', async () => {
    const read = pendingRead();
    const p = await offCard(read.get);
    expect(confirmShown()).toBe(false);
    read.land(KEY);
    await settle();
    await advance(700);
    expect(confirmShown()).toBe(true);
    expect(p.lines.at(-1)).toBeNull();
    expect(p.lines).not.toContain(W25);
    expect(p.w25Drawn()).toBe(false);
    expect(text()).not.toContain(W25);
    p.stop();
  });

  it('after a read that finds no key: W25, with Confirm withheld', async () => {
    const read = pendingRead();
    const p = await offCard(read.get);
    expect(p.lines.every((l) => l === '')).toBe(true);
    read.land(null);
    await settle();
    expect(p.lines.at(-1)).toBe(W25);
    expect(confirmShown()).toBe(false);
    p.stop();
  });

  it('a read that rejects: nothing while it is pending, W25 after the failure', async () => {
    const read = pendingRead();
    const p = await offCard(read.get);
    expect(p.lines.every((l) => l === '')).toBe(true);
    expect(p.w25Drawn()).toBe(false);
    read.fail(new Error('the store is gone'));
    await settle();
    expect(p.lines.at(-1)).toBe(W25);
    expect(confirmShown()).toBe(false);
    p.stop();
  });

  it('a read that never lands: nothing is drawn and Confirm stays withheld, poll after poll', async () => {
    const p = await offCard(() => new Promise(() => {}));
    for (const at of ['2026-12-05T10:01:00Z', '2026-12-05T10:02:00Z', '2026-12-05T10:03:00Z']) {
      p.feed.state = stateOf('off', { switchFrom: FROM }, { receivedAt: at });
      await advance(60_000);
      await settle();
    }
    expect(p.handle).toBeDefined();
    expect(p.lines.length).toBeGreaterThan(1);
    expect(p.lines.every((l) => l === '')).toBe(true);
    expect(confirmShown()).toBe(false);
    expect(p.w25Drawn()).toBe(false);
    expect(text()).not.toContain(W25);
    p.stop();
  });
});

// ---- the real plug ----

describe('the real plug', () => {
  it('slots/switch.js\'s own plugSwitch call: the screen is drawn at #/switch, and its 204 empties the card\'s prepared session (O2)', async () => {
    const p = await freshPage();
    const credentials = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: await madeUpKey() });
    vi.stubGlobal('navigator', { ...globalThis.navigator, credentials });
    const feed: Feed = { state: stateOf('on'), fail: false };
    const posted: string[] = [];
    const fetcher = async (url: string) => {
      const path = url.replace(/^https?:\/\/[^/]+/, '');
      if (path === '/api/state') return ok(feed.state);
      posted.push(path);
      if (path === BEGIN_PATH) return { ok: true, status: 201, json: async () => ({ switch: switchIdOf(1), from: FROM, rpId: HOST }) };
      if (path === USE_PATH) return { ok: true, status: 204, json: async () => null };
      return ok({});
    };
    vi.stubGlobal('fetch', fetcher);
    // the card holds an on session prepared before the switch
    const f2 = await fakeDeps();
    p.confirm.useAnswering(f2.deps);
    location.hash = '#/confirm/v2-confirm/option-2';
    await p.router.load(fetcher as any, undefined, p.slots as any);
    await settle();
    await advance(700);
    expect(f2.log.filter((l) => l === 'prepare').length).toBe(1);
    // the real screen, not "Nothing here."
    await go('#/switch');
    expect(text()).not.toContain('Nothing here.');
    expect(await until(() => buttons(OFF_BUTTON).length === 1 && !buttons(OFF_BUTTON)[0]!.hasAttribute('disabled'))).toBe(true);
    expect(posted).toContain(BEGIN_PATH);
    await advance(700);
    feed.state = stateOf('off', { switchFrom: FROM });
    press(buttons(OFF_BUTTON)[0]!);
    expect(await until(() => text().includes(W28))).toBe(true);
    expect(posted.filter((x) => x === USE_PATH).length).toBe(1);
    expect(credentials.calls.filter((c) => c.method === 'get').length).toBe(1);
    expect(await p.dk.deviceKeyGet()).not.toBeNull();
    // the 204 took the card's prepared on session: nothing is left for a tap
    expect(p.confirm.takePrepared()).toBeNull();
  });
});

// ---- the registration ----

describe('slots/switch.js', () => {
  it('registers the screen, the header, settings and beforeDraw', () => {
    expect(Object.keys(switchSlot).sort()).toEqual(['beforeDraw', 'header', 'screens', 'settings']);
  });
  it('adds its card-line source once, however many states it is given', async () => {
    const f = await switchDeps();
    plugSwitch(f.deps as any);
    resetCardLines();
    plugAnswering({ give: async () => ({ ok: true as const }) });
    const asked: string[] = [];
    // an earlier source that counts how often the later ones are reached is not possible; count this slot's own by its W25
    switchSlot.beforeDraw!(stateOf('off') as never);
    switchSlot.beforeDraw!(stateOf('off') as never);
    switchSlot.beforeDraw!(stateOf('off') as never);
    addCardLines({ lineFor: (item) => (asked.push(item), null), gate: true });
    // the device key's read lands first (R28: no line until it does)
    await until(() => gateLineOf('v2-tap')?.line.textContent === W25);
    expect(gateLineOf('v2-tap')?.line.textContent).toBe(W25);
    // one source of this slot: the one added after it is not reached while W25 answers
    expect(asked).toEqual([]);
  });
});
