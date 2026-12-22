import { createHash } from 'node:crypto';
import { PUBLIC_KEY_RE, answerHash, answerMessage, ASSERTION_FAILS, base64urlEncode, certJson, challengeOfJson, switchJson, verifyPasskeyOver, verifyRawSignature } from './contract.js';
import type { VerifyDer } from './contract.js';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../site/src/passkey.ts';
import { fakeCredentials } from '../site/test/fake-authenticator.ts';
import { madeUpKey, nodeVerifyDerForTest, nodeVerifyRawForTest, rawToDer, signRaw } from './test-p256.ts';
import type { MadeUpKey, SignForm } from './test-p256.ts';

const HOST = 'dash.example.test';
const ORIGIN = 'https://dash.example.test';
const FORMS: SignForm[] = ['r-short', 's-short', 'r-padded', 's-padded'];
const nodeSha = async (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());
const BACKENDS = [
  { name: 'WebCrypto', sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw },
  { name: 'Node', sha256: nodeSha, verifyDer: nodeVerifyDerForTest, verifyRaw: nodeVerifyRawForTest },
] as const;
const web = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer };

const utf8 = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));
const unhex = (h: string) => Uint8Array.from((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));
const b64 = (b: ArrayBuffer | Uint8Array) => base64urlEncode(new Uint8Array(b));

const CH = Uint8Array.from({ length: 32 }, (_, i) => i);
const CH_TEXT = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
const HAND_AUTH = unhex('d9985d17bf1c33ecda71420a89a3658745f80c30593ef3b04ca16eed102f85d0' + '05' + '00000000');
const HAND_JSON = `{"type":"webauthn.get","challenge":"${CH_TEXT}","origin":"${ORIGIN}","crossOrigin":false}`;

type Assertion = { authenticatorData: string; clientDataJSON: string; signature: string };
type Want = { hostname: string; challenge: Uint8Array; spki: Uint8Array };

/** An assertion built by hand, signed over exactly what it delivers. */
async function signedBy(key: MadeUpKey, authData: Uint8Array, json: string | Uint8Array): Promise<Assertion> {
  const bytes = typeof json === 'string' ? utf8(json) : json;
  const raw = await signRaw(key, cat(authData, await webcryptoSha256(bytes)));
  return { authenticatorData: b64(authData), clientDataJSON: b64(bytes), signature: b64(rawToDer(raw)) };
}
const wantOf = (key: MadeUpKey, over: Partial<Want> = {}): Want => ({ hostname: HOST, challenge: CH, spki: key.spki, ...over });
const jsonOf = (over: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries({ type: 'webauthn.get', challenge: CH_TEXT, origin: ORIGIN, crossOrigin: false, ...over }).filter(([, v]) => v !== undefined)));
const withFlags = (flags: number) => cat(HAND_AUTH.subarray(0, 32), [flags], HAND_AUTH.subarray(33));

/** Real bytes from the fake authenticator. */
async function fromFake(key: MadeUpKey, challenge: Uint8Array = CH, extra: Record<string, unknown> = {}): Promise<Assertion> {
  const cred = await fakeCredentials({ hostname: HOST, origin: ORIGIN, key, ...extra }).get({ publicKey: { challenge, rpId: HOST } });
  return { authenticatorData: b64(cred.response.authenticatorData), clientDataJSON: b64(cred.response.clientDataJSON), signature: b64(cred.response.signature) };
}

describe('a good assertion verifies', () => {
  for (const be of BACKENDS) {
    for (const form of [undefined, ...FORMS]) {
      test(`${be.name}, DER form ${form ?? 'minimal'}`, async () => {
        const key = await madeUpKey();
        const a = await fromFake(key, CH, form === undefined ? {} : { signatureForm: form });
        expect(await verifyPasskeyOver(a, wantOf(key), be)).toEqual({ ok: true });
      });
    }
  }
});

describe('a hand-built assertion', () => {
  for (const be of BACKENDS) {
    test(`verifies under ${be.name}`, async () => {
      const key = await madeUpKey();
      expect(await verifyPasskeyOver(await signedBy(key, HAND_AUTH, HAND_JSON), wantOf(key), be)).toEqual({ ok: true });
    });
  }

  test('the challenge text is the base64url of bytes 0 to 31', () => {
    expect(base64urlEncode(CH)).toBe(CH_TEXT);
  });

  test('the flags 01 give unlock-check and 04 give user-present', async () => {
    const key = await madeUpKey();
    expect(await verifyPasskeyOver(await signedBy(key, withFlags(0x01), HAND_JSON), wantOf(key), web)).toEqual({ ok: false, reason: 'unlock-check' });
    expect(await verifyPasskeyOver(await signedBy(key, withFlags(0x04), HAND_JSON), wantOf(key), web)).toEqual({ ok: false, reason: 'user-present' });
    expect(await verifyPasskeyOver(await signedBy(key, withFlags(0x00), HAND_JSON), wantOf(key), web)).toEqual({ ok: false, reason: 'user-present' });
    expect(await verifyPasskeyOver(await signedBy(key, withFlags(0x45), HAND_JSON), wantOf(key), web)).toEqual({ ok: true });
  });

  test('the hash is over the delivered bytes, not a re-serialised JSON', async () => {
    const key = await madeUpKey();
    const spaced = `{ "crossOrigin" : false,\n "origin":"${ORIGIN}", "challenge":"${CH_TEXT}", "type":"webauthn.get" }`;
    expect(await verifyPasskeyOver(await signedBy(key, HAND_AUTH, spaced), wantOf(key), web)).toEqual({ ok: true });
    // A signature over the compact re-serialisation does not cover the spaced bytes.
    const compact = await signedBy(key, HAND_AUTH, JSON.stringify(JSON.parse(spaced)));
    expect(await verifyPasskeyOver({ ...compact, clientDataJSON: b64(utf8(spaced)) }, wantOf(key), web)).toEqual({ ok: false, reason: 'signature' });
  });

  test('the signature covers the authenticator data, the base64url text and the hash of the bytes', async () => {
    const key = await madeUpKey();
    const seen: Uint8Array[] = [];
    const spy: VerifyDer = async (_spki, _der, message) => {
      seen.push(message);
      return true;
    };
    await verifyPasskeyOver(await signedBy(key, HAND_AUTH, HAND_JSON), wantOf(key), { sha256: webcryptoSha256, verifyDer: spy });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(cat(HAND_AUTH, await webcryptoSha256(utf8(HAND_JSON))));
  });
});

