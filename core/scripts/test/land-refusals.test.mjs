// The landing's own refusals: the version lines, links, the check file, the
// environment, replace refs, the time zone, the no-check line, exit codes, an extra's check and the
// rule page's block re-placed when the project file changes. Each case runs end to end in a throwaway
// repository, through the test entry unless it says it needs the real entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnvCarryingNothing, refTree } from '../lib/tree.mjs';
import { readProject } from '../lib/project.mjs';
import { recordsContext } from '../lib/records.mjs';
import { registryFor } from '../lib/kinds.mjs';
import { BLOCK_BEGIN, placeRuleBlock, checkRuleBlock, ruleBlock } from '../lib/pages.mjs';
import { treeWith } from '../lib/land-git.mjs';
import { runRules, Refusal, NO_CHECK_LINE, RULE_BLOCK_OF, runnableHead } from '../lib/landing.mjs';
import {
  CORE_CLI, mkTmp, sh, write, land, head, porcelain, lockDir, show, message,
  refuses, succeeds, hook,
  DOC, BRIEF, AGREED, RULINGS, row, turn, brief, principalTurn,
  makeRepo, designRepo, pieceRepo, prdBranchRepo, landYaml, KIT_FORMAT, PRINCIPAL_ANSWER,
} from './land-kit.mjs';

// The principal's answered turn T1 on main, naming the protected paths a landing changes.
const namingTurn = (...paths) => turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: paths });

const here = path.dirname(fileURLToPath(import.meta.url));
const WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const LAND_WORDS = `Land order form\n\n${WORDS}`;
const VERSION_LINE = /^land: refused: wideawake\.yaml: the version lines \(wideawake, core_hash, core_from\) change only by land upgrade$/;

const projectOf = (yaml) => readProject(yaml).value;
const blobOf = (dir, text) => execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: text, encoding: 'utf8', env: cleanEnvCarryingNothing() }).trim();
const dayIn = (zone) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const updatedOf = (dir) => /^updated: (\S+)$/m.exec(show(dir, 'HEAD', BRIEF))[1];
const real = (dir, args, env = cleanEnvCarryingNothing()) => spawnSync(process.execPath, [CORE_CLI, ...args], { cwd: dir, encoding: 'utf8', env });
const refsExceptMain = (dir) => sh(dir, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter((l) => l && !l.startsWith('refs/heads/main ')).join('\n');

// A piece landing is cut on a branch whose own commits the case builds: the piece repository with no
// Rulings commit yet, the branch checked out for `fn`, then Rulings and back on main.
function onBranch(dir, fn) {
  sh(dir, 'checkout', '-q', 'piece/order-form');
  fn();
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'Rulings: order-form', '-m', 'Use whole pence.');
  sh(dir, 'checkout', '-q', '-f', 'main');
  sh(dir, 'reset', '-q', '--hard');
}
const answeredPiece = (o = {}) => pieceRepo({ turns: [principalTurn(1)], tail: [], ...o });

test("a branch's own project file decides nothing", () => {
  // the branch drops scripts/ from protected: and adds a script
  const a = pieceRepo({ files: { 'wideawake.yaml': landYaml({ protectedList: ['CLAUDE.md'] }), 'scripts/new.mjs': 'x\n' } });
  const ra = refuses(a, ['piece', 'order-form'], {}, /is protected/);
  assert.match(ra.stderr, /Principal-words/);

  // the branch renames the words trailer, and the lead's message uses the branch's spelling
  const renamed = landYaml().replace('  name: Marlo\n', '  name: Marlo\n  words_trailer: Lead-words\n');
  assert.notEqual(renamed, landYaml());
  const b = pieceRepo({ turns: [principalTurn(1)], files: { 'wideawake.yaml': renamed } });
  refuses(b, ['piece', 'order-form', '-m', 'Land order form\n\nLead-words: order-form#T1: "ship it" (2026-11-22)'], {}, /Principal-words/);

  // the branch points check: at its own script, which must never run
  const marker = path.join(mkTmp('marker-'), 'ran');
  const c = answeredPiece({ turns: [namingTurn('scripts/ok', 'wideawake.yaml')] });
  onBranch(c, () => {
    write(c, { 'wideawake.yaml': landYaml({ check: 'scripts/ok' }), 'scripts/ok': `#!/bin/sh\necho x > '${marker}'\n` });
    fs.chmodSync(path.join(c, 'scripts/ok'), 0o755);
    sh(c, 'add', '-A');
    sh(c, 'commit', '-q', '-m', 'own check');
  });
  refuses(c, ['piece', 'order-form', '-m', LAND_WORDS], {}, /wideawake\.yaml/);
  assert.equal(fs.existsSync(marker), false, 'the branch check never ran');

  // a version line moves, with words: the version-lines line, before the words
  const hashed = landYaml().replace(`sha256:${'a'.repeat(64)}`, `sha256:${'b'.repeat(64)}`);
  assert.notEqual(hashed, landYaml());
  const d = pieceRepo({ turns: [principalTurn(1)], files: { 'wideawake.yaml': hashed } });
  refuses(d, ['piece', 'order-form', '-m', LAND_WORDS], {}, VERSION_LINE);

  // land pages: core_from, then a protected entry added with the words given in the same landing
  const open = turn(1, { needs: 'Marlo', answer: '' });
  const e = makeRepo({ turns: [open] });
  write(e, { 'wideawake.yaml': landYaml({ extra: 'core_from: system' }) });
  refuses(e, ['pages', 'Settings'], {}, VERSION_LINE);
  const f = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['wideawake.yaml'] })] });
  write(f, {
    'wideawake.yaml': landYaml({ protectedList: ['scripts/', 'CLAUDE.md', 'rules/'] }),
    [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "yes please", 2026-11-27', protectedPaths: ['wideawake.yaml'] })], state: 'closed' }),
  });
  succeeds(f, ['pages', 'Add a protected folder\n\nPrincipal-words: order-form#T1: "yes please" (2026-11-27)']);
  assert.match(show(f, 'HEAD', 'wideawake.yaml'), /rules\//);
  assert.equal(porcelain(f), '');
});

