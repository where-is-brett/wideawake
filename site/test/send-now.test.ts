// A second tap ends an answer's Undo wait, behind SEND_NOW: the setting, the route and what the state says.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCK_HEADER, REQUEST_SKEW_MS, rev } from '../../format/contract.js';
import type { Display } from '../../format/display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import type { KeySource } from '../src/access.ts';
import { newReverifyCache } from '../src/answers-store.ts';
import type { AnswerRow } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { readSiteForm } from '../src/projects.ts';
import { makeHandler } from '../src/routes.ts';
import { readSettings, readSettingsChecked } from '../src/settings.ts';
import { d1Store } from '../src/store.ts';
import { BUILT, DAY, HOST, P, idOf, makeChains, put } from './answer-chains.ts';
import { answersD1, d1Calls } from './answers-d1.ts';
import { lockHeader } from './lock-sign.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, TEAM, makeTeam } from './tokens.ts';

const PULSE_SQL = readFileSync(join(import.meta.dirname, '..', 'schema-pulse.sql'), 'utf8');
const RELEASE_SQL = readFileSync(join(import.meta.dirname, '..', 'schema-release.sql'), 'utf8');
const ORIGIN = `https://${HOST}`;
const START = Date.parse('2026-12-03T10:05:00.000Z');
const iss = `https://${TEAM}`;
const EXP_S = 60_000_000_000;
const READERS = 'owner=owner@example.test;sam=sam@example.test';

type Who = 'owner' | 'sam' | 'mac';
type Env = Record<string, unknown>;
type Form = 'single' | 'list';
const FORMS: Form[] = ['single', 'list'];

let teamOnce: ReturnType<typeof makeTeam> | null = null;
const team = () => (teamOnce ??= makeTeam());

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(START);
});
afterEach(() => {
  vi.useRealTimers();
});

interface WorldOptions {
  form?: Form;
  /** False leaves the table of releases out. */
  releases?: false;
  /** No lock gate. */
  unlocked?: true;
}

interface CallOptions {
  env?: Env;
  /** No lock header. */
  unsigned?: true;
  /** What the lock header is signed over, where it differs from what is sent. */
  signed?: { path?: string; body?: string; at?: number };
  headers?: Record<string, string>;
}

