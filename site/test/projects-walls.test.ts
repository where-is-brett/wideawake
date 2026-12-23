import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { rev } from '../../format/contract.js';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { newReverifyCache, signatureBudget } from '../src/answers-store.ts';
import type { SessionRow } from '../src/answers-store.ts';
import { storeFor } from '../src/bound.ts';
import { withHeaders } from '../src/headers.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { INLINE_ROUTES, slotRoutes } from '../src/routes.ts';
import type { Deps } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import { AT, idOf } from './answer-chains.ts';
import { makeRoom } from './fake-room.ts';
import { NOW, ORIGIN, projectsWorld } from './projects-world.ts';
import type { Who } from './projects-world.ts';

type World = Awaited<ReturnType<typeof projectsWorld>>;

const RELEASE_SQL = readFileSync(join(import.meta.dirname, '..', 'schema-release.sql'), 'utf8');

const CONFIRM = 'v2-confirm';
const TAP = 'v2-tap';
const TAP_TEXT = 'No, email only.';
const PROFILE = exampleDisplayV2.items.find((i) => i.id === TAP)!.fields;

// The ids the world seeds for alpha (beta's are one more); the heavy rows below follow the same plan.
const ALPHA = { message: idOf(10), session: idOf(20), switch: idOf(30), issued: idOf(40), answer: idOf(50), approval: idOf(60), receipt: idOf(80) };
const HEAVY_KEY = { alpha: 'a'.repeat(64), beta: 'b'.repeat(64) };
// The live chat's rows that `seedLive` keeps for alpha (beta's are one more).
const LIVE = { waiting: idOf(90), stopped: idOf(92), answered: idOf(94), reply: idOf(96), card: idOf(98) };
const LIVE_AT = '2026-12-03T10:05:00.000Z';
const badlySigned = { session: ALPHA.session, at: LIVE_AT, signature: 'A'.repeat(86) };
const MADE_UP = (n: number): string => idOf(9000 + n);

interface Case {
  list: 'reader' | 'mac';
  method: string;
  /** A concrete path as the single form spells it; `/api/...` or `/mac/...`. */
  path: string;
  query?: string;
  /** The body, or a maker of it from the world the case runs in. */
  body?: unknown | ((w: World) => unknown);
  /** A route that is not under a project's prefix. */
  unprefixed?: true;
  /** It takes its session from the lock header itself, so it is signed where no lock stands in front too. */
  signed?: true;
}

const alphaDisplay = JSON.stringify({ ...exampleDisplayV2, project: { id: 'alpha', name: 'alpha display' } });
const junkAssertion = { authenticatorData: 'x', clientDataJSON: 'x', signature: 'x' };
// An assertion that passes the handlers' shape checks (it verifies nothing), so a request reaches its lookup.
const shapedAssertion = { authenticatorData: 'A'.repeat(60), clientDataJSON: 'A'.repeat(20), signature: 'A'.repeat(70) };

