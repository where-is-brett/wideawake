// Test helper only. The site's real handler behind a gate, and sockets that are lines of the room with the real rules.
import type { makeRoom, FakeLine } from '../../site/test/fake-room.ts';
import type { liveWorld } from '../../site/test/live-world.ts';
import type { MacNote } from '../../site/src/room-rules.ts';
import type { SocketMaker } from './line.ts';

export interface GateParts {
  w: Awaited<ReturnType<typeof liveWorld>>;
  room: ReturnType<typeof makeRoom>;
  /** Where the Mac thinks the routes stand, which is taken off each address. */
  base: string;
  admitted(headers: Headers): boolean;
  /** A request was not admitted. */
  refused?(): void;
  /** Laid over the site's settings, asked at each request. */
  env?(): Record<string, string>;
  /** False while the room cannot be reached. */
  reachable?(): boolean;
}

export function siteGate({ w, room, base, admitted, refused = () => {}, env = () => ({}), reachable = () => true }: GateParts) {
  let underWay = 0;
  const fetching = (async (url: string, init: RequestInit) => {
    underWay++;
    try {
      if (!admitted(new Headers(init.headers))) {
        refused();
        return new Response(null, { status: 403 });
      }
      const path = String(url).slice(base.length);
      return await w.mac((init.method ?? 'GET') as 'GET' | 'POST', path, init.body === undefined ? undefined : String(init.body), { env: env() });
    } finally {
      underWay--;
    }
  }) as typeof fetch;

  /** The open sockets: each a line of the room's, and how far what the room sent has been passed on. */
  const open = new Set<{ pump(): number }>();
  const socket: SocketMaker = (url, headers, on) => {
    let mine: FakeLine<MacNote> | null = null;
    let read = 0;
    let over = false;
    let queue: Promise<unknown> = Promise.resolve();
    const end = (code: number): void => {
      if (over) return;
      leave();
      on.close(code);
    };
    /** The Mac's side of it is gone, which the room is told. */
    const leave = (): void => {
      if (over) return;
      over = true;
      open.delete(self);
      const line = mine;
      if (line !== null) queue = queue.then(() => room.fake.gone(line));
    };
    const self = {
      pump(): number {
        if (mine === null || over) return 0;
        const news = mine.sent.slice(read);
        read = mine.sent.length;
        for (const text of news) on.message(text);
        const shut = mine.closes.at(-1);
        if (shut !== undefined) end(shut.code);
        return news.length;
      },
    };
    queue = queue.then(async () => {
      const path = url.slice(base.replace(/^https:/, 'wss:').length);
      const before = room.fake.macs.length;
      const res = reachable() && admitted(new Headers(headers)) ? await w.mac('GET', path, undefined, { env: env(), headers: { Upgrade: 'websocket' } }) : null;
      if (over) return;
      if (res?.status !== 101 || room.fake.macs.length === before) return end(1006);
      mine = room.fake.macs.at(-1)!;
      open.add(self);
      on.open();
    });
    return {
      send(text) {
        const line = mine;
        if (line === null || over || !reachable()) return;
        if (text === 'ping') {
          line.ping = Date.parse(w.now());
          void queue.then(() => on.message('pong'));
        } else queue = queue.then(() => room.fake.fromMac(line, JSON.parse(text)));
      },
      close: leave,
      unsent: () => 0,
    };
  };

  return {
    fetch: fetching,
    socket,
    underWay: (): number => underWay,
    /** Passes on what the room has sent; how many messages that were. */
    pump: (): number => [...open].reduce((n, s) => n + s.pump(), 0),
    open: (): number => open.size,
  };
}