test('the reasons are the eleven, in order', () => {
  expect([...ASSERTION_FAILS]).toEqual(['encoding', 'type', 'challenge', 'origin', 'cross-origin', 'top-origin', 'site-name', 'user-present', 'unlock-check', 'key', 'signature']);
});

describe('it never throws', () => {
  test('values that are not what they should be give encoding', async () => {
    const key = await madeUpKey();
    const good = await signedBy(key, HAND_AUTH, HAND_JSON);
    const want = wantOf(key);
    const cases: [string, unknown][] = [
      ['a null', null],
      ['an undefined', undefined],
      ['a string', 'text'],
      ['a number', 42],
      ['an array', []],
      ['a signature of 42', { ...good, signature: 42 }],
      ['no signature', { authenticatorData: good.authenticatorData, clientDataJSON: good.clientDataJSON }],
      ['an authenticator data of null', { ...good, authenticatorData: null }],
      ['a JSON text of an array', { ...good, clientDataJSON: b64(utf8('[]')) }],
      ['a JSON text of null', { ...good, clientDataJSON: b64(utf8('null')) }],
      ['a JSON text of a number', { ...good, clientDataJSON: b64(utf8('42')) }],
      ['a JSON text of a string', { ...good, clientDataJSON: b64(utf8('"text"')) }],
      ['an empty JSON text', { ...good, clientDataJSON: '' }],
      ['bytes that are not UTF-8', { ...good, clientDataJSON: b64(cat([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d])) }],
      ['a byte order mark', { ...good, clientDataJSON: b64(cat([0xef, 0xbb, 0xbf], utf8(HAND_JSON))) }],
    ];
    for (const [name, a] of cases) expect(await verifyPasskeyOver(a as never, want, web), name).toEqual({ ok: false, reason: 'encoding' });
  });

  test('a hasher or verifier that throws is the reason of its step', async () => {
    const key = await madeUpKey();
    const a = await signedBy(key, HAND_AUTH, HAND_JSON);
    const boom = async () => {
      throw new Error('boom');
    };
    expect(await verifyPasskeyOver(a, wantOf(key), { sha256: boom as never, verifyDer: webcryptoVerifyDer })).toEqual({ ok: false, reason: 'site-name' });
    let n = 0;
    const second = async (b: Uint8Array) => {
      if (++n === 2) throw new Error('boom');
      return webcryptoSha256(b);
    };
    expect(await verifyPasskeyOver(a, wantOf(key), { sha256: second, verifyDer: webcryptoVerifyDer })).toEqual({ ok: false, reason: 'signature' });
    expect(await verifyPasskeyOver(a, wantOf(key), { sha256: webcryptoSha256, verifyDer: boom as never })).toEqual({ ok: false, reason: 'signature' });
    const short = async () => new Uint8Array(31);
    expect(await verifyPasskeyOver(a, wantOf(key), { sha256: short, verifyDer: webcryptoVerifyDer })).toEqual({ ok: false, reason: 'site-name' });
  });

  test('a verifier that gives anything but true is a refusal', async () => {
    const key = await madeUpKey();
    const a = await signedBy(key, HAND_AUTH, HAND_JSON);
    for (const v of [false, 1, 'true', {}, undefined, null]) {
      const verifyDer = (async () => v) as never;
      expect(await verifyPasskeyOver(a, wantOf(key), { sha256: webcryptoSha256, verifyDer }), String(v)).toEqual({ ok: false, reason: 'signature' });
    }
  });

  test('an empty hostname gives origin', async () => {
    const key = await madeUpKey();
    const a = await signedBy(key, HAND_AUTH, jsonOf({ origin: 'https://' }));
    expect(await verifyPasskeyOver(a, wantOf(key, { hostname: '' }), web)).toEqual({ ok: false, reason: 'origin' });
  });
});

