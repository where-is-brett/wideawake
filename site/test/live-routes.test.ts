import { beforeEach, describe, expect, it, vi } from 'vitest';
import { kindOf, rev, verifyRawSignature } from '../../format/contract.js';
import type { Display } from '../../format/display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { againMessage, cardMessage, sayMessage } from '../../format/live-message.js';
import { webcryptoSha256, webcryptoVerifyRaw } from '../src/passkey.ts';
import { readSeq } from '../src/pulse.ts';
import { slot } from '../src/slots/live.ts';
import { BUILT, DAY, P, idOf, put } from './answer-chains.ts';
import { liveWorld } from './live-world.ts';
import type { SendOptions } from './live-world.ts';

// takeSignatures is wrapped: it counts what a route asked of the request's budget, and can say the budget is spent.
const budget = vi.hoisted(() => ({ asked: [] as number[], spent: false }));
vi.mock('../src/answers-store.ts', async (original) => {
  const real = await original<typeof import('../src/answers-store.ts')>();
  return {
    ...real,
    takeSignatures: (keys: Parameters<typeof real.takeSignatures>[0], n: number): boolean => {
      budget.asked.push(n);
      return budget.spent ? false : real.takeSignatures(keys, n);
    },
  };
});

beforeEach(() => {
  budget.asked.length = 0;
  budget.spent = false;
});

type World = Awaited<ReturnType<typeof liveWorld>>;

const MINUTE = 60_000;
const SCREENED = { error: 'text holds an email address or phone number' };
const NUL = String.fromCharCode(0);
const EMAIL_TEXT = 'write to someone@example.test';

/** The status and, unless there is none, the parsed body. */
async function got(res: Response): Promise<[number, unknown]> {
  const text = await res.text();
  return [res.status, text === '' ? null : JSON.parse(text)];
}
const status = async (res: Promise<Response>): Promise<number> => (await res).status;

/** A signature of the right form that verifies nothing. */
const FORGED = 'A'.repeat(86);

/** The example display with a reworked head, and a replaced one that `v2-bare` took over. */
const REWORKED: Display = {
  ...exampleDisplayV2,
  items: exampleDisplayV2.items.map((i) => (i.id === 'v2-bare' ? { ...i, replaces: 'old#t1' } : i)),
  reworked: [
    { id: 'head#t2', group: null, text: 'Q?', day: '2026-12-02', replaces: null, replacedBy: null },
    { id: 'old#t1', group: null, text: 'Q?', day: '2026-12-02', replaces: null, replacedBy: 'v2-bare' },
  ],
};
const WITHOUT_TAP: Display = { ...exampleDisplayV2, items: exampleDisplayV2.items.filter((i) => i.id !== 'v2-tap') };
const WITH_HASH: Display = {
  ...exampleDisplayV2,
  items: [...exampleDisplayV2.items, { ...exampleDisplayV2.items.find((i) => i.id === 'v2-tap')!, id: 'part#2', order: 6 }],
};

/** One request of each of the four routes, each well formed. */
async function fourRoutes(w: World) {
  const card = await w.offer('v2-tap');
  const asked = await w.seed('v2-tap');
  await w.live.stop(P, [{ id: asked, again: null }], 'stop', w.now());
  const s = await w.sayRequest('hello');
  const a = await w.againRequest([asked]);
  const c = await w.cardRequest(card);
  return [
    { name: 'message', method: 'POST', path: s.path, body: s.body as unknown },
    { name: 'again', method: 'POST', path: a.path, body: a.body as unknown },
    { name: 'read', method: 'GET', path: w.chatPath('v2-tap'), body: undefined as unknown },
    { name: 'card', method: 'POST', path: c.path, body: c.body as unknown },
  ];
}

