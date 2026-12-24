// The desk, the site client, the line and the token, with the site's real handler over its in-memory store and the real
// rules of the room, all in memory. The keychain tool is a made-up script.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HOST, P } from '../../site/test/answer-chains.ts';
import { makeRoom } from '../../site/test/fake-room.ts';
import type { FakeLine } from '../../site/test/fake-room.ts';
import { NOW, liveWorld } from '../../site/test/live-world.ts';
import type { PhoneNote } from '../../site/src/room-rules.ts';
import { desk } from './desk.ts';
import type { Desk } from './desk.ts';
import { FakeCopy, ZONE } from './desk-world.ts';
import { liveLine } from './line.ts';
import type { Line, SocketMaker } from './line.ts';
import { FIRST, SECOND, flush, keychainTool, manualClock, noValueIn } from './net-world.ts';
import { openRecord } from './record.ts';
import { siteClient } from './site.ts';
import type { SiteClient } from './site.ts';
import { siteGate } from './site-world.ts';
import { token } from './token.ts';
import type { Token, TokenPair } from './token.ts';

const CHAT = 'v2-tap';
const S = 1000;
const MINUTE = 60 * S;
const BASE = `https://${HOST}/mac`;

async function world() {
  const clock = manualClock(Date.parse(NOW));
  const room = makeRoom(() => Date.parse(w.now()));
  const w = await liveWorld({ rooms: () => room.port });
  const h = {
    w,
    /** `off`: the live chat is switched off at the site. */
    site: 'on' as 'on' | 'off',
    /** The room cannot be reached. */
    room: 'here' as 'here' | 'gone',
    /** The token the site takes. */
    takes: FIRST as TokenPair,
    copies: [] as FakeCopy[],
    log: [] as string[],
    refused: 0,
    /** Messages the room sent, and those of them that reached the desk. */
    sent: 0,
    reached: 0,
  };
  // The gate in front of the site: the two headers become the caller the handler knows.
  const gate = siteGate({
    w,
    room,
    base: BASE,
    admitted: (headers) => headers.get('CF-Access-Client-Id') === h.takes.id && headers.get('CF-Access-Client-Secret') === h.takes.secret,
    refused: () => void h.refused++,
    env: (): Record<string, string> => (h.site === 'off' ? { LIVE: 'off' } : {}),
    reachable: () => h.room === 'here',
  });

  const keychain = keychainTool();
  keychain.keep(FIRST);
  const log = (line: string): void => void h.log.push(line);
  // A reading is a real process: it is waited for, and has no limit on the clock moved by hand, which would pass it by.
  const real = token({ project: 'demo', tool: keychain.tool, home: '/made/up/home', now: clock.now, after: () => () => {}, log });
  let reading: Promise<unknown> = Promise.resolve();
  const tok: Token = { ...real, get: () => (reading = real.get()) as Promise<TokenPair | null> };
  await tok.get();
  const site: SiteClient = siteClient({ base: BASE, token: tok, fetch: gate.fetch, after: clock.after, log });
  const socket: SocketMaker = (url, headers, on) =>
    gate.socket(url, headers, { ...on, message: (data) => {
      if (data !== 'pong') h.sent++;
      on.message(data);
    } });
  const line: Line = liveLine({ base: BASE, token: tok, socket, now: clock.now, random: () => 0, after: clock.after, log });

  const folder = mkdtempSync(join(tmpdir(), 'live-end-'));
  const record = openRecord(join(folder, 'live-record'), Date.parse(w.now()));
  let ids = 0;
  let held = 0;
  const its: Desk = desk({
    project: P,
    timeZone: ZONE,
    now: () => Date.parse(w.now()),
    ticks: clock.now,
    sleep: (ms) => new Promise<void>((r) => void clock.after(ms, r)),
    newId: () => `D${String(++ids).padStart(25, '0')}`,
    record,
    site,
    line,
    copies: {
      ready: () => 'yes',
      start(chat, choice, on) {
        const copy = new FakeCopy(chat, choice, on, new globalThis.Set<string>());
        h.copies.push(copy);
        return copy;
      },
    },
    records: async () => ({ where: { project: P, hostname: HOST, keys: JSON.parse(w.chains.answerKeyText()) as unknown[], timeZone: ZONE }, another: () => false }),
    told: () => ({ item: null, waiting: [], cards: [], keepOut: [] }),
    lead: () => ({ model: null }),
    own: tok.own,
    choices: { models: [], efforts: [] },
    slots: { could: () => held < 3, take: () => (held < 3 ? (held++, true) : false), free: () => void held-- },
    log,
    failed: (error) => {
      throw error;
    },
  });

  async function settle(): Promise<void> {
    let quiet = 0;
    const until = performance.now() + 20_000;
    while (quiet < 4) {
      if (performance.now() > until) throw new Error('does not come to rest');
      await flush();
      await reading;
      await flush();
      const news = gate.pump();
      quiet = gate.underWay() === 0 && news === 0 ? quiet + 1 : 0;
    }
  }
  /** Time passes for the Mac and the site alike; the desk is looked at after each step. */
  async function pass(ms: number, step = 10 * S): Promise<void> {
    for (let left = ms; left > 0; left -= step) {
      w.advance(Math.min(step, left));
      await clock.pass(Math.min(step, left));
      its.look();
      await settle();
    }
  }

  const phone: FakeLine<PhoneNote> = await room.fake.phone({ until: Number.MAX_SAFE_INTEGER });
  line.start({ opened: () => its.opened(), heard: (m) => (h.reached++, its.heard(m)) });
  await settle();

  return Object.assign(h, {
    settle,
    pass,
    keychain,
    tok,
    heard: (t: string): any[] => phone.got().filter((m) => m.t === t),
    async say(text: string): Promise<string> {
      const res = await w.say(text, { chat: CHAT });
      expect(res.status).toBe(201);
      await settle();
      return ((await res.json()) as { id: string }).id;
    },
    async answer(...parts: string[]): Promise<void> {
      const copy = h.copies.at(-1)!;
      for (const text of parts) {
        copy.words(text);
        await pass(S, S);
      }
      copy.finish();
      await settle();
    },
    message: (id: string) => w.rows().messages.find((m) => m.id === id)!,
    replies: () => w.rows().messages.filter((m) => m.kind === 'reply').map((m) => m.text),
    async finish(): Promise<void> {
      const closing = [its.close(), line.close()];
      await settle();
      await clock.pass(10 * S);
      await Promise.all(closing);
      site.close();
      tok.close();
      record.close();
      rmSync(folder, { recursive: true, force: true });
      noValueIn([...h.log, ...keychain.calls(), ...phone.sent, JSON.stringify(w.rows())]);
      keychain.end();
      expect([clock.timers(), gate.open()]).toEqual([0, 0]);
    },
  });
}

