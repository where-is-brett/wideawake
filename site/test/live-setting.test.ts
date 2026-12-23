import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import scheduledWorker from '../src/index.ts';
import { webcryptoSha256 } from '../src/passkey.ts';
import { readSiteForm } from '../src/projects.ts';
import { makeHandler } from '../src/routes.ts';
import { parseReaders, readSettings, readSettingsChecked } from '../src/settings.ts';
import { STAND_IN_AUTHOR, d1Store } from '../src/store.ts';
import { makeChains, HOST, P } from './answer-chains.ts';
import { answersD1 } from './answers-d1.ts';
import { answersWorld } from './answers-world.ts';
import { AUD_SITE, TEAM, makeTeam } from './tokens.ts';

const SCHEMA_LIVE = readFileSync(join(import.meta.dirname, '..', 'schema-live.sql'), 'utf8');
const NOW = 1_800_000_000_000;
const OLD = new Date(NOW - 200 * 24 * 3600 * 1000).toISOString();

const core = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD_SITE: AUD_SITE, READERS: 'owner=owner@example.test' };
const checked = (env: Record<string, unknown>) => readSettingsChecked(env, webcryptoSha256);

afterEach(() => {
  vi.useRealTimers();
});

/** A single-form env with chat and answering on, and no LIVE. */
async function answeringEnv(): Promise<Record<string, unknown>> {
  const chains = await makeChains();
  return { ...core, PROJECT: P, SITE_HOST: HOST, CHAT: 'on', ANSWERS: 'on', ANSWER_KEY: chains.answerKeyText() };
}

/** A list-form env: alpha holds an answer key, beta none. */
async function listEnv(): Promise<Record<string, unknown>> {
  const chains = await makeChains();
  return {
    ...core,
    SITE_HOST: HOST,
    CHAT: 'on',
    ANSWERS: 'on',
    PROJECTS: JSON.stringify([
      { id: 'alpha', readers: ['owner'], answerKey: chains.answerKeyText() },
      { id: 'beta', readers: ['owner'] },
    ]),
  };
}

const without = (env: Record<string, unknown>, name: string): Record<string, unknown> => {
  const out = { ...env };
  delete out[name];
  return out;
};

/** Each way LIVE does not count, laid over an env where it does. */
const offCases = (on: Record<string, unknown>): [string, Record<string, unknown>][] => [
  ['LIVE missing', without(on, 'LIVE')],
  ['LIVE On', { ...on, LIVE: 'On' }],
  ['LIVE with a space', { ...on, LIVE: ' on' }],
  ['LIVE true', { ...on, LIVE: true }],
  ['LIVE a list', { ...on, LIVE: ['on'] }],
  ['LIVE off', { ...on, LIVE: 'off' }],
  ['CHAT missing', without(on, 'CHAT')],
  ['CHAT off', { ...on, CHAT: 'off' }],
  ['ANSWERS missing', without(on, 'ANSWERS')],
  ['ANSWERS off', { ...on, ANSWERS: 'off' }],
  ['REGISTRATION on beside ANSWERS', { ...on, REGISTRATION: 'on' }],
  ['no SITE_HOST', without(on, 'SITE_HOST')],
];

describe('LIVE, single form', () => {
  it('is on only for exactly "on", with CHAT and answering on', async () => {
    const on = { ...(await answeringEnv()), LIVE: 'on' };
    expect((await checked(on)).live).toBe(true);
    for (const [name, env] of [
      ...offCases(on),
      ['ANSWER_KEY missing', without(on, 'ANSWER_KEY')] as const,
      ['ANSWER_KEY not a key', { ...on, ANSWER_KEY: 'not json' }] as const,
    ]) {
      expect([name, 'live' in (await checked(env))]).toEqual([name, false]);
    }
  });

  it('a hasher that fails leaves it off', async () => {
    const on = { ...(await answeringEnv()), LIVE: 'on' };
    expect((await checked(on)).live).toBe(true);
    const s = await readSettingsChecked(on, async () => {
      throw new Error('no');
    });
    expect('live' in s).toBe(false);
  });

  it('readSettings alone never sets it', async () => {
    expect('live' in readSettings({ ...(await answeringEnv()), LIVE: 'on' })).toBe(false);
  });
});

