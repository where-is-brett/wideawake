import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { base64urlDecode, base64urlEncode, certJson, challengeOfJson, kindOf, rev, switchJson } from '../../format/contract.js';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import type { MadeUpKey } from '../../format/test-p256.ts';
import { newReverifyCache } from '../src/answers-store.ts';
import type { KeySource } from '../src/access.ts';
import index from '../src/index.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { makeHandler } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import type { D1Like } from '../src/store.ts';
import { BUILT, DAY, HOST, P, idOf, makeChains, put } from './answer-chains.ts';
import { answersD1 } from './answers-d1.ts';
import { fakeCredentials } from './fake-authenticator.ts';
import { signedInit } from './lock-sign.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';

const PULSE_SQL = readFileSync(join(import.meta.dirname, '..', 'schema-pulse.sql'), 'utf8');
const ORIGIN = `https://${HOST}`;
const NOW = Date.parse('2026-12-03T10:05:00Z');
const iss = `https://${TEAM}`;
const EXP_S = 60_000_000_000;
const COMMIT = '0123456789abcdef0123456789abcdef01234567';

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

type Who = 'owner' | 'sam' | 'mac';
let teamOnce: ReturnType<typeof makeTeam> | null = null;
const team = () => (teamOnce ??= makeTeam());
const b64 = (buf: ArrayBuffer | Uint8Array) => base64urlEncode(new Uint8Array(buf));

/** A database whose statements matching `re` do nothing, so the store's write does not land. */
function silent(db: D1Like, re: RegExp): D1Like {
  return {
    prepare(sql: string) {
      const inner = db.prepare(sql);
      return {
        bind(...v: unknown[]) {
          const bound = inner.bind(...v) as unknown as { sql: string; params: unknown[]; run(): Promise<unknown> };
          if (!re.test(sql)) return bound as never;
          return { ...bound, sql: 'SELECT 1 WHERE 0', params: [], run: async () => ({ results: [], success: true, meta: { changes: 0 } }) } as never;
        },
      } as never;
    },
    batch: (s: unknown[]) => db.batch(s),
  } as D1Like;
}

interface Opts {
  answering?: boolean;
  pulse?: boolean;
  mute?: RegExp;
  env?: Record<string, unknown>;
}