/** The Worker over an in-memory store with the counters and the table of releases, the lock on and SEND_NOW on. */
async function world(o: WorldOptions = {}) {
  const tm = await team();
  const chains = await makeChains();
  const t = answersD1({ releases: o.releases !== false });
  t.raw.exec(PULSE_SQL);
  const tokens: Record<Who, string> = {
    owner: await tm.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: EXP_S }),
    sam: await tm.sign({ iss, aud: [AUD_SITE], sub: 'u2', email: 'sam@example.test', exp: EXP_S }),
    mac: await tm.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: EXP_S }),
  };
  const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const base = d1Store(t.db);
  const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplayV2), new Date().toISOString());
  if (!prepared.ok) throw new Error(prepared.error);
  await base.replaceDisplay(prepared, new Date().toISOString());

  const sleeps: number[] = [];
  const hooks: { onSleep: ((n: number) => Promise<void>) | null } = { onSleep: null };
  let n = 1000;
  const handler = makeHandler({
    store: base,
    keys,
    now: () => Date.now(),
    newId: () => idOf(++n),
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    db: t.db,
    answering: { db: t.db, cache: newReverifyCache(), sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw, newId: () => idOf(++n) },
    sleep: async (ms) => {
      sleeps.push(ms);
      if (hooks.onSleep !== null) await hooks.onSleep(sleeps.length);
      vi.setSystemTime(Date.now() + ms);
    },
    ...(o.unlocked === true ? { unlockedForTests: true as const } : {}),
  });

  const form = o.form ?? 'single';
  const answerKey = chains.answerKeyText();
  const env: Env = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD_SITE: AUD_SITE,
    READERS,
    MAC_ROUTES: 'on',
    ACCESS_AUD_MAC: AUD_MAC,
    CHAT: 'on',
    ANSWERS: 'on',
    SEND_NOW: 'on',
    SITE_HOST: HOST,
    ...(form === 'list'
      ? { PROJECTS: JSON.stringify([{ id: P, readers: ['owner', 'sam'], macKeyId: KEY_ID, answerKey }]) }
      : { MAC_KEY_ID: KEY_ID, PROJECT: P, ANSWER_KEY: answerKey }),
  };
  const api = form === 'list' ? `/api/p/${P}` : '/api';
  const macApi = form === 'list' ? `/mac/p/${P}` : '/mac';

  const { row: session, sessionKey } = await chains.onSession(idOf(1));
  put(t.raw, 'sessions', session);

  /** `tail` is the path after the form's own `/api` or `/mac`. A string body is sent as it is. */
  const call = async (who: Who, method: string, tail: string, body?: unknown, c: CallOptions = {}): Promise<Response> => {
    const merged: Env = { ...env, ...c.env };
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    const path = `${who === 'mac' ? macApi : api}${tail}`;
    const h = new Headers({ 'Cf-Access-Jwt-Assertion': tokens[who] });
    const init: RequestInit = { method, headers: h };
    let text: string | undefined;
    if (method !== 'GET') {
      h.set('Origin', ORIGIN);
      h.set('Content-Type', 'application/json');
      text = body === undefined ? '{}' : typeof body === 'string' ? body : JSON.stringify(body);
      init.body = text;
    }
    if (who !== 'mac' && c.unsigned !== true) {
      const s = c.signed ?? {};
      h.set(LOCK_HEADER, await lockHeader(sessionKey, session.id, method, s.path ?? path, s.body ?? text, s.at ?? Date.now()));
    }
    for (const [name, value] of Object.entries(c.headers ?? {})) h.set(name, value);
    t.log.length = 0;
    return handler(new Request(ORIGIN + path, init), merged);
  };

  /** A stored answer signed `seconds` ago, with its issued id used. */
  const kept = async (k: number, seconds = 5): Promise<AnswerRow> => {
    const at = new Date(Date.now() - seconds * 1000).toISOString();
    const a = await chains.answer(idOf(k), session, sessionKey, { item: `q-${k}` }, { at });
    put(t.raw, 'answers', a);
    put(t.raw, 'issued', { answer: a.id, project: P, item: a.item, day: DAY, builtFrom: BUILT, issuedAt: '2026-12-03T10:04:00.000Z', usedAt: at });
    return a;
  };

  /** The ids the table of releases holds; none where it is not there. */
  const releases = (): string[] =>
    o.releases === false ? [] : t.raw.prepare('SELECT answer FROM releases ORDER BY answer').all().map((r) => String(r.answer));
  const counters = (): { mac: number; page: number } => {
    const r = t.raw.prepare('SELECT mac_seq, page_seq FROM pulse WHERE project = ?').get(P);
    return { mac: Number(r?.mac_seq ?? 0), page: Number(r?.page_seq ?? 0) };
  };
  /** What a call that changes nothing leaves as it was. */
  const snapshot = () => ({
    releases: releases(),
    counters: counters(),
    answers: t.raw.prepare('SELECT * FROM answers ORDER BY id').all(),
    issued: t.raw.prepare('SELECT * FROM issued ORDER BY answer').all(),
  });
  /** Every row of every table but the releases and the counters. */
  const rest = (): Record<string, unknown[]> => {
    const names = t.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('releases', 'pulse') ORDER BY name").all();
    return Object.fromEntries(names.map((r) => [String(r.name), t.raw.prepare(`SELECT * FROM "${String(r.name)}"`).all()]));
  };

  const state = async (who: Who = 'owner', c: CallOptions = {}): Promise<Record<string, unknown>> => {
    const res = await call(who, 'GET', '/state', undefined, c);
    expect([who, res.status]).toEqual([who, 200]);
    return (await res.json()) as Record<string, unknown>;
  };
  const listed = async (c: CallOptions = {}): Promise<string[]> => ((await state('owner', c)).yourAnswers as { id: string }[]).map((y) => y.id).sort();
  /** The ids and whole rows `GET /mac/answers` gives. */
  const served = async (c: CallOptions = {}): Promise<Record<string, unknown>[]> => {
    const res = await call('mac', 'GET', '/answers', undefined, c);
    expect(res.status).toBe(200);
    return ((await res.json()) as { answers: Record<string, unknown>[] }).answers;
  };
  const now = (body: unknown, c: CallOptions = {}): Promise<Response> => call('owner', 'POST', '/answers/now', body, c);
  const undo = (id: string, c: CallOptions = {}): Promise<Response> => call('owner', 'POST', '/answers/withdraw', { id }, c);
  /** The path `POST /api/answers/now` is sent to in this form. */
  const nowPath = `${api}/answers/now`;

  /** A genuine answer to the display's tap item, its id issued and its POST not yet made. */
  const toSend = async (k: number) => {
    const item = exampleDisplayV2.items.find((i) => i.id === 'v2-tap')!;
    const id = idOf(k);
    put(t.raw, 'issued', { answer: id, project: P, item: item.id, day: DAY, builtFrom: BUILT, issuedAt: '2026-12-03T10:04:00.000Z', usedAt: null });
    const oldRev = await rev(P, item.id, item.fields, webcryptoSha256);
    const a = await chains.answer(id, session, sessionKey, { item: item.id, kind: 'tap', choice: 'proposed', text: 'No, email only.', rev: oldRev });
    const sent = { id, item: a.item, kind: a.kind, choice: a.choice, text: a.text, rev: a.rev, session: a.session, signature: a.signature };
    return { id, sent, item, oldRev };
  };

  return { call, now, undo, toSend, nowPath, api, kept, releases, counters, snapshot, rest, state, listed, served, sleeps, hooks, chains, session, sessionKey, raw: t.raw, db: t.db, log: t.log, env };
}
type World = Awaited<ReturnType<typeof world>>;

