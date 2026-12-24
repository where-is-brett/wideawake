import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import type { Socket as Tcp } from 'node:net';
import { makeRoom } from '../../site/test/fake-room.ts';
import { BASE, FIRST, PATIENCE, SECOND, flush, keychainTool, madeUpSockets, madeUpToken, manualClock, noValueIn } from './net-world.ts';
import { liveLine, nodeSocket } from './line.ts';
import type { Line, SocketMaker } from './line.ts';
import type { MacSays, Reply, RoomSays } from './desk-ports.ts';
import { siteClient } from './site.ts';
import { token } from './token.ts';
import type { Token, TokenPair } from './token.ts';

const S = 1000;
const MINUTE = 60 * S;
const HOUR = 60 * MINUTE;
const LINE_URL = 'wss://site.example.test/mac/live';
const REPLY = `01${'0'.repeat(24)}`;
const STATE: MacSays = { t: 'state', lead: true, model: { ok: true }, line: [] };
const REPLY_BODY: Reply = { id: REPLY, chat: 'v2-tap', text: 'It is on.', answers: [REPLY], card: null };
/** What every text that is to be left out holds. */
const LEFT_OUT = 'MADEUPMESSAGE';

let written: unknown[] = [];
let lines: Line[] = [];
afterEach(async () => {
  for (const l of lines.splice(0)) void l.close();
  await flush();
  noValueIn(written);
  for (const w of written) expect(String(w)).not.toContain(LEFT_OUT);
  written = [];
});

function setUp(o: { base?: string; socket?: SocketMaker; random?: number } = {}) {
  const clock = manualClock();
  const tok = madeUpToken();
  const sockets = madeUpSockets();
  const log: string[] = [];
  const h = { clock, tok, sockets, log, heard: [] as RoomSays[], openings: 0, onOpened: (): void => {}, random: o.random ?? 0, line: null as unknown as Line };
  h.line = liveLine({ base: o.base ?? BASE, token: tok, socket: o.socket ?? sockets.maker, now: clock.now, random: () => h.random, after: clock.after, log: (l) => (log.push(l), written.push(l)) });
  lines.push(h.line);
  return h;
}
type World =ReturnType<typeof setUp>;

const start = async (h: World): Promise<void> => {
  h.line.start({ opened: () => (h.openings++, h.onOpened()), heard: (m) => void h.heard.push(m) });
  await flush();
};
/** A line that is open. */
async function opened(o: Parameters<typeof setUp>[0] = {}): Promise<World> {
  const h = setUp(o);
  await start(h);
  h.sockets.last().open();
  await flush();
  return h;
}
/** The line stands for `ms`, its pings answered. */
async function stand(h: World, ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 30 * S) {
    await h.clock.pass(Math.min(30 * S, left));
    h.sockets.last().hears('pong');
  }
}
/** How long until another socket is made. */
async function wait(h: World, most = 2 * MINUTE): Promise<number> {
  const made = h.sockets.made.length;
  const from = h.clock.now();
  await flush();
  // From timer to timer: small steps would cost a great many rounds of the loop.
  while (h.sockets.made.length === made) {
    const next = h.clock.next();
    if (next === null || h.clock.now() + next - from > most) throw new Error('no other socket');
    await h.clock.pass(next);
  }
  return h.clock.now() - from;
}
const sent = (h: World): any[] => h.sockets.last().sent.filter((t) => t !== 'ping').map((t) => JSON.parse(t));