describe('each check refuses with its own reason', () => {
  async function reason(over: { json?: string; authData?: Uint8Array; want?: (k: MadeUpKey) => Partial<Want> }) {
    const key = await madeUpKey();
    const a = await signedBy(key, over.authData ?? HAND_AUTH, over.json ?? HAND_JSON);
    return verifyPasskeyOver(a, wantOf(key, over.want?.(key)), web);
  }
  const fail = (r: string) => ({ ok: false, reason: r });

  test('encoding', async () => {
    const key = await madeUpKey();
    expect(await reason({ authData: HAND_AUTH.subarray(0, 36) })).toEqual(fail('encoding'));
    expect(await reason({ json: 'not json' })).toEqual(fail('encoding'));
    const good = await signedBy(key, HAND_AUTH, HAND_JSON);
    for (const f of ['authenticatorData', 'clientDataJSON', 'signature'] as const) {
      expect(await verifyPasskeyOver({ ...good, [f]: good[f] + '=' }, wantOf(key), web), `= on ${f}`).toEqual(fail('encoding'));
      expect(await verifyPasskeyOver({ ...good, [f]: good[f].replace(/[A-Za-z0-9]/, '+') }, wantOf(key), web), `+ in ${f}`).toEqual(fail('encoding'));
    }
  });

  test('type', async () => {
    expect(await reason({ json: jsonOf({ type: 'webauthn.create' }) })).toEqual(fail('type'));
    expect(await reason({ json: jsonOf({ type: undefined }) })).toEqual(fail('type'));
    expect(await reason({ json: jsonOf({ type: 'webauthn.get ' }) })).toEqual(fail('type'));
  });

  test('challenge', async () => {
    const other = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
    expect(await reason({ want: () => ({ challenge: other }) })).toEqual(fail('challenge'));
    expect(await reason({ json: jsonOf({ challenge: undefined }) })).toEqual(fail('challenge'));
    expect(await reason({ json: jsonOf({ challenge: 7 }) })).toEqual(fail('challenge'));
    // Standard base64 of a challenge that has characters the two alphabets spell differently.
    const odd = new Uint8Array(32).fill(0xfb);
    const urlText = base64urlEncode(odd);
    expect(urlText).toMatch(/[-_]/);
    const std = urlText.replace(/-/g, '+').replace(/_/g, '/');
    expect(await reason({ json: jsonOf({ challenge: urlText }), want: () => ({ challenge: odd }) })).toEqual({ ok: true });
    expect(await reason({ json: jsonOf({ challenge: std }), want: () => ({ challenge: odd }) })).toEqual(fail('challenge'));
    // With padding.
    expect(await reason({ json: jsonOf({ challenge: CH_TEXT + '=' }) })).toEqual(fail('challenge'));
    // A duplicate key, whose last value is wrong (JSON.parse keeps the last).
    const dup = `{"type":"webauthn.get","challenge":"${CH_TEXT}","origin":"${ORIGIN}","challenge":"${base64urlEncode(other)}","crossOrigin":false}`;
    expect(JSON.parse(dup).challenge).toBe(base64urlEncode(other));
    expect(await reason({ json: dup })).toEqual(fail('challenge'));
  });

  test('origin', async () => {
    for (const origin of [ORIGIN + '/', ORIGIN + ':8443', 'http://dash.example.test', 'https://DASH.example.test', 'https://other.example.test', 'https://x.' + HOST, '', ORIGIN + ' ']) {
      expect(await reason({ json: jsonOf({ origin }) }), origin).toEqual(fail('origin'));
    }
    expect(await reason({ json: jsonOf({ origin: undefined }) })).toEqual(fail('origin'));
    expect(await reason({ json: jsonOf({ origin: [ORIGIN] }) })).toEqual(fail('origin'));
  });

  test('cross-origin', async () => {
    expect(await reason({ json: jsonOf({ crossOrigin: true }) })).toEqual(fail('cross-origin'));
    expect(await reason({ json: jsonOf({ crossOrigin: 'false' }) })).toEqual(fail('cross-origin'));
    expect(await reason({ json: jsonOf({ crossOrigin: 0 }) })).toEqual(fail('cross-origin'));
    expect(await reason({ json: jsonOf({ crossOrigin: null }) })).toEqual(fail('cross-origin'));
    expect(await reason({ json: jsonOf({ crossOrigin: undefined }) })).toEqual({ ok: true });
  });

  test('top-origin', async () => {
    expect(await reason({ json: jsonOf({ topOrigin: 'https://other.example.test' }) })).toEqual(fail('top-origin'));
    expect(await reason({ json: jsonOf({ topOrigin: 7 }) })).toEqual(fail('top-origin'));
    expect(await reason({ json: jsonOf({ topOrigin: null }) })).toEqual(fail('top-origin'));
    expect(await reason({ json: jsonOf({ topOrigin: ORIGIN }) })).toEqual({ ok: true });
  });

  test('site-name', async () => {
    const other = await webcryptoSha256(utf8('other.example.test'));
    expect(await reason({ authData: cat(other, HAND_AUTH.subarray(32)) })).toEqual(fail('site-name'));
    expect(await reason({ want: () => ({ hostname: 'other.example.test' }), json: jsonOf({ origin: 'https://other.example.test' }) })).toEqual(fail('site-name'));
  });

  test('user-present', async () => {
    expect(await reason({ authData: withFlags(0x04) })).toEqual(fail('user-present'));
    expect(await reason({ authData: withFlags(0xfe) })).toEqual(fail('user-present'));
  });

  test('unlock-check', async () => {
    expect(await reason({ authData: withFlags(0x01) })).toEqual(fail('unlock-check'));
    expect(await reason({ authData: withFlags(0xfb) })).toEqual(fail('unlock-check'));
  });

  test('signature', async () => {
    const key = await madeUpKey();
    const good = await signedBy(key, HAND_AUTH, HAND_JSON);
    const der = new Uint8Array(Buffer.from(good.signature, 'base64url'));
    der[der.length - 1] ^= 1;
    expect(await verifyPasskeyOver({ ...good, signature: b64(der) }, wantOf(key), web)).toEqual(fail('signature'));
    // A byte of the authenticator data after the flags (the counter): never read, but signed.
    const bumped = cat(HAND_AUTH);
    bumped[36] = 1;
    expect(await verifyPasskeyOver({ ...good, authenticatorData: b64(bumped) }, wantOf(key), web)).toEqual(fail('signature'));
    // Extra authenticator data after the counter is signed as well.
    expect(await verifyPasskeyOver({ ...good, authenticatorData: b64(cat(HAND_AUTH, [0])) }, wantOf(key), web)).toEqual(fail('signature'));
    // Not DER at all, and another key.
    expect(await verifyPasskeyOver({ ...good, signature: b64(new Uint8Array(64).fill(1)) }, wantOf(key), web)).toEqual(fail('signature'));
    expect(await verifyPasskeyOver(good, wantOf(await madeUpKey()), web)).toEqual(fail('signature'));
  });
});

