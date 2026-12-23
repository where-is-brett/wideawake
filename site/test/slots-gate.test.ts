import { readFileSync } from 'node:fs';
import type { Mock } from 'vitest';
import { exampleDisplay } from '../../format/example-display.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { ANSWER_ID_RE } from '../../format/contract.js';
import { makeHandler } from '../src/routes.ts';
import type { Deps } from '../src/routes.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { REVERIFY_PER_CALL, newReverifyCache } from '../src/answers-store.ts';
import type { AnswerRow } from '../src/answers-store.ts';
import { d1Store } from '../src/store.ts';
import type { KeySource } from '../src/access.ts';
import type { RouteSlot, SlotContext, SlotRoute } from '../src/slots/types.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';
import { NEW_TABLES_RE, answersD1 } from './answers-d1.ts';
import { AT, P, flipByte, idOf, makeChains, put } from './answer-chains.ts';
import type { Chains } from './answer-chains.ts';

const NOW = 1_800_000_000_000;
const S = NOW / 1000;
const iss = `https://${TEAM}`;
const ORIGIN = 'https://dash.example.test';
const SPKI_A =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA';
const FP_A = 'cvmlefwxx7jt253vyrk5';
const KEY_A = JSON.stringify([{ fingerprint: FP_A, spki: SPKI_A, from: '2026-12-01', until: null }]);

type Who = 'owner' | 'sam' | 'mac' | 'nobody';
const WHO: Who[] = ['owner', 'sam', 'mac', 'nobody'];
type Setting = SlotRoute['setting'];
const SETTINGS: Setting[] = ['ANSWERS', 'REGISTRATION', 'CHECK_OFF'];
const LETTER: Record<Setting, string> = { ANSWERS: 'a', REGISTRATION: 'r', CHECK_OFF: 'c' };

const baseEnv: Record<string, unknown> = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  READERS: 'owner=owner@example.test;sam=sam@example.test',
  MAC_ROUTES: 'on',
  ACCESS_AUD_MAC: AUD_MAC,
  MAC_KEY_ID: KEY_ID,
  CHAT: 'on',
  PROJECT: P,
  SITE_HOST: 'dash.example.test',
};
const STATES: { name: string; env: Record<string, unknown>; on: Record<Setting, boolean> }[] = [
  { name: 'ANSWERS and REGISTRATION both off', env: {}, on: { ANSWERS: false, REGISTRATION: false, CHECK_OFF: false } },
  { name: 'ANSWERS on', env: { ANSWERS: 'on', ANSWER_KEY: KEY_A }, on: { ANSWERS: true, REGISTRATION: false, CHECK_OFF: false } },
  { name: 'REGISTRATION on', env: { REGISTRATION: 'on' }, on: { ANSWERS: false, REGISTRATION: true, CHECK_OFF: false } },
  { name: 'both on', env: { ANSWERS: 'on', REGISTRATION: 'on', ANSWER_KEY: KEY_A }, on: { ANSWERS: false, REGISTRATION: false, CHECK_OFF: false } },
  { name: 'ANSWERS on with CHECK_OFF on', env: { ANSWERS: 'on', CHECK_OFF: 'on', ANSWER_KEY: KEY_A }, on: { ANSWERS: true, REGISTRATION: false, CHECK_OFF: true } },
  { name: 'CHECK_OFF on with ANSWERS off', env: { CHECK_OFF: 'on' }, on: { ANSWERS: false, REGISTRATION: false, CHECK_OFF: false } },
  { name: 'ANSWERS on with a misshapen ANSWER_KEY', env: { ANSWERS: 'on', ANSWER_KEY: '[]' }, on: { ANSWERS: false, REGISTRATION: false, CHECK_OFF: false } },
];
const envOf = (state: { env: Record<string, unknown> }, macRoutes = true): Record<string, unknown> => ({
  ...baseEnv,
  ...(macRoutes ? {} : { MAC_ROUTES: 'off' }),
  ...state.env,
});

