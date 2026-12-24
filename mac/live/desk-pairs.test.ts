// Random runs of two projects' desks over the real slots, three for both: copies that are slow to go, a desk that is
// not looked at for a while, and the program killed and started again. After every step no more than three copy
// processes are there; a quiet copy giving way ends no copy at work; nobody who goes on asking is told no for more than
// three seconds while a slot is free; and at the end every message has been answered by one reply.
// A failure names its seed and the steps that led there. `PAIR_SEEDS=from:to` runs other seeds than those of the test:
// `1:30` is the long run, asked for by hand.
import { CHAT, HOUR, MINUTE, SECOND, TODAY, deskWorld } from './desk-world.ts';
import type { FakeCopy, World } from './desk-world.ts';
import type { Desk, Slots } from './desk.ts';
import { slotsOf } from './slots.ts';

const CHATS = [CHAT, 'v2-bare', 'v2-confirm'];
const STEPS = 90;
/** A message is read at most three times, so more kills than this could stop one. */
const KILLS = 2;
const [FROM, TO] = (process.env.PAIR_SEEDS ?? '1:4').split(':').map(Number) as [number, number];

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

/** In this seed both projects have had fifteen cold starts that day as it begins, so that the fixed reply is reached. */
const TIRED = 2;

/** What all seeds together went through, so that the runs are known to reach what they are for. */
const reached = { gaveWay: 0, slow: 0, rested: 0, kills: 0, waited: 0 };