test('a signed message in: its words reach the phone as they are written, and the reply is stored', async () => {
  const h = await world();
  const id = await h.say('Is the kettle on?');
  expect(h.copies).toHaveLength(1);
  await h.answer('It is on. ', 'Tea in a minute.');
  expect([h.message(id).state, h.replies()]).toEqual(['answered', ['It is on. Tea in a minute.']]);
  expect(h.heard('start')).toHaveLength(1);
  expect(h.heard('words').map((m) => m.text).join('')).toBe('It is on. Tea in a minute.');
  expect(h.heard('stored').some((m) => m.reply === h.heard('start')[0].reply)).toBe(true);
  expect(h.sent).toBeGreaterThan(0);
  expect(h.reached).toBe(h.sent);
  await h.finish();
});

test('the site switched off and on: a reply written meanwhile is stored once it is on again', async () => {
  const h = await world();
  const id = await h.say('Is the kettle on?');
  h.site = 'off';
  await h.answer('It is on.');
  await h.pass(2 * MINUTE);
  expect(h.replies()).toEqual([]);
  h.site = 'on';
  await h.pass(MINUTE);
  expect([h.message(id).state, h.replies()]).toEqual(['answered', ['It is on.']]);
  await h.finish();
});

test('the room gone: messages are still answered, a minute late at most, and the line is back with the room', async () => {
  const h = await world();
  h.room = 'gone';
  await h.pass(3 * MINUTE);
  const id = await h.say('Is the kettle on?');
  await h.pass(MINUTE);
  await h.answer('It is on.');
  expect([h.message(id).state, h.replies()]).toEqual(['answered', ['It is on.']]);
  h.room = 'here';
  await h.pass(MINUTE);
  const states = h.heard('state').length;
  const next = await h.say('And the milk?');
  await h.answer('In the door.');
  expect(h.message(next).state).toBe('answered');
  expect(h.heard('state').length).toBeGreaterThanOrEqual(states);
  const last = h.heard('start').at(-1).reply;
  expect(h.heard('words').filter((m) => m.reply === last).map((m) => m.text).join('')).toBe('In the door.');
  await h.finish();
});

test('a token the site no longer takes: said once, and the new one is read after 5 minutes', async () => {
  const h = await world();
  h.takes = SECOND;
  h.keychain.keep(SECOND);
  const id = await h.say('Is the kettle on?');
  await h.pass(4 * MINUTE);
  expect([h.copies.length, h.message(id).state]).toEqual([0, 'waiting']);
  expect(h.refused).toBeGreaterThan(0);
  await h.pass(3 * MINUTE);
  expect(h.copies).toHaveLength(1);
  await h.answer('It is on.');
  expect(h.message(id).state).toBe('answered');
  expect(h.tok.own()).toHaveLength(4);
  // The values read since the desk began are looked for too.
  const next = await h.say('And the toaster?');
  await h.answer(`It is off, and so is ${SECOND.secret}.`);
  expect(h.message(next).state).toBe('answered');
  expect(h.heard('words').map((m) => m.text).join('')).toContain('and so is [key left out]');
  await h.finish();
});
