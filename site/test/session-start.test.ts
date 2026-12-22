import { afterEach, describe, expect, it, vi } from 'vitest';
import { base64urlEncode, certJson, challengeOfJson } from '../../format/contract.js';
import { madeUpKey } from '../../format/test-p256.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { SESSION_PENDING_MS, d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import { slot } from '../src/slots/session.ts';
import type { D1Like } from '../src/store.ts';
import { fakeCredentials } from './fake-authenticator.ts';
import type { FakeOptions } from './fake-authenticator.ts';
import { HOST, P, idOf, put } from './answer-chains.ts';
import { WHO, sessionWorld } from './session-world.ts';
import type { SessionWorld, Who } from './session-world.ts';

const BEGIN = '/api/answering/begin';
const START = '/api/answering/start';
const start = (w: SessionWorld, body: unknown, who: Who = 'owner') => w.call(who, 'POST', START, body);
interface Row { id: string; started_at: string | null; key: string | null; public_key: string | null }
const rows = (w: SessionWorld): Row[] => w.raw.prepare('SELECT id, started_at, key, public_key FROM sessions ORDER BY id').all() as unknown as Row[];
const startedOf = (w: SessionWorld, id: string): string | null => rows(w).find((r) => r.id === id)?.started_at ?? null;
const b64 = (buf: ArrayBuffer) => base64urlEncode(new Uint8Array(buf));

afterEach(() => {
  vi.useRealTimers();
});

type Over = Partial<Omit<FakeOptions, 'hostname'>>;

/** An assertion by the made-up trusted passkey (or as `over` changes it) over the certificate of the given session. */
async function assertionOver(w: SessionWorld, cert: { session: string; publicKey: string; from: string; until: string }, over: Over = {}) {
  const creds = fakeCredentials({ hostname: HOST, origin: 'https://' + HOST, key: w.chains.key, ...over });
  const challenge = await challengeOfJson(certJson({ ...cert, project: P, mode: 'on' }), webcryptoSha256);
  const r = await creds.get({ publicKey: { challenge } });
  return { authenticatorData: b64(r.response.authenticatorData), clientDataJSON: b64(r.response.clientDataJSON), signature: b64(r.response.signature) };
}

/** Begins a session as the owner, makes a session key and gets the assertion over its certificate. */
async function begunAndAsserted(w: SessionWorld, over: Over = {}) {
  const res = await w.call('owner', 'POST', BEGIN, {});
  expect(res.status).toBe(201);
  const { session, from, until } = (await res.json()) as { session: string; from: string; until: string };
  const publicKey = base64urlEncode((await madeUpKey()).raw65);
  const a = await assertionOver(w, { session, publicKey, from, until }, over);
  return { session, from, until, publicKey, a, body: { session, publicKey, ...a } };
}

/** A store over the world's own database, reading under the trusted key as a reader's request does. */
function trustedStore(w: SessionWorld) {
  const db = {
    prepare: (sql: string) => {
      if (!/^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql)) throw new Error('this store only reads: ' + sql);
      return {
        bind: (...v: unknown[]) => ({
          sql,
          async run(): Promise<never> { throw new Error('this store only reads'); },
          async all<T>() { return { results: w.raw.prepare(sql).all(...(v as never[])) as T[] }; },
          async first<T>() { return (w.raw.prepare(sql).get(...(v as never[])) as T | undefined) ?? null; },
        }),
      };
    },
  } as unknown as D1Like;
  const verify = reverifier(db, w.chains.trust, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw });
  return d1AnswerStore(db, verify);
}

describe('the slot', () => {
  it('registers the start route third, gated by ANSWERS, frozen', () => {
    expect(slot.reader[2]).toMatchObject({ method: 'POST', setting: 'ANSWERS' });
    expect(slot.reader[2]!.path.source).toBe('^\\/api\\/answering\\/start$');
    expect(slot.reader[2]!.path.flags).toBe('');
    expect(Object.isFrozen(slot.reader[2])).toBe(true);
  });
});

