// The rules of one project's desk. Its site, line, clock, copies and record come in as ports: nothing here starts a
// process, opens a line or reads a clock of its own.
//
// Every chat is in one state, changed by `to` alone, which also ends a copy and frees a slot that the new state does
// not carry. Anything can happen while the desk waits, so after every wait the state is read anew.

import { NAMES_MAX } from '../../format/live-message.js';
import { dayIn } from '../ledger/collect.ts';
import { checkedOf } from './checked.ts';
import type { CheckedChat, Fetched, Told } from './checked.ts';
import type { Box, Desk, DeskParts, MacSays, Mark, ModelState, Msg, Ready, Seat, Sent, SitePort, State } from './desk-ports.ts';
import { endCopy, replies, sendWords } from './desk-reply.ts';
import type { Entry } from './record.ts';

export type * from './desk-ports.ts';
export { CARD_ONLY_LINE, CUT_LINE } from './desk-reply.ts';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Without a word of the copy's, and in all. */
const SILENT_MS = 3 * MINUTE;
const LONGEST_MS = 10 * MINUTE;
const QUIET_MS = 5 * MINUTE;
const PAUSE_MS = 10 * MINUTE;
const RETRY_MS = [SECOND, 2 * SECOND, 4 * SECOND, 30 * SECOND];
const DAILY = 200;
const IN_HAND = 10;
/** Fetches in a row out of one signal: a site that says `more` for ever is then left until the next. */
const FETCHES = 20;
/** How long `close` waits for the processes that were ended: enough for one to be killed. */
export const CLOSE_WAIT_MS = 5 * SECOND;

const IDLE: State = { t: 'idle', seat: null };
const rest = (seat: Seat | null): State => (seat?.copy ? { t: 'quiet', seat } : IDLE);
/** The seat of a copy that has nothing to write. */
const quietSeat = (s: State): Seat | null => (s.t !== 'reading' && s.t !== 'answering' && s.seat?.copy ? s.seat : null);
const key = (m: Msg): string => `${m.id} ${m.again}`;
const isIds = (v: unknown): boolean => Array.isArray(v) && v.every((id) => typeof id === 'string');

