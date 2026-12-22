// Test helper only: a Worker over an in-memory answers store, with made-up callers and a movable clock.
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { makeHandler } from '../src/routes.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { newReverifyCache } from '../src/answers-store.ts';
import { d1Store } from '../src/store.ts';
import type { KeySource } from '../src/access.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';
import { NEW_TABLES_RE, answersD1 } from './answers-d1.ts';
import { HOST, P, idOf, makeChains } from './answer-chains.ts';
import type { Chains } from './answer-chains.ts';

export type Who = 'owner' | 'sam' | 'mac' | 'nobody';
export const WHO: Who[] = ['owner', 'sam', 'mac', 'nobody'];
export const ORIGIN = `https://${HOST}`;

const iss = `https://${TEAM}`;
const EXP_S = 60_000_000_000;

/** The made-up team, made once for the whole file. */
let teamOnce: ReturnType<typeof makeTeam> | null = null;
const team = () => (teamOnce ??= makeTeam());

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

export interface WorldOptions {
  /** Settings laid over the default, which has `ANSWERS` on and the made-up passkey as the one answer key. */
  env?: Record<string, unknown>;
  /** The display put at the start: the default is the version-2 example, `null` puts none. */
  display?: object | null;
  /** Added to `Date.now()` for the Worker's clock. */
  skewMs?: number;
  /** Without it the handler is built with the lock's test seam on. */
  locked?: true;
}

export async function sessionWorld(o: WorldOptions = {}) {
  const tm = await team();
  const chains: Chains = await makeChains();
  const t = answersD1();
  const clock = { skewMs: o.skewMs ?? 0 };
  const now = (): number => Date.now() + clock.skewMs;
  const tokens: Record<Exclude<Who, 'nobody'>, string> = {
    owner: await tm.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: EXP_S }),
    sam: await tm.sign({ iss, aud: [AUD_SITE], sub: 'u2', email: 'sam@example.test', exp: EXP_S }),
    mac: await tm.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: EXP_S }),
  };
  const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const base = d1Store(t.db);
  const display = o.display === undefined ? exampleDisplayV2 : o.display;
  if (display !== null) {
    const at = new Date(Date.now()).toISOString();
    const prepared = await prepareDisplayWrite(JSON.stringify(display), at);
    if (!prepared.ok) throw new Error(prepared.error);
    await base.replaceDisplay(prepared, at);
  }
  let n = 0;
  const handler = makeHandler({
    store: base,
    keys,
    now,
    newId: () => idOf(++n),
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    answering: {
      db: t.db,
      cache: newReverifyCache(),
      sha256: webcryptoSha256,
      verifyDer: webcryptoVerifyDer,
      verifyRaw: webcryptoVerifyRaw,
      newId: () => idOf(++n),
    },
    ...(o.locked === true ? {} : { unlockedForTests: true as const }),
  });
  const env: Record<string, unknown> = { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: chains.answerKeyText(), ...o.env };

  const request = (who: Who, method: string, path: string, body: string | undefined, e: Record<string, unknown>): Promise<Response> => {
    const h = new Headers();
    if (who !== 'nobody') h.set('Cf-Access-Jwt-Assertion', tokens[who]);
    const init: RequestInit = { method, headers: h };
    if (method !== 'GET') {
      h.set('Origin', ORIGIN);
      h.set('Content-Type', 'application/json');
      init.body = body ?? '{}';
    }
    t.log.length = 0;
    return handler(new Request(ORIGIN + path, init), e);
  };
  /** A body that is not text is sent as its JSON. */
  const call = (who: Who, method: string, path: string, body?: unknown, e: Record<string, unknown> = env): Promise<Response> =>
    request(who, method, path, body === undefined || typeof body === 'string' ? body : JSON.stringify(body), e);
  /** A page's fetcher: the request is made from the method, headers and body of `init` alone. */
  const fetcherFor =
    (who: Who) =>
    (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> => {
      const h = new Headers(init.headers);
      if (who !== 'nobody') h.set('Cf-Access-Jwt-Assertion', tokens[who]);
      const method = init.method ?? 'GET';
      // A browser sets Origin on every non-GET request; page code cannot, so it is set here whatever was given.
      if (method !== 'GET') h.set('Origin', ORIGIN);
      const r: RequestInit = { method, headers: h };
      if (init.body !== undefined) r.body = init.body;
      t.log.length = 0;
      return handler(new Request(ORIGIN + path, r), env);
    };
  const newTables = (): string[] => t.log.filter((sql) => NEW_TABLES_RE.test(sql));
  return { handler, env, raw: t.raw, log: t.log, newTables, call, fetcherFor, chains, clock };
}
export type SessionWorld = Awaited<ReturnType<typeof sessionWorld>>;