describe('the gates, end to end', () => {
  const OFF_STATES: { name: string; env: (w: SessionWorld) => Record<string, unknown> }[] = [
    { name: 'ANSWERS missing', env: (w) => { const { ANSWERS: _x, ...e } = w.env; return e; } },
    { name: 'ANSWERS missing with REGISTRATION on beside it', env: (w) => { const { ANSWERS: _x, ...e } = w.env; return { ...e, REGISTRATION: 'on' }; } },
    { name: 'ANSWERS off', env: (w) => ({ ...w.env, ANSWERS: 'off' }) },
    { name: 'ANSWER_KEY misshapen', env: (w) => ({ ...w.env, ANSWER_KEY: '[{"fingerprint":"x"}]' }) },
  ];

  it('the owner is served', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    const res = await start(w, b.body);
    expect(res.status).toBe(204);
    expect(w.newTables().length).toBeGreaterThan(0);
  });

  it('another reader, the Mac and no token get Part A answers, and nothing is started', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    for (const who of WHO.filter((x) => x !== 'owner')) {
      const res = await start(w, b.body, who);
      expect(res.status, who).toBe(403);
      expect(w.newTables(), who).toEqual([]);
    }
    expect(startedOf(w, b.session)).toBeNull();
  });

  it('the Mac route list does not carry it', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    expect((await w.call('mac', 'POST', '/mac' + START, b.body)).status).toBe(404);
    expect(startedOf(w, b.session)).toBeNull();
  });

  for (const state of OFF_STATES) {
    it(`${state.name}: 404, and no new table is read`, async () => {
      const w = await sessionWorld();
      const b = await begunAndAsserted(w);
      const res = await w.call('owner', 'POST', START, b.body, state.env(w));
      expect(res.status).toBe(404);
      expect(w.newTables()).toEqual([]);
      expect(startedOf(w, b.session)).toBeNull();
    });
  }

  it('only POST on the exact path is the route', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    expect((await w.call('owner', 'GET', START)).status).toBe(404);
    expect((await w.call('owner', 'POST', START + '/x', b.body)).status).toBe(404);
    expect(startedOf(w, b.session)).toBeNull();
  });
});

describe('a start', () => {
  it("starts a begun session, and the store's re-verified read takes it (R1)", async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    expect((await start(w, b.body)).status).toBe(204);
    const live = await trustedStore(w).liveSession(P, b.session);
    expect(live).not.toBeNull();
    expect(live!.key).toBe(w.chains.trust.fingerprint);
    expect(live!.publicKey).toBe(b.publicKey);
    expect(live!.authenticatorData).toBe(b.a.authenticatorData);
    expect(live!.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('R10: the answer carries nothing', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    const res = await start(w, b.body);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
  });

  it('the page fetcher reaches it with the Origin a browser sets', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    const res = await w.fetcherFor('owner')(START, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b.body) });
    expect(res.status).toBe(204);
  });
});