describe('opening', () => {
  test('nothing before `start`; then one socket, at the address of the line, with the token in its headers', async () => {
    const h = setUp();
    await flush();
    expect(h.sockets.made).toHaveLength(0);
    await start(h);
    expect(h.sockets.made).toHaveLength(1);
    expect([h.sockets.last().url, h.sockets.last().headers]).toEqual([LINE_URL, { 'CF-Access-Client-Id': FIRST.id, 'CF-Access-Client-Secret': FIRST.secret }]);
    expect(h.openings).toBe(0);
    h.sockets.last().open();
    expect(h.openings).toBe(1);
  });

  test('the address of one project of several', async () => {
    const h = setUp({ base: 'https://site.example.test/mac/p/demo' });
    await start(h);
    expect(h.sockets.last().url).toBe('wss://site.example.test/mac/p/demo/live');
  });

  for (const base of ['http://site.example.test/mac', 'https://who:word@site.example.test/mac', 'https://site.example.test/mac?a=1']) {
    test(`${base} is refused at once`, () => {
      expect(() => setUp({ base })).toThrow(/address/);
    });
  }

  test('two starts are one socket, one limit, and the first caller', async () => {
    const h = setUp();
    let first = 0;
    h.line.start({ opened: () => first++, heard() {} });
    await start(h);
    expect([h.sockets.made.length, h.clock.timers()]).toEqual([1, 1]);
    h.sockets.last().open();
    expect([first, h.openings]).toEqual([1, 0]);
  });

  test('closed before it was started: a start makes nothing', async () => {
    const h = setUp();
    await h.line.close();
    await start(h);
    expect([h.sockets.made.length, h.clock.timers(), h.tok.gets]).toEqual([0, 0, 0]);
  });

  test('no token: no socket, and a line once there is one', async () => {
    const h = setUp();
    h.tok.pair = null;
    await start(h);
    await h.clock.pass(10 * MINUTE);
    // The token itself says that there is none.
    expect([h.sockets.made.length, h.log.length]).toEqual([0, 0]);
    h.tok.pair = FIRST;
    await h.clock.pass(MINUTE);
    expect(h.sockets.live()).toHaveLength(1);
  });

  test('each opening takes the token anew', async () => {
    const h = await opened();
    h.tok.pair = SECOND;
    h.sockets.last().ends(1006);
    await wait(h);
    expect(h.sockets.last().headers['CF-Access-Client-Secret']).toBe(SECOND.secret);
  });

  test('not open in 20 seconds: left, and tried again', async () => {
    const h = setUp();
    await start(h);
    await h.clock.pass(20 * S - 1);
    expect(h.sockets.last().closed).toBe(false);
    await h.clock.pass(1);
    expect(h.sockets.made[0]!.closed).toBe(true);
    await h.clock.pass(S);
    expect([h.sockets.made.length, h.sockets.live().length]).toEqual([2, 1]);
  });

  test('a socket that cannot be made is a try that failed', async () => {
    const h = setUp();
    h.sockets.throws = true;
    await start(h);
    await h.clock.pass(3 * S);
    h.sockets.throws = false;
    await h.clock.pass(4 * S);
    expect(h.sockets.made).toHaveLength(1);
  });
});

describe('open again', () => {
  test('after 1, 2, 4, 8, 16, then 30 seconds', async () => {
    const h = setUp();
    await start(h);
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      h.sockets.last().ends(1006);
      waits.push(await wait(h));
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 30, 30, 30].map((n) => n * S));
  });

  test('each with up to a fifth added by chance', async () => {
    const h = setUp({ random: 0.999 });
    await start(h);
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      h.sockets.last().ends(1006);
      waits.push(await wait(h));
    }
    for (const [i, n] of [1, 2, 4, 8, 16, 30, 30].entries()) {
      expect(waits[i]).toBeGreaterThan(n * S * 1.19);
      expect(waits[i]).toBeLessThanOrEqual(n * S * 1.2);
    }
  });

  test('the row starts anew once a line has stood for a minute, and not before', async () => {
    const h = setUp();
    await start(h);
    for (let i = 0; i < 3; i++) {
      h.sockets.last().ends(1006);
      await wait(h);
    }
    h.sockets.last().open();
    await stand(h, MINUTE - 100);
    h.sockets.last().ends(1006);
    expect(await wait(h)).toBe(8 * S);
    h.sockets.last().open();
    await stand(h, MINUTE);
    h.sockets.last().ends(1006);
    expect(await wait(h)).toBe(S);
  });

  test('a line that opens and is closed at once, many times: the waits grow and there is never a second line', async () => {
    const h = setUp();
    await start(h);
    for (let i = 0; i < 20; i++) {
      h.sockets.last().open();
      h.sockets.last().ends(1008);
      const got = await wait(h);
      expect(got).toBe(Math.min(2 ** i, 30) * S);
      expect(h.sockets.live().length).toBe(1);
    }
    expect(h.openings).toBe(20);
  });

  test('its hour was over: at once', async () => {
    const h = await opened();
    await stand(h, HOUR);
    h.sockets.last().ends(4001);
    await flush();
    expect(h.sockets.made).toHaveLength(2);
  });

  test('at once only once: a new line closed the same way waits', async () => {
    const h = await opened();
    h.sockets.last().ends(4001);
    await flush();
    expect(h.sockets.made).toHaveLength(2);
    h.sockets.last().open();
    h.sockets.last().ends(4001);
    expect(await wait(h)).toBeGreaterThanOrEqual(S);
  });

  test('what an old socket still says is not heard, and makes no other line', async () => {
    const h = await opened();
    const old = h.sockets.last();
    old.ends(1006);
    await wait(h);
    old.on.open();
    old.on.message(JSON.stringify({ t: 'waiting' }));
    old.on.close(4001);
    await h.clock.pass(10 * S);
    expect([h.openings, h.heard.length, h.sockets.made.length]).toEqual([1, 0, 2]);
  });
});