/** The Worker over an in-memory store, with the pulse table (unless dropped) and `db` in the deps. */
async function world(o: Opts = {}) {
  const tm = await team();
  const chains = await makeChains();
  const t = answersD1();
  if (o.pulse !== false) t.raw.exec(PULSE_SQL);
  const db = o.mute === undefined ? t.db : silent(t.db, o.mute);
  const tokens: Record<Who, string> = {
    owner: await tm.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: EXP_S }),
    sam: await tm.sign({ iss, aud: [AUD_SITE], sub: 'u2', email: 'sam@example.test', exp: EXP_S }),
    mac: await tm.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: EXP_S }),
  };
  const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const base = d1Store(db);
  const at = new Date(NOW).toISOString();
  const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplayV2), at);
  if (!prepared.ok) throw new Error(prepared.error);
  await base.replaceDisplay(prepared, at);
  let n = 1000;
  const deps = {
    store: base,
    keys,
    now: () => NOW,
    newId: () => idOf(++n),
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    db,
    unlockedForTests: true,
    answering:
      o.answering === false
        ? undefined
        : { db, cache: newReverifyCache(), sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw, newId: () => idOf(++n) },
  };
  const handler = makeHandler(deps as never);
  const env: Record<string, unknown> = { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: chains.answerKeyText(), ...o.env };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];

  const { row: session, sessionKey } = await chains.onSession(idOf(1));
  put(t.raw, 'sessions', session);

  const call = (who: Who, method: string, path: string, body?: unknown, e: Record<string, unknown> = {}): Promise<Response> => {
    const merged: Record<string, unknown> = { ...env, ...e };
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    const h = new Headers();
    h.set('Cf-Access-Jwt-Assertion', tokens[who]);
    const init: RequestInit = { method, headers: h };
    if (method !== 'GET') {
      h.set('Origin', ORIGIN);
      h.set('Content-Type', 'application/json');
      init.body = body === undefined ? '{}' : typeof body === 'string' ? body : JSON.stringify(body);
    }
    return handler(new Request(ORIGIN + path, init), merged);
  };

  const pulse = (): { mac: number; page: number } => {
    try {
      const r = t.raw.prepare('SELECT mac_seq, page_seq FROM pulse WHERE project = ?').get(P) as { mac_seq: number; page_seq: number } | undefined;
      return r === undefined ? { mac: 0, page: 0 } : { mac: r.mac_seq, page: r.page_seq };
    } catch {
      return { mac: 0, page: 0 };
    }
  };

  const issue = (id: string, item: string): void => {
    put(t.raw, 'issued', { answer: id, project: P, item, day: DAY, builtFrom: BUILT, issuedAt: '2026-12-03T10:04:00.000Z', usedAt: null });
  };
  const fields = exampleDisplayV2.items.find((i) => i.id === 'v2-tap')!.fields;
  const signed = async (id: string, item = 'v2-tap') => {
    const r = await rev(P, item, fields, webcryptoSha256);
    const a = await chains.answer(id, session, sessionKey, { item, kind: kindOf(fields) === 'tap' ? 'tap' : 'confirmed', choice: 'proposed', text: 'No, email only.', rev: r, builtFrom: BUILT, day: DAY });
    return { answer: { id: a.id, item: a.item, kind: a.kind, choice: a.choice, text: a.text, rev: a.rev, session: a.session, signature: a.signature } };
  };
  /** An issued id kept as an answer, through the route. */
  const keep = async (id: string): Promise<void> => {
    issue(id, 'v2-tap');
    const res = await call('owner', 'POST', '/api/answers', await signed(id));
    expect(res.status, 'the setup answer is kept').toBe(201);
  };
  /** What the action did to the counters, and its answer. */
  const moved = async (fn: () => Promise<Response>) => {
    const before = pulse();
    const res = await fn();
    const after = pulse();
    return { status: res.status, mac: after.mac - before.mac, page: after.page - before.page, res };
  };
  const assertion = async (text: string) => {
    const creds = fakeCredentials({ hostname: HOST, origin: ORIGIN, key: chains.key });
    const r = await creds.get({ publicKey: { challenge: await challengeOfJson(text, webcryptoSha256) } });
    return { authenticatorData: b64(r.response.authenticatorData), clientDataJSON: b64(r.response.clientDataJSON), signature: b64(r.response.signature) };
  };
  return { call, pulse, issue, signed, keep, moved, assertion, chains, session, raw: t.raw, db, deps };
}
type World = Awaited<ReturnType<typeof world>>;

const NONE = { mac: 0, page: 0 };
const BOTH = { mac: 1, page: 1 };
const PAGE = { mac: 0, page: 1 };
const got = (m: { mac: number; page: number }) => ({ mac: m.mac, page: m.page });

/** Begins a session and gets the passkey's assertion over its certificate. */
async function begunAndAsserted(w: World, text?: string) {
  const res = await w.call('owner', 'POST', '/api/answering/begin', {});
  expect(res.status).toBe(201);
  const { session, from, until } = (await res.json()) as { session: string; from: string; until: string };
  const publicKey = b64((await madeUpKey()).raw65);
  const a = await w.assertion(text ?? certJson({ session, project: P, mode: 'on', publicKey, from, until }));
  return { session, body: { session, publicKey, ...a } };
}

