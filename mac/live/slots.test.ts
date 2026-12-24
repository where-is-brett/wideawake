// The slots over all desks, with made-up desks and a made-up clock. A made-up desk holds copies that are at work or
// quiet since a time, and gives way as a desk does: its longest quiet copy ends, and that slot is freed.
import type { Slots } from './desk-ports.ts';
import { GIVES_WAY_MS, ON_ITS_WAY_MS, slotsOf } from './slots.ts';

const SECOND = 1000;

function world(max = 3) {
  let now = 5 * SECOND;
  const join = slotsOf(max, () => now);

  /** `slow`: its copies' processes go only when `leaving` is told. */
  function desk(slow = false) {
    const d = {
      /** Since when each quiet copy has been quiet. */
      quiet: [] as number[],
      ended: 0,
      leaving: [] as { gone: () => void; fails: () => void }[],
      slots: null as unknown as Slots,
      /** One slot taken for a copy at work. */
      work(): void {
        expect(d.slots.take()).toBe(true);
      },
      /** One slot taken for a copy that is quiet from now on. */
      rest(): void {
        d.work();
        d.quiet.push(now);
      },
      /** As a desk with a chat in line does once a second. */
      look(): boolean {
        return d.slots.could() && d.slots.take();
      },
    };
    d.slots = join({
      quietFor: () => (d.quiet.length === 0 ? null : now - Math.min(...d.quiet)),
      giveWay() {
        if (d.quiet.length === 0) return;
        d.quiet.splice(d.quiet.indexOf(Math.min(...d.quiet)), 1);
        d.ended++;
        d.slots.free(slow ? new Promise<void>((gone, fails) => d.leaving.push({ gone, fails: () => fails(new Error('made up')) })) : undefined);
      },
    });
    return d;
  }

  return { desk, now: () => now, pass: (ms: number): void => void (now += ms) };
}

describe('how many at once', () => {
  test('as many as the most, over all desks, and one that is freed is given again', () => {
    const w = world(3);
    const a = w.desk();
    const b = w.desk();
    a.work();
    a.work();
    b.work();
    expect([a.slots.could(), a.slots.take(), b.slots.could(), b.slots.take()]).toEqual([false, false, false, false]);
    a.slots.free();
    w.pass(2 * SECOND);
    expect([b.slots.could(), b.slots.take()]).toEqual([true, true]);
  });

  test('`could` takes nothing: asked often, the slot is still there for another', () => {
    const w = world(1);
    const a = w.desk();
    const b = w.desk();
    expect([a.slots.could(), a.slots.could(), b.slots.could()]).toEqual([true, true, true]);
    expect(b.slots.take()).toBe(true);
    expect(a.slots.could()).toBe(false);
  });

  test('`could` that says no puts the desk in line, and another has to wait', () => {
    const w = world(1);
    const a = w.desk();
    const b = w.desk();
    const holder = w.desk();
    holder.work();
    expect(a.slots.could()).toBe(false);
    holder.slots.free();
    expect([b.slots.could(), b.slots.take()]).toEqual([false, false]);
    expect([a.slots.could(), a.slots.take()]).toEqual([true, true]);
  });
});

