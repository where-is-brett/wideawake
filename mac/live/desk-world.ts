// Test helper only. A desk on its own record, between the site's real routes over its real store, the real rules of the
// room with one phone on it, and made-up copies, slots, clock and `main`. Messages are signed by a made-up session.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { HOST, P } from '../../site/test/answer-chains.ts';
import { makeRoom } from '../../site/test/fake-room.ts';
import type { FakeLine } from '../../site/test/fake-room.ts';
import { NOW, liveWorld } from '../../site/test/live-world.ts';
import type { SendOptions, SayOptions } from '../../site/test/live-world.ts';
import type { MacNote, PhoneNote } from '../../site/src/room-rules.ts';
import type { CertificateRecords } from '../certificates.ts';
import { fetchedOf } from './checked.ts';
import type { Fetched } from './checked.ts';
import { desk } from './desk.ts';
import type { Choice, Copy, CopyNews, Desk, DeskParts, MacSays, Ready, Reply, RoomSays, Sent, Slots } from './desk.ts';
import { offerHash, openRecord } from './record.ts';
import type { Entry, OwnRecord } from './record.ts';
import type { CardLine, Waits } from './told.ts';
import type { Item } from '../../format/display.ts';

export const CHAT = 'v2-tap';
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
/** The project's zone here: the Worker's clock starts at 23:05 of 3 December there, 55 minutes before its midnight. */
export const ZONE = 'Pacific/Auckland';
export const TODAY = '2026-12-03';
export const START = Date.parse(NOW);
/** What every made-up error says, so that a look through the log finds it. */
export const ERROR_WORDS = 'MADEUPERROR';
const FAR = Number.MAX_SAFE_INTEGER;

export type SiteName = 'waiting' | 'read' | 'reply' | 'stopped';
type Gate = SiteName | 'records';
export type State = Omit<Extract<MacSays, { t: 'state' }>, 't'>;
export type Told = { item: Item | null; waiting: Waits[]; cards: CardLine[]; keepOut: string[] };

/** A copy the desk started: what it was told, and the news it gives when a test says so. */
export class FakeCopy implements Copy {
  chat: string;
  choice: Choice;
  said: string[] = [];
  ended = false;
  /** The program died and took it along. */
  gone = false;
  on: CopyNews;
  #secrets: Set<string>;
  constructor(chat: string, choice: Choice, on: CopyNews, secrets: Set<string>) {
    this.chat = chat;
    this.choice = choice;
    this.on = on;
    this.#secrets = secrets;
  }
  say(text: string): void {
    this.said.push(text);
  }
  /** Set where the process takes a while to go: `end` then settles with `leave` or `fail`. */
  slow = false;
  left = false;
  #leave: () => void = () => {};
  #fail: () => void = () => {};
  end(): void | Promise<void> {
    this.ended = true;
    if (!this.slow || this.left) return;
    return new Promise<void>((resolve, reject) => {
      this.#leave = resolve;
      this.#fail = () => reject(new Error('made up'));
    });
  }
  /** The process is gone. */
  leave(): void {
    this.left = true;
    this.#leave();
  }
  /** Nothing can say whether it is. */
  fail(): void {
    this.left = true;
    this.#fail();
  }
  words(text: string): void {
    this.#secrets.add(text);
    this.on({ t: 'words', text });
  }
  /** The count of one message of the model. */
  used(read: number, written = 0, fresh = 0): void {
    this.on({ t: 'used', written, read, fresh, out: 10 });
  }
  finish(): void {
    this.on({ t: 'finished' });
  }
  die(why: 'crash' | 'signed-out' | 'used-up' = 'crash', until: string | null = null): void {
    this.on({ t: 'ended', why, until });
  }
}

const never = <T>(): Promise<T> => new Promise<T>(() => {});

interface Held { when: 'before' | 'after'; open: Promise<void>; release: () => void }

export interface Options {
  /** Items `c-1` to `c-n` beside those of the example display. */
  chats?: number;
  /** False leaves the line shut. */
  opened?: false;
  /** When the record says it was begun, in place of now. */
  begun?: number;
  /** The desk's slots in place of the made-up ones: those of `slotsOf`, shared with other worlds. */
  slots?: (its: Pick<Desk, 'quietFor' | 'giveWay'>) => Slots;
}

