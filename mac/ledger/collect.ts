import { statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { countsOf, eachLine, isMissing, jsonlFiles, listDir, MODELS, modelLabel, Unreadable, type Counts } from '../../format/session-records.ts';

// Reads the session records into counts per piece and per day. Keeps counts, dates, model labels,
// role words and piece names only: no text, path, id or name from a record leaves this file.

export type Role = 'lead' | 'owner' | 'subagent' | 'other';
export const ROLES: Role[] = ['lead', 'owner', 'subagent', 'other'];
export const MODEL_LABELS: string[] = [...MODELS.map(([, l]) => l), 'Other'];
export type Split = Counts;

export interface GitFacts { commits: number; files: number; linesAdded: number; linesRemoved: number; testFiles: number; fixRounds: number | null; reads: number | null }
export interface PieceRow {
  name: string;
  first: string;
  last: string;
  sessions: number;
  subagents: number;
  byModel: Record<string, Split>;
  byRole: Record<Role, Split>;
  git: GitFacts | null;
}
export interface DayRow {
  day: string;
  byModel: Record<string, Split>;
  byRole: Record<Role, Split>;
  // "role|model" for every pair with any tokens.
  byRoleModel: Record<string, Split>;
  sessionWakeups: number;
  emptyWakeups: number;
  agentWakeups: number;
  emptyAgentWakeups: number;
}
export interface Ledger { from: string; to: string; pieces: PieceRow[]; days: DayRow[]; leadSessions: number }
export interface CollectOptions { projectsDir: string; repos: string[]; lead: string; now: Date; days: number; timeZone: string }

// Assistant text under this many characters, with no tool call, makes a wake-up empty.
export const EMPTY_TEXT_LIMIT = 300;
const NAME_RE = /^[a-z0-9][a-z0-9._:/-]{0,79}$/;
const WORKTREES = '/.claude/worktrees/';

const zero = (): Split => ({ input: 0, cachedRead: 0, cacheWrite: 0, output: 0 });
const add = (a: Split, b: Split): void => {
  a.input += b.input;
  a.cachedRead += b.cachedRead;
  a.cacheWrite += b.cacheWrite;
  a.output += b.output;
};
const byModelZero = (): Record<string, Split> => Object.fromEntries(MODEL_LABELS.map((m) => [m, zero()]));
const byRoleZero = (): Record<Role, Split> => ({ lead: zero(), owner: zero(), subagent: zero(), other: zero() });
// A long run of mixed letters and digits reads as a key or id, not a name: left out.
const keyLike = (s: string): boolean => (s.match(/[a-z0-9]{16,}/g) ?? []).some((r) => /[a-z]/.test(r) && /\d/.test(r));
const safeName = (s: string): string => (NAME_RE.test(s) && !keyLike(s) ? s : 'unnamed');
const trimSlash = (p: string): string => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p);
const under = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

