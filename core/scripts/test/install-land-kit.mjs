// What the install test files share: a project with its install branch, the edits a row makes to it, and
// what a landing or a refusal leaves.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { mkTmp, write } from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

export const BRANCH = 'piece/wideawake-install';
export const BASE = { 'src/a.txt': 'a\n' };
export const WORDS = 'Principal-words: "install it" (2026-12-01)';
export const STATUS_FILES = ['docs/product/status.json', 'docs/product/status.md'];
export function maybe(fn) {
  try {
    return fn();
  } catch {
    return null;
  }
}
export const tipOf = (repo, ref) => maybe(() => kitGit(repo, 'rev-parse', '--verify', '-q', ref).trim());
export const show = (repo, ref, p) => kitGit(repo, 'show', `${ref}:${p}`);
export const porcelain = (repo) => kitGit(repo, 'status', '--porcelain', '-uall');

// A project with init run in it, a wideawake repository with the change log, the version copy.
// `files`, `claude`, `settings`: what main holds before init (none given: an empty repository,
// no main). `check`: the project file's check path. `changelog(hash)`: { entries } or { raw }.
// `exec`: a path of `files` made executable on main.
export function scenario({ files, claude, settings, check, changelog, exec } = {}) {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const log = changelog ? changelog(copy.hash) : { entries: [{ version: '0.1.0', hash: copy.hash }] };
  const upstream = wideawakeRepo(log.entries ?? [], { raw: log.raw });
  const given = files !== undefined || claude !== undefined || settings !== undefined;
  const repo = exec ? execOnMain(files, exec) : projectRepo(given ? { files, claude, settings } : {});
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers(check ? { check } : {})], {
    cwd: repo, env, encoding: 'utf8', timeout: 120_000,
  });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  return { home, tmp, copy, upstream, repo, env, hasMain: given };
}

// The file that makes a path in the project executable on main, then the branch cut again from it.
export function execOnMain(files, p) {
  const repo = projectRepo({ files });
  fs.chmodSync(path.join(repo, p), 0o755);
  kitGit(repo, 'checkout', '-q', 'main');
  kitGit(repo, 'add', '--', p);
  kitGit(repo, 'commit', '-q', '--amend', '--no-edit');
  kitGit(repo, 'branch', '-f', BRANCH, 'main');
  kitGit(repo, 'checkout', '-q', BRANCH);
  return repo;
}

// Folds these files (null removes one) into init's one commit on the install branch, so the branch
// stays one commit as init makes it.
export function commitOn(s, files, { chmod } = {}) {
  write(s.repo, files);
  kitGit(s.repo, 'add', '-A', '--', ...Object.keys(files));
  if (chmod) {
    for (const p of Object.keys(files)) fs.chmodSync(path.join(s.repo, p), chmod === '--chmod=+x' ? 0o755 : 0o644);
    kitGit(s.repo, 'update-index', chmod, '--', ...Object.keys(files));
  }
  kitGit(s.repo, 'commit', '-q', '--amend', '--no-edit');
}

// Rewrites the branch's wideawake.yaml and re-places the rule page's block for it; `extra` files
// go into the same commit.
export function editYaml(s, fn, extra = {}) {
  const yaml = fn(fs.readFileSync(path.join(s.repo, 'wideawake.yaml'), 'utf8'));
  const project = readProject(yaml, 'wideawake.yaml').value;
  const files = { ...extra, 'wideawake.yaml': yaml };
  if (project !== null && project.core_from !== 'system') {
    files['CLAUDE.md'] = placeRuleBlock(fs.readFileSync(path.join(s.repo, 'CLAUDE.md'), 'utf8'), project).value;
  }
  commitOn(s, files);
}

// The message the principal's words make: the file as it was read to them, then the dated trailer.
export function messageFor(s, { trailer = WORDS, file = true, edit } = {}) {
  let yaml = show(s.repo, BRANCH, 'wideawake.yaml');
  if (edit) yaml = edit(yaml);
  return `Install Wideawake 0.1.0\n\n${file ? `${yaml}\n` : ''}${trailer === null ? '' : `${trailer}\n`}`;
}

// Runs `land install` from the copy; on main when it exists, as a project is when it is installed.
export function install(s, { msg = messageFor(s), from = s.upstream, copyDir = s.copy.dir, args, stayOn } = {}) {
  if (s.hasMain && stayOn === undefined) kitGit(s.repo, 'checkout', '-q', 'main');
  s.before = stateOf(s);
  s.mainBefore = tipOf(s.repo, 'refs/heads/main');
  s.tip = tipOf(s.repo, `refs/heads/${BRANCH}`);
  const file = path.join(s.tmp, 'message.txt');
  fs.writeFileSync(file, msg);
  const argv = args ?? ['install', ...(from === null ? [] : ['--from', from]), '-F', file];
  return spawnSync(process.execPath, [path.join(copyDir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', ...argv], {
    cwd: s.repo, env: s.env, encoding: 'utf8', timeout: 120_000,
  });
}

export const stateOf = (s) => ({
  main: tipOf(s.repo, 'refs/heads/main'),
  branch: tipOf(s.repo, `refs/heads/${BRANCH}`),
  head: maybe(() => kitGit(s.repo, 'symbolic-ref', '--short', 'HEAD').trim()),
  porcelain: porcelain(s.repo),
});

// One `land: refused:` line matching the pattern, and the repository as it was.
export function assertRefused(s, run, pattern) {
  const r = run();
  const before = s.before; // taken by install(), once the checkout is where the landing runs from
  assert.equal(r.status, 1, `exit ${r.status}, stdout ${r.stdout}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  const lines = r.stderr.trim().split('\n');
  assert.equal(lines.length, 1, r.stderr);
  assert.match(lines[0], /^land: refused: /);
  assert.match(lines[0], pattern);
  assert.deepEqual(stateOf(s), before, 'main, the branch, HEAD and the checkout are as they were');
  return lines[0];
}
