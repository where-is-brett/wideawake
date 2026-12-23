import { describe, expect, it } from 'vitest';
import { SETTLES_MAX, base64urlEncode, verifyRawSignature } from '../../format/contract.js';
import { CARD_LINE_MAX, CARD_REASON_MAX, LIVE_REPLY_MAX, SAY_MAX, STOP_REASONS, againMessage, cardMessage, sayMessage } from '../../format/live-message.js';
import { signRaw } from '../../format/test-p256.ts';
import { liveStore } from '../src/live-store.ts';
import type { LiveCard, LiveMessage } from '../src/live-store.ts';
import { webcryptoVerifyRaw } from '../src/passkey.ts';
import { readSeq } from '../src/pulse.ts';
import { P, idOf } from './answer-chains.ts';
import { d1Calls } from './answers-d1.ts';
import { EMAIL_TEXT, NUL, SCREENED, WITHOUT_TAP, got, liveWorld } from './live-world.ts';
import { NOW, projectsWorld } from './projects-world.ts';

type World = Awaited<ReturnType<typeof liveWorld>>;
type Row = Record<string, unknown>;

const status = async (res: Promise<Response>): Promise<number> => (await res).status;
const PHONE_TEXT = 'ring +44 20 7946 0958';
const waiting = (w: World): Promise<Response> => w.mac('GET', '/live/waiting');
const read = (w: World, messages: unknown): Promise<Response> => w.mac('POST', '/live/read', { messages });
const stopped = (w: World, ids: string[], reason = 'stop', again: string | null = null): Promise<Response> =>
  w.mac('POST', '/live/stopped', { messages: ids.map((id) => ({ id, again })), reason });
const replies = (w: World, body: unknown): Promise<Response> => w.mac('POST', '/live/replies', body);
const cards = (w: World, card: string, state: string, item: string | null = null, line: string | null = null): Promise<Response> =>
  w.mac('POST', '/live/cards', { card, state, item, line });

/** A reply's body; without `over`, one to these messages of `v2-tap` with no card. */
const replyBody = (w: World, answers: string[], over: Row = {}): Row => ({ id: w.nextId(), chat: 'v2-tap', text: 'an answer', answers, card: null, ...over });
const wordsCard = (w: World, over: Row = {}): Row => ({
  id: w.nextId(), words: 'Make the button green.', settles: ['The colour is green.'], reason: 'You chose it here.', replaces: null, ...over,
});

/** A card of words, sent by the owner's own route. */
async function sentCard(w: World, chat = 'v2-tap'): Promise<LiveCard> {
  const card = await w.offer(chat);
  expect(await status(w.tapCard(card))).toBe(204);
  return (await w.live.card(P, card.id))!;
}

interface Session { id: string; publicKey: string }
interface Waiting {
  chats: { chat: string; waiting: string[]; soFar: LiveMessage[] }[];
  others: LiveMessage[];
  cards: LiveCard[];
  sessions: Session[];
  more: boolean;
}
async function copy(w: World): Promise<Waiting> {
  const res = await waiting(w);
  expect(res.status).toBe(200);
  return (await res.json()) as Waiting;
}
const EMPTY: Waiting = { chats: [], others: [], cards: [], sessions: [], more: false };

/** A session's row in the form the Mac is given it; an off session carries its switch's assertion. */
function wire(w: World, id: string): Row {
  const s = w.raw.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row;
  const sw = s.mode === 'off' ? (w.raw.prepare('SELECT * FROM switches WHERE id = ?').get(s.switch as string) as Row) : null;
  const from = sw ?? s;
  return {
    id, mode: s.mode, key: s.key, publicKey: s.public_key, from: s.from_at, until: s.until_at,
    authenticatorData: from.authenticator_data, clientDataJSON: from.client_data_json, signature: from.signature,
    deviceKey: sw === null ? null : s.device_key, deviceSignature: sw === null ? null : s.device_signature,
    switch: sw === null ? null : s.switch, switchFrom: sw === null ? null : sw.from_at,
  };
}