describe('a quiet copy gives way', () => {
  test('after one minute, a value of its own', () => {
    expect(GIVES_WAY_MS).toBe(60_000);
  });

  test('not under one minute, and at one minute it does, to the one who takes', () => {
    const w = world(1);
    const a = w.desk();
    const b = w.desk();
    a.rest();
    w.pass(GIVES_WAY_MS - 1);
    expect([b.slots.could(), b.slots.take(), a.ended]).toEqual([false, false, 0]);
    w.pass(1);
    expect(b.look()).toBe(true);
    expect(a.ended).toBe(1);
    expect(a.slots.could()).toBe(false);
  });

  test('the longest quiet of all desks, and no other', () => {
    const w = world(3);
    const a = w.desk();
    const b = w.desk();
    const c = w.desk();
    a.rest();
    w.pass(SECOND);
    b.rest();
    w.pass(SECOND);
    a.rest();
    w.pass(GIVES_WAY_MS);
    expect(c.slots.take()).toBe(true);
    expect([a.ended, b.ended, a.quiet.length]).toEqual([1, 0, 1]);
    // Now `b`'s is the longest quiet.
    const d = w.desk();
    expect(d.slots.take()).toBe(true);
    expect([a.ended, b.ended]).toEqual([1, 1]);
  });

  test('the asker\'s own copy may be the one', () => {
    const w = world(2);
    const a = w.desk();
    const b = w.desk();
    a.rest();
    w.pass(SECOND);
    b.rest();
    w.pass(GIVES_WAY_MS);
    expect(a.slots.take()).toBe(true);
    expect([a.ended, b.ended]).toEqual([1, 0]);
  });

  test('a copy at work never does', () => {
    const w = world(2);
    const a = w.desk();
    const b = w.desk();
    a.work();
    a.work();
    w.pass(60 * GIVES_WAY_MS);
    expect([b.slots.could(), b.slots.take(), a.ended]).toEqual([false, false, 0]);
  });

  test('with a slot free none does', () => {
    const w = world(2);
    const a = w.desk();
    const b = w.desk();
    a.rest();
    w.pass(GIVES_WAY_MS);
    expect(b.slots.take()).toBe(true);
    expect(a.ended).toBe(0);
  });

  test('`could` says yes where one would give way, and ends none', () => {
    const w = world(1);
    const a = w.desk();
    const b = w.desk();
    a.rest();
    w.pass(GIVES_WAY_MS);
    expect([b.slots.could(), b.slots.could(), a.ended]).toEqual([true, true, 0]);
  });

  test('with two in line and three quiet, two give way, and the first to ask is served first', () => {
    const w = world(3);
    const holder = w.desk();
    const a = w.desk();
    const b = w.desk();
    holder.rest();
    holder.rest();
    holder.rest();
    expect([a.slots.take(), b.slots.take()]).toEqual([false, false]);
    const got: string[] = [];
    for (let s = 0; s < 120; s++) {
      w.pass(SECOND);
      // The second in line looks first.
      if (!got.includes('b') && b.look()) got.push('b');
      if (!got.includes('a') && a.look()) got.push('a');
    }
    expect([got, holder.ended]).toEqual([['a', 'b'], 2]);
  });

  test('one that asked and is gone does not keep a quiet copy\'s slot from the next', () => {
    const w = world(1);
    const holder = w.desk();
    const gone = w.desk();
    const b = w.desk();
    holder.rest();
    expect([gone.slots.take(), b.slots.take()]).toEqual([false, false]);
    let seconds = 0;
    do {
      w.pass(SECOND);
      seconds++;
    } while (seconds < 100 && !b.look());
    expect([seconds, holder.ended]).toEqual([GIVES_WAY_MS / SECOND, 1]);
  });
});