describe('the keep-alive', () => {
  test('`ping` every 30 seconds; `pong` is no message', async () => {
    const h = await opened();
    await stand(h, 5 * MINUTE);
    expect(h.sockets.last().sent.filter((t) => t === 'ping')).toHaveLength(10);
    expect([h.sockets.made.length, h.heard.length]).toEqual([1, 0]);
  });

  test('75 seconds with no answer: the line is dead, is closed and opened again', async () => {
    const h = await opened();
    await h.clock.pass(75 * S - 1);
    expect(h.sockets.made[0]!.closed).toBe(false);
    await h.clock.pass(1);
    expect(h.sockets.made[0]!.closed).toBe(true);
    await h.clock.pass(S);
    expect(h.sockets.made).toHaveLength(2);
  });

  test('75 seconds from the last answer, not from the opening', async () => {
    const h = await opened();
    await stand(h, 100 * S);
    await h.clock.pass(75 * S - 1);
    expect(h.sockets.made[0]!.closed).toBe(false);
    await h.clock.pass(1);
    expect(h.sockets.made[0]!.closed).toBe(true);
  });

  test('the computer slept: the dead line is left at the first look, nothing more sent on it, and one other opened', async () => {
    const h = await opened();
    await h.clock.jump(3 * HOUR);
    expect([h.sockets.made[0]!.closed, h.sockets.made[0]!.sent]).toEqual([true, []]);
    await h.clock.pass(2 * S);
    expect([h.sockets.made.length, h.sockets.live().length]).toEqual([2, 1]);
  });
});

describe('what comes in', () => {
  const GOOD: RoomSays[] = [{ t: 'waiting' }, { t: 'again', chat: 'v2-tap', reply: REPLY }, { t: 'typing', chat: '~lead' }, { t: 'stop', chat: 'v2-tap' }];
  test('the four messages of the room, as they are', async () => {
    const h = await opened();
    for (const m of GOOD) h.sockets.last().hears(m);
    expect(h.heard).toEqual(GOOD);
  });

  const BAD: [string, unknown][] = [
    ['no JSON', `{${LEFT_OUT}`], ['null', 'null'], ['a list', '[]'], ['another word', { t: LEFT_OUT }],
    ['one key too many', { t: 'waiting', more: LEFT_OUT }], ['a key too few', { t: 'again', chat: 'v2-tap' }],
    ['a chat that is no chat', { t: 'stop', chat: `${LEFT_OUT} words` }], ['a reply that is no id', { t: 'again', chat: 'v2-tap', reply: LEFT_OUT }],
    ['over 16 KB', JSON.stringify({ t: 'waiting' }).padEnd(16_385)],
  ];
  for (const [name, m] of BAD) {
    test(`${name} is left out, and what follows is heard on the same line`, async () => {
      const h = await opened();
      h.sockets.last().hears(m);
      expect(h.heard).toEqual([]);
      h.sockets.last().hears({ t: 'waiting' });
      expect([h.heard, h.sockets.made.length, h.sockets.last().closed]).toEqual([[{ t: 'waiting' }], 1, false]);
    });
  }

  test('16 KB to the byte is read, and bytes that are no text are left out', async () => {
    const h = await opened();
    h.sockets.last().hears(JSON.stringify({ t: 'waiting' }).padEnd(16_384));
    h.sockets.last().on.message(new Uint8Array([1, 2]));
    expect(h.heard).toEqual([{ t: 'waiting' }]);
  });

  test('a desk that throws does not take the line along', async () => {
    const h = setUp();
    h.line.start({ opened: () => { throw new Error(LEFT_OUT); }, heard: () => { throw new Error(LEFT_OUT); } });
    await flush();
    h.sockets.last().open();
    h.sockets.last().hears({ t: 'waiting' });
    h.line.send(STATE);
    expect(sent(h)).toEqual([STATE]);
  });
});

