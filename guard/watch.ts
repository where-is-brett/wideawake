// The guard's watch state: pure functions that judge each reading of `main` against the signed ledger.
// ok: main is the head and nothing is bent. behind: main is the previous head, once per head, within 60 s of the
// signature. alarm: anything else. Times are integer milliseconds.
import type { LedgerLine } from './ledger.ts';
import type { MainReading } from './main-reader.ts';

export type Status = 'ok' | 'behind' | 'alarm';

/**
 * behindUsed holds only entries for the current head's seq. The seq itself means its one behind window is open;
 * -(seq + 1) means it is closed, which bars any further behind at that seq. A reading at the head that ends an open
 * window, or any alarm reading at that seq, closes it. inAlarm is true exactly while the status is alarm.
 */
export type WatchState = { excursions: number; inAlarm: boolean; behindUsed: Set<number>; githubBehind: number };

export const BEHIND_WINDOW_MS = 60_000;

export function initialWatch(): WatchState {
  return { excursions: 0, inAlarm: false, behindUsed: new Set(), githubBehind: 0 };
}

const closed = (seq: number) => -(seq + 1);

/** The line that made the head: the last line that is not a key line (a key line's `new` is a fingerprint). */
export function headLine(lines: LedgerLine[]): LedgerLine {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (l !== undefined && l.kind !== 'key') return l;
  }
  throw new Error('the ledger has no head line to judge against');
}

export function judge(
  state: WatchState,
  reading: MainReading,
  lines: LedgerLine[],
  now: number,
): { state: WatchState; status: Status } {
  const hl = headLine(lines);
  const used = new Set<number>();
  for (const e of state.behindUsed) if (e === hl.seq || e === closed(hl.seq)) used.add(e);
  const head = hl.new;
  const previous = hl.kind === 'landing' ? hl.old : undefined;
  const open = used.has(hl.seq);
  const wasClosed = used.has(closed(hl.seq));
  const close = () => {
    used.delete(hl.seq);
    used.add(closed(hl.seq));
  };

  let status: Status;
  if (reading.signs.length > 0 || reading.seen === 'unreadable') {
    status = 'alarm';
  } else if (reading.seen === head) {
    status = 'ok';
    if (open) close();
  } else if (previous !== undefined && reading.seen === previous && !wasClosed && now >= hl.time && now - hl.time <= BEHIND_WINDOW_MS) {
    status = 'behind';
    used.add(hl.seq);
  } else {
    status = 'alarm';
  }
  if (status === 'alarm') close();

  let excursions = state.excursions;
  if (status === 'alarm' && !state.inAlarm) excursions += 1;
  return { state: { excursions, inAlarm: status === 'alarm', behindUsed: used, githubBehind: state.githubBehind }, status };
}

/** The fields of the signed status line. */
export function statusFields(
  project: string,
  now: number,
  status: Status,
  lines: LedgerLine[],
  reading: MainReading,
  state: WatchState,
): unknown[] {
  const last = lines[lines.length - 1];
  if (last === undefined) throw new Error('the ledger has no lines');
  return ['guard-status', project, now, status, headLine(lines).new, last.seq, reading.seen, [...reading.signs].sort(), state.excursions, state.githubBehind];
}
