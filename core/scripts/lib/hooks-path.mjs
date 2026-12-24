// What a branch could change that git runs or reads at the landing commit. A landing is refused while
// the git directory lies in the work tree anywhere but .git; while git reads, or an include names, a
// configuration file in the work tree, or a user-config file git would read lies there (present or not),
// each path resolved link by link as the operating system opens it; while the hooks folder (core.hooksPath, or git's own when it is
// unset) is a folder in the work tree that no git_hooks: entry covers; and while a hook in that folder
// runs a file in the work tree that no git_hooks: entry covers.
// Read once, at the repository's root, with every configuration level the merge reads.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanEnv, runEnv, insideByIdentity, relByIdentity, placeByIdentity } from './tree.mjs';

const DATA_VOLUME = '/System/Volumes/Data';
import { norm } from './protected.mjs';
import { refuse } from './refusal.mjs';
import { splitKey } from './config-names.mjs';

const CANNOT_READ = "git cannot read the repository's configuration";
const UNRESOLVED = 'core.hooksPath cannot be resolved';

const git = (root, args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', env: cleanEnv(root), stdio: ['ignore', 'pipe', 'ignore'] });
// The canonical path (the volume's own case, no links), or null when the path does not exist.
const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
};

const MAX_LINKS = 40;

// The longest existing prefix canonicalised, the rest as it is.
function canonical(p) {
  const rest = [];
  let up = p;
  for (;;) {
    const r = real(up);
    if (r !== null) return rest.length ? path.join(r, ...rest) : r;
    const parent = path.dirname(up);
    if (parent === up) return p;
    rest.unshift(path.basename(up));
    up = parent;
  }
}

// Walks the raw value component by component, as the operating system does: `..` after a link goes
// to the link target's parent, a link is followed (counted), and a missing component ends the walk with
// the rest appended. The value is never normalised first.
// `seen` takes, in walk order, the paths that need cover when they lie in the work tree: a folder the walk
// leaves by `..`, a link, and the missing component where the walk stops. Descending through a plain
// existing folder needs none.
class Unread extends Error {}
function walk(raw, start, seen) {
  let cur = raw.startsWith('/') ? '/' : start;
  const queue = raw.split('/');
  let links = 0;
  while (queue.length) {
    const c = queue.shift();
    if (c === '' || c === '.') continue;
    if (c === '..') {
      seen.push(canonical(cur));
      cur = path.dirname(cur);
      continue;
    }
    const next = path.join(cur, c);
    let st;
    try {
      st = fs.lstatSync(next);
    } catch (e) {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') {
        const whole = path.join(next, ...queue.filter((x) => x !== '' && x !== '.'));
        seen.push(path.join(canonical(cur), c));
        return canonical(whole);
      }
      throw new Unread();
    }
    if (st.isSymbolicLink()) {
      seen.push(path.join(canonical(cur), c));
      if (++links > MAX_LINKS) refuse(UNRESOLVED);
      let target;
      try {
        target = fs.readlinkSync(next);
      } catch {
        throw new Unread();
      }
      if (target.startsWith('/')) cur = '/';
      queue.unshift(...target.split('/'));
    } else {
      cur = next;
    }
  }
  return canonical(cur);
}
const within = (p, dir) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

const relOf = (base, p) => path.relative(base, p).split(path.sep).join('/') || '.';
const stdoutLine = (r) => String(r.stdout).replace(/\n$/, '');

// The git directory (the common one, or the worktree's own) may lie in the work tree only at <root>/.git.
function refuseGitDirInside(root, realRoot, dirs) {
  const dotGit = path.join(realRoot, '.git');
  for (const d of dirs) {
    if (within(d, realRoot)) {
      if (!within(d, dotGit)) refuse(`the git directory ${relOf(realRoot, d)} is inside the work tree; Wideawake lands only with it at .git or outside`);
      continue;
    }
    // another spelling of a place in the work tree (other case, NFD, /System/Volumes/Data): judged by
    // identity, the same test the PATH narrowing makes; a path that cannot be read to decide is named so
    const place = placeByIdentity(root, d);
    if (place.where === 'unknown') refuse(`the git directory ${d}, which cannot be read to decide whether it lies in the work tree`);
    if (place.where === 'inside' && place.rel !== '.git' && !place.rel.startsWith('.git/')) {
      refuse(`the git directory ${place.rel === '' ? '.' : place.rel} is inside the work tree; Wideawake lands only with it at .git or outside`);
    }
  }
}