describe('GET /mac/live/waiting', () => {
  it('gives what the store has waiting, rows with their session and signature, and the sessions they name', async () => {
    const w = await liveWorld();
    const card = await sentCard(w, 'v2-confirm');
    const asked = await w.seed('v2-tap');
    const res = await waiting(w);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('application/json');
    const body = (await res.json()) as Waiting;
    const stored = await w.live.waiting(P, w.now());
    expect(body).toEqual({ ...stored, sessions: [wire(w, w.session.id)] });
    expect(Object.keys(body).sort()).toEqual(['cards', 'chats', 'more', 'others', 'sessions']);
    expect(body.chats.map((c) => [c.chat, c.waiting])).toEqual([['v2-tap', [asked]]]);
    expect(body.chats[0]!.soFar[0]).toMatchObject({ session: w.session.id, signature: 'sig' });
    expect(body.cards).toEqual([expect.objectContaining({ id: card.id, session: w.session.id, signature: card.signature })]);
  });

  it('hands over what a copy needs and no more: nothing once no message waits', async () => {
    const w = await liveWorld();
    expect(await got(await waiting(w))).toEqual([200, EMPTY]);
    const asked = await w.seed('v2-tap');
    expect((await copy(w)).sessions).toHaveLength(1);
    expect(await status(replies(w, replyBody(w, [asked])))).toBe(201);
    expect(await got(await waiting(w))).toEqual([200, EMPTY]);
  });

  it('a sent card waits with its session, with no message beside it', async () => {
    const w = await liveWorld();
    const card = await w.offer('v2-tap');
    // `offer` leaves nothing waiting.
    expect((await w.live.waiting(P, w.now())).chats).toEqual([]);
    expect(await status(w.tapCard(card))).toBe(204);
    const body = await copy(w);
    expect(body.cards.map((c) => c.id)).toEqual([card.id]);
    expect(body.sessions).toEqual([wire(w, w.session.id)]);
  });

  it('holds each session once, and not one that is no longer there', async () => {
    const w = await liveWorld();
    await w.seed('v2-tap');
    await w.seed('v2-tap');
    await w.seed('~lead');
    const other = await w.onSession(2);
    expect(await status(w.say('hello', { session: other, chat: 'v2-confirm' }))).toBe(201);
    expect((await copy(w)).sessions.map((s) => s.id).sort()).toEqual([w.session.id, other.id].sort());
    w.raw.prepare('DELETE FROM sessions WHERE id = ?').run(other.id);
    const body = await copy(w);
    expect(body.sessions.map((s) => s.id)).toEqual([w.session.id]);
    // The message of the session that is gone is still handed over: the Mac checks each signature itself.
    expect(body.chats.map((c) => c.chat)).toContain('v2-confirm');
  });

  it('hands over the session of a message that only others holds', async () => {
    const w = await liveWorld();
    const other = await w.onSession(2);
    expect(await status(w.say('elsewhere', { chat: '~lead', session: other }))).toBe(201);
    const elsewhere = w.rows().messages[0]!.id as string;
    expect(await status(replies(w, replyBody(w, [elsewhere], { chat: '~lead' })))).toBe(201);
    // What waits is another chat's, under the world's own session.
    await w.seed('v2-tap');
    const body = await copy(w);
    expect(body.others.map((m) => [m.text, m.session])).toContainEqual(['elsewhere', other.id]);
    const named = [...body.chats.flatMap((c) => c.soFar), ...body.cards].map((r) => r.session);
    expect(named).not.toContain(other.id);
    expect(body.sessions.find((s) => s.id === other.id)).toEqual(wire(w, other.id));
  });

  it('gives an off session with its switch, and leaves out one whose switch is not there', async () => {
    const w = await liveWorld({ mode: 'off' });
    await w.seed('v2-tap');
    const body = await copy(w);
    expect(body.sessions).toEqual([wire(w, w.session.id)]);
    expect(body.sessions[0]).toMatchObject({ mode: 'off', switch: idOf(5) });
    w.raw.prepare('DELETE FROM switches WHERE id = ?').run(idOf(5));
    const without = await copy(w);
    expect(without.sessions).toEqual([]);
    expect(without.chats).toHaveLength(1);
  });

  it('gives a session as GET /mac/answers gives it', async () => {
    const w = await projectsWorld({ live: true, env: { LIVE: 'on' } });
    const session = w.live.alpha.id;
    expect(await liveStore(w.db).say({ id: idOf(90), project: 'alpha', chat: 'v2-tap', text: 'hello', model: null, effort: null, at: NOW, session, signature: 'sig', author: 'owner' }, NOW)).toBe('ok');
    // The seeded answer is picked up already; without its receipt `answers` hands it over again, with its session.
    w.raw.prepare("DELETE FROM answer_receipts WHERE project = 'alpha'").run();
    const answers = (await (await w.call('alphaMac', 'GET', '/mac/p/alpha/answers')).json()) as { sessions: Session[] };
    expect(answers.sessions.map((s) => s.id)).toContain(session);
    const res = await w.call('alphaMac', 'GET', '/mac/p/alpha/live/waiting');
    expect(res.status).toBe(200);
    expect(((await res.json()) as Waiting).sessions).toEqual(answers.sessions.filter((s) => s.id === session));
  });

  it('every signature handed over checks under the session handed over', async () => {
    const w = await liveWorld();
    const second = await w.onSession(2);
    // A message answered and one to another chat, a message asked again, a waiting one with a model, and a sent card.
    const first = w.nextId();
    expect(await status(w.say('first', { id: first }))).toBe(201);
    expect(await status(w.say('elsewhere', { chat: '~lead', session: second }))).toBe(201);
    const elsewhere = w.rows().messages.at(-1)!.id as string;
    expect(await status(replies(w, replyBody(w, [elsewhere], { chat: '~lead' })))).toBe(201);
    await w.live.stop(P, [{ id: first, again: null }], 'stop', w.now());
    expect(await status(w.again([first], { session: second }))).toBe(201);
    expect(await status(w.say('second', { model: 'm-1', effort: 'high' }))).toBe(201);
    // Every row signed here went through a route, so no row holds a made-up signature.
    expect(await status(w.say('please write it down', { chat: 'v2-confirm' }))).toBe(201);
    const toWrite = w.rows().messages.at(-1)!.id as string;
    const offered = wordsCard(w, { replaces: { item: 'v2-confirm' } });
    expect(await status(replies(w, replyBody(w, [toWrite], { chat: 'v2-confirm', card: offered })))).toBe(201);
    expect(await status(w.tapCard((await w.live.card(P, offered.id as string))!, { session: second }))).toBe(204);

    const body = await copy(w);
    const keys = new Map(body.sessions.map((s) => [s.id, s.publicKey]));
    const checks = async (session: string, signature: string, text: string): Promise<boolean> =>
      verifyRawSignature(keys.get(session)!, signature, text, webcryptoVerifyRaw);
    const messages = [...body.chats.flatMap((c) => c.soFar), ...body.others].filter((m) => m.session !== null);
    expect(new Set(messages.map((m) => m.kind))).toEqual(new Set(['say', 'again']));
    expect(body.others.map((m) => m.text)).toContain('elsewhere');
    for (const m of messages) {
      const head = { id: m.id, project: P, chat: m.chat, at: m.at };
      const text =
        m.kind === 'say'
          ? sayMessage(m.session!, { ...head, text: m.text, model: m.model, effort: m.effort })
          : againMessage(m.session!, { ...head, messages: m.names });
      expect([m.kind, m.text, await checks(m.session!, m.signature!, text)]).toEqual([m.kind, m.text, true]);
    }
    expect(body.cards).toHaveLength(1);
    for (const c of body.cards) {
      const text = cardMessage(c.session!, { id: c.id, project: P, chat: c.chat, words: c.words!, settles: c.settles, reason: c.why!, replaces: c.replaces, at: c.at! });
      expect(await checks(c.session!, c.signature!, text)).toBe(true);
    }
  });

  it('50 messages of 50 sessions, with nothing in the cache, all come with their session', async () => {
    const w = await liveWorld();
    const ids: string[] = [];
    for (let i = 0; i < 50; i++) {
      const s = await w.onSession(2000 + i);
      ids.push(s.id);
      const kept = await w.live.say({ id: w.nextId(), project: P, chat: 'v2-tap', text: 'hello', model: null, effort: null, at: w.now(), session: s.id, signature: 'sig', author: 'owner' }, w.now());
      expect(kept).toBe('ok');
    }
    const body = await copy(w);
    expect(body.chats[0]!.waiting).toHaveLength(50);
    expect(body.sessions.map((s) => s.id).sort()).toEqual(ids.sort());
  });
});

