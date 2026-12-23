import { describe, expect, it, vi } from 'vitest';
import type { MacState } from '../src/room-rules.ts';
import { FakeLine, FakeRoom, HOUR, T0, iso } from './fake-room.ts';

const CHAT = 'made-up-item';
const reply = (n: number): string => '0'.repeat(24) + String(n).padStart(2, '0');
const R = reply(1);
const R2 = reply(2);
const MIN = 60_000;

const start = (r = R, chat = CHAT) => ({ t: 'start', chat, reply: r });
const words = (at: number, text: string, r = R, chat = CHAT) => ({ t: 'words', chat, reply: r, at, text });
const stopped = (why: string, r = R, chat = CHAT) => ({ t: 'stopped', chat, reply: r, why });
const again = (r = R, chat = CHAT) => ({ t: 'again', chat, reply: r });
const stored = (r: string | null, chat = CHAT) => ({ t: 'stored' as const, chat, reply: r });
const STATE: MacState = { lead: true, model: { ok: true }, line: [CHAT, '~lead'] };
const state = (s: MacState = STATE) => ({ t: 'state', ...s });
const mac = (here: boolean, since: string | null = null, two = false) => ({ t: 'mac', here, since, two });
const stop = { t: 'stop', chat: CHAT };
const typing = { t: 'typing', chat: CHAT };
const LOOK = { t: 'look' };

/** What a phone was sent about replies. */
const live = (p: FakeLine<any>) => p.got().filter((m) => ['start', 'words', 'stopped', 'stored'].includes(m.t));
const agains = (m: FakeLine<any>) => m.got().filter((x) => x.t === 'again');

/** The text of a reply as the phone shows it: `start` clears, `words` adds where it says. */
function shown(p: FakeLine<any>, r = R): string | null {
  let text: string | null = null;
  for (const m of p.got()) {
    if (m.reply !== r) continue;
    if (m.t === 'start') text = '';
    if (m.t === 'words') {
      expect(m.at).toBe(text?.length);
      text += m.text;
    }
  }
  return text;
}

async function look(room: FakeRoom, p: FakeLine<any>): Promise<any[]> {
  p.clear();
  await room.fromPhone(p, LOOK);
  return p.got();
}
const macSeen = async (room: FakeRoom, p: FakeLine<any>) => (await look(room, p)).find((m) => m.t === 'mac');

/** A Mac and a phone, both open. */
async function pair() {
  const room = new FakeRoom();
  const m = await room.mac();
  const p = await room.phone();
  p.clear();
  m.clear();
  return { room, m, p };
}
/** The same, with a reply begun and these words written. */
async function writing(text = 'Hello ') {
  const t = await pair();
  await t.room.fromMac(t.m, start());
  await t.room.fromMac(t.m, words(0, text));
  return t;
}

