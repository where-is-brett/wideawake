// A test Worker for `workerd test`: the deploy's own worker.ts beside it, and lines asked for as the routes ask.
import { getMacLine, getPhoneLine } from '../../src/live-routes.ts';
import { roomOf } from '../../src/room-port.ts';
import type { RoomNamespace } from '../../src/room-port.ts';
import { Room as DeployedRoom } from '../../src/worker.ts';
import type { HostSocket } from '../../src/room.ts';
import type { LiveDeps, SlotContext } from '../../src/slots/types.ts';
import { CASES } from './cases.ts';
import type { CaseName } from './cases.ts';

/** The host's last ping of each socket, as it gives it while that socket's close is handled. */
const pingAtClose: (number | null)[] = [];

/** How long the room is made to take before it gets to a request, and what it then answers. */
const slow = { ms: 0, answered: [] as number[] };

export class Room extends DeployedRoom {
  async fetch(req: Request): Promise<Response> {
    const { ms } = slow;
    if (ms === 0) return super.fetch(req);
    await new Promise((resolve) => setTimeout(resolve, ms));
    const res = await super.fetch(req);
    slow.answered.push(res.status);
    return res;
  }

  async webSocketClose(ws: HostSocket): Promise<void> {
    const { ctx } = this as unknown as { ctx: { getWebSocketAutoResponseTimestamp(ws: HostSocket): Date | null } };
    pingAtClose.push(ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? null);
    await super.webSocketClose(ws);
  }
}

interface Env {
  ROOM: RoomNamespace;
}

const SITE = 'https://site.invalid';
const HOUR = 60 * 60_000;
const REPLY = '1'.padStart(26, '0');

function check(truth: boolean, what: string): void {
  if (!truth) throw new Error(what);
}

async function until(what: string, truth: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (truth()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`never: ${what}`);
}

/** Every caller's socket, closed at the end: `workerd test` waits for the ones left open. */
const sockets: WebSocket[] = [];

/** The caller's end of one line, or the refusal. */
function lineOf(res: Response) {
  const ws = (res as unknown as { webSocket: (WebSocket & { accept(): void }) | null }).webSocket;
  const line = {
    status: res.status,
    protocol: res.headers.get('Sec-WebSocket-Protocol'),
    ws: ws!,
    got: [] as string[],
    code: null as number | null,
    said: (): any[] => line.got.filter((text) => text !== 'pong').map((text) => JSON.parse(text)),
    say: (m: object): void => ws!.send(JSON.stringify(m)),
  };
  if (ws) {
    ws.accept();
    sockets.push(ws);
    ws.addEventListener('message', (e) => {
      line.got.push(e.data as string);
    });
    ws.addEventListener('close', (e) => {
      line.code = e.code;
    });
  }
  return line;
}

const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** One project's room, and its lines as the routes open them. */
function world(env: Env, project: string) {
  const port = roomOf(env.ROOM, project);
  const live = { store: null, room: port } as unknown as LiveDeps;
  const ctx = { now: () => Date.now() } as unknown as SlotContext;

  const ticket = async (): Promise<string> => {
    const value = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const hash = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));
    await port.ticket(hash, { reader: 'owner', until: Date.now() + HOUR });
    return value;
  };
  const askPhone = (value: string): Promise<Response> => {
    const headers = { Upgrade: 'websocket', Origin: SITE, 'Sec-WebSocket-Protocol': `live-chat.v1, t.${value}` };
    return getPhoneLine(new Request(`${SITE}/api/live`, { headers }), ctx, live);
  };
  const phone = async () => lineOf(await askPhone(await ticket()));
  const mac = async () => {
    // Made up, and unsigned: the route reads the end of an already verified token.
    const claims = base64url(new TextEncoder().encode(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 7200 })));
    const headers = { Upgrade: 'websocket', 'Cf-Access-Jwt-Assertion': `a.${claims}.c` };
    return lineOf(await getMacLine(new Request(`${SITE}/mac/live`, { headers }), ctx, live));
  };
  return { port, ticket, askPhone, phone, mac };
}

type World = ReturnType<typeof world>;
type Line = ReturnType<typeof lineOf>;

const macNews = (line: Line): any[] => line.said().filter((m) => m.t === 'mac');

