// Test helper only: the Worker world of the switch routes, built on 8a's session world with the off check on,
// and the settings states of "Which switch wins" laid over its environment.
import { madeUpKey } from '../../format/test-p256.ts';
import { base64urlEncode, challengeOfJson } from '../../format/contract.js';
import { webcryptoSha256 } from '../src/passkey.ts';
import { HOST } from './answer-chains.ts';
import type { Chains } from './answer-chains.ts';
import { deviceKeyDelete, deviceKeyGet, deviceKeyMake, useIdbFactory } from '../public/app/device-key.js';
import { fakeCredentials } from './fake-authenticator.ts';
import type { FakeOptions } from './fake-authenticator.ts';
import { fakeIdb } from './fake-idb.ts';
import { WHO, sessionWorld } from './session-world.ts';
import type { SessionWorld, Who, WorldOptions } from './session-world.ts';

export { WHO };
export type { Who };

export const BEGIN_PATH = '/api/answering/switch/begin';
export const USE_PATH = '/api/answering/switch';

export interface SwitchRow {
  id: string;
  project: string;
  to_mode: string;
  device_key: string | null;
  from_at: string;
  used_at: string | null;
  authenticator_data: string | null;
  client_data_json: string | null;
  signature: string | null;
}

/** A setting given as `undefined` is left out of the environment. */
export type EnvOverlay = Record<string, unknown>;

export interface EnvState {
  name: string;
  overlay: EnvOverlay;
  /** True when both `ANSWERS` and `CHECK_OFF` are live, so a switch route answers. */
  live: boolean;
}

/** Each state of "Which switch wins" and of the slot test's list, as a change to the world's environment. */
export const ENV_STATES: EnvState[] = [
  { name: 'ANSWERS and CHECK_OFF both off', overlay: { ANSWERS: undefined, CHECK_OFF: undefined }, live: false },
  { name: 'ANSWERS on with CHECK_OFF missing', overlay: { CHECK_OFF: undefined }, live: false },
  { name: 'REGISTRATION on', overlay: { ANSWERS: undefined, CHECK_OFF: undefined, REGISTRATION: 'on' }, live: false },
  { name: 'ANSWERS and REGISTRATION both on', overlay: { REGISTRATION: 'on', CHECK_OFF: 'on' }, live: false },
  { name: 'ANSWERS on with CHECK_OFF on', overlay: { CHECK_OFF: 'on' }, live: true },
  { name: 'CHECK_OFF on with ANSWERS off', overlay: { ANSWERS: undefined, CHECK_OFF: 'on' }, live: false },
  { name: 'ANSWER_KEY misshapen', overlay: { CHECK_OFF: 'on', ANSWER_KEY: '[]' }, live: false },
  { name: 'MAC_ROUTES off', overlay: { CHECK_OFF: 'on', MAC_ROUTES: 'off' }, live: true },
  { name: 'MAC_ROUTES on', overlay: { CHECK_OFF: 'on', MAC_ROUTES: 'on' }, live: true },
];

export interface Assertion {
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
}

const b64 = (buf: ArrayBuffer): string => base64urlEncode(new Uint8Array(buf));

/**
 * The assertion the made-up passkey of `chains` gives over a text, as the page would post it.
 * `over` changes what the fake authenticator makes (a wrong origin, another key, a challenge of its own).
 */
export async function assertionOver(chains: Chains, text: string, over: Partial<FakeOptions> = {}): Promise<Assertion> {
  const creds = fakeCredentials({ hostname: HOST, origin: 'https://' + HOST, key: chains.key, ...over });
  const challenge = await challengeOfJson(text, webcryptoSha256);
  const r = await creds.get({ publicKey: { challenge } });
  return { authenticatorData: b64(r.response.authenticatorData), clientDataJSON: b64(r.response.clientDataJSON), signature: b64(r.response.signature) };
}

export interface SwitchWorld extends SessionWorld {
  /** The assertion the world's passkey gives over a text. */
  assertionOver(text: string, over?: Partial<FakeOptions>): Promise<Assertion>;
  /** The world's environment with the overlay laid over it. */
  envWith(overlay: EnvOverlay): Record<string, unknown>;
  /** Every row of `switches`, by id. */
  switches(): SwitchRow[];
  /** A made-up device key's raw half, base64url, 87 characters. */
  deviceKeyText(): Promise<string>;
}