describe('the slots are fair', () => {
  /** One slot, held, and two that asked in vain: `a` first. */
  function lined() {
    const w = world(1);
    const holder = w.desk();
    const a = w.desk();
    const b = w.desk();
    holder.work();
    expect([a.slots.take(), b.slots.take()]).toEqual([false, false]);
    return { w, holder, a, b };
  }

  test('a slot that comes free is kept for the longest asker', () => {
    const { holder, a, b } = lined();
    holder.slots.free();
    expect([b.slots.could(), b.slots.take()]).toEqual([false, false]);
    expect([a.slots.could(), a.slots.take()]).toEqual([true, true]);
  });

  test('after two silent seconds of the first it is the next one\'s in line, not a newcomer\'s', () => {
    const { w, holder, b } = lined();
    holder.slots.free();
    const c = w.desk();
    w.pass(SECOND);
    expect(b.slots.could()).toBe(false);
    w.pass(SECOND - 1);
    expect([b.slots.could(), c.slots.could()]).toEqual([false, false]);
    w.pass(1);
    expect([c.slots.could(), c.slots.take()]).toEqual([false, false]);
    expect([b.slots.could(), b.slots.take()]).toEqual([true, true]);
  });

  test('with nobody left in line it is a newcomer\'s at once', () => {
    const w = world(1);
    const holder = w.desk();
    const a = w.desk();
    const c = w.desk();
    holder.work();
    expect(a.slots.take()).toBe(false);
    holder.slots.free();
    w.pass(2 * SECOND);
    expect([c.slots.could(), c.slots.take()]).toEqual([true, true]);
  });

  test('a desk that asks only `could` once a second keeps its place against one that takes again and again', () => {
    const w = world(1);
    const holder = w.desk();
    const a = w.desk();
    const b = w.desk();
    holder.work();
    expect(a.slots.could()).toBe(false);
    for (let i = 0; i < 10; i++) {
      w.pass(SECOND);
      expect([b.slots.take(), a.slots.could()]).toEqual([false, false]);
    }
    holder.slots.free();
    w.pass(SECOND);
    expect([b.slots.take(), a.slots.could(), a.slots.take()]).toEqual([false, true, true]);
  });

  test('a yes followed by a no is forgotten: the desk keeps its place, however long the noes go on', () => {
    const w = world(1);
    const holder = w.desk();
    const a = w.desk();
    const b = w.desk();
    holder.rest();
    expect([a.slots.could(), b.slots.could()]).toEqual([false, false]);
    for (let s = 0; s < GIVES_WAY_MS / SECOND; s++) {
      w.pass(SECOND);
      a.slots.could();
      b.slots.could();
    }
    // Words stand in the field again: no copy would give way now.
    holder.quiet.splice(0, 1, w.now());
    for (let s = 0; s < 31; s++) {
      expect([a.slots.could(), b.slots.could()]).toEqual([false, false]);
      w.pass(SECOND);
    }
    holder.quiet.length = 0;
    holder.slots.free();
    expect([b.slots.could(), a.slots.could()]).toEqual([false, true]);
  });

  test('one told yes that never takes does not hold the slot longer than thirty seconds, however often it asks', () => {
    const { w, holder, a, b } = lined();
    holder.slots.free();
    expect(a.slots.could()).toBe(true);
    for (let s = 1; s <= 29; s++) {
      w.pass(SECOND);
      expect([a.slots.could(), b.slots.could()]).toEqual([true, false]);
    }
    w.pass(SECOND - 1);
    expect([a.slots.could(), b.slots.could()]).toEqual([true, false]);
    w.pass(1);
    expect([b.slots.could(), b.slots.take()]).toEqual([true, true]);
  });

  test('a sleep of an hour empties the line, and nothing hangs after it', () => {
    const { w, holder, a, b } = lined();
    w.pass(3600 * SECOND);
    holder.slots.free();
    const c = w.desk();
    expect([c.slots.could(), c.slots.take()]).toEqual([true, true]);
    expect(b.slots.take()).toBe(false);
    c.slots.free();
    expect([a.slots.take(), b.slots.take()]).toEqual([false, true]);
  });

  test('the order is that of asking, and asking again keeps the place', () => {
    const w = world(1);
    const first = w.desk();
    const second = w.desk();
    const holder = w.desk();
    holder.work();
    // `second` was joined after `first` and asks before it.
    expect([second.slots.take(), first.slots.take(), second.slots.take()]).toEqual([false, false, false]);
    holder.slots.free();
    expect([first.slots.take(), second.slots.take()]).toEqual([false, true]);
  });

  test('one that was served and asks in vain again stands behind those who waited', () => {
    const { a, b, holder } = lined();
    holder.slots.free();
    expect(a.slots.take()).toBe(true);
    // Its next chat.
    expect(a.slots.take()).toBe(false);
    a.slots.free();
    expect([a.slots.take(), b.slots.take()]).toEqual([false, true]);
  });

  test('two free and two in line: one each, and none for a third', () => {
    const w = world(2);
    const holder = w.desk();
    const a = w.desk();
    const b = w.desk();
    const c = w.desk();
    holder.work();
    holder.work();
    expect([a.slots.take(), b.slots.take()]).toEqual([false, false]);
    holder.slots.free();
    holder.slots.free();
    expect([c.slots.could(), c.slots.take()]).toEqual([false, false]);
    expect([b.slots.take(), a.slots.take()]).toEqual([true, true]);
  });

  test('two free and one in line: the other is anybody\'s at once', () => {
    const w = world(2);
    const holder = w.desk();
    const a = w.desk();
    const c = w.desk();
    holder.work();
    holder.work();
    expect(a.slots.take()).toBe(false);
    holder.slots.free();
    holder.slots.free();
    expect([c.slots.could(), c.slots.take()]).toEqual([true, true]);
    expect(a.slots.take()).toBe(true);
  });

  test('an asker that is gone holds nothing up: after its two seconds no further slot is kept for it', () => {
    const w = world(1);
    const holder = w.desk();
    const gone = w.desk();
    const b = w.desk();
    holder.work();
    expect(gone.slots.take()).toBe(false);
    holder.slots.free();
    w.pass(2 * SECOND);
    expect(b.slots.take()).toBe(true);
    w.pass(SECOND);
    b.slots.free();
    expect([holder.slots.could(), holder.slots.take()]).toEqual([true, true]);
  });
});

