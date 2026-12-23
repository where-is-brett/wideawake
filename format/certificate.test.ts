import { certificateFault, certificateOf } from './certificate.js';
import { base64urlEncode, certJson, challengeOfJson, fingerprint, switchJson } from './contract.js';
import { madeUpKey, nodeVerifyDerForTest, nodeVerifyRawForTest, rawToDer, signRaw } from './test-p256.ts';
import type { MadeUpKey } from './test-p256.ts';

// The shared check of a session's certificate, on a made-up project whose day is neither UTC's nor the host's.
// Every key is made here, held in memory and never written anywhere.
const PROJECT = 'made-up-orchard';
const HOST = 'orchard.example.test';
const ZONE = 'Pacific/Honolulu';
/** 05:00 on 15 March in UTC is 19:00 on 14 March in the zone. */
const FROM = '2031-03-15T05:00:00Z';
const DAY_THERE = '2031-03-14';
const DAY_IN_UTC = '2031-03-15';

const utf8 = (s: string) => new TextEncoder().encode(s);
const b64 = (b: Uint8Array) => base64urlEncode(b);
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));
const CRYPTO = { sha256, verifyDer: nodeVerifyDerForTest, verifyRaw: nodeVerifyRawForTest };
const at = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
/** An id of the shape the contract takes: 26 characters. */
const ID = '0123456789ABCDEFGHJKMNPQRS';
const OTHER_ID = 'TVWXYZ0123456789ABCDEFGHJK';
const SWITCH_ID = 'MNPQRSTVWXYZ0123456789ABCD';

/** A base64url text with its sixth character changed (never the last, so it stays canonical). */
const bump = (s: string) => s.slice(0, 5) + (s[5] === 'A' ? 'B' : 'A') + s.slice(6);

type Cert = {
  id: string; mode: string; key: string; publicKey: string; from: string; until: string;
  authenticatorData: string; clientDataJSON: string; signature: string;
  deviceKey: string | null; deviceSignature: string | null; switch: string | null; switchFrom: string | null;
};
type Made = {
  mode: 'on' | 'off'; id?: string; project?: string; from?: string; until?: string; switchFrom?: string;
  publicKey?: string; passkey?: MadeUpKey;
};

async function assertionOver(passkey: MadeUpKey, text: string) {
  const challenge = await challengeOfJson(text, sha256);
  const authData = Uint8Array.from([...(await sha256(utf8(HOST))), 0x05, 0, 0, 0, 0]);
  const client = utf8(`{"type":"webauthn.get","challenge":"${b64(challenge)}","origin":"https://${HOST}","crossOrigin":false}`);
  const raw = await signRaw(passkey, Uint8Array.from([...authData, ...(await sha256(client))]));
  return { authenticatorData: b64(authData), clientDataJSON: b64(client), signature: b64(rawToDer(raw)) };
}

/** A certificate signed for genuinely over whatever values are given, so one rule at a time can be broken. */
async function made(o: Made) {
  const passkey = o.passkey ?? (await madeUpKey());
  const device = await madeUpKey();
  const id = o.id ?? ID;
  const project = o.project ?? PROJECT;
  const from = o.from ?? FROM;
  const publicKey = o.publicKey ?? b64((await madeUpKey()).raw65);
  const key = await fingerprint(passkey.spki, sha256);
  let certificate: Cert;
  if (o.mode === 'on') {
    const until = o.until ?? at(Date.parse(FROM) + 3_600_000);
    const a = await assertionOver(passkey, certJson({ session: id, project, mode: 'on', publicKey, from, until }));
    certificate = { id, mode: 'on', key, publicKey, from, until, ...a, deviceKey: null, deviceSignature: null, switch: null, switchFrom: null };
  } else {
    const switchFrom = o.switchFrom ?? at(Date.parse(FROM) - 600_000);
    const deviceKey = b64(device.raw65);
    const a = await assertionOver(passkey, switchJson({ switch: SWITCH_ID, project, to: 'off', deviceKey, from: switchFrom }));
    const deviceSignature = b64(await signRaw(device, utf8(certJson({ session: id, project, mode: 'off', publicKey, from, until: '-' }))));
    certificate = { id, mode: 'off', key, publicKey, from, until: '-', ...a, deviceKey, deviceSignature, switch: SWITCH_ID, switchFrom };
  }
  const where = { project, hostname: HOST, keys: [{ spki: b64(passkey.spki), from: '2030-01-01', until: null }] as unknown, timeZone: ZONE };
  return { certificate, where, passkey };
}

