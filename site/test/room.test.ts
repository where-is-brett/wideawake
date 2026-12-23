// The room's class at the host, over a made-up base and made-up sockets.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { roomClass } from '../src/room.ts';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

const T0 = Date.parse('2026-01-05T10:00:00.000Z');
const HOUR = 60 * 60_000;
const REPLY = '1'.padStart(26, '0');
const HASH = 'h'.repeat(43);
/** The most the host keeps with a socket. */
const NOTE_MAX = 16_384;

class FakeSocket {
  sent: string[] = [];
  /** The arguments of each close. */
  closes: unknown[][] = [];
  tags: string[] = [];
  pingedAt: Date | null = null;
  /** As the host is with a socket that has gone: it refuses everything. */
  dead = false;
  refusesNote = false;
  /** As a host that will not send the code it is given. */
  refusesCode = false;
  #kept: string | null = null;
  send(text: string): void {
    if (this.dead) throw new Error('gone');
    this.sent.push(text);
  }
  close(...args: unknown[]): void {
    if (this.dead) throw new Error('gone');
    if (this.refusesCode && args.length > 0) throw new RangeError('no such code');
    this.closes.push(args);
  }
  serializeAttachment(value: unknown): void {
    if (this.dead) throw new Error('gone');
    if (this.refusesNote) throw new RangeError('no note kept, secret words');
    const text = JSON.stringify(value);
    if (text.length > NOTE_MAX) throw new Error('too large');
    this.#kept = text;
  }
  deserializeAttachment(): any {
    return this.#kept === null ? null : JSON.parse(this.#kept);
  }
  got(): any[] {
    return this.sent.map((s) => JSON.parse(s));
  }
}

/** What the host keeps for one object, over its sleeps. */
function fakeCtx() {
  const sockets: FakeSocket[] = [];
  const kept = new Map<string, string>();
  const ctx = {
    autoResponse: null as unknown,
    failStorage: false,
    /** The host fails as a line is opened: it takes no socket, or keeps no note with it. */
    failOpen: null as 'accept' | 'note' | 'answer' | null,
    acceptWebSocket(ws: FakeSocket, tags: string[] = []): void {
      if (ctx.failOpen === 'accept') throw new RangeError('no more sockets, secret words');
      ws.tags = tags;
      sockets.push(ws);
    },
    getWebSockets: (tag?: string): FakeSocket[] => sockets.filter((ws) => tag === undefined || ws.tags.includes(tag)),
    setWebSocketAutoResponse(pair: unknown): void {
      ctx.autoResponse = pair;
    },
    getWebSocketAutoResponseTimestamp: (ws: FakeSocket): Date | null => ws.pingedAt,
    storage: {
      async get(key: string): Promise<unknown> {
        const v = kept.get(key);
        return v === undefined ? undefined : JSON.parse(v);
      },
      async put(key: string, value: unknown): Promise<void> {
        if (ctx.failStorage) throw new RangeError('storage is full of secret words');
        kept.set(key, JSON.stringify(value));
      },
      async delete(key: string): Promise<boolean> {
        return kept.delete(key);
      },
      async list(opts: { prefix: string }): Promise<Map<string, unknown>> {
        return new Map([...kept].filter(([k]) => k.startsWith(opts.prefix)).map(([k, v]) => [k, JSON.parse(v)]));
      },
    },
  };
  return { ctx, sockets, kept };
}

/** What the class is asked, by the host and over a stub. */
interface RoomObject {
  fetch(req: Request): Promise<Response>;
  webSocketMessage(ws: FakeSocket, data: string | ArrayBuffer): Promise<void>;
  webSocketClose(ws: FakeSocket, code: number, reason: string, wasClean: boolean): Promise<void>;
  webSocketError(ws: FakeSocket, error: unknown): Promise<void>;
  tell(lines: unknown[]): Promise<void>;
  ticket(hash: string, t: { reader: string; until: number }): Promise<void>;
  endPhones(): Promise<void>;
}

const PONG = { made: 'by the host: ping is answered with pong' };

