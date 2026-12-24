// The rules of a room: the open lines of one project, through which a reply's words pass from
// the owner's Mac to the owner's phones while they are written.

import { ANSWER_ID_RE } from '../../format/contract.js';
import { ITEM_ID_RE, LIVE_REPLY_MAX, RUNNING_CHAT } from '../../format/live-message.js';
import { screenReply } from '../../format/screen-reply.ts';
import type { SiteLine } from './room-port.ts';

export interface Line<N> {
  send(text: string): void;
  close(code: number, why: string): void;
  note(): N;
  keep(n: N): void;
  pinged(): number | null;
}
export interface PhoneNote {
  reader: string;
  until: number;
  /** The chats this line was heard typing in within the last 20 seconds, and when. */
  typed: { chat: string; at: number }[];
}
export interface MacNote {
  /** Given by the host when the line opens. One line may be handed over as different objects. */
  id: string;
  until: number;
  openedAt: number;
  changes: number[];
  state: MacState | null;
  running: OfReply[];
  /** What ran on the lines before this one and has not been heard of since. */
  left: OfReply[];
}
export interface MacState {
  lead: boolean;
  model: { ok: true } | { ok: false; why: 'signed-out' | 'used-up' | 'other'; until: string | null };
  line: string[];
}
export interface Shelf {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
  list(prefix: string): Promise<Map<string, unknown>>;
}
export interface RoomHost {
  now(): number;
  phones(): Line<PhoneNote>[];
  macs(): Line<MacNote>[];
  shelf: Shelf;
}
/** `until`: the end of the line the ticket opens. */
export interface Ticket {
  reader: string;
  until: number;
}

const FRAME_MAX = 16_384;
const TICKET_MS = 30_000;
const HERE_MS = 75_000;
const TYPING_MS = 20_000;
/** So that a phone's note stays small. */
const TYPED_KEPT = 20;
const CHANGES_MS = 10 * 60_000;
const CHANGES_KEPT = 10;
const CHANGES_CALM = 3;
const RUNNING_MAX = 10;
const IN_LINE_MAX = 50;
/** How much of what came before is screened again with a new piece; more where white space is further back. */
const LOOK_BACK = 400;
const LOOK_BACK_MAX = 800;

const TICKETS = 'ticket:';
const MAC_CLOSED = 'mac-closed';

type KeptTicket = Ticket & { good: number };
/** What is kept of the last Mac's line: when the Mac was last known there, its changes and what it left unfinished. */
type MacGone = { since: number; changes: number[]; left: OfReply[] };
type Why = 'stop' | 'time' | 'error' | 'screen' | 'long';
type OfReply = { chat: string; reply: string };
type Words = OfReply & { t: 'words'; at: number; text: string };
type MacSays = (OfReply & { t: 'start' }) | Words | (OfReply & { t: 'stopped'; why: Why }) | ({ t: 'state' } & MacState);
type PhoneSays = { t: 'typing'; chat: string } | { t: 'stop'; chat: string } | { t: 'look' };
type MacHere = { t: 'mac'; here: boolean; since: string | null; two: boolean };
type ToPhone = MacHere | Exclude<MacSays, { t: 'state' }> | ({ t: 'state' } & MacState) | Extract<SiteLine, { t: 'stored' }>;
type ToMac = { t: 'waiting' } | (OfReply & { t: 'again' }) | Exclude<PhoneSays, { t: 'look' }>;

type Check = (v: unknown) => boolean;
type Shape = Record<string, Check>;

const oneOf = (...values: unknown[]): Check => (v) => values.includes(v);
const matches = (re: RegExp): Check => (v) => typeof v === 'string' && re.test(v);
const isChat: Check = (v) => v === RUNNING_CHAT || matches(ITEM_ID_RE)(v);
const isReply = matches(ANSWER_ID_RE);
const isAt: Check = (v) => Number.isSafeInteger(v) && (v as number) >= 0;
const isText: Check = (v) => typeof v === 'string' && v.length > 0;
const isTime: Check = (v) => {
  if (typeof v !== 'string') return false;
  const ms = Date.parse(v);
  return !Number.isNaN(ms) && new Date(ms).toISOString() === v;
};
const isShaped = (v: unknown, shape: Shape): boolean => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const keys = Object.keys(shape);
  return Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k) && shape[k]!((v as Record<string, unknown>)[k]));
};
const isModel: Check = (v) =>
  isShaped(v, { ok: oneOf(true) }) || isShaped(v, { ok: oneOf(false), why: oneOf('signed-out', 'used-up', 'other'), until: (u) => u === null || isTime(u) });
const isInLine: Check = (v) => Array.isArray(v) && v.length <= IN_LINE_MAX && Array.from(v).every(isChat);

