import type { D1Like } from './store.ts';

export type Which = 'mac' | 'page' | 'both';
export type WakeState = 'on' | 'off' | 'unloaded' | 'missing' | 'unknown';

const BUMP =
  'INSERT INTO pulse (project, mac_seq, page_seq) VALUES (?, ?, ?) ON CONFLICT(project) DO UPDATE SET mac_seq = mac_seq + excluded.mac_seq, page_seq = page_seq + excluded.page_seq';
const SEEN =
  'INSERT INTO pulse (project, mac_seen_at, wake) VALUES (?, ?, ?) ON CONFLICT(project) DO UPDATE SET mac_seen_at = excluded.mac_seen_at, wake = excluded.wake';
const READ_MAC = 'SELECT mac_seq FROM pulse WHERE project = ?';
const READ_PAGE = 'SELECT page_seq FROM pulse WHERE project = ?';
const READ_SEEN = 'SELECT mac_seen_at, wake FROM pulse WHERE project = ?';

export function wakeOf(v: unknown): WakeState {
  return v === 'on' || v === 'off' || v === 'unloaded' || v === 'missing' ? v : 'unknown';
}

// One upsert, after the write it follows. Never throws; the log carries no values.
export async function bump(db: D1Like, project: string, which: Which): Promise<void> {
  try {
    const mac = which === 'mac' || which === 'both' ? 1 : 0;
    const page = which === 'page' || which === 'both' ? 1 : 0;
    await db.prepare(BUMP).bind(project, mac, page).run();
  } catch {
    try {
      console.error('pulse: bump failed');
    } catch {
      // nothing more to do
    }
  }
}

export async function readSeq(
  db: D1Like,
  project: string,
  which: 'mac' | 'page',
): Promise<{ ok: true; seq: number } | { ok: false; missing: boolean }> {
  try {
    const row = await db.prepare(which === 'mac' ? READ_MAC : READ_PAGE).bind(project).first<Record<string, unknown>>();
    if (row === null || row === undefined) return { ok: true, seq: 0 };
    const v = row[which === 'mac' ? 'mac_seq' : 'page_seq'];
    if (typeof v !== 'number' || !Number.isFinite(v)) return { ok: false, missing: false };
    return { ok: true, seq: v };
  } catch (e) {
    let missing = false;
    try {
      missing = /no such table: pulse\b/.test(String((e as { message?: unknown } | null)?.message ?? e));
    } catch {
      missing = false;
    }
    return { ok: false, missing };
  }
}

export async function markSeen(db: D1Like, project: string, at: string, wake: WakeState): Promise<void> {
  try {
    await db.prepare(SEEN).bind(project, at, wake).run();
  } catch {
    try {
      console.error('pulse: markSeen failed');
    } catch {
      // nothing more to do
    }
  }
}

export async function macSeen(db: D1Like, project: string): Promise<{ seenAt: string; wake: WakeState } | null> {
  try {
    const row = await db.prepare(READ_SEEN).bind(project).first<{ mac_seen_at: unknown; wake: unknown }>();
    if (!row || typeof row.mac_seen_at !== 'string') return null;
    return { seenAt: row.mac_seen_at, wake: wakeOf(row.wake) };
  } catch {
    return null;
  }
}

export interface HoldOptions {
  deadlineMs: number;
  checkMs: number;
  maxChecks: number;
  now(): number;
  sleep(ms: number): Promise<void>;
  check(): Promise<'changed' | 'same' | 'error'>;
  budget(): boolean;
}

// The shared check loop: a check at once, then one every checkMs, until the deadline (a span from the first
// now()) or maxChecks, stopping before any check when the budget is spent.
export async function holdUntil(o: HoldOptions): Promise<'changed' | 'timeout' | 'error' | 'budget'> {
  const start = o.now();
  let done = 0;
  for (;;) {
    if (!o.budget()) return 'budget';
    const r = await o.check();
    done++;
    if (r === 'changed') return 'changed';
    if (r === 'error') return 'error';
    if (done >= o.maxChecks) return 'timeout';
    const remaining = o.deadlineMs - (o.now() - start);
    if (remaining <= 0) return 'timeout';
    await o.sleep(Math.min(o.checkMs, remaining));
  }
}
