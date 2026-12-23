// The room at the host: its sockets become the rules' lines. The rules are all in room-rules.ts.

import { LIVE_PROTOCOL, logFailure, logged } from './room-port.ts';
import type { SiteLine } from './room-port.ts';
import { RoomRules } from './room-rules.ts';
import type { Line, MacNote, PhoneNote, Shelf, Ticket } from './room-rules.ts';

export interface HostSocket {
  send(text: string): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

export interface HostState {
  acceptWebSocket(ws: HostSocket, tags: string[]): void;
  getWebSockets(tag: string): HostSocket[];
  setWebSocketAutoResponse(pair: unknown): void;
  getWebSocketAutoResponseTimestamp(ws: HostSocket): Date | null;
  storage: {
    get<T>(key: string): Promise<T | undefined>;
    put(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<boolean>;
    list(options: { prefix: string }): Promise<Map<string, unknown>>;
  };
}

/** The host's own globals. */
export interface HostParts {
  pair(): { client: unknown; server: HostSocket };
  pong(): unknown;
  upgrade(client: unknown, protocol: string | null): Response;
}

export type HostBase = new (ctx: HostState, env: unknown) => object;

export interface RoomObject {
  fetch(req: Request): Promise<Response>;
  webSocketMessage(ws: HostSocket, data: string | ArrayBuffer): Promise<void>;
  webSocketClose(ws: HostSocket): Promise<void>;
  webSocketError(ws: HostSocket): Promise<void>;
  tell(lines: SiteLine[]): Promise<void>;
  ticket(hash: string, t: Ticket): Promise<void>;
  endPhones(): Promise<void>;
}

export type HostClass = new (ctx: HostState, env: unknown) => RoomObject;

type Kind = 'phone' | 'mac';
/** `by`: until when the caller waits for the line. */
type Asked = { by: number } & ({ kind: 'phone'; hash: string; reader: string } | { kind: 'mac'; until: number });

const HASH_RE = /^[A-Za-z0-9_-]{43}$/;
const READER_RE = /^[a-z][a-z0-9-]{0,23}$/;
const TIME_RE = /^\d{1,15}$/;

const refuse = (status: number): Response => new Response(null, { status });

function askedOf(req: Request): Asked | null {
  const kind = req.headers.get('Room-Kind');
  const by = req.headers.get('Room-By') ?? '';
  if (!TIME_RE.test(by)) return null;
  if (kind === 'phone') {
    const hash = req.headers.get('Room-Ticket') ?? '';
    const reader = req.headers.get('Room-Reader') ?? '';
    return HASH_RE.test(hash) && READER_RE.test(reader) ? { by: Number(by), kind, hash, reader } : null;
  }
  const until = req.headers.get('Room-Until') ?? '';
  return kind === 'mac' && TIME_RE.test(until) ? { by: Number(by), kind, until: Number(until) } : null;
}

/** For a socket that has gone, which the host refuses to act on. */
function ignoringRefusal(act: () => void): void {
  try {
    act();
  } catch {
    // Nothing is left to tell it.
  }
}

function lineOf<N>(ctx: HostState, ws: HostSocket): Line<N> {
  return {
    send: (text) => ignoringRefusal(() => ws.send(text)),
    close: (code, why) =>
      ignoringRefusal(() => {
        try {
          ws.close(code, why);
        } catch {
          // The host refuses some codes, and the line must still end.
          ws.close();
        }
      }),
    note: () => ws.deserializeAttachment() as N,
    keep: (note) => ignoringRefusal(() => ws.serializeAttachment(note)),
    pinged: () => ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? null,
  };
}

/** A socket with no note was never fully opened, and is no line. */
const linesOf = <N>(ctx: HostState, kind: Kind): Line<N>[] =>
  ctx
    .getWebSockets(kind)
    .filter((ws) => ws.deserializeAttachment() !== null)
    .map((ws) => lineOf<N>(ctx, ws));

function abandon(ws: HostSocket): void {
  ignoringRefusal(() => ws.serializeAttachment(null));
  ignoringRefusal(() => ws.close(1011, 'not opened'));
}

const shelfOf = ({ storage }: HostState): Shelf => ({
  get: (key) => storage.get(key),
  put: (key, value) => storage.put(key, value),
  delete: (key) => storage.delete(key),
  list: (prefix) => storage.list({ prefix }),
});

export function roomClass(Base: HostBase, parts: HostParts): HostClass {
  return class extends Base implements RoomObject {
    #ctx: HostState;
    #rules: RoomRules;

    constructor(ctx: HostState, env: unknown) {
      super(ctx, env);
      this.#ctx = ctx;
      this.#rules = new RoomRules({
        now: () => Date.now(),
        phones: () => linesOf<PhoneNote>(ctx, 'phone'),
        macs: () => linesOf<MacNote>(ctx, 'mac'),
        shelf: shelfOf(ctx),
      });
      ctx.setWebSocketAutoResponse(parts.pong());
    }