describe('POST /mac/live/read', () => {
  it('counts a read of each waiting message named, and leaves the others', async () => {
    const w = await liveWorld();
    const one = await w.seed('v2-tap');
    const two = await w.seed('~lead');
    const done = await w.seed('v2-tap');
    await w.live.stop(P, [{ id: done, again: null }], 'stop', w.now());
    const res = await read(w, [one, two, done, idOf(77)]);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { read: string[]; stopped: string[] };
    expect([body.read.sort(), body.stopped]).toEqual([[one, two].sort(), []]);
    expect(w.rows().messages.map((m) => [m.tries, m.read_at])).toEqual([[1, w.now()], [1, w.now()], [0, null]]);
  });

  it('the fourth read of a message stops it with tries; a signed again makes it wait with none', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap');
    for (const n of [1, 2, 3]) expect([n, await got(await read(w, [asked]))]).toEqual([n, [200, { read: [asked], stopped: [] }]]);
    expect(await got(await read(w, [asked]))).toEqual([200, { read: [], stopped: [asked] }]);
    expect(w.rows().messages[0]).toMatchObject({ state: 'stopped', reason: 'tries', tries: 3 });
    expect(await status(w.again([asked]))).toBe(201);
    expect(w.rows().messages[0]).toMatchObject({ state: 'waiting', reason: null, tries: 0, read_at: null });
  });
});

