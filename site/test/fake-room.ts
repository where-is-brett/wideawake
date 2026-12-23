// A made-up host for the room: lines that keep what they were sent, a clock and a shelf.

import { RoomRules } from '../src/room-rules.ts';
import type { Line, MacNote, PhoneNote, RoomHost, Shelf } from '../src/room-rules.ts';
import type { RoomPort } from '../src/room-port.ts';

export const T0 = Date.parse('2026-01-05T10:00:00.000Z');
export const HOUR = 60 * 60 * 1000;
export const iso = (ms: number): string => new Date(ms).toISOString();

export class FakeLine<N extends { until: number }> implements Line<N> {
  sent: string[] = [];
  /** `until`: what the line's note said when the room closed it. */
  closes: { code: number; until: number }[] = [];
  ping: number | null = null;
  #note: string;
  constructor(note: N) {
    this.#note = JSON.stringify(note);
  }
  send(text: string): void {
    this.sent.push(text);
  }
  close(code: number, _why: string): void {
    this.closes.push({ code, until: this.note().until });
  }
  note(): N {
    return JSON.parse(this.#note);
  }
  keep(n: N): void {
    this.#note = JSON.stringify(n);
  }
  pinged(): number | null {
    return this.ping;
  }
  got(): any[] {
    return this.sent.map((s) => JSON.parse(s));
  }
  codes(): number[] {
    return this.closes.map((c) => c.code);
  }
  clear(): void {
    this.sent.length = 0;
  }
}

/** A new object over the socket each time, as a host may give after a sleep. */
function handOut<N>(socket: Line<N>): Line<N> {
  return {
    send: (text) => socket.send(text),
    close: (code, why) => socket.close(code, why),
    note: () => socket.note(),
    keep: (n) => socket.keep(n),
    pinged: () => socket.pinged(),
  };
}

export class FakeShelf implements Shelf {
  kept = new Map<string, string>();
  async get<T>(key: string): Promise<T | undefined> {
    const v = this.kept.get(key);
    return v === undefined ? undefined : JSON.parse(v);
  }
  async put(key: string, value: unknown): Promise<void> {
    this.kept.set(key, JSON.stringify(value));
  }
  async delete(key: string): Promise<boolean> {
    return this.kept.delete(key);
  }
  async list(prefix: string): Promise<Map<string, unknown>> {
    return new Map([...this.kept].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, JSON.parse(v)]));
  }
}

export class FakeRoom {
  time = T0;
  /** A closed line stays listed, as it may on the host. */
  phones: FakeLine<PhoneNote>[] = [];
  macs: FakeLine<MacNote>[] = [];
  /** The host gives lines in any order. */
  newestFirst = false;
  shelf = new FakeShelf();
  host: RoomHost = {
    now: () => this.time,
    phones: () => (this.newestFirst ? [...this.phones].reverse() : this.phones).map((l) => handOut(l)),
    macs: () => (this.newestFirst ? [...this.macs].reverse() : this.macs).map((l) => handOut(l)),
    shelf: this.shelf,
  };
  rules = new RoomRules(this.host);
  #opened = 0;

  pass(ms: number): void {
    this.time += ms;
  }
  /** The host slept: only the lines, their notes and the shelf are left. */
  forget(): void {
    this.rules = new RoomRules(this.host);
  }
  async phone(over: Partial<PhoneNote> = {}): Promise<FakeLine<PhoneNote>> {
    const line = new FakeLine<PhoneNote>({ reader: 'reader-one', until: this.time + 12 * HOUR, typed: [], ...over });
    this.phones.push(line);
    await this.rules.phoneJoined(handOut(line));
    return line;
  }
  async mac(over: Partial<MacNote> = {}): Promise<FakeLine<MacNote>> {
    const id = String(++this.#opened).padStart(36, '0');
    const line = new FakeLine<MacNote>({ id, until: this.time + HOUR, openedAt: this.time, changes: [], state: null, running: [], left: [], ...over });
    this.macs.push(line);
    await this.rules.macJoined(handOut(line));
    return line;
  }
  /** The Mac's side closed the line. It is still listed while the room is told. */
  async gone(line: FakeLine<MacNote>): Promise<void> {
    await this.rules.macClosed(handOut(line));
    this.macs.splice(this.macs.indexOf(line), 1);
  }
  fromPhone(line: FakeLine<PhoneNote>, m: object): Promise<void> {
    return this.rules.fromPhone(handOut(line), JSON.stringify(m));
  }
  fromMac(line: FakeLine<MacNote>, m: object): Promise<void> {
    return this.rules.fromMac(handOut(line), JSON.stringify(m));
  }
}

/** A line that opened. Node's own `Response` may refuse the status 101, so this stands in for the host's. */
export const switched = (): Response => ({ status: 101 }) as unknown as Response;

/** One project's room as the routes meet it, over the real rules. `calls` holds everything it was asked. */
export function makeRoom(now?: () => number) {
  const fake = new FakeRoom();
  if (now) fake.host.now = now;
  const calls: { name: keyof RoomPort; args: unknown[] }[] = [];
  const port: RoomPort = {
    async tell(lines) {
      calls.push({ name: 'tell', args: [lines] });
      for (const m of lines) await fake.rules.tell(m);
    },
    async ticket(hash, t) {
      calls.push({ name: 'ticket', args: [hash, t] });
      await fake.rules.addTicket(hash, t);
    },
    async phone(req, hash, reader) {
      calls.push({ name: 'phone', args: [req, hash, reader] });
      const t = await fake.rules.takeTicket(hash, reader);
      if (t === null) return new Response(null, { status: 403 });
      await fake.phone({ reader: t.reader, until: t.until });
      return switched();
    },
    async mac(req, until) {
      calls.push({ name: 'mac', args: [req, until] });
      await fake.mac({ until, openedAt: fake.host.now() });
      return switched();
    },
    async endPhones() {
      calls.push({ name: 'endPhones', args: [] });
      await fake.rules.endPhones();
    },
  };
  return { fake, port, calls };
}