function room() {
  const host = fakeCtx();
  const made: FakeSocket[] = [];
  const upgraded: (string | null)[] = [];
  const parts = {
    pair() {
      const server = new FakeSocket();
      server.refusesNote = host.ctx.failOpen === 'note';
      made.push(server);
      return { client: { end: 'client' }, server };
    },
    pong: () => PONG,
    upgrade(client: unknown, protocol: string | null): Response {
      if (host.ctx.failOpen === 'answer') throw new RangeError('no answer made, secret words');
      upgraded.push(protocol);
      return { status: 101, client } as unknown as Response;
    },
  };
  class Base {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  }
  const Room = (roomClass as (b: unknown, p: unknown) => unknown)(Base, parts) as new (ctx: unknown, env: unknown) => RoomObject;
  /** A new object over the same sockets and storage, as after a sleep. */
  const wake = (): RoomObject => new Room(host.ctx, {});
  return { host, made, upgraded, wake, obj: wake() };
}

type Headers_ = Record<string, string | undefined>;

const request = (headers: Headers_): Request => {
  const h = new Headers();
  for (const [k, v] of Object.entries(headers)) if (v !== undefined) h.set(k, v);
  return new Request('https://room.invalid/', { headers: h });
};
const waitedFor = (): string => String(Date.now() + 2500);
const macHeaders = (over: Headers_ = {}): Headers_ => ({ Upgrade: 'websocket', 'Room-Kind': 'mac', 'Room-Until': String(Date.now() + HOUR), 'Room-By': waitedFor(), ...over });
const phoneHeaders = (over: Headers_ = {}): Headers_ => ({ Upgrade: 'websocket', 'Room-Kind': 'phone', 'Room-Ticket': HASH, 'Room-Reader': 'owner', 'Room-By': waitedFor(), ...over });

type World = ReturnType<typeof room>;

async function openMac(r: World, obj: RoomObject = r.obj, over: Headers_ = {}): Promise<FakeSocket> {
  const res = await obj.fetch(request(macHeaders(over)));
  expect(res.status).toBe(101);
  return r.made.at(-1)!;
}
async function openPhone(r: World, obj: RoomObject = r.obj, hash: string = HASH, until = Date.now() + 12 * HOUR): Promise<FakeSocket> {
  await obj.ticket(hash, { reader: 'owner', until });
  const res = await obj.fetch(request(phoneHeaders({ 'Room-Ticket': hash })));
  expect(res.status).toBe(101);
  return r.made.at(-1)!;
}