describe('the key is refused at its own step, before any signature check', () => {
  const SPKI_HEADER_LEN = 26;
  type Bad = [string, (spki: Uint8Array) => Uint8Array];
  const bads: Bad[] = [
    ['a compressed point, 0x02', (k) => Object.assign(cat(k), { [SPKI_HEADER_LEN]: 0x02 })],
    ['a compressed point, 0x03', (k) => Object.assign(cat(k), { [SPKI_HEADER_LEN]: 0x03 })],
    ['a hybrid point, 0x06', (k) => Object.assign(cat(k), { [SPKI_HEADER_LEN]: 0x06 })],
    ['a hybrid point, 0x07', (k) => Object.assign(cat(k), { [SPKI_HEADER_LEN]: 0x07 })],
    ['a point byte of 0x00', (k) => Object.assign(cat(k), { [SPKI_HEADER_LEN]: 0x00 })],
    ['a wrong first byte', (k) => Object.assign(cat(k), { 0: 0x31 })],
    ['a wrong length byte', (k) => Object.assign(cat(k), { 1: 0x58 })],
    ['a wrong byte in the curve name', (k) => Object.assign(cat(k), { 20: 0x06 })],
    ['a wrong last byte of the header', (k) => Object.assign(cat(k), { 25: 0x01 })],
    ['a trailing byte', (k) => cat(k, [0])],
    ['a short key of 90 bytes', (k) => k.subarray(0, 90)],
    ['a key of 65 bytes (the raw point)', (k) => k.subarray(26)],
    ['an empty key', () => new Uint8Array(0)],
    ['all zeros', () => new Uint8Array(91)],
  ];

  test('each is refused as key, and the verifier is never called', async () => {
    const key = await madeUpKey();
    const a = await fromFake(key);
    const calls: number[] = [];
    const spy: VerifyDer = async () => {
      calls.push(1);
      return true;
    };
    // With the right key the same bytes pass, so that only the key differs.
    expect(await verifyPasskeyOver(a, wantOf(key), web)).toEqual({ ok: true });
    expect(await verifyPasskeyOver(a, wantOf(key), { sha256: webcryptoSha256, verifyDer: spy })).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    calls.length = 0;
    for (const [name, make] of bads) {
      const spki = make(key.spki);
      expect(await verifyPasskeyOver(a, wantOf(key, { spki }), { sha256: webcryptoSha256, verifyDer: spy }), name).toEqual({ ok: false, reason: 'key' });
    }
    expect(calls).toHaveLength(0);
  });

  test('a key that is not a Uint8Array is refused as key', async () => {
    const key = await madeUpKey();
    const a = await fromFake(key);
    for (const spki of [null, undefined, 'x', Array.from(key.spki), key.spki.buffer.slice(0), new Uint16Array(45)]) {
      expect(await verifyPasskeyOver(a, wantOf(key, { spki: spki as never }), web), String(spki)).toEqual({ ok: false, reason: 'key' });
    }
  });

  test('the key step comes after the flags and before the signature', async () => {
    const key = await madeUpKey();
    const bad = Object.assign(cat(key.spki), { [SPKI_HEADER_LEN]: 0x02 });
    const lowFlags = await signedBy(key, withFlags(0x01), HAND_JSON);
    expect(await verifyPasskeyOver(lowFlags, wantOf(key, { spki: bad }), web)).toEqual({ ok: false, reason: 'unlock-check' });
    const damaged = { ...(await signedBy(key, HAND_AUTH, HAND_JSON)), signature: b64(new Uint8Array(64)) };
    expect(await verifyPasskeyOver(damaged, wantOf(key, { spki: bad }), web)).toEqual({ ok: false, reason: 'key' });
  });

  test('a point not on the curve passes the key step and is refused as signature', async () => {
    const key = await madeUpKey();
    const off = cat(key.spki);
    off[off.length - 1] ^= 1;
    const a = await signedBy(key, HAND_AUTH, HAND_JSON);
    for (const be of BACKENDS) expect(await verifyPasskeyOver(a, wantOf(key, { spki: off }), be), be.name).toEqual({ ok: false, reason: 'signature' });
  });
});

describe('the order is fixed', () => {
  test('a wrong type and a wrong origin give type', async () => {
    const key = await madeUpKey();
    const a = await signedBy(key, HAND_AUTH, jsonOf({ type: 'webauthn.create', origin: 'http://dash.example.test' }));
    expect(await verifyPasskeyOver(a, wantOf(key), web)).toEqual({ ok: false, reason: 'type' });
  });

  test('every fault together gives the first, and dropping the first gives the next', async () => {
    const key = await madeUpKey();
    const other = await webcryptoSha256(utf8('other.example.test'));
    const faults: { reason: string; apply: (c: { json: Record<string, unknown>; auth: Uint8Array; spki: Uint8Array; skipSign: boolean }) => void }[] = [
      { reason: 'type', apply: (c) => void (c.json.type = 'webauthn.create') },
      { reason: 'challenge', apply: (c) => void (c.json.challenge = base64urlEncode(new Uint8Array(32))) },
      { reason: 'origin', apply: (c) => void (c.json.origin = 'http://dash.example.test') },
      { reason: 'cross-origin', apply: (c) => void (c.json.crossOrigin = true) },
      { reason: 'top-origin', apply: (c) => void (c.json.topOrigin = 'https://other.example.test') },
      { reason: 'site-name', apply: (c) => c.auth.set(other, 0) },
      { reason: 'user-present', apply: (c) => void (c.auth[32] &= ~0x01) },
      { reason: 'unlock-check', apply: (c) => void (c.auth[32] &= ~0x04) },
      { reason: 'key', apply: (c) => void (c.spki = Object.assign(cat(key.spki), { 26: 0x02 })) },
      { reason: 'signature', apply: (c) => void (c.skipSign = true) },
    ];
    for (let from = 0; from < faults.length; from++) {
      const c = { json: JSON.parse(HAND_JSON) as Record<string, unknown>, auth: cat(HAND_AUTH), spki: key.spki, skipSign: false };
      for (let i = from; i < faults.length; i++) faults[i].apply(c);
      const a = await signedBy(key, c.auth, JSON.stringify(c.json));
      if (c.skipSign) a.signature = b64(rawToDer(new Uint8Array(64).fill(7)));
      expect(await verifyPasskeyOver(a, wantOf(key, { spki: c.spki }), web), faults[from].reason).toEqual({ ok: false, reason: faults[from].reason });
    }
  });
});

