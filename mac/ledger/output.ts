import { EMPTY_TEXT_LIMIT, MODEL_LABELS, ROLES, type Ledger, type Split } from './collect.ts';

// The CSV and the Markdown summary. Every cell is a count, a date, a fixed label or a piece name.

const SPLITS: (keyof Split)[] = ['input', 'cachedRead', 'cacheWrite', 'output'];
const total = (s: Split): number => s.input + s.cachedRead + s.cacheWrite + s.output;
const n = (v: number): string => v.toLocaleString('en-US');
const blank = (v: number | null | undefined): string => (v === null || v === undefined ? '' : String(v));

export const WAKEUP_MISSES =
  `Read this count as approximate. A wake-up is a lead exchange begun by a note from another session, with no tool call and under ${EMPTY_TEXT_LIMIT} characters of reply. ` +
  `It counts a short real decision (such as "yes, merge") as empty; it counts a long acknowledgement, or an exchange whose only call was a check, as not empty; ` +
  'notes from subagents and background tasks are counted apart, and any session run in the lead\'s checkout counts as the lead.';

export function toCsv(l: Ledger): string {
  const head = [
    'kind', 'key', 'first', 'last', 'sessions', 'subagents',
    ...MODEL_LABELS.flatMap((m) => SPLITS.map((s) => `${m}.${s}`)),
    ...ROLES.flatMap((r) => SPLITS.map((s) => `${r}.${s}`)),
    'commits', 'files', 'linesAdded', 'linesRemoved', 'testFiles', 'fixRounds', 'reads',
    'sessionWakeups', 'emptyWakeups', 'agentWakeups', 'emptyAgentWakeups',
  ];
  const tokens = (byModel: Record<string, Split>, byRole: Record<string, Split>): string[] => [
    ...MODEL_LABELS.flatMap((m) => SPLITS.map((s) => String(byModel[m]![s]))),
    ...ROLES.flatMap((r) => SPLITS.map((s) => String(byRole[r]![s]))),
  ];
  const rows = [head.join(',')];
  for (const p of l.pieces) {
    const g = p.git;
    rows.push(
      [
        'piece', p.name, p.first, p.last, String(p.sessions), String(p.subagents),
        ...tokens(p.byModel, p.byRole),
        blank(g?.commits), blank(g?.files), blank(g?.linesAdded), blank(g?.linesRemoved), blank(g?.testFiles), blank(g?.fixRounds), blank(g?.reads),
        '', '', '', '',
      ].join(','),
    );
  }
  for (const d of l.days) {
    rows.push(
      [
        'day', d.day, '', '', '', '',
        ...tokens(d.byModel, d.byRole),
        '', '', '', '', '', '', '',
        String(d.sessionWakeups), String(d.emptyWakeups), String(d.agentWakeups), String(d.emptyAgentWakeups),
      ].join(','),
    );
  }
  return rows.join('\n') + '\n';
}

export function toSummary(l: Ledger): string {
  const out: string[] = [`# Usage ledger, ${l.from} to ${l.to}`, '', `${l.to} is today, so far.`, ''];
  const newest = [...l.days].reverse();

  out.push('## Tokens by day, role and model', '', '| Day | Role | Model | Input | Cached read | Cache write | Output | All |', '|---|---|---|--:|--:|--:|--:|--:|');
  for (const d of newest) {
    let any = false;
    for (const r of ROLES) {
      for (const m of MODEL_LABELS) {
        const s = d.byRoleModel[`${r}|${m}`];
        if (s === undefined || total(s) === 0) continue;
        any = true;
        out.push(`| ${d.day} | ${r} | ${m} | ${n(s.input)} | ${n(s.cachedRead)} | ${n(s.cacheWrite)} | ${n(s.output)} | ${n(total(s))} |`);
      }
    }
    if (!any) out.push(`| ${d.day} | none | | 0 | 0 | 0 | 0 | 0 |`);
  }
  out.push('', `Sessions counted as the lead (run in the lead's checkout): ${l.leadSessions}.`, '');

  out.push('## Empty wake-ups', '', '| Day | Notes from sessions | Empty | Notes from subagents and tasks | Empty |', '|---|--:|--:|--:|--:|');
  for (const d of newest) out.push(`| ${d.day} | ${d.sessionWakeups} | ${d.emptyWakeups} | ${d.agentWakeups} | ${d.emptyAgentWakeups} |`);
  out.push('', WAKEUP_MISSES, '');

  out.push(
    '## Pieces',
    '',
    '| Piece | First | Last | Sessions | Subagents | Output | All tokens | Commits | Files | Lines + | Lines − | Test files | Fix rounds | Reads |',
    '|---|---|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|',
  );
  for (const p of l.pieces) {
    const all = Object.values(p.byRole).reduce((a, s) => a + total(s), 0);
    const outTok = Object.values(p.byRole).reduce((a, s) => a + s.output, 0);
    const g = p.git;
    out.push(
      `| ${p.name} | ${p.first.slice(0, 16).replace('T', ' ')} | ${p.last.slice(0, 16).replace('T', ' ')} | ${p.sessions} | ${p.subagents} | ${n(outTok)} | ${n(all)} | ${blank(g?.commits)} | ${blank(g?.files)} | ${blank(g?.linesAdded)} | ${blank(g?.linesRemoved)} | ${blank(g?.testFiles)} | ${blank(g?.fixRounds)} | ${blank(g?.reads)} |`,
    );
  }
  out.push('', 'Times are UTC. Blank git cells: no branch, or no record of where it started. Blank rounds and reads: not stated in so many words.', '');
  return out.join('\n');
}