// One case per route. The display write comes after the heavy cases, as it takes the heavy items away (it lists none),
// and `answering/stop` comes last: it ends alpha's live session, which signs the cases before it.
const CASES: readonly Case[] = [
  { list: 'reader', method: 'GET', path: '/robots.txt', unprefixed: true },
  { list: 'reader', method: 'GET', path: '/api/pulse', query: '?hold=1' },
  { list: 'reader', method: 'GET', path: '/api/lock' },
  { list: 'reader', method: 'GET', path: '/api/state' },
  { list: 'reader', method: 'POST', path: '/api/visit', body: {} },
  { list: 'reader', method: 'PUT', path: `/api/holds/${TAP}` },
  { list: 'reader', method: 'DELETE', path: `/api/holds/${TAP}` },
  { list: 'reader', method: 'POST', path: `/api/chat/${CONFIRM}`, body: { text: 'a note for the lead' } },
  { list: 'mac', method: 'GET', path: '/mac/waiting' },
  { list: 'mac', method: 'GET', path: '/mac/messages' },
  { list: 'mac', method: 'POST', path: '/mac/receipts', body: { ids: [ALPHA.message] } },
  { list: 'mac', method: 'POST', path: '/mac/replies', body: { item: CONFIRM, text: 'a reply from the lead' } },
  { list: 'mac', method: 'POST', path: '/mac/settle', body: { item: TAP } },
  { list: 'reader', method: 'POST', path: '/api/register/challenge', body: {} },
  { list: 'reader', method: 'POST', path: '/api/register', body: { clientDataJSON: 'x', attestationObject: 'x', spki: null } },
  { list: 'mac', method: 'GET', path: '/mac/pending-key' },
  { list: 'reader', method: 'POST', path: '/api/answers/ids', body: { item: TAP } },
  { list: 'reader', method: 'POST', path: '/api/answering/begin', body: {} },
  {
    list: 'reader',
    method: 'POST',
    path: '/api/answering/start',
    body: (w: World) => {
      const s = w.raw.prepare('SELECT * FROM sessions WHERE id = ?').get(ALPHA.session) as Record<string, string>;
      return { session: ALPHA.session, publicKey: s.public_key, authenticatorData: s.authenticator_data, clientDataJSON: s.client_data_json, signature: s.signature };
    },
  },
  {
    list: 'reader',
    method: 'POST',
    path: '/api/answers',
    body: { answer: { id: ALPHA.issued, item: CONFIRM, kind: 'confirmed', choice: 'proposed', text: 'Green', rev: 'ab'.repeat(32), session: ALPHA.session, signature: 'A'.repeat(86) } },
  },
  { list: 'reader', method: 'POST', path: '/api/answers/held', body: { ids: [ALPHA.answer] } },
  { list: 'reader', method: 'POST', path: '/api/answers/withdraw', body: { id: ALPHA.issued } },
  { list: 'reader', method: 'POST', path: '/api/answers/now', body: { id: ALPHA.answer } },
  { list: 'mac', method: 'GET', path: '/mac/answers' },
  { list: 'mac', method: 'POST', path: '/mac/answer-receipts', body: { receipts: [{ id: ALPHA.answer, state: 'picked-up', commit: null, reason: null }] } },
  { list: 'reader', method: 'POST', path: '/api/answering/switch/begin', body: { to: 'on' } },
  { list: 'reader', method: 'POST', path: '/api/answering/switch', body: { switch: ALPHA.switch, ...shapedAssertion } },
  { list: 'reader', method: 'POST', path: '/api/answering/wait/begin', body: { seconds: 30, from: 60 } },
  { list: 'reader', method: 'POST', path: '/api/answering/wait', body: { wait: ALPHA.switch, ...shapedAssertion } },
  { list: 'reader', method: 'POST', path: '/api/heavy/ids', body: { key: HEAVY_KEY.alpha } },
  {
    list: 'reader',
    method: 'POST',
    path: '/api/heavy/approve',
    body: { id: ALPHA.approval, key: HEAVY_KEY.alpha, text: ['a line for alpha'], textHash: '0'.repeat(64), ...shapedAssertion },
  },
  { list: 'reader', method: 'POST', path: '/api/heavy/withdraw', body: { id: ALPHA.approval } },
  { list: 'mac', method: 'GET', path: '/mac/heavy' },
  { list: 'mac', method: 'POST', path: '/mac/heavy-receipts', body: { ids: [ALPHA.receipt] } },
  { list: 'reader', method: 'POST', path: `/api/live/chats/${TAP}`, body: { id: idOf(111), text: 'a line for the lead', model: null, effort: null, ...badlySigned } },
  { list: 'reader', method: 'POST', path: `/api/live/chats/${TAP}/again`, body: { id: idOf(112), messages: [LIVE.stopped], ...badlySigned } },
  { list: 'reader', method: 'GET', path: `/api/live/chats/${TAP}` },
  { list: 'reader', method: 'POST', path: `/api/live/cards/${LIVE.card}`, body: badlySigned },
  { list: 'mac', method: 'GET', path: '/mac/live/waiting' },
  { list: 'mac', method: 'POST', path: '/mac/live/read', body: { messages: [LIVE.waiting] } },
  { list: 'mac', method: 'POST', path: '/mac/live/replies', body: { id: idOf(110), chat: TAP, text: 'a reply from the lead', answers: [LIVE.waiting], card: null } },
  { list: 'mac', method: 'POST', path: '/mac/live/stopped', body: { messages: [{ id: LIVE.waiting, again: null }], reason: 'stop' } },
  { list: 'mac', method: 'POST', path: '/mac/live/cards', body: { card: LIVE.card, state: 'had', item: null, line: null } },
  { list: 'reader', method: 'POST', path: '/api/live/ticket', body: {}, signed: true },
  { list: 'reader', method: 'GET', path: '/api/live' },
  { list: 'mac', method: 'GET', path: '/mac/live' },
  { list: 'mac', method: 'PUT', path: '/mac/display', body: alphaDisplay },
  { list: 'reader', method: 'POST', path: '/api/answering/stop', body: { session: ALPHA.session } },
];

