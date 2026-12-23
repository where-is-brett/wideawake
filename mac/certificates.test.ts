import { certificateHolds } from './certificates.ts';
import type { CertificateRecords } from './certificates.ts';
import type { Certificate } from '../format/certificate.js';
import { base64urlEncode, certJson, challengeOfJson, fingerprint, switchJson } from '../format/contract.js';
import { madeUpKey, rawToDer, signRaw } from '../format/test-p256.ts';
import type { MadeUpKey } from '../format/test-p256.ts';

// Whether a certificate holds by a project's records, with records and certificates made up here.
// Every key is made here, held in memory and never written anywhere.
const PROJECT = 'made-up-orchard';
const HOST = 'orchard.example.test';
const ZONE = 'Pacific/Honolulu';
const FROM = '2031-03-15T05:00:00Z';
const ID = '0123456789ABCDEFGHJKMNPQRS';
const SWITCH_ID = 'MNPQRSTVWXYZ0123456789ABCD';

const utf8 = (s: string) => new TextEncoder().encode(s);
const b64 = (b: Uint8Array) => base64urlEncode(b);
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));
const at = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
/** A base64url text with its sixth character changed (never the last, so it stays canonical). */
const bump = (s: string) => s.slice(0, 5) + (s[5] === 'A' ? 'B' : 'A') + s.slice(6);

async function assertionOver(passkey: MadeUpKey, text: string) {
  const challenge = await challengeOfJson(text, sha256);
  const authData = Uint8Array.from([...(await sha256(utf8(HOST))), 0x05, 0, 0, 0, 0]);
  const client = utf8(`{"type":"webauthn.get","challenge":"${b64(challenge)}","origin":"https://${HOST}","crossOrigin":false}`);
  const raw = await signRaw(passkey, Uint8Array.from([...authData, ...(await sha256(client))]));
  return { authenticatorData: b64(authData), clientDataJSON: b64(client), signature: b64(rawToDer(raw)) };
}

/** A genuine certificate and the `where` it holds by. */
async function made(mode: 'on' | 'off') {
  const passkey = await madeUpKey();
  const device = await madeUpKey();
  const publicKey = b64((await madeUpKey()).raw65);
  const key = await fingerprint(passkey.spki, sha256);
  let certificate: Certificate;
  if (mode === 'on') {
    const until = at(Date.parse(FROM) + 3_600_000);
    const a = await assertionOver(passkey, certJson({ session: ID, project: PROJECT, mode, publicKey, from: FROM, until }));
    certificate = { id: ID, mode, key, publicKey, from: FROM, until, ...a, deviceKey: null, deviceSignature: null, switch: null, switchFrom: null };
  } else {
    const switchFrom = at(Date.parse(FROM) - 600_000);
    const deviceKey = b64(device.raw65);
    const a = await assertionOver(passkey, switchJson({ switch: SWITCH_ID, project: PROJECT, to: 'off', deviceKey, from: switchFrom }));
    const deviceSignature = b64(await signRaw(device, utf8(certJson({ session: ID, project: PROJECT, mode, publicKey, from: FROM, until: '-' }))));
    certificate = { id: ID, mode, key, publicKey, from: FROM, until: '-', ...a, deviceKey, deviceSignature, switch: SWITCH_ID, switchFrom };
  }
  const where = { project: PROJECT, hostname: HOST, keys: [{ spki: b64(passkey.spki), from: '2030-01-01', until: null }] as unknown[], timeZone: ZONE };
  return { certificate, where };
}

/** Records whose `another` gives what `answer` gives, and keeps what it was asked. */
function records(where: CertificateRecords['where'], answer: (c: Certificate) => unknown = () => false) {
  const asked: Certificate[] = [];
  const r: CertificateRecords = {
    where,
    another: (c) => {
      asked.push(c);
      return answer(c) as boolean;
    },
  };
  return { r, asked };
}

/** A proxy that counts every question asked about its object. */
function watched<T extends object>(o: T) {
  const seen = { gets: 0, all: 0 };
  const proxy = new Proxy(o, {
    get: (t, k, r) => (seen.gets++, seen.all++, Reflect.get(t, k, r)),
    ownKeys: (t) => (seen.all++, Reflect.ownKeys(t)),
    getOwnPropertyDescriptor: (t, k) => (seen.all++, Reflect.getOwnPropertyDescriptor(t, k)),
    getPrototypeOf: (t) => (seen.all++, Reflect.getPrototypeOf(t)),
  });
  return { proxy, seen };
}

describe('no records', () => {
  test('a no, and the certificate is not looked at', async () => {
    const { certificate } = await made('on');
    const w = watched(certificate);
    expect(await certificateHolds(null, w.proxy)).toBe(false);
    expect(w.seen.all).toBe(0);
  });
});

