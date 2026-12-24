import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collect, type Ledger } from './collect.ts';
import { gitFacts } from './git.ts';
import { toCsv, toSummary, WAKEUP_MISSES } from './output.ts';
import { runLedger } from './run.ts';

// Made-up records only. Paths under /w are strings compared, never opened.
const REPO = '/w/proj';
const LEAD = '/w/lead';
const NOW = new Date('2026-12-08T12:00:00Z');
const TZ = 'UTC';
const U = (i: number, c: number, w: number, o: number) => ({ input_tokens: i, cache_read_input_tokens: c, cache_creation_input_tokens: w, output_tokens: o });

type Line = Record<string, unknown>;
const asst = (o: { id: string; at: string; cwd: string; branch?: string; model?: string; usage?: object; content?: unknown[] }): Line => ({
  type: 'assistant',
  timestamp: o.at,
  cwd: o.cwd,
  ...(o.branch === undefined ? {} : { gitBranch: o.branch }),
  sessionId: 's',
  message: { id: o.id, model: o.model ?? 'made-up-opus-model', usage: o.usage ?? U(1, 2, 3, 4), content: o.content ?? [] },
});
const user = (o: { at: string; cwd: string; from?: string; task?: boolean; meta?: boolean; text?: string; toolResult?: boolean; uuid?: string }): Line => ({
  type: 'user',
  ...(o.uuid === undefined ? {} : { uuid: o.uuid }),
  timestamp: o.at,
  cwd: o.cwd,
  // As in real records, a note or task wake-up line is marked isMeta and carries its origin.
  ...(o.from === undefined ? {} : { isMeta: true, origin: { kind: 'peer', from: o.from } }),
  ...(o.task ? { isMeta: true, origin: { kind: 'task-notification' } } : {}),
  ...(o.meta ? { isMeta: true } : {}),
  ...(o.toolResult ? { toolUseResult: {} } : {}),
  message: { role: 'user', content: o.toolResult ? [{ type: 'tool_result', content: 'x' }] : (o.text ?? 'note') },
});
const text = (s: string) => ({ type: 'text', text: s });
const tool = (input: object = {}) => ({ type: 'tool_use', name: 'Bash', input });

let projects: string;
beforeEach(() => {
  projects = mkdtempSync(join(tmpdir(), 'ledger-projects-'));
});
function file(rel: string, lines: Line[]): void {
  const p = join(projects, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}
const run = (repos = [REPO, LEAD], days = 14): Ledger => collect({ projectsDir: projects, repos, lead: LEAD, now: NOW, days, timeZone: TZ })!;
const piece = (l: Ledger, name: string) => l.pieces.find((p) => p.name === name);
const day = (l: Ledger, d: string) => l.days.find((x) => x.day === d)!;
const zero = { input: 0, cachedRead: 0, cacheWrite: 0, output: 0 };

describe('where each line is counted', () => {
  it('a worktree line goes to its branch with piece/ taken off, as owner, with the exact four-way split', () => {
    file('f/a.jsonl', [asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd: `${REPO}/.claude/worktrees/wt-one`, branch: 'piece/alpha', usage: U(10, 200, 30, 4) })]);
    const p = piece(run(), 'alpha')!;
    expect(p.byModel['Opus']).toEqual({ input: 10, cachedRead: 200, cacheWrite: 30, output: 4 });
    expect(p.byRole.owner).toEqual({ input: 10, cachedRead: 200, cacheWrite: 30, output: 4 });
    expect(p.byRole.lead).toEqual(zero);
    expect(p.first).toBe('2026-12-08T01:00:00.000Z');
    expect(p.last).toBe('2026-12-08T01:00:00.000Z');
  });

  it('with no branch the worktree name is the piece; another branch keeps its whole name; a deeper cwd still counts', () => {
    file('f/a.jsonl', [
      asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd: `${REPO}/.claude/worktrees/wt-one` }),
      asst({ id: 'm2', at: '2026-12-08T01:00:00Z', cwd: `${REPO}/.claude/worktrees/wt-two/site`, branch: 'track/beta' }),
    ]);
    const l = run();
    expect(piece(l, 'wt-one')).toBeDefined();
    expect(piece(l, 'track/beta')).toBeDefined();
  });

  it('a session started in a main checkout but working in a worktree is counted by its line, not its folder', () => {
    file('-w-lead/a.jsonl', [asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd: `${REPO}/.claude/worktrees/wt`, branch: 'piece/gamma' })]);
    const l = run();
    expect(piece(l, 'gamma')!.byRole.owner.output).toBe(4);
    expect(piece(l, 'lead')).toBeUndefined();
  });

  it('the lead checkout is its own row "lead"; its subagents stay there as subagent', () => {
    file('f/lead1.jsonl', [asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd: LEAD, branch: 'main' })]);
    file('f/lead1/subagents/agent-a1.jsonl', [asst({ id: 'm2', at: '2026-12-08T02:00:00Z', cwd: LEAD, branch: 'main', model: 'made-up-sonnet-model' })]);
    const p = piece(run(), 'lead')!;
    expect(p.byRole.lead.output).toBe(4);
    expect(p.byRole.subagent.output).toBe(4);
    expect(p.byModel['Sonnet']!.output).toBe(4);
    expect(p.sessions).toBe(1);
    expect(p.subagents).toBe(1);
  });

  it('the main checkout of another listed repo is "<folder>:main", as owner', () => {
    file('f/a.jsonl', [asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd: `${REPO}/site`, branch: 'main' })]);
    expect(piece(run(), 'proj:main')!.byRole.owner.output).toBe(4);
  });

  it('a line outside the listed repos is no piece, and counts in the day as other', () => {
    file('f/a.jsonl', [asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd: '/w/elsewhere' })]);
    const l = run();
    expect(l.pieces).toEqual([]);
    expect(day(l, '2026-12-08').byRole.other.output).toBe(4);
    expect(day(l, '2026-12-08').byRoleModel['other|Opus']!.output).toBe(4);
  });

  it('a name outside the allowed characters becomes "unnamed"', () => {
    file('f/a.jsonl', [asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd: `${REPO}/.claude/worktrees/wt`, branch: 'piece/Bad Name!' })]);
    const l = run();
    expect(l.pieces.map((p) => p.name)).toEqual(['unnamed']);
  });

  it('a repo path is matched whole: /w/projector is not under /w/proj', () => {
    file('f/a.jsonl', [asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd: '/w/projector/.claude/worktrees/wt', branch: 'piece/x' })]);
    expect(run().pieces).toEqual([]);
  });
});

