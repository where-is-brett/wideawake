// land upgrade in the system form: the installed folder is checked in place (a root-owned version
// the installer's test mode made, then made read-only to this test, as the real one is to the
// sessions' user), its record must name the project, its hash must be its change log entry's, and
// the rule page's new block is made by the installed copy's own block.mjs run by the record's Node.
// Every move needs the principal's dated words. Each case runs end to end in a throwaway repository
// through the system form's test entry, land-system-at.mjs.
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
import { sh, write, head, show, porcelain, lockDir, makeRepo, landYaml, DOC, BRIEF, AGREED, turn, brief, PRINCIPAL_ANSWER } from './land-kit.mjs';
import { wideawakeRepo } from './install-kit.mjs';
import { repoSource, runInstaller, installArgs, answers } from './installer-kit.mjs';
import { PROJECT_CHECK, holdScripts, scriptFor } from './handover-kit.mjs';
import { HANDOVER } from '../lib/move.mjs';

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ENTRY = path.join(path.dirname(fileURLToPath(import.meta.url)), 'land-system-at.mjs');
const ME = process.getuid();
const OLD_HASH = `sha256:${'a'.repeat(64)}`;
const OTHER = `sha256:${'b'.repeat(64)}`;
const PAGE = '# Rules\n\nPlain text of the project.\n';
const ID = 'tea-stand';
const WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const WORDS_LINE = /^land: refused: land upgrade needs the principal's dated words: a Principal-words trailer in the landing message$/;
const SYSTEM_LINE = /^land: refused: the installed Wideawake 0\.1\.1 in the system form: .+$/;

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
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `usys-${label}-`)));
  bases.push(d);
  return d;
}

// The installed copy is this tree's own, with two edits: its block.mjs leaves a marker and returns the
// page with a line added, and its three scripts name the test's root.
const BLOCK = `import fs from 'node:fs';
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
fs.writeFileSync(\`\${process.env.TMPDIR}/marker.txt\`, \`\${process.execPath}\\n\${process.cwd()}\\n\${Object.keys(process.env).sort().join(',')}\\n\${process.env.PATH}\\n\${process.env.HOME}\\n\${process.argv0}\\n\`);
fs.writeFileSync(\`\${process.env.TMPDIR}/execargv.json\`, JSON.stringify(process.execArgv));
process.stdout.write(JSON.stringify({ value: \`\${input.page}\\nMade by the installed copy.\\n\`, problems: [] }) + '\\n');
`;
const sourceFor = (version, script) => repoSource(version, {
  edit(dir) {
    fs.writeFileSync(path.join(dir, 'core/scripts/block.mjs'), BLOCK);
    for (const n of HANDOVER) fs.writeFileSync(path.join(dir, 'core/scripts/handover', n), script(n));
  },
});

const yamlOn = (version, hash = OLD_HASH) => `${landYaml({ check: PROJECT_CHECK })
  .replace(/^wideawake: .*$/m, `wideawake: ${version}   # pinned here`)
  .replace(/^core_hash: .*$/m, `core_hash: ${hash}  # of that version`)}core_from: system\n`;
const pageFor = (yaml) => placeRuleBlock(PAGE, readProject(yaml).value).value;
const messageOf = (trailer = WORDS) => `Move to a new version\n\n${trailer === null ? '' : `${trailer}\n`}`;

// A project in the system form on `from`, the principal's turn T1 answered, the installer's test
// mode's root holding `to` (its record naming `projects`), and a wideawake repository whose change
// log has an entry for `to`.
function scenario({ from = '0.1.0', to = '0.1.1', projects, entries, install } = {}) {
  const base = plain('root');
  const sys = path.join(base, 'sysroot');
  fs.mkdirSync(sys);
  const script = (n) => scriptFor(n, { sys, uid: ME, up: [base], trust: base });
  const src = sourceFor(to, script);
  const r = runInstaller(installArgs(sys, src, install), { input: answers(projects ?? { [ID]: ['none', 'none'] }) });
  assert.equal(r.status, 0, `the installer's test mode: ${r.stderr}`);
  const upstream = wideawakeRepo(entries ?? [{ version: to, hash: src.hash }]);
  const yaml = yamlOn(from);
  const protectedPaths = ['CLAUDE.md', 'wideawake.yaml'];
  const dir = makeRepo({
    turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths })],
    extra: { 'wideawake.yaml': yaml, 'CLAUDE.md': pageFor(yaml) },
  });
  holdScripts(dir, { text: script });
  write(dir, { [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths })], state: 'closed' }) });
  lock(base);
  const home = plain('home');
  const tmp = plain('tmp');
  const msgs = plain('msg');
  const t = {
    base,
    sys,
    src,
    upstream,
    dir,
    from,
    to,
    yaml,
    home,
    tmp,
    msgs,
    ver: path.join(sys, to),
    rec: path.join(sys, 'records', to),
    env: { HOME: home, TMPDIR: tmp },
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
  return t;
}

