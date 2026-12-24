// @vitest-environment happy-dom
// Random steps, the same ones on every run, against a small model of the site: answers given, answering and the display
// switched off and on, another person, the network, other tabs, the page closed and opened behind its lock. After each
// step and each second: every answer that can be taken back is in reach, an Undo the page took is asked as soon as the
// site can be reached, nothing shows on the lock or to another person, every end is said, and "Undone" and "Sent" only
// when they are true. After an Undo is tapped the page sends that answer no more, whatever a send of it was doing, and it
// counts at the site only where the site said so. On today's page and on the new home. Made-up values only.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, SIG, fakeVisitKey, fullPreparedFor, itemById, signedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { outboxAtSite, outboxAtSiteDone, outboxCancel, outboxCancelDone, outboxClaim, outboxSettle, useIdbFactory } from '../public/app/device-key.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { heldEntriesForTests, holdAnswer, lineFor, resendHeld, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { W13 } from '../public/app/view-held.js';
import { resetYourAnswers } from '../public/app/view-answers.js';
import { answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';

const SEEDS = 60;
const STEPS = 24;
const M = MODES[0]!;
const T0 = new Date('2026-12-02T22:00:00Z').getTime();
const ITEMS = ['v2-tap', 'v2-confirm', 'v2-session', 'v2-check'];
/** Whether the screen is the card of an item that takes no answer on the page: no card of the page says how one ended. */
const noLine = (item: string) => !['v2-tap', 'v2-confirm'].includes(item) && location.hash.endsWith('/' + item);
/** Read by a path in a variable, as the look's own tests read it. */
const HOME_JS = '../public/app/look/home.js';
const HASHES = ['#/', '#/answers', '#/item/v2-tap', '#/run/v2-tap', '#/run/v2-confirm', '#/item/v2-confirm', '#/chat/v2-tap', '#/confirm/v2-confirm/proposed'];
const LOCK = 'Locked';
const NOT_YET = 'Undo has not reached the site yet.';
const LATE = ['Sent: it arrived before you cancelled', 'Sent: the Undo reached the site too late.'];
const textOf = (item: string) => (signedFor(itemById(item), 'proposed', M, 1).answer as any).offers.proposed.text as string;

/**
 * One answer given: `tapped` once the page took its Undo, and when; `asks`, how often this load has asked the site to take
 * it back; `sends`, how often the page has sent it; `elsewhere` once another tab took it back; `ahead` once the site said
 * that the answer was ahead of an Undo.
 */
type Given = { id: string; item: string; at: number; wait: number; tapped: boolean; tappedAt: number; asks: number; sends: number; elsewhere: boolean; saidLate: boolean; ahead?: boolean };

let rng: () => number;
const seeded = (a: number) => () => {
  a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rng() * xs.length)]!;

// What the site is and has.
let siteOn: boolean;
let owner: boolean;
let display: boolean;
let readOk: boolean;
let netUp: boolean;
let slow: number;
/** How long the site takes to say which answers it holds; and whether its reply to the next answer is lost. */
let slowCheck: number;
let loseReply: boolean;
let idb: ReturnType<typeof fakeIdb>;
let stored: Map<string, { at: number; wait: number; item: string }>;
let withdrawn: Set<string>;
// What this run has seen.
let locked: boolean;
let ending: boolean;
let loads: number;
let asked: number;
let given: Given[];
let inFlight: Set<string>;
let taken: Set<string>;
let faults: string[];
let trace: string[];
/** The look of the page under test, or null for today's page. */
let look: { screens: Record<string, unknown> } | null;
/** Since when the page could have reached the site without a break, or null while it cannot. */
let upSince: number | null;
/** What this load has spoken, and when; and the ends it still has to speak, each seen at `at` and not at `since`. */
let heard: { at: number; text: string }[];
let owed: { words: string; item: string; since: number; at: number }[];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const fault = (s: string) => {
  if (faults.length < 4) faults.push(`${s} at ${(Date.now() - T0) / 1000} s, ${location.hash}\n    ${trace.join(' | ')}`);
};
const waitOver = (id: string) => {
  const s = stored.get(id);
  return s !== undefined && Date.now() >= s.at + s.wait;
};
const stateOf = (id: string) => heldEntriesForTests().find((e) => e.id === id)?.state ?? null;
/** Whether an Undo can reach the site now, whatever a read of the state would give. */
const reachable = () => page !== null && !locked && siteOn && owner && netUp && document.visibilityState === 'visible';
/** An Undo the page took is asked by now. */
const isAsked = (where: string) => {
  if (!reachable()) return;
  for (const g of given) if (g.tapped && g.asks === 0 && stateOf(g.id) === 'cancelling') fault(`${where}: the Undo of ${g.item} is not asked, and the site can be reached`);
};