const say = (obj: RoomObject, ws: FakeSocket, m: object): Promise<void> => obj.webSocketMessage(ws, JSON.stringify(m));
const start = { t: 'start', chat: 'v2-tap', reply: REPLY };
const words = (at: number, text: string) => ({ t: 'words', chat: 'v2-tap', reply: REPLY, at, text });
const typed = (ws: FakeSocket): any[] => ws.got().filter((m) => m.t === 'words');
const macHere = (ws: FakeSocket): any => ws.got().filter((m) => m.t === 'mac').at(-1);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the room's lines at the host", () => {
  it("a phone and a Mac opened through fetch: the reply's words reach the phone, and typing reaches the Mac", async () => {
    const r = room();
    const mac = await openMac(r);
    const phone = await openPhone(r);
    expect(r.host.ctx.getWebSockets()).toEqual([mac, phone]);
    await say(r.obj, mac, start);
    await say(r.obj, mac, words(0, 'Hello'));
    expect(typed(phone)).toEqual([words(0, 'Hello')]);
    await say(r.obj, phone, { t: 'typing', chat: 'v2-tap' });
    expect(mac.got()).toContainEqual({ t: 'typing', chat: 'v2-tap' });
  });

  it('the phone\'s answer names the protocol, the Mac\'s names none', async () => {
    const r = room();
    await openMac(r);
    await openPhone(r);
    expect(r.upgraded).toEqual([null, 'live-chat.v1']);
  });

  it("keeps each line's note with its socket, so nothing is lost when the host sleeps", async () => {
    const r = room();
    const mac = await openMac(r);
    const phone = await openPhone(r);
    expect(phone.deserializeAttachment()).toEqual({ reader: 'owner', until: T0 + 12 * HOUR, typed: [] });
    expect(mac.deserializeAttachment()).toEqual({ id: expect.any(String), until: T0 + HOUR, openedAt: T0, changes: [], state: null, running: [], left: [] });
    await say(r.obj, mac, start);
    const woken = r.wake();
    await say(woken, mac, words(0, 'after the sleep'));
    expect(typed(phone)).toEqual([words(0, 'after the sleep')]);
  });

  it('gives each Mac line its own id: a newer one closes the older, and never itself', async () => {
    const r = room();
    const first = await openMac(r);
    expect(first.closes).toEqual([]);
    const second = await openMac(r, r.wake());
    expect(first.closes.map((c) => c[0])).toEqual([4000]);
    expect(second.closes).toEqual([]);
    expect(second.deserializeAttachment().id).not.toBe(first.deserializeAttachment().id);
  });

  it("ends each line at the time the request names", async () => {
    const r = room();
    const mac = await openMac(r);
    const phone = await openPhone(r, r.obj, HASH, T0 + 2 * HOUR);
    vi.setSystemTime(T0 + HOUR + 1);
    await say(r.obj, mac, start);
    expect(mac.closes.map((c) => c[0])).toEqual([4001]);
    expect(phone.got().filter((m) => m.t === 'start')).toEqual([]);
    expect(phone.closes).toEqual([]);
    vi.setSystemTime(T0 + 2 * HOUR + 1);
    await say(r.obj, phone, { t: 'look' });
    expect(phone.closes.map((c) => c[0])).toEqual([4001]);
  });

  it('has the host answer pings, and knows a silent Mac from one that pings', async () => {
    const r = room();
    expect(r.host.ctx.autoResponse).toBe(PONG);
    const mac = await openMac(r);
    const phone = await openPhone(r);
    vi.setSystemTime(T0 + 5 * 60_000);
    mac.pingedAt = new Date(T0 + 5 * 60_000 - 20_000);
    await say(r.obj, phone, { t: 'look' });
    expect(macHere(phone)).toMatchObject({ here: true });
    vi.setSystemTime(T0 + 10 * 60_000);
    await say(r.obj, phone, { t: 'look' });
    expect(macHere(phone)).toMatchObject({ here: false, since: new Date(T0 + 5 * 60_000 - 20_000).toISOString() });
  });

  it.each(['close', 'error'])("a Mac line that ends by %s takes the Mac away from the phone", async (how) => {
    const r = room();
    const mac = await openMac(r);
    const phone = await openPhone(r);
    expect(macHere(phone)).toMatchObject({ here: true });
    // 1006 is a code nobody may send.
    if (how === 'close') await r.obj.webSocketClose(mac, 1006, '', false);
    else await r.obj.webSocketError(mac, new Error('reset'));
    expect(macHere(phone)).toMatchObject({ here: false, since: new Date(T0).toISOString() });
    expect(mac.closes).toEqual([[]]);
    expect(phone.closes).toEqual([]);
  });

  it("a phone's close is answered with no code, and the Mac stays", async () => {
    const r = room();
    await openMac(r);
    const phone = await openPhone(r);
    const second = await openPhone(r, r.obj, 'i'.repeat(43));
    await r.obj.webSocketClose(phone, 1005, '', true);
    expect(phone.closes).toEqual([[]]);
    await say(r.obj, second, { t: 'look' });
    expect(macHere(second)).toMatchObject({ here: true });
  });

  it('hands what the site tells to the rules, every line of it', async () => {
    const r = room();
    const mac = await openMac(r);
    const phone = await openPhone(r);
    await r.wake().tell([{ t: 'waiting' }, { t: 'stored', chat: 'v2-tap', reply: null }, { t: 'stored', chat: '~lead', reply: null }]);
    expect(mac.got()).toContainEqual({ t: 'waiting' });
    expect(phone.got().filter((m) => m.t === 'stored').map((m) => m.chat)).toEqual(['v2-tap', '~lead']);
  });

  it("ends the phones' lines and their tickets, and leaves the Mac's", async () => {
    const r = room();
    const mac = await openMac(r);
    const phone = await openPhone(r);
    await r.obj.ticket(HASH, { reader: 'owner', until: T0 + HOUR });
    await r.obj.endPhones();
    expect(phone.closes.map((c) => c[0])).toEqual([4001]);
    expect(mac.closes).toEqual([]);
    expect((await r.obj.fetch(request(phoneHeaders()))).status).toBe(403);
  });
});