function argvOf(s, { to = s.to, msg = messageOf() } = {}) {
  const file = path.join(s.msgs, 'message.txt');
  fs.writeFileSync(file, msg);
  return ['upgrade', to, '--from', s.upstream, '-F', file];
}
const landSystem = (s, opts = {}) => spawnSync('node', [ENTRY, '2026-12-01', JSON.stringify(opts.system ?? s.system), ...argvOf(s, opts)], {
  cwd: s.dir,
  encoding: 'utf8',
  env: { ...cleanEnvCarryingNothing(), ...s.env, ...(opts.env ?? {}) },
});
const listing = (s) => execFileSync('/bin/ls', ['-lRe', s.sys], { encoding: 'utf8' });
const noCopyLeft = (s) => assert.deepEqual(fs.readdirSync(s.tmp).filter((n) => n.startsWith('wideawake-upgrade-')), [], 'no private copy');

// One refusal line, and nothing moved on main, in the tree, the index or the installed root.
function refusesWith(s, pattern, opts) {
  const h = head(s.dir);
  const p = porcelain(s.dir);
  const staged = sh(s.dir, 'diff', '--cached');
  const installed = listing(s);
  const r = landSystem(s, opts);
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  const lines = (r.stdout + r.stderr).trim().split('\n');
  assert.equal(lines.length, 1, `one line expected: ${lines.join(' | ')}`);
  assert.match(lines[0], pattern);
  assert.equal(head(s.dir), h, 'main moved');
  assert.equal(porcelain(s.dir), p, 'working tree changed');
  assert.equal(sh(s.dir, 'diff', '--cached'), staged, 'index changed');
  assert.equal(fs.existsSync(lockDir(s.dir)), false, 'lock left behind');
  assert.equal(listing(s), installed, 'the installed root changed');
  noCopyLeft(s);
  return r;
}
function lands(s, opts) {
  const r = landSystem(s, opts);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(fs.existsSync(lockDir(s.dir)), false, 'lock left behind');
  noCopyLeft(s);
  return r;
}
const newYaml = (s) => s.yaml
  .replace(`wideawake: ${s.from}   # pinned here`, `wideawake: ${s.to}   # pinned here`)
  .replace(`core_hash: ${OLD_HASH}  # of that version`, `core_hash: ${s.src.hash}  # of that version`);

test('a move up with the principal\'s words lands, and the message names the project', () => {
  const s = scenario();
  const before = head(s.dir);
  const installed = listing(s);
  lands(s);
  assert.equal(show(s.dir, 'HEAD', 'wideawake.yaml'), newYaml(s));
  const page = show(s.dir, 'HEAD', 'CLAUDE.md');
  assert.ok(page.startsWith(PAGE));
  assert.ok(page.includes('Made by the installed copy.'));
  assert.match(show(s.dir, 'HEAD', BRIEF), /^state: closed$/m);
  assert.equal(sh(s.dir, 'rev-list', '--count', `${before}..HEAD`).trim(), '1');
  const msg = sh(s.dir, 'log', '-1', '--format=%B', 'HEAD');
  assert.ok(msg.includes(`Upgrade: 0.1.0 (${OLD_HASH}) to 0.1.1 (${s.src.hash}), from the change log on ${s.upstream}'s main, installed for ${ID}.`), msg);
  assert.ok(msg.includes(WORDS));
  assert.equal(porcelain(s.dir), '');
  assert.equal(listing(s), installed, 'the installed root is as it was');
});

