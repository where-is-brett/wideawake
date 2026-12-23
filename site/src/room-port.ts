// What the live chat's routes may ask of the room that holds the open lines, and how the host's room is reached.

import type { Ticket } from './room-rules.ts';

/** `reply`: the finished reply, else null. */
export type SiteLine = { t: 'waiting' } | { t: 'stored'; chat: string; reply: string | null };

export interface RoomPort {
  /** Never throws. */
  tell(lines: SiteLine[]): Promise<void>;
  ticket(hash: string, t: Ticket): Promise<void>;
  phone(req: Request, hash: string, reader: string): Promise<Response>;
  mac(req: Request, until: number): Promise<Response>;
  /** Never throws. */
  endPhones(): Promise<void>;
}

/** The one protocol a phone's line speaks. */
export const LIVE_PROTOCOL = 'live-chat.v1';

interface RoomStub {
  tell(lines: SiteLine[]): Promise<void>;
  ticket(hash: string, t: Ticket): Promise<void>;
  endPhones(): Promise<void>;
  fetch(req: Request): Promise<Response>;
}

export interface RoomNamespace {
  idFromName(name: string): unknown;
  get(id: unknown): RoomStub;
}

// Not the browser's `Sec-WebSocket-Protocol`: it holds the ticket.
const SOCKET_HEADERS = ['Upgrade', 'Connection', 'Sec-WebSocket-Key', 'Sec-WebSocket-Version', 'Sec-WebSocket-Extensions'];

/** A new request for the room, so that nothing else of the caller's goes with it. */
function lineRequest(req: Request, own: Record<string, string>): Request {
  const headers = new Headers(own);
  for (const name of SOCKET_HEADERS) {
    const value = req.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Request('https://room.invalid/', { headers });
}

/** Only the error's name is logged: its message may hold what was said. */
export function logFailure(error: unknown): void {
  console.error('room failed', error instanceof Error ? error.name : 'unknown');
}

export async function logged(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    logFailure(error);
  }
}

const WAIT_MS = 3000;
/** A line the room opens must still reach the caller before the wait ends. */
const OPEN_BY_MS = WAIT_MS - 500;

/** The room's answer, or a `TimeoutError` after 3 seconds without one, so that no request waits on it for longer. */
async function inTime<T>(work: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const givenUp = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DOMException('no answer', 'TimeoutError')), WAIT_MS);
  });
  try {
    return await Promise.race([work(), givenUp]);
  } finally {
    clearTimeout(timer);
  }
}

export function roomOf(ns: RoomNamespace, project: string): RoomPort {
  const stub = (): RoomStub => ns.get(ns.idFromName(project));
  const fetch = (req: Request, own: Record<string, string>): Promise<Response> =>
    inTime(() => stub().fetch(lineRequest(req, { ...own, 'Room-By': String(Date.now() + OPEN_BY_MS) })));
  const endPhones = async (): Promise<void> => stub().endPhones();
  return {
    tell: (lines) => logged(() => inTime(() => stub().tell(lines))),
    ticket: (hash, t) => inTime(() => stub().ticket(hash, t)),
    phone: (req, hash, reader) => fetch(req, { 'Room-Kind': 'phone', 'Room-Ticket': hash, 'Room-Reader': reader }),
    mac: (req, until) => fetch(req, { 'Room-Kind': 'mac', 'Room-Until': String(until) }),
    // A stop must close the phones' lines, so a failed try has a second, within the one wait.
    endPhones: () => logged(() => inTime(() => endPhones().catch(endPhones))),
  };
}