describe('POST /mac/live/replies', () => {
  it('stores the reply, marks its messages answered, and answers 201 with its id', async () => {
    const w = await liveWorld();
    const asked = [await w.seed('v2-tap'), await w.seed('v2-tap')];
    const body = replyBody(w, asked, { text: 'two\nlines' });
    expect(await got(await replies(w, body))).toEqual([201, { id: body.id }]);
    expect(w.rows().messages.map((m) => [m.kind, m.state, m.reply])).toEqual([['say', 'answered', body.id], ['say', 'answered', body.id], ['reply', 'kept', null]]);
    expect(w.rows().messages[2]).toMatchObject({ id: body.id, chat: 'v2-tap', author: 'stand-in', text: 'two\nlines', session: null, signature: null });
    expect(w.rows().cards).toEqual([]);
  });

  it('stores a card of words as offered, and a card of an item as asked', async () => {
    const w = await liveWorld();
    const words = wordsCard(w, { replaces: { item: 'v2-tap' } });
    const one = replyBody(w, [await w.seed('v2-tap')], { card: words });
    expect(await status(replies(w, one))).toBe(201);
    const item = { id: w.nextId(), item: 'v2-confirm' };
    const two = replyBody(w, [await w.seed('~lead')], { chat: '~lead', card: item });
    expect(await status(replies(w, two))).toBe(201);
    expect(await w.live.card(P, words.id as string)).toMatchObject({ chat: 'v2-tap', reply: one.id, words: words.words, settles: words.settles, why: words.reason, replaces: { item: 'v2-tap' }, state: 'offered' });
    expect(await w.live.card(P, item.id)).toMatchObject({ chat: '~lead', reply: two.id, words: null, item: 'v2-confirm', state: 'asked' });
  });

  it('stores the reply to an item that has left the display', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap');
    await w.show(WITHOUT_TAP);
    expect(await status(replies(w, replyBody(w, [asked], { card: wordsCard(w) })))).toBe(201);
    expect(w.rows().messages[0]).toMatchObject({ state: 'answered' });
  });

  it('takes a card of an item the display does not show yet', async () => {
    const w = await liveWorld();
    const card = { id: w.nextId(), item: 'not-shown-yet' };
    expect(await status(replies(w, replyBody(w, [await w.seed('v2-tap')], { card })))).toBe(201);
    expect(await w.live.card(P, card.id)).toMatchObject({ item: 'not-shown-yet', state: 'asked' });
  });

  it('a repeat is 200 and writes nothing; other content under the id, or another reply\'s card id, is 409 used', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap');
    const card = wordsCard(w);
    const body = replyBody(w, [asked], { card });
    expect(await status(replies(w, body))).toBe(201);
    const before = w.rows();
    expect(await got(await replies(w, body))).toEqual([200, { id: body.id }]);
    for (const [name, over] of [
      ['text', { text: 'other' }],
      ['chat', { chat: '~lead' }],
      ['answers', { answers: [idOf(77)] }],
      ['no card', { card: null }],
      ['card words', { card: { ...card, words: 'Other words.' } }],
      ['the id of a message', { id: asked }],
    ] as const) {
      expect([name, await got(await replies(w, { ...body, ...over }))]).toEqual([name, [409, { error: 'used' }]]);
    }
    expect(w.rows()).toEqual(before);
    const next = await w.seed('v2-tap');
    expect(await got(await replies(w, replyBody(w, [next], { card })))).toEqual([409, { error: 'used' }]);
  });

  it('a message that does not wait in the chat is 409 not-waiting, and nothing is stored', async () => {
    const w = await liveWorld();
    const waits = await w.seed('v2-tap');
    const done = await w.seed('v2-tap');
    await w.live.stop(P, [{ id: done, again: null }], 'stop', w.now());
    const elsewhere = await w.seed('~lead');
    const before = w.rows();
    for (const [name, answers] of [['stopped', [waits, done]], ['another chat', [elsewhere]], ['unknown', [idOf(77)]]] as const) {
      expect([name, await got(await replies(w, replyBody(w, [...answers], { card: wordsCard(w) })))]).toEqual([name, [409, { error: 'not-waiting' }]]);
    }
    expect(w.rows()).toEqual(before);
  });

  it('a text with a fault is 422 text; one of the most a reply may be is stored', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap');
    const before = w.rows();
    for (const text of ['', '   \n ', 'x'.repeat(LIVE_REPLY_MAX + 1), `a${NUL}b`]) {
      expect([text.length, await got(await replies(w, replyBody(w, [asked], { text })))]).toEqual([text.length, [422, { error: 'text' }]]);
    }
    expect(w.rows()).toEqual(before);
    expect(await status(replies(w, replyBody(w, [asked], { text: 'x'.repeat(LIVE_REPLY_MAX) })))).toBe(201);
  });

  it('a reply with a card whose words hold a fault is 422 card and stores nothing', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap');
    const before = w.rows();
    const card = wordsCard(w);
    const body = replyBody(w, [asked], { card });
    for (const [name, over] of [
      ['no words', { words: '' }],
      ['words too long', { words: 'x'.repeat(SAY_MAX + 1) }],
      ['words with NUL', { words: `a${NUL}b` }],
      ['no reason', { reason: ' ' }],
      ['a reason of two lines', { reason: 'one\ntwo' }],
      ['a reason too long', { reason: 'x'.repeat(CARD_REASON_MAX + 1) }],
      ['an empty settles line', { settles: ['fine', ''] }],
      ['a settles line too long', { settles: ['x'.repeat(CARD_LINE_MAX + 1)] }],
      ['a settles line of two lines', { settles: ['one\ntwo'] }],
    ] as const) {
      expect([name, await got(await replies(w, { ...body, card: { ...card, ...over } }))]).toEqual([name, [422, { error: 'card' }]]);
    }
    expect(w.rows()).toEqual(before);
    // The same ids with the fault gone: nothing of the refused tries holds them.
    const most = { ...card, words: 'x'.repeat(SAY_MAX), reason: 'y'.repeat(CARD_REASON_MAX), settles: ['z'.repeat(CARD_LINE_MAX)] };
    expect(await status(replies(w, { ...body, card: most }))).toBe(201);
  });

  it('an email address or a phone number anywhere in the reply or its card is 422 in today\'s words', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap');
    const before = w.rows();
    for (const [name, over] of [
      ['text', { text: EMAIL_TEXT }],
      ['text, a phone number', { text: PHONE_TEXT }],
      ['words', { card: wordsCard(w, { words: EMAIL_TEXT }) }],
      ['a settles line', { card: wordsCard(w, { settles: ['fine', PHONE_TEXT] }) }],
      ['the reason', { card: wordsCard(w, { reason: EMAIL_TEXT }) }],
    ] as const) {
      expect([name, await got(await replies(w, replyBody(w, [asked], over)))]).toEqual([name, [422, SCREENED]]);
    }
    expect(w.rows()).toEqual(before);
  });

  it('a body of the wrong shape is 400', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap');
    const card = wordsCard(w);
    const good = replyBody(w, [asked], { card });
    const without = (o: Row, k: string): Row => Object.fromEntries(Object.entries(o).filter(([n]) => n !== k));
    const many = Array.from({ length: 51 }, (_, i) => idOf(3000 + i));
    const bodies: [string, unknown][] = [
      ['not JSON', 'nothing'],
      ['an array', '[]'],
      ...Object.keys(good).map((k): [string, unknown] => [`no ${k}`, without(good, k)]),
      ['a key more', { ...good, extra: 1 }],
      ['a key name', { ...good, card: { ...card, jwk: 'x' } }],
      ['a short id', { ...good, id: '1' }],
      ['a bad chat', { ...good, chat: 'UPPER' }],
      // With no card, only the route's own check of the chat can refuse it.
      ['a bad chat and no card', { ...good, chat: 'UPPER', card: null }],
      ['text not a string', { ...good, text: 5 }],
      ['no answers', { ...good, answers: [] }],
      ['51 answers', { ...good, answers: many }],
      ['an answer twice', { ...good, answers: [asked, asked] }],
      ['answers not a list', { ...good, answers: asked }],
      ['a short answer id', { ...good, answers: ['1'] }],
      ['a card that is a string', { ...good, card: 'x' }],
      ['a card that is a list', { ...good, card: [] }],
      ['an empty card', { ...good, card: {} }],
      ...Object.keys(card).map((k): [string, unknown] => [`a card with no ${k}`, { ...good, card: without(card, k) }]),
      ['a card with a key more', { ...good, card: { ...card, at: w.now() } }],
      ['a card of an item and of words', { ...good, card: { ...card, item: 'v2-tap' } }],
      ['a card of words with a short id', { ...good, card: { ...card, id: '1' } }],
      ['words not a string', { ...good, card: { ...card, words: 5 } }],
      ['a reason not a string', { ...good, card: { ...card, reason: null } }],
      ['settles not a list', { ...good, card: { ...card, settles: 'x' } }],
      ['a settles line not a string', { ...good, card: { ...card, settles: [5] } }],
      ['more settles lines than a card holds', { ...good, card: { ...card, settles: Array.from({ length: SETTLES_MAX + 1 }, () => 'a line') } }],
      ['replaces of no form', { ...good, card: { ...card, replaces: {} } }],
      ['replaces itself', { ...good, card: { ...card, replaces: { card: card.id } } }],
      ['a card of an item with a short id', { ...good, card: { id: '1', item: 'v2-tap' } }],
      ['a card of an item with a bad item', { ...good, card: { id: idOf(78), item: 'Not An Item' } }],
    ];
    const before = w.rows();
    for (const [name, body] of bodies) expect([name, await status(replies(w, body))]).toEqual([name, 400]);
    expect(w.rows()).toEqual(before);
  });

  it('a write the store refuses is 422 guard', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap');
    w.failWrites();
    expect(await got(await replies(w, replyBody(w, [asked])))).toEqual([422, { error: 'guard' }]);
  });
});

