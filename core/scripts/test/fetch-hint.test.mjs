// The two fetch hints: their wording, the hand-over scripts that carry literal copies of it, and the
// JavaScript refusals that call it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { fetchLine, refetchLine } from '../lib/fetch-hint.mjs';
import { mkTmp } from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const HANDOVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'handover');
const CLONE = '<your Wideawake clone>';

test('fetchLine and refetchLine are the fixed texts, character for character', () => {
  assert.equal(fetchLine('0.2.0'), `fetch it: node ${CLONE}/core/scripts/fetch.mjs 0.2.0 --from ${CLONE}`);
  assert.equal(
    refetchLine('0.2.0'),
    `remove ~/.wideawake/versions/0.2.0 yourself, then fetch it: node ${CLONE}/core/scripts/fetch.mjs 0.2.0 --from ${CLONE}`,
  );
  assert.equal(fetchLine('1.12.3'), `fetch it: node ${CLONE}/core/scripts/fetch.mjs 1.12.3 --from ${CLONE}`);
});

// Each `no` call on a line, with its run of double-quoted arguments (escaped quotes allowed).
const QUOTED = /"(?:[^"\\]|\\.)*"/g;
const NO_CALL = /(?:\|\| |; |&& |\) |^\s*)no ((?:"(?:[^"\\]|\\.)*"\s*)+)/g;

function hintLines(text) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(NO_CALL)) {
      const args = m[1].match(QUOTED);
      if (args.length < 2) continue;
      const last = args[args.length - 1].slice(1, -1);
      if (last.includes('$ver')) out.push({ n: i + 1, text: last.replaceAll('$ver', '0.2.0') });
    }
  });
  return out;
}

test('the hand-over scripts print the hints', () => {
  const text = fs.readFileSync(path.join(HANDOVER, 'check'), 'utf8');
  const lines = text.split('\n');
  const checkAt = lines.findIndex((l) => l.includes('[0-9]+\\.[0-9]+\\.[0-9]+')) + 1;
  assert.ok(checkAt > 0, 'the version form check is there');
  const found = hintLines(text);
  assert.equal(found.length, 12, `the hint lines: ${JSON.stringify(found)}`);
  const count = (want) => found.filter((f) => f.text === want).length;
  assert.equal(count(fetchLine('0.2.0')), 9);
  assert.equal(count(refetchLine('0.2.0')), 1);
  assert.equal(count('remove $rec yourself, then ' + fetchLine('0.2.0')), 1);
  assert.equal(count("Node's path holds =; install Node in a folder without =, then " + fetchLine('0.2.0')), 1);
  for (const f of found) {
    assert.doesNotMatch(f.text, /wideawake fetch|fetch Wideawake/);
    assert.ok(f.n > checkAt, `line ${f.n} comes after the version form check on line ${checkAt}`);
  }
});

// init, and land install, run from a version copy whose folder under the home is missing.
function emptyHomeRefusal(version) {
  const homeA = tmpHome();
  const homeB = tmpHome();
  const tmpdir = mkTmp('tmpdir-');
  const copy = versionCopy(homeA, version);
  const repo = projectRepo({ files: { 'src/a.txt': 'a\n' } });
  return { homeA, homeB, tmpdir, copy, repo };
}