describe('what goes out', () => {
  test('with no open line a message is dropped, and not sent later', async () => {
    const h = setUp();
    h.line.send(STATE);
    await h.clock.pass(MINUTE);
    expect([h.sockets.made.length, h.clock.timers()]).toEqual([0, 0]);
    await start(h);
    h.line.send(STATE);
    // Nor does it give up the opening that is under way.
    expect([h.sockets.made.length, h.sockets.live().length]).toEqual([1, 1]);
    h.sockets.last().open();
    await flush();
    expect(sent(h)).toEqual([]);
  });

  test('what is sent as the line opens goes out in that order', async () => {
    const h = setUp();
    const order: MacSays[] = [{ t: 'start', chat: 'v2-tap', reply: REPLY }, { t: 'words', chat: 'v2-tap', reply: REPLY, at: 0, text: 'a' }, STATE];
    h.onOpened = () => order.forEach((m) => h.line.send(m));
    await start(h);
    h.sockets.last().open();
    expect(sent(h)).toEqual(order);
  });

  const words = (text: string, at = 0): MacSays => ({ t: 'words', chat: 'v2-tap', reply: REPLY, at, text });
  const face = String.fromCodePoint(0x1f600);
  for (const [name, text, parts] of [
    ['4,000 units are one message', 'a'.repeat(4000), [4000]],
    ['4,001 are two', 'a'.repeat(4001), [4000, 1]],
    ['a pair across the cut goes whole into the second', `${'a'.repeat(3999)}${face}b`, [3999, 3]],
    ['nothing but pairs', face.repeat(4001), [4000, 4000, 2]],
  ] as const) {
    test(`words: ${name}`, async () => {
      const h = await opened();
      h.line.send(words(text, 7));
      const got = sent(h);
      expect(got.map((m) => m.text.length)).toEqual(parts);
      expect(got.map((m) => m.text).join('')).toBe(text);
      let at = 7;
      for (const m of got) {
        expect(m).toEqual(words(m.text, at));
        expect(m.text.isWellFormed()).toBe(true);
        at += m.text.length;
      }
    });
  }

  test('more than 1 MB not yet sent: the line is closed and opened again', async () => {
    const h = await opened();
    h.sockets.last().waiting = 1024 * 1024;
    h.line.send(STATE);
    expect(h.sockets.made[0]!.closed).toBe(false);
    h.sockets.last().waiting = 1024 * 1024 + 1;
    h.line.send(STATE);
    expect(h.sockets.made[0]!.closed).toBe(true);
    await h.clock.pass(S);
    expect(h.sockets.made).toHaveLength(2);
  });

  test('a send that fails ends the line, and throws nothing at the desk', async () => {
    const h = await opened();
    h.sockets.last().send = () => {
      throw new Error(LEFT_OUT);
    };
    h.line.send(STATE);
    await h.clock.pass(S);
    expect(h.sockets.made).toHaveLength(2);
  });
});

describe('close', () => {
  const nothingLeft = async (h: World): Promise<void> => {
    const made = h.sockets.made.length;
    await h.clock.pass(10 * MINUTE);
    expect([h.clock.timers(), h.sockets.made.length, h.sockets.live().length]).toEqual([0, made, 0]);
  };

  test('an open line is closed without waiting for the other side, and nothing is left', async () => {
    const h = await opened();
    let done = false;
    void h.line.close().then(() => (done = true));
    await flush();
    expect([done, h.sockets.last().closed]).toEqual([true, true]);
    h.line.send(STATE);
    h.sockets.last().on.message(JSON.stringify({ t: 'waiting' }));
    h.sockets.last().on.close(4001);
    expect([sent(h), h.heard]).toEqual([[], []]);
    await nothingLeft(h);
  });

  test('during an opening', async () => {
    const h = setUp();
    await start(h);
    const closing = h.line.close();
    h.sockets.last().on.open();
    await h.clock.pass(5 * S);
    await closing;
    expect(h.openings).toBe(0);
    await nothingLeft(h);
  });

  test('while the token is read', async () => {
    const h = setUp();
    let give!: () => void;
    h.tok.get = () => new Promise((r) => (give = () => r(FIRST)));
    await start(h);
    const closing = h.line.close();
    give();
    await closing;
    await nothingLeft(h);
    expect(h.sockets.made).toHaveLength(0);
  });

  test('while it waits to open again', async () => {
    const h = await opened();
    h.sockets.last().ends(1006);
    await h.line.close();
    await nothingLeft(h);
  });

  test('closed twice, and started after it', async () => {
    const h = await opened();
    await h.line.close();
    await h.line.close();
    await start(h);
    await nothingLeft(h);
  });
});

