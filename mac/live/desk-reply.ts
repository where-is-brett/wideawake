// One reply of the desk's: the copy is told, its words go to the phones as they come, and its end is made into what is
// stored. It changes no chat's state itself: it asks the desk for that through `ReplyNeeds`.

import { LIVE_REPLY_MAX, textFault } from '../../format/live-message.js';
import type { Say, Told } from './checked.ts';
import type { Copy, CopyNews, DeskParts, LinePort, Msg, Ready, Reply, Run, Seat, State, StateIn } from './desk-ports.ts';
import { offerOf, shown } from './offer.ts';
import type { Offer } from './offer.ts';
import { offerHash, replyHash } from './record.ts';
import type { Entry } from './record.ts';
import { screener } from './screened.ts';
import { firstMessage, nextMessage } from './told.ts';
import type { CardLine } from './told.ts';

/** The line that stands for a reply that is only a card. */
export const CARD_ONLY_LINE = 'There is a card for you below.';
/** The last line of a reply that was too long. */
export const CUT_LINE = 'The reply was too long and was cut here.';
/** The whole of a reply to a message that would need a fresh copy when the day has had its cold starts. */
const REST_LINE = 'Chats rest until tomorrow: today\'s limit for new chats is reached. Nothing was asked of the lead.';
/** Cold starts of a project in a day: a first message to a fresh copy with nothing of it in the model's cache. */
const COLD_STARTS = 20;

const SEND_MS = 200;
const PART = 4000;
/** Where a reply is cut, how far back a white space is looked for, and what the copy may write in all. */
const CUT_AT = 15_900;
const CUT_BACK = 400;
const RAW_MAX = 24_000;

export interface ReplyNeeds {
  parts: DeskParts;
  stateOf(chat: string): State;
  to(chat: string, next: State): void;
  /** Ends a quiet copy of the chat. */
  drop(chat: string): void;
  /** Stopped, or out of time. */
  mark(chat: string, msgs: Msg[], reason: 'stop' | 'time', seat: Seat | null, running: { reply: string; why: 'stop' | 'time' | 'error' } | null): void;
  post(chat: string): void;
  /** False where the record takes no more, and the desk has stopped. */
  write(...entries: Entry[]): boolean;
  /** Neither closed nor stopped. */
  open(): boolean;
  today(): string;
  /** The principal's checked messages of the chat, oldest first. */
  said(chat: string): string[];
  /** The copy in this seat wrote. */
  wrote(seat: Seat): void;
  /** Whether a copy can be started; with `look` the lead's folder is asked too. It never throws. */
  ready(look?: boolean): Ready;
  /** A message stands in line for want of a copy that can be started. */
  unready(): void;
  /** No copy was started for this seat after all: where it was the one try after a pause, nothing has been tried. */
  untried(seat: Seat): void;
  /** A copy ended for want of a sign-in or of allowance. */
  refused(why: 'signed-out' | 'used-up', until: string | null): void;
  tell(): void;
  /** Something was thrown in a step that nobody outside the desk waits for. */
  failed(error: unknown): void;
}

/** A copy that cannot be ended holds nothing up. */
function end(copy: Copy, p: DeskParts): void | Promise<void> {
  try {
    return copy.end();
  } catch {
    p.log('a copy could not be ended');
  }
}

/**
 * Ends the seat's copy. What it returns settles when its process is gone; nothing where none is still there. A seat has
 * no copy started while the one before it is still there.
 */
export function endCopy(seat: Seat, p: DeskParts): void | Promise<void> {
  const { copy } = seat;
  // First, so that nothing the copy says as it ends counts.
  seat.copy = seat.life = null;
  const left = copy === null ? undefined : end(copy, p);
  if (left) {
    // One that cannot say is taken to be gone.
    const done = (): void => void (seat.gone = null);
    seat.gone = left.then(done, done);
  }
  return seat.gone ?? undefined;
}

/** A place in the text, moved back where it would halve a pair. */
const whole = (text: string, at: number): number => (/[\ud800-\udbff]/.test(text.charAt(at - 1)) && at < text.length ? at - 1 : at);

/**
 * Where a text is cut, at `limit` or before it, the piece beginning at `from`: at the last white space shortly before;
 * where there is none, at the limit, moved back over digits and dashes, since part of a date reads as a phone number to
 * the room and the site. `from` where that leaves nothing.
 */
function cutBack(text: string, from: number, limit: number): number {
  let at = limit;
  while (at > from && at > limit - CUT_BACK && !/\s/.test(text.charAt(at))) at--;
  if (at > from && /\s/.test(text.charAt(at))) return at;
  for (at = limit; at > from && /[\d-]/.test(text.charAt(at - 1));) at--;
  return whole(text, at);
}

