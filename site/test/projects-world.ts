// Test helper only: the Worker in its list form over an in-memory store, two made-up projects each with its own display,
// machine, passkey and rows in every table, and callers that sign in as each.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { LOCK_HEADER } from '../../format/contract.js';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import type { MadeUpKey } from '../../format/test-p256.ts';
import type { KeySource } from '../src/access.ts';
import { newReverifyCache } from '../src/answers-store.ts';
import { heavyStore } from '../src/heavy-store.ts';
import { liveStore } from '../src/live-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import type { RoomPort } from '../src/room-port.ts';
import { makeHandler } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import type { D1Like } from '../src/store.ts';
import { answersD1, d1Calls } from './answers-d1.ts';
import { AT, BUILT, DAY, HOST, idOf, makeChains, put } from './answer-chains.ts';
import { lockHeader } from './lock-sign.ts';
import { AUD_MAC, AUD_SITE, TEAM, makeTeam } from './tokens.ts';

export type Who = 'owner' | 'sam' | 'alphaMac' | 'betaMac' | 'none';
export type Project = 'alpha' | 'beta';
export const PROJECTS: readonly Project[] = ['alpha', 'beta'];
export const ORIGIN = `https://${HOST}`;
/** The Worker's clock: inside every session's window. */
export const NOW = '2026-12-03T10:05:00Z';
const BASE_AT = Date.parse('2026-12-03T10:00:00.000Z');
const EXP_S = 60_000_000_000;
const iss = `https://${TEAM}`;
const SCHEMA_PULSE = readFileSync(join(import.meta.dirname, '..', 'schema-pulse.sql'), 'utf8');
const SCHEMA_HEAVY = readFileSync(join(import.meta.dirname, '..', 'schema-heavy.sql'), 'utf8');
const SCHEMA_LIVE = readFileSync(join(import.meta.dirname, '..', 'schema-live.sql'), 'utf8');

/** Each project's made-up machine key id. */
export const MAC_KEY_ID: Record<Project, string> = { alpha: 'a1'.repeat(16) + '.access', beta: 'b2'.repeat(16) + '.access' };
/** The tables that hold a project column, and the order their rows are read in. */
export const TABLES = ['display_chunk', 'display_current', 'message', 'chat', 'hold', 'visit', 'issued', 'sessions', 'switches', 'answers', 'answer_receipts', 'pending_key'] as const;

let teamOnce: ReturnType<typeof makeTeam> | null = null;
const team = () => (teamOnce ??= makeTeam());

const RECEIPT_ITEM = exampleDisplayV2.items[0]!.id;

export interface WorldOptions {
  /** Laid over the world's settings; a key given as `undefined` is left out. */
  env?: Record<string, unknown>;
  /** Gives the handler its database and the pulse table, so writes bump counters and a held read can be held. */
  pulse?: boolean;
  /** The heavy store and its tables, over the same database (the pulse table comes with it). */
  heavy?: boolean;
  /** The live chat's store and tables, over the same database. */
  live?: boolean;
  /** The handler's `unlockedForTests`: no lock gate. */
  unlocked?: boolean;
  /** The rooms of the live lines; missing, the handler has none. */
  rooms?: (project: string) => RoomPort;
  /** What a held read sleeps through; the clock moves only when the caller moves it with `advance`. */
  sleep?: (ms: number) => Promise<void>;
}