describe('over a certificate and a switch', () => {
  const CERT = { session: 'S1', project: 'p', mode: 'on' as const, publicKey: 'B' + 'A'.repeat(86), from: '2026-12-02T13:30:00Z', until: '2026-12-02T19:30:00Z' };
  const DEV = 'BP' + 'Q'.repeat(85);

  const texts: [string, string, string][] = [
    ['an on certificate', certJson(CERT), certJson({ ...CERT, until: '2026-12-02T19:30:01Z' })],
    ['an off switch', switchJson({ switch: 'W1', project: 'p', to: 'off', deviceKey: DEV, from: '2026-12-02T13:30:00Z' }), switchJson({ switch: 'W1', project: 'p', to: 'off', deviceKey: DEV, from: '2026-12-02T13:30:01Z' })],
    ['an on switch', switchJson({ switch: 'W2', project: 'p', to: 'on', from: '2026-12-02T13:30:00Z' }), switchJson({ switch: 'W3', project: 'p', to: 'on', from: '2026-12-02T13:30:00Z' })],
  ];
  for (const be of BACKENDS) {
    for (const [name, text, changed] of texts) {
      test(`${name} under ${be.name}: its own challenge verifies, a changed value gives challenge`, async () => {
        const key = await madeUpKey();
        const challenge = await challengeOfJson(text, be.sha256);
        const a = await fromFake(key, challenge);
        expect(await verifyPasskeyOver(a, wantOf(key, { challenge }), be)).toEqual({ ok: true });
        expect(await verifyPasskeyOver(a, wantOf(key, { challenge: await challengeOfJson(changed, be.sha256) }), be)).toEqual({ ok: false, reason: 'challenge' });
      });
    }
  }
});