describe('POST /mac/live/stopped', () => {
  it('stops the waiting messages named, with the reason, and counts them', async () => {
    const w = await liveWorld();
    for (const reason of STOP_REASONS) {
      const asked = [await w.seed('v2-tap'), await w.seed('~lead')];
      expect([reason, await got(await stopped(w, asked, reason))]).toEqual([reason, [200, { marked: 2 }]]);
      expect(w.rows().messages.slice(-2).map((m) => [m.state, m.reason])).toEqual([['stopped', reason], ['stopped', reason]]);
      expect(await got(await stopped(w, asked, reason))).toEqual([200, { marked: 0 }]);
    }
  });

  it('a stop made before an ask-again undoes it not; one that names the again stops it', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap');
    await w.live.stop(P, [{ id: asked, again: null }], 'stop', w.now());
    const again = w.nextId();
    expect(await status(w.again([asked], { id: again }))).toBe(201);
    expect(await got(await stopped(w, [asked]))).toEqual([200, { marked: 0 }]);
    expect(w.rows().messages[0]).toMatchObject({ state: 'waiting' });
    expect(await got(await stopped(w, [asked], 'time', again))).toEqual([200, { marked: 1 }]);
    expect(w.rows().messages[0]).toMatchObject({ state: 'stopped', reason: 'time' });
  });

  it('a body of the wrong shape is 400; 50 messages are taken', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap');
    const one = { id: asked, again: null };
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: idOf(3000 + i), again: null }));
    const good = { messages: [one], reason: 'stop' };
    const bodies: [string, unknown][] = [
      ['no messages key', { reason: 'stop' }],
      ['no reason', { messages: [one] }],
      ['a key more', { ...good, extra: 1 }],
      ['no messages', { ...good, messages: [] }],
      ['51 messages', { ...good, messages: many(51) }],
      ['not a list', { ...good, messages: one }],
      ['a bare id', { ...good, messages: [asked] }],
      ['no again', { ...good, messages: [{ id: asked }] }],
      ['a message with a key more', { ...good, messages: [{ ...one, extra: 1 }] }],
      ['a short id', { ...good, messages: [{ id: '1', again: null }] }],
      ['a short again', { ...good, messages: [{ id: asked, again: '1' }] }],
      ['an id twice', { ...good, messages: [one, one] }],
      ['an id twice, with two agains', { ...good, messages: [one, { id: asked, again: idOf(9) }] }],
      ['a reason of no such kind', { ...good, reason: 'bored' }],
      ['a reason that is not a string', { ...good, reason: null }],
    ];
    for (const [name, body] of bodies) expect([name, await status(w.mac('POST', '/live/stopped', body))]).toEqual([name, 400]);
    expect(w.rows().messages[0]).toMatchObject({ state: 'waiting' });
    expect(await got(await w.mac('POST', '/live/stopped', { ...good, messages: many(50) }))).toEqual([200, { marked: 0 }]);
  });
});

describe('POST /mac/live/read and /mac/live/stopped', () => {
  it('a write the store refuses is 422 guard, and any other failure is the site\'s own 500', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap');
    w.failWrites();
    expect(await got(await read(w, [asked]))).toEqual([422, { error: 'guard' }]);
    expect(await got(await stopped(w, [asked]))).toEqual([422, { error: 'guard' }]);
    w.failPrepare(/UPDATE live_message/);
    expect(await got(await read(w, [asked]))).toEqual([500, { error: 'Something went wrong' }]);
    expect(await got(await stopped(w, [asked]))).toEqual([500, { error: 'Something went wrong' }]);
    expect(w.rows().messages[0]).toMatchObject({ state: 'waiting', tries: 0 });
  });

  it('a list of ids holds 1 to 50, none twice', async () => {
    const w = await liveWorld();
    const many = (n: number) => Array.from({ length: n }, (_, i) => idOf(3000 + i));
    const bodies: [string, unknown][] = [
      ['no key', {}],
      ['a key more', { messages: [idOf(1)], extra: 1 }],
      ['none', { messages: [] }],
      ['51', { messages: many(51) }],
      ['twice', { messages: [idOf(1), idOf(1)] }],
      ['not a list', { messages: idOf(1) }],
      ['a short id', { messages: ['1'] }],
      ['not a string', { messages: [5] }],
    ];
    for (const [name, body] of bodies) expect([name, await status(w.mac('POST', '/live/read', body))]).toEqual([name, 400]);
    expect(await got(await read(w, many(50)))).toEqual([200, { read: [], stopped: [] }]);
  });
});

describe('POST /mac/live/cards', () => {
  it('moves a sent card to had, asked, turned-down or refused: 204, then 200 for the repeat', async () => {
    const w = await liveWorld();
    for (const [state, item, line] of [
      ['had', null, null],
      ['asked', 'not-shown-yet', null],
      ['turned-down', null, 'Not this week.'],
      ['refused', null, 'x'.repeat(CARD_LINE_MAX)],
    ] as const) {
      const card = await sentCard(w);
      expect([state, await got(await cards(w, card.id, state, item, line))]).toEqual([state, [204, null]]);
      const after = await w.live.card(P, card.id);
      expect(after).toMatchObject({ state, item, line });
      expect([state, await got(await cards(w, card.id, state, item, line))]).toEqual([state, [200, { id: card.id }]]);
      expect(await w.live.card(P, card.id)).toEqual(after);
    }
  });

  it('stores a line of two lines as sent: it is shown in the chat and copied into no item', async () => {
    const w = await liveWorld();
    const card = await sentCard(w);
    const line = 'Not this week.\nAsk me again on Monday.';
    expect(await status(cards(w, card.id, 'turned-down', null, line))).toBe(204);
    expect(await w.live.card(P, card.id)).toMatchObject({ state: 'turned-down', line });
  });

  it('a move the card\'s state does not allow is 409 not-now', async () => {
    const w = await liveWorld();
    const offered = await w.offer('v2-tap');
    expect(await got(await cards(w, offered.id, 'had'))).toEqual([409, { error: 'not-now' }]);
    const card = await sentCard(w);
    expect(await status(cards(w, card.id, 'asked', 'v2-tap'))).toBe(204);
    expect(await got(await cards(w, card.id, 'asked', 'v2-confirm'))).toEqual([409, { error: 'not-now' }]);
    expect(await got(await cards(w, card.id, 'refused', null, 'No.'))).toEqual([409, { error: 'not-now' }]);
    expect(await w.live.card(P, card.id)).toMatchObject({ state: 'asked', item: 'v2-tap', line: null });
  });

  it('a card that is not there is 404', async () => {
    const w = await liveWorld();
    expect(await got(await cards(w, idOf(77), 'had'))).toEqual([404, { error: 'Not found' }]);
  });

  it('a body of the wrong shape is 400: an item with asked alone, a line with turned-down and refused alone', async () => {
    const w = await liveWorld();
    const card = await sentCard(w);
    const good = { card: card.id, state: 'had', item: null, line: null };
    const bodies: [string, unknown][] = [
      ...Object.keys(good).map((k): [string, unknown] => [`no ${k}`, Object.fromEntries(Object.entries(good).filter(([n]) => n !== k))]),
      ['a key more', { ...good, extra: 1 }],
      ['a short card', { ...good, card: '1' }],
      ...['offered', 'sent', 'replaced', 'done', ''].map((state): [string, unknown] => [`state ${state}`, { ...good, state }]),
      ['had with an item', { ...good, item: 'v2-tap' }],
      ['had with a line', { ...good, line: 'x' }],
      ['asked with no item', { ...good, state: 'asked' }],
      ['asked with a bad item', { ...good, state: 'asked', item: 'Not An Item' }],
      ['asked with a line', { ...good, state: 'asked', item: 'v2-tap', line: 'x' }],
      ['turned-down with no line', { ...good, state: 'turned-down' }],
      ['turned-down with an item', { ...good, state: 'turned-down', line: 'x', item: 'v2-tap' }],
      ['refused with no line', { ...good, state: 'refused' }],
      ['refused with a line that is not a string', { ...good, state: 'refused', line: 5 }],
      ['refused with an item', { ...good, state: 'refused', line: 'x', item: 'v2-tap' }],
    ];
    for (const [name, body] of bodies) expect([name, await status(w.mac('POST', '/live/cards', body))]).toEqual([name, 400]);
    expect(await w.live.card(P, card.id)).toEqual(card);
  });

  it('a line with a fault is 422 text, one the screen refuses 422 in today\'s words', async () => {
    const w = await liveWorld();
    const card = await sentCard(w);
    for (const state of ['turned-down', 'refused']) {
      for (const line of ['', '  ', 'x'.repeat(CARD_LINE_MAX + 1), `a${NUL}b`]) {
        expect([state, line.length, await got(await cards(w, card.id, state, null, line))]).toEqual([state, line.length, [422, { error: 'text' }]]);
      }
      for (const line of [EMAIL_TEXT, PHONE_TEXT]) expect([state, line, await got(await cards(w, card.id, state, null, line))]).toEqual([state, line, [422, SCREENED]]);
    }
    expect(await w.live.card(P, card.id)).toEqual(card);
  });

  it('a write the store refuses is 422 guard', async () => {
    const w = await liveWorld();
    const card = await sentCard(w);
    w.failWrites();
    expect(await got(await cards(w, card.id, 'had'))).toEqual([422, { error: 'guard' }]);
  });
});