/** The same for a text that must move on: where that leaves nothing, at the limit. */
function cutAt(text: string, from: number, limit: number): number {
  const at = cutBack(text, from, limit);
  return at > from ? at : whole(text, limit);
}

/** The words from `from` to `end`, in parts a frame holds. */
export function sendWords(line: LinePort, chat: string, reply: string, text: string, from: number, end: number): void {
  for (let at = from; at < end;) {
    const next = end - at > PART ? cutAt(text, at, at + PART) : end;
    line.send({ t: 'words', chat, reply, at, text: text.slice(at, next) });
    at = next;
  }
}

/** A reply too long, cut; never short of what the phones have. */
function cutShort(text: string, sent: number): string {
  if (text.length <= CUT_AT) return text;
  return text.slice(0, Math.max(text.slice(0, cutAt(text, 0, CUT_AT)).trimEnd().length, sent));
}

export function replies(d: ReplyNeeds) {
  const p = d.parts;
  // It can only be lowered: a number that is none leaves the most in the code.
  const most = Number.isSafeInteger(p.coldStarts) && p.coldStarts! >= 0 ? Math.min(p.coldStarts!, COLD_STARTS) : COLD_STARTS;
  /** Cards offered this run that `told` does not know yet. */
  const offered = new Map<string, CardLine[]>();
  /** The last start threw, which is said once. */
  let unstarted = false;

  /** Words leave at most every 200 ms. The last stretch before the cut waits for the reply's end. */
  function flush(chat: string, run: Run): void {
    const last = CUT_AT - CUT_BACK;
    // Where nothing can be sent without cutting a date, the rest comes with the end of the reply.
    const end = run.out.length > last ? cutBack(run.out, run.sent, last) : run.out.length;
    if (end <= run.sent || p.ticks() - run.sentAt < SEND_MS) return;
    sendWords(p.line, chat, run.id, run.out, run.sent, end);
    run.sent = end;
    run.sentAt = p.ticks();
  }

  /** The cards as the Mac has them, and those offered here that it does not know yet. */
  function cardsOf(chat: string, told: CardLine[]): CardLine[] {
    const own = (offered.get(chat) ?? []).filter((c) => !told.some((t) => t.id === c.id));
    offered.set(chat, own);
    return [...told, ...own];
  }

  const listed = (name: string | null, names: string[]): string | null => (name !== null && names.includes(name) ? name : null);
  /** What a copy that answers these is to be started with. */
  function wanted(say: Say[]): { choice: Seat['choice']; leadModel: string | null } {
    const newest = say.at(-1)!;
    return { choice: { model: listed(newest.model, p.choices.models), effort: listed(newest.effort, p.choices.efforts) }, leadModel: p.lead()?.model ?? null };
  }

  /** Whether the seat's copy, if it has one, is not the one to answer these. */
  function outdated(seat: Seat, say: Say[]): boolean {
    const { choice, leadModel } = wanted(say);
    return seat.stale || choice.model !== seat.choice.model || choice.effort !== seat.choice.effort || leadModel !== seat.leadModel;
  }

  const needsCopy = (seat: Seat | null, say: Say[]): boolean => !seat?.copy || outdated(seat, say);

  /** Whether these would need a fresh copy on a day that has had its cold starts. */
  const rests = (seat: Seat | null, say: Say[]): boolean => needsCopy(seat, say) && p.record.coldOn(d.today()) >= most;

  /** Whether these need a fresh copy and none can be started: they wait, and nothing is taken for them. */
  const held = (seat: Seat | null, say: Say[], look = false): boolean => {
    if (!needsCopy(seat, say) || d.ready(look) === 'yes') return false;
    d.unready();
    return true;
  };

  /** Back into the line, after `read`: the slot stays only with a copy that is still there. */
  const inLine = (chat: string, seat: Seat | null, say: Say[]): void => d.to(chat, { t: 'line', seat: seat?.copy ? seat : null, msgs: say.map(({ id, again }) => ({ id, again })) });

  /** The fixed reply, stored like any other. A copy that runs goes on. */
  function answerRest(chat: string, seat: Seat | null, say: Say[]): void {
    const reply: Reply = { id: p.newId(), chat, text: REST_LINE, answers: say.map((m) => m.id), card: null };
    if (!d.write({ t: 'reply', id: reply.id, hash: replyHash({ id: reply.id, chat, answers: reply.answers, text: reply.text }), day: d.today() })) return;
    p.line.send({ t: 'start', chat, reply: reply.id });
    sendWords(p.line, chat, reply.id, reply.text, 0, reply.text.length);
    // A copy of a lead no longer set is not kept.
    const kept = seat?.copy && !seat.stale ? seat : null;
    if (kept !== null) kept.quietAt = p.ticks();
    const msgs = say.map(({ id, again }) => ({ id, again }));
    d.to(chat, { t: 'sending', seat: kept, box: { reply, msgs, from: p.ticks(), tries: 0, due: 0, busy: false, asked: false, stored: false } });
    d.post(chat);
  }

  /** Without a seat where the message was to get the fixed reply. */
  function begin(chat: string, seat: Seat | null, say: Say[], told: ReturnType<DeskParts['told']>, soFar: Told[], others: Told[]): void {
    if (rests(seat, say)) {
      answerRest(chat, seat, say);
      return;
    }
    // A new day began while it was read: it waits in line for its copy.
    if (seat === null) {
      inLine(chat, seat, say);
      return;
    }
    // The program may have changed while the message was read.
    if (held(seat, say)) {
      inLine(chat, seat, say);
      return;
    }
    const { choice, leadModel } = wanted(say);
    if (outdated(seat, say)) endCopy(seat, p);
    const fresh = seat.copy === null;
    // On the disk before the copy is told anything.
    if (fresh) {
      const day = d.today();
      if (!d.write({ t: 'cold', day })) return;
      seat.cold = day;
    }
    const now = p.ticks();
    const run: Run = { id: p.newId(), msgs: say.map(({ id, again }) => ({ id, again })), said: false, raw: '', fed: 0, screen: screener(p.own()), out: '', sent: 0, sentAt: -Infinity, wordAt: now, began: now };
    d.to(chat, { t: 'answering', seat, run });
    const tellIt = (): void => speak(chat, seat, run, { say, told, soFar, others, choice, leadModel });
    if (fresh && seat.gone !== null) {
      // The copy before it is still there: no second one beside it.
      void seat.gone
        .then(() => {
          const s = d.stateOf(chat);
          if (!d.open() || s.t !== 'answering' || s.run !== run) return;
          // With the lead unset meanwhile the message waits.
          if (p.lead() === null) d.to(chat, { t: 'failed', seat: null });
          else tellIt();
          d.tell();
        })
        .catch(d.failed);
    } else tellIt();
  }

  /**
   * Nothing was asked of the model for the start that this seat's `cold` line stands for: the line is taken back. False
   * where the record takes no more, and the desk has stopped.
   */
  function giveBack(seat: Seat): boolean {
    const day = seat.cold;
    seat.cold = null;
    return day === null || d.write({ t: 'warm', day });
  }

  /** The copy is started, if there is none, and told. */
  function speak(chat: string, seat: Seat, run: Run, of: { say: Say[]; told: ReturnType<DeskParts['told']>; soFar: Told[]; others: Told[]; choice: Seat['choice']; leadModel: string | null }): void {
    const { say, told, soFar, others, choice, leadModel } = of;
    const cards = cardsOf(chat, told.cards);
    let text: string;
    if (seat.copy === null) {
      // Again: the copy before this one may have been long in going. The start that was written down is not made.
      if (held(seat, say)) {
        if (!giveBack(seat)) return;
        d.untried(seat);
        inLine(chat, seat, say);
        return;
      }
      Object.assign(seat, { choice, leadModel, stale: false, mark: p.newId(), told: new Map() });
      text = firstMessage({ mark: seat.mark, keepOut: told.keepOut, item: told.item, waiting: told.waiting, cards, soFar, others, say });
      const life = (seat.life = {});
      /** A death during the start is heard once the desk has the copy, so that its end can be waited for. */
      let early = null as Parameters<CopyNews>[0] | null;
      try {
        const copy = p.copies.start(chat, choice, (news) => {
          if (seat.copy === null && news.t === 'ended') early = news;
          else heardCopy(chat, seat, life, news);
        });
        seat.copy = copy;
        unstarted = false;
      } catch {
        if (!unstarted) p.log('a copy could not be started');
        unstarted = true;
        if (!giveBack(seat)) return;
        // The copies may now say no themselves: the message waits until they do not.
        if (held(seat, say)) {
          d.untried(seat);
          inLine(chat, seat, say);
        } else died(chat, seat, 'crash', null);
        return;
      }
      if (early !== null) {
        heardCopy(chat, seat, life, early);
        return;
      }
    } else {
      text = nextMessage({ mark: seat.mark, cards: cards.filter((c) => seat.told.get(c.id) !== JSON.stringify(c)), say });
    }
    for (const c of cards) seat.told.set(c.id, JSON.stringify(c));
    run.said = true;
    // A reply's time counts from here: the copy before may have been long in going.
    run.wordAt = run.began = p.ticks();
    p.line.send({ t: 'start', chat, reply: run.id });
    try {
      seat.copy.say(text);
    } catch {
      p.log('a copy could not be told');
      died(chat, seat, 'crash', null);
    }
  }

  function heardCopy(chat: string, seat: Seat, life: object, news: Parameters<CopyNews>[0]): void {
    if (!d.open() || seat.life !== life) return;
    const s = d.stateOf(chat);
    if (s.seat !== seat) return;
    if (news.t === 'ended') died(chat, seat, news.why, news.until);
    else if (news.t === 'used') count(seat, news);
    else if (s.t !== 'answering') return;
    else if (news.t === 'words') words(chat, s, news.text);
    else finish(chat, s, false);
    d.tell();
  }

  /** A copy's first count says whether its start was a cold one: more than half read from the cache is not. */
  function count(seat: Seat, { written, read, fresh }: { written: number; read: number; fresh: number }): void {
    const day = seat.cold;
    seat.cold = null;
    if (day !== null && read > written + fresh) d.write({ t: 'warm', day });
  }

  /** A copy that dies marks nothing: its message waits, and the next fetch may begin it again. */
  function died(chat: string, seat: Seat, why: 'crash' | 'signed-out' | 'used-up', until: string | null): void {
    const s = d.stateOf(chat);
    // Signed out or used up before any count: the model gave nothing, so the try was no cold start.
    if (why !== 'crash' && !giveBack(seat)) return;
    if (s.t === 'answering') {
      if (s.run.said) {
        if (!d.write({ t: 'cut', day: d.today() })) return;
        p.line.send({ t: 'stopped', chat, reply: s.run.id, why: 'error' });
      }
      if (why !== 'crash') d.refused(why, until);
      d.to(chat, { t: 'failed', seat: null });
    } else if (s.t === 'reading') {
      // The slot stays for the copy that is about to be started.
      endCopy(seat, p);
    } else {
      d.drop(chat);
    }
  }

  function words(chat: string, s: StateIn<'answering'>, text: string): void {
    const { run } = s;
    run.raw += text;
    run.wordAt = p.ticks();
    d.wrote(s.seat);
    const visible = shown(run.raw.slice(0, RAW_MAX), false);
    run.out += run.screen.add(visible.slice(run.fed));
    run.fed = visible.length;
    if (run.raw.length > RAW_MAX || visible.length > CUT_AT || run.out.length > CUT_AT) finish(chat, s, true);
    else flush(chat, run);
  }

  /** The end of a reply: what is stored, on the disk as a hash before it goes anywhere. */
  function finish(chat: string, { run, seat }: StateIn<'answering'>, tooLong: boolean): void {
    const visible = shown(run.raw.slice(0, RAW_MAX), true);
    const full = run.out + run.screen.add(visible.slice(run.fed)) + run.screen.end();
    const cut = tooLong || full.length > CUT_AT;
    seat.quietAt = p.ticks();
    // A copy that is cut off, or of a lead no longer set, is not kept.
    const keep = cut || seat.stale ? null : seat;

    let card: Reply['card'] = null;
    let offer: Offer | null = null;
    if (!cut) {
      // The cards that wait as they are now, not as when the reply began.
      let told: ReturnType<DeskParts['told']> | null = null;
      try {
        told = p.told(chat);
      } catch {
        p.log('what waits cannot be read for a card');
      }
      const read = offerOf(run.raw, { waiting: told?.waiting.map((w) => w.id) ?? [], said: d.said(chat), cards: cardsOf(chat, told?.cards ?? []), own: p.own() });
      if (read.why !== null) p.log(`a card was left out: ${read.why}`);
      offer = read.card;
      if (offer !== null) card = { id: p.newId(), ...offer };
    }

    let text = full;
    if (cut) {
      const short = cutShort(full, run.sent);
      text = `${short}${short === '' ? '' : '\n'}${CUT_LINE}`;
    } else if (textFault(full, LIVE_REPLY_MAX) !== null) {
      if (card === null) {
        d.mark(chat, run.msgs, 'time', keep, { reply: run.id, why: 'time' });
        return;
      }
      text = run.out.slice(0, run.sent) + CARD_ONLY_LINE;
    }

    const reply: Reply = { id: run.id, chat, text, answers: run.msgs.map((m) => m.id), card };
    const entries: Entry[] = [{ t: 'reply', id: reply.id, hash: replyHash({ id: reply.id, chat, answers: reply.answers, text }), day: d.today() }];
    if (card !== null) entries.push({ t: 'offer', card: card.id, hash: offerHash({ id: card.id, chat, card: offer! }) });
    if (!d.write(...entries)) return;
    if (card !== null) {
      const is = 'item' in offer! ? { item: offer.item } : { words: offer!.words };
      offered.set(chat, [...(offered.get(chat) ?? []), { id: card.id, is, state: 'offered', item: null, line: null }]);
    }
    sendWords(p.line, chat, reply.id, text, run.sent, text.length);
    d.to(chat, { t: 'sending', seat: keep, box: { reply, msgs: run.msgs, from: p.ticks(), tries: 0, due: 0, busy: false, asked: false, stored: false } });
    d.post(chat);
  }

  return { begin, flush, rests, held };
}