describe('names that are not names', () => {
  it('a branch or worktree name with a long run of mixed letters and digits is "unnamed"; a short hash suffix is kept', () => {
    file('f/a.jsonl', [
      asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd: `${REPO}/.claude/worktrees/wt`, branch: 'piece/sk-live-9fq2xlp7rt4vw8zb3nc6' }),
      asst({ id: 'm2', at: '2026-12-08T01:00:00Z', cwd: `${REPO}/.claude/worktrees/ab12cd34ef56gh78ij90` }),
      asst({ id: 'm3', at: '2026-12-08T01:00:00Z', cwd: `${REPO}/.claude/worktrees/some-name-0a1b2c` }),
    ]);
    expect(run().pieces.map((p) => p.name).sort()).toEqual(['some-name-0a1b2c', 'unnamed']);
  });

  it('a branch named "lead" in a worktree is not the lead\'s row', () => {
    file('f/a.jsonl', [asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd: `${REPO}/.claude/worktrees/wt`, branch: 'lead' })]);
    const l = run();
    expect(piece(l, 'lead')).toBeUndefined();
    expect(piece(l, 'branch:lead')!.byRole.owner.output).toBe(4);
  });
});

describe('the role belongs to the transcript, the piece to the line', () => {
  const at = (m: number) => `2026-12-08T03:${String(m).padStart(2, '0')}:00Z`;

  it('a transcript that starts in the lead checkout is the lead\'s for every line, wherever a line ran', () => {
    file('-w-lead/l.jsonl', [
      // Lines with no cwd come first in real transcripts (titles, snapshots); the first record with a cwd decides.
      { type: 'summary', summary: 'x' },
      { type: 'custom-title', customTitle: 'x', sessionId: 's' },
      user({ at: at(0), cwd: LEAD, text: 'start' }),
      asst({ id: 'm1', at: at(1), cwd: LEAD, model: 'made-up-fable-model', usage: U(1, 10, 0, 2) }),
      asst({ id: 'm2', at: at(2), cwd: `${REPO}/site`, branch: 'main', model: 'made-up-fable-model', usage: U(1, 100, 0, 3) }),
      asst({ id: 'm3', at: at(3), cwd: `${REPO}/.claude/worktrees/wt`, branch: 'piece/merge-me', model: 'made-up-fable-model', usage: U(1, 1000, 0, 5) }),
      asst({ id: 'm4', at: at(4), cwd: '/w/elsewhere', model: 'made-up-fable-model', usage: U(1, 10000, 0, 7) }),
    ]);
    const l = run();
    const d = day(l, '2026-12-08');
    expect(d.byRole.lead).toEqual({ input: 4, cachedRead: 11110, cacheWrite: 0, output: 17 });
    expect(d.byRole.owner).toEqual(zero);
    expect(d.byRole.other).toEqual(zero);
    expect(d.byRoleModel['lead|Fable']!.output).toBe(17);
    expect(d.byRoleModel['owner|Fable']).toBeUndefined();
    // The piece follows the line: the lead's merges and checks here count under this repository's pieces.
    expect(piece(l, 'lead')!.byRole.lead.output).toBe(2);
    expect(piece(l, 'proj:main')!.byRole).toMatchObject({ lead: { output: 3 }, owner: zero });
    expect(piece(l, 'merge-me')!.byRole).toMatchObject({ lead: { output: 5 }, owner: zero });
    expect(l.leadSessions).toBe(1);
  });

  it('a transcript that starts elsewhere is not the lead\'s, even for a line run in the lead checkout', () => {
    file('-w-proj/o.jsonl', [
      asst({ id: 'm1', at: at(1), cwd: `${REPO}/.claude/worktrees/wt`, branch: 'piece/alpha' }),
      asst({ id: 'm2', at: at(2), cwd: LEAD, branch: 'main' }),
    ]);
    const l = run();
    expect(day(l, '2026-12-08').byRole.lead).toEqual(zero);
    expect(day(l, '2026-12-08').byRole.owner.output).toBe(8);
    expect(l.leadSessions).toBe(0);
  });

  it('the lead\'s wake-ups count whatever folder its line ran in; its subagents stay subagents', () => {
    file('-w-lead/l.jsonl', [
      user({ at: at(0), cwd: LEAD, text: 'start' }),
      asst({ id: 'm1', at: at(1), cwd: LEAD, content: [tool()] }),
      user({ at: at(2), cwd: `${REPO}/site`, from: 'local_abc' }),
      asst({ id: 'm2', at: at(3), cwd: `${REPO}/site`, content: [text('ok')] }),
    ]);
    file('-w-lead/l/subagents/agent-s.jsonl', [asst({ id: 'm3', at: at(4), cwd: `${REPO}/site` })]);
    const d = day(run(), '2026-12-08');
    expect(d.sessionWakeups).toBe(1);
    expect(d.emptyWakeups).toBe(1);
    expect(d.byRole.subagent.output).toBe(4);
  });
});

