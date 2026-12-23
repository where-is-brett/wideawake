// The releases: each change log entry's hash is the hash of its own commit's tree, and a release
// without the principal's Approved line goes nowhere. These tests read the real repository's history
// and never write to it; every write is in a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readChangelog } from '../lib/changelog.mjs';
import { hardGit, inVersion, treeHash, VERSION_RE } from '../lib/version.mjs';
import { mkTmp } from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const TOP = hardGit(here, ['rev-parse', '--show-toplevel']).replace(/\n$/, '');
const BRANCH = 'piece/wideawake-install';

const maybe = (fn) => {
  try {
    return fn();
  } catch {
    return null;
  }
};

// The log read without the Approved requirement: that line is the principal's to add.
function logOf(text) {
  const log = readChangelog(text, { approval: false });
  assert.deepEqual(log.problems, []);
  assert.ok(log.value !== null);
  return log.value;
}

test("each change log hash is its own commit's", () => {
  const versionFile = fs.readFileSync(path.join(TOP, 'VERSION'), 'utf8');
  assert.ok(versionFile.endsWith('\n'), 'VERSION ends in a newline');
  const version = versionFile.slice(0, -1);
  assert.match(version, VERSION_RE);
  const log = logOf(fs.readFileSync(path.join(TOP, 'CHANGELOG.md'), 'utf8'));
  assert.ok(log.size > 0, 'the log has an entry');
  assert.equal([...log.keys()][0], version, "VERSION is the log's first entry");

  // the commits that touched the log, oldest first
  const commits = hardGit(TOP, ['log', '--format=%H', '--reverse', '--', 'CHANGELOG.md']).split('\n').filter(Boolean);
  assert.ok(commits.length > 0, 'the log has a history');
  for (const [v, entry] of log) {
    const c = commits.find((id) => {
      const text = maybe(() => hardGit(TOP, ['show', `${id}:CHANGELOG.md`]));
      if (text === null) return false;
      const old = readChangelog(text, { approval: false }).value;
      return old !== null && old.get(v)?.hash === entry.hash;
    });
    assert.ok(c, `${v}: a commit gives the entry's hash`);
    const result = treeHash(TOP, c, { scope: true });
    assert.deepEqual(result.problems, [], `${v}: the commit hashes`);
    assert.equal(result.hash, entry.hash, `${v}: the commit's tree hash is the entry's`);
    assert.equal(hardGit(TOP, ['show', `${c}:VERSION`]), `${v}\n`, `${v}: VERSION at the commit`);
    const parents = hardGit(TOP, ['rev-list', '--parents', '-n', '1', c]).trim().split(' ').slice(1);
    assert.ok(parents.length > 0, `${v}: the commit has a parent`);
    const names = hardGit(TOP, ['diff', '--name-only', '--no-renames', parents[0], c]).split('\n').filter(Boolean);
    assert.deepEqual(names, ['CHANGELOG.md'], `${v}: the commit changes only the change log`);
    const tag = `refs/tags/v${v}`;
    if (maybe(() => hardGit(TOP, ['rev-parse', '--verify', '--quiet', `${tag}^{commit}`])) !== null) {
      assert.equal(treeHash(TOP, tag, { scope: true }).hash, entry.hash, `${v}: the tag's tree hash is the entry's`);
    }
  }
});