const reply = (status: number, body: unknown) => ({ ok: status < 300, status, type: 'basic', json: async () => body });
const fetcher = (url: string, init?: any): Promise<any> => {
  const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
  const id = body?.answer?.id ?? body?.id ?? null;
  const key = `${loads} ${url} ${id}`;
  if (locked && url !== '/api/answers') fault('a locked call: ' + url);
  if (id !== null) {
    if (inFlight.has(key)) fault('two at once: ' + url);
    inFlight.add(key);
    if (url === '/api/answers' && taken.has(`${loads} ${id}`)) fault('sent again after the site took it');
    const g = given.find((x) => x.id === id)!;
    if (url === '/api/answers') {
      g.sends++;
      if (g.tapped) fault(`${g.item} is sent after its Undo was tapped`);
    }
    if (url === '/api/answers/withdraw') g.asks++;
  }
  const mine = loads;
  const decide = () => {
    if (!netUp) throw new Error('down');
    if (!siteOn || !owner) return reply(404, {});
    if (url === '/api/answers') {
      if (withdrawn.has(id)) return reply(409, { error: 'withdrawn' });
      if (stored.has(id)) return reply(409, { error: 'used' });
      const wait = given.find((g) => g.id === id)!.wait;
      stored.set(id, { at: Date.now(), wait, item: body.answer.item });
      if (loseReply) {
        loseReply = false;
        throw new Error('the reply is lost');
      }
      taken.add(`${mine} ${id}`);
      return reply(201, wait === 60_000 ? { id } : { id, wait: wait / 1000 });
    }
    if (url === '/api/answers/withdraw') {
      if (waitOver(id)) {
        given.find((g) => g.id === id)!.ahead = true;
        return reply(200, { state: 'held' });
      }
      stored.delete(id);
      withdrawn.add(id);
      return reply(200, { state: 'withdrawn' });
    }
    if (url === '/api/answers/held') return reply(200, { held: body.ids.filter((i: string) => stored.has(i)) });
    return reply(200, {});
  };
  return new Promise((resolve, reject) => {
    const answer = () => {
      inFlight.delete(key);
      try {
        resolve(decide());
      } catch (e) {
        reject(e);
      }
    };
    const takes = url === '/api/answers/held' ? slowCheck : slow;
    if (takes > 0) setTimeout(answer, takes);
    else answer();
  });
};
const stateNow = () => {
  const every = [...stored].map(([id, s]) => ({ id, item: s.item, kind: 'tap', choice: 'proposed', text: textOf(s.item), day: '2026-12-03', at: new Date(s.at).toISOString(), sessionFrom: null, receipt: null }));
  return answeringState({
    me: { label: 'Me', owner },
    answering: siteOn ? { ...ANSWERING_ON, mode: M.mode } : null,
    ...(display ? {} : { display: null }),
    receivedAt: new Date(Date.now()).toISOString(),
    ...(siteOn && owner ? { yourAnswers: every.filter((a) => waitOver(a.id)), liveAnswers: every.map((a) => ({ item: a.item, at: a.at })) } : {}),
  });
};
/** The page's read of the state. The lock is off the page once it is asked for. */
const loader = async (url: string) => {
  if (url !== '/api/state') return { ok: true, status: 200, json: async () => ({}) };
  if (locked) {
    locked = false;
    app().replaceChildren();
  }
  if (!netUp || !readOk) return { ok: false, status: 500, json: async () => ({}) };
  const s = stateNow();
  return { ok: true, status: 200, json: async () => s };
};

