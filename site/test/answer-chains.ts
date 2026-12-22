// Test helper only: made-up passkeys, session keys and device keys, made in each run, and the rows signed under them.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  answerHash,
  answerMessage,
  base64urlDecode,
  base64urlEncode,
  certJson,
  challengeOfJson,
  fingerprint,
  switchJson,
} from '../../format/contract.js';
import { madeUpKey, signRaw } from '../../format/test-p256.ts';
import type { MadeUpKey } from '../../format/test-p256.ts';
import { webcryptoSha256 } from '../src/passkey.ts';
import type { AnswerRow, SessionRow, SwitchRow, Trust } from '../src/answers-store.ts';
import { fakeCredentials } from './fake-authenticator.ts';

export const HOST = 'dash.example.test';
export const P = 'example-project';
export const FROM = '2026-12-03T10:00:00Z';
export const UNTIL = '2026-12-03T22:00:00Z';
export const DAY = '2026-12-03';
export const BUILT = '0123456789abcdef0123456789abcdef01234567';
export const REV = 'ab'.repeat(32);
export const AT = '2026-12-03T10:01:00.000Z';

export const N_P256 = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

/** A 26-character id from a number: digits only, so it always matches the id shape. */
export const idOf = (n: number): string => String(n).padStart(26, '0');

/** The base64url of r then (n - s) for a raw 64-byte signature: the same signature with its S mirrored. */
export function mirror(sig: string): string {
  const raw = base64urlDecode(sig);
  if (raw === null || raw.length !== 64) throw new Error('a raw 64-byte signature');
  let s = 0n;
  for (const b of raw.subarray(32)) s = (s << 8n) | BigInt(b);
  let m = N_P256 - s;
  const out = new Uint8Array(64);
  out.set(raw.subarray(0, 32), 0);
  for (let i = 63; i >= 32; i--) {
    out[i] = Number(m & 0xffn);
    m >>= 8n;
  }
  return base64urlEncode(out);
}

/** The same text with one byte of its decoded form changed. */
export function flipByte(text: string, at = 10): string {
  const b = base64urlDecode(text);
  if (b === null) throw new Error('base64url text');
  const c = new Uint8Array(b);
  c[at] ^= 0x01;
  return base64urlEncode(c);
}

/** The time text one second later. */
export function plusSecond(t: string): string {
  return new Date(Date.parse(t) + 1000).toISOString().replace('.000Z', 'Z');
}

const utf8 = (s: string) => new TextEncoder().encode(s);
const b64 = (buf: ArrayBuffer) => base64urlEncode(new Uint8Array(buf));
const rawKeyText = (k: MadeUpKey) => base64urlEncode(k.raw65);

export interface Chains {
  key: MadeUpKey;
  trust: Trust;
  answerKeyText(): string;
  onSession(id: string, pre?: Partial<SessionRow>, post?: Partial<SessionRow>): Promise<{ row: SessionRow; sessionKey: MadeUpKey }>;
  offSwitch(id: string, device: MadeUpKey, pre?: Partial<SwitchRow>, post?: Partial<SwitchRow>): Promise<SwitchRow>;
  onSwitch(id: string, pre?: Partial<SwitchRow>, post?: Partial<SwitchRow>): Promise<SwitchRow>;
  offSession(id: string, sw: SwitchRow, device: MadeUpKey, pre?: Partial<SessionRow>, post?: Partial<SessionRow>): Promise<{ row: SessionRow; sessionKey: MadeUpKey }>;
  answer(id: string, session: SessionRow, sessionKey: MadeUpKey, pre?: Partial<AnswerRow>, post?: Partial<AnswerRow>): Promise<AnswerRow>;
}

/**
 * A made-up passkey and the makers of rows signed under it. A maker's `pre` is what the row is signed over;
 * its `post` is laid over the row after signing, so it is a value changed in the store.
 */