describe('chat, replies, holds, display, receipts and settle', () => {
  it('the owner\'s chat message bumps both counters by one', async () => {
    const w = await world();
    const r = await w.moved(() => w.call('owner', 'POST', '/api/chat/v2-tap', { text: 'hello' }));
    expect(r.status).toBe(201);
    expect(got(r)).toEqual(BOTH);
  });

  it('a lead reply bumps the page counter by one', async () => {
    const w = await world();
    const r = await w.moved(() => w.call('mac', 'POST', '/mac/replies', { item: 'v2-tap', text: 'hello' }));
    expect(r.status).toBe(201);
    expect(got(r)).toEqual(PAGE);
  });

  it('setting and lifting a hold each bump the page counter by one', async () => {
    const w = await world();
    const put1 = await w.moved(() => w.call('owner', 'PUT', '/api/holds/v2-tap'));
    expect([put1.status, got(put1)]).toEqual([204, PAGE]);
    const del = await w.moved(() => w.call('owner', 'DELETE', '/api/holds/v2-tap'));
    expect([del.status, got(del)]).toEqual([204, PAGE]);
  });

  it('a display write bumps the page counter by one', async () => {
    const w = await world();
    const r = await w.moved(() => w.call('mac', 'PUT', '/mac/display', JSON.stringify(exampleDisplayV2)));
    expect(r.status).toBe(204);
    expect(got(r)).toEqual(PAGE);
  });

  it('marking messages picked up bumps the page counter by one', async () => {
    const w = await world();
    const sent = await w.call('owner', 'POST', '/api/chat/v2-tap', { text: 'hello' });
    const { id } = (await sent.json()) as { id: string };
    const r = await w.moved(() => w.call('mac', 'POST', '/mac/receipts', { ids: [id] }));
    expect(r.status).toBe(200);
    expect(got(r)).toEqual(PAGE);
  });

  it('receipts that mark nothing bump nothing', async () => {
    const w = await world();
    const r = await w.moved(() => w.call('mac', 'POST', '/mac/receipts', { ids: ['no-such-message'] }));
    expect(r.status).toBe(200);
    expect(await r.res.json()).toEqual({ marked: 0 });
    expect(got(r)).toEqual(NONE);
  });

  it('settling an item bumps the page counter by one', async () => {
    const w = await world();
    const r = await w.moved(() => w.call('mac', 'POST', '/mac/settle', { item: 'v2-tap' }));
    expect(r.status).toBe(204);
    expect(got(r)).toEqual(PAGE);
  });

  it('refused requests bump nothing', async () => {
    const w = await world();
    const refused: [string, () => Promise<Response>, number][] = [
      ['chat by a reader who is not the owner', () => w.call('sam', 'POST', '/api/chat/v2-tap', { text: 'hello' }), 403],
      ['chat with no text', () => w.call('owner', 'POST', '/api/chat/v2-tap', { text: ' ' }), 400],
      ['chat for an item not shown', () => w.call('owner', 'POST', '/api/chat/nothing-here', { text: 'hello' }), 404],
      ['chat with an email address', () => w.call('owner', 'POST', '/api/chat/v2-tap', { text: 'write to a@example.test' }), 422],
      ['chat with CHAT off', () => w.call('owner', 'POST', '/api/chat/v2-tap', { text: 'hello' }, { CHAT: undefined }), 404],
      ['reply with no text', () => w.call('mac', 'POST', '/mac/replies', { item: 'v2-tap', text: '' }), 400],
      ['reply for an item not shown', () => w.call('mac', 'POST', '/mac/replies', { item: 'nothing-here', text: 'hello' }), 404],
      ['reply with an email address', () => w.call('mac', 'POST', '/mac/replies', { item: 'v2-tap', text: 'write to a@example.test' }), 422],
      ['reply by the owner', () => w.call('owner', 'POST', '/mac/replies', { item: 'v2-tap', text: 'hello' }), 403],
      ['hold by a reader who is not the owner', () => w.call('sam', 'PUT', '/api/holds/v2-tap'), 403],
      ['hold on an item not shown', () => w.call('owner', 'PUT', '/api/holds/nothing-here'), 404],
      ['lifting a hold on an item not shown', () => w.call('owner', 'DELETE', '/api/holds/nothing-here'), 404],
      ['display that is not a display', () => w.call('mac', 'PUT', '/mac/display', '{"nothing":1}'), 422],
      ['display by the owner', () => w.call('owner', 'PUT', '/mac/display', JSON.stringify(exampleDisplayV2)), 403],
      ['receipts with no ids', () => w.call('mac', 'POST', '/mac/receipts', { ids: 'x' }), 400],
      ['settle for an item not shown', () => w.call('mac', 'POST', '/mac/settle', { item: 'nothing-here' }), 404],
      ['settle with no item', () => w.call('mac', 'POST', '/mac/settle', {}), 400],
    ];
    for (const [name, run, status] of refused) {
      const r = await w.moved(run);
      expect([name, r.status, got(r)]).toEqual([name, status, NONE]);
    }
  });

  it('visits and answer ids bump nothing', async () => {
    const w = await world();
    const visit = await w.moved(() => w.call('owner', 'POST', '/api/visit'));
    expect([visit.status, got(visit)]).toEqual([204, NONE]);
    const issued = await w.moved(() => w.call('owner', 'POST', '/api/answers/ids', { item: 'v2-tap' }));
    expect([issued.status, got(issued)]).toEqual([201, NONE]);
    const waiting = await w.moved(() => w.call('mac', 'GET', '/mac/waiting', undefined));
    expect([waiting.status, got(waiting)]).toEqual([200, NONE]);
  });
});