describe('a request the room does not take', () => {
  const bad: [string, Headers_][] = [
    ['nothing at all', { Upgrade: 'websocket' }],
    ['no kind', phoneHeaders({ 'Room-Kind': undefined })],
    ['an unknown kind', phoneHeaders({ 'Room-Kind': 'admin' })],
    ['no ticket', phoneHeaders({ 'Room-Ticket': undefined })],
    ['no reader', phoneHeaders({ 'Room-Reader': undefined })],
    ['a short hash', phoneHeaders({ 'Room-Ticket': 'h'.repeat(42) })],
    ['a long hash', phoneHeaders({ 'Room-Ticket': 'h'.repeat(44) })],
    ['a hash of other characters', phoneHeaders({ 'Room-Ticket': `${'h'.repeat(42)}:` })],
    ['a reader that is no label', phoneHeaders({ 'Room-Reader': 'Some One' })],
    ['a ticket nobody kept', phoneHeaders({ 'Room-Ticket': 'x'.repeat(43) })],
    ['another reader', phoneHeaders({ 'Room-Reader': 'sam' })],
    ['a Mac without an end', macHeaders({ 'Room-Until': undefined })],
    ['an end that is no number', macHeaders({ 'Room-Until': 'later' })],
    ['an end below nothing', macHeaders({ 'Room-Until': '-1' })],
    ['an end with a point', macHeaders({ 'Room-Until': '1.5' })],
    ['an end too long to be a time', macHeaders({ 'Room-Until': '9'.repeat(20) })],
    ['a Mac called a phone', macHeaders({ 'Room-Kind': 'phone' })],
    ...[undefined, 'soon', '-1', '1.5', '9'.repeat(20)].flatMap((by): [string, Headers_][] => [
      [`a phone waited for until ${by}`, phoneHeaders({ 'Room-By': by })],
      [`a Mac waited for until ${by}`, macHeaders({ 'Room-By': by })],
    ]),
  ];

  it.each(bad)('is refused with 403 and opens nothing: %s', async (_name, headers) => {
    const r = room();
    await r.obj.ticket(HASH, { reader: 'owner', until: T0 + HOUR });
    expect((await r.obj.fetch(request(headers))).status).toBe(403);
    expect(r.host.sockets).toEqual([]);
    // The ticket is still there for its own holder.
    expect((await r.obj.fetch(request(phoneHeaders()))).status).toBe(101);
  });
});

describe('a line that was given up before the room got to it', () => {
  const late = (): Headers_ => ({ 'Room-By': String(Date.now() - 1) });

  it("is not opened, and the Mac's working line stays", async () => {
    const r = room();
    const working = await openMac(r);
    expect((await r.obj.fetch(request(macHeaders(late())))).status).toBe(503);
    expect(r.host.sockets).toEqual([working]);
    expect(working.closes).toEqual([]);
    await r.obj.tell([{ t: 'waiting' }]);
    expect(working.got()).toContainEqual({ t: 'waiting' });
  });

  it('is not opened for a phone either, and a bad ticket is still called one', async () => {
    const r = room();
    await r.obj.ticket(HASH, { reader: 'owner', until: T0 + HOUR });
    expect((await r.obj.fetch(request(phoneHeaders(late())))).status).toBe(503);
    expect((await r.obj.fetch(request(phoneHeaders({ ...late(), 'Room-Ticket': 'x'.repeat(43) })))).status).toBe(403);
    expect(r.made).toEqual([]);
  });

  it('is not opened where the wait ran out while the room looked up the ticket', async () => {
    const r = room();
    await r.obj.ticket(HASH, { reader: 'owner', until: T0 + HOUR });
    const take = r.host.ctx.storage.delete;
    r.host.ctx.storage.delete = async (key: string) => {
      vi.setSystemTime(Date.now() + 2501);
      return take(key);
    };
    expect((await r.obj.fetch(request(phoneHeaders()))).status).toBe(503);
    expect(r.host.sockets).toEqual([]);
  });

  it('is opened at the last moment it is waited for', async () => {
    const r = room();
    await openMac(r, r.obj, { 'Room-By': String(Date.now()) });
  });
});