/** The status and the body's text. */
const got = async (res: Response): Promise<[number, string]> => [res.status, await res.text()];
const RELEASED: [number, string] = [200, '{"state":"released"}'];
const WITHDRAWN: [number, string] = [200, '{"state":"withdrawn"}'];

/** Runs a call that must be refused, or must do nothing, and holds the store to being as it was. */
async function changesNothing(w: World, call: () => Promise<Response>, want: [number, unknown], label = ''): Promise<void> {
  const before = w.snapshot();
  const res = await call();
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // A refusal in plain text stays text.
  }
  expect([label, res.status, body]).toEqual([label, ...want]);
  expect([label, w.snapshot()]).toEqual([label, before]);
}

/** Each way SEND_NOW does not count, laid over an env where it does. */
const OFF: [string, Env][] = [
  ['SEND_NOW missing', { SEND_NOW: undefined }],
  ['SEND_NOW On', { SEND_NOW: 'On' }],
  ['SEND_NOW with a space', { SEND_NOW: ' on' }],
  ['SEND_NOW true', { SEND_NOW: true }],
  ['SEND_NOW a list', { SEND_NOW: ['on'] }],
  ['SEND_NOW off', { SEND_NOW: 'off' }],
];
const ANSWERING_OFF: [string, Env][] = [
  ['ANSWERS missing', { ANSWERS: undefined }],
  ['ANSWERS off', { ANSWERS: 'off' }],
];