/** The four POSTs of the Mac, each of the right shape. */
const posts = (w: World): [string, Row][] => [
  ['/live/read', { messages: [idOf(2)] }],
  ['/live/replies', replyBody(w, [idOf(2)])],
  ['/live/stopped', { messages: [{ id: idOf(2), again: null }], reason: 'stop' }],
  ['/live/cards', { card: idOf(3), state: 'had', item: null, line: null }],
];

describe('the size of a body and the order of the checks', () => {
  it('a reply\'s body is capped at 131,072 bytes, the others at 16,384, counted in bytes', async () => {
    const w = await liveWorld();
    const wide = String.fromCharCode(0x20ac); // three bytes
    for (const [path, max] of [['/live/replies', 131_072], ['/live/read', 16_384], ['/live/stopped', 16_384], ['/live/cards', 16_384]] as const) {
      expect([path, await status(w.mac('POST', path, 'x'.repeat(max + 1)))]).toEqual([path, 413]);
      expect([path, await status(w.mac('POST', path, wide.repeat(Math.floor(max / 3) + 1)))]).toEqual([path, 413]);
      expect([path, await status(w.mac('POST', path, 'x'.repeat(max)))]).toEqual([path, 400]);
    }
  });

  it('says not-ready without the tables, after size and shape and before the text', async () => {
    const w = await liveWorld({ tables: false });
    expect(await got(await waiting(w))).toEqual([503, { error: 'not-ready' }]);
    for (const [path, body] of posts(w)) {
      expect([path, await status(w.mac('POST', path, 'x'.repeat(131_073)))]).toEqual([path, 413]);
      expect([path, await status(w.mac('POST', path, { ...body, extra: 1 }))]).toEqual([path, 400]);
      expect([path, await got(await w.mac('POST', path, body))]).toEqual([path, [503, { error: 'not-ready' }]]);
    }
    const bad = replyBody(w, [idOf(2)], { text: '', card: wordsCard(w, { words: '' }) });
    expect(await got(await replies(w, bad))).toEqual([503, { error: 'not-ready' }]);
    expect(await got(await cards(w, idOf(3), 'refused', null, ''))).toEqual([503, { error: 'not-ready' }]);
  });

  it('the text, then the card, then the screen, then the write', async () => {
    const w = await liveWorld();
    // None of the answers waits, so the write would say not-waiting.
    const two = (text: string, over: Row) => replies(w, replyBody(w, [idOf(77)], { text, card: wordsCard(w, over) }));
    expect(await got(await two('', { words: '' }))).toEqual([422, { error: 'text' }]);
    expect(await got(await two(`${EMAIL_TEXT}${NUL}`, {}))).toEqual([422, { error: 'text' }]);
    expect(await got(await two(EMAIL_TEXT, { words: '' }))).toEqual([422, { error: 'card' }]);
    expect(await got(await two('fine', { words: `${EMAIL_TEXT}${NUL}` }))).toEqual([422, { error: 'card' }]);
    expect(await got(await two(EMAIL_TEXT, {}))).toEqual([422, SCREENED]);
    expect(await got(await two('fine', {}))).toEqual([409, { error: 'not-waiting' }]);
    // A card that is not there: its line is looked at first.
    expect(await got(await cards(w, idOf(77), 'refused', null, `${EMAIL_TEXT}${NUL}`))).toEqual([422, { error: 'text' }]);
    expect(await got(await cards(w, idOf(77), 'refused', null, EMAIL_TEXT))).toEqual([422, SCREENED]);
    expect(await status(cards(w, idOf(77), 'refused', null, 'No.'))).toBe(404);
    expect(w.rows()).toEqual({ messages: [], cards: [] });
  });
});

/** The five routes, each with a request that reaches its handler. */
const five = (w: World): ['GET' | 'POST', string, Row | undefined][] => [
  ['GET', '/live/waiting', undefined],
  ...posts(w).map(([path, body]): ['POST', string, Row] => ['POST', path, body]),
];

