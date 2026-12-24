import { readFile } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import { base64urlEncode, fingerprint } from '../../../format/contract.js';
import type { Decided, Plan } from '../../../format/display.ts';
import { madeUpKey } from '../../../format/test-p256.ts';
import type { KeySource } from '../../src/access.ts';
import type { D1Like } from '../../src/store.ts';
import { lookAssets } from '../../src/look-assets.ts';
import { newReverifyCache } from '../../src/answers-store.ts';
import { newId, webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../../src/passkey.ts';
import { makeHandler } from '../../src/routes.ts';
import { d1Store } from '../../src/store.ts';
import { answersD1 } from '../answers-d1.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, TEAM, makeTeam } from '../tokens.ts';
import { harnessDisplay } from './display.ts';

export type Answering = 'on' | 'off' | 'register';

export interface RetiredKey {
  fingerprint: string;
  spki: string;
  from: string;
  until: string;
}

/** How the replies of the route that sends an answer now come to the page. */
export type NowReply = 'as-is' | 'slow' | 'silent' | '404';

export const SLOW_MS = 5_000;

/** Just past the 15 s after which the page stops listening. */
export const SILENT_MS = 16_000;

/**
 * No reply while the page listens. The call is then failed, so that a browser gets its connection back: the page does
 * not abort, and a browser has only a few to one host. It ends at once where the client gives up.
 */
const silence = (signal: AbortSignal): Promise<never> =>
  new Promise<never>((_, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const end = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', end);
      reject(signal.aborted ? signal.reason : new Error('no reply'));
    };
    const timer = setTimeout(end, SILENT_MS);
    // It keeps no process from stopping.
    timer.unref();
    signal.addEventListener('abort', end);
  });

export interface World {
  env: Record<string, unknown>;
  /** Set from the control page; `handle` obeys it for `/api/answers/now` alone. */
  nowReply: NowReply;
  /** The world's own made-up database, for the control actions that change it. */
  raw: DatabaseSync;
  db: D1Like;
  /** Keys this world has retired, newest last, each with the day it stopped being trusted. */
  retired: RetiredKey[];
  /** Replaces the made-up answer key with a fresh one; the old one is recorded in `retired`. */
  retireKey(): Promise<RetiredKey>;
  handle(req: Request): Promise<Response>;
  macFetch(path: string, init?: RequestInit): Promise<Response>;
  key: { privateJwk: JsonWebKey; spki: string; fingerprint: string };
  origin(host: string): string;
}

const PUBLIC = new URL('../../public/', import.meta.url);
/** The made-up site host: the host the page is served on, so the rpId equals location.hostname. */
export const SITE_HOST = '127.0.0.1';

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  webmanifest: 'application/manifest+json',
  png: 'image/png',
  svg: 'image/svg+xml',
};

/** A stand-in for the Worker's assets: only real files under site/public, and `/` and the look's two pages as their index.html. */
async function assetsFetch(req: Request): Promise<Response> {
  const path = new URL(req.url).pathname;
  if (path === '/index.html') return new Response(null, { status: 307, headers: { Location: '/' } });
  const rel = path === '/' || path === '/look/' || path === '/look/list/' ? `${path.slice(1)}index.html` : path.slice(1);
  const notFound = () => new Response('Not found', { status: 404 });
  if (!/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(rel) || rel.split('/').some((p) => p === '.' || p === '..')) return notFound();
  try {
    const bytes = await readFile(new URL(rel, PUBLIC));
    const type = TYPES[rel.slice(rel.lastIndexOf('.') + 1)] ?? 'application/x-binary';
    return new Response(bytes, { status: 200, headers: { 'Content-Type': type } });
  } catch {
    return notFound();
  }
}

/** A made-up plan, so that the look's goal can be seen. */
const HARNESS_PLAN: Plan = {
  now: {
    id: 'h-plan',
    title: 'The welcome page',
    short: 'Welcome page',
    done: 3,
    total: 5,
    pieces: [
      { id: 'h-piece-1', title: 'The greeting', group: 'h-tap-group', state: 'done', day: '2026-11-24', waits: [] },
      { id: 'h-piece-2', title: 'The sample text', group: 'h-session-group', state: 'done', day: '2026-11-27', waits: [] },
      { id: 'h-piece-3', title: 'The page frame', group: null, state: 'done', day: '2026-11-30', waits: [] },
      { id: 'h-piece-4', title: 'The sample date', group: 'h-confirm-group', state: 'building', day: null, waits: ['h-confirm'] },
      { id: 'h-piece-5', title: 'The closing line', group: 'h-barred-group', state: 'todo', day: null, waits: [] },
    ],
  },
  next: [{ id: 'h-next', title: 'The sample reminders' }],
  later: ['A second language'],
  past: [{ id: 'h-past', title: 'The sample pictures', day: '2026-11-18' }],
  asks: ['h-session'],
};

/** Who decided the display's own entries, and what was asked; one that is not named here is the coordinator's, with no more. */
const HARNESS_DECIDED_BY: Record<string, Pick<Decided, 'by' | 'question' | 'why'>> = {
  'd-1': { by: 'principal', question: 'One page or three steps?', why: 'Fewer taps on a phone.' },
  'h-decided': { by: 'coordinator', question: 'What should the sample title say?', why: 'The short title fits on one line.' },
};