describe('what closes a line', () => {
  const bytes = (n: number) => '{"t":"look"}' + ' '.repeat(n - 12);

  it.each(['phone', 'Mac'])('a %s that sends something that is not text is cut off with 1003', async (side) => {
    const { room, m, p } = await pair();
    const line = side === 'phone' ? p : m;
    if (side === 'phone') await room.rules.fromPhone(p, new ArrayBuffer(4));
    else await room.rules.fromMac(m, new ArrayBuffer(4));
    expect(line.closes).toEqual([{ code: 1003, until: 0 }]);
  });

  it('a message of 16,384 bytes is answered, one byte more cuts the line off with 1009', async () => {
    const { room, p } = await pair();
    await room.rules.fromPhone(p, bytes(16_384));
    expect(p.codes()).toEqual([]);
    expect(p.got().map((x) => x.t)).toContain('mac');
    p.clear();
    await room.rules.fromPhone(p, bytes(16_385));
    expect(p.closes).toEqual([{ code: 1009, until: 0 }]);
    expect(p.sent).toEqual([]);
  });

  it('the size is counted in bytes: fewer characters than the limit can still be too large, and nothing of them is shown', async () => {
    const { room, m, p } = await writing();
    p.clear();
    await room.fromMac(m, words(6, String.fromCharCode(0xe9).repeat(8200)));
    expect(m.codes()).toEqual([1009]);
    expect(p.got()).toEqual([mac(false, iso(room.time))]);
  });

  it.each([
    ['phone', 'not JSON', 'look'],
    ['phone', 'a list', '[{"t":"look"}]'],
    ['phone', 'null', 'null'],
    ['phone', 'no name', '{}'],
    ['phone', 'a name nobody has', '{"t":"hello"}'],
    ['phone', "the Mac's start", JSON.stringify(start())],
    ['phone', "the Mac's words", JSON.stringify(words(0, 'x'))],
    ['phone', "the Mac's stopped", JSON.stringify(stopped('stop'))],
    ['phone', "the Mac's state", JSON.stringify(state())],
    ['phone', "the site's stored", JSON.stringify(stored(R))],
    ['Mac', 'not JSON', 'state'],
    ['Mac', "a phone's look", JSON.stringify(LOOK)],
    ['Mac', "a phone's stop", JSON.stringify(stop)],
    ['Mac', "a phone's typing", JSON.stringify(typing)],
    ['Mac', "the site's waiting", '{"t":"waiting"}'],
    ['Mac', "the site's stored", JSON.stringify(stored(R))],
    ['Mac', "the room's again", JSON.stringify(again())],
    ['Mac', "the room's mac", JSON.stringify(mac(true))],
  ])('a %s that sends %s is cut off with 1008 and the other side sees nothing', async (side, _what, data) => {
    const { room, m, p } = await writing();
    p.clear();
    m.clear();
    const [from, to] = side === 'phone' ? [p, m] : [m, p];
    if (side === 'phone') await room.rules.fromPhone(p, data);
    else await room.rules.fromMac(m, data);
    expect(from.closes).toEqual([{ code: 1008, until: 0 }]);
    // A Mac cut off is news for the phone; a phone cut off is none for the Mac.
    expect(to.got()).toEqual(side === 'Mac' ? [mac(false, iso(room.time))] : []);
  });

  const BAD_CHAT = ['~other', 'Upper', 'a'.repeat(97), '', 7, null];
  const BAD_REPLY = [R.slice(1), R + '0', 'I'.repeat(26), '', 7, null];
  const SHAPES: [string, 'phone' | 'Mac', Record<string, unknown>, Record<string, unknown[]>][] = [
    ['start', 'Mac', start(R2), { chat: BAD_CHAT, reply: BAD_REPLY }],
    ['words', 'Mac', words(6, 'there'), { chat: BAD_CHAT, reply: BAD_REPLY, at: [-1, 1.5, '6', null], text: ['', 7, null, ['a']] }],
    ['stopped', 'Mac', stopped('stop'), { chat: BAD_CHAT, reply: BAD_REPLY, why: ['check', 'old', '', 7, null] }],
    ['state', 'Mac', state(), { lead: ['true', 1, null], model: [true, null, []], line: ['x', null, {}, ['Upper'], [7]] }],
    ['typing', 'phone', typing, { chat: BAD_CHAT }],
    ['stop', 'phone', stop, { chat: BAD_CHAT }],
    ['look', 'phone', LOOK, {}],
  ];

  it.each(SHAPES)('a %s with a key more, a key less or a wrong value cuts the %s off, and the other side sees nothing', async (_t, side, good, wrong) => {
    const bad: [string, object][] = [['a key more', { ...good, extra: 1 }]];
    for (const key of Object.keys(good).filter((k) => k !== 't')) {
      const less: Record<string, unknown> = { ...good };
      delete less[key];
      bad.push([`without ${key}`, less]);
    }
    for (const [key, values] of Object.entries(wrong)) for (const v of values) bad.push([`${key} = ${JSON.stringify(v)}`, { ...good, [key]: v }]);
    for (const [label, frame] of bad) {
      const { room, m, p } = await writing();
      p.clear();
      m.clear();
      const [from, to] = side === 'phone' ? [p, m] : [m, p];
      if (side === 'phone') await room.fromPhone(p, frame);
      else await room.fromMac(m, frame);
      expect({ label, codes: from.codes(), seen: to.got() }).toEqual({ label, codes: [1008], seen: side === 'Mac' ? [mac(false, iso(room.time))] : [] });
    }
  });

  it('a state tells the phone why the model cannot be used and until when', async () => {
    for (const model of [
      { ok: false, why: 'signed-out', until: null },
      { ok: false, why: 'used-up', until: '2026-01-05T12:00:00.000Z' },
      { ok: false, why: 'other', until: null },
    ] as const) {
      const { room, m, p } = await pair();
      await room.fromMac(m, state({ ...STATE, model }));
      expect(p.got()).toContainEqual(state({ ...STATE, model }));
      expect(m.codes()).toEqual([]);
    }
  });

  it('a state whose model entry is out of shape cuts the Mac off and the phone is not told it', async () => {
    const no = { ok: false, why: 'other', until: null };
    for (const model of [
      {},
      { ok: 'true' },
      { ok: true, why: 'other' },
      { ok: false },
      { ...no, extra: 1 },
      { ok: false, why: 'other' },
      { ok: false, until: null },
      { ...no, why: 'tired' },
      { ...no, until: 'tomorrow' },
      { ...no, until: '2026-01-05T12:00:00Z' },
      { ...no, until: '2026-02-30T12:00:00.000Z' },
      { ...no, until: T0 },
    ]) {
      const { room, m, p } = await pair();
      await room.fromMac(m, { ...state(), model });
      expect({ model, codes: m.codes(), seen: p.got() }).toEqual({ model, codes: [1008], seen: [mac(false, iso(room.time))] });
    }
  });

  it('50 chats in line reach the phone, a 51st cuts the Mac off', async () => {
    const { room, m, p } = await pair();
    const line = Array.from({ length: 50 }, (_, i) => `item-${i}`);
    await room.fromMac(m, state({ ...STATE, line }));
    expect(p.got()).toContainEqual(state({ ...STATE, line }));
    p.clear();
    await room.fromMac(m, state({ ...STATE, line: [...line, 'one-more'] }));
    expect(m.codes()).toEqual([1008]);
    expect(p.got()).toEqual([mac(false, iso(room.time))]);
  });

  it('the phone gets only what the room checked, never anything else that stood in the frame', async () => {
    const { room, m, p } = await pair();
    await room.fromMac(m, start());
    p.clear();
    await room.rules.fromMac(m, `{ "t": "words", "chat": "${CHAT}", "reply": "${R}", "at": 0, "text": "unseen", "text": "Hello" }`);
    expect(p.got()).toEqual([words(0, 'Hello')]);
    expect(p.sent.join()).not.toContain('unseen');
  });
});

describe('a line past its end', () => {
  it('a line past its end gets nothing: not words, not state, not stored', async () => {
    const { room, m, p } = await writing();
    const short = await room.phone({ until: room.time + 1000 });
    short.clear();
    room.pass(999);
    await room.fromMac(m, words(6, 'you'));
    expect(short.got()).toEqual([words(6, 'you')]);
    short.clear();
    room.pass(2);
    await room.fromMac(m, words(9, ' there'));
    await room.fromMac(m, state());
    await room.rules.tell(stored(R));
    expect(short.sent).toEqual([]);
    expect(short.closes[0]).toEqual({ code: 4001, until: 0 });
    expect(live(p)).toContainEqual(words(9, ' there'));
  });

  it('a phone past its end cannot stop a reply', async () => {
    const { room, m, p } = await pair();
    const short = await room.phone({ until: room.time + 1000 });
    room.pass(1001);
    await room.fromPhone(short, stop);
    expect(m.sent).toEqual([]);
    expect(short.codes()).toEqual([4001]);
    await room.fromPhone(p, stop);
    expect(m.got()).toEqual([stop]);
  });

  it("the Mac's words after its hour do not reach the phone", async () => {
    const { room, m, p } = await writing();
    p.clear();
    room.pass(HOUR - 1);
    await room.fromMac(m, words(6, 'you'));
    expect(p.got()).toEqual([words(6, 'you')]);
    p.clear();
    room.pass(2);
    await room.fromMac(m, words(9, ' there'));
    expect(p.got()).toEqual([mac(false, iso(T0))]);
    expect(m.closes[0]).toEqual({ code: 4001, until: 0 });
  });

  it('a Mac past its hour is not told of new messages, is not there, and its closing says nothing to the phone', async () => {
    const { room, m, p } = await pair();
    room.pass(HOUR + 1);
    m.ping = room.time;
    await room.rules.tell({ t: 'waiting' });
    expect(m.sent).toEqual([]);
    expect(m.codes()[0]).toBe(4001);
    p.clear();
    await room.gone(m);
    expect(p.sent).toEqual([]);
    expect((await macSeen(room, p)).here).toBe(false);
  });
});

