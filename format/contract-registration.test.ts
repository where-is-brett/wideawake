import { ASSERTION_FAILS, base64urlEncode, checkRegistration, readRegistration } from './contract.js';
import { webcryptoSha256 } from '../site/src/passkey.ts';
import { madeUpKey } from './test-p256.ts';
import { fakeCredentials } from '../site/test/fake-authenticator.ts';

const utf8 = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));
const filled = (n: number, v: number) => new Uint8Array(n).fill(v);

const HOST = 'dash.example.test';
const RP_HASH = filled(32, 0x11);
const CRED_ID = filled(16, 0x22);

type Parts = {
  mapHead?: number[];
  entries?: number[][];
  lengthHead?: (n: number) => number[];
  after?: number[];
  rpIdHash?: Uint8Array;
  flags?: number;
  signCount?: Uint8Array;
  idLength?: number[];
  id?: Uint8Array;
  cose?: Uint8Array;
  afterCose?: number[];
};

const goodX = filled(32, 0x33);
const goodY = filled(32, 0x44);
const coseOf = (o: { head?: number[]; kty?: number[]; alg?: number[]; crv?: number[]; x?: Uint8Array; xHead?: number[]; y?: number[]; extra?: number[] } = {}) =>
  cat(
    o.head ?? [0xa5],
    o.kty ?? [0x01, 0x02],
    o.alg ?? [0x03, 0x26],
    o.crv ?? [0x20, 0x01],
    [0x21],
    o.xHead ?? [0x58, 0x20],
    o.x ?? goodX,
    [0x22],
    o.y ?? [0x58, 0x20, ...goodY],
    o.extra ?? [],
  );

// The bytes from parts, so each vector differs from the good one in exactly one place.
function build(p: Parts = {}): Uint8Array {
  const id = p.id ?? CRED_ID;
  const authData = cat(
    p.rpIdHash ?? RP_HASH,
    [p.flags ?? 0x45],
    p.signCount ?? new Uint8Array(4),
    new Uint8Array(16),
    p.idLength ?? [id.length >> 8, id.length & 0xff],
    id,
    p.cose ?? coseOf(),
    p.afterCose ?? [],
  );
  const lengthHead = (p.lengthHead ?? ((n: number) => (n < 256 ? [0x58, n] : [0x59, n >> 8, n & 0xff])))(authData.length);
  const entries = p.entries ?? [
    [0x63, ...utf8('fmt'), 0x64, ...utf8('none')],
    [0x67, ...utf8('attStmt'), 0xa0],
    [0x68, ...utf8('authData'), ...lengthHead, ...authData],
  ];
  return cat(p.mapHead ?? [0xa3], ...entries, p.after ?? []);
}

// Entries with the length head and data replaced where authData's own entry is built from its pieces.
const entryAuthData = (head: number[], data: Uint8Array) => [0x68, ...utf8('authData'), ...head, ...data];
const fmtNone = [0x63, ...utf8('fmt'), 0x64, ...utf8('none')];
const attEmpty = [0x67, ...utf8('attStmt'), 0xa0];
const goodAuth = () => {
  const b = build();
  return b.subarray(28 + 2);
};

