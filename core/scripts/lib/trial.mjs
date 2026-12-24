// The trial: before main moves, the tree about to land is tried in a private temporary repository,
// with the project's real scripts, the version the tree pins, the given home and its Node. In the
// project's repository it writes loose objects and nothing else, as the project's own git does.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { shownLine } from './check-protected.mjs';
import { gitIn, treeWith, writeBlob } from './land-git.mjs';
import { endTrial, killGroup, linkOnTheWay, lstatOrNull } from './project-check.mjs';
import { cleanEnvCarryingNothing } from './tree.mjs';

export { endTrial };

const SCRIPTS = ['status', 'land', 'check'];
const KEPT = 1 << 20; // of each stream of a run; the rest is read and dropped
const DRAIN = 1000; // how long a stream may stay open after its run has exited
const NOTHING = 'land: refused: nothing to land\n';
const MOST = 300; // characters of a run's or git's line that a problem shows
const NODE_HEADER = /^(?:file:\/\/|node:|\/).*:\d+$/; // what Node prints first for an error nothing caught
const ERROR_LINE = /^[A-Za-z]*Error(?: \[\w+\])?: /;

// The repository's own value of a key, or null: the environment reads no user or system level. An
// unset key answers with a default, so that nothing is read from git's words: git may warn on stderr
// at every call.
function ownValue(root, env, key) {
  const unset = 'wideawake-unset';
  const value = gitIn(root, ['config', '--default', unset, '--get', key], { env }).replace(/\n$/, '');
  return value === unset ? null : value;
}

// { mode, oid } of the blob at p in a tree, or null.
function blobAt(repo, env, tree, p) {
  const m = /^(\d{6}) blob ([0-9a-f]+)\t/.exec(gitIn(repo, ['--literal-pathspecs', 'ls-tree', tree, '--', p], { env }));
  return m ? { mode: m[1], oid: m[2] } : null;
}

const commitOf = (repo, env, tree) => gitIn(repo, ['commit-tree', tree, '-m', 'trial'], { env }).trim();
const moveMain = (repo, env, tree) => gitIn(repo, ['update-ref', 'refs/heads/main', commitOf(repo, env, tree)], { env });

// Dated after every file in the checkout: git compares a file no older than its index by content,
// and CRLF under a text attribute then reads as changed.
function dateIndex(repo) {
  const later = new Date(Date.now() + 1000);
  fs.utimesSync(path.join(repo, '.git', 'index'), later, later);
}

// A new repository in `dir` that borrows the project's objects, with `treeId` as main and checked
// out whole: no template, no hooks, no filter driver, and of the project's settings only the object
// format, the two of line endings and the one of composed names (macOS).
function makeRepository(dir, root, treeId, env) {
  const repo = path.join(dir, 'checkout');
  const template = path.join(dir, 'template');
  const hooks = path.join(dir, 'hooks');
  fs.mkdirSync(template);
  fs.mkdirSync(hooks);
  const format = gitIn(root, ['rev-parse', '--show-object-format'], { env }).trim();
  const objects = gitIn(root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], { env }).replace(/\n$/, '');
  gitIn(dir, ['init', '-q', `--template=${template}`, `--object-format=${format}`, '-b', 'main', repo], { env });
  fs.mkdirSync(path.join(repo, '.git', 'objects', 'info'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'objects', 'info', 'alternates'), `${objects}\n`);
  const settings = [['core.hooksPath', hooks], ['user.name', 'Wideawake trial'], ['user.email', 'trial']];
  for (const key of ['core.autocrlf', 'core.eol']) {
    const value = ownValue(root, env, key);
    if (value !== null) settings.push([key, value]);
  }
  // written even where the project has no such key, since init turns it on for macOS
  settings.push(['core.precomposeunicode', ownValue(root, env, 'core.precomposeunicode') ?? 'false']);
  for (const [key, value] of settings) gitIn(repo, ['config', key, value], { env });
  moveMain(repo, env, treeId);
  // one step, with no index yet, so that the index keeps each file's stat data
  gitIn(repo, ['read-tree', '--reset', '-u', treeId], { env });
  dateIndex(repo);
  return repo;
}

