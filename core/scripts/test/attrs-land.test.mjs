// The comparison after a check reads attributes at the final tree: a repository per setting, run for
// every form that runs a check (prd, piece, outside, upgrade; `land design` runs no check, so it is
// only in the rows about records and about branches). Filtered paths are compared by a byte snapshot,
// and no filter driver runs between the start of the check and the decision. Kit repositories, made-up data.
//
// Each repository's check is one fixed script: it runs `.git/test-do` when that file exists. So a row
// says what its check does by writing that file, and a control repository (no such file) has the same
// scripts/check and so lands the same tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkTmp, sh, land, head, lockDir, succeeds, makeRepo, pieceRepo, turn, PRINCIPAL_ANSWER } from './land-kit.mjs';
import { spawnSync } from 'node:child_process';
import { tmpHome, versionCopy, wideawakeRepo, kitGit, projectRepo, initAnswers } from './install-kit.mjs';
import {
  MARKER, CHECK, ownHome, FORMS, lateCommit, driver, logLen, prepare, passes, refusesLine, SETTINGS, lineEndingRows,
} from './attrs-land-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const filteredLine = (p) => `${p} has a filter attribute, and the landing does not write or read filtered files`;

// ---- repositories ----

// The rows about a branch that changes the attributes: `land prd` refuses any path but the stream's
// PRD, and `land upgrade` has no branch, so neither can carry a .gitattributes.
const WITH_BRANCH = FORMS.filter((f) => f !== 'upgrade' && f !== 'prd');

// ---- landings ----

// One exact refusal line, with nothing moved and the driver log untouched by the landing itself.
function refusesExact(f, line) {
  const h = head(f.dir);
  const before = f.log ? logLen(f.log) : 0;
  const r = land(f.dir, f.args, f.env);
  const after = f.log ? logLen(f.log) : 0;
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  const lines = (r.stdout + r.stderr).trim().split('\n');
  assert.equal(lines.length, 1, lines.join(' | '));
  assert.equal(lines[0], `land: refused: ${line}`);
  assert.equal(after, before, 'a filter driver ran during the landing');
  assert.equal(head(f.dir), h, 'HEAD moved');
  assert.equal(fs.existsSync(lockDir(f.dir)), false, 'lock left behind');
  assert.equal(fs.existsSync(path.join(f.dir, '.git', 'MERGE_HEAD')), false, 'merge left behind');
}

// ---- line endings ----

lineEndingRows((name) => name === 'eol=crlf');

// ---- land install writes records ----

test('land install in a repository whose main filters the status record path is refused with the exact line, and the driver log is unchanged', () => {
  const record = 'docs/product/status.json';
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({ files: { 'src/a.txt': 'a\n', '.gitattributes': `${record} filter=fake\n` } });
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(init.status, 0, `init: exit ${init.status}, stderr ${init.stderr}`);
  const log = driver(repo);
  kitGit(repo, 'checkout', '-q', 'main');
  const yaml = kitGit(repo, 'show', 'piece/wideawake-install:wideawake.yaml');
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const main = kitGit(repo, 'rev-parse', 'refs/heads/main');
  const logBefore = fs.readFileSync(log, 'utf8');
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs'), '2026-12-01', 'install', '--from', upstream, '-F', file], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim(), `land: refused: ${filteredLine(record)}`);
  assert.equal(fs.readFileSync(log, 'utf8'), logBefore, 'a filter driver ran during the landing');
  assert.equal(kitGit(repo, 'rev-parse', 'refs/heads/main'), main, 'main moved');
});

// ---- a branch that changes the attributes ----

for (const form of WITH_BRANCH) {
  const entries = form === 'outside' ? ['.gitattributes'] : undefined;
  // `* text eol=crlf` changes eol at every protected path, so it is a protected change
  if (form === 'design') {
    test(`a branch that adds \`* text eol=crlf\` to .gitattributes passes (${form})`, () => {
      const f = prepare(form, { branch: { '.gitattributes': '* text eol=crlf\n' }, outsideEntries: entries });
      passes(f);
    });
  } else if (form === 'piece') {
    test(`a branch that adds \`* text eol=crlf\` to .gitattributes is refused without words and lands with them (${form})`, () => {
      const PROTECTED_LINE = /^land: refused: \S+( and \d+ more)? is protected and the commit message carries no Principal-words trailer that covers it$/;
      const make = () => {
        const dir = pieceRepo({ turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: ['scripts/check', 'wideawake.yaml'] })], repo: { check: CHECK }, files: { '.gitattributes': '* text eol=crlf\n' } });
        return { dir, args: ['piece', 'order-form'], env: ownHome() };
      };
      refusesLine(make(), PROTECTED_LINE);
      const g = make();
      succeeds(g.dir, [...g.args, '-m', 'Land order form\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)'], g.env);
    });
  } else {
    test(`a branch that adds \`* text eol=crlf\` to .gitattributes is refused as protected (${form}: the form takes no words)`, () => {
      const f = prepare(form, { branch: { '.gitattributes': '* text eol=crlf\n' }, outsideEntries: entries });
      refusesLine(f, /^land: refused: \S+( and \d+ more)? is protected and the commit message carries no Principal-words trailer that covers it$/);
    });
  }
  test(`a branch that adds filter=fake to an existing file passes, with no driver line (${form})`, () => {
    const f = prepare(form, { branch: { '.gitattributes': 'big.bin filter=fake\n' }, main: { 'big.bin': 'big' }, driver: true, outsideEntries: entries });
    passes(f);
  });
}

