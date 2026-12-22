import { createHash } from 'node:crypto';
import { exampleDisplay } from '../../format/example-display.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { base64urlDecode, base64urlEncode, fingerprint } from '../../format/contract.js';
import { madeUpKey } from '../../format/test-p256.ts';
import type { MadeUpKey } from '../../format/test-p256.ts';
import { makeHandler } from '../src/routes.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { newReverifyCache } from '../src/answers-store.ts';
import { REGISTER_BODY_MAX, REGISTER_FIELD_MAX } from '../src/registration.ts';
import { slot } from '../src/slots/register.ts';
import { d1Store } from '../src/store.ts';
import type { D1Like } from '../src/store.ts';
import type { KeySource } from '../src/access.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';
import { NEW_TABLES_RE, answersD1 } from './answers-d1.ts';
import { P } from './answer-chains.ts';
import { fakeCredentials } from './fake-authenticator.ts';
import type { FakeOptions } from './fake-authenticator.ts';

const NOW = 1_800_000_000_000;
const S = NOW / 1000;
const iss = `https://${TEAM}`;
const HOST = 'dash.example.test';
const ORIGIN = `https://${HOST}`;
const SPKI_A =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA';
const KEY_A = JSON.stringify([{ fingerprint: 'cvmlefwxx7jt253vyrk5', spki: SPKI_A, from: '2026-12-01', until: null }]);

type Who = 'owner' | 'sam' | 'mac' | 'nobody';
const WHO: Who[] = ['owner', 'sam', 'mac', 'nobody'];

const baseEnv: Record<string, unknown> = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  READERS: 'owner=owner@example.test;sam=sam@example.test',
  MAC_ROUTES: 'on',
  ACCESS_AUD_MAC: AUD_MAC,
  MAC_KEY_ID: KEY_ID,
  CHAT: 'on',
  PROJECT: P,
  SITE_HOST: HOST,
};
const ON: Record<string, unknown> = { ...baseEnv, REGISTRATION: 'on' };

let team: Awaited<ReturnType<typeof makeTeam>>;
let tokens: Record<Exclude<Who, 'nobody'>, string>;
let key: MadeUpKey;
let other: MadeUpKey;
beforeAll(async () => {
  team = await makeTeam();
  key = await madeUpKey();
  other = await madeUpKey();
  tokens = {
    owner: await team.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: S + 7200 }),
    sam: await team.sign({ iss, aud: [AUD_SITE], sub: 'u2', email: 'sam@example.test', exp: S + 7200 }),
    mac: await team.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: S + 7200 }),
  };
});

const utf8 = (s: string) => new TextEncoder().encode(s);
const b64 = (b: ArrayBuffer | Uint8Array) => base64urlEncode(new Uint8Array(b));
const iso = (ms: number) => new Date(ms).toISOString();

async function world(opts: { wrap?: (db: D1Like, raw: ReturnType<typeof answersD1>['raw']) => D1Like } = {}) {
  const t = answersD1();
  const keys: KeySource = { keys: async (_t, kid) => team.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const base = d1Store(t.db);
  const clock = { ms: NOW };
  const at = iso(NOW);
  const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplay), at);
  if (!prepared.ok) throw new Error(prepared.error);
  await base.replaceDisplay(prepared, at);
  const handler = makeHandler({
    store: base,
    keys,
    now: () => clock.ms,
    newId: () => 'id-1',
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    answering: {
      db: opts.wrap === undefined ? t.db : opts.wrap(t.db, t.raw),
      cache: newReverifyCache(),
      sha256: webcryptoSha256,
      verifyDer: webcryptoVerifyDer,
      verifyRaw: webcryptoVerifyRaw,
      newId: () => 'id-2',
    },
    unlockedForTests: true,
  });
  const call = async (who: Who, method: string, path: string, env: Record<string, unknown> = ON, body?: string): Promise<Response> => {
    const h = new Headers();
    if (who !== 'nobody') h.set('Cf-Access-Jwt-Assertion', tokens[who]);
    const init: RequestInit = { method, headers: h };
    if (method !== 'GET') {
      h.set('Origin', ORIGIN);
      h.set('Content-Type', 'application/json');
      init.body = body ?? '{}';
    }
    t.log.length = 0;
    return handler(new Request(ORIGIN + path, init), env);
  };
  const newTables = (): string[] => t.log.filter((sql) => NEW_TABLES_RE.test(sql));
  interface Row { challenge: string | null; challenge_at: string | null; spki: string | null; fingerprint: string | null; at: string | null }
  const row = (): Row | undefined => t.raw.prepare('SELECT * FROM pending_key WHERE project = ?').get(P) as unknown as Row | undefined;
  const ask = async (): Promise<{ challenge: string; bytes: Uint8Array; res: Response }> => {
    const res = await call('owner', 'POST', '/api/register/challenge');
    expect(res.status, 'the challenge route').toBe(201);
    const j = (await res.clone().json()) as { challenge: string };
    return { challenge: j.challenge, bytes: base64urlDecode(j.challenge)!, res };
  };
  const post = (body: unknown, who: Who = 'owner') => call(who, 'POST', '/api/register', ON, typeof body === 'string' ? body : JSON.stringify(body));
  const macKey = () => call('mac', 'GET', '/mac/pending-key');
  return { call, newTables, row, ask, post, macKey, clock, raw: t.raw, log: t.log };
}