const added: [EventTarget, string, any][] = [];
let page: { refresh: () => Promise<void>; state: () => any } | null = null;
const forget = () => {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetYourAnswers();
  resetAnnouncerForTests();
  resetPageMemory();
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
};
/** The page opened: behind its lock, which sends what waits, or with none. The site can change before the state is read. */
const open = async (lock: boolean) => {
  loads++;
  forget();
  page = null;
  upSince = null;
  heard = [];
  owed = [];
  for (const g of given) g.asks = 0;
  app().replaceChildren();
  if (!siteOn || !netUp || !owner) {
    trace.push('the lock does not open');
    return;
  }
  useHold({ fetcher, visitKey: fakeVisitKey(M), answeringChanged: vi.fn(answeringChanged) });
  if (lock) {
    locked = true;
    app().replaceChildren(h('p', null, LOCK));
    void resendHeld();
    const s = pick([0, 1, 4]);
    for (let i = 0; i <= s; i++) {
      await advance(i === 0 ? 0 : 1_000);
      if (app().innerHTML !== `<p>${LOCK}</p>` || spoken() !== '') fault('something on the lock: ' + app().textContent + spoken());
    }
    if (!ending && rng() < 0.5) {
      const x = pick(['answering off', 'no display', 'no read', 'no read']);
      trace.push('meanwhile ' + x);
      if (x === 'answering off') siteOn = false;
      else if (x === 'no display') display = false;
      else readOk = false;
    }
  }
  const f = await fakeDeps({
    current: { session: ID(900), mode: M.mode, until: M.until },
    prepareAnswers: ITEMS.map((item, i) => fullPreparedFor(itemById(item), M, 500 + i)),
    signs: ITEMS.map(() => SIG),
  } as any);
  f.deps.give = holdAnswer;
  f.deps.lineFor = lineFor;
  useAnswering(f.deps);
  page = await (load as any)(loader, () => {}, [{}, cardSlot, {}, holdSlot, answersSlot, {}], look);
  await advance(0);
  isAsked('opened');
};

const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
const undos = (root: Element) => [...root.querySelectorAll('button')].filter((b) => b.textContent === 'Undo');
const spoken = () => document.querySelector('.announcer')?.textContent ?? '';
const SETTLED = ['refused', 'dropped', 'gone', null];
/** How each answer stood at the last look, and when that was. */
let was: Map<string, string | null>;
let looked = 0;