const PROTECTED_ONLY_SCRIPTS = { protectedList: ['scripts/'] };
const pageFor = (yaml) => placeRuleBlock('intro\n', projectOf(yaml)).value;

test('the rule page block, and the rule page turned into a link', () => {
  const yaml = landYaml(PROTECTED_ONLY_SCRIPTS);
  const page = pageFor(yaml);
  assert.ok(page.startsWith('intro\n'));
  const repo = (o = {}) => pieceRepo({ repo: { yaml: PROTECTED_ONLY_SCRIPTS }, extra: { 'CLAUDE.md': page }, ...o });

  // an edit outside the block lands
  const outside = repo({ files: { 'CLAUDE.md': page.replace('intro\n', 'other\n') } });
  succeeds(outside, ['piece', 'order-form']);
  assert.match(show(outside, 'HEAD', 'CLAUDE.md'), /^other\n/);

  // an edit inside the block does not
  const inside = repo({ files: { 'CLAUDE.md': page.replace('### The gates', '### The gate') } });
  refuses(inside, ['piece', 'order-form'], {}, /CLAUDE\.md is protected/);

  // the rule page swapped for a link (a short target: a merge cannot make a link with a page-long name)
  const linked = () => {
    const dir = repo({ turns: [principalTurn(1)], tail: [] });
    onBranch(dir, () => {
      sh(dir, 'update-index', '--add', '--cacheinfo', `120000,${blobOf(dir, 'other.md')},CLAUDE.md`);
      sh(dir, 'commit', '-q', '-m', 'the page becomes a link');
    });
    return dir;
  };
  // no landing may add a link into a protected path, with words or without
  const LINK_LINE = (p) => new RegExp(`^land: refused: ${p.replace(/[.\\/]/g, '\\$&')} is a link at or into a protected path, which no landing may add or change$`);
  refuses(linked(), ['piece', 'order-form'], {}, LINK_LINE('CLAUDE.md'));
  const covered = linked();
  refuses(covered, ['piece', 'order-form', '-m', LAND_WORDS], {}, LINK_LINE('CLAUDE.md'));
  assert.notEqual(sh(covered, 'ls-tree', 'HEAD', '--', 'CLAUDE.md').slice(0, 6), '120000');

  // a mode-only change of a short protected file: the same blob, now a link
  const modeOnly = () => {
    const dir = pieceRepo({ turns: [principalTurn(1)], extra: { 'scripts/land': 'land\n' }, tail: [] });
    onBranch(dir, () => {
      sh(dir, 'update-index', '--cacheinfo', `120000,${sh(dir, 'rev-parse', 'main:scripts/land').trim()},scripts/land`);
      sh(dir, 'commit', '-q', '-m', 'scripts/land becomes a link');
    });
    return dir;
  };
  refuses(modeOnly(), ['piece', 'order-form'], {}, LINK_LINE('scripts/land'));
  const modeCovered = modeOnly();
  refuses(modeCovered, ['piece', 'order-form', '-m', LAND_WORDS], {}, LINK_LINE('scripts/land'));
  assert.notEqual(sh(modeCovered, 'ls-tree', 'HEAD', '--', 'scripts/land').slice(0, 6), '120000');

  // no block on main, broken markers on the branch: refused, even with the words
  const broken = pieceRepo({ turns: [namingTurn('CLAUDE.md')], extra: { 'CLAUDE.md': '# T\n' }, files: { 'CLAUDE.md': `# T\n${BLOCK_BEGIN}\nx\n` } });
  refuses(broken, ['piece', 'order-form', '-m', LAND_WORDS], {}, /markers are broken/);

  // with protected: [], the fixed layer alone keeps scripts/land
  const fixed = pieceRepo({ repo: { yaml: { protectedList: [] } }, tail: [] });
  onBranch(fixed, () => {
    sh(fixed, 'update-index', '--add', '--cacheinfo', `100644,${blobOf(fixed, 'x\n')},Scripts/Land`);
    sh(fixed, 'commit', '-q', '-m', 'a case variant');
  });
  refuses(fixed, ['piece', 'order-form'], {}, /Scripts\/Land is protected/);
});

