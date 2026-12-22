import { readFile } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import { base64urlEncode, fingerprint } from '../../../format/contract.js';
import { madeUpKey } from '../../../format/test-p256.ts';
import type { KeySource } from '../../src/access.ts';
import type { D1Like } from '../../src/store.ts';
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

export interface World {
  env: Record<string, unknown>;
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

/** A stand-in for the Worker's assets: only real files under site/public, and `/` as index.html. */
async function assetsFetch(req: Request): Promise<Response> {
  const path = new URL(req.url).pathname;
  if (path === '/index.html') return new Response(null, { status: 307, headers: { Location: '/' } });
  const rel = path === '/' ? 'index.html' : path.slice(1);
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

/** Without `locked: true` the handler is built with the lock's test seam on. */
export async function makeWorld(o: { answering: Answering | boolean; now?: () => number; locked?: true }): Promise<World> {
  const mode: Answering = o.answering === true ? 'on' : o.answering === false ? 'off' : o.answering;
  const now = o.now ?? Date.now;
  const team = await makeTeam();
  const keys: KeySource = { keys: async (_t, kid) => team.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const made = await madeUpKey();
  const spki = base64urlEncode(made.spki);
  const fp = await fingerprint(made.spki, webcryptoSha256);
  const privateJwk = await crypto.subtle.exportKey('jwk', made.privateKey);
  const t = answersD1();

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

  const handler = makeHandler({
    store: d1Store(t.db),
    keys,
    now,
    newId: () => crypto.randomUUID(),
    assets: { fetch: assetsFetch },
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

  const handle = async (req: Request): Promise<Response> =>
    handler(await withToken(req, { iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: exp() }), env);

  const macFetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('Wideawake-Courier', '2');
    const req = new Request(`http://mac.example.test${path}`, { ...init, headers });
    return handler(await withToken(req, { iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: exp() }), env);
  };

  const retired: RetiredKey[] = [];
  const world: World = {
    env,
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

  const put = await macFetch('/mac/display', { method: 'PUT', body: JSON.stringify(harnessDisplay()) });
  if (put.status !== 204) throw new Error(`display not stored: ${put.status}`);
  return world;
}