describe('POST a message', () => {
  it('stores a signed message as the owner, waiting, and answers 201 with its id', async () => {
    const w = await liveWorld();
    const r = await w.sayRequest('hello', { id: idOf(7), model: 'm-1', effort: 'high' });
    expect(await got(await w.call('owner', 'POST', r.path, r.body))).toEqual([201, { id: idOf(7) }]);
    expect(w.rows().messages).toEqual([
      expect.objectContaining({
        project: P, id: idOf(7), chat: 'v2-tap', kind: 'say', author: 'owner', text: 'hello', model: 'm-1', effort: 'high', state: 'waiting',
        at: w.now(), received_at: w.now(), session: w.session.id, signature: r.body.signature,
      }),
    ]);
    expect(budget.asked).toEqual([1]);
  });

  it('takes a message to the running session itself', async () => {
    const w = await liveWorld();
    expect(await status(w.say('hello', { chat: '~lead' }))).toBe(201);
    expect(w.rows().messages[0]).toMatchObject({ chat: '~lead' });
  });

  it('takes a message with emoji and line breaks, and gives it back exactly', async () => {
    const w = await liveWorld();
    const thumb = String.fromCodePoint(0x1f44d);
    const joined = String.fromCodePoint(0x1f469) + String.fromCharCode(0x200d) + String.fromCodePoint(0x1f4bb);
    const pictured = String.fromCharCode(0x2764, 0xfe0f);
    const text = `  one "two" \\three\nfour\r\n\tfive ${thumb} ${joined} ${pictured}  `;
    expect(await status(w.say(text))).toBe(201);
    const read = (await (await w.call('owner', 'GET', w.chatPath('v2-tap'))).json()) as { messages: { text: string }[] };
    expect(read.messages.map((m) => m.text)).toEqual([text]);
  });

  it('a body over 16,384 bytes is 413, counted in bytes; one of 16,384 is read', async () => {
    const w = await liveWorld();
    const wide = String.fromCharCode(0x20ac); // three bytes
    for (const path of [w.chatPath('v2-tap'), `${w.chatPath('v2-tap')}/again`, `${w.api}/live/cards/${idOf(3)}`]) {
      expect([path, await status(w.call('owner', 'POST', path, 'x'.repeat(16_385)))]).toEqual([path, 413]);
      expect([path, await status(w.call('owner', 'POST', path, wide.repeat(5462)))]).toEqual([path, 413]);
      expect([path, await status(w.call('owner', 'POST', path, 'x'.repeat(16_384)))]).toEqual([path, 400]);
    }
    expect(w.rows().messages).toEqual([]);
    expect(budget.asked).toEqual([]);
  });

  it('a body of the wrong shape is 400', async () => {
    const w = await liveWorld();
    const good = await w.sayRequest('hello');
    const over = (b: Record<string, unknown>): Record<string, unknown> => ({ ...good.body, ...b });
    const without = (k: string): Record<string, unknown> => Object.fromEntries(Object.entries(good.body).filter(([n]) => n !== k));
    const bodies: [string, unknown][] = [
      ['not JSON', 'nothing'],
      ['an array', '[]'],
      ['null', 'null'],
      ...Object.keys(good.body).map((k): [string, unknown] => [`no ${k}`, without(k)]),
      ['a key more', over({ extra: 1 })],
      ['a chat in the body', over({ chat: 'v2-tap' })],
      ['a key name', over({ privateKey: 'x' })],
      ['a short id', over({ id: '1' })],
      ['a short session', over({ session: '1' })],
      ['text not a string', over({ text: 5 })],
      ['a bad model', over({ model: 'Bad Model' })],
      ['a bad effort', over({ effort: 5 })],
      ['a time without milliseconds', over({ at: '2026-12-03T10:05:00Z' })],
      ['a time that is not one', over({ at: '2026-13-03T10:05:00.000Z' })],
      ['a short signature', over({ signature: 'abc' })],
    ];
    for (const [name, body] of bodies) expect([name, await status(w.call('owner', 'POST', good.path, body))]).toEqual([name, 400]);
    for (const chat of ['UPPER', 'a b', '~other']) expect([chat, await status(w.say('hello', { chat }))]).toEqual([chat, 400]);
    expect(await status(w.call('owner', 'POST', `${w.api}/live/chats/%`, good.body))).toBe(400);
    expect(w.rows().messages).toEqual([]);
    expect(budget.asked).toEqual([]);
  });

  it('a chat that is no item of the display is 404', async () => {
    const w = await liveWorld();
    expect(await status(w.say('hello', { chat: 'nowhere' }))).toBe(404);
    expect(w.rows().messages).toEqual([]);
    expect(budget.asked).toEqual([]);
  });

  it('a text with a fault is 422 text', async () => {
    const w = await liveWorld();
    for (const text of ['', '   \n ', 'x'.repeat(2001), `a${NUL}b`]) {
      expect([text.length, await got(await w.say(text))]).toEqual([text.length, [422, { error: 'text' }]]);
    }
    expect(w.rows().messages).toEqual([]);
    expect(budget.asked).toEqual([]);
  });

  it('an email address or a phone number is 422 in the words of the other routes', async () => {
    const w = await liveWorld();
    for (const text of [EMAIL_TEXT, 'ring +44 20 7946 0958']) expect([text, await got(await w.say(text))]).toEqual([text, [422, SCREENED]]);
    expect(w.rows().messages).toEqual([]);
    expect(budget.asked).toEqual([]);
  });

  it('an ended, unknown or expired session is 409, each by its name', async () => {
    const w = await liveWorld();
    const ended = await w.onSession(2);
    w.end(ended.id);
    const expired = await w.onSession(3, { until: '2026-12-03T10:04:00Z' });
    expect(await got(await w.say('hello', { session: ended }))).toEqual([409, { error: 'ended' }]);
    expect(await got(await w.say('hello', { session: { id: idOf(77), key: ended.key } }))).toEqual([409, { error: 'ended' }]);
    expect(await got(await w.say('hello', { session: expired }))).toEqual([409, { error: 'expired' }]);
    expect(w.rows().messages).toEqual([]);
    expect(budget.asked).toEqual([]);
  });

  it('a session with the check off is 409 check-off', async () => {
    const w = await liveWorld({ mode: 'off' });
    expect(await got(await w.say('hello'))).toEqual([409, { error: 'check-off' }]);
    expect(w.rows().messages).toEqual([]);
    expect(budget.asked).toEqual([]);
  });

  it('a signature that does not verify is 422 signature, after one signature of the budget', async () => {
    const w = await liveWorld();
    const other = await w.onSession(2);
    expect(await got(await w.say('hello', { body: { signature: FORGED } }))).toEqual([422, { error: 'signature' }]);
    // Signed by another session's key, under this session's name.
    expect(await got(await w.say('hello', { session: { id: w.session.id, key: other.key } }))).toEqual([422, { error: 'signature' }]);
    expect(w.rows().messages).toEqual([]);
    expect(budget.asked).toEqual([1, 1]);
  });

  it('a budget that is spent is 503 busy and stores nothing', async () => {
    const w = await liveWorld();
    budget.spent = true;
    expect(await got(await w.say('hello'))).toEqual([503, { error: 'busy' }]);
    expect(w.rows().messages).toEqual([]);
  });

  it('the same message again is 200 and stores one row', async () => {
    const w = await liveWorld();
    const r = await w.sayRequest('hello', { id: idOf(7) });
    expect(await status(w.call('owner', 'POST', r.path, r.body))).toBe(201);
    expect(await got(await w.call('owner', 'POST', r.path, r.body))).toEqual([200, { id: idOf(7) }]);
    expect(w.rows().messages).toHaveLength(1);
  });

  it('a time too old, ahead or outside the session is 422 time', async () => {
    const w = await liveWorld();
    for (const ms of [-6 * MINUTE, 6 * MINUTE, -60 * MINUTE]) {
      expect([ms, await got(await w.say('hello', { at: w.at(ms) }))]).toEqual([ms, [422, { error: 'time' }]]);
    }
    expect(w.rows().messages).toEqual([]);
    expect(await status(w.say('hello', { at: w.at(-4 * MINUTE) }))).toBe(201);
    expect(await status(w.say('hello', { at: w.at(4 * MINUTE) }))).toBe(201);
  });

  it('the same id with another text is 409 and stores nothing', async () => {
    const w = await liveWorld();
    expect(await status(w.say('hello', { id: idOf(7) }))).toBe(201);
    const before = w.rows();
    for (const [name, text, o] of [
      ['text', 'other', {}],
      ['chat', 'hello', { chat: 'v2-confirm' }],
      ['model', 'hello', { model: 'm-1' }],
    ] as const) {
      expect([name, await got(await w.say(text, { id: idOf(7), ...o }))]).toEqual([name, [409, { error: 'used' }]]);
    }
    expect(w.rows()).toEqual(before);
  });

  it('a write the store refuses is 422 guard', async () => {
    const w = await liveWorld();
    w.failWrites();
    expect(await got(await w.say('hello'))).toEqual([422, { error: 'guard' }]);
    expect(w.rows().messages).toEqual([]);
  });
});