describe('counting', () => {
  it('the last line per message id wins; sessions and subagents are distinct files', () => {
    const cwd = `${REPO}/.claude/worktrees/wt`;
    file('f/s1.jsonl', [asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd, branch: 'piece/a', usage: U(1, 0, 0, 1) }), asst({ id: 'm1', at: '2026-12-08T01:00:01Z', cwd, branch: 'piece/a', usage: U(5, 0, 0, 7) })]);
    file('f/s2.jsonl', [asst({ id: 'm2', at: '2026-12-08T03:00:00Z', cwd, branch: 'piece/a' })]);
    file('f/s2/subagents/agent-x.jsonl', [asst({ id: 'm3', at: '2026-12-08T04:00:00Z', cwd, branch: 'piece/a' })]);
    file('f/s2/subagents/agent-y.jsonl', [asst({ id: 'm4', at: '2026-12-08T05:00:00Z', cwd, branch: 'piece/a' })]);
    const p = piece(run(), 'a')!;
    expect(p.byRole.owner).toEqual({ input: 6, cachedRead: 2, cacheWrite: 3, output: 11 });
    expect(p.byRole.subagent.output).toBe(8);
    expect(p.sessions).toBe(2);
    expect(p.subagents).toBe(2);
    expect(p.first).toBe('2026-12-08T01:00:01.000Z');
    expect(p.last).toBe('2026-12-08T05:00:00.000Z');
  });

  it('model labels are only the five words', () => {
    const cwd = `${REPO}/.claude/worktrees/wt`;
    file('f/a.jsonl', [
      asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd, branch: 'piece/a', model: 'made-up-haiku-model' }),
      asst({ id: 'm2', at: '2026-12-08T01:00:00Z', cwd, branch: 'piece/a', model: 'some-other-model-zz' }),
    ]);
    const p = piece(run(), 'a')!;
    expect(Object.keys(p.byModel).sort()).toEqual(['Fable', 'Haiku', 'Opus', 'Other', 'Sonnet']);
    expect(p.byModel['Haiku']!.output).toBe(4);
    expect(p.byModel['Other']!.output).toBe(4);
  });

  it('the window is the last N days in the zone, every day listed, older lines left out', () => {
    const cwd = `${REPO}/.claude/worktrees/wt`;
    file('f/a.jsonl', [
      asst({ id: 'm1', at: '2026-11-25T00:00:00Z', cwd, branch: 'piece/a' }),
      asst({ id: 'm2', at: '2026-11-24T23:59:59Z', cwd, branch: 'piece/a' }),
      asst({ id: 'm3', at: '2026-12-08T23:59:59Z', cwd, branch: 'piece/a' }),
    ]);
    const l = run();
    expect(l.days.map((d) => d.day)).toEqual(Array.from({ length: 14 }, (_, i) => new Date(Date.UTC(2026, 10, 25 + i)).toISOString().slice(0, 10)));
    expect(l.from).toBe('2026-11-25');
    expect(l.to).toBe('2026-12-08');
    expect(piece(l, 'a')!.byRole.owner.output).toBe(8);
    expect(day(l, '2026-11-25').byRole.owner.output).toBe(4);
  });

  it('days follow the given time zone', () => {
    file('f/a.jsonl', [asst({ id: 'm1', at: '2026-12-07T14:30:00Z', cwd: '/w/elsewhere' })]);
    const l = collect({ projectsDir: projects, repos: [REPO], lead: LEAD, now: NOW, days: 14, timeZone: 'Pacific/Auckland' })!;
    expect(l.days.find((d) => d.day === '2026-12-08')!.byRole.other.output).toBe(4);
  });

  it('counts the lead main sessions', () => {
    file('f/l1.jsonl', [asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd: LEAD })]);
    file('f/l2.jsonl', [asst({ id: 'm2', at: '2026-12-08T01:00:00Z', cwd: LEAD })]);
    file('f/l2/subagents/agent-z.jsonl', [asst({ id: 'm3', at: '2026-12-08T01:00:00Z', cwd: LEAD })]);
    expect(run().leadSessions).toBe(2);
  });
});

