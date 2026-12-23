// @vitest-environment happy-dom
// The switch screen, #/switch: the page's own words, the prepared switch held before the tap,
// the prompt called before anything is awaited, and the state refreshed after a switch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { challengeOfJson, switchJson } from '../../format/contract.js';
import { deviceKeyGet, deviceKeyMake, useIdbFactory } from '../public/app/device-key.js';
import { resetCardState } from '../public/app/view-confirm.js';
import {
  SESSION_TITLE, SESSION_WARNING, SWITCH_MARGIN_MS, SWITCH_OFF_TITLE, SWITCH_OFF_WARNING, W25, W28, W29, WHY,
  formOf, plugSwitch, renderSwitch, resetSwitchState, switchTap, w21, w24,
} from '../public/app/view-switch.js';
import { makeActions } from '../public/app/write.js';
import { ANSWERING_ON, answeringState, setVisibility } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import { BEGIN_PATH, HOLD_POST, USE_PATH, W_LINES, switchDeps, switchIdOf } from './fake-switch.ts';
import type { PostReply } from './fake-switch.ts';

const FROM = '2026-12-05T10:00:00Z';
const T0 = new Date(FROM);
const PENDING_MS = 600_000;
const MARGIN_MS = 60_000;
const RENEW_MS = PENDING_MS - 2 * MARGIN_MS;
const USABLE_MS = PENDING_MS - MARGIN_MS;
const HOST = 'dash.example.test';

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
async function until(cond: () => boolean): Promise<boolean> {
  for (;;) {
    await flush();
    if (cond()) return true;
    await sleep(1);
  }
}
const sha256 = async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));