let chains: Chains;
let team: Awaited<ReturnType<typeof makeTeam>>;
let tokens: Record<Exclude<Who, 'nobody'>, string>;
beforeAll(async () => {
  team = await makeTeam();
  chains = await makeChains();
  tokens = {
    owner: await team.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: S + 600 }),
    sam: await team.sign({ iss, aud: [AUD_SITE], sub: 'u2', email: 'sam@example.test', exp: S + 600 }),
    mac: await team.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: S + 600 }),
  };
});

type Spy = Mock<SlotRoute['handle']>;
const spy = (body = '{}'): Spy => vi.fn<SlotRoute['handle']>(async () => new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }));
const readerRoute = (method: 'GET' | 'POST', path: RegExp, setting: Setting, handle: Spy): SlotRoute => ({ method, path, setting, handle });

/** The made-up filled slot: for each setting a reader route and a Mac route, each a spy. */
function filledSlot(): { slot: RouteSlot; reader: Record<Setting, Spy>; mac: Record<Setting, Spy>; all: Spy[] } {
  const reader = {} as Record<Setting, Spy>;
  const mac = {} as Record<Setting, Spy>;
  const slot: RouteSlot = { reader: [], mac: [] };
  for (const setting of SETTINGS) {
    reader[setting] = spy();
    mac[setting] = spy();
    slot.reader.push(readerRoute('POST', new RegExp(`^/api/test-${LETTER[setting]}$`), setting, reader[setting]));
    slot.mac.push(readerRoute('GET', new RegExp(`^/mac/test-${LETTER[setting]}$`), setting, mac[setting]));
  }
  return { slot, reader, mac, all: [...Object.values(reader), ...Object.values(mac)] };
}

async function world(slots?: readonly RouteSlot[], opts: { answering?: boolean; newIdReads?: { n: number }; locked?: true } = {}) {
  const t = answersD1();
  const keys: KeySource = { keys: async (_t, kid) => team.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const base = d1Store(t.db);
  const at = new Date(NOW).toISOString();
  const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplay), at);
  if (!prepared.ok) throw new Error(prepared.error);
  await base.replaceDisplay(prepared, at);
  const reads = opts.newIdReads;
  const answering: NonNullable<Deps['answering']> = {
    db: t.db,
    cache: newReverifyCache(),
    sha256: webcryptoSha256,
    verifyDer: webcryptoVerifyDer,
    verifyRaw: webcryptoVerifyRaw,
    get newId() {
      if (reads !== undefined) reads.n++;
      return () => idOf(7);
    },
  };
  const handler = makeHandler({
    store: base,
    keys,
    now: () => NOW,
    newId: () => 'id-1',
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    ...(opts.answering === false ? {} : { answering }),
    ...(slots === undefined ? {} : { slots }),
    ...(opts.locked === true ? {} : { unlockedForTests: true as const }),
  });
  const call = async (who: Who, method: string, path: string, env: Record<string, unknown>): Promise<Response> => {
    const h = new Headers();
    if (who !== 'nobody') h.set('Cf-Access-Jwt-Assertion', tokens[who]);
    const init: RequestInit = { method, headers: h };
    if (method !== 'GET') {
      h.set('Origin', ORIGIN);
      h.set('Content-Type', 'application/json');
      init.body = '{}';
    }
    t.log.length = 0;
    return handler(new Request(ORIGIN + path, init), env);
  };
  const newTables = (): string[] => t.log.filter((sql) => NEW_TABLES_RE.test(sql));
  return { call, newTables, log: t.log, raw: t.raw };
}

/** Part A's answer for a path no route has: 404 for a reader under /api/, 403 for the Mac's key or no caller there, and the Mac family's rule under /mac/. */
function partA(who: Who, path: string, macRoutes: boolean): number {
  if (path.startsWith('/mac/')) return who === 'mac' && macRoutes ? 404 : 403;
  return who === 'owner' || who === 'sam' ? 404 : 403;
}