describe('two programs, which the room tells', () => {
  test('the newer takes the line; the older waits longer each time, and the phone hears there are two', async () => {
    const clock = manualClock(Date.parse('2026-01-05T10:00:00.000Z'));
    const room = makeRoom(clock.now);
    const phone = await room.fake.phone({ until: clock.now() + 24 * HOUR });
    const opens: number[] = [0, 0];
    const socket = (who: number): SocketMaker => (_url, _headers, on) => {
      let line: Awaited<ReturnType<typeof room.fake.mac>> | null = null;
      let over = false;
      const end = (code: number): void => {
        if (!over) on.close(code);
        over = true;
      };
      void (async () => {
        line = await room.fake.mac({ until: clock.now() + HOUR, openedAt: clock.now() });
        line.close = (code) => end(code);
        opens[who]!++;
        on.open();
      })();
      return {
        send: (text) => void (text === 'ping' ? on.message('pong') : room.fake.fromMac(line!, JSON.parse(text))),
        close: () => void (over = true),
        unsent: () => 0,
      };
    };
    for (const who of [0, 1]) {
      const line = liveLine({ base: BASE, token: madeUpToken(), socket: socket(who), now: clock.now, random: () => 0, after: clock.after, log: (l) => void written.push(l) });
      lines.push(line);
      line.start({ opened: () => line.send(STATE), heard() {} });
      await flush();
    }
    await clock.pass(5 * MINUTE);
    expect(opens[0]! + opens[1]!).toBeGreaterThan(4);
    expect(opens[0]! + opens[1]!).toBeLessThan(30);
    expect(phone.got().some((m) => m.t === 'mac' && m.two === true)).toBe(true);
  });
});