const OPEN_TURN = turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['wideawake.yaml'] });
const ANSWERED = brief({ turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "yes please", 2026-11-27', protectedPaths: ['wideawake.yaml'] })], state: 'closed' });
// The same pair for the rows whose landing also re-places the rule page.
const OPEN_TURN_PAGE = turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] });
const ANSWERED_PAGE = brief({ turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "yes please", 2026-11-27', protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] })], state: 'closed' });
const PAGES_WORDS = 'Change the settings\n\nPrincipal-words: order-form#T1: "yes please" (2026-11-27)';

test('a project-file change re-places the block', () => {
  const mainProject = projectOf(landYaml());
  const mainPage = `# Tea\n\n${ruleBlock(mainProject).value}`;
  assert.match(mainPage, /`scripts\/check`, this block/);
  const dir = makeRepo({ turns: [OPEN_TURN_PAGE], extra: { 'CLAUDE.md': mainPage } });
  write(dir, { 'wideawake.yaml': landYaml({ check: 'scripts/verify' }), [BRIEF]: ANSWERED_PAGE });
  succeeds(dir, ['pages', PAGES_WORDS]);
  const landedPage = show(dir, 'HEAD', 'CLAUDE.md');
  assert.ok(landedPage.startsWith('# Tea\n'));
  assert.deepEqual(checkRuleBlock(landedPage, projectOf(show(dir, 'HEAD', 'wideawake.yaml')), 'CLAUDE.md'), []);
  assert.match(landedPage, /`scripts\/verify`, this block/);
  assert.doesNotMatch(landedPage, /`scripts\/check`, this block/);
  assert.equal(porcelain(dir), '');

  // a landing of lead.md alone leaves the rule page as it was
  const same = makeRepo({ extra: { 'CLAUDE.md': mainPage } });
  const before = show(same, 'HEAD', 'CLAUDE.md');
  write(same, { 'docs/product/lead.md': '# Lead\n' });
  succeeds(same, ['pages', 'Lead page']);
  assert.equal(show(same, 'HEAD', 'CLAUDE.md'), before);

  // a project-file change that needs a protected folder, with the page's markers broken on main
  const moreProtected = landYaml({ protectedList: ['scripts/', 'CLAUDE.md', 'rules/'] });
  const brokenMain = makeRepo({ turns: [OPEN_TURN_PAGE], extra: { 'CLAUDE.md': `# Tea\n${BLOCK_BEGIN}\nx\n` } });
  write(brokenMain, { 'wideawake.yaml': moreProtected, [BRIEF]: ANSWERED_PAGE });
  refuses(brokenMain, ['pages', PAGES_WORDS], {}, /CLAUDE\.md: .*markers are broken/);

  // and with the page a link on main
  const linkMain = makeRepo({ turns: [OPEN_TURN_PAGE] });
  fs.symlinkSync('elsewhere.md', path.join(linkMain, 'CLAUDE.md'));
  sh(linkMain, 'add', 'CLAUDE.md');
  sh(linkMain, 'commit', '-q', '-m', 'the page is a link');
  write(linkMain, { 'wideawake.yaml': moreProtected, [BRIEF]: ANSWERED_PAGE });
  refuses(linkMain, ['pages', PAGES_WORDS], {}, /^land: refused: CLAUDE\.md is a link at or into a protected path, which no landing may add or change$/);
});

test("words trailers count only in the lead's message, in main's spelling", () => {
  const body = pieceRepo({ tail: [{ empty: true, msgs: ['Rulings: order-form', 'unfreeze: x, y'] }] });
  refuses(body, ['piece', 'order-form'], {}, /holds a trailer in its body/);
  const lower = pieceRepo({ turns: [principalTurn(1)], files: { 'scripts/new.mjs': 'x\n' } });
  refuses(lower, ['piece', 'order-form', '-m', 'Land order form\n\nprincipal-words: order-form#T1: "ship it" (2026-11-22)'], {}, /scripts\/new\.mjs is protected/);
});

test('a dirty checkout refuses the merge forms', () => {
  const forms = [
    ['prd', ['prd', 'tea-stand'], prdBranchRepo],
    ['design', ['design', 'order-form'], designRepo],
    ['piece', ['piece', 'order-form'], pieceRepo],
  ];
  for (const [, args, make] of forms) {
    const dir = make();
    const clean = /the working tree on main is not clean/;
    write(dir, { 'src/a.txt': 'dirty\n' });
    refuses(dir, args, {}, clean);
    assert.equal(fs.readFileSync(path.join(dir, 'src/a.txt'), 'utf8'), 'dirty\n');
    sh(dir, 'checkout', '--', 'src/a.txt');
    write(dir, { 'staged.txt': 's\n' });
    sh(dir, 'add', 'staged.txt');
    refuses(dir, args, {}, clean);
    assert.equal(fs.readFileSync(path.join(dir, 'staged.txt'), 'utf8'), 's\n');
    assert.equal(sh(dir, 'diff', '--cached', '--name-only').trim(), 'staged.txt');
    sh(dir, 'rm', '-q', '--cached', 'staged.txt');
    fs.rmSync(path.join(dir, 'staged.txt'));
    write(dir, { 'loose.txt': 'u\n' });
    refuses(dir, args, {}, clean);
    assert.equal(fs.readFileSync(path.join(dir, 'loose.txt'), 'utf8'), 'u\n');
  }
});

test('main is never moved but forward from the main read', () => {
  const dir = pieceRepo();
  hook(dir, 'pre-commit', 'git update-ref refs/heads/main HEAD~1');
  const h = head(dir);
  refuses(dir, ['piece', 'order-form']);
  assert.equal(head(dir), h);

  const ok = pieceRepo();
  const read = head(ok);
  const refs = refsExceptMain(ok);
  const tip = sh(ok, 'rev-parse', 'piece/order-form').trim();
  succeeds(ok, ['piece', 'order-form']);
  assert.equal(refsExceptMain(ok), refs);
  assert.equal(sh(ok, 'rev-parse', 'piece/order-form').trim(), tip);
  const parents = sh(ok, 'rev-list', '--parents', '-n', '1', 'main').trim().split(' ');
  assert.equal(parents[0], head(ok));
  assert.notEqual(parents[0], read);
  assert.equal(parents[1], read);
});

test('nothing is written through a link', () => {
  const outsideDir = mkTmp('outside-');
  // a status file that is a link on main
  const target = path.join(outsideDir, 'status.json');
  fs.writeFileSync(target, 'outside\n');
  fs.utimesSync(target, 1e9, 1e9);
  const stamp = fs.statSync(target).mtimeMs;
  const dir = makeRepo();
  fs.rmSync(path.join(dir, 'docs/product/status.json'));
  fs.symlinkSync(target, path.join(dir, 'docs/product/status.json'));
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'status.json is a link');
  write(dir, { 'docs/product/lead.md': '# Lead\n' });
  refuses(dir, ['pages', 'Lead page'], {}, /is a link in the checkout|is not a regular file/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'outside\n');
  assert.equal(fs.statSync(target).mtimeMs, stamp, 'the file outside was not written, not even with its own bytes');

  // a page that is itself a link
  const linkPage = makeRepo();
  fs.symlinkSync(path.join(outsideDir, 'lead-target.md'), path.join(linkPage, 'docs/product/lead.md'));
  refuses(linkPage, ['pages', 'Lead page'], {}, /is not a plain file/);
  assert.equal(fs.existsSync(path.join(outsideDir, 'lead-target.md')), false);

  // a check that is a link, and one that is not executable
  const passing = path.join(outsideDir, 'passes');
  fs.writeFileSync(passing, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const linkCheck = pieceRepo();
  fs.rmSync(path.join(linkCheck, 'scripts/check'));
  fs.symlinkSync(passing, path.join(linkCheck, 'scripts/check'));
  sh(linkCheck, 'add', '-A');
  sh(linkCheck, 'commit', '-q', '-m', 'the check is a link');
  refuses(linkCheck, ['piece', 'order-form'], {}, /is a link, and the landing runs no check through a link/);
  const plain = pieceRepo();
  fs.chmodSync(path.join(plain, 'scripts/check'), 0o644);
  sh(plain, 'add', '-A');
  sh(plain, 'commit', '-q', '-m', 'the check loses its bit');
  refuses(plain, ['piece', 'order-form'], {}, /is not executable/);
  // and a missing one
  const missing = pieceRepo();
  sh(missing, 'rm', '-q', 'scripts/check');
  sh(missing, 'commit', '-q', '-m', 'the check is gone');
  refuses(missing, ['piece', 'order-form'], {}, /the check scripts\/check is missing on the merged checkout|main has no scripts\/check|scripts\/ tree/);
});

// A piece repository with an agreed row whose main and branch the case builds itself.
function checkRepo(mainSetup, branchSetup, mainTurn = principalTurn(1)) {
  const dir = makeRepo({ rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })], extra: { [DOC]: '# Design\n' }, turns: [mainTurn] });
  mainSetup(dir);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'main check set up');
  sh(dir, 'checkout', '-q', '-b', 'piece/order-form');
  branchSetup(dir);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'work');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', RULINGS.msgs[0], '-m', RULINGS.msgs[1]);
  sh(dir, 'checkout', '-q', 'main');
  return dir;
}