describe("the gate is routes.ts's, not the slot's", () => {
  for (const state of STATES) {
    for (const macRoutes of [true, false]) {
      it(`${state.name}, MAC_ROUTES ${macRoutes ? 'on' : 'off'}`, async () => {
        const f = filledSlot();
        const reads = { n: 0 };
        const w = await world([f.slot], { newIdReads: reads });
        const env = envOf(state, macRoutes);
        for (const setting of SETTINGS) {
          for (const side of ['reader', 'mac'] as const) {
            const method = side === 'reader' ? 'POST' : 'GET';
            const path = `/${side === 'reader' ? 'api' : 'mac'}/test-${LETTER[setting]}`;
            const spyOf = f[side][setting];
            for (const who of WHO) {
              spyOf.mockClear();
              reads.n = 0;
              const res = await w.call(who, method, path, env);
              let want: number;
              if (side === 'mac') want = who !== 'mac' || !macRoutes ? 403 : state.on[setting] ? 200 : 404;
              else want = who !== 'owner' ? 403 : state.on[setting] ? 200 : 404;
              const label = `${state.name} ${method} ${path} as ${who}`;
              expect(res.status, label).toBe(want);
              expect(spyOf.mock.calls.length, label).toBe(want === 200 ? 1 : 0);
              if (want !== 200) {
                expect(w.newTables(), label).toEqual([]);
                expect(reads.n, label).toBe(0);
              }
            }
          }
        }
      });
    }
  }

  it('CHECK_OFF counts as on only while ANSWERS is live', async () => {
    const f = filledSlot();
    const w = await world([f.slot]);
    const env = { ...baseEnv, CHECK_OFF: 'on' };
    expect((await w.call('owner', 'POST', '/api/test-c', env)).status).toBe(404);
    expect((await w.call('mac', 'GET', '/mac/test-c', env)).status).toBe(404);
    expect(f.reader.CHECK_OFF).not.toHaveBeenCalled();
    expect(f.mac.CHECK_OFF).not.toHaveBeenCalled();
    expect(w.newTables()).toEqual([]);
  });

  it('counts a setting it does not know as off', async () => {
    const odd = spy();
    const slot: RouteSlot = { reader: [{ method: 'POST', path: /^\/api\/test-u$/, setting: 'NOPE', handle: odd } as unknown as SlotRoute], mac: [] };
    const w = await world([slot]);
    for (const state of STATES) expect((await w.call('owner', 'POST', '/api/test-u', envOf(state))).status, state.name).toBe(404);
    expect(odd).not.toHaveBeenCalled();
  });

  it('answers the first match of the slots in slot order and list order, even when its setting is off', async () => {
    const one = spy('"one"');
    const two = spy('"two"');
    const three = spy('"three"');
    const four = spy('"four"');
    const slotA: RouteSlot = { reader: [readerRoute('POST', /^\/api\/test-o$/, 'ANSWERS', one), readerRoute('POST', /^\/api\/test-o$/, 'ANSWERS', two)], mac: [] };
    const slotB: RouteSlot = { reader: [readerRoute('POST', /^\/api\/test-o$/, 'ANSWERS', three)], mac: [] };
    const w = await world([slotA, slotB]);
    const on = { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: KEY_A };
    expect(await (await w.call('owner', 'POST', '/api/test-o', on)).text()).toBe('"one"');
    const swapped = await world([slotB, slotA]);
    expect(await (await swapped.call('owner', 'POST', '/api/test-o', on)).text()).toBe('"three"');

    const off: RouteSlot = { reader: [readerRoute('POST', /^\/api\/test-p$/, 'ANSWERS', three), readerRoute('POST', /^\/api\/test-p$/, 'REGISTRATION', four)], mac: [] };
    const w2 = await world([off]);
    three.mockClear();
    const res = await w2.call('owner', 'POST', '/api/test-p', { ...baseEnv, REGISTRATION: 'on' });
    expect(res.status).toBe(404);
    expect(three).not.toHaveBeenCalled();
    expect(four).not.toHaveBeenCalled();
  });
});