describe('the setting', () => {
  const core = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD_SITE: AUD_SITE, READERS };
  const single = async (): Promise<Env> => ({ ...core, PROJECT: P, SITE_HOST: HOST, ANSWERS: 'on', ANSWER_KEY: (await makeChains()).answerKeyText() });
  const has = async (env: Env): Promise<boolean> => 'sendNow' in (await readSettingsChecked(env, webcryptoSha256));
  const without = (env: Env, name: string): Env => Object.fromEntries(Object.entries(env).filter(([k]) => k !== name));

  it('is on for exactly "on" with answering on, with or without CHAT', async () => {
    const on = { ...(await single()), SEND_NOW: 'on' };
    expect(await has(on)).toBe(true);
    expect(await has({ ...on, CHAT: 'on' })).toBe(true);
  });

  it('is absent in every other case', async () => {
    const on = { ...(await single()), SEND_NOW: 'on' };
    const cases: [string, Env][] = [
      ...[...OFF, ...ANSWERING_OFF].map(([name, e]): [string, Env] => [name, { ...on, ...e }]),
      ['REGISTRATION on beside ANSWERS', { ...on, REGISTRATION: 'on' }],
      ['no SITE_HOST', without(on, 'SITE_HOST')],
      ['no ANSWER_KEY', without(on, 'ANSWER_KEY')],
      ['ANSWER_KEY not a key', { ...on, ANSWER_KEY: 'not json' }],
    ];
    for (const [name, env] of cases) expect([name, await has(env)]).toEqual([name, false]);
    expect('sendNow' in readSettings(on)).toBe(false);
  });

  it('in the list form it is on for the project with an answer key and no other', async () => {
    const answerKey = (await makeChains()).answerKeyText();
    const env = { ...core, SITE_HOST: HOST, ANSWERS: 'on', SEND_NOW: 'on', PROJECTS: JSON.stringify([{ id: 'alpha', readers: ['owner'], answerKey }, { id: 'beta', readers: ['owner'] }]) };
    const form = await readSiteForm(env, webcryptoSha256);
    if (form.form !== 'list') throw new Error(`form ${form.form}`);
    expect([...form.views.entries()].map(([id, v]) => [id, 'sendNow' in v])).toEqual([['alpha', true], ['beta', false]]);
  });
});

describe.each(FORMS)('while SEND_NOW does not count, %s form', (form) => {
  it('the route is 404, the state says nothing and is as with SEND_NOW missing, and nothing is touched', async () => {
    const w = await world({ form });
    const a = await w.kept(10);
    const text = async (e: Env): Promise<string> => (await w.call('owner', 'GET', '/state', undefined, { env: e })).text();
    const today = await text({ SEND_NOW: undefined });
    for (const [name, env] of OFF) {
      await changesNothing(w, () => w.now({ id: a.id }, { env }), [404, { error: 'Not found' }], name);
      expect([name, w.log.filter((sql) => /\breleases\b|^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql))]).toEqual([name, []]);
      const said = await text(env);
      expect([name, 'sendNow' in (JSON.parse(said) as object)]).toEqual([name, false]);
      expect([name, said]).toEqual([name, today]);
    }
  });

  it('with answering off: 404 behind no lock and locked behind it, and nothing is touched', async () => {
    const open = await world({ form, unlocked: true });
    const shut = await world({ form });
    const a = await open.kept(10);
    const b = await shut.kept(10);
    for (const [name, env] of ANSWERING_OFF) {
      await changesNothing(open, () => open.now({ id: a.id }, { env }), [404, { error: 'Not found' }], name);
      expect([name, open.log]).toEqual([name, []]);
      expect([name, 'sendNow' in (await open.state('owner', { env }))]).toEqual([name, false]);
      await changesNothing(shut, () => shut.now({ id: b.id }, { env }), [401, { refused: 'locked', reason: 'none' }], name);
    }
  });

  it('over a store without the table it is the same 404', async () => {
    const w = await world({ form, releases: false });
    const a = await w.kept(10);
    await changesNothing(w, () => w.now({ id: a.id }, { env: { SEND_NOW: undefined } }), [404, { error: 'Not found' }]);
    expect('sendNow' in (await w.state('owner', { env: { SEND_NOW: undefined } }))).toBe(false);
  });
});

