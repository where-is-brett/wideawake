// land upgrade's settle in the system form: the files come from the root-owned installed folder (the
// installer's test copy makes it, then it is made read-only to this test), main's hash must be its
// change log entry's, and the record's Node may not lie in the project. Each case runs end to end in
// a throwaway repository through the system form's test entry, land-system-at.mjs.
import { after } from 'node:test';
import { test } from './clean-node.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { sh, write, head, show, porcelain, lockDir, exclude, makeRepo, landYaml, turn } from './land-kit.mjs';
import { askMove } from './move-kit.mjs';
import { wideawakeRepo } from './install-kit.mjs';
import { repoSource, installVersion } from './root-installer-kit.mjs';
import { PROJECT_CHECK, holdScripts, scriptFor } from './handover-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';
import { HANDOVER } from '../lib/move.mjs';

const LIMIT = { timeout: 600_000 };
const ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), 'land-system-at.mjs');
const ME = process.getuid();
const OTHER = `sha256:${'b'.repeat(64)}`;
const PAGE = '# Rules\n\nPlain text of the project.\n';
const ID = 'tea-stand';
const VERSION = '0.1.1';
const NOTE = '# a tea stand note\n';
const SCRIPT_PATHS = HANDOVER.map((n) => `scripts/${n}`);
const WORDS = 'Principal-words: order-form#T1: "yes" (2026-11-22)';

// Bases are made here, not by mkTmp: a locked tree needs write back before it can be removed.
const bases = [];
const unlock = (p) => execFileSync('/bin/chmod', ['-R', 'u+w', p]);
const lock = (p) => execFileSync('/bin/chmod', ['-R', 'a-w', p]);
after(() => {
  for (const b of bases) {
    try {
      unlock(b);
    } catch {
      // gone already
    }
    fs.rmSync(b, { recursive: true, force: true });
  }
});
function plain(label) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `usysc-${label}-`)));
  bases.push(d);
  return d;
}

// A project in the system form pinned to the installed version (or to `pinned`), whose three scripts
// lack the comment line the installed folder's carry. With `from` another version it is on that one,
// so the upgrade is a move and its turn names the two pages too.
function scenario({ pinned, installedEdit = () => {}, from = VERSION, check } = {}) {
  const paths = from === VERSION ? SCRIPT_PATHS : ['CLAUDE.md', 'wideawake.yaml', ...SCRIPT_PATHS];
  const base = plain('root');
  const sys = path.join(base, 'sysroot');
  fs.mkdirSync(sys);
  const script = (n) => scriptFor(n, { sys, uid: ME, up: [base], trust: base });
  const src = repoSource(VERSION, {
    edit(dir) {
      for (const n of HANDOVER) fs.writeFileSync(path.join(dir, 'core/scripts/handover', n), `${script(n)}${NOTE}`);
      installedEdit(dir);
    },
  });
  const r = installVersion(sys, src, { projects: [ID] });
  assert.equal(r.status, 0, `the installer's test copy: ${r.stderr}`);
  const upstream = wideawakeRepo([{ version: VERSION, hash: src.hash }]);
  const yaml = `${landYaml({ check: PROJECT_CHECK })
    .replace(/^wideawake: .*$/m, `wideawake: ${from}`)
    .replace(/^core_hash: .*$/m, `core_hash: ${pinned ?? (from === VERSION ? src.hash : OTHER)}`)}core_from: system\n`;
  const dir = makeRepo({
    turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: paths })],
    extra: { 'wideawake.yaml': yaml, 'CLAUDE.md': placeRuleBlock(PAGE, readProject(yaml).value).value },
  });
  holdScripts(dir, { text: script, check });
  askMove(dir, { move: from === VERSION ? 'settle' : 'version', cur: from, to: VERSION, hash: src.hash, protectedPaths: paths, name: 'order-form', day: '2026-11-22' });
  lock(base);
  const home = plain('home');
  const tmp = plain('tmp');
  const file = path.join(plain('msg'), 'message.txt');
  fs.writeFileSync(file, `Take the files of the version\n\n${WORDS}\n`);
  return {
    base, sys, src, upstream, dir, yaml, home, tmp, file,
    ver: path.join(sys, VERSION),
    rec: path.join(sys, 'records', VERSION),
    system: { root: sys, rootUid: ME, up: [base] },
    // The installed tree is changed with write back, then made read-only again.
    edit(fn) {
      unlock(base);
      try {
        fn();
      } finally {
        lock(base);
      }
    },
  };
}

const landSystem = (s) => spawnSync('node', [ENTRY, '2026-12-01', JSON.stringify(s.system), 'upgrade', VERSION, '--from', s.upstream, '-F', s.file], {
  cwd: s.dir,
  encoding: 'utf8',
  env: { ...cleanEnvCarryingNothing(), HOME: s.home, TMPDIR: s.tmp, ...DEV_TOOLS },
  timeout: 300_000,
});
const listing = (s) => execFileSync('/bin/ls', ['-lRe', s.sys], { encoding: 'utf8' });
const noTrialLeft = (s) => assert.deepEqual(fs.readdirSync(s.tmp).filter((n) => /^(land-trial-|wideawake-upgrade-)/.test(n)), []);