describe('one Mac line', () => {
  it.each([false, true])('a newer program takes over and the older one is cut off with 4000 (lines listed newest first: %s)', async (newestFirst) => {
    const { room, m, p } = await writing();
    room.newestFirst = newestFirst;
    p.clear();
    m.clear();
    const newer = await room.mac();
    expect(m.closes).toEqual([{ code: 4000, until: 0 }]);
    expect(newer.codes()).toEqual([]);
    expect(p.got()).toContainEqual(mac(true));
    await room.rules.tell({ t: 'waiting' });
    await room.fromPhone(p, stop);
    expect(newer.got()).toEqual([{ t: 'waiting' }, stop]);
    expect(m.sent).toEqual([]);
    p.clear();
    await room.fromMac(m, start(R2));
    await room.fromMac(m, state());
    await room.gone(m);
    expect(p.sent).toEqual([]);
  });

  it('a phone the room cut off is sent nothing more, while the host still lists it', async () => {
    const { room, m, p } = await pair();
    const other = await room.phone();
    await room.rules.fromPhone(p, 'nonsense');
    p.clear();
    other.clear();
    await room.fromMac(m, start());
    await room.rules.tell(stored(null));
    await room.fromPhone(p, stop);
    expect(p.sent).toEqual([]);
    expect(m.sent).toEqual([]);
    expect(other.got()).toEqual([start(), stored(null)]);
  });

  it.each([1000, HOUR + 1])('a newer program after a sleep keeps its own line, and the phone never hears that the Mac is gone (%i ms later)', async (later) => {
    const { room, m, p } = await pair();
    room.forget();
    room.pass(later);
    const newer = await room.mac();
    await room.rules.tell({ t: 'waiting' });
    await room.gone(m);
    expect(newer.codes()).toEqual([]);
    expect(newer.got()).toEqual([{ t: 'waiting' }]);
    expect(p.got()).toEqual([mac(true)]);
    expect((await room.phone()).got()).toEqual([mac(true)]);
  });

  // A Mac that never pinged was last known there when it opened.
  const CUT: [string, number, (t: Awaited<ReturnType<typeof pair>>) => Promise<void>][] = [
    ['a wrong frame', 0, ({ room, m }) => room.rules.fromMac(m, 'nonsense')],
    ['its hour, found by its own words', 0, async ({ room, m }) => (room.pass(HOUR + 1), room.fromMac(m, start()))],
    ['its hour, found by a new message', 0, async ({ room }) => (room.pass(HOUR + 1), room.rules.tell({ t: 'waiting' }))],
    ['its hour, found when the phone stops a reply', 0, async ({ room, p }) => (room.pass(HOUR + 1), room.fromPhone(p, stop))],
  ];

  it.each(CUT)('when the room cuts the Mac off for %s the phone is told at once, and later phones hear the same time', async (_why, since, cut) => {
    const t = await pair();
    await cut(t);
    const { room, m, p } = t;
    const gone = mac(false, iso(T0 + since));
    expect(p.got()).toEqual([gone]);
    p.clear();
    room.pass(5000);
    await room.gone(m);
    expect(p.sent).toEqual([]);
    room.pass(MIN);
    room.forget();
    expect((await room.phone()).got()).toEqual([gone]);
  });

  it('a phone that looks, or joins, after the hour of a silent Mac hears since when it is gone, never that it was never there', async () => {
    for (const how of ['looks', 'joins']) {
      const { room, p } = await pair();
      room.pass(HOUR + 1);
      const gone = mac(false, iso(T0));
      const got = how === 'looks' ? await look(room, p) : (await room.phone()).got();
      expect(got.length).toBeGreaterThan(0);
      for (const message of got) expect(message).toEqual(gone);
    }
  });

  it('a program that closes its own line after its hour is told to the phone', async () => {
    const { room, m, p } = await pair();
    room.pass(HOUR + 1);
    m.ping = room.time - 1000;
    await room.gone(m);
    expect(p.got()).toEqual([mac(false, iso(room.time))]);
  });

  const PING = 5 * MIN;
  const EVENING = 10 * HOUR;

  it('a Mac silent since 10:05 is gone since 10:05, at a look before its hour and after, after a sleep too', async () => {
    const { room, m, p } = await pair();
    m.ping = T0 + PING;
    const gone = mac(false, iso(T0 + PING));
    room.pass(30 * MIN);
    expect(await look(room, p)).toEqual([gone]);
    room.pass(EVENING);
    const late = await room.phone();
    expect(late.got().length).toBeGreaterThan(0);
    for (const message of late.got()) expect(message).toEqual(gone);
    expect(await look(room, p)).toEqual([gone]);
    room.forget();
    expect((await room.phone()).got()).toEqual([gone]);
  });

  it('a closing the host tells hours late still says since when the Mac was silent', async () => {
    const { room, m, p } = await pair();
    m.ping = T0 + PING;
    room.pass(EVENING);
    await room.gone(m);
    expect(p.got()).toEqual([mac(false, iso(T0 + PING))]);
    room.forget();
    expect((await room.phone()).got()).toEqual([mac(false, iso(T0 + PING))]);
  });

  it.each([
    [74_999, 74_999],
    [75_000, 0],
  ])('a line that ends %i ms after its last ping is gone since %i ms after that ping', async (silent, after) => {
    for (const how of ['closed by its side', 'cut off']) {
      const { room, m, p } = await pair();
      room.pass(MIN);
      const ping = room.time;
      m.ping = ping;
      room.pass(silent);
      if (how === 'cut off') await room.rules.fromMac(m, 'nonsense');
      else await room.gone(m);
      expect(p.got()).toEqual([mac(false, iso(ping + after))]);
    }
  });

  /** Another program takes the line and closes it at once, and the Mac comes back. */
  async function pushedOut(times: number) {
    const { room, p } = await pair();
    for (let i = 0; i < times; i++) {
      room.pass(1000);
      const own = room.macs.at(-1)!;
      const other = await room.mac();
      await room.gone(own);
      room.pass(1000);
      if (i % 2) await room.rules.fromMac(other, 'nonsense');
      else await room.gone(other);
      room.forget();
      await room.mac();
    }
    return { room, p };
  }

  it('a program that takes the line and leaves at once, again and again, is still warned of', async () => {
    const three = await pushedOut(3);
    expect((await macSeen(three.room, three.p)).two).toBe(false);
    const four = await pushedOut(4);
    expect(await macSeen(four.room, four.p)).toEqual(mac(true, null, true));
  });

  it('the count is kept when a new program is what finds the old line past its hour', async () => {
    const { room, p } = await replaced(4, 1000);
    const last = room.macs.at(-1)!;
    last.keep({ ...last.note(), until: room.time + 1000 });
    room.pass(2000);
    await room.mac();
    expect((await macSeen(room, p)).two).toBe(true);
  });

  it.each(['the room finds first', 'the next one finds'])('a Mac that comes back after its hour, five times, is never taken for two (an end %s)', async (who) => {
    const { room, p } = await pair();
    for (let i = 0; i < 5; i++) {
      room.pass(HOUR + 1);
      if (who === 'the room finds first') await room.rules.tell({ t: 'waiting' });
      await room.mac();
    }
    expect(await macSeen(room, p)).toEqual(mac(true));
  });

  it('a line that was replaced never makes a phone hear that the Mac is gone', async () => {
    const { room, m, p } = await pair();
    await room.mac();
    await room.rules.tell({ t: 'waiting' });
    await room.fromMac(m, state());
    await room.gone(m);
    await room.rules.endPhones();
    expect(p.got().filter((x) => x.t === 'mac')).toEqual([mac(true)]);
  });

  async function replaced(times: number, apart: number) {
    const { room, p } = await pair();
    for (let i = 0; i < times; i++) {
      room.pass(apart);
      await room.mac();
    }
    return { room, p };
  }

  it('three changes of program within 10 minutes pass without a warning, a fourth warns of two programs', async () => {
    const three = await replaced(3, 1000);
    expect((await macSeen(three.room, three.p)).two).toBe(false);
    const four = await replaced(4, 1000);
    expect((await macSeen(four.room, four.p)).two).toBe(true);
  });

  it('the warning goes once the first of four changes is more than 10 minutes old', async () => {
    const { room, p } = await replaced(4, 1000);
    room.pass(10 * MIN - 3000 - 1);
    room.macs.at(-1)!.ping = room.time;
    expect((await macSeen(room, p)).two).toBe(true);
    room.pass(2);
    expect((await macSeen(room, p)).two).toBe(false);
  });

  it('a program that closes its line before it opens a new one is never taken for two', async () => {
    const { room, p } = await pair();
    for (let i = 0; i < 6; i++) {
      await room.gone(room.macs.at(-1)!);
      await room.mac();
    }
    expect((await macSeen(room, p))).toEqual(mac(true));
  });

  it('after many changes the line keeps only the last 10, and drops those over 10 minutes old', async () => {
    const { room } = await replaced(15, 1000);
    expect(room.macs.at(-1)!.note().changes).toHaveLength(10);
    room.pass(11 * MIN);
    const last = await room.mac();
    expect(last.note().changes).toEqual([room.time]);
  });
});

