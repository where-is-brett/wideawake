// init: puts Wideawake into a project's install branch. Writes the project file, the hand-over
// scripts, the records skeleton and the rule block, commits them, and prints the settings block
// for the principal to paste by hand. It never reads or writes a settings, hook or MCP file.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { initFiles, placeRuleBlock, checkRuleBlock, extractRuleBlock, settingsDenials } from './lib/pages.mjs';
import { readProject } from './lib/project.mjs';
import { readVersion, versionDir, hardGit } from './lib/version.mjs';
import { OWN_ROOT, readOwnVersion, installedHere } from './lib/own.mjs';
import { fetchLine, refetchLine } from './lib/fetch-hint.mjs';
import { RULE_PAGE } from './lib/rule-block.mjs';
import { NOT_UTF8, isUtf8 } from './lib/rule-place.mjs';
import { git, cleanEnv, narrowProcessPath, narrowToTop, UNREADABLE_WORKTREES } from './lib/tree.mjs';
import { norm } from './lib/protected.mjs';
import { reachesKept } from './lib/targets.mjs';
import { HANDOVER } from './lib/move.mjs';
import { NOT_ONE_MAIN, commitOfMain } from './lib/main-ref.mjs';

const BRANCH = 'piece/wideawake-install';
const PROJECT_FILE = 'wideawake.yaml';
const USAGE =
  'usage: init --project <id> --principal <Name> --stream <stream> --stream-summary <text> --what-it-is <text> [--root <path>] [--top-page <name>.md] [--check <path>] [--core-from user]\n' +
  'example: node ~/.wideawake/versions/<v>/core/scripts/init.mjs --project tea-stand --principal Robin --stream shop --stream-summary "The shop\'s pages" --what-it-is "A tea stand\'s website"\n' +
  '--project: 1 to 20 of a-z, 0-9 and -. --principal: one word of up to 30 letters or -, a capital first, not Lead or Void.\n' +
  "Run it inside your project's checkout, on a new branch piece/wideawake-install, made from main, or as the first branch of an empty repository.\n";
const SYSTEM_LINE = "init: refused: core_from: system is installed by the principal; init makes only the user form\n";
const REQUIRED = ['project', 'principal', 'stream', 'stream-summary', 'what-it-is'];
const OPTIONAL = ['root', 'top-page', 'check', 'core-from'];

function parse(argv) {
  const got = {};
  for (let i = 0; i < argv.length; i += 2) {
    const m = /^--(.+)$/.exec(argv[i]);
    if (!m || ![...REQUIRED, ...OPTIONAL].includes(m[1]) || Object.hasOwn(got, m[1]) || i + 1 >= argv.length) return null;
    got[m[1]] = argv[i + 1];
  }
  if (!REQUIRED.every((k) => Object.hasOwn(got, k))) return null;
  if (got['core-from'] !== undefined && got['core-from'] !== 'user' && got['core-from'] !== 'system') return null;
  return got;
}

class Refusal extends Error {}
const refuse = (why) => {
  throw new Refusal(`init: refused: ${why}`);
};