describe('the whole chain, on and off', () => {
  const b64key = (k: MadeUpKey) => base64urlEncode(k.raw65);
  const FROM = '2026-12-02T13:30:00Z';
  const UNTIL = '2026-12-02T19:30:00Z';
  const ANSWER = { id: '01HZZZZZZZZZZZZZZZZZZZZZZA', project: 'p', item: 'i1', kind: 'confirmed', choice: 'proposed', text: 'yes', day: '2026-12-03', rev: 'a'.repeat(64), builtFrom: 'b'.repeat(40) };
  /** The array of a text with element i changed. */
  const changeAt = (text: string, i: number) => {
    const arr = JSON.parse(text) as string[];
    arr[i] = arr[i] + 'x';
    return JSON.stringify(arr);
  };
  const rawSig = async (key: MadeUpKey, text: string) => base64urlEncode(await signRaw(key, utf8(text)));

  for (const be of BACKENDS) {
    test(`on, through ${be.name}: the passkey signs the certificate, the session key signs the answer`, async () => {
      const [pass, sess] = [await madeUpKey(), await madeUpKey()];
      const cert = certJson({ session: 'S1', project: 'p', mode: 'on', publicKey: b64key(sess), from: FROM, until: UNTIL });
      const challenge = await challengeOfJson(cert, be.sha256);
      expect(await verifyPasskeyOver(await fromFake(pass, challenge), wantOf(pass, { challenge }), be)).toEqual({ ok: true });
      const message = answerMessage('S1', await answerHash(ANSWER, be.sha256));
      const sig = await rawSig(sess, message);
      expect(await verifyRawSignature(b64key(sess), sig, message, be.verifyRaw)).toBe(true);
      // The certificate's key is the one that signs: another key does not.
      expect(await verifyRawSignature(b64key(await madeUpKey()), sig, message, be.verifyRaw)).toBe(false);
    });

    test(`off, through ${be.name}: the passkey signs the switch, the device key signs the certificate, the session key signs the answer`, async () => {
      const [pass, dev, sess] = [await madeUpKey(), await madeUpKey(), await madeUpKey()];
      const sw = switchJson({ switch: 'W1', project: 'p', to: 'off', deviceKey: b64key(dev), from: FROM });
      const challenge = await challengeOfJson(sw, be.sha256);
      expect(await verifyPasskeyOver(await fromFake(pass, challenge), wantOf(pass, { challenge }), be)).toEqual({ ok: true });
      const cert = certJson({ session: 'S2', project: 'p', mode: 'off', publicKey: b64key(sess), from: FROM, until: '-' });
      expect(await verifyRawSignature(b64key(dev), await rawSig(dev, cert), cert, be.verifyRaw)).toBe(true);
      const message = answerMessage('S2', await answerHash(ANSWER, be.sha256));
      expect(await verifyRawSignature(b64key(sess), await rawSig(sess, message), message, be.verifyRaw)).toBe(true);
    });
  }

  test('each changed value of an on certificate fails at the passkey check', async () => {
    const [pass, sess] = [await madeUpKey(), await madeUpKey()];
    const cert = certJson({ session: 'S1', project: 'p', mode: 'on', publicKey: b64key(sess), from: FROM, until: UNTIL });
    const challenge = await challengeOfJson(cert, webcryptoSha256);
    const a = await fromFake(pass, challenge);
    const names = ['the literal', 'session', 'project', 'mode', 'publicKey', 'from', 'until'];
    expect(JSON.parse(cert)).toHaveLength(names.length);
    for (let i = 0; i < names.length; i++) {
      const changed = await challengeOfJson(changeAt(cert, i), webcryptoSha256);
      expect(await verifyPasskeyOver(a, wantOf(pass, { challenge: changed }), web), names[i]).toEqual({ ok: false, reason: 'challenge' });
    }
  });

  test('each changed value of an off certificate fails at the device key check', async () => {
    const [dev, sess] = [await madeUpKey(), await madeUpKey()];
    const cert = certJson({ session: 'S2', project: 'p', mode: 'off', publicKey: b64key(sess), from: FROM, until: '-' });
    const sig = await rawSig(dev, cert);
    expect(await verifyRawSignature(b64key(dev), sig, cert, webcryptoVerifyRaw)).toBe(true);
    const names = ['the literal', 'session', 'project', 'mode', 'publicKey', 'from', 'until'];
    for (let i = 0; i < names.length; i++) {
      const changed = changeAt(cert, i);
      expect(await verifyRawSignature(b64key(dev), sig, changed, webcryptoVerifyRaw), names[i]).toBe(false);
      expect(await verifyRawSignature(b64key(dev), sig, changed, nodeVerifyRawForTest), `${names[i]} (Node)`).toBe(false);
    }
  });

  test('each changed value of an off switch fails at the passkey check of the switch', async () => {
    const [pass, dev] = [await madeUpKey(), await madeUpKey()];
    const sw = switchJson({ switch: 'W1', project: 'p', to: 'off', deviceKey: b64key(dev), from: FROM });
    const challenge = await challengeOfJson(sw, webcryptoSha256);
    const a = await fromFake(pass, challenge);
    const names = ['the literal', 'switch', 'project', 'off', 'deviceKey', 'from'];
    expect(JSON.parse(sw)).toHaveLength(names.length);
    for (let i = 0; i < names.length; i++) {
      const changed = await challengeOfJson(changeAt(sw, i), webcryptoSha256);
      expect(await verifyPasskeyOver(a, wantOf(pass, { challenge: changed }), web), names[i]).toEqual({ ok: false, reason: 'challenge' });
    }
  });

  test("each of the answer's nine inputs, and the session id, fail at the session key check", async () => {
    const sess = await madeUpKey();
    const message = answerMessage('S1', await answerHash(ANSWER, webcryptoSha256));
    const sig = await rawSig(sess, message);
    expect(await verifyRawSignature(b64key(sess), sig, message, webcryptoVerifyRaw)).toBe(true);
    const inputs = Object.keys(ANSWER) as (keyof typeof ANSWER)[];
    expect(inputs).toHaveLength(9);
    for (const name of inputs) {
      const changed = { ...ANSWER, [name]: ANSWER[name] + 'x' };
      const m = answerMessage('S1', await answerHash(changed, webcryptoSha256));
      expect(m, name).not.toBe(message);
      expect(await verifyRawSignature(b64key(sess), sig, m, webcryptoVerifyRaw), name).toBe(false);
      expect(await verifyRawSignature(b64key(sess), sig, m, nodeVerifyRawForTest), `${name} (Node)`).toBe(false);
    }
    const otherSession = answerMessage('S1x', await answerHash(ANSWER, webcryptoSha256));
    expect(await verifyRawSignature(b64key(sess), sig, otherSession, webcryptoVerifyRaw), 'the session id').toBe(false);
  });

  test("a genuine certificate given under another session's id fails for the answer's message", async () => {
    const sess = await madeUpKey();
    const hash = await answerHash(ANSWER, webcryptoSha256);
    const sig = await rawSig(sess, answerMessage('S1', hash));
    expect(await verifyRawSignature(b64key(sess), sig, answerMessage('S1', hash), webcryptoVerifyRaw)).toBe(true);
    expect(await verifyRawSignature(b64key(sess), sig, answerMessage('S9', hash), webcryptoVerifyRaw)).toBe(false);
    expect(await verifyRawSignature(b64key(sess), sig, answerMessage('S9', hash), nodeVerifyRawForTest)).toBe(false);
  });
});

describe('PUBLIC_KEY_RE pins the first byte to 0x04', () => {
  test('a key whose first byte is 0x05, 0x06 or 0x07 is refused, and a real 0x04 key passes', async () => {
    const key = await madeUpKey();
    expect(key.raw65[0]).toBe(0x04);
    expect(PUBLIC_KEY_RE.test(base64urlEncode(key.raw65))).toBe(true);
    for (const first of [0x00, 0x01, 0x02, 0x03, 0x05, 0x06, 0x07, 0x08, 0x0f, 0x10, 0x44, 0xff]) {
      const raw = Uint8Array.from(key.raw65);
      raw[0] = first;
      const text = base64urlEncode(raw);
      expect(text).toHaveLength(87);
      expect(PUBLIC_KEY_RE.test(text), `first byte ${first}`).toBe(false);
    }
  });
});

describe('want.challenge must be 32 bytes in a Uint8Array', () => {
  test('anything else is refused as challenge, before anything is compared', async () => {
    const key = await madeUpKey();
    const real = await fromFake(key);
    // Client data that carries an empty challenge: the text an empty or wrong-typed challenge encodes to.
    const empty = await signedBy(key, HAND_AUTH, jsonOf({ challenge: '' }));
    const bads: [string, unknown][] = [
      ['an ArrayBuffer of 32', new ArrayBuffer(32)],
      ['a Uint8Array of 0', new Uint8Array(0)],
      ['a Uint8Array of 31', new Uint8Array(31)],
      ['a Uint8Array of 33', new Uint8Array(33)],
      ['an array of 32 numbers', Array.from(CH)],
      ['a Uint16Array of 16', new Uint16Array(16)],
      ['null', null],
      ['undefined', undefined],
      ['a string', CH_TEXT],
    ];
    for (const [name, challenge] of bads) {
      for (const [which, a] of [['real bytes', real], ['an empty challenge', empty]] as const) {
        expect(await verifyPasskeyOver(a, wantOf(key, { challenge: challenge as never }), web), `${name}, ${which}`).toEqual({ ok: false, reason: 'challenge' });
      }
    }
    expect(await verifyPasskeyOver(real, wantOf(key), web)).toEqual({ ok: true });
  });
});