// Why the runs may not start, or null; when null the three scripts hold their blobs' exact bytes.
// Nothing is written or run through a link.
function placeScripts(repo, env, treeId, statusPaths) {
  for (const p of statusPaths) {
    // status writes these: through a link it would write outside the trial
    if (linkOnTheWay(repo, p) || lstatOrNull(path.join(repo, p))?.isSymbolicLink()) return { name: 'status', why: `${p} is a link in the tree` };
  }
  const found = [];
  for (const name of SCRIPTS) {
    const p = `scripts/${name}`;
    const blob = blobAt(repo, env, treeId, p);
    if (blob === null || !['100644', '100755'].includes(blob.mode) || linkOnTheWay(repo, p)) return { name, why: 'it is not a file in the tree' };
    found.push([p, blob]);
  }
  for (const [p, { mode, oid }] of found) {
    const file = path.join(repo, p);
    fs.rmSync(file, { force: true });
    fs.writeFileSync(file, gitIn(repo, ['cat-file', 'blob', oid], { env, buffer: true }), { flag: 'wx' });
    fs.chmodSync(file, 0o755);
  }
  // Their stat data is forgotten, since a size differs where line endings were converted. One call:
  // a second would read an index just written, and compare by content what is as young as that.
  gitIn(repo, ['update-index', ...found.flatMap(([p, { mode, oid }]) => ['--cacheinfo', mode, oid, p])], { env });
  dateIndex(repo);
  return null;
}

// Reads a stream to its end and keeps its first KEPT bytes.
function kept(stream) {
  const parts = [];
  let size = 0;
  stream?.on('data', (data) => {
    if (size >= KEPT) return;
    const part = data.subarray(0, KEPT - size);
    parts.push(part);
    size += part.length;
  });
  return () => Buffer.concat(parts).toString('utf8');
}

// Runs one of the trial's scripts in its own process group, which is killed whole at the time limit,
// and once the script exits. Resolves to { code, late, stdout, stderr }, or { unstarted } holding the
// spawn error's code.
function runScript(repo, name, args, { env, live, timeout }) {
  return new Promise((resolve) => {
    const unstarted = (e) => resolve({ unstarted: e.code ?? 'spawn failed' });
    let child;
    try {
      child = spawn(path.join(repo, 'scripts', name), args, { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    } catch (e) {
      unstarted(e);
      return;
    }
    live.child = child;
    live.pgid = child.pid ?? null;
    const stdout = kept(child.stdout);
    const stderr = kept(child.stderr);
    let late = false;
    let drain = null;
    const timer = setTimeout(() => {
      late = true;
      killGroup(live);
    }, timeout);
    const stop = () => {
      clearTimeout(timer);
      if (live.child === child) live.child = null;
      killGroup(live);
    };
    child.on('error', (e) => {
      stop();
      unstarted(e);
    });
    child.on('exit', () => {
      stop();
      // something that left the group may still hold a stream open
      drain = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
      }, DRAIN);
    });
    child.on('close', (code) => {
      clearTimeout(drain);
      resolve({ code: code ?? 1, late, stdout: stdout(), stderr: stderr() });
    });
  });
}

const linesOf = (r) => [r.stderr, r.stdout].flatMap((text) => text.split(/\r?\n/)).filter((line) => line.trim() !== '');

// What a run said, in one line. For an error nothing caught, Node's first line names a file in a
// private copy that is gone by the time it is read, so the error's own line is taken.
function said(r) {
  const [first, ...later] = linesOf(r);
  if (first !== undefined && NODE_HEADER.test(first)) return later.find((line) => ERROR_LINE.test(line)) ?? first;
  return first;
}

// A line safe to print: no control or bidirectional character.
export const safeLine = (line) => shownLine(line).replace(/\p{Cc}/gu, (c) => `\\x${c.codePointAt(0).toString(16).padStart(2, '0')}`);

// A line as a problem shows it: safe to print, and no longer than MOST.
function printable(line) {
  // twice MOST is enough to fill it, and escaping only lengthens
  return [...safeLine(line.slice(0, 2 * MOST))].slice(0, MOST).join('');
}