describe('is the Mac there', () => {
  it('a phone is told when no Mac was ever seen', async () => {
    const room = new FakeRoom();
    const p = await room.phone();
    expect(p.got()).toEqual([mac(false)]);
  });

  it('a Mac that has just opened is there for 75 seconds without a ping', async () => {
    const { room, p } = await pair();
    room.pass(74_999);
    expect(await macSeen(room, p)).toEqual(mac(true));
    room.pass(2);
    expect((await macSeen(room, p)).here).toBe(false);
  });

  it('a Mac that vanished without closing is gone at the next look', async () => {
    const { room, m, p } = await pair();
    room.pass(10 * MIN);
    const ping = room.time;
    m.ping = ping;
    room.pass(74_999);
    expect(await macSeen(room, p)).toEqual(mac(true));
    room.pass(2);
    expect(await macSeen(room, p)).toEqual(mac(false, iso(ping)));
  });

  it('when the Mac closes its line the phone is told at once, and later phones hear since when, even after a sleep', async () => {
    const { room, m, p } = await writing();
    p.clear();
    room.pass(5000);
    const at = room.time;
    await room.gone(m);
    expect(p.got()).toContainEqual(mac(false, iso(at)));
    expect(live(p)).toEqual([]);
    room.pass(MIN);
    room.forget();
    const late = await room.phone();
    expect(late.got()).toEqual([mac(false, iso(at))]);
  });
});

