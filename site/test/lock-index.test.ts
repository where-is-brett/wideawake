// The lock's test seam: only the literal true skips the gate, production never sets it, and the real Worker is locked.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { makeHandler } from '../src/routes.ts';
import type { Deps } from '../src/routes.ts';
import worker from '../src/index.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { newReverifyCache } from '../src/answers-store.ts';
import { d1Store } from '../src/store.ts';
import type { KeySource } from '../src/access.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';
import { answersD1 } from './answers-d1.ts';
import { HOST, P, idOf, makeChains, put } from './answer-chains.ts';
import { signedInit } from './lock-sign.ts';

const ORIGIN = `https://${HOST}`;
const iss = `https://${TEAM}`;
const NONE = { refused: 'locked', reason: 'none' };

const envOf = (answerKey: string): Record<string, unknown> => ({
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  READERS: 'owner=owner@example.test;sam=sam@example.test',
  MAC_ROUTES: 'on',
  ACCESS_AUD_MAC: AUD_MAC,
  MAC_KEY_ID: KEY_ID,
  CHAT: 'on',
  PROJECT: P,
  SITE_HOST: HOST,
  ANSWERS: 'on',
  ANSWER_KEY: answerKey,
});

/** Time text of a certificate: whole seconds. */
const certTime = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

describe('(a) only the literal true skips the gate', () => {
  const NOW = Date.parse('2026-12-03T10:05:00Z');
  const values: [string, Record<string, unknown>][] = [
    ['false', { unlockedForTests: false }],
    ['1', { unlockedForTests: 1 }],
    ["'true'", { unlockedForTests: 'true' }],
    ['absent', {}],
  ];
  for (const [name, seam] of values) {
    it(`unlockedForTests ${name} refuses GET /api/state without a header`, async () => {
      const tm = await makeTeam();
      const chains = await makeChains();
      const t = answersD1();
      put(t.raw, 'sessions', (await chains.onSession(idOf(1))).row);
      const base = d1Store(t.db);
      const at = new Date(NOW).toISOString();
      const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplayV2), at);
      if (!prepared.ok) throw new Error(prepared.error);
      await base.replaceDisplay(prepared, at);
      const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
      const deps = {
        store: base,
        keys,
        now: () => NOW,
        newId: () => idOf(2000),
        assets: { fetch: async () => new Response('page') },
        answering: { db: t.db, cache: newReverifyCache(), sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw, newId: () => idOf(2001) },
        ...seam,
      } as unknown as Deps;
      const handler = makeHandler(deps);
      const token = await tm.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: 60_000_000_000 });
      const res = await handler(new Request(ORIGIN + '/api/state', { headers: { 'Cf-Access-Jwt-Assertion': token } }), envOf(chains.answerKeyText()));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual(NONE);
    });
  }
});

describe('(b) the production wiring is locked', () => {
  it("the Worker's default export refuses without a header and reads with a good one", async () => {
    const tm = await makeTeam();
    const chains = await makeChains();
    const t = answersD1();
    const now = Date.now();
    const { row, sessionKey } = await chains.onSession(idOf(1), { from: certTime(now - 60_000), until: certTime(now + 3_600_000) });
    put(t.raw, 'sessions', row);
    const at = new Date(now).toISOString();
    const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplayV2), at);
    if (!prepared.ok) throw new Error(prepared.error);
    await d1Store(t.db).replaceDisplay(prepared, at);
    const env = { DB: t.db, ASSETS: { fetch: async () => new Response('page') }, ...envOf(chains.answerKeyText()) };
    const token = await tm.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: Math.floor(now / 1000) + 600 });
    const stub = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: unknown) => {
      if (String(input).includes('/cdn-cgi/access/certs')) return Response.json(tm.jwks);
      throw new Error('unexpected fetch');
    });
    try {
      const bare = await worker.fetch(new Request(ORIGIN + '/api/state', { headers: { 'Cf-Access-Jwt-Assertion': token } }), env as never, {});
      expect(bare.status).toBe(401);
      expect(await bare.json()).toEqual(NONE);

      const init = await signedInit(sessionKey, row.id, 'GET', '/api/state');
      const h = new Headers(init.headers);
      h.set('Cf-Access-Jwt-Assertion', token);
      const good = await worker.fetch(new Request(ORIGIN + '/api/state', { headers: h }), env as never, {});
      expect(good.status).toBe(200);
      expect(((await good.json()) as { display: unknown }).display).not.toBeNull();
    } finally {
      stub.mockRestore();
    }
  });
});

describe('(c) only routes.ts reads the seam and nothing sets it', () => {
  const SRC = new URL('../src/', import.meta.url).pathname;
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : [p];
    });

  it('names the seam twice in routes.ts, in Deps and in the one read, and nowhere else', () => {
    const all = files(SRC);
    expect(all.length).toBeGreaterThan(5);
    for (const f of all) {
      const text = readFileSync(f, 'utf8');
      const n = text.split('unlockedForTests').length - 1;
      if (f.endsWith('/routes.ts') && f === join(SRC, 'routes.ts')) {
        expect(n, f).toBe(2);
        const deps = /export interface Deps \{[\s\S]*?\n\}/.exec(text)?.[0] ?? '';
        expect(deps).toMatch(/\n {2}unlockedForTests\?: true;\n/);
        expect(text.split('deps.unlockedForTests !== true').length - 1).toBe(1);
      } else {
        expect(n, f).toBe(0);
      }
    }
  });
});