describe('a request that asks for no line', () => {
  it.each<[string, (over: Headers_) => Headers_]>([
    ['a phone', phoneHeaders],
    ['a Mac', macHeaders],
  ])('without Upgrade: websocket %s opens nothing, and the ticket stays unspent', async (_name, headers) => {
    const r = room();
    await r.obj.ticket(HASH, { reader: 'owner', until: T0 + HOUR });
    for (const upgrade of [undefined, 'h2c']) {
      expect([upgrade, (await r.obj.fetch(request(headers({ Upgrade: upgrade })))).status]).toEqual([upgrade, 426]);
    }
    expect(r.made).toEqual([]);
    expect(r.host.sockets).toEqual([]);
    expect((await r.obj.fetch(request(phoneHeaders({ Upgrade: 'WebSocket' })))).status).toBe(101);
  });
});

describe('a host that fails as a line is opened', () => {
  it.each(['accept', 'note'] as const)("leaves no half-open Mac line when it fails at %s, and the older Mac line stays", async (how) => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = room();
    const older = await openMac(r);
    const phone = await openPhone(r);
    r.host.ctx.failOpen = how;
    expect((await r.obj.fetch(request(macHeaders()))).status).toBe(500);
    expect(JSON.stringify(logs.mock.calls)).toContain('RangeError');
    expect(JSON.stringify(logs.mock.calls)).not.toContain('secret words');
    r.host.ctx.failOpen = null;
    const half = r.made.at(-1)!;
    expect(older.closes).toEqual([]);
    await r.obj.tell([{ t: 'waiting' }]);
    expect(older.got()).toContainEqual({ t: 'waiting' });
    expect(half.sent).toEqual([]);
    // A socket the host had taken is closed, and its own close later says nothing.
    expect(half.closes).toHaveLength(how === 'note' ? 1 : 0);
    if (how === 'note') await r.obj.webSocketClose(half, 1011, '', false);
    await say(r.obj, phone, { t: 'look' });
    expect(macHere(phone)).toMatchObject({ here: true });
    expect(logs.mock.calls).toHaveLength(1);
  });

  it.each(['accept', 'note'] as const)('leaves no half-open phone line when it fails at %s', async (how) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = room();
    const mac = await openMac(r);
    await r.obj.ticket(HASH, { reader: 'owner', until: T0 + HOUR });
    r.host.ctx.failOpen = how;
    expect((await r.obj.fetch(request(phoneHeaders()))).status).toBe(500);
    r.host.ctx.failOpen = null;
    const half = r.made.at(-1)!;
    await say(r.obj, mac, start);
    await say(r.obj, mac, words(0, 'nobody to hear'));
    await r.obj.endPhones();
    expect(half.sent).toEqual([]);
    expect(half.closes).toHaveLength(how === 'note' ? 1 : 0);
  });

  it.each<[string, (over?: Headers_) => Headers_]>([
    ['phone', phoneHeaders],
    ['Mac', macHeaders],
  ])('leaves no half-open %s line when the answer cannot be made', async (_name, headers) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = room();
    await r.obj.ticket(HASH, { reader: 'owner', until: T0 + HOUR });
    r.host.ctx.failOpen = 'answer';
    expect((await r.obj.fetch(request(headers()))).status).toBe(500);
    r.host.ctx.failOpen = null;
    const half = r.made.at(-1)!;
    expect(half.closes).toHaveLength(1);
    expect(half.deserializeAttachment()).toBeNull();
    half.sent.length = 0;
    await r.obj.tell([{ t: 'waiting' }, { t: 'stored', chat: 'v2-tap', reply: null }]);
    expect(half.sent).toEqual([]);
  });

  it('a line whose first news cannot be made is closed and hears nothing more', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = room();
    await openMac(r);
    vi.setSystemTime(T0 + HOUR + 1);
    await r.obj.ticket(HASH, { reader: 'owner', until: T0 + 2 * HOUR });
    // The Mac's line is past its end: closing it at the phone's arrival must be written down, and cannot be.
    r.host.ctx.failStorage = true;
    expect((await r.obj.fetch(request(phoneHeaders()))).status).toBe(500);
    const half = r.made.at(-1)!;
    expect(half.closes).toHaveLength(1);
    r.host.ctx.failStorage = false;
    half.sent.length = 0;
    await r.obj.tell([{ t: 'stored', chat: 'v2-tap', reply: null }]);
    expect(half.sent).toEqual([]);
  });
});