describe('LIVE, list form', () => {
  it('is on for the project with an answer key and no other', async () => {
    const form = await readSiteForm({ ...(await listEnv()), LIVE: 'on' }, webcryptoSha256);
    if (form.form !== 'list') throw new Error(`form ${form.form}`);
    expect(form.views.get('alpha')!.live).toBe(true);
    expect('live' in form.views.get('beta')!).toBe(false);
    expect('live' in form.base).toBe(false);
  });

  it('needs CHAT and answering there too', async () => {
    const on = { ...(await listEnv()), LIVE: 'on' };
    for (const [name, env] of offCases(on)) {
      const form = await readSiteForm(env, webcryptoSha256);
      // Without a host a listed answer key does not check out, and the whole form is off.
      const views = form.form === 'list' ? [...form.views.values()] : [];
      expect([name, views.some((v) => 'live' in v)]).toEqual([name, false]);
    }
  });
});

describe('the state', () => {
  it('has live: true while LIVE is on', async () => {
    const w = await answersWorld('on', { env: { LIVE: 'on' } });
    const res = await w.call('owner', 'GET', '/api/state');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { live?: unknown }).live).toBe(true);
  });

  it('gives a reader who is not the owner no key live while LIVE is on', async () => {
    const w = await answersWorld('on', { env: { LIVE: 'on', READERS: 'owner=owner@example.test;sam=sam@example.test' } });
    const body = async (who: 'owner' | 'sam') => {
      const res = await w.call(who, 'GET', '/api/state');
      expect([who, res.status]).toEqual([who, 200]);
      return (await res.json()) as Record<string, unknown>;
    };
    expect((await body('owner')).live).toBe(true);
    expect('live' in (await body('sam'))).toBe(false);
  });

  it('is absent, not false, when off, and the state then has no key live', async () => {
    const w = await answersWorld('on');
    const text = async (e: Record<string, unknown>) => {
      const res = await w.call('owner', 'GET', '/api/state', undefined, e);
      expect(res.status).toBe(200);
      return res.text();
    };
    const today = await text({});
    expect('live' in (JSON.parse(today) as object)).toBe(false);
    for (const v of ['off', 'On', true]) expect([v, await text({ LIVE: v })]).toEqual([v, today]);
    for (const e of [{ CHAT: undefined }, { ANSWERS: undefined }]) {
      expect([e, await text({ ...e, LIVE: 'on' })]).toEqual([e, await text(e)]);
    }
  });

  it('has no key live when the Worker has no answering parts, whatever LIVE says', async () => {
    const t = answersD1();
    const tm = await makeTeam();
    const token = await tm.sign({ iss: `https://${TEAM}`, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: 60_000_000_000 });
    const handler = makeHandler({
      store: d1Store(t.db),
      keys: { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null },
      now: () => NOW,
      newId: () => 'unused',
      assets: { fetch: async () => new Response('page') },
      unlockedForTests: true,
    });
    const res = await handler(
      new Request(`https://${HOST}/api/state`, { headers: { 'Cf-Access-Jwt-Assertion': token } }),
      { ...(await answeringEnv()), LIVE: 'on' },
    );
    expect(res.status).toBe(200);
    expect('live' in ((await res.json()) as object)).toBe(false);
  });
});

describe('a reader labelled stand-in', () => {
  const READERS = 'owner=owner@example.test;stand-in=sam@example.test';

  it('a reader labelled stand-in: LIVE counts as off, and every answer is as today', async () => {
    expect(STAND_IN_AUTHOR).toBe('stand-in');
    expect(parseReaders(READERS)?.map((r) => r.label)).toEqual(['owner', 'stand-in']);

    const single = { ...(await answeringEnv()), READERS };
    const settings = await checked({ ...single, LIVE: 'on' });
    expect(settings.core?.readers.length).toBe(2);
    expect(settings.answers).not.toBeNull();
    expect('live' in settings).toBe(false);
    expect(settings).toEqual(await checked(single));

    const form = await readSiteForm({ ...(await listEnv()), READERS, LIVE: 'on' }, webcryptoSha256);
    if (form.form !== 'list') throw new Error(`form ${form.form}`);
    expect([...form.views.values()].map((v) => 'live' in v)).toEqual([false, false]);
  });

  it('the state is as today with the label there, and has no key live', async () => {
    const w = await answersWorld('on', { env: { READERS } });
    for (const who of ['owner', 'sam'] as const) {
      const text = async (e: Record<string, unknown>) => {
        const res = await w.call(who, 'GET', '/api/state', undefined, e);
        expect([who, res.status]).toEqual([who, 200]);
        return res.text();
      };
      const today = await text({});
      const on = await text({ LIVE: 'on' });
      expect([who, 'live' in (JSON.parse(on) as object)]).toEqual([who, false]);
      expect([who, on]).toEqual([who, today]);
    }
  });
});