describe('with answering undefined in the deps', () => {
  it('chat, reply, hold, display, receipts and settle still bump', async () => {
    const w = await world({ answering: false });
    const chat = await w.moved(() => w.call('owner', 'POST', '/api/chat/v2-tap', { text: 'hello' }));
    expect([chat.status, got(chat)]).toEqual([201, BOTH]);
    const { id } = (await chat.res.json()) as { id: string };
    const reply = await w.moved(() => w.call('mac', 'POST', '/mac/replies', { item: 'v2-tap', text: 'hello' }));
    expect([reply.status, got(reply)]).toEqual([201, PAGE]);
    const hold = await w.moved(() => w.call('owner', 'PUT', '/api/holds/v2-tap'));
    expect([hold.status, got(hold)]).toEqual([204, PAGE]);
    const lift = await w.moved(() => w.call('owner', 'DELETE', '/api/holds/v2-tap'));
    expect([lift.status, got(lift)]).toEqual([204, PAGE]);
    const display = await w.moved(() => w.call('mac', 'PUT', '/mac/display', JSON.stringify(exampleDisplayV2)));
    expect([display.status, got(display)]).toEqual([204, PAGE]);
    const receipts = await w.moved(() => w.call('mac', 'POST', '/mac/receipts', { ids: [id] }));
    expect([receipts.status, got(receipts)]).toEqual([200, PAGE]);
    const settle = await w.moved(() => w.call('mac', 'POST', '/mac/settle', { item: 'v2-tap' }));
    expect([settle.status, got(settle)]).toEqual([204, PAGE]);
  });
});