// A driver the attributes name but the repository's config does not: nothing runs, in the whole
// landing. The fake driver's log exists, and gets no line at all.
test('a branch whose .gitattributes names a driver with no config entry lands, and the driver log gets no line (piece)', () => {
  const f = prepare('piece', { branch: { '.gitattributes': 'x.bin filter=absent\n', 'x.bin': 'x' }, driver: true });
  const lines = () => fs.readFileSync(f.log, 'utf8').split('\n').filter(Boolean);
  const before = lines();
  succeeds(f.dir, f.args, f.env);
  const after = lines();
  assert.equal(after.includes(MARKER), true, 'the check ran and wrote its marker');
  assert.deepEqual(after.filter((l) => l !== MARKER), before, 'a driver line was written during the landing');
});

// ---- a filtered path the landing would write or read ----

test('a pages landing of a page whose path is filtered is refused with the exact line, and no driver runs', () => {
  const dir = makeRepo({ check: CHECK });
  lateCommit(dir, { '.gitattributes': 'docs/product/lead.md filter=fake\n', 'docs/product/lead.md': '# Lead\n' });
  const log = driver(dir);
  const page = 'docs/product/lead.md';
  fs.appendFileSync(path.join(dir, page), '\nOne more line.\n');
  const t = new Date(Date.now() - 3600 * 1000);
  fs.utimesSync(path.join(dir, page), t, t);
  sh(dir, 'add', '--', page);
  const before = fs.readFileSync(path.join(dir, page), 'utf8');
  refusesExact({ dir, args: ['pages', '-m', 'Edit the top page'], env: ownHome(), log }, filteredLine(page));
  assert.equal(fs.readFileSync(path.join(dir, page), 'utf8'), before, 'the lead\'s edit is untouched');
});

for (const form of FORMS) {
  test(`a record the lander writes, in a repository that filters it, is refused with the exact line, and no driver runs (${form})`, () => {
    const record = 'docs/product/status.json';
    const f = prepare(form, { late: { '.gitattributes': `${record} filter=fake\n` }, driver: true, age: [record] });
    refusesExact(f, filteredLine(record));
  });
}

// ---- a record is written raw, and the commit is what the rules read ----

for (const form of FORMS) {
  test(`eol=crlf (${form}): a landing that writes a record commits the tree the rules read, and the record is LF on disk`, () => {
    const crlf = prepare(form, SETTINGS['eol=crlf'].spec);
    passes(crlf);
    const control = prepare(form, {});
    passes(control);
    // the same tree, but for the attributes file the crlf repository carries
    // `land design` stamps the branch tip's short id into the PRD, and that id differs between two
    // repositories built at different moments, so for design those two files are left out of the compare.
    const leftOut = form === 'design' ? ['docs/product/status.json', 'docs/product/streams/tea-stand.md'] : [];
    const without = (dir) => sh(dir, 'ls-tree', '-r', '-z', 'HEAD').split('\0')
      .filter((e) => e !== '' && !e.endsWith('\t.gitattributes') && !leftOut.some((p) => e.endsWith(`\t${p}`)));
    assert.deepEqual(without(crlf.dir), without(control.dir));
    for (const p of ['docs/product/status.json', 'docs/product/status.md'].filter((q) => !leftOut.includes(q))) {
      assert.equal(sh(crlf.dir, 'show', `HEAD:${p}`), sh(control.dir, 'show', `HEAD:${p}`), `${p} is the same blob`);
      assert.doesNotMatch(fs.readFileSync(path.join(crlf.dir, p), 'utf8'), /\r/, `${p} is LF on disk`);
    }
  });
}
