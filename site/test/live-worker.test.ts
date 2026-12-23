// One live route through the Worker's own fetch, so that the parts it hands the handler are the ones the routes need.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCK_HEADER } from '../../format/contract.js';
import worker from '../src/index.ts';
import { liveStore } from '../src/live-store.ts';
import { HOST, P, idOf, makeChains, put } from './answer-chains.ts';
import { liveD1 } from './live-d1.ts';
import { lockHeader } from './lock-sign.ts';
import { AUD_SITE, TEAM, makeTeam } from './tokens.ts';

/** Inside the session's window. */
const NOW = '2026-12-03T10:05:00.000Z';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the Worker, with LIVE on', () => {
  it("gives the owner a chat from its own database", async () => {
    const team = await makeTeam();
    const chains = await makeChains();
    const t = liveD1();
    const session = await chains.onSession(idOf(1));
    put(t.raw, 'sessions', session.row);
    const kept = await liveStore(t.db).say({ id: idOf(2), project: P, chat: 'v2-tap', text: 'hello', model: null, effort: null, at: NOW, session: idOf(1), signature: 'sig', author: 'owner' }, NOW);
    expect(kept).toBe('ok');

    // The Worker's only outward call: the team's public keys.
    vi.stubGlobal('fetch', async () => Response.json(team.jwks));
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW) });
    const env = {
      ACCESS_TEAM_DOMAIN: TEAM,
      ACCESS_AUD_SITE: AUD_SITE,
      READERS: 'owner=owner@example.test',
      PROJECT: P,
      SITE_HOST: HOST,
      CHAT: 'on',
      ANSWERS: 'on',
      ANSWER_KEY: chains.answerKeyText(),
      LIVE: 'on',
      DB: t.db,
      ASSETS: { fetch: async () => new Response('page') },
    };
    const path = '/api/live/chats/v2-tap';
    const token = await team.sign({ iss: `https://${TEAM}`, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: 60_000_000_000 });
    const res = await worker.fetch(
      new Request(`https://${HOST}${path}`, {
        headers: { 'Cf-Access-Jwt-Assertion': token, [LOCK_HEADER]: await lockHeader(session.sessionKey, idOf(1), 'GET', path, undefined, Date.now()) },
      }),
      env,
      {},
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { messages: { text: string }[] }).messages.map((m) => m.text)).toEqual(['hello']);
  });
});