// An entry's text, from its heading to the next one or the end.
function entryText(text, version) {
  const start = text.search(new RegExp(`^## ${version.replaceAll('.', '\\.')} \\(`, 'm'));
  assert.ok(start >= 0, `${version}: has an entry`);
  const next = text.slice(start + 1).search(/^## /m);
  return { start, end: next === -1 ? text.length : start + 1 + next };
}

test('the 0.1.0 entry is as it was published', () => {
  const text = fs.readFileSync(path.join(TOP, 'CHANGELOG.md'), 'utf8');
  const { start, end } = entryText(text, '0.1.0');
  const entry = text.slice(start, end).trimEnd() + '\n';
  assert.match(entry, /^Hash: sha256:b2808f828fe9429eb4354e635a05350418660ecd300e9612fa1ab77de3485c6a$/m);
  assert.equal(createHash('sha256').update(entry).digest('hex'), '3177ab6a069b49db84ab9b7484f0ccb223a92db417d405d4bbdd545151228370');
});

test('the install kit\'s version folder holds only the paths of a version', () => {
  const home = tmpHome();
  const copy = versionCopy(home, '0.1.0');
  const found = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(copy.dir, rel), { withFileTypes: true })) {
      const p = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else found.push(p);
    }
  };
  walk('');
  assert.ok(found.includes('VERSION'), 'the folder holds VERSION');
  assert.ok(found.some((p) => p.startsWith('core/')), 'the folder holds core/');
  assert.deepEqual(found.filter((p) => !inVersion(p)), [], 'nothing outside a version is in the folder');
});

test("a release without the principal's Approved line goes nowhere", () => {
  const raw = fs.readFileSync(path.join(TOP, 'CHANGELOG.md'), 'utf8');
  // The newest entry that needs an Approved line (a minor or major) loses it in this test's own copy,
  // so the row still holds once a release is approved. An older entry's line is never taken instead.
  const newest = [...logOf(raw).keys()].find((v) => v.endsWith('.0'));
  const { start, end } = entryText(raw, newest);
  const text = raw.slice(0, start) + raw.slice(start, end).replace(/^Approved:.*\n/m, '') + raw.slice(end);
  const missing = `${newest} has no Approved line`;
  // read as the install reads it, the log has one problem: the missing line
  const own = readChangelog(text);
  assert.equal(own.value, null);
  assert.equal(own.problems.length, 1, own.problems.join('\n'));
  assert.ok(own.problems[0].endsWith(missing), own.problems[0]);

  // install from a wideawake repository holding this log refuses, and nothing lands
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([], { raw: text });
  const repo = projectRepo({ files: { 'src/a.txt': 'a\n' } });
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], {
    cwd: repo, env, encoding: 'utf8', timeout: 120_000,
  });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  kitGit(repo, 'checkout', '-q', 'main');
  const state = () => ({
    main: kitGit(repo, 'rev-parse', 'refs/heads/main').trim(),
    branch: kitGit(repo, 'rev-parse', `refs/heads/${BRANCH}`).trim(),
    head: kitGit(repo, 'symbolic-ref', '--short', 'HEAD').trim(),
    porcelain: kitGit(repo, 'status', '--porcelain', '-uall'),
  });
  const before = state();
  const message = path.join(tmp, 'message.txt');
  fs.writeFileSync(message, `Install Wideawake 0.1.0\n\n${kitGit(repo, 'show', `${BRANCH}:wideawake.yaml`)}\nPrincipal-words: "install it" (2026-12-13)\n`);
  const landAt = path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs');
  const run = (...args) => spawnSync(process.execPath, [landAt, '2026-12-13', ...args], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });

  const refused = run('install', '--from', upstream, '-F', message);
  assert.equal(refused.status, 1, `exit ${refused.status}, stdout ${refused.stdout}, stderr ${refused.stderr}`);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /^land: refused: /);
  assert.ok(refused.stderr.split('\n')[0].includes(missing), refused.stderr);
  assert.deepEqual(state(), before, 'nothing landed');

  // there is no release form
  const release = run('release', '0.1.0');
  assert.equal(release.status, 2, `exit ${release.status}, stderr ${release.stderr}`);
  assert.equal(release.stdout, '');
  assert.deepEqual(state(), before, 'nothing landed');

  // the same log with a made-up Approved line, in this temp folder only, reads clean
  const added = text.slice(0, start) + text.slice(start).replace(/^(Hash: .*)$/m, '$1\nApproved: a made-up line for this test, 2026-12-13');
  assert.notEqual(added, text);
  const clean = readChangelog(added);
  assert.deepEqual(clean.problems, []);
  assert.equal(clean.value.get(newest).approved, 'a made-up line for this test, 2026-12-13');
});