describe.each(FORMS)('while SEND_NOW is on, %s form', (form) => {
  it('the state says sendNow: true to the owner, and nothing to another reader', async () => {
    const w = await world({ form });
    expect((await w.state()).sendNow).toBe(true);
    const open = await world({ form, unlocked: true });
    expect((await open.state()).sendNow).toBe(true);
    expect('sendNow' in (await open.state('sam'))).toBe(false);
  });

  it('without the table the state says nothing and the call is 503 busy', async () => {
    const w = await world({ form, releases: false });
    const a = await w.kept(10);
    const said = await w.state();
    expect('sendNow' in said).toBe(false);
    expect(said).toEqual(await w.state('owner', { env: { SEND_NOW: undefined } }));
    await changesNothing(w, () => w.now({ id: a.id }), [503, { error: 'busy' }]);
  });

  it('the call lets one answer go: released, the same when asked twice, and the others still wait', async () => {
    const w = await world({ form });
    const a = await w.kept(10);
    await w.kept(11);
    expect(await w.served()).toEqual([]);
    const first = await w.now({ id: a.id });
    expect(first.headers.get('Content-Type')).toBe('application/json');
    expect(await got(first)).toEqual(RELEASED);
    expect(await got(await w.now({ id: a.id }))).toEqual(RELEASED);
    expect(w.releases()).toEqual([a.id]);
    expect((await w.served()).map((r) => r.id)).toEqual([a.id]);
    expect(await got(await w.undo(a.id))).toEqual([200, '{"state":"held"}']);
  });
});

describe('what the call replies', () => {
  it('withdrawn after an Undo, and for an id that was never stored, and nothing changes', async () => {
    const w = await world();
    const a = await w.kept(10);
    expect(await got(await w.undo(a.id))).toEqual(WITHDRAWN);
    await changesNothing(w, () => w.now({ id: a.id }), [200, { state: 'withdrawn' }], 'after an Undo');
    await changesNothing(w, () => w.now({ id: idOf(77) }), [200, { state: 'withdrawn' }], 'never issued');
  });

  it('not-stored for an id issued and not yet used, and nothing changes', async () => {
    const w = await world();
    put(w.raw, 'issued', { answer: idOf(78), project: P, item: 'q-78', day: DAY, builtFrom: BUILT, issuedAt: '2026-12-03T10:04:00.000Z', usedAt: null });
    await changesNothing(w, () => w.now({ id: idOf(78) }), [200, { state: 'not-stored' }]);
  });

  it('not-stored, then released for the same id once its answer has arrived', async () => {
    const w = await world();
    const { id, sent } = await w.toSend(200);
    await changesNothing(w, () => w.now({ id }), [200, { state: 'not-stored' }]);
    expect((await w.call('owner', 'POST', '/answers', { answer: sent })).status).toBe(201);
    expect(await got(await w.now({ id }))).toEqual(RELEASED);
    expect(w.releases()).toEqual([id]);
  });

  it('not-stored, then withdrawn after an Undo of that id', async () => {
    const w = await world();
    const { id } = await w.toSend(200);
    await changesNothing(w, () => w.now({ id }), [200, { state: 'not-stored' }]);
    expect(await got(await w.undo(id))).toEqual(WITHDRAWN);
    await changesNothing(w, () => w.now({ id }), [200, { state: 'withdrawn' }]);
  });

  it('withdrawn for an id that is used, not withdrawn, and holds no answer', async () => {
    const w = await world();
    put(w.raw, 'issued', { answer: idOf(78), project: P, item: 'q-78', day: DAY, builtFrom: BUILT, issuedAt: '2026-12-03T10:04:00.000Z', usedAt: '2026-12-03T10:04:30.000Z' });
    await changesNothing(w, () => w.now({ id: idOf(78) }), [200, { state: 'withdrawn' }]);
  });

  it("withdrawn for another project's answer", async () => {
    const w = await world();
    const a = await w.kept(10);
    w.raw.prepare("UPDATE answers SET project = 'other-project' WHERE id = ?").run(a.id);
    await changesNothing(w, () => w.now({ id: a.id }), [200, { state: 'withdrawn' }]);
  });

  it('503 busy while the schema does not hold', async () => {
    // Without the lock: over a schema that does not hold, the lock cannot read the session either.
    const w = await world({ unlocked: true });
    const a = await w.kept(10);
    w.raw.exec('ALTER TABLE releases ADD COLUMN extra TEXT');
    await changesNothing(w, () => w.now({ id: a.id }), [503, { error: 'busy' }]);
  });

  it('is a POST only', async () => {
    const w = await world();
    const a = await w.kept(10);
    await changesNothing(w, () => w.call('owner', 'GET', '/answers/now'), [404, { error: 'Not found' }]);
    expect(await got(await w.now({ id: a.id }))).toEqual(RELEASED);
  });
});

