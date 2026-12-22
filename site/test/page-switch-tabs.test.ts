// @vitest-environment happy-dom
// Two tabs of one browser share the device key's one record (R34). Each "tab" is a fresh copy of the page's modules
// over one fake IndexedDB: a tab's key rule deletes only its own key, read and deleted in one transaction, and a tap
// that finds the key gone tells the slot, so the next draw shows W25 with Confirm withheld.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANSWERING_ON, answeringState } from './fake-answering.ts';
import { fakeIdb } from './fake-idb.ts';
import { W_LINES } from './fake-switch.ts';

const XA = '2026-12-05T10:00:00Z';
const XB = '2026-12-05T10:05:00Z';
const XC = '2026-12-05T10:10:00Z';
const CERT = 'a certificate text';

const stateOf = (mode: 'on' | 'off', switchFrom: string | null) =>
  answeringState({ answering: { ...ANSWERING_ON, mode, offOffered: true, switchFrom } });

const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Waits for a condition, with no cap of its own (the test's timeout bounds it); true once it holds. */
async function until(cond: () => boolean | Promise<boolean>): Promise<boolean> {
  for (;;) {
    await flush();
    if (await cond()) return true;
    await sleep(2);
  }
}
/** Lets every pending IndexedDB transaction of the fake finish. */
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await sleep(4);
    await flush();
  }
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanups.splice(0)) undo();
  document.body.replaceChildren();
});

type Idb = ReturnType<typeof fakeIdb>;

/** One tab: a fresh copy of the page's modules over the shared fake IndexedDB, its switch plugged with made-up calls. */
async function tab(idb: Idb) {
  vi.resetModules();
  const sw = await import('../public/app/view-switch.js');
  const dk = await import('../public/app/device-key.js');
  dk.useIdbFactory(idb.factory);
  const log: string[] = [];
  const deps = {
    post: async () => ({ status: 500, body: null }),
    sha256: async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)),
    credentials: { get: async () => null },
    visitKey: { current: () => null, drop: (reason: string) => log.push('drop:' + reason) },
    sendHeld: async () => [],
    answeringChanged: () => {
      log.push('answeringChanged');
    },
    card: { take: () => null, hold: () => {} },
    deviceKeys: { make: dk.deviceKeyMake, get: dk.deviceKeyGet, remove: dk.deviceKeyDelete },
  };
  sw.plugSwitch(deps as any);
  cleanups.push(() => {
    sw.plugSwitch(null);
    dk.useIdbFactory(null);
  });
  /** The switch's card line as the card would draw it: `null` (Confirm offered), or the line's text and Confirm. */
  const line = () => {
    const l = sw.switchLineFor('v2-session');
    return l === null ? null : [l.line.textContent, l.confirm];
  };
  /** Gives the tab a state and waits until its card line is `want`. */
  const see = async (state: unknown, want: unknown) => {
    sw.switchBeforeDraw(state);
    return until(() => JSON.stringify(line()) === JSON.stringify(want));
  };
  return { sw, dk, log, line, see };
}

/** Keeps a new device key for a switch's `from` through the given tab's module copy; gives its public half. */
async function keepKey(t: { dk: typeof import('../public/app/device-key.js') }, from: string): Promise<string> {
  const made = await t.dk.deviceKeyMake();
  expect(made).not.toBeNull();
  expect(await made!.keep(from)).toBe(true);
  return made!.publicKey;
}

describe('two tabs over one device-key record (R34 a)', () => {
  it('tab 1\'s key rule does not delete tab 2\'s newer key, and tab 2 still answers with it', async () => {
    const idb = fakeIdb();
    // tab 1 switched the check off at XA and holds its key
    const t1 = await tab(idb);
    await keepKey(t1, XA);
    expect(await t1.see(stateOf('off', XA), null)).toBe(true);
    // tab 2 switches on (deleting the one record, as the switch-on does) and then off at XB
    const t2 = await tab(idb);
    expect(await t2.dk.deviceKeyDelete()).toBe(true);
    const kb = await keepKey(t2, XB);
    expect(await t2.see(stateOf('off', XB), null)).toBe(true);
    // tab 1 comes back to the state of tab 2's switch off: its own key is over, so it draws W25
    expect(await t1.see(stateOf('off', XB), [W_LINES.W25, false])).toBe(true);
    await settle();
    // tab 2's key is still the one stored
    const got = await t2.dk.deviceKeyGet();
    expect(got?.publicKey).toBe(kb);
    expect(got?.from).toBe(XB);
    // and tab 2 still offers Confirm, its off starter signs, and nothing told it the key was gone
    expect(t2.line()).toBeNull();
    const before = t2.log.length;
    const signed = await t2.sw.offStarter(CERT);
    expect(signed?.deviceKey).toBe(kb);
    expect(t2.log.slice(before)).toEqual([]);
    expect(t2.line()).toBeNull();
  });

  it('the same-from delete still happens: tab 2\'s own rule deletes its own key once the check is switched on after it', async () => {
    const idb = fakeIdb();
    const t1 = await tab(idb);
    await keepKey(t1, XA);
    expect(await t1.see(stateOf('off', XA), null)).toBe(true);
    const t2 = await tab(idb);
    expect(await t2.dk.deviceKeyDelete()).toBe(true);
    await keepKey(t2, XB);
    expect(await t2.see(stateOf('off', XB), null)).toBe(true);
    // switched on at XC elsewhere: tab 2's key is over and is deleted
    t2.sw.switchBeforeDraw(stateOf('on', XC));
    expect(await until(async () => (await t2.dk.deviceKeyGet()) === null)).toBe(true);
    expect(idb.dump('device')).toEqual([]);
  });
});