describe('with pulse dropped', () => {
  it('every write still succeeds and answers as it does with pulse', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const run = async (w: World) => {
        const out: [number, string][] = [];
        const seen = async (p: Promise<Response>) => {
          const r = await p;
          out.push([r.status, await r.text()]);
          return r;
        };
        await seen(w.call('owner', 'POST', '/api/chat/v2-tap', { text: 'hello' }));
        await seen(w.call('mac', 'POST', '/mac/replies', { item: 'v2-tap', text: 'hello' }));
        await seen(w.call('owner', 'PUT', '/api/holds/v2-tap'));
        await seen(w.call('owner', 'DELETE', '/api/holds/v2-tap'));
        await seen(w.call('mac', 'PUT', '/mac/display', JSON.stringify(exampleDisplayV2)));
        await seen(w.call('mac', 'POST', '/mac/receipts', { ids: [idOf(1001)] }));
        await seen(w.call('mac', 'POST', '/mac/settle', { item: 'v2-tap' }));
        w.issue(idOf(200), 'v2-tap');
        await seen(w.call('owner', 'POST', '/api/answers', await w.signed(idOf(200))));
        await seen(w.call('owner', 'POST', '/api/answers/withdraw', { id: idOf(200) }));
        await seen(w.call('mac', 'POST', '/mac/answer-receipts', { receipts: [{ id: idOf(200), state: 'picked-up', commit: null, reason: null }] }));
        await seen(w.call('owner', 'POST', '/api/answering/begin', {}));
        await seen(w.call('owner', 'POST', '/api/answering/stop', { session: idOf(1) }));
        return out;
      };
      const withPulse = await run(await world());
      const without = await run(await world({ pulse: false }));
      expect(without.map((x) => x[0])).toEqual(withPulse.map((x) => x[0]));
      expect(without.map((x) => x[0]).slice(0, 8)).toEqual([201, 201, 204, 204, 204, 200, 204, 201]);
      expect(without).toEqual(withPulse);
    } finally {
      quiet.mockRestore();
    }
  });
});

describe('answers, receipts and withdrawals', () => {
  it('a kept answer bumps both counters by one', async () => {
    const w = await world();
    w.issue(idOf(200), 'v2-tap');
    const r = await w.moved(async () => w.call('owner', 'POST', '/api/answers', await w.signed(idOf(200))));
    expect(r.status).toBe(201);
    expect(got(r)).toEqual(BOTH);
  });

  it('an answer sent again, refused as used, bumps nothing', async () => {
    const w = await world();
    await w.keep(idOf(200));
    const r = await w.moved(async () => w.call('owner', 'POST', '/api/answers', await w.signed(idOf(200))));
    expect(r.status).toBe(409);
    expect(got(r)).toEqual(NONE);
  });

  it('an answer refused before keep bumps nothing', async () => {
    const w = await world();
    const bodyless = await w.moved(() => w.call('owner', 'POST', '/api/answers', {}));
    expect([bodyless.status, got(bodyless)]).toEqual([400, NONE]);
    const unissued = await w.moved(async () => w.call('owner', 'POST', '/api/answers', await w.signed(idOf(201))));
    expect([unissued.status, got(unissued)]).toEqual([422, NONE]);
  });

  it('a keep that stores nothing bumps nothing', async () => {
    const w = await world({ mute: /^\s*INSERT INTO answers\b/i });
    w.issue(idOf(200), 'v2-tap');
    const r = await w.moved(async () => w.call('owner', 'POST', '/api/answers', await w.signed(idOf(200))));
    expect(r.status).not.toBe(201);
    expect(got(r)).toEqual(NONE);
  });

  it('an answer for an id withdrawn before it arrives bumps nothing', async () => {
    const w = await world();
    w.issue(idOf(200), 'v2-tap');
    const body = await w.signed(idOf(200));
    const withdrawn = await w.call('owner', 'POST', '/api/answers/withdraw', { id: idOf(200) });
    expect(withdrawn.status).toBe(200);
    const r = await w.moved(() => w.call('owner', 'POST', '/api/answers', body));
    expect(r.status).toBe(409);
    expect(got(r)).toEqual(NONE);
  });

  it('withdrawing an id that can no longer store an answer bumps the page counter by one', async () => {
    const w = await world();
    w.issue(idOf(200), 'v2-tap');
    const r = await w.moved(() => w.call('owner', 'POST', '/api/answers/withdraw', { id: idOf(200) }));
    expect(r.status).toBe(200);
    expect(await r.res.json()).toEqual({ state: 'withdrawn' });
    expect(got(r)).toEqual(PAGE);
  });

  it('withdrawing an id whose answer stays held bumps nothing', async () => {
    const w = await world();
    await w.keep(idOf(200));
    const r = await w.moved(() => w.call('owner', 'POST', '/api/answers/withdraw', { id: idOf(200) }));
    expect(r.status).toBe(200);
    expect(await r.res.json()).toEqual({ state: 'held' });
    expect(got(r)).toEqual(NONE);
  });

  it('a refused withdraw bumps nothing', async () => {
    const w = await world();
    const r = await w.moved(() => w.call('owner', 'POST', '/api/answers/withdraw', { id: 'not an id' }));
    expect([r.status, got(r)]).toEqual([400, NONE]);
  });

  it('the Mac\'s answer receipts bump the page counter by one when any is marked', async () => {
    const w = await world();
    await w.keep(idOf(200));
    const r = await w.moved(() =>
      w.call('mac', 'POST', '/mac/answer-receipts', { receipts: [{ id: idOf(200), state: 'landed', commit: COMMIT, reason: null }] }),
    );
    expect(r.status).toBe(200);
    expect(await r.res.json()).toEqual({ marked: 1 });
    expect(got(r)).toEqual(PAGE);
  });

  it('answer receipts that mark nothing, or are refused, bump nothing', async () => {
    const w = await world();
    await w.keep(idOf(200));
    const first = await w.call('mac', 'POST', '/mac/answer-receipts', { receipts: [{ id: idOf(200), state: 'not-recorded', commit: null, reason: 'answered' }] });
    expect(first.status).toBe(200);
    const none = await w.moved(() =>
      w.call('mac', 'POST', '/mac/answer-receipts', { receipts: [{ id: idOf(200), state: 'landed', commit: COMMIT, reason: null }] }),
    );
    expect(await none.res.json()).toEqual({ marked: 0 });
    expect(got(none)).toEqual(NONE);
    const misshapen = await w.moved(() => w.call('mac', 'POST', '/mac/answer-receipts', { receipts: [] }));
    expect([misshapen.status, got(misshapen)]).toEqual([400, NONE]);
    const owner = await w.moved(() => w.call('owner', 'POST', '/mac/answer-receipts', { receipts: [] }));
    expect([owner.status, got(owner)]).toEqual([403, NONE]);
  });
});