describe('client data that tries to pass sideways', () => {
  const fail = (r: string) => ({ ok: false, reason: r });
  const run = async (authData: Uint8Array, json: string | Uint8Array, want: Partial<Want> = {}) => {
    const key = await madeUpKey();
    return verifyPasskeyOver(await signedBy(key, authData, json), wantOf(key, want), web);
  };

  test('a duplicate key: the last value is the one checked, and an escaped character is its value (today, pinned)', async () => {
    const wrong = base64urlEncode(Uint8Array.from({ length: 32 }, (_, i) => 255 - i));
    const rightLast = `{"type":"webauthn.get","challenge":"${wrong}","origin":"${ORIGIN}","challenge":"${CH_TEXT}","crossOrigin":false}`;
    expect(JSON.parse(rightLast).challenge).toBe(CH_TEXT);
    expect(await run(HAND_AUTH, rightLast)).toEqual({ ok: true });
    const escaped = `{"type":"webauthn.get","challenge":"${CH_TEXT.replace('A', '\\u0041')}","origin":"${ORIGIN}","crossOrigin":false}`;
    expect(escaped).toContain('\\u0041');
    expect(await run(HAND_AUTH, escaped)).toEqual({ ok: true });
  });

  test('a bad UTF-8 byte inside a string value of otherwise valid JSON is refused', async () => {
    const head = utf8(`{"type":"webauthn.get","challenge":"${CH_TEXT}","origin":"${ORIGIN}","crossOrigin":false,"x":"`);
    for (const byte of [0xff, 0xc0, 0x80]) expect(await run(HAND_AUTH, cat(head, [byte], utf8('"}'))), String(byte)).toEqual(fail('encoding'));
    expect(await run(HAND_AUTH, cat(head, utf8('\u00e9"}')))).toEqual({ ok: true });
  });

  test('type and challenge given as arrays are refused', async () => {
    expect(await run(HAND_AUTH, jsonOf({ type: ['webauthn.get'] }))).toEqual(fail('type'));
    expect(await run(HAND_AUTH, jsonOf({ challenge: [CH_TEXT] }))).toEqual(fail('challenge'));
  });

  test('the challenge: case-flipped, cut to 42 characters, and empty', async () => {
    const flipped = CH_TEXT.replace(/[a-z]/, (x) => x.toUpperCase());
    expect(flipped).not.toBe(CH_TEXT);
    expect(await run(HAND_AUTH, jsonOf({ challenge: flipped }))).toEqual(fail('challenge'));
    expect(await run(HAND_AUTH, jsonOf({ challenge: CH_TEXT.slice(0, 42) }))).toEqual(fail('challenge'));
    expect(await run(HAND_AUTH, jsonOf({ challenge: '' }))).toEqual(fail('challenge'));
    expect(await run(HAND_AUTH, jsonOf({ challenge: CH_TEXT + 'A' }))).toEqual(fail('challenge'));
  });

  test('a topOrigin that starts with the origin is refused', async () => {
    expect(await run(HAND_AUTH, jsonOf({ topOrigin: ORIGIN + '.other.test' }))).toEqual(fail('top-origin'));
    expect(await run(HAND_AUTH, jsonOf({ topOrigin: ORIGIN + '/' }))).toEqual(fail('top-origin'));
  });

  test('an rpIdHash that differs only in byte 0, or only in byte 31', async () => {
    for (const i of [0, 1, 30, 31]) {
      const auth = cat(HAND_AUTH);
      auth[i] ^= 1;
      expect(await run(auth, HAND_JSON), `byte ${i}`).toEqual(fail('site-name'));
    }
  });

  test('authenticator data of 0, 32 and 36 bytes gives encoding, even with a wrong type', async () => {
    expect(await run(new Uint8Array(0), HAND_JSON)).toEqual(fail('encoding'));
    expect(await run(HAND_AUTH.subarray(0, 32), HAND_JSON)).toEqual(fail('encoding'));
    expect(await run(HAND_AUTH.subarray(0, 36), jsonOf({ type: 'webauthn.create' }))).toEqual(fail('encoding'));
    expect(await run(HAND_AUTH.subarray(0, 37), jsonOf({ type: 'webauthn.create' }))).toEqual(fail('type'));
  });

  test('a challenge that is not 32 bytes gives challenge, not type', async () => {
    const key = await madeUpKey();
    const a = await signedBy(key, HAND_AUTH, HAND_JSON);
    expect(await verifyPasskeyOver(a, wantOf(key, { challenge: null as never }), web)).toEqual(fail('challenge'));
  });
});

describe('PUBLIC_KEY_RE at its edge, with fixed vectors', () => {
  const rawOf = (first: number, second: number) => {
    const raw = new Uint8Array(65).fill(0x11);
    raw[0] = first;
    raw[1] = second;
    return raw;
  };
  test('BP is the last second character taken, BQ is not', () => {
    expect(PUBLIC_KEY_RE.test('BP' + 'A'.repeat(85))).toBe(true);
    expect(PUBLIC_KEY_RE.test('BA' + 'A'.repeat(85))).toBe(true);
    expect(PUBLIC_KEY_RE.test('BQ' + 'A'.repeat(85))).toBe(false);
    expect(PUBLIC_KEY_RE.test('Bg' + 'A'.repeat(85))).toBe(false);
    expect(PUBLIC_KEY_RE.test('Bw' + 'A'.repeat(85))).toBe(false);
  });

  test('the bytes 04 ff are taken; 05 00, 06 00 and 07 00 are not', () => {
    expect(base64urlEncode(rawOf(0x04, 0xff)).slice(0, 2)).toBe('BP');
    expect(PUBLIC_KEY_RE.test(base64urlEncode(rawOf(0x04, 0xff)))).toBe(true);
    expect(PUBLIC_KEY_RE.test(base64urlEncode(rawOf(0x04, 0x00)))).toBe(true);
    for (const first of [0x05, 0x06, 0x07]) expect(PUBLIC_KEY_RE.test(base64urlEncode(rawOf(first, 0x00))), String(first)).toBe(false);
    expect(base64urlEncode(rawOf(0x05, 0x00)).slice(0, 2)).toBe('BQ');
  });
});