describe('empty wake-ups', () => {
  const at = (m: number) => `2026-12-08T02:${String(m).padStart(2, '0')}:00Z`;
  const note = (m: number, from = 'local_abc') => user({ at: at(m), cwd: LEAD, from });

  it('a lead exchange begun by a note from another session, with no tool call and under 300 characters, is empty', () => {
    file('f/l.jsonl', [
      note(0),
      asst({ id: 'a1', at: at(1), cwd: LEAD, content: [text('x'.repeat(299))] }),
      note(2),
      asst({ id: 'a2', at: at(3), cwd: LEAD, content: [text('x'.repeat(150))] }),
      asst({ id: 'a3', at: at(3), cwd: LEAD, content: [text('x'.repeat(150))] }),
      note(4),
      user({ at: at(4), cwd: LEAD, meta: true, text: 'injected context, not a new exchange' }),
      asst({ id: 'a4', at: at(5), cwd: LEAD, content: [tool()] }),
      user({ at: at(5), cwd: LEAD, toolResult: true }),
      asst({ id: 'a5', at: at(6), cwd: LEAD, content: [text('ok')] }),
      note(7),
    ]);
    const d = day(run(), '2026-12-08');
    expect(d.sessionWakeups).toBe(4);
    expect(d.emptyWakeups).toBe(2);
  });

  it('a note from a subagent or a task counts apart, under the same rule; an exchange a person began counts in neither', () => {
    file('f/l.jsonl', [
      note(0, 'a1b2c3'),
      asst({ id: 'a1', at: at(1), cwd: LEAD, content: [text('ok')] }),
      user({ at: at(2), cwd: LEAD, task: true }),
      asst({ id: 'a2', at: at(3), cwd: LEAD, content: [tool()] }),
      user({ at: at(4), cwd: LEAD, text: 'hello' }),
      asst({ id: 'a3', at: at(5), cwd: LEAD, content: [text('ok')] }),
    ]);
    const d = day(run(), '2026-12-08');
    expect(d.sessionWakeups).toBe(0);
    expect(d.emptyWakeups).toBe(0);
    expect(d.agentWakeups).toBe(2);
    expect(d.emptyAgentWakeups).toBe(1);
  });

  it('a forked session file repeating its parent\'s lines does not count the same wake-up twice', () => {
    const lines = [user({ at: at(0), cwd: LEAD, from: 'local_abc', uuid: 'u-1' }), asst({ id: 'a1', at: at(1), cwd: LEAD, content: [text('ok')] })];
    file('f/parent.jsonl', lines);
    file('f/fork.jsonl', lines);
    const d = day(run(), '2026-12-08');
    expect(d.sessionWakeups).toBe(1);
    expect(d.emptyWakeups).toBe(1);
  });

  it('an isMeta line with another kind of origin stays inside the exchange', () => {
    file('f/l.jsonl', [
      note(0),
      { ...user({ at: at(1), cwd: LEAD, meta: true }), origin: { kind: 'other' } },
      asst({ id: 'a1', at: at(2), cwd: LEAD, content: [tool()] }),
    ]);
    const d = day(run(), '2026-12-08');
    expect(d.sessionWakeups).toBe(1);
    expect(d.emptyWakeups).toBe(0);
  });

  it('a fork cut short mid-exchange does not hide the parent\'s tool call', () => {
    const start = user({ at: at(0), cwd: LEAD, from: 'local_abc', uuid: 'u-9' });
    file('f/a-parent.jsonl', [start, asst({ id: 'a1', at: at(1), cwd: LEAD, content: [tool()] })]);
    file('f/b-fork.jsonl', [start]);
    expect(day(run(), '2026-12-08').emptyWakeups).toBe(0);
  });

  it('only the lead main session counts: not an owner, not a subagent file', () => {
    const cwd = `${REPO}/.claude/worktrees/wt`;
    file('f/o.jsonl', [user({ at: at(0), cwd, from: 'local_x' }), asst({ id: 'a1', at: at(1), cwd, content: [text('ok')] })]);
    file('f/l/subagents/agent-q.jsonl', [note(0), asst({ id: 'a2', at: at(1), cwd: LEAD, content: [text('ok')] })]);
    const d = day(run(), '2026-12-08');
    expect(d.sessionWakeups).toBe(0);
    expect(d.emptyWakeups).toBe(0);
  });
});

