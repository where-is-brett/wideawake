import { madeUpKey } from '../../format/test-p256.ts';
import { exampleDisplay } from '../../format/example-display.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { SCHEMA_OBJECTS, guardedBatch, schemaHolds } from '../src/schema-guard.ts';
import { d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { ChainCrypto } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { makeHandler } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import type { D1Like } from '../src/store.ts';
import type { KeySource } from '../src/access.ts';
import { AUD_SITE, TEAM, makeTeam } from './tokens.ts';
import { answersD1 } from './answers-d1.ts';
import { AT, P, idOf, makeChains, put } from './answer-chains.ts';

// jwksKeySource is wrapped, to see the key source Part A's index.ts makes. The wrapper changes nothing.
const made = vi.hoisted(() => ({ sources: [] as object[] }));
vi.mock('../src/access.ts', async (original) => {
  const real = await original<typeof import('../src/access.ts')>();
  return {
    ...real,
    jwksKeySource: (...args: Parameters<typeof real.jwksKeySource>) => {
      const source = real.jwksKeySource(...args);
      made.sources.push(source);
      return source;
    },
  };
});

/**
 * The arrays that code walks while `run` runs: for-of, indexOf and every each hand the array to this wrapper.
 * It is how a test reaches an array a file keeps private.
 */
async function walked(run: () => Promise<unknown>): Promise<unknown[][]> {
  const seen = new Set<unknown[]>();
  const proto = Array.prototype as unknown as Record<string | symbol, unknown>;
  const names: (string | symbol)[] = [Symbol.iterator, 'indexOf', 'every'];
  const originals = names.map((n) => proto[n] as (...a: unknown[]) => unknown);
  names.forEach((n, i) => {
    proto[n] = function (this: unknown[], ...a: unknown[]) {
      seen.add(this);
      return originals[i].apply(this, a);
    };
  });
  try {
    await run();
  } finally {
    names.forEach((n, i) => {
      proto[n] = originals[i];
    });
  }
  return [...seen];
}

const sameItems = (a: unknown[], want: readonly unknown[]): boolean => a.length === want.length && want.every((w, i) => a[i] === w);

/** A push and an assignment throw, and the array is as it was. An unfrozen array is put back, so a red run leaks nothing. */
function expectFrozenArray(arr: unknown[], name: string): void {
  const before = [...arr];
  try {
    expect(Object.isFrozen(arr), name + ' is frozen').toBe(true);
    expect(() => arr.push('x'), name + ' push').toThrow(TypeError);
    expect(() => {
      arr[0] = 'x';
    }, name + ' assignment').toThrow(TypeError);
    expect(arr, name + ' unchanged').toEqual(before);
  } finally {
    if (!Object.isFrozen(arr)) {
      arr.length = 0;
      arr.push(...before);
    }
  }
}

const TEMP_TRIGGER =
  "CREATE TEMP TRIGGER tt AFTER INSERT ON main.pending_key BEGIN UPDATE main.pending_key SET spki = 'evil' WHERE project = NEW.project; END";
const insertPending = (db: D1Like) => db.prepare('INSERT INTO pending_key (project, at) VALUES (?, ?)').bind(P, AT);
const pendingBack = (db: D1Like) => db.prepare('SELECT 1 AS ok FROM pending_key WHERE project IS ? AND at IS ?').bind(P, AT);

describe("the guard's list cannot be changed", () => {
  it('is frozen, with every row frozen', () => {
    expect(Object.isFrozen(SCHEMA_OBJECTS)).toBe(true);
    for (const r of SCHEMA_OBJECTS) expect(Object.isFrozen(r), r.name).toBe(true);
  });

  it('refuses a push and an edit of a row, and the list stays as it was', () => {
    const before = SCHEMA_OBJECTS.map((r) => ({ ...r }));
    const rows = SCHEMA_OBJECTS as unknown as { type: string; name: string; tbl_name: string; sql: string | null }[];
    try {
      expect(() => rows.push({ type: 'temp trigger', name: 'x', tbl_name: 'x', sql: 'x' })).toThrow(TypeError);
      expect(() => {
        rows[0].name = 'x';
      }).toThrow(TypeError);
      expect(() => {
        rows[12].sql = 'x';
      }).toThrow(TypeError);
      expect(SCHEMA_OBJECTS.map((r) => ({ ...r }))).toEqual(before);
    } finally {
      // Put back whatever was changed, row by row and in the list, whichever of the two is frozen.
      if (!Object.isFrozen(rows)) rows.length = before.length;
      before.forEach((b, i) => {
        if (!Object.isFrozen(rows[i])) Object.assign(rows[i], b);
      });
    }
  });

  it("the re-review's reproduction: a temp trigger pushed into the list does not pass a fresh store's guard", async () => {
    const rows = SCHEMA_OBJECTS as unknown as object[];
    const length = SCHEMA_OBJECTS.length;
    const clean = answersD1();
    clean.raw.exec(TEMP_TRIGGER);
    const sql = (clean.raw.prepare("SELECT sql FROM temp.sqlite_master WHERE name = 'tt'").get() as { sql: string }).sql;
    try {
      try {
        rows.push({ type: 'temp trigger', name: 'tt', tbl_name: 'pending_key', sql });
      } catch {
        // refused when frozen
      }
      const next = answersD1();
      next.raw.exec(TEMP_TRIGGER);
      const out = await guardedBatch(next.db, [insertPending(next.db)], pendingBack(next.db));
      expect(out).toBe('guard');
      expect(await schemaHolds(next.db)).toBe(false);
      // The guard speaks after the batch has committed (the design says so): the answer is 'guard', not a stored-nothing promise.
    } finally {
      if (!Object.isFrozen(rows)) rows.length = length;
    }
  });
});

const crypto: ChainCrypto = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw };
const sameFields = (want: readonly string[]) => (a: unknown[]) => sameItems(a, want);
const ANSWER_FIELDS = ['id', 'project', 'item', 'kind', 'choice', 'text', 'rev', 'builtFrom', 'day', 'session', 'signature', 'at'];
const SESSION_FIELDS = ['id', 'project', 'mode', 'key', 'publicKey', 'from', 'until', 'authenticatorData', 'clientDataJSON', 'signature', 'deviceKey', 'deviceSignature', 'switch', 'begunAt', 'startedAt', 'endedAt'];
const SWITCH_FIELDS = ['id', 'project', 'to', 'deviceKey', 'from', 'usedAt', 'authenticatorData', 'clientDataJSON', 'signature'];
const ON_KEYS = ['key', 'publicKey', 'authenticatorData', 'clientDataJSON', 'signature'];
const OFF_KEYS = ['key', 'publicKey', 'deviceKey', 'deviceSignature', 'switch'];

