// The routes of the live chat. The owner's: send a signed message, ask again for a stopped one, read a chat, send a
// signed card, open the phone's line. The Mac's: what waits, mark as read, store a reply, mark as stopped, move a card,
// open the Mac's line.

import {
  ANSWER_ID_RE, CHECK_OFF_COUNTS, LOCK_HEADER, LOCK_HEADER_RE, RAW_SIGNATURE_RE, REQUEST_SKEW_MS, base64urlEncode, verifyRawSignature,
} from '../../format/contract.js';
import {
  CARD_LINE_MAX, ITEM_ID_RE, LIVE_REPLY_MAX, NAMES_MAX, RUNNING_CHAT, STOP_REASONS,
  againFault, againMessage, cardFault, cardMessage, sayFault, sayMessage, textFault, timeFault,
} from '../../format/live-message.js';
import type { Again, Say } from '../../format/live-message.js';
import { screenReply } from '../../format/screen-reply.ts';
import { accessExp } from './access.ts';
import { sessionWire } from './answer-routes.ts';
import { ISO_RE, takeSignatures } from './answers-store.ts';
import { chatItemsOf } from './chat-items.ts';
import { hasKeyMaterial } from './key-material.ts';
import { repeatsAgain, repeatsCard, repeatsSay } from './live-store.ts';
import type { CardOffer, LiveCard, LiveMessage, LiveStore } from './live-store.ts';
import { webcryptoSha256, webcryptoVerifyRaw } from './passkey.ts';
import { objectOf, readCapped } from './request-body.ts';
import { LIVE_PROTOCOL, logFailure, logged } from './room-port.ts';
import { sessionVerdict } from './session-check.ts';
import type { LiveDeps, SlotContext } from './slots/types.ts';

const BODY_MAX = 16_384;
const REPLY_BODY_MAX = 131_072;
const BEFORE_RE = /^\d{1,12}$/;
/** The owner's label, which settings.ts gives to no one else. */
const AUTHOR = 'owner';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refuse = (status: number, error: string): Response => json(status, { error });
const bad = (): Response => refuse(400, 'Bad request');
const notFound = (): Response => refuse(404, 'Not found');
const notReady = (): Response => refuse(503, 'not-ready');

