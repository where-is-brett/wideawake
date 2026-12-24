// What a landing would protect and refuse, read for `check` from the working tree in one view (no driver
// run, nothing written to the repository). The refusals are the landing's own readers, called: the
// hook reading with main as `before` and the merge of main and the working tree as `after`, the worktrees
// rule and the status files' filter refusal over that merge. The protected lines compare the merge base
// with the working tree, so a branch behind main does not list what main changed since the fork.
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanEnv } from './tree.mjs';
import { refuseFilteredWrites } from './attrs.mjs';
import { Refusal } from './refusal.mjs';
import { hooksPathOutside } from './hooks-path.mjs';
import { withWorktreeTree } from './worktree-tree.mjs';
import { readHookTree } from './hook-tree.mjs';
import { ruleWorktrees } from './gate.mjs';
import { loadProject } from './project.mjs';
import { readYaml } from './yaml.mjs';
import { readAll } from './hook-decls.mjs';
import { byCode, norm, protectedChanges } from './protected.mjs';
import { RULE_BLOCK_OF } from './rule-block.mjs';

const bare = (line) => String(line).replace(/^refused: /, '');

const protectedLine = (p) => `protected: ${shown(p)} (lands only with the principal's dated words naming it)`;

const nameList = (out) => out.split('\0').filter((p) => p !== '');

// Paths whose mode differs between two trees; an addition or a deletion counts.
function modeChanges(v, a, b) {
  const parts = v.git(['-c', 'core.quotePath=false', 'diff', '--ignore-submodules=none', '--raw', '-z', '--no-renames', '--no-abbrev', a, b]).split('\0');
  const out = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = /^:(\d{6}) (\d{6}) /.exec(parts[i]);
    if (m && m[1] !== m[2]) out.push(parts[i + 1]);
  }
  return out.sort(byCode);
}

const NOT_CLEAN = 'main and this branch do not merge cleanly; bring main into the branch first';
// in a shallow clone the common commit may be below the cut, so the merge says nothing sure of the branch
const SHALLOW_MERGE = 'the repository is shallow, so the merge with main cannot be judged; run git fetch --unshallow first';

// The landing's filter refusal (attrs.mjs, called) for the status files it writes (landing.mjs
// finishMerge), over the merged tree. That tree lives only in the view's object store, so the call is
// given the view's own folder as its root: its own view then borrows the view's objects, which borrow
// the repository's. Nothing is written outside the views.
function refuseFilteredStatus(v, problems) {
  const records = loadProject(v.after).value?.records?.root;
  if (typeof records !== 'string') return;
  const viewDir = path.dirname(v.git(['rev-parse', '--absolute-git-dir']).trim());
  try {
    refuseFilteredWrites({ root: viewDir, format: v.format, eol: v.eol }, v.afterId, [`${records}/status.json`, `${records}/status.md`]);
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    problems.push(bare(e.message));
  }
}

// -> { notes, hookNotes, problems }, inside an open view `v`.
function protectedIn(root, v) {
  const c = { root, format: v.format, eol: v.eol, git: v.git, ruleBlock: RULE_BLOCK_OF };
  const mainProject = loadProject(v.main).value;
  const workProject = loadProject(v.work).value;
  // main -> working tree: the protected lines' reading when the branch is not behind main.
  const present = readHookTree(c, { beforeId: v.mainId, afterId: v.workId, before: v.main, after: v.work });
  // The refusal reading: main -> the merge of main and the working tree, as the landing reads it.
  const merged = v.afterId === null ? null
    : v.afterId === v.workId ? present
      : readHookTree(c, { beforeId: v.mainId, afterId: v.afterId, before: v.main, after: v.after });
  const hooks = merged ?? present;

  const problems = [];
  // what the merge still tells is printed under the shallow line
  if (v.cutHides) problems.push(SHALLOW_MERGE);
  if (merged === null) {
    if (!v.cutHides) problems.push(NOT_CLEAN);
  } else if (merged.lines.length > 0) problems.push(...merged.lines);
  else if (merged.refusal !== null) problems.push(bare(merged.refusal));

  // The protected lines read derived paths and attribute changes against the merge base.
  let reading = present;
  if (v.baseId !== v.mainId) {
    const second = readHookTree(c, { beforeId: v.baseId, afterId: v.workId, before: v.base, after: v.work });
    if (second.refusal === null) reading = second;
  }
  const modeChanged = modeChanges(v, v.baseId, v.workId);
  // The changed paths as the landing takes them (a moved gitlink is one).
  const changed = nameList(v.git(['-c', 'core.quotePath=false', 'diff', '--name-only', '-z', '--no-renames', '--ignore-submodules=none', v.baseId, v.workId]));
  const hit = new Set(reading.attrChanged);
  for (const project of [mainProject, workProject]) {
    if (project === null) continue;
    for (const p of protectedChanges({ changed, modeChanged, before: v.base, after: v.work, project, ruleBlock: RULE_BLOCK_OF, derived: reading.derived })) hit.add(p);
  }

  if (v.afterId !== null) {
    // Every path of the merged tree, gitlinks too, as the landing's changed paths hold them.
    for (const p of nameList(v.git(['-c', 'core.quotePath=false', 'ls-tree', '-r', '-z', '--name-only', '--full-tree', v.afterId]))) {
      const n = norm(p);
      if (n !== '.claude/worktrees' && !n.startsWith('.claude/worktrees/')) continue;
      const line = ruleWorktrees({ changed: [p], modeChanged: [], before: v.after, after: v.after });
      if (line !== null) problems.push(bare(line));
    }
    refuseFilteredStatus(v, problems);
  }

  return {
    notes: [...hit].sort(byCode).map(protectedLine),
    hookNotes: hookNoteLines(v, { mainProject, workProject, hooks }, problems, repositoryInfo(root)),
    problems,
  };
}