describe('the refusal table', () => {
  const REFUSALS: { name: string; over: Over; reason: string }[] = [
    { name: 'R7: a passkey that did not check the owner is refused', over: { userVerified: false }, reason: 'unlock-check' },
    { name: 'R7: a cross-origin assertion is refused', over: { crossOrigin: true }, reason: 'cross-origin' },
    { name: 'R7: another origin is refused', over: { origin: 'https://evil.example.test' }, reason: 'origin' },
    { name: 'R7: a top origin is refused', over: { topOrigin: 'https://other.example.test' }, reason: 'top-origin' },
    { name: 'R7: a creation assertion is refused', over: { type: 'webauthn.create' }, reason: 'type' },
    { name: 'R7: another challenge is refused', over: { challengeOverride: new Uint8Array(32).fill(7) }, reason: 'challenge' },
  ];
  for (const r of REFUSALS) {
    it(r.name, async () => {
      const w = await sessionWorld();
      const b = await begunAndAsserted(w, r.over);
      const res = await start(w, b.body);
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: r.reason });
      expect(startedOf(w, b.session)).toBeNull();
    });
  }

  it('R7: a passkey other than the trusted one is refused', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w, { key: await madeUpKey() });
    const res = await start(w, b.body);
    expect(res.status).toBe(422);
    expect(['key', 'signature']).toContain(((await res.json()) as { error: string }).error);
    expect(startedOf(w, b.session)).toBeNull();
  });

  it("R1: an assertion over another session's certificate is refused, and that session stays unstarted", async () => {
    const w = await sessionWorld();
    const a = await begunAndAsserted(w);
    const b = await begunAndAsserted(w);
    const res = await start(w, { ...a.body, session: b.session });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'challenge' });
    expect(startedOf(w, b.session)).toBeNull();
    expect(startedOf(w, a.session)).toBeNull();
  });

  it('R7: a publicKey changed after the assertion is refused', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    const other = base64urlEncode((await madeUpKey()).raw65);
    const res = await start(w, { ...b.body, publicKey: other });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'challenge' });
    expect(startedOf(w, b.session)).toBeNull();
  });

  it('a second start of the same session is 409 used, and the first stands', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    expect((await start(w, b.body)).status).toBe(204);
    const first = rows(w).find((r) => r.id === b.session)!;
    const res = await start(w, b.body);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'used' });
    expect(rows(w).find((r) => r.id === b.session)).toEqual(first);
  });

  it('an id never begun is 409 used, and no row appears', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    const res = await start(w, { ...b.body, session: idOf(5000) });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'used' });
    expect(rows(w).map((r) => r.id)).toEqual([b.session]);
    expect(startedOf(w, b.session)).toBeNull();
  });

  it('the stale edge: exactly the pending time is 204, one millisecond later is 409 stale', async () => {
    const T0 = Date.parse('2026-12-03T10:00:00.250Z');
    for (const [late, status] of [[0, 204], [1, 409]] as const) {
      const w = await sessionWorld();
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(T0));
      const b = await begunAndAsserted(w);
      vi.setSystemTime(new Date(T0 + SESSION_PENDING_MS + late));
      const res = await start(w, b.body);
      vi.useRealTimers();
      expect(res.status, String(late)).toBe(status);
      if (status === 409) {
        expect(await res.json()).toEqual({ error: 'stale' });
        expect(startedOf(w, b.session)).toBeNull();
      } else {
        expect(startedOf(w, b.session)).toBe('2026-12-03T10:10:00.250Z');
      }
    }
  });

  it('the Worker clock decides staleness: skew past the pending time is 409 stale', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    w.clock.skewMs = SESSION_PENDING_MS + 5_000;
    const res = await start(w, b.body);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'stale' });
    expect(startedOf(w, b.session)).toBeNull();
  });

  it('a begun row of mode off is 422 mode', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    const id = idOf(6001);
    put(w.raw, 'sessions', { id, project: P, mode: 'off', from: b.from, until: '-', begunAt: new Date().toISOString() });
    const res = await start(w, { ...b.body, session: id });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'mode' });
    expect(startedOf(w, id)).toBeNull();
  });

  it('a begun row longer than twelve hours is 422 times', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    const id = idOf(6002);
    put(w.raw, 'sessions', { id, project: P, mode: 'on', from: '2026-12-03T10:00:00Z', until: '2026-12-03T22:00:01Z', begunAt: new Date().toISOString() });
    const res = await start(w, { ...b.body, session: id });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'times' });
    expect(startedOf(w, id)).toBeNull();
  });

  it('a schema trigger planted after begin is 409 used, because the read refuses', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    w.raw.exec("CREATE TRIGGER change_session AFTER INSERT ON sessions BEGIN UPDATE sessions SET key = 'x' WHERE id = NEW.id; END");
    const res = await start(w, b.body);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'used' });
    expect(startedOf(w, b.session)).toBeNull();
  });
});

