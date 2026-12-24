// The Mac's line to its site's room: one WebSocket, kept open.
//
// Node's own `WebSocket` cannot be ended without the other side's answer. A line that is given up is therefore left: its
// listeners are taken off, a close is asked for, and nothing of it is heard again. A socket whose other side never
// answers may stay until the system drops it.
import { ANSWER_ID_RE } from '../../format/contract.js';
import { ITEM_ID_RE, RUNNING_CHAT } from '../../format/live-message.js';
import type { LinePort, MacSays, RoomSays } from './desk-ports.ts';
import { siteAddress } from './site.ts';
import type { After, Token } from './token.ts';

export interface SocketEvents {
  open(): void;
  message(data: unknown): void;
  /** Once, however the other side or the net ended it. */
  close(code: number): void;
}

export interface Socket {
  send(text: string): void;
  /** Takes the listeners off and asks the other side to close. */
  close(): void;
  /** Bytes taken and not yet sent. */
  unsent(): number;
}

export type SocketMaker = (url: string, headers: Record<string, string>, on: SocketEvents) => Socket;

export interface LineParts {
  /** As the site client's: `https://<host>/mac`, or with `/p/<project>` after it. */
  base: string;
  token: Token;
  socket: SocketMaker;
  /** Milliseconds that count on through a sleep. */
  now(): number;
  /** From 0 up to 1. */
  random(): number;
  after: After;
  log(line: string): void;
}

export interface Line extends LinePort {
  start(on: { opened(): void; heard(m: RoomSays): void }): void;
  /** Settles when no timer is left and nothing of a socket is heard. */
  close(): Promise<void>;
}

const SECOND = 1000;
/** The room answers this text by itself, without waking. */
const PING = 'ping';
const PONG = 'pong';
const PING_MS = 30 * SECOND;
const DEAD_MS = 75 * SECOND;
const OPEN_MS = 20 * SECOND;
/** A line that stood this long begins the row of waits anew. */
const STOOD_MS = 60 * SECOND;
const RETRY_MS = [1, 2, 4, 8, 16, 30].map((s) => s * SECOND);
/** The room's code for a line whose hour is over. */
const HOUR_OVER = 4001;
const FRAME_MAX = 16_384;
const PART = 4000;
const UNSENT_MAX = 1024 * 1024;

const isChat = (v: unknown): boolean => typeof v === 'string' && (v === RUNNING_CHAT || ITEM_ID_RE.test(v));
const isReply = (v: unknown): boolean => typeof v === 'string' && ANSWER_ID_RE.test(v);
/** What the room says to the Mac, and each key's check. */
const SAYS: Record<RoomSays['t'], Record<string, (v: unknown) => boolean>> = {
  waiting: {},
  again: { chat: isChat, reply: isReply },
  typing: { chat: isChat },
  stop: { chat: isChat },
};