describe('the order of the checks: a body with two faults gets the answer of the first', () => {
  it('size before shape, shape before the tables, the tables before the chat', async () => {
    const w = await liveWorld({ tables: false });
    expect(await status(w.call('owner', 'POST', w.chatPath('v2-tap'), 'x'.repeat(16_385)))).toBe(413);
    expect(await status(w.say('hello', { body: { extra: 1 } }))).toBe(400);
    expect(await got(await w.say('hello', { chat: 'nowhere' }))).toEqual([503, { error: 'not-ready' }]);
    expect(budget.asked).toEqual([]);
  });

  it('the chat, the text, the screen, the session, the signature', async () => {
    const w = await liveWorld();
    const ended = await w.onSession(2);
    w.end(ended.id);
    expect(await status(w.say(' ', { chat: 'nowhere' }))).toBe(404);
    expect(await got(await w.say(`${EMAIL_TEXT}${NUL}`))).toEqual([422, { error: 'text' }]);
    expect(await got(await w.say(EMAIL_TEXT, { session: ended }))).toEqual([422, SCREENED]);
    expect(await got(await w.say('hello', { session: ended, body: { signature: FORGED } }))).toEqual([409, { error: 'ended' }]);
    expect(budget.asked).toEqual([]);
  });

  it('check-off before the signature', async () => {
    const w = await liveWorld({ mode: 'off' });
    expect(await got(await w.say('hello', { body: { signature: FORGED } }))).toEqual([409, { error: 'check-off' }]);
    expect(budget.asked).toEqual([]);
  });

  it('the signature before the repeat, the repeat before the time, the time before the write', async () => {
    const w = await liveWorld();
    expect(await status(w.say('hello', { id: idOf(7) }))).toBe(201);
    const stale = w.at(-6 * MINUTE);
    expect(await got(await w.say('hello', { id: idOf(7), at: stale, body: { signature: FORGED } }))).toEqual([422, { error: 'signature' }]);
    expect(await got(await w.say('hello', { id: idOf(7), at: stale }))).toEqual([200, { id: idOf(7) }]);
    expect(await got(await w.say('other', { id: idOf(7), at: stale }))).toEqual([422, { error: 'time' }]);
    expect(await got(await w.say('other', { id: idOf(7) }))).toEqual([409, { error: 'used' }]);
    expect(w.rows().messages).toHaveLength(1);
  });
});

