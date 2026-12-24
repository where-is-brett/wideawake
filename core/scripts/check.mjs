// The check command (what the hand-over's `check` runs): the record checks and status files as
// `status --check` gives them, the working tree's version lines equal to main's, the rule block as
// this version generates it, then main's own `check:` run on the checkout. With no check set it says
// so and never says "passed". Exits 0, 1 (problems) or 2 (misuse); never 3, which is the hand-over's.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkLines, withFiltered } from './status.mjs';
import { readProject } from './lib/project.mjs';
import { checkRuleBlock } from './lib/pages.mjs';
import { hardGit, readVersion, versionDir } from './lib/version.mjs';
import { OWN_ROOT, readOwnVersion } from './lib/own.mjs';
import { SYSTEM } from './lib/install-record.mjs';
import { staleScripts } from './lib/move.mjs';
import { CLONE, quoted } from './lib/fetch-hint.mjs';
import { cleanEnv, gitTry, narrowProcessPath, narrowToTopLines } from './lib/tree.mjs';
import { cleanTree, refuseOutsideAttributes } from './lib/attrs.mjs';
import { refuseHooksPath } from './lib/hooks-path.mjs';
import { protectedReport, shown, shownLine } from './lib/check-protected.mjs';
import { Refusal } from './lib/refusal.mjs';
import { RULE_PAGE } from './lib/rule-block.mjs';
import { mainOf } from './lib/main-ref.mjs';
import { NO_CHECK_LINE } from './lib/landing.mjs';
import { killGroup, linkReason, lstatOrNull, runFile, shebangProblem } from './lib/project-check.mjs';

const PROJECT_FILE = 'wideawake.yaml';


export async function run(argv, { cwd = process.cwd() } = {}) {
  return checkProject(argv, { cwd, system: SYSTEM });
}

export async function checkProject(argv, { cwd = process.cwd(), system }) {
  if (argv.length > 0) {
    process.stderr.write('usage: check\n');
    return 2;
  }
  let root = null;
  try {
    const { started } = narrowProcessPath(cwd);
    const top = gitTry(cwd, 'rev-parse', '--show-toplevel');
    if (top !== null) {
      root = top.replace(/\n$/, '');
      for (const line of narrowToTopLines('check', root, started)) process.stderr.write(`${line}\n`);
    }
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    process.stderr.write(`check: ${e.message}\n`);
    return 2;
  }
  if (root === null) {
    process.stderr.write('check: not in a git repository\n');
    return 2;
  }
  const problems = [];
  const add = (p) => {
    if (!problems.includes(p)) problems.push(p);
  };
  // A stage that throws is one problem line, and the run goes on to its count. A system error (one with a
  // code) prints its code only, since its message can name a path.
  const stage = async (what, fn) => {
    try {
      return await fn();
    } catch (e) {
      const why = !(e instanceof Refusal) && typeof e?.code === 'string' ? e.code : String(e?.message ?? e).split('\n')[0];
      add(`check: ${what} could not be done: ${why}`);
      return undefined;
    }
  };

  // The landing refuses a checkout that hides a path from git; check reads no such path as the next commit.
  await stage('the hidden files', () => {
    const ls = spawnSync('git', ['ls-files', '-v', '-z'], { cwd: root, env: cleanEnv(root), maxBuffer: 1 << 30 });
    if (ls.status !== 0) throw new Error('git could not list the index');
    for (const e of ls.stdout.toString('utf8').split('\0')) {
      if (e && (e[0] === 'S' || (e[0] >= 'a' && e[0] <= 'z'))) add(hiddenLine(e.slice(2)));
    }
  });

  // The paths read as filtered, by status's reading and by this one's; each gets one line at the end.
  const filtered = new Set();
  await stage('the record checks', () => {
    const r = checkLines(root);
    for (const p of r.filtered) filtered.add(p);
    for (const l of r.lines) add(l);
  });

  const tree = await stage('reading the working tree', () => cleanTree(root, { filtered: 'collect' }));

  let commit = null;
  const main = await stage(`reading ${PROJECT_FILE} on main`, () => {
    try {
      commit = mainOf((args) => hardGit(root, args));
      const r = readProject(hardGit(root, ['cat-file', 'blob', `${commit}:${PROJECT_FILE}`]), `${PROJECT_FILE} on main`);
      for (const p of r.problems) add(p);
      return r.value;
    } catch (e) {
      add(`${PROJECT_FILE} on main: ${String(e.message).split('\n')[0]}`);
      return null;
    }
  });

  const work = await stage(`reading ${PROJECT_FILE}`, () => {
    if (!tree) return null;
    const text = tree.read(PROJECT_FILE);
    if (text === null || text === undefined) {
      add(`${PROJECT_FILE}: is missing`);
      return null;
    }
    const r = readProject(text, PROJECT_FILE);
    for (const p of r.problems) add(p);
    return r.value;
  });

  await stage('the version lines', () => {
    if (main && work && ['wideawake', 'core_hash', 'core_from'].some((k) => main[k] !== work[k])) {
      add(`${PROJECT_FILE}: the version lines differ from main's; they change only by land upgrade`);
    }
  });

  await stage('the rule block', () => {
    if (tree && work) for (const p of checkRuleBlock(tree.read(RULE_PAGE), work, RULE_PAGE)) add(p);
  });

  // The landing's own start-of-landing refusals, then what it would protect and refuse in the tree.
  // Information lines print before the problems, in the order protected, hook runs, hook env, hook script,
  // information.
  const notes = [];
  await stage('the attribute files', () => refuseOutsideAttributes(root));
  await stage('the hooks folder', () => refuseHooksPath(root, main?.git_hooks ?? []));
  await stage('the protected lines', () => {
    const r = protectedReport(root);
    notes.push(...r.notes, ...r.hookNotes);
    for (const p of r.problems) add(p);
  });
  // Said by the copy main pins alone, which its VERSION shows before anything is hashed.
  await stage('the hand-over scripts', () => {
    if (!main || readOwnVersion(OWN_ROOT).value !== main.wideawake) return;
    const own = readVersion(OWN_ROOT);
    if (own.hash !== main.core_hash) return;
    const stale = staleScripts(root, commit, own.files).map((name) => `scripts/${name}`).sort();
    if (stale.length > 0) notes.push(staleLine(stale, main.wideawake, installedDir(main, system)));
  });

  const check = main?.check;
  const hasCheck = typeof check === 'string';
  if (hasCheck) {
    // This runs the checkout's copy of main's check; land runs main's own copy at landing.
    await stage(`the check ${check}`, async () => {
      const why = linkReason(root, check);
      if (why !== null) return add(`the check ${check}: ${why}, and check runs no check through a link`);
      const file = path.join(root, check);
      const st = lstatOrNull(file);
      if (st === null) return add(`the check ${check} is missing`);
      if (st.isSymbolicLink()) return add(`the check ${check} is a link, and check runs no check through a link`);
      if (!st.isFile() || (st.mode & 0o111) === 0) return add(`the check ${check} is not executable`);
      const no = shebangProblem(file, `the check ${check}`);
      if (no !== null) return add(no);
      // the same run as the landing's: its own process group, killed once it exits
      // A signal stops the check's whole group and ends check as land ends: 130 for SIGINT, else 143.
      const live = { child: null, pgid: null };
      const onSignal = (sig) => () => {
        killGroup(live);
        process.exit(sig === 'SIGINT' ? 130 : 143);
      };
      const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((s) => [s, onSignal(s)]);
      for (const [s, h] of handlers) process.on(s, h);
      let r;
      try {
        r = await runFile(root, file, live);
      } finally {
        for (const [s, h] of handlers) process.off(s, h);
      }
      if (r.error !== undefined) add(`the check ${check} could not be run: ${r.error}`);
      else if (r.code !== 0) add(`the check ${check} failed (exit ${r.code})`);
    });
  }

  for (const p of tree?.filtered ?? []) filtered.add(p);
  const all = withFiltered(problems, filtered);
  for (const n of notes) say(n);
  for (const p of all) say(p);
  if (all.length > 0) {
    say(`check: ${all.length} problem(s)`);
    return 1;
  }
  if (hasCheck) {
    say('check: passed');
    return 0;
  }
  say('check: the records and the rule block pass');
  say(NO_CHECK_LINE);
  return 0;
}