describe('an unfilled slot serves nothing', () => {
  const routes: { method: 'GET' | 'POST'; path: string }[] = [
    { method: 'POST', path: '/api/register/challenge' },
    { method: 'POST', path: '/api/register' },
    { method: 'GET', path: '/mac/pending-key' },
  ];
  const REGISTER_ROUTES = new Set(['POST /api/register/challenge', 'POST /api/register', 'GET /mac/pending-key']); // filled by piece 5: served while REGISTRATION is on, its gates pinned in registration-routes.test.ts
  const FILLED_READER_ROUTES = new Set(['POST /api/register/challenge', 'POST /api/register', 'POST /api/answers/ids', 'POST /api/answering/begin', 'POST /api/answering/start', 'POST /api/answering/stop', 'POST /api/answers', 'POST /api/answers/held', 'POST /api/answering/switch/begin', 'POST /api/answering/switch']);
  for (const state of STATES.slice(0, 4)) {
    for (const macRoutes of [true, false]) {
      it(`${state.name}, MAC_ROUTES ${macRoutes ? 'on' : 'off'}`, async () => {
        const w = await world();
        const env = envOf(state, macRoutes);
        for (const r of routes) {
          if (state.on.REGISTRATION && REGISTER_ROUTES.has(`${r.method} ${r.path}`)) continue;
          for (const who of WHO) {
            const res = await w.call(who, r.method, r.path, env);
            const label = `${r.method} ${r.path} as ${who}`;
            expect(res.status, label).toBe(who === 'sam' && FILLED_READER_ROUTES.has(`${r.method} ${r.path}`) ? 403 : partA(who, r.path, macRoutes)); // a filled reader route refuses another reader in routes.ts
            expect(w.newTables(), label).toEqual([]);
          }
        }
      });
    }
  }
});