const lstat = (p) => {
  try {
    return fs.lstatSync(p);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
};

function projectText(a, version, hash) {
  const lines = [`wideawake: ${version}`, `core_hash: ${hash}`, 'core_from: user', `project: ${a.project}`, 'principal:', `  name: ${a.principal}`];
  if (a.root !== undefined || a['top-page'] !== undefined) {
    lines.push('records:');
    if (a.root !== undefined) lines.push(`  root: ${a.root}`);
    if (a['top-page'] !== undefined) lines.push(`  top_page: ${a['top-page']}`);
  }
  if (a.check !== undefined) lines.push(`check: ${a.check}`);
  return `${lines.join('\n')}\n`;
}

// The targets git ignores, by tree.mjs's git and environment; exit 1 means none. Tracked paths
// are exempt, as they are for git add.
function ignored(top, targets) {
  const r = spawnSync('git', ['check-ignore', '--', ...targets], {
    cwd: top,
    encoding: 'utf8',
    env: cleanEnv(top),
    maxBuffer: 1 << 30,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.status === 1) return [];
  if (r.status === 0) return r.stdout.split('\n').filter(Boolean);
  throw new Error(`git check-ignore failed: ${String(r.stderr || r.error?.message || '').trim()}`);
}

function settingsBlock(source) {
  const deny = settingsDenials(source);
  const lines = deny.map((d, i) => `  "${d}"${i < deny.length - 1 ? ',' : ''}`);
  const checks = deny.map((d) => `grep -sqF '"${d}"' .claude/settings.json`).join(' && ');
  return [
    'For the principal, by hand: Wideawake writes no settings file.',
    'In .claude/settings.json, add these entries to the list at "permissions" > "deny" (make the file and the list if they are missing):',
    ...lines,
    "Check, from the repository's top folder (it prints one sentence and nothing from the file):",
    `  ${checks} && echo "The push and deploy denials are in place." || echo "Some push or deploy denials are missing."`,
    'Way back: remove those entries from "permissions" > "deny".',
    '',
  ].join('\n');
}

function plan(a, { cwd, home, today, versionRoot, readAfterHash, started }) {
  const own = readOwnVersion(versionRoot);
  if (own.value === null) refuse(own.problems[0]);
  const version = own.value;
  const why = installedHere(versionRoot, home, version);
  if (why !== null) {
    const missing = fs.existsSync(versionDir(home, version)) ? '' : `; ${fetchLine(version)}`;
    refuse(`${versionRoot} is not the installed Wideawake ${version} (${why}); run init from ${versionDir(home, version)}${missing}`);
  }
  const { hash, files: hashedFiles, problems: hp } = readVersion(versionRoot);
  if (hash === null) refuse(`${versionRoot} does not hash: ${hp[0]}; ${refetchLine(version)}`);
  if (hashedFiles.get('VERSION')?.bytes?.toString('utf8') !== `${version}\n`) {
    refuse(`${versionRoot} does not hash: VERSION changed while it was read; ${refetchLine(version)}`);
  }
  // From here every byte handed over comes from what was hashed, never from the disk again.
  const source = (rel) => hashedFiles.get(`core/${rel}`)?.bytes ?? null;
  if (readAfterHash) readAfterHash();
  if (settingsDenials(source).length === 0) refuse('the settings template holds no denials');

  let top;
  try {
    // Only the one trailing newline goes: a folder name may end in a space.
    top = fs.realpathSync(hardGit(cwd, ['rev-parse', '--show-toplevel']).replace(/\n$/, ''));
  } catch {
    refuse(`${cwd} is not in a git repository`);
  }
  narrowToTop(top, started); // step 2: from here PATH is the one the command started with, narrowed against the top only
  let branch = null;
  try {
    // the full name: the short one reads a branch beside a tag of its name as heads/<name>
    branch = hardGit(top, ['symbolic-ref', 'HEAD']).trim();
  } catch {
    branch = null;
  }
  if (branch !== `refs/heads/${BRANCH}`) refuse(`HEAD is on ${branch?.replace(/^refs\/heads\//, '') ?? 'no branch'}, not ${BRANCH}`);
  let born = true;
  try {
    hardGit(top, ['rev-parse', '--verify', '-q', 'HEAD']);
  } catch {
    born = false;
  }
  const staged = hardGit(top, ['diff', '--cached', '--name-only', '--ignore-submodules=none']).split('\n').filter(Boolean);
  if (staged.length > 0) refuse(`the index holds a staged change (${staged[0]})`);

  const textAnswers = {
    stream: a.stream,
    stream_summary: a['stream-summary'],
    what_it_is: a['what-it-is'],
    date: today ?? new Date().toISOString().slice(0, 10),
  };
  const text = projectText(a, version, hash);
  const read = readProject(text, PROJECT_FILE);
  if (read.value === null) refuse(read.problems[0]);
  const v = read.value;
  const same =
    v.wideawake === version &&
    v.core_hash === hash &&
    v.core_from === 'user' &&
    v.project === a.project &&
    v.principal.name === a.principal &&
    (a.root === undefined || v.records.root === a.root) &&
    (a['top-page'] === undefined || v.records.top_page === a['top-page']) &&
    (a.check === undefined || v.check === a.check);
  if (!same) refuse(`the answers would not read back as given from ${PROJECT_FILE}`);
  const made = initFiles(v, textAnswers, source);
  if (made.value === null) refuse(made.problems[0].replace(/^init: /, ''));

  // The paths the principal chose: the root and every page under it, the top page, the check.
  const chosen = [v.records.root, ...Object.keys(made.value), ...(v.check !== undefined && v.check !== null ? [v.check] : [])];
  for (const p of chosen) {
    const why = reachesKept(p);
    if (why !== null) refuse(`${p} ${why}`);
  }
  // The check, as land install tests it: a regular file on main; with no main there is none.
  let main;
  try {
    main = commitOfMain((args) => hardGit(top, args));
  } catch (e) {
    if (e.message !== NOT_ONE_MAIN) throw e;
    refuse(NOT_ONE_MAIN);
  }
  const mainBorn = main !== null;
  if (v.check !== undefined && v.check !== null) {
    if (!mainBorn) refuse(`the project file names the check ${v.check}, and with no main there is no ${v.check} to be checked; set check later by land pages`);
    const entry = hardGit(top, ['--literal-pathspecs', 'ls-tree', '-z', main, '--', v.check]).split('\0')[0];
    const [meta, named] = entry.split('\t');
    const [mode, type] = meta.split(' ');
    if (named !== v.check || type !== 'blob' || !['100644', '100755'].includes(mode)) refuse(`the check ${v.check} is not a regular file on main`);
  }

  const handover = {};
  for (const s of HANDOVER) {
    const got = hashedFiles.get(`core/scripts/handover/${s}`);
    if (got === undefined) refuse(`${path.join(versionRoot, 'core', 'scripts', 'handover', s)} cannot be read`);
    handover[`scripts/${s}`] = got.bytes;
  }

  // Every target: nothing may be there, tracked or not, and no parent may be in the way.
  const targets = [PROJECT_FILE, ...Object.keys(handover), ...Object.keys(made.value)];
  // No target is another, or a folder of another, compared by norm.
  const all = [...targets, RULE_PAGE];
  for (const a of all) {
    for (const b of all) {
      if (a === b) continue;
      if (norm(a) === norm(b)) refuse(`${a} and ${b} would be the same path`);
      if (norm(b).startsWith(`${norm(a)}/`)) refuse(`${a} would be both a file and the folder of ${b}`);
    }
  }
  for (const p of targets) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) {
      const st = lstat(path.join(top, ...parts.slice(0, i)));
      if (st !== null && (st.isSymbolicLink() || !st.isDirectory())) refuse(`${parts.slice(0, i).join('/')} is in the way of ${p}`);
    }
    if (lstat(path.join(top, p)) !== null) refuse(`${p} already exists`);
    if (born && hardGit(top, ['ls-tree', '-r', '--name-only', 'HEAD', '--', p]).trim() !== '') refuse(`${p} is already in ${BRANCH}`);
  }
  // After the in-the-way checks, so a linked folder is refused rather than failing git.
  const skipped = ignored(top, all);
  if (skipped.length > 0) refuse(`${skipped[0]} is ignored by the repository`);
  const has = (spec) => {
    try {
      hardGit(top, ['cat-file', '-e', spec]);
      return true;
    } catch {
      return false;
    }
  };
  for (const [ref, label] of [...(born ? [['HEAD', 'HEAD']] : []), ...(mainBorn ? [[main, 'main']] : [])]) {
    if (has(`${ref}:${PROJECT_FILE}`)) refuse(`${PROJECT_FILE} is already on ${label}`);
  }
  // The status files are land install's to write: none in the checkout, on HEAD or on main.
  for (const p of [`${v.records.root}/status.json`, `${v.records.root}/status.md`]) {
    if (lstat(path.join(top, p)) !== null || (born && has(`HEAD:${p}`)) || (mainBorn && has(`${main}:${p}`))) {
      refuse(`${p} already exists; land install writes the status files`);
    }
  }

  const pageSt = lstat(path.join(top, RULE_PAGE));
  let pageBytes = null;
  if (pageSt !== null) {
    if (pageSt.isSymbolicLink() || !pageSt.isFile()) refuse(`${RULE_PAGE} is a link or not a regular file`);
    pageBytes = fs.readFileSync(path.join(top, RULE_PAGE));
  }
  // A page HEAD holds must be in the working tree as committed, a regular file on both sides with
  // the same bytes; an untracked page keeps its text.
  if (born && has(`HEAD:${RULE_PAGE}`)) {
    const mode = hardGit(top, ['ls-tree', 'HEAD', '--', RULE_PAGE]).split(' ')[0];
    const regular = mode === '100644' || mode === '100755';
    const blob = regular ? hardGit(top, ['cat-file', 'blob', `HEAD:${RULE_PAGE}`], { buffer: true }) : null;
    if (blob === null || pageBytes === null || !pageBytes.equals(blob)) refuse(`${RULE_PAGE} has changes not committed; commit or undo them first`);
  }
  // An existing page must be on main and the same on HEAD: install checks its text against main,
  // so a page main does not hold could not be checked and would reach the rule page unread.
  if (pageBytes !== null) {
    const blobOf = (ref) => {
      try {
        return hardGit(top, ['rev-parse', '--verify', '-q', `${ref}:${RULE_PAGE}`]).trim();
      } catch {
        return null;
      }
    };
    const onMain = mainBorn ? blobOf(main) : null;
    if (onMain === null || !born || blobOf('HEAD') !== onMain) refuse(`${RULE_PAGE} is not committed; commit it on main first, or remove it`);
  }
  if (pageBytes !== null && !isUtf8(pageBytes)) refuse(NOT_UTF8);
  const pageText = pageBytes === null ? null : pageBytes.toString('utf8');
  const placed = placeRuleBlock(pageText, v, source);
  if (placed.value === null || placed.problems.length > 0) refuse(`${RULE_PAGE}: ${placed.problems[0] ?? 'no block was made'}`);
  if (pageText !== null && extractRuleBlock(pageText) !== null) refuse(`${RULE_PAGE} already holds a Wideawake block`);
  if (checkRuleBlock(placed.value, v, RULE_PAGE, source).length > 0) refuse(`${RULE_PAGE}: the block would not check`);

  const files = [
    [PROJECT_FILE, text, 0o644],
    ...Object.entries(handover).map(([p, b]) => [p, b, 0o755]),
    ...Object.entries(made.value).map(([p, t]) => [p, t, 0o644]),
    [RULE_PAGE, placed.value, null],
  ];
  return { top, version, files, born, pageBytes, source, trailer: v.principal.words_trailer, mainBorn };
}

