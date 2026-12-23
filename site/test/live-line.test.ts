// The three routes that open the live lines: a phone's ticket, the phone's line and the Mac's line.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCK_HEADER } from '../../format/contract.js';
import { accessExp } from '../src/access.ts';
import { storeFor, unboundStores } from '../src/bound.ts';
import { withHeaders } from '../src/headers.ts';
import worker from '../src/index.ts';
import { webcryptoSha256 } from '../src/passkey.ts';
import { roomOf } from '../src/room-port.ts';
import type { RoomPort } from '../src/room-port.ts';
import type { Deps } from '../src/routes.ts';
import { HOST, P, idOf, makeChains, put } from './answer-chains.ts';
import { makeRoom, switched } from './fake-room.ts';
import { liveD1 } from './live-d1.ts';
import { NOW, ORIGIN, got, liveWorld } from './live-world.ts';
import type { CallOptions, Who, WorldOptions } from './live-world.ts';
import { lockHeader } from './lock-sign.ts';
import { AUD_SITE, TEAM, makeTeam } from './tokens.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const OTHER = 'other';
const HOUR = 60 * 60_000;
const START = Date.parse(NOW);
const TICKET_RE = /^[A-Za-z0-9_-]{43}$/;
const NO_ROOM = { error: 'no-room' };
const locked = (reason: 'none' | 'ended' | 'expired') => ({ refused: 'locked', reason });
/** Well formed, and given to nobody. */
const UNKNOWN = 'u'.repeat(43);

const hashOf = async (ticket: string): Promise<string> => Buffer.from(await webcryptoSha256(new TextEncoder().encode(ticket))).toString('base64url');

/** A world whose projects each have a room of their own, over the real rules and the world's clock. */
async function world(opts: WorldOptions = {}) {
  const rooms = new Map<string, ReturnType<typeof makeRoom>>();
  let now = (): number => START;
  const room = (project: string = P): ReturnType<typeof makeRoom> => {
    let r = rooms.get(project);
    if (r === undefined) rooms.set(project, (r = makeRoom(() => now())));
    return r;
  };
  const w = await liveWorld({ rooms: (project) => room(project).port, ...opts });
  now = () => Date.parse(w.now());

  /** What any room was asked. */
  const asked = (): string[] => [...rooms.values()].flatMap((r) => r.calls.map((c) => c.name));
  const askTicket = (who: Who = 'owner', o: CallOptions = {}): Promise<Response> => w.call(who, 'POST', `${w.api}/live/ticket`, {}, o);
  const ticket = async (o: CallOptions = {}): Promise<string> => {
    const res = await askTicket('owner', o);
    expect(res.status).toBe(201);
    return ((await res.json()) as { ticket: string }).ticket;
  };
  /** A browser's request for the phone's line: it can send no header of the lock's. */
  const phone = (t: string, o: CallOptions & { who?: Who; path?: string } = {}): Promise<Response> =>
    w.call(o.who ?? 'owner', 'GET', o.path ?? `${w.api}/live`, undefined, {
      unsigned: true,
      ...o,
      headers: { Upgrade: 'websocket', Origin: ORIGIN, 'Sec-WebSocket-Protocol': `live-chat.v1, t.${t}`, ...o.headers },
    });
  const macLine = (o: CallOptions = {}): Promise<Response> => w.mac('GET', '/live', undefined, { ...o, headers: { Upgrade: 'websocket', ...o.headers } });

  return { w, room, asked, askTicket, ticket, phone, macLine };
}

/** The end of the world's own session, as its certificate says it. */
const sessionEnd = (w: Awaited<ReturnType<typeof liveWorld>>): number =>
  Date.parse((w.raw.prepare('SELECT until_at FROM sessions WHERE id = ?').get(w.session.id) as { until_at: string }).until_at);