// One refusal line, and nothing moved on main, in the tree, the index or the installed root.
function refusesWith(s, pattern) {
  const h = head(s.dir);
  const p = porcelain(s.dir);
  const staged = sh(s.dir, 'diff', '--cached');
  const installed = listing(s);
  const r = landSystem(s);
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  const lines = (r.stdout + r.stderr).trim().split('\n');
  assert.equal(lines.length, 1, `one line expected: ${lines.join(' | ')}`);
  if (pattern instanceof RegExp) assert.match(lines[0], pattern);
  else assert.equal(lines[0], `land: refused: ${pattern}`);
  assert.equal(head(s.dir), h, 'main moved');
  assert.equal(porcelain(s.dir), p, 'working tree changed');
  assert.equal(sh(s.dir, 'diff', '--cached'), staged, 'index changed');
  assert.equal(fs.existsSync(lockDir(s.dir)), false, 'lock left behind');
  assert.equal(listing(s), installed, 'the installed root changed');
  noTrialLeft(s);
  return lines[0];
}

test('a system project settles from its installed folder', LIMIT, () => {
  const s = scenario();
  const before = head(s.dir);
  const installed = listing(s);
  const r = landSystem(s);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(fs.existsSync(lockDir(s.dir)), false, 'lock left behind');
  noTrialLeft(s);
  for (const n of HANDOVER) {
    const want = fs.readFileSync(path.join(s.ver, 'core/scripts/handover', n), 'utf8');
    assert.equal(show(s.dir, 'HEAD', `scripts/${n}`), want, `scripts/${n} on main`);
    assert.equal(fs.readFileSync(path.join(s.dir, 'scripts', n), 'utf8'), want, `scripts/${n} on disk`);
    assert.match(sh(s.dir, 'ls-tree', 'HEAD', `scripts/${n}`), /^100755 /);
  }
  assert.equal(show(s.dir, 'HEAD', 'wideawake.yaml'), s.yaml);
  assert.equal(sh(s.dir, 'rev-list', '--count', `${before}..HEAD`).trim(), '1');
  const msg = sh(s.dir, 'log', '-1', '--format=%B', 'HEAD');
  assert.ok(msg.includes(`Upgrade: settled on ${VERSION} (${s.src.hash}), from the change log on ${s.upstream}'s main, installed for ${ID}.`), msg);
  assert.equal(porcelain(s.dir), '');
  assert.equal(listing(s), installed, 'the installed root is as it was');
});

// main's copy of this check, in a temporary folder, would find no project and fail
test("a system project's move lands under a check that finds the project from its own path", LIMIT, () => {
  const ran = path.join(plain('ran'), 'check');
  const s = scenario({ from: '0.1.0', check: `cd "$(dirname "$0")/.." || exit 1\ntest -f wideawake.yaml || exit 1\necho ran >> '${ran}'` });
  const r = landSystem(s);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  for (const n of HANDOVER) assert.equal(show(s.dir, 'HEAD', `scripts/${n}`), fs.readFileSync(path.join(s.ver, 'core/scripts/handover', n), 'utf8'), `scripts/${n} on main`);
  assert.equal(fs.readFileSync(ran, 'utf8'), 'ran\n', 'the check ran once');
});

test("a system project's settle with another hash on main is refused", LIMIT, () => {
  const s = scenario({ pinned: OTHER });
  refusesWith(s, `wideawake.yaml on main pins ${VERSION} as ${OTHER}, and its change log entry on ${s.upstream}'s main says ${s.src.hash}`);
});

// The installed folder is judged and then read again for the bytes that land. Here its own block.mjs,
// run between the two, leaves a link beside itself, so the second read gives no hash.
test('a system project whose installed folder stops hashing is told why', LIMIT, () => {
  const s = scenario({
    installedEdit: (dir) => fs.appendFileSync(path.join(dir, 'core/scripts/block.mjs'), [
      "import * as meddle from 'node:fs';",
      "meddle.chmodSync(new URL('.', import.meta.url), 0o755);",
      "meddle.symlinkSync('block.mjs', new URL('stray.mjs', import.meta.url));",
      '',
    ].join('\n')),
  });
  const before = head(s.dir);
  const r = landSystem(s);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  const lines = (r.stdout + r.stderr).trim().split('\n');
  assert.equal(lines.length, 1, lines.join(' | '));
  assert.match(lines[0], new RegExp(`^land: refused: the installed Wideawake ${VERSION.replaceAll('.', '\\.')} in the system form does not hash: .*stray\\.mjs.*$`));
  assert.equal(head(s.dir), before);
  assert.equal(fs.existsSync(lockDir(s.dir)), false);
  noTrialLeft(s);
});

// The install record's own walk refuses a Node on a path this account may write, which every path
// into a project is, so it is that line that answers.
test('a recorded Node inside the project is refused in the system form', LIMIT, () => {
  const s = scenario();
  const node = path.join(fs.realpathSync(s.dir), 'tools', 'node');
  write(s.dir, { 'tools/node': `#!/bin/sh\nexec '${process.execPath}' "$@"\n` });
  fs.chmodSync(node, 0o755);
  exclude(s.dir, ['tools/']);
  s.edit(() => fs.writeFileSync(s.rec, fs.readFileSync(s.rec, 'utf8').replace(/^node .*$/m, `node ${node}`)));
  const line = refusesWith(s, new RegExp(`^land: refused: the installed Wideawake ${VERSION.replaceAll('.', '\\.')} in the system form: /\\S*: .+$`));
  const named = /system form: (\/\S*): /.exec(line)[1];
  assert.ok(named === '/' || node === named || node.startsWith(`${named}/`), `${named} is on the path of ${node}`);
});