const on = (o: Omit<Made, 'mode'> = {}) => made({ mode: 'on', ...o });
const off = (o: Omit<Made, 'mode'> = {}) => made({ mode: 'off', ...o });
/** The crypto is the real one only when no third argument is given: a given `undefined` must arrive as itself. */
const fault = (certificate: unknown, where: unknown, ...c: unknown[]) => certificateFault(certificate, where, c.length === 0 ? CRYPTO : c[0]);

/** Two keys, the first retired on `day` and the second in use from it. */
async function retirement(day: string) {
  const k1 = await madeUpKey();
  const k2 = await madeUpKey();
  const keys = [
    { spki: b64(k1.spki), from: '2030-01-01', until: day },
    { spki: b64(k2.spki), from: day, until: null },
  ];
  return { k1, k2, keys };
}

describe('a good certificate', () => {
  test('on and off: no fault, and the copy holds the same values in a new object', async () => {
    for (const w of [await on(), await off()]) {
      expect(await fault(w.certificate, w.where)).toBeNull();
      const copy = certificateOf(w.certificate);
      expect(copy).toEqual(w.certificate);
      expect(copy).not.toBe(w.certificate);
    }
  });
  test('an object with no prototype is taken, for each argument', async () => {
    const w = await on();
    const bare = (o: object) => Object.assign(Object.create(null), o);
    expect(certificateOf(bare(w.certificate))).toEqual(w.certificate);
    expect(await fault(bare(w.certificate), bare(w.where), bare(CRYPTO))).toBeNull();
  });
  test('nothing is cached: three calls make three verifications', async () => {
    const w = await off();
    let der = 0;
    let raw = 0;
    const counting = {
      sha256,
      verifyDer: async (k: Uint8Array, s: Uint8Array, m: Uint8Array) => (der++, nodeVerifyDerForTest(k, s, m)),
      verifyRaw: async (k: Uint8Array, s: Uint8Array, m: Uint8Array) => (raw++, nodeVerifyRawForTest(k, s, m)),
    };
    for (let i = 0; i < 3; i++) expect(await fault(w.certificate, w.where, counting)).toBeNull();
    expect([der, raw]).toEqual([3, 3]);
  });
  test('each value is read before the first wait: changing an argument during the check changes nothing', async () => {
    const w = await off();
    const certificate = { ...w.certificate };
    const where = { ...w.where };
    const c = {
      ...CRYPTO,
      sha256: async (b: Uint8Array) => {
        certificate.publicKey = 'x';
        certificate.deviceSignature = 'x';
        where.hostname = 'x';
        where.project = 'x';
        c.verifyDer = async () => false;
        return sha256(b);
      },
    };
    expect(await fault(certificate, where, c)).toBeNull();
  });
});