describe('POST /api/live/ticket', () => {
  it('gives the owner a ticket of 32 bytes, and the room only its hash and whom it is for', async () => {
    const t = await world();
    const res = await t.askTicket();
    expect(res.status).toBe(201);
    const body = (await res.json()) as { ticket: string };
    expect(Object.keys(body)).toEqual(['ticket']);
    expect(body.ticket).toMatch(TICKET_RE);
    expect(Buffer.from(body.ticket, 'base64url')).toHaveLength(32);
    expect(t.room().calls).toEqual([{ name: 'ticket', args: [await hashOf(body.ticket), { reader: 'owner', until: sessionEnd(t.w) }] }]);
    expect(JSON.stringify([...t.room().fake.shelf.kept])).not.toContain(body.ticket);
  });

  it('no two tickets are the same', async () => {
    const t = await world();
    expect(await t.ticket()).not.toBe(await t.ticket());
  });

  it('gives nothing without the lock: no header, a header of an ended session, another reader, another origin', async () => {
    const t = await world();
    expect(await got(await t.askTicket('owner', { unsigned: true }))).toEqual([401, locked('none')]);
    expect((await t.askTicket('sam')).status).toBe(403);
    expect((await t.askTicket('owner', { headers: { Origin: 'https://elsewhere.example.test' } })).status).toBe(403);
    t.w.end(t.w.session.id);
    expect(await got(await t.askTicket())).toEqual([401, locked('ended')]);
    expect(t.asked()).toEqual([]);
  });

  it('takes its session from the header alone: where no lock stands in front, a request without one is 401', async () => {
    const t = await world({ unlocked: true });
    expect(await got(await t.askTicket('owner', { unsigned: true }))).toEqual([401, locked('none')]);
    expect(await got(await t.askTicket('owner', { unsigned: true, headers: { [LOCK_HEADER]: 'nothing' } }))).toEqual([401, locked('none')]);
    expect(t.asked()).toEqual([]);
  });

  it('where no lock stands in front, an ended session still gets none', async () => {
    const t = await world({ unlocked: true });
    t.w.end(t.w.session.id);
    expect(await got(await t.askTicket())).toEqual([401, locked('ended')]);
    expect(t.asked()).toEqual([]);
  });

  it('with LIVE off there is no ticket, and no room is asked', async () => {
    const t = await world({ env: { LIVE: undefined } });
    expect((await t.askTicket()).status).toBe(404);
    expect(t.asked()).toEqual([]);
  });

  it('a line never outlasts the sign-in at the gate: a token that ends before the session gives its own end', async () => {
    const t = await world();
    const exp = START / 1000 + 60;
    const token = await t.w.token('owner', exp);
    await t.ticket({ headers: { 'Cf-Access-Jwt-Assertion': token } });
    expect(t.room().calls[0]!.args[1]).toEqual({ reader: 'owner', until: exp * 1000 });
  });

  it("a session with no end gives the token's", async () => {
    const t = await world({ mode: 'off' });
    const exp = START / 1000 + 7200;
    const token = await t.w.token('owner', exp);
    await t.ticket({ headers: { 'Cf-Access-Jwt-Assertion': token } });
    expect(t.room().calls[0]!.args[1]).toEqual({ reader: 'owner', until: exp * 1000 });
  });

  it('a session stopped while its ticket is being kept gets none', async () => {
    let stop = (): void => {};
    let kept = 0;
    const room = makeRoom(() => START);
    const t = await world({
      rooms: () => ({
        ...room.port,
        ticket: async (hash, one) => {
          await room.port.ticket(hash, one);
          kept += 1;
          stop();
        },
      }),
    });
    stop = () => t.w.end(t.w.session.id);
    const res = await t.askTicket();
    expect(await got(res)).toEqual([401, locked('ended')]);
    expect(kept).toBe(1);
  });
});