/** The id in the path, decoded, in both forms of the address; null when it does not decode. */
function idIn(req: Request, after: 'chats' | 'cards'): string | null {
  const m = new RegExp(`^/api(?:/p/[a-z0-9-]{1,20})?/live/${after}/([^/]+)(?:/again)?$`).exec(new URL(req.url).pathname);
  if (m === null) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

const isChat = (id: string): boolean => id === RUNNING_CHAT || ITEM_ID_RE.test(id);
const isTime = (v: unknown): v is string => typeof v === 'string' && ISO_RE.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v;
const isId = (v: unknown): v is string => typeof v === 'string' && ANSWER_ID_RE.test(v);
const isItem = (v: unknown): v is string => typeof v === 'string' && ITEM_ID_RE.test(v);

/** Whether the value is an object with these keys and no other. */
const hasKeys = (v: unknown, keys: readonly string[]): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** The 422 of the first text that holds an email address or a phone number, or null. */
const screened = (...texts: string[]): Response | null =>
  texts.every((t) => screenReply(t) === null) ? null : refuse(422, 'text holds an email address or phone number');

/** The answer to a write that did not store: the store's word for why. */
const unwritten = (why: 'differs' | 'guard' | 'not-stopped' | 'not-offered' | 'not-waiting' | 'not-now'): Response =>
  why === 'differs' ? refuse(409, 'used') : refuse(why === 'guard' ? 422 : 409, why);

/** What one signed POST does at each check that is its own. */
interface Checked {
  /** The signed time. */
  at: string;
  /** The checks between the tables and the session: the refusal, or null. */
  refusal(): Promise<Response | null>;
  /** The text the signature covers. */
  message(session: string): string;
  /** Whether this very thing is stored already. */
  repeat(): boolean;
  write(session: string, signature: string, now: string): Promise<'ok' | 'same' | 'differs' | 'not-stopped' | 'not-offered' | 'guard'>;
  stored(): Response;
  repeated(): Response;
  /** The chat the stored thing is in. */
  chat(): string;
}

interface Post {
  /** The body's keys, exactly. */
  keys: readonly string[];
  /** Null when the path's id or a value is of the wrong shape. */
  read(req: Request, body: Record<string, unknown>, project: string, ctx: SlotContext, live: LiveDeps): Checked | null;
}

/** The checks every signed POST goes through, in their order; the first that fails answers. */
async function signedPost(req: Request, ctx: SlotContext, live: LiveDeps, post: Post): Promise<Response> {
  const project = ctx.settings.project;
  if (project === null) return notFound();

  // Size, then shape.
  const text = await readCapped(req, BODY_MAX);
  if (text === null) return refuse(413, 'too-large');
  const body = objectOf(text);
  if (body === null || hasKeyMaterial(body) || !hasKeys(body, post.keys)) return bad();
  const { session, signature } = body;
  if (typeof session !== 'string' || !ANSWER_ID_RE.test(session)) return bad();
  if (typeof signature !== 'string' || !RAW_SIGNATURE_RE.test(signature)) return bad();
  const checked = post.read(req, body, project, ctx, live);
  if (checked === null) return bad();

  if (!(await live.store.holds())) return notReady();
  const refused = await checked.refusal();
  if (refused !== null) return refused;

  const verdict = await sessionVerdict(ctx.answers, ctx.settings, project, session, ctx.now());
  if (!verdict.ok) return refuse(409, verdict.reason);
  if (verdict.row.mode === 'off' && !CHECK_OFF_COUNTS) return refuse(409, 'check-off');

  if (!takeSignatures(ctx.keys, 1)) return refuse(503, 'busy');
  const publicKey = verdict.row.publicKey;
  if (publicKey === null || !(await verifyRawSignature(publicKey, signature, checked.message(session), webcryptoVerifyRaw))) {
    return refuse(422, 'signature');
  }

  /** A repeat tells too: where the first answer was lost, nobody else would. */
  const told = async (answer: Response): Promise<Response> => {
    await live.room?.tell([{ t: 'waiting' }, { t: 'stored', chat: checked.chat(), reply: null }]);
    return answer;
  };

  // Before the time, so that a send that timed out can be tried again later.
  if (checked.repeat()) return told(checked.repeated());
  if (timeFault(checked.at, verdict.row, ctx.now(), REQUEST_SKEW_MS) !== null) return refuse(422, 'time');

  const written = await checked.write(session, signature, new Date(ctx.now()).toISOString());
  if (written === 'same') return told(checked.repeated());
  if (written !== 'ok') return unwritten(written);
  return told(checked.stored());
}

/** The 404 of a chat that is neither the running session's nor on the display. */
async function chatRefusal(ctx: SlotContext, project: string, chat: string): Promise<Response | null> {
  if (chat === RUNNING_CHAT) return null;
  const shown = await ctx.store.display(project);
  return shown !== null && chatItemsOf(shown.display).has(chat) ? null : notFound();
}

const sayPost: Post = {
  keys: ['id', 'session', 'text', 'model', 'effort', 'at', 'signature'],
  read(req, body, project, ctx, live) {
    const value = { id: body.id, project, chat: idIn(req, 'chats'), text: body.text, model: body.model, effort: body.effort, at: body.at };
    const fault = sayFault(value);
    if (fault === 'shape') return null;
    const say = value as Say;
    let row: LiveMessage | null = null;
    return {
      at: say.at,
      async refusal() {
        row = await live.store.message(project, say.id);
        // A stored id is looked at whatever the display now holds.
        const gone = row === null ? await chatRefusal(ctx, project, say.chat) : null;
        if (gone !== null) return gone;
        return fault === 'text' ? refuse(422, 'text') : screened(say.text);
      },
      message: (session) => sayMessage(session, say),
      repeat: () => row !== null && repeatsSay(row, say),
      write: (session, signature, now) => live.store.say({ ...say, session, signature, author: AUTHOR }, now),
      stored: () => json(201, { id: say.id }),
      repeated: () => json(200, { id: say.id }),
      chat: () => say.chat,
    };
  },
};

const againPost: Post = {
  keys: ['id', 'session', 'messages', 'at', 'signature'],
  read(req, body, project, ctx, live) {
    const value = { id: body.id, project, chat: idIn(req, 'chats'), messages: body.messages, at: body.at };
    if (againFault(value) !== null) return null;
    const again = value as Again;
    let row: LiveMessage | null = null;
    return {
      at: again.at,
      // Not held against the display: the item may have left it, and the store opens only stopped messages of the chat.
      async refusal() {
        row = await live.store.message(project, again.id);
        return null;
      },
      message: (session) => againMessage(session, again),
      repeat: () => row !== null && repeatsAgain(row, again),
      write: (session, signature, now) => live.store.again({ ...again, session, signature, author: AUTHOR }, now),
      stored: () => json(201, { id: again.id }),
      repeated: () => json(200, { id: again.id }),
      chat: () => again.chat,
    };
  },
};

const cardPost: Post = {
  keys: ['session', 'at', 'signature'],
  read(req, body, project, _ctx, live) {
    const id = idIn(req, 'cards');
    const at = body.at;
    if (id === null || !ANSWER_ID_RE.test(id) || !isTime(at)) return null;
    let card: LiveCard | null = null;
    return {
      at,
      async refusal() {
        card = await live.store.card(project, id);
        if (card === null) return notFound();
        // An item's own question has no words to send.
        return card.words === null ? refuse(409, 'not-offered') : null;
      },
      // What the signature covers comes from the stored offer.
      message: (session) => {
        const c = card!;
        return cardMessage(session, { id, project, chat: c.chat, words: c.words!, settles: c.settles, reason: c.why!, replaces: c.replaces, at });
      },
      repeat: () => card !== null && repeatsCard(card),
      write: (session, signature, now) => live.store.sendCard(project, id, { session, signature, at }, now),
      stored: () => new Response(null, { status: 204 }),
      repeated: () => json(200, { id }),
      chat: () => card!.chat,
    };
  },
};

export const postSay = (req: Request, ctx: SlotContext, live: LiveDeps): Promise<Response> => signedPost(req, ctx, live, sayPost);
export const postAgain = (req: Request, ctx: SlotContext, live: LiveDeps): Promise<Response> => signedPost(req, ctx, live, againPost);
export const postCard = (req: Request, ctx: SlotContext, live: LiveDeps): Promise<Response> => signedPost(req, ctx, live, cardPost);

// --- the live lines

const TICKET_PROTOCOL_RE = /^t\.([A-Za-z0-9_-]{43})$/;
const MAC_LINE_MS = 60 * 60_000;

const noRoom = (): Response => refuse(503, 'no-room');
const locked = (reason: 'none' | 'ended' | 'expired'): Response => json(401, { refused: 'locked', reason });
const asksForLine = (req: Request): boolean => req.headers.get('Upgrade')?.toLowerCase() === 'websocket';
const hashOf = async (ticket: string): Promise<string> => base64urlEncode(await webcryptoSha256(new TextEncoder().encode(ticket)));

/** The ticket of a phone's two protocols, the line's and its own, in either order; else null. */
function ticketIn(header: string | null): string | null {
  const names = (header ?? '').split(',').map((name) => name.trim());
  if (names.length !== 2 || !names.includes(LIVE_PROTOCOL)) return null;
  return names.flatMap((name) => TICKET_PROTOCOL_RE.exec(name)?.[1] ?? [])[0] ?? null;
}

/** The room's answer to a line: the open line, or its refusal of the ticket. Any other, or a failure, is no room. */
async function lineFrom(ask: () => Promise<Response>): Promise<Response> {
  try {
    const res = await ask();
    if (res.status === 101) return res;
    return res.status === 403 ? json(403, { refused: 'ticket' }) : noRoom();
  } catch (error) {
    logFailure(error);
    return noRoom();
  }
}

/** POST /api/live/ticket. */
export async function postTicket(req: Request, ctx: SlotContext, live: LiveDeps): Promise<Response> {
  const project = ctx.settings.project;
  if (project === null) return notFound();
  const session = LOCK_HEADER_RE.exec(req.headers.get(LOCK_HEADER) ?? '')?.[1];
  if (session === undefined) return locked('none');
  const verdict = () => sessionVerdict(ctx.answers, ctx.settings, project, session, ctx.now());
  const before = await verdict();
  if (!before.ok) return locked(before.reason);
  if (live.room === null) return noRoom();

  const ticket = base64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  // A session with the check off has no end of its own.
  const sessionEnds = Date.parse(before.row.until);
  const until = Math.min(Number.isFinite(sessionEnds) ? sessionEnds : Infinity, accessExp(req) ?? 0);
  try {
    await live.room.ticket(await hashOf(ticket), { reader: AUTHOR, until });
  } catch (error) {
    logFailure(error);
    return noRoom();
  }
  // A stop ends the tickets the room holds. One that came before the room held this one is seen here.
  const after = await verdict();
  return after.ok ? json(201, { ticket }) : locked(after.reason);
}

/** GET /api/live. No lock stands in front of it: the ticket was given under the lock. */
export async function getPhoneLine(req: Request, _ctx: SlotContext, live: LiveDeps): Promise<Response> {
  if (!asksForLine(req)) return refuse(426, 'upgrade');
  if (req.headers.get('Origin') !== new URL(req.url).origin) return json(403, { refused: 'origin' });
  const ticket = ticketIn(req.headers.get('Sec-WebSocket-Protocol'));
  if (ticket === null) return json(403, { refused: 'protocol' });
  const room = live.room;
  if (room === null) return noRoom();
  return lineFrom(async () => room.phone(req, await hashOf(ticket), AUTHOR));
}

/** GET /mac/live. */
export async function getMacLine(req: Request, ctx: SlotContext, live: LiveDeps): Promise<Response> {
  if (!asksForLine(req)) return refuse(426, 'upgrade');
  const room = live.room;
  if (room === null) return noRoom();
  const until = Math.floor(Math.min(ctx.now() + MAC_LINE_MS, accessExp(req) ?? 0));
  return lineFrom(() => room.mac(req, until));
}

/** A row as the page gets it. */
const unsigned = <T extends { session: string | null; signature: string | null }>({ session: _session, signature: _signature, ...rest }: T) => rest;

/** GET /api/live/chats/<chat>?before=<seq>. */
export async function getChat(req: Request, ctx: SlotContext, live: LiveDeps): Promise<Response> {
  const project = ctx.settings.project;
  if (project === null) return notFound();
  const chat = idIn(req, 'chats');
  const before = new URL(req.url).searchParams.get('before');
  if (chat === null || !isChat(chat) || (before !== null && !BEFORE_RE.test(before))) return bad();
  if (!(await live.store.holds())) return notReady();
  const read = await live.store.chat(project, chat, before === null ? null : Number(before));
  return json(200, { messages: read.messages.map(unsigned), cards: read.cards.map(unsigned), earlier: read.earlier, nearlyFull: read.nearlyFull });
}

// --- the Mac's routes

/** GET /mac/live/waiting. What waits, rows with their session and signature, and each session they name, once. */
export async function getWaiting(_req: Request, ctx: SlotContext, live: LiveDeps): Promise<Response> {
  const project = ctx.settings.project;
  if (project === null) return notFound();
  if (!(await live.store.holds())) return notReady();
  const { chats, others, cards, more } = await live.store.waiting(project, new Date(ctx.now()).toISOString());
  const rows = [...chats.flatMap((c) => c.soFar), ...others, ...cards];
  const named = new Set(rows.flatMap((r) => (r.session === null ? [] : [r.session])));
  const sessions = (await live.store.sessions(project, [...named])).flatMap(({ session, sw }) => sessionWire(session, sw) ?? []);
  return json(200, { chats, others, cards, sessions, more });
}

/**
 * What every POST of the Mac's goes through first: size, then shape, then the tables. What `read` made of the body, or
 * the refusal.
 */
async function macPost<T>(req: Request, ctx: SlotContext, live: LiveDeps, max: number, read: (body: Record<string, unknown>) => T | null): Promise<{ project: string; value: T } | Response> {
  const project = ctx.settings.project;
  if (project === null) return notFound();
  const text = await readCapped(req, max);
  if (text === null) return refuse(413, 'too-large');
  const body = objectOf(text);
  const value = body === null || hasKeyMaterial(body) ? null : read(body);
  if (value === null) return bad();
  if (!(await live.store.holds())) return notReady();
  return { project, value };
}

/** 1 to NAMES_MAX entries, each read by `one`, no id twice; else null. */
function listOf<T>(v: unknown, one: (entry: unknown) => T | null, id: (read: T) => string): T[] | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > NAMES_MAX) return null;
  // Array.from fills a hole with undefined, which no entry is.
  const read = Array.from(v, one);
  if (read.includes(null)) return null;
  const all = read as T[];
  return new Set(all.map(id)).size === all.length ? all : null;
}