// A real temp repo: branches, a merge from main, and a Rulings commit.
function gitRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'ledger-repo-'));
  const g = (...a: string[]) =>
    execFileSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { env: { PATH: '/usr/bin:/bin' } }).toString();
  g('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'base.txt'), 'a\n');
  g('add', 'base.txt');
  g('commit', '-q', '-m', 'base');
  g('checkout', '-q', '-b', 'piece/gamma');
  writeFileSync(join(repo, 'b.ts'), 'x\ny\n');
  writeFileSync(join(repo, 'b.test.ts'), 'x\n');
  g('add', 'b.ts', 'b.test.ts');
  g('commit', '-q', '-m', 'one');
  g('checkout', '-q', 'main');
  writeFileSync(join(repo, 'main.txt'), 'm\nm\nm\n');
  g('add', 'main.txt');
  g('commit', '-q', '-m', 'main moves');
  g('checkout', '-q', 'piece/gamma');
  g('merge', '-q', '--no-edit', 'main');
  writeFileSync(join(repo, 'b.ts'), 'x\n');
  g('add', 'b.ts');
  g('commit', '-q', '-m', 'two');
  g('commit', '-q', '--allow-empty', '-m', 'Rulings: gamma', '-m', 'Two fix rounds, then one fresh Opus read.');
  g('checkout', '-q', '-b', 'piece/delta', 'main');
  writeFileSync(join(repo, 'd.ts'), 'd\n');
  g('add', 'd.ts');
  g('commit', '-q', '-m', 'only');
  g('commit', '-q', '--allow-empty', '-m', 'Rulings: delta', '-m', 'Reviewed and merged.');
  return repo;
}

