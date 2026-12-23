// Test helper only: a Worker with the lock on, LIVE on and the live chat's store over an in-memory database, one started
// session of a mode that signs both the lock header and the chat's bodies, and callers that sign in as each.
import { LOCK_HEADER, base64urlEncode } from '../../format/contract.js';
import type { Display } from '../../format/display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { againMessage, cardMessage, sayMessage } from '../../format/live-message.js';
import type { Again, Card, Say } from '../../format/live-message.js';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { madeUpKey, signRaw } from '../../format/test-p256.ts';
import type { MadeUpKey } from '../../format/test-p256.ts';
import type { KeySource } from '../src/access.ts';
import { newReverifyCache } from '../src/answers-store.ts';
import type { SessionRow } from '../src/answers-store.ts';
import { liveStore } from '../src/live-store.ts';
import type { CardOffer, LiveCard } from '../src/live-store.ts';
import type { RoomPort } from '../src/room-port.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { makeHandler } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import type { D1Like } from '../src/store.ts';
import { HOST, P, idOf, makeChains, put } from './answer-chains.ts';
import { liveD1 } from './live-d1.ts';
import { lockHeader } from './lock-sign.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, TEAM, makeTeam } from './tokens.ts';

export type Who = 'owner' | 'sam' | 'mac';
export const ORIGIN = `https://${HOST}`;
/** The Worker's clock at the start: inside the session's window. */
export const NOW = '2026-12-03T10:05:00.000Z';
const SWITCH_FROM = '2026-12-03T09:00:00Z';
const EXP_S = 60_000_000_000;
const iss = `https://${TEAM}`;

/** A session a request can be signed under. */
export interface Signer {
  id: string;
  key: MadeUpKey;
}

export interface WorldOptions {
  /** `off` is a world with the check off: its session is an off session under a signed switch. */
  mode?: 'on' | 'off';
  /** False leaves the live chat's tables out. */
  tables?: boolean;
  /** False gives the handler no live store. */
  store?: boolean;
  /** The list form, whose routes stand under the project's prefix. */
  list?: boolean;
  /** No lock gate. */
  unlocked?: true;
  display?: Display;
  /** Laid over the world's settings; a key given as `undefined` is left out. */
  env?: Record<string, unknown>;
  /** The rooms of the live lines; missing, the handler has none. */
  rooms?: (project: string) => RoomPort;
}

export interface CallOptions {
  env?: Record<string, unknown>;
  /** No lock header. */
  unsigned?: true;
  /** Laid over the request's headers; a name given as `undefined` is left out. */
  headers?: Record<string, string | undefined>;
}

export interface SendOptions extends CallOptions {
  who?: Who;
  id?: string;
  chat?: string;
  at?: string;
  /** The session the body names and is signed under; the world's own when missing. */
  session?: Signer;
  /** Laid over the values the signature covers, and not over the body. */
  signed?: Record<string, unknown>;
  /** The whole text signed, in place of the route's own form. */
  signedText?: string;
  /** Laid over the body after signing; a key given as `undefined` is left out. */
  body?: Record<string, unknown>;
}

export interface SayOptions extends SendOptions {
  model?: string | null;
  effort?: string | null;
}

let teamOnce: ReturnType<typeof makeTeam> | null = null;
const team = () => (teamOnce ??= makeTeam());

/** A text the screen refuses, and the words every route refuses it in. */
export const EMAIL_TEXT = 'write to someone@example.test';
export const SCREENED = { error: 'text holds an email address or phone number' };
export const NUL = String.fromCharCode(0);
/** The example display after `v2-tap` has left it. */
export const WITHOUT_TAP: Display = { ...exampleDisplayV2, items: exampleDisplayV2.items.filter((i) => i.id !== 'v2-tap') };

/** The status and, unless there is none, the parsed body. */
export async function got(res: Response): Promise<[number, unknown]> {
  const text = await res.text();
  return [res.status, text === '' ? null : JSON.parse(text)];
}