const idsOf = (v: unknown): string[] | null => listOf(v, (x) => (isId(x) ? x : null), (x) => x);

/** The store's `read` and `stop` throw `guard` for a refused write; any other error goes on as it is. */
async function thrown<T>(write: () => Promise<T>): Promise<Response> {
  try {
    return json(200, await write());
  } catch (error) {
    if (error instanceof Error && error.message === 'guard') return unwritten('guard');
    throw error;
  }
}

/**
 * Tells the phones to read each chat of these messages again. It comes after the write, so a failure here is logged and
 * changes no answer: a Mac that got an error would send again what is stored.
 */
async function tellChats(live: LiveDeps, project: string, ids: string[]): Promise<void> {
  const { room, store } = live;
  if (room === null || ids.length === 0) return;
  await logged(async () => {
    const chats = await store.chatsOf(project, ids);
    if (chats.length > 0) await room.tell(chats.map((chat) => ({ t: 'stored', chat, reply: null })));
  });
}

/** POST /mac/live/read. */
export async function postRead(req: Request, ctx: SlotContext, live: LiveDeps): Promise<Response> {
  const got = await macPost(req, ctx, live, BODY_MAX, (b) => (hasKeys(b, ['messages']) ? idsOf(b.messages) : null));
  if (got instanceof Response) return got;
  return thrown(async () => {
    const done = await live.store.read(got.project, got.value, new Date(ctx.now()).toISOString());
    await tellChats(live, got.project, [...done.read, ...done.stopped]);
    return done;
  });
}