describe('across the Mac\'s routes', () => {
  it('stand under the project\'s prefix in the list form', async () => {
    const w = await liveWorld({ list: true });
    const asked = await w.seed('v2-tap');
    expect((await copy(w)).chats.map((c) => c.waiting)).toEqual([[asked]]);
    expect(await got(await read(w, [asked]))).toEqual([200, { read: [asked], stopped: [] }]);
    expect(await status(replies(w, replyBody(w, [asked])))).toBe(201);
    expect(await got(await stopped(w, [asked]))).toEqual([200, { marked: 0 }]);
    expect(await status(cards(w, idOf(77), 'had'))).toBe(404);
  });

  it('every one is 404 with LIVE off, CHAT off, ANSWERS off or no live store', async () => {
    const w = await liveWorld();
    for (const [name, env] of [
      ['LIVE missing', { LIVE: undefined }],
      ['LIVE off', { LIVE: 'off' }],
      ['CHAT off', { CHAT: 'off' }],
      ['ANSWERS off', { ANSWERS: 'off' }],
    ] as const) {
      for (const [method, path, body] of five(w)) expect([name, path, await status(w.mac(method, path, body, { env }))]).toEqual([name, path, 404]);
    }
    const bare = await liveWorld({ store: false });
    for (const [method, path, body] of five(bare)) expect([path, await status(bare.mac(method, path, body))]).toEqual([path, 404]);
  });

  it('refuses a reader, the owner too', async () => {
    const w = await liveWorld();
    for (const [method, path, body] of five(w)) {
      for (const who of ['owner', 'sam'] as const) expect([who, path, await status(w.call(who, method, `/mac${path}`, body))]).toEqual([who, path, 403]);
    }
  });

  it('a change moves the page\'s counter once, nothing else moves it, and none moves the Mac\'s', async () => {
    const w = await liveWorld();
    const one = await w.seed('v2-tap');
    const two = await w.seed('v2-tap');
    const card = await sentCard(w, 'v2-confirm');
    const seqs = async (): Promise<[number, number]> => {
      const page = await readSeq(w.db, P, 'page');
      const mac = await readSeq(w.db, P, 'mac');
      if (!page.ok || !mac.ok) throw new Error('no counter');
      return [page.seq, mac.seq];
    };
    const [page, mac] = await seqs();
    const body = replyBody(w, [one]);
    const steps: [string, () => Promise<Response>, number, number][] = [
      ['waiting', () => waiting(w), 200, 0],
      ['read', () => read(w, [one]), 200, 1],
      ['read of nothing', () => read(w, [idOf(77)]), 200, 0],
      ['reply', () => replies(w, body), 201, 1],
      ['reply again', () => replies(w, body), 200, 0],
      ['reply refused', () => replies(w, replyBody(w, [one])), 409, 0],
      ['stopped', () => stopped(w, [two]), 200, 1],
      ['stopped again', () => stopped(w, [two]), 200, 0],
      ['card', () => cards(w, card.id, 'had'), 204, 1],
      ['card again', () => cards(w, card.id, 'had'), 200, 0],
      ['card refused', () => cards(w, card.id, 'refused', null, 'No.'), 409, 0],
    ];
    let moved = 0;
    for (const [name, step, code, by] of steps) {
      expect([name, await status(step())]).toEqual([name, code]);
      moved += by;
      expect([name, await seqs()]).toEqual([name, [page + moved, mac]]);
    }
  });

  it('a read that only stops moves the page\'s counter', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap');
    for (let i = 0; i < 3; i++) await w.live.read(P, [asked], w.now());
    const before = await readSeq(w.db, P, 'page');
    expect(await got(await read(w, [asked]))).toEqual([200, { read: [], stopped: [asked] }]);
    const after = await readSeq(w.db, P, 'page');
    if (!before.ok || !after.ok) throw new Error('no counter');
    expect(after.seq).toBe(before.seq + 1);
  });

  it('today\'s waiting count and /mac/messages do not see a live message', async () => {
    const w = await liveWorld();
    expect(await status(w.say('hello'))).toBe(201);
    expect(await got(await w.mac('GET', '/waiting'))).toEqual([200, { messages: 0 }]);
    expect(await got(await w.mac('GET', '/messages'))).toEqual([200, { messages: [] }]);
  });

  it('no live route makes more than 25 queries, the lock included', async () => {
    const w = await liveWorld();
    const chats = ['~lead', 'v2-tap', 'v2-confirm', 'd-1', 'v2-bare'];
    const asked: string[] = [];
    for (const chat of chats) asked.push(await w.seed(chat), await w.seed(chat));
    const card = await w.offer('v2-tap');
    const made = async (name: string, request: () => Promise<Response>, code: number): Promise<void> => {
      const before = d1Calls(w.db);
      expect([name, await status(request())]).toEqual([name, code]);
      expect(d1Calls(w.db) - before, name).toBeLessThanOrEqual(25);
    };
    const body = replyBody(w, [asked[2]!], { card: wordsCard(w) });
    const again = await w.againRequest([asked[0]!], { chat: '~lead' });
    await made('send a card', () => w.tapCard(card), 204);
    await made('waiting', () => waiting(w), 200);
    await made('read', () => read(w, asked), 200);
    await made('replies', () => replies(w, body), 201);
    await made('replies, a repeat', () => replies(w, body), 200);
    await made('replies, not waiting', () => replies(w, replyBody(w, [asked[2]!], { card: wordsCard(w) })), 409);
    await made('stopped', () => stopped(w, [asked[0]!]), 200);
    await made('cards', () => cards(w, card.id, 'had'), 204);
    await made('cards, a repeat', () => cards(w, card.id, 'had'), 200);
    await made('cards, not now', () => cards(w, card.id, 'refused', null, 'No.'), 409);
    await made('a message', () => w.say('hello'), 201);
    await made('again', () => w.call('owner', 'POST', again.path, again.body), 201);
    await made('a chat', () => w.call('owner', 'GET', w.chatPath('v2-tap')), 200);
    await made('waiting, after', () => waiting(w), 200);
  });
});

// --- two projects

type Projects = Awaited<ReturnType<typeof projectsWorld>>;
const PROJECT_NAMES = ['alpha', 'beta'] as const;

interface Seeded { waiting: string; stopped: string; answered: string; reply: string; card: string }