type Mode = 'on' | 'off';
const OFF_LABEL = W_LINES.W22_BUTTON;
const ON_LABEL = W_LINES.W21_OFF.button;
const labelOf = (mode: Mode) => (mode === 'on' ? OFF_LABEL : ON_LABEL);
const buttonOf = (node: Node, text: string): HTMLButtonElement | undefined =>
  [...(node as Element).querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement | undefined;
/** Whether the labelled button is disabled; undefined when there is no such button. */
const disabledOf = (node: Node, text: string): boolean | undefined => buttonOf(node, text)?.hasAttribute('disabled');
const stateOf = (mode: Mode, over: Record<string, unknown> = {}) =>
  answeringState({ answering: { ...ANSWERING_ON, mode, offOffered: true }, ...over });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetSwitchState();
  resetCardState();
  location.hash = '#/switch';
  setVisibility('visible');
});
afterEach(() => {
  plugSwitch(null);
  resetSwitchState();
  resetCardState();
  setVisibility('visible');
  useIdbFactory(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type Harness = Awaited<ReturnType<typeof switchDeps>>;

/** Plugs a fresh fake, opens the screen, lets the prepared switch arrive and passes the guard. */
async function opened(mode: Mode = 'on', o: Parameters<typeof switchDeps>[0] = {}, passGuard = true) {
  const f = await switchDeps(o);
  plugSwitch(f.deps as any);
  const state = stateOf(mode);
  const node = renderSwitch(state, f.actions as any);
  await until(() => {
    const b = buttonOf(node, labelOf(mode));
    return !!b && !b.hasAttribute('disabled');
  });
  if (passGuard) await advance(600);
  return { ...f, state, node };
}

/** The tap as a click on a button of its own: its synchronous part runs before the click returns. */
function tapNow(): Promise<string> {
  let result: Promise<string> | undefined;
  click(document.createElement('button'), () => {
    result = switchTap();
  });
  return result!;
}

const expectedChallenge = async (f: Harness, state: any, to: Mode, n = 1): Promise<number[]> => {
  const project = state.display.project.id;
  const text =
    to === 'off'
      ? switchJson({ switch: switchIdOf(n), project, to: 'off', deviceKey: f.madeKeys[0]!, from: FROM })
      : switchJson({ switch: switchIdOf(n), project, to: 'on', from: FROM });
  return Array.from(await challengeOfJson(text, sha256));
};
const given = (f: Harness): number[] => Array.from(new Uint8Array(f.credentials.gets[0].publicKey.challenge));
const count = (log: string[], name: string) => log.filter((l) => l === name).length;

describe('the words', () => {
  it('the words are the page\'s own', () => {
    expect(SWITCH_OFF_WARNING).toEqual(W_LINES.SWITCH_OFF_WARNING);
    expect(SESSION_WARNING).toEqual(W_LINES.SESSION_WARNING);
    expect(SWITCH_OFF_TITLE).toBe(W_LINES.SWITCH_OFF_TITLE);
    expect(SESSION_TITLE).toBe(W_LINES.SESSION_TITLE);
    expect(W25).toBe(W_LINES.W25);
    expect(W28).toBe(W_LINES.W28);
    expect(W29).toBe(W_LINES.W29);
    expect(WHY).toEqual(W_LINES.WHY);
    expect(Object.isFrozen(WHY)).toBe(true);
    expect(Object.isFrozen(SWITCH_OFF_WARNING)).toBe(true);
    expect(Object.isFrozen(SESSION_WARNING)).toBe(true);
    expect(w21('on')).toEqual(W_LINES.W21_ON);
    expect(w21('off')).toEqual(W_LINES.W21_OFF);
    for (const mode of ['on', 'off'] as const) {
      for (const why of ['check', 'used', 'unavailable', 'refused'] as const) {
        expect(w24(mode, why)).toBe(W_LINES.w24(mode, W_LINES.WHY[why]));
      }
    }
    expect(SWITCH_MARGIN_MS).toBe(60_000);
  });

  it('formOf gives the "do not count" form while CHECK_OFF_COUNTS is false and the other when it is true', async () => {
    const forms = { notCounting: 'does not count', counting: 'counts' };
    expect(formOf(forms)).toBe('does not count');
    vi.resetModules();
    vi.doMock('../public/app/contract.js', async (importOriginal) => ({ ...(await importOriginal<object>()), CHECK_OFF_COUNTS: true }));
    try {
      const mocked = await import('../public/app/view-switch.js');
      expect(mocked.formOf(forms)).toBe('counts');
    } finally {
      vi.doUnmock('../public/app/contract.js');
      vi.resetModules();
    }
  });
});

describe('what the screen draws', () => {
  const CASES: [string, Record<string, unknown>][] = [
    ['answering null', { answering: null }],
    ['answering undefined', { answering: undefined }],
    ['offOffered false', { answering: { ...ANSWERING_ON, offOffered: false } }],
    ["mode 'x'", { answering: { ...ANSWERING_ON, offOffered: true, mode: 'x' } }],
    ['another reader', { me: { label: 'Other', owner: false } }],
  ];
  it.each(CASES)('nothing is offered unless the owner\'s answering offers it: %s', async (_name, over) => {
    const f = await switchDeps();
    plugSwitch(f.deps as any);
    const base = stateOf('on');
    const state = { ...base, ...over };
    const node = renderSwitch(state, f.actions as any) as Element;
    await advance(1000);
    expect(node.matches('section.card[data-screen=nothing]')).toBe(true);
    expect(node.textContent).toBe('HomeNothing here.');
    expect(f.posts).toEqual([]);
  });

  it('the screen for the mode on: W22, its two buttons, and the begin it asked', async () => {
    const f = await opened('on');
    const node = f.node as Element;
    expect(node.textContent).toContain(W_LINES.SWITCH_OFF_TITLE);
    expect([...node.querySelectorAll('p.screen-line')].map((p) => p.textContent).join(' ')).toBe(W_LINES.SWITCH_OFF_WARNING.notCounting);
    expect(buttonOf(node, W_LINES.W22_BUTTON)).toBeDefined();
    const keep = [...node.querySelectorAll('a')].find((a) => a.textContent === W_LINES.W22_KEEP);
    expect(keep?.getAttribute('href')).toBe('#/settings');
    expect(f.posts.map((p) => p.path)).toEqual([BEGIN_PATH]);
    expect(f.posts[0]!.body).toEqual({ to: 'off', deviceKey: f.madeKeys[0] });
  });

  it('the screen for the mode off: W21\'s off form with its button, and the begin it asked', async () => {
    const f = await opened('off');
    const node = f.node as Element;
    expect(node.textContent).toContain(W_LINES.W21_OFF.text);
    expect(buttonOf(node, W_LINES.W21_OFF.button)).toBeDefined();
    expect(f.posts).toEqual([{ path: BEGIN_PATH, body: { to: 'on' } }]);
  });
});

describe('the tap', () => {
  const MODES: [string, Mode][] = [['switch off', 'on'], ['switch on', 'off']];

  it.each(MODES)('the prompt follows the switch\'s tap: %s', async (_name, mode) => {
    const f = await opened(mode);
    const button = buttonOf(f.node, labelOf(mode))!;
    expect(button).toBeDefined();
    click(button, () => {});
    expect(f.credentials.calls).toEqual([{ method: 'get', sync: true }]);
    expect(f.credentials.gets[0].publicKey.rpId).toBe(HOST);
    expect(given(f)).toEqual(await expectedChallenge(f, f.state, mode === 'on' ? 'off' : 'on'));
    await until(() => f.log.includes('post:' + USE_PATH));
    const wire = f.log.filter((l) => l.startsWith('post:') || l.startsWith('sendHeld'));
    expect(wire).toEqual(['post:' + BEGIN_PATH, 'sendHeld:switch', 'post:' + USE_PATH]);
    const use = f.posts.find((p) => p.path === USE_PATH)!.body;
    expect(Object.keys(use).sort()).toEqual(['authenticatorData', 'clientDataJSON', 'signature', 'switch']);
    expect(use.switch).toBe(switchIdOf(1));
    for (const k of ['authenticatorData', 'clientDataJSON', 'signature']) expect(use[k]).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('a second tap finds nothing held and does nothing', async () => {
    const f = await opened('on');
    const first = tapNow();
    const second = await tapNow();
    expect(second).toBe('ignored');
    await first;
    expect(f.credentials.calls).toHaveLength(1);
  });

  it('the page signs over its own device key, never one echoed', async () => {
    const echoed = 'A'.repeat(87);
    const reply: PostReply = (body) => ({ status: 201, body: { switch: switchIdOf(1), from: FROM, rpId: HOST, deviceKey: echoed, to: body.to } });
    const f = await opened('on', { begins: [reply] });
    expect(await tapNow()).toBe('done');
    expect(f.madeKeys[0]).not.toBe(echoed);
    expect(given(f)).toEqual(await expectedChallenge(f, f.state, 'off'));
  });

  it('the guard: a tap within 600 ms of a face drawn does nothing', async () => {
    const f = await opened('on', {}, false);
    expect(await tapNow()).toBe('ignored');
    await advance(599);
    expect(await tapNow()).toBe('ignored');
    expect(f.credentials.calls).toEqual([]);
    await advance(1);
    expect(await tapNow()).toBe('done');
    expect(f.credentials.calls).toHaveLength(1);
  });

  it('a button drawn while the tap is in flight is disabled', async () => {
    const f = await opened('on', { uses: [HOLD_POST] });
    expect(disabledOf(f.node, OFF_LABEL)).toBe(false);
    const pending = tapNow();
    await until(() => f.log.includes('post:' + USE_PATH));
    expect(disabledOf(f.node, OFF_LABEL)).toBe(true);
    // A redraw in flight finds a new switch held, usable at once: the button is still disabled while the tap is busy.
    const again = renderSwitch(f.state, f.actions as any);
    expect(await until(() => f.beginCalls() === 2)).toBe(true);
    await advance(10);
    expect(disabledOf(again, OFF_LABEL)).toBe(true);
    f.release({ status: 204, body: null });
    expect(await pending).toBe('done');
  });
});

describe('a switch that succeeds', () => {
  it('switch off: W28, the key kept with the switch\'s from, the session key dropped, the state refreshed', async () => {
    const f = await opened('on');
    expect(await tapNow()).toBe('done');
    const kept = await deviceKeyGet();
    expect(kept?.publicKey).toBe(f.madeKeys[0]);
    expect(kept?.from).toBe(FROM);
    expect(f.log).toContain('drop:switch');
    expect(count(f.log, 'answeringChanged')).toBe(1);
    expect(count(f.log, 'refresh')).toBe(1);
    expect(f.log.indexOf('drop:switch')).toBeLessThan(f.log.indexOf('refresh'));
    expect(f.node.textContent).toContain(W_LINES.W28);
    expect(f.node.textContent).not.toContain(W_LINES.W25);
  });

  it('switch on: W29, the device key deleted, the state refreshed', async () => {
    const f0 = await switchDeps();
    const planted = await deviceKeyMake();
    expect(await planted?.keep('2026-12-04T10:00:00Z')).toBe(true);
    plugSwitch(f0.deps as any);
    const node = renderSwitch(stateOf('off'), f0.actions as any);
    await until(() => !buttonOf(node, ON_LABEL)?.hasAttribute('disabled'));
    await advance(600);
    expect(await deviceKeyGet()).not.toBeNull();
    expect(await tapNow()).toBe('done');
    expect(await deviceKeyGet()).toBeNull();
    expect(f0.log).toContain('drop:switch');
    expect(count(f0.log, 'refresh')).toBe(1);
    expect(f0.log.indexOf('drop:switch')).toBeLessThan(f0.log.indexOf('refresh'));
    expect(node.textContent).toContain(W_LINES.W29);
  });

  it.each([['switch off', 'on'], ['switch on', 'off']] as [string, Mode][])(
    'a switch empties the card\'s held token: %s',
    async (_name, mode) => {
      const f = await opened(mode);
      expect(await tapNow()).toBe('done');
      expect(count(f.log, 'card.take')).toBe(1);
      expect(count(f.log, 'card.hold')).toBe(1);
      const at = (name: string) => f.log.indexOf(name);
      expect(at('card.take')).toBeLessThan(at('card.hold'));
      expect(at('drop:switch')).toBeLessThan(at('card.take'));
      expect(at('card.hold')).toBeLessThan(at('refresh'));
    },
  );

  it('a failed keep after a switch off draws W25, not W28', async () => {
    const f = await opened('on');
    f.idb.failNext('put');
    expect(await tapNow()).toBe('done');
    expect(await deviceKeyGet()).toBeNull();
    expect(f.node.textContent).toContain(W_LINES.W25);
    expect(f.node.textContent).not.toContain(W_LINES.W28);
    expect(f.log).toContain('drop:switch');
    expect(count(f.log, 'refresh')).toBe(1);
  });
});

describe('a switch that does not happen', () => {
  const REFUSALS: [string, PostReply, keyof typeof W_LINES.WHY][] = [
    ['422 signature', { status: 422, body: { error: 'signature' } }, 'check'],
    ['409 stale', { status: 409, body: { error: 'stale' } }, 'used'],
    ['409 used', { status: 409, body: { error: 'used' } }, 'used'],
    ['404', { status: 404, body: { error: 'Not found' } }, 'unavailable'],
    ['422 guard', { status: 422, body: { error: 'guard' } }, 'refused'],
    ['500', { status: 500, body: null }, 'refused'],
    ['a rejection', 'reject', 'refused'],
  ];
  const CASES = REFUSALS.flatMap(([name, reply, why]) =>
    (['on', 'off'] as Mode[]).map((mode): [string, Mode, PostReply, keyof typeof W_LINES.WHY] => [name, mode, reply, why]),
  );
  it.each(CASES)('a refused switch keeps the check as it was and prepares again: %s, mode %s', async (_name, mode, reply, why) => {
    const f = await opened(mode, { uses: [reply] });
    expect(await tapNow()).toBe('refused');
    await until(() => f.beginCalls() === 2);
    expect(f.node.textContent).toContain(W_LINES.w24(mode, W_LINES.WHY[why]));
    expect(await deviceKeyGet()).toBeNull();
    expect(f.log.some((l) => l.startsWith('drop:'))).toBe(false);
    expect(count(f.log, 'refresh')).toBe(0);
    expect(count(f.log, 'card.take')).toBe(0);
    expect(count(f.log, 'card.hold')).toBe(0);
    expect(count(f.log, 'answeringChanged')).toBe(0);
    expect(f.beginCalls()).toBe(2);
  });

  it('his own cancel draws no line', async () => {
    const f = await opened('on', { cancelGet: true });
    await tapNow();
    await until(() => f.beginCalls() === 2);
    expect(f.node.textContent).not.toContain('is still');
    expect(f.node.textContent).not.toContain(W_LINES.WHY.refused);
    expect(f.log.some((l) => l.startsWith('sendHeld'))).toBe(false);
    expect(f.log).not.toContain('post:' + USE_PATH);
    expect(count(f.log, 'refresh')).toBe(0);
    expect(count(f.log, 'card.take')).toBe(0);
    expect(count(f.log, 'card.hold')).toBe(0);
    expect(f.beginCalls()).toBe(2);
  });

  it('a refused begin draws W24 with its why, and the button stays disabled', async () => {
    const f = await switchDeps({ begins: [{ status: 404, body: null }] });
    plugSwitch(f.deps as any);
    const node = renderSwitch(stateOf('on'), f.actions as any);
    await until(() => f.beginCalls() === 1);
    await advance(10);
    expect(node.textContent).toContain(W_LINES.w24('on', W_LINES.WHY.unavailable));
    expect(disabledOf(node, OFF_LABEL)).toBe(true);
    await advance(PENDING_MS);
    expect(f.beginCalls()).toBe(1);
    // Past the renewal age, a page shown again must still not renew a refusal.
    setVisibility('visible');
    await sleep(20);
    await flush();
    expect(f.beginCalls()).toBe(1);
  });
});

describe('the prepared switch in hand', () => {
  it('a prepared switch made for one mode is never used once the drawn mode has changed', async () => {
    const f = await opened('on');
    expect(f.posts[0]!.body.to).toBe('off');
    const node = renderSwitch(stateOf('off'), f.actions as any);
    expect(await until(() => f.beginCalls() === 2)).toBe(true);
    expect(f.posts[1]!.body).toEqual({ to: 'on' });
    await until(() => disabledOf(node, ON_LABEL) === false);
    await advance(600);
    expect(await tapNow()).toBe('done');
    expect(f.credentials.calls).toHaveLength(1);
    expect(given(f)).toEqual(await expectedChallenge(f, f.state, 'on', 2));
  });

  it('one window: a redraw from the old state between the 204 and the refresh leaves no usable switch for the new mode', async () => {
    // Proves view-switch.js:327 (the old mode's switch lands after the new mode is drawn); the case at :373 holds :245.
    const f = await opened('on', { begins: [undefined as any, HOLD_POST, HOLD_POST] });
    expect(await tapNow()).toBe('done');
    const calls = f.credentials.calls.length;
    renderSwitch(f.state, f.actions as any); // drawn from the old state: asks a switch off again
    expect(await until(() => f.beginCalls() === 2)).toBe(true);
    const begins = () => f.posts.filter((p) => p.path === BEGIN_PATH);
    expect(begins()[1]!.body.to).toBe('off');
    renderSwitch(stateOf('off'), f.actions as any); // the refreshed state
    f.release(created(2));
    await advance(600);
    expect(await until(() => f.beginCalls() >= 3)).toBe(true);
    await sleep(20);
    await flush();
    expect(f.beginCalls()).toBe(3);
    expect(begins()[2]!.body).toEqual({ to: 'on' });
    expect(await tapNow()).toBe('ignored');
    expect(f.credentials.calls).toHaveLength(calls);
    expect(f.beginCalls()).toBe(3);
  });

  const created = (n: number) => ({ status: 201, body: { switch: switchIdOf(n), from: FROM, rpId: HOST } });

  it('a begin for the old mode still in flight when the new state is drawn is dropped and asked again', async () => {
    const f = await switchDeps({ begins: [HOLD_POST, HOLD_POST] });
    plugSwitch(f.deps as any);
    renderSwitch(stateOf('on'), f.actions as any);
    expect(await until(() => f.beginCalls() === 1)).toBe(true);
    const node = renderSwitch(stateOf('off'), f.actions as any);
    f.release(created(1));
    expect(await until(() => f.beginCalls() === 2)).toBe(true);
    const begins = f.posts.filter((p) => p.path === BEGIN_PATH);
    expect(begins[0]!.body.to).toBe('off');
    expect(begins[1]!.body).toEqual({ to: 'on' });
    await advance(600);
    expect(disabledOf(node, ON_LABEL)).toBe(true);
    expect(await tapNow()).toBe('ignored');
    expect(f.credentials.calls).toEqual([]);
    f.release(created(2));
    await until(() => disabledOf(node, ON_LABEL) === false);
    expect(disabledOf(node, ON_LABEL)).toBe(false);
  });

  it('switchTap\'s own check: a switch for the mode drawn, kept because the page is hidden, makes no prompt', async () => {
    const f = await opened('on');
    setVisibility('hidden'); // a hidden page drops nothing and asks nothing
    renderSwitch(stateOf('off'), f.actions as any);
    await advance(600);
    expect(f.beginCalls()).toBe(1);
    expect(await tapNow()).toBe('ignored');
    expect(f.credentials.calls).toEqual([]);
  });

  it('with a stale switch held, the first draw of the other mode already has its button disabled', async () => {
    const f = await opened('on');
    const node = renderSwitch(stateOf('off'), f.actions as any);
    expect(disabledOf(node, ON_LABEL)).toBe(true);
  });

  it('repeated landings for the drawn mode ask once each, never loop, and a refresh that draws the true mode enables the button', async () => {
    const f = await switchDeps({ begins: [HOLD_POST, HOLD_POST, HOLD_POST, HOLD_POST] });
    plugSwitch(f.deps as any);
    let node: Node = renderSwitch(stateOf('on'), f.actions as any);
    expect(await until(() => f.beginCalls() === 1)).toBe(true);
    // Each time the drawn mode is changed while an ask is in flight, the landing matches the drawn mode and is asked again once.
    const modes: Mode[] = ['off', 'on', 'off'];
    for (let i = 0; i < modes.length; i++) {
      node = renderSwitch(stateOf(modes[i]!), f.actions as any);
      f.release(created(i + 1));
      expect(await until(() => f.beginCalls() === i + 2)).toBe(true);
      await sleep(5);
      await flush();
      expect(f.beginCalls()).toBe(i + 2);
      expect(disabledOf(node, labelOf(modes[i]!))).toBe(true);
    }
    // The drawn state now stays as it is: the last ask (for the opposite of 'off') lands usable, and nothing more is asked in an hour.
    f.release(created(4));
    await until(() => disabledOf(node, ON_LABEL) === false);
    expect(disabledOf(node, ON_LABEL)).toBe(false);
    node = renderSwitch(stateOf('off'), f.actions as any); // the refresh that draws the true mode
    expect(disabledOf(node, ON_LABEL)).toBe(false);
    const asked = f.beginCalls();
    expect(asked).toBe(4);
    await advance(3_600_000);
    await sleep(20);
    expect(f.beginCalls() - asked).toBeLessThanOrEqual(8);
  });

  it('a tap finds a switch for the mode drawn already and makes no prompt', async () => {
    const f = await opened('on', { begins: [undefined as any, HOLD_POST] });
    renderSwitch(stateOf('off'), f.actions as any);
    await advance(600);
    expect(f.beginCalls()).toBe(2);
    expect(f.credentials.calls).toEqual([]);
    expect(await tapNow()).toBe('ignored');
    expect(f.credentials.calls).toEqual([]);
  });

  it('an aged prepared switch is never used', async () => {
    const f = await opened('on', { begins: [undefined as any, HOLD_POST] });
    await advance(RENEW_MS - 600);
    await until(() => f.beginCalls() === 2);
    expect(f.beginCalls()).toBe(2);
    await advance(USABLE_MS - RENEW_MS - 1);
    expect(disabledOf(f.node, OFF_LABEL)).toBe(false);
    await advance(1);
    expect(disabledOf(f.node, OFF_LABEL)).toBe(true);
    expect(await tapNow()).toBe('ignored');
    expect(f.credentials.calls).toEqual([]);
  });

  it('a screen left open makes at most 8 switch/begin calls an hour', async () => {
    const f = await opened('on');
    expect(f.beginCalls()).toBe(1);
    for (let k = 1; k <= 7; k++) {
      await advance(k === 1 ? RENEW_MS - 600 : RENEW_MS);
      expect(await until(() => f.beginCalls() === k + 1)).toBe(true);
      // The page sets the renewal and the expiry only when the real hash is back: without this wait the made-up clock can jump past both.
      await until(() => vi.getTimerCount() === 2);
    }
    await advance(3_600_000 - 7 * RENEW_MS);
    await sleep(20);
    await flush();
    expect(f.beginCalls()).toBe(8);
  });

  it('a hidden page makes no switch/begin call', async () => {
    setVisibility('hidden');
    const f = await switchDeps();
    plugSwitch(f.deps as any);
    renderSwitch(stateOf('on'), f.actions as any);
    await advance(3_600_000);
    await sleep(20);
    expect(f.beginCalls()).toBe(0);
  });
});

describe('makeActions', () => {
  it('makeActions gives refresh, which runs after once, at once, and never rejects', async () => {
    const after = vi.fn(async () => {});
    const fetcher = vi.fn();
    const actions = makeActions(fetcher as any, after);
    const settled = actions.refresh();
    expect(after).toHaveBeenCalledTimes(1);
    await settled;
    expect(after).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
    expect(Object.keys(actions).sort()).toEqual(['hold', 'lift', 'refresh', 'send']);

    let finish: () => void = () => {};
    const slow = makeActions(fetcher as any, () => new Promise<void>((resolve) => (finish = resolve)));
    let done = false;
    const waiting = slow.refresh().then(() => {
      done = true;
    });
    await flush();
    expect(done).toBe(false);
    finish();
    await waiting;
    expect(done).toBe(true);

    const failing = makeActions(fetcher as any, async () => {
      throw new Error('down');
    });
    await expect(failing.refresh()).resolves.toBeUndefined();
    const throwing = makeActions(fetcher as any, (() => {
      throw new Error('broke');
    }) as any);
    await expect(throwing.refresh()).resolves.toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