describe('GET /api/live', () => {
  it("opens the phone's line with a ticket and no lock header, and hands on the room's own answer", async () => {
    const t = await world();
    const ticket = await t.ticket();
    const res = await t.phone(ticket);
    expect(res.status).toBe(101);
    expect(t.room().fake.phones.map((p) => p.note())).toEqual([{ reader: 'owner', until: sessionEnd(t.w), typed: [] }]);
    expect(t.room().calls.at(-1)!.args.slice(1)).toEqual([await hashOf(ticket), 'owner']);
  });

  it('is for the owner alone: another reader is 403 even with the ticket, which stays good', async () => {
    const t = await world();
    const ticket = await t.ticket();
    expect((await t.phone(ticket, { who: 'sam' })).status).toBe(403);
    expect((await t.phone(ticket, { who: 'mac' })).status).toBe(403);
    expect(t.asked()).toEqual(['ticket']);
    expect((await t.phone(ticket)).status).toBe(101);
  });

  it('without Upgrade: websocket it is 426, and the ticket stays good', async () => {
    const t = await world();
    const ticket = await t.ticket();
    for (const upgrade of [undefined, 'h2c', '']) {
      expect([upgrade, (await t.phone(ticket, { headers: { Upgrade: upgrade } })).status]).toEqual([upgrade, 426]);
    }
    expect(t.asked()).toEqual(['ticket']);
    for (const upgrade of ['WebSocket', 'WEBSOCKET']) {
      expect([upgrade, (await t.phone(await t.ticket(), { headers: { Upgrade: upgrade } })).status]).toEqual([upgrade, 101]);
    }
  });

  it('another website opens no line: an Origin that is not the site\'s is 403, and the ticket stays good', async () => {
    const t = await world();
    const ticket = await t.ticket();
    for (const origin of [undefined, 'null', 'https://elsewhere.example.test', `http://${HOST}`, `${ORIGIN}.example.test`, `${ORIGIN}/`]) {
      expect([origin, (await t.phone(ticket, { headers: { Origin: origin } })).status]).toEqual([origin, 403]);
    }
    expect(t.asked()).toEqual(['ticket']);
    expect((await t.phone(ticket)).status).toBe(101);
  });

  it('takes exactly the two subprotocols, and never asks the room about anything else', async () => {
    const t = await world();
    const ticket = await t.ticket();
    const L = 'live-chat.v1';
    const wrong = [
      undefined,
      '',
      L,
      `t.${ticket}`,
      `${L}, ${L}`,
      `t.${ticket}, t.${ticket}`,
      `${L}, t.${ticket}, more`,
      `${L}, t.${ticket},`,
      `live-chat.v12, t.${ticket}`,
      `Live-chat.v1, t.${ticket}`,
      `${L}, T.${ticket}`,
      `${L}, ${ticket}`,
      `${L} t.${ticket}`,
      `${L}, t.${ticket.slice(1)}`,
      `${L}, t.${ticket}A`,
      `${L}, t.${ticket.slice(1)}=`,
      `${L}, t.${ticket.slice(1)}+`,
    ];
    for (const protocol of wrong) {
      expect([protocol, (await t.phone(ticket, { headers: { 'Sec-WebSocket-Protocol': protocol } })).status]).toEqual([protocol, 403]);
    }
    expect(t.asked()).toEqual(['ticket']);
    expect((await t.phone(ticket)).status).toBe(101);
  });

  it('takes the two in either order, with or without spaces', async () => {
    const t = await world();
    for (const shape of [(k: string) => `t.${k}, live-chat.v1`, (k: string) => `live-chat.v1,t.${k}`, (k: string) => `t.${k} ,   live-chat.v1`]) {
      const ticket = await t.ticket();
      expect((await t.phone(ticket, { headers: { 'Sec-WebSocket-Protocol': shape(ticket) } })).status).toBe(101);
    }
  });

  it('a ticket that was never given opens nothing', async () => {
    const t = await world();
    await t.ticket();
    expect((await t.phone(UNKNOWN)).status).toBe(403);
    expect(t.room().fake.phones).toEqual([]);
  });

  it("a ticket opens one line and not a second, nor another project's, nor after 30 seconds", async () => {
    const t = await world({ list: true });
    const two = {
      PROJECTS: JSON.stringify([
        { id: P, readers: ['owner', 'sam'], answerKey: t.w.chains.answerKeyText() },
        { id: OTHER, readers: ['owner'], answerKey: t.w.chains.answerKeyText() },
      ]),
    };
    const ticket = await t.ticket({ env: two });
    expect((await t.phone(ticket, { env: two, path: `/api/p/${OTHER}/live` })).status).toBe(403);
    expect(t.room(OTHER).fake.phones).toEqual([]);
    expect((await t.phone(ticket, { env: two })).status).toBe(101);
    expect((await t.phone(ticket, { env: two })).status).toBe(403);
    expect(t.room().fake.phones).toHaveLength(1);

    const second = await t.ticket({ env: two });
    const third = await t.ticket({ env: two });
    t.w.advance(30_000);
    expect((await t.phone(second, { env: two })).status).toBe(101);
    t.w.advance(1);
    expect((await t.phone(third, { env: two })).status).toBe(403);
    expect(t.room().fake.phones).toHaveLength(2);
  });

  it('where two checks fail, the first of the table answers', async () => {
    const t = await world();
    const bad = { Upgrade: undefined, Origin: 'https://elsewhere.example.test', 'Sec-WebSocket-Protocol': 'x' };
    // The owner before the upgrade.
    expect((await t.phone(UNKNOWN, { who: 'sam', headers: { Upgrade: undefined } })).status).toBe(403);
    // The upgrade before the origin and the subprotocols.
    expect((await t.phone(UNKNOWN, { headers: bad })).status).toBe(426);
    expect((await t.phone(UNKNOWN, { headers: { Upgrade: undefined, 'Sec-WebSocket-Protocol': 'x' } })).status).toBe(426);
    expect(t.asked()).toEqual([]);
  });

  it('with LIVE off, GET /api/live meets the lock', async () => {
    const t = await world();
    const ticket = await t.ticket();
    const off = { LIVE: undefined };
    expect(await got(await t.phone(ticket, { env: off }))).toEqual([401, locked('none')]);
    expect((await t.phone(ticket, { env: off, who: 'sam' })).status).toBe(403);
    // Past the lock there is nothing to find.
    expect((await t.phone(ticket, { env: off, unsigned: undefined })).status).toBe(404);
    expect(t.asked()).toEqual(['ticket']);
  });

  it('lets nothing else past the lock: only this path, only as a GET', async () => {
    const t = await world();
    const headers = { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': `live-chat.v1, t.${UNKNOWN}` };
    for (const path of ['/api/live/', '/api/lives', '/api/live/chats/v2-tap', '/api/live/ticket', '/api/state']) {
      expect([path, ...(await got(await t.w.call('owner', 'GET', path, undefined, { unsigned: true, headers })))]).toEqual([path, 401, locked('none')]);
    }
    for (const path of ['/api/live', '/api/live/ticket']) {
      expect([path, ...(await got(await t.w.call('owner', 'POST', path, {}, { unsigned: true, headers })))]).toEqual([path, 401, locked('none')]);
    }
    expect(t.asked()).toEqual([]);
  });

  it('stands under the project\'s prefix in the list form, past the lock there too', async () => {
    const t = await world({ list: true });
    const ticket = await t.ticket();
    expect((await t.phone(ticket)).status).toBe(101);
    expect(t.room().fake.phones).toHaveLength(1);
  });
});

describe('GET /mac/live', () => {
  it("opens the Mac's line for an hour, and hands on the room's own answer", async () => {
    const t = await world();
    expect((await t.macLine()).status).toBe(101);
    expect(t.room().fake.macs.map((m) => m.note().until)).toEqual([START + HOUR]);
  });

  it('ends with the token where that is sooner than the hour', async () => {
    const t = await world();
    const exp = START / 1000 + 60;
    const token = await t.w.token('mac', exp);
    expect((await t.macLine({ headers: { 'Cf-Access-Jwt-Assertion': token } })).status).toBe(101);
    expect(t.room().fake.macs.map((m) => m.note().until)).toEqual([exp * 1000]);
  });

  it("is the Mac's alone, and says 426 only to the Mac", async () => {
    const t = await world();
    for (const who of ['owner', 'sam'] as const) {
      for (const upgrade of ['websocket', undefined]) {
        const res = await t.w.call(who, 'GET', '/mac/live', undefined, { headers: { Upgrade: upgrade } });
        expect([who, upgrade, res.status]).toEqual([who, upgrade, 403]);
      }
    }
    expect((await t.macLine({ env: { MAC_ROUTES: undefined } })).status).toBe(403);
    expect(t.asked()).toEqual([]);
  });

  it('without Upgrade: websocket it is 426', async () => {
    const t = await world();
    for (const upgrade of [undefined, 'h2c']) expect((await t.macLine({ headers: { Upgrade: upgrade } })).status).toBe(426);
    expect(t.asked()).toEqual([]);
    expect((await t.macLine({ headers: { Upgrade: 'WebSocket' } })).status).toBe(101);
  });

  it('with LIVE off there is no line', async () => {
    const t = await world({ env: { LIVE: undefined } });
    expect((await t.macLine()).status).toBe(404);
    expect(t.asked()).toEqual([]);
  });

  it("stands under the project's prefix in the list form, in that project's room", async () => {
    const t = await world({ list: true });
    expect((await t.macLine()).status).toBe(101);
    expect(t.room(P).fake.macs).toHaveLength(1);
  });
});

/** The host's namespace of rooms, keeping everything that reaches it. */
function namespace(fail = false) {
  const names: string[] = [];
  const reached: { name: string; args: unknown[] }[] = [];
  const method = (name: string) => async (...args: unknown[]): Promise<void> => {
    reached.push({ name, args });
    if (fail) throw new TypeError(`lost ${JSON.stringify(args)}`);
  };
  const ns = {
    idFromName: (name: string) => {
      names.push(name);
      return { name };
    },
    get: (_id: unknown) => ({
      tell: method('tell'),
      ticket: method('ticket'),
      endPhones: method('endPhones'),
      fetch: async (req: Request): Promise<Response> => {
        reached.push({ name: 'fetch', args: [req] });
        if (fail) throw new TypeError(`lost ${req.url} ${JSON.stringify([...req.headers])}`);
        return switched();
      },
    }),
  };
  return { ns, names, reached };
}

/** Every console line from here on, as one text. */
function logged(): () => string {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
  return () => JSON.stringify(spies.flatMap((s) => s.mock.calls.map((c) => c.map(String))));
}

describe('what reaches the room at the host', () => {
  const private_ = {
    Cookie: 'CF_Authorization=made-up-cookie',
    'CF-Access-Client-Id': 'made-up-client',
    'CF-Access-Client-Secret': 'made-up-secret',
    Authorization: 'Bearer made-up-bearer',
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': 'bWFkZSB1cCBrZXkgMTY=',
  };
  const ALLOWED = /^(upgrade|connection|sec-websocket-[a-z]+|room-(kind|ticket|until|reader|by))$/;

  it("the ticket and the caller's token are in no address, log or header that reaches the room", async () => {
    const log = logged();
    const host = namespace();
    const t = await world({ rooms: (project) => roomOf(host.ns, project) });
    const ticket = await t.ticket();
    const token = await t.w.token('owner', START / 1000 + 600);
    expect((await t.phone(ticket, { headers: { ...private_, 'Cf-Access-Jwt-Assertion': token, [LOCK_HEADER]: 'made-up-lock' } })).status).toBe(101);
    const macToken = await t.w.token('mac', START / 1000 + 600);
    expect((await t.macLine({ headers: { ...private_, 'Cf-Access-Jwt-Assertion': macToken } })).status).toBe(101);

    expect(new Set(host.names)).toEqual(new Set([P]));
    const hash = await hashOf(ticket);
    expect(host.reached.map((r) => r.name)).toEqual(['ticket', 'fetch', 'fetch']);
    expect(host.reached[0]!.args).toEqual([hash, { reader: 'owner', until: expect.any(Number) }]);
    const [phoneReq, macReq] = host.reached.slice(1).map((r) => r.args[0] as Request) as [Request, Request];
    for (const req of [phoneReq, macReq]) {
      for (const word of [ticket, hash, P, token, macToken]) expect(req.url).not.toContain(word);
      const names = [...req.headers.keys()];
      expect(names.filter((n) => !ALLOWED.test(n))).toEqual([]);
      const values = JSON.stringify([...req.headers]);
      for (const word of [ticket, token, macToken, 'made-up-']) expect(values).not.toContain(word);
      expect(req.headers.get('upgrade')).toBe('websocket');
      // The browser's holds the ticket, and the room knows the one name it answers with.
      expect(req.headers.has('sec-websocket-protocol')).toBe(false);
    }
    expect(Object.fromEntries([...phoneReq.headers].filter(([n]) => n.startsWith('room-')))).toEqual({ 'room-kind': 'phone', 'room-ticket': hash, 'room-reader': 'owner', 'room-by': expect.any(String) });
    expect(Object.fromEntries([...macReq.headers].filter(([n]) => n.startsWith('room-')))).toEqual({ 'room-kind': 'mac', 'room-until': String(START + 600_000), 'room-by': expect.any(String) });
    for (const word of [ticket, hash, token, macToken]) expect(log()).not.toContain(word);
  });

  it('a room that fails says no-room, and logs neither the ticket, its hash nor a token', async () => {
    const log = logged();
    const host = namespace(true);
    const t = await world({ rooms: (project) => roomOf(host.ns, project) });
    expect(await got(await t.askTicket())).toEqual([503, NO_ROOM]);
    expect(await got(await t.phone(UNKNOWN))).toEqual([503, NO_ROOM]);
    expect(await got(await t.macLine())).toEqual([503, NO_ROOM]);
    const port = roomOf(host.ns, P);
    await expect(port.tell([{ t: 'waiting' }])).resolves.toBeUndefined();
    await expect(port.endPhones()).resolves.toBeUndefined();
    expect(log()).toContain('TypeError');
    for (const word of [UNKNOWN, await hashOf(UNKNOWN), 'lost']) expect(log()).not.toContain(word);
  });

  it('what a route tells goes to the room in one call, and ending the phones in one', async () => {
    const host = namespace();
    const port = roomOf(host.ns, P);
    const lines = [{ t: 'waiting' }, { t: 'stored', chat: 'v2-tap', reply: null }] as const;
    await port.tell([...lines]);
    await port.endPhones();
    expect(host.reached).toEqual([{ name: 'tell', args: [lines] }, { name: 'endPhones', args: [] }]);
  });
});

/** A namespace whose room does with its n-th call what `does` says: answers, fails, or never answers. */
function slow(does: (n: number) => 'answers' | 'fails' | 'never' = () => 'never') {
  const reached: string[] = [];
  let called = (): void => {};
  const method = (name: string) => (): Promise<any> => {
    const what = does(reached.push(name));
    called();
    if (what === 'never') return new Promise(() => {});
    return what === 'fails' ? Promise.reject(new TypeError('lost')) : Promise.resolve(name === 'fetch' ? switched() : undefined);
  };
  const ns = {
    idFromName: (name: string) => name,
    get: () => ({ tell: method('tell'), ticket: method('ticket'), endPhones: method('endPhones'), fetch: method('fetch') }),
  };
  /** Settles at the room's next call. */
  const next = (): Promise<void> => new Promise((resolve) => (called = resolve));
  return { ns, reached, next };
}

/** What a promise has come to, without waiting for it. */
function watched<T>(promise: Promise<T>) {
  const state: { done: boolean; value?: T; error?: string } = { done: false };
  promise.then(
    (value) => Object.assign(state, { done: true, value }),
    (error: Error) => Object.assign(state, { done: true, error: error.name }),
  );
  return state;
}

describe('a room that never answers', () => {
  const madeUpTime = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

  it('is given up after 3 seconds: the three routes say no-room', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const room = slow();
    const t = await world({ rooms: (project) => roomOf(room.ns, project) });
    for (const ask of [() => t.askTicket(), () => t.phone(UNKNOWN), () => t.macLine()]) {
      madeUpTime();
      const reached = room.next();
      const answer = watched(ask());
      await reached;
      await vi.advanceTimersByTimeAsync(2999);
      expect(answer.done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      vi.useRealTimers();
      await vi.waitFor(() => expect(answer.done).toBe(true));
      expect(await got(answer.value!)).toEqual([503, NO_ROOM]);
    }
  });

  it('holds up no message: it is stored and answered 201', async () => {
    const room = slow();
    const t = await world({ rooms: (project) => roomOf(room.ns, project) });
    expect((await t.w.say('hello')).status).toBe(201);
    expect(t.w.rows().messages).toHaveLength(1);
  });

  it('does not hold up what the site tells it: tell is given up, and logged', async () => {
    const log = logged();
    madeUpTime();
    const told = watched(roomOf(slow().ns, P).tell([{ t: 'waiting' }]));
    await vi.advanceTimersByTimeAsync(2999);
    expect(told.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(told).toEqual({ done: true, value: undefined });
    expect(log()).toContain('TimeoutError');
  });

  it.each<[string, (n: number) => 'fails' | 'never', number]>([
    ['is silent is not asked again', () => 'never', 1],
    ['fails and then is silent is asked again at once, within the same 3 seconds', (n) => (n === 1 ? 'fails' : 'never'), 2],
  ])('a stop waits 3 seconds in all to end the phones: a room that %s', async (_name, does, calls) => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    madeUpTime();
    const room = slow(does);
    const ended = watched(roomOf(room.ns, P).endPhones());
    await vi.advanceTimersByTimeAsync(2999);
    expect(room.reached).toHaveLength(calls);
    expect(ended.done).toBe(false);
    expect(logs.mock.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toEqual({ done: true, value: undefined });
    expect(logs.mock.calls).toEqual([['room failed', 'TimeoutError']]);
  });

  it('a line is asked for with the moment it is waited for, half a second before it is given up', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    const host = namespace();
    const port = roomOf(host.ns, P);
    await port.phone(new Request(ORIGIN), 'h'.repeat(43), 'owner');
    await port.mac(new Request(ORIGIN), START + HOUR);
    expect(host.reached.map((r) => (r.args[0] as Request).headers.get('Room-By'))).toEqual([String(START + 2500), String(START + 2500)]);
  });

  it.each<[string, (n: number) => 'answers' | 'fails', number, unknown[][]]>([
    ['answers', () => 'answers', 1, []],
    ['fails once', (n) => (n === 1 ? 'fails' : 'answers'), 2, []],
    ['fails twice', () => 'fails', 2, [['room failed', 'TypeError']]],
  ])('the phones are ended again only where the first try failed: the room %s', async (_name, does, calls, log) => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const room = slow(does);
    await roomOf(room.ns, P).endPhones();
    expect(room.reached).toHaveLength(calls);
    expect(logs.mock.calls).toEqual(log);
  });

  it('a room that answers leaves no timer behind', async () => {
    madeUpTime();
    const port = roomOf(slow(() => 'answers').ns, P);
    await port.tell([{ t: 'waiting' }]);
    await port.ticket('h'.repeat(43), { reader: 'owner', until: START });
    await port.phone(new Request(ORIGIN), 'h'.repeat(43), 'owner');
    await port.mac(new Request(ORIGIN), START);
    await port.endPhones();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('without a room', () => {
  const broken: RoomPort = {
    tell: async () => {},
    ticket: async () => {
      throw new Error('down');
    },
    phone: async () => {
      throw new Error('down');
    },
    mac: async () => {
      throw new Error('down');
    },
    endPhones: async () => {},
  };

  it.each<[string, WorldOptions['rooms']]>([
    ['none', undefined],
    ['one that throws', () => broken],
    ['none that can be reached', () => {
      throw new Error('down');
    }],
  ])('without a room, or with one that throws, the three routes say no-room, and a message is stored (%s)', async (_name, rooms) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await world({ rooms });
    expect(await got(await t.askTicket())).toEqual([503, NO_ROOM]);
    expect(await got(await t.phone(UNKNOWN))).toEqual([503, NO_ROOM]);
    expect(await got(await t.macLine())).toEqual([503, NO_ROOM]);
    expect((await t.w.say('hello')).status).toBe(201);
    expect(t.w.rows().messages).toHaveLength(1);
    expect((await t.w.call('owner', 'GET', '/api/state')).status).toBe(200);
    expect((await t.w.mac('GET', '/live/waiting')).status).toBe(200);
  });

  it('a room that could not open the line says no-room, not the answer it got', async () => {
    const failed = async (): Promise<Response> => new Response('inside the room', { status: 500 });
    const t = await world({ rooms: () => ({ ...broken, phone: failed, mac: failed }) });
    expect(await got(await t.phone(UNKNOWN))).toEqual([503, NO_ROOM]);
    expect(await got(await t.macLine())).toEqual([503, NO_ROOM]);
  });

  it('a request that a check refuses is refused the same, room or none', async () => {
    const t = await world({ rooms: undefined });
    expect((await t.askTicket('sam')).status).toBe(403);
    expect((await t.phone(UNKNOWN, { headers: { Upgrade: undefined } })).status).toBe(426);
    expect((await t.phone(UNKNOWN, { headers: { Origin: undefined } })).status).toBe(403);
    expect((await t.phone(UNKNOWN, { headers: { 'Sec-WebSocket-Protocol': 'x' } })).status).toBe(403);
    expect((await t.macLine({ headers: { Upgrade: undefined } })).status).toBe(426);
  });
});

describe('the room of one project', () => {
  const rooms = (): RoomPort => makeRoom(() => START).port;

  it("a project's stores give its own room and refuse another's", () => {
    const deps = { rooms } as unknown as Deps;
    expect(() => storeFor(P, deps).room(OTHER)).toThrow('project');
    expect(storeFor(P, deps).room(P)).not.toBeNull();
    expect(unboundStores(deps).room(P)).not.toBeNull();
    expect(storeFor(P, {} as Deps).room(P)).toBeNull();
    expect(unboundStores({} as Deps).room(P)).toBeNull();
  });
});

describe('the Worker itself', () => {
  // One team for both: the Worker keeps its key source, and with it the first keys it read.
  let teamOnce: ReturnType<typeof makeTeam> | null = null;
  async function ask(withRoom: boolean) {
    const team = await (teamOnce ??= makeTeam());
    const chains = await makeChains();
    const t = liveD1();
    const session = await chains.onSession(idOf(1));
    put(t.raw, 'sessions', session.row);
    vi.stubGlobal('fetch', async () => Response.json(team.jwks));
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    const host = namespace();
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
      ...(withRoom ? { ROOM: host.ns } : {}),
    };
    const token = await team.sign({ iss: `https://${TEAM}`, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: 60_000_000_000 });
    const res = await worker.fetch(
      new Request(`https://${HOST}/api/live/ticket`, {
        method: 'POST',
        body: '{}',
        headers: {
          'Cf-Access-Jwt-Assertion': token,
          Origin: ORIGIN,
          'Content-Type': 'application/json',
          [LOCK_HEADER]: await lockHeader(session.sessionKey, idOf(1), 'POST', '/api/live/ticket', '{}', START),
        },
      }),
      env,
      {},
    );
    return { res, host };
  }

  it('reaches the room named by the project when the deploy binds one', async () => {
    const { res, host } = await ask(true);
    expect(res.status).toBe(201);
    expect(host.names).toEqual([P]);
  });

  it('says no-room when the deploy binds none', async () => {
    const { res } = await ask(false);
    expect(await got(res)).toEqual([503, NO_ROOM]);
  });
});

describe("an open line's answer", () => {
  it('a 101 passes withHeaders as the same object', () => {
    const res = switched();
    expect(withHeaders(res)).toBe(res);
  });

  it('every other answer still gets the headers', () => {
    expect(withHeaders(new Response(null, { status: 426 })).headers.get('Cache-Control')).toBe('no-store, private');
  });
});

describe('the end of the sign-in at the gate', () => {
  const part = (v: unknown): string => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
  const read = (token: string | null): number | null =>
    accessExp(new Request(ORIGIN, { headers: token === null ? {} : { 'Cf-Access-Jwt-Assertion': token } }));

  it('is read from the token in milliseconds, and is null where there is none to read', () => {
    expect(read(`a.${part({ exp: 1_800_000_000 })}.c`)).toBe(1_800_000_000_000);
    // Nothing but the second part is looked at.
    expect(read(`a.${part({ exp: 5 })}`)).toBe(5000);
    const none = [null, '', 'a', 'a..c', 'a.!!!.c', `a.${part('nothing')}.c`, `a.${part('null')}.c`, `a.${part({})}.c`, `a.${part({ exp: '5' })}.c`, `a.${part('{"exp":1e999}')}.c`];
    for (const token of none) expect([token, read(token)]).toEqual([token, null]);
  });
});