describe('what the phone is shown', () => {
  it('a phone that joins mid-reply gets how things stand, then each running reply from the start', async () => {
    const { room, m } = await writing();
    await room.fromMac(m, state());
    await room.fromMac(m, start(R2, '~lead'));
    await room.fromMac(m, words(0, 'Second', R2, '~lead'));
    await room.fromMac(m, words(6, 'there'));
    const p = await room.phone();
    expect(p.got()).toEqual([mac(true), state(), start(), words(0, 'Hello there'), start(R2, '~lead'), words(0, 'Second', R2, '~lead')]);
  });

  it('look tells again how things stand, and only that', async () => {
    const { room, m, p } = await writing();
    await room.fromMac(m, state());
    expect(await look(room, p)).toEqual([mac(true), state()]);
    room.forget();
    expect(await look(room, p)).toEqual([mac(true), state()]);
  });

  it('every open phone gets the start, the words, the end and a new state', async () => {
    const { room, m, p } = await pair();
    const q = await room.phone();
    q.clear();
    await room.fromMac(m, start());
    await room.fromMac(m, words(0, 'Hi'));
    await room.fromMac(m, stopped('error'));
    await room.fromMac(m, state());
    for (const line of [p, q]) {
      expect(live(line)).toEqual([start(), words(0, 'Hi'), stopped('error')]);
      expect(line.got()).toContainEqual(state());
    }
    expect(m.sent).toEqual([]);
  });

  it.each(['stop', 'time', 'error', 'screen', 'long'])('the phone hears that a reply stopped for %s', async (why) => {
    const { room, m, p } = await writing();
    p.clear();
    await room.fromMac(m, stopped(why));
    expect(p.got()).toEqual([stopped(why)]);
  });

  it('news of something stored for the Mac goes to the Mac alone, of something changed to the phones alone', async () => {
    const { room, m, p } = await pair();
    await room.rules.tell({ t: 'waiting' });
    await room.rules.tell(stored(null));
    await room.rules.tell(stored(R));
    expect(m.got()).toEqual([{ t: 'waiting' }]);
    expect(p.got()).toEqual([stored(null), stored(R)]);
  });

  it('a new start of a reply wipes what was written before', async () => {
    const { room, m, p } = await writing();
    await room.fromMac(m, start());
    await room.fromMac(m, words(0, 'Again'));
    expect(shown(p)).toBe('Again');
    expect(shown(await room.phone())).toBe('Again');
    expect(agains(m)).toEqual([]);
  });

  it.each(['stopped', 'stored'])('words that come after %s show nothing, and the Mac is not asked for them', async (end) => {
    const { room, m, p } = await writing();
    expect(shown(p)).toBe('Hello ');
    if (end === 'stopped') await room.fromMac(m, stopped('stop'));
    else await room.rules.tell(stored(R));
    p.clear();
    await room.fromMac(m, words(6, 'late'));
    await room.fromMac(m, words(0, 'Hello late'));
    expect(p.sent).toEqual([]);
    expect(agains(m)).toEqual([]);
    expect(live(await room.phone())).toEqual([]);
  });

  it('a stored message, mark or card, or another reply, leaves the running reply alone', async () => {
    const { room, m, p } = await writing();
    await room.rules.tell(stored(null));
    await room.rules.tell(stored(R2));
    await room.fromMac(m, words(6, 'there'));
    expect(shown(p)).toBe('Hello there');
  });

  it('a start, words or end that names another chat than the one its reply runs in shows nothing and cuts nothing off', async () => {
    const { room, m, p } = await writing();
    p.clear();
    await room.fromMac(m, start(R, '~lead'));
    await room.fromMac(m, words(6, 'astray', R, '~lead'));
    await room.fromMac(m, words(3, 'astray', R, '~lead'));
    await room.fromMac(m, stopped('error', R, '~lead'));
    expect(p.sent).toEqual([]);
    expect(agains(m)).toEqual([]);
    expect(m.codes()).toEqual([]);
    await room.fromMac(m, words(6, 'there'));
    expect(p.got()).toEqual([words(6, 'there')]);
    expect(shown(await room.phone())).toBe('Hello there');
  });

  it('an end for a reply that is not running shows nothing, so a reply the room stopped is not stopped a second time', async () => {
    const { room, m, p } = await writing();
    await room.fromMac(m, start(R2));
    p.clear();
    await room.fromMac(m, words(6, ['sam', 'made-up.invalid'].join('@')));
    await room.fromMac(m, words(0, 'word '.repeat(1600), R2));
    await room.fromMac(m, words(8000, 'word '.repeat(1600), R2));
    await room.fromMac(m, words(16_000, 'x', R2));
    await room.fromMac(m, stopped('screen'));
    await room.fromMac(m, stopped('long', R2));
    await room.fromMac(m, stopped('stop', reply(3)));
    expect(p.got().filter((x) => x.t === 'stopped')).toEqual([stopped('screen'), stopped('long', R2)]);
    expect(m.codes()).toEqual([]);
  });

  it('ten replies run at once, an eleventh is not shown until one has ended', async () => {
    const { room, m, p } = await pair();
    for (let n = 1; n <= 11; n++) await room.fromMac(m, start(reply(n)));
    await room.fromMac(m, words(0, 'tenth', reply(10)));
    await room.fromMac(m, words(0, 'eleventh', reply(11)));
    expect(shown(p, reply(10))).toBe('tenth');
    expect(shown(p, reply(11))).toBeNull();
    expect(live(p).filter((x) => x.reply === reply(11))).toEqual([]);
    expect(agains(m)).toEqual([]);
    expect(m.codes()).toEqual([]);
    await room.fromMac(m, stopped('stop', reply(1)));
    await room.fromMac(m, start(reply(11)));
    await room.fromMac(m, words(0, 'eleventh', reply(11)));
    expect(shown(p, reply(11))).toBe('eleventh');
  });

  it('while ten replies run, one of them can still start over', async () => {
    const { room, m, p } = await pair();
    for (let n = 1; n <= 10; n++) await room.fromMac(m, start(reply(n)));
    await room.fromMac(m, words(0, 'first', reply(10)));
    await room.fromMac(m, start(reply(10)));
    await room.fromMac(m, words(0, 'over', reply(10)));
    expect(shown(p, reply(10))).toBe('over');
  });

  it('a new program starts with nothing running, and the phone keeps what it shows until the next start', async () => {
    const { room, p } = await writing();
    p.clear();
    const newer = await room.mac();
    await room.fromMac(newer, words(6, 'there'));
    expect(live(p)).toEqual([]);
    expect(agains(newer)).toEqual([]);
    expect(live(await room.phone())).toEqual([]);
    await room.fromMac(newer, start());
    await room.fromMac(newer, words(0, 'Hello there'));
    expect(live(p)).toEqual([start(), words(0, 'Hello there')]);
  });
});