describe('deviceKeyDelete with a from (R34 a)', () => {
  it('deletes the record only when its from is the one given, read and deleted in one readwrite transaction', async () => {
    const idb = fakeIdb();
    const t = await tab(idb);
    const kb = await keepKey(t, XB);
    // another from: kept, in one transaction
    let n = idb.transactions.length;
    expect(await t.dk.deviceKeyDelete(XA)).toBe(true);
    expect(idb.transactions.slice(n)).toEqual([{ mode: 'readwrite', durability: 'strict' }]);
    expect((await t.dk.deviceKeyGet())?.publicKey).toBe(kb);
    // its own from: deleted, in one transaction
    n = idb.transactions.length;
    expect(await t.dk.deviceKeyDelete(XB)).toBe(true);
    expect(idb.transactions.slice(n)).toEqual([{ mode: 'readwrite', durability: 'strict' }]);
    expect(await t.dk.deviceKeyGet()).toBeNull();
    expect(idb.dump('device')).toEqual([]);
  });

  it('with no from it stays unconditional', async () => {
    const idb = fakeIdb();
    const t = await tab(idb);
    await keepKey(t, XB);
    const n = idb.transactions.length;
    expect(await t.dk.deviceKeyDelete()).toBe(true);
    expect(idb.transactions.slice(n)).toEqual([{ mode: 'readwrite', durability: 'strict' }]);
    expect(await t.dk.deviceKeyGet()).toBeNull();
  });
});

describe('a key found gone at the tap (R34 b)', () => {
  /** A tab that holds its current key at XA and offers Confirm, with the header drawn for its state. */
  async function holding() {
    const idb = fakeIdb();
    const t = await tab(idb);
    await keepKey(t, XA);
    const state = stateOf('off', XA);
    expect(await t.see(state, null)).toBe(true);
    await settle();
    return { idb, t, state };
  }
  const headerText = (t: Awaited<ReturnType<typeof tab>>, state: unknown) => {
    const node = t.sw.switchHeader(state);
    return node === null ? '' : node.textContent ?? '';
  };

  it('the record gone: the off starter gives null, the slot forgets the key and tells the card, and the next draw is W25 with Confirm withheld', async () => {
    const { idb, t, state } = await holding();
    expect(headerText(t, state)).not.toContain(W_LINES.W25);
    // another tab's switch on deletes the one record
    const other = await tab(idb);
    expect(await other.dk.deviceKeyDelete()).toBe(true);
    const before = t.log.length;
    expect(await t.sw.offStarter(CERT)).toBeNull();
    expect(t.log.slice(before)).toEqual(['answeringChanged']);
    expect(t.line()).toEqual([W_LINES.W25, false]);
    expect(headerText(t, state)).toContain(W_LINES.W25);
  });

  // What reaches the off starter on a failed read: `deviceKeyGet` swallows the failure and gives null.
  it.each(['open', 'get'] as const)('a failed read (%s) reaches the off starter as null', async (op) => {
    const { idb, t } = await holding();
    idb.failNext(op);
    await expect(t.dk.deviceKeyGet()).resolves.toBeNull();
    // the record itself is still there
    expect(idb.dump('device')).toHaveLength(1);
  });

  it.each(['open', 'get'] as const)('a failed read (%s) at the tap: the next draw is W25 with Confirm withheld', async (op) => {
    const { idb, t, state } = await holding();
    idb.failNext(op);
    const before = t.log.length;
    expect(await t.sw.offStarter(CERT)).toBeNull();
    expect(t.log.slice(before)).toEqual(['answeringChanged']);
    expect(t.line()).toEqual([W_LINES.W25, false]);
    expect(headerText(t, state)).toContain(W_LINES.W25);
  });

  it('the record gone: the switch header is refilled at once, W25 in place of W23, with no router draw', async () => {
    const { idb, t, state } = await holding();
    const node = t.sw.switchHeader(state) as HTMLElement;
    expect(node).not.toBeNull();
    // W23 shows first: the window holds its key and the notice is not yet done
    expect(node.textContent).toContain(t.sw.SESSION_TITLE);
    expect(node.textContent).not.toContain(W_LINES.W25);
    const other = await tab(idb);
    expect(await other.dk.deviceKeyDelete()).toBe(true);
    expect(await t.sw.offStarter(CERT)).toBeNull();
    // no router draw: the same node holds W25 once and no W23 text
    const text = node.textContent ?? '';
    expect(text.split(W_LINES.W25)).toHaveLength(2);
    expect(text).not.toContain(t.sw.SESSION_TITLE);
    expect(text).not.toContain(t.sw.SESSION_WARNING.notCounting);
    expect(text).not.toContain(t.sw.SESSION_WARNING.counting);
  });

  it('a key that is there: the off starter signs and changes nothing (the control)', async () => {
    const { t, state } = await holding();
    const before = t.log.length;
    expect(await t.sw.offStarter(CERT)).not.toBeNull();
    expect(t.log.slice(before)).toEqual([]);
    expect(t.line()).toBeNull();
    expect(headerText(t, state)).not.toContain(W_LINES.W25);
  });
});