test('each of an on switch\'s five values fails at the passkey check of the switch', async () => {
  const pass = await madeUpKey();
  const sw = switchJson({ switch: 'W2', project: 'p', to: 'on', from: '2026-12-02T13:30:00Z' });
  const arr = JSON.parse(sw) as string[];
  expect(arr).toHaveLength(5);
  const challenge = await challengeOfJson(sw, webcryptoSha256);
  const a = await fromFake(pass, challenge);
  for (let i = 0; i < arr.length; i++) {
    const copy = [...arr];
    copy[i] = copy[i] + 'x';
    const changed = await challengeOfJson(JSON.stringify(copy), webcryptoSha256);
    expect(await verifyPasskeyOver(a, wantOf(pass, { challenge: changed }), web), ['the literal', 'switch', 'project', 'on', 'from'][i]).toEqual({ ok: false, reason: 'challenge' });
  }
});

describe('the challenge to check is taken once, as a Uint8Array copy', () => {
  const fail = (r: string) => ({ ok: false, reason: r });

  test('a want that is null or undefined gives challenge', async () => {
    const key = await madeUpKey();
    const a = await signedBy(key, HAND_AUTH, HAND_JSON);
    expect(await verifyPasskeyOver(a, null as never, web)).toEqual(fail('challenge'));
    expect(await verifyPasskeyOver(a, undefined as never, web)).toEqual(fail('challenge'));
  });

  test('another typed array of 32 elements is refused as challenge, over real bytes for the all-zero challenge', async () => {
    const key = await madeUpKey();
    const zero = new Uint8Array(32);
    const a = await fromFake(key, zero);
    expect(await verifyPasskeyOver(a, wantOf(key, { challenge: zero }), web)).toEqual({ ok: true });
    for (const [name, challenge] of [['Uint16Array', new Uint16Array(32)], ['Int8Array', new Int8Array(32)], ['Uint8ClampedArray', new Uint8ClampedArray(32)]] as const) {
      expect(await verifyPasskeyOver(a, wantOf(key, { challenge: challenge as never }), web), name).toEqual(fail('challenge'));
    }
  });

  test('a Uint8Array whose own length accessor says 32 once and then 0 is refused as challenge', async () => {
    const key = await madeUpKey();
    const makeTricky = () => {
      const t = new Uint8Array(0);
      let reads = 0;
      Object.defineProperty(t, 'length', { get: () => (reads++ === 0 ? 32 : 0) });
      return t;
    };
    const empty = await signedBy(key, HAND_AUTH, jsonOf({ challenge: '' }));
    expect(await verifyPasskeyOver(empty, wantOf(key, { challenge: makeTricky() }), web)).toEqual(fail('challenge'));
    const real = await fromFake(key);
    expect(await verifyPasskeyOver(real, wantOf(key, { challenge: makeTricky() }), web)).toEqual(fail('challenge'));
  });
});

describe('the challenge object is read once, and an odd Uint8Array is judged by its bytes', () => {
  test('a Uint8Array of 32 whose own length says 0 is not matched against an empty challenge', async () => {
    const key = await madeUpKey();
    const t = new Uint8Array(32);
    Object.defineProperty(t, 'length', { get: () => 0 });
    const empty = await signedBy(key, HAND_AUTH, jsonOf({ challenge: '' }));
    expect(await verifyPasskeyOver(empty, wantOf(key, { challenge: t }), web)).toEqual({ ok: false, reason: 'challenge' });
  });

  test("want's challenge getter is read once: only the first value is used", async () => {
    const key = await madeUpKey();
    const other = Uint8Array.from({ length: 32 }, (_, i) => 200 - i);
    const a = await fromFake(key, CH);
    const flipping = (first: Uint8Array, later: Uint8Array) => {
      let reads = 0;
      return { hostname: HOST, spki: key.spki, get challenge() { return reads++ === 0 ? first : later; } } as Want;
    };
    expect(await verifyPasskeyOver(a, flipping(CH, other), web)).toEqual({ ok: true });
    expect(await verifyPasskeyOver(a, flipping(other, CH), web)).toEqual({ ok: false, reason: 'challenge' });
  });

  test('a Proxy around a real Uint8Array that claims the prototype is refused as challenge for any assertion, because the copy throws (today\'s behaviour, pinned)', async () => {
    const key = await madeUpKey();
    const proxied = (bytes: Uint8Array) => new Proxy(bytes, { getPrototypeOf: () => Uint8Array.prototype });
    const mine = await fromFake(key, CH);
    const another = await fromFake(key, Uint8Array.from({ length: 32 }, (_, i) => 100 + i));
    expect(proxied(CH) instanceof Uint8Array).toBe(true);
    expect(await verifyPasskeyOver(mine, wantOf(key, { challenge: CH }), web)).toEqual({ ok: true });
    expect(await verifyPasskeyOver(mine, wantOf(key, { challenge: proxied(CH) }), web)).toEqual({ ok: false, reason: 'challenge' });
    expect(await verifyPasskeyOver(another, wantOf(key, { challenge: proxied(CH) }), web)).toEqual({ ok: false, reason: 'challenge' });
  });
});