describe('git facts', () => {
  it('counts the piece\'s own commits, files, lines and test files, and the stated rounds and reads', () => {
    const repo = gitRepo();
    expect(gitFacts([repo], 'gamma')).toEqual({ commits: 3, files: 2, linesAdded: 3, linesRemoved: 1, testFiles: 1, fixRounds: 2, reads: 1 });
  });

  it('leaves rounds and reads blank where not stated, and all git blank for a piece with no branch', () => {
    const repo = gitRepo();
    expect(gitFacts([repo], 'delta')).toEqual({ commits: 2, files: 1, linesAdded: 1, linesRemoved: 0, testFiles: 0, fixRounds: null, reads: null });
    expect(gitFacts([repo], 'no-such-piece')).toBeNull();
    expect(gitFacts([repo], 'lead')).toBeNull();
  });

  it('reads a stated number from the piece\'s build note when the Rulings commit states none', () => {
    const repo = gitRepo();
    const g = (...a: string[]) => execFileSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { env: { PATH: '/usr/bin:/bin' } });
    mkdirSync(join(repo, 'docs', 'build-notes'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'build-notes', '2026-12-08-delta-build.md'), 'It took 3 fix rounds and 2 hostile reads.\n');
    g('add', 'docs');
    g('commit', '-q', '-m', 'note');
    expect(gitFacts([repo], 'delta')).toMatchObject({ fixRounds: 3, reads: 2 });
  });
});

describe('stated numbers are counts, not labels', () => {
  const commitOn = (repo: string, ...a: string[]) => execFileSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { env: { PATH: '/usr/bin:/bin' } });

  it('"Task 3 fix round 1" and "one read-only test run" state nothing', () => {
    const repo = gitRepo();
    commitOn(repo, 'commit', '-q', '--allow-empty', '-m', 'Rulings: delta', '-m', 'Task 3 fix round 1 closed it; one read-only test run; round 2 fix rounds aside.');
    expect(gitFacts([repo], 'delta')).toMatchObject({ fixRounds: null, reads: null });
  });

  it('only the piece\'s own build note is read, not one whose name merely starts the same', () => {
    const repo = gitRepo();
    mkdirSync(join(repo, 'docs', 'build-notes'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'build-notes', '2026-12-08-delta-2-build.md'), '9 fix rounds and 9 reads.\n');
    writeFileSync(join(repo, 'docs', 'build-notes', '2026-12-08-delta.md'), 'four fix rounds, two fresh Opus reads.\n');
    commitOn(repo, 'add', 'docs');
    commitOn(repo, 'commit', '-q', '-m', 'notes');
    expect(gitFacts([repo], 'delta')).toMatchObject({ fixRounds: 4, reads: 2 });
  });

  it('a test file deleted on the branch is not counted; a renamed test file counts its old path and new one', () => {
    const repo = gitRepo();
    commitOn(repo, 'checkout', '-q', 'main');
    writeFileSync(join(repo, 'k.test.ts'), 'k\n');
    writeFileSync(join(repo, 'm.test.ts'), 'm\n');
    commitOn(repo, 'add', 'k.test.ts', 'm.test.ts');
    commitOn(repo, 'commit', '-q', '-m', 'tests on main');
    commitOn(repo, 'checkout', '-q', '-b', 'piece/eps');
    commitOn(repo, 'rm', '-q', 'k.test.ts');
    commitOn(repo, 'mv', 'm.test.ts', 'n.test.ts');
    commitOn(repo, 'commit', '-q', '-m', 'drop and rename');
    expect(gitFacts([repo], 'eps')).toMatchObject({ commits: 1, files: 3, testFiles: 1 });
  });

  it('a piece whose name ends in -build still finds its own note', () => {
    const repo = gitRepo();
    commitOn(repo, 'checkout', '-q', '-b', 'piece/x-build', 'main');
    mkdirSync(join(repo, 'docs', 'build-notes'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'build-notes', '2026-12-08-x-build.md'), 'two fix rounds.\n');
    commitOn(repo, 'add', 'docs');
    commitOn(repo, 'commit', '-q', '-m', 'note');
    expect(gitFacts([repo], 'x-build')).toMatchObject({ fixRounds: 2 });
  });
});


describe('output', () => {
  it('the CSV has one header, one row per piece and per day, and the summary prints the wake-up misses under its table', () => {
    file('f/a.jsonl', [asst({ id: 'm1', at: '2026-12-08T01:00:00Z', cwd: `${REPO}/.claude/worktrees/wt`, branch: 'piece/alpha' })]);
    const l = run();
    const csv = toCsv(l).trimEnd().split('\n');
    expect(csv.length).toBe(1 + 1 + 14);
    expect(csv[0]!.startsWith('kind,key,')).toBe(true);
    expect(csv.filter((r) => r.startsWith('piece,alpha,')).length).toBe(1);
    expect(csv.filter((r) => r.startsWith('day,')).length).toBe(14);
    const cols = csv[0]!.split(',').length;
    expect(csv.every((r) => r.split(',').length === cols)).toBe(true);
    const md = toSummary(l);
    expect(md).toContain(WAKEUP_MISSES);
    expect(md.indexOf(WAKEUP_MISSES)).toBeGreaterThan(md.indexOf('Empty wake-ups'));
  });
});