type Body = { clientDataJSON: string; attestationObject: string; spki: string | null };
async function create(challenge: Uint8Array, o: Partial<FakeOptions> = {}, k: MadeUpKey = key): Promise<Body> {
  const cred = await fakeCredentials({ hostname: HOST, origin: ORIGIN, key: k, ...o }).create({ publicKey: { challenge } });
  const r = cred.response;
  return {
    clientDataJSON: b64(r.clientDataJSON),
    attestationObject: b64(r.attestationObject),
    spki: r.getPublicKey === undefined ? null : b64(r.getPublicKey()),
  };
}

describe('the limits', () => {
  it('are the fixed values', () => {
    expect(REGISTER_BODY_MAX).toBe(16_384);
    expect(REGISTER_FIELD_MAX).toBe(8_192);
  });
});

describe('the slot', () => {
  it('registers exactly the three routes, frozen', async () => {
    const view = (l: readonly { method: string; path: RegExp; setting: string }[]) => l.map((r) => [r.method, r.path.source, r.path.flags, r.setting]);
    expect(view(slot.reader)).toEqual([
      ['POST', '^\\/api\\/register\\/challenge$', '', 'REGISTRATION'],
      ['POST', '^\\/api\\/register$', '', 'REGISTRATION'],
    ]);
    expect(view(slot.mac)).toEqual([['GET', '^\\/mac\\/pending-key$', '', 'REGISTRATION']]);
    expect(Object.keys(slot)).toEqual(['reader', 'mac']);
    expect(Object.isFrozen(slot)).toBe(true);
    expect(Object.isFrozen(slot.reader)).toBe(true);
    expect(Object.isFrozen(slot.mac)).toBe(true);
    for (const r of [...slot.reader, ...slot.mac]) expect(Object.isFrozen(r), r.path.source).toBe(true);
    const w = await world();
    expect((await w.call('owner', 'POST', '/api/register/challenge/x')).status).toBe(404);
    expect((await w.call('owner', 'GET', '/api/register/challenge')).status).toBe(404);
    expect((await w.call('owner', 'GET', '/api/register')).status).toBe(404);
    expect((await w.call('mac', 'POST', '/mac/pending-key')).status).toBe(404);
    expect((await w.call('mac', 'GET', '/mac/pending-key/x')).status).toBe(404);
  });
});

describe('the gates, end to end', () => {
  const { SITE_HOST: _drop, ...noHost } = ON;
  const STATES: { name: string; env: Record<string, unknown>; served: boolean }[] = [
    { name: 'REGISTRATION off', env: baseEnv, served: false },
    { name: 'ANSWERS on', env: { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: KEY_A }, served: false },
    { name: 'REGISTRATION on', env: ON, served: true },
    { name: 'both on', env: { ...ON, ANSWERS: 'on', ANSWER_KEY: KEY_A }, served: false },
    { name: "REGISTRATION 'yes'", env: { ...baseEnv, REGISTRATION: 'yes' }, served: false },
    { name: 'REGISTRATION on with no SITE_HOST', env: noHost, served: false },
  ];
  const ROUTES: { side: 'reader' | 'mac'; method: 'GET' | 'POST'; path: string; body?: string; answer: number; text?: string }[] = [
    { side: 'reader', method: 'POST', path: '/api/register/challenge', answer: 201 },
    { side: 'reader', method: 'POST', path: '/api/register', body: JSON.stringify({ clientDataJSON: 'a', attestationObject: 'b', spki: null }), answer: 422, text: '{"error":"encoding"}' },
    { side: 'mac', method: 'GET', path: '/mac/pending-key', answer: 200 },
  ];
  for (const state of STATES) {
    for (const macRoutes of [true, false]) {
      it(`${state.name}, MAC_ROUTES ${macRoutes ? 'on' : 'off'}`, async () => {
        const w = await world();
        // A stored key tells the served Mac route (200 with the stored body) from the gate's 404.
        w.raw.prepare('INSERT INTO pending_key (project, spki, fingerprint, at) VALUES (?, ?, ?, ?)').run(P, b64(key.spki), await fingerprint(key.spki, webcryptoSha256), iso(NOW));
        const stored = JSON.stringify({ spki: b64(key.spki), fingerprint: await fingerprint(key.spki, webcryptoSha256), at: iso(NOW) });
        const env = macRoutes ? state.env : { ...state.env, MAC_ROUTES: 'off' };
        for (const r of ROUTES) {
          for (const who of WHO) {
            const label = `${r.method} ${r.path} as ${who}`;
            const res = await w.call(who, r.method, r.path, env, r.body);
            const allowed = r.side === 'reader' ? who === 'owner' : who === 'mac' && macRoutes;
            if (!allowed) {
              expect(res.status, label).toBe(403);
              expect(w.newTables(), label).toEqual([]);
            } else if (!state.served) {
              expect(res.status, label).toBe(404);
              expect(w.newTables(), label).toEqual([]);
            } else {
              expect(res.status, label).toBe(r.answer);
              if (r.text !== undefined) expect(await res.text(), label).toBe(r.text);
              if (r.side === 'mac') expect(await res.text(), label).toBe(stored);
              expect(w.newTables().length, label).toBeGreaterThan(0);
            }
          }
        }
      });
    }
  }
});

