// Random conversations between the desk, the real site and the real room, with copies, slots, clock and line that fail
// in every way the made-up world can make them. A call may stay open over a few steps, and then be answered, lost or
// refused. Each seed is one world with fifty conversations in it. After every step the slots are those of the living
// copies, and one more at most for each chat whose `read` is open; at the end everything is mended, and every message has
// been answered once or stopped. What `finish` holds is held too. A failure names its seed and the steps that led there.
//
// `DESK_SEEDS=from:to` runs other seeds than those of the test.
import { CHAT, MINUTE, SECOND, deskWorld } from './desk-world.ts';
import type { FakeCopy, World } from './desk-world.ts';

const block = (value: object): string => `\n\n\`\`\`card\n${JSON.stringify(value)}\n\`\`\`\n`;
const CHATS = [CHAT, 'v2-bare', 'v2-confirm', 'v2-session'];
const CONVERSATIONS = 50;
const [FROM, TO] = (process.env.DESK_SEEDS ?? '1:5').split(':').map(Number) as [number, number];

/** mulberry32: the same numbers for the same seed. */
function numbers(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Name = 'waiting' | 'read' | 'reply' | 'stopped' | 'records';
/** Calls held open: how many steps each still is, and what lets it go. */
type Open = Map<Name, { left: number; release: () => void; calls: number }>;
/**
 * `over`: new lines opened while a reply was on its way. `cut`: replies the phones had been sent, and not yet told are
 * stored, when the program was killed; `passed`: how many of those the end check passed over.
 */
interface Run { h: World; random: () => number; steps: string[]; said: string[]; n: number; open: Open; over: number; cut: Set<string>; passed: number }
const pick = <T>(r: Run, of: readonly T[]): T => of[Math.floor(r.random() * of.length)]!;

/** The held calls of one name go on: to be answered, lost on the way back, or refused. */
async function answer(r: Run, name: Name): Promise<string> {
  const { site } = r.h;
  const how = pick(r, ['answered', 'answered', 'lost', 'refused'] as const);
  // Only a reply and a mark can be refused: the others fail.
  const set = how === 'lost' ? site.lose : name === 'reply' || name === 'stopped' ? site.refuse : site.fail;
  const added = how !== 'answered' && name !== 'records' && !set.has(name);
  if (added) set.add(name);
  r.open.get(name)!.release();
  r.open.delete(name);
  await r.h.settle();
  if (added) set.delete(name);
  return `${name} ${how}`;
}

/** A message, where the site takes it. */
async function say(r: Run, chat: string): Promise<void> {
  const text = `Please see to door ${++r.n} of the shed.`;
  const choice = r.random() < 0.15 ? { model: pick(r, ['m-1', 'm-2', 'm-9']) } : {};
  try {
    await r.h.sayOnly(text, chat, choice);
  } catch {
    r.steps.push('(the site took no message)');
    return;
  }
  r.said.push(text);
  // Mostly the desk hears of it.
  if (r.random() < 0.9) r.h.desk.heard({ t: 'waiting' });
}

/** A card with the words of one of the last messages: of this chat or not. */
const card = (r: Run): string =>
  r.random() < 0.3 ? block({ item: CHAT }) : block({ words: pick(r, r.said.slice(-4)) ?? 'No such words.', settles: ['It is so.'], reason: 'You chose it here.', replaces: null });

function piece(r: Run): string {
  return pick(r, [
    'It is on. ',
    'The kettle',
    ' and the toaster.\n\n',
    'Write to some',
    'one@exam',
    'ple.test today. ',
    'Call +1 202 555 ',
    '0143 then. ',
    'On 2026-12-23 it was done. ',
    String.fromCodePoint(0x1f600).repeat(5),
    '\n',
    '``',
    card(r),
    r.random() < 0.15 ? 'All is well with the kettle. '.repeat(600) : 'Short. ',
  ]);
}

const STEPS: [number, (r: Run) => Promise<string>][] = [
  [20, async (r) => {
    const chat = pick(r, CHATS);
    await say(r, chat);
    return `say ${chat}`;
  }],
  [20, async (r) => {
    const copy: FakeCopy | undefined = pick(r, r.h.live());
    const text = piece(r);
    copy?.words(text);
    return `words ${copy?.chat} ${text.length}`;
  }],
  [14, async (r) => {
    const copy: FakeCopy | undefined = pick(r, r.h.live());
    // Mostly it has something to say at the end; a reply of nothing is stopped.
    if (r.random() < 0.85) copy?.words('So it is. ');
    // A card counts only at the end.
    if (r.random() < 0.25) copy?.words(card(r));
    copy?.finish();
    return `finish ${copy?.chat}`;
  }],
  [5, async (r) => {
    const copy: FakeCopy | undefined = pick(r, r.h.live());
    const why = pick(r, ['crash', 'crash', 'crash', 'crash', 'crash', 'crash', 'signed-out', 'used-up'] as const);
    const until = why === 'used-up' && r.random() < 0.5 ? new Date(Date.parse(r.h.w.now()) + 20 * MINUTE).toISOString() : null;
    copy?.die(why, until);
    return `die ${copy?.chat} ${why} ${until}`;
  }],
  [5, async (r) => {
    const chat = pick(r, CHATS);
    await r.h.stop(chat);
    return `stop ${chat}`;
  }],
  [3, async (r) => {
    const chat = pick(r, CHATS);
    await r.h.typing(chat);
    return `typing ${chat}`;
  }],
  [3, async (r) => {
    r.h.desk.giveWay();
    return 'giveWay';
  }],
  [10, async (r) => {
    const ms = pick(r, [50, 200, SECOND, 4 * SECOND, 30 * SECOND]);
    await r.h.pass(ms);
    return `pass ${ms}`;
  }],
  [2, async (r) => {
    const ms = pick(r, [MINUTE, MINUTE, 3 * MINUTE, 5 * MINUTE]);
    await r.h.pass(ms);
    return `pass ${ms}`;
  }],
  // Long enough to end a reply, and to end the wait after a sign-out.
  [1.5, async (r) => {
    await r.h.pass(11 * MINUTE);
    return 'sleep';
  }],
  [4, async (r) => {
    const name = pick(r, ['waiting', 'read', 'reply', 'stopped'] as const);
    const how = pick(r, ['fail', 'lose'] as const);
    r.h.site[how].add(name);
    return `site ${how} ${name}`;
  }],
  [9, async (r) => {
    r.h.site.fail.clear();
    r.h.site.lose.clear();
    r.h.site.down = false;
    r.h.key = 'ok';
    r.h.slots.others = 0;
    r.h.ready = 'yes';
    if (r.h.lead === null) {
      r.h.lead = { model: null };
      r.h.desk.leadChanged();
    }
    return 'mended';
  }],
  [0.6, async (r) => {
    r.h.site.down = true;
    return 'site down';
  }],
  [1, async (r) => {
    r.h.drop();
    return 'line dropped';
  }],
  [5, async (r) => {
    const held = r.open.get('reply');
    const over = held !== undefined && r.h.site.count('reply') > held.calls;
    if (over) r.over++;
    await r.h.open();
    return over ? 'line opened over a reply on its way' : 'line opened';
  }],
  [1, async (r) => {
    const last = new Map<string, string>();
    for (const m of r.h.phoneLine.got() as { t: string; reply?: string | null }[]) {
      if ((m.t === 'start' || m.t === 'stored') && m.reply) last.set(m.reply, m.t);
    }
    for (const [reply, t] of last) if (t === 'start') r.cut.add(reply);
    await r.h.restart();
    return 'restart';
  }],
  [2, async (r) => {
    r.h.lead = r.random() < 0.2 ? null : { model: pick(r, [null, 'm-2']) };
    r.h.desk.leadChanged();
    return `lead ${r.h.lead === null ? 'none' : r.h.lead.model}`;
  }],
  [1, async (r) => {
    r.h.key = pick(r, ['ok', 'ok', 'none', 'throws'] as const);
    return `key ${r.h.key}`;
  }],
  [2, async (r) => {
    r.h.slots.others = pick(r, [0, 0, 1, 3]);
    return `others hold ${r.h.slots.others}`;
  }],
  // A check of the program under way now and then, and now and then none that passes, for a while.
  [2, async (r) => {
    r.h.ready = pick(r, ['yes', 'yes', 'soon', 'soon', 'no'] as const);
    return `copies ready ${r.h.ready}`;
  }],
  [7, async (r) => {
    const name = pick(r, ['waiting', 'read', 'read', 'reply', 'reply', 'stopped', 'records'] as const);
    const when = name === 'records' ? 'before' : pick(r, ['before', 'after'] as const);
    if (r.open.has(name)) return `${name} is open`;
    r.open.set(name, { left: 1 + Math.floor(r.random() * 6), release: r.h.site.hold(name, when), calls: name === 'records' ? 0 : r.h.site.count(name) });
    return `hold ${name} ${when}`;
  }],
  [2, async (r) => {
    const stopped = r.h.w.rows().messages.filter((m) => m.kind === 'say' && m.state === 'stopped');
    const m = pick(r, stopped);
    if (m !== undefined) await r.h.askAgain([m.id as string], m.chat as string).catch(() => {});
    return `ask again ${m?.chat}`;
  }],
];
const WEIGHT = STEPS.reduce((sum, [w]) => sum + w, 0);

async function step(r: Run): Promise<void> {
  let at = r.random() * WEIGHT;
  const [, take] = STEPS.find(([w]) => (at -= w) < 0)!;
  r.steps.push(await take(r));
  await r.h.settle();
  for (const [name, held] of [...r.open]) if (--held.left <= 0) r.steps.push(await answer(r, name));
  const living = r.h.live().length;
  const { held: slots } = r.h.slots;
  // A chat whose messages are being read holds a slot before it has a copy.
  if (r.open.has('read')) expect({ few: slots < living, over: slots > 3 }).toEqual({ few: false, over: false });
  else expect({ slots, living, over: slots > 3 }).toEqual({ slots: living, living, over: false });
  expect(r.h.violations).toEqual([]);
}

const waiting = (h: World) => h.w.rows().messages.filter((m) => m.kind === 'say' && m.state === 'waiting');

/** Everything works again: whatever still waits is answered or stopped. */
async function drain(r: Run): Promise<void> {
  const { h } = r;
  for (const name of [...r.open.keys()]) await answer(r, name);
  h.site.refuse.clear();
  h.site.down = false;
  h.site.fail.clear();
  h.site.lose.clear();
  h.key = 'ok';
  h.lead = { model: null };
  h.slots.others = 0;
  h.ready = 'yes';
  await h.open();
  h.desk.leadChanged();
  for (let i = 0; i < 40; i++) {
    for (const copy of h.live()) {
      copy.words('Done. ');
      copy.finish();
    }
    await h.settle();
    await h.pass(MINUTE);
    for (const copy of h.live()) {
      copy.words('Done. ');
      copy.finish();
    }
    await h.settle();
    if (waiting(h).length === 0) return;
    await h.pass(10 * MINUTE);
  }
}

function held(r: Run): void {
  const { h } = r;
  const rows = h.w.rows().messages;
  expect(waiting(h).map((m) => m.chat)).toEqual([]);
  const named = h.replies().flatMap((reply) => reply.names);
  expect(new Set(named).size).toBe(named.length);
  // No phone shows a stored reply as running or stopped: the last it was sent of one it saw is that it is stored.
  const heard = h.phoneLine.got() as { t: string; reply?: string | null }[];
  const unended = h.replies().filter((reply) => {
    const last = heard.findLast((m) => m.reply === reply.id);
    return last !== undefined && last.t !== 'stored';
  });
  // But for one a killed program left open on the phones: there the page is to go by what the site has stored.
  const shown = unended.filter((reply) => !r.cut.has(reply.id));
  r.passed = unended.length - shown.length;
  expect(shown.map((reply) => [reply.chat, heard.findLast((m) => m.reply === reply.id)!.t])).toEqual([]);
  for (const m of rows.filter((row) => row.kind === 'say')) {
    expect(named.includes(m.id as string)).toBe(m.state === 'answered');
    // Every message here is signed: none is ever refused as not the principal's.
    expect(m.reason).not.toBe('check');
  }
}

describe('random conversations', () => {
  for (let seed = FROM; seed <= TO; seed++) {
    test(`seed ${seed}`, { timeout: 60_000 }, async () => {
      const r: Run = { h: await deskWorld(), random: numbers(seed), steps: [], said: [], n: 0, open: new Map(), over: 0, cut: new Set(), passed: 0 };
      r.h.told[CHAT] = { item: null, waiting: [{ id: CHAT, question: 'Which?' }], cards: [], keepOut: [] };
      try {
        for (let c = 0; c < CONVERSATIONS; c++) {
          r.steps.push(`--- conversation ${c}`);
          await say(r, pick(r, CHATS));
          await r.h.settle();
          const length = 2 + Math.floor(r.random() * 6);
          for (let i = 0; i < length; i++) await step(r);
        }
        await drain(r);
        held(r);
        if (process.env.DESK_SEEDS !== undefined) {
          const states = r.h.w.rows().messages.filter((m) => m.kind === 'say').map((m) => m.reason ?? m.state);
          process.stdout.write(`seed ${seed}: ${r.said.length} said, ${r.h.replies().length} replies, ${r.h.cards().length} cards, ${r.over} new lines over a reply on its way, ${r.passed} passed over after a kill, ${states.filter((s) => s !== 'answered').join(',')}\n`);
        }
        await r.h.finish();
      } catch (error) {
        throw new Error(`seed ${seed}, after:\n${r.steps.slice(-60).join('\n')}\n${String(error)}`);
      }
    });
  }
});