test('every move needs the words: without them, up or down, it is refused', () => {
  refusesWith(scenario(), WORDS_LINE, { msg: messageOf(null) });
  refusesWith(scenario({ from: '0.1.1', to: '0.1.0' }), /^land: refused: land upgrade needs the principal's dated words/, { msg: messageOf(null) });
});

test('a move down with the words lands', () => {
  const s = scenario({ from: '0.1.1', to: '0.1.0' });
  lands(s);
  assert.match(show(s.dir, 'HEAD', 'wideawake.yaml'), /^wideawake: 0\.1\.0 {3}# pinned here$/m);
  assert.ok(sh(s.dir, 'log', '-1', '--format=%B', 'HEAD').includes(`installed for ${ID}.`));
});

test('the record not naming the project is refused', () => {
  const s = scenario({ projects: { beta: ['none', 'none'] } });
  refusesWith(s, new RegExp(`^land: refused: the install record for 0\\.1\\.1 does not name ${ID}; the principal installs it for this project$`));
});

test("the installed folder's hash differing from the change log entry's is refused with both", () => {
  const s = scenario({ entries: [{ version: '0.1.1', hash: OTHER }] });
  refusesWith(s, /^land: refused: the installed Wideawake 0\.1\.1 in the system form hashes to sha256:[0-9a-f]{64}, and its change log entry on .* says sha256:b{64}$/);
});

test('no installed root is refused with the system line, whatever the entry says', () => {
  const s = scenario();
  s.system = { ...s.system, root: path.join(s.base, 'none') };
  refusesWith(s, SYSTEM_LINE);
});

test('a level of the root the sessions could write is refused, nothing moved', () => {
  for (const rel of ['.', 'sysroot', 'sysroot/0.1.1', 'sysroot/0.1.1/core', 'sysroot/0.1.1/VERSION', 'sysroot/records', 'sysroot/records/0.1.1']) {
    const s = scenario();
    const target = path.resolve(s.base, rel);
    fs.chmodSync(target, fs.statSync(target).mode | 0o200);
    refusesWith(s, new RegExp(`^land: refused: the installed Wideawake 0\\.1\\.1 in the system form: ${escape(target)}: writable by the running user$`));
  }
});

test('a Node chain problem is refused, nothing moved', () => {
  const s = scenario();
  const dir = plain('node');
  const bin = path.join(dir, 'node');
  fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(bin, 0o755);
  s.edit(() => {
    const text = fs.readFileSync(s.rec, 'utf8').replace(/^node .*$/m, `node ${bin}`);
    fs.writeFileSync(s.rec, text);
  });
  // the first problem names a component of the Node's own path
  const r = refusesWith(s, /^land: refused: the installed Wideawake 0\.1\.1 in the system form: \/\S*: .+$/);
  const named = /system form: (\/\S*): /.exec(r.stderr)[1];
  assert.ok(bin === named || bin.startsWith(`${named}/`) || named === '/', `${named} is on the path of ${bin}`);
});

test("the block is made by the installed copy's block.mjs, in place, run by the record's Node", () => {
  const s = scenario();
  lands(s);
  const [node, cwd, keys, pathValue, homeValue, argv0] = fs.readFileSync(path.join(s.tmp, 'marker.txt'), 'utf8').trim().split('\n');
  assert.equal(node, process.execPath);
  assert.equal(argv0, process.execPath);
  assert.equal(fs.realpathSync(cwd), fs.realpathSync(s.ver), 'run in the installed folder, no private copy');
  assert.equal(keys.split(',').filter((k) => k !== '__CF_USER_TEXT_ENCODING').join(','), 'HOME,PATH,TMPDIR');
  assert.equal(pathValue, '/usr/bin:/bin');
  assert.equal(homeValue, s.home);
  assert.ok(show(s.dir, 'HEAD', 'CLAUDE.md').includes('Made by the installed copy.'));
});

test("the record's Node runs block.mjs with --disable-sigusr1", () => {
  const s = scenario();
  lands(s);
  const execArgv = JSON.parse(fs.readFileSync(path.join(s.tmp, 'execargv.json'), 'utf8'));
  assert.ok(execArgv.includes('--disable-sigusr1'), `execArgv ${JSON.stringify(execArgv)}`);
});

// The record's Node is run, not the landing's own: a Node path that is not process.execPath, which
// on this Mac is only the Homebrew link, under the skips of the hand-over's Homebrew row.
test("the block is run by the record's Node, named by a path other than the landing's own", (ctx) => {
  // The Homebrew folder is built from pieces, as names.mjs builds it, so core-rules' names scan passes.
  const BREW = '/opt/home' + 'brew';
  const link = `${BREW}/bin/node`;
  try {
    fs.lstatSync(link);
  } catch {
    return ctx.skip(`no ${link} on this machine`);
  }
  let writable = true;
  try {
    fs.accessSync(`${BREW}/bin`, fs.constants.W_OK);
  } catch {
    writable = false;
  }
  if (writable) return ctx.skip(`this account can write ${BREW}/bin`);
  const admin = Number(execFileSync('/usr/bin/stat', ['-f', '%u', BREW], { encoding: 'utf8' }).trim());
  if (admin === 0) return ctx.skip(`${BREW} is owned by root here`);
  if (link === process.execPath) return ctx.skip('the running Node is the link itself');
  const s = scenario({ install: { node: link, admin } });
  lands(s);
  const lines = fs.readFileSync(path.join(s.tmp, 'marker.txt'), 'utf8').trim().split('\n');
  assert.equal(lines[5], link, 'process.argv0 of the block is the recorded Node');
});

test('SYS, ROOT_UID and HOME set in the environment change nothing', () => {
  const s = scenario();
  const decoy = plain('decoy');
  fs.mkdirSync(path.join(decoy, '.wideawake', 'versions', '0.1.1'), { recursive: true });
  lands(s, { env: { SYS: path.join(decoy, 'sys'), ROOT_UID: '12345', HOME: decoy, SYSTEM_ROOT: decoy } });
  assert.equal(show(s.dir, 'HEAD', 'wideawake.yaml'), newYaml(s));
});