describe('the challenge', () => {
  it('is 32 fresh bytes, kept for this project', async () => {
    const w = await world();
    const a = await w.ask();
    expect(a.res.status).toBe(201);
    const j = (await (await w.call('owner', 'POST', '/api/register/challenge')).clone().json()) as Record<string, string>;
    expect(Object.keys(j)).toEqual(['challenge', 'rpId', 'userId']);
    const b = await w.ask();
    expect(a.challenge).toHaveLength(43);
    expect(a.bytes).toHaveLength(32);
    expect(a.challenge).not.toBe(b.challenge);
    expect(w.row()?.challenge).toBe(b.challenge);
    expect(w.row()?.challenge_at).toBe(iso(NOW));
    expect(j.rpId).toBe(HOST);
    expect(j.userId).toBe(createHash('sha256').update(utf8(P)).digest('base64url'));
    expect(j.userId).toBe(b64(await webcryptoSha256(utf8(P))));
  });

  it('reads no body: a body that is not JSON is ignored', async () => {
    const w = await world();
    const res = await w.call('owner', 'POST', '/api/register/challenge', ON, 'not json at all');
    expect(res.status).toBe(201);
  });
});

describe('a registration', () => {
  it('a good one keeps the key and gives its fingerprint', async () => {
    const w = await world();
    const a = await w.ask();
    const body = await create(a.bytes);
    w.clock.ms = NOW + 5000;
    const res = await w.post(body);
    expect(res.status).toBe(201);
    const fp = await fingerprint(key.spki, webcryptoSha256);
    expect(await res.json()).toEqual({ fingerprint: fp });
    const row = w.row()!;
    expect(row.spki).toHaveLength(122);
    expect(row.spki).toBe(b64(key.spki));
    expect(row.fingerprint).toBe(fp);
    expect(row.at).toBe(iso(NOW + 5000));
    const m = await w.macKey();
    expect(m.status).toBe(200);
    expect(await m.text()).toBe(JSON.stringify({ spki: b64(key.spki), fingerprint: fp, at: iso(NOW + 5000) }));
  });

  it('with getPublicKey withheld the same key and fingerprint are kept', async () => {
    const w = await world();
    const a = await w.ask();
    const body = await create(a.bytes, { withholdPublicKey: true });
    expect(body.spki).toBeNull();
    const res = await w.post(body);
    expect(res.status).toBe(201);
    const fp = await fingerprint(key.spki, webcryptoSha256);
    expect(await res.json()).toEqual({ fingerprint: fp });
    expect(w.row()?.spki).toBe(b64(key.spki));
    expect(w.row()?.fingerprint).toBe(fp);
  });

  it('a misshapen body is 400, reads no table and leaves the challenge', async () => {
    const w = await world();
    const good = (b: Body): Record<string, unknown> => ({ ...b });
    const without = (b: Body, k: keyof Body): string => {
      const o = good(b);
      delete o[k];
      return JSON.stringify(o);
    };
    const cases: [string, (b: Body) => string][] = [
      ['not JSON', () => '{nope'],
      ['empty', () => ''],
      ['an array', (b) => JSON.stringify([b])],
      ['null', () => 'null'],
      ['a number', () => '5'],
      ['a missing clientDataJSON', (b) => without(b, 'clientDataJSON')],
      ['a missing attestationObject', (b) => without(b, 'attestationObject')],
      ['a missing spki', (b) => without(b, 'spki')],
      ['a fourth key d', (b) => JSON.stringify({ ...b, d: 'AAAA' })],
      ['a fourth key jwk', (b) => JSON.stringify({ ...b, jwk: {} })],
      ['a proto key', (b) => `{"__proto__":{},"clientDataJSON":${JSON.stringify(b.clientDataJSON)},"attestationObject":${JSON.stringify(b.attestationObject)},"spki":null}`],
      ['spki 5', (b) => JSON.stringify({ ...b, spki: 5 })],
      ['spki empty', (b) => JSON.stringify({ ...b, spki: '' })],
      ['clientDataJSON empty', (b) => JSON.stringify({ ...b, clientDataJSON: '' })],
      ['clientDataJSON a number', (b) => JSON.stringify({ ...b, clientDataJSON: 7 })],
      ['attestationObject null', (b) => JSON.stringify({ ...b, attestationObject: null })],
      ['a field one too long', (b) => JSON.stringify({ ...b, clientDataJSON: 'A'.repeat(REGISTER_FIELD_MAX + 1) })],
      ['spki one too long', (b) => JSON.stringify({ ...b, spki: 'A'.repeat(REGISTER_FIELD_MAX + 1) })],
      ['a body over the cap in bytes but under it in characters', () => `{"clientDataJSON":"${'é'.repeat(REGISTER_FIELD_MAX)}","attestationObject":"a","spki":null}`],
      ['a body over the cap', (b) => JSON.stringify(b) + ' '.repeat(REGISTER_BODY_MAX)],
    ];
    for (const [name, make] of cases) {
      const a = await w.ask();
      const body = await create(a.bytes);
      const res = await w.post(make(body));
      expect(res.status, name).toBe(400);
      expect(await res.json(), name).toEqual({ error: 'Bad request' });
      expect(w.newTables(), name).toEqual([]);
      expect(w.row()?.challenge, name).toBe(a.challenge);
      expect((await w.post(body)).status, name).toBe(201);
      expect((await w.post(body)).status, name).toBe(409);
    }
  });

  it('a body of exactly the cap is read', async () => {
    const w = await world();
    const a = await w.ask();
    const body = JSON.stringify(await create(a.bytes));
    const exact = body + ' '.repeat(REGISTER_BODY_MAX - body.length);
    expect(exact.length).toBe(REGISTER_BODY_MAX);
    expect((await w.post(exact)).status).toBe(201);
  });

  it('replayed is 409 and moves nothing', async () => {
    const w = await world();
    const a = await w.ask();
    const body = await create(a.bytes);
    expect((await w.post(body)).status).toBe(201);
    const before = w.row()!;
    w.clock.ms = NOW + 60_000;
    const again = await w.post(body);
    expect(again.status).toBe(409);
    expect(await again.text()).toBe('{"error":"no challenge"}');
    expect(w.row()).toEqual(before);
    expect(w.row()?.at).toBe(iso(NOW));
  });

  it('with no challenge ever asked is 409', async () => {
    const w = await world();
    const res = await w.post(await create(new Uint8Array(32)));
    expect(res.status).toBe(409);
    expect(await res.text()).toBe('{"error":"no challenge"}');
    expect(w.row()).toBeUndefined();
  });

  it('with a challenge 600 001 ms old is 409', async () => {
    const w = await world();
    const a = await w.ask();
    const body = await create(a.bytes);
    w.clock.ms = NOW + 600_001;
    const res = await w.post(body);
    expect(res.status).toBe(409);
    expect(await res.text()).toBe('{"error":"no challenge"}');
    expect(w.row()?.spki).toBeNull();
  });

  it('with a challenge 600 000 ms old is taken', async () => {
    const w = await world();
    const a = await w.ask();
    const body = await create(a.bytes);
    w.clock.ms = NOW + 600_000;
    expect((await w.post(body)).status).toBe(201);
  });

  const REFUSALS: [string, Partial<FakeOptions>, ((b: Body) => Body)?][] = [
    ['type', { type: 'webauthn.get' }],
    ['origin', { origin: 'https://other.example.test' }],
    ['site-name', { hostname: 'other.example.test' }],
    ['unlock-check', { userVerified: false }],
    ['key', {}, (b) => ({ ...b, spki: b64(other.spki) })],
  ];
  for (const [reason, opts, tweak] of REFUSALS) {
    it(`a refusal for ${reason} is 422 with its reason, keeps nothing and spends the challenge`, async () => {
      const w = await world();
      const a = await w.ask();
      const made = await create(a.bytes, opts);
      const body = tweak === undefined ? made : tweak(made);
      const res = await w.post(body);
      expect(res.status).toBe(422);
      expect(await res.text()).toBe(JSON.stringify({ error: reason }));
      expect(w.row()?.spki).toBeNull();
      expect(w.row()?.challenge).toBeNull();
      expect((await w.macKey()).status).toBe(404);
      expect((await w.post(await create(a.bytes))).status).toBe(409);
    });
  }

  it('a refused write is 422 guard when a lasting trigger refuses the read-back', async () => {
    let tripped = 0;
    const w = await world({
      wrap: (db, raw) => ({
        prepare: (sql) => db.prepare(sql),
        batch: async (s) => {
          const first = (s[0] as { sql?: string } | undefined)?.sql ?? '';
          if (first.startsWith('INSERT INTO pending_key (project, spki, fingerprint, at)')) {
            tripped++;
            raw.exec('CREATE TEMP TRIGGER keep_out AFTER UPDATE ON pending_key BEGIN SELECT 1; END');
          }
          return db.batch(s);
        },
      }),
    });
    const a = await w.ask();
    const res = await w.post(await create(a.bytes));
    expect(tripped).toBe(1);
    expect(res.status).toBe(422);
    expect(await res.text()).toBe('{"error":"guard"}');
    expect((await w.macKey()).status).toBe(404);
  });

  const CHANGED: [string, (raw: ReturnType<typeof answersD1>['raw']) => void][] = [
    ['fingerprint', (raw) => raw.prepare('UPDATE pending_key SET fingerprint = ? WHERE project = ?').run('cyj643p4n3uyufhmqg2b', P)],
    ['spki', (raw) => raw.prepare('UPDATE pending_key SET spki = ? WHERE project = ?').run(b64(other.spki), P)],
    ['at', (raw) => raw.prepare('UPDATE pending_key SET at = ? WHERE project = ?').run(iso(NOW + 1), P)],
  ];
  for (const [name, change] of CHANGED) {
    it(`a read-back with another ${name} is 422 guard`, async () => {
      const w = await world({
        wrap: (db, raw) => ({
          prepare: (sql) => db.prepare(sql),
          batch: async (s) => {
            const first = (s[0] as { sql?: string } | undefined)?.sql ?? '';
            const out = await db.batch(s);
            if (first.startsWith('INSERT INTO pending_key (project, spki, fingerprint, at)')) change(raw);
            return out;
          },
        }),
      });
      const a = await w.ask();
      const res = await w.post(await create(a.bytes));
      expect(res.status).toBe(422);
      expect(await res.text()).toBe('{"error":"guard"}');
    });
  }

  it('a refused write is 422 guard when the write batch throws', async () => {
    const w = await world({
      wrap: (db) => ({
        prepare: (sql) => db.prepare(sql),
        batch: async (s) => {
          const first = (s[0] as { sql?: string } | undefined)?.sql ?? '';
          if (first.startsWith('INSERT INTO pending_key (project, spki, fingerprint, at)')) throw new Error('boom');
          return db.batch(s);
        },
      }),
    });
    const a = await w.ask();
    const res = await w.post(await create(a.bytes));
    expect(res.status).toBe(422);
    expect(await res.text()).toBe('{"error":"guard"}');
    expect(w.row()?.spki).toBeNull();
    expect((await w.macKey()).status).toBe(404);
  });
});

describe('the pending key for the Mac', () => {
  it('R7: a stored fingerprint that is not its key\'s is served as stored', async () => {
    const w = await world();
    const wrong = await fingerprint(other.spki, webcryptoSha256);
    expect(wrong).not.toBe(await fingerprint(key.spki, webcryptoSha256));
    w.raw.prepare('INSERT INTO pending_key (project, spki, fingerprint, at) VALUES (?, ?, ?, ?)').run(P, b64(key.spki), wrong, iso(NOW));
    const res = await w.macKey();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(JSON.stringify({ spki: b64(key.spki), fingerprint: wrong, at: iso(NOW) }));
  });

  it('is 404 with no key, and with a challenge and no key', async () => {
    const w = await world();
    const none = await w.macKey();
    expect(none.status).toBe(404);
    expect(await none.text()).toBe('{"error":"Not found"}');
    await w.ask();
    expect(w.row()?.challenge).not.toBeNull();
    expect((await w.macKey()).status).toBe(404);
  });
});
