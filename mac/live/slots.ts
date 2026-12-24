// How many copies run at once, over all projects. Each desk has its own `Slots`. There is one line for all desks, and a
// quiet copy gives way. Nothing here reads a clock of its own: what a time has run out is seen when somebody asks.

import type { Desk, Slots } from './desk-ports.ts';

/** How long a copy must have been quiet to give way. */
export const GIVES_WAY_MS = 60_000;
/** For how long after its copy was ended a slot counts as on its way. It stays taken until the process is gone. */
export const ON_ITS_WAY_MS = 15_000;
/** A desk in line that has not asked for this long is out. */
const SILENT_OUT_MS = 2_000;
/**
 * How long a desk told yes has to take: longer than a slow fetch needs. One that no longer wants its slot stops asking,
 * and is out sooner.
 */
const YES_KEPT_MS = 30_000;

type Its = Pick<Desk, 'quietFor' | 'giveWay'>;
/** A desk in line. `told`: since when it has been told yes. */
interface Place { its: Its; asked: number; told: number | null }

export function slotsOf(max: number, ticks: () => number): (its: Its) => Slots {
  const desks: Its[] = [];
  let line: Place[] = [];
  /** Slots that are not free. */
  let taken = 0;
  /** Of these, those whose copy has been ended and is not yet gone: since when. */
  const going = new Set<{ since: number }>();

  function onItsWay(): number {
    const now = ticks();
    return [...going].filter((g) => now - g.since < ON_ITS_WAY_MS).length;
  }

  function dropSilent(): void {
    const now = ticks();
    line = line.filter((p) => now - p.asked < SILENT_OUT_MS && (p.told === null || now - p.told < YES_KEPT_MS));
  }

  /** The desk with the longest quiet copy, if that one has been quiet long enough. */
  function longestQuiet(): Its | null {
    let found: Its | null = null;
    let longest = GIVES_WAY_MS - 1;
    for (const its of desks) {
      const quiet = its.quietFor();
      if (quiet !== null && quiet > longest) [found, longest] = [its, quiet];
    }
    return found;
  }

  return (its) => {
    desks.push(its);
    /** How many stand before this desk. */
    const before = (): number => {
      const at = line.findIndex((p) => p.its === its);
      return at < 0 ? line.length : at;
    };
    /** Notes that this desk asked. It gets a place with its first no. */
    function asked(yes: boolean): void {
      const now = ticks();
      let place = line.find((p) => p.its === its);
      if (place === undefined) {
        if (yes) return;
        line.push((place = { its, asked: now, told: null }));
      }
      place.asked = now;
      place.told = yes ? (place.told ?? now) : null;
    }

    return {
      could() {
        dropSilent();
        const at = before();
        const free = max - taken;
        // A quiet copy is for the one desk that neither a free slot nor one on its way will serve.
        const yes = at < free || (at === free + onItsWay() && longestQuiet() !== null);
        asked(yes);
        return yes;
      },
      take() {
        dropSilent();
        const at = before();
        if (at === max - taken + onItsWay()) longestQuiet()?.giveWay();
        // Read anew: the copy that gave way may be gone already.
        if (at < max - taken) {
          taken++;
          line = line.filter((p) => p.its !== its);
          return true;
        }
        asked(false);
        return false;
      },
      free(gone) {
        if (!gone) {
          taken--;
          return;
        }
        const its = { since: ticks() };
        going.add(its);
        const done = (): void => {
          going.delete(its);
          taken--;
        };
        // One that cannot say is taken to be gone.
        gone.then(done, done);
      },
    };
  };
}