function check(where: string) {
  if (page === null) return;
  const say = (s: string) => fault(`${where}: ${s}`);
  const now = Date.now();
  // The announcer says one text after another, each for a moment: an end is spoken within a second.
  owed = owed.filter((o) => {
    if (now - o.at < 1_000) return true;
    if (!heard.some((t) => t.at >= o.since && t.text.startsWith(o.words))) say(`"${o.words}" was not spoken for ${o.item}`);
    return false;
  });
  // The tries are a minute apart at most: an Undo has the site's answer once it could be reached for longer.
  if (!reachable()) upSince = null;
  else upSince ??= now;
  for (const g of given) if (upSince !== null && g.tapped && stateOf(g.id) === 'cancelling' && now - Math.max(upSince, g.tappedAt) > 75_000) say(`the Undo of ${g.item} has not reached the site, which could be reached for 75 s`);
  const text = app().textContent ?? '';
  const strip = strips()[0];
  const words = strip?.querySelector(':scope > p')?.textContent ?? '';
  const st = page.state();
  if (strips().length > 1) say('two strips');

  // Another person's page has nothing of the owner's answers.
  if (st !== null && st.me.owner !== true) {
    if (strip !== undefined || undos(app()).length > 0 || text.includes(NOT_YET)) say(`shown to another person: ${strip?.textContent}`);
    for (const g of given) was.set(g.id, stateOf(g.id));
    return;
  }

  const live = given.filter((g) => g.wait > 0 && !g.tapped && !g.elsewhere && (now < g.at + g.wait - 1_000 || stateOf(g.id) === 'held') && !SETTLED.includes(stateOf(g.id)));
  const asking = given.filter((g) => stateOf(g.id) === 'cancelling');
  const onStrip = strip === undefined ? 0 : undos(strip).length;
  const more = Number(/^(\d+) more/.exec(strip?.querySelector('.hold-more')?.textContent ?? '')?.[1] ?? 0);
  if (location.hash === '#/answers') {
    const rows = [...app().querySelectorAll('.answer-entry')];
    if (rows.reduce((n, r) => n + undos(r).length, 0) < live.length) say(`${live.length} can be taken back, and Your answers has fewer`);
  } else {
    const inCard = undos(app()).length - onStrip;
    if (onStrip + more + inCard < live.length) say(`${live.length} can be taken back: strip ${onStrip}, line ${more}, card ${inCard}`);
    const ends = given.filter((g) => g.elsewhere || (now >= g.at + g.wait - 1_000 && now <= g.at + g.wait + 11_000));
    // The confirming screen shows the Undo of its own answer beside the strip's.
    if (onStrip + more + inCard > live.length + asking.length + ends.length && !location.hash.startsWith('#/confirm')) say(`${live.length} can be taken back: strip ${onStrip}, line ${more}, card ${inCard}`);
  }

  // An Undo being asked is said or counted, where answering is not on.
  const off = st === null || st.answering === null || !st.display;
  if (off && asking.length > 0 && words === '') say('an Undo being asked has no word');
  if (off && location.hash !== '#/answers' && onStrip + more + (words.startsWith(NOT_YET) ? 1 : 0) < live.length + asking.length) say(`${asking.length} being asked, ${live.length} can be taken back, and the strip has fewer: ${strip?.textContent}`);

  // "Undone" and "Sent" only when they are true.
  for (const g of given) {
    if ((noLine(g.item) || LATE.some((l) => text.includes(l))) && stateOf(g.id) === 'sent') g.saidLate = true;
    if (stateOf(g.id) === 'undone' && stored.has(g.id)) say(`${g.item} is undone, and the site has it`);
    if (stateOf(g.id) === 'sent' && withdrawn.has(g.id)) say(`${g.item} is sent, and was taken back`);
  }
  if (words === W13 && !given.some((g) => stateOf(g.id) === 'undone')) say('"Undone" on the strip, and nothing is');
  if (/^Sent/.test(words) && !given.some((g) => stateOf(g.id) === 'sent')) say('"Sent" on the strip, and nothing is');
  // "Too late" only of an answer that was sent though its Undo was pressed, here or in another tab.
  if ((text + spoken()).includes(LATE[1]!) && !given.some((g) => (g.tapped || g.elsewhere) && stateOf(g.id) === 'sent')) say('"too late" is said, and no Undo was');

  // The end of an Undo the page took is said and spoken, whatever is on the screen. An end while answering is not on is
  // said on the strip: looked at within its time there.
  const since = looked;
  const fresh = now - since < 2_900;
  looked = now;
  for (const g of given) {
    const s = stateOf(g.id);
    const before = was.get(g.id);
    was.set(g.id, s);
    if (g.tapped && before !== undefined && before !== null && before !== s && (s === 'undone' || s === 'sent')) {
      owed.push({ words: s === 'undone' ? W13 : LATE[1]!, item: g.item, since, at: now });
      if (s === 'sent' && fresh && !noLine(g.item) && !LATE.some((l) => text.includes(l))) say(`${g.item} was sent after its Undo, and the strip says "${words}"`);
    }
    if (!off || !fresh || before === undefined || before === s || before === null || document.visibilityState !== 'visible') continue;
    if (['sent', 'undone', 'refused'].includes(s ?? '') && !/^(Sent|Undone|Not delivered|Taken back)/.test(words) && words !== W13) say(`${g.item} is ${s}, and the strip says "${words}"`);
  }
}