test('init run from a copy whose version folder is missing ends its refusal with the fetch line', () => {
  const s = emptyHomeRefusal('0.1.0');
  const env = { PATH: '/usr/bin:/bin', HOME: s.homeB, TMPDIR: s.tmpdir, ...DEV_TOOLS };
  const r = spawnSync(process.execPath, [path.join(s.copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], {
    cwd: s.repo, env, encoding: 'utf8', timeout: 120_000,
  });
  assert.equal(r.status, 1, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.ok(r.stderr.startsWith('init: refused: '), r.stderr);
  assert.ok(r.stderr.includes('is not the installed Wideawake 0.1.0'), r.stderr);
  assert.ok(r.stderr.endsWith(`; ${fetchLine('0.1.0')}\n`), r.stderr);
});

test('land install run from a copy whose version folder is missing ends its refusal with the fetch line', () => {
  const s = emptyHomeRefusal('0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: s.copy.hash }]);
  const envA = { PATH: '/usr/bin:/bin', HOME: s.homeA, TMPDIR: s.tmpdir, ...DEV_TOOLS };
  const init = spawnSync(process.execPath, [path.join(s.copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], {
    cwd: s.repo, env: envA, encoding: 'utf8', timeout: 120_000,
  });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  kitGit(s.repo, 'checkout', '-q', 'main');
  const yaml = kitGit(s.repo, 'show', 'piece/wideawake-install:wideawake.yaml');
  const file = path.join(s.tmpdir, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const envB = { PATH: '/usr/bin:/bin', HOME: s.homeB, TMPDIR: s.tmpdir, ...DEV_TOOLS };
  const r = spawnSync(
    process.execPath,
    [path.join(s.copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file],
    { cwd: s.repo, env: envB, encoding: 'utf8', timeout: 120_000 },
  );
  assert.equal(r.status, 1, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.ok(r.stderr.startsWith('land: refused: '), r.stderr);
  assert.ok(r.stderr.includes('is not the installed Wideawake 0.1.0'), r.stderr);
  assert.ok(r.stderr.endsWith(`; ${fetchLine('0.1.0')}\n`), r.stderr);
});

// The other side: the version folder exists under the home but is not the folder the code runs from.
test('init run from a copy that is not the installed folder ends its refusal with no fetch line', () => {
  const s = emptyHomeRefusal('0.1.0');
  const there = path.join(s.homeB, '.wideawake', 'versions', '0.1.0');
  fs.mkdirSync(there, { recursive: true });
  const env = { PATH: '/usr/bin:/bin', HOME: s.homeB, TMPDIR: s.tmpdir, ...DEV_TOOLS };
  const r = spawnSync(process.execPath, [path.join(s.copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], {
    cwd: s.repo, env, encoding: 'utf8', timeout: 120_000,
  });
  assert.equal(r.status, 1, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  const own = fs.realpathSync(s.copy.dir);
  assert.equal(
    r.stderr,
    `init: refused: ${own} is not the installed Wideawake 0.1.0 (this code is in ${own}, not in the installed ${there}); run init from ${there}\n`,
  );
});

test('land install run from a copy that is not the installed folder ends its refusal with no fetch line', () => {
  const s = emptyHomeRefusal('0.1.0');
  const there = path.join(s.homeB, '.wideawake', 'versions', '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: s.copy.hash }]);
  const envA = { PATH: '/usr/bin:/bin', HOME: s.homeA, TMPDIR: s.tmpdir, ...DEV_TOOLS };
  const init = spawnSync(process.execPath, [path.join(s.copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], {
    cwd: s.repo, env: envA, encoding: 'utf8', timeout: 120_000,
  });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  kitGit(s.repo, 'checkout', '-q', 'main');
  const yaml = kitGit(s.repo, 'show', 'piece/wideawake-install:wideawake.yaml');
  const file = path.join(s.tmpdir, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  fs.mkdirSync(there, { recursive: true });
  const envB = { PATH: '/usr/bin:/bin', HOME: s.homeB, TMPDIR: s.tmpdir, ...DEV_TOOLS };
  const r = spawnSync(
    process.execPath,
    [path.join(s.copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file],
    { cwd: s.repo, env: envB, encoding: 'utf8', timeout: 120_000 },
  );
  assert.equal(r.status, 1, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  const own = fs.realpathSync(s.copy.dir);
  assert.equal(
    r.stderr,
    `land: refused: ${own} is not the installed Wideawake 0.1.0 (this code is in ${own}, not in the installed ${there})\n`,
  );
});
