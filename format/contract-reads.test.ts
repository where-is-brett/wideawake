import { base64urlEncode, certTimesOk, sessionDaysOk, verifyPasskeyOver } from './contract.js';
import { webcryptoSha256, webcryptoVerifyDer } from '../site/src/passkey.ts';
import { madeUpKey, rawToDer, signRaw } from './test-p256.ts';
import type { MadeUpKey } from './test-p256.ts';

const HOST = 'dash.example.test';
const ORIGIN = 'https://dash.example.test';
const web = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer };

const utf8 = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));
const unhex = (h: string) => Uint8Array.from((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const b64 = (b: ArrayBuffer | Uint8Array) => base64urlEncode(new Uint8Array(b));

const CH = Uint8Array.from({ length: 32 }, (_, i) => i);
const CH_TEXT = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const HAND_AUTH = unhex('d9985d17bf1c33ecda71420a89a3658745f80c30593ef3b04ca16eed102f85d0' + '05' + '00000000');
const HAND_JSON = `{"type":"webauthn.get","challenge":"${CH_TEXT}","origin":"${ORIGIN}","crossOrigin":false}`;

async function signedBy(key: MadeUpKey) {
  const bytes = utf8(HAND_JSON);
  const raw = await signRaw(key, cat(HAND_AUTH, await webcryptoSha256(bytes)));
  return { authenticatorData: b64(HAND_AUTH), clientDataJSON: b64(bytes), signature: b64(rawToDer(raw)) };
}

/**
 * An object with a getter for each named field, all on the one object (never copied, so no
 * getter is called early). Each field answers from its values, one per read, the last repeating.
 */
function counting<T extends object>(base: T, fields: Record<string, unknown[]>): { obj: T; reads: (f: string) => number } {
  const n: Record<string, number> = {};
  const obj = { ...base } as Record<string, unknown>;
  for (const [field, values] of Object.entries(fields)) {
    n[field] = 0;
    delete obj[field];
    Object.defineProperty(obj, field, {
      enumerable: true,
      get() {
        const v = values[Math.min(n[field], values.length - 1)];
        n[field] += 1;
        return v;
      },
    });
  }
  return { obj: obj as T, reads: (f) => n[f] };
}

describe('verifyPasskeyOver reads want.spki once', () => {
  test('a good assertion verifies, and the key is read once', async () => {
    const key = await madeUpKey();
    const { obj, reads } = counting({ hostname: HOST, challenge: CH }, { spki: [key.spki] });
    expect(await verifyPasskeyOver(await signedBy(key), obj as never, web)).toEqual({ ok: true });
    expect(reads('spki')).toBe(1);
  });

  test('a key that changes on the second read does not pass a check made on the first (R4-4)', async () => {
    const a = await madeUpKey();
    const t = await madeUpKey();
    const { obj, reads } = counting({ hostname: HOST, challenge: CH }, { spki: [t.spki, a.spki] });
    expect(await verifyPasskeyOver(await signedBy(a), obj as never, web)).toEqual({ ok: false, reason: 'signature' });
    expect(reads('spki')).toBe(1);
  });

  test('a key whose own length answers 91 for 92 bytes is refused, as the key is copied once', async () => {
    const key = await madeUpKey();
    const long = new Uint8Array(key.spki.length + 1);
    long.set(key.spki, 0);
    Object.defineProperty(long, 'length', { value: key.spki.length });
    expect(long.length).toBe(key.spki.length);
    expect(await verifyPasskeyOver(await signedBy(key), { hostname: HOST, challenge: CH, spki: long } as never, web)).toEqual({ ok: false, reason: 'key' });
  });
});

test('verifyPasskeyOver reads want.challenge once (GUARD_REREAD)', async () => {
  const key = await madeUpKey();
  const { obj, reads } = counting({ hostname: HOST, spki: key.spki }, { challenge: [Array.from(CH), CH] });
  expect(await verifyPasskeyOver(await signedBy(key), obj as never, web)).toEqual({ ok: false, reason: 'challenge' });
  expect(reads('challenge')).toBe(1);
});

describe('sessionDaysOk reads each field once', () => {
  const on = { mode: 'on', from: '2026-12-02T13:30:00Z', until: '2026-12-02T19:30:00Z' };
  test('an on certificate on its day is true, each field read once', () => {
    const { obj, reads } = counting({}, { mode: [on.mode], from: [on.from], until: [on.until] });
    expect(sessionDaysOk(obj as never, '2026-12-03', 'Pacific/Auckland')).toBe(true);
    expect([reads('mode'), reads('from'), reads('until')]).toEqual([1, 1, 1]);
  });

  test('an until that widens on the second read does not let a later day through', () => {
    const { obj, reads } = counting({ mode: on.mode, from: on.from }, { until: [on.until, '2026-12-09T19:30:00Z'] });
    expect(sessionDaysOk(obj as never, '2026-12-05', 'Pacific/Auckland')).toBe(false);
    expect(reads('until')).toBe(1);
  });

  test('a from that moves on the second read does not let an earlier day through', () => {
    const { obj, reads } = counting({ mode: on.mode, until: on.until }, { from: [on.from, '2026-11-01T13:30:00Z'] });
    expect(sessionDaysOk(obj as never, '2026-11-20', 'Pacific/Auckland')).toBe(false);
    expect(reads('from')).toBe(1);
  });

  test('a mode that flips to off on the second read does not drop the end bound', () => {
    const { obj, reads } = counting({ from: on.from, until: on.until }, { mode: ['on', 'off'] });
    expect(sessionDaysOk(obj as never, '2026-12-20', 'Pacific/Auckland')).toBe(false);
    expect(reads('mode')).toBe(1);
  });
});

describe('certTimesOk reads each field once', () => {
  const base = { mode: 'on', from: '2026-12-02T13:30:00Z', until: '2026-12-02T19:30:00Z' };
  test('a mode that changes on the second read is refused', () => {
    const { obj, reads } = counting({ from: base.from, until: base.until }, { mode: ['x', 'on'] });
    expect(certTimesOk(obj as never)).toBe(false);
    expect(reads('mode')).toBe(1);
  });
  test('an on certificate: each field read once', () => {
    const { obj, reads } = counting({}, { mode: ['on'], from: [base.from], until: [base.until] });
    expect(certTimesOk(obj as never)).toBe(true);
    expect([reads('mode'), reads('from'), reads('until')]).toEqual([1, 1, 1]);
  });
  test('an off certificate: each field read once', () => {
    const { obj, reads } = counting({}, { mode: ['off'], from: [base.from], until: ['-'] });
    expect(certTimesOk(obj as never)).toBe(true);
    expect([reads('mode'), reads('from'), reads('until')]).toEqual([1, 1, 1]);
  });
});

describe('a function is not a certificate', () => {
  test('a function carrying good fields is refused by both', () => {
    const f = Object.assign(() => 0, { mode: 'on', from: '2026-12-02T13:30:00Z', until: '2026-12-02T19:30:00Z' });
    expect(certTimesOk(f as never)).toBe(false);
    expect(sessionDaysOk(f as never, '2026-12-03', 'Pacific/Auckland')).toBe(false);
  });
});