describe('a body that is not the five keys', () => {
  it('refuses a public key that is not a plain uncompressed point', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    const raw = (await madeUpKey()).raw65;
    const bytes = (f: (x: Uint8Array) => Uint8Array) => base64urlEncode(f(Uint8Array.from(raw)));
    const bad = [
      bytes((x) => { x[0] = 0x05; return x; }),
      bytes((x) => { x[0] = 0x06; return x; }),
      bytes((x) => { x[0] = 0x07; return x; }),
      bytes((x) => x.subarray(1)),
    ];
    for (const publicKey of bad) {
      const res = await start(w, { ...b.body, publicKey });
      expect(res.status, publicKey).toBe(400);
    }
    expect(startedOf(w, b.session)).toBeNull();
  });

  it('refuses a 65-byte point cut to 33 bytes with its 0x04 kept, by length', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    const publicKey = base64urlEncode((await madeUpKey()).raw65.subarray(0, 33));
    expect((await start(w, { ...b.body, publicKey })).status).toBe(400);
    expect(startedOf(w, b.session)).toBeNull();
  });

  it('refuses a real compressed point, 33 bytes with the prefix 0x02 or 0x03', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    for (const prefix of [0x02, 0x03]) {
      const compressed = Uint8Array.from((await madeUpKey()).raw65.subarray(0, 33));
      compressed[0] = prefix;
      const publicKey = base64urlEncode(compressed);
      expect((await start(w, { ...b.body, publicKey })).status, String(prefix)).toBe(400);
    }
    expect(startedOf(w, b.session)).toBeNull();
  });

  for (const kind of ['a real point with its last byte flipped', 'the all-zero point']) {
    it(`a publicKey that is ${kind} is not on the curve: 400, even with a valid assertion over that same text`, async () => {
      const w = await sessionWorld();
      const raw = Uint8Array.from((await madeUpKey()).raw65);
      if (kind === 'the all-zero point') {
        raw.fill(0);
        raw[0] = 0x04;
      } else {
        raw[64] = raw[64]! ^ 0xff;
      }
      const res0 = await w.call('owner', 'POST', BEGIN, {});
      const { session, from, until } = (await res0.json()) as { session: string; from: string; until: string };
      const publicKey = base64urlEncode(raw);
      const a = await assertionOver(w, { session, publicKey, from, until });
      const res = await start(w, { session, publicKey, ...a });
      expect(res.status, publicKey).toBe(400);
      expect(startedOf(w, session)).toBeNull();
    });
  }

  it('a publicKey with a non-canonical tail is 400, even with a valid assertion over that same text', async () => {
    const w = await sessionWorld();
    const res0 = await w.call('owner', 'POST', BEGIN, {});
    const { session, from, until } = (await res0.json()) as { session: string; from: string; until: string };
    const good = base64urlEncode((await madeUpKey()).raw65);
    const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const publicKey = good.slice(0, 86) + ALPHABET[ALPHABET.indexOf(good[86]!) | 1];
    expect(publicKey).toMatch(/^B[A-P][A-Za-z0-9_-]{85}$/);
    const a = await assertionOver(w, { session, publicKey, from, until });
    const res = await start(w, { session, publicKey, ...a });
    expect(res.status).toBe(400);
    expect(startedOf(w, session)).toBeNull();
  });

  it('refuses a sixth key, a missing key, a misshapen value and a body that is not an object', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    const { authenticatorData: _a, ...four } = b.body;
    const bodies: unknown[] = [
      { ...b.body, extra: 1 },
      four,
      { ...b.body, session: 'x' },
      { ...b.body, session: 5 },
      { ...b.body, authenticatorData: '' },
      { ...b.body, clientDataJSON: 'a b' },
      { ...b.body, signature: '!' },
      { ...b.body, signature: null },
      { ...b.body, publicKey: undefined },
      [],
      'null',
      '"x"',
      '{nope',
      '5',
    ];
    for (const body of bodies) {
      const res = await start(w, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(startedOf(w, b.session)).toBeNull();
  });

  it('refuses a body with key material', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    expect((await start(w, { ...b.body, jwk: { d: 'x' } })).status).toBe(400);
    expect((await start(w, { ...b.body, jwk: { kty: 'EC', d: 'x' } })).status).toBe(400);
    expect(startedOf(w, b.session)).toBeNull();
  });

  it('Off: the off-shaped start is 422 mode, and any of the five with deviceKey added is 400', async () => {
    const w = await sessionWorld();
    const b = await begunAndAsserted(w);
    const off = { session: b.session, publicKey: b.publicKey, deviceKey: b.publicKey, deviceSignature: 'x' };
    const res = await start(w, off);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'mode' });
    expect(startedOf(w, b.session)).toBeNull();
    expect((await start(w, { ...off, jwk: { d: 'x' } })).status).toBe(400);
    expect((await start(w, { ...off, deviceKey: { d: 'x' } })).status).toBe(400);
    expect((await start(w, { ...off, deviceSignature: { kty: 'EC', d: 'x' } })).status).toBe(400);
    expect((await start(w, { ...off, signature: b.a.signature })).status).toBe(400);
    expect((await start(w, { ...b.body, deviceKey: b.publicKey })).status).toBe(400);
    for (const k of Object.keys(b.body)) {
      const { [k]: _gone, ...rest } = { ...b.body } as Record<string, unknown>;
      expect((await start(w, { ...rest, deviceKey: b.publicKey })).status, k).toBe(400);
    }
    expect(startedOf(w, b.session)).toBeNull();
  });

  it('the off shape is told before the five-key shape: a misshapen off body is 422, not 400', async () => {
    const w = await sessionWorld();
    for (const body of [
      { session: 'not an id', publicKey: 'x', deviceKey: 'x', deviceSignature: 'x' },
      { session: 1, publicKey: 2, deviceKey: 3, deviceSignature: 4 },
    ]) {
      const res = await start(w, body);
      expect(res.status).toBe(422);
      expect(await res.json()).toEqual({ error: 'mode' });
    }
  });
});

describe('Off: CHECK_OFF on, mode on', () => {
  it('with only a genuine on switch, the start of an on session is 204', async () => {
    const w = await sessionWorld({ env: { CHECK_OFF: 'on' } });
    put(w.raw, 'switches', await w.chains.onSwitch(idOf(901), { from: '2026-12-03T10:05:00Z' }));
    const b = await begunAndAsserted(w);
    const res = await start(w, b.body);
    expect(res.status).toBe(204);
    expect(startedOf(w, b.session)).not.toBeNull();
  });
});