// The final tree: the tree tried with the status files the run wrote. The project writes its new
// objects itself, so its own settings (core.sharedRepository) hold for them.
function withStatusFiles(repo, root, treeId, statusPaths) {
  const status = new Map();
  const edits = new Map();
  for (const p of statusPaths) {
    const bytes = fs.readFileSync(path.join(repo, p));
    const mode = blobAt(root, cleanEnvCarryingNothing(), treeId, p)?.mode ?? '100644';
    edits.set(p, { oid: writeBlob(root, bytes), mode });
    status.set(p, bytes.toString('utf8'));
  }
  return { status, finalId: treeWith(root, treeId, edits) };
}

// The five steps, in order. Resolves to { status, treeId, problem }: the status files the version
// wrote and the final tree holding them, or the one line saying why the version cannot run the
// project. `live` holds the run's child and the trial's folder for the clean-up of a signal.
export async function runTrial({ root, treeId, version, statusPaths, home, live, timeout = 60_000 }) {
  const no = (problem) => ({ status: null, treeId: null, problem });
  const failed = (name, why) => no(`Wideawake ${version} cannot run this project: scripts/${name}: ${printable(why)}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'land-trial-'));
  live.trial = dir;
  try {
    const env = cleanEnvCarryingNothing();
    let repo;
    let unfit;
    try {
      repo = makeRepository(dir, root, treeId, env);
      unfit = placeScripts(repo, env, treeId, statusPaths);
    } catch (e) {
      // git's own message, without the words gitIn puts before it
      const why = String(e.message).replace(/^git \S* failed: /, '').split('\n')[0];
      // gitIn's words for a git that said nothing and gave no status: a signal ended it, as Ctrl-C does
      if (why === 'exit status null') return no('the trial was stopped');
      return no(`Wideawake ${version} could not be tried: ${printable(why)}`);
    }
    if (unfit !== null) return failed(unfit.name, unfit.why);
    // gone before the run, so that the files read after it are the ones it wrote
    for (const p of statusPaths) if (lstatOrNull(path.join(repo, p))?.isFile()) fs.unlinkSync(path.join(repo, p));
    const tmp = path.join(dir, 'tmp');
    fs.mkdirSync(tmp);
    const how = { env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp }, live, timeout };
    // one run: null when it answers as `asked` says, else the refusal it makes
    const answers = async (name, args, asked) => {
      const r = await runScript(repo, name, args, how);
      if (r.unstarted !== undefined) return failed(name, `it could not be started (${r.unstarted})`);
      if (r.late) return failed(name, `it did not finish in ${timeout / 1000} seconds`);
      return asked(r) ? null : failed(name, said(r) ?? `it exited ${r.code}`);
    };
    const exitsZero = (r) => r.code === 0;

    let refusal = await answers('status', [], exitsZero);
    if (refusal !== null) return refusal;
    const unwritten = statusPaths.find((p) => !lstatOrNull(path.join(repo, p))?.isFile());
    if (unwritten !== undefined) return failed('status', `it wrote no ${unwritten}`);
    const { status, finalId } = withStatusFiles(repo, root, treeId, statusPaths);
    // the trial's index and main follow: -m keeps the stat data of what did not change, and -i lets
    // the status files the run wrote differ from the index
    gitIn(repo, ['read-tree', '-i', '-m', finalId], { env });
    dateIndex(repo);
    moveMain(repo, env, finalId);
    refusal =
      (await answers('status', ['--check'], exitsZero)) ??
      (await answers('land', ['pages', '-m', 'trial'], (r) => r.code === 1 && `${r.stdout}${r.stderr}` === NOTHING)) ??
      // sh also exits 2 on a syntax error, so the line is asked for too
      (await answers('check', ['start-proof'], (r) => r.code === 2 && (linesOf(r)[0] ?? '').startsWith('usage: ')));
    return refusal ?? { status, treeId: finalId, problem: null };
  } finally {
    endTrial(live);
  }
}