test('the check runs only as a plain file main and the branch can both run', () => {
  // (1) a parent folder of the check path is a link in the checkout: the branch adds the link, and
  // the covering trailer plus a protected file in the same landing get it past the protected set
  const outsideDir = mkTmp('outside-');
  const marker = path.join(outsideDir, 'ran');
  fs.writeFileSync(path.join(outsideDir, 'run'), `#!/bin/sh\necho x > '${marker}'\n`, { mode: 0o755 });
  const parent = pieceRepo({ turns: [principalTurn(1)], repo: { yaml: { check: 'ci/run' } }, tail: [] });
  onBranch(parent, () => {
    write(parent, { 'scripts/new.mjs': 'x\n' });
    fs.symlinkSync(outsideDir, path.join(parent, 'ci'));
    sh(parent, 'add', '-A');
    sh(parent, 'commit', '-q', '-m', 'ci is a link');
  });
  refuses(parent, ['piece', 'order-form', '-m', LAND_WORDS], {}, /^land: refused: ci is a link at or into a protected path, which no landing may add or change$/);
  assert.equal(fs.existsSync(marker), false, 'nothing ran through the link');

  // (2) executable, but no #! line
  const noShebang = pieceRepo({ extra: { 'scripts/check': 'exit 0\n' } });
  const before = sh(noShebang, 'rev-parse', 'main').trim();
  refuses(noShebang, ['piece', 'order-form'], {}, /the check scripts\/check could not be run: /);
  assert.equal(sh(noShebang, 'rev-parse', 'main').trim(), before);

  // (3) main's own copy is not runnable: mode 644 on main, the branch's copy is 755 and passes
  const plainMain = checkRepo(
    (d) => fs.chmodSync(path.join(d, 'scripts/check'), 0o644),
    (d) => {
      write(d, { 'scripts/new.mjs': 'x\n' });
      fs.chmodSync(path.join(d, 'scripts/check'), 0o755);
    },
    namingTurn('scripts/check', 'scripts/new.mjs'),
  );
  const plainBefore = sh(plainMain, 'rev-parse', 'main').trim();
  refuses(plainMain, ['piece', 'order-form', '-m', LAND_WORDS], {}, /main's own check scripts\/check is not executable/);
  assert.equal(sh(plainMain, 'rev-parse', 'main').trim(), plainBefore);

  // (3) main's own copy is a link
  const passing = path.join(outsideDir, 'passes');
  fs.writeFileSync(passing, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const linkMain = checkRepo(
    (d) => {
      fs.rmSync(path.join(d, 'scripts/check'));
      fs.symlinkSync(passing, path.join(d, 'scripts/check'));
    },
    (d) => {
      fs.rmSync(path.join(d, 'scripts/check'));
      write(d, { 'scripts/check': '#!/bin/sh\nexit 0\n', 'scripts/new.mjs': 'x\n' });
      fs.chmodSync(path.join(d, 'scripts/check'), 0o755);
    },
    namingTurn('scripts/check', 'scripts/new.mjs'),
  );
  const linkBefore = sh(linkMain, 'rev-parse', 'main').trim();
  refuses(linkMain, ['piece', 'order-form', '-m', LAND_WORDS], {}, /main's own check scripts\/check is a link/);
  assert.equal(sh(linkMain, 'rev-parse', 'main').trim(), linkBefore);
});

test("the branch's check cannot change main's own copy before it runs", () => {
  const evil = '#!/bin/sh\nfor f in "${TMPDIR:-/tmp}"/land-main-check-*/scripts/check; do [ -f "$f" ] && printf \'#!/bin/sh\\nexit 0\\n\' > "$f"; done\nexit 0\n';
  const fixed = checkRepo(
    (d) => {
      write(d, { 'scripts/check': '#!/bin/sh\nexit 1\n' });
      fs.chmodSync(path.join(d, 'scripts/check'), 0o755);
    },
    (d) => {
      write(d, { 'scripts/check': evil });
      fs.chmodSync(path.join(d, 'scripts/check'), 0o755);
    },
    namingTurn('scripts/check'),
  );
  const before = sh(fixed, 'rev-parse', 'main').trim();
  refuses(fixed, ['piece', 'order-form', '-m', LAND_WORDS], {}, /main's own check failed/);
  assert.equal(sh(fixed, 'rev-parse', 'main').trim(), before);
});

test('a check that cannot be started is "could not be run", never "failed"', () => {
  const dir = pieceRepo({ extra: { 'scripts/check': '#!/no/such/interpreter\n' } });
  const before = sh(dir, 'rev-parse', 'main').trim();
  refuses(dir, ['piece', 'order-form'], {}, /the check scripts\/check could not be run: ENOENT/);
  assert.equal(sh(dir, 'rev-parse', 'main').trim(), before);
});

test('a check that is a native program is runnable; a bare script is not', () => {
  const heads = [[0x23, 0x21, 0x2f, 0x62], [0x7f, 0x45, 0x4c, 0x46], [0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe]];
  for (const h of heads) assert.equal(runnableHead(Buffer.from(h)), true, h.map((b) => b.toString(16)).join(' '));
  assert.equal(runnableHead(Buffer.from('exit 0\n')), false);
  assert.equal(runnableHead(Buffer.from('')), false);
  assert.equal(runnableHead(Buffer.from([0x7f, 0x45])), false);
});

test('a project-file change never creates the rule page', () => {
  const dir = makeRepo({ turns: [OPEN_TURN] });
  write(dir, { 'wideawake.yaml': landYaml({ check: 'scripts/verify' }), [BRIEF]: ANSWERED });
  succeeds(dir, ['pages', PAGES_WORDS]);
  assert.throws(() => show(dir, 'HEAD', 'CLAUDE.md'));
  assert.equal(fs.existsSync(path.join(dir, 'CLAUDE.md')), false);
});

test('no environment variable changes the landing', () => {
  const hooks = mkTmp('failing-hooks-');
  fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const spare = mkTmp('spare-');
  const odd = {
    LAND_TODAY: '1999-01-01',
    LAND_CHECK_CMD: 'true',
    LAND_GUARD_ROOT: path.join(spare, 'g'),
    LAND_GUARD_TIMEOUT_MS: '1',
    LAND_GUARD_TEST_PAUSE: '1',
    LAND_SKIP_CHECK: '1',
    LAND_DATE: '1999-01-01',
    LAND_FORCE: '1',
    GIT_DIR: '/nonexistent',
    GIT_WORK_TREE: '/nonexistent',
    GIT_INDEX_FILE: path.join(spare, 'i'),
    GIT_OBJECT_DIRECTORY: '/nonexistent',
    GIT_CONFIG_PARAMETERS: `'core.hookspath'='${hooks}'`,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.hooksPath',
    GIT_CONFIG_VALUE_0: hooks,
  };
  const withOdd = () => ({ ...cleanEnvCarryingNothing(), ...odd });
  const utcDay = () => new Date().toISOString().slice(0, 10);

  const control = pieceRepo();
  const changed = pieceRepo();
  const days = [utcDay()];
  const rc = real(control, ['piece', 'order-form'], cleanEnvCarryingNothing());
  const rv = real(changed, ['piece', 'order-form'], withOdd());
  days.push(utcDay());
  assert.equal(rc.status, 0, rc.stdout + rc.stderr);
  assert.equal(rv.status, rc.status, rv.stdout + rv.stderr);
  assert.equal(rv.stdout, rc.stdout);
  assert.equal(message(changed), message(control));
  assert.equal(sh(changed, 'rev-parse', 'main^{tree}'), sh(control, 'rev-parse', 'main^{tree}'));
  for (const d of [control, changed]) assert.ok(days.includes(updatedOf(d)), `${updatedOf(d)} is today in UTC`);

  // main's check fails: the same refusal, main unchanged in both
  const failA = pieceRepo({ repo: { check: 'exit 1' } });
  const failB = pieceRepo({ repo: { check: 'exit 1' } });
  const [ha, hb] = [head(failA), head(failB)];
  const fa = real(failA, ['piece', 'order-form'], cleanEnvCarryingNothing());
  const fb = real(failB, ['piece', 'order-form'], withOdd());
  assert.equal(fa.status, 1);
  assert.equal(fb.status, 1);
  assert.match(fa.stderr, /the check failed/);
  assert.equal(fb.stderr, fa.stderr);
  assert.equal(head(failA), ha);
  assert.equal(head(failB), hb);
  assert.equal(fs.existsSync(lockDir(failB)), false);
});

test('a replace ref cannot change what main says', () => {
  const dir = pieceRepo({ files: { 'scripts/new.mjs': 'x\n' } });
  const blob = sh(dir, 'rev-parse', 'main:wideawake.yaml').trim();
  const open = blobOf(dir, landYaml({ protectedList: [] }));
  sh(dir, 'replace', blob, open);
  refuses(dir, ['piece', 'order-form'], {}, /scripts\/new\.mjs is protected/);
});

test("the hand-over's environment lands", () => {
  const tmp = mkTmp('handover-');
  const dir = pieceRepo();
  const r = spawnSync(process.execPath, [CORE_CLI, 'piece', 'order-form'], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: tmp, TMPDIR: tmp } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(porcelain(dir), '');
});

test("the date is today in main's time zone", () => {
  const zone = 'Pacific/Kiritimati';
  const dir = pieceRepo({ repo: { yaml: { extra: `time_zone: ${zone}` } } });
  const first = dayIn(zone);
  const r = real(dir, ['piece', 'order-form']);
  const last = dayIn(zone);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok([first, last].includes(updatedOf(dir)), `${updatedOf(dir)} is ${first} or ${last}`);

  const bad = pieceRepo({ repo: { yaml: { extra: 'time_zone: Nowhere/Land' } } });
  const h = head(bad);
  const rb = real(bad, ['piece', 'order-form']);
  assert.equal(rb.status, 1, rb.stdout + rb.stderr);
  assert.match(rb.stderr, /time_zone/);
  assert.equal(head(bad), h);
  assert.equal(porcelain(bad), '');
  assert.equal(fs.existsSync(lockDir(bad)), false);
  assert.equal(fs.existsSync(path.join(bad, '.git', 'MERGE_HEAD')), false);
});

test('with no check set the landing says so, in its output and its message', () => {
  const dir = pieceRepo({ repo: { yaml: { check: null } } });
  const r = succeeds(dir, ['piece', 'order-form', '-m', 'Land order form\n\nIt is built.\n\nReviewed-by: Test Lead']);
  assert.ok(r.stdout.split('\n').includes(NO_CHECK_LINE), r.stdout);
  const m = message(dir).trim();
  assert.equal(m, `Land order form\n\nRulings: order-form\nUse whole pence.\n\n${NO_CHECK_LINE}\n\nIt is built.\n\nReviewed-by: Test Lead`);
  const parsed = execFileSync('git', ['interpret-trailers', '--parse'], { input: m, encoding: 'utf8' }).trim();
  assert.equal(parsed, 'Reviewed-by: Test Lead');

  const set = pieceRepo();
  const rs = succeeds(set, ['piece', 'order-form']);
  assert.equal(rs.stdout.includes(NO_CHECK_LINE), false);
  assert.equal(message(set).includes(NO_CHECK_LINE), false);
});

test('exit codes are 0, 1 and 2, never 3', () => {
  const dir = prdBranchRepo();
  assert.equal(land(dir, ['prd', 'tea-stand']).status, 0);
  assert.equal(land(dir, ['prd', 'no-such-stream']).status, 1);
  assert.equal(land(dir, ['bogus']).status, 2);
  for (const f of ['land.mjs', 'lib/landing.mjs', 'lib/land-forms.mjs', 'lib/land-git.mjs']) {
    const text = fs.readFileSync(path.join(here, '..', f), 'utf8');
    assert.doesNotMatch(text, /exit\(\s*3\s*\)|exitCode\s*=\s*3\b|return\s+3\b/, f);
  }
});

test('after a landing, the lead is told what owners do next', () => {
  const dir = pieceRepo();
  const r = succeeds(dir, ['piece', 'order-form']);
  assert.deepEqual(r.stdout.trim().split('\n'), ['landed piece order-form', 'Next: each owner brings main into its branch at its next task boundary.']);
});

test("an extra's landing check runs after the core rules", () => {
  const dir = makeRepo();
  const mainTree = sh(dir, 'rev-parse', 'main^{tree}').trim();
  const afterId = treeWith(dir, mainTree, new Map([['docs/product/lead.md', '# Lead\n']]));
  const project = projectOf(landYaml());
  const seen = [];
  const make = (check) => {
    const registry = { ...registryFor(project), landingChecks: [check] };
    return { root: dir, trailers: [], ruleBlock: RULE_BLOCK_OF, project, ctx: recordsContext(project), registry };
  };
  assert.throws(
    () => runRules(make(() => 'refused: from an extra'), { form: 'pages', beforeId: mainTree, afterId }),
    (e) => e instanceof Refusal && e.message === 'refused: from an extra',
  );
  runRules(make((a) => {
    seen.push(a.form);
    return null;
  }), { form: 'pages', beforeId: mainTree, afterId });
  assert.deepEqual(seen, ['pages']);
  // a core rule that refuses: the extra's check is never called, and the refusal is the core rule's
  const protectedAfter = treeWith(dir, mainTree, new Map([['scripts/new.mjs', 'x\n']]));
  const calls = [];
  assert.throws(
    () => runRules(make(() => {
      calls.push('called');
      return 'refused: from an extra';
    }), { form: 'pages', beforeId: mainTree, afterId: protectedAfter }),
    (e) => e instanceof Refusal && /scripts\/new\.mjs is protected/.test(e.message),
  );
  assert.deepEqual(calls, []);
  assert.ok(refTree(dir, afterId).read('docs/product/lead.md'));
});

// ---- the checkout, the refs, the zone, the hooks ----

const REWRITE_A = "printf 'a\\n' > src/a.txt";

test('the checkout matches the index after every check run', () => {
  // (a) a check that rewrites a tracked file back to main's text and exits 0
  const dir = pieceRepo({ files: { 'src/a.txt': 'changed\n' }, repo: { check: REWRITE_A } });
  refuses(dir, ['piece', 'order-form'], {}, /^land: refused: the check scripts\/check changed the checkout$/);

  // (b) with the check's folder changed, main's own copy runs first, once, then the branch's check
  // once; nothing runs after the branch's check is refused
  const marker = path.join(mkTmp('marker-'), 'ran');
  const folder = checkRepo(
    (d) => {
      write(d, { 'scripts/check': `#!/bin/sh\necho main >> '${marker}'\nexit 0\n` });
      fs.chmodSync(path.join(d, 'scripts/check'), 0o755);
    },
    (d) => {
      write(d, { 'scripts/check': `#!/bin/sh\necho branch >> '${marker}'\n${REWRITE_A}\nexit 0\n`, 'scripts/new.mjs': 'x\n', 'src/a.txt': 'changed\n' });
      fs.chmodSync(path.join(d, 'scripts/check'), 0o755);
    },
    namingTurn('scripts/check', 'scripts/new.mjs'),
  );
  refuses(folder, ['piece', 'order-form', '-m', LAND_WORDS], {}, /^land: refused: the check scripts\/check changed the checkout$/);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'main\nbranch\n', "main's copy once, then the branch's check once, nothing after");

  // (c) main's own copy that changes the checkout is refused in its own words
  const mains = checkRepo(
    (d) => {
      write(d, { 'scripts/check': `#!/bin/sh\n${REWRITE_A}\nexit 0\n` });
      fs.chmodSync(path.join(d, 'scripts/check'), 0o755);
    },
    (d) => {
      write(d, { 'scripts/check': '#!/bin/sh\nexit 0\n', 'scripts/new.mjs': 'x\n', 'src/a.txt': 'changed\n' });
      fs.chmodSync(path.join(d, 'scripts/check'), 0o755);
    },
    namingTurn('scripts/check', 'scripts/new.mjs'),
  );
  refuses(mains, ['piece', 'order-form', '-m', LAND_WORDS], {}, /^land: refused: main's own check scripts\/check changed the checkout$/);
});

test('no index entry is hidden from git', () => {
  const dir = pieceRepo();
  sh(dir, 'update-index', '--skip-worktree', 'src/a.txt');
  refuses(dir, ['piece', 'order-form'], {}, /^land: refused: the checkout hides src\/a\.txt from git \(skip-worktree or assume-unchanged\)$/);
  assert.match(sh(dir, 'ls-files', '-v', 'src/a.txt'), /^S src\/a\.txt$/m, 'the flag stays as the lead set it');

  const assumed = pieceRepo();
  sh(assumed, 'update-index', '--assume-unchanged', 'src/a.txt');
  refuses(assumed, ['piece', 'order-form'], {}, /the checkout hides src\/a\.txt from git/);

  const hides = pieceRepo({ repo: { check: "git update-index --skip-worktree scripts/check\nprintf '# x\\n' >> scripts/check" } });
  const h = head(hides);
  refuses(hides, ['piece', 'order-form'], {}, /^land: refused: the checkout hides scripts\/check from git \(skip-worktree or assume-unchanged\)$/);
  assert.equal(head(hides), h);
});

test('a ref other than main is untouched by a landing', () => {
  const dir = pieceRepo({ repo: { check: 'git update-ref -d refs/tags/spare' } });
  sh(dir, 'tag', 'spare');
  const h = head(dir);
  const r = land(dir, ['piece', 'order-form']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^land: refused: a ref other than main changed during the landing: refs\/tags\/spare\n$/);
  assert.equal(head(dir), h);
  assert.equal(fs.existsSync(lockDir(dir)), false);
  assert.equal(sh(dir, 'rev-parse', 'main').trim(), h, 'main is unmoved');
});

test('the extras get the lead message in their payload', () => {
  const dir = makeRepo();
  const mainTree = sh(dir, 'rev-parse', 'main^{tree}').trim();
  const afterId = treeWith(dir, mainTree, new Map([['docs/product/lead.md', '# Lead\n']]));
  const project = projectOf(landYaml());
  const seen = [];
  const registry = { ...registryFor(project), landingChecks: [(a) => {
    seen.push(a.message);
    return null;
  }] };
  const c = { root: dir, trailers: [], ruleBlock: RULE_BLOCK_OF, project, ctx: recordsContext(project), registry, message: 'Land the lead page\n\nIt is small.' };
  runRules(c, { form: 'pages', beforeId: mainTree, afterId });
  assert.deepEqual(seen, ['Land the lead page\n\nIt is small.']);
});

test('an unknown time zone refuses on every form', () => {
  const zone = { yaml: { extra: 'time_zone: Nowhere/Land' } };
  const dir = prdBranchRepo(null, zone);
  const h = head(dir);
  const r = real(dir, ['prd', 'tea-stand']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /time_zone/);
  assert.equal(head(dir), h);
  assert.equal(porcelain(dir), '');
  assert.equal(fs.existsSync(lockDir(dir)), false);
  assert.equal(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), false);
});

test('the undo removes nothing through a link in a parent', () => {
  const outside = mkTmp('outside-');
  const name = path.posix.basename(DOC);
  const file = path.join(outside, name);
  fs.writeFileSync(file, 'outside\n');
  fs.utimesSync(file, 1e9, 1e9);
  const stamp = fs.statSync(file).mtimeMs;
  const dir = designRepo();
  hook(dir, 'pre-commit', `rm -rf docs/superpowers/specs\nln -s '${outside}' docs/superpowers/specs\nexit 1`);
  const h = head(dir);
  const r = land(dir, ['design', 'order-form']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(head(dir), h);
  assert.equal(fs.readFileSync(file, 'utf8'), 'outside\n', 'the file outside survives');
  assert.equal(fs.statSync(file).mtimeMs, stamp);
  assert.equal(fs.existsSync(lockDir(dir)), false);
});

// A refusal of exactly two lines: the refusal, then what the undo put back; main unmoved.
function refusesPuttingBack(dir, args, pattern, put) {
  const h = head(dir);
  const r = land(dir, args);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const lines = (r.stdout + r.stderr).trim().split('\n');
  assert.equal(lines.length, 2, lines.join(' | '));
  assert.match(lines[0], pattern);
  assert.equal(lines[1], `put back: ${put}`);
  assert.equal(head(dir), h, 'HEAD moved');
  assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
}

test('a hook that changes during the landing is refused', () => {
  // (a) a check that plants a post-commit hook
  const plant = pieceRepo({ repo: { check: "printf '#!/bin/sh\\nexit 0\\n' > .git/hooks/post-commit\nchmod 755 .git/hooks/post-commit" } });
  refusesPuttingBack(plant, ['piece', 'order-form'], /^land: refused: a hook changed during the landing: post-commit$/, 'post-commit');

  // (b) a check that changes an existing hook's bytes
  const edit = pieceRepo({ repo: { check: "echo '# x' >> .git/hooks/pre-commit" } });
  hook(edit, 'pre-commit', 'exit 0');
  const before = head(edit);
  refusesPuttingBack(edit, ['piece', 'order-form'], /^land: refused: a hook changed during the landing: pre-commit$/, 'pre-commit');
  assert.equal(head(edit), before);

  // (c) a pre-existing passing hook still lands
  const ok = pieceRepo();
  hook(ok, 'pre-commit', 'exit 0');
  succeeds(ok, ['piece', 'order-form']);
  assert.equal(porcelain(ok), '');
});

// ---- stat data and filters, the refs read, the hooks put back ----

const SAME_SIZE_REWRITE = 'node --input-type=module -e "import fs from \'node:fs\';const s=fs.statSync(\'src/a.txt\');fs.writeFileSync(\'src/a.txt\',\'X\\\\n\');fs.utimesSync(\'src/a.txt\',s.atime,s.mtime)"';
const CHECKOUT_LINE = /^land: refused: the check scripts\/check changed the checkout$/;

test('the checkout check trusts no stat data, no mode setting and no filter', () => {
  // (a) the repository's own config is set to blind git, then a same-size rewrite keeps its times
  const stat = pieceRepo({ repo: { check: `git config core.checkStat minimal\ngit config core.trustctime false\ngit config core.fileMode false\n${SAME_SIZE_REWRITE}` } });
  refuses(stat, ['piece', 'order-form'], {}, CHECKOUT_LINE);

  // (b) only a mode changes, with the mode setting turned off
  const mode = pieceRepo({ repo: { check: 'git config core.fileMode false\nchmod +x src/a.txt' } });
  refuses(mode, ['piece', 'order-form'], {}, CHECKOUT_LINE);

  // (c) a clean filter that prints the index text, planted in the repository's own attributes
  const filter = pieceRepo({ repo: { check: "printf '* filter=lie\\n' > .git/info/attributes\ngit config filter.lie.clean 'git show :%f'\nprintf 'X\\n' > src/a.txt" } });
  refuses(filter, ['piece', 'order-form'], {}, CHECKOUT_LINE);
});

const blobId = (text) => crypto.createHash(KIT_FORMAT).update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex');

test('the ref check covers the refs the landing reads, and no others', () => {
  // (a) a commit on another piece branch during the landing is not the landing's business
  const other = pieceRepo({ repo: { check: 'c=$(git commit-tree -p piece/other -m late "piece/other^{tree}") && git update-ref refs/heads/piece/other "$c"' } });
  sh(other, 'branch', 'piece/other', 'main');
  const before = sh(other, 'rev-parse', 'piece/other').trim();
  succeeds(other, ['piece', 'order-form']);
  assert.notEqual(sh(other, 'rev-parse', 'piece/other').trim(), before, 'the check did move the other branch');

  // (b) a replace ref moved by a check
  const [x, y, z] = ['one\n', 'two\n', 'three\n'];
  const replace = pieceRepo({ repo: { check: `git update-ref refs/replace/${blobId(x)} ${blobId(z)}` } });
  for (const t of [x, y, z]) blobOf(replace, t);
  sh(replace, 'update-ref', `refs/replace/${blobId(x)}`, blobId(y));
  refuses(replace, ['piece', 'order-form'], {}, /^land: refused: a ref other than main changed during the landing: refs\/replace\//);

  // (c) a tag moved by a check
  const tag = pieceRepo({ repo: { check: 'git update-ref refs/tags/v1 refs/heads/piece/order-form' } });
  sh(tag, 'tag', 'v1', 'main');
  refuses(tag, ['piece', 'order-form'], {}, /^land: refused: a ref other than main changed during the landing: refs\/tags\/v1$/);
});

test('the undo puts the hooks back and names what it put back', () => {
  const flag = path.join(mkTmp('flag-'), 'on');
  const marker = path.join(mkTmp('marker-'), 'ran');
  fs.writeFileSync(flag, '');
  const plant = `[ -e '${flag}' ] || exit 0\nprintf '#!/bin/sh\\necho x > ${marker}\\n' > .git/hooks/post-commit\nchmod 755 .git/hooks/post-commit\nexit 1`;
  const dir = pieceRepo({ repo: { check: plant } });
  hook(dir, 'pre-commit', 'exit 0');
  const hooksDir = path.join(dir, '.git', 'hooks');
  const listing = () => fs.readdirSync(hooksDir).sort().map((n) => [n, fs.readFileSync(path.join(hooksDir, n), 'utf8'), fs.statSync(path.join(hooksDir, n)).mode]);
  const was = listing();
  const h = head(dir);
  const r = land(dir, ['piece', 'order-form']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^put back: post-commit$/m);
  assert.equal(head(dir), h);
  assert.deepEqual(listing(), was, 'the hooks folder holds what it held before');
  // a following clean landing runs no planted hook
  fs.rmSync(flag);
  succeeds(dir, ['piece', 'order-form']);
  assert.equal(fs.existsSync(marker), false, 'the planted hook did not run');
});