/**
 * The status each case gets under alpha today, in the answering run and in the registration run, so a case that
 * stops reaching its handler (a body refused on its form, a route switched off) fails the sweep. In the gated
 * registration run the lock cannot be met, and every `/api` case but the lock's and registration's own open ones is 401.
 */
const REACH: Record<string, readonly [number, number]> = {
  'GET /api/pulse': [200, 200],
  'GET /api/lock': [200, 200],
  'GET /api/state': [200, 200],
  'POST /api/visit': [204, 204],
  'PUT /api/holds/v2-tap': [204, 204],
  'DELETE /api/holds/v2-tap': [204, 204],
  'POST /api/chat/v2-confirm': [201, 201],
  'GET /mac/waiting': [200, 200],
  'GET /mac/messages': [200, 200],
  'POST /mac/receipts': [200, 200],
  'PUT /mac/display': [204, 204],
  'POST /mac/replies': [201, 201],
  'POST /mac/settle': [204, 204],
  'POST /api/register/challenge': [404, 201],
  'POST /api/register': [404, 422],
  'GET /mac/pending-key': [404, 404],
  'POST /api/answers/ids': [201, 404],
  'POST /api/answering/begin': [201, 404],
  'POST /api/answering/start': [409, 404],
  'POST /api/answers': [422, 404],
  'POST /api/answers/held': [200, 404],
  'POST /api/answers/withdraw': [200, 404],
  'POST /api/answers/now': [200, 404],
  'GET /mac/answers': [200, 404],
  'POST /mac/answer-receipts': [200, 404],
  'POST /api/answering/switch/begin': [201, 404],
  'POST /api/answering/switch': [409, 404],
  'POST /api/answering/wait/begin': [200, 404],
  'POST /api/answering/wait': [409, 404],
  'POST /api/heavy/ids': [201, 404],
  'POST /api/heavy/approve': [422, 404],
  'POST /api/heavy/withdraw': [409, 404],
  'GET /mac/heavy': [200, 404],
  'POST /mac/heavy-receipts': [204, 404],
  'POST /api/answering/stop': [204, 404],
  'POST /api/live/chats/v2-tap': [422, 404],
  'POST /api/live/chats/v2-tap/again': [422, 404],
  'GET /api/live/chats/v2-tap': [200, 404],
  [`POST /api/live/cards/${LIVE.card}`]: [422, 404],
  'GET /mac/live/waiting': [200, 404],
  'POST /mac/live/read': [200, 404],
  'POST /mac/live/replies': [201, 404],
  'POST /mac/live/stopped': [200, 404],
  'POST /mac/live/cards': [204, 404],
  // The cases send no `Upgrade`, so a line's route is reached and opens none.
  'POST /api/live/ticket': [201, 404],
  'GET /api/live': [426, 404],
  'GET /mac/live': [426, 404],
};
const reachOf = (c: Case, run: number, unlocked: boolean): number | undefined => {
  // The routes the lock's gate lets through unsigned.
  const open = ['/api/lock', '/api/register/challenge', '/api/register', '/api/answering/begin', '/api/answering/start', '/api/answers', '/api/answering/switch/begin', '/api/answering/switch'];
  if (run === 1 && !unlocked && c.list === 'reader' && !open.includes(c.path)) return 401;
  return REACH[`${c.method} ${c.path}`]?.[run];
};
const bodyOf = (c: Case, w: World): unknown => (typeof c.body === 'function' ? (c.body as (w: World) => unknown)(w) : c.body);

/** A room for each project, made when it is first asked for. */
function roomsByProject() {
  const made = new Map<string, ReturnType<typeof makeRoom>>();
  return (project: string): ReturnType<typeof makeRoom> => {
    let room = made.get(project);
    if (room === undefined) made.set(project, (room = makeRoom(() => Date.parse(NOW))));
    return room;
  };
}

/** A world whose held reads sleep by moving its own clock on, so no run waits in real time. */
async function liveWorld(opts: Parameters<typeof projectsWorld>[0] = {}): Promise<World> {
  let w!: World;
  const room = roomsByProject();
  w = await projectsWorld({ live: true, rooms: (project) => room(project).port, ...opts, sleep: async (ms) => w.advance(ms) });
  w.raw.exec(RELEASE_SQL);
  return w;
}