export function desk(p: DeskParts): Desk {
  const chats = new Map<string, State>();
  /** Of each chat, as the last fetch that had it showed: the principal's checked messages, oldest first. */
  const said = new Map<string, string[]>();
  /** What the last fetch showed as waiting. */
  let waits = new Map<string, Msg[]>();
  const pending = new Set<Promise<void>>();
  /** For each seat given up whose process is not yet gone. */
  const leaving = new Set<Promise<void>>();
  const since = Math.min(p.record.begun, p.now());
  const today = (): string => dayIn(new Date(p.now()), p.timeZone);
  let day = today();
  let dead = false;
  let closed = false;
  let fetching = false;
  /** The `records` that has not settled, since `from`, and what stops the wait for it. */
  let overdue: null | { from: number; give(): void } = null;
  let more = false;
  let fetchedAt = p.ticks();
  /** Since when each fetch has failed; null after a good one. */
  let failing: number | null = null;
  let stateSent = '';
  /** Why and since when nothing can be read: no key, or the clock. And whether a message waits for it. */
  let unable: null | { why: string; since: number } = null;
  let unableWaits = false;
  /** The last fetch failed, or nothing could be read: a free slot is then no reason to ask again. */
  let blind = false;
  /** Signed out, or the allowance used up. It lasts `wait` of `ticks`, or to `until`. `probe` is the one try under way. */
  let pause: null | { why: 'signed-out' | 'used-up'; until: string | null; from: number; wait: number; probe: Seat | null; asked: boolean } = null;
  /** A message stands in line because no copy could be started; the next look that finds one can asks the site. */
  let unready = false;

  if (p.record.begun > p.now()) p.log('the record says it was begun later than now');

  const stateOf = (chat: string): State => chats.get(chat) ?? IDLE;
  const count = (...kinds: State['t'][]): number => [...chats.values()].filter((s) => kinds.includes(s.t)).length;
  const inHand = (): Set<string> =>
    new Set([...chats.values()].flatMap((s) => (s.t === 'reading' ? s.msgs : s.t === 'answering' ? s.run.msgs : s.t === 'sending' ? s.box.msgs : s.t === 'marking' ? s.mark.msgs : [])).map(key));
  const open = (): boolean => !closed && !dead;

  /** That whether a copy can be started could not be asked, which is said once. */
  let unasked = false;
  const ready = (look = false): Ready => {
    try {
      return p.copies.ready(look);
    } catch {
      if (!unasked) p.log('whether a copy can be started could not be asked');
      unasked = true;
      return 'no';
    }
  };

  /** What is thrown in a step the desk itself waits for reaches nobody else: the chat could stand still for good. */
  function failed(error: unknown): void {
    p.log('a step of the desk failed');
    p.failed(error);
  }

  const { begin, flush, rests, held } = replies({
    parts: p, stateOf, to, drop, mark, post, write, open, today, tell, ready, failed,
    unready: () => void (unready = true),
    untried(seat) {
      if (pause !== null && pause.probe === seat) pause.probe = null;
    },
    said: (chat) => said.get(chat) ?? [],
    wrote(seat) {
      // A copy that was running before the pause says nothing about it.
      if (pause === null || pause.probe !== seat) return;
      pause = null;
      fetch();
    },
    refused(why, until) {
      // Not a number where `until` is no time.
      const at = until === null ? Number.NaN : Date.parse(until);
      const left = at - p.now();
      // Written anew: the room takes one form of a time and no other.
      pause = { why, until: left > 0 ? new Date(at).toISOString() : null, from: p.ticks(), wait: left > 0 ? left : PAUSE_MS, probe: null, asked: false };
    },
  });

  function track(work: Promise<void>): void {
    const done: Promise<void> = work.catch(failed).finally(() => pending.delete(done));
    pending.add(done);
  }

  // --- the one place where a chat's state changes

  function to(chat: string, next: State): void {
    const was = stateOf(chat);
    if (next.t === 'idle') chats.delete(chat);
    else chats.set(chat, next);
    // The one try after a pause ended without a word: another pause begins.
    if (pause !== null && pause.probe === was.seat && next.t !== 'answering' && next.t !== 'reading') {
      if (was.t === 'answering') pause = { ...pause, until: null, from: p.ticks(), wait: PAUSE_MS, asked: false };
      pause.probe = null;
    }
    if (was.seat === null || was.seat === next.seat) return;
    const gone = endCopy(was.seat, p);
    p.slots.free(gone);
    if (gone) {
      leaving.add(gone);
      void gone.then(() => leaving.delete(gone));
    }
    if (!blind && count('line') > 0) fetch();
  }

  /** Ends a quiet copy and frees its slot; what else the chat is doing goes on. */
  function drop(chat: string): void {
    const s = stateOf(chat);
    if (s.t === 'quiet') to(chat, IDLE);
    else if (s.t === 'line' || s.t === 'sending' || s.t === 'marking') to(chat, { ...s, seat: null });
  }

  /** A record that takes no more: nothing further could be kept, so nothing further is done. */
  function die(): void {
    if (dead) return;
    dead = true;
    p.log('the record takes no more: the desk has stopped');
    for (const [chat, s] of [...chats]) {
      if (s.t === 'answering' && s.run.said) ended(chat, s.run.id);
      // One on its way may be stored: its answer decides.
      else if (s.t === 'sending' && !s.box.busy && !s.box.stored) ended(chat, s.box.reply.id);
      to(chat, IDLE);
    }
  }

  function ended(chat: string, reply: string): void {
    p.line.send({ t: 'stopped', chat, reply, why: 'error' });
  }

  function write(...entries: Entry[]): boolean {
    try {
      p.record.add(...entries);
      return true;
    } catch {
      die();
      return false;
    }
  }

  // --- what the phones are told

  function model(): ModelState {
    if (dead) return { ok: false, why: 'other', until: null };
    if (pause !== null) return { ok: false, why: pause.why, until: pause.until };
    const long = (unable !== null && unableWaits && p.ticks() - unable.since >= SILENT_MS) || (failing !== null && p.ticks() - failing >= SILENT_MS);
    // Asked at every telling, so a program that is new is checked from the first look on.
    const no = ready() === 'no';
    return no || long || p.record.repliesOn(today()) >= DAILY ? { ok: false, why: 'other', until: null } : { ok: true };
  }

  /** `state`, where it is another than the last sent. */
  function tell(always = false): void {
    if (closed) return;
    const line = [...chats].flatMap(([chat, s]) => (s.t === 'line' ? [chat] : []));
    // The order a chat got into the line is not the order of its oldest message: the last fetch has that.
    const order = [...waits.keys()];
    line.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const m: MacSays = { t: 'state', lead: p.lead() !== null, model: model(), line };
    const text = JSON.stringify(m);
    if (!always && text === stateSent) return;
    stateSent = text;
    p.line.send(m);
  }

  /** A running reply from its start, for a new line or a phone that asks. */
  function resend(chat: string): void {
    const s = stateOf(chat);
    if (s.t !== 'sending' && !(s.t === 'answering' && s.run.said)) return;
    // The site may have told the phones `stored` before this reaches them: they are to be told again.
    if (s.t === 'sending') s.box.asked = true;
    const [reply, text, length] = s.t === 'sending' ? [s.box.reply.id, s.box.reply.text, s.box.reply.text.length] : [s.run.id, s.run.out, s.run.sent];
    p.line.send({ t: 'start', chat, reply });
    sendWords(p.line, chat, reply, text, 0, length);
  }

  // --- fetching

  function signal(): void {
    for (const [chat, s] of [...chats]) if (s.t === 'failed') to(chat, IDLE);
    fetch();
  }

  /** One fetch at a time; what asks for one during it gets one more. */
  function fetch(): void {
    if (!open()) return;
    if (fetching) {
      more = true;
      return;
    }
    fetching = true;
    track((async () => {
      try {
        let fetches = 0;
        do {
          more = false;
          await fetchOnce();
          tell();
        } while (more && ++fetches < FETCHES && open());
      } finally {
        fetching = false;
      }
    })());
  }

  async function fetchOnce(): Promise<void> {
    fetchedAt = p.ticks();
    let f: Fetched;
    try {
      f = await p.site.waiting();
    } catch {
      if (failing === null) p.log('the site could not be asked what waits');
      failing ??= p.ticks();
      blind = true;
      return;
    }
    if (!open()) return;
    if (failing !== null) p.log('the site could be asked what waits again');
    failing = null;
    let checked: Awaited<ReturnType<typeof checkedOf>> | null = null;
    try {
      const records = await recordsInTime();
      if (!open()) return;
      if (records !== null) checked = await checkedOf(f, { project: p.project, records, record: p.record, since, now: p.now() });
    } catch {
      checked = null;
    }
    if (!open()) return;
    // With the clock behind, what is signed well would be refused: nothing is read and nothing refused.
    const why = checked === null ? 'no key, or `main` cannot be read' : checked.ahead ? 'the clock of this computer is behind' : null;
    blind = why !== null;
    if (checked === null || why !== null) {
      if (unable?.why !== why) p.log(`${why}: nothing is read`);
      unable = { why: why!, since: unable?.since ?? p.ticks() };
      unableWaits = f.chats.some((c) => c.waiting.length > 0);
      return;
    }
    unable = null;

    for (const c of checked.chats) said.set(c.chat, [...c.soFar.filter((t) => t.from === 'principal'), ...c.answer].map((t) => t.text));
    const answer = checked.chats.filter((c) => c.answer.length > 0).sort((a, b) => a.answer[0]!.at.localeCompare(b.answer[0]!.at));
    waits = new Map(answer.map((c) => [c.chat, c.answer]));
    let acted = await refuse(checked.chats);
    if (!open()) return;
    for (const [chat, s] of [...chats]) if (s.t === 'line' && !waits.has(chat)) to(chat, rest(s.seat));
    // A chat with a seat goes first, so that no other chat ends its copy while its message waits.
    const seated = (c: CheckedChat): number => (stateOf(c.chat).seat === null ? 1 : 0);
    for (const c of [...answer].sort((a, b) => seated(a) - seated(b))) {
      acted = (await consider(c, checked.others)) || acted;
      if (!open()) return;
    }
    if (f.more && acted) more = true;
  }

  /** `records`, or null where the desk stopped waiting for it: what it says after that is not used. */
  async function recordsInTime(): ReturnType<DeskParts['records']> {
    try {
      return await new Promise((resolve, reject) => {
        overdue = { from: p.ticks(), give: () => resolve(null) };
        p.records().then(resolve, reject);
      });
    } finally {
      overdue = null;
    }
  }

  /** What did not pass is marked at the site and not recorded. One the site does not take comes again with a fetch. */
  async function refuse(found: CheckedChat[]): Promise<boolean> {
    const busy = inHand();
    let acted = false;
    for (const reason of ['check', 'old'] as const) {
      // Of a message the record has as ended, `check` means only that the site did not get its mark.
      const msgs = found.flatMap((c) => c.stop).filter((m) => !busy.has(key(m)) && (m.reason === 'check' && !p.record.isNew(m.id, m.again) ? 'old' : m.reason) === reason);
      // As many at once as the site takes. A part it does not take keeps none of the others back.
      for (let at = 0; at < msgs.length && open(); at += NAMES_MAX) {
        const part = msgs.slice(at, at + NAMES_MAX);
        let res: Sent;
        try {
          res = await p.site.stopped(part.map(({ id, again }) => ({ id, again })), reason);
        } catch {
          res = 'later';
        }
        p.log(`${part.length} refused, ${reason}: ${res}`);
        acted ||= res === 'taken';
      }
    }
    return acted;
  }

  /** Whether the one try after a pause may begin. */
  function mayTry(): boolean {
    if (pause === null) return true;
    // Whichever comes first: the time of day can be set back.
    const waited = p.ticks() - pause.from >= pause.wait || (pause.until !== null && p.now() >= Date.parse(pause.until));
    return waited && pause.probe === null && count('reading', 'answering') === 0;
  }

  /** Takes one chat's waiting messages on, if it may. True where `read` changed something at the site. */
  async function consider(c: CheckedChat, others: Told[]): Promise<boolean> {
    const { chat } = c;
    const s = stateOf(chat);
    if (s.t !== 'idle' && s.t !== 'quiet' && s.t !== 'line') return false;
    const busy = inHand();
    const say = c.answer.filter((m) => p.record.isNew(m.id, m.again) && !busy.has(key(m)));
    const msgs = say.map(({ id, again }) => ({ id, again }));
    const leave = (): boolean => {
      to(chat, rest(stateOf(chat).seat));
      return false;
    };
    const wait = (): boolean => {
      to(chat, { t: 'line', seat: stateOf(chat).seat, msgs });
      return false;
    };
    const spent = p.record.repliesOn(today());
    if (say.length === 0 || p.lead() === null || spent >= DAILY || !mayTry()) return leave();
    if (spent + count('reading', 'answering') >= DAILY || count('reading', 'answering', 'sending') >= IN_HAND) return wait();
    // Asked before `read`, so that no try of a message is used up where this fails.
    let told: ReturnType<DeskParts['told']>;
    try {
      told = p.told(chat);
    } catch {
      p.log('what a copy is told cannot be made');
      to(chat, { t: 'failed', seat: null });
      return false;
    }
    let { seat } = s;
    // Before a slot is taken and `read` counts a try. The fixed reply needs no copy.
    if (!rests(seat, say) && held(seat, say, true)) return wait();
    // A message that gets the fixed reply needs no slot.
    if (seat === null && !rests(seat, say)) {
      // `take` may have this desk give way, in another chat.
      if (!p.slots.take()) return wait();
      seat = { copy: null, life: null, gone: null, cold: null, choice: { model: null, effort: null }, leadModel: null, stale: false, quietAt: 0, mark: '', told: new Map() };
    }
    to(chat, { t: 'reading', seat, msgs });
    const mine = stateOf(chat);
    if (pause !== null && seat !== null) pause.probe = seat;

    let got: Awaited<ReturnType<SitePort['read']>>;
    try {
      got = await p.site.read(msgs.map((m) => m.id));
      if (!isIds(got?.read) || !isIds(got.stopped)) throw new Error('not two lists of ids');
    } catch {
      p.log('the site could not be asked to mark as read');
      if (stateOf(chat) === mine) to(chat, { t: 'failed', seat: null });
      return false;
    }
    const changed = got.read.length > 0 || got.stopped.length > 0;
    // Stopped or closed meanwhile.
    if (stateOf(chat) !== mine) return changed;
    const answer = say.filter((m) => got.read.includes(m.id));
    // With the lead unset meanwhile the message waits, as after a copy's death.
    if (p.lead() === null) to(chat, { t: 'failed', seat: null });
    else if (answer.length === 0) to(chat, rest(seat));
    else begin(chat, seat, answer, told, c.soFar, others);
    return changed;
  }

  /** The line for a reply that a copy was told to write, where the chat is about to give it up. */
  const cutOf = (s: State): Entry[] => (s.t === 'answering' && s.run.said ? [{ t: 'cut', day: today() }] : []);

  /** Stopped, or out of time: the record first, then the phones, then the site. */
  function mark(chat: string, msgs: Msg[], reason: 'stop' | 'time', seat: Seat | null, running: { reply: string; why: 'stop' | 'time' | 'error' } | null): void {
    if (!write(...msgs.map(({ id, again }): Entry => ({ t: 'done', id, again, how: 'stopped' })), ...cutOf(stateOf(chat)))) return;
    if (running !== null) p.line.send({ t: 'stopped', chat, ...running });
    to(chat, { t: 'marking', seat, mark: { msgs, reason, tries: 0, due: 0, busy: false } });
    post(chat);
  }

  // --- what the site has yet to take

  function post(chat: string): void {
    const s = stateOf(chat);
    if (!open() || (s.t !== 'sending' && s.t !== 'marking')) return;
    const item = s.t === 'sending' ? s.box : s.mark;
    if (item.busy) return;
    item.busy = true;
    track((async () => {
      let res: Sent;
      try {
        res = s.t === 'sending' ? await p.site.reply(s.box.reply) : await p.site.stopped(s.mark.msgs, s.mark.reason);
      } catch {
        res = 'later';
      }
      answered(chat, item, res);
      tell();
    })());
  }

  function answered(chat: string, item: Box | Mark, res: Sent): void {
    // What the site took stays marked as on its way: should the record fail below, the phones have it as stored.
    if (res !== 'taken') item.busy = false;
    if (dead) {
      if ('reply' in item && res !== 'taken' && !item.stored) ended(chat, item.reply.id);
      return;
    }
    const s = stateOf(chat);
    if ((s.t !== 'sending' && s.t !== 'marking') || (s.t === 'sending' ? s.box : s.mark) !== item) return;
    const what = s.t === 'sending' ? 'a reply' : 'a mark';
    if (res === 'later') {
      if (item.tries === 0) p.log(`the site did not take ${what}: it is sent again`);
      item.due = p.ticks() + RETRY_MS[Math.min(item.tries++, RETRY_MS.length - 1)]!;
      return;
    }
    if (res === 'refused') p.log(`the site refused ${what}`);
    // Said once: not for the second post.
    else if (item.tries > 0 && !(s.t === 'sending' && s.box.stored)) p.log(`the site took ${what} after ${item.tries + 1} tries`);
    if (s.t === 'sending' && res === 'taken') {
      // Also while closing: the site has it.
      if (!s.box.stored && !write(...item.msgs.map(({ id, again }): Entry => ({ t: 'done', id, again, how: 'answered' })))) return;
      s.box.stored = true;
      // Once the desk is closed, `post` does nothing.
      if (s.box.asked) {
        Object.assign(s.box, { asked: false, busy: false, tries: 0, due: 0 });
        post(chat);
        return;
      }
    } else if (s.t === 'sending' && !s.box.stored) {
      if (!closed) mark(chat, item.msgs, 'time', s.seat, { reply: s.box.reply.id, why: 'error' });
      return;
    }
    to(chat, rest(s.seat));
    const busy = inHand();
    if ([...waits.values()].flat().some((m) => !busy.has(key(m)) && p.record.isNew(m.id, m.again))) fetch();
  }

  // --- what comes in

  return {
    heard(m) {
      if (!open()) return;
      if (m.t === 'waiting') signal();
      const s = m.t === 'waiting' ? IDLE : stateOf(m.chat);
      if (m.t === 'typing') {
        const seat = quietSeat(s);
        if (seat !== null) seat.quietAt = p.ticks();
      } else if (m.t === 'again') {
        const reply = s.t === 'sending' ? s.box.reply.id : s.t === 'answering' ? s.run.id : null;
        if (reply === m.reply) resend(m.chat);
      } else if (m.t === 'stop') {
        // A finished reply that waits for the site is past stopping.
        if (s.t === 'answering') mark(m.chat, s.run.msgs, 'stop', null, s.run.said ? { reply: s.run.id, why: 'stop' } : null);
        else if (s.t === 'reading') mark(m.chat, s.msgs, 'stop', null, null);
        else if (s.t === 'line') mark(m.chat, s.msgs, 'stop', s.seat, null);
      }
      tell();
    },

    opened() {
      if (closed) return;
      // Before `state`: the room ends what a new line's first `state` finds not taken up.
      for (const chat of chats.keys()) resend(chat);
      tell(true);
      signal();
    },

    look() {
      if (closed) return;
      const now = p.ticks();
      if (overdue !== null && now - overdue.from >= MINUTE) overdue.give();
      for (const chat of [...chats.keys()]) {
        if (dead) break;
        let s = stateOf(chat);
        if (s.t === 'answering') {
          const { run } = s;
          if (now - run.wordAt >= SILENT_MS || now - run.began >= LONGEST_MS) mark(chat, run.msgs, 'time', null, run.said ? { reply: run.id, why: 'time' } : null);
          else flush(chat, run);
          continue;
        }
        const seat = quietSeat(s);
        if (seat !== null && now - seat.quietAt >= QUIET_MS) drop(chat);
        s = stateOf(chat);
        if ((s.t === 'sending' && now >= s.box.due) || (s.t === 'marking' && now >= s.mark.due)) post(chat);
      }
      // A slot another project frees is not told: it is asked after, and only where a chat waits for one. The asking
      // also keeps this desk's place in line.
      const needsSlot = [...chats.values()].some((s) => s.t === 'line' && s.seat === null);
      // A slot is of no use while no copy can be started.
      const startable = ready() === 'yes';
      if (unready && startable) {
        unready = false;
        fetch();
      } else if (needsSlot && startable && !blind && p.record.repliesOn(today()) + count('reading', 'answering') < DAILY && count('reading', 'answering', 'sending') < IN_HAND && p.slots.could()) fetch();
      if (day !== today()) {
        day = today();
        signal();
      }
      if (pause !== null && !pause.asked && mayTry()) {
        pause.asked = true;
        signal();
      }
      if (now - fetchedAt >= MINUTE) signal();
      tell();
    },

    leadChanged() {
      if (!open()) return;
      for (const [chat, s] of [...chats]) {
        if ((s.t === 'reading' || s.t === 'answering') && s.seat !== null) s.seat.stale = true;
        else drop(chat);
      }
      fetch();
      tell();
    },

    quietFor() {
      // A project at its most could start no other in its place: it offers none.
      if (rests(null, [])) return null;
      const quiet = [...chats.values()].flatMap((s) => quietSeat(s) ?? []);
      return quiet.length === 0 ? null : p.ticks() - Math.min(...quiet.map((seat) => seat.quietAt));
    },

    giveWay() {
      let longest: [string, number] | null = null;
      for (const [chat, s] of chats) {
        const seat = quietSeat(s);
        if (seat !== null && (longest === null || seat.quietAt < longest[1])) longest = [chat, seat.quietAt];
      }
      if (longest !== null) drop(longest[0]);
    },

    busy: () => !closed && [...chats.values()].some((s) => s.t === 'reading' || s.t === 'answering' || (s.t === 'sending' && p.ticks() - s.box.from < MINUTE)),

    async close() {
      closed = true;
      overdue?.give();
      for (const [chat, s] of [...chats]) {
        // What is on its way to the site stays, so that its answer can still be recorded.
        if ((s.t === 'sending' && s.box.busy) || (s.t === 'marking' && s.mark.busy)) drop(chat);
        else to(chat, IDLE);
        const cut = cutOf(s);
        if (cut.length > 0) write(...cut);
      }
      // A process that is still there gets its kill before the program ends.
      const gone = leaving.size === 0 ? null : Promise.race([Promise.all(leaving), p.sleep(CLOSE_WAIT_MS)]);
      while (pending.size > 0) await Promise.all(pending);
      await gone;
    },
  };
}