interface Timed {
  /** The projects that hold one live message; the live tables are made when this is given, empty or not. */
  held?: readonly string[];
  /** The statements of this shape fail. */
  failing?: RegExp;
}

/**
 * A store with one long-settled chat in each project and one long-begun session, and a run of the daily timer over it.
 * Says which chats are left and, under `failing`, how the timer's two parts ended.
 */
async function timerRun(env: Record<string, unknown>, projects: readonly string[], opts: Timed = {}) {
  const t = answersD1();
  const store = d1Store(t.db);
  for (const p of projects) {
    await store.addMessage({ project: p, item: 'q-1', from: 'owner', text: 'old' }, `m-${p}`, OLD);
    await store.settle(p, 'q-1', OLD);
  }
  if (opts.held !== undefined) {
    t.raw.exec(SCHEMA_LIVE);
    for (const p of opts.held) {
      t.raw
        .prepare("INSERT INTO live_message (project, id, chat, kind, author, text, at, received_at, state) VALUES (?, 'l-1', 'q-1', 'say', 'owner', 'hello', ?, ?, 'waiting')")
        .run(p, OLD, OLD);
    }
  }
  t.raw
    .prepare("INSERT INTO sessions (id, project, mode, from_at, until_at, begun_at) VALUES ('begun', ?, 'on', ?, ?, ?)")
    .run(projects[0]!, OLD, OLD, OLD);
  const failing = opts.failing;
  const db =
    failing === undefined
      ? t.db
      : {
          prepare: (sql: string) => {
            if (failing.test(sql)) throw new Error('down');
            return t.db.prepare(sql);
          },
          batch: (s: unknown[]) => t.db.batch(s),
        };
  const done: Promise<unknown>[] = [];
  let ended: PromiseSettledResult<unknown>[] = [];
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  try {
    await scheduledWorker.scheduled({}, { ...env, DB: db } as never, { waitUntil: (p: Promise<unknown>) => { done.push(p); } } as never);
    // Only a run made to fail may have a part that fails.
    if (failing === undefined) await Promise.all(done);
    ended = await Promise.allSettled(done);
  } finally {
    vi.useRealTimers();
  }
  const kept: Record<string, boolean> = {};
  for (const p of projects) kept[p] = (await store.chats(p))['q-1'] !== undefined;
  const begun = (t.raw.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id = 'begun'").get() as { n: number }).n;
  return { kept, begun, ended: ended.map((r) => r.status) };
}

const timed = async (env: Record<string, unknown>, projects: readonly string[], opts: Timed = {}) =>
  (await timerRun(env, projects, opts)).kept;

describe('a project that holds a live message', () => {
  it('a project that holds a live message keeps its settled chats after LIVE, CHAT or the key is gone', async () => {
    const env = await answeringEnv();
    const on = { ...env, LIVE: 'on' };
    const cases: [string, Record<string, unknown>][] = [
      ['LIVE gone', env],
      ['CHAT gone', without(on, 'CHAT')],
      ['ANSWER_KEY gone', without(on, 'ANSWER_KEY')],
      ['REGISTRATION on, ANSWERS off', { ...on, REGISTRATION: 'on', ANSWERS: 'off' }],
    ];
    for (const [name, e] of cases) {
      expect([name, await timed(e, [P, 'other'], { held: [P] })]).toEqual([name, { [P]: true, other: false }]);
    }
  });

  it('keeps them when the settings cannot be read, in either form', async () => {
    const list = { ...(await listEnv()), LIVE: 'on' };
    for (const [name, env] of [
      ['PROJECTS not JSON', { ...list, PROJECTS: 'not json' }],
      ['PROJECTS beside PROJECT', { ...list, PROJECT: P }],
      ['no settings at all', {}],
    ] as const) {
      expect([name, await timed(env, ['alpha', 'beta'], { held: ['alpha'] })]).toEqual([name, { alpha: true, beta: false }]);
    }
  });

  it('forgets as today where the tables are there and hold nothing', async () => {
    expect(await timed(await answeringEnv(), [P], { held: [] })).toEqual({ [P]: false });
  });

  it('forgets no chat in a run where either read fails, and the rest of the timer goes on', async () => {
    const env = await answeringEnv();
    for (const failing of [/table_info\(live_message\)/, /FROM live_message/]) {
      const run = await timerRun(env, [P, 'other'], { held: [P], failing });
      expect([String(failing), run]).toEqual([String(failing), { kept: { [P]: true, other: true }, begun: 0, ended: ['rejected', 'fulfilled'] }]);
    }
  });
});

describe('liveProjects', () => {
  const load = async () => (await import('../src/live-kept.ts')).liveProjects;

  /** A store that notes each statement's text and bound values. */
  function noted(tables: boolean) {
    const t = answersD1();
    if (tables) t.raw.exec(SCHEMA_LIVE);
    const run: { sql: string; params: unknown[] }[] = [];
    const db = {
      prepare: (sql: string) => {
        const inner = t.db.prepare(sql);
        return {
          bind: (...params: unknown[]) => {
            run.push({ sql, params });
            return inner.bind(...params);
          },
        };
      },
      batch: (s: unknown[]) => t.db.batch(s),
    };
    return { raw: t.raw, db, run };
  }

  it('is each project with a message, once; none without the table', async () => {
    const liveProjects = await load();
    expect(await liveProjects(noted(false).db)).toEqual([]);
    const w = noted(true);
    expect(await liveProjects(w.db)).toEqual([]);
    const put = w.raw.prepare("INSERT INTO live_message (project, id, chat, kind, author, text, at, received_at, state) VALUES (?, ?, ?, 'say', 'owner', 'x', 'x', 'x', 'waiting')");
    for (const [i, p] of ['gamma', 'alpha', 'gamma', 'beta', 'alpha'].entries()) put.run(p, `l-${i}`, `q-${i}`);
    expect(await liveProjects(w.db)).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('jumps along live_message_chat, and never scans the rows', async () => {
    const liveProjects = await load();
    const w = noted(true);
    await liveProjects(w.db);
    const reads = w.run.filter((r) => /FROM live_message/.test(r.sql));
    expect(reads.length).toBe(1);
    const plan = w.raw
      .prepare(`EXPLAIN QUERY PLAN ${reads[0]!.sql}`)
      .all(...(reads[0]!.params as string[]))
      .map((r) => String(r.detail));
    expect(plan.filter((d) => /live_message/.test(d)).length).toBeGreaterThan(0);
    for (const d of plan.filter((line) => /live_message/.test(line))) expect(d).toMatch(/^SEARCH live_message USING COVERING INDEX live_message_chat/);
  });

  it('gives the projects though the PRAGMA gives no row, where the table is there and holds messages', async () => {
    const liveProjects = await load();
    const w = noted(true);
    w.raw.exec("INSERT INTO live_message (project, id, chat, kind, author, text, at, received_at, state) VALUES ('alpha', 'l-1', 'q-1', 'say', 'owner', 'x', 'x', 'x', 'waiting')");
    const db = {
      prepare: (sql: string) => (/table_info\(live_message\)/.test(sql) ? { bind: () => ({ first: async () => null }) } : w.db.prepare(sql)),
      batch: w.db.batch,
    };
    expect(await liveProjects(db as unknown as Parameters<typeof liveProjects>[0])).toEqual(['alpha']);
  });

  it('throws when either read fails', async () => {
    const liveProjects = await load();
    for (const failing of [/table_info\(live_message\)/, /FROM live_message/]) {
      const w = noted(true);
      const db = {
        prepare: (sql: string) => {
          if (failing.test(sql)) throw new Error('down');
          return w.db.prepare(sql);
        },
        batch: w.db.batch,
      };
      await expect(liveProjects(db)).rejects.toThrow('down');
    }
  });
});

describe('the daily timer', () => {
  it('the daily timer forgets no settled chat while LIVE is on, single form', async () => {
    expect(await timed({ ...(await answeringEnv()), LIVE: 'on' }, [P])).toEqual({ [P]: true });
  });

  it('forgets as today while it is off, single form', async () => {
    const env = await answeringEnv();
    expect(await timed(env, [P])).toEqual({ [P]: false });
    for (const [name, off] of offCases({ ...env, LIVE: 'on' })) {
      expect([name, await timed(off, [P])]).toEqual([name, { [P]: false }]);
    }
  });

  it('in the list form a project without an answer key is not live, and its settled chats are forgotten as today', async () => {
    const env = { ...(await listEnv()), LIVE: 'on' };
    expect(await timed(env, ['alpha', 'beta'])).toEqual({ alpha: true, beta: false });
  });

  it('forgets as today while it is off, list form', async () => {
    expect(await timed(await listEnv(), ['alpha', 'beta'])).toEqual({ alpha: false, beta: false });
  });
});