describe('privacy', () => {
  const SECRET = 'sk-live-9fQ2xLp7Rt4Vw8Zb3Nc6';
  const NAME = 'Marguerite Okonkwo-Vance';

  it('a planted secret and a planted name never reach the CSV or the summary', () => {
    const repo = gitRepo();
    const g = (...a: string[]) => execFileSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { env: { PATH: '/usr/bin:/bin' } });
    g('checkout', '-q', 'piece/gamma');
    g('commit', '-q', '--allow-empty', '-m', `About ${NAME}`, '-m', `token ${SECRET}`);
    const wt = `${repo}/.claude/worktrees/wt`;
    file('f/s.jsonl', [
      user({ at: '2026-12-08T01:00:00Z', cwd: repo, from: 'local_q', text: `${NAME} ${SECRET}` }),
      asst({ id: 'm1', at: '2026-12-08T01:00:01Z', cwd: repo, content: [text(`${NAME} ${SECRET}`)] }),
      asst({ id: 'm2', at: '2026-12-08T01:00:02Z', cwd: `${wt}/${NAME}/${SECRET}`, branch: 'piece/gamma', content: [tool({ command: `echo ${SECRET} ${NAME}` })] }),
    ]);
    file('f/s/subagents/agent-r.jsonl', [asst({ id: 'm3', at: '2026-12-08T01:00:03Z', cwd: wt, branch: 'piece/gamma', content: [text(`${NAME} ${SECRET}`)] })]);
    // Lowercase, so the character filter alone does not stop them: in a branch, a worktree name, a model string,
    // a session file and agent file name, and a repo folder that would become "<folder>:main".
    const low = SECRET.toLowerCase();
    const other = join(mkdtempSync(join(tmpdir(), 'ledger-x-')), `repo-${low}`);
    file(`f-${low}/${low}.jsonl`, [
      asst({ id: 'm4', at: '2026-12-08T01:00:04Z', cwd: wt, branch: `piece/${low}`, model: `claude-${low}-${NAME}` }),
      asst({ id: 'm5', at: '2026-12-08T01:00:05Z', cwd: `${repo}/.claude/worktrees/${low}` }),
      asst({ id: 'm6', at: '2026-12-08T01:00:06Z', cwd: `${other}/src` }),
    ]);
    file(`f-${low}/${low}/subagents/agent-${low}.jsonl`, [asst({ id: 'm7', at: '2026-12-08T01:00:07Z', cwd: wt, branch: 'piece/gamma' })]);
    const out = mkdtempSync(join(tmpdir(), 'ledger-out-'));
    runLedger({ projectsDir: projects, repos: [repo, other], lead: repo, now: NOW, days: 14, timeZone: TZ, out });
    const csv = readFileSync(join(out, 'ledger.csv'), 'utf8');
    const md = readFileSync(join(out, 'summary.md'), 'utf8');
    expect(csv).toContain('piece,gamma,');
    expect(csv).toContain('piece,lead,');
    for (const s of [csv, md]) {
      expect(s).not.toContain(SECRET);
      expect(s.toLowerCase()).not.toContain('sk-live');
      expect(s.toLowerCase()).not.toContain('9fq2xlp7');
      expect(s.toLowerCase()).not.toContain('marguerite');
      expect(s.toLowerCase()).not.toContain('okonkwo');
      expect(s).not.toContain(repo);
      expect(s).not.toContain('local_q');
    }
  });

  it('rewrites both files whole on each run', () => {
    const out = mkdtempSync(join(tmpdir(), 'ledger-out-'));
    writeFileSync(join(out, 'ledger.csv'), 'stale\n'.repeat(500));
    runLedger({ projectsDir: projects, repos: [REPO], lead: LEAD, now: NOW, days: 14, timeZone: TZ, out });
    expect(readFileSync(join(out, 'ledger.csv'), 'utf8')).not.toContain('stale');
  });
});