describe('readRegistration', () => {
  test('the good vector is what the fake authenticator makes, byte for byte', async () => {
    const key = await madeUpKey();
    const made = await fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key }).create({ publicKey: { challenge: new Uint8Array(32), rp: { id: HOST } } });
    const bytes = new Uint8Array(made.response.attestationObject);
    const authData = bytes.subarray(30);
    const id = authData.slice(55, 71);
    const rpIdHash = authData.slice(0, 32);
    const mine = build({ rpIdHash, id, cose: coseOf({ x: key.raw65.slice(1, 33), y: [0x58, 0x20, ...key.raw65.slice(33, 65)] }) });
    expect(Array.from(mine)).toEqual(Array.from(bytes));
  });

  test('the one shape is read: the key and a copy of authData', async () => {
    const key = await madeUpKey();
    const x = key.raw65.slice(1, 33);
    const y = key.raw65.slice(33, 65);
    const input = build({ cose: coseOf({ x, y: [0x58, 0x20, ...y] }) });
    const want = Uint8Array.from(input.subarray(30));
    const got = readRegistration(input);
    expect(got).not.toBeNull();
    expect(Array.from(got!.spki)).toEqual(Array.from(key.spki));
    expect(Array.from(got!.authData)).toEqual(Array.from(want));
    const authBefore = Uint8Array.from(got!.authData);
    const spkiBefore = Uint8Array.from(got!.spki);
    input.fill(0xff);
    expect(Array.from(got!.authData)).toEqual(Array.from(authBefore));
    expect(Array.from(got!.spki)).toEqual(Array.from(spkiBefore));
  });

  test('a credential id of 200 bytes, with a two-byte length, is read', () => {
    expect(readRegistration(build({ id: filled(200, 0x55) }))).not.toBeNull();
  });

  test('ids of 1 and 1023 bytes are read', () => {
    expect(readRegistration(build({ id: filled(1, 0x55) }))).not.toBeNull();
    expect(readRegistration(build({ id: filled(1023, 0x55) }))).not.toBeNull();
  });

  test('BE and BS, UP and UV are not read here', () => {
    expect(readRegistration(build({ flags: 0x40 }))).not.toBeNull();
    expect(readRegistration(build({ flags: 0x5d }))).not.toBeNull();
  });

  describe('every other shape is null', () => {
    const auth = () => goodAuth();
    const cases: [string, () => Uint8Array][] = [
      ['a map of 4 entries', () => build({ mapHead: [0xa4] })],
      ['authData first (the diagram order)', () => build({ entries: [entryAuthData([0x58, auth().length], auth()), fmtNone, attEmpty] })],
      ['fmt "packed"', () => build({ entries: [[0x63, ...utf8('fmt'), 0x66, ...utf8('packed')], attEmpty, entryAuthData([0x58, auth().length], auth())] })],
      ['attStmt { alg: -7 }', () => build({ entries: [fmtNone, [0x67, ...utf8('attStmt'), 0xa1, 0x63, ...utf8('alg'), 0x26], entryAuthData([0x58, auth().length], auth())] })],
      ['a length under 24 in two bytes (58 17)', () => build({ lengthHead: () => [0x58, 0x17] })],
      ['a length under 256 in three bytes (59 00 94)', () => build({ lengthHead: (n) => [0x59, n >> 8, n & 0xff] })],
      ['an indefinite byte string (5F)', () => build({ lengthHead: (n) => [0x5f, 0x58, n], after: [0xff] })],
      ['a byte after the map', () => build({ after: [0x00] })],
      ['authData length one more than present', () => build({ lengthHead: (n) => [0x58, n + 1] })],
      ['authData length one less', () => build({ lengthHead: (n) => [0x58, n - 1] })],
      ['AT clear', () => build({ flags: 0x05 })],
      ['ED set', () => build({ flags: 0xc5 })],
      ['a credential id length of 0', () => build({ id: new Uint8Array(0) })],
      ['a credential id length of 1024', () => build({ id: filled(1024, 0x55) })],
      ['a COSE map of 6 entries', () => build({ cose: coseOf({ head: [0xa6], extra: [0x23, 0x00] }) })],
      ['alg -8', () => build({ cose: coseOf({ alg: [0x03, 0x27] }) })],
      ['kty 1', () => build({ cose: coseOf({ kty: [0x01, 0x01] }) })],
      ['crv 2', () => build({ cose: coseOf({ crv: [0x20, 0x02] }) })],
      ['x of 31 bytes', () => build({ cose: coseOf({ xHead: [0x58, 0x1f], x: filled(31, 0x33) }) })],
      ['y given as F5', () => build({ cose: coseOf({ y: [0xf5] }) })],
      ['a byte after the COSE key inside authData', () => build({ afterCose: [0x00] })],
    ];
    test.each(cases)('%s', (_name, make) => {
      expect(readRegistration(make())).toBeNull();
    });
  });

  test('anything but a real Uint8Array is null, and nothing throws', () => {
    const good = build();
    const throwing = new Proxy(good, {
      get(target, key) {
        if (key === 'length') throw new Error('no length');
        return Reflect.get(target, key, target);
      },
    });
    const fakeTag = { [Symbol.toStringTag]: 'Uint8Array', length: good.length };
    const inputs: unknown[] = [
      'a string',
      Array.from(good),
      new Uint16Array(good.buffer.slice(0, 2 * Math.floor(good.length / 2))),
      new DataView(good.buffer.slice(0)),
      fakeTag,
      throwing,
      undefined,
    ];
    for (const input of inputs) expect(readRegistration(input as Uint8Array)).toBeNull();
  });

  describe('a real Uint8Array is read by its own bytes, never by its iterator', () => {
    const iterating = (target: Uint8Array, bytes: Uint8Array) => {
      Object.defineProperty(target, Symbol.iterator, {
        value: function* () {
          yield* bytes;
        },
      });
      return target;
    };

    test('178 bytes of 0xEE with an own iterator yielding the good bytes is null', () => {
      const good = build();
      const junk = iterating(new Uint8Array(good.length).fill(0xee), good);
      expect(readRegistration(junk)).toBeNull();
    });

    test('a 3-byte subclass whose iterator yields the good bytes is null', () => {
      const good = build();
      class Sub extends Uint8Array {
        *[Symbol.iterator](): ArrayIterator<number> {
          yield* good;
          return undefined;
        }
      }
      expect(readRegistration(new Sub(3))).toBeNull();
    });

    test('the iterator is never called, even a long one: null', () => {
      let called = false;
      const watched = new Uint8Array(1);
      Object.defineProperty(watched, Symbol.iterator, {
        value: function* () {
          called = true;
          yield* build();
          for (let i = 0; i < 10_000; i++) yield 0;
        },
      });
      expect(readRegistration(watched)).toBeNull();
      expect(called).toBe(false);
    });
  });
});

