// The protected set: which changed paths a landing must treat as protected.
// Pure functions. The project given is main's or the landed tree's (the protected union, the naming
// cover and the soundness rule read both), so what an extra adds may only add protection, never remove it.
import { posix } from 'node:path';
import { changedPaths } from './tree.mjs';
import { registryFor } from './kinds.mjs';

export const FIXED_PROTECTED = ['wideawake.yaml', 'scripts/land', 'scripts/check', 'scripts/status', '.claude/'];

// The settings keys that run something; settings_keys_inert may not list one, nor env.
export const RUN_KEYS = [
  'hooks', 'statusLine', 'fileSuggestion', 'apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport',
  'gcpAuthRefresh', 'otelHeadersHelper', 'customHeadersHelper', 'policyHelper', 'processWrapper',
  'sshHostCommands', 'sshConfigs', 'sandbox', 'defaultShell', 'enabledPlugins', 'extraKnownMarketplaces',
  'appendPlugins', 'prependPlugins', 'pluginConfigs', 'syncClaudeAiPlugins', 'syncClaudeAiSkills',
  'allowedChannelPlugins', 'managedMcpServers',
];

export const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// NFKC, then lower case: every comparison is made on this form.
export function norm(p) {
  return String(p).normalize('NFKC').toLowerCase();
}

// An entry with a glob is cut to the folder before its first glob segment; a glob in the first
// segment cuts to '', the root, which protects every path.
export const hasGlob = (entry) => /[*?[\]{}]/.test(entry);

export function cutAtGlob(entry) {
  const segments = entry.split('/');
  const keep = [];
  for (let i = 0; i < segments.length; i++) {
    if (/[*?[\]{}]/.test(segments[i])) return keep.length ? keep.join('/') + '/' : '';
    keep.push(segments[i]);
  }
  return entry;
}

// protected_patterns: a pattern the reader refuses, as the text after the quoted pattern, else null.
export function patternProblem(pattern) {
  const p = norm(pattern);
  if (/[[\]{}]/.test(p)) return 'holds a bracket or brace, which protected_patterns does not read';
  if (p.split('/').some((s) => s.includes('**') && s !== '**')) return 'uses ** inside a segment; ** stands alone between slashes';
  return null;
}

const escapeLiteral = (c) => c.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

// A path's segments: split on '/' first, then each normed, so a character NFKC turns into '/' (a
// fullwidth solidus) stays inside its one segment.
export const normSegments = (path) => String(path).split('/').map(norm);

// Exact on the whole path, both sides normed. A ** segment matches zero or more segments; in any
// other segment * is any run within the segment, ? is one code point, and every other character is
// literal. The path is split before it is normed (normSegments).
export function patternMatches(pattern, path) {
  const pats = normSegments(pattern);
  const segs = normSegments(path);
  const res = pats.map((s) =>
    s === '**'
      ? null
      : new RegExp(
          `^${[...s].map((c) => (c === '*' ? '.*' : c === '?' ? '.' : escapeLiteral(c))).join('')}$`,
          'su',
        ),
  );
  // Memoised on (pattern segment, path segment), so several ** segments cost no more than i * j steps.
  const memo = new Map();
  const go = (i, j) => {
    const key = i * (segs.length + 1) + j;
    if (memo.has(key)) return memo.get(key);
    let r;
    if (i === res.length) r = j === segs.length;
    else if (res[i] === null) {
      r = false;
      for (let k = j; k <= segs.length && !r; k++) r = go(i + 1, k);
    } else r = j < segs.length && res[i].test(segs[j]) && go(i + 1, j + 1);
    memo.set(key, r);
    return r;
  };
  return go(0, 0);
}

export function protectedEntries(project) {
  const entries = [...FIXED_PROTECTED];
  if (project.check !== null && project.check !== undefined) {
    entries.push(project.check);
    const dir = posix.dirname(String(project.check));
    if (dir !== '.' && dir !== '/' && dir !== '') entries.push(dir + '/');
  }
  for (const e of project.protected ?? []) {
    entries.push(cutAtGlob(norm(e)));
  }
  return entries.map(norm);
}

export function isProtected(path, entries) {
  const p = norm(path);
  return entries.some((e) => {
    if (e === '') return true;
    if (e.endsWith('/')) return p.startsWith(e) || p === e.slice(0, -1);
    return p === e || p.startsWith(e + '/');
  });
}

// A pattern covers a path when it matches the path or any folder above it. The one
// test both the matcher and the loader's records probes use.
export function patternCovers(pattern, path) {
  const raw = String(path).split('/');
  for (let i = 1; i <= raw.length; i++) {
    if (patternMatches(pattern, raw.slice(0, i).join('/'))) return true;
  }
  return false;
}