export async function liveWorld(opts: WorldOptions = {}) {
  const tm = await team();
  const chains = await makeChains();
  const t = liveD1({ live: opts.tables !== false });
  let clock = Date.parse(NOW);
  const nowText = (): string => new Date(clock).toISOString();

  // Every write of the live chat made to fail, as a database that refuses it.
  let failing = false;
  // A statement of this shape made to throw as it is prepared: an error no guard catches.
  let thrown: RegExp | null = null;
  const db: D1Like = {
    prepare(sql: string) {
      if (thrown !== null && thrown.test(sql)) throw new Error('down');
      return t.db.prepare(sql);
    },
    async batch(s) {
      if (failing && s.some((x) => /\b(INSERT INTO|UPDATE) live_/.test((x as { sql: string }).sql))) throw new Error('down');
      return t.db.batch(s);
    },
  };

  const claims: Record<Who, object> = {
    owner: { iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test' },
    sam: { iss, aud: [AUD_SITE], sub: 'u2', email: 'sam@example.test' },
    mac: { iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID },
  };
  /** A caller's token that ends at `exp`, in seconds. */
  const token = (who: Who, exp: number): Promise<string> => tm.sign({ ...claims[who], exp });
  const tokens: Record<Who, string> = { owner: await token('owner', EXP_S), sam: await token('sam', EXP_S), mac: await token('mac', EXP_S) };
  const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const base = d1Store(db);
  /** The live store itself, for rows set up and read by hand. */
  const live = liveStore(t.db);

  /** Puts a display in place of the one there. */
  const show = async (display: Display): Promise<void> => {
    const prepared = await prepareDisplayWrite(JSON.stringify(display), nowText());
    if (!prepared.ok) throw new Error(prepared.error);
    await base.replaceDisplay(prepared, nowText());
  };
  await show(opts.display ?? exampleDisplayV2);

  let n = 1000;
  const handler = makeHandler({
    store: base,
    keys,
    now: () => clock,
    newId: () => idOf(++n),
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    answering: {
      db,
      cache: newReverifyCache(),
      sha256: webcryptoSha256,
      verifyDer: webcryptoVerifyDer,
      verifyRaw: webcryptoVerifyRaw,
      newId: () => idOf(++n),
    },
    db,
    ...(opts.store === false ? {} : { live: liveStore(db) }),
    ...(opts.unlocked === true ? { unlockedForTests: true as const } : {}),
    ...(opts.rooms === undefined ? {} : { rooms: opts.rooms }),
  });

  const single = { MAC_KEY_ID: KEY_ID, PROJECT: P, ANSWER_KEY: chains.answerKeyText() };
  const list = { PROJECTS: JSON.stringify([{ id: P, readers: ['owner', 'sam'], macKeyId: KEY_ID, answerKey: chains.answerKeyText() }]) };
  const env: Record<string, unknown> = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD_SITE: AUD_SITE,
    READERS: 'owner=owner@example.test;sam=sam@example.test',
    MAC_ROUTES: 'on',
    ACCESS_AUD_MAC: AUD_MAC,
    CHAT: 'on',
    ANSWERS: 'on',
    LIVE: 'on',
    SITE_HOST: HOST,
    ...(opts.list === true ? list : single),
    ...(opts.mode === 'off' ? { CHECK_OFF: 'on' } : {}),
    ...opts.env,
  };
  /** Where this form's API routes stand. */
  const api = opts.list === true ? `/api/p/${P}` : '/api';

  /** Makes and keeps a started session of the check on, its certificate's times as given. */
  const onSession = async (k: number, pre: Partial<SessionRow> = {}): Promise<Signer> => {
    const s = await chains.onSession(idOf(k), pre);
    put(t.raw, 'sessions', s.row);
    return { id: s.row.id, key: s.sessionKey };
  };

  let own: Signer;
  if (opts.mode === 'off') {
    const device = await madeUpKey();
    const sw = await chains.offSwitch(idOf(5), device, { from: SWITCH_FROM });
    put(t.raw, 'switches', sw);
    const s = await chains.offSession(idOf(1), sw, device);
    put(t.raw, 'sessions', s.row);
    own = { id: s.row.id, key: s.sessionKey };
  } else {
    own = await onSession(1);
  }
  /** The session that signs the lock header, and each body unless one names another. */
  let current = own;

  const call = async (who: Who, method: string, path: string, body?: unknown, o: CallOptions = {}): Promise<Response> => {
    const merged: Record<string, unknown> = { ...env, ...o.env };
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    const h = new Headers();
    h.set('Cf-Access-Jwt-Assertion', tokens[who]);
    const init: RequestInit = { method, headers: h };
    let text: string | undefined;
    if (method !== 'GET') {
      h.set('Origin', ORIGIN);
      h.set('Content-Type', 'application/json');
      text = body === undefined ? '{}' : typeof body === 'string' ? body : JSON.stringify(body);
      init.body = text;
    }
    if (o.unsigned !== true) h.set(LOCK_HEADER, await lockHeader(current.key, current.id, method, path, text, clock));
    for (const [name, value] of Object.entries(o.headers ?? {})) {
      if (value === undefined) h.delete(name);
      else h.set(name, value);
    }
    return handler(new Request(ORIGIN + path, init), merged);
  };

  const sign = async (s: Signer, message: string): Promise<string> => base64urlEncode(await signRaw(s.key, new TextEncoder().encode(message)));
  const laid = (body: Record<string, unknown>, over: Record<string, unknown> = {}): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...body, ...over };
    for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
    return out;
  };

  let ids = 100;
  const nextId = (): string => idOf(++ids);
  const chatPath = (chat: string): string => `${api}/live/chats/${encodeURIComponent(chat)}`;

  /** The path and signed body of one message. */
  const sayRequest = async (text: string, o: SayOptions = {}): Promise<{ path: string; body: Record<string, unknown> }> => {
    const s = o.session ?? current;
    const id = o.id ?? nextId();
    const chat = o.chat ?? 'v2-tap';
    const at = o.at ?? nowText();
    const model = o.model ?? null;
    const effort = o.effort ?? null;
    const covered = { id, project: P, chat, text, model, effort, at, ...o.signed } as Say;
    const signature = await sign(s, o.signedText ?? sayMessage(s.id, covered));
    return { path: chatPath(chat), body: laid({ id, session: s.id, text, model, effort, at, signature }, o.body) };
  };
  const say = async (text: string, o: SayOptions = {}): Promise<Response> => {
    const r = await sayRequest(text, o);
    return call(o.who ?? 'owner', 'POST', r.path, r.body, o);
  };

  /** The path and signed body of an ask-again. */
  const againRequest = async (messages: string[], o: SendOptions = {}): Promise<{ path: string; body: Record<string, unknown> }> => {
    const s = o.session ?? current;
    const id = o.id ?? nextId();
    const chat = o.chat ?? 'v2-tap';
    const at = o.at ?? nowText();
    const covered = { id, project: P, chat, messages, at, ...o.signed } as Again;
    const signature = await sign(s, o.signedText ?? againMessage(s.id, covered));
    return { path: `${chatPath(chat)}/again`, body: laid({ id, session: s.id, messages, at, signature }, o.body) };
  };
  const again = async (messages: string[], o: SendOptions = {}): Promise<Response> => {
    const r = await againRequest(messages, o);
    return call(o.who ?? 'owner', 'POST', r.path, r.body, o);
  };

  /** The path and signed body that send a card: the signature covers the stored offer. */
  const cardRequest = async (card: LiveCard, o: SendOptions = {}): Promise<{ path: string; body: Record<string, unknown> }> => {
    const s = o.session ?? current;
    const at = o.at ?? nowText();
    const covered = { id: card.id, project: P, chat: card.chat, words: card.words, settles: card.settles, reason: card.why, replaces: card.replaces, at, ...o.signed } as Card;
    const signature = await sign(s, o.signedText ?? cardMessage(s.id, covered));
    return { path: `${api}/live/cards/${encodeURIComponent(card.id)}`, body: laid({ session: s.id, at, signature }, o.body) };
  };
  const tapCard = async (card: LiveCard, o: SendOptions = {}): Promise<Response> => {
    const r = await cardRequest(card, o);
    return call(o.who ?? 'owner', 'POST', r.path, r.body, o);
  };

  /** Where this form's routes of the Mac stand. */
  const macApi = opts.list === true ? `/mac/p/${P}` : '/mac';
  /** A request of the Mac's, which carries no lock header. */
  const mac = (method: 'GET' | 'POST', path: string, body?: unknown, o: CallOptions = {}): Promise<Response> =>
    call('mac', method, `${macApi}${path}`, body, { unsigned: true, ...o });

  /** A waiting message put in the store by hand, not through a route. */
  const seed = async (chat: string, text = 'hello'): Promise<string> => {
    const id = nextId();
    const kept = await live.say({ id, project: P, chat, text, model: null, effort: null, at: nowText(), session: own.id, signature: 'sig', author: 'owner' }, nowText());
    if (kept !== 'ok') throw new Error(`seed: ${kept}`);
    return id;
  };

  /** A reply with a card of words, put in the store by hand; the card as stored. */
  const offer = async (chat: string, over: Partial<Extract<CardOffer, { words: string }>> = {}): Promise<LiveCard> => {
    const asked = await seed(chat, 'please write it down');
    const card: CardOffer = { id: nextId(), words: 'Make the button green.', settles: ['The colour is green.'], reason: 'You chose it here.', replaces: null, ...over };
    const kept = await live.reply(P, { id: nextId(), chat, text: 'Here is the card.', answers: [asked], card }, nowText());
    if (kept !== 'ok') throw new Error(`offer: ${kept}`);
    return (await live.card(P, card.id))!;
  };

  /** A reply with a card that is an item's own question, put in the store by hand; the card as stored. */
  const itemCard = async (chat: string): Promise<LiveCard> => {
    const asked = await seed(chat, 'please ask me');
    const card: CardOffer = { id: nextId(), item: chat };
    const kept = await live.reply(P, { id: nextId(), chat, text: 'It is asked.', answers: [asked], card }, nowText());
    if (kept !== 'ok') throw new Error(`itemCard: ${kept}`);
    return (await live.card(P, card.id))!;
  };

  const rows = (): { messages: Record<string, unknown>[]; cards: Record<string, unknown>[] } => ({
    messages: t.raw.prepare('SELECT * FROM live_message ORDER BY seq').all() as Record<string, unknown>[],
    cards: t.raw.prepare('SELECT * FROM live_card ORDER BY seq').all() as Record<string, unknown>[],
  });

  return {
    call,
    mac,
    token,
    /** From now on, preparing a statement of this shape throws. */
    failPrepare(sql: RegExp): void {
      thrown = sql;
    },
    say,
    sayRequest,
    again,
    againRequest,
    tapCard,
    cardRequest,
    seed,
    offer,
    itemCard,
    rows,
    show,
    onSession,
    nextId,
    api,
    chatPath,
    live,
    chains,
    raw: t.raw,
    db: t.db,
    session: own,
    now: nowText,
    /** The time text `ms` from the Worker's clock. */
    at: (ms: number): string => new Date(clock + ms).toISOString(),
    advance(ms: number): void {
      clock += ms;
    },
    /** From now on the lock header and each body are signed under this session. */
    use(s: Signer): void {
      current = s;
    },
    end(id: string): void {
      t.raw.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run(nowText(), id);
    },
    /** From now on a write to the live tables fails. */
    failWrites(): void {
      failing = true;
    },
  };
}