async function pairs(seed: number) {
  const random = numbers(seed);
  const pick = <T>(of: readonly T[]): T => of[Math.floor(random() * of.length)]!;
  const sides: World[] = [];
  const steps: string[] = [];
  const violations: string[] = [];
  const now = (): number => sides[0]?.ticks() ?? 0;
  let join = slotsOf(3, now);
  /** Slots taken and not yet free, as the desks were answered. */
  let held = 0;
  /** For each desk: since when it has been told no while a slot was free, and when it last asked. */
  const asking = [0, 1].map(() => ({ since: null as number | null, last: -Infinity }));
  const finished = new Map<FakeCopy, number>();
  const working = (c: FakeCopy): boolean => !c.ended && !c.gone && c.said.length > (finished.get(c) ?? 0);
  const copies = (): FakeCopy[] => sides.flatMap((h) => h.copies);
  /** Ended, and its process not yet gone. */
  const going = (c: FakeCopy): boolean => c.ended && c.slow && !c.left && !c.gone;
  /** A process that is there: not ended, or ended and slow to go. */
  const processes = (): number => copies().filter((c) => (!c.ended && !c.gone) || going(c)).length;

  function noted(side: number, served: boolean, no: boolean): void {
    const a = asking[side]!;
    const t = now();
    // A desk that was silent for two seconds did not go on asking.
    if (t - a.last >= 2 * SECOND) a.since = null;
    a.last = t;
    if (served || held >= 3) a.since = null;
    else if (no) {
      a.since ??= t;
      reached.waited++;
      if (t - a.since > 3 * SECOND) violations.push(`desk ${side} is told no for ${t - a.since} ms with a slot free`);
    }
    if (held >= 3) for (const other of asking) other.since = null;
  }

  const monitored = (side: number) => (its: Pick<Desk, 'quietFor' | 'giveWay'>): Slots => {
    const real = join({
      quietFor: () => its.quietFor(),
      giveWay: () => {
        const atWork = copies().filter(working);
        const before = copies().filter((c) => c.ended).length;
        its.giveWay();
        reached.gaveWay++;
        if (atWork.some((c) => c.ended)) violations.push('a copy at work gave way');
        if (copies().filter((c) => c.ended).length > before + 1) violations.push('more than one copy gave way');
      },
    });
    const gen = join;
    return {
      could() {
        const yes = real.could();
        noted(side, false, !yes);
        return yes;
      },
      take() {
        const got = real.take();
        if (got && gen === join) held++;
        noted(side, got, !got);
        return got;
      },
      free(gone) {
        real.free(gone);
        const done = (): void => void (gen === join && held--);
        if (gone) {
          reached.slow++;
          gone.then(done, done);
        } else done();
      },
    };
  };

  for (const side of [0, 1]) sides.push(await deskWorld({ slots: monitored(side) }));
  if (seed === TIRED) for (const h of sides) h.record(...Array.from({ length: 15 }, () => ({ t: 'cold' as const, day: TODAY })));

  const settle = async (): Promise<void> => {
    for (const h of [...sides, ...sides]) await h.settle();
  };
  const atWorkSince = new Map<FakeCopy, number>();
  const lingeringSince = new Map<FakeCopy, number>();
  async function finish(c: FakeCopy): Promise<void> {
    if (random() < 0.7) c.used(90, 10);
    c.words('So it is. ');
    finished.set(c, c.said.length);
    c.finish();
    atWorkSince.delete(c);
    await settle();
  }
  /** Nothing waits, is being written or is still going: a second more changes nothing that the next would not. */
  const still = (): boolean => waiting().length === 0 && !copies().some((c) => working(c) || going(c));
  /**
   * Time passes a second at a time, and in one stride where all is still; only the desks in `looked` are looked at.
   */
  async function seconds(n: number, looked: number[] = [0, 1]): Promise<void> {
    for (let left = n; left > 0;) {
      const stride = still() ? left : 1;
      left -= stride;
      for (const h of sides) h.advance(stride * SECOND);
      for (const side of random() < 0.5 ? looked : [...looked].reverse()) sides[side]!.desk.look();
      await settle();
      // No reply is left to run out of time, and no process stays for ever.
      for (const c of copies()) {
        if (working(c)) {
          if (!atWorkSince.has(c)) atWorkSince.set(c, now());
          if (now() - atWorkSince.get(c)! >= MINUTE) await finish(c);
        }
        if (going(c)) {
          if (!lingeringSince.has(c)) lingeringSince.set(c, now());
          if (now() - lingeringSince.get(c)! >= 20 * SECOND) c.leave();
        }
      }
      expect(processes()).toBeLessThanOrEqual(3);
      expect(violations).toEqual([]);
    }
  }

  let kills = 0;
  let said = 0;
  /** Cold lines of which no copy was started: of one that waits for the old one to go. */
  const unstarted = (h: World): number => h.starts.filter((e) => e.t === 'cold').length - h.copies.length;
  /** Of each desk, those of them that a kill took along. */
  const waitingAtKills = [0, 0];
  const choices: [number, () => Promise<string>][] = [
    [30, async () => {
      const side = pick([0, 1]);
      const h = sides[side]!;
      const chat = pick(CHATS);
      h.slowEnd = random() < 0.6;
      await h.sayOnly(`Please see to door ${++said} of the shed.`, chat, random() < 0.1 ? { model: 'm-2' } : {});
      h.desk.heard({ t: 'waiting' });
      await settle();
      return `say ${side} ${chat}`;
    }],
    [20, async () => {
      const c = pick(copies().filter(working));
      if (c !== undefined) await finish(c);
      return `finish ${c?.chat}`;
    }],
    [15, async () => {
      const n = 1 + Math.floor(random() * 8);
      await seconds(n);
      return `pass ${n}`;
    }],
    [5, async () => {
      const n = 55 + Math.floor(random() * 15);
      await seconds(n);
      return `quiet ${n}`;
    }],
    [10, async () => {
      const side = pick([0, 1]);
      const n = 1 + Math.floor(random() * 6);
      await seconds(n, [1 - side]);
      return `desk ${side} silent ${n}`;
    }],
    [4, async () => {
      // A sleep, only with nothing at work and no process still going (a reply may wait for it), so that no reply runs
      // out of time.
      if (copies().some((c) => working(c) || going(c))) return 'no sleep';
      const ms = pick([MINUTE, 6 * MINUTE, HOUR]);
      for (const h of sides) h.advance(ms);
      for (const h of sides) h.desk.look();
      await settle();
      return `sleep ${ms}`;
    }],
    [8, async () => {
      const c = pick(copies().filter(going));
      if (random() < 0.8) c?.leave();
      else c?.fail();
      await settle();
      return `gone ${c?.chat}`;
    }],
    [3, async () => {
      const side = pick([0, 1]);
      const chat = pick(CHATS);
      await sides[side]!.typing(chat);
      return `typing ${side} ${chat}`;
    }],
    [3, async () => {
      const side = pick([0, 1]);
      sides[side]!.lead = { model: pick([null, 'm-2']) };
      sides[side]!.desk.leadChanged();
      await settle();
      return `lead ${side}`;
    }],
    [2, async () => {
      if (kills === KILLS) return 'no kill';
      kills++;
      reached.kills++;
      // One program: both desks, all copies and the slots go at once.
      join = slotsOf(3, now);
      held = 0;
      sides.forEach((h, side) => (waitingAtKills[side] = unstarted(h)));
      for (const c of copies()) c.gone = true;
      for (const h of sides) await h.restart();
      await settle();
      return 'killed';
    }],
  ];
  const weight = choices.reduce((sum, [w]) => sum + w, 0);
  const waiting = () => sides.flatMap((h) => h.w.rows().messages.filter((m) => m.kind === 'say' && m.state === 'waiting'));

  // One program for both: a check of it under way now and then, or none that passes, for a while. Drawn from numbers of
  // its own, so that the other choices are what they were; not in the seed that is there to reach the day's most, and
  // not while an old copy is going: a new one that waits for it would be given up with its start written down, which the
  // count of those lines here has no room for. That case has a row of its own.
  const program = numbers(seed + 1000);
  function programChanges(): void {
    if (seed === TIRED || copies().some(going) || program() >= 0.12) return;
    const ready = (['yes', 'yes', 'soon', 'no'] as const)[Math.floor(program() * 4)]!;
    for (const h of sides) h.ready = ready;
    steps.push(`copies ready ${ready}`);
  }

  try {
    for (let i = 0; i < STEPS; i++) {
      programChanges();
      let at = random() * weight;
      const [, take] = choices.find(([w]) => (at -= w) < 0)!;
      steps.push(await take());
      expect(processes()).toBeLessThanOrEqual(3);
      expect(violations).toEqual([]);
    }
    // Everything works again: whatever still waits is answered.
    for (const h of sides) h.ready = 'yes';
    for (let i = 0; i < 40 && (waiting().length > 0 || copies().some(working)); i++) {
      for (const c of copies()) if (c.ended && c.slow && !c.left) c.leave();
      for (const c of copies().filter(working)) await finish(c);
      await seconds(61);
    }
    expect(waiting()).toEqual([]);
    let messages = 0;
    // Each site makes its own ids, so each is held by itself.
    for (const h of sides) {
      const named = h.replies().flatMap((r) => r.names);
      expect(new Set(named).size).toBe(named.length);
      for (const m of h.w.rows().messages.filter((row) => row.kind === 'say')) {
        messages++;
        expect([m.state, m.reason, named.includes(m.id as string)]).toEqual(['answered', null, true]);
      }
    }
    expect(messages).toBe(said);
    reached.rested += sides.flatMap((h) => h.replies().filter((r) => r.text.startsWith('Chats rest'))).length;
    for (const c of copies()) if (c.ended && c.slow) c.leave();
    expect(sides.map(unstarted)).toEqual(waitingAtKills);
    for (const h of sides) h.allowCold = 'held just above: a kill took along a copy that waited for the old one to go';
    for (const h of sides) await h.finish();
  } catch (error) {
    throw new Error(`seed ${seed}, after:\n${steps.slice(-40).join('\n')}\n${String(error)}`);
  }
}

describe('random runs of two desks over the real slots', () => {
  for (let seed = FROM; seed <= TO; seed++) test(`seed ${seed}`, { timeout: 60_000 }, () => pairs(seed));

  test('the runs reach what they are for', () => {
    if (process.env.PAIR_SEEDS !== undefined) process.stdout.write(`${JSON.stringify(reached)}\n`);
    for (const [what, n] of Object.entries(reached)) expect(n, what).toBeGreaterThan(0);
  });
});