// The one table of characters. `unsafe`: no cover line carries it and no information line shows it raw (C0
// controls except tab and line feed, U+2028 and U+2029, C1 controls except U+0085, every format character;
// a lone surrogate is tested apart). `escape`: `shown` writes it as \uXXXX when it escapes a value (JSON
// already escapes the C0 controls). DEL and U+0085 stay carried.
// Every Unicode format character (category Cf), as code-point ranges, made from Unicode CF_UNICODE (the
// `process.versions.unicode` of the Node it was built with, v26.13.1). All are unsafe and escaped; the
// joiners too. A test compares the list with the running Node's \p{Cf}.
export const CF_UNICODE = '18.0';
export const CF_RANGES = [
  [0xad, 0xad], [0x600, 0x605], [0x61c, 0x61c], [0x6dd, 0x6dd], [0x70f, 0x70f], [0x890, 0x891], [0x8e2, 0x8e2],
  [0x180e, 0x180e], [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x2064], [0x2066, 0x206f], [0xfeff, 0xfeff],
  [0xfff9, 0xfffb], [0x110bd, 0x110bd], [0x110cd, 0x110cd], [0x13430, 0x1343f], [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a], [0xe0001, 0xe0001], [0xe0020, 0xe007f],
];
// By code point. The bidirectional controls (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069)
// are Cf, so the Cf rows hold them.
const RANGES = [
  { lo: 0x00, hi: 0x08, unsafe: true, escape: false },
  { lo: 0x0b, hi: 0x1f, unsafe: true, escape: false },
  { lo: 0x80, hi: 0x84, unsafe: true, escape: true },
  { lo: 0x85, hi: 0x85, unsafe: false, escape: true },
  { lo: 0x86, hi: 0x9f, unsafe: true, escape: true },
  { lo: 0x2028, hi: 0x2029, unsafe: true, escape: true },
  ...CF_RANGES.map(([lo, hi]) => ({ lo, hi, unsafe: true, escape: true })),
];
const inTable = (c, key) => RANGES.some((r) => r[key] && c >= r.lo && c <= r.hi);
// for...of walks code points; a lone surrogate comes as itself
function hasUnsafe(s) {
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    if ((c >= 0xd800 && c <= 0xdfff) || inTable(c, 'unsafe')) return true;
  }
  return false;
}

// \uXXXX for one code point; above U+FFFF the JSON surrogate pair, as JSON.stringify writes one.
const u4 = (n) => `\\u${n.toString(16).padStart(4, '0')}`;
function escaped(c) {
  if (c <= 0xffff) return u4(c);
  const v = c - 0x10000;
  return u4(0xd800 + (v >> 10)) + u4(0xdc00 + (v & 0x3ff));
}

// A value from the project file as an information line shows it: raw, or JSON-escaped (with C1, U+2028,
// U+2029 and the format characters as \uXXXX too) when it holds a line feed or an unsafe character.
export function shown(s) {
  const t = String(s);
  if (!hasUnsafe(t) && !t.includes('\n')) return t;
  return [...JSON.stringify(t)].map((ch) => {
    const c = ch.codePointAt(0);
    return inTable(c, 'escape') ? escaped(c) : ch;
  }).join('');
}

// A whole printed line with `shown`'s escapes and no quotes added: each line feed, unsafe character and
// lone surrogate written as JSON writes it inside a string; everything else unchanged. A line built from
// `shown` values holds none of these, so it comes back as it went in.
export function shownLine(line) {
  let out = '';
  for (const ch of String(line)) {
    const c = ch.codePointAt(0);
    if (c === 0x0a || (c >= 0xd800 && c <= 0xdfff) || inTable(c, 'unsafe')) out += c < 0x20 ? JSON.stringify(ch).slice(1, -1) : escaped(c);
    else out += ch;
  }
  return out;
}

// The file: half of a cover line: plain when the project reader reads the plain form back, else quoted.
function fileText(file) {
  if (hasUnsafe(file)) return null;
  const r = readYaml(`hook_scripts_cover:\n  - file: ${file}\n    command: "c"\n`);
  return r.problems.length === 0 && r.value?.hook_scripts_cover?.[0]?.file === file ? file : coverText(file);
}