const run: Record<CaseName, (w: World) => Promise<void>> = {
  'a phone and a Mac open: a socket each, and the protocol named to the phone alone': async (w) => {
    const mac = await w.mac();
    const phone = await w.phone();
    check(mac.status === 101 && phone.status === 101, `statuses ${mac.status} ${phone.status}`);
    check(!!mac.ws && !!phone.ws, 'a socket is missing');
    check(phone.protocol === 'live-chat.v1', `the phone was named ${phone.protocol}`);
    check(mac.protocol === null, `the Mac was named ${mac.protocol}`);
    await until('the phone hears of the Mac', () => macNews(phone).at(-1)?.here === true);
  },

  'words reach the phone, typing reaches the Mac, and what the site tells reaches both': async (w) => {
    const mac = await w.mac();
    const phone = await w.phone();
    mac.say({ t: 'start', chat: 'v2-tap', reply: REPLY });
    mac.say({ t: 'words', chat: 'v2-tap', reply: REPLY, at: 0, text: 'Hello' });
    await until('words', () => phone.said().some((m) => m.t === 'words' && m.text === 'Hello'));
    phone.say({ t: 'typing', chat: 'v2-tap' });
    await until('typing', () => mac.said().some((m) => m.t === 'typing'));
    await w.port.tell([{ t: 'waiting' }, { t: 'stored', chat: 'v2-tap', reply: null }]);
    await until('waiting', () => mac.said().some((m) => m.t === 'waiting'));
    await until('stored', () => phone.said().some((m) => m.t === 'stored'));
  },

  'a ping is answered with pong and never reaches the rules': async (w) => {
    const mac = await w.mac();
    const phone = await w.phone();
    mac.ws.send('ping');
    phone.ws.send('ping');
    await until('pong', () => mac.got.includes('pong') && phone.got.includes('pong'));
    // The rules would have closed a line that sent them "ping".
    phone.say({ t: 'typing', chat: 'v2-tap' });
    await until('the line still carries', () => mac.said().some((m) => m.t === 'typing'));
    check(mac.code === null && phone.code === null, `closed ${mac.code} ${phone.code}`);
  },

  'one ticket used twice at the same moment opens one line': async (w) => {
    const value = await w.ticket();
    const both = await Promise.all([w.askPhone(value), w.askPhone(value)]);
    const statuses = both.map((res) => lineOf(res).status).sort();
    check(statuses.join() === '101,403', `statuses ${statuses.join()}`);
  },

  'a newer Mac closes the older with 4000': async (w) => {
    const older = await w.mac();
    const newer = await w.mac();
    await until('the older closes', () => older.code !== null);
    check(older.code === 4000 && newer.code === null, `closed ${older.code} ${newer.code}`);
  },

  'a wrong frame closes its line with 1008': async (w) => {
    const phone = await w.phone();
    phone.ws.send('not a message');
    await until('the close', () => phone.code !== null);
    check(phone.code === 1008, `closed ${phone.code}`);
  },

  "a Mac's own close is told to the phone": async (w) => {
    const mac = await w.mac();
    const phone = await w.phone();
    await until('the Mac is here', () => macNews(phone).at(-1)?.here === true);
    mac.ws.close(1000);
    await until('the Mac is gone', () => macNews(phone).at(-1)?.here === false);
  },

  'a Mac that pinged and then closes is gone from now, not since it opened': async (w) => {
    // The class's own clock, set back while the line opens: the line is then 100 seconds old, with no waiting.
    const real = Date.now;
    Date.now = () => real() - 100_000;
    const mac = await w.mac().finally(() => {
      Date.now = real;
    });
    const phone = await w.phone();
    await until('news', () => macNews(phone).length === 1);
    const silent = macNews(phone)[0];
    check(silent.here === false && Date.parse(silent.since) < real() - 90_000, `the clock was not set back: ${JSON.stringify(silent)}`);

    const before = real();
    mac.ws.send('ping');
    await until('pong', () => mac.got.includes('pong'));
    pingAtClose.length = 0;
    mac.ws.close(1000);
    await until('the Mac is gone', () => macNews(phone).length === 2);
    const gone = macNews(phone)[1];
    const at = pingAtClose.at(-1);
    check(typeof at === 'number' && at >= before - 1000, `the host gave ${at} for the last ping of a closed socket`);
    check(gone.here === false && Date.parse(gone.since) >= before - 1000, `gone since ${gone.since}`);
  },

  'ending the phones against a line just opening always leaves it closed': async (w) => {
    const outcomes: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const value = await w.ticket();
      // At different moments of the opening: just before it is asked for, at once after, and a moment later.
      const early = i % 4 === 0 ? w.port.endPhones() : null;
      const asked = w.askPhone(value);
      if (i % 4 > 1) await new Promise((resolve) => setTimeout(resolve, (i % 4) - 2));
      const ended = early ?? w.port.endPhones();
      const line = lineOf(await asked);
      await ended;
      outcomes.push(String(line.status));
      if (line.status === 403) continue;
      check(line.status === 101, `status ${line.status}`);
      await until(`line ${i} closes (${outcomes.join()})`, () => line.code !== null);
    }
    check(outcomes.includes('101'), `no line ever opened: ${outcomes.join()}`);
  },

  "a room made slow opens no line, and a working Mac's line stays": async (w) => {
    const working = await w.mac();
    // Past the 3 seconds the caller waits.
    slow.ms = 3100;
    const given = await w.mac().finally(() => {
      slow.ms = 0;
    });
    check(given.status === 503 && !given.ws, `the caller got ${given.status}`);
    for (let i = 0; i < 100 && slow.answered.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    check(slow.answered.join() === '503', `the room answered ${slow.answered.join()}`);
    await w.port.tell([{ t: 'waiting' }]);
    await until('the working line still hears', () => working.said().some((m) => m.t === 'waiting'));
    check(working.code === null, `the working line closed with ${working.code}`);
  },
};

export default {
  async test(_controller: unknown, env: Env): Promise<void> {
    let n = 0;
    for (const name of CASES) {
      let why: string | null = null;
      try {
        await run[name](world(env, `p${(n += 1)}`));
      } catch (error) {
        why = error instanceof Error ? error.message : String(error);
      }
      console.log(`CASE ${JSON.stringify({ name, why })}`);
    }
    for (const ws of sockets) {
      try {
        ws.close(1000);
      } catch {
        // Closed already.
      }
    }
  },
};
