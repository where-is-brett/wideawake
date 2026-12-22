import type { AnswerStore, SessionRow } from './answers-store.ts';
import type { Settings } from './settings.ts';

/**
 * True when the session's mode is the current one and no later switch was signed. With the off check unset the
 * current mode is on and there is no switch. A time that does not parse is mode.
 */
export async function modeCurrent(answers: AnswerStore, settings: Settings, project: string, live: SessionRow): Promise<boolean> {
  const current = settings.checkOff ? await answers.currentMode(project) : { mode: 'on' as const, switch: null };
  if (current.mode !== live.mode) return false;
  const sessionFrom = Date.parse(live.from);
  if (!Number.isFinite(sessionFrom)) return false;
  if (current.switch !== null) {
    const switchFrom = Date.parse(current.switch.from);
    if (!Number.isFinite(switchFrom) || switchFrom > sessionFrom) return false;
  }
  return true;
}

/** The one session check: live, then (on) before `until` with no grace, then the mode still current. */
export async function sessionVerdict(
  answers: AnswerStore,
  settings: Settings,
  project: string,
  id: string,
  now: number,
): Promise<{ ok: true; row: SessionRow } | { ok: false; reason: 'ended' | 'expired' }> {
  const row = await answers.liveSession(project, id);
  if (row === null) return { ok: false, reason: 'ended' };
  if (row.mode === 'on') {
    const until = Date.parse(row.until);
    if (!Number.isFinite(until) || now >= until) return { ok: false, reason: 'expired' };
  }
  if (!(await modeCurrent(answers, settings, project, row))) return { ok: false, reason: 'ended' };
  return { ok: true, row };
}

export async function sessionStillOpen(answers: AnswerStore, settings: Settings, project: string, id: string, now: number): Promise<boolean> {
  return (await sessionVerdict(answers, settings, project, id, now)).ok;
}