const OF_REPLY: Shape = { chat: isChat, reply: isReply };
const MAC_SAYS: Record<string, Shape> = {
  start: OF_REPLY,
  words: { ...OF_REPLY, at: isAt, text: isText },
  stopped: { ...OF_REPLY, why: oneOf('stop', 'time', 'error', 'screen', 'long') },
  state: { lead: oneOf(true, false), model: isModel, line: isInLine },
};
const PHONE_SAYS: Record<string, Shape> = {
  typing: { chat: isChat },
  stop: { chat: isChat },
  look: {},
};

/** The message, or null if it is not one of these. It holds checked values only, so what is passed on holds nothing else. */
function read<M>(data: string, says: Record<string, Shape>): M | null {
  let v: unknown;
  try {
    v = JSON.parse(data);
  } catch {
    return null;
  }
  const t = (v as { t?: unknown } | null)?.t;
  if (typeof t !== 'string' || !Object.hasOwn(says, t)) return null;
  const shape: Shape = { t: oneOf(t), ...says[t] };
  return isShaped(v, shape) ? (v as M) : null;
}

/**
 * What is screened in front of a new piece. It begins behind white space, so that no half of a form stands at its front:
 * the last white space that leaves LOOK_BACK characters or more, and LOOK_BACK_MAX at most. Where there is none, the
 * last LOOK_BACK characters, without the digits and dashes at their front: cut inside a date, what is left of it reads as
 * a phone number. The whole date was screened when it came.
 */
function lookBack(before: string): string {
  if (before.length <= LOOK_BACK) return before;
  const first = Math.max(0, before.length - LOOK_BACK_MAX - 1);
  for (let at = before.length - LOOK_BACK - 1; at >= first; at--) if (/\s/.test(before.charAt(at))) return before.slice(at + 1);
  return before.slice(-LOOK_BACK).replace(/^[\d-]+/, '');
}

/** What a line leaves unfinished, the newest last. */
const unfinished = ({ left, running }: MacNote): OfReply[] => [...left, ...running].slice(-RUNNING_MAX);
const without = (replies: OfReply[], reply: string): OfReply[] => replies.filter((r) => r.reply !== reply);

export class RoomRules {
  #host: RoomHost;
  /** The text of each running reply. A reply that runs and is not here has lost its text. */
  #texts = new Map<string, string>();
  /** The replies the Mac was asked to send again. */
  #asked = new Set<string>();
  /** Of a Mac's line the room closed, until the call that closed it has ended. */
  #macShut: MacGone | null = null;

  constructor(host: RoomHost) {
    this.#host = host;
  }

  async addTicket(hash: string, t: Ticket): Promise<void> {
    const { shelf } = this.#host;
    const now = this.#host.now();
    for (const [key, kept] of await shelf.list(TICKETS)) if ((kept as KeptTicket).good < now) await shelf.delete(key);
    await shelf.put(TICKETS + hash, { reader: t.reader, until: t.until, good: now + TICKET_MS });
  }

  async takeTicket(hash: string, reader: string): Promise<Ticket | null> {
    const { shelf } = this.#host;
    const kept = await shelf.get<KeptTicket>(TICKETS + hash);
    if (!kept || kept.reader !== reader) return null;
    // Of two takers who both read it, only one deletes it.
    if (!(await shelf.delete(TICKETS + hash))) return null;
    return kept.good < this.#host.now() ? null : { reader: kept.reader, until: kept.until };
  }