describe('the shape', () => {
  async function refused(w: { certificate: Cert; where: unknown }, over: Record<string, unknown>) {
    const changed = { ...w.certificate, ...over };
    expect(certificateOf(changed), JSON.stringify(over)).toBeNull();
    expect(await fault(changed, w.where), JSON.stringify(over)).toBe('signature');
  }
  test('each field, on', async () => {
    const w = await on();
    for (const over of [
      { id: ID.slice(1) }, { id: 7 }, { mode: 'On' }, { key: 'short' }, { publicKey: w.certificate.publicKey.slice(1) },
      { publicKey: 'BA' + 'A'.repeat(84) + 'B' }, { from: '2031-03-15 05:00:00' }, { from: null }, { until: '-' }, { until: null },
      { authenticatorData: 'A'.repeat(48) }, { clientDataJSON: '' }, { signature: 'A'.repeat(7) }, { signature: '!'.repeat(8) },
      { deviceKey: w.certificate.publicKey }, { deviceSignature: 'A'.repeat(86) }, { switch: SWITCH_ID }, { switchFrom: FROM },
    ]) await refused(w, over);
  });
  test('each field, off', async () => {
    const w = await off();
    for (const over of [
      { until: FROM }, { deviceKey: null }, { deviceKey: 'x' }, { deviceSignature: null }, { deviceSignature: 'A'.repeat(85) },
      { switch: null }, { switch: 'x' }, { switchFrom: null }, { switchFrom: 'x' },
    ]) await refused(w, over);
  });
  test('a text that is an array holding the good value', async () => {
    // A pattern takes such an array for its one element, so each of these fields must be asked whether it is a string.
    for (const [w, fields] of [[await on(), ['id', 'key', 'from', 'until']], [await off(), ['from', 'switch', 'switchFrom']]] as const) {
      for (const k of fields) await refused(w, { [k]: [w.certificate[k]] });
    }
  });
  test('a rule of the shape alone, over values signed for genuinely', async () => {
    for (const w of [await on({ id: 'not-an-id' }), await off({ id: 'not-an-id' })]) expect(await fault(w.certificate, w.where)).toBe('signature');
    const w = await on({ publicKey: 'not-a-key' });
    expect(await fault(w.certificate, w.where)).toBe('signature');
  });
  test('a mode that is neither, over the fields of an off certificate', async () => {
    const w = await off();
    for (const mode of ['maybe', 'Off', '', null]) {
      expect(certificateOf({ ...w.certificate, mode }), String(mode)).toBeNull();
      expect(await fault({ ...w.certificate, mode }, w.where), String(mode)).toBe('signature');
    }
  });
  test('a public key of the right length that does not begin as one', async () => {
    const w = await on();
    // 87 characters are 65 bytes, but the first of these is 0 and not 4.
    expect(certificateOf({ ...w.certificate, publicKey: 'A'.repeat(87) })).toBeNull();
  });
  test('a value is read through its descriptor, so a proxy is never asked for it', async () => {
    const w = await on();
    let asked = 0;
    const watched = <T extends object>(o: T) => new Proxy(o, { get: (t, k, r) => (asked++, Reflect.get(t, k, r)) });
    expect(certificateOf(watched(w.certificate))).toEqual(w.certificate);
    expect(asked).toBe(0);
  });
  test('the bounds of the three texts of the assertion', async () => {
    const { certificate } = await on();
    const of = (over: Partial<Cert>) => certificateOf({ ...certificate, ...over });
    for (const over of [
      { authenticatorData: 'A'.repeat(50) }, { authenticatorData: 'A'.repeat(1400) }, { clientDataJSON: 'AA' }, { clientDataJSON: 'A'.repeat(4000) },
      { signature: 'A'.repeat(8) }, { signature: 'A'.repeat(96) },
    ]) expect(of(over)).not.toBeNull();
    for (const over of [{ authenticatorData: 'A'.repeat(1402) }, { clientDataJSON: 'A'.repeat(4002) }, { signature: 'A'.repeat(98) }]) expect(of(over)).toBeNull();
  });
});

describe('the names and the times: signature', () => {
  test('a project that is empty, signed for genuinely', async () => {
    for (const w of [await on({ project: '' }), await off({ project: '' })]) expect(await fault(w.certificate, w.where)).toBe('signature');
  });
  test('a project or a hostname that is empty or not a string', async () => {
    const w = await on();
    for (const v of ['', null, undefined, 7, {}, [PROJECT]]) {
      expect(await fault(w.certificate, { ...w.where, project: v })).toBe('signature');
      expect(await fault(w.certificate, { ...w.where, hostname: v })).toBe('signature');
    }
  });
  test('on, twelve hours is taken and a second more is not; an end at the start is not', async () => {
    const whole = await on({ until: at(Date.parse(FROM) + 43_200_000) });
    expect(await fault(whole.certificate, whole.where)).toBeNull();
    for (const until of [at(Date.parse(FROM) + 43_201_000), FROM]) {
      const w = await on({ until });
      expect(await fault(w.certificate, w.where), until).toBe('signature');
    }
  });
  test('a time of the shape that is no time', async () => {
    for (const w of [await off({ from: '2031-03-15T24:00:00Z' }), await off({ switchFrom: '2031-03-14T24:00:00Z' })]) {
      expect(await fault(w.certificate, w.where)).toBe('signature');
    }
  });
  test('off, a start before its switch; a start at its switch is taken', async () => {
    const equal = await off({ switchFrom: FROM });
    expect(await fault(equal.certificate, equal.where)).toBeNull();
    const w = await off({ switchFrom: at(Date.parse(FROM) + 1000) });
    expect(await fault(w.certificate, w.where)).toBe('signature');
  });
});

