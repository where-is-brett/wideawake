// The routes that store something tell the room: the Mac hears of a message, and the phone of a reply, at once.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { base64urlEncode, switchJson } from '../../format/contract.js';
import { madeUpKey } from '../../format/test-p256.ts';
import { readSeq } from '../src/pulse.ts';
import { roomOf } from '../src/room-port.ts';
import type { RoomPort, SiteLine } from '../src/room-port.ts';
import { P, idOf } from './answer-chains.ts';
import { d1Calls } from './answers-d1.ts';
import { makeRoom } from './fake-room.ts';
import { assertionOver } from './fake-switch.ts';
import { ORIGIN, got, liveWorld } from './live-world.ts';
import type { WorldOptions } from './live-world.ts';
import { ORIGIN as PROJECTS_ORIGIN, projectsWorld } from './projects-world.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const OTHER = 'other';
const FORGED = 'A'.repeat(86);
const WAITING: SiteLine = { t: 'waiting' };
const stored = (chat: string, reply: string | null = null): SiteLine => ({ t: 'stored', chat, reply });

/** A world with one room, over the real rules and the world's clock. */
async function world(opts: WorldOptions = {}) {
  let now: (() => number) | null = null;
  const room = makeRoom(() => (now === null ? Date.parse('2026-12-03T10:05:00.000Z') : now()));
  const w = await liveWorld({ rooms: () => room.port, ...opts });
  now = () => Date.parse(w.now());

  /** The list of each `tell` so far. */
  const told = (): SiteLine[][] => room.calls.filter((c) => c.name === 'tell').map((c) => c.args[0] as SiteLine[]);
  /** What was told since the last look. */
  let seen = 0;
  const news = (): SiteLine[][] => {
    const fresh = told().slice(seen);
    seen = told().length;
    return fresh;
  };
  const ended = (): number => room.calls.filter((c) => c.name === 'endPhones').length;

  const ticket = async (): Promise<string> => {
    const res = await w.call('owner', 'POST', `${w.api}/live/ticket`, {});
    expect(res.status).toBe(201);
    return ((await res.json()) as { ticket: string }).ticket;
  };
  const openPhone = (t: string): Promise<Response> =>
    w.call('owner', 'GET', `${w.api}/live`, undefined, {
      unsigned: true,
      headers: { Upgrade: 'websocket', Origin: ORIGIN, 'Sec-WebSocket-Protocol': `live-chat.v1, t.${t}` },
    });
  /** An open line of the phone's and one of the Mac's, with what they got on joining cleared. */
  const lines = async () => {
    expect((await openPhone(await ticket())).status).toBe(101);
    expect((await w.mac('GET', '/live', undefined, { headers: { Upgrade: 'websocket' } })).status).toBe(101);
    const phone = room.fake.phones.at(-1)!;
    const mac = room.fake.macs.at(-1)!;
    phone.clear();
    mac.clear();
    return { phone, mac };
  };

  const reply = (id: string, chat: string, answers: string[], text = 'Here is the answer.') =>
    w.mac('POST', '/live/replies', { id, chat, text, answers, card: null });
  const read = (...messages: string[]) => w.mac('POST', '/live/read', { messages });
  const stop = (...messages: string[]) => w.mac('POST', '/live/stopped', { messages: messages.map((id) => ({ id, again: null })), reason: 'stop' });
  const move = (card: string, state: string, item: string | null = null, line: string | null = null) =>
    w.mac('POST', '/live/cards', { card, state, item, line });
  const stopSession = (session: string = w.session.id) => w.call('owner', 'POST', `${w.api}/answering/stop`, { session });
  /** The passkey's switch to the check off, begun and signed. */
  const switchBody = async (): Promise<Record<string, unknown>> => {
    const deviceKey = base64urlEncode((await madeUpKey()).raw65);
    const begun = await w.call('owner', 'POST', `${w.api}/answering/switch/begin`, { to: 'off', deviceKey });
    expect(begun.status).toBe(201);
    const { switch: id, from } = (await begun.json()) as { switch: string; from: string };
    return { switch: id, ...(await assertionOver(w.chains, switchJson({ switch: id, project: P, to: 'off', deviceKey, from }))) };
  };
  const useSwitch = (body: Record<string, unknown>) => w.call('owner', 'POST', `${w.api}/answering/switch`, body);

  const state = (id: string): unknown => w.rows().messages.find((m) => m.id === id)?.state;

  return { w, room, told, news, ended, ticket, openPhone, lines, reply, read, stop, move, stopSession, switchBody, useSwitch, state };
}