describe('POST again', () => {
  /** Two stopped messages of the chat. */
  async function stopped(w: World, chat = 'v2-tap'): Promise<string[]> {
    const asked = [await w.seed(chat), await w.seed(chat)];
    await w.live.stop(P, asked.map((id) => ({ id, again: null })), 'stop', w.now());
    return asked;
  }

  it('opens the stopped messages again: 201, then 200 for the repeat', async () => {
    const w = await liveWorld();
    const asked = await stopped(w);
    const r = await w.againRequest(asked, { id: idOf(7) });
    expect(await got(await w.call('owner', 'POST', r.path, r.body))).toEqual([201, { id: idOf(7) }]);
    expect(w.rows().messages.map((m) => [m.kind, m.state])).toEqual([['say', 'waiting'], ['say', 'waiting'], ['again', 'kept']]);
    expect(w.rows().messages[2]).toMatchObject({ id: idOf(7), author: 'owner', chat: 'v2-tap', session: w.session.id, signature: r.body.signature });
    expect(await got(await w.call('owner', 'POST', r.path, r.body))).toEqual([200, { id: idOf(7) }]);
    // A repeat is looked at before the time.
    expect(await got(await w.again(asked, { id: idOf(7), at: w.at(-6 * MINUTE) }))).toEqual([200, { id: idOf(7) }]);
    expect(w.rows().messages).toHaveLength(3);
  });

  it('a message that is not stopped is 409 not-stopped, and none is opened', async () => {
    const w = await liveWorld();
    const [one] = await stopped(w);
    const waits = await w.seed('v2-tap');
    const before = w.rows();
    expect(await got(await w.again([one!, waits]))).toEqual([409, { error: 'not-stopped' }]);
    expect(await got(await w.again([idOf(77)]))).toEqual([409, { error: 'not-stopped' }]);
    expect(w.rows()).toEqual(before);
  });

  it('a body of the wrong shape is 400', async () => {
    const w = await liveWorld();
    const asked = await stopped(w);
    const many = Array.from({ length: 51 }, (_, i) => idOf(2000 + i));
    const cases: [string, Record<string, unknown>][] = [
      ['no messages', { messages: [] }],
      ['51 messages', { messages: many }],
      ['one twice', { messages: [asked[0], asked[0]] }],
      ['not a list', { messages: asked[0] }],
      ['a short id in the list', { messages: ['1'] }],
      ['no messages key', { messages: undefined }],
      ['a text', { text: 'hello' }],
      ['a short session', { session: '1' }],
      ['a short signature', { signature: 'abc' }],
      ['a bad time', { at: 'yesterday' }],
    ];
    for (const [name, body] of cases) expect([name, await status(w.again(asked, { body }))]).toEqual([name, 400]);
    expect(budget.asked).toEqual([]);
  });

  it('checks the tables, the session and the check in that order, spending nothing; the chat is not held against the display', async () => {
    const none = await liveWorld({ tables: false });
    expect(await got(await none.again([idOf(2)], { chat: 'nowhere' }))).toEqual([503, { error: 'not-ready' }]);
    const w = await liveWorld();
    const ended = await w.onSession(2);
    w.end(ended.id);
    expect(await got(await w.again([idOf(2)], { chat: 'nowhere', session: ended }))).toEqual([409, { error: 'ended' }]);
    expect(await got(await w.again([idOf(2)], { session: ended, body: { signature: FORGED } }))).toEqual([409, { error: 'ended' }]);
    const off = await liveWorld({ mode: 'off' });
    expect(await got(await off.again([idOf(2)], { body: { signature: FORGED } }))).toEqual([409, { error: 'check-off' }]);
    expect(budget.asked).toEqual([]);
  });

  it('the signature, then the time, then the write', async () => {
    const w = await liveWorld();
    const asked = await stopped(w);
    const stale = w.at(-6 * MINUTE);
    expect(await got(await w.again(asked, { at: stale, body: { signature: FORGED } }))).toEqual([422, { error: 'signature' }]);
    // Signed for other messages than the body names.
    expect(await got(await w.again(asked, { signed: { messages: [asked[0]] } }))).toEqual([422, { error: 'signature' }]);
    expect(await got(await w.again([idOf(77)], { at: stale }))).toEqual([422, { error: 'time' }]);
    // The id of one of the messages: taken, by another kind of row.
    expect(await got(await w.again(asked, { id: asked[0] }))).toEqual([409, { error: 'used' }]);
    w.failWrites();
    expect(await got(await w.again(asked))).toEqual([422, { error: 'guard' }]);
    budget.spent = true;
    expect(await got(await w.again(asked))).toEqual([503, { error: 'busy' }]);
  });

  it('is taken after the item has left the display, a repeat and a new one alike', async () => {
    const w = await liveWorld();
    const asked = await stopped(w);
    expect(await status(w.again(asked, { id: idOf(7) }))).toBe(201);
    await w.show(WITHOUT_TAP);
    expect(await status(w.again(asked, { id: idOf(7) }))).toBe(200);
    const more = await stopped(w);
    expect(await status(w.again(more))).toBe(201);
    expect(await got(await w.again(more, { chat: 'nowhere' }))).toEqual([409, { error: 'not-stopped' }]);
  });
});

