import { describe, expect, it } from 'vitest';
import { ANSWER_ID_RE, base64urlEncode, certJson, switchJson } from '../../format/contract.js';
import { madeUpKey, signRaw } from '../../format/test-p256.ts';
import { answersWorld } from './answers-world.ts';
import { AT, FROM, P, UNTIL, idOf, put } from './answer-chains.ts';
import { assertionOver } from './fake-switch.ts';

type World = Awaited<ReturnType<typeof answersWorld>>;

/** The most queries any one request may make here; D1 allows 50 on the Free plan, and the rest is left for later routes. */
const ROUTE_MAX = 40;
/**
 * The count is D1's: each statement run on its own is one query, one db.batch() is one query whatever it holds,
 * and past `D1_FREE_MAX` in one request a query throws, as D1 does
 * (Cloudflare's D1 limits page, https://developers.cloudflare.com/d1/platform/limits/, as answers-queries.test.ts cites it).
 */
const D1_FREE_MAX = 50;

function counted(w: World) {
  let queries = 0;
  const db = w.db as { prepare: World['db']['prepare']; batch: World['db']['batch'] };
  const prepare = db.prepare.bind(db);
  const batch = db.batch.bind(db);
  const tick = (): void => {
    queries++;
    if (queries > D1_FREE_MAX) throw new Error('Too many API requests by single Worker invocation');
  };
  db.prepare = (sql: string) => {
    const p = prepare(sql);
    return {
      bind(...v: unknown[]) {
        const b = p.bind(...v) as ReturnType<ReturnType<World['db']['prepare']>['bind']> & Record<string, unknown>;
        return {
          ...b,
          run: () => (tick(), b.run()),
          all: <T>() => (tick(), b.all<T>()),
          first: <T>() => (tick(), b.first<T>()),
        };
      },
    };
  };
  db.batch = (s: unknown[]) => (tick(), batch(s));
  /** One request: the count is zeroed, one call is made through the world's `call`, and its status, text and queries are given. */
  return async (who: 'owner' | 'mac', method: string, path: string, body?: unknown) => {
    queries = 0;
    const r = await w.call(who, method, path, body);
    const seen = queries;
    return { status: r.status, text: await r.text(), queries: seen };
  };
}

interface Row { id: string; to_mode: string; device_key: string | null; used_at: string | null }
const switchRows = (w: World): Row[] => w.raw.prepare('SELECT id, to_mode, device_key, used_at FROM switches ORDER BY id').all() as unknown as Row[];