describe('sessions', () => {
  it('beginning a session bumps the page counter by one', async () => {
    const w = await world();
    const r = await w.moved(() => w.call('owner', 'POST', '/api/answering/begin', {}));
    expect(r.status).toBe(201);
    expect(got(r)).toEqual(PAGE);
  });

  it('a begin that is refused, or stores nothing, bumps nothing', async () => {
    const w = await world();
    const bad = await w.moved(() => w.call('owner', 'POST', '/api/answering/begin', { extra: 1 }));
    expect([bad.status, got(bad)]).toEqual([400, NONE]);
    const sam = await w.moved(() => w.call('sam', 'POST', '/api/answering/begin', {}));
    expect([sam.status, got(sam)]).toEqual([403, NONE]);
    const muted = await world({ mute: /^\s*INSERT INTO sessions\b/i });
    const stored = await muted.moved(() => muted.call('owner', 'POST', '/api/answering/begin', {}));
    expect([stored.status, got(stored)]).toEqual([422, NONE]);
  });

  it('starting a begun session bumps the page counter by one', async () => {
    const w = await world();
    const { body } = await begunAndAsserted(w);
    const r = await w.moved(() => w.call('owner', 'POST', '/api/answering/start', body));
    expect(r.status).toBe(204);
    expect(got(r)).toEqual(PAGE);
  });

  it('a start that is refused, or stores nothing, bumps nothing', async () => {
    const w = await world();
    const wrong = await begunAndAsserted(w, 'not the certificate');
    const refused = await w.moved(() => w.call('owner', 'POST', '/api/answering/start', wrong.body));
    expect(refused.status).toBe(422);
    expect(got(refused)).toEqual(NONE);
    const misshapen = await w.moved(() => w.call('owner', 'POST', '/api/answering/start', { session: 'x' }));
    expect([misshapen.status, got(misshapen)]).toEqual([400, NONE]);
    const muted = await world({ mute: /^\s*UPDATE sessions SET .*\bpublic_key\b/i });
    const { body } = await begunAndAsserted(muted);
    const stored = await muted.moved(() => muted.call('owner', 'POST', '/api/answering/start', body));
    expect(stored.status).not.toBe(204);
    expect(got(stored)).toEqual(NONE);
  });

  it('stopping a session bumps the page counter by one', async () => {
    const w = await world();
    const r = await w.moved(() => w.call('owner', 'POST', '/api/answering/stop', { session: idOf(1) }));
    expect(r.status).toBe(204);
    expect(got(r)).toEqual(PAGE);
  });

  it('a stop that is refused bumps nothing', async () => {
    const w = await world();
    const bad = await w.moved(() => w.call('owner', 'POST', '/api/answering/stop', { session: 'x' }));
    expect([bad.status, got(bad)]).toEqual([400, NONE]);
    const sam = await w.moved(() => w.call('sam', 'POST', '/api/answering/stop', { session: idOf(1) }));
    expect([sam.status, got(sam)]).toEqual([403, NONE]);
  });
});

