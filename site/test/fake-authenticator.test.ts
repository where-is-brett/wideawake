import { base64urlEncode, verifyPasskeyOver } from '../../format/contract.js';
import { madeUpKey } from '../../format/test-p256.ts';
import { webcryptoSha256, webcryptoVerifyDer } from '../src/passkey.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';

const HOST = 'dash.example.test';
const ORIGIN = 'https://dash.example.test';
const CHALLENGE = Uint8Array.from({ length: 32 }, (_, i) => i);
const HAND_JSON = '{"type":"webauthn.get","challenge":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8","origin":"https://dash.example.test","crossOrigin":false}';
const HAND_RPID_HASH = 'd9985d17bf1c33ecda71420a89a3658745f80c30593ef3b04ca16eed102f85d0';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const text = (b: ArrayBuffer) => new TextDecoder().decode(b);
const c = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer };

async function setup(extra: Record<string, unknown> = {}) {
  const key = await madeUpKey();
  const fake = fakeCredentials({ hostname: HOST, origin: ORIGIN, key, ...extra });
  return { key, fake };
}
const getOnce = (fake: ReturnType<typeof fakeCredentials>, challenge = CHALLENGE, rpId?: string) =>
  fake.get({ publicKey: { challenge, ...(rpId === undefined ? {} : { rpId }) } });

describe('get', () => {
  test('an assertion from get verifies under verifyPasskeyOver', async () => {
    const { key, fake } = await setup();
    const cred = await getOnce(fake);
    expect(cred.response.authenticatorData).toBeInstanceOf(ArrayBuffer);
    expect(cred.response.clientDataJSON).toBeInstanceOf(ArrayBuffer);
    expect(cred.response.signature).toBeInstanceOf(ArrayBuffer);
    expect(cred.rawId).toBeInstanceOf(ArrayBuffer);
    expect('userHandle' in cred.response).toBe(true);
    const a = {
      authenticatorData: base64urlEncode(new Uint8Array(cred.response.authenticatorData)),
      clientDataJSON: base64urlEncode(new Uint8Array(cred.response.clientDataJSON)),
      signature: base64urlEncode(new Uint8Array(cred.response.signature)),
    };
    expect(await verifyPasskeyOver(a, { hostname: HOST, challenge: CHALLENGE, spki: key.spki }, c)).toEqual({ ok: true });
    const other = Uint8Array.from({ length: 32 }, (_, i) => 31 - i);
    expect(await verifyPasskeyOver(a, { hostname: HOST, challenge: other, spki: key.spki }, c)).toEqual({ ok: false, reason: 'challenge' });
  });

  test("the first 32 bytes, the flags and the JSON equal the hand-built case's", async () => {
    const { fake } = await setup();
    const cred = await getOnce(fake);
    const data = new Uint8Array(cred.response.authenticatorData);
    expect(hex(data.subarray(0, 32))).toBe(HAND_RPID_HASH);
    expect(hex(data.subarray(32))).toBe('0500000000');
    const json = JSON.parse(text(cred.response.clientDataJSON));
    expect(json).toEqual(JSON.parse(HAND_JSON));
    expect(Object.keys(json)).toEqual(['type', 'challenge', 'origin', 'crossOrigin']);
  });

  test('the rpId decides the hash, and one other than the hostname is refused as Safari does', async () => {
    const { fake } = await setup();
    await expect(getOnce(fake, CHALLENGE, 'other.example.test')).rejects.toThrow();
    const cred = await getOnce(fake, CHALLENGE, HOST);
    expect(hex(new Uint8Array(cred.response.authenticatorData).subarray(0, 32))).toBe(HAND_RPID_HASH);
  });

  test('each option gives the field it names', async () => {
    const flags = async (extra: Record<string, unknown>) => {
      const { fake } = await setup(extra);
      const cred = await getOnce(fake);
      return { byte: new Uint8Array(cred.response.authenticatorData)[32], json: JSON.parse(text(cred.response.clientDataJSON)) };
    };
    expect((await flags({ userVerified: false })).byte).toBe(0x01);
    expect((await flags({ userPresent: false })).byte).toBe(0x04);
    expect((await flags({ userPresent: false, userVerified: false })).byte).toBe(0x00);
    expect((await flags({ crossOrigin: true })).json.crossOrigin).toBe(true);
    expect((await flags({ topOrigin: 'https://other.example.test' })).json.topOrigin).toBe('https://other.example.test');
    expect('topOrigin' in (await flags({})).json).toBe(false);
    expect((await flags({ type: 'webauthn.create' })).json.type).toBe('webauthn.create');
    const other = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
    expect((await flags({ challengeOverride: other })).json.challenge).toBe(base64urlEncode(other));
  });

  test('the signature is over the authenticator data and the hash of the JSON bytes', async () => {
    const { key, fake } = await setup();
    const cred = await getOnce(fake);
    const data = new Uint8Array(cred.response.authenticatorData);
    const hash = await webcryptoSha256(new Uint8Array(cred.response.clientDataJSON));
    const message = Uint8Array.from([...data, ...hash]);
    expect(await webcryptoVerifyDer(key.spki, new Uint8Array(cred.response.signature), message)).toBe(true);
    message[0] ^= 1;
    expect(await webcryptoVerifyDer(key.spki, new Uint8Array(cred.response.signature), message)).toBe(false);
  });

  test('the asked DER form is the one given', async () => {
    for (const form of ['r-short', 's-short', 'r-padded', 's-padded'] as const) {
      const { key, fake } = await setup({ signatureForm: form });
      const cred = await getOnce(fake);
      const der = new Uint8Array(cred.response.signature);
      const { formOf } = await import('../../format/test-p256.ts');
      expect(formOf(der, form), form).toBe(true);
      const data = new Uint8Array(cred.response.authenticatorData);
      const hash = await webcryptoSha256(new Uint8Array(cred.response.clientDataJSON));
      expect(await webcryptoVerifyDer(key.spki, der, Uint8Array.from([...data, ...hash])), form).toBe(true);
    }
  });
});

