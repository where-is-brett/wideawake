import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { base64urlDecode, base64urlEncode } from '../../format/contract.js';
import { NAMES_MAX, SAY_MAX, sayMessage } from '../../format/live-message.js';
import { madeUpKey, signRaw } from '../../format/test-p256.ts';
import { counted } from '../src/counted-d1.ts';
import { liveStore } from '../src/live-store.ts';
import type { CardOffer, CardState, LiveMessage, LiveStore } from '../src/live-store.ts';
import { webcryptoVerifyRaw } from '../src/passkey.ts';
import type { D1Like } from '../src/store.ts';
import { d1Calls } from './answers-d1.ts';
import { flipByte, idOf, makeChains, put } from './answer-chains.ts';
import { liveD1 } from './live-d1.ts';

const A = 'alpha';
const B = 'beta';
const NOW = '2026-12-23T10:00:00.000Z';
const LATER = '2026-12-23T10:30:00.000Z';
const HOUR = 60 * 60 * 1000;
const ago = (hours: number): string => new Date(Date.parse(NOW) - hours * HOUR).toISOString();

type World = ReturnType<typeof liveD1> & { store: LiveStore };
function world(opts?: { live?: boolean }): World {
  const t = liveD1(opts);
  return { ...t, store: liveStore(t.db) };
}

// --- rows seeded by hand