const slowly = async (ms: number, where: string) => {
  for (let left = ms; left > 0; left -= 1_000) {
    await advance(1_000);
    check(where);
  }
};
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  location.hash = hash;
  await changed;
  await advance(0);
};
const reread = async () => {
  if (page !== null) await page.refresh();
  await advance(0);
};
const tap = async (b: HTMLElement, item: string | undefined, where: string, asleep = 0) => {
  const g = given.filter((x) => x.item === item && !x.tapped && ['held', 'atSite', 'sending', 'waiting'].includes(stateOf(x.id) ?? '')).at(-1);
  if (g === undefined) return fault(`${where}: an Undo for nothing (${item})`);
  if (asleep > 0) {
    // The clock goes on, and nothing on the page is drawn before the tap.
    vi.setSystemTime(Date.now() + asleep);
    if (upSince !== null) upSince += asleep;
    for (const o of owed) o.at += asleep;
  }
  g.tappedAt = Date.now();
  // The strip can have changed under the finger a moment ago, and takes no tap then: the second one counts.
  let sent = g.sends;
  for (let i = 0; i < 2 && b.isConnected && ['held', 'atSite', 'waiting', 'sending'].includes(stateOf(g.id) ?? ''); i++) {
    sent = g.sends;
    b.dispatchEvent(new Event('click', { bubbles: true }));
    await advance(700);
  }
  if (g.sends > sent) fault(`${where}: ${item} is sent after its Undo was tapped`);
  g.tapped = true;
  isAsked(where);
  if (g.elsewhere && stateOf(g.id) === 'gone') return;
  if (!['cancelling', 'undone', 'sent', 'refused'].includes(stateOf(g.id) ?? '')) fault(`${where}: an Undo that does nothing, ${item} is ${stateOf(g.id)}`);
};

/** Each place an Undo is drawn, and a tap on it; with `asleep` the phone has slept that long as it is tapped. */
const TAPS: Record<string, (asleep?: number) => Promise<unknown>> = {
  strip: async (asleep) => {
    if (page === null || document.visibilityState !== 'visible') return;
    await advance(700);
    const strip = strips()[0];
    const b = strip === undefined ? undefined : undos(strip)[0];
    if (b === undefined) return;
    const item = ITEMS.find((i) => strip!.textContent!.includes(`"${textOf(i)}"`));
    trace.push('Undo on the strip, ' + item);
    await tap(b, item, 'strip', asleep);
  },
  row: async (asleep) => {
    if (page === null || document.visibilityState !== 'visible' || location.hash !== '#/answers') return;
    await advance(700);
    const row = [...app().querySelectorAll('.answer-entry')].find((r) => undos(r).length > 0);
    if (row === undefined) return;
    const item = ITEMS.find((i) => row.textContent!.includes(textOf(i)));
    trace.push('Undo in a row, ' + item);
    await tap(undos(row)[0]!, item, 'row', asleep);
  },
  card: async (asleep) => {
    if (page === null || document.visibilityState !== 'visible' || location.hash === '#/answers') return;
    await advance(700);
    const rows = app().querySelector('.answer-rows');
    const b = rows === null ? undefined : undos(rows)[0];
    if (b === undefined) return;
    // On the new home the card is the panel's, and carries its item.
    const item = b.closest('[data-item]')?.getAttribute('data-item') ?? location.hash.split('/')[2];
    trace.push('Undo on the card, ' + item);
    await tap(b, item, 'card', asleep);
  },
};