describe("Node's own socket, against a small server on this computer", () => {
  const sockets: Tcp[] = [];
  const asked: Record<string, string>[] = [];
  const server = createServer((s) => {
    sockets.push(s);
    s.on('error', () => {});
    s.once('data', (d) => {
      const [request, ...rest] = d.toString('latin1').split('\r\n');
      const headers = Object.fromEntries(rest.filter(Boolean).map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 2)]));
      asked.push({ path: request!.split(' ')[1]!, ...headers });
      if (request!.includes('/refuse')) return void s.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      const accept = createHash('sha1').update(`${headers['sec-websocket-key']}${['258EAFA5', 'E914', '47DA', '95CA', 'C5AB0DC85B11'].join('-')}`).digest('base64');
      // Nothing is answered from here on, a close among it.
      s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      s.resume();
    });
  });
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `ws://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });

  /** A socket and what it has said. */
  function open(path: string) {
    const events: string[] = [];
    const socket = nodeSocket(base + path, { 'X-Made-Up': 'yes' }, { open: () => void events.push('open'), message: () => void events.push('message'), close: (code) => void events.push(`close ${code}`) });
    return { socket, events };
  }

  test('it sends the headers it is given', async () => {
    const s = open('/deaf');
    await vi.waitFor(() => expect(s.events).toEqual(['open']), PATIENCE);
    expect(asked.at(-1)!['x-made-up']).toBe('yes');
    s.socket.close();
  });

  test('a refusal is a close and no more', async () => {
    const s = open('/refuse');
    await vi.waitFor(() => expect(s.events).toEqual(['close 1006']), PATIENCE);
  });

  /** A frame of the server's: a text, or a close with its code. */
  const frame = (opcode: number, body: Buffer): Buffer => Buffer.concat([Buffer.from([0x80 | opcode, body.length]), body]);
  const waitingFrame = frame(1, Buffer.from(JSON.stringify({ t: 'waiting' })));
  const closeFrame = frame(8, Buffer.from([4001 >> 8, 4001 & 255]));

  for (const how of ['a message of the desk', 'the ping']) {
    test(`a close the server does not finish: ${how} finds it, and another line is opened`, async () => {
      const clock = manualClock();
      let openings = 0;
      const before = sockets.length;
      const line = liveLine({ base: BASE, token: madeUpToken(), socket: (_url, headers, on) => nodeSocket(`${base}/deaf`, headers, on), now: clock.now, random: () => 0, after: clock.after, log: (l) => void written.push(l) });
      lines.push(line);
      line.start({ opened: () => openings++, heard() {} });
      await vi.waitFor(() => expect(openings).toBe(1), PATIENCE);
      const theirs = sockets.at(-1)!;
      // The other side says its close and keeps the connection; the answer shows that the close has arrived.
      const answered = new Promise((r) => theirs.once('data', r));
      theirs.write(closeFrame);
      await answered;
      if (how === 'the ping') await clock.pass(30 * S);
      else line.send(STATE);
      await clock.pass(S);
      await vi.waitFor(() => expect(openings).toBe(2), PATIENCE);
      expect(sockets.length - before).toBe(2);
      await line.close();
    });
  }

  test('after `close` nothing of the socket is heard', async () => {
    const s = open('/deaf');
    await vi.waitFor(() => expect(s.events).toEqual(['open']), PATIENCE);
    const theirs = sockets.at(-1)!;
    s.socket.close();
    theirs.write(Buffer.concat([waitingFrame, closeFrame]));
    theirs.end();
    await new Promise((r) => setTimeout(r, 100));
    expect(s.events).toEqual(['open']);
  });

  test('a peer that never answers the close: the next line opens all the same, and old news is not heard', async () => {
    const clock = manualClock();
    const heard: RoomSays[] = [];
    const log: string[] = [];
    let openings = 0;
    const before = sockets.length;
    const line = liveLine({ base: BASE, token: madeUpToken(), socket: (_url, headers, on) => nodeSocket(`${base}/deaf`, headers, on), now: clock.now, random: () => 0, after: clock.after, log: (l) => void log.push(l) });
    lines.push(line);
    line.start({ opened: () => openings++, heard: (m) => void heard.push(m) });
    await vi.waitFor(() => expect(openings).toBe(1), PATIENCE);
    await clock.pass(76 * S);
    await vi.waitFor(() => expect(openings).toBe(2), PATIENCE);
    const [old, next] = sockets.slice(before);
    old!.write(Buffer.concat([waitingFrame, closeFrame]));
    next!.write(waitingFrame);
    await vi.waitFor(() => expect(heard).toHaveLength(1), PATIENCE);
    expect([openings, sockets.length - before]).toEqual([2, 2]);
    await line.close();
    expect(clock.timers()).toBe(0);
  });
});

/** The same row of chances each run. */
function chances(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 48_271) % 2_147_483_647) / 2_147_483_647;
}

describe('a long day, by the clock that is moved by hand', () => {
  test('lines that drop, a site that refuses now and then, the token replaced once', async () => {
      const chance = chances(7);
      // Few rounds between timers: all that happens here but a reading of the keychain is done in one.
      const clock = manualClock(0, 2);
      const sockets = madeUpSockets();
      const keychain = keychainTool();
      keychain.keep(FIRST);
      const log: string[] = [];
      const note = (l: string): void => void (log.push(l), written.push(l));
      // A reading is a real process: it has no limit on the clock moved by hand, which would pass it by.
      const real = token({ project: 'demo', tool: keychain.tool, home: '/made/up/home', now: clock.now, after: () => () => {}, log: note });
      let reading: Promise<unknown> = Promise.resolve();
      const tok: Token = { ...real, get: () => (reading = real.get()) as Promise<TokenPair | null> };
      let takes = FIRST;
      let longest = 0;
      let mostLines = 0;
      const fetching = (async (_url: string, init: RequestInit) => {
        const c = chance();
        // Now and then no answer at all.
        if (c < 0.05) return new Promise<Response>(() => {});
        if (c < 0.1 || new Headers(init.headers).get('CF-Access-Client-Secret') !== takes.secret) return new Response(null, { status: 403 });
        return new Response(JSON.stringify({ id: `01${'0'.repeat(24)}` }), { status: 201 });
      }) as typeof fetch;
      const site = siteClient({ base: BASE, token: tok, fetch: fetching, after: clock.after, log: note });
      const socketMaker: SocketMaker = (url, headers, on) => {
        // Counted as each is made: at no time are there two.
        mostLines = Math.max(mostLines, sockets.live().length + 1);
        return sockets.maker(url, headers, on);
      };
      const line = liveLine({ base: BASE, token: tok, socket: socketMaker, now: clock.now, random: chance, after: clock.after, log: note });
      lines.push(line);
      line.start({ opened: () => line.send(STATE), heard() {} });
      const calls: Promise<unknown>[] = [];
      const results = new Map<string, number>();
      // 24 hours in steps of half a minute.
      for (let step = 0; step < 24 * 120; step++) {
        if (step === 12 * 120) {
          takes = SECOND;
          keychain.keep(SECOND);
        }
        await clock.pass(30 * S);
        await reading;
        await flush(2);
        const socket = sockets.made.at(-1);
        if (socket !== undefined && !socket.closed) {
          const c = chance();
          if (!socket.isOpen) {
            if (c < 0.8) socket.open();
          } else if (c < 0.02) socket.ends(chance() < 0.5 ? 4001 : 1006);
          else if (c > 0.08) socket.hears('pong');
        }
        if (step % 2 === 0) {
          const from = clock.now();
          calls.push(site.reply(REPLY_BODY).then((r) => {
            longest = Math.max(longest, clock.now() - from);
            results.set(r, (results.get(r) ?? 0) + 1);
          }));
        }
      }
      await clock.pass(MINUTE);
      await Promise.all(calls);
      expect(mostLines).toBe(1);
      // Some calls had no answer, and ended at the limit.
      expect(longest).toBe(MINUTE);
      expect(results.get('taken')).toBeGreaterThan(1000);
      expect(sockets.made.length).toBeGreaterThan(20);
      expect(keychain.calls().length).toBeLessThanOrEqual(2 * 24 * 12);
      expect(real.own()).toHaveLength(4);
      await line.close();
      site.close();
      real.close();
      expect(clock.timers()).toBe(0);
      expect(sockets.live()).toHaveLength(0);
      noValueIn([...log, ...keychain.calls()]);
      keychain.end();
  }, 120_000);
});

describe('at its edges', () => {
  test('a line that stood gives back the one opening at once', async () => {
    const h = await opened();
    h.sockets.last().ends(4001);
    await flush();
    h.sockets.last().open();
    await stand(h, MINUTE);
    h.sockets.last().ends(4001);
    await flush();
    expect(h.sockets.made).toHaveLength(3);
  });

  test('a ping that cannot be sent leaves one timer, the wait to open again', async () => {
    const h = await opened();
    h.sockets.last().send = () => {
      throw new Error(LEFT_OUT);
    };
    await h.clock.pass(30 * S);
    expect([h.sockets.made[0]!.closed, h.clock.timers()]).toEqual([true, 1]);
  });

  test('16 KB is counted in bytes, not in letters', async () => {
    const h = await opened();
    // The first `t` is overruled by the second: a message of the room's shape, in half as many letters as bytes.
    const m = `{"t":"${'\u00e9'.repeat(8200)}","t":"waiting"}`;
    expect([m.length < 16_384, Buffer.byteLength(m) > 16_384]).toEqual([true, true]);
    h.sockets.last().hears(m);
    expect(h.heard).toEqual([]);
  });

  test('what an earlier line says is not heard once the next is open', async () => {
    const h = await opened();
    const old = h.sockets.last();
    old.ends(1006);
    await wait(h);
    h.sockets.last().open();
    old.on.message(JSON.stringify({ t: 'waiting' }));
    old.on.message(LEFT_OUT);
    expect(h.heard).toEqual([]);
  });

  test('a socket whose close fails does not stop the next one', async () => {
    const h = await opened();
    h.sockets.last().close = () => {
      throw new Error(LEFT_OUT);
    };
    await h.clock.pass(75 * S);
    await h.clock.pass(S);
    expect(h.sockets.made).toHaveLength(2);
  });
});