describe('checkRegistration', () => {
  const ORIGIN = `https://${HOST}`;
  const challenge = () => Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  type Fields = { clientDataJSON: string; attestationObject: string; spki: string | null };
  type Want = { hostname: string; challenge: Uint8Array };
  type Opts = Parameters<typeof fakeCredentials>[0];

  async function made(over: Partial<Opts> = {}, ch: Uint8Array = challenge(), rpId: string | undefined = undefined) {
    const key = over.key ?? (await madeUpKey());
    const fake = fakeCredentials({ hostname: HOST, origin: ORIGIN, key, ...over });
    const out = await fake.create({ publicKey: { challenge: ch, rp: rpId === undefined ? undefined : { id: rpId } } });
    const r: Fields = {
      clientDataJSON: base64urlEncode(new Uint8Array(out.response.clientDataJSON)),
      attestationObject: base64urlEncode(new Uint8Array(out.response.attestationObject)),
      spki: out.response.getPublicKey === undefined ? null : base64urlEncode(new Uint8Array(out.response.getPublicKey())),
    };
    const want: Want = { hostname: HOST, challenge: ch };
    return { r, want, key };
  }
  const check = (r: unknown, want: unknown) => checkRegistration(r as Fields, want as Want, webcryptoSha256);
  const withClient = (r: Fields, bytes: Uint8Array): Fields => ({ ...r, clientDataJSON: base64urlEncode(bytes) });

  test('a good registration gives its key, with getPublicKey\'s key or with none', async () => {
    const { r, want, key } = await made();
    const a = await check(r, want);
    expect(a.ok).toBe(true);
    expect(a.ok && Array.from(a.spki)).toEqual(Array.from(key.spki));
    const b = await check({ ...r, spki: null }, want);
    expect(b.ok).toBe(true);
    expect(b.ok && Array.from(b.spki)).toEqual(Array.from(key.spki));
  });

  describe('each check refuses with its reason', () => {
    const cases: [string, string, () => Promise<{ r: unknown; want: unknown }>][] = [
      ['a field a number', 'encoding', async () => { const m = await made(); return { r: { ...m.r, clientDataJSON: 5 }, want: m.want }; }],
      ['spki 5', 'encoding', async () => { const m = await made(); return { r: { ...m.r, spki: 5 }, want: m.want }; }],
      ['client data not JSON', 'encoding', async () => { const m = await made(); return { r: withClient(m.r, utf8('{nope')), want: m.want }; }],
      ['client data not UTF-8', 'encoding', async () => { const m = await made(); return { r: withClient(m.r, Uint8Array.from([0x7b, 0xff, 0xfe, 0x7d])), want: m.want }; }],
      ['client data an array', 'encoding', async () => { const m = await made(); return { r: withClient(m.r, utf8('[]')), want: m.want }; }],
      ['padding in attestationObject', 'encoding', async () => { const m = await made(); return { r: { ...m.r, attestationObject: m.r.attestationObject + '=' }, want: m.want }; }],
      ['type webauthn.get', 'type', async () => made({ type: 'webauthn.get' })],
      ['another challenge', 'challenge', async () => made({ challengeOverride: filled(32, 9) })],
      ['want.challenge of 31 bytes', 'challenge', async () => { const m = await made(); return { r: m.r, want: { ...m.want, challenge: challenge().slice(0, 31) } }; }],
      ['want.challenge a plain array', 'challenge', async () => { const m = await made(); return { r: m.r, want: { ...m.want, challenge: Array.from(challenge()) } }; }],
      ['want.challenge a Uint16Array', 'challenge', async () => { const m = await made(); return { r: m.r, want: { ...m.want, challenge: new Uint16Array(16) } }; }],
      ['origin over http', 'origin', async () => made({ origin: `http://${HOST}` })],
      ['another origin', 'origin', async () => made({ origin: 'https://other.example.test' })],
      ['crossOrigin true', 'cross-origin', async () => made({ crossOrigin: true })],
      ['another topOrigin', 'top-origin', async () => made({ topOrigin: 'https://other.example.test' })],
      ['attestation bytes cut by one', 'key', async () => { const m = await made(); return { r: { ...m.r, attestationObject: m.r.attestationObject.slice(0, -2) }, want: m.want }; }],
      ['a fake for another site, our origin', 'site-name', async () => { const m = await made({ hostname: 'other.example.test' }, challenge(), 'other.example.test'); return { r: m.r, want: { hostname: HOST, challenge: challenge() } }; }],
      ['user present false', 'user-present', async () => made({ userPresent: false })],
      ['user verified false', 'unlock-check', async () => made({ userVerified: false })],
      ['the page\'s spki another key\'s', 'key', async () => { const m = await made(); const other = await madeUpKey(); return { r: { ...m.r, spki: base64urlEncode(other.spki) }, want: m.want }; }],
      ['the page\'s spki with one byte changed', 'key', async () => {
        const m = await made();
        const bytes = Uint8Array.from(m.key.spki);
        bytes[90] ^= 1;
        return { r: { ...m.r, spki: base64urlEncode(bytes) }, want: m.want };
      }],
    ];
    test.each(cases)('%s', async (_n, reason, make) => {
      const { r, want } = await make();
      expect(await check(r, want)).toEqual({ ok: false, reason });
    });
  });

  describe('every reason is one of ASSERTION_FAILS, and nothing throws', () => {
    test('a sha256 that throws gives the step\'s reason', async () => {
      const { r, want } = await made();
      const got = await checkRegistration(r, want, async () => { throw new Error('boom'); });
      expect(got).toEqual({ ok: false, reason: 'site-name' });
      expect(ASSERTION_FAILS).toContain((got as { reason: string }).reason);
    });

    test('want null, r null, getters that throw', async () => {
      const { r, want } = await made();
      const boom = () => { throw new Error('getter'); };
      const badR = { get clientDataJSON() { return boom(); }, attestationObject: r.attestationObject, spki: r.spki };
      const badWant = { hostname: HOST, get challenge() { return boom(); } };
      for (const [a, b] of [[r, null], [null, want], [null, null], [badR, want], [r, badWant], [undefined, undefined]] as [unknown, unknown][]) {
        const got = await check(a, b);
        expect(got.ok).toBe(false);
        expect(ASSERTION_FAILS).toContain((got as { reason: string }).reason);
      }
      expect(await check(r, null)).toEqual({ ok: false, reason: 'encoding' });
    });
  });

  test('each field is read once', async () => {
    const { r, want } = await made();
    const reads: Record<string, number> = {};
    const counted = (o: object, names: string[]) => {
      const out = {};
      for (const n of names) {
        reads[n] = 0;
        Object.defineProperty(out, n, { enumerable: true, get() { reads[n]++; return (o as Record<string, unknown>)[n]; } });
      }
      return out;
    };
    const got = await check(counted(r, ['clientDataJSON', 'attestationObject', 'spki']), counted(want, ['hostname', 'challenge']));
    expect(got.ok).toBe(true);
    expect(reads).toEqual({ clientDataJSON: 1, attestationObject: 1, spki: 1, hostname: 1, challenge: 1 });
  });
});