const INCLUDE_KEY = /^(include|includeif\..*)\.path$/is;

// The entries of a config listing made with -z: [{ origin, key, value }]; origin only with --show-origin.
function entriesOf(out, withOrigin) {
  const parts = String(out).split('\0');
  if (parts[parts.length - 1] === '') parts.pop();
  const res = [];
  for (let i = 0; i < parts.length; ) {
    const origin = withOrigin ? parts[i++] : null;
    const kv = parts[i++] ?? '';
    const nl = kv.indexOf('\n');
    res.push({ origin, key: nl < 0 ? kv : kv.slice(0, nl), value: nl < 0 ? null : kv.slice(nl + 1) });
  }
  return res;
}

// A path as git hands it to the operating system: an absolute string as it is, a relative one after
// `base` and a slash. Never folded: `..` after a link is the walk's to resolve.
const rawJoin = (base, p) => (p.startsWith('/') ? p : `${base}/${p}`);

// An include value as git builds the path it opens: `~/` after HOME, a relative value after the folder
// of the file that holds it (the holder's own raw string). Null when it cannot be resolved.
function includeTarget(value, holder) {
  if (value === null || value === '') return null;
  if (value === '~' || value.startsWith('~/')) {
    const home = process.env.HOME;
    if (typeof home !== 'string' || !path.isAbsolute(home)) return null;
    return `${home}${value.slice(1)}`;
  }
  if (value.startsWith('~') || value.startsWith('%(prefix)/')) return null;
  return rawJoin(path.dirname(holder), value);
}

// Where a raw path lies in the work tree outside the git directories, as the operating system reaches
// it: the place the walk ends, the lexical path, then every link, `..` and missing part on the way.
// Null, { rel } (the repository-relative path) or { unknown: raw } (a part cannot be read to decide). A
// path the walk cannot resolve otherwise (a loop) refuses with CANNOT_READ.
function inTreeOf(lexRoot, realRoot, gitDirs) {
  return (raw) => {
    const seen = [];
    let end;
    try {
      end = walk(raw, lexRoot, seen);
    } catch (e) {
      if (!(e instanceof Unread)) refuse(CANNOT_READ);
      // a part cannot be read: a path whose text, or whose parts read so far, already lie in the work tree
      // keep the in-tree answer; any other is named as unreadable
      const lexical = path.resolve(lexRoot, raw);
      if (within(lexical, lexRoot) && !gitDirs.some((g) => within(lexical, g))) return { rel: relOf(lexRoot, lexical) };
      for (const p of seen) {
        if (p !== realRoot && within(p, realRoot) && !gitDirs.some((g) => within(p, g))) return { rel: relOf(realRoot, p) };
      }
      return { unknown: raw };
    }
    const inside = (p, base) => within(p, base) && !gitDirs.some((g) => within(p, g));
    if (inside(end, realRoot)) return { rel: relOf(realRoot, end) };
    const lex = path.resolve(lexRoot, raw);
    if (inside(lex, lexRoot)) return { rel: relOf(lexRoot, lex) };
    for (const p of seen) {
      if (p !== realRoot && inside(p, realRoot)) return { rel: relOf(realRoot, p) };
    }
    // by identity: other-case, NFD and /System/Volumes/Data spellings of a place in the work tree count as
    // inside, the same test the PATH narrowing makes; a path that cannot be read to decide is named so
    const where = placeByIdentity(lexRoot, end).where;
    if (where === 'unknown') return { unknown: raw };
    if (where === 'inside') {
      const plain = end.startsWith(`${DATA_VOLUME}/`) ? end.slice(DATA_VOLUME.length) : end;
      if (gitDirs.some((g) => within(end, g) || within(plain, g))) return null;
      return { rel: within(plain, realRoot) ? relOf(realRoot, plain) : plain };
    }
    return null;
  };
}
const unreadLine = (head, raw) => `${head} ${raw}, which cannot be read to decide whether it lies in the work tree`;
// Refuses when an inTreeOf answer is { rel } (with the caller's line) or { unknown } (with the unread line).
function refuseIfIn(answer, head, line) {
  if (answer === null) return;
  if (answer.unknown !== undefined) refuse(unreadLine(head, answer.unknown));
  refuse(line(answer.rel));
}