/** A reply's card: null, an item's own question, or an offer with words, whose `faulty` text the route refuses later. */
function offerOf(card: unknown, project: string, chat: string, at: string): { card: CardOffer | null; faulty: boolean } | null {
  if (card === null) return { card, faulty: false };
  if (hasKeys(card, ['id', 'item'])) return isId(card.id) && isItem(card.item) ? { card: card as CardOffer, faulty: false } : null;
  if (!hasKeys(card, ['id', 'words', 'settles', 'reason', 'replaces'])) return null;
  const fault = cardFault({ ...card, project, chat, at });
  return fault === 'shape' ? null : { card: card as CardOffer, faulty: fault === 'text' };
}

/** POST /mac/live/replies. A reply is not held against the display: the item may have left it. */
export async function postReply(req: Request, ctx: SlotContext, live: LiveDeps): Promise<Response> {
  const now = new Date(ctx.now()).toISOString();
  const got = await macPost(req, ctx, live, REPLY_BODY_MAX, (b) => {
    if (!hasKeys(b, ['id', 'chat', 'text', 'answers', 'card'])) return null;
    const { id, chat, text } = b;
    const answers = idsOf(b.answers);
    if (!isId(id) || typeof chat !== 'string' || !isChat(chat) || typeof text !== 'string' || answers === null) return null;
    const offer = offerOf(b.card, ctx.settings.project!, chat, now);
    return offer === null ? null : { reply: { id, chat, text, answers, card: offer.card }, faulty: offer.faulty };
  });
  if (got instanceof Response) return got;
  const { reply, faulty } = got.value;
  if (textFault(reply.text, LIVE_REPLY_MAX) !== null) return refuse(422, 'text');
  if (faulty) return refuse(422, 'card');
  const c = reply.card;
  const refused = screened(reply.text, ...(c === null || 'item' in c ? [] : [c.words, ...c.settles, c.reason]));
  if (refused !== null) return refused;
  const written = await live.store.reply(got.project, reply, now);
  if (written !== 'ok' && written !== 'same') return unwritten(written);
  await live.room?.tell([{ t: 'stored', chat: reply.chat, reply: reply.id }]);
  return json(written === 'ok' ? 201 : 200, { id: reply.id });
}