// The protected set as a test on one path: protectedEntries (the .claude/ entry apart), any
// .claude segment but a leading .claude/worktrees/, any .mcp.json segment, a git_hooks folder, and
// a protected_patterns match on the path or on a folder above it.
export function protectedMatcher(project, extra = []) {
  const entries = protectedEntries(project).filter((e) => e !== '.claude/');
  const hooks = [...(project.git_hooks ?? []), ...(project.hook_scripts ?? [])].map(norm);
  const subs = (project.submodules ?? []).map(norm);
  const more = extra.map(norm);
  // the patterns the extras a project has on add, read as protected_patterns are
  const patterns = [...(project.protected_patterns ?? []), ...registryFor(project).protectedPatterns];
  return (path) => {
    if (isProtected(path, entries)) return true;
    const segs = normSegments(path);
    const inWorktrees = segs.length > 2 && segs[0] === '.claude' && segs[1] === 'worktrees';
    if (segs.some((s, i) => s === '.claude' && !(inWorktrees && i === 0))) return true;
    if (segs.includes('.mcp.json')) return true;
    if (hooks.length > 0 && isProtected(path, hooks)) return true;
    if (subs.length > 0 && (norm(path) === '.gitmodules' || isProtected(path, subs))) return true;
    if (more.length > 0 && isProtected(path, more)) return true;
    return patterns.some((pattern) => patternCovers(pattern, path));
  };
}

export function protectedChanges({ changed, before, after, project, ruleBlock, modeChanged = [], derived = [] }) {
  const matcher = protectedMatcher(project, derived);
  const page = norm(ruleBlock.page);
  const modes = new Set(modeChanged.map(norm));
  const all = new Set([...changed, ...changedPaths(before, after)]);
  // A mode-changed path that differs from a considered one only in case or spelling is the same page.
  const seenPage = [...all].some((p) => norm(p) === page);
  for (const p of modeChanged) if (!(seenPage && norm(p) === page)) all.add(p);
  const out = [];
  for (const p of all) {
    if (matcher(p)) out.push(p);
    else if (norm(p) === page && modes.has(norm(p))) out.push(p);
    else if (norm(p) === page) {
      const bt = before.read(p);
      const at = after.read(p);
      // The same text on both sides with the page in `changed` is a mode change (a symlink, say),
      // which can make the page vanish on disk: it counts.
      if (bt === at) {
        out.push(p);
        continue;
      }
      const b = ruleBlock.extract(bt);
      const a = ruleBlock.extract(at);
      if (b === null || a === null || a !== b) out.push(p);
    }
  }
  return out.sort(byCode);
}

// A path that is named file by file: no folder entry of a turn's Protected: field covers it.
// The project is one project file's reading; a caller with two (main's and the landed one)
// asks both.
// `sides` ({ market, before, after }, all optional) widens the kinds: a derived path that holds a blob
// on `before` or `after`, and a file under a market folder (a plugin or marketplace folder a settings
// file names; a root market, '', covers every path). A .claude/workflows/*.js file is by file in every
// call, with or without `sides`; a call without `sides` is otherwise as before.
export function fileByFile(project, path, derived = [], sides = {}) {
  const segs = normSegments(path);
  const n = segs.join('/');
  const last = segs[segs.length - 1];
  const parent = segs.length > 1 ? segs[segs.length - 2] : '';
  const { market = [], before = null, after = null } = sides ?? {};
  const strip = (e) => norm(e).replace(/\/+$/, '');
  if (before !== null || after !== null) {
    const isBlob = (t) => t !== null && t.read(path) !== null;
    if (derived.some((d) => strip(d) === n) && (isBlob(before) || isBlob(after))) return true;
  }
  if (market.some((m) => { const f = strip(m); return f === '' || n.startsWith(`${f}/`); })) return true;
  if (segs.length >= 3 && segs[segs.length - 3] === '.claude' && segs[segs.length - 2] === 'workflows' && last.endsWith('.js')) return true;
  if (['wideawake.yaml', 'scripts/land', 'scripts/check', 'scripts/status'].includes(n)) return true;
  if (typeof project?.check === 'string' && project.check !== '' && n === norm(project.check)) return true;
  if (parent === '.claude' && ['settings.json', 'settings.local.json', 'launch.json'].includes(last)) return true;
  if (last === '.mcp.json') return true;
  // a definition file under a .claude/skills, agents or commands folder
  for (let i = 0; i < segs.length - 2; i++) {
    if (segs[i] !== '.claude') continue;
    const kind = segs[i + 1];
    if (kind === 'skills' && last === 'skill.md') return true;
    if ((kind === 'agents' || kind === 'commands') && last.endsWith('.md')) return true;
  }
  if ((project?.git_hooks ?? []).length > 0 && isProtected(path, project.git_hooks.map(norm))) return true;
  for (const e of project?.hook_scripts ?? []) {
    if (!String(e).endsWith('/') && n === norm(e)) return true;
  }
  if (registryFor(project).fileByFilePatterns.some((pattern) => patternCovers(pattern, path))) return true;
  if (last === 'hooks.json' && parent === 'hooks' && segs.length > 1 && protectedMatcher(project ?? {}, derived)(path)) return true;
  return false;
}