/** `/api/state` of a project: the prefix goes in after the first segment. */
const under = (project: string, c: Case): string => `${c.path.slice(0, 4)}/p/${project}${c.path.slice(4)}${c.query ?? ''}`;
const prefixed = CASES.filter((c) => c.unprefixed !== true);
const callerOf = (c: Case, project: 'alpha' | 'beta'): Who => (c.list === 'mac' ? (`${project}Mac` as const) : 'owner');

/** The heavy rows and counters, kept for both projects beside the world's own rows. */
function seedHeavy(w: World): void {
  const items = w.raw.prepare('INSERT INTO heavy_items (key, project, action, params, title, text, group_key, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  // An approved one (`approval`), and one handed over and not yet receipted (`receipt`, the id the Mac's receipt names).
  const approvals = w.raw.prepare('INSERT INTO heavy_approvals (id, project, key, text_hash, from_at, issued_at, approved_at, handed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const receipts = w.raw.prepare('INSERT INTO heavy_receipts (id, project, at) VALUES (?, ?, ?)');
  const pulse = w.raw.prepare('INSERT INTO pulse (project, mac_seq, page_seq) VALUES (?, ?, ?)');
  for (const [i, p] of (['alpha', 'beta'] as const).entries()) {
    items.run(HEAVY_KEY[p], p, 'approve-card', '{"round":"r-1"}', `a decision for ${p}`, `["a line for ${p}"]`, 'round-1', AT);
    approvals.run(idOf(60 + i), p, HEAVY_KEY[p], 'a-hash', AT, AT, AT, null);
    approvals.run(idOf(80 + i), p, HEAVY_KEY[p], 'a-hash', AT, AT, AT, AT);
    receipts.run(idOf(70 + i), p, AT);
    pulse.run(p, 3 + 2 * i, 4 + 2 * i);
  }
}

/** The live chat's rows of both projects: a waiting message, a stopped one, an answered one with its reply, a sent card. */
function seedLive(w: World): void {
  const message = w.raw.prepare(
    'INSERT INTO live_message (project, id, chat, kind, author, text, names, at, received_at, session, signature, state, reason, reply) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const card = w.raw.prepare(
    'INSERT INTO live_card (project, id, chat, reply, words, settles, why, state, session, signature, at, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const [i, p] of (['alpha', 'beta'] as const).entries()) {
    const session = idOf(20 + i);
    const say = (id: string, text: string, state: string, reason: string | null, reply: string | null) =>
      message.run(p, id, TAP, 'say', 'owner', text, null, LIVE_AT, LIVE_AT, session, `a signature of ${p}`, state, reason, reply);
    say(idOf(90 + i), `a waiting message of ${p}`, 'waiting', null, null);
    say(idOf(92 + i), `a stopped message of ${p}`, 'stopped', 'stop', null);
    say(idOf(94 + i), `an answered message of ${p}`, 'answered', null, idOf(96 + i));
    message.run(p, idOf(96 + i), TAP, 'reply', 'stand-in', `an old reply for ${p}`, JSON.stringify([idOf(94 + i)]), LIVE_AT, LIVE_AT, null, null, 'kept', null, null);
    card.run(p, idOf(98 + i), TAP, idOf(96 + i), `the words for ${p}`, '[]', `a reason for ${p}`, 'sent', session, `a card signature of ${p}`, LIVE_AT, LIVE_AT);
  }
}

const EXTRA = ['heavy_items', 'heavy_approvals', 'heavy_receipts', 'paused', 'pulse', 'live_message', 'live_card', 'releases'] as const;
/** Every row of a project in every table, the world's own and the heavy and counter ones. */
function snapshot(w: World, project: string, counters = true): Record<string, unknown[]> {
  const tables = EXTRA.filter((t) => counters || t !== 'pulse');
  return { ...w.rows(project), ...Object.fromEntries(tables.map((t) => [t, w.raw.prepare(`SELECT * FROM ${t} WHERE project = ? ORDER BY rowid`).all(project)])) };
}

function stringsOf(v: unknown, out = new Set<string>()): Set<string> {
  if (typeof v === 'string') out.add(v);
  else if (Array.isArray(v)) for (const x of v) stringsOf(x, out);
  else if (typeof v === 'object' && v !== null) for (const x of Object.values(v)) stringsOf(x, out);
  return out;
}

/**
 * The text of beta's rows that tells beta from alpha: its string values that alpha's rows do not hold (the item ids,
 * times and states the two share could not tell), and not its own id, which a display's group may carry by chance.
 */
function betaOnly(w: World): string[] {
  const alpha = stringsOf(snapshot(w, 'alpha'));
  const keep = [...stringsOf(snapshot(w, 'beta'))].filter((s) => s.length >= 4 && s !== 'beta' && !alpha.has(s));
  return [...keep, 'beta display'];
}

const ALL_ON = { ANSWERS: 'on', CHECK_OFF: 'on', HEAVY: 'on', CHAT: 'on', MAC_ROUTES: 'on', LIVE: 'on', SEND_NOW: 'on' };
const RUNS = [
  { name: 'answering, check-off and heavy on', env: ALL_ON },
  // Registration excludes answering, so it is the other run.
  { name: 'registration on', env: { ...ALL_ON, REGISTRATION: 'on', ANSWERS: undefined, CHECK_OFF: undefined, HEAVY: undefined } },
];

describe('the case list', () => {
  it('names every route', () => {
    const routes = [
      ...INLINE_ROUTES.map((r) => ({ list: r.list, method: r.method, path: r.path, name: r.name })),
      ...slotRoutes().flatMap((s) => (['reader', 'mac'] as const).flatMap((list) => s[list].map((r) => ({ list, method: r.method as string, path: r.path, name: String(r.path) })))),
    ];
    expect(routes.length).toBeGreaterThan(20);
    for (const r of routes) {
      expect(
        CASES.some((c) => c.list === r.list && c.method === r.method && r.path.test(c.path)),
        `${r.list} ${r.method} ${r.name}`,
      ).toBe(true);
    }
    // And the other way: a case no route takes is a stale one.
    for (const c of CASES) {
      expect(routes.some((r) => c.list === r.list && c.method === r.method && r.path.test(c.path)), `${c.method} ${c.path}`).toBe(true);
    }
  });
});

describe('walls between projects', () => {
  it('has a reach for every case', () => {
    expect(Object.keys(REACH).sort()).toEqual(prefixed.map((c) => `${c.method} ${c.path}`).sort());
  });

  for (const [n, run] of RUNS.entries()) {
    for (const unlocked of [false, true]) {
      it(`no route under alpha touches beta (${run.name}, ${unlocked ? 'unlocked for tests' : 'gated'})`, async () => {
        const w = await liveWorld({ pulse: true, heavy: true, unlocked, env: run.env });
        seedHeavy(w);
        seedLive(w);
        const before = snapshot(w, 'beta');
        const leaks = betaOnly(w);
        expect(leaks.length).toBeGreaterThan(10);
        for (const c of prefixed) {
          const lock = c.list === 'reader' && (!unlocked || c.signed === true) ? ('alpha' as const) : undefined;
          const res = await w.call(callerOf(c, 'alpha'), c.method, under('alpha', c), bodyOf(c, w), lock);
          const text = await res.text();
          // The case reached the handler it is for, so a clean beta says something about that handler.
          expect(res.status, `${c.method} ${c.path} (${text.slice(0, 60)})`).toBe(reachOf(c, n, unlocked));
          for (const s of leaks) expect(text.includes(s), `${c.method} ${c.path} leaked ${s.slice(0, 12)}`).toBe(false);
        }
        expect(snapshot(w, 'beta')).toEqual(before);
      });
    }
  }

  // The page's held pulse and the Mac's held waiting: each is parked on alpha's counter while a write is made under beta.
  const HELD = [
    { name: '/api/p/alpha/pulse', column: 'page_seq' },
    { name: '/mac/p/alpha/waiting', column: 'mac_seq' },
  ] as const;
  for (const held of HELD) {
    it(`held routes keep to their project (${held.name})`, async () => {
      const slept: number[] = [];
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let w: World;
      w = await projectsWorld({
        pulse: true,
        heavy: true,
        live: true,
        sleep: async (ms) => {
          slept.push(ms);
          await gate;
          w.advance(ms);
        },
      });
      w.raw.exec(RELEASE_SQL);
      seedHeavy(w);
      const seq = (project: string): number => (w.raw.prepare(`SELECT ${held.column} AS n FROM pulse WHERE project = ?`).get(project) as { n: number }).n;
      const alphaSeq = seq('alpha');
      const betaSeq = seq('beta');
      const ask = (since: number | null): Promise<Response> =>
        held.column === 'page_seq'
          ? w.call('owner', 'GET', `/api/p/alpha/pulse?hold=5${since === null ? '' : `&since=${since}`}`, undefined, 'alpha')
          : w.callWith('alphaMac', 'GET', '/mac/p/alpha/waiting', undefined, { 'Wideawake-Courier': '2', 'Wideawake-Hold': '5', ...(since === null ? {} : { 'Wideawake-Since': String(since) }) });

      const asked = (await (await ask(null)).json()) as { seq: number };
      expect(asked.seq).toBe(alphaSeq);

      const parked = ask(alphaSeq);
      const alphaBefore = snapshot(w, 'alpha');
      for (let i = 0; i < 5000 && slept.length === 0; i++) await new Promise((resolve) => setImmediate(resolve));
      expect(slept.length, 'the hold is parked').toBeGreaterThan(0);

      // A write under beta bumps beta, and only beta.
      const wrote = await w.call('owner', 'POST', '/api/p/beta/chat/v2-tap', { text: 'a note for the lead' }, 'beta');
      expect(wrote.status).toBe(201);
      expect(seq('beta')).toBe(betaSeq + 1);
      release();

      const res = await parked;
      expect(res.status).toBe(200);
      // Alpha's hold ended at its deadline, five seconds on, with its own counter as it was.
      expect(((await res.json()) as { seq: number }).seq).toBe(alphaSeq);
      expect(seq('alpha')).toBe(alphaSeq);
      expect(slept.reduce((a, b) => a + b, 0)).toBe(5000);
      expect(snapshot(w, 'alpha')).toEqual(alphaBefore);
    });
  }

  it('every refusal looks alike', async () => {
    const w = await liveWorld({ pulse: true, heavy: true, env: ALL_ON });
    seedHeavy(w);
    const shape = async (r: Response) => ({
      status: r.status,
      body: await r.text(),
      headers: [...r.headers.entries()].map(([k, v]) => `${k}: ${v}`).sort(),
    });
    const want = await shape(withHeaders(new Response('Forbidden', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })));
    expect(want.headers.length).toBeGreaterThan(5);

    const before = w.calls();
    for (const c of prefixed) {
      const asked: [string, Who][] = [
        [under('beta', c), 'sam'],
        [under('beta', c), 'alphaMac'],
        [under('beta', c), 'none'],
        [under('gamma', c), c.list === 'mac' ? 'alphaMac' : 'owner'],
        [under('gamma', c), 'none'],
      ];
      for (const [path, who] of asked) {
        const res = await w.call(who, c.method, path, bodyOf(c, w));
        expect(await shape(res), `${who} ${c.method} ${path}`).toEqual(want);
      }
    }
    expect(w.calls()).toBe(before);
  });

  it("a ticket and a Mac's line of alpha never reach beta's room", async () => {
    const room = roomsByProject();
    const w = await liveWorld({ env: ALL_ON, rooms: (project) => room(project).port });
    const asked = await w.call('owner', 'POST', '/api/p/alpha/live/ticket', {}, 'alpha');
    expect(asked.status).toBe(201);
    const { ticket } = (await asked.json()) as { ticket: string };
    const phone = (project: string): Promise<Response> =>
      w.callWith('owner', 'GET', `/api/p/${project}/live`, undefined, { Upgrade: 'websocket', Origin: ORIGIN, 'Sec-WebSocket-Protocol': `live-chat.v1, t.${ticket}` });
    const macLine = (who: Who): Promise<Response> => w.callWith(who, 'GET', '/mac/p/alpha/live', undefined, { Upgrade: 'websocket' });

    expect((await macLine('betaMac')).status).toBe(403);
    expect((await macLine('alphaMac')).status).toBe(101);
    expect(room('beta').calls).toEqual([]);
    // Shown to beta, alpha's ticket is one its room never held.
    expect((await phone('beta')).status).toBe(403);
    expect((await phone('alpha')).status).toBe(101);

    expect([room('alpha').fake.phones.length, room('alpha').fake.macs.length]).toEqual([1, 1]);
    expect([room('beta').fake.phones.length, room('beta').fake.macs.length, room('beta').fake.shelf.kept.size]).toEqual([0, 0, 0]);
  });

  it('ids of alpha are misses under beta', async () => {
    const w = await liveWorld({ pulse: true, heavy: true, env: ALL_ON });
    seedHeavy(w);
    // A pending wait of alpha's, made through its own route.
    const begun = await w.call('owner', 'POST', '/api/p/alpha/answering/wait/begin', { seconds: 30, from: 60 }, 'alpha');
    expect(begun.status).toBe(200);
    const waitId = ((await begun.json()) as { wait: string }).wait;
    const sessionRow = w.raw.prepare('SELECT * FROM sessions WHERE id = ?').get(ALPHA.session) as Record<string, string>;
    // An assertion of the right shape, so a request reaches the lookup of its id rather than failing on its form.
    const switchRow = w.raw.prepare('SELECT * FROM switches WHERE id = ?').get(ALPHA.switch) as Record<string, string>;
    const shaped = { authenticatorData: switchRow.authenticator_data, clientDataJSON: switchRow.client_data_json, signature: switchRow.signature };

    interface Call { who: Who; method: string; path: string; body: unknown; lock?: 'beta'; status?: number }
    const kinds: { kind: string; id: string; calls: (id: string) => Call[] }[] = [
      { kind: 'message', id: ALPHA.message, calls: (id) => [{ who: 'betaMac', method: 'POST', path: '/mac/p/beta/receipts', body: { ids: [id] }, status: 200 }] },
      {
        kind: 'issued answer',
        id: ALPHA.issued,
        calls: (id) => [
          { who: 'owner', method: 'POST', path: '/api/p/beta/answers/withdraw', body: { id }, lock: 'beta' },
          {
            who: 'owner',
            method: 'POST',
            path: '/api/p/beta/answers',
            body: { answer: { id, item: CONFIRM, kind: 'confirmed', choice: 'proposed', text: 'Green', rev: 'ab'.repeat(32), session: ALPHA.session, signature: 'A'.repeat(86) } },
            lock: 'beta',
            status: 422,
          },
        ],
      },
      {
        kind: 'kept answer',
        id: ALPHA.answer,
        calls: (id) => [
          { who: 'owner', method: 'POST', path: '/api/p/beta/answers/held', body: { ids: [id] }, lock: 'beta', status: 200 },
          { who: 'owner', method: 'POST', path: '/api/p/beta/answers/withdraw', body: { id }, lock: 'beta' },
        ],
      },
      {
        kind: 'session',
        id: ALPHA.session,
        calls: (id) => [
          { who: 'owner', method: 'POST', path: '/api/p/beta/answering/stop', body: { session: id }, lock: 'beta', status: 204 },
          {
            who: 'owner',
            method: 'POST',
            path: '/api/p/beta/answering/start',
            body: {
              session: id,
              publicKey: sessionRow.public_key,
              authenticatorData: sessionRow.authenticator_data,
              clientDataJSON: sessionRow.client_data_json,
              signature: sessionRow.signature,
            },
            lock: 'beta',
            status: 409,
          },
        ],
      },
      {
        kind: 'switch',
        id: ALPHA.switch,
        calls: (id) => [{ who: 'owner', method: 'POST', path: '/api/p/beta/answering/switch', body: { switch: id, ...shaped }, lock: 'beta', status: 409 }],
      },
      {
        kind: 'wait',
        id: waitId,
        calls: (id) => [{ who: 'owner', method: 'POST', path: '/api/p/beta/answering/wait', body: { wait: id, ...shaped }, lock: 'beta', status: 409 }],
      },
      {
        kind: 'heavy approval',
        id: ALPHA.approval,
        calls: (id) => [{ who: 'owner', method: 'POST', path: '/api/p/beta/heavy/withdraw', body: { id }, lock: 'beta', status: 404 }],
      },
      {
        kind: 'receipt',
        id: ALPHA.receipt,
        calls: (id) => [{ who: 'betaMac', method: 'POST', path: '/mac/p/beta/heavy-receipts', body: { ids: [id] }, status: 204 }],
      },
      {
        // A receipt of another state than the one alpha's answer holds, so a write would show.
        kind: 'answer receipt',
        id: ALPHA.answer,
        calls: (id) => [
          {
            who: 'betaMac',
            method: 'POST',
            path: '/mac/p/beta/answer-receipts',
            body: { receipts: [{ id, state: 'landed', commit: '0123456789abcdef0123456789abcdef01234567', reason: null }] },
            status: 200,
          },
        ],
      },
    ];

    const reply = async (c: Call) => {
      const res = await w.call(c.who, c.method, c.path, c.body, c.lock);
      return { status: res.status, type: res.headers.get('Content-Type'), text: await res.text() };
    };
    // A reply under beta may bump beta's own counters (a withdrawal answers `withdrawn` for any id); it bumps them alike.
    const counters = (): { mac: number; page: number } => w.raw.prepare("SELECT mac_seq AS mac, page_seq AS page FROM pulse WHERE project = 'beta'").get() as { mac: number; page: number };
    const moved = (a: { mac: number; page: number }, b: { mac: number; page: number }) => ({ mac: b.mac - a.mac, page: b.page - a.page });
    for (const [n, k] of kinds.entries()) {
      const start = counters();
      const madeUp: unknown[] = [];
      for (const c of k.calls(MADE_UP(n))) madeUp.push(await reply(c));
      const mid = counters();
      const before = { alpha: snapshot(w, 'alpha'), beta: snapshot(w, 'beta', false) };
      const alphas: unknown[] = [];
      for (const c of k.calls(k.id)) {
        const r = await reply(c);
        if (c.status !== undefined) expect(r.status, `${k.kind}: ${c.path}`).toBe(c.status);
        alphas.push(r);
      }
      // The same reply as for an id nobody made, the same bumps of beta's counters, and neither project's rows moved.
      expect(alphas, k.kind).toEqual(madeUp);
      expect(moved(mid, counters()), k.kind).toEqual(moved(start, mid));
      expect({ alpha: snapshot(w, 'alpha'), beta: snapshot(w, 'beta', false) }, k.kind).toEqual(before);
    }
  });

  it('the bound store of beta refuses the ids of alpha before it reads them', async () => {
    const w = await projectsWorld({ heavy: true, live: true });
    w.raw.exec(RELEASE_SQL);
    seedHeavy(w);
    const deps = {
      store: d1Store(w.db),
      keys: { keys: async () => null },
      now: () => Date.parse(NOW),
      newId: () => idOf(1),
      assets: { fetch: async () => new Response('') },
      db: w.db,
      answering: { db: w.db, cache: newReverifyCache(), sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw, newId: () => idOf(1) },
    } as unknown as Deps;
    const answering = storeFor('beta', deps).answering(null, signatureBudget());
    expect(answering).not.toBeNull();
    const store = answering!.store;
    const before = { alpha: snapshot(w, 'alpha'), beta: snapshot(w, 'beta') };

    // These four are keyed by id alone below the store; the bound store asks whose the id is first.
    expect(await store.useSwitch(ALPHA.switch, junkAssertion, AT)).toBe('guard');
    expect(await store.useWait(ALPHA.switch, junkAssertion, AT)).toBe('guard');
    expect(await store.startSession(ALPHA.session, {} as never, AT)).toBe('guard');
    const kept = await w.chains.beta.answer(ALPHA.answer, { id: w.live.beta.id, mode: 'on' } as SessionRow, w.live.beta.key, { project: 'beta', item: CONFIRM });
    expect(await store.keep(kept)).toBe('guard');

    expect({ alpha: snapshot(w, 'alpha'), beta: snapshot(w, 'beta') }).toEqual(before);
  });

  it('an answer signed for alpha is refused under beta', async () => {
    const w = await liveWorld({ pulse: true, heavy: true, env: ALL_ON });
    // An id issued under beta, and an answer for it signed under alpha's session and key.
    const issued = await w.call('owner', 'POST', '/api/p/beta/answers/ids', { item: TAP }, 'beta');
    expect(issued.status).toBe(201);
    const id = ((await issued.json()) as { answer: string }).answer;
    const answer = await w.chains.alpha.answer(id, { id: w.live.alpha.id, mode: 'on' } as SessionRow, w.live.alpha.key, {
      project: 'alpha',
      item: TAP,
      kind: 'tap',
      choice: 'proposed',
      text: TAP_TEXT,
      rev: await rev('beta', TAP, PROFILE, webcryptoSha256),
    });
    const before = w.rows('beta').answers;
    const res = await w.call(
      'owner',
      'POST',
      '/api/p/beta/answers',
      { answer: { id: answer.id, item: answer.item, kind: answer.kind, choice: answer.choice, text: answer.text, rev: answer.rev, session: answer.session, signature: answer.signature } },
      'beta',
    );
    // Alpha's session is not beta's: the session check refuses it, after the id, the item and the rev have passed.
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'ended' });
    expect(w.rows('beta').answers).toEqual(before);
  });
});