/** POST /mac/live/stopped. */
export async function postStopped(req: Request, ctx: SlotContext, live: LiveDeps): Promise<Response> {
  const got = await macPost(req, ctx, live, BODY_MAX, (b) => {
    if (!hasKeys(b, ['messages', 'reason'])) return null;
    const reason = STOP_REASONS.find((r) => r === b.reason);
    const messages = listOf(
      b.messages,
      (m) => (hasKeys(m, ['id', 'again']) && isId(m.id) && (m.again === null || isId(m.again)) ? { id: m.id, again: m.again } : null),
      (m) => m.id,
    );
    return reason === undefined || messages === null ? null : { messages, reason };
  });
  if (got instanceof Response) return got;
  const { messages, reason } = got.value;
  return thrown(async () => {
    const marked = await live.store.stop(got.project, messages, reason, new Date(ctx.now()).toISOString());
    // Also when nothing was marked: the first try's answer, and its news, may have been lost.
    await tellChats(live, got.project, messages.map((m) => m.id));
    return { marked };
  });
}

type CardChange = Parameters<LiveStore['setCard']>[2];

/** The move asked for, with an item for `asked` alone and a line for `turned-down` and `refused` alone; else null. */
function changeOf(state: unknown, item: unknown, line: unknown): CardChange | null {
  if (state === 'asked') return isItem(item) && line === null ? { state, item } : null;
  if (item !== null) return null;
  if (state === 'had') return line === null ? { state } : null;
  return (state === 'turned-down' || state === 'refused') && typeof line === 'string' ? { state, line } : null;
}

/** POST /mac/live/cards. A card's item is held to its shape only: the display that shows it may still be on its way. */
export async function postCardState(req: Request, ctx: SlotContext, live: LiveDeps): Promise<Response> {
  const got = await macPost(req, ctx, live, BODY_MAX, (b) => {
    if (!hasKeys(b, ['card', 'state', 'item', 'line'])) return null;
    const card = b.card;
    const change = changeOf(b.state, b.item, b.line);
    return isId(card) && change !== null ? { card, change } : null;
  });
  if (got instanceof Response) return got;
  const { card, change } = got.value;
  if ('line' in change) {
    if (textFault(change.line, CARD_LINE_MAX) !== null) return refuse(422, 'text');
    const refused = screened(change.line);
    if (refused !== null) return refused;
  }
  const held = await live.store.card(got.project, card);
  if (held === null) return notFound();
  const written = await live.store.setCard(got.project, card, change, new Date(ctx.now()).toISOString());
  if (written !== 'ok' && written !== 'same') return unwritten(written);
  await live.room?.tell([{ t: 'stored', chat: held.chat, reply: null }]);
  return written === 'ok' ? new Response(null, { status: 204 }) : json(200, { id: card });
}