  phoneJoined(line: Line<PhoneNote>): Promise<void> {
    return this.#thenTellShut(async () => {
      await this.#tellStanding(line);
      const mac = this.#mac();
      for (const { chat, reply } of mac?.note().running ?? []) {
        const text = this.#texts.get(reply);
        if (text === undefined) {
          this.#askAgain(mac!, chat, reply);
          continue;
        }
        this.#send(line, { t: 'start', chat, reply });
        if (text) this.#send(line, { t: 'words', chat, reply, at: 0, text });
      }
    });
  }

  macJoined(line: Line<MacNote>): Promise<void> {
    return this.#thenTellShut(async () => {
      const now = this.#host.now();
      const { id } = line.note();
      const older = this.#host.macs().filter((other) => other.note().id !== id && this.#open(other));
      // With no line to take over, what the last one left is taken up.
      const gone = older.length ? null : await this.#lastGone();
      const changes = older.length ? older.flatMap((other) => [...other.note().changes, now]) : (gone?.changes ?? []);
      const left = older.length ? older.flatMap((other) => unfinished(other.note())) : (gone?.left ?? []);
      for (const other of older) this.#shut(other, 4000, 'replaced');
      line.keep({
        ...line.note(),
        changes: changes.filter((at) => now - at <= CHANGES_MS).slice(-CHANGES_KEPT),
        left: left.slice(-RUNNING_MAX),
      });
      this.#texts.clear();
      this.#asked.clear();
      await this.#tellMacNews();
    });
  }

  fromPhone(line: Line<PhoneNote>, data: string | ArrayBuffer): Promise<void> {
    return this.#thenTellShut(async () => {
      const said = this.#take<PhoneNote, PhoneSays>(line, data, PHONE_SAYS);
      if (!said) return;
      if (said.t === 'look') return this.#tellStanding(line);
      const mac = this.#mac();
      if (!mac) return;
      if (said.t === 'typing' && !this.#heardTyping(line, said.chat)) return;
      this.#send(mac, said);
    });
  }

  fromMac(line: Line<MacNote>, data: string | ArrayBuffer): Promise<void> {
    return this.#thenTellShut(() => {
      const said = this.#take<MacNote, MacSays>(line, data, MAC_SAYS);
      if (!said) return;
      if (said.t === 'state') {
        const { t: _, ...state } = said;
        this.#endLeft(line);
        line.keep({ ...line.note(), state });
        return this.#toPhones(said);
      }
      const note = line.note();
      const running = note.running.find((r) => r.reply === said.reply);
      if (running && running.chat !== said.chat) return;
      if (said.t === 'start') return this.#start(line, said, running !== undefined);
      if (said.t === 'words') return running && this.#words(line, said);
      // The reply may be one a line before this one was writing.
      if (!running && !note.left.some((r) => r.reply === said.reply && r.chat === said.chat)) return;
      this.#end(line, said.reply);
      this.#toPhones(said);
    });
  }

  macClosed(line: Line<MacNote>): Promise<void> {
    return this.#thenTellShut(async () => {
      const note = line.note();
      // The room closed it, and has said so if there was something to say.
      if (note.until === 0) return;
      const gone = this.#goneOf(line);
      // The line may still be listed while this is told.
      line.keep({ ...note, until: 0 });
      if (!this.#mac()) await this.#host.shelf.put(MAC_CLOSED, gone);
      await this.#tellMacNews();
    });
  }

  tell(m: SiteLine): Promise<void> {
    return this.#thenTellShut(async () => {
      if (m.t === 'waiting') {
        for (const mac of this.#host.macs()) this.#send(mac, { t: 'waiting' });
        return;
      }
      if (m.reply !== null) {
        const mac = this.#mac();
        if (mac) this.#end(mac, m.reply);
        else await this.#endAway(m.reply);
      }
      this.#toPhones({ t: 'stored', chat: m.chat, reply: m.reply });
    });
  }

  async endPhones(): Promise<void> {
    for (const line of this.#host.phones()) if (this.#open(line)) this.#shut(line, 4001, 'ended');
    const { shelf } = this.#host;
    for (const key of (await shelf.list(TICKETS)).keys()) await shelf.delete(key);
  }

  /** Whether the line is not past its end. One that has just passed it is closed here. */
  #open<N extends { until: number }>(line: Line<N>): boolean {
    const { until } = line.note();
    if (until >= this.#host.now()) return true;
    // 0 marks a line the room has closed already.
    if (until !== 0) this.#shut(line, 4001, 'ended');
    return false;
  }

  #shut<N extends { until: number }>(line: Line<N>, code: number, why: string): void {
    const note = line.note();
    // Read before the close, which may take the last ping with it.
    if ('openedAt' in (note as object)) this.#macShut = this.#goneOf(line as unknown as Line<MacNote>);
    // A closed line may still be listed, also after a sleep, so its note says it is over.
    line.keep({ ...note, until: 0 });
    line.close(code, why);
  }

  /** Runs one call, then tells the phones if it made the room close the Mac's line and no other is open. */
  async #thenTellShut(work: () => void | Promise<void>): Promise<void> {
    await work();
    const shut = this.#macShut;
    if (shut === null) return;
    const gone = !this.#mac();
    if (gone) await this.#host.shelf.put(MAC_CLOSED, shut);
    this.#macShut = null;
    if (gone) await this.#tellMacNews();
  }

  /** When the Mac was last known there: now, unless its last ping and its opening are 75 seconds old or more. */
  #lastThere(line: Line<MacNote>, now: number): number {
    const sign = Math.max(line.pinged() ?? 0, line.note().openedAt);
    return now - sign < HERE_MS ? now : sign;
  }

  #goneOf(line: Line<MacNote>): MacGone {
    const note = line.note();
    return { since: this.#lastThere(line, this.#host.now()), changes: note.changes, left: unfinished(note) };
  }

  /** Of the last Mac's line, while none is open. A line closed in this very call is not on the shelf yet. */
  async #lastGone(): Promise<MacGone | undefined> {
    return this.#macShut ?? (await this.#host.shelf.get<MacGone>(MAC_CLOSED));
  }

  /** Everything that comes in passes here. */
  #take<N extends { until: number }, M>(line: Line<N>, data: string | ArrayBuffer, says: Record<string, Shape>): M | null {
    if (!this.#open(line)) return null;
    if (typeof data !== 'string') {
      this.#shut(line, 1003, 'not text');
      return null;
    }
    if (new TextEncoder().encode(data).length > FRAME_MAX) {
      this.#shut(line, 1009, 'too large');
      return null;
    }
    const said = read<M>(data, says);
    if (!said) this.#shut(line, 1008, 'not a message');
    return said;
  }

  /** Everything that goes out passes here. */
  #send(line: Line<{ until: number }>, m: ToPhone | ToMac): void {
    if (this.#open(line)) line.send(JSON.stringify(m));
  }

  #toPhones(m: ToPhone): void {
    for (const line of this.#host.phones()) this.#send(line, m);
  }

  #mac(): Line<MacNote> | undefined {
    return this.#host.macs().find((line) => this.#open(line));
  }

  async #macHere(): Promise<MacHere> {
    const now = this.#host.now();
    const line = this.#mac();
    if (!line) {
      const gone = await this.#lastGone();
      return { t: 'mac', here: false, since: gone ? new Date(gone.since).toISOString() : null, two: false };
    }
    const since = this.#lastThere(line, now);
    const here = since === now;
    const two = line.note().changes.filter((at) => now - at <= CHANGES_MS).length > CHANGES_CALM;
    return { t: 'mac', here, since: here ? null : new Date(since).toISOString(), two };
  }

  async #tellMacNews(): Promise<void> {
    this.#toPhones(await this.#macHere());
  }

  async #tellStanding(line: Line<PhoneNote>): Promise<void> {
    this.#send(line, await this.#macHere());
    const state = this.#mac()?.note().state;
    if (state) this.#send(line, { t: 'state', ...state });
  }

  /** Whether this typing is passed on: not again in the same chat within 20 seconds. */
  #heardTyping(line: Line<PhoneNote>, chat: string): boolean {
    const now = this.#host.now();
    const note = line.note();
    const recent = note.typed.filter((t) => now - t.at < TYPING_MS);
    if (recent.some((t) => t.chat === chat)) return false;
    line.keep({ ...note, typed: [...recent, { chat, at: now }].slice(-TYPED_KEPT) });
    return true;
  }

  #start(line: Line<MacNote>, said: MacSays & { t: 'start' }, running: boolean): void {
    const note = line.note();
    if (!running && note.running.length >= RUNNING_MAX) return;
    const left = without(note.left, said.reply);
    line.keep({ ...note, left, running: running ? note.running : [...note.running, { chat: said.chat, reply: said.reply }] });
    this.#texts.set(said.reply, '');
    this.#asked.delete(said.reply);
    this.#toPhones(said);
  }

  /** The program that wrote these is gone, and the new one answers under another id. */
  #endLeft(line: Line<MacNote>): void {
    const note = line.note();
    for (const { chat, reply } of note.left) this.#toPhones({ t: 'stopped', chat, reply, why: 'error' });
    line.keep({ ...note, left: [] });
  }

  /** A reply stored while no Mac's line is open. */
  async #endAway(reply: string): Promise<void> {
    const gone = await this.#lastGone();
    if (!gone) return;
    const kept = { ...gone, left: without(gone.left, reply) };
    if (this.#macShut) this.#macShut = kept;
    else await this.#host.shelf.put(MAC_CLOSED, kept);
  }

  #words(line: Line<MacNote>, said: Words): void {
    const { chat, reply, at, text } = said;
    const held = this.#texts.get(reply);
    if (at !== (held?.length ?? 0)) {
      this.#texts.delete(reply);
      return this.#askAgain(line, chat, reply);
    }
    if (held === undefined) {
      this.#asked.delete(reply);
      this.#toPhones({ t: 'start', chat, reply });
    }
    const before = held ?? '';
    const why = before.length + text.length > LIVE_REPLY_MAX ? 'long' : screenReply(lookBack(before) + text) ? 'screen' : null;
    if (why) {
      this.#end(line, reply);
      return this.#toPhones({ t: 'stopped', chat, reply, why });
    }
    this.#texts.set(reply, before + text);
    this.#toPhones(said);
  }

  #askAgain(mac: Line<MacNote>, chat: string, reply: string): void {
    if (this.#asked.has(reply)) return;
    this.#asked.add(reply);
    this.#send(mac, { t: 'again', chat, reply });
  }

  #end(mac: Line<MacNote>, reply: string): void {
    const note = mac.note();
    mac.keep({ ...note, running: without(note.running, reply), left: without(note.left, reply) });
    this.#texts.delete(reply);
    this.#asked.delete(reply);
  }
}