describe('GET a chat', () => {
  it('gives its messages and cards without session or signature', async () => {
    const w = await liveWorld();
    const card = await w.offer('v2-tap');
    await w.seed('v2-confirm');
    expect(await status(w.tapCard(card))).toBe(204);
    const stored = await w.live.chat(P, 'v2-tap', null);
    const bare = ({ session: _s, signature: _g, ...rest }: { session: string | null; signature: string | null }) => rest;
    const res = await w.call('owner', 'GET', w.chatPath('v2-tap'));
    expect(res.headers.get('Content-Type')).toBe('application/json');
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(stored.messages).toHaveLength(2);
    expect(stored.cards).toHaveLength(1);
    expect(body).toEqual({ messages: stored.messages.map(bare), cards: stored.cards.map(bare), earlier: false, nearlyFull: false });
    for (const row of [...(body.messages as object[]), ...(body.cards as object[])]) {
      expect(Object.keys(row)).not.toContain('session');
      expect(Object.keys(row)).not.toContain('signature');
    }
  });

  it('a chat nobody wrote in is 200 with empty lists, on the display or not', async () => {
    const w = await liveWorld();
    for (const chat of ['v2-tap', '~lead', 'nowhere']) {
      expect([chat, await got(await w.call('owner', 'GET', w.chatPath(chat)))]).toEqual([chat, [200, { messages: [], cards: [], earlier: false, nearlyFull: false }]]);
    }
  });

  it('pages back with before, 50 at a time', async () => {
    const w = await liveWorld();
    const asked: string[] = [];
    for (let i = 0; i < 55; i++) asked.push(await w.seed('v2-tap'));
    const read = async (query: string) => (await (await w.call('owner', 'GET', w.chatPath('v2-tap') + query)).json()) as { messages: { id: string; seq: number }[]; earlier: boolean };
    const newest = await read('');
    expect([newest.messages.map((m) => m.id), newest.earlier]).toEqual([asked.slice(5), true]);
    const older = await read(`?before=${newest.messages[0]!.seq}`);
    expect([older.messages.map((m) => m.id), older.earlier]).toEqual([asked.slice(0, 5), false]);
    expect((await read('?before=999999999999')).messages).toHaveLength(50);
  });

  it('a before that is not 1 to 12 digits is 400, and so is an id of a wrong form', async () => {
    const w = await liveWorld();
    for (const q of ['?before=', '?before=a', '?before=-1', '?before=1.5', '?before=1234567890123', '?before=%201']) {
      expect([q, await status(w.call('owner', 'GET', w.chatPath('v2-tap') + q))]).toEqual([q, 400]);
    }
    for (const path of [`${w.api}/live/chats/UPPER`, `${w.api}/live/chats/a%20b`, `${w.api}/live/chats/%`, `${w.api}/live/chats/%E0%A4`]) {
      expect([path, await status(w.call('owner', 'GET', path))]).toEqual([path, 400]);
    }
  });
});

describe('POST a card', () => {
  it('sends a card once; the card it replaces says replaced', async () => {
    const w = await liveWorld();
    const first = await w.offer('v2-tap');
    const r = await w.cardRequest(first);
    expect(await got(await w.call('owner', 'POST', r.path, r.body))).toEqual([204, null]);
    expect(await w.live.card(P, first.id)).toMatchObject({ state: 'sent', session: w.session.id, signature: r.body.signature, at: w.now(), sentAt: w.now() });
    expect(await status(w.call('owner', 'POST', r.path, r.body))).toBe(200);
    // A repeat is looked at before the time.
    expect(await status(w.tapCard(first, { at: w.at(-6 * MINUTE) }))).toBe(200);
    const second = await w.offer('v2-tap', { words: 'Make it blue.', replaces: { card: first.id } });
    expect(await status(w.tapCard(second))).toBe(204);
    expect((await w.live.card(P, first.id))!.state).toBe('replaced');
    expect((await w.live.card(P, second.id))!.state).toBe('sent');
    expect(await got(await w.tapCard(first))).toEqual([409, { error: 'not-offered' }]);
  });

  it('a card replaced before it was sent is 409 not-offered, and a stale time comes first', async () => {
    const w = await liveWorld();
    const first = await w.offer('v2-tap');
    const second = await w.offer('v2-tap', { words: 'Make it blue.', replaces: { card: first.id } });
    expect(await status(w.tapCard(second))).toBe(204);
    expect(await got(await w.tapCard(first, { at: w.at(-6 * MINUTE) }))).toEqual([422, { error: 'time' }]);
    expect(await got(await w.tapCard(first))).toEqual([409, { error: 'not-offered' }]);
  });

  it('a card that is not there is 404, and spends nothing', async () => {
    const w = await liveWorld();
    const card = await w.offer('v2-tap');
    expect(await status(w.tapCard({ ...card, id: idOf(77) }))).toBe(404);
    expect(budget.asked).toEqual([]);
  });

  it('a card id of a wrong form is 400, before the tables are read', async () => {
    const w = await liveWorld({ tables: false });
    const body = { session: w.session.id, at: w.now(), signature: FORGED };
    for (const id of ['abc', 'UPPER', `${idOf(3)}x`, 'a%20b']) {
      expect([id, await status(w.call('owner', 'POST', `${w.api}/live/cards/${id}`, body))]).toEqual([id, 400]);
    }
    expect(await got(await w.call('owner', 'POST', `${w.api}/live/cards/${idOf(3)}`, body))).toEqual([503, { error: 'not-ready' }]);
  });

  it('a card with no words is 409 not-offered before the session, and spends nothing', async () => {
    const w = await liveWorld();
    const card = await w.itemCard('v2-tap');
    expect(card).toMatchObject({ words: null, state: 'asked' });
    const ended = await w.onSession(2);
    w.end(ended.id);
    expect(await got(await w.tapCard(card, { session: ended, body: { signature: FORGED } }))).toEqual([409, { error: 'not-offered' }]);
    expect(await got(await w.tapCard(card))).toEqual([409, { error: 'not-offered' }]);
    expect(budget.asked).toEqual([]);
  });

  it('is taken for the card\'s own chat, whatever the display now holds', async () => {
    const w = await liveWorld();
    const card = await w.offer('v2-tap');
    await w.show(WITHOUT_TAP);
    expect(await status(w.tapCard(card))).toBe(204);
  });

  it('a signature over other than the stored offer is 422 signature', async () => {
    const w = await liveWorld();
    const card = await w.offer('v2-tap');
    const cases: [string, Record<string, unknown>][] = [
      ['words', { words: 'Other words.' }],
      ['settles', { settles: [] }],
      ['reason', { reason: 'another' }],
      ['chat', { chat: 'v2-confirm' }],
      ['project', { project: 'other-project' }],
      ['id', { id: idOf(77) }],
      ['replaces', { replaces: { item: 'v2-tap' } }],
      ['time', { at: w.at(-MINUTE) }],
    ];
    for (const [name, signed] of cases) expect([name, await got(await w.tapCard(card, { signed }))]).toEqual([name, [422, { error: 'signature' }]]);
    expect((await w.live.card(P, card.id))!.state).toBe('offered');
  });

  it('a body of the wrong shape is 400, before the tables are read', async () => {
    const w = await liveWorld({ tables: false });
    const card = { id: idOf(3), chat: 'v2-tap', words: 'x', settles: [], why: 'y', replaces: null } as unknown as Parameters<World['tapCard']>[0];
    const cases: [string, Record<string, unknown>][] = [
      ['no session', { session: undefined }],
      ['no time', { at: undefined }],
      ['no signature', { signature: undefined }],
      ['words in the body', { words: 'x' }],
      ['an id in the body', { id: idOf(3) }],
      ['a short session', { session: '1' }],
      ['a short signature', { signature: 'abc' }],
      ['a bad time', { at: 'yesterday' }],
    ];
    for (const [name, body] of cases) expect([name, await status(w.tapCard(card, { body }))]).toEqual([name, 400]);
    expect(await got(await w.tapCard(card))).toEqual([503, { error: 'not-ready' }]);
    expect(await status(w.call('owner', 'POST', `${w.api}/live/cards/%`, {}))).toBe(400);
    expect(budget.asked).toEqual([]);
  });

  it('checks the card, the session, the check and the signature in that order', async () => {
    const w = await liveWorld();
    const card = await w.offer('v2-tap');
    const ended = await w.onSession(2);
    w.end(ended.id);
    const expired = await w.onSession(3, { until: '2026-12-03T10:04:00Z' });
    expect(await status(w.tapCard({ ...card, id: idOf(77) }, { session: ended }))).toBe(404);
    expect(await got(await w.tapCard(card, { session: ended, body: { signature: FORGED } }))).toEqual([409, { error: 'ended' }]);
    expect(await got(await w.tapCard(card, { session: expired }))).toEqual([409, { error: 'expired' }]);
    const off = await liveWorld({ mode: 'off' });
    expect(await got(await off.tapCard(await off.offer('v2-tap'), { body: { signature: FORGED } }))).toEqual([409, { error: 'check-off' }]);
    expect(budget.asked).toEqual([]);
    expect(await got(await w.tapCard(card, { at: w.at(-6 * MINUTE), body: { signature: FORGED } }))).toEqual([422, { error: 'signature' }]);
    budget.spent = true;
    expect(await got(await w.tapCard(card))).toEqual([503, { error: 'busy' }]);
    budget.spent = false;
    w.failWrites();
    expect(await got(await w.tapCard(card))).toEqual([422, { error: 'guard' }]);
    expect((await w.live.card(P, card.id))!.state).toBe('offered');
  });
});