const OPS: Record<string, [number, () => Promise<unknown>]> = {
  answer: [6, async () => {
    const st = page?.state() ?? null;
    if (!siteOn || st === null || st.answering === null || !st.me.owner || !st.display) return;
    const item = pick(ITEMS);
    // An item with a live answer, at the site or in the state drawn, takes no other.
    if ([...stored.values()].some((s) => s.item === item) || st.liveAnswers?.some((l: any) => l.item === item)) return;
    const wait = pick([60_000, 60_000, 30_000, 10_000, 0]);
    asked++;
    const g: Given = { id: ID(asked), item, at: Date.now(), wait, tapped: false, tappedAt: 0, asks: 0, sends: 0, elsewhere: false, saidLate: false };
    given.push(g);
    let r: any = null;
    void holdAnswer(signedFor(itemById(item), 'proposed', M, asked), wait).then((x) => (r = x));
    await advance(0);
    for (let i = 0; i < 20 && r === null; i++) await advance(1_000);
    trace.push(`answer ${item} ${wait / 1000} s ${JSON.stringify(r)}`);
    if (r !== null && r.ok !== true) given.splice(given.indexOf(g), 1);
  }],
  site: [3, async () => {
    siteOn = !siteOn;
    trace.push('answering ' + (siteOn ? 'on' : 'off'));
    if (rng() < 0.7) await reread();
  }],
  display: [2, async () => {
    display = !display;
    trace.push('display ' + display);
    if (rng() < 0.8) await reread();
  }],
  owner: [1, async () => {
    owner = !owner;
    trace.push('owner ' + owner);
    await reread();
  }],
  read: [2, async () => {
    readOk = !readOk;
    trace.push('read ' + readOk);
    await reread();
  }],
  refresh: [3, reread],
  look: [2, async () => {
    const v = document.visibilityState === 'visible' ? 'hidden' : 'visible';
    trace.push(v);
    setVisibility(v);
    await advance(0);
  }],
  net: [2, async () => {
    netUp = !netUp;
    trace.push('network ' + netUp);
    if (netUp && rng() < 0.7) window.dispatchEvent(new Event('online'));
    await advance(0);
  }],
  slow: [1, async () => {
    slow = pick([0, 0, 500, 3_000]);
    trace.push('slow ' + slow);
  }],
  lost: [1, async () => {
    // The answer sent again is "used", and the check after it can take longer than the page waits for a store or a call.
    loseReply = true;
    slowCheck = pick([0, 8_000, 20_000]);
    trace.push('the next reply is lost, a check takes ' + slowCheck);
  }],
  midSend: [2, async () => {
    slow = 3_000;
    await OPS.answer![1]();
    await OPS.again![1]();
    if (rng() < 0.7) await TAPS.strip!();
    slow = 0;
  }],
  tapAtEnd: [2, async () => {
    // The page deletes the record as the wait ends, and the Undo is tapped before that is stored.
    const g = given.filter((x) => !x.tapped && !x.elsewhere && stateOf(x.id) === 'atSite' && Date.now() < x.at + x.wait).at(-1);
    if (g === undefined || page === null) return;
    trace.push('to the end of the wait of ' + g.item);
    const left = g.at + g.wait - Date.now() - 1;
    await slowly(Math.floor(left / 1_000) * 1_000, 'to the end');
    await advance(left % 1_000);
    const letGo = idb.stallNext();
    await advance(1);
    // Each place waits 700 ms before its tap.
    setTimeout(letGo, 750);
    await TAPS[location.hash === '#/answers' ? 'row' : pick(['strip', 'card'])]!();
    await advance(800);
  }],
  otherSends: [2, async () => {
    // Another tab takes an answer to send it. Its send arrives, is lost, or arrives with that tab closed.
    const g = given.filter((x) => !x.elsewhere && ['held', 'waiting', 'sending'].includes(stateOf(x.id) ?? '')).at(-1);
    if (g === undefined || (await outboxClaim(g.id, 'another-tab', Date.now(), () => true)) === null) return;
    const how = pick(['arrives', 'is lost', 'arrives, that tab closed']);
    const takes = pick([500, 3_000, 8_000]);
    trace.push(`another tab sends ${g.item}: it ${how}, ${takes} ms`);
    setTimeout(() => {
      const arrives = how !== 'is lost' && siteOn && owner && netUp && !withdrawn.has(g.id);
      if (arrives && !stored.has(g.id)) stored.set(g.id, { at: Date.now(), wait: g.wait, item: g.item });
      if (how === 'arrives, that tab closed') return;
      void (arrives ? outboxAtSite(g.id, 'another-tab', g.wait) : outboxSettle(g.id, 'another-tab', 'waiting'));
    }, takes);
  }],
  again: [4, async () => {
    trace.push('opened again');
    if (document.visibilityState !== 'visible') setVisibility('visible');
    await advance(0);
    was.clear();
    await open(rng() < 0.9);
  }],
  go: [4, async () => {
    const x = pick(HASHES);
    trace.push('go ' + x);
    if (page !== null) await go(x);
  }],
  tapStrip: [6, () => TAPS.strip!()],
  tapRow: [2, () => TAPS.row!()],
  tapCard: [3, () => TAPS.card!()],
  wake: [3, async () => {
    const where = location.hash === '#/answers' ? 'row' : pick(['strip', 'card']);
    trace.push('the phone sleeps, and wakes');
    await TAPS[where]!(70_000);
    // The page hears of it only now, and draws what else has ended meanwhile.
    if (document.visibilityState === 'visible') setVisibility('visible');
    await advance(0);
  }],
  otherTab: [1, async () => {
    const g = given.filter((x) => !x.tapped && !x.elsewhere && stored.has(x.id) && !waitOver(x.id)).at(-1);
    if (g === undefined || !siteOn || !owner || !netUp || (await outboxCancel(g.id)) !== 'cancelling') return;
    g.elsewhere = true;
    trace.push('another tab takes back ' + g.item);
    if (rng() < 0.7) {
      stored.delete(g.id);
      withdrawn.add(g.id);
      await outboxCancelDone(g.id, Date.now());
    }
    await advance(0);
  }],
  otherEnds: [1, async () => {
    const g = given.find((x) => waitOver(x.id) && stateOf(x.id) === 'atSite');
    if (g !== undefined) await outboxAtSiteDone(g.id);
  }],
  wait: [6, async () => {
    const s = pick([1, 2, 4, 8, 15, 35, 65]);
    trace.push(`${s} s`);
    await slowly(s * 1_000, 'wait');
  }],
};
const BAG = Object.entries(OPS).flatMap(([k, [n]]) => Array<string>(n).fill(k));