// The text as a YAML double-quoted scalar in the project reader's grammar, quotes included: backslash,
// double quote, line feed and tab escaped, every other character raw. null for a character the reader
// cannot carry inside double quotes (hasUnsafe).
export function coverText(s) {
  const t = String(s);
  if (hasUnsafe(t)) return null;
  const body = t.replace(/[\\"\n\t]/g, (ch) => (ch === '\n' ? '\\n' : ch === '\t' ? '\\t' : `\\${ch}`));
  return `"${body}"`;
}

const UNWATCHED = 'information: a hook script that loads a file outside hook_scripts: is not watched; list each file it loads';

// The information lines about hooks, in order: hook runs, hook env, hook script, information. The cover
// lines and hook_scripts: come from the working tree's project file, or main's when it does not load.
function hookNoteLines(v, { mainProject, workProject, hooks }, problems, repoInfo) {
  const project = workProject ?? mainProject;
  if (project === null) return repoInfo;
  const covers = Array.isArray(project.hook_scripts_cover) ? project.hook_scripts_cover : [];
  const sorted = (list) => [...new Set(list)].sort(byCode);
  const runs = [];
  const envs = [];
  for (const c of covers) {
    if (typeof c.command === 'string') {
      const t = coverText(c.command);
      if (t !== null) runs.push(`hook runs: ${t} (from ${shown(c.file)})`);
    } else if (typeof c.env === 'string') {
      if (typeof c.value_sha256 === 'string' && /^[0-9a-f]{64}$/.test(c.value_sha256)) {
        envs.push(`hook env: ${shown(c.env)} value_sha256 ${c.value_sha256} (from ${shown(c.file)})`);
      }
    }
  }
  const entries = (project.hook_scripts ?? []).map(String);
  const scripts = [...new Set([...entries, ...hooks.market.map((m) => (m === '' ? '.' : m))])].map((e) => `hook script: ${shown(e)}`);

  const info = [];
  if (covers.length > 0) {
    if (workProject === null) info.push("information: wideawake.yaml does not load; the cover lines shown are main's");
    info.push(UNWATCHED);
    if (workProject !== null && mainProject !== null) {
      const same = (e) => norm(String(e)).replace(/\/+$/, '');
      const kept = new Set(entries.map(same));
      for (const e of mainProject.hook_scripts ?? []) {
        if (!kept.has(same(e))) info.push(`information: hook_scripts: no longer lists ${shown(e)}, which main's lists; once this lands it changes without the principal's words`);
      }
    }
  }
  // The landing's own uncovered-command lines, each with the text to paste under a cover line.
  const seen = new Set(problems);
  for (const tree of [v.work, v.main]) {
    for (const c of readAll(tree).commands) {
      if (c.bare) continue;
      if (!seen.has(`${c.file} runs ${JSON.stringify(c.text)}, which no hook_scripts_cover: line covers`)) continue;
      const t = coverText(c.text);
      const f = fileText(c.file);
      info.push(t === null || f === null
        ? `information: ${shown(c.file)} runs a command holding a character no cover line can carry`
        : `information: to cover it, under hook_scripts_cover: file: ${f} command: ${t}`);
    }
  }
  for (const tree of [v.work, v.main]) {
    for (const e of readAll(tree).envs) {
      if (!seen.has(`${e.file} sets ${e.name} (value_sha256 ${e.value_sha256}), which no hook_scripts_cover: line covers`)) continue;
      const n = coverText(e.name);
      const f = fileText(e.file);
      info.push(n === null || f === null
        ? `information: ${shown(e.file)} sets ${shown(e.name)}, and the name or the file holds a character no cover line can carry`
        : `information: to cover it, under hook_scripts_cover: file: ${f} env: ${n} value_sha256: "${e.value_sha256}"`);
    }
  }
  return [...sorted(runs), ...sorted(envs), ...scripts, ...new Set([...info, ...repoInfo])];
}

const OUTSIDE_HOOKS = 'information: core.hooksPath names a folder outside the repository, which Wideawake does not protect';
const ANSWER_KEYS = /^answer[-_]?keys?(\..*)?$/;

// The information lines about the repository itself: core.hooksPath outside it (the folder is not
// printed), then each tracked path whose last segment is named like an answer-keys file.
function repositoryInfo(root) {
  const out = [];
  if (hooksPathOutside(root)) out.push(OUTSIDE_HOOKS);
  const ls = spawnSync('git', ['ls-files', '-z'], { cwd: root, env: cleanEnv(root), maxBuffer: 1 << 30 });
  if (ls.status === 0) {
    const tracked = ls.stdout.toString('utf8').split('\0').filter((p) => p !== '');
    for (const p of tracked.sort(byCode)) {
      if (ANSWER_KEYS.test(norm(p.split('/').at(-1)))) {
        out.push(`information: ${shown(p)} is tracked and is named like an answer-keys file; signed answers read keys only from the administrator's keys file, never from the repository`);
      }
    }
  }
  return out;
}

export function protectedReport(root) {
  return withWorktreeTree(root, (v) => protectedIn(root, v));
}