describe('a good certificate', () => {
  test('on and off: it holds, and `another` is asked about a copy of it', async () => {
    for (const mode of ['on', 'off'] as const) {
      const { certificate, where } = await made(mode);
      const { r, asked } = records(where);
      expect(await certificateHolds(r, certificate), mode).toBe(true);
      expect(asked.length, mode).toBeGreaterThan(0);
      for (const c of asked) {
        expect(c).toEqual(certificate);
        expect(c).not.toBe(certificate);
      }
    }
  });
  test('its values are read through their descriptors, never asked for', async () => {
    const { certificate, where } = await made('on');
    const w = watched(certificate);
    expect(await certificateHolds(records(where).r, w.proxy)).toBe(true);
    expect(w.seen.gets).toBe(0);
  });
  test('the copy is made first: changing the certificate afterwards changes nothing', async () => {
    const { certificate, where } = await made('off');
    const during = { ...certificate };
    const { r } = records(where, () => {
      during.publicKey = 'x';
      return false;
    });
    expect(await certificateHolds(r, during)).toBe(true);
    const after = { ...certificate };
    const running = certificateHolds(records(where).r, after);
    after.publicKey = 'x';
    expect(await running).toBe(true);
  });
  test('nothing is kept between calls', async () => {
    const { certificate, where } = await made('on');
    let answer = false;
    const { r, asked } = records(where, () => answer);
    expect(await certificateHolds(r, certificate)).toBe(true);
    answer = true;
    expect(await certificateHolds(r, certificate)).toBe(false);
    expect(asked.length).toBe(2);
  });
});

describe('another certificate under the id', () => {
  test('only the answer `false` lets it hold', async () => {
    const { certificate, where } = await made('on');
    for (const answer of [true, undefined, null, 0, '', 'false', {}, Promise.resolve(false)]) {
      expect(await certificateHolds(records(where, () => answer).r, certificate), String(answer)).toBe(false);
    }
  });
  test('what `another` writes into its argument does not reach the check', async () => {
    const { certificate, where } = await made('on');
    const changed = { ...certificate, id: SWITCH_ID };
    const { r } = records(where, (c) => {
      c.id = ID;
      return false;
    });
    expect(await certificateHolds(r, changed)).toBe(false);
  });
  test('an `another` that throws is a no', async () => {
    const { certificate, where } = await made('on');
    const { r } = records(where, () => {
      throw new Error('boom');
    });
    await expect(certificateHolds(r, certificate)).resolves.toBe(false);
  });
});

describe('a certificate that does not hold', () => {
  test('a value of another shape is a no, `another` is not asked and no accessor is called', async () => {
    const { certificate, where } = await made('on');
    let calls = 0;
    const accessor = { ...certificate };
    Object.defineProperty(accessor, 'id', { enumerable: true, get: () => (calls++, ID) });
    class Box {
      constructor() {
        Object.assign(this, certificate);
      }
    }
    const without: Record<string, unknown> = { ...certificate };
    delete without['signature'];
    const { r, asked } = records(where);
    for (const value of [null, undefined, 0, 'x', true, [], [certificate], {}, () => 0, { ...certificate, extra: 1 }, without, { ...certificate, id: [ID] }, accessor, new Box()]) {
      await expect(certificateHolds(r, value), String(value)).resolves.toBe(false);
    }
    expect(asked).toEqual([]);
    expect(calls).toBe(0);
  });
  test('a changed signature, another host, another project, no key: a no', async () => {
    for (const mode of ['on', 'off'] as const) {
      const { certificate, where } = await made(mode);
      expect(await certificateHolds(records(where).r, { ...certificate, signature: bump(certificate.signature) }), mode).toBe(false);
      for (const over of [{ hostname: 'other.example.test' }, { project: 'made-up-quarry' }, { keys: [] }, { timeZone: 'Nowhere/Nothing' }]) {
        expect(await certificateHolds(records({ ...where, ...over }).r, certificate), `${mode} ${JSON.stringify(over)}`).toBe(false);
      }
    }
  });
  test('records of another shape are a no and not a rejection', async () => {
    const { certificate, where } = await made('on');
    const throwing = Object.defineProperty({ another: () => false }, 'where', { enumerable: true, get: () => { throw new Error('boom'); } });
    for (const r of [undefined, {}, { where }, { another: () => false }, { where, another: false }, { where: null, another: () => false }, throwing]) {
      await expect(certificateHolds(r as unknown as CertificateRecords, certificate)).resolves.toBe(false);
    }
  });
});