describe('across the routes', () => {
  it('says not-ready without the tables, while /api/state, a chat of today and a tap still work', async () => {
    const w = await liveWorld({ tables: false });
    for (const res of [await w.say('hello'), await w.again([idOf(2)]), await w.call('owner', 'GET', w.chatPath('v2-tap'))]) {
      expect(await got(res)).toEqual([503, { error: 'not-ready' }]);
    }
    expect(await status(w.call('owner', 'GET', '/api/state'))).toBe(200);
    expect(await status(w.call('owner', 'POST', '/api/chat/v2-tap', { text: 'a note' }))).toBe(201);

    const fields = exampleDisplayV2.items.find((i) => i.id === 'v2-tap')!.fields;
    expect(kindOf(fields)).toBe('tap');
    put(w.raw, 'issued', { answer: idOf(40), project: P, item: 'v2-tap', day: DAY, builtFrom: BUILT, issuedAt: w.now(), usedAt: null });
    const row = (await w.chains.onSession(idOf(1))).row;
    const a = await w.chains.answer(idOf(40), row, w.session.key, {
      item: 'v2-tap', kind: 'tap', choice: 'proposed', text: 'No, email only.', rev: await rev(P, 'v2-tap', fields, webcryptoSha256), builtFrom: BUILT, day: DAY,
    });
    const answer = { id: a.id, item: a.item, kind: a.kind, choice: a.choice, text: a.text, rev: a.rev, session: w.session.id, signature: a.signature };
    expect(await status(w.call('owner', 'POST', '/api/answers', { answer }))).toBe(201);
  });

  it('every live route is 404 with LIVE off, CHAT off or no live store', async () => {
    const w = await liveWorld();
    const routes = await fourRoutes(w);
    for (const [name, env] of [
      ['LIVE missing', { LIVE: undefined }],
      ['LIVE off', { LIVE: 'off' }],
      ['CHAT off', { CHAT: 'off' }],
    ] as const) {
      for (const r of routes) expect([name, r.name, await status(w.call('owner', r.method, r.path, r.body, { env }))]).toEqual([name, r.name, 404]);
    }
    const bare = await liveWorld({ store: false });
    for (const r of await fourRoutes(bare)) expect([r.name, await status(bare.call('owner', r.method, r.path, r.body))]).toEqual([r.name, 404]);
    expect(budget.asked).toEqual([]);
  });

  it('with answering off every live route is 404 behind the lock seam, and the lock itself answers 401', async () => {
    const open = await liveWorld({ unlocked: true });
    for (const r of await fourRoutes(open)) {
      expect([r.name, await status(open.call('owner', r.method, r.path, r.body, { env: { ANSWERS: 'off' } }))]).toEqual([r.name, 404]);
    }
    const w = await liveWorld();
    for (const r of await fourRoutes(w)) {
      expect([r.name, await status(w.call('owner', r.method, r.path, r.body, { env: { ANSWERS: 'off' } }))]).toEqual([r.name, 401]);
    }
  });

  it('every live route is 401 without the lock', async () => {
    const w = await liveWorld();
    for (const r of await fourRoutes(w)) expect([r.name, await status(w.call('owner', r.method, r.path, r.body, { unsigned: true }))]).toEqual([r.name, 401]);
  });

  it('a reader who is not the owner gets 403 on all four', async () => {
    const w = await liveWorld();
    const routes = await fourRoutes(w);
    const before = w.rows();
    for (const r of routes) expect([r.name, await status(w.call('sam', r.method, r.path, r.body))]).toEqual([r.name, 403]);
    expect(w.rows()).toEqual(before);
  });

  it('a repeat 30 minutes later, under a new session, after the item left the display, is 200 and stores one row', async () => {
    const w = await liveWorld();
    const at = w.now();
    expect(await status(w.say('hello', { id: idOf(7), at }))).toBe(201);
    w.advance(30 * MINUTE);
    w.end(w.session.id);
    w.use(await w.onSession(2));
    await w.show(WITHOUT_TAP);
    expect(await got(await w.say('hello', { id: idOf(7), at }))).toEqual([200, { id: idOf(7) }]);
    expect(w.rows().messages).toHaveLength(1);
  });

  for (const list of [false, true]) {
    it(`finds a chat whose id holds #, in ${list ? 'the list' : 'the single'} form of the address; a broken percent sign is 400`, async () => {
      const w = await liveWorld({ list, display: WITH_HASH });
      expect(w.chatPath('part#2')).toBe(`${list ? `/api/p/${P}` : '/api'}/live/chats/part%232`);
      expect(await status(w.say('hello', { chat: 'part#2' }))).toBe(201);
      const read = (await (await w.call('owner', 'GET', w.chatPath('part#2'))).json()) as { messages: { chat: string }[] };
      expect(read.messages.map((m) => m.chat)).toEqual(['part#2']);
      const asked = w.rows().messages[0]!.id as string;
      await w.live.stop(P, [{ id: asked, again: null }], 'stop', w.now());
      expect(await status(w.again([asked], { chat: 'part#2' }))).toBe(201);
      expect(await status(w.tapCard(await w.offer('part#2')))).toBe(204);
      expect(await status(w.call('owner', 'GET', `${w.api}/live/chats/part%2`))).toBe(400);
      expect(await status(w.call('owner', 'POST', `${w.api}/live/chats/%zz/again`, {}))).toBe(400);
    });
  }

  it('a signature for another chat, project, kind, model or time is 422', async () => {
    const w = await liveWorld();
    const at = w.now();
    const asAgain = againMessage(w.session.id, { id: idOf(7), project: P, chat: 'v2-tap', messages: [idOf(8)], at });
    const cases: [string, SendOptions][] = [
      ['chat', { signed: { chat: 'v2-confirm' } }],
      ['project', { signed: { project: 'other-project' } }],
      ['kind', { signedText: asAgain }],
      ['model', { signed: { model: 'm-1' } }],
      ['effort', { signed: { effort: 'high' } }],
      ['text', { signed: { text: 'other' } }],
      ['id', { signed: { id: idOf(77) } }],
      ['time', { signed: { at: w.at(-MINUTE) } }],
      ['session', { signedText: sayMessage(idOf(77), { id: idOf(7), project: P, chat: 'v2-tap', text: 'hello', model: null, effort: null, at }) }],
    ];
    for (const [name, o] of cases) expect([name, await got(await w.say('hello', { id: idOf(7), at, ...o }))]).toEqual([name, [422, { error: 'signature' }]]);
    expect(w.rows().messages).toEqual([]);
  });

  it('a decided and a reworked item take a message; an item that left the display takes none but can be read', async () => {
    const w = await liveWorld({ display: REWORKED });
    for (const chat of ['d-1', 'head#t2', 'v2-tap']) expect([chat, await status(w.say('hello', { chat }))]).toEqual([chat, 201]);
    expect(await status(w.say('hello', { chat: 'old#t1' }))).toBe(404);
    await w.show(WITHOUT_TAP);
    expect(await status(w.say('more', { chat: 'v2-tap' }))).toBe(404);
    const read = (await (await w.call('owner', 'GET', w.chatPath('v2-tap'))).json()) as { messages: { text: string }[] };
    expect(read.messages.map((m) => m.text)).toEqual(['hello']);
  });

  it('the live slot, its two lists and every route in them are frozen', () => {
    expect(Object.isFrozen(slot)).toBe(true);
    for (const [name, list] of [['reader', slot.reader], ['mac', slot.mac]] as const) {
      expect([name, list.length > 0, Object.isFrozen(list)]).toEqual([name, true, true]);
      for (const r of list) expect([r.method, r.path.source, Object.isFrozen(r)]).toEqual([r.method, r.path.source, true]);
    }
  });

  it('each stored message, ask-again and card verifies under its session\'s key, rebuilt from the row alone', async () => {
    const w = await liveWorld();
    const asked = [await w.seed('v2-tap'), await w.seed('v2-tap')];
    await w.live.stop(P, asked.map((id) => ({ id, again: null })), 'stop', w.now());
    const card = await w.offer('v2-tap', { replaces: { item: 'v2-tap' } });
    // Not the site's clock, and the ids not in sorted order: what is stored is what was signed.
    const at = w.at(-2 * MINUTE);
    const named = [...asked].sort().reverse();
    expect(await status(w.say('hello', { id: idOf(7), at, model: 'm-1', effort: 'high' }))).toBe(201);
    expect(await status(w.again(named, { id: idOf(8), at }))).toBe(201);
    expect(await status(w.tapCard(card, { at }))).toBe(204);

    const publicKey = (w.raw.prepare('SELECT public_key FROM sessions WHERE id = ?').get(w.session.id) as { public_key: string }).public_key;
    type Row = Record<string, string | null>;
    const row = (table: 'messages' | 'cards', id: string): Row => w.rows()[table].find((r) => r.id === id) as Row;
    const head = (r: Row) => ({ id: r.id!, project: r.project!, chat: r.chat!, at: r.at! });
    const checks = (r: Row, text: string): Promise<boolean> => verifyRawSignature(publicKey, r.signature!, text, webcryptoVerifyRaw);

    const m = row('messages', idOf(7));
    expect(await checks(m, sayMessage(m.session!, { ...head(m), text: m.text!, model: m.model!, effort: m.effort! }))).toBe(true);
    const a = row('messages', idOf(8));
    expect(await checks(a, againMessage(a.session!, { ...head(a), messages: JSON.parse(a.names!) }))).toBe(true);
    const c = row('cards', card.id);
    const covered = { ...head(c), words: c.words!, settles: JSON.parse(c.settles!), reason: c.why!, replaces: JSON.parse(c.replaces!) };
    expect(await checks(c, cardMessage(c.session!, covered))).toBe(true);
  });

  it('a repeat that is none is 409 used and changes nothing', async () => {
    const w = await liveWorld();
    const asked = [await w.seed('v2-tap'), await w.seed('v2-tap')];
    await w.live.stop(P, asked.map((id) => ({ id, again: null })), 'stop', w.now());
    expect(await status(w.say('hello', { id: idOf(7) }))).toBe(201);
    expect(await status(w.again([asked[0]!], { id: idOf(8) }))).toBe(201);
    const before = w.rows();
    const cases: [string, () => Promise<Response>][] = [
      ['a message with another effort', () => w.say('hello', { id: idOf(7), effort: 'low' })],
      ['a message under the id of an ask-again', () => w.say('hello', { id: idOf(8) })],
      ['an ask-again with other messages', () => w.again([asked[1]!], { id: idOf(8) })],
      ['an ask-again in another chat', () => w.again([asked[0]!], { id: idOf(8), chat: 'v2-confirm' })],
      ['an ask-again under the id of a message', () => w.again([asked[1]!], { id: idOf(7) })],
    ];
    for (const [name, send] of cases) expect([name, await got(await send())]).toEqual([name, [409, { error: 'used' }]]);
    expect(w.rows()).toEqual(before);
  });

  it('two sends of one message that cross: the one that wrote last is 200, with one row', async () => {
    const w = await liveWorld();
    const r = await w.sayRequest('hello', { id: idOf(7) });
    const send = (): Promise<Response> => w.call('owner', 'POST', r.path, r.body);
    const batch = w.db.batch.bind(w.db);
    let other: Response | null = null;
    let crossed = false;
    // The other send goes through between this one's look, which finds no row, and its write.
    vi.spyOn(w.db, 'batch').mockImplementation(async (s) => {
      if (!crossed && s.some((x) => /INSERT INTO live_message/.test((x as { sql: string }).sql))) {
        crossed = true;
        other = await send();
      }
      return batch(s);
    });
    expect(await got(await send())).toEqual([200, { id: idOf(7) }]);
    expect(await got(other!)).toEqual([201, { id: idOf(7) }]);
    expect(w.rows().messages).toHaveLength(1);
  });

  it('a card\'s time of the right form that is no real date is 400', async () => {
    const w = await liveWorld();
    const card = await w.offer('v2-tap');
    expect(await status(w.tapCard(card, { at: '2026-02-30T10:05:00.000Z' }))).toBe(400);
    expect((await w.live.card(P, card.id))!.state).toBe('offered');
  });

  it('a message moves the page\'s counter and not the Mac\'s', async () => {
    const w = await liveWorld();
    const card = await w.offer('v2-tap');
    const asked = await w.seed('v2-tap');
    await w.live.stop(P, [{ id: asked, again: null }], 'stop', w.now());
    const seqs = async (): Promise<[number, number]> => {
      const page = await readSeq(w.db, P, 'page');
      const mac = await readSeq(w.db, P, 'mac');
      if (!page.ok || !mac.ok) throw new Error('no counter');
      return [page.seq, mac.seq];
    };
    const [page, mac] = await seqs();
    const r = await w.sayRequest('hello');
    expect(await status(w.call('owner', 'POST', r.path, r.body))).toBe(201);
    expect(await seqs()).toEqual([page + 1, mac]);
    expect(await status(w.call('owner', 'POST', r.path, r.body))).toBe(200);
    expect(await seqs()).toEqual([page + 1, mac]);
    expect(await status(w.again([asked]))).toBe(201);
    expect(await seqs()).toEqual([page + 2, mac]);
    expect(await status(w.tapCard(card))).toBe(204);
    expect(await seqs()).toEqual([page + 3, mac]);
    await w.call('owner', 'GET', w.chatPath('v2-tap'));
    expect(await seqs()).toEqual([page + 3, mac]);
  });
});