// ---- the page's own lines (with the one verb "switch"), held here, not read from the page ----

const OFF_WARNING_START =
  'While it is off, the dashboard answers without asking for a Face ID check (your phone\'s unlock check: face, finger or passcode) in this window, and in any other window where you switch it off too. So anyone holding this phone unlocked can answer as you. Signing in elsewhere is not enough to answer. A new version of the dashboard deployed at your ask, anyone holding your Cloudflare account, or a session on the Mac that can change the dashboard itself, as the Cloudflare connector you left connected may allow, can answer from this window without asking you, until you retire your key. ';
const OFF_WARNING_END = ' Switching it off ends any answering open now. Switching it back on asks for a Face ID check.';

export const W_LINES = {
  SWITCH_OFF_TITLE: 'Switch off the Face ID check?',
  SWITCH_OFF_WARNING: {
    notCounting: OFF_WARNING_START + 'Answers given while it is off do not count until you decide, and are marked "Face ID check off".' + OFF_WARNING_END,
    counting: OFF_WARNING_START + 'Answers given while it is off count as yours, and are marked "Face ID check off" in the record.' + OFF_WARNING_END,
  },
  SESSION_TITLE: 'The Face ID check is off.',
  SESSION_WARNING: {
    notCounting: 'Answers in this window ask for no Face ID check, are marked "Face ID check off", and do not count until you decide. A new version deployed at your ask can answer here too.',
    counting: 'Answers in this window ask for no Face ID check, and are marked "Face ID check off" in the record. A new version deployed at your ask can answer here too.',
  },
  W21_ON: { text: 'Face ID check: on', button: 'Switch off' },
  W21_OFF: { text: 'Face ID check: off', button: 'Switch on' },
  W22_BUTTON: 'Switch the Face ID check off',
  W22_KEEP: 'Keep it on',
  W25: 'The Face ID check is off, but this window holds no key for answering with it off: it was switched off in another window, or this window\'s stored data was cleared. To answer here, switch the Face ID check off here too, which asks for a Face ID check, or switch it on.',
  W28: 'The Face ID check is off. Answering in this window asks for no Face ID check until you switch it back on.',
  W29: 'The Face ID check is on. Each session asks for a Face ID check again. If another window still shows "The Face ID check is off", switch it on there too.',
  WHY: {
    check: 'the Face ID check did not pass',
    used: 'that request was used or too old: try again',
    unavailable: 'answering is not available on the dashboard yet',
    refused: 'the site refused it: try again later',
  },
  w24: (mode: 'on' | 'off', why: string): string => `The Face ID check is still ${mode}. ${why}`,
};

/** A reply of the fake `post`: given as is, `'reject'` to reject, a function of the body, or `HOLD_POST` to leave it pending. */
export const HOLD_POST = Symbol('hold post');
export type PostReply = { status: number; body: unknown } | 'reject' | typeof HOLD_POST | ((body: any) => { status: number; body: unknown });

export interface SwitchDepsOptions {
  /** Replies to `switch/begin`, in order; later calls get the default 201. */
  begins?: PostReply[];
  /** Replies to `switch`, in order; later calls get the default 204. */
  uses?: PostReply[];
  /** The next `get` of the credentials rejects, as his cancel does. */
  cancelGet?: boolean;
}

const ID_DIGITS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** A switch id that fits `ANSWER_ID_RE`, numbered. */
export const switchIdOf = (n: number): string => '0'.repeat(24) + ID_DIGITS[Math.floor(n / 32) % 32] + ID_DIGITS[n % 32];

const wholeSecondsOf = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * The made-up calls of the switch screen, with one log of what happened in order: `post:<path>`, `sendHeld:<reason>`,
 * `drop:<reason>`, `card.take`, `card.hold`, `answeringChanged` and `refresh`. The device key is the real one,
 * over a fake IndexedDB that this call installs; the caller undoes it with `useIdbFactory(null)`.
 */