describe('the key in use on the day the certificate begins: retired-key', () => {
  test('no key, no list, two keys in use, another key, or another fingerprint', async () => {
    for (const w of [await on(), await off()]) {
      const other = { spki: b64((await madeUpKey()).spki), from: '2030-01-01', until: null };
      const mine = w.where.keys as object[];
      for (const keys of [[], null, undefined, 'x', {}, [...mine, other], [other]]) {
        expect(await fault(w.certificate, { ...w.where, keys })).toBe('retired-key');
      }
      expect(await fault({ ...w.certificate, key: 'abcdefghij234567abcd' }, w.where)).toBe('retired-key');
    }
  });
  test('retired on the day the certificate begins, in the zone: the old key no longer, the new one does', async () => {
    const { k1, k2, keys } = await retirement(DAY_THERE);
    const old = await on({ passkey: k1 });
    const next = await on({ passkey: k2 });
    expect(await fault(old.certificate, { ...old.where, keys })).toBe('retired-key');
    expect(await fault(next.certificate, { ...next.where, keys })).toBeNull();
  });
  test('retired the day after it begins in the zone (the day it begins in UTC): the old key still', async () => {
    const { k1, k2, keys } = await retirement(DAY_IN_UTC);
    const old = await on({ passkey: k1 });
    const next = await on({ passkey: k2 });
    expect(await fault(old.certificate, { ...old.where, keys })).toBeNull();
    expect(await fault(next.certificate, { ...next.where, keys })).toBe('retired-key');
    expect(await fault(old.certificate, { ...old.where, keys, timeZone: 'UTC' })).toBe('retired-key');
  });
  test('off, the day is the start of the certificate and not of its switch', async () => {
    const { k1, keys } = await retirement(DAY_THERE);
    // The switch is at 23:55 on the 13th in the zone, the certificate at 00:05 on the 14th.
    const w = await off({ passkey: k1, switchFrom: '2031-03-14T09:55:00Z', from: '2031-03-14T10:05:00Z' });
    expect(await fault(w.certificate, { ...w.where, keys })).toBe('retired-key');
  });
  test('a zone that is no zone', async () => {
    const w = await on();
    for (const timeZone of ['Nowhere/Nothing', '', '+10:00', null, undefined, 7, {}]) {
      expect(await fault(w.certificate, { ...w.where, timeZone }), String(timeZone)).toBe('retired-key');
    }
  });
  test('a hasher that throws or gives no digest', async () => {
    const w = await on();
    for (const bad of [async () => { throw new Error('boom'); }, async () => new Uint8Array(31), async () => new Uint8Array(32), async () => 'x']) {
      expect(await fault(w.certificate, w.where, { ...CRYPTO, sha256: bad })).toBe('retired-key');
    }
  });
});

describe('the signatures: signature', () => {
  test('on: each signed value changed, or the host or project it is checked against', async () => {
    const w = await on();
    const c = w.certificate;
    for (const over of [
      { id: OTHER_ID }, { publicKey: b64((await madeUpKey()).raw65) }, { from: at(Date.parse(FROM) + 1000) }, { until: at(Date.parse(FROM) + 1000) },
      { signature: bump(c.signature) }, { clientDataJSON: bump(c.clientDataJSON) }, { authenticatorData: bump(c.authenticatorData) },
    ]) expect(await fault({ ...c, ...over }, w.where), JSON.stringify(over)).toBe('signature');
    expect(await fault(c, { ...w.where, hostname: 'other.example.test' })).toBe('signature');
    expect(await fault(c, { ...w.where, project: 'made-up-quarry' })).toBe('signature');
  });
  test('off: each value of the switch or of the certificate changed', async () => {
    const w = await off();
    const c = w.certificate;
    const another = b64((await madeUpKey()).raw65);
    for (const over of [
      { id: OTHER_ID }, { publicKey: another }, { from: at(Date.parse(FROM) + 1000) }, { switch: OTHER_ID }, { deviceKey: another },
      { switchFrom: at(Date.parse(FROM) - 599_000) }, { signature: bump(c.signature) }, { deviceSignature: bump(c.deviceSignature as string) },
    ]) expect(await fault({ ...c, ...over }, w.where), JSON.stringify(over)).toBe('signature');
    expect(await fault(c, { ...w.where, hostname: 'other.example.test' })).toBe('signature');
    expect(await fault(c, { ...w.where, project: 'made-up-quarry' })).toBe('signature');
  });
  test('a verifier that throws, or answers anything but true', async () => {
    const w = await on();
    const o = await off();
    for (const bad of [async () => { throw new Error('boom'); }, async () => false, async () => 1, async () => 'yes']) {
      expect(await fault(w.certificate, w.where, { ...CRYPTO, verifyDer: bad })).toBe('signature');
      expect(await fault(o.certificate, o.where, { ...CRYPTO, verifyDer: bad })).toBe('signature');
      expect(await fault(o.certificate, o.where, { ...CRYPTO, verifyRaw: bad })).toBe('signature');
    }
  });
  test('a hasher that throws after the fingerprint', async () => {
    const w = await on();
    let calls = 0;
    const second = async (b: Uint8Array) => {
      if (++calls === 2) throw new Error('boom');
      return sha256(b);
    };
    expect(await fault(w.certificate, w.where, { ...CRYPTO, sha256: second })).toBe('signature');
  });
});