const status = async (res: Promise<Response>): Promise<number> => (await res).status;

describe('a chat, live', () => {
  it('a message goes to the Mac and its reply to the phone', async () => {
    const t = await world();
    const { phone, mac } = await t.lines();

    expect(await status(t.w.say('Is the button green?', { id: idOf(7) }))).toBe(201);
    expect(mac.got()).toEqual([{ t: 'waiting' }]);
    expect(phone.got()).toEqual([{ t: 'stored', chat: 'v2-tap', reply: null }]);
    phone.clear();

    const [, waiting] = (await got(await t.w.mac('GET', '/live/waiting'))) as [number, { chats: { chat: string; waiting: string[] }[] }];
    expect(waiting.chats.map((c) => [c.chat, c.waiting])).toEqual([['v2-tap', [idOf(7)]]]);
    expect(await status(t.read(idOf(7)))).toBe(200);
    expect(phone.got()).toEqual([{ t: 'stored', chat: 'v2-tap', reply: null }]);
    phone.clear();

    await t.room.fake.fromMac(mac, { t: 'start', chat: 'v2-tap', reply: idOf(8) });
    await t.room.fake.fromMac(mac, { t: 'words', chat: 'v2-tap', reply: idOf(8), at: 0, text: 'Yes, ' });
    expect(phone.got().map((m) => m.t)).toEqual(['start', 'words']);
    phone.clear();

    expect(await status(t.reply(idOf(8), 'v2-tap', [idOf(7)], 'Yes, it is.'))).toBe(201);
    expect(phone.got()).toEqual([{ t: 'stored', chat: 'v2-tap', reply: idOf(8) }]);
    // The finished reply has ended its live words.
    expect(mac.note().running).toEqual([]);
    const [, chat] = (await got(await t.w.call('owner', 'GET', t.w.chatPath('v2-tap')))) as [number, { messages: { text: string }[] }];
    expect(chat.messages.map((m) => m.text)).toEqual(['Is the button green?', 'Yes, it is.']);
  });

  it('a stored reply sent again with another waiting message is 409, and that message still waits', async () => {
    const t = await world();
    const first = await t.w.seed('v2-tap');
    expect(await status(t.reply(idOf(8), 'v2-tap', [first]))).toBe(201);
    const second = await t.w.seed('v2-tap', 'and one more thing');
    t.news();

    expect(await got(await t.reply(idOf(8), 'v2-tap', [second]))).toEqual([409, { error: 'used' }]);
    expect(t.state(second)).toBe('waiting');
    expect(t.news()).toEqual([]);
  });

  it("a second message, and a read, in the middle of a reply leave its live words running", async () => {
    const t = await world();
    const { phone, mac } = await t.lines();
    expect(await status(t.w.say('first', { id: idOf(7) }))).toBe(201);
    await t.room.fake.fromMac(mac, { t: 'start', chat: 'v2-tap', reply: idOf(8) });
    await t.room.fake.fromMac(mac, { t: 'words', chat: 'v2-tap', reply: idOf(8), at: 0, text: 'One ' });

    expect(await status(t.w.say('second', { id: idOf(9) }))).toBe(201);
    expect(await status(t.read(idOf(9)))).toBe(200);
    phone.clear();
    mac.clear();
    await t.room.fake.fromMac(mac, { t: 'words', chat: 'v2-tap', reply: idOf(8), at: 4, text: 'two' });

    expect(phone.got()).toEqual([{ t: 'words', chat: 'v2-tap', reply: idOf(8), at: 4, text: 'two' }]);
    expect(mac.got()).toEqual([]);
  });
});