export async function projectsWorld(opts: WorldOptions = {}) {
  const tm = await team();
  const chains = { alpha: await makeChains(), beta: await makeChains() };
  const t = answersD1();

  // A read of one project's rows made to fail, for a statement of the given shape; the others reach the real database.
  let failing: { sql: RegExp; project: string } | null = null;
  const db: D1Like = {
    prepare(sql: string) {
      const inner = t.db.prepare(sql);
      return {
        bind(...v: unknown[]) {
          const bound = inner.bind(...v);
          if (failing === null || !failing.sql.test(sql) || !v.includes(failing.project)) return bound;
          const down = (): Promise<never> => Promise.reject(new Error('down'));
          return { run: down, all: down, first: down };
        },
      };
    },
    batch: (s) => t.db.batch(s),
  };

  const tokens: Record<Exclude<Who, 'none'>, string> = {
    owner: await tm.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: EXP_S }),
    sam: await tm.sign({ iss, aud: [AUD_SITE], sub: 'u2', email: 'sam@example.test', exp: EXP_S }),
    alphaMac: await tm.sign({ iss, aud: [AUD_MAC], sub: '', common_name: MAC_KEY_ID.alpha, exp: EXP_S }),
    betaMac: await tm.sign({ iss, aud: [AUD_MAC], sub: '', common_name: MAC_KEY_ID.beta, exp: EXP_S }),
  };
  const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };

  /** The path of every request the Worker passed to its assets, in order. */
  const assetPaths: string[] = [];
  let clock = Date.parse(NOW);
  let n = 1000;
  const store = d1Store(db);
  const wired = opts.pulse === true || opts.heavy === true;
  if (wired) t.raw.exec(SCHEMA_PULSE);
  if (opts.heavy === true) t.raw.exec(SCHEMA_HEAVY);
  if (opts.live === true) t.raw.exec(SCHEMA_LIVE);
  const handler = makeHandler({
    store,
    keys,
    now: () => clock,
    newId: () => idOf(++n),
    assets: {
      fetch: async (r: Request) => {
        assetPaths.push(new URL(r.url).pathname);
        return new Response('page', { headers: { 'Content-Type': 'text/html' } });
      },
    },
    answering: { db, cache: newReverifyCache(), sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw, newId: () => idOf(++n) },
    ...(wired ? { db } : {}),
    ...(opts.heavy === true ? { heavy: heavyStore(db) } : {}),
    ...(opts.live === true ? { live: liveStore(db) } : {}),
    ...(opts.unlocked === true ? { unlockedForTests: true as const } : {}),
    ...(opts.sleep !== undefined ? { sleep: opts.sleep } : {}),
    ...(opts.rooms !== undefined ? { rooms: opts.rooms } : {}),
  });

  const entries = [
    { id: 'alpha', readers: ['owner', 'sam'], macKeyId: MAC_KEY_ID.alpha, answerKey: chains.alpha.answerKeyText() },
    { id: 'beta', readers: ['owner'], macKeyId: MAC_KEY_ID.beta, answerKey: chains.beta.answerKeyText() },
  ];
  const env: Record<string, unknown> = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD_SITE: AUD_SITE,
    READERS: 'owner=owner@example.test;sam=sam@example.test',
    MAC_ROUTES: 'on',
    ACCESS_AUD_MAC: AUD_MAC,
    CHAT: 'on',
    SITE_HOST: HOST,
    ANSWERS: 'on',
    PROJECTS: JSON.stringify(entries),
    ...opts.env,
  };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];

  // Each project's own rows in every table, and one live session whose key signs its requests.
  const live: Record<Project, { id: string; key: MadeUpKey }> = {} as never;
  for (const [i, p] of PROJECTS.entries()) {
    const display = { ...exampleDisplayV2, project: { id: p, name: `${p} display` } };
    const at = new Date(clock).toISOString();
    const prepared = await prepareDisplayWrite(JSON.stringify(display), at);
    if (!prepared.ok) throw new Error(prepared.error);
    await store.replaceDisplay(prepared, at);
    await store.addMessage({ project: p, item: RECEIPT_ITEM, from: 'owner', text: `a question for ${p}` }, idOf(10 + i), at);
    await store.settle(p, RECEIPT_ITEM, at);
    await store.setHold(p, RECEIPT_ITEM, at);
    await store.visit('owner', p, at);

    const c = chains[p];
    const session = await c.onSession(idOf(20 + i), { project: p });
    put(t.raw, 'sessions', session.row);
    live[p] = { id: session.row.id, key: session.sessionKey };
    put(t.raw, 'switches', await c.onSwitch(idOf(30 + i), { project: p }));
    put(t.raw, 'issued', { answer: idOf(40 + i), project: p, item: RECEIPT_ITEM, day: DAY, builtFrom: BUILT, issuedAt: AT, usedAt: null });
    const answer = await c.answer(idOf(50 + i), session.row, session.sessionKey, { project: p, item: RECEIPT_ITEM });
    put(t.raw, 'answers', answer);
    put(t.raw, 'answer_receipts', { answer: answer.id, project: p, state: 'picked-up', commit: null, reason: null, at: AT });
    t.raw.prepare('INSERT INTO pending_key (project, challenge, challenge_at) VALUES (?, ?, ?)').run(p, `${p}-challenge`.padEnd(43, 'x'), AT);
  }

  const lockOf = (project: Project, method: string, path: string, body?: string): Promise<string> =>
    lockHeader(live[project].key, live[project].id, method, path, body, clock);

  /** A request as `who`; a lock of a project signs it under that project's live session. A path is given whole, query and all. */
  const callWith = async (who: Who, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> => {
    const h = new Headers(headers);
    if (who !== 'none') h.set('Cf-Access-Jwt-Assertion', tokens[who]);
    const init: RequestInit = { method, headers: h };
    if (method !== 'GET') {
      if (!h.has('Origin')) h.set('Origin', ORIGIN);
      if (!h.has('Content-Type')) h.set('Content-Type', 'application/json');
      init.body = body === undefined ? '{}' : typeof body === 'string' ? body : JSON.stringify(body);
    }
    return handler(new Request(ORIGIN + path, init), env);
  };

  const call = async (who: Who, method: string, path: string, body?: unknown, lock?: Project): Promise<Response> => {
    if (lock === undefined) return callWith(who, method, path, body);
    const text = method === 'GET' ? undefined : body === undefined ? '{}' : typeof body === 'string' ? body : JSON.stringify(body);
    return callWith(who, method, path, body, { [LOCK_HEADER]: await lockOf(lock, method, path, text) });
  };

  /** Every table's rows of a project, ordered. */
  const rows = (project: string): Record<string, unknown[]> =>
    Object.fromEntries(TABLES.map((table) => [table, t.raw.prepare(`SELECT * FROM ${table} WHERE project = ? ORDER BY rowid`).all(project)]));

  /** Keeps `count` honest answers of a project, each in a session of its own, item `<project>-<i>`, a second apart, oldest first. */
  const seedCut = async (project: Project, count: number): Promise<void> => {
    const c = chains[project];
    const base = project === 'alpha' ? 5000 : 6000;
    for (let i = 0; i < count; i++) {
      const s = await c.onSession(idOf(base + i), { project });
      put(t.raw, 'sessions', s.row);
      const at = new Date(BASE_AT + (i + 1) * 1000).toISOString();
      put(t.raw, 'answers', await c.answer(idOf(base + 500 + i), s.row, s.sessionKey, { project, item: `${project}-${i}` }, { at }));
    }
  };

  /** The Worker's settings and bindings for its daily timer. */
  const timerEnv = (): Record<string, unknown> => ({ ...env, DB: t.db, ASSETS: { fetch: async () => new Response('') } });

  return {
    call,
    callWith,
    lockOf,
    rows,
    seedCut,
    timerEnv,
    /** Moves the Worker's clock on. */
    advance(ms: number): void {
      clock += ms;
    },
    db: t.db,
    raw: t.raw,
    calls: (): number => d1Calls(t.db),
    assetPaths,
    chains,
    live,
    /** From now on, a statement of this shape that binds the project fails. */
    failRead(project: Project, sql: RegExp): void {
      failing = { project, sql };
    },
  };
}