function saysOf(data: unknown): RoomSays | null {
  if (typeof data !== 'string' || Buffer.byteLength(data) > FRAME_MAX) return null;
  let v: unknown;
  try {
    v = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const m = v as Record<string, unknown>;
  if (typeof m.t !== 'string' || !Object.hasOwn(SAYS, m.t)) return null;
  const shape = Object.entries(SAYS[m.t as RoomSays['t']]);
  return Object.keys(m).length === shape.length + 1 && shape.every(([key, ok]) => ok(m[key])) ? (m as RoomSays) : null;
}

/** A `words` message in parts the room takes, none of which halves a pair. */
function partsOf(m: MacSays): MacSays[] {
  if (m.t !== 'words') return [m];
  const parts: MacSays[] = [];
  for (let from = 0; from < m.text.length;) {
    let to = Math.min(from + PART, m.text.length);
    if (to < m.text.length && /[\ud800-\udbff]/.test(m.text.charAt(to - 1))) to--;
    parts.push({ ...m, at: m.at + from, text: m.text.slice(from, to) });
    from = to;
  }
  return parts;
}

export function liveLine(p: LineParts): Line {
  const url = `${siteAddress(p.base).replace(/^https:/i, 'wss:')}/live`;
  let on: Parameters<Line['start']>[0] | null = null;
  let closed = false;
  /** The try or line that counts: what an earlier one says is not heard. */
  let life: object | null = null;
  let socket: Socket | null = null;
  /** Since when the line has been open; null while it is not. */
  let openedAt: number | null = null;
  let answeredAt = 0;
  let tries = 0;
  /** A line was opened at once, and none has stood since. */
  let hurried = false;
  /** Each calls its timer off: the wait or the limit of an opening, then the next ping; and the limit for an answer. */
  let next: (() => void) | null = null;
  let dead: (() => void) | null = null;

  function calm(): void {
    next?.();
    dead?.();
    next = dead = null;
  }

  function leave(): void {
    calm();
    const was = socket;
    life = socket = openedAt = null;
    try {
      was?.close();
    } catch {
      // Nothing is left to ask of it.
    }
  }

  /** The try or the line is over; `code` where the other side gave one. */
  function lost(code: number | null): void {
    if (openedAt !== null && p.now() - openedAt >= STOOD_MS) {
      tries = 0;
      hurried = false;
    }
    leave();
    if (code === HOUR_OVER && !hurried) {
      hurried = true;
      attempt();
      return;
    }
    const wait = RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]!;
    next = p.after(wait * (1 + p.random() / 5), attempt);
  }

  function desk(tell: () => void): void {
    try {
      tell();
    } catch {
      p.log('the desk failed at what the line told it');
    }
  }

  function write(text: string): void {
    try {
      socket!.send(text);
      if (socket!.unsent() > UNSENT_MAX) lost(null);
    } catch {
      lost(null);
    }
  }

  function alive(): void {
    answeredAt = p.now();
    dead?.();
    dead = p.after(DEAD_MS, () => lost(null));
  }

  function ping(): void {
    next = p.after(PING_MS, () => {
      // After a sleep this timer may be the first to run.
      if (p.now() - answeredAt >= DEAD_MS) return lost(null);
      ping();
      write(PING);
    });
  }

  function opened(): void {
    calm();
    openedAt = p.now();
    alive();
    ping();
    desk(() => on!.opened());
  }

  function heard(data: unknown): void {
    if (data === PONG) return alive();
    const m = saysOf(data);
    if (m !== null) desk(() => on!.heard(m));
  }

  function attempt(): void {
    const mine = (life = {});
    next = p.after(OPEN_MS, () => lost(null));
    void p.token
      .get()
      .then((pair) => {
        if (life !== mine) return;
        if (pair === null) return lost(null);
        socket = p.socket(url, { 'CF-Access-Client-Id': pair.id, 'CF-Access-Client-Secret': pair.secret }, {
          open: () => void (life === mine && opened()),
          message: (data) => void (life === mine && openedAt !== null && heard(data)),
          close: (code) => void (life === mine && lost(code)),
        });
      })
      // Not the error itself: it may hold the headers.
      .catch(() => void (life === mine && lost(null)));
  }

  return {
    start(its) {
      if (on !== null || closed) return;
      on = its;
      attempt();
    },
    send(m) {
      for (const part of partsOf(m)) {
        // Dropped: after an opening the desk says anew what counts.
        if (openedAt === null) return;
        write(JSON.stringify(part));
      }
    },
    async close() {
      closed = true;
      leave();
    },
  };
}

/** Node's own `WebSocket`. */
export const nodeSocket: SocketMaker = (url, headers, on) => {
  // Node takes the headers in an object here; the browser's types know only the protocols.
  const ws = new WebSocket(url, { headers } as unknown as string[]);
  ws.onopen = () => on.open();
  ws.onmessage = (e) => on.message(e.data);
  ws.onclose = (e) => on.close(e.code);
  return {
    send(text) {
      // Node drops without a word what is sent once a close has begun, and a close the other side does not finish
      // is never heard of.
      if (ws.readyState !== WebSocket.OPEN) throw new Error('the line is not open');
      ws.send(text);
    },
    close() {
      ws.onopen = ws.onmessage = ws.onclose = null;
      ws.close(1000);
    },
    unsent: () => ws.bufferedAmount,
  };
};