describe('a slot never shadows a Part A path', () => {
  it("leaves Part A's answers standing", async () => {
    const spies = Array.from({ length: 10 }, () => spy('"slot"'));
    const reader: SlotRoute[] = [];
    const mac: SlotRoute[] = [];
    let i = 0;
    for (const setting of ['ANSWERS', 'REGISTRATION'] as const) {
      reader.push(readerRoute('GET', /^\/api\/state$/, setting, spies[i++]!));
      reader.push(readerRoute('POST', /^\/api\/visit$/, setting, spies[i++]!));
      reader.push(readerRoute('POST', /^\/api\/chat\/q-1$/, setting, spies[i++]!));
      mac.push(readerRoute('GET', /^\/mac\/waiting$/, setting, spies[i++]!));
      mac.push({ method: 'PUT', path: /^\/mac\/display$/, setting, handle: spies[i++]! } as unknown as SlotRoute);
    }
    const shadowing = await world([{ reader, mac }]);
    const baseline = await world([]);
    const envs = [
      { ...baseEnv, ANSWERS: 'on', CHECK_OFF: 'on', ANSWER_KEY: KEY_A },
      { ...baseEnv, REGISTRATION: 'on' },
    ];
    const tries: { who: Who; method: string; path: string }[] = [
      { who: 'owner', method: 'GET', path: '/api/state' },
      { who: 'owner', method: 'POST', path: '/api/visit' },
      { who: 'owner', method: 'POST', path: '/api/chat/q-1' },
      { who: 'mac', method: 'GET', path: '/mac/waiting' },
      { who: 'mac', method: 'PUT', path: '/mac/display' },
    ];
    for (const env of envs) {
      for (const t of tries) {
        const got = await shadowing.call(t.who, t.method, t.path, env);
        const want = await baseline.call(t.who, t.method, t.path, env);
        const label = `${t.method} ${t.path}`;
        expect(got.status, label).toBe(want.status);
        expect(await got.text(), label).toBe(await want.text());
      }
      expect((await baseline.call('owner', 'GET', '/api/state', env)).status).toBe(200);
      expect((await baseline.call('owner', 'POST', '/api/visit', env)).status).toBe(204);
      expect((await baseline.call('owner', 'POST', '/api/chat/q-1', env)).status).toBe(400);
      expect((await baseline.call('mac', 'GET', '/mac/waiting', env)).status).toBe(200);
    }
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
});

describe('a filled slot without answering deps serves nothing', () => {
  it('is 404 for every route, and no spy runs', async () => {
    const f = filledSlot();
    const w = await world([f.slot], { answering: false });
    for (const env of [{ ...baseEnv, ANSWERS: 'on', CHECK_OFF: 'on', ANSWER_KEY: KEY_A }, { ...baseEnv, REGISTRATION: 'on' }]) {
      for (const setting of SETTINGS) {
        expect((await w.call('owner', 'POST', `/api/test-${LETTER[setting]}`, env)).status).toBe(404);
        expect((await w.call('mac', 'GET', `/mac/test-${LETTER[setting]}`, env)).status).toBe(404);
      }
    }
    for (const s of f.all) expect(s).not.toHaveBeenCalled();
    expect(w.newTables()).toEqual([]);
  });

  it('never matches a route whose pattern holds g or y, and only the right method', async () => {
    const g = spy();
    const y = spy();
    const ok = spy();
    const get = spy();
    const slot: RouteSlot = {
      reader: [
        readerRoute('POST', /^\/api\/test-g$/g, 'ANSWERS', g),
        readerRoute('POST', /^\/api\/test-y$/y, 'ANSWERS', y),
        readerRoute('POST', /^\/api\/test-ok$/, 'ANSWERS', ok),
        readerRoute('GET', /^\/api\/test-m$/, 'ANSWERS', get),
      ],
      mac: [],
    };
    const w = await world([slot]);
    const env = { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: KEY_A };
    for (let n = 0; n < 2; n++) {
      expect((await w.call('owner', 'POST', '/api/test-g', env)).status).toBe(404);
      expect((await w.call('owner', 'POST', '/api/test-y', env)).status).toBe(404);
    }
    expect(g).not.toHaveBeenCalled();
    expect(y).not.toHaveBeenCalled();
    expect((await w.call('owner', 'POST', '/api/test-ok', env)).status).toBe(200);
    expect(ok).toHaveBeenCalledTimes(1);
    expect((await w.call('owner', 'POST', '/api/test-m', env)).status).toBe(404);
    expect(get).not.toHaveBeenCalled();
    expect((await w.call('owner', 'GET', '/api/test-m', env)).status).toBe(200);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("gives a reader's GET slot route to the owner alone; a second reader is refused by the lock", async () => {
    const get = spy();
    const w = await world([{ reader: [readerRoute('GET', /^\/api\/test-get$/, 'ANSWERS', get)], mac: [] }]);
    const env = { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: KEY_A };
    const locked = await world([{ reader: [readerRoute('GET', /^\/api\/test-get$/, 'ANSWERS', get)], mac: [] }], { locked: true });
    const sam = await locked.call('sam', 'GET', '/api/test-get', env);
    expect(sam.status).toBe(403);
    expect(await sam.json()).toEqual({ refused: 'owner-only' });
    for (const who of ['mac', 'nobody'] as const) {
      expect((await w.call(who, 'GET', '/api/test-get', env)).status, who).toBe(403);
    }
    expect(get).not.toHaveBeenCalled();
    expect((await w.call('owner', 'GET', '/api/test-get', env)).status).toBe(200);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('skips a route whose pattern is not a pattern', async () => {
    const bad = spy();
    const ok = spy();
    const slot: RouteSlot = {
      reader: [{ method: 'POST', path: '/api/test-b', setting: 'ANSWERS', handle: bad } as unknown as SlotRoute, readerRoute('POST', /^\/api\/test-b$/, 'ANSWERS', ok)],
      mac: [],
    };
    const w = await world([slot]);
    const env = { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: KEY_A };
    expect((await w.call('owner', 'POST', '/api/test-b', env)).status).toBe(200);
    expect(bad).not.toHaveBeenCalled();
    expect(ok).toHaveBeenCalledTimes(1);
  });

  it('is never asked outside /api/ for a reader or /mac/ for the Mac', async () => {
    const outside = spy();
    const macOutside = spy();
    const bare = spy();
    const slot: RouteSlot = {
      reader: [readerRoute('GET', /^\/test-x$/, 'ANSWERS', outside), readerRoute('POST', /^\/mac\/test-q$/, 'ANSWERS', bare), readerRoute('POST', /^\/other$/, 'ANSWERS', bare)],
      mac: [readerRoute('POST', /^\/api\/test-q$/, 'ANSWERS', macOutside), readerRoute('GET', /^\/mac$/, 'ANSWERS', bare)],
    };
    const w = await world([slot]);
    const env = { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: KEY_A };
    expect(await (await w.call('owner', 'GET', '/test-x', env)).text()).toBe('page');
    expect((await w.call('owner', 'POST', '/api/test-q', env)).status).toBe(404);
    expect((await w.call('mac', 'POST', '/mac/test-q', env)).status).toBe(404);
    expect((await w.call('mac', 'GET', '/mac', env)).status).toBe(404);
    expect((await w.call('owner', 'POST', '/other', env)).status).toBe(404);
    for (const s of [outside, macOutside, bare]) expect(s).not.toHaveBeenCalled();
  });
});

describe('handle gets no caller', () => {
  it('holds exactly the six context keys', async () => {
    const f = filledSlot();
    const w = await world([f.slot]);
    const env = { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: KEY_A };
    expect((await w.call('owner', 'POST', '/api/test-a', env)).status).toBe(200);
    expect((await w.call('mac', 'GET', '/mac/test-a', env)).status).toBe(200);
    for (const s of [f.reader.ANSWERS, f.mac.ANSWERS]) {
      expect(s).toHaveBeenCalledTimes(1);
      const ctx = s.mock.calls[0]![1] as unknown as Record<string, unknown>;
      expect(Object.keys(ctx).sort()).toEqual(['answers', 'keys', 'newId', 'now', 'settings', 'store']);
      expect((ctx.newId as () => string)()).toBe(idOf(7));
      expect((ctx.newId as () => string)()).toMatch(ANSWER_ID_RE);
      expect((ctx.now as () => number)()).toBe(NOW);
      const c = ctx as unknown as SlotContext;
      expect(c.settings.project).toBe(P);
      expect(c.settings.answers).not.toBeNull();
      expect(typeof c.store.display).toBe('function');
      expect(typeof c.answers.countReady).toBe('function');
      expect(typeof c.keys.chain).toBe('function');
      expect(c.keys.key).toBe(FP_A);
    }
  });

  it('carries the registration settings and no trusted key while only REGISTRATION is on', async () => {
    const f = filledSlot();
    const w = await world([f.slot]);
    expect((await w.call('owner', 'POST', '/api/test-r', { ...baseEnv, REGISTRATION: 'on' })).status).toBe(200);
    const c = f.reader.REGISTRATION.mock.calls[0]![1];
    expect(c.settings.registration).toBe(true);
    expect(c.settings.answers).toBeNull();
    expect(c.keys.key).toBeNull();
    expect(typeof c.answers.pendingKey).toBe('function');
    expect(await c.answers.pendingKey(P)).toBeNull();
  });
});

describe("a slot's response", () => {
  it('goes out with the headers every response carries', async () => {
    const f = filledSlot();
    const w = await world([f.slot]);
    const res = await w.call('owner', 'POST', '/api/test-a', { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: KEY_A });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy')).not.toBeNull();
    expect(res.headers.get('Cache-Control')).toBe('no-store, private');
  });
});

describe("the slot context's answers and keys", () => {
  it('are the request own store and its one reverifier, under the trusted key, with one budget', async () => {
    const rows: AnswerRow[] = [];
    const COUNT = REVERIFY_PER_CALL + 10;
    let forged: AnswerRow;
    const seen: { good?: boolean; forged?: boolean; found?: boolean; trueCount?: number; refusedLast?: boolean; afterBudget?: boolean } = {};
    const handle = vi.fn<SlotRoute['handle']>(async (_req, ctx) => {
      seen.good = await ctx.keys.chain(rows[0]!);
      seen.forged = await ctx.keys.chain(forged);
      seen.found = (await ctx.answers.liveAnswer(P, 'q-1')) !== null;
      let trues = 0;
      let last = true;
      for (let i = 1; i < COUNT; i++) {
        last = await ctx.keys.chain(rows[i]!);
        if (last) trues++;
      }
      seen.trueCount = trues;
      seen.refusedLast = !last;
      seen.afterBudget = (await ctx.answers.liveAnswer(P, `q-${COUNT}`)) !== null;
      return new Response('{}');
    });
    const slot: RouteSlot = { reader: [readerRoute('POST', /^\/api\/test-w$/, 'ANSWERS', handle as Spy)], mac: [] };
    const w = await world([slot]);
    const { row: session, sessionKey } = await chains.onSession(idOf(1));
    put(w.raw, 'sessions', session);
    for (let i = 1; i <= COUNT; i++) {
      const at = new Date(Date.parse(AT) + i * 1000).toISOString();
      const a = await chains.answer(idOf(100 + i), session, sessionKey, { item: `q-${i}` }, { at });
      put(w.raw, 'answers', a);
      rows.push(a);
    }
    forged = await chains.answer(idOf(900), session, sessionKey, { item: 'q-90' }, { at: new Date(Date.parse(AT) + 900_000).toISOString() });
    forged.signature = flipByte(forged.signature);
    const res = await w.call('owner', 'POST', '/api/test-w', { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: chains.answerKeyText() });
    expect(res.status).toBe(200);
    expect(seen.good).toBe(true);
    expect(seen.forged).toBe(false);
    expect(seen.found).toBe(true);
    expect(seen.refusedLast).toBe(true);
    expect(seen.trueCount).toBeLessThan(COUNT - 1);
    expect(seen.afterBudget).toBe(false);
  });
});

describe('the slot files', () => {
  const NAMES = ['register', 'card', 'session', 'hold', 'answers', 'switch'];
  const text = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');

  it('are registration points only', () => {
    for (const n of NAMES.filter((x) => x !== 'register' && x !== 'session' && x !== 'answers' && x !== 'switch')) { // register.ts is filled by piece 5, session.ts by piece 8a, answers.ts by piece 9
      expect(text(`../src/slots/${n}.ts`), n).toBe("import type { RouteSlot } from './types.ts';\n\nexport const slot: RouteSlot = { reader: [], mac: [] };\n");
    }
  });

  it('the answers slot registers exactly its seven routes under ANSWERS', async () => {
    const { slot } = await import('../src/slots/answers.ts');
    expect(slot.reader.map((r) => [r.method, r.path.source, r.setting])).toEqual([
      ['POST', '^\\/api\\/answering\\/stop$', 'ANSWERS'],
      ['POST', '^\\/api\\/answers$', 'ANSWERS'],
      ['POST', '^\\/api\\/answers\\/held$', 'ANSWERS'],
      ['POST', '^\\/api\\/answers\\/withdraw$', 'ANSWERS'],
      ['POST', '^\\/api\\/answers\\/now$', 'ANSWERS'],
    ]);
    expect(slot.mac.map((r) => [r.method, r.path.source, r.setting])).toEqual([
      ['GET', '^\\/mac\\/answers$', 'ANSWERS'],
      ['POST', '^\\/mac\\/answer-receipts$', 'ANSWERS'],
    ]);
    for (const r of [...slot.reader, ...slot.mac]) expect(r.path.flags, r.path.source).toBe('');
  });

  it('the withdraw route is 404 with ANSWERS off, and reads no table', async () => {
    const w = await world();
    expect((await w.call('owner', 'POST', '/api/answers/withdraw', baseEnv)).status).toBe(404);
    expect(w.newTables()).toEqual([]);
  });

  it('switch.ts registers exactly the two switch routes', async () => {
    const { slot } = await import('../src/slots/switch.ts');
    expect(slot.mac).toEqual([]);
    expect(slot.reader.map((r) => [r.method, r.path.source, r.path.flags, r.setting])).toEqual([['POST', '^\\/api\\/answering\\/switch\\/begin$', '', 'CHECK_OFF'], ['POST', '^\\/api\\/answering\\/switch$', '', 'CHECK_OFF']]);
  });

  it('are read by one line each, and name no slot', () => {
    const routes = text('../src/routes.ts');
    for (const n of NAMES) {
      expect(routes.split(`from './slots/${n}.ts'`).length - 1, n).toBe(1);
      const own = text(`../src/slots/${n}.ts`);
      expect(/from '\.\/(?!types\.ts')/.test(own), `${n} imports another slot`).toBe(false);
    }
  });
});