describe('the body of the call', () => {
  const id = idOf(10);
  const bad: [string, unknown][] = [
    ['not JSON', '{'],
    ['null', 'null'],
    ['a text', `"${id}"`],
    ['a list', [{ id }]],
    ['a list of ids', [id]],
    ['two ids in the key', { id: [id, idOf(11)] }],
    ['two ids under ids', { ids: [id, idOf(11)] }],
    ['any other key', { id, other: 1 }],
    ['a key like private key material', { id, d: 'x' }],
    ['no key', {}],
    ['another key alone', { answer: id }],
    ['an id that is not text', { id: 10 }],
    ['an empty id', { id: '' }],
    ['an id of 25 characters', { id: id.slice(1) }],
  ];

  it.each(bad)('%s is 400 and changes nothing', async (name, body) => {
    const w = await world();
    await w.kept(10);
    await w.kept(11);
    await changesNothing(w, () => w.now(body), [400, { error: 'Bad request' }], name);
  });

  const padded = (bytes: number): string => `{"id":"${id}"${' '.repeat(bytes - `{"id":"${id}"}`.length)}}`;

  it('over 4096 bytes is 413 and changes nothing; at 4096 it is taken', async () => {
    const w = await world();
    await w.kept(10);
    expect(padded(4097).length).toBe(4097);
    await changesNothing(w, () => w.now(padded(4097)), [413, { error: 'too-large' }]);
    expect(await got(await w.now(padded(4096)))).toEqual(RELEASED);
  });
});

describe.each(FORMS)('who may ask, %s form', (form) => {
  const NONE = { refused: 'locked', reason: 'none' };

  it('is refused as every locked call is, and lets nothing go', async () => {
    const w = await world({ form });
    const a = await w.kept(10);
    const b = await w.kept(11);
    const body = { id: a.id };
    await changesNothing(w, () => w.call('sam', 'POST', '/answers/now', body), [403, { refused: 'owner-only' }], 'another reader');
    await changesNothing(w, () => w.now(body, { unsigned: true }), [401, NONE], 'no session');
    await changesNothing(w, () => w.now(body, { signed: { body: JSON.stringify({ id: b.id }) } }), [401, NONE], 'signed over another id');
    await changesNothing(w, () => w.now(body, { signed: { path: `${w.api}/answers/withdraw` } }), [401, NONE], 'signed over another path');
    await changesNothing(w, () => w.now(body, { signed: { at: Date.now() - REQUEST_SKEW_MS - 1 } }), [401, NONE], 'signed too long ago');
    await changesNothing(w, () => w.now(body, { headers: { Origin: 'https://other.example.test' } }), [403, { refused: 'origin' }], 'another origin');
    await changesNothing(w, () => w.now(body, { headers: { 'Content-Type': 'text/plain' } }), [403, { refused: 'type' }], 'another type');
  });

  it('a signature over id A with id B in the body lets neither go', async () => {
    const w = await world({ form });
    const a = await w.kept(10);
    const b = await w.kept(11);
    await changesNothing(w, () => w.now({ id: b.id }, { signed: { body: JSON.stringify({ id: a.id }) } }), [401, NONE]);
    expect(w.releases()).toEqual([]);
    expect(await w.served()).toEqual([]);
  });

  it('a request sent again after its time is refused', async () => {
    const w = await world({ form });
    const a = await w.kept(10);
    const header = await lockHeader(w.sessionKey, w.session.id, 'POST', w.nowPath, JSON.stringify({ id: a.id }), Date.now());
    const send = () => w.now({ id: a.id }, { unsigned: true, headers: { [LOCK_HEADER]: header } });
    expect(await got(await send())).toEqual(RELEASED);
    vi.setSystemTime(Date.now() + REQUEST_SKEW_MS + 1);
    await changesNothing(w, send, [401, NONE]);
  });

  it('a session that has ended is refused', async () => {
    const w = await world({ form });
    const a = await w.kept(10);
    w.raw.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(new Date().toISOString(), w.session.id);
    await changesNothing(w, () => w.now({ id: a.id }), [401, { refused: 'locked', reason: 'ended' }]);
  });
});