describe('a slot is free when the process is gone', () => {
  const rest = (): Promise<void> => new Promise((r) => setImmediate(r));

  /** One slot, its copy quiet for a minute and slow to go. */
  function slow() {
    const w = world(1);
    const holder = w.desk(true);
    const b = w.desk();
    const c = w.desk();
    holder.rest();
    w.pass(GIVES_WAY_MS);
    return { w, holder, b, c };
  }

  test('a copy that goes 5 seconds after its end: `take` says no, one copy ends and not one a second, the slot goes to that asker', async () => {
    const { w, holder, b, c } = slow();
    expect([b.slots.take(), holder.ended]).toEqual([false, 1]);
    // Another quiet copy would be there to end.
    holder.quiet.push(0);
    for (let i = 0; i < 5; i++) {
      w.pass(SECOND);
      expect([b.slots.could(), b.slots.take()]).toEqual([false, false]);
    }
    expect(holder.ended).toBe(1);
    holder.leaving[0]!.gone();
    await rest();
    // With nothing left that could give way for a newcomer.
    holder.quiet.length = 0;
    expect([c.slots.could(), c.slots.take()]).toEqual([false, false]);
    expect([b.slots.could(), b.slots.take(), holder.ended]).toEqual([true, true, 1]);
  });

  test('a second in line has its own copy end, and only one', async () => {
    const w = world(2);
    const holder = w.desk(true);
    const b = w.desk();
    const c = w.desk();
    holder.rest();
    holder.rest();
    w.pass(GIVES_WAY_MS);
    expect([b.slots.take(), c.slots.take(), holder.ended]).toEqual([false, false, 2]);
    expect([b.slots.take(), c.slots.take(), holder.ended]).toEqual([false, false, 2]);
  });

  test('one that never goes: that slot stays taken, and the others go on', () => {
    const w = world(2);
    const stuck = w.desk(true);
    const holder = w.desk();
    const b = w.desk();
    const c = w.desk();
    stuck.rest();
    holder.work();
    w.pass(GIVES_WAY_MS);
    expect([b.slots.take(), stuck.ended]).toEqual([false, 1]);
    holder.slots.free();
    expect(b.slots.take()).toBe(true);
    b.slots.free();
    w.pass(3600 * SECOND);
    expect([c.slots.take(), b.slots.take()]).toEqual([true, false]);
  });

  test('one that never goes is on its way for 15 seconds, and then another gives way for the first in line', () => {
    expect(ON_ITS_WAY_MS).toBe(15_000);
    const w = world(3);
    const stuck = w.desk(true);
    const holder = w.desk();
    const b = w.desk();
    stuck.rest();
    w.pass(SECOND);
    holder.rest();
    holder.rest();
    w.pass(GIVES_WAY_MS);
    expect([b.slots.take(), stuck.ended, holder.ended]).toEqual([false, 1, 0]);
    for (let s = 0; s < 14; s++) {
      w.pass(SECOND);
      expect(b.look()).toBe(false);
    }
    w.pass(SECOND - 1);
    expect([b.look(), holder.ended]).toEqual([false, 0]);
    w.pass(1);
    expect([b.look(), holder.ended]).toEqual([true, 1]);
  });

  test('one that has gone is no longer on its way: the next asker has a quiet copy give way', async () => {
    const w = world(2);
    const first = w.desk(true);
    const second = w.desk();
    const b = w.desk();
    const c = w.desk();
    first.rest();
    w.pass(SECOND);
    second.rest();
    w.pass(GIVES_WAY_MS);
    expect(b.slots.take()).toBe(false);
    first.leaving[0]!.gone();
    await rest();
    expect(b.slots.take()).toBe(true);
    expect([c.slots.take(), second.ended]).toEqual([true, 1]);
  });

  test('a `gone` that rejects counts as gone', async () => {
    const { holder, b } = slow();
    expect(b.slots.take()).toBe(false);
    holder.leaving[0]!.fails();
    await rest();
    expect([b.slots.could(), b.slots.take()]).toEqual([true, true]);
  });
});