describe('queries per request: the switch routes', () => {
  it('switch/begin, both directions, at most 40 queries', async () => {
    const on = await answersWorld('on', { env: { CHECK_OFF: 'on' } });
    const deviceKey = base64urlEncode((await madeUpKey()).raw65);
    const off = await answersWorld('off', { env: { CHECK_OFF: 'on' } });
    const before = switchRows(off).length;

    const reqOn = counted(on);
    const a = await reqOn('owner', 'POST', '/api/answering/switch/begin', { to: 'off', deviceKey });
    expect(a.status).toBe(201);
    const bodyA = JSON.parse(a.text) as { switch: string };
    expect(bodyA.switch).toMatch(ANSWER_ID_RE);
    expect(switchRows(on)).toEqual([{ id: bodyA.switch, to_mode: 'off', device_key: deviceKey, used_at: null }]);
    expect(a.queries).toBeLessThanOrEqual(ROUTE_MAX);

    const reqOff = counted(off);
    const b = await reqOff('owner', 'POST', '/api/answering/switch/begin', { to: 'on' });
    expect(b.status).toBe(201);
    const bodyB = JSON.parse(b.text) as { switch: string };
    expect(bodyB.switch).toMatch(ANSWER_ID_RE);
    const rowsB = switchRows(off);
    expect(rowsB).toHaveLength(before + 1);
    expect(rowsB.find((r) => r.id === bodyB.switch)).toEqual({ id: bodyB.switch, to_mode: 'on', device_key: null, used_at: null });
    expect(b.queries).toBeLessThanOrEqual(ROUTE_MAX);
  });

  it('switch, on to off and off to on, with 50 open sessions to end, at most 40 queries', async () => {
    const OPEN = 50;
    const opened = (w: World): number => (w.raw.prepare('SELECT COUNT(*) AS n FROM sessions WHERE ended_at IS NULL').get() as { n: number }).n;
    const endedAt = (w: World): (string | null)[] => (w.raw.prepare('SELECT ended_at FROM sessions ORDER BY id').all() as { ended_at: string | null }[]).map((r) => r.ended_at);
    const modeOf = async (w: World): Promise<string> => {
      const r = await w.call('owner', 'GET', '/api/state');
      return ((await r.json()) as { answering: { mode: string } }).answering.mode;
    };

    /** Open sessions of the world's mode are put until 50 are open, begun and started both among them. */
    async function fill(w: World, mode: 'on' | 'off'): Promise<void> {
      for (let n = 0; opened(w) < OPEN; n++) {
        const id = idOf(100 + n);
        if (n % 2 === 0) {
          put(w.raw, 'sessions', { id, project: P, mode, from: FROM, until: mode === 'on' ? UNTIL : '-', begunAt: AT });
        } else if (mode === 'on') {
          put(w.raw, 'sessions', (await w.chains.onSession(id)).row);
        } else {
          put(w.raw, 'sessions', (await w.chains.offSession(id, w.sw!, w.device!)).row);
        }
      }
    }

    for (const [from, to] of [['on', 'off'], ['off', 'on']] as const) {
      const w = await answersWorld(from, { env: { CHECK_OFF: 'on' } });
      await fill(w, from);
      expect(opened(w)).toBe(OPEN);
      expect(await modeOf(w)).toBe(from);
      const deviceKey = base64urlEncode((await madeUpKey()).raw65);
      const first = await w.call('owner', 'POST', '/api/answering/switch/begin', to === 'off' ? { to, deviceKey } : { to });
      expect(first.status, `${from} to ${to}: begin`).toBe(201);
      const kept = (await first.json()) as { switch: string; from: string };
      const text = to === 'off' ? switchJson({ switch: kept.switch, project: P, to, deviceKey, from: kept.from }) : switchJson({ switch: kept.switch, project: P, to, from: kept.from });
      const a = await assertionOver(w.chains, text);

      const req = counted(w);
      const r = await req('owner', 'POST', '/api/answering/switch', { switch: kept.switch, ...a });
      expect(r.status, `${from} to ${to}`).toBe(204);
      expect(opened(w), `${from} to ${to}`).toBe(0);
      expect(endedAt(w).every((e) => e !== null), `${from} to ${to}`).toBe(true);
      expect(await modeOf(w), `${from} to ${to}`).toBe(to);
      expect(r.queries, `${from} to ${to}: ${r.queries} queries`).toBeLessThanOrEqual(ROUTE_MAX);
    }
  });

  it('the off begin, at most 40 queries', async () => {
    const w = await answersWorld('off', { env: { CHECK_OFF: 'on' } });
    expect(w.sw).not.toBeNull();
    const req = counted(w);
    const r = await req('owner', 'POST', '/api/answering/begin', {});
    expect(r.status).toBe(201);
    const body = JSON.parse(r.text) as { session: string; mode: string; until: string };
    expect(body.mode).toBe('off');
    expect(body.until).toBe('-');
    expect(r.queries, `${r.queries} queries`).toBeLessThanOrEqual(ROUTE_MAX);
  });

  it('the off start, at most 40 queries', async () => {
    const w = await answersWorld('off', { env: { CHECK_OFF: 'on' } });
    const begun = await w.call('owner', 'POST', '/api/answering/begin', {});
    expect(begun.status).toBe(201);
    const { session, from } = (await begun.json()) as { session: string; from: string };
    const publicKey = base64urlEncode((await madeUpKey()).raw65);
    const cert = certJson({ session, project: P, mode: 'off', publicKey, from, until: '-' });
    const deviceSignature = base64urlEncode(await signRaw(w.device!, new TextEncoder().encode(cert)));
    const deviceKey = base64urlEncode(w.device!.raw65);

    const req = counted(w);
    const r = await req('owner', 'POST', '/api/answering/start', { session, publicKey, deviceKey, deviceSignature });
    expect(r.status, r.text).toBe(204);
    const row = w.raw.prepare('SELECT started_at, switch FROM sessions WHERE id = ?').get(session) as { started_at: string | null; switch: string | null };
    expect(row.started_at).not.toBeNull();
    expect(row.switch).toBe(w.sw!.id);
    expect(r.queries, `${r.queries} queries`).toBeLessThanOrEqual(ROUTE_MAX);
  });
});

describe('queries per request: the state with switchAt', { timeout: 300_000 }, () => {
  const KEPT_ANSWERS = 50;
  /** 50 honest answers, each in a session of its own, of the world's mode. */
  async function keptEach(w: World): Promise<void> {
    for (let i = 0; i < KEPT_ANSWERS; i++) {
      const made = w.session.mode === 'on' ? await w.chains.onSession(idOf(100 + i)) : await w.chains.offSession(idOf(100 + i), w.sw!, w.device!);
      put(w.raw, 'sessions', made.row);
      const at = new Date(Date.parse('2026-12-03T10:00:00.000Z') + (i + 1) * 1000).toISOString();
      put(w.raw, 'answers', await w.chains.answer(idOf(300 + i), made.row, made.sessionKey, {}, { at }));
    }
  }

  it('GET /api/state with switchAt present, at most 40 queries, in each mode', async () => {
    const worlds: ['off' | 'on', World, string][] = [];
    // the off world: the used switch-off its sessions run under
    const off = await answersWorld('off', { env: { CHECK_OFF: 'on' } });
    worlds.push(['off', off, off.sw!.usedAt as string]);
    // the on world: a used, verified switch on, put with the chain maker
    const on = await answersWorld('on', { env: { CHECK_OFF: 'on' } });
    const sw = await on.chains.onSwitch(idOf(6));
    put(on.raw, 'switches', sw);
    worlds.push(['on', on, sw.usedAt as string]);

    const seen: [string, string, string | null][] = [];
    for (const [mode, w, usedAt] of worlds) {
      await keptEach(w);
      const req = counted(w);
      const r = await req('owner', 'GET', '/api/state');
      expect(r.status, `${mode}: ${r.text.slice(0, 200)}`).toBe(200);
      const body = JSON.parse(r.text) as { answering: { mode: string; switchAt: string | null }; yourAnswers: unknown[] };
      expect(body.answering.mode, mode).toBe(mode);
      expect(body.yourAnswers.length, mode).toBeGreaterThan(0);
      expect(r.queries, `${mode}: ${r.queries} queries`).toBeLessThanOrEqual(ROUTE_MAX);
      seen.push([mode, usedAt, body.answering.switchAt]);
    }
    // the field itself, once both counts have been taken
    for (const [mode, usedAt, switchAt] of seen) expect(switchAt, mode).toBe(usedAt);
  });
});