export async function deskWorld(o: Options = {}) {
  const extra = Array.from({ length: o.chats ?? 0 }, (_, i) => ({ ...exampleDisplayV2.items[3]!, id: `c-${i + 1}`, order: 100 + i }));
  let clock = (): number => START;
  const room = makeRoom(() => clock());
  // The site's news and the desk's words pass one queue, so that neither overtakes the other here.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = (work: () => Promise<unknown>): Promise<void> => (queue = queue.then(work)) as Promise<void>;
  const w = await liveWorld({
    display: { ...exampleDisplayV2, items: [...exampleDisplayV2.items, ...extra] },
    rooms: () => ({ ...room.port, tell: (lines) => enqueue(() => room.port.tell(lines)) }),
  });
  clock = () => Date.parse(w.now());

  const folder = mkdtempSync(join(tmpdir(), 'live-desk-'));
  const file = join(folder, 'live-record');
  let real: OwnRecord = openRecord(file, o.begun ?? Date.parse(w.now()));

  const phone: FakeLine<PhoneNote> = await room.fake.phone({ until: FAR });
  let macLine: FakeLine<MacNote> | null = null;
  let macRead = 0;
  const macLines: FakeLine<MacNote>[] = [];

  let tick = 5 * SECOND;
  let generation = 0;
  let busy = 0;
  let ids = 0;
  // Two made-up values of the Mac's own key, put together from parts: an id and a secret.
  const own = [`${'5a1c9e37'.repeat(4)}.access`, 'b7d40f2e81c6a953'.repeat(4)] as const;

  const h = {
    w,
    own,
    room: room.fake,
    phoneLine: phone,
    /** What the desks sent, took to disk and asked of the site, in order. */
    trail: [] as string[],
    sent: [] as MacSays[],
    log: [] as string[],
    secrets: new Set<string>(own),
    violations: [] as string[],
    copies: [] as FakeCopy[],
    posted: [] as Reply[],
    adds: [] as Entry[][],
    /** The `cold` and `warm` lines, kept apart from `adds` and `trail`, which are of what answers the messages. */
    starts: [] as Entry[],
    /** How many `cut` lines there are, which are kept apart too. */
    cuts: 0,
    /** A `cold` or `warm` line cannot be written; `failAdd` is of the others. */
    failStarts: false,
    /** The line throws as these are sent. */
    sendThrows: null as null | ((m: MacSays) => boolean),
    /** What was thrown in the desk's own steps, as it handed that on. */
    failures: [] as unknown[],
    /** What the desk is sleeping out. */
    sleeps: [] as { until: number; wake(): void }[],
    /** Why there may be another number of `cold` lines than copies started; null holds the rule. */
    allowCold: null as null | string,
    up: true,
    /** How far the Mac's time of day is off; its `ticks` go on as they were. */
    skew: 0,
    dropped: false,
    closedByTest: false,
    key: 'ok' as 'ok' | 'none' | 'throws',
    lead: { model: null } as { model: string | null } | null,
    choices: { models: ['m-1', 'm-2'], efforts: ['low', 'high'] },
    told: {} as Record<string, Told>,
    toldThrows: false,
    startThrows: false,
    /** What the copies say when asked whether one can be started. */
    ready: 'yes' as Ready | 'throws',
    /** The lead's folder allows no copy: found by a look before the start, or only by the start itself. */
    refuses: null as null | 'a look' | 'the start',
    /** When that was last found; the copies then say no for a minute. */
    refusedAt: null as null | number,
    /** The copies started from here on take a while to go. */
    slowEnd: false,
    /** Run as a copy is started, before the desk has it. */
    atStart: null as null | ((c: FakeCopy) => void),
    failAdd: null as null | ((e: Entry[]) => boolean),
    /** Why a message may be left waiting with nothing on a phone to show for it; null holds the rule. */
    allowWaiting: null as null | string,
    slots: {
      held: 0,
      /** Held by other projects' desks. */
      others: 0,
      takes: 0,
      atTake: null as null | (() => void),
      coulds: 0,
      could(): boolean {
        this.coulds++;
        return this.held + this.others < 3;
      },
      take(): boolean {
        this.takes++;
        this.atTake?.();
        if (this.held + this.others >= 3) return false;
        this.held++;
        return true;
      },
      free(gone?: void | Promise<void>): void {
        // A program started anew holds nothing of the one before.
        const mine = generation;
        const done = (): void => {
          if (mine !== generation) return;
          if (this.held <= 0) h.violations.push('a slot freed that was not held');
          this.held--;
        };
        if (gone) gone.then(done, done);
        else done();
      },
    },
    site: {
      down: false,
      /** The site does nothing of these calls, and the desk hears of no answer. */
      fail: new Set<SiteName>(),
      /** The same for the next call alone. */
      failNext: new Set<SiteName>(),
      /** It does them, and the answer is lost. */
      lose: new Set<SiteName>(),
      /** It refuses them. */
      refuse: new Set<SiteName>(),
      calls: [] as SiteName[],
      held: new Map<Gate, Held>(),
      /** The calls of this name wait, before or after the site has done them, until the returned function is called. */
      hold(name: Gate, when: 'before' | 'after' = 'before'): () => void {
        let release!: () => void;
        const open = new Promise<void>((r) => (release = r));
        this.held.set(name, { when, open, release });
        return () => {
          this.held.delete(name);
          release();
        };
      },
      count(name: SiteName): number {
        return this.calls.filter((c) => c === name).length;
      },
    },
    desk: null as unknown as Desk,
  };

  const gate = async (name: Gate, when: 'before' | 'after'): Promise<void> => {
    const held = h.site.held.get(name);
    if (held === undefined || held.when !== when) return;
    busy--;
    await held.open;
    busy++;
  };

  function parts(mine: number): DeskParts {
    const dead = (): boolean => mine !== generation;
    const record: OwnRecord = {
      begun: real.begun,
      isNew: (m, a) => real.isNew(m, a),
      knowsReply: (r) => real.knowsReply(r),
      offered: (c, hash) => real.offered(c, hash),
      repliesOn: (day) => real.repliesOn(day),
      coldOn: (day) => real.coldOn(day),
      add(...entries) {
        if (dead()) return;
        const start = entries.every((e) => e.t === 'cold' || e.t === 'warm');
        if (start ? h.failStarts : h.failAdd?.(entries)) throw new Error(`${ERROR_WORDS}: no room left on the disk`);
        real.add(...entries);
        const counts = (e: Entry): boolean => e.t === 'cold' || e.t === 'warm' || e.t === 'cut';
        h.starts.push(...entries.filter((e) => e.t !== 'cut' && counts(e)));
        h.cuts += entries.filter((e) => e.t === 'cut').length;
        const others = entries.filter((e) => !counts(e));
        if (others.length === 0) return;
        h.adds.push(others);
        h.trail.push(`add:${others.map((e) => (e.t === 'done' ? e.how : e.t)).join('+')}`);
      },
      close: () => real.close(),
    };

    async function call<T>(name: SiteName, run: () => Promise<T>, failed: () => T): Promise<T> {
      if (dead()) return never<T>();
      h.site.calls.push(name);
      h.trail.push(`site:${name}`);
      busy++;
      try {
        await gate(name, 'before');
        if (dead()) return never<T>();
        if (h.site.down || h.site.fail.has(name) || h.site.failNext.delete(name)) return failed();
        const result = await run();
        await gate(name, 'after');
        if (dead()) return never<T>();
        return h.site.lose.has(name) ? failed() : result;
      } finally {
        busy--;
      }
    }
    const thrown = (): never => {
      throw new Error(`${ERROR_WORDS}: the site did not answer`);
    };
    const sent = async (res: Response): Promise<Sent> => {
      if (res.status === 200 || res.status === 201) return 'taken';
      if (res.status !== 409 && res.status !== 422) return 'later';
      // 422 with `guard` is a write that failed at the site: no refusal.
      return res.status === 422 && ((await res.json()) as { error?: string }).error === 'guard' ? 'later' : 'refused';
    };
    const post = async (name: SiteName, path: string, body: unknown): Promise<Sent> => {
      if (h.site.refuse.has(name)) return 'refused';
      return sent(await h.w.mac('POST', path, body));
    };

    return {
      project: P,
      timeZone: ZONE,
      now: () => Date.parse(w.now()) + h.skew,
      ticks: () => tick,
      sleep: (ms) => new Promise<void>((wake) => void h.sleeps.push({ until: tick + ms, wake })),
      newId: () => `D${String(++ids).padStart(25, '0')}`,
      record,
      site: {
        waiting: () =>
          call<Fetched>('waiting', async () => {
            const res = await w.mac('GET', '/live/waiting');
            if (res.status !== 200) return thrown();
            // A list that cannot be read as a list is no list: the call fails.
            return fetchedOf(await res.json()) ?? thrown();
          }, thrown),
        read: (messages) =>
          call('read', async () => {
            const res = await w.mac('POST', '/live/read', { messages });
            if (res.status !== 200) return thrown();
            return (await res.json()) as { read: string[]; stopped: string[] };
          }, thrown),
        reply: (r) => {
          if (!dead()) checkPost(r);
          return call<Sent>('reply', () => post('reply', '/live/replies', r), () => 'later');
        },
        stopped: (messages, reason) => call<Sent>('stopped', () => post('stopped', '/live/stopped', { messages, reason }), () => 'later'),
      },
      line: {
        send(m) {
          if (dead()) return;
          if (h.sendThrows?.(m)) throw new Error(`${ERROR_WORDS}: the line is broken`);
          h.sent.push(structuredClone(m));
          h.trail.push(`line:${m.t}`);
          if (!h.up || macLine === null) return;
          const line = macLine;
          void enqueue(() => room.fake.fromMac(line, m));
        },
      },
      copies: {
        ready: (look) => {
          if (h.ready === 'throws') throw new Error(`${ERROR_WORDS}: the program cannot be looked at`);
          if (h.refusedAt !== null && tick - h.refusedAt < MINUTE) return 'no';
          if (h.refusedAt !== null || look) h.refusedAt = h.refuses === 'a look' ? tick : null;
          return h.refusedAt === null ? h.ready : 'no';
        },
        start(chat, choice, on) {
          if (dead()) return { say() {}, end() {} };
          if (h.startThrows) throw new Error(`${ERROR_WORDS}: the program is not there`);
          if (h.refuses !== null) {
            h.refusedAt = tick;
            throw new Error(`${ERROR_WORDS}: the folder allows no copy`);
          }
          if (h.ready !== 'yes') {
            h.violations.push(`a copy was started while the copies said ${h.ready}`);
            throw new Error('not ready');
          }
          const copy = new FakeCopy(chat, choice, on, h.secrets);
          copy.slow = h.slowEnd;
          h.copies.push(copy);
          h.atStart?.(copy);
          return copy;
        },
      },
      async records(): Promise<CertificateRecords | null> {
        if (dead()) return never();
        busy++;
        try {
          await gate('records', 'before');
          if (h.key === 'none') return null;
          if (h.key === 'throws') throw new Error(`${ERROR_WORDS}: main cannot be read`);
          return { where: { project: P, hostname: HOST, keys: JSON.parse(w.chains.answerKeyText()) as unknown[], timeZone: ZONE }, another: () => false };
        } finally {
          busy--;
        }
      },
      told(chat) {
        if (h.toldThrows) throw new Error(`${ERROR_WORDS}: no display`);
        return structuredClone(h.told[chat] ?? { item: null, waiting: [], cards: [], keepOut: [] });
      },
      lead: () => h.lead,
      choices: h.choices,
      own: () => own,
      slots: o.slots?.({ quietFor: () => h.desk.quietFor(), giveWay: () => h.desk.giveWay() }) ?? h.slots,
      log: (line) => void h.log.push(line),
      failed: (error) => void h.failures.push(error),
    };
  }

  /** A reply goes to the site only after its hash, and its card's, are on the disk. */
  function checkPost(r: Reply): void {
    h.posted.push(structuredClone(r));
    if (!real.knowsReply(r)) h.violations.push('a reply posted whose hash is not recorded');
    if (r.card === null) return;
    const { id, ...card } = r.card;
    try {
      if (!real.offered(id, offerHash({ id, chat: r.chat, card }))) h.violations.push('a card posted whose hash is not recorded');
    } catch {
      h.violations.push('the hash of a posted card cannot be made');
    }
  }

  /** What the room sent down the Mac's line reaches the desk. */
  function deliver(): number {
    if (!h.up || macLine === null) return 0;
    const news = macLine.sent.slice(macRead);
    macRead = macLine.sent.length;
    for (const text of news) h.desk.heard(JSON.parse(text) as RoomSays);
    return news.length;
  }

  /** Until nothing the desk asked for is under way and nothing is on its way to it. A held call is not under way. */
  async function settle(): Promise<void> {
    let quiet = 0;
    // By time and not by rounds: on a loaded Mac many go by while the site is at one call.
    const until = performance.now() + 20_000;
    while (quiet < 4) {
      if (performance.now() > until) throw new Error('the desk does not come to rest');
      await new Promise((r) => setImmediate(r));
      await queue;
      quiet = busy === 0 && deliver() === 0 ? quiet + 1 : 0;
    }
  }

  /** A new line to the room, as at a start, a lost line or the end of the hour. */
  async function open(): Promise<void> {
    h.up = true;
    await enqueue(async () => {
      macLine = await room.fake.mac({ until: FAR, openedAt: Date.parse(w.now()) });
      macLines.push(macLine);
      macRead = 0;
    });
    h.desk.opened();
    await settle();
  }

  function advance(ms: number): void {
    w.advance(ms);
    tick += ms;
    const woken = h.sleeps.filter((s) => s.until <= tick);
    h.sleeps = h.sleeps.filter((s) => s.until > tick);
    for (const s of woken) s.wake();
  }
  /** Time passes, and the desk is looked at once, as after a sleep. */
  async function pass(ms: number): Promise<void> {
    advance(ms);
    h.desk.look();
    await settle();
  }

  const posted = async (res: Response): Promise<string> => {
    if (res.status !== 201) throw new Error(`the site did not take it: ${res.status} ${await res.text()}`);
    return ((await res.json()) as { id: string }).id;
  };
  const from = <T extends { t: string }>(line: FakeLine<any>): T[] => line.got() as T[];
  const rows = () => w.rows();

  const world = Object.assign(h, {
    settle,
    open,
    advance,
    pass,
    ticks: (): number => tick,
    /** Time passes a step at a time, the desk looked at after each. */
    async run(ms: number, step = SECOND): Promise<void> {
      for (let left = ms; left > 0; left -= step) await pass(Math.min(step, left));
    },
    /** The line is dead without a close: nothing comes or goes. */
    drop(): void {
      h.up = false;
      h.dropped = true;
    },
    /** A message signed on the phone, stored at the site and, with the line up, heard of. */
    async say(text: string, chat = CHAT, options: SayOptions = {}): Promise<string> {
      h.secrets.add(text);
      const id = await posted(await w.say(text, { chat, ...options }));
      await settle();
      return id;
    },
    /** The same, and the desk has had no time for it yet. */
    async sayOnly(text: string, chat = CHAT, options: SayOptions = {}): Promise<string> {
      h.secrets.add(text);
      return posted(await w.say(text, { chat, ...options }));
    },
    async askAgain(messages: string[], chat = CHAT, options: SendOptions = {}): Promise<void> {
      await posted(await w.again(messages, { chat, ...options }));
      await settle();
    },
    /** A message the site holds and the principal did not sign. */
    async forged(text: string, chat = CHAT): Promise<string> {
      h.secrets.add(text);
      const id = await w.seed(chat, text);
      h.desk.heard({ t: 'waiting' });
      await settle();
      return id;
    },
    async stop(chat = CHAT): Promise<void> {
      await enqueue(() => room.fake.fromPhone(phone, { t: 'stop', chat }));
      await settle();
    },
    async typing(chat = CHAT): Promise<void> {
      await enqueue(() => room.fake.fromPhone(phone, { t: 'typing', chat }));
      await settle();
    },
    /** A second phone, or the same one opened anew. */
    async anotherPhone(): Promise<FakeLine<PhoneNote>> {
      let line!: FakeLine<PhoneNote>;
      await enqueue(async () => (line = await room.fake.phone({ until: FAR })));
      await settle();
      return line;
    },
    live: (): FakeCopy[] => h.copies.filter((c) => !c.ended && !c.gone),
    /** The newest copy of a chat. */
    copy(chat = CHAT): FakeCopy {
      const found = h.copies.findLast((c) => c.chat === chat);
      if (found === undefined) throw new Error(`no copy of ${chat}`);
      return found;
    },
    /** The newest copy of the chat writes this and is done. */
    async answer(text: string, chat = CHAT): Promise<void> {
      const copy = world.copy(chat);
      copy.words(text);
      copy.finish();
      await settle();
    },
    /** The program is killed, taking its copies along, and started again over the same record. */
    async restart(): Promise<void> {
      generation++;
      for (const c of h.copies) c.gone = true;
      h.slots.held = 0;
      real.close();
      real = openRecord(file, Date.parse(w.now()));
      h.desk = desk(parts(generation));
      await open();
    },

    // --- what is at the site

    message(id: string): Record<string, unknown> {
      return rows().messages.find((m) => m.id === id)!;
    },
    state_of(id: string): [unknown, unknown] {
      const m = world.message(id);
      return [m.state, m.reason];
    },
    replies(chat?: string): { id: string; chat: string; text: string; names: string[] }[] {
      return rows()
        .messages.filter((m) => m.kind === 'reply' && (chat === undefined || m.chat === chat))
        .map((m) => ({ id: m.id as string, chat: m.chat as string, text: m.text as string, names: JSON.parse(m.names as string) as string[] }));
    },
    cards: () => rows().cards,

    // --- what the phone was sent

    heardBy<T extends { t: string }>(t: string, line: FakeLine<any> = phone): T[] {
      return from<T>(line).filter((m) => m.t === t);
    },
    started(chat?: string): { chat: string; reply: string }[] {
      return world.heardBy<{ t: string; chat: string; reply: string }>('start').filter((m) => chat === undefined || m.chat === chat).map(({ chat, reply }) => ({ chat, reply }));
    },
    stoppedSeen(): { chat: string; reply: string; why: string }[] {
      return world.heardBy<{ t: string; chat: string; reply: string; why: string }>('stopped').map(({ chat, reply, why }) => ({ chat, reply, why }));
    },
    /** The text of a reply as the phone shows it. */
    shownAt(reply: string, line: FakeLine<any> = phone): string {
      let text = '';
      for (const m of from<{ t: string; reply?: string; at?: number; text?: string }>(line)) {
        if (m.reply !== reply) continue;
        if (m.t === 'start') text = '';
        if (m.t !== 'words') continue;
        if (m.at !== text.length) h.violations.push('words that do not follow what the phone has');
        text += m.text;
      }
      return text;
    },
    /** The last `state` the phone was sent. */
    state(): State {
      const last = world.heardBy('state').at(-1) as ({ t: string } & State) | undefined;
      if (last === undefined) return { lead: true, model: { ok: true }, line: [] };
      const { t: _, ...state } = last;
      return state;
    },
    states(): State[] {
      return (world.heardBy('state') as ({ t: string } & State)[]).map(({ t: _, ...state }) => state);
    },

    // --- what must hold at the end of every test

    async finish(): Promise<void> {
      await settle();
      const problems = [...h.violations];
      for (const line of macLines) if (line.codes().some((c) => c !== 4000)) problems.push(`the room cut the Mac's line: ${line.codes()}`);
      for (const s of world.stoppedSeen()) if (s.why === 'screen' || s.why === 'long') problems.push(`the live words were stopped: ${s.why}`);
      for (const r of world.replies()) {
        if (!world.started().some((s) => s.reply === r.id)) continue;
        const text = world.shownAt(r.id);
        if (h.dropped ? !r.text.startsWith(text) : r.text !== text) problems.push(`a phone does not show what is stored, chat ${r.chat}`);
      }
      // A chat never hangs: whatever waits has a reason a phone is shown.
      if (!h.closedByTest && h.allowWaiting === null) {
        const state = world.state();
        const over = new Set([...world.heardBy<{ t: string; reply: string }>('stored'), ...world.stoppedSeen()].map((m) => m.reply));
        const running = new Set(world.started().filter((s) => !over.has(s.reply)).map((s) => s.chat));
        for (const m of rows().messages) {
          if (m.kind !== 'say' || m.state !== 'waiting') continue;
          const chat = m.chat as string;
          if (state.model.ok && state.lead && !state.line.includes(chat) && !running.has(chat)) problems.push(`a message waits and nothing shows why, chat ${chat}`);
        }
      }
      for (const line of h.log) {
        if (line.includes(ERROR_WORDS)) problems.push('an error\'s own words are in the log');
        for (const secret of h.secrets) if (secret.trim().length > 3 && line.includes(secret)) problems.push('a text is in the log');
      }
      const cold = h.starts.filter((e) => e.t === 'cold').length;
      if (h.allowCold === null && cold !== h.copies.length) problems.push(`${cold} cold lines for ${h.copies.length} copies started`);
      const closing = h.desk.close();
      await settle();
      // What was slow to go is gone now.
      for (const c of h.copies) c.leave();
      await closing;
      await settle();
      if (h.copies.some((c) => !c.ended && !c.gone)) problems.push('a copy is left after close');
      if (h.slots.held !== 0) problems.push(`slots are left after close: ${h.slots.held}`);
      world.remove();
      expect(problems).toEqual([]);
    },
    remove(): void {
      real.close();
      rmSync(folder, { recursive: true, force: true });
    },
    /** Puts entries on the record by hand. */
    record(...entries: Entry[]): void {
      real.add(...entries);
    },
    offered: (card: string, hash: string): boolean => real.offered(card, hash),
  });

  h.desk = desk(parts(generation));
  if (o.opened !== false) await open();
  return world;
}

export type World = Awaited<ReturnType<typeof deskWorld>>;