describe('the change counters', () => {
  it('released raises both, each time it is replied', async () => {
    const w = await world();
    const a = await w.kept(10);
    const from = w.counters();
    expect(await got(await w.now({ id: a.id }))).toEqual(RELEASED);
    expect(w.counters()).toEqual({ mac: from.mac + 1, page: from.page + 1 });
    expect(await got(await w.now({ id: a.id }))).toEqual(RELEASED);
    expect(w.counters()).toEqual({ mac: from.mac + 2, page: from.page + 2 });
  });

  it('withdrawn raises neither', async () => {
    const w = await world();
    const from = w.counters();
    expect(await got(await w.now({ id: idOf(77) }))).toEqual(WITHDRAWN);
    expect(w.counters()).toEqual(from);
  });

  it("a held GET /mac/waiting that sleeps on the wait ends at the next look, and the answers' read gives the answer", async () => {
    const w = await world();
    const a = await w.kept(10);
    let tapped: [number, string] | null = null;
    w.hooks.onSleep = async (k) => {
      if (k === 1) tapped = await got(await w.now({ id: a.id }));
    };
    const res = await w.call('mac', 'GET', '/waiting', undefined, {
      headers: { 'Wideawake-Courier': '2', 'Wideawake-Hold': '45', 'Wideawake-Since': '0' },
    });
    expect(tapped).toEqual(RELEASED);
    expect(await res.json()).toEqual({ messages: 0, answers: 1, pendingKey: 0, seq: 1 });
    expect(w.sleeps).toEqual([2000]);
    expect((await w.served()).map((r) => r.id)).toEqual([a.id]);
  });
});

describe('"Your answers"', () => {
  const ASKED = /FROM releases l WHERE l\.project/;

  it('lists a let-go answer at once, and not the one that waits', async () => {
    const w = await world();
    const a = await w.kept(10);
    await w.kept(11);
    const past = await w.kept(12, 120);
    expect(await w.listed()).toEqual([past.id]);
    expect(await got(await w.now({ id: a.id }))).toEqual(RELEASED);
    expect(await w.listed()).toEqual([a.id, past.id]);
  });

  it('asks what was let go only when an answer is in its wait, whatever SEND_NOW says, and never without the table', async () => {
    const asked = async (w: World, env: Env): Promise<number> => {
      await w.state('owner', { env });
      return w.log.filter((sql) => ASKED.test(sql)).length;
    };
    for (const env of [{}, { SEND_NOW: undefined }]) {
      const w = await world();
      await w.kept(10, 120);
      expect([env, await asked(w, env)]).toEqual([env, 0]);
      await w.kept(11);
      expect([env, await asked(w, env)]).toEqual([env, 1]);
      const none = await world({ releases: false });
      await none.kept(11);
      expect([env, await asked(none, env)]).toEqual([env, 0]);
    }
  });

  it('SEND_NOW costs the state no read, the owner or another reader', async () => {
    const calls = async (w: World, who: Who, env: Env): Promise<number> => {
      await w.state(who, { env });
      const from = d1Calls(w.db);
      await w.state(who, { env });
      return d1Calls(w.db) - from;
    };
    const w = await world({ unlocked: true });
    for (const waiting of [false, true]) {
      if (waiting) await w.kept(11);
      expect([waiting, await calls(w, 'owner', {})]).toEqual([waiting, await calls(w, 'owner', { SEND_NOW: undefined })]);
      expect([waiting, await calls(w, 'sam', {})]).toEqual([waiting, await calls(w, 'sam', { SEND_NOW: undefined })]);
    }
  });

  it('over a store without the table the state with an answer in its wait reads what it read before the table was added', async () => {
    // Recorded over the code before the table of releases was added: D1 calls, statements, and a hash of their texts.
    const BEFORE = [15, 16, '70c3f5ce6b4334f5'];
    for (const env of [{}, { SEND_NOW: undefined }]) {
      const w = await world({ releases: false });
      await w.kept(11);
      await w.state('owner', { env });
      const from = d1Calls(w.db);
      expect([env, await w.listed({ env })]).toEqual([env, []]);
      const hash = createHash('sha256').update(w.log.join('\n')).digest('hex').slice(0, 16);
      expect([env, d1Calls(w.db) - from, w.log.length, hash]).toEqual([env, ...BEFORE]);
    }
  });

  it.each([
    ['picked-up', null, null],
    ['landed', 'a'.repeat(40), null],
    ['not-recorded', null, 'stale'],
  ])('keeps an answer inside its wait once the Mac has given it a receipt (%s), and asks nothing', async (state, commit, reason) => {
    const w = await world();
    const a = await w.kept(10);
    expect(await got(await w.now({ id: a.id }))).toEqual(RELEASED);
    // And one with a receipt that was never let go.
    const b = await w.kept(11);
    const receipts = [a, b].map((x) => ({ id: x.id, state, commit, reason }));
    const res = await w.call('mac', 'POST', '/answer-receipts', { receipts });
    expect(await got(res)).toEqual([200, '{"marked":2}']);
    expect(await w.listed()).toEqual([a.id, b.id]);
    expect(w.log.filter((sql) => ASKED.test(sql))).toEqual([]);
    // A young one without a receipt makes it ask, and is not listed.
    await w.kept(12);
    expect(await w.listed()).toEqual([a.id, b.id]);
    expect(w.log.filter((sql) => ASKED.test(sql)).length).toBe(1);
  });
});