type Cols = Record<string, SQLInputValue>;
function insert(raw: DatabaseSync, table: 'live_message' | 'live_card', row: Cols): void {
  const names = Object.keys(row);
  raw.prepare(`INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...Object.values(row));
}
/** A message row; without `over`, a waiting `say` of alpha in the chat `q-1`. */
function seed(w: World, n: number, over: Cols = {}): string {
  const id = typeof over.id === 'string' ? over.id : idOf(n);
  insert(w.raw, 'live_message', {
    project: A, id, chat: 'q-1', kind: 'say', author: 'owner', text: 'hello', at: NOW, received_at: NOW,
    session: idOf(900), signature: 'sig', state: 'waiting', ...over,
  });
  return id;
}
/** A card row; without `over`, an offered card of alpha in the chat `q-1`. */
function seedCard(w: World, n: number, over: Cols = {}): string {
  const id = typeof over.id === 'string' ? over.id : idOf(n);
  insert(w.raw, 'live_card', {
    project: A, id, chat: 'q-1', reply: idOf(n + 5000), words: 'do it', settles: '[]', why: 'asked for', state: 'offered', ...over,
  });
  return id;
}

const messageRows = (w: World): Record<string, unknown>[] => w.raw.prepare('SELECT * FROM live_message ORDER BY project, seq').all() as Record<string, unknown>[];
const cardRows = (w: World): Record<string, unknown>[] => w.raw.prepare('SELECT * FROM live_card ORDER BY project, seq').all() as Record<string, unknown>[];
const rows = (w: World): unknown => ({ messages: messageRows(w), cards: cardRows(w) });

const msg = async (w: World, id: string, project = A): Promise<LiveMessage> => {
  const m = await w.store.message(project, id);
  if (m === null) throw new Error(`no message ${id}`);
  return m;
};
const stateOf = async (w: World, id: string): Promise<string> => (await msg(w, id)).state;
const cardState = async (w: World, id: string): Promise<CardState | undefined> => (await w.store.card(A, id))?.state;
/** The ids in the order given: every list of the store is oldest first. */
const ids = (list: readonly { id: string }[]): string[] => list.map((x) => x.id);
const span = (from: number, to: number): number[] => Array.from({ length: to - from + 1 }, (_, i) => from + i);

// --- what a caller hands over

const sayOf = (n: number, over: Partial<Parameters<LiveStore['say']>[0]> = {}): Parameters<LiveStore['say']>[0] => ({
  id: idOf(n), project: A, chat: 'q-1', text: 'hello', model: null, effort: null, at: NOW, session: idOf(900), signature: 'sig', author: 'owner', ...over,
});
const againOf = (n: number, messages: string[], over: Partial<Parameters<LiveStore['again']>[0]> = {}): Parameters<LiveStore['again']>[0] => ({
  id: idOf(n), project: A, chat: 'q-1', messages, at: NOW, session: idOf(900), signature: 'sig', author: 'owner', ...over,
});
type Reply = Parameters<LiveStore['reply']>[1];
const replyOf = (n: number, answers: string[], over: Partial<Reply> = {}): Reply => ({ id: idOf(n), chat: 'q-1', text: 'an answer', answers, card: null, ...over });
const wordsCard = (n: number, over: Partial<Extract<CardOffer, { words: string }>> = {}): CardOffer => ({
  id: idOf(n), words: 'ship it', settles: ['one', 'two'], reason: 'you said so', replaces: null, ...over,
});
const SIGNED = { session: idOf(901), signature: 'card-sig', at: '2026-12-23T09:59:00.000Z' };

/** What `stop` is told of each message: its id and the `again` seen on it, none unless given. */
const seen = (list: string[], again: string | null = null): Parameters<LiveStore['stop']>[1] => list.map((id) => ({ id, again }));

/** The store over a database that runs `other` once, just before the first batch that writes. */
function between(w: World, other: () => Promise<unknown>): { store: LiveStore; ran(): boolean } {
  let ran = false;
  const db: D1Like = {
    prepare: (sql) => w.db.prepare(sql),
    async batch(s) {
      if (!ran && s.some((x) => /\b(INSERT|UPDATE)\b/i.test((x as { sql: string }).sql))) {
        ran = true;
        await other();
      }
      return w.db.batch(s);
    },
  };
  return { store: liveStore(db), ran: () => ran };
}

// --- the cases

describe('reading one row', () => {
  it('holds is true with the tables, and false without them or with a changed schema', async () => {
    expect(await world().store.holds()).toBe(true);
    expect(await world({ live: false }).store.holds()).toBe(false);
    const w = world();
    w.raw.exec('CREATE TRIGGER t AFTER INSERT ON live_message BEGIN SELECT 1; END');
    expect(await w.store.holds()).toBe(false);
  });

  it('message gives the whole row of its project, and null for an unknown id or another project', async () => {
    const w = world();
    expect(await w.store.say(sayOf(1, { model: 'm-1', effort: 'high', at: LATER }), NOW)).toBe('ok');
    expect(await w.store.message(A, idOf(1))).toEqual({
      seq: expect.any(Number), id: idOf(1), chat: 'q-1', kind: 'say', author: 'owner', text: 'hello', names: [], at: LATER, receivedAt: NOW,
      session: idOf(900), signature: 'sig', model: 'm-1', effort: 'high', state: 'waiting', reason: null, readAt: null, tries: 0, reply: null, again: null,
    });
    expect(await w.store.message(A, idOf(2))).toBeNull();
    expect(await w.store.message(B, idOf(1))).toBeNull();
  });

  it('card gives the whole row of its project, and null for an unknown id or another project', async () => {
    const w = world();
    const id = seedCard(w, 1, { settles: '["a","b"]', replaces: JSON.stringify({ item: 'q-9' }) });
    expect(await w.store.card(A, id)).toEqual({
      seq: expect.any(Number), id, chat: 'q-1', reply: idOf(5001), words: 'do it', settles: ['a', 'b'], why: 'asked for', replaces: { item: 'q-9' },
      item: null, state: 'offered', line: null, at: null, session: null, signature: null, sentAt: null, hadAt: null, doneAt: null,
    });
    expect(await w.store.card(A, idOf(2))).toBeNull();
    expect(await w.store.card(B, id)).toBeNull();
  });
});

describe('sessions', () => {
  it('gives each session with its switch, an off session alone having one, and checks no signature', async () => {
    const w = world();
    const ch = await makeChains();
    const device = await madeUpKey();
    const on = (await ch.onSession(idOf(1), { project: A })).row;
    const sw = await ch.offSwitch(idOf(2), device, { project: A });
    const off = (await ch.offSession(idOf(3), sw, device, { project: A })).row;
    const forged = (await ch.onSession(idOf(4), { project: A })).row;
    const bad = { ...forged, signature: flipByte(forged.signature!) };
    for (const s of [on, off, bad]) put(w.raw, 'sessions', s);
    put(w.raw, 'switches', sw);
    const c = counted(w.db);
    const got = await liveStore(c.db).sessions(A, [on.id, off.id, bad.id, idOf(77)]);
    expect(c.used()).toBe(1);
    expect(got.sort((x, y) => x.session.id.localeCompare(y.session.id))).toEqual([
      { session: on, sw: null },
      { session: off, sw },
      { session: bad, sw: null },
    ]);
    expect(await w.store.sessions(A, [])).toEqual([]);
  });

  it('leaves out another project\'s session and switch, and a row of the wrong shape', async () => {
    const w = world();
    const ch = await makeChains();
    const device = await madeUpKey();
    const theirs = (await ch.onSession(idOf(1), { project: B })).row;
    const sw = await ch.offSwitch(idOf(2), device, { project: B });
    const off = (await ch.offSession(idOf(3), sw, device, { project: A })).row;
    const odd = (await ch.onSession(idOf(4), { project: A })).row;
    for (const s of [theirs, off]) put(w.raw, 'sessions', s);
    put(w.raw, 'switches', sw);
    put(w.raw, 'sessions', { ...odd, mode: 'perhaps' });
    expect(await w.store.sessions(A, [theirs.id, off.id, odd.id])).toEqual([{ session: off, sw: null }]);
  });
});

describe('say', () => {
  it('stores a waiting message of its project', async () => {
    const w = world();
    expect(await w.store.say(sayOf(1), NOW)).toBe('ok');
    expect(await w.store.say(sayOf(1, { project: B, text: 'other' }), NOW)).toBe('ok');
    expect((await msg(w, idOf(1))).text).toBe('hello');
    expect((await msg(w, idOf(1), B)).text).toBe('other');
  });

  it('a repeat is same whatever the time, session and signature, and writes nothing, even once answered', async () => {
    const w = world();
    await w.store.say(sayOf(1), NOW);
    const before = rows(w);
    const repeat = sayOf(1, { at: LATER, session: idOf(902), signature: 'new' });
    expect(await w.store.say(repeat, LATER)).toBe('same');
    expect(rows(w)).toEqual(before);
    await w.store.reply(A, replyOf(2, [idOf(1)]), NOW);
    expect(await w.store.say(repeat, LATER)).toBe('same');
  });

  it('other content under the id differs and writes nothing', async () => {
    const w = world();
    await w.store.say(sayOf(1), NOW);
    seed(w, 2, { kind: 'reply', state: 'kept' });
    const before = rows(w);
    for (const over of [{ chat: 'q-2' }, { text: 'hello!' }, { model: 'm-1' }, { effort: 'low' }]) {
      expect(await w.store.say(sayOf(1, over), NOW), JSON.stringify(over)).toBe('differs');
    }
    expect(await w.store.say(sayOf(2), NOW)).toBe('differs');
    expect(rows(w)).toEqual(before);
  });

  it('an id stored between the look and the write is same or differs, never a second row', async () => {
    for (const [text, want] of [['hello', 'same'], ['else', 'differs']] as const) {
      const w = world();
      const b = between(w, () => w.store.say(sayOf(1, { text }), NOW));
      expect(await b.store.say(sayOf(1), NOW)).toBe(want);
      expect(b.ran()).toBe(true);
      expect(messageRows(w).map((r) => r.text)).toEqual([text]);
    }
  });

  it('keeps 2,000 characters with emoji, line breaks and quotes exactly, and the signature still checks', async () => {
    const w = world();
    const person = String.fromCodePoint(0x1f469, 0x200d, 0x1f4bb);
    const heart = String.fromCodePoint(0x2764, 0xfe0f);
    const head = `"one" 'two' \\ three\nfour\r\n\tfive ${person} ${heart} `;
    const face = String.fromCodePoint(0x1f600);
    let text = head + face.repeat(Math.floor((SAY_MAX - head.length) / 2));
    text += '"'.repeat(SAY_MAX - text.length);
    expect(text.length).toBe(SAY_MAX);
    const key = await madeUpKey();
    const say = { id: idOf(1), project: A, chat: 'q-1', text, model: 'm-1', effort: 'high', at: NOW };
    const signature = base64urlEncode(await signRaw(key, new TextEncoder().encode(sayMessage(idOf(900), say))));
    expect(await w.store.say({ ...say, session: idOf(900), signature, author: 'owner' }, NOW)).toBe('ok');
    const got = (await w.store.waiting(A, NOW)).chats[0]!.soFar[0]!;
    expect(got.text).toBe(text);
    const again = { id: got.id, project: A, chat: got.chat, text: got.text, model: got.model, effort: got.effort, at: got.at };
    const bytes = new TextEncoder().encode(sayMessage(got.session!, again));
    expect(await webcryptoVerifyRaw(key.raw65, base64urlDecode(got.signature!)!, bytes)).toBe(true);
  });
});

describe('again', () => {
  const stopped: Cols = { state: 'stopped', reason: 'tries', tries: 3, read_at: NOW };

  it('makes the stopped messages wait again, with no tries, no reason and not read, under its id', async () => {
    const w = world();
    const one = seed(w, 1, stopped);
    const two = seed(w, 2, stopped);
    expect(await w.store.again(againOf(10, [one, two], { at: LATER }), NOW)).toBe('ok');
    for (const id of [one, two]) expect(await msg(w, id)).toMatchObject({ state: 'waiting', tries: 0, reason: null, readAt: null, again: idOf(10) });
    expect(await msg(w, idOf(10))).toMatchObject({
      kind: 'again', chat: 'q-1', author: 'owner', text: '', names: [one, two], at: LATER, receivedAt: NOW,
      session: idOf(900), signature: 'sig', state: 'kept',
    });
  });

  it('changes nothing when one named message is not a stopped message of that chat and project', async () => {
    const w = world();
    const good = seed(w, 1, stopped);
    const others = {
      waiting: seed(w, 2),
      answered: seed(w, 3, { state: 'answered' }),
      'another chat': seed(w, 4, { ...stopped, chat: 'q-2' }),
      'another project': seed(w, 5, { ...stopped, project: B }),
      'an again row': seed(w, 6, { ...stopped, kind: 'again' }),
      unknown: idOf(77),
    };
    const before = rows(w);
    for (const [what, id] of Object.entries(others)) {
      expect(await w.store.again(againOf(10, [good, id]), NOW), what).toBe('not-stopped');
    }
    expect(rows(w)).toEqual(before);
  });

  it('a repeat is same and writes nothing, though the messages are no longer stopped', async () => {
    const w = world();
    const one = seed(w, 1, stopped);
    await w.store.again(againOf(10, [one]), NOW);
    const before = rows(w);
    expect(await w.store.again(againOf(10, [one], { at: LATER, session: idOf(902), signature: 'new' }), LATER)).toBe('same');
    expect(rows(w)).toEqual(before);
  });

  it('other names, another chat or another kind under the id differs and writes nothing', async () => {
    const w = world();
    const one = seed(w, 1, stopped);
    await w.store.again(againOf(10, [one]), NOW);
    const two = seed(w, 2, stopped);
    const said = seed(w, 3);
    const before = rows(w);
    expect(await w.store.again(againOf(10, [two]), NOW)).toBe('differs');
    expect(await w.store.again(againOf(10, [one], { chat: 'q-2' }), NOW)).toBe('differs');
    expect(await w.store.again(againOf(3, [two]), NOW)).toBe('differs');
    expect(said).toBe(idOf(3));
    expect(rows(w)).toEqual(before);
  });

  it('a message reopened between the look and the write is not-stopped, and the others stay stopped', async () => {
    const w = world();
    const one = seed(w, 1, stopped);
    const two = seed(w, 2, stopped);
    const b = between(w, () => w.store.again(againOf(11, [one]), NOW));
    expect(await b.store.again(againOf(10, [one, two]), NOW)).toBe('not-stopped');
    expect(b.ran()).toBe(true);
    expect(await w.store.message(A, idOf(10))).toBeNull();
    expect((await msg(w, one)).again).toBe(idOf(11));
    expect(await stateOf(w, two)).toBe('stopped');
  });

  it('the same again stored between the look and the write is same', async () => {
    const w = world();
    const one = seed(w, 1, stopped);
    const b = between(w, () => w.store.again(againOf(10, [one]), NOW));
    expect(await b.store.again(againOf(10, [one]), NOW)).toBe('same');
    expect(b.ran()).toBe(true);
    expect(messageRows(w)).toHaveLength(2);
  });
});

describe('reply', () => {
  it('stores the reply at the time of storing and marks every named message answered with its id', async () => {
    const w = world();
    const one = seed(w, 1);
    const two = seed(w, 2);
    const left = seed(w, 3);
    expect(await w.store.reply(A, replyOf(10, [one, two]), LATER)).toBe('ok');
    expect(await msg(w, idOf(10))).toMatchObject({
      kind: 'reply', chat: 'q-1', author: 'stand-in', text: 'an answer', names: [one, two], at: LATER, receivedAt: LATER,
      session: null, signature: null, model: null, effort: null, state: 'kept',
    });
    for (const id of [one, two]) expect(await msg(w, id)).toMatchObject({ state: 'answered', reply: idOf(10) });
    expect(await stateOf(w, left)).toBe('waiting');
    expect(cardRows(w)).toEqual([]);
  });

  it('stores a card with words as offered, and one with an item as asked', async () => {
    const w = world();
    const one = seed(w, 1);
    const two = seed(w, 2);
    expect(await w.store.reply(A, replyOf(10, [one], { card: wordsCard(20, { replaces: { card: idOf(19) } }) }), NOW)).toBe('ok');
    expect(await w.store.reply(A, replyOf(11, [two], { card: { id: idOf(21), item: 'q-7' } }), NOW)).toBe('ok');
    expect(await w.store.card(A, idOf(20))).toMatchObject({
      chat: 'q-1', reply: idOf(10), state: 'offered', words: 'ship it', settles: ['one', 'two'], why: 'you said so', replaces: { card: idOf(19) }, item: null,
    });
    expect(await w.store.card(A, idOf(21))).toMatchObject({ chat: 'q-1', reply: idOf(11), state: 'asked', item: 'q-7', words: null, settles: [], why: null, replaces: null });
    expect(cardRows(w)[0]).toMatchObject({ why: 'you said so', settles: '["one","two"]', replaces: JSON.stringify({ card: idOf(19) }) });
  });

  it('is not-waiting, and stores nothing, when one named message is not a waiting message of that chat and project', async () => {
    const w = world();
    const good = seed(w, 1);
    const others = {
      answered: seed(w, 2, { state: 'answered' }),
      stopped: seed(w, 3, { state: 'stopped' }),
      'another chat': seed(w, 4, { chat: 'q-2' }),
      'another project': seed(w, 5, { project: B }),
      'an again row': seed(w, 6, { kind: 'again', state: 'kept' }),
      'a reply row': seed(w, 7, { kind: 'reply', state: 'kept' }),
      unknown: idOf(77),
    };
    const before = rows(w);
    for (const [what, id] of Object.entries(others)) {
      expect(await w.store.reply(A, replyOf(10, [good, id], { card: wordsCard(20) }), NOW), what).toBe('not-waiting');
    }
    expect(rows(w)).toEqual(before);
  });

  it('two replies to one message: the second is not-waiting and stores nothing', async () => {
    const w = world();
    const one = seed(w, 1);
    expect(await w.store.reply(A, replyOf(10, [one]), NOW)).toBe('ok');
    const before = rows(w);
    expect(await w.store.reply(A, replyOf(11, [one], { card: wordsCard(20) }), NOW)).toBe('not-waiting');
    expect(rows(w)).toEqual(before);
  });

  it('a repeat is same and writes nothing, though its messages are answered and its card has moved on', async () => {
    const w = world();
    const one = seed(w, 1);
    const reply = replyOf(10, [one], { card: wordsCard(20) });
    await w.store.reply(A, reply, NOW);
    await w.store.sendCard(A, idOf(20), SIGNED, NOW);
    const before = rows(w);
    expect(await w.store.reply(A, reply, LATER)).toBe('same');
    expect(rows(w)).toEqual(before);
  });

  it('other text, answers, card or kind under the id differs and writes nothing', async () => {
    const w = world();
    const one = seed(w, 1);
    await w.store.reply(A, replyOf(10, [one], { card: wordsCard(20) }), NOW);
    const two = seed(w, 2);
    const before = rows(w);
    const card = wordsCard(20);
    const changed: [string, Reply][] = [
      ['text', replyOf(10, [one], { card, text: 'another' })],
      ['answers', replyOf(10, [two], { card })],
      ['chat', replyOf(10, [one], { card, chat: 'q-2' })],
      ['no card', replyOf(10, [one])],
      ['other words', replyOf(10, [one], { card: wordsCard(20, { words: 'wait' }) })],
      ['an item card', replyOf(10, [one], { card: { id: idOf(20), item: 'q-7' } })],
      ['another card id', replyOf(10, [one], { card: wordsCard(21) })],
    ];
    for (const [what, r] of changed) expect(await w.store.reply(A, r, NOW), what).toBe('differs');
    expect(await w.store.reply(A, replyOf(2, [two]), NOW)).toBe('differs');
    expect(rows(w)).toEqual(before);
  });

  it('a card that differs only in its reason, only in what it replaces or only in its item differs', async () => {
    const w = world();
    const one = seed(w, 1);
    const two = seed(w, 2);
    await w.store.reply(A, replyOf(10, [one], { card: wordsCard(20, { replaces: { card: idOf(19) } }) }), NOW);
    await w.store.reply(A, replyOf(11, [two], { card: { id: idOf(21), item: 'q-7' } }), NOW);
    const before = rows(w);
    const changed: [string, Reply][] = [
      ['reason', replyOf(10, [one], { card: wordsCard(20, { replaces: { card: idOf(19) }, reason: 'another' }) })],
      ['replaces', replyOf(10, [one], { card: wordsCard(20, { replaces: { card: idOf(18) } }) })],
      ['item', replyOf(11, [two], { card: { id: idOf(21), item: 'q-8' } })],
    ];
    for (const [what, r] of changed) expect(await w.store.reply(A, r, NOW), what).toBe('differs');
    expect(rows(w)).toEqual(before);
  });

  it('a reply under an id already used for other messages leaves the messages it names waiting', async () => {
    const w = world();
    const one = seed(w, 1);
    expect(await w.store.reply(A, replyOf(10, [one]), NOW)).toBe('ok');
    // One of the named messages no longer waits, so nothing is inserted and the id does not end the batch.
    const two = seed(w, 2);
    const before = rows(w);
    expect(await w.store.reply(A, replyOf(10, [one, two]), NOW)).toBe('differs');
    expect(await stateOf(w, two)).toBe('waiting');
    expect(rows(w)).toEqual(before);
  });

  it('an id already stored ends the whole batch: no message is marked and no card is stored', async () => {
    const w = world();
    const taken = seed(w, 10, { kind: 'reply', state: 'kept' });
    const one = seed(w, 1);
    const before = rows(w);
    expect(await w.store.reply(A, replyOf(10, [one], { card: wordsCard(20) }), NOW)).toBe('differs');
    expect(taken).toBe(idOf(10));
    expect(rows(w)).toEqual(before);
    const inserts = w.log.filter((sql) => /\bINSERT\s+(OR\s+\w+\s+)?INTO\s+live_message\b/i.test(sql));
    expect(inserts.length).toBeGreaterThan(0);
    for (const sql of inserts) expect(sql).not.toMatch(/OR\s+IGNORE|NOT\s+EXISTS|ON\s+CONFLICT/i);
  });

  it('a card id that another reply holds is differs, not guard, and nothing of the reply stands', async () => {
    const w = world();
    seedCard(w, 20);
    const one = seed(w, 1);
    const before = rows(w);
    expect(await w.store.reply(A, replyOf(10, [one], { card: wordsCard(20) }), NOW)).toBe('differs');
    expect(rows(w)).toEqual(before);
    seedCard(w, 21, { project: B });
    expect(await w.store.reply(A, replyOf(10, [one], { card: wordsCard(21) }), NOW)).toBe('ok');
  });

  it('a message stopped or answered between the look and the write is not-waiting, and nothing is stored', async () => {
    const cases: [string, (w: World, one: string) => Promise<unknown>][] = [
      ['stopped', (w, one) => w.store.stop(A, seen([one]), 'stop', NOW)],
      ['answered', (w, one) => w.store.reply(A, replyOf(11, [one]), NOW)],
    ];
    for (const [what, other] of cases) {
      const w = world();
      const one = seed(w, 1);
      const two = seed(w, 2);
      const b = between(w, () => other(w, one));
      expect(await b.store.reply(A, replyOf(10, [one, two], { card: wordsCard(20) }), NOW), what).toBe('not-waiting');
      expect(b.ran()).toBe(true);
      expect(await w.store.message(A, idOf(10))).toBeNull();
      expect(await w.store.card(A, idOf(20))).toBeNull();
      expect(await stateOf(w, two)).toBe('waiting');
    }
  });

  it('the same reply or card id stored between the look and the write is same or differs', async () => {
    for (const [other, want] of [
      [replyOf(10, [idOf(1)]), 'same'],
      [replyOf(10, [idOf(1)], { text: 'first' }), 'differs'],
    ] as const) {
      const w = world();
      seed(w, 1);
      const b = between(w, () => w.store.reply(A, other, NOW));
      expect(await b.store.reply(A, replyOf(10, [idOf(1)]), NOW)).toBe(want);
      expect(b.ran()).toBe(true);
      expect(messageRows(w)).toHaveLength(2);
    }
    const w = world();
    const one = seed(w, 1);
    const b = between(w, async () => seedCard(w, 20));
    expect(await b.store.reply(A, replyOf(10, [one], { card: wordsCard(20) }), NOW)).toBe('differs');
    expect(b.ran()).toBe(true);
    expect(await w.store.message(A, idOf(10))).toBeNull();
    expect(await stateOf(w, one)).toBe('waiting');
  });
});

describe('read', () => {
  it('adds a try and the time to each waiting message named', async () => {
    const w = world();
    const one = seed(w, 1);
    const two = seed(w, 2, { tries: 2 });
    const got = await w.store.read(A, [one, two], LATER);
    expect({ ...got, read: got.read.sort() }).toEqual({ read: [one, two], stopped: [] });
    expect(await msg(w, one)).toMatchObject({ tries: 1, readAt: LATER, state: 'waiting' });
    expect(await msg(w, two)).toMatchObject({ tries: 3, readAt: LATER, state: 'waiting' });
  });

  it('stops a message that already has 3 tries, with the reason tries, and names it', async () => {
    const w = world();
    const worn = seed(w, 1, { tries: 3 });
    const fresh = seed(w, 2);
    expect(await w.store.read(A, [worn, fresh], NOW)).toEqual({ read: [fresh], stopped: [worn] });
    expect(await msg(w, worn)).toMatchObject({ state: 'stopped', reason: 'tries', tries: 3 });
  });

  it('touches no message that does not wait, of another project or of another kind', async () => {
    const w = world();
    const list = [
      seed(w, 1, { state: 'answered' }),
      seed(w, 2, { state: 'stopped', tries: 3, reason: 'tries' }),
      seed(w, 3, { project: B }),
      seed(w, 4, { project: B, tries: 3 }),
      seed(w, 5, { kind: 'again', state: 'kept' }),
      seed(w, 6, { kind: 'reply', state: 'kept' }),
      idOf(77),
    ];
    const before = rows(w);
    expect(await w.store.read(A, list, NOW)).toEqual({ read: [], stopped: [] });
    expect(rows(w)).toEqual(before);
  });

  it('a message stopped, or brought to 3 tries, between the look and the write is held to what it then is', async () => {
    const w = world();
    const one = seed(w, 1);
    const b = between(w, () => w.store.stop(A, seen([one]), 'stop', NOW));
    expect(await b.store.read(A, [one], NOW)).toEqual({ read: [], stopped: [] });
    expect(b.ran()).toBe(true);
    expect(await msg(w, one)).toMatchObject({ state: 'stopped', reason: 'stop', tries: 0 });
    const two = seed(w, 2, { tries: 2 });
    const c = between(w, () => w.store.read(A, [two], NOW));
    expect(await c.store.read(A, [two], NOW)).toEqual({ read: [], stopped: [two] });
    expect(c.ran()).toBe(true);
    expect(await msg(w, two)).toMatchObject({ state: 'stopped', reason: 'tries', tries: 3 });
  });
});

describe('stop', () => {
  it('stops the waiting messages named, with the reason, and counts them', async () => {
    const w = world();
    const one = seed(w, 1);
    const two = seed(w, 2);
    const left = seed(w, 3);
    expect(await w.store.stop(A, seen([one, two]), 'time', NOW)).toBe(2);
    for (const id of [one, two]) expect(await msg(w, id)).toMatchObject({ state: 'stopped', reason: 'time' });
    expect(await stateOf(w, left)).toBe('waiting');
  });

  it('touches no message that does not wait, of another project or a reply', async () => {
    const w = world();
    const list = [
      seed(w, 1, { state: 'answered' }),
      seed(w, 2, { state: 'stopped', reason: 'tries' }),
      seed(w, 3, { project: B }),
      seed(w, 4, { kind: 'reply', state: 'kept' }),
      idOf(77),
    ];
    seed(w, 5, { project: B, state: 'waiting', again: idOf(6) });
    seed(w, 6, { project: B, kind: 'again', state: 'kept' });
    const before = rows(w);
    expect(await w.store.stop(A, seen([...list, idOf(6)]), 'stop', NOW)).toBe(0);
    expect(rows(w)).toEqual(before);
  });

  it('stops a waiting message only while its again is the one named', async () => {
    const w = world();
    const one = seed(w, 1, { again: idOf(8) });
    const two = seed(w, 2);
    expect(await w.store.stop(A, seen([one]), 'stop', NOW)).toBe(0);
    expect(await w.store.stop(A, seen([one, two], idOf(9)), 'stop', NOW)).toBe(0);
    expect(await stateOf(w, one)).toBe('waiting');
    expect(await w.store.stop(A, [{ id: one, again: idOf(8) }, { id: two, again: null }], 'stop', NOW)).toBe(2);
  });

  it('a stop that comes a second time undoes no ask again signed since', async () => {
    const w = world();
    const one = seed(w, 1);
    expect(await w.store.stop(A, seen([one]), 'stop', NOW)).toBe(1);
    expect(await w.store.again(againOf(10, [one]), NOW)).toBe('ok');
    expect(await w.store.stop(A, seen([one]), 'stop', NOW)).toBe(0);
    expect(await msg(w, one)).toMatchObject({ state: 'waiting', reason: null, again: idOf(10) });
    expect(await w.store.stop(A, seen([one], idOf(10)), 'stop', NOW)).toBe(1);
    expect(await w.store.again(againOf(11, [one]), NOW)).toBe('ok');
    expect(await w.store.stop(A, [...seen([one], idOf(10)), ...seen([idOf(10)])], 'stop', NOW)).toBe(0);
    expect(await stateOf(w, one)).toBe('waiting');
  });

  it('the id of an again stops that row and the messages it reopened that still wait', async () => {
    const w = world();
    const one = seed(w, 1, { state: 'stopped' });
    const two = seed(w, 2, { state: 'stopped' });
    const other = seed(w, 3);
    await w.store.again(againOf(10, [one, two]), NOW);
    await w.store.reply(A, replyOf(11, [two]), NOW);
    expect(await w.store.stop(A, seen([idOf(10)]), 'stop', NOW)).toBe(1);
    expect(await msg(w, one)).toMatchObject({ state: 'stopped', reason: 'stop' });
    expect(await stateOf(w, two)).toBe('answered');
    expect(await stateOf(w, idOf(10))).toBe('stopped');
    expect(await stateOf(w, other)).toBe('waiting');
  });

  it('a message answered between the look and the write stays answered and is not counted', async () => {
    const w = world();
    const one = seed(w, 1);
    const two = seed(w, 2);
    const b = between(w, () => w.store.reply(A, replyOf(10, [one]), NOW));
    expect(await b.store.stop(A, seen([one, two]), 'stop', NOW)).toBe(1);
    expect(b.ran()).toBe(true);
    expect(await stateOf(w, one)).toBe('answered');
    expect(await stateOf(w, two)).toBe('stopped');
  });
});

describe('sendCard', () => {
  it('sends an offered card, keeping the signed time, the session and the signature', async () => {
    const w = world();
    const id = seedCard(w, 1);
    expect(await w.store.sendCard(A, id, SIGNED, NOW)).toBe('ok');
    expect(await w.store.card(A, id)).toMatchObject({ state: 'sent', at: SIGNED.at, session: SIGNED.session, signature: SIGNED.signature, sentAt: NOW });
  });

  it('marks the card it replaces replaced, if that one is offered, sent or had', async () => {
    for (const [state, want] of [
      ['offered', 'replaced'], ['sent', 'replaced'], ['had', 'replaced'],
      ['asked', 'asked'], ['turned-down', 'turned-down'], ['refused', 'refused'],
    ] as const) {
      const w = world();
      const old = seedCard(w, 1, { state });
      const id = seedCard(w, 2, { replaces: JSON.stringify({ card: old }) });
      expect(await w.store.sendCard(A, id, SIGNED, NOW), state).toBe('ok');
      expect(await cardState(w, old), state).toBe(want);
    }
  });

  it('replaces no card of another chat or project, and none when it names an item', async () => {
    const w = world();
    const elsewhere = seedCard(w, 1, { chat: 'q-2' });
    const theirs = seedCard(w, 2, { project: B });
    const about = seedCard(w, 3, { item: 'q-7', state: 'had' });
    const first = seedCard(w, 4, { replaces: JSON.stringify({ card: elsewhere }) });
    const second = seedCard(w, 5, { replaces: JSON.stringify({ card: theirs }) });
    const third = seedCard(w, 6, { replaces: JSON.stringify({ item: 'q-7' }) });
    for (const id of [first, second, third]) expect(await w.store.sendCard(A, id, SIGNED, NOW)).toBe('ok');
    expect(await cardState(w, elsewhere)).toBe('offered');
    expect((await w.store.card(B, theirs))?.state).toBe('offered');
    expect(await cardState(w, about)).toBe('had');
  });

  it('a card that holds a signature is same and writes nothing, whatever its state since', async () => {
    for (const state of ['sent', 'had', 'asked', 'turned-down', 'refused']) {
      const w = world();
      const id = seedCard(w, 1, { state, signature: 'old', session: idOf(901) });
      const before = rows(w);
      expect(await w.store.sendCard(A, id, SIGNED, LATER), state).toBe('same');
      expect(rows(w)).toEqual(before);
    }
  });

  it('a replaced card, any other card that is not offered, an unknown one and another project\'s are not-offered', async () => {
    const w = world();
    const list = {
      'replaced after sending': seedCard(w, 1, { state: 'replaced', signature: 'old' }),
      'replaced before': seedCard(w, 2, { state: 'replaced' }),
      'asked without a signature': seedCard(w, 3, { state: 'asked', item: 'q-7' }),
      'another project': seedCard(w, 4, { project: B }),
      unknown: idOf(77),
    };
    const before = rows(w);
    for (const [what, id] of Object.entries(list)) expect(await w.store.sendCard(A, id, SIGNED, NOW), what).toBe('not-offered');
    expect(rows(w)).toEqual(before);
  });

  it('a card sent between the look and the write is same, and keeps the first signature', async () => {
    const w = world();
    const id = seedCard(w, 1);
    const b = between(w, () => w.store.sendCard(A, id, { ...SIGNED, signature: 'first' }, NOW));
    expect(await b.store.sendCard(A, id, SIGNED, LATER)).toBe('same');
    expect(b.ran()).toBe(true);
    expect((await w.store.card(A, id))?.signature).toBe('first');
  });

  it('a card replaced between the look and the write is not-offered and replaces nothing', async () => {
    const w = world();
    const oldest = seedCard(w, 1);
    const middle = seedCard(w, 2, { replaces: JSON.stringify({ card: oldest }) });
    const newest = seedCard(w, 3, { replaces: JSON.stringify({ card: middle }) });
    const b = between(w, () => w.store.sendCard(A, newest, SIGNED, NOW));
    expect(await b.store.sendCard(A, middle, SIGNED, NOW)).toBe('not-offered');
    expect(b.ran()).toBe(true);
    expect(await cardState(w, middle)).toBe('replaced');
    expect(await cardState(w, oldest)).toBe('offered');
  });

  it('a replaced card that was asked between the look and the write stays asked', async () => {
    const w = world();
    const old = seedCard(w, 1, { state: 'sent', signature: 'old' });
    const id = seedCard(w, 2, { replaces: JSON.stringify({ card: old }) });
    const b = between(w, () => w.store.setCard(A, old, { state: 'asked', item: 'q-7' }, NOW));
    expect(await b.store.sendCard(A, id, SIGNED, NOW)).toBe('ok');
    expect(b.ran()).toBe(true);
    expect(await cardState(w, old)).toBe('asked');
  });
});

describe('setCard', () => {
  type Change = Parameters<LiveStore['setCard']>[2];
  const HAD: Change = { state: 'had' };
  const ASKED: Change = { state: 'asked', item: 'q-7' };
  const DOWN: Change = { state: 'turned-down', line: 'not now' };
  const REFUSED: Change = { state: 'refused', line: 'cannot' };
  const from = (state: CardState, over: Cols = {}): { w: World; id: string } => {
    const w = world();
    return { w, id: seedCard(w, 1, { state, signature: 'old', ...over }) };
  };

  it('moves a sent card to had, asked, turned-down or refused, with its time, item or line', async () => {
    const want: [Change, object][] = [
      [HAD, { state: 'had', hadAt: LATER }],
      [ASKED, { state: 'asked', item: 'q-7', doneAt: LATER }],
      [DOWN, { state: 'turned-down', line: 'not now', doneAt: LATER }],
      [REFUSED, { state: 'refused', line: 'cannot', doneAt: LATER }],
    ];
    for (const [change, held] of want) {
      const { w, id } = from('sent');
      expect(await w.store.setCard(A, id, change, LATER), change.state).toBe('ok');
      expect(await w.store.card(A, id)).toMatchObject(held);
    }
  });

  it('a card moved to had is not done', async () => {
    const { w, id } = from('sent');
    expect(await w.store.setCard(A, id, HAD, LATER)).toBe('ok');
    expect((await w.store.card(A, id))?.doneAt).toBeNull();
  });

  it('moves a had card to asked or turned-down', async () => {
    for (const change of [ASKED, DOWN]) {
      const { w, id } = from('had');
      expect(await w.store.setCard(A, id, change, NOW), change.state).toBe('ok');
      expect(await cardState(w, id)).toBe(change.state);
    }
  });

  it('is same, and writes nothing, for the state the card is in with the same item or line', async () => {
    const same: [CardState, Cols, Change][] = [
      ['had', {}, HAD],
      ['asked', { item: 'q-7' }, ASKED],
      ['turned-down', { line: 'not now' }, DOWN],
      ['refused', { line: 'cannot' }, REFUSED],
    ];
    for (const [state, over, change] of same) {
      const { w, id } = from(state, over);
      const before = rows(w);
      expect(await w.store.setCard(A, id, change, LATER), state).toBe('same');
      expect(rows(w)).toEqual(before);
    }
  });

  it('is not-now, and writes nothing, for every other move', async () => {
    const all = [HAD, ASKED, DOWN, REFUSED];
    const moves: [CardState, Cols, Change[]][] = [
      ['offered', {}, all],
      ['replaced', {}, all],
      ['had', {}, [REFUSED]],
      ['asked', { item: 'q-7' }, [HAD, { state: 'asked', item: 'q-8' }, DOWN, REFUSED]],
      ['turned-down', { line: 'not now' }, [HAD, ASKED, { state: 'turned-down', line: 'else' }, { state: 'refused', line: 'not now' }]],
      ['refused', { line: 'cannot' }, [HAD, ASKED, DOWN, { state: 'refused', line: 'else' }]],
    ];
    for (const [state, over, changes] of moves) {
      const { w, id } = from(state, over);
      const before = rows(w);
      for (const change of changes) expect(await w.store.setCard(A, id, change, NOW), `${state} to ${change.state}`).toBe('not-now');
      expect(rows(w)).toEqual(before);
    }
  });

  it('is not-now for an unknown card and another project\'s', async () => {
    const { w } = from('sent');
    const theirs = seedCard(w, 2, { project: B, state: 'sent' });
    const before = rows(w);
    for (const id of [theirs, idOf(77)]) expect(await w.store.setCard(A, id, HAD, NOW)).toBe('not-now');
    expect(rows(w)).toEqual(before);
  });

  it('a card moved on between the look and the write is not-now, or same when it is where it was to go', async () => {
    const one = from('sent');
    const b = between(one.w, () => one.w.store.setCard(A, one.id, ASKED, NOW));
    expect(await b.store.setCard(A, one.id, HAD, NOW)).toBe('not-now');
    expect(b.ran()).toBe(true);
    expect(await cardState(one.w, one.id)).toBe('asked');
    const two = from('sent');
    const c = between(two.w, () => two.w.store.setCard(A, two.id, DOWN, NOW));
    expect(await c.store.setCard(A, two.id, DOWN, LATER)).toBe('same');
    expect(c.ran()).toBe(true);
    expect((await two.w.store.card(A, two.id))?.doneAt).toBe(NOW);
  });
});

describe('chat', () => {
  const kept: Cols = { state: 'answered' };

  it('gives the newest 50 messages and replies of the chat, oldest first, and says there are earlier ones', async () => {
    const w = world();
    for (const n of span(1, 51)) seed(w, n, n % 2 === 0 ? { kind: 'reply', state: 'kept' } : kept);
    seed(w, 60, { kind: 'again', state: 'kept' });
    seed(w, 61, { chat: 'q-2' });
    seed(w, 62, { project: B });
    const got = await w.store.chat(A, 'q-1', null);
    expect(got.messages.map((m) => m.id)).toEqual(span(2, 51).map(idOf));
    expect(got.earlier).toBe(true);
    const first = await w.store.chat(A, 'q-1', got.messages[0]!.seq);
    expect(first.messages.map((m) => m.id)).toEqual([idOf(1)]);
    expect(first.earlier).toBe(false);
  });

  it('says there are none earlier with exactly 50, and gives nothing for a chat nobody wrote in', async () => {
    const w = world();
    for (const n of span(1, 50)) seed(w, n, kept);
    expect((await w.store.chat(A, 'q-1', null)).earlier).toBe(false);
    expect(await w.store.chat(A, 'q-9', null)).toEqual({ messages: [], cards: [], earlier: false, nearlyFull: false });
  });

  it('gives the cards of the replies it gives, and no other', async () => {
    const w = world();
    seed(w, 1, { kind: 'reply', state: 'kept' });
    for (const n of span(2, 50)) seed(w, n, kept);
    seed(w, 51, { kind: 'reply', state: 'kept' });
    const old = seedCard(w, 100, { reply: idOf(1) });
    const recent = seedCard(w, 101, { reply: idOf(51) });
    seedCard(w, 102, { reply: idOf(51), project: B });
    const got = await w.store.chat(A, 'q-1', null);
    expect(ids(got.cards)).toEqual([recent]);
    expect(got.cards[0]!.chat).toBe('q-1');
    expect(ids((await w.store.chat(A, 'q-1', got.messages[0]!.seq)).cards)).toEqual([old]);
  });

  it('says nearly full from a size of 400,000,000, and not below it or without one', async () => {
    const w = world();
    seed(w, 1);
    const sized = (size: number): LiveStore =>
      liveStore({
        batch: (s) => w.db.batch(s),
        prepare: (sql) => ({
          bind: (...v: unknown[]) => {
            const b = w.db.prepare(sql).bind(...v);
            return { ...b, all: async <T>() => ({ ...(await b.all<T>()), meta: { size_after: size } }) };
          },
        }),
      });
    expect((await sized(400_000_000).chat(A, 'q-1', null)).nearlyFull).toBe(true);
    expect((await sized(399_999_999).chat(A, 'q-1', null)).nearlyFull).toBe(false);
    expect((await w.store.chat(A, 'q-1', null)).nearlyFull).toBe(false);
  });
});

describe('waiting', () => {
  const answered: Cols = { state: 'answered' };
  const chatNames = async (w: World): Promise<string[]> => (await w.store.waiting(A, NOW)).chats.map((c) => c.chat);

  it('is empty when nothing waits, others too', async () => {
    const w = world();
    seed(w, 1, answered);
    seed(w, 2, { project: B });
    seed(w, 3, { chat: 'q-2', state: 'stopped' });
    expect(await w.store.waiting(A, NOW)).toEqual({ chats: [], others: [], cards: [], more: false });
  });

  it('gives each waiting chat of its project with its waiting messages, signed as stored', async () => {
    const w = world();
    const one = seed(w, 1);
    const two = seed(w, 2);
    const three = seed(w, 3, { chat: '~lead' });
    seed(w, 4, { chat: 'q-3', project: B });
    seed(w, 5, { project: B });
    const got = await w.store.waiting(A, NOW);
    expect(got.more).toBe(false);
    expect(got.chats.map((c) => c.chat)).toEqual(['q-1', '~lead']);
    const q1 = got.chats.find((c) => c.chat === 'q-1')!;
    expect(q1.waiting).toEqual([one, two]);
    expect(ids(q1.soFar)).toEqual([one, two]);
    expect(q1.soFar[0]).toMatchObject({ session: idOf(900), signature: 'sig' });
    expect(got.chats.find((c) => c.chat === '~lead')!.waiting).toEqual([three]);
  });

  it('gives the 5 chats whose message waits longest, and says there are more', async () => {
    const w = world();
    seed(w, 1, { chat: 'c-6', state: 'answered' });
    for (const n of span(1, 5)) seed(w, n + 1, { chat: `c-${n}` });
    expect((await w.store.waiting(A, NOW)).more).toBe(false);
    seed(w, 7, { chat: 'c-6' });
    seed(w, 8, { chat: 'c-1' });
    expect((await w.store.waiting(A, NOW)).more).toBe(true);
    expect(await chatNames(w)).toEqual(['c-1', 'c-2', 'c-3', 'c-4', 'c-5']);
  });

  it('a chat with 51 waiting messages: the oldest 50 are named, and the last one after a reply to them', async () => {
    const w = world();
    const all = span(1, NAMES_MAX + 1).map((n) => seed(w, n));
    const got = await w.store.waiting(A, NOW);
    expect(got.chats[0]!.waiting).toEqual(all.slice(0, NAMES_MAX));
    expect(got.more).toBe(true);
    // The 51st is left out of what a copy is told, so that it never answers what its reply cannot name.
    expect(ids(got.chats[0]!.soFar)).toEqual(all.slice(0, NAMES_MAX));
    expect(await w.store.reply(A, replyOf(100, got.chats[0]!.waiting), NOW)).toBe('ok');
    const rest = await w.store.waiting(A, NOW);
    expect(rest.chats[0]!.waiting).toEqual(all.slice(NAMES_MAX));
    expect(rest.more).toBe(false);
  });

  it('so far is the chat\'s newest 50 rows, again rows included', async () => {
    const w = world();
    for (const n of span(1, 58)) seed(w, n, answered);
    seed(w, 59, { kind: 'again', state: 'kept' });
    seed(w, 60);
    const soFar = (await w.store.waiting(A, NOW)).chats[0]!.soFar;
    expect(ids(soFar)).toEqual(span(11, 60).map(idOf));
  });

  it('so far holds at most 40,000 characters', async () => {
    const w = world();
    const text = 'x'.repeat(2000);
    for (const n of span(1, 30)) seed(w, n, { ...answered, text });
    seed(w, 31, { text });
    expect(ids((await w.store.waiting(A, NOW)).chats[0]!.soFar)).toEqual(span(12, 31).map(idOf));
  });

  it('so far always holds the named waiting ones, however old or long, and counts them in its limits', async () => {
    const w = world();
    const old = seed(w, 1);
    for (const n of span(2, 62)) seed(w, n, answered);
    expect(ids((await w.store.waiting(A, NOW)).chats[0]!.soFar)).toEqual([old, ...span(14, 62).map(idOf)]);
    const text = 'x'.repeat(2000);
    const big = world();
    const first = seed(big, 1, { text });
    for (const n of span(2, 31)) seed(big, n, { ...answered, text });
    expect(ids((await big.store.waiting(A, NOW)).chats[0]!.soFar)).toEqual([first, ...span(13, 31).map(idOf)]);
    const long = world();
    const all = span(1, 30).map((n) => seed(long, n, { text }));
    seed(long, 31, { ...answered, text });
    expect(ids((await long.store.waiting(A, NOW)).chats[0]!.soFar)).toEqual(all);
  });

  it('every list is oldest first by seq, not by id, and the chats by the message that waits longest', async () => {
    const w = world();
    // Seeded so that the order of storing is the reverse of the order of the ids and of the chats' names.
    const zed = seed(w, 9, { chat: 'z-1' });
    const ay = seed(w, 8, { chat: 'a-1' });
    const zedLater = seed(w, 7, { chat: 'z-1' });
    const other = [seed(w, 6, { ...answered, chat: 'o-1' }), seed(w, 5, { ...answered, chat: 'o-2' })];
    const sent = span(1, 22).map((i) => seedCard(w, 200 - i, { state: 'sent' }));
    const got = await w.store.waiting(A, NOW);
    expect(got.chats.map((c) => c.chat)).toEqual(['z-1', 'a-1']);
    expect(got.chats[0]!.waiting).toEqual([zed, zedLater]);
    expect(ids(got.chats[0]!.soFar)).toEqual([zed, zedLater]);
    expect(ids(got.chats[1]!.soFar)).toEqual([ay]);
    expect(ids(got.others)).toEqual(other);
    expect(ids(got.cards)).toEqual(sent.slice(0, 20));
    const replies = [seed(w, 4, { chat: 'z-1', kind: 'reply', state: 'kept' }), seed(w, 3, { chat: 'z-1', kind: 'reply', state: 'kept' })];
    const cards = [seedCard(w, 50, { chat: 'z-1', reply: replies[0]! }), seedCard(w, 40, { chat: 'z-1', reply: replies[1]! })];
    const read = await w.store.chat(A, 'z-1', null);
    expect(ids(read.messages)).toEqual([zed, zedLater, ...replies]);
    expect(ids(read.cards)).toEqual(cards);
  });

  it('so far always holds the again that reopened a waiting message', async () => {
    const w = world();
    const one = seed(w, 1, { state: 'stopped' });
    await w.store.again(againOf(2, [one]), NOW);
    for (const n of span(3, 63)) seed(w, n, answered);
    const soFar = (await w.store.waiting(A, NOW)).chats[0]!.soFar;
    expect(ids(soFar)).toContain(one);
    expect(soFar.find((m) => m.id === idOf(2))).toMatchObject({ kind: 'again', signature: 'sig' });
  });

  it('others is the newest rows of the last 24 hours in chats not given, at most 50', async () => {
    const w = world();
    const old = seed(w, 1, { ...answered, chat: 'o-1', received_at: ago(25) });
    const near = seed(w, 2, { ...answered, chat: 'o-1', received_at: ago(23) });
    seed(w, 3, { ...answered, chat: 'o-2', project: B });
    seed(w, 4);
    seed(w, 5, answered);
    expect(ids((await w.store.waiting(A, NOW)).others)).toEqual([near]);
    expect(old).toBe(idOf(1));
    for (const n of span(10, 69)) seed(w, n, { ...answered, chat: 'o-3' });
    expect(ids((await w.store.waiting(A, NOW)).others)).toEqual(span(20, 69).map(idOf));
  });

  it('a message reopened between the two reads is not in so far, since it is not named', async () => {
    const w = world();
    const one = seed(w, 1, { state: 'stopped' });
    const two = seed(w, 2);
    let ran = false;
    const store = liveStore({
      prepare: (sql) => w.db.prepare(sql),
      async batch(s) {
        if (!ran) {
          ran = true;
          await w.store.again(againOf(10, [one]), NOW);
        }
        return w.db.batch(s);
      },
    });
    const got = (await store.waiting(A, NOW)).chats[0]!;
    expect(ran).toBe(true);
    expect(got.waiting).toEqual([two]);
    expect(ids(got.soFar)).toEqual([two, idOf(10)]);
  });

  it('the statements return no rows past the characters of so far and others', async () => {
    const w = world();
    const text = 'x'.repeat(16_000);
    let n = 0;
    for (const chat of span(1, 5).map((i) => `c-${i}`)) {
      for (let i = 0; i < 50; i++) seed(w, ++n, { chat, kind: 'reply', state: 'kept', text });
      seed(w, ++n, { chat });
    }
    for (let i = 0; i < 10; i++) seed(w, ++n, { chat: 'o-1', state: 'answered', text: 'x'.repeat(3000) });
    let returned = 0;
    const count = (results: unknown[]): void => {
      for (const r of results as { text?: string }[]) returned += r.text?.length ?? 0;
    };
    const store = liveStore({
      prepare: (sql) => ({
        bind: (...v: unknown[]) => {
          const b = w.db.prepare(sql).bind(...v);
          return {
            ...b,
            all: async <T>() => {
              const out = await b.all<T>();
              count(out.results);
              return out;
            },
          };
        },
      }),
      async batch(s) {
        const out = (await w.db.batch(s)) as { results: unknown[] }[];
        for (const o of out) count(o.results);
        return out;
      },
    });
    const got = await store.waiting(A, NOW);
    expect(got.chats).toHaveLength(5);
    expect(got.chats[0]!.soFar).toHaveLength(3);
    expect(got.others).toHaveLength(2);
    // Each chat's newest rows and `others` are cut in their statements; the named messages are read once more.
    expect(returned).toBeLessThanOrEqual(5 * 40_000 + 8000 + 5 * 'hello'.length);
  });

  it('cuts so far and others exactly, an emoji counting twice', async () => {
    const w = world();
    const text = String.fromCodePoint(0x1f600).repeat(1000);
    for (const n of span(1, 30)) seed(w, n, { ...answered, text });
    for (const n of span(31, 36)) seed(w, n, { ...answered, chat: 'o-1', text });
    seed(w, 40, { text });
    const got = await w.store.waiting(A, NOW);
    expect(ids(got.chats[0]!.soFar)).toEqual([...span(12, 30), 40].map(idOf));
    expect(ids(got.others)).toEqual(span(33, 36).map(idOf));
  });

  it('others holds at most 8,000 characters', async () => {
    const w = world();
    for (const n of span(1, 12)) seed(w, n, { ...answered, chat: 'o-1', text: 'x'.repeat(1000) });
    seed(w, 20);
    expect(ids((await w.store.waiting(A, NOW)).others)).toEqual(span(5, 12).map(idOf));
  });

  it('others leaves out a row longer than all its characters, and gives the shorter ones after it', async () => {
    const w = world();
    const near = [seed(w, 1, { ...answered, chat: 'o-1' }), seed(w, 2, { ...answered, chat: 'o-1' })];
    seed(w, 3, { ...answered, chat: 'o-1', text: 'x'.repeat(16_000) });
    seed(w, 4);
    expect(ids((await w.store.waiting(A, NOW)).others)).toEqual(near);
  });

  it('says there are more with more than 20 sent cards, with messages waiting or not', async () => {
    const w = world();
    for (const n of span(1, 20)) seedCard(w, n, { state: 'sent' });
    expect((await w.store.waiting(A, NOW)).more).toBe(false);
    seedCard(w, 21, { state: 'sent' });
    const alone = await w.store.waiting(A, NOW);
    expect([alone.cards.length, alone.more]).toEqual([20, true]);
    seed(w, 30);
    const beside = await w.store.waiting(A, NOW);
    expect([beside.chats.length, beside.cards.length, beside.more]).toEqual([1, 20, true]);
  });

  it('gives up to 20 sent cards of its project, and no card in another state', async () => {
    const w = world();
    ['offered', 'had', 'asked', 'turned-down', 'replaced', 'refused'].forEach((state, i) => seedCard(w, 100 + i, { state }));
    const sent = seedCard(w, 1, { state: 'sent' });
    seedCard(w, 2, { state: 'sent', project: B });
    expect(ids((await w.store.waiting(A, NOW)).cards)).toEqual([sent]);
    for (const n of span(3, 30)) seedCard(w, n, { state: 'sent' });
    const cards = (await w.store.waiting(A, NOW)).cards;
    expect(cards).toHaveLength(20);
    expect(cards.every((c) => c.state === 'sent')).toBe(true);
  });

  it('waiting() makes at most 10 queries with 5 chats, others and cards', async () => {
    const w = world();
    for (const n of span(1, 6)) seed(w, n, { chat: `c-${n}` });
    seed(w, 10, { ...answered, chat: 'o-1' });
    seedCard(w, 20, { state: 'sent' });
    const c = counted(w.db);
    const got = await liveStore(c.db).waiting(A, NOW);
    expect(got.chats).toHaveLength(5);
    expect(got.others.length).toBeGreaterThan(0);
    expect(got.cards).toHaveLength(1);
    expect(c.used()).toBeLessThanOrEqual(10);
  });
});

/** Every method of the store, over rows that take each of them down its writing and its refusing paths. */
async function everyPath(w: World, store: LiveStore): Promise<void> {
  await store.holds();
  await store.say(sayOf(1), NOW);
  await store.say(sayOf(1), NOW);
  await store.say(sayOf(2), NOW);
  await store.say(sayOf(3, { chat: 'q-2' }), NOW);
  await store.message(A, idOf(1));
  await store.read(A, [idOf(1), idOf(2)], NOW);
  await store.stop(A, seen([idOf(2)]), 'stop', NOW);
  await store.again(againOf(4, [idOf(2)]), NOW);
  await store.again(againOf(5, [idOf(2)]), NOW);
  await store.stop(A, seen([idOf(4)]), 'stop', NOW);
  await store.reply(A, replyOf(10, [idOf(1)], { card: wordsCard(20) }), NOW);
  await store.reply(A, replyOf(10, [idOf(1)], { card: wordsCard(20) }), NOW);
  await store.reply(A, replyOf(11, [idOf(3)], { chat: 'q-2', card: { id: idOf(21), item: 'q-7' } }), NOW);
  await store.card(A, idOf(20));
  await store.sendCard(A, idOf(20), SIGNED, NOW);
  seedCard(w, 22, { replaces: JSON.stringify({ card: idOf(20) }) });
  await store.sendCard(A, idOf(22), SIGNED, NOW);
  await store.setCard(A, idOf(22), { state: 'had' }, NOW);
  await store.setCard(A, idOf(22), { state: 'asked', item: 'q-7' }, NOW);
  await store.setCard(A, idOf(22), { state: 'turned-down', line: 'no' }, NOW);
  await store.setCard(A, idOf(22), { state: 'refused', line: 'no' }, NOW);
  await store.say(sayOf(6), NOW);
  await store.chat(A, 'q-1', null);
  await store.chat(A, 'q-1', 1000);
  await store.waiting(A, NOW);
  await store.sessions(A, [idOf(900)]);
}

describe('how it asks', () => {
  const plansOf = (w: World, statements: readonly string[]): { sql: string; detail: string }[] =>
    [...new Set(statements)]
      .filter((sql) => !sql.includes('sqlite_master'))
      .flatMap((sql) => (w.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => ({ sql, detail: r.detail })));

  it('no statement scans a real table (json_each may be scanned), and waiting() uses live_message_waiting', async () => {
    const w = world();
    await everyPath(w, w.store);
    const scans = plansOf(w, w.log).filter(({ sql, detail }) => {
      const name = /^SCAN (\S+)/.exec(detail)?.[1];
      if (name === undefined || /VIRTUAL TABLE|CONSTANT ROW|SUBQUERY|^SCAN \(/i.test(detail)) return false;
      return !new RegExp(`\\b${name}\\s+AS\\s*(MATERIALIZED\\s*)?\\(`, 'i').test(sql);
    });
    expect(scans).toEqual([]);
    const before = w.log.length;
    await w.store.waiting(A, NOW);
    expect(plansOf(w, w.log.slice(before)).some((p) => p.detail.includes('live_message_waiting'))).toBe(true);
  });

  it('no write searches by the chat index: a write by ids uses the one on (project, id)', async () => {
    const w = world();
    await everyPath(w, w.store);
    const writes = plansOf(w, w.log).filter(({ sql }) => /^\s*(INSERT|UPDATE)\b/i.test(sql));
    expect(writes.length).toBeGreaterThan(10);
    expect(writes.filter(({ detail }) => detail.includes('live_message_chat'))).toEqual([]);
  });

  it('a write searches a live table only by its index on (project, id), or the one of what waits', async () => {
    const w = world();
    await everyPath(w, w.store);
    // SQLite names the index of UNIQUE (project, id), the first of each table, sqlite_autoindex_<table>_1.
    const allowed = [
      /^SEARCH live_message USING (COVERING )?INDEX sqlite_autoindex_live_message_1 \(project=\? AND id=\?\)/,
      /^SEARCH live_message USING (COVERING )?INDEX live_message_waiting\b/,
      /^SEARCH live_card USING (COVERING )?INDEX sqlite_autoindex_live_card_1 \(project=\? AND id=\?\)/,
    ];
    const searches = plansOf(w, w.log).filter(
      ({ sql, detail }) => /^\s*(INSERT|UPDATE)\b/i.test(sql) && /^(SEARCH|SCAN) live_(message|card)\b/.test(detail),
    );
    for (const table of ['live_message', 'live_card']) expect(searches.some(({ detail }) => detail.startsWith(`SEARCH ${table} `))).toBe(true);
    expect(searches.filter(({ detail }) => !allowed.some((re) => re.test(detail)))).toEqual([]);
  });

  it('writes only inside batches, each of them with the schema read in it', async () => {
    const w = world();
    const writes = /\b(INSERT|UPDATE|DELETE)\b/i;
    let batches = 0;
    const db: D1Like = {
      prepare: (sql) => ({
        bind: (...v: unknown[]) => {
          const b = w.db.prepare(sql).bind(...v);
          const outside = (): void => {
            if (writes.test(sql)) throw new Error(`a write outside a batch: ${sql}`);
          };
          return { ...b, run: async () => (outside(), b.run()), all: async <T>() => (outside(), b.all<T>()), first: async <T>() => (outside(), b.first<T>()) };
        },
      }),
      async batch(s) {
        const sql = s.map((x) => (x as { sql: string }).sql);
        if (sql.some((q) => writes.test(q))) {
          batches++;
          expect(sql.some((q) => q.includes('sqlite_master'))).toBe(true);
        }
        return w.db.batch(s);
      },
    };
    await everyPath(w, liveStore(db));
    expect(batches).toBeGreaterThan(10);
  });

  it('each write is one batch', async () => {
    const w = world();
    const one = seed(w, 1);
    const stopped = seed(w, 2, { state: 'stopped' });
    const card = seedCard(w, 3, { replaces: JSON.stringify({ card: seedCard(w, 4) }) });
    let writes = 0;
    const store = liveStore({
      prepare: (sql) => w.db.prepare(sql),
      batch: async (s) => {
        if (s.some((x) => /\b(INSERT|UPDATE)\b/i.test((x as { sql: string }).sql))) writes++;
        return w.db.batch(s);
      },
    });
    const calls: [string, () => Promise<unknown>][] = [
      ['say', () => store.say(sayOf(10), NOW)],
      ['again', () => store.again(againOf(11, [stopped]), NOW)],
      ['read', () => store.read(A, [one], NOW)],
      ['reply', () => store.reply(A, replyOf(12, [one], { card: wordsCard(30) }), NOW)],
      ['stop', () => store.stop(A, seen([stopped], idOf(11)), 'stop', NOW)],
      ['sendCard', () => store.sendCard(A, card, SIGNED, NOW)],
      ['setCard', () => store.setCard(A, card, { state: 'had' }, NOW)],
    ];
    for (const [name, call] of calls) {
      writes = 0;
      await call();
      expect(writes, name).toBe(1);
    }
  });

  it('binds no more than 100 values in one statement', async () => {
    const w = world();
    let most = 0;
    const store = liveStore({
      prepare: (sql) => ({
        bind: (...v: unknown[]) => {
          most = Math.max(most, v.length);
          return w.db.prepare(sql).bind(...v);
        },
      }),
      batch: (s) => w.db.batch(s),
    });
    const many = span(1, 150).map(idOf);
    await store.sessions(A, many);
    await store.read(A, many, NOW);
    await store.stop(A, seen(many), 'stop', NOW);
    await store.again(againOf(500, many), NOW);
    await store.reply(A, replyOf(501, many), NOW);
    expect(most).toBeGreaterThan(0);
    expect(most).toBeLessThanOrEqual(100);
  });

  it('every write answers guard, and writes nothing, on a store without the tables', async () => {
    const w = world({ live: false });
    const before = d1Calls(w.db);
    expect(await w.store.say(sayOf(1), NOW)).toBe('guard');
    expect(await w.store.again(againOf(2, [idOf(1)]), NOW)).toBe('guard');
    expect(await w.store.reply(A, replyOf(3, [idOf(1)], { card: wordsCard(4) }), NOW)).toBe('guard');
    expect(await w.store.sendCard(A, idOf(4), SIGNED, NOW)).toBe('guard');
    expect(await w.store.setCard(A, idOf(4), { state: 'had' }, NOW)).toBe('guard');
    // read and stop have no `guard` result: they throw, so that a failure is never told as "nothing to do".
    await expect(w.store.read(A, [idOf(1)], NOW)).rejects.toThrow('guard');
    await expect(w.store.stop(A, seen([idOf(1)]), 'stop', NOW)).rejects.toThrow('guard');
    expect(d1Calls(w.db)).toBeGreaterThan(before);
    expect(w.raw.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'live%'").all()).toEqual([]);
  });
});