export function dayIn(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

function windowDays(now: Date, n: number, timeZone: string): string[] {
  const last = dayIn(now, timeZone);
  const t = Date.parse(`${last}T00:00:00Z`);
  return Array.from({ length: n }, (_, i) => new Date(t - (n - 1 - i) * 86_400_000).toISOString().slice(0, 10));
}

interface Place { piece: string | null; inLead: boolean; inRepo: boolean }

// Where a line belongs, from its cwd and branch only. The cwd is compared, never kept.
function placeOf(cwd: unknown, branch: unknown, repos: string[], lead: string): Place {
  if (typeof cwd !== 'string') return { piece: null, inLead: false, inRepo: false };
  const repo = repos.filter((r) => under(cwd, r)).sort((a, b) => b.length - a.length)[0];
  if (repo === undefined) return { piece: null, inLead: false, inRepo: false };
  const rest = cwd.slice(repo.length);
  if (rest.startsWith(WORKTREES)) {
    const wt = rest.slice(WORKTREES.length).split('/')[0] ?? '';
    const b = typeof branch === 'string' && branch !== '' && branch !== 'HEAD' ? branch.replace(/^piece\//, '') : wt;
    // A branch named "lead" is not the lead's row.
    return { piece: b === 'lead' ? 'branch:lead' : safeName(b), inLead: false, inRepo: true };
  }
  if (repo === lead) return { piece: 'lead', inLead: true, inRepo: true };
  return { piece: safeName(`${basename(repo).toLowerCase()}:main`), inLead: false, inRepo: true };
}

interface Entry extends Split { model: string; role: Role; piece: string | null; day: string; at: number; file: string; sub: boolean }
interface Exchange { key: string; day: string; kind: 'session' | 'agent'; tool: boolean; textLength: number }

// null when a record could not be read for any reason other than "not there".
export function collect(o: CollectOptions): Ledger | null {
  const repos = o.repos.map(trimSlash);
  const lead = trimSlash(o.lead);
  const days = windowDays(o.now, o.days, o.timeZone);
  const inWindow = new Set(days);
  const oldest = Date.parse(`${days[0]}T00:00:00Z`) - 86_400_000;
  const byId = new Map<string, Entry | null>();
  // By the uuid of the line that starts it: a forked session file repeats its parent's lines.
  const exchanges = new Map<string, Exchange>();
  // A copy cut short at the fork point must not hide what the full one holds.
  const keep = (e: Exchange): void => {
    const had = exchanges.get(e.key);
    exchanges.set(e.key, had === undefined ? e : { ...e, tool: had.tool || e.tool, textLength: Math.max(had.textLength, e.textLength) });
  };
  const leadFiles = new Set<string>();

  try {
    for (const f of listDir(o.projectsDir)) {
      if (!f.dir) continue;
      for (const file of jsonlFiles(join(o.projectsDir, f.name))) {
        try {
          if (statSync(file).mtimeMs < oldest) continue;
        } catch (e) {
          if (isMissing(e)) continue;
          throw new Unreadable();
        }
        const sub = file.includes('/subagents/');
        // The role belongs to the transcript: a main transcript whose first record with a cwd is in the lead
        // checkout is the lead's for every record, wherever a record's command ran. null until that record.
        let leads: boolean | null = sub ? false : null;
        let ex: Exchange | null = null;
        eachLine(file, (line) => {
          if (line.trim() === '') return;
          let rec: unknown;
          try {
            rec = JSON.parse(line);
          } catch {
            return;
          }
          if (typeof rec !== 'object' || rec === null) return;
          const r = rec as Record<string, unknown>;
          if (leads === null && typeof r.cwd === 'string') leads = placeOf(r.cwd, undefined, repos, lead).inLead;
          if (typeof r.timestamp !== 'string') return;
          const at = new Date(r.timestamp);
          if (Number.isNaN(at.getTime())) return;
          const day = dayIn(at, o.timeZone);
          const place = placeOf(r.cwd, r.gitBranch, repos, lead);
          const msg = typeof r.message === 'object' && r.message !== null ? (r.message as Record<string, unknown>) : null;
          const content = Array.isArray(msg?.content) ? (msg.content as unknown[]) : [];

          if (r.type === 'user') {
            // A note or task wake-up arrives as an isMeta line with a peer or task origin; other isMeta lines are context inside an exchange.
            const kind = typeof r.origin === 'object' && r.origin !== null ? (r.origin as Record<string, unknown>).kind : undefined;
            const wakeLine = kind === 'peer' || kind === 'task-notification';
            if (sub || (r.isMeta === true && !wakeLine) || 'toolUseResult' in r) return;
            if (content.some((b) => typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'tool_result')) return;
            // A new exchange starts here: the one before it is complete.
            if (ex !== null) keep(ex);
            ex = null;
            if (leads !== true || !inWindow.has(day)) return;
            const origin = typeof r.origin === 'object' && r.origin !== null ? (r.origin as Record<string, unknown>) : null;
            const from = origin?.kind === 'peer' && typeof origin.from === 'string' ? origin.from : null;
            const key = typeof r.uuid === 'string' ? r.uuid : `${file}:${r.timestamp}`;
            if (from !== null && from.startsWith('local_')) ex = { key, day, kind: 'session', tool: false, textLength: 0 };
            else if (from !== null || origin?.kind === 'task-notification') ex = { key, day, kind: 'agent', tool: false, textLength: 0 };
            return;
          }
          if (r.type !== 'assistant' || msg === null) return;
          if (ex !== null) {
            for (const b of content) {
              if (typeof b !== 'object' || b === null) continue;
              const blk = b as Record<string, unknown>;
              if (blk.type === 'tool_use') ex.tool = true;
              else if (blk.type === 'text' && typeof blk.text === 'string') ex.textLength += blk.text.length;
            }
          }
          if (typeof msg.id !== 'string' || typeof msg.usage !== 'object' || msg.usage === null) return;
          const counts = countsOf(msg.usage as Record<string, unknown>);
          const empty = counts.input + counts.cachedRead + counts.cacheWrite + counts.output === 0;
          if (empty || !inWindow.has(day)) {
            byId.set(msg.id, null);
            return;
          }
          // The piece still follows the record's own cwd and branch: the lead's merges and checks here count under this repository.
          const role: Role = sub ? 'subagent' : leads === true ? 'lead' : place.inRepo ? 'owner' : 'other';
          if (role === 'lead') leadFiles.add(file);
          byId.set(msg.id, { ...counts, model: modelLabel(msg.model), role, piece: place.piece, day, at: at.getTime(), file, sub });
        });
        // Set inside the line callback, which the type checker cannot see.
        const last = ex as Exchange | null;
        if (last !== null) keep(last);
      }
    }
  } catch (e) {
    if (e instanceof Unreadable) return null;
    throw e;
  }

  const entries = [...byId.values()].filter((e): e is Entry => e !== null);

  const pieces = new Map<string, PieceRow & { files: Set<string>; subs: Set<string>; firstAt: number; lastAt: number }>();
  for (const e of entries) {
    if (e.piece === null) continue;
    let p = pieces.get(e.piece);
    if (p === undefined) {
      p = { name: e.piece, first: '', last: '', sessions: 0, subagents: 0, byModel: byModelZero(), byRole: byRoleZero(), git: null, files: new Set(), subs: new Set(), firstAt: e.at, lastAt: e.at };
      pieces.set(e.piece, p);
    }
    add(p.byModel[e.model]!, e);
    add(p.byRole[e.role], e);
    (e.sub ? p.subs : p.files).add(e.file);
    p.firstAt = Math.min(p.firstAt, e.at);
    p.lastAt = Math.max(p.lastAt, e.at);
  }

  const dayRows: DayRow[] = days.map((day) => ({ day, byModel: byModelZero(), byRole: byRoleZero(), byRoleModel: {}, sessionWakeups: 0, emptyWakeups: 0, agentWakeups: 0, emptyAgentWakeups: 0 }));
  const dayOf = new Map(dayRows.map((d) => [d.day, d]));
  for (const e of entries) {
    const d = dayOf.get(e.day)!;
    add(d.byModel[e.model]!, e);
    add(d.byRole[e.role], e);
    add((d.byRoleModel[`${e.role}|${e.model}`] ??= zero()), e);
  }
  for (const t of exchanges.values()) {
    const d = dayOf.get(t.day);
    if (d === undefined) continue;
    const isEmpty = !t.tool && t.textLength < EMPTY_TEXT_LIMIT;
    if (t.kind === 'session') {
      d.sessionWakeups += 1;
      if (isEmpty) d.emptyWakeups += 1;
    } else {
      d.agentWakeups += 1;
      if (isEmpty) d.emptyAgentWakeups += 1;
    }
  }

  return {
    from: days[0]!,
    to: days[days.length - 1]!,
    pieces: [...pieces.values()]
      .map(({ files, subs, firstAt, lastAt, ...p }) => ({ ...p, sessions: files.size, subagents: subs.size, first: new Date(firstAt).toISOString(), last: new Date(lastAt).toISOString() }))
      .sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : a.name < b.name ? -1 : 1)),
    days: dayRows,
    leadSessions: [...leadFiles].length,
  };
}