    async fetch(req: Request): Promise<Response> {
      if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return refuse(426);
      const asked = askedOf(req);
      if (asked === null) return refuse(403);
      try {
        return asked.kind === 'phone' ? await this.#openPhone(asked.by, asked.hash, asked.reader) : await this.#openMac(asked.by, asked.until);
      } catch (error) {
        logFailure(error);
        return refuse(500);
      }
    }

    async #openPhone(by: number, hash: string, reader: string): Promise<Response> {
      const ticket = await this.#rules.takeTicket(hash, reader);
      if (ticket === null) return refuse(403);
      const note: PhoneNote = { reader: ticket.reader, until: ticket.until, typed: [] };
      return this.#open(by, 'phone', note, (line) => this.#rules.phoneJoined(line), LIVE_PROTOCOL);
    }

    #openMac(by: number, until: number): Promise<Response> {
      const note: MacNote = { id: crypto.randomUUID(), until, openedAt: Date.now(), changes: [], state: null, running: [], left: [] };
      return this.#open(by, 'mac', note, (line) => this.#rules.macJoined(line), null);
    }

    async #open<N>(by: number, kind: Kind, note: N, join: (line: Line<N>) => Promise<void>, protocol: string | null): Promise<Response> {
      // The caller has been told there is no room: a line opened now would be nobody's, and a Mac's would close the working one.
      if (Date.now() > by) return refuse(503);
      const { client, server } = parts.pair();
      this.#ctx.acceptWebSocket(server, [kind]);
      try {
        // Not through the line, which would pass over a refusal.
        server.serializeAttachment(note);
        await join(lineOf<N>(this.#ctx, server));
        return parts.upgrade(client, protocol);
      } catch (error) {
        abandon(server);
        throw error;
      }
    }

    async webSocketMessage(ws: HostSocket, data: string | ArrayBuffer): Promise<void> {
      await this.#event(
        ws,
        (line) => this.#rules.fromMac(line, data),
        (line) => this.#rules.fromPhone(line, data),
      );
    }

    async webSocketClose(ws: HostSocket): Promise<void> {
      await this.#gone(ws);
    }

    async webSocketError(ws: HostSocket): Promise<void> {
      await this.#gone(ws);
    }

    async #gone(ws: HostSocket): Promise<void> {
      await this.#event(
        ws,
        (line) => this.#rules.macClosed(line),
        async () => {},
      );
      // With no code: the one the line ended with may be one that nobody may send.
      ignoringRefusal(() => ws.close());
    }

    /** By the note, not by the object: the host may hand one socket over as different ones. */
    async #event(ws: HostSocket, mac: (line: Line<MacNote>) => Promise<void>, phone: (line: Line<PhoneNote>) => Promise<void>): Promise<void> {
      await logged(async () => {
        const note = ws.deserializeAttachment() as object | null;
        if (note === null) return;
        await ('openedAt' in note ? mac(lineOf<MacNote>(this.#ctx, ws)) : phone(lineOf<PhoneNote>(this.#ctx, ws)));
      });
    }

    async tell(lines: SiteLine[]): Promise<void> {
      for (const line of lines) await logged(() => this.#rules.tell(line));
    }

    async ticket(hash: string, t: Ticket): Promise<void> {
      await this.#rules.addTicket(hash, t);
    }

    async endPhones(): Promise<void> {
      await this.#rules.endPhones();
    }
  };
}