describe('two rules broken at once: the earlier gives the reason', () => {
  test('the names and times before the key', async () => {
    const w = await on({ until: at(Date.parse(FROM) + 43_201_000) });
    expect(await fault(w.certificate, { ...w.where, keys: [] })).toBe('signature');
    const good = await on();
    expect(await fault(good.certificate, { ...good.where, project: 7, keys: [], timeZone: 7 })).toBe('signature');
    expect(await fault(good.certificate, { ...good.where, hostname: null, keys: [] })).toBe('signature');
    expect(await fault(good.certificate, { ...good.where, hostname: '', keys: [] })).toBe('signature');
  });
  test('the key before the signatures', async () => {
    const w = await on();
    expect(await fault(w.certificate, { ...w.where, keys: [], hostname: 'other.example.test' })).toBe('retired-key');
    expect(await fault({ ...w.certificate, signature: bump(w.certificate.signature) }, { ...w.where, timeZone: 'Nowhere/Nothing' })).toBe('retired-key');
  });
});

describe('each argument of another shape is refused, and nothing is called or thrown', () => {
  class Box {
    constructor(o: object) {
      Object.assign(this, o);
    }
  }
  const trapped = () =>
    new Proxy({}, { getPrototypeOf() { throw new Error('boom'); }, ownKeys() { throw new Error('boom'); } });
  const revoked = () => {
    const r = Proxy.revocable({}, {});
    r.revoke();
    return r.proxy;
  };

  async function arguments_() {
    const w = await off();
    const good: Record<string, object> = { certificate: w.certificate, where: w.where, crypto: CRYPTO };
    const call = (name: string, value: unknown) => {
      const a = { ...good, [name]: value } as Record<string, unknown>;
      return fault(a.certificate, a.where, a.crypto);
    };
    return { good, call };
  }

  for (const name of ['certificate', 'where', 'crypto']) {
    test(name, async () => {
      const { good, call } = await arguments_();
      const value = good[name] as Record<string, unknown>;
      const refused = async (other: unknown, what: string) => {
        expect(await call(name, other), what).toBe('signature');
        if (name === 'certificate') expect(certificateOf(other), what).toBeNull();
      };
      for (const other of [null, undefined, 0, 'x', true, [], () => 0]) await refused(other, String(other));
      for (const k of Object.keys(value)) {
        let calls = 0;
        const accessor = { ...value };
        Object.defineProperty(accessor, k, { enumerable: true, get() { calls++; return value[k]; } });
        await refused(accessor, `${k} by an accessor`);
        expect(calls, k).toBe(0);
        const without = { ...value };
        delete without[k];
        await refused(without, `${k} missing`);
        await refused({ ...without, other: value[k] }, `${k} under another name`);
        const hidden = { ...value };
        Object.defineProperty(hidden, k, { enumerable: false, value: value[k] });
        await refused(hidden, `${k} not enumerable`);
      }
      await refused({ ...value, extra: 1 }, 'an extra key');
      await refused({ ...value, [Symbol('extra')]: 1 }, 'an extra symbol key');
      await refused(new Box(value), 'a class instance');
      await refused(Object.assign(Object.create({ inherited: 1 }), value), 'another prototype');
      await refused(trapped(), 'a proxy that throws');
      await refused(revoked(), 'a revoked proxy');
    });
  }
  test('a function of the crypto that is not a function', async () => {
    const w = await on();
    for (const k of Object.keys(CRYPTO)) expect(await fault(w.certificate, w.where, { ...CRYPTO, [k]: 'x' }), k).toBe('signature');
  });
  test('a key entry is read once, so an accessor cannot answer twice', async () => {
    const w = await on();
    const real = (w.where.keys as { spki: string }[])[0]!.spki;
    const other = b64((await madeUpKey()).spki);
    let reads = 0;
    const entry = { from: '2030-01-01', until: null };
    Object.defineProperty(entry, 'spki', { enumerable: true, get() { reads++; return reads === 1 ? other : real; } });
    expect(await fault(w.certificate, { ...w.where, keys: [entry] })).toBe('retired-key');
    expect(reads).toBe(1);
  });
});