describe('a program that dies in mid-reply', () => {
  const ends = (p: FakeLine<any>) => p.got().filter((m) => m.t === 'stopped');
  type Pair = Awaited<ReturnType<typeof pair>>;
  const DEATHS: [string, (t: Pair) => Promise<void>][] = [
    ['closes its line', ({ room, m }) => room.gone(m)],
    ['is cut off', ({ room, m }) => room.rules.fromMac(m, 'nonsense')],
    ['passes its hour', async ({ room }) => room.pass(HOUR + 1)],
    ['still holds its line', async () => {}],
  ];

  it.each(DEATHS.flatMap(([name, die]) => [false, true].map((sleeps) => [name, sleeps, die] as const)))(
    'and %s: once the next one has said how things stand, the phone ends the half text, once (the room sleeps at each step: %s)',
    async (_name, sleeps, die) => {
      const t = await writing();
      const { room, p } = t;
      const nap = () => (sleeps ? room.forget() : undefined);
      nap();
      await die(t);
      nap();
      const newer = await room.mac();
      expect(ends(p)).toEqual([]);
      nap();
      await room.fromMac(newer, start(R2));
      await room.fromMac(newer, words(0, 'Another', R2));
      expect(ends(p)).toEqual([]);
      nap();
      await room.fromMac(newer, state());
      await room.fromMac(newer, state());
      expect(ends(p)).toEqual([stopped('error')]);
      expect(ends(await room.phone())).toEqual([]);
    },
  );

  it.each(['closed its line', 'still held it'])('the same program back, which %s, sends its reply again and the words go on', async (how) => {
    const { room, m, p } = await writing();
    await room.fromMac(m, start(R2, '~lead'));
    if (how === 'closed its line') await room.gone(m);
    else room.pass(HOUR + 1);
    const back = await room.mac();
    p.clear();
    await room.fromMac(back, start());
    await room.fromMac(back, words(0, 'Hello there'));
    await room.fromMac(back, state());
    expect(shown(p)).toBe('Hello there');
    // The one it did not send again is over; the other is not.
    expect(ends(p)).toEqual([stopped('error', R2, '~lead')]);
  });

  const AWAY: [string, (t: Pair) => Promise<unknown>][] = [
    ['while no program was there', async ({ room, m }) => (await room.gone(m), room.rules.tell(stored(R)))],
    ['while no program was there, after a sleep', async ({ room, m }) => (await room.gone(m), room.forget(), room.rules.tell(stored(R)))],
    ['as the line was found past its hour', async ({ room }) => (room.pass(HOUR + 1), room.rules.tell(stored(R)))],
    ['before the program left', async ({ room, m }) => (await room.rules.tell(stored(R)), room.gone(m))],
  ];

  it.each(AWAY)('a reply stored %s is not called broken off afterwards', async (_when, happen) => {
    const t = await writing();
    const { room, p } = t;
    await happen(t);
    const newer = await room.mac();
    await room.fromMac(newer, state());
    expect(ends(p)).toEqual([]);
  });

  it('a reply stored after the next program joined, and before it said how things stand, is not called broken off', async () => {
    const { room, p } = await writing();
    const newer = await room.mac();
    await room.rules.tell(stored(R));
    await room.fromMac(newer, state());
    expect(ends(p)).toEqual([]);
  });

  it('the program can still end the old reply itself, for its own reason, and it is not ended twice', async () => {
    const { room, p } = await writing();
    const newer = await room.mac();
    await room.fromMac(newer, stopped('stop', R, '~lead'));
    expect(ends(p)).toEqual([]);
    await room.fromMac(newer, stopped('stop'));
    expect(ends(p)).toEqual([stopped('stop')]);
    await room.fromMac(newer, state());
    expect(ends(p)).toEqual([stopped('stop')]);
  });

  it.each(['replaced', 'closed'])('a line %s twice before any program says how things stand still ends the half text, once', async (how) => {
    const { room, p } = await writing();
    const second = await room.mac();
    if (how === 'closed') await room.gone(second);
    const third = await room.mac();
    await room.fromMac(third, state());
    expect(ends(p)).toEqual([stopped('error')]);
  });

  it.each(['replaced', 'closed'])('of more than 10 left behind by lines %s, the newest 10 are ended', async (how) => {
    const { room, m, p } = await pair();
    for (let n = 1; n <= 10; n++) await room.fromMac(m, start(reply(n)));
    if (how === 'closed') await room.gone(m);
    const second = await room.mac();
    await room.fromMac(second, start(reply(11)));
    if (how === 'closed') await room.gone(second);
    const third = await room.mac();
    await room.fromMac(third, state());
    expect(ends(p).map((x) => x.reply)).toEqual(Array.from({ length: 10 }, (_, i) => reply(i + 2)));
  });

  it('a half text whose reply is sent again while ten others run, and so is dropped, is still ended', async () => {
    const { room, p } = await writing();
    const newer = await room.mac();
    for (let n = 2; n <= 11; n++) await room.fromMac(newer, start(reply(n)));
    await room.fromMac(newer, start());
    await room.fromMac(newer, state());
    expect(ends(p)).toEqual([stopped('error')]);
  });

  it('a phone that joins before the new program has said how things stand is shown no half text, and hears the end with the others', async () => {
    const { room, p } = await writing();
    const newer = await room.mac();
    const late = await room.phone();
    expect(live(late)).toEqual([]);
    await room.fromMac(newer, state());
    expect(live(late)).toEqual([stopped('error')]);
    expect(ends(p)).toEqual([stopped('error')]);
  });

  it('the note of a Mac that took over 10 replies and writes 10 more fits 16,384 bytes', async () => {
    const room = new FakeRoom();
    const long = (i: number) => `c${String(i).padStart(2, '0')}`.padEnd(96, 'x');
    for (let i = 0; i < 12; i++) await room.mac();
    for (let n = 1; n <= 10; n++) await room.fromMac(room.macs.at(-1)!, start(reply(n), long(n)));
    const m = await room.mac();
    for (let n = 11; n <= 20; n++) await room.fromMac(m, start(reply(n), long(n)));
    expect(m.note().left).toHaveLength(10);
    expect(m.note().running).toHaveLength(10);
    expect(Buffer.byteLength(JSON.stringify(m.note()))).toBeLessThanOrEqual(16_384);
  });
});