// The folder the pinned version is installed in, or null where it cannot be named. The running code is
// no guide to it: the hand-over runs a private copy that is gone once check ends.
function installedDir(project, system) {
  const version = project.wideawake;
  if (project.core_from === 'system') {
    // the folder alone is wanted: what it holds is judged by the hand-over, which runs it
    return fs.existsSync(path.join(system.root, 'records', version)) ? path.join(system.root, version) : null;
  }
  return path.isAbsolute(process.env.HOME ?? '') ? versionDir(process.env.HOME, version) : null;
}

function staleLine(names, version, dir) {
  const one = names.length === 1;
  const what = `${names.join(', ')} on main ${one ? 'is not the file' : 'are not the files'} Wideawake ${version} hands over; to take ${one ? 'it' : 'them'}`;
  if (dir === null) return `${what}, run its plan-upgrade`;
  return `${what}, run: node ${quoted(path.join(dir, 'core', 'scripts', 'plan-upgrade.mjs'))} --from ${CLONE}`;
}

// The one writer to standard output: one line, with shown's escapes over the whole of it, so no value
// read from the repository prints a line feed, a control or a format character raw.
function say(line) {
  process.stdout.write(`${shownLine(line)}\n`);
}

const hiddenLine = (file) => {
  const start = `${shown(file)} is hidden from git (skip-worktree or assume-unchanged), so check cannot read it as the next commit; clear it with`;
  if (/^[A-Za-z0-9._/@+,:][A-Za-z0-9._/@+,:=-]*$/.test(file)) return `${start}: git update-index --no-skip-worktree --no-assume-unchanged -- ${shown(file)}`;
  return `${start} git update-index --no-skip-worktree --no-assume-unchanged on that file`;
};

// Run directly: compare real paths, so a symlinked path to this file still runs the command.
function runDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (runDirectly()) {
  process.exitCode = await run(process.argv.slice(2));
}