describe("the store's field lists cannot be changed", () => {
  it('the three lists the cache key is made from are frozen', async () => {
    const ch = await makeChains();
    const t = answersD1();
    const device = await madeUpKey();
    const sw = await ch.offSwitch(idOf(3), device);
    put(t.raw, 'switches', sw);
    const off = await ch.offSession(idOf(4), sw, device);
    put(t.raw, 'sessions', off.row);
    const a = await ch.answer(idOf(5), off.row, off.sessionKey);
    const seen = await walked(async () => {
      expect(await reverifier(t.db, ch.trust, newReverifyCache(), crypto).chain(a)).toBe(true);
    });
    for (const [name, want] of [['ANSWER_FIELDS', ANSWER_FIELDS], ['SESSION_FIELDS', SESSION_FIELDS], ['SWITCH_FIELDS', SWITCH_FIELDS]] as const) {
      const found = seen.filter(sameFields(want));
      expect(found.length, name + ' was walked').toBeGreaterThan(0);
      for (const arr of found) expectFrozenArray(arr, name);
    }
  });

  it('the two lists startSession takes are frozen', async () => {
    const ch = await makeChains();
    const t = answersD1();
    const store = d1AnswerStore(t.db, reverifier(t.db, ch.trust, newReverifyCache(), crypto));
    const device = await madeUpKey();
    const on = await ch.onSession(idOf(21));
    put(t.raw, 'sessions', { ...on.row, startedAt: null, endedAt: null, begunAt: '2026-12-03T10:00:00.000Z' });
    const sw = await ch.offSwitch(idOf(22), device);
    const off = await ch.offSession(idOf(23), sw, device);
    put(t.raw, 'sessions', { ...off.row, startedAt: null, endedAt: null, begunAt: '2026-12-03T10:00:00.000Z' });
    const five = { a: 'a', b: 'b', c: 'c', d: 'd', e: 'e' } as never;
    const seen = await walked(async () => {
      await store.startSession(idOf(21), five, '2026-12-03T10:10:00.000Z');
      await store.startSession(idOf(23), five, '2026-12-03T10:10:00.000Z');
    });
    for (const [name, want] of [['ON_KEYS', ON_KEYS], ['OFF_KEYS', OFF_KEYS]] as const) {
      const found = seen.filter(sameFields(want));
      expect(found.length, name + ' was walked').toBeGreaterThan(0);
      for (const arr of found) expectFrozenArray(arr, name);
    }
  });
});

describe("the Worker's registries cannot be changed", () => {
  it("routes.ts's slot list is frozen", async () => {
    const team = await makeTeam();
    const keys: KeySource = { keys: async (_t, kid) => team.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
    const t = answersD1();
    const store = d1Store(t.db);
    const at = new Date(1_800_000_000_000).toISOString();
    const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplay), at);
    if (!prepared.ok) throw new Error(prepared.error);
    await store.replaceDisplay(prepared, at);
    const handler = makeHandler({
      store,
      keys,
      now: () => 1_800_000_000_000,
      newId: () => 'id-1',
      assets: { fetch: async () => new Response('page') },
      unlockedForTests: true,
    });
    const token = await team.sign({ iss: `https://${TEAM}`, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: 1_800_000_000 + 600 });
    const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD_SITE: AUD_SITE, READERS: 'owner=owner@example.test', MAC_ROUTES: 'off' };
    const seen = await walked(async () => {
      const res = await handler(new Request('https://dash.example.test/api/nothing-here', { headers: { 'Cf-Access-Jwt-Assertion': token } }), env);
      expect(res.status).toBe(404);
    });
    const found = seen.filter((a) => a.length === 9 && a.every((s) => typeof s === 'object' && s !== null && 'reader' in s && 'mac' in s));
    expect(found.length, 'the slot list was walked').toBeGreaterThan(0);
    for (const arr of found) expectFrozenArray(arr, 'SLOTS');
  });

  it("index.ts's key source is frozen", async () => {
    await import('../src/index.ts');
    expect(made.sources.length).toBeGreaterThan(0);
    for (const source of made.sources) {
      const before = (source as { keys: unknown }).keys;
      expect(Object.isFrozen(source)).toBe(true);
      expect(() => {
        (source as { keys: unknown }).keys = async () => ({});
      }).toThrow(TypeError);
      expect((source as { keys: unknown }).keys).toBe(before);
    }
  });
});