describe('what each route tells', () => {
  it('a message: the Mac that something waits, then the phone its chat, in one call; its repeat the same', async () => {
    const t = await world();
    const r = await t.w.sayRequest('hello');
    expect(await status(t.w.call('owner', 'POST', r.path, r.body))).toBe(201);
    expect(t.news()).toEqual([[WAITING, stored('v2-tap')]]);
    expect(await status(t.w.call('owner', 'POST', r.path, r.body))).toBe(200);
    expect(t.news()).toEqual([[WAITING, stored('v2-tap')]]);
  });

  it('a repeat tells again, and moves the counter once', async () => {
    const t = await world();
    const page = async (): Promise<number> => ((await readSeq(t.w.db, P, 'page')) as { seq: number }).seq;
    const before = await page();
    const r = await t.w.sayRequest('hello');
    expect(await status(t.w.call('owner', 'POST', r.path, r.body))).toBe(201);
    expect(await status(t.w.call('owner', 'POST', r.path, r.body))).toBe(200);
    expect([t.news().length, await page()]).toEqual([2, before + 1]);
    // Only the signed thing itself rings anyone.
    expect(await status(t.w.call('owner', 'POST', r.path, { ...r.body, signature: FORGED }))).toBe(422);
    expect(t.news()).toEqual([]);
  });

  it('the same message sent twice at the same moment tells twice', async () => {
    const t = await world();
    const r = await t.w.sayRequest('hello');
    const both = await Promise.all([1, 2].map(() => status(t.w.call('owner', 'POST', r.path, r.body))));
    expect(both.sort()).toEqual([200, 201]);
    expect(t.news()).toEqual([[WAITING, stored('v2-tap')], [WAITING, stored('v2-tap')]]);
  });

  it('asking again: the Mac that something waits, then the phone; its repeat the same', async () => {
    const t = await world();
    const asked = await t.w.seed('v2-tap');
    await t.w.live.stop(P, [{ id: asked, again: null }], 'stop', t.w.now());
    const r = await t.w.againRequest([asked]);
    expect(await status(t.w.call('owner', 'POST', r.path, r.body))).toBe(201);
    expect(t.news()).toEqual([[WAITING, stored('v2-tap')]]);
    expect(await status(t.w.call('owner', 'POST', r.path, r.body))).toBe(200);
    expect(t.news()).toEqual([[WAITING, stored('v2-tap')]]);
  });

  it('a card sent: the Mac, then the phone; a second tap the same', async () => {
    const t = await world();
    const card = await t.w.offer('v2-confirm');
    const r = await t.w.cardRequest(card);
    expect(await status(t.w.call('owner', 'POST', r.path, r.body))).toBe(204);
    expect(t.news()).toEqual([[WAITING, stored('v2-confirm')]]);
    expect(await status(t.w.call('owner', 'POST', r.path, r.body))).toBe(200);
    expect(t.news()).toEqual([[WAITING, stored('v2-confirm')]]);
  });

  it("a reply: the phone, with the reply's id; a Mac that tries again tells the same", async () => {
    const t = await world();
    const asked = await t.w.seed('v2-tap');
    expect(await status(t.reply(idOf(8), 'v2-tap', [asked]))).toBe(201);
    expect(t.news()).toEqual([[stored('v2-tap', idOf(8))]]);
    expect(await status(t.reply(idOf(8), 'v2-tap', [asked]))).toBe(200);
    expect(t.news()).toEqual([[stored('v2-tap', idOf(8))]]);
  });

  it('a read: the phone its chat; a read of a message that no longer waits nothing', async () => {
    const t = await world();
    const asked = await t.w.seed('v2-tap');
    expect(await status(t.read(asked))).toBe(200);
    expect(t.news()).toEqual([[stored('v2-tap')]]);
    await t.w.live.stop(P, [{ id: asked, again: null }], 'stop', t.w.now());
    expect(await got(await t.read(asked))).toEqual([200, { read: [], stopped: [] }]);
    expect(t.news()).toEqual([]);
  });

  it('a read that gives up on a message tells the phone, so it does not show as waiting for good', async () => {
    const t = await world();
    const asked = await t.w.seed('v2-tap');
    for (let i = 0; i < 3; i++) expect(await status(t.read(asked))).toBe(200);
    t.news();
    expect(await got(await t.read(asked))).toEqual([200, { read: [], stopped: [asked] }]);
    expect(t.news()).toEqual([[stored('v2-tap')]]);
  });

  it('a stop: the phone its chat; the same stop again the same', async () => {
    const t = await world();
    const asked = await t.w.seed('v2-tap');
    expect(await got(await t.stop(asked))).toEqual([200, { marked: 1 }]);
    expect(t.news()).toEqual([[stored('v2-tap')]]);
    expect(await got(await t.stop(asked))).toEqual([200, { marked: 0 }]);
    expect(t.news()).toEqual([[stored('v2-tap')]]);
  });

  it('a stop that names no message of this project tells nobody', async () => {
    const t = await world();
    expect(await got(await t.stop(idOf(77)))).toEqual([200, { marked: 0 }]);
    expect(t.news()).toEqual([]);
  });

  it.each(['its own id', "the id of the asking"])('a message asked again and then stopped by %s tells its chat, once', async (by) => {
    const t = await world();
    const asked = await t.w.seed('v2-tap');
    await t.w.live.stop(P, [{ id: asked, again: null }], 'stop', t.w.now());
    expect(await status(t.w.again([asked], { id: idOf(9) }))).toBe(201);
    t.news();
    const named = by === 'its own id' ? { id: asked, again: idOf(9) } : { id: idOf(9), again: null };
    expect(await status(t.w.mac('POST', '/live/stopped', { messages: [named], reason: 'stop' }))).toBe(200);
    expect(t.state(asked)).toBe('stopped');
    expect(t.news()).toEqual([[stored('v2-tap')]]);
  });

  it("finds the chats of messages by their ids, so a long history is not read for a read or a stop", async () => {
    const t = await world();
    const asked = await t.w.seed('v2-tap');
    const prepare = vi.spyOn(t.w.db, 'prepare');
    expect(await status(t.stop(asked))).toBe(200);
    const sql = prepare.mock.calls.map(([text]) => text).filter((text) => /SELECT DISTINCT \+?chat/.test(text));
    expect(sql).toHaveLength(1);
    const plan = (t.w.raw.prepare(`EXPLAIN QUERY PLAN ${sql[0]}`).all() as { detail: string }[]).map((r) => r.detail).join('\n');
    expect(plan).toMatch(/SEARCH live_message USING (COVERING )?INDEX sqlite_autoindex_live_message_1 \(project=\? AND id=\?\)/);
    expect(plan).not.toContain('live_message_chat');
  });

  it("a card's state: the phone its chat, and again for a repeat; a move that is not allowed nothing", async () => {
    const t = await world();
    const card = await t.w.offer('v2-confirm');
    expect(await status(t.w.tapCard(card))).toBe(204);
    t.news();
    expect(await status(t.move(card.id, 'had'))).toBe(204);
    expect(t.news()).toEqual([[stored('v2-confirm')]]);
    expect(await status(t.move(card.id, 'had'))).toBe(200);
    expect(t.news()).toEqual([[stored('v2-confirm')]]);
    expect(await status(t.move(card.id, 'refused', null, 'no'))).toBe(409);
    expect(t.news()).toEqual([]);
  });

  it('a read and a stop of messages of two chats tell the phone of both, in one call, each once', async () => {
    const t = await world();
    const asked = [await t.w.seed('v2-tap'), await t.w.seed('v2-confirm'), await t.w.seed('v2-tap')];
    const byChat = (calls: SiteLine[][]) => calls.map((lines) => [...lines].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
    const both = [[stored('v2-confirm'), stored('v2-tap')]];

    expect(await status(t.read(...asked))).toBe(200);
    expect(byChat(t.news())).toEqual(both);
    expect(await got(await t.stop(...asked))).toEqual([200, { marked: 3 }]);
    expect(byChat(t.news())).toEqual(both);
  });

  it('a read tells only the chats where something changed', async () => {
    const t = await world();
    const waits = await t.w.seed('v2-tap');
    const done = await t.w.seed('v2-confirm');
    await t.w.live.stop(P, [{ id: done, again: null }], 'stop', t.w.now());
    expect(await status(t.read(waits, done))).toBe(200);
    expect(t.news()).toEqual([[stored('v2-tap')]]);
  });

  it('a stop tells every chat it named, whether or not it marked there', async () => {
    const t = await world();
    const waits = await t.w.seed('v2-tap');
    const done = await t.w.seed('v2-confirm');
    await t.w.live.stop(P, [{ id: done, again: null }], 'stop', t.w.now());
    expect(await got(await t.stop(waits, done))).toEqual([200, { marked: 1 }]);
    expect(t.news()).toEqual([[stored('v2-confirm'), stored('v2-tap')]]);
  });

  it('a chat of another project is never told, though a message there has the same id', async () => {
    const t = await world();
    const id = idOf(7);
    const there = { id, project: OTHER, chat: 'their-chat', text: 'theirs', model: null, effort: null, at: t.w.now(), session: t.w.session.id, signature: 'sig', author: 'owner' };
    expect(await t.w.live.say(there, t.w.now())).toBe('ok');

    // Held there alone, the id changes nothing here.
    expect(await got(await t.read(id))).toEqual([200, { read: [], stopped: [] }]);
    expect(t.news()).toEqual([]);

    expect(await status(t.w.say('ours', { id }))).toBe(201);
    t.news();
    expect(await status(t.read(id))).toBe(200);
    expect(t.news()).toEqual([[stored('v2-tap')]]);
    expect(await status(t.stop(id))).toBe(200);
    expect(t.news()).toEqual([[stored('v2-tap')]]);
  });

  it('what is refused tells nobody, so no forged or broken request can ring the Mac or the phone', async () => {
    const t = await world();
    const card = await t.w.offer('v2-tap');
    const asked = await t.w.seed('v2-tap');
    expect(await status(t.w.say('hello', { body: { signature: FORGED } }))).toBe(422);
    expect(await status(t.w.tapCard(card, { body: { signature: FORGED } }))).toBe(422);
    expect(await status(t.reply(idOf(8), 'v2-confirm', [asked]))).toBe(409);
    expect(await status(t.move(idOf(77), 'had'))).toBe(404);
    t.w.failWrites();
    expect(await status(t.w.say('hello'))).toBe(422);
    expect(await status(t.read(asked))).toBe(422);
    expect(await status(t.stop(asked))).toBe(422);
    expect(t.news()).toEqual([]);
  });

  it('the room is told of a thing only once it is stored, so a Mac that asks at once finds it', async () => {
    const room = makeRoom();
    let w!: Awaited<ReturnType<typeof liveWorld>>;
    const atTell: number[] = [];
    w = await liveWorld({ rooms: () => ({ ...room.port, tell: async () => void atTell.push(w.rows().messages.length) }) });
    expect(await status(w.say('hello', { id: idOf(7) }))).toBe(201);
    expect(await status(w.mac('POST', '/live/replies', { id: idOf(8), chat: 'v2-tap', text: 'Yes.', answers: [idOf(7)], card: null }))).toBe(201);
    expect(atTell).toEqual([1, 2]);
  });

  it('the answer waits for the room, so the line is not dropped when the request ends', async () => {
    const room = makeRoom();
    let release: (() => void) | null = null;
    const w = await liveWorld({ rooms: () => ({ ...room.port, tell: () => new Promise<void>((done) => (release = done)) }) });
    let answered = false;
    const asked = w.say('hello').then((res) => {
      answered = true;
      return res;
    });
    await vi.waitFor(() => expect(release).not.toBeNull());
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
    expect(answered).toBe(false);
    release!();
    expect((await asked).status).toBe(201);
  });

  it("a long queue never runs out of the request's database calls: 50 chats cost what one costs", async () => {
    const t = await world();
    const cost = async (call: () => Promise<Response>): Promise<number> => {
      const before = d1Calls(t.w.db);
      expect((await call()).status).toBe(200);
      return d1Calls(t.w.db) - before;
    };
    const one = [await t.w.seed('v2-tap')];
    const many: string[] = [];
    for (let i = 0; i < 50; i++) many.push(await t.w.seed(`chat-${i}`));

    const readOne = await cost(() => t.read(...one));
    expect(await cost(() => t.read(...many))).toBe(readOne);
    const stopOne = await cost(() => t.stop(...one));
    expect(await cost(() => t.stop(...many))).toBe(stopOne);
    expect(t.told().map((lines) => lines.length)).toEqual([1, 50, 1, 50]);
  });
});

describe('a phone line ends with the session', () => {
  it('a phone line ends when the session is stopped, and a ticket given just before opens none', async () => {
    const t = await world();
    const { phone, mac } = await t.lines();
    const late = await t.ticket();

    expect(await status(t.stopSession())).toBe(204);

    expect(phone.codes()).toEqual([4001]);
    expect(mac.codes()).toEqual([]);
    expect(await got(await t.openPhone(late))).toEqual([403, { refused: 'ticket' }]);
  });

  it("the passkey's switch, which ends every session, ends the phone lines too", async () => {
    const t = await world({ env: { CHECK_OFF: 'on' } });
    const { phone } = await t.lines();
    const late = await t.ticket();
    const body = await t.switchBody();
    // Beginning a switch ends nothing.
    expect(phone.codes()).toEqual([]);

    expect(await status(t.useSwitch(body))).toBe(204);

    expect(phone.codes()).toEqual([4001]);
    expect(await status(t.openPhone(late))).toBe(403);
  });

  it('a stop or a switch that is refused ends no line, so nobody can cut the phone off with a bad request', async () => {
    const t = await world({ env: { CHECK_OFF: 'on' } });
    const { phone } = await t.lines();
    const body = await t.switchBody();

    expect(await status(t.w.call('owner', 'POST', `${t.w.api}/answering/stop`, { session: 'no' }))).toBe(400);
    expect(await status(t.useSwitch({ ...body, switch: idOf(77) }))).toBe(409);
    expect(await status(t.w.call('owner', 'POST', `${t.w.api}/answering/stop`, { session: t.w.session.id }, { unsigned: true }))).toBe(401);

    expect([t.ended(), phone.codes()]).toEqual([0, []]);
  });

  it('no other request that answers 204 ends a line', async () => {
    const t = await world();
    const { phone } = await t.lines();
    const card = await t.w.offer('v2-tap');

    expect(await status(t.w.tapCard(card))).toBe(204);
    expect(await status(t.move(card.id, 'had'))).toBe(204);
    expect(await status(t.w.call('owner', 'PUT', `${t.w.api}/holds/v2-tap`))).toBe(204);

    expect([t.ended(), phone.codes()]).toEqual([0, []]);
  });

  it('the lines end only once the session is over, so no ticket slips in between', async () => {
    const room = makeRoom();
    let w!: Awaited<ReturnType<typeof liveWorld>>;
    const overAtEnd: boolean[] = [];
    const endedAt = (): unknown => (w.raw.prepare('SELECT ended_at FROM sessions WHERE id = ?').get(w.session.id) as { ended_at: string | null }).ended_at;
    w = await liveWorld({ rooms: () => ({ ...room.port, endPhones: async () => void overAtEnd.push(endedAt() !== null) }) });
    expect(await status(w.call('owner', 'POST', `${w.api}/answering/stop`, { session: w.session.id }))).toBe(204);
    expect(overAtEnd).toEqual([true]);
  });

  it("a stop in one project leaves another project's phones alone", async () => {
    const rooms = { alpha: makeRoom(), beta: makeRoom() };
    const w = await projectsWorld({ live: true, env: { LIVE: 'on' }, rooms: (project) => rooms[project as 'alpha' | 'beta'].port });
    const res = await w.call('owner', 'POST', '/api/p/alpha/answering/stop', { session: w.live.alpha.id }, 'alpha');
    expect(res.status).toBe(204);
    expect(PROJECTS_ORIGIN).toBe(ORIGIN);
    expect([rooms.alpha.calls.map((c) => c.name), rooms.beta.calls]).toEqual([['endPhones'], []]);
  });
});

describe('the room never costs anyone a message', () => {
  /** The host's own way to a room, where every call to the room fails. */
  const broken = (): RoomPort => {
    const down = async (): Promise<never> => {
      throw new Error('down');
    };
    return roomOf({ idFromName: (name) => name, get: () => ({ tell: down, ticket: down, endPhones: down, fetch: down }) }, P);
  };
  const unreachable = (): RoomPort => {
    throw new Error('down');
  };

  it("a room that throws loses nothing: the message is stored and the page's counter moves", async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const [name, rooms] of [['every call fails', broken], ['no room to be had', unreachable], ['no room at all', undefined]] as const) {
      const w = await liveWorld(rooms === undefined ? {} : { rooms });
      const page = async (): Promise<number> => ((await readSeq(w.db, P, 'page')) as { seq: number }).seq;
      const before = await page();

      expect([name, await got(await w.say('hello', { id: idOf(7) }))]).toEqual([name, [201, { id: idOf(7) }]]);
      expect([name, w.rows().messages.map((m) => m.state), await page()]).toEqual([name, ['waiting'], before + 1]);
      expect([name, await got(await w.mac('POST', '/live/read', { messages: [idOf(7)] }))]).toEqual([name, [200, { read: [idOf(7)], stopped: [] }]]);
      expect([name, await got(await w.mac('POST', '/live/replies', { id: idOf(8), chat: 'v2-tap', text: 'Yes.', answers: [idOf(7)], card: null }))]).toEqual([name, [201, { id: idOf(8) }]]);
      // And a session can still be stopped.
      expect([name, await status(w.call('owner', 'POST', `${w.api}/answering/stop`, { session: w.session.id }))]).toEqual([name, 204]);
    }
  });

  /** A world over the host's own way to a room that takes every call and answers none, and how often each was asked. */
  async function silent() {
    const asked = { tell: 0, endPhones: 0 };
    const never = (name: 'tell' | 'endPhones') => (): Promise<never> => {
      asked[name] += 1;
      return new Promise<never>(() => {});
    };
    const stub = { tell: never('tell'), endPhones: never('endPhones'), ticket: never('tell'), fetch: never('tell') };
    const w = await liveWorld({ rooms: () => roomOf({ idFromName: (name) => name, get: () => stub }, P) });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    return { w, asked };
  }
  /** The request, and whether it has been answered. */
  const watched = (request: Promise<Response>) => {
    const seen = { answered: false, res: request };
    void request.then(() => (seen.answered = true));
    return seen;
  };
  /** Lets everything that waits on no timer run, until the room has been asked. */
  const until = async (asked: () => boolean): Promise<void> => {
    for (let i = 0; i < 5000 && !asked(); i++) await new Promise((done) => setImmediate(done));
    expect(asked()).toBe(true);
  };

  it('a room that never answers holds a stored message up for the time limit and no longer', async () => {
    const { w, asked } = await silent();
    const sent = watched(w.say('hello', { id: idOf(7) }));
    await until(() => asked.tell === 1);
    await vi.advanceTimersByTimeAsync(2999);
    expect(sent.answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await got(await sent.res)).toEqual([201, { id: idOf(7) }]);
    expect(w.rows().messages.map((m) => m.state)).toEqual(['waiting']);
  });

  it('a room that never answers holds a stop up for the time limit and no longer', async () => {
    const { w, asked } = await silent();
    const stopped = watched(w.call('owner', 'POST', `${w.api}/answering/stop`, { session: w.session.id }));
    await until(() => asked.endPhones === 1);
    await vi.advanceTimersByTimeAsync(2999);
    expect(stopped.answered).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await got(await stopped.res)).toEqual([204, null]);
    expect(asked.endPhones).toBe(1);
    expect(w.raw.prepare('SELECT ended_at FROM sessions WHERE id = ?').get(w.session.id)).not.toEqual({ ended_at: null });
  });

  it('a read or a stop whose chats cannot be looked up is answered for what was stored, so the Mac spends no second try', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = await world();
    const page = async (): Promise<number> => ((await readSeq(t.w.db, P, 'page')) as { seq: number }).seq;
    const asked = await t.w.seed('v2-tap');
    t.w.failPrepare(/SELECT DISTINCT \+chat/);

    let before = await page();
    expect(await got(await t.read(asked))).toEqual([200, { read: [asked], stopped: [] }]);
    expect([t.w.rows().messages.map((m) => m.tries), await page()]).toEqual([[1], before + 1]);

    before = await page();
    expect(await got(await t.stop(asked))).toEqual([200, { marked: 1 }]);
    expect([t.state(asked), await page()]).toEqual(['stopped', before + 1]);
    expect(console.error).toHaveBeenCalledWith('room failed', 'Error');
  });

  it('with LIVE off the room is never called', async () => {
    const t = await world({ env: { LIVE: undefined, CHECK_OFF: 'on' } });
    expect(await status(t.w.say('hello'))).toBe(404);
    expect(await status(t.reply(idOf(8), 'v2-tap', [idOf(7)]))).toBe(404);
    // The stop first: the switch ends the session that signs it.
    expect(await status(t.stopSession())).toBe(204);
    expect(await status(t.useSwitch(await t.switchBody()))).toBe(204);
    expect(t.room.calls).toEqual([]);
  });
});