describe.each(FORMS)('SEND_NOW off again after a release, %s form', (form) => {
  it('the Mac still gets the answer, Undo still says held, and the call is 404', async () => {
    const w = await world({ form });
    const a = await w.kept(10);
    expect(await got(await w.now({ id: a.id }))).toEqual(RELEASED);
    const env = { SEND_NOW: undefined };
    expect((await w.served({ env })).map((r) => r.id)).toEqual([a.id]);
    expect(await got(await w.undo(a.id, { env }))).toEqual([200, '{"state":"held"}']);
    expect(await w.listed({ env })).toEqual([a.id]);
    await changesNothing(w, () => w.now({ id: a.id }, { env }), [404, { error: 'Not found' }]);
  });
});

describe('a decision asked again while its answer waits', () => {
  it('the call ends the wait and nothing else: the answer goes to the Mac as it was signed, with its old rev', async () => {
    const w = await world();
    const item = exampleDisplayV2.items.find((i) => i.id === 'v2-tap')!;
    const oldRev = await rev(P, item.id, item.fields, webcryptoSha256);
    const id = idOf(200);
    put(w.raw, 'issued', { answer: id, project: P, item: item.id, day: DAY, builtFrom: BUILT, issuedAt: '2026-12-03T10:04:00.000Z', usedAt: null });
    const a = await w.chains.answer(id, w.session, w.sessionKey, { item: item.id, kind: 'tap', choice: 'proposed', text: 'No, email only.', rev: oldRev });
    const sent = { id, item: a.item, kind: a.kind, choice: a.choice, text: a.text, rev: a.rev, session: a.session, signature: a.signature };
    expect((await w.call('owner', 'POST', '/answers', { answer: sent })).status).toBe(201);
    const other = await w.kept(11);

    const fields = item.fields.map((f) => (f.name === 'question' ? { ...f, text: 'Should the form ask for a postcode?' } : f));
    const again: Display = { ...exampleDisplayV2, items: exampleDisplayV2.items.map((i) => (i.id === item.id ? { ...i, fields } : i)) };
    expect(await rev(P, item.id, fields, webcryptoSha256)).not.toBe(oldRev);
    expect((await w.call('mac', 'PUT', '/display', again)).status).toBe(204);

    const before = w.rest();
    expect(await got(await w.now({ id }))).toEqual(RELEASED);
    expect(w.rest()).toEqual(before);
    expect(w.releases()).toEqual([id]);
    expect(await w.served()).toEqual([{ ...sent, day: DAY, builtFrom: BUILT }]);
    expect(await w.listed()).toEqual([id]);
    expect(other.id).not.toBe(id);
  });
});