export async function makeChains(): Promise<Chains> {
  const key = await madeUpKey();
  const fp = await fingerprint(key.spki, webcryptoSha256);
  const trust: Trust = { spki: key.spki, fingerprint: fp, hostname: HOST, project: P };
  const creds = fakeCredentials({ hostname: HOST, origin: 'https://' + HOST, key });

  async function assertion(text: string) {
    const challenge = await challengeOfJson(text, webcryptoSha256);
    const r = await creds.get({ publicKey: { challenge } });
    return { authenticatorData: b64(r.response.authenticatorData), clientDataJSON: b64(r.response.clientDataJSON), signature: b64(r.response.signature) };
  }

  async function switchRow(id: string, to: 'on' | 'off', deviceKey: string | null, pre: Partial<SwitchRow>, post: Partial<SwitchRow>): Promise<SwitchRow> {
    const base = { id, project: P, to, deviceKey, from: FROM, ...pre };
    const text = base.to === 'off'
      ? switchJson({ switch: base.id, project: base.project, to: 'off', deviceKey: base.deviceKey ?? undefined, from: base.from })
      : switchJson({ switch: base.id, project: base.project, to: 'on', from: base.from });
    const a = await assertion(text);
    return { ...base, usedAt: AT, ...a, ...post };
  }

  async function sessionKeyed() {
    const sessionKey = await madeUpKey();
    return { sessionKey, publicKey: rawKeyText(sessionKey) };
  }

  return {
    key,
    trust,
    answerKeyText: () => JSON.stringify([{ fingerprint: fp, spki: base64urlEncode(key.spki), from: '2026-12-01', until: null }]),
    async onSession(id, pre = {}, post = {}) {
      const { sessionKey, publicKey } = await sessionKeyed();
      const base = { id, project: P, mode: 'on' as const, publicKey, from: FROM, until: UNTIL, ...pre };
      const a = await assertion(certJson({ session: base.id, project: base.project, mode: 'on', publicKey: base.publicKey as string, from: base.from, until: base.until }));
      const row: SessionRow = {
        ...base,
        key: fp,
        ...a,
        deviceKey: null,
        deviceSignature: null,
        switch: null,
        begunAt: AT,
        startedAt: AT,
        endedAt: null,
        ...post,
      };
      return { row, sessionKey };
    },
    offSwitch: (id, device, pre = {}, post = {}) => switchRow(id, 'off', rawKeyText(device), pre, post),
    onSwitch: (id, pre = {}, post = {}) => switchRow(id, 'on', null, pre, post),
    async offSession(id, sw, device, pre = {}, post = {}) {
      const { sessionKey, publicKey } = await sessionKeyed();
      const base = { id, project: P, mode: 'off' as const, publicKey, from: FROM, until: '-', ...pre };
      const text = certJson({ session: base.id, project: base.project, mode: 'off', publicKey: base.publicKey as string, from: base.from, until: '-' });
      const deviceSignature = base64urlEncode(await signRaw(device, utf8(text)));
      const row: SessionRow = {
        ...base,
        key: fp,
        authenticatorData: null,
        clientDataJSON: null,
        signature: null,
        deviceKey: sw.deviceKey,
        deviceSignature,
        switch: sw.id,
        begunAt: AT,
        startedAt: AT,
        endedAt: null,
        ...post,
      };
      return { row, sessionKey };
    },
    async answer(id, session, sessionKey, pre = {}, post = {}) {
      const base = {
        id,
        project: P,
        item: 'q-1',
        kind: session.mode === 'on' ? ('tap' as const) : ('tap-off' as const),
        choice: 'proposed' as const,
        text: 'yes',
        rev: REV,
        builtFrom: BUILT,
        day: DAY,
        ...pre,
      };
      const hash = await answerHash(base, webcryptoSha256);
      const signature = base64urlEncode(await signRaw(sessionKey, utf8(answerMessage(session.id, hash))));
      return { ...base, session: session.id, signature, at: AT, ...post };
    },
  };
}

const COLUMNS: Record<string, string> = {
  publicKey: 'public_key',
  from: 'from_at',
  until: 'until_at',
  authenticatorData: 'authenticator_data',
  clientDataJSON: 'client_data_json',
  deviceKey: 'device_key',
  deviceSignature: 'device_signature',
  begunAt: 'begun_at',
  startedAt: 'started_at',
  endedAt: 'ended_at',
  to: 'to_mode',
  usedAt: 'used_at',
  issuedAt: 'issued_at',
  builtFrom: 'built_from',
  commit: 'landed_commit',
};

/** Inserts a row by its column names (the row's field names mapped to the table's). */
export function put(raw: DatabaseSync, table: 'sessions' | 'switches' | 'answers' | 'issued' | 'answer_receipts', row: object): void {
  const entries = Object.entries(row as Record<string, unknown>);
  const names = entries.map(([k]) => `"${COLUMNS[k] ?? k}"`).join(', ');
  const marks = entries.map(() => '?').join(', ');
  raw.prepare(`INSERT INTO ${table} (${names}) VALUES (${marks})`).run(...(entries.map(([, v]) => v) as SQLInputValue[]));
}