/** Made-up entries that join them, so that both lists of the look's Decided page have several. */
const HARNESS_DECIDED_MORE: Decided[] = [
  {
    id: 'h-decided-2',
    group: 'h-session-group',
    text: 'The sample text stays in plain words.',
    day: '2026-12-01',
    by: 'principal',
    question:
      'Should the sample text on the welcome page keep its plain words for every reader, or should it change with the time of day, the season and the page the reader came from?',
    why: 'One text is easier to keep right.',
  },
  {
    id: 'h-decided-3',
    group: 'h-tap-group',
    text: 'The greeting comes before the picture.',
    day: '2026-11-30',
    by: 'coordinator',
    question: 'What comes first on the welcome page?',
    why: 'The greeting is **the first thing** a reader looks for, and `h1` belongs at the top.',
  },
];

/** The harness's decided entries, each with who decided it: with one that does not say, the page draws a single list. */
const harnessDecided = (own: Decided[]): Decided[] => [
  ...own.map((d): Decided => ({ ...d, by: 'coordinator', ...HARNESS_DECIDED_BY[d.id] })),
  ...HARNESS_DECIDED_MORE,
];

/** Without `locked: true` the handler is built with the lock's test seam on. With `look: true` the new look is on. */
export async function makeWorld(o: { answering: Answering | boolean; now?: () => number; locked?: true; look?: true }): Promise<World> {
  const mode: Answering = o.answering === true ? 'on' : o.answering === false ? 'off' : o.answering;
  const now = o.now ?? Date.now;
  const team = await makeTeam();
  const keys: KeySource = { keys: async (_t, kid) => team.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const made = await madeUpKey();
  const spki = base64urlEncode(made.spki);
  const fp = await fingerprint(made.spki, webcryptoSha256);
  const privateJwk = await crypto.subtle.exportKey('jwk', made.privateKey);
  // The second tap comes with the look.
  const second = o.look === true && mode === 'on';
  const t = answersD1({ releases: second });

  const env: Record<string, unknown> = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD_SITE: AUD_SITE,
    ACCESS_AUD_MAC: AUD_MAC,
    MAC_KEY_ID: KEY_ID,
    MAC_ROUTES: 'on',
    CHAT: 'on',
    PROJECT: 'example-project',
    READERS: 'owner=owner@example.test;sam=sam@example.test',
    SITE_HOST,
  };
  const today = (): string => new Date(now()).toISOString().slice(0, 10);
  const entry = (f: string, k: string): string => JSON.stringify([{ fingerprint: f, spki: k, from: today(), until: null }]);
  if (mode === 'on') {
    env.ANSWERS = 'on';
    env.CHECK_OFF = 'on';
    env.ANSWER_KEY = entry(fp, spki);
  } else if (mode === 'register') {
    env.REGISTRATION = 'on';
  }
  if (o.look === true) {
    env.LOOK = 'on';
    env.PLAN = 'on';
  }
  if (second) env.SEND_NOW = 'on';

  const handler = makeHandler({
    store: d1Store(t.db),
    keys,
    now,
    newId: () => crypto.randomUUID(),
    assets: lookAssets({ fetch: assetsFetch }, env),
    ...(mode !== 'off'
      ? {
          answering: {
            db: t.db,
            cache: newReverifyCache(),
            sha256: webcryptoSha256,
            verifyDer: webcryptoVerifyDer,
            verifyRaw: webcryptoVerifyRaw,
            newId,
          },
        }
      : {}),
    ...(o.locked === true ? {} : { unlockedForTests: true as const }),
  });

  const iss = `https://${TEAM}`;
  const withToken = async (req: Request, claims: object): Promise<Request> => {
    const headers = new Headers(req.headers);
    headers.set('Cf-Access-Jwt-Assertion', await team.sign(claims));
    return new Request(req, { headers });
  };
  const exp = (): number => Math.floor(now() / 1000) + 3600;

  const asSite = async (req: Request, settings: Record<string, unknown>): Promise<Response> =>
    handler(await withToken(req, { iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: exp() }), settings);

  // Slow and silent: the site does its work as ever, and only the reply is late or lost. 404: the site itself answers,
  // as with SEND_NOW left out, while its state still offers.
  const handle = async (req: Request): Promise<Response> => {
    const how = new URL(req.url).pathname === '/api/answers/now' ? world.nowReply : 'as-is';
    const res = await asSite(req, how === '404' ? { ...env, SEND_NOW: undefined } : env);
    if (how === 'silent') return silence(req.signal);
    if (how === 'slow') await new Promise((r) => setTimeout(r, SLOW_MS));
    return res;
  };

  const macFetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('Wideawake-Courier', '2');
    const req = new Request(`http://mac.example.test${path}`, { ...init, headers });
    return handler(await withToken(req, { iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: exp() }), env);
  };

  const retired: RetiredKey[] = [];
  const world: World = {
    env,
    nowReply: 'as-is',
    raw: t.raw,
    db: t.db,
    retired,
    retireKey: async () => {
      const old = { fingerprint: world.key.fingerprint, spki: world.key.spki, from: today(), until: today() };
      const next = await madeUpKey();
      const nextSpki = base64urlEncode(next.spki);
      const nextFp = await fingerprint(next.spki, webcryptoSha256);
      world.key = { privateJwk: await crypto.subtle.exportKey('jwk', next.privateKey), spki: nextSpki, fingerprint: nextFp };
      if (mode === 'on') env.ANSWER_KEY = entry(nextFp, nextSpki);
      retired.push(old);
      return old;
    },
    handle,
    macFetch,
    key: { privateJwk, spki, fingerprint: fp },
    origin: (host) => `http://${host}`,
  };

  const base = harnessDisplay();
  const display = o.look === true ? { ...base, plan: HARNESS_PLAN, decided: harnessDecided(base.decided) } : base;
  const put = await macFetch('/mac/display', { method: 'PUT', body: JSON.stringify(display) });
  if (put.status !== 204) throw new Error(`display not stored: ${put.status}`);
  return world;
}
