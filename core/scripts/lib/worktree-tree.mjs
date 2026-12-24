// The working tree as a git tree: no filter driver runs and nothing is written to the repository. One
// view (attrs.mjs withView: a borrowed folder under the system's temporary folder that shares only the
// object store, with no config) holds HEAD's tree in its own index; every working path goes through
// update-index there, so the objects it hashes live in the view and go with it.
// Attributes are read at HEAD's tree, as the landing reads them, so an uncommitted .gitattributes
// change is not applied as `add -A` would apply it.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanEnv, cleanEnvCarryingNothing, git, gitTry, treeOf } from './tree.mjs';
import { NAME_BYTES, eolSettings, groups, headTreeId, withView } from './attrs.mjs';
import { objectFormat } from './object-format.mjs';
import { mainOf } from './main-ref.mjs';

const UNREAD = 'git could not read the working tree';

function isFolder(root, name) {
  try {
    return fs.lstatSync(path.join(root, name)).isDirectory();
  } catch {
    return false;
  }
}

// Every path git lists in the repository (tracked, or untracked and not ignored), read in the real
// repository, which hashes nothing; and every path of HEAD's tree, so a deletion is seen.
function workingPaths(root, headTree) {
  const ls = spawnSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, env: cleanEnv(root), maxBuffer: 1 << 30 });
  if (ls.status !== 0) throw new Error(UNREAD);
  const names = new Set();
  for (const n of ls.stdout.toString('utf8').split('\0')) if (n !== '') names.add(n.replace(/\/+$/, ''));
  const tree = spawnSync('git', ['ls-tree', '-r', '-z', '--name-only', '--full-tree', headTree], { cwd: root, env: cleanEnv(root), maxBuffer: 1 << 30 });
  if (tree.status !== 0) throw new Error(UNREAD);
  for (const n of tree.stdout.toString('utf8').split('\0')) if (n !== '') names.add(n);
  return [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

// The merge of main and the working tree, made in the view: the working tree becomes a commit whose
// parent is HEAD (fixed names, an empty email and a fixed date, all given as environment, so no config is
// read), then `merge-tree --write-tree --no-messages <main> <that commit>`, the landing's form. Both stay in
// the view's own object store; the view has no config, so no merge driver is found. null when the merge
// does not succeed (a conflict, or no tree id).
const FIXED = { GIT_AUTHOR_NAME: 'check', GIT_AUTHOR_EMAIL: '', GIT_AUTHOR_DATE: '@0 +0000', GIT_COMMITTER_NAME: 'check', GIT_COMMITTER_EMAIL: '', GIT_COMMITTER_DATE: '@0 +0000' };
function mergedTree(root, run, workId, mainCommit) {
  const gitDir = run('rev-parse', '--absolute-git-dir');
  if (gitDir.status !== 0) throw new Error(UNREAD);
  const env = { ...cleanEnvCarryingNothing(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_DIR: gitDir.stdout.toString('utf8').trim(), ...FIXED };
  const head = gitTry(root, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}');
  const parent = head === null || head.trim() === '' ? [] : ['-p', head.trim()];
  const made = spawnSync('git', ['commit-tree', workId, ...parent, '-m', 'the working tree'], { cwd: root, env, encoding: 'utf8' });
  if (made.status !== 0) throw new Error(UNREAD);
  const mt = run('merge-tree', '--write-tree', '--no-messages', mainCommit, made.stdout.trim());
  const id = mt.stdout.toString('utf8').split('\n')[0].trim();
  const afterId = mt.status === 0 && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id) ? id : null;
  return { afterId, head: parent[1] ?? null };
}

// Whether a shallow clone's merge is the one the whole history gives. Where the cut hides a better common
// commit, git merges from an older one with no sign. A hidden common commit is reached only through a cut
// commit's parents, and a cut commit below the merge base we see leads only to that base's own history, which
// adds nothing: so no cut commit may lie above the base. When main or HEAD is itself the base, no common
// commit is better, whatever is cut. With more than one base, never trusted: a cut at or below one of them
// can hide that it holds another, and then it is no base at all. A git call that fails: not trusted.
function cutTrusted(root, cutFile, main, head) {
  try {
    const lines = (...args) => git(root, ...args).split('\n').filter((l) => l !== '');
    const bases = lines('merge-base', '--all', main, head);
    if (bases.length !== 1) return false;
    if (bases.includes(main) || bases.includes(head)) return true;
    const cut = new Set(fs.readFileSync(cutFile, 'utf8').split('\n'));
    return !lines('rev-list', main, head, '--not', ...bases).some((id) => cut.has(id));
  } catch {
    return false;
  }
}

// -> fn({ git, mainId, baseId, workId, afterId, cutHides, main, base, work, after, format, eol }). `git(args, { input })` runs git in
// the view and returns stdout as text, throwing on a non-zero exit. The view is removed when fn returns.
//   format, eol  the repository's object format and end-of-line settings, as read once for the view
//   mainId  refs/heads/main^{tree}
//   baseId  the tree of the merge base of HEAD and main; main's tree when HEAD is main or they share none
//   workId  the tree of the working files, hashed as their raw bytes
//   afterId the merge of main and the working tree (mergedTree); null when it does not merge cleanly
//   cutHides in a shallow clone, the merge could not be made or cannot be trusted (cutTrusted)
export function withWorktreeTree(root, fn) {
  const c = { root, format: objectFormat(root), eol: eolSettings(root) };
  const headTree = headTreeId(root);
  const names = workingPaths(root, headTree);
  // read once, so every tree below is of the same commit
  const mainCommit = mainOf((args) => git(root, ...args));
  const mainId = git(root, 'rev-parse', '--verify', '--end-of-options', `${mainCommit}^{tree}`).trim();
  const mergeBase = gitTry(root, 'merge-base', 'HEAD', mainCommit);
  const baseId = mergeBase === null || mergeBase.trim() === ''
    ? mainId
    : git(root, 'rev-parse', '--verify', '--end-of-options', `${mergeBase.trim()}^{tree}`).trim();
  return withView(c, headTree, (run) => {
    const viewGit = (args, { input } = {}) => {
      const r = input === undefined ? run(...args) : run.input(input, ...args);
      if (r.status !== 0) throw new Error(`git ${args.find((a) => !a.startsWith('-')) ?? ''} failed`);
      return r.stdout.toString('utf8');
    };
    if (run('read-tree', headTree).status !== 0) throw new Error(UNREAD);
    // the view borrows the objects only: a shallow clone's cut goes with them, or git walks past it
    // and finds no merge at all
    const cut = git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'shallow').replace(/\n$/, '');
    const shallow = fs.existsSync(cut);
    if (shallow) fs.copyFileSync(cut, path.join(viewGit(['rev-parse', '--absolute-git-dir']).trim(), 'shallow'));
    const add = (list) => run.input(Buffer.from(list.map((n) => `${n}\0`).join('')), 'update-index', '--add', '--remove', '--replace', '-z', '--stdin');
    const folders = [];
    for (const part of groups(names, (n) => Buffer.byteLength(n) + 1, NAME_BYTES)) {
      if (add(part).status === 0) continue;
      // Defensive: no known case reaches this branch. A tracked `b.txt` replaced by the folder
      // `b.txt/y.txt` adds fine alone, because update-index is given --replace. A path that still fails
      // alone is skipped only when it is a folder on disk and the view's index holds entries under it
      // (checked once every path is in); any other failure is an error, and HEAD's entry is never kept in
      // its place.
      for (const n of part) {
        if (add([n]).status === 0) continue;
        if (!isFolder(root, n)) throw new Error(UNREAD);
        folders.push(n);
      }
    }
    for (const n of folders) {
      const ls = run('--literal-pathspecs', 'ls-files', '-z', '--', `${n}/`);
      if (ls.status !== 0 || ls.stdout.length === 0) throw new Error(UNREAD);
    }
    const workId = viewGit(['write-tree']).trim();
    const { afterId, head } = mergedTree(root, run, workId, mainCommit);
    const cutHides = shallow && (afterId === null || !cutTrusted(root, cut, mainCommit, head));
    return fn({
      git: viewGit,
      mainId,
      baseId,
      workId,
      afterId,
      cutHides,
      main: treeOf(viewGit, mainId),
      base: treeOf(viewGit, baseId),
      work: treeOf(viewGit, workId),
      after: afterId === null ? null : treeOf(viewGit, afterId),
      format: c.format,
      eol: c.eol,
    });
  });
}
