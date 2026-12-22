// Test helper only: a Worker over in-memory answers, heavy and pulse tables, a started session, a made-up passkey,
// signed /api calls (the lock is on), the Mac's calls, and made-up heavy entries with their approvals.
// The tests move the clock with fake timers (`Date` only); the Worker's clock and SQLite's `strftime` both read it.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';
import { challengeOfJson } from '../../format/contract.js';
import type { Display, HeavyEntry } from '../../format/display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import type { MadeUpKey } from '../../format/test-p256.ts';
import { approvalText, heavyKey, textHash } from '../../heavy/proof.js';
import { madeUpAssertion } from '../../heavy/test-assertion.ts';
import type { KeySource } from '../src/access.ts';
import { newReverifyCache } from '../src/answers-store.ts';
import type { SessionRow } from '../src/answers-store.ts';
import { counted } from '../src/counted-d1.ts';
import { heavyStore } from '../src/heavy-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { makeHandler } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';
import { HOST, P, idOf, makeChains, put } from './answer-chains.ts';
import { heavyD1 } from './heavy-d1.ts';
import { signedInit } from './lock-sign.ts';

const PULSE_SQL = readFileSync(join(import.meta.dirname, '..', 'schema-pulse.sql'), 'utf8');

export { HOST, P, idOf };
export const ORIGIN = `https://${HOST}`;
/** The Worker's clock when a test starts: inside the session's span. */
export const START = '2026-12-03T10:05:00.000Z';
const SWITCH_FROM = '2026-12-03T09:00:00Z';
const iss = `https://${TEAM}`;
const EXP_S = 60_000_000_000;

export type Mode = 'on' | 'off';
export type Who = 'owner' | 'sam' | 'mac';
export type Env = Record<string, unknown>;

let teamOnce: ReturnType<typeof makeTeam> | null = null;
const team = () => (teamOnce ??= makeTeam());

const baseEnv: Env = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  READERS: 'owner=owner@example.test;sam=sam@example.test',
  MAC_ROUTES: 'on',
  ACCESS_AUD_MAC: AUD_MAC,
  MAC_KEY_ID: KEY_ID,
  CHAT: 'on',
  PROJECT: P,
};

export interface EntryParts {
  action?: string;
  params?: Record<string, string>;
  group?: string;
  title?: string;
  text?: string[];
}

/** A made-up heavy entry of the world's project, its key computed as the site computes it. */
export async function entryOf(parts: EntryParts = {}): Promise<HeavyEntry> {
  const action = parts.action ?? 'approve-card';
  const params = parts.params ?? { round: 'r-1', rev: 'r1', option: '2' };
  return {
    key: await heavyKey(P, action, params, webcryptoSha256),
    project: P,
    action,
    group: parts.group ?? 'round-1',
    params,
    title: parts.title ?? 'Approve this option',
    text: parts.text ?? ['Line one of the decision', 'Line two of the decision'],
  };
}

/** The text hash the site computes for an entry. */
export const hashOf = (e: HeavyEntry): Promise<string> => textHash(P, e.action, e.params, e.text, webcryptoSha256);

/** The world's example display with these heavy entries. */
export const displayWith = (heavy: HeavyEntry[]): Display => ({ ...exampleDisplayV2, heavy });

/** What a test may change in an approval before it is sent. */
export interface ApproveOver {
  /** The `from` the assertion is signed over; missing, the issued one. */
  signedFrom?: string;
  /** The exact text the assertion is signed over; missing, the site's approval text. */
  signedText?: string;
  /** The key that signs; missing, the made-up passkey. */
  signWith?: MadeUpKey;
  /** Fields laid over the body after it is built. */
  body?: Record<string, unknown>;
}

export interface Approved {
  id: string;
  res: Response;
  body: Record<string, unknown>;
  /** The request body's size in bytes. */
  bytes: number;
}

/**
 * `mode` is the answering mode the session is in (off needs CHECK_OFF, which the world switches on). The settings are
 * HEAVY and ANSWERS on; `env` is laid over them, and a key given as `undefined` is left out.
 */