export async function switchDeps(o: SwitchDepsOptions = {}) {
  const idb = fakeIdb();
  useIdbFactory(idb.factory);
  const log: string[] = [];
  const posts: { path: string; body: any }[] = [];
  const holds: ((r: { status: number; body: unknown }) => void)[] = [];
  const queues: Record<string, PostReply[]> = { [BEGIN_PATH]: [...(o.begins ?? [])], [USE_PATH]: [...(o.uses ?? [])] };
  let begun = 0;

  const post = (path: string, body: any): Promise<{ status: number; body: unknown }> => {
    log.push('post:' + path);
    posts.push({ path, body });
    const entry = queues[path]?.shift();
    if (entry === HOLD_POST) return new Promise((resolve) => holds.push(resolve));
    if (entry === 'reject') return Promise.reject(new Error('down'));
    if (typeof entry === 'function') return Promise.resolve(entry(body));
    if (entry !== undefined) return Promise.resolve(entry);
    if (path === USE_PATH) return Promise.resolve({ status: 204, body: null });
    begun += 1;
    return Promise.resolve({ status: 201, body: { switch: switchIdOf(begun), from: wholeSecondsOf(Date.now()), rpId: HOST } });
  };

  const key = await madeUpKey();
  const base = fakeCredentials({ hostname: HOST, origin: 'https://' + HOST, key });
  const gets: any[] = [];
  let cancelNext = o.cancelGet === true;
  const credentials = {
    calls: base.calls,
    gets,
    get(opts: any) {
      gets.push(opts);
      const made = base.get(opts);
      if (cancelNext) {
        cancelNext = false;
        void made.catch(() => {});
        return Promise.reject(new DOMException('The operation was cancelled', 'NotAllowedError'));
      }
      return made;
    },
  };

  const madeKeys: string[] = [];
  const deviceKeys = {
    async make() {
      const made = await deviceKeyMake();
      if (made !== null) madeKeys.push(made.publicKey);
      return made;
    },
    get: deviceKeyGet,
    remove: deviceKeyDelete,
  };

  const visitKey = {
    prepare: async () => ({ error: 'site' }),
    start: async () => ({ error: 'site' }),
    sign: async () => '',
    current: () => null,
    drop: (reason: string) => {
      log.push('drop:' + reason);
    },
  };
  const card = {
    take: () => {
      log.push('card.take');
      return null;
    },
    hold: () => {
      log.push('card.hold');
    },
  };
  const deps = {
    post,
    sha256: async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)),
    credentials,
    visitKey,
    sendHeld: async (reason: string) => {
      log.push('sendHeld:' + reason);
      return [];
    },
    answeringChanged: () => {
      log.push('answeringChanged');
    },
    card,
    deviceKeys,
  };
  const actions = {
    hold: async () => ({ ok: true }),
    lift: async () => ({ ok: true }),
    send: async () => ({ ok: true }),
    refresh: async () => {
      log.push('refresh');
    },
  };
  return {
    deps,
    actions,
    log,
    posts,
    credentials,
    madeKeys,
    idb,
    /** Settles every `HOLD_POST` reply now pending. */
    release: (r: { status: number; body: unknown }) => {
      for (const h of holds.splice(0)) h(r);
    },
    beginCalls: () => posts.filter((p) => p.path === BEGIN_PATH).length,
  };
}

/** A world with `CHECK_OFF` on; `o.env` is laid over it. */
export async function switchWorld(o: WorldOptions = {}): Promise<SwitchWorld> {
  const w = await sessionWorld({ ...o, env: { CHECK_OFF: 'on', ...o.env } });
  const envWith = (overlay: EnvOverlay): Record<string, unknown> => {
    const merged: Record<string, unknown> = { ...w.env, ...overlay };
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    return merged;
  };
  const switches = (): SwitchRow[] => w.raw.prepare('SELECT * FROM switches ORDER BY id').all() as unknown as SwitchRow[];
  const deviceKeyText = async (): Promise<string> => base64urlEncode((await madeUpKey()).raw65);
  return { ...w, assertionOver: (text, over) => assertionOver(w.chains, text, over), envWith, switches, deviceKeyText };
}