describe('create', () => {
  test('the attestation is the one fixed shape, and its COSE key is the made-up key', async () => {
    const { key, fake } = await setup();
    const cred = await fake.create({ publicKey: { challenge: CHALLENGE } });
    const att = new Uint8Array(cred.response.attestationObject);
    expect(att[0]).toBe(0xa3);
    const expected = [0xa3, 0x63, ...new TextEncoder().encode('fmt'), 0x64, ...new TextEncoder().encode('none'), 0x67, ...new TextEncoder().encode('attStmt'), 0xa0, 0x68, ...new TextEncoder().encode('authData'), 0x58];
    expect(Array.from(att.subarray(0, expected.length))).toEqual(expected);
    const authLen = att[expected.length];
    const authData = att.subarray(att.length - authLen);
    expect(hex(authData.subarray(0, 32))).toBe(HAND_RPID_HASH);
    expect(authData[32]).toBe(0x45);
    const credIdLen = (authData[53] << 8) | authData[54];
    const cose = authData.subarray(55 + credIdLen);
    expect(hex(cose.subarray(0, 10))).toBe('a501020326200121' + '5820');
    expect(cose.subarray(10, 42)).toEqual(key.raw65.subarray(1, 33));
    expect(hex(cose.subarray(42, 45))).toBe('225820');
    expect(cose.subarray(45, 77)).toEqual(key.raw65.subarray(33, 65));
    expect(cose.length).toBe(77);
  });

  test('getPublicKey gives the made-up key, unless withheld', async () => {
    const { key, fake } = await setup();
    const cred = await fake.create({ publicKey: { challenge: CHALLENGE } });
    expect(new Uint8Array(cred.response.getPublicKey?.() as ArrayBuffer)).toEqual(key.spki);
    expect(JSON.parse(text(cred.response.clientDataJSON)).type).toBe('webauthn.create');
    const withheld = await setup({ withholdPublicKey: true });
    const cred2 = await withheld.fake.create({ publicKey: { challenge: CHALLENGE } });
    expect('getPublicKey' in cred2.response).toBe(false);
  });
});

describe('calls', () => {
  test('sync is true inside a click handler before any await, false after one', async () => {
    const { fake } = await setup();
    const target = new EventTarget();
    const pending: Promise<unknown>[] = [];
    click(target, () => {
      pending.push(getOnce(fake));
    });
    click(target, async () => {
      await Promise.resolve();
      pending.push(getOnce(fake));
    });
    await Promise.all(pending);
    await new Promise((r) => setTimeout(r, 0));
    await Promise.all(pending);
    expect(fake.calls.map((x) => [x.method, x.sync])).toEqual([
      ['get', true],
      ['get', false],
    ]);
  });

  test('a call outside any click is not sync', async () => {
    const { fake } = await setup();
    await getOnce(fake);
    await fake.create({ publicKey: { challenge: CHALLENGE } });
    expect(fake.calls.map((x) => [x.method, x.sync])).toEqual([
      ['get', false],
      ['create', false],
    ]);
  });
});
