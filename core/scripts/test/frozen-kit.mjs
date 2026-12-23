// A project installed by a published release itself: the release's commit is found in this
// history by the hash in its change log entry, and its own init and land install run as real
// processes. Nothing here reads or writes the real home; every folder is a temp folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readChangelog } from '../lib/changelog.mjs';
import { hardGit, treeHash } from '../lib/version.mjs';
import { mkTmp } from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..', '..', '..');

// The UTC day when called, which is always today somewhere on Earth.
export const today = () => new Date().toISOString().slice(0, 10);

// The hash in the version's entry, from the working tree's change log.
function releasedHash(repo, version) {
  const log = readChangelog(fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8'), { approval: false });
  const hash = log.value?.get(version)?.hash;
  assert.ok(hash, `the change log has an entry for ${version}: ${log.problems.join('; ')}`);
  return hash;
}

// The newest commit reachable from HEAD that touched the change log and whose core is the release.
export function releasedCommit(repo, version) {
  const hash = releasedHash(repo, version);
  const commits = hardGit(repo, ['log', '--format=%H', 'HEAD', '--', 'CHANGELOG.md']).split('\n').filter(Boolean);
  const commit = commits.find((id) => treeHash(repo, id, { scope: true }).hash === hash);
  if (commit === undefined) {
    throw new Error(`no commit in this history holds the core of ${version} (${hash}); in a shallow clone, run git fetch --unshallow`);
  }
  return commit;
}

// One clone of this repository at each release's commit, made once a process.
const checkouts = new Map();
function checkout(version) {
  if (!checkouts.has(version)) {
    // found first, so that a shallow clone shows its own message rather than the clone's
    const commit = releasedCommit(ROOT, version);
    const dir = mkTmp('released-');
    // shared: other work may write to the object store while a copy of it would be made
    kitGit(dir, 'clone', '-q', '--no-checkout', '--shared', ROOT, '.');
    kitGit(dir, 'checkout', '-q', commit);
    checkouts.set(version, dir);
  }
  return checkouts.get(version);
}

// Runs a command in the project as a real process, with nothing of this process's environment.
export function run(p, command, args) {
  const r = spawnSync(command, args, { cwd: p.repo, env: p.env, encoding: 'utf8', timeout: 600_000 });
  return { status: r.status, signal: r.signal, error: r.error, stdout: r.stdout, stderr: r.stderr };
}

// scripts/<name> takes its Node from the record in the stand-in home.
export const runScript = (p, name, args) => run(p, path.join(p.repo, 'scripts', name), args);

export function ran(r, what) {
  // a time limit or a failed start leaves no exit status: the signal and the error say which
  const ended = [r.signal, r.error?.message].filter(Boolean).join(', ');
  assert.equal(r.status, 0, `${what}: exit ${r.status}${ended && ` (${ended})`}\n${r.stdout}${r.stderr}`);
  return r;
}

export function frozenProject({ version = '0.1.0' } = {}) {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, version, { from: checkout(version) });
  assert.equal(copy.hash, releasedHash(ROOT, version), `the copy of ${version} is the published one`);
  const repo = projectRepo({ files: { 'README.md': '# Tea stand\n' } });
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
  const p = { home, tmp, repo, env, hash: copy.hash, clone: (entries) => wideawakeRepo(entries) };
  const scripts = path.join(copy.dir, 'core', 'scripts');

  ran(run(p, process.execPath, [path.join(scripts, 'init.mjs'), ...initAnswers()]), 'init');
  const yaml = kitGit(repo, 'show', 'piece/wideawake-install:wideawake.yaml');
  kitGit(repo, 'switch', '-q', 'main');
  const message = path.join(tmp, 'install-message.txt');
  fs.writeFileSync(message, `Install Wideawake ${version}\n\n${yaml}\nPrincipal-words: "Install it as read." (${today()})\n`);
  const upstream = p.clone([{ version, hash: copy.hash }]);
  ran(run(p, process.execPath, [path.join(scripts, 'land.mjs'), 'install', '--from', upstream, '-F', message]), 'land install');
  return p;
}