export async function heavyWorld(opts: { mode?: Mode; env?: Env } = {}) {
  const mode = opts.mode ?? 'on';
  const tm = await team();
  const chains = await makeChains();
  const t = heavyD1();
  t.raw.exec(PULSE_SQL);
  const tokens: Record<Who, string> = {
    owner: await tm.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: EXP_S }),
    sam: await tm.sign({ iss, aud: [AUD_SITE], sub: 'u2', email: 'sam@example.test', exp: EXP_S }),
    mac: await tm.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: EXP_S }),
  };
  const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const plain = d1Store(t.db);
  const at = new Date().toISOString();
  const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplayV2), at);
  if (!prepared.ok) throw new Error(prepared.error);
  await plain.replaceDisplay(prepared, at);

  const env: Env = {
    ...baseEnv,
    ANSWERS: 'on',
    HEAVY: 'on',
    ANSWER_KEY: chains.answerKeyText(),
    SITE_HOST: HOST,
    ...(mode === 'off' ? { CHECK_OFF: 'on' } : {}),
    ...opts.env,
  };

  let session: SessionRow;
  let sessionKey: MadeUpKey;
  if (mode === 'on') {
    ({ row: session, sessionKey } = await chains.onSession(idOf(1)));
  } else {
    const device = await madeUpKey();
    const sw = await chains.offSwitch(idOf(5), device, { from: SWITCH_FROM });
    put(t.raw, 'switches', sw);
    ({ row: session, sessionKey } = await chains.offSession(idOf(1), sw, device));
  }
  put(t.raw, 'sessions', session);

  let n = 1000;
  const newId = (): string => idOf(++n);
  const cache = newReverifyCache();
  const sleeps: number[] = [];
  const hooks: { onSleep: ((count: number) => Promise<void> | void) | null } = { onSleep: null };
  const last = { queries: 0 };

  // One handler over one counted database for each request, as the Worker's entry makes them, so `queries` counts one request.
  const build = () => {
    const c = counted(t.db);
    const handler = makeHandler({
      store: d1Store(c.db),
      keys,
      now: () => Date.now(),
      newId,
      assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
      db: c.db,
      heavy: heavyStore(c.db),
      answering: { db: c.db, cache, sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw, newId },
      sleep: async (ms: number) => {
        sleeps.push(ms);
        if (hooks.onSleep !== null) await hooks.onSleep(sleeps.length);
        vi.setSystemTime(Date.now() + ms);
      },
      queries: c.used,
    });
    return { handler, used: c.used };
  };

  const merged = (e: Env): Env => {
    const out: Env = { ...env, ...e };
    for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
    return out;
  };
  const run = async (req: Request, e: Env): Promise<Response> => {
    const b = build();
    const res = await b.handler(req, merged(e));
    last.queries = b.used();
    return res;
  };
  const bodyText = (method: string, body: unknown): string | undefined =>
    body === undefined ? (method === 'GET' ? undefined : '{}') : typeof body === 'string' ? body : JSON.stringify(body);

  /** A reader's /api call, signed by the world's session key at the Worker's clock. `who` is the sign-in (the owner's by default). */
  const api = async (method: string, path: string, body?: unknown, e: Env = {}, who: Who = 'owner'): Promise<Response> => {
    const text = bodyText(method, body);
    const init = await signedInit(sessionKey, session.id, method, path, text);
    const h = new Headers(init.headers);
    h.set('Cf-Access-Jwt-Assertion', tokens[who]);
    if (method !== 'GET') {
      h.set('Origin', ORIGIN);
      h.set('Content-Type', 'application/json');
    }
    return run(new Request(ORIGIN + path, { ...init, headers: h }), e);
  };

  /** A call with a sign-in only, as the Mac's routes are called (no lock header, no Origin). */
  const as = (who: Who, method: string, path: string, body?: unknown, headers: Record<string, string> = {}, e: Env = {}): Promise<Response> => {
    const h = new Headers({ 'Cf-Access-Jwt-Assertion': tokens[who], ...headers });
    const init: RequestInit = { method, headers: h };
    const text = bodyText(method, body);
    if (text !== undefined) {
      h.set('Content-Type', 'application/json');
      init.body = text;
    }
    return run(new Request(ORIGIN + path, init), e);
  };
  const mac = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}, e: Env = {}): Promise<Response> => as('mac', method, path, body, headers, e);

  /** A made-up assertion over a text, as the passkey (or `key`) gives it. */
  const assertion = async (text: string, key: MadeUpKey = chains.key) => madeUpAssertion(await challengeOfJson(text, webcryptoSha256), HOST, key);

  const putDisplay = (heavy: HeavyEntry[] | null, e: Env = {}): Promise<Response> =>
    mac('PUT', '/mac/display', heavy === null ? exampleDisplayV2 : displayWith(heavy), {}, e);
  const issueId = (key: string, e: Env = {}): Promise<Response> => api('POST', '/api/heavy/ids', { key }, e);

  /** The approval of an issued id: signed as `over` says, sent to the approve route. */
  const approveId = async (id: string, from: string, entry: HeavyEntry, over: ApproveOver = {}, e: Env = {}): Promise<Approved> => {
    const hash = await hashOf(entry);
    const text = over.signedText ?? approvalText(id, P, entry.action, hash, over.signedFrom ?? from);
    const a = await assertion(text, over.signWith);
    const body = { id, key: entry.key, text: entry.text, textHash: hash, ...a, ...over.body };
    const sent = JSON.stringify(body);
    const res = await api('POST', '/api/heavy/approve', sent, e);
    return { id, res, body, bytes: new TextEncoder().encode(sent).length };
  };
  /** Issues an id for the entry's key, then approves it. */
  const approve = async (entry: HeavyEntry, over: ApproveOver = {}, e: Env = {}): Promise<Approved> => {
    const issued = await issueId(entry.key, e);
    if (issued.status !== 201) throw new Error(`the id was not issued (${issued.status})`);
    const got = (await issued.json()) as { id: string; from: string };
    return approveId(got.id, got.from, entry, over, e);
  };

  /** The answering mode goes off (an off switch is used) and later calls are signed by a new off session. Needs CHECK_OFF. */
  const switchToOff = async (): Promise<void> => {
    const device = await madeUpKey();
    const sw = await chains.offSwitch(idOf(6), device, { from: SWITCH_FROM });
    put(t.raw, 'switches', sw);
    ({ row: session, sessionKey } = await chains.offSession(idOf(2), sw, device));
    put(t.raw, 'sessions', session);
  };

  const state = async (e: Env = {}): Promise<Record<string, unknown>> => (await (await api('GET', '/api/state', undefined, e)).json()) as Record<string, unknown>;
  const waiting = (headers: Record<string, string> = {}, e: Env = {}): Promise<Response> => mac('GET', '/mac/waiting', undefined, headers, e);
  const pulse = (): { mac: number; page: number } => {
    const r = t.raw.prepare('SELECT mac_seq, page_seq FROM pulse WHERE project = ?').get(P) as { mac_seq: number; page_seq: number } | undefined;
    return { mac: r?.mac_seq ?? 0, page: r?.page_seq ?? 0 };
  };
  const one = (sql: string, ...v: (string | number | null)[]) => t.raw.prepare(sql).get(...v) as Record<string, unknown> | undefined;

  return {
    api,
    as,
    mac,
    putDisplay,
    issueId,
    approve,
    approveId,
    assertion,
    state,
    switchToOff,
    waiting,
    pulse,
    one,
    raw: t.raw,
    /** Every statement prepared on the database, in order; a test clears it with `log.length = 0`. */
    log: t.log,
    /** The heavy store over the same database, uncounted: for setting up and reading, and for the dormant pause. */
    heavy: heavyStore(t.db),
    sleeps,
    hooks,
    queries: (): number => last.queries,
    session,
    sessionKey,
    chains,
  };
}
export type HeavyWorld = Awaited<ReturnType<typeof heavyWorld>>;