describe('checkRegistration: reasons pinned', () => {
  const ORIGIN = `https://${HOST}`;
  const challenge = () => Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  type Fields = { clientDataJSON: string; attestationObject: string; spki: string | null };
  type Want = { hostname: string; challenge: Uint8Array };
  type Opts = Parameters<typeof fakeCredentials>[0];

  async function made(over: Partial<Opts> = {}) {
    const key = await madeUpKey();
    const fake = fakeCredentials({ hostname: HOST, origin: ORIGIN, key, ...over });
    const out = await fake.create({ publicKey: { challenge: challenge(), rp: undefined } });
    const r: Fields = {
      clientDataJSON: base64urlEncode(new Uint8Array(out.response.clientDataJSON)),
      attestationObject: base64urlEncode(new Uint8Array(out.response.attestationObject)),
      spki: out.response.getPublicKey === undefined ? null : base64urlEncode(new Uint8Array(out.response.getPublicKey())),
    };
    const want: Want = { hostname: HOST, challenge: challenge() };
    return { r, want, key };
  }
  const check = (r: unknown, want: unknown, sha: unknown = webcryptoSha256) => checkRegistration(r as Fields, want as Want, sha as typeof webcryptoSha256);
  const boom = () => { throw new Error('getter'); };

  test('want null is encoding', async () => {
    const { r } = await made();
    expect(await check(r, null)).toEqual({ ok: false, reason: 'encoding' });
  });
  test('r null is encoding', async () => {
    const { want } = await made();
    expect(await check(null, want)).toEqual({ ok: false, reason: 'encoding' });
  });
  test.each(['clientDataJSON', 'attestationObject', 'spki'] as const)('a throwing getter on r.%s is encoding', async (name) => {
    const { r, want } = await made();
    const bad = { ...r };
    Object.defineProperty(bad, name, { enumerable: true, get: boom });
    expect(await check(bad, want)).toEqual({ ok: false, reason: 'encoding' });
  });
  test.each(['hostname', 'challenge'] as const)('a throwing getter on want.%s is encoding', async (name) => {
    const { r, want } = await made();
    const bad = { ...want };
    Object.defineProperty(bad, name, { enumerable: true, get: boom });
    expect(await check(r, bad)).toEqual({ ok: false, reason: 'encoding' });
  });

  test('a sha256 giving 31 bytes is site-name', async () => {
    const { r, want } = await made();
    expect(await check(r, want, async (bytes: Uint8Array) => (await webcryptoSha256(bytes)).slice(0, 31))).toEqual({ ok: false, reason: 'site-name' });
  });
  test('a sha256 throwing synchronously is site-name', async () => {
    const { r, want } = await made();
    expect(await check(r, want, () => { throw new Error('sync'); })).toEqual({ ok: false, reason: 'site-name' });
  });
  test('a sha256 that is not a function is site-name', async () => {
    const { r, want } = await made();
    expect(await check(r, want, 5)).toEqual({ ok: false, reason: 'site-name' });
  });

  test.each([
    ['a port', `https://${HOST}:443`],
    ['a trailing slash', `https://${HOST}/`],
    ['upper case', 'https://DASH.example.test'],
  ])('origin with %s is origin', async (_n, origin) => {
    const { r, want } = await made({ origin });
    expect(await check(r, want)).toEqual({ ok: false, reason: 'origin' });
  });

  test('client data starting with a BOM is encoding', async () => {
    const { r, want } = await made();
    const bytes = Uint8Array.from(Array.from(atob(r.clientDataJSON.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
    const withBom = cat([0xef, 0xbb, 0xbf], bytes);
    expect(await check({ ...r, clientDataJSON: base64urlEncode(withBom) }, want)).toEqual({ ok: false, reason: 'encoding' });
  });

  test('the page\'s spki empty is key', async () => {
    const { r, want } = await made();
    expect(await check({ ...r, spki: '' }, want)).toEqual({ ok: false, reason: 'key' });
  });
  test('the page\'s spki absent is encoding', async () => {
    const { r, want } = await made();
    const { spki: _gone, ...rest } = r;
    expect(await check(rest, want)).toEqual({ ok: false, reason: 'encoding' });
  });

  test('attestation one byte short is key', async () => {
    const { r, want } = await made();
    const bytes = Uint8Array.from(Array.from(atob(r.attestationObject.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
    expect(await check({ ...r, attestationObject: base64urlEncode(bytes.subarray(0, bytes.length - 1)) }, want)).toEqual({ ok: false, reason: 'key' });
  });

  test('an inherited reason refuses nothing', async () => {
    const { r, want, key } = await made();
    let got;
    try {
      (Object.prototype as Record<string, unknown>).reason = 'polluted';
      got = await check(r, want);
    } finally {
      delete (Object.prototype as Record<string, unknown>).reason;
    }
    expect(got?.ok).toBe(true);
    expect(got?.ok && Array.from(got.spki)).toEqual(Array.from(key.spki));
  });
});