describe('gaps and sleep', () => {
  it('words are placed by UTF-16 units, so a picture counts as two', async () => {
    const face = String.fromCodePoint(0x1f600);
    const { room, m, p } = await writing(face);
    await room.fromMac(m, words(2, 'ok'));
    expect(shown(p)).toBe(`${face}ok`);
    expect(agains(m)).toEqual([]);
  });

  it.each([7, 5])('words at %i where 6 are held are not shown: the Mac is asked once for the reply from its start', async (at) => {
    const { room, m, p } = await writing();
    await room.fromMac(m, start(R2));
    p.clear();
    await room.fromMac(m, words(at, 'gap'));
    await room.fromMac(m, words(at + 3, 'more'));
    await room.fromMac(m, words(6, 'fits'));
    expect(p.sent).toEqual([]);
    expect(agains(m)).toEqual([again()]);
    await room.fromMac(m, words(0, 'other', R2));
    expect(p.got()).toEqual([words(0, 'other', R2)]);
    p.clear();
    await room.fromMac(m, words(0, 'Hello there'));
    await room.fromMac(m, words(11, '!'));
    expect(p.got()).toEqual([start(), words(0, 'Hello there'), words(11, '!')]);
  });

  it.each(['the reply sent from its start', 'a new start'])('a second gap, after %s, is asked for again', async (between) => {
    const { room, m, p } = await writing();
    await room.fromMac(m, words(9, 'gap'));
    if (between === 'a new start') await room.fromMac(m, start());
    await room.fromMac(m, words(0, 'Hello '));
    await room.fromMac(m, words(9, 'gap'));
    expect(agains(m)).toEqual([again(), again()]);
    await room.fromMac(m, words(0, 'Hello there'));
    expect(shown(p)).toBe('Hello there');
  });

  it('a new start after a gap that was never answered lets the next gap be asked for', async () => {
    const { room, m } = await writing();
    await room.fromMac(m, words(9, 'gap'));
    await room.fromMac(m, start());
    await room.fromMac(m, words(9, 'gap'));
    expect(agains(m)).toEqual([again(), again()]);
  });

  it('forgets everything in mid-reply: the phone ends with the whole text, once', async () => {
    const { room, m, p } = await writing();
    room.forget();
    await room.fromMac(m, words(6, 'there'));
    expect(agains(m)).toEqual([again()]);
    expect(shown(p)).toBe('Hello ');
    await room.fromMac(m, words(0, 'Hello there'));
    await room.fromMac(m, words(11, ', you'));
    expect(shown(p)).toBe('Hello there, you');
  });

  it('forgets everything before a phone joins: the new phone gets the whole text, once', async () => {
    const { room, m } = await writing();
    await room.fromMac(m, state());
    m.clear();
    room.forget();
    const p = await room.phone();
    expect(p.got()).toEqual([mac(true), state()]);
    const q = await room.phone();
    expect(agains(m)).toEqual([again()]);
    await room.fromMac(m, words(0, 'Hello there'));
    expect(shown(p)).toBe('Hello there');
    expect(shown(q)).toBe('Hello there');
  });

  it('a reply stored after a sleep is not asked for again, one still running is', async () => {
    const { room, m } = await writing();
    await room.fromMac(m, start(R2));
    room.forget();
    await room.rules.tell(stored(R));
    const p = await room.phone();
    await room.fromMac(m, words(6, 'late'));
    expect(live(p)).toEqual([]);
    expect(agains(m)).toEqual([again(R2)]);
  });

  it('the note of a Mac with 50 chats in line and 10 replies fits 16,384 bytes', async () => {
    const room = new FakeRoom();
    const long = (i: number) => `c${String(i).padStart(2, '0')}`.padEnd(96, 'x');
    for (let i = 0; i < 12; i++) await room.mac();
    const m = room.macs.at(-1)!;
    const full: MacState = { lead: false, model: { ok: false, why: 'signed-out', until: iso(T0) }, line: Array.from({ length: 50 }, (_, i) => long(i)) };
    await room.fromMac(m, state(full));
    for (let n = 1; n <= 10; n++) await room.fromMac(m, start(reply(n), long(n)));
    expect(Buffer.byteLength(JSON.stringify(m.note()))).toBeLessThanOrEqual(16_384);
    m.clear();
    room.forget();
    const p = await room.phone();
    expect(p.got()).toContainEqual(state(full));
    expect(agains(m)).toHaveLength(10);
  });

  it('the room sets no timer', async () => {
    vi.useFakeTimers();
    try {
      const { room, m, p } = await writing();
      await room.fromPhone(p, typing);
      await room.rules.addTicket('hash', { reader: 'reader-one', until: T0 + HOUR });
      await room.gone(m);
      expect(shown(p)).toBe('Hello ');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('screening live words', () => {
  // Put together here, so that this file holds neither an address nor a number.
  const ADDRESS = ['sam', 'made-up.invalid'].join('@');
  const NUMBER = ['00000', '00000'].join(' ');

  it.each([
    ['an address', ADDRESS],
    ['a phone number', NUMBER],
  ])('%s in a reply is not shown, the reply stops and nothing more of it comes', async (_what, secret) => {
    const { room, m, p } = await writing('Write to ');
    p.clear();
    await room.fromMac(m, words(9, secret));
    await room.fromMac(m, words(9 + secret.length, ' today'));
    await room.fromMac(m, words(0, 'Hello'));
    expect(p.got()).toEqual([stopped('screen')]);
    expect(agains(m)).toEqual([]);
    expect(live(await room.phone())).toEqual([]);
  });

  it('an address split between two pieces is still stopped', async () => {
    const at = ADDRESS.indexOf('@') + 1;
    const { room, m, p } = await writing(`Write to ${ADDRESS.slice(0, at)}`);
    p.clear();
    await room.fromMac(m, words(9 + at, ADDRESS.slice(at)));
    expect(p.got()).toEqual([stopped('screen')]);
  });

  it.each([
    [398, 'screen'],
    [399, 'words'],
  ])('the room looks 400 characters back: an address begun %i + 2 characters before its end is met by %s', async (run, outcome) => {
    const first = 'q@' + 'a'.repeat(run);
    const { room, m, p } = await writing(first);
    p.clear();
    await room.fromMac(m, words(first.length, '.invalid'));
    expect(p.got()).toEqual([outcome === 'screen' ? stopped('screen') : words(first.length, '.invalid')]);
  });

  it('an address in a reply sent again after a sleep is stopped too', async () => {
    const { room, m, p } = await writing();
    room.forget();
    await room.fromMac(m, words(6, 'x'));
    p.clear();
    await room.fromMac(m, words(0, `Hello ${ADDRESS}`));
    expect(live(p).filter((x) => x.t === 'words')).toEqual([]);
    expect(live(p).at(-1)).toEqual(stopped('screen'));
  });

  it('a date in a long reply stops nothing, wherever the 400 characters looked back begin', async () => {
    const lead = 'word '.repeat(100);
    const stoppedAt: number[] = [];
    // The text after the date grows, so the look back begins at every place in it and on both sides.
    for (let after = 375; after <= 405; after++) {
      const first = `${lead}2026-12-23 10:54 ${'a'.repeat(after)}`;
      const { room, m, p } = await writing(first);
      await room.fromMac(m, words(first.length, ' next'));
      if (shown(p) !== `${first} next`) stoppedAt.push(after);
    }
    expect(stoppedAt).toEqual([]);
  });

  it.each([
    ['an address', ADDRESS],
    ['a phone number', NUMBER],
  ])('%s begun just before or just after the start of the 400 characters is stopped when it comes whole', async (_what, secret) => {
    for (const back of [399, 400, 401]) {
      const { room, m, p } = await writing('word '.repeat(100));
      p.clear();
      await room.fromMac(m, words(500, `${secret} ${'a'.repeat(back - secret.length - 1)}`));
      expect(p.got()).toEqual([stopped('screen')]);
    }
  });

  it('a number split between two pieces of a short reply is stopped, though the reply begins with it', async () => {
    const at = NUMBER.indexOf(' ');
    const { room, m, p } = await writing(NUMBER.slice(0, at));
    p.clear();
    await room.fromMac(m, words(at, NUMBER.slice(at)));
    expect(p.got()).toEqual([stopped('screen')]);
  });

  it('a reply of 16,000 characters is shown whole, one more stops it', async () => {
    const half = 'word '.repeat(1600);
    const { room, m, p } = await writing(half);
    await room.fromMac(m, words(8000, half));
    expect(shown(p)).toHaveLength(16_000);
    p.clear();
    await room.fromMac(m, words(16_000, 'x'));
    await room.fromMac(m, words(16_001, 'y'));
    expect(p.got()).toEqual([stopped('long')]);
    expect(live(await room.phone())).toEqual([]);
  });
});

describe('typing and stop', () => {
  it('the Mac hears that the phone is typing, and to stop, and the phone hears nothing back', async () => {
    const { room, m, p } = await pair();
    await room.fromPhone(p, typing);
    await room.fromPhone(p, stop);
    await room.fromPhone(p, stop);
    expect(m.got()).toEqual([typing, stop, stop]);
    expect(p.sent).toEqual([]);
  });

  it('typing is passed on at most every 20 seconds for each phone, even across a sleep, and costs the phone nothing', async () => {
    const { room, m, p } = await pair();
    const q = await room.phone();
    await room.fromPhone(p, typing);
    await room.fromPhone(q, typing);
    room.forget();
    room.pass(19_999);
    await room.fromPhone(p, typing);
    expect(m.got()).toEqual([typing, typing]);
    room.pass(1);
    await room.fromPhone(p, typing);
    expect(m.got()).toEqual([typing, typing, typing]);
    expect(p.codes()).toEqual([]);
  });

  it('typing in another chat is heard at once, and going back and forth does not get round the 20 seconds', async () => {
    const { room, m, p } = await pair();
    const there = { t: 'typing', chat: '~lead' };
    await room.fromPhone(p, typing);
    await room.fromPhone(p, there);
    room.forget();
    await room.fromPhone(p, typing);
    await room.fromPhone(p, there);
    expect(m.got()).toEqual([typing, there]);
    room.pass(20_000);
    await room.fromPhone(p, typing);
    await room.fromPhone(p, there);
    expect(m.got()).toEqual([typing, there, typing, there]);
  });

  it('a phone that names chat after chat keeps a note the host can hold', async () => {
    const { room, m, p } = await pair();
    for (let i = 0; i < 300; i++) await room.fromPhone(p, { t: 'typing', chat: `c${i}`.padEnd(96, 'x') });
    expect(m.got()).toHaveLength(300);
    expect(Buffer.byteLength(JSON.stringify(p.note()))).toBeLessThanOrEqual(16_384);
  });

  it('typing and stop with no Mac are dropped, not kept for the next one', async () => {
    const room = new FakeRoom();
    const p = await room.phone();
    await room.fromPhone(p, typing);
    await room.fromPhone(p, stop);
    const m = await room.mac();
    expect(m.sent).toEqual([]);
    expect(p.codes()).toEqual([]);
    await room.fromPhone(p, stop);
    expect(m.got()).toEqual([stop]);
  });
});

describe('tickets', () => {
  const ticket = { reader: 'reader-one', until: T0 + HOUR };
  async function added() {
    const room = new FakeRoom();
    await room.rules.addTicket('hash-one', ticket);
    return room;
  }

  it('a ticket opens one line, once, even after a sleep', async () => {
    const room = await added();
    room.forget();
    expect(await room.rules.takeTicket('hash-one', 'reader-one')).toEqual(ticket);
    expect(await room.rules.takeTicket('hash-one', 'reader-one')).toBeNull();
  });

  it('one ticket, two takers at the same time: one line', async () => {
    const room = await added();
    const got = await Promise.all([room.rules.takeTicket('hash-one', 'reader-one'), room.rules.takeTicket('hash-one', 'reader-one')]);
    expect(got.filter((t) => t !== null)).toEqual([ticket]);
  });

  it('a ticket is good for 30 seconds and not longer', async () => {
    const early = await added();
    early.pass(29_999);
    expect(await early.rules.takeTicket('hash-one', 'reader-one')).toEqual(ticket);
    const late = await added();
    late.pass(30_001);
    expect(await late.rules.takeTicket('hash-one', 'reader-one')).toBeNull();
  });

  it('a ticket does not open a line for another reader or under another hash', async () => {
    expect(await (await added()).rules.takeTicket('hash-one', 'reader-two')).toBeNull();
    const room = await added();
    expect(await room.rules.takeTicket('hash-two', 'reader-one')).toBeNull();
    expect(await room.rules.takeTicket('hash-one', 'reader-one')).toEqual(ticket);
  });

  it('another reader who tries a ticket leaves it good for its own', async () => {
    const room = await added();
    expect(await room.rules.takeTicket('hash-one', 'reader-two')).toBeNull();
    expect(await room.rules.takeTicket('hash-one', 'reader-one')).toEqual(ticket);
  });

  it('a ticket is good at its last millisecond and not at the next', async () => {
    const last = await added();
    last.pass(30_000);
    expect(await last.rules.takeTicket('hash-one', 'reader-one')).toEqual(ticket);
    const next = await added();
    next.pass(30_001);
    expect(await next.rules.takeTicket('hash-one', 'reader-one')).toBeNull();
  });

  it('a line is written to at the last millisecond of its time and not at the next', async () => {
    const { room, m } = await pair();
    const short = await room.phone({ until: room.time + 1000 });
    short.clear();
    room.pass(1000);
    await room.fromMac(m, start());
    expect(short.got()).toEqual([start()]);
    expect(short.codes()).toEqual([]);
    short.clear();
    room.pass(1);
    await room.fromMac(m, words(0, 'x'));
    expect(short.sent).toEqual([]);
    expect(short.codes()).toEqual([4001]);
  });

  it('ending the phones does not close again a line the room has closed', async () => {
    const { room, p } = await pair();
    await room.rules.fromPhone(p, 'nonsense');
    await room.rules.endPhones();
    expect(p.codes()).toEqual([1008]);
  });

  it('old tickets do not pile up', async () => {
    const room = await added();
    room.pass(30_001);
    await room.rules.addTicket('hash-two', ticket);
    expect(room.shelf.kept.size).toBe(1);
    expect(await room.rules.takeTicket('hash-two', 'reader-one')).toEqual(ticket);
  });

  it('ending the phones cuts every one off with 4001, voids every ticket and leaves the Mac', async () => {
    const { room, m, p } = await pair();
    const q = await room.phone();
    await room.rules.addTicket('hash-one', ticket);
    await room.rules.addTicket('hash-two', ticket);
    expect(await room.rules.takeTicket('hash-one', 'reader-one')).toEqual(ticket);
    await room.rules.endPhones();
    expect(p.closes).toEqual([{ code: 4001, until: 0 }]);
    expect(q.closes).toEqual([{ code: 4001, until: 0 }]);
    expect(await room.rules.takeTicket('hash-two', 'reader-one')).toBeNull();
    expect(m.codes()).toEqual([]);
    p.clear();
    await room.rules.tell(stored(null));
    await room.rules.tell({ t: 'waiting' });
    expect(p.sent).toEqual([]);
    expect(m.got()).toEqual([{ t: 'waiting' }]);
  });
});