// Undoes a failed run: removes only the files it created, restores the rule page's bytes, and
// unstages only the paths it staged. Returns what could not be undone.
function undo(top, { created, pageBytes, pageWritten, staged, born }) {
  const left = [];
  // Unstaged first, while the index still matches the working tree (git rm --cached on an unborn
  // HEAD refuses an entry that differs from both the file and HEAD).
  if (staged.length > 0) {
    try {
      if (born) git(top, 'reset', '-q', '--', ...staged);
      else git(top, 'rm', '--cached', '-q', '--ignore-unmatch', '--', ...staged);
    } catch {
      left.push(...staged);
    }
  }
  for (const p of [...created].reverse()) {
    try {
      fs.unlinkSync(path.join(top, p));
    } catch (e) {
      if (e.code !== 'ENOENT' && !left.includes(p)) left.push(p);
    }
  }
  if (pageWritten) {
    try {
      fs.writeFileSync(path.join(top, RULE_PAGE), pageBytes);
    } catch {
      if (!left.includes(RULE_PAGE)) left.push(RULE_PAGE);
    }
  }
  return left;
}

// A path as one word for sh, zsh and bash: bare when it holds only safe characters, else in
// single quotes with each ' written as '\''.
const shellWord = (s) => (/^[A-Za-z0-9._/@+-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

// What init ends with: the steps from the committed install branch to a landed install.
export function closingBlock({ trailer, versionRoot, mainBorn, born }) {
  const land = shellWord(`${versionRoot}/core/scripts/land.mjs`);
  const step3 = mainBorn
    ? ['3. Switch to main and run:']
    : born
      ? [
          '3. This version needs your trunk named main. Rename your local trunk with this command (it renames only the local branch, not any shared copy):',
          'git branch -m <your trunk> main',
          'Then switch to main and run:',
        ]
      : ['3. Stay on piece/wideawake-install and run:'];
  return [
    'Next, with the principal:',
    '1. Read them the whole of wideawake.yaml.',
    '2. Write the install message in a file outside this repository (under $TMPDIR, say): a first line "Install Wideawake", a blank line, the whole of wideawake.yaml, a blank line, then this one line, starting at the left edge, with their words and the date they said them:',
    `${trailer}: "<their words>" (<YYYY-MM-DD>)`,
    ...step3,
    `node ${land} install --from <your Wideawake clone> -F <that file>`,
    'If the denials are not yet committed on main, make or change no .claude/settings.json until the landing has gone through: a new or changed file stops land install, so move it aside if you already have.',
    'Then do the settings step and commit that one file on main yourself; land install cannot take it:',
    'git add .claude/settings.json && git commit -m "Deny push and deploy to sessions"',
    '',
  ].join('\n');
}

export async function run(argv, { cwd = process.cwd(), home = process.env.HOME, today = null, versionRoot = OWN_ROOT, readAfterHash = undefined } = {}) {
  const a = parse(argv);
  if (a === null) {
    process.stderr.write(USAGE);
    return 2;
  }
  if (a['core-from'] === 'system') {
    process.stderr.write(SYSTEM_LINE);
    return 1;
  }
  try {
    const { started } = narrowProcessPath(cwd);
    const { top, version, files, born, pageBytes, source, trailer, mainBorn } = plan(a, { cwd, home, today, versionRoot, readAfterHash, started });
    const paths = files.map(([p]) => p);
    const done = { created: [], pageBytes, pageWritten: false, staged: [], born };
    try {
      for (const [p, data, mode] of files) {
        const to = path.join(top, p);
        if (p === RULE_PAGE && pageBytes !== null) done.pageWritten = true;
        else done.created.push(p);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, data);
        if (mode !== null) fs.chmodSync(to, mode);
      }
      done.staged = paths; // before the add, so an add that fails partway is still unstaged
      git(top, 'add', '--', ...paths);
      git(top, 'update-index', '--add', '--chmod=+x', '--', ...HANDOVER.map((s) => `scripts/${s}`));
      // The index must hold exactly this run's paths, submodules included.
      const inIndex = hardGit(top, ['diff', '--cached', '--name-only', '-z', '--no-renames', '--ignore-submodules=none']).split('\0').filter(Boolean);
      const extra = inIndex.filter((p) => !paths.includes(p));
      const missing = paths.filter((p) => !inIndex.includes(p));
      if (extra.length > 0 || missing.length > 0) {
        throw new Error(`the index holds ${extra.length > 0 ? `${extra[0]}, which is not init's` : `no change to ${missing[0]}`}`);
      }
      // --include commits the index as staged (the modes set above); --only would re-read the
      // modes from disk, which core.fileMode false does not trust. Nothing else was staged.
      git(top, 'commit', '-q', '--include', '-m', `Install Wideawake ${version}`, '--', ...paths);
    } catch (e) {
      const left = undo(top, done);
      process.stderr.write(`init: failed: ${String(e.message).split('\n')[0]}\n${left.map((p) => `left: ${p}\n`).join('')}`);
      return 1;
    }
    const short = git(top, 'rev-parse', '--short', 'HEAD').trim();
    process.stdout.write(`${paths.map((p) => `wrote ${p}\n`).join('')}committed ${short} on ${BRANCH}\n${settingsBlock(source)}`);
    process.stdout.write(closingBlock({ trailer, versionRoot, mainBorn, born }));
    return 0;
  } catch (e) {
    const own = e instanceof Refusal ? e.message : e.message === UNREADABLE_WORKTREES ? `init: ${UNREADABLE_WORKTREES}` : null;
    process.stderr.write(`${own ?? `init: failed: ${String(e.message).split('\n')[0]}`}\n`);
    return 1;
  }
}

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