// The one stated exception to the single narrowed environment: the configuration listing and the include
// walk read every level, because a user or system config that includes a work-tree file must be refused,
// and only a listing at every level sees it. No program can run from it: no pager, editor or prompt.
function everyLevelEnv(root) {
  return { ...runEnv(root), GIT_PAGER: 'cat', PAGER: 'cat', GIT_EDITOR: ':', VISUAL: ':', EDITOR: ':', GIT_TERMINAL_PROMPT: '0' };
}
const gitEveryLevel = (root, args) => spawnSync('git', ['--no-pager', ...args], { cwd: root, encoding: 'utf8', env: everyLevelEnv(root), stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 });

// Every configuration file git reads, and every file an include names (active or not, at any depth),
// must lie outside the work tree or inside the git directory: a branch could change it.
function refuseConfigInTree(root, inTree) {
  const listed = gitEveryLevel(root, ['config', '--list', '--show-origin', '--includes', '-z']);
  if (listed.status !== 0) refuse(CANNOT_READ);
  const entries = entriesOf(listed.stdout, true);
  const holderOf = (e) => rawJoin(root, e.origin.slice('file:'.length));
  for (const e of entries) {
    if (!e.origin.startsWith('file:')) continue;
    refuseIfIn(inTree(holderOf(e)), 'git reads its configuration from', (rel) => `git reads its configuration from ${rel}, a file in the work tree`);
  }
  // the includes: from the files listed, then from each file they name, active or not
  const queue = entries.filter((e) => e.origin.startsWith('file:') && INCLUDE_KEY.test(e.key)).map((e) => ({ value: e.value, holder: holderOf(e) }));
  const read = new Set();
  let steps = 0;
  while (queue.length) {
    const { value, holder } = queue.shift();
    if (++steps > 1000) refuse(CANNOT_READ);
    const target = includeTarget(value, holder);
    if (target === null) refuse(CANNOT_READ);
    refuseIfIn(inTree(target), 'the configuration includes', (rel) => `the configuration includes ${rel}, a file in the work tree`);
    // a target that does not exist (or dangles) is read by nobody now; the walk above judged where it would be
    const realTarget = real(target);
    if (realTarget === null || read.has(realTarget)) continue;
    read.add(realTarget);
    let st;
    try {
      st = fs.statSync(realTarget);
    } catch {
      refuse(CANNOT_READ);
    }
    if (!st.isFile()) continue;
    const own = gitEveryLevel(root, ['config', '--file', realTarget, '--list', '-z']);
    if (own.status !== 0) refuse(CANNOT_READ);
    for (const e of entriesOf(own.stdout, false)) {
      if (INCLUDE_KEY.test(e.key)) queue.push({ value: e.value, holder: target });
    }
  }
}