describe('one bad line does not end the others', () => {
  it('a code the host will not send still closes the line, with none', async () => {
    const r = room();
    const mac = await openMac(r);
    const phone = await openPhone(r);
    mac.refusesCode = true;
    phone.refusesCode = true;
    await r.obj.webSocketMessage(phone, 'not a message');
    await r.obj.endPhones();
    const newer = await openMac(r);
    expect(phone.closes).toEqual([[]]);
    expect(mac.closes).toEqual([[]]);
    expect(newer.closes).toEqual([]);
  });

  it('a line told that the rules cannot take does not hold back the lines after it', async () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = room();
    const mac = await openMac(r);
    const phone = await openPhone(r);
    await expect(r.obj.tell([null, { t: 'waiting' }, { t: 'stored', chat: 'v2-tap', reply: null }])).resolves.toBeUndefined();
    expect(mac.got()).toContainEqual({ t: 'waiting' });
    expect(phone.got().filter((m) => m.t === 'stored')).toHaveLength(1);
    expect(JSON.stringify(logs.mock.calls)).toContain('TypeError');
  });

  it('a socket the host refuses is passed over, and the rest get their words', async () => {
    const r = room();
    const mac = await openMac(r);
    const gone = await openPhone(r);
    const there = await openPhone(r, r.obj, 'i'.repeat(43));
    gone.dead = true;
    await say(r.obj, mac, start);
    await say(r.obj, mac, words(0, 'still here'));
    expect(typed(there)).toEqual([words(0, 'still here')]);
    expect(mac.closes).toEqual([]);
    await expect(r.obj.webSocketClose(gone, 1006, '', false)).resolves.toBeUndefined();
    await expect(r.obj.endPhones()).resolves.toBeUndefined();
    expect(there.closes.map((c) => c[0])).toEqual([4001]);
  });

  it.each(['webSocketMessage', 'webSocketClose', 'webSocketError'] as const)('what the rules throw in %s is caught, and only its name is logged', async (event) => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = room();
    const mac = await openMac(r);
    const phone = await openPhone(r);
    r.host.ctx.failStorage = true;
    // A bad message from the Mac and the end of its line both write when it went.
    const done =
      event === 'webSocketMessage' ? r.obj.webSocketMessage(mac, 'not a message') : event === 'webSocketClose' ? r.obj.webSocketClose(mac, 1000, '', true) : r.obj.webSocketError(mac, new Error('reset'));
    await expect(done).resolves.toBeUndefined();
    expect(JSON.stringify(logs.mock.calls)).toContain('RangeError');
    expect(JSON.stringify(logs.mock.calls)).not.toContain('secret words');
    r.host.ctx.failStorage = false;
    await say(r.obj, phone, { t: 'look' });
    expect(phone.closes).toEqual([]);
    expect(macHere(phone)).toMatchObject({ here: false });
  });
});

describe('the file the deploy names', () => {
  it("loads under the host's module: the Worker is index.ts's, and Room is a class of the host's", async () => {
    const file = await import('../src/worker.ts');
    const index = await import('../src/index.ts');
    const host = await import('cloudflare:workers');
    expect(file.default).toBe(index.default);
    expect(typeof file.Room).toBe('function');
    expect(file.Room.prototype).toBeInstanceOf(host.DurableObject);
  });
});