beforeEach(() => {
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      real(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  forget();
  setVisibility('visible');
  useIdbFactory(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each([
  ['today\'s page', async () => null],
  ['the new home', async () => ({ screens: { home: (await import(/* @vite-ignore */ HOME_JS)).mountedHome } })],
])('holds through random steps: %s', async (_name, lookOf) => {
  look = await lookOf();
  const ears = new MutationObserver(() => {
    const t = spoken();
    if (t !== '') heard.push({ at: Date.now(), text: t });
  });
  ears.observe(document.body, { childList: true, subtree: true, characterData: true });
  const bad: string[] = [];
  for (let seed = 1; seed <= SEEDS; seed++) {
    rng = seeded(seed);
    vi.setSystemTime(T0);
    siteOn = owner = display = readOk = netUp = true;
    slow = slowCheck = 0;
    loseReply = false;
    stored = new Map();
    withdrawn = new Set();
    locked = ending = false;
    loads = 0;
    asked = seed * 100;
    given = [];
    inFlight = new Set();
    taken = new Set();
    faults = [];
    trace = [];
    was = new Map();
    upSince = null;
    heard = [];
    owed = [];
    useMotion(null);
    idb = fakeIdb({ ordered: true });
    useIdbFactory(idb.factory);
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    setVisibility('visible');
    forget();
    history.replaceState(null, '', '#/');
    await open(false);
    for (let i = 0; i < STEPS; i++) {
      const op = pick(BAG);
      await OPS[op]![1]();
      check(op);
    }
    // All is well again, and time passes: every answer has ended, and an Undo that came too late was said.
    trace.push('END');
    ending = true;
    siteOn = owner = display = readOk = netUp = true;
    slow = slowCheck = 0;
    loseReply = false;
    setVisibility('visible');
    if (page === null) await open(true);
    window.dispatchEvent(new Event('online'));
    await reread();
    await slowly(200_000, 'end');
    for (const g of given) {
      const s = stateOf(g.id);
      if (s !== null && !['sent', 'undone', 'refused', 'gone', 'dropped'].includes(s)) fault(`${g.item} is still ${s}`);
      if (g.tapped && stored.has(g.id) && !g.ahead) fault(`${g.item} counts at the site after its Undo, and the site never said that it was ahead`);
      if (g.tapped && s === 'sent' && !g.saidLate) fault(`${g.item} was sent after its Undo, and nothing said so`);
      if (g.tapped && !g.elsewhere && s === 'gone') fault(`${g.item} was taken back, and nothing said so`);
    }
    if (faults.length > 0) bad.push(`seed ${seed}: ${faults.join('\n  ')}`);
  }
  ears.disconnect();
  expect(bad.join('\n')).toBe('');
}, 120_000);