/** For each project: a waiting message and a stopped one, an answered one with its reply, and a sent card. */
async function twoProjects(): Promise<{ w: Projects; ids: Record<'alpha' | 'beta', Seeded>; rows(): unknown }> {
  const w = await projectsWorld({ live: true, pulse: true, env: { LIVE: 'on' } });
  const store = liveStore(w.db);
  const ids = {} as Record<'alpha' | 'beta', Seeded>;
  for (const [i, p] of PROJECT_NAMES.entries()) {
    const n = 500 + 10 * i;
    const own: Seeded = { waiting: idOf(n), stopped: idOf(n + 1), answered: idOf(n + 2), reply: idOf(n + 3), card: idOf(n + 4) };
    const session = w.live[p].id;
    // Alpha's waiting message is in a chat beta has nothing in.
    for (const [id, chat] of [[own.waiting, p === 'alpha' ? 'v2-confirm' : 'v2-tap'], [own.stopped, 'v2-tap'], [own.answered, 'v2-tap']] as const) {
      expect(await store.say({ id, project: p, chat, text: `a message of ${p}`, model: null, effort: null, at: NOW, session, signature: `signature of ${p}`, author: 'owner' }, NOW)).toBe('ok');
    }
    await store.stop(p, [{ id: own.stopped, again: null }], 'stop', NOW);
    const card = { id: own.card, words: `words of ${p}`, settles: [], reason: `reason of ${p}`, replaces: null };
    expect(await store.reply(p, { id: own.reply, chat: 'v2-tap', text: `a reply of ${p}`, answers: [own.answered], card }, NOW)).toBe('ok');
    expect(await store.sendCard(p, own.card, { session, signature: `card signature of ${p}`, at: NOW }, NOW)).toBe('ok');
    ids[p] = own;
  }
  const rows = (): unknown => ({
    messages: w.raw.prepare('SELECT * FROM live_message ORDER BY seq').all(),
    cards: w.raw.prepare('SELECT * FROM live_card ORDER BY seq').all(),
  });
  return { w, ids, rows };
}

describe('the Mac\'s routes and the walls between projects', () => {
  it('the Mac\'s token of one project reaches no other project\'s chat', async () => {
    const { w, ids, rows } = await twoProjects();
    const before = rows();
    for (const [method, path, body] of [
      ['GET', 'waiting', undefined],
      ['POST', 'read', { messages: [ids.beta.waiting] }],
      ['POST', 'replies', { id: idOf(7), chat: 'v2-tap', text: 'x', answers: [ids.beta.waiting], card: null }],
      ['POST', 'stopped', { messages: [{ id: ids.beta.waiting, again: null }], reason: 'stop' }],
      ['POST', 'cards', { card: ids.beta.card, state: 'had', item: null, line: null }],
    ] as const) {
      expect([path, await status(w.call('alphaMac', method, `/mac/p/beta/live/${path}`, body))]).toEqual([path, 403]);
    }
    expect(rows()).toEqual(before);
    const res = await w.call('alphaMac', 'GET', '/mac/p/alpha/live/waiting');
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain(ids.alpha.waiting);
    for (const theirs of [...Object.values(ids.beta), 'of beta', w.live.beta.id]) expect([theirs, text.includes(theirs)]).toEqual([theirs, false]);
  });

  it('an id of one project is a miss under the other, on every live route: the same answer as for an id nobody made, and no row moves', async () => {
    const { w, ids, rows } = await twoProjects();
    const session = w.live.beta.id;
    const sign = async (message: string): Promise<string> => base64urlEncode(await signRaw(w.live.beta.key, new TextEncoder().encode(message)));
    const at = new Date(Date.parse(NOW)).toISOString();
    // Six minutes old: a message passes the signature and the repeat, and stops at its time, before any write.
    const stale = new Date(Date.parse(NOW) - 6 * 60_000).toISOString();
    const owner = (method: string, path: string, body?: unknown) => w.call('owner', method, `/api/p/beta/live/${path}`, body, 'beta');
    const mac = (method: string, path: string, body?: unknown) => w.call('betaMac', method, `/mac/p/beta/live/${path}`, body);
    const reply = (over: Row) => mac('POST', 'replies', { id: idOf(7), chat: 'v2-tap', text: 'x', answers: [idOf(9001)], card: null, ...over });
    const before = rows();

    const calls: [string, number, string, string, (id: string) => Promise<Response>][] = [
      ['a message under its id', 422, ids.alpha.stopped, idOf(9002), async (id) => {
        const say = { id, project: 'beta', chat: 'v2-tap', text: 'a message of alpha', model: null, effort: null, at: stale };
        return owner('POST', 'chats/v2-tap', { id, session, text: say.text, model: null, effort: null, at: stale, signature: await sign(sayMessage(session, say)) });
      }],
      ['ask again', 409, ids.alpha.stopped, idOf(9003), async (id) => {
        const again = { id: idOf(8), project: 'beta', chat: 'v2-tap', messages: [id], at };
        return owner('POST', 'chats/v2-tap/again', { id: again.id, session, messages: [id], at, signature: await sign(againMessage(session, again)) });
      }],
      ['a chat only alpha wrote in', 200, 'v2-confirm', 'v2-bare', (chat) => owner('GET', `chats/${chat}`)],
      ['send a card', 404, ids.alpha.card, idOf(9004), (id) => owner('POST', `cards/${id}`, { session, at, signature: 'A'.repeat(86) })],
      ['read', 200, ids.alpha.waiting, idOf(9005), (id) => mac('POST', 'read', { messages: [id] })],
      ['replies, to its message', 409, ids.alpha.waiting, idOf(9006), (id) => reply({ chat: 'v2-confirm', answers: [id] })],
      ['replies, under its reply id', 409, ids.alpha.reply, idOf(9007), (id) => reply({ id, text: 'a reply of alpha' })],
      ['replies, with its card id', 409, ids.alpha.card, idOf(9008), (id) => reply({ card: { id, item: 'v2-tap' } })],
      ['stopped', 200, ids.alpha.waiting, idOf(9009), (id) => mac('POST', 'stopped', { messages: [{ id, again: null }], reason: 'stop' })],
      ['cards', 404, ids.alpha.card, idOf(9010), (id) => mac('POST', 'cards', { card: id, state: 'had', item: null, line: null })],
    ];
    for (const [name, code, theirs, madeUp, call] of calls) {
      const made = await got(await call(madeUp));
      expect([name, made[0]]).toEqual([name, code]);
      expect([name, await got(await call(theirs))]).toEqual([name, made]);
    }
    // The ninth route names no id: what waits under beta holds nothing of alpha's.
    const text = await (await mac('GET', 'waiting')).text();
    expect(text).toContain(ids.beta.waiting);
    for (const theirs of [...Object.values(ids.alpha), 'of alpha', w.live.alpha.id]) expect([theirs, text.includes(theirs)]).toEqual([theirs, false]);
    expect(rows()).toEqual(before);
  });
});