// A filter command (clean, smudge, process) that runs something in the work tree is refused at the start:
// the branch decides that file. A command that cannot be judged is refused too: quoting, expansion, a glob,
// an operator, braces ({ }), a tilde that is not the start of a ~/ word, a word NAME= or NAME+= at any
// position (an option such as --x=1 starts with - and is not one), and a % that is not a whole placeholder.
// Words are judged one by one: the placeholders %f and %% are skipped; an option (-x) is judged only by the
// part after its first =; ~/ is read against HOME; any word that starts with / or holds a slash is judged by
// where it ends up, at any position; a bare name that is not the first word is judged by whether the
// checkout or a local branch's top tree holds it. The first word with no slash is a PATH lookup, judged by
// the PATH git runs with. "Where it ends up" is one test, placeByIdentity (tree.mjs), shared with the PATH
// narrowing: it gives inside, outside or unknown, with links resolved and other-case, NFD and
// /System/Volumes/Data spellings counted as inside. An unknown path, one that cannot be read to decide, is
// refused with the cannot-be-read line. After the words, a first word whose last path part (any
// letter case, bare or a path) is on the named list is refused with its own line: a program that only
// starts another (env, command, exec, nice, nohup, time, xargs, sudo, doas, xcrun, arch, caffeinate,
// taskpolicy, timeout, stdbuf, sandbox-exec, script, ssh-agent and the g-prefixed genv, gnice, gtimeout,
// gstdbuf, gnohup), in every shape, or a shell or interpreter that can read its program from standard input
// (sh, bash, zsh, dash, ksh, fish, csh, tcsh, python, node, deno, bun, perl, ruby, php, lua, tclsh,
// osascript, pwsh, Rscript, each with an optional version suffix of digits and dots). An interpreter other
// than bun, Rscript, lua and deno passes only as exactly two words with an absolute second word, outside the
// work tree by identity, that does not start with - (so no option, no relative path, no placeholder) and is
// a regular file (links followed) whose real path is not under /dev or /proc. A word that names a file in
// the work tree gets the in-tree line first.
// Before every other test, a command holding any character outside printable ASCII (U+0020 to U+007E: a
// tab, a line break, a non-breaking space, an accented letter) cannot be judged, so the words are split on
// plain spaces only and the ~/ test looks for a plain space before the tilde.
// A bare word is compared to a branch's top names after norm (NFKC, then lower case), not as written.
const NOT_PRINTABLE_ASCII = /[^\x20-\x7e]/;
const UNJUDGEABLE = /["'$`\\*?[\];|&<>(){}]/;
// (a) words that only start another program; (b) shells and interpreters that can take their program from
// standard input. Matched on the last path part of the first word, in any letter case; their arguments are
// not judged.
const STARTERS = new Set([
  'env', 'command', 'exec', 'nice', 'nohup', 'time', 'xargs', 'sudo', 'doas', 'xcrun', 'arch',
  'caffeinate', 'taskpolicy', 'timeout', 'stdbuf', 'sandbox-exec', 'script', 'ssh-agent',
  'genv', 'gnice', 'gtimeout', 'gstdbuf', 'gnohup',
]);
const INTERPRETER = /^(sh|bash|zsh|dash|ksh|fish|csh|tcsh|python|node|deno|bun|perl|ruby|php|lua|tclsh|osascript|pwsh|Rscript)[0-9.]*$/i;
// bun, Rscript and lua read code from the working folder even when given a script (bunfig.toml, .Rprofile,
// lua's package.path holding ./?.lua), and a filter runs at the repository's root. deno may take its
// configuration from a deno.json it finds by itself. None of the four has the two-word allowance.
const NO_ALLOWANCE = /^(bun|Rscript|lua|deno)[0-9.]*$/i;
// True when p, links followed, is a regular file whose real path is neither /dev nor /proc nor under them (in
// lower case). Any error, a missing file included, is false.
function regularOutsideDev(p) {
  try {
    const real = fs.realpathSync.native(p).toLowerCase();
    for (const d of ['/dev', '/proc']) if (real === d || real.startsWith(`${d}/`)) return false;
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
// the placeholders git documents for a filter command: %f (the path) and %% (a percent sign)
const PLACEHOLDER = /^(%f|%%)$/;
const FILTER_COMMANDS = ['clean', 'smudge', 'process'];
const plainName = (d) => (/^[A-Za-z0-9._-]{1,64}$/.test(d) ? d : '*');
function refuseFilterRuns(root, inTree) {
  const env = everyLevelEnv(root);
  const listed = gitEveryLevel(root, ['config', '--list', '--show-scope', '--show-origin', '--includes', '-z']);
  if (listed.status !== 0) refuse(CANNOT_READ);
  const parts = String(listed.stdout).split('\0');
  if (parts[parts.length - 1] === '') parts.pop();
  let tops = null;
  const topNames = () => {
    if (tops !== null) return tops;
    tops = new Set();
    // by the commit listed: a name looked up again can give another branch's commit
    const refs = git(root, ['for-each-ref', '--format=%(objectname)', 'refs/heads/']);
    if (refs.status !== 0) refuse(CANNOT_READ);
    for (const commit of stdoutLine(refs).split('\n').filter(Boolean)) {
      const t = git(root, ['ls-tree', '--name-only', '-z', commit]);
      if (t.status !== 0) refuse(CANNOT_READ);
      for (const n of String(t.stdout).split('\0')) if (n !== '') tops.add(n);
    }
    return tops;
  };
  let normed = null;
  const topNormed = () => (normed ??= new Set([...topNames()].map((n) => norm(n))));
  for (let i = 0; i + 2 < parts.length + 0; i += 3) {
    const scope = parts[i];
    const kv = parts[i + 2] ?? '';
    const nl = kv.indexOf('\n');
    if (nl < 0) continue;
    const key = splitKey(kv.slice(0, nl));
    if (key === null || key.section !== 'filter' || !FILTER_COMMANDS.includes(key.variable)) continue;
    const owner = scope === 'local' || scope === 'worktree' ? "the repository's" : scope === 'global' || scope === 'system' ? "the user's" : null;
    if (owner === null) continue;
    const start = `${owner} filter ${plainName(key.name)}`;
    const cmd = kv.slice(nl + 1);
    let bad = NOT_PRINTABLE_ASCII.test(cmd) || UNJUDGEABLE.test(cmd);
    for (let t = cmd.indexOf('~'); !bad && t >= 0; t = cmd.indexOf('~', t + 1)) {
      if (!((t === 0 || cmd[t - 1] === ' ') && cmd[t + 1] === '/')) bad = true;
    }
    if (bad) refuse(`${start} runs a command that cannot be judged`);
    const words = cmd.split(/ +/).filter((w) => w !== '');
    if (words.some((w) => ASSIGNMENT.test(w))) refuse(`${start} runs a command that cannot be judged`);
    for (let n = 0; n < words.length; n++) {
      let w = words[n];
      if (PLACEHOLDER.test(w)) continue;
      if (w.startsWith('-')) {
        const eq = w.indexOf('=');
        if (eq < 0) continue;
        w = w.slice(eq + 1);
        if (PLACEHOLDER.test(w)) continue;
      }
      if (w.includes('%')) refuse(`${start} runs a command that cannot be judged`);
      if (w === '') continue;
      if (w.startsWith('~/')) {
        if (typeof env.HOME !== 'string' || !path.isAbsolute(env.HOME)) refuse(`${start} runs a command that cannot be judged`);
        w = `${env.HOME}${w.slice(1)}`;
      }
      let rel = null;
      if (w.startsWith('/') || w.includes('/')) rel = inTree(w);
      else if (n > 0 && (fs.lstatSync(path.join(root, w), { throwIfNoEntry: false }) || topNormed().has(norm(w)))) rel = { rel: w };
      refuseIfIn(rel, `${start} runs`, (r) => `${start} runs ${r}, a file in the work tree`);
    }
    // after the words, so a word that names a file in the work tree is refused with that line first
    // An interpreter (not bun, Rscript, lua or deno) passes only as exactly two words, the second an absolute
    // path outside the work tree by identity, to a regular file whose real path is outside /dev and /proc; a
    // class (a) word is refused in every shape.
    const lastPart = words.length > 0 ? path.basename(words[0]) : '';
    const onlyInterpreter = INTERPRETER.test(lastPart) && !STARTERS.has(lastPart.toLowerCase());
    const allowed =
      onlyInterpreter && !NO_ALLOWANCE.test(lastPart) && words.length === 2 && words[1].startsWith('/') &&
      !insideByIdentity(root, words[1]) && regularOutsideDev(words[1]);
    if (!allowed && words.length > 0 && (STARTERS.has(lastPart.toLowerCase()) || INTERPRETER.test(lastPart))) {
      refuse(`${start} starts a shell, an interpreter or a program that only starts another; put the command in an executable file outside the project and name that file`);
    }
  }
}

// The user-config files git would read, whether they exist or not: $XDG_CONFIG_HOME/git/config (or
// ~/.config/git/config when it is unset or empty), then ~/.gitconfig, from the environment git runs with.
function refuseUserConfigInTree(root, inTree) {
  const env = cleanEnv(root);
  const home = typeof env.HOME === 'string' && env.HOME !== '' ? env.HOME : null;
  const xdg = typeof env.XDG_CONFIG_HOME === 'string' && env.XDG_CONFIG_HOME !== '' ? env.XDG_CONFIG_HOME : null;
  const paths = [];
  if (xdg !== null) paths.push(`${xdg}/git/config`);
  else if (home !== null) paths.push(`${home}/.config/git/config`);
  if (home !== null) paths.push(`${home}/.gitconfig`);
  for (const p of paths) {
    refuseIfIn(inTree(rawJoin(root, p)), 'git reads its configuration from', (rel) => `git reads its configuration from ${rel}, a file in the work tree`);
  }
}

// True when core.hooksPath is set and the folder it reaches (the same walk refuseHooksPath makes, link by
// link) lies outside the repository: neither in the work tree nor in the git directory. False when it is
// unset, or when git or the walk cannot say.
// The hooks folder as git reaches it, read once: the root and common-dir setup, the core.hooksPath value
// (empty when unset), and the folder the walk ends at with the places it passed. `strict` refuses with the
// landing's lines where git or the walk cannot say; otherwise it returns null for that, and a null folder
// when core.hooksPath is unset. `prepare(dirs)` runs after the common dir is read and before the
// configuration is, for the checks the landing makes first.
function hooksFolder(root, { strict = false, prepare = null } = {}) {
  const bad = (line) => {
    if (strict) refuse(line);
    return null;
  };
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (common.status !== 0) return bad(CANNOT_READ);
  const lexRoot = path.resolve(root);
  const realRoot = real(root) ?? lexRoot;
  const lexCommon = path.resolve(root, stdoutLine(common));
  const realCommon = real(lexCommon) ?? lexCommon;
  const dirs = { lexRoot, realRoot, lexCommon, realCommon };
  if (prepare !== null) prepare(dirs);

  const cfg = git(root, ['config', '--type=path', '--get', 'core.hooksPath']);
  if (cfg.status !== 0 && (strict ? cfg.status !== 1 : true)) {
    if (!strict && cfg.status === 1) return { ...dirs, value: '', folder: null, seen: [] };
    return bad(CANNOT_READ);
  }
  const value = cfg.status === 0 ? stdoutLine(cfg) : '';
  if (value === '' && !strict) return { ...dirs, value, folder: null, seen: [] };
  const seen = [];
  let folder;
  try {
    if (value !== '') folder = walk(value, realRoot, seen);
    else {
      // no core.hooksPath: the hooks folder git uses, walked the same way
      const where = git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks']);
      if (where.status !== 0) return bad(CANNOT_READ);
      folder = walk(path.resolve(root, stdoutLine(where)), realRoot, seen);
    }
  } catch (e) {
    if (e instanceof Unread) return bad(UNRESOLVED);
    if (strict) throw e;
    return null;
  }
  return { ...dirs, value, folder, seen };
}

export function hooksPathOutside(root) {
  const h = hooksFolder(root);
  if (h === null || h.folder === null) return false;
  const inCommon = within(h.folder, h.realCommon) || within(h.folder, h.lexCommon);
  // inside the work tree by its path, or by identity (the stricter answer wins; a path that cannot be read counts as inside)
  const inRoot = within(h.folder, h.realRoot) || insideByIdentity(root, h.folder);
  return !inRoot && !inCommon;
}

export function refuseHooksPath(root, gitHooks) {
  let inTree;
  const h = hooksFolder(root, {
    strict: true,
    prepare: ({ lexRoot, realRoot, lexCommon, realCommon }) => {
      const own = git(root, ['rev-parse', '--absolute-git-dir']);
      if (own.status !== 0) refuse(CANNOT_READ);
      const lexOwn = path.resolve(root, stdoutLine(own));
      const realOwn = real(lexOwn) ?? lexOwn;
      refuseGitDirInside(root, realRoot, [realCommon, realOwn]);
      inTree = inTreeOf(lexRoot, realRoot, [realCommon, lexCommon, realOwn, lexOwn]);
      refuseConfigInTree(root, inTree);
      refuseFilterRuns(root, inTree);
    },
  });
  const { lexRoot, realRoot, lexCommon, realCommon, value, folder, seen: walked } = h;

  const entries = (gitHooks ?? []).map((e) => norm(e).replace(/\/+$/, ''));
  const covered = (rel) => {
    const n = norm(rel);
    return entries.some((e) => e !== '' && (n === e || n.startsWith(`${e}/`)));
  };
  const checkWith = (line, unknownLine) => (p, base, dirs) => {
    if (p === null) return;
    let rel;
    if (within(p, base)) {
      if (dirs.some((g) => within(p, g))) return;
      rel = relOf(base, p);
    } else {
      // another spelling of a place in the work tree (other case, NFD, /System/Volumes/Data): inside by
      // identity; a path that cannot be read to decide is named as such
      const place = placeByIdentity(root, p);
      if (place.where === 'outside') return;
      if (place.where === 'unknown') refuse(unknownLine(p));
      rel = place.rel === '' ? '.' : place.rel;
      const gitRels = dirs.map((g) => (within(g, realRoot) ? relOf(realRoot, g) : relByIdentity(root, g))).filter((r) => r !== null && r !== '');
      if (gitRels.some((g) => rel === g || rel.startsWith(`${g}/`))) return;
    }
    if (!covered(rel)) refuse(line(rel));
  };

  if (value !== '') {
    const check = checkWith((rel) => `core.hooksPath names ${rel}, a folder in the repository that no git_hooks: entry covers`, (p) => `core.hooksPath names ${p}, which cannot be read to decide whether it lies in the repository`);
    const lexical = path.resolve(root, value);
    const seen = walked;
    // the lexical path, against the root as given and as resolved
    check(lexical, lexRoot, [lexCommon, realCommon]);
    if (realRoot !== lexRoot) check(lexical, realRoot, [lexCommon, realCommon]);
    // the path's real folder
    check(folder, realRoot, [realCommon, lexCommon]);
    // then, in walk order, the folders left by `..`, the links and the missing component on the way that
    // lie strictly inside the work tree: a later change to one of them could make git run hooks from a
    // folder a branch adds
    for (const p of seen) {
      if (p !== realRoot) check(p, realRoot, [realCommon, lexCommon]);
    }
  } else {
    // no core.hooksPath: the hooks folder git uses, walked the same way
    const check = checkWith((rel) => `the hooks folder is ${rel}, a folder in the repository that no git_hooks: entry covers`, (p) => `the hooks folder is ${p}, which cannot be read to decide whether it lies in the repository`);
    check(folder, realRoot, [realCommon, lexCommon]);
    for (const p of walked) {
      if (p !== realRoot) check(p, realRoot, [realCommon, lexCommon]);
    }
  }

  // each hook in that folder: where it resolves, and every link on the way, outside the work tree or covered
  let names = [];
  try {
    names = fs.readdirSync(folder).sort();
  } catch (e) {
    if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') refuse(UNRESOLVED);
  }
  for (const n of names) {
    const full = path.join(folder, n);
    const st = fs.lstatSync(full, { throwIfNoEntry: false });
    if (!st || (st.isDirectory() && !st.isSymbolicLink())) continue;
    const check = checkWith((rel) => `hook ${n} runs ${rel}, a file in the repository that no git_hooks: entry covers`, (p) => `hook ${n} runs ${p}, which cannot be read to decide whether it lies in the repository`);
    const seen = [];
    let target;
    try {
      target = walk(full, realRoot, seen);
    } catch (e) {
      if (e instanceof Unread) refuse(`hook ${n} cannot be read to decide whether what it runs lies in the repository`);
      throw e;
    }
    for (const p of seen) {
      if (p !== realRoot) check(p, realRoot, [realCommon, lexCommon]);
    }
    check(target, realRoot, [realCommon, lexCommon]);
  }

  // last, the user-config files git would read, present or not (after the checks above, so their lines
  // speak first where both apply)
  refuseUserConfigInTree(root, inTree);
}