describe('switches', () => {
  const ON = { CHECK_OFF: 'on' };
  const begin = async (w: World) => {
    const res = await w.call('owner', 'POST', '/api/answering/switch/begin', { to: 'on' }, ON);
    expect(res.status).toBe(201);
    return (await res.json()) as { switch: string; from: string };
  };

  it('beginning a switch bumps nothing', async () => {
    const w = await world({ env: ON });
    const r = await w.moved(() => w.call('owner', 'POST', '/api/answering/switch/begin', { to: 'on' }));
    expect([r.status, got(r)]).toEqual([201, NONE]);
  });

  it('using a switch bumps the page counter by one', async () => {
    const w = await world({ env: ON });
    const b = await begin(w);
    const a = await w.assertion(switchJson({ switch: b.switch, project: P, to: 'on', from: b.from }));
    const r = await w.moved(() => w.call('owner', 'POST', '/api/answering/switch', { switch: b.switch, ...a }));
    expect(r.status).toBe(204);
    expect(got(r)).toEqual(PAGE);
  });

  it('a switch that is refused, or stores nothing, bumps nothing', async () => {
    const w = await world({ env: ON });
    const b = await begin(w);
    const wrong = await w.assertion('not the switch');
    const refused = await w.moved(() => w.call('owner', 'POST', '/api/answering/switch', { switch: b.switch, ...wrong }));
    expect([refused.status, got(refused)]).toEqual([422, NONE]);
    const misshapen = await w.moved(() => w.call('owner', 'POST', '/api/answering/switch', { switch: b.switch }));
    expect([misshapen.status, got(misshapen)]).toEqual([400, NONE]);
    const muted = await world({ env: ON, mute: /^\s*UPDATE switches SET used_at/i });
    const mb = await begin(muted);
    const a = await muted.assertion(switchJson({ switch: mb.switch, project: P, to: 'on', from: mb.from }));
    const stored = await muted.moved(() => muted.call('owner', 'POST', '/api/answering/switch', { switch: mb.switch, ...a }));
    expect(stored.status).not.toBe(204);
    expect(got(stored)).toEqual(NONE);
  });
});

