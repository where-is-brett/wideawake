// The types of one project's desk: what comes in as ports, what goes to the room, and the state a chat is in.

import type { Item } from '../../format/display.ts';
import type { CertificateRecords } from '../certificates.ts';
import type { Fetched } from './checked.ts';
import type { Offer } from './offer.ts';
import type { OwnRecord } from './record.ts';
import type { screener } from './screened.ts';
import type { CardLine, Waits } from './told.ts';

export interface Choice { model: string | null; effort: string | null }
/** `used`: the tokens of one message of the model, of the input what was written to its cache, read from it and sent anew. */
export type CopyNews = (n: { t: 'words'; text: string } | { t: 'used'; written: number; read: number; fresh: number; out: number } | { t: 'finished' } | { t: 'ended'; why: 'crash' | 'signed-out' | 'used-up'; until: string | null }) => void;
/** `end`: what it returns settles when the process is gone; nothing where it is gone already. */
export interface Copy { say(text: string): void; end(): void | Promise<void> }
/** `soon`: a check of the program is under way. `no`: no copy can be started. */
export type Ready = 'yes' | 'soon' | 'no';
/**
 * `start` throws where `ready` is not `yes`, and where the lead's folder allows no copy: `ready` is then `no` for a
 * while. With `look` it asks the same of the folder now, so that no message is read for a start that will be refused.
 */
export interface CopyPort { start(chat: string, choice: Choice, on: CopyNews): Copy; ready(look?: boolean): Ready }
export type Sent = 'taken' | 'refused' | 'later';
export interface Reply { id: string; chat: string; text: string; answers: string[]; card: null | ({ id: string } & Offer) }
/** Each call settles, in at most 60 seconds: the port sees to that. The desk waits for it and sets no limit of its own. */
export interface SitePort {
  waiting(): Promise<Fetched>;
  read(ids: string[]): Promise<{ read: string[]; stopped: string[] }>;
  reply(r: Reply): Promise<Sent>;
  stopped(m: { id: string; again: string | null }[], reason: string): Promise<Sent>;
}
export type RoomSays = { t: 'waiting' } | { t: 'again'; chat: string; reply: string } | { t: 'typing'; chat: string } | { t: 'stop'; chat: string };
export type ModelState = { ok: true } | { ok: false; why: 'signed-out' | 'used-up' | 'other'; until: string | null };
export type MacSays =
  | { t: 'start'; chat: string; reply: string }
  | { t: 'words'; chat: string; reply: string; at: number; text: string }
  | { t: 'stopped'; chat: string; reply: string; why: 'stop' | 'time' | 'error' | 'screen' | 'long' }
  | { t: 'state'; lead: boolean; model: ModelState; line: string[] };
/**
 * `could`: whether `take` would give one now, or end a quiet copy for it; it takes and ends nothing. A no from either
 * gives the desk a place in line. `free`: the slot stays taken until `gone` settles.
 */
export interface Slots { could(): boolean; take(): boolean; free(gone?: void | Promise<void>): void }
export interface LinePort { send(m: MacSays): void }
export interface DeskParts {
  project: string; timeZone: string;
  now(): number;
  ticks(): number;
  /** Settles after `ms`. */
  sleep(ms: number): Promise<void>;
  /** An id in the form the record and the site take: `ANSWER_ID_RE`, 26 digits and capital letters without I, L, O and U. */
  newId(): string;
  record: OwnRecord; site: SitePort; line: LinePort; copies: CopyPort;
  /** Settles in at most 60 seconds, as a call of `site` does. */
  records(): Promise<CertificateRecords | null>;
  told(chat: string): { item: Item | null; waiting: Waits[]; cards: CardLine[]; keepOut: string[] };
  lead(): { model: string | null } | null;
  choices: { models: string[]; efforts: string[] };
  /** The Mac's own key values, asked at each reply; in memory only, never in a log. */
  own(): readonly string[];
  slots: Slots;
  log(line: string): void;
  /** Something was thrown in a step that nobody outside waits for. Its chat may stand still for good: the desk is to be closed. */
  failed(error: unknown): void;
  /** The day's most of cold starts; 20 where it is left out, and never more. */
  coldStarts?: number;
}
export interface Desk {
  heard(m: RoomSays): void;
  opened(): void;
  look(): void;
  leadChanged(): void;
  quietFor(): number | null;
  giveWay(): void;
  /** A reply is being written, or was finished less than a minute ago and the site has not taken it. */
  busy(): boolean;
  close(): Promise<void>;
}

// --- the state of a chat

export type Msg = { id: string; again: string | null };
/**
 * A slot, and the copy in it. `life` is renewed with each copy, so that news of an earlier one is known. `gone`: an
 * earlier copy of this seat has been ended and is not yet gone. `cold`: the day of this copy's `cold` line, until its
 * first count.
 */
export interface Seat { copy: Copy | null; life: object | null; gone: Promise<void> | null; cold: string | null; choice: Choice; leadModel: string | null; stale: boolean; quietAt: number; mark: string; told: Map<string, string> }
/** `out`: what the screen has let through, of which `sent` has left for the phones. `fed`: how much the screen has had. */
export interface Run { id: string; msgs: Msg[]; said: boolean; raw: string; fed: number; screen: ReturnType<typeof screener>; out: string; sent: number; sentAt: number; wordAt: number; began: number }
/** Something the site has yet to take. */
export interface Due { msgs: Msg[]; tries: number; due: number; busy: boolean }
/**
 * `from`: since when the reply is finished. `asked`: it was sent to the phones again while it waited for the site.
 * `stored`: the site has it and the end of its messages is recorded; it is posted once more only for the site to tell
 * the phones so.
 */
export type Box = Due & { reply: Reply; from: number; asked: boolean; stored: boolean };
export type Mark = Due & { reason: 'stop' | 'time' };

/** A chat that is in none of these is idle. A chat in `failed` is left alone until the next signal. */
export type State =
  | { t: 'idle' | 'failed'; seat: null }
  | { t: 'quiet'; seat: Seat }
  | { t: 'line'; seat: Seat | null; msgs: Msg[] }
  // Without a seat where the message is to get the fixed reply.
  | { t: 'reading'; seat: Seat | null; msgs: Msg[] }
  | { t: 'answering'; seat: Seat; run: Run }
  | { t: 'sending'; seat: Seat | null; box: Box }
  | { t: 'marking'; seat: Seat | null; mark: Mark };
export type StateIn<T extends State['t']> = Extract<State, { t: T }>;