describe('registration', () => {
  const REG = { REGISTRATION: 'on', ANSWERS: undefined, ANSWER_KEY: undefined };
  const create = async (w: World, challenge: Uint8Array, key: MadeUpKey) => {
    const cred = await fakeCredentials({ hostname: HOST, origin: ORIGIN, key }).create({ publicKey: { challenge } });
    const r = cred.response;
    return { clientDataJSON: b64(r.clientDataJSON), attestationObject: b64(r.attestationObject), spki: r.getPublicKey === undefined ? null : b64(r.getPublicKey()) };
  };

  it('keeping the pending key bumps both counters by one, and asking for a challenge bumps nothing', async () => {
    const w = await world({ env: REG });
    const asked = await w.moved(() => w.call('owner', 'POST', '/api/register/challenge'));
    expect([asked.status, got(asked)]).toEqual([201, NONE]);
    const { challenge } = (await asked.res.json()) as { challenge: string };
    const body = await create(w, base64urlDecode(challenge)!, await madeUpKey());
    const r = await w.moved(() => w.call('owner', 'POST', '/api/register', body));
    expect(r.status).toBe(201);
    expect(got(r)).toEqual(BOTH);
  });

  it('a registration that is refused bumps nothing', async () => {
    const w = await world({ env: REG });
    const noChallenge = await w.moved(() => w.call('owner', 'POST', '/api/register', { clientDataJSON: 'a', attestationObject: 'b', spki: null }));
    expect([noChallenge.status, got(noChallenge)]).toEqual([409, NONE]);
    const asked = await w.call('owner', 'POST', '/api/register/challenge');
    const { challenge } = (await asked.json()) as { challenge: string };
    const misshapen = await w.moved(() => w.call('owner', 'POST', '/api/register', { nothing: 1 }));
    expect([misshapen.status, got(misshapen)]).toEqual([400, NONE]);
    const unchecked = await w.moved(() => w.call('owner', 'POST', '/api/register', { clientDataJSON: 'a', attestationObject: 'b', spki: null }));
    expect([unchecked.status, got(unchecked)]).toEqual([422, NONE]);
    void challenge;
  });

  it('with answering undefined the route is not there and nothing is bumped', async () => {
    const w = await world({ env: REG, answering: false });
    const r = await w.moved(() => w.call('owner', 'POST', '/api/register/challenge'));
    expect([r.status, got(r)]).toEqual([404, NONE]);
  });
});

describe('the one database', () => {
  it('index gives the handler env.DB as deps.db, so the bump goes through the same object as the rest', async () => {
    const tm = await team();
    const chains = await makeChains();
    const t = answersD1();
    t.raw.exec(PULSE_SQL);
    const now = Date.now();
    const certTime = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const { row, sessionKey } = await chains.onSession(idOf(1), { from: certTime(now - 60_000), until: certTime(now + 3_600_000) });
    put(t.raw, 'sessions', row);
    const at = new Date(now).toISOString();
    const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplayV2), at);
    if (!prepared.ok) throw new Error(prepared.error);
    await d1Store(t.db).replaceDisplay(prepared, at);
    const seen: string[] = [];
    const counted: D1Like = {
      prepare(sql: string) {
        seen.push(sql);
        return t.db.prepare(sql);
      },
      batch: (s: unknown[]) => t.db.batch(s),
    } as D1Like;
    const owner = await tm.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: Math.floor(now / 1000) + 600 });
    const fetchStub = vi.fn(async () => new Response(JSON.stringify(tm.jwks), { headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchStub);
    try {
      const env = { ...baseEnv, ANSWERS: 'on', ANSWER_KEY: chains.answerKeyText(), DB: counted, ASSETS: { fetch: async () => new Response('page') } };
      const body = JSON.stringify({ text: 'hello' });
      const signed = await signedInit(sessionKey, row.id, 'POST', '/api/chat/v2-tap', body);
      const headers = new Headers(signed.headers);
      headers.set('Cf-Access-Jwt-Assertion', owner);
      headers.set('Origin', ORIGIN);
      headers.set('Content-Type', 'application/json');
      const req = new Request(`${ORIGIN}/api/chat/v2-tap`, { method: 'POST', headers, body });
      const res = await index.fetch(req, env as never, {});
      expect(res.status).toBe(201);
      expect(seen.some((s) => /^\s*INSERT INTO pulse\b/i.test(s))).toBe(true);
      expect(t.raw.prepare('SELECT mac_seq, page_seq FROM pulse WHERE project = ?').get(P)).toMatchObject({ mac_seq: 1, page_seq: 1 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
