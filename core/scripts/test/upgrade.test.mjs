// land upgrade: moves a project to another installed Wideawake version, by the
// version's hash against its change log entry, the principal's dated words, and the rule page's new
// block from the installed copy. Each case runs end to end in a throwaway repository on main,
// through the landing's test entry, with a stand-in home; nothing reads or writes the real home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { mkTmp, sh, write, land, head, show, refuses, succeeds, DOC, BRIEF, AGREED, turn, makeRepo, landYaml } from './land-kit.mjs';
import { askMove } from './move-kit.mjs';
import { dirHash } from '../lib/version.mjs';
import { systemVersion } from '../lib/install-record.mjs';
import { fetchLine } from '../lib/fetch-hint.mjs';
import { tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { PROJECT_CHECK, holdScripts, shipped } from './handover-kit.mjs';

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const OLD_HASH = `sha256:${'a'.repeat(64)}`;
const OTHER = `sha256:${'b'.repeat(64)}`;
const PAGE = '# Rules\n\nPlain text of the project.\n';
const PLAN = 'docs/superpowers/plans/p.md';
const PLAN_ROW = `| order-form | agreed | lead | | ${AGREED} | ${DOC} | ${PLAN} | |`;
const WORDS = 'Principal-words: order-form#T1: "yes" (2026-11-22)';
const WORDS_LINE = /^land: refused: land upgrade needs the principal's dated words: a Principal-words trailer in the landing message$/;
const PROTECTED = /is protected/;

const yamlOn = (version, hash = OLD_HASH) => landYaml({ check: PROJECT_CHECK })
  .replace(/^wideawake: .*$/m, `wideawake: ${version}   # pinned here`)
  .replace(/^core_hash: .*$/m, `core_hash: ${hash}  # of that version`);
const pageFor = (yaml) => placeRuleBlock(PAGE, readProject(yaml).value).value;
const messageOf = (trailer = WORDS) => `Move to a new version\n\n${trailer === null ? '' : `${trailer}\n`}`;

// A project on `from` with the principal's turn T1 unanswered, a stand-in home holding `to` (unless
// `installed` is false), and a wideawake repository whose change log has an entry for `to`.
function scenario({ from = '0.1.0', to = '0.1.1', rows, safe, installed = true, entries, raw, answered = true, state = 'closed', edit, system = false, page = true } = {}) {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = installed ? versionCopy(home, to, { edit }) : { dir: null, hash: OTHER };
  const upstream = wideawakeRepo(entries ?? [{ version: to, hash: copy.hash, safe }], { raw });
  const yaml = system ? `${yamlOn(from)}core_from: system\n` : yamlOn(from);
  const protectedPaths = system || !page ? ['wideawake.yaml'] : ['CLAUDE.md', 'wideawake.yaml'];
  const dir = makeRepo({
    rows,
    turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths })],
    extra: { 'wideawake.yaml': yaml, 'CLAUDE.md': system || !page ? null : pageFor(yaml), ...(rows ? { [DOC]: '# Design\n', [PLAN]: '# Plan\n' } : {}) },
  });
  holdScripts(dir);
  if (answered) askMove(dir, { cur: from, to, hash: copy.hash, protectedPaths, name: 'order-form', day: '2026-11-22', state });
  return { home, tmp, copy, upstream, dir, from, to, yaml, env: { HOME: home, TMPDIR: tmp }, msgs: mkTmp('msg-') };
}

function argvOf(s, { to = s.to, msg = messageOf(), from = s.upstream } = {}) {
  const file = path.join(s.msgs, 'message.txt');
  fs.writeFileSync(file, msg);
  return ['upgrade', to, '--from', from, '-F', file];
}
const noCopyLeft = (s) => assert.deepEqual(fs.readdirSync(s.tmp).filter((n) => n.startsWith('wideawake-upgrade-')), [], 'the private copy is removed');
function refusesWith(s, pattern, opts) {
  const r = refuses(s.dir, argvOf(s, opts), s.env, pattern);
  noCopyLeft(s);
  return r;
}

test('an upgrade lands the version lines, the new block and the answer in one commit', () => {
  const s = scenario();
  const before = head(s.dir);
  succeeds(s.dir, argvOf(s), s.env);
  const after = head(s.dir);
  const newYaml = s.yaml.replace('wideawake: 0.1.0   # pinned here', 'wideawake: 0.1.1   # pinned here').replace(`core_hash: ${OLD_HASH}  # of that version`, `core_hash: ${s.copy.hash}  # of that version`);
  assert.notEqual(newYaml, s.yaml);
  assert.equal(show(s.dir, 'HEAD', 'wideawake.yaml'), newYaml);
  const page = show(s.dir, 'HEAD', 'CLAUDE.md');
  assert.equal(page, pageFor(newYaml));
  assert.ok(page.includes('Wideawake 0.1.1'));
  assert.ok(!page.includes('Wideawake 0.1.0'));
  assert.ok(page.startsWith(PAGE));
  assert.match(show(s.dir, 'HEAD', BRIEF), /^state: closed$/m);
  assert.ok(show(s.dir, 'HEAD', BRIEF).includes('Marlo, "yes", 2026-11-22'));
  assert.deepEqual(sh(s.dir, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' '), [after, before]);
  assert.equal(sh(s.dir, 'rev-list', '--count', `${before}..HEAD`).trim(), '1');
  const msg = sh(s.dir, 'log', '-1', '--format=%B', 'HEAD');
  assert.ok(msg.includes(`Upgrade: 0.1.0 (${OLD_HASH}) to 0.1.1 (${s.copy.hash}), from the change log on ${s.upstream}'s main.`), msg);
  assert.ok(msg.includes(WORDS));
  assert.equal(sh(s.dir, 'status', '--porcelain', '-uall'), '');
  noCopyLeft(s);
});

test("an upgrade refuses a version whose hash is not its entry's", () => {
  // a byte changed in the installed folder
  const changed = scenario();
  fs.appendFileSync(path.join(changed.copy.dir, 'core', 'scripts', 'block.mjs'), '\n');
  refusesWith(changed, /^land: refused: the installed Wideawake 0\.1\.1 hashes to sha256:[0-9a-f]{64}, and its change log entry on .* says sha256:[0-9a-f]{64}$/);
  // the entry names another hash
  const other = scenario({ entries: [{ version: '0.1.1', hash: OTHER }] });
  refusesWith(other, /^land: refused: the installed Wideawake 0\.1\.1 hashes to sha256:[0-9a-f]{64}, and its change log entry on .* says sha256:b{64}$/);
  // no entry
  refusesWith(scenario({ entries: [] }), /no change log entry for 0\.1\.1/);
  // a repeated entry
  const twice = scenario();
  const dup = scenario({ entries: [{ version: '0.1.1', hash: twice.copy.hash }, { version: '0.1.1', hash: twice.copy.hash }] });
  refusesWith(dup, /listed twice/);
  // <home>/.wideawake is a link
  const linked = scenario();
  const home2 = tmpHome();
  fs.symlinkSync(path.join(linked.home, '.wideawake'), path.join(home2, '.wideawake'));
  linked.env = { ...linked.env, HOME: home2 };
  refusesWith(linked, /is a link/);
  // the version is not fetched
  refusesWith(scenario({ installed: false }), new RegExp(`^land: refused: Wideawake 0\\.1\\.1 is not installed on this machine; ${escape(fetchLine('0.1.1'))}$`));
});

test('across a major, never', () => {
  // back across a major
  const back = scenario({ from: '1.0.0', to: '0.9.0' });
  refusesWith(back, /^land: refused: going back from 1\.0\.0 to 0\.9\.0 crosses a major version, which is refused$/);
  // forward across one
  const forward = scenario({ from: '0.1.0', to: '1.0.0' });
  refusesWith(forward, /^land: refused: moving from 0\.1\.0 to 1\.0\.0 crosses a major version, and Wideawake 0\.1\.0 runs no migration$/);
  // a patch of the same major going back lands
  const patch = scenario({ from: '0.1.1', to: '0.1.0' });
  succeeds(patch.dir, argvOf(patch), patch.env);
  assert.match(show(patch.dir, 'HEAD', 'wideawake.yaml'), /^wideawake: 0\.1\.0 {3}# pinned here$/m);
});

test("an upgrade needs the principal's words", () => {
  // no trailer
  refusesWith(scenario(), WORDS_LINE, { msg: messageOf(null) });
  // dated words with no turn named, the turn answered: protected, and no trailer covers it
  refusesWith(scenario(), PROTECTED, { msg: messageOf('Principal-words: "ship it" (2026-11-22)') });
  // the key in another case is no trailer under main's key
  refusesWith(scenario(), WORDS_LINE, { msg: messageOf('principal-words: order-form#T1: "ship it" (2026-11-22)') });
  // the answer recorded but the brief left open
  refusesWith(scenario({ state: 'open' }), PROTECTED);
});

test('a minor waits for pieces in flight', () => {
  const rows = [PLAN_ROW];
  refusesWith(scenario({ rows, to: '0.2.0' }), /^land: refused: a move to 0\.2\.0 waits while pieces are between plan confirmed and landed: order-form$/);
  const safe = scenario({ rows, to: '0.2.0', safe: 'yes' });
  succeeds(safe.dir, argvOf(safe), safe.env);
  assert.match(show(safe.dir, 'HEAD', 'wideawake.yaml'), /^wideawake: 0\.2\.0 {3}# pinned here$/m);
  const patch = scenario({ rows, to: '0.1.1' });
  succeeds(patch.dir, argvOf(patch), patch.env);
  assert.match(show(patch.dir, 'HEAD', 'wideawake.yaml'), /^wideawake: 0\.1\.1 {3}# pinned here$/m);
});

test('an upgrade writes the project file and the rule page itself', () => {
  const edits = [
    ['wideawake.yaml', (s) => `${s.yaml}# a note\n`, /land upgrade writes wideawake\.yaml itself/],
    ['CLAUDE.md', (s) => `${pageFor(s.yaml)}\nMore text.\n`, /land upgrade writes CLAUDE\.md itself/],
    ['scripts/land', () => `${shipped('land')}# a note\n`, /land upgrade writes scripts\/land itself/],
    ['src/a.txt', () => 'changed\n', /src\/a\.txt is not a page land upgrade may change/],
  ];
  for (const [p, text, pattern] of edits) {
    const s = scenario();
    write(s.dir, { [p]: text(s) });
    refusesWith(s, pattern);
  }
});

test('upgrade reads its own arguments', () => {
  const s = scenario();
  const [, , , , file] = argvOf(s);
  for (const argv of [
    ['upgrade', '0.1.1', '-F', file],
    ['upgrade', '0.1', '--from', s.upstream, '-F', file],
    ['upgrade', '--from', s.upstream, '-F', file],
  ]) {
    const r = land(s.dir, argv, s.env);
    assert.equal(r.status, 2, `${argv.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.includes('scripts/land upgrade <version> --from <wideawake repo> (-m <message> | -F <file>)'), `usage line: ${r.stderr}`);
  }
});

test('setVersionLines keeps everything else', async () => {
  const { setVersionLines, compareVersions, crossesMajor } = await import('../lib/land-upgrade.mjs');
  const text = yamlOn('0.1.0');
  const res = setVersionLines(text, '0.1.1', OTHER);
  assert.equal(res.problem, null);
  assert.equal(res.value, text.replace('wideawake: 0.1.0   # pinned here', 'wideawake: 0.1.1   # pinned here').replace(`core_hash: ${OLD_HASH}  # of that version`, `core_hash: ${OTHER}  # of that version`));
  const a = readProject(text).value;
  const b = readProject(res.value).value;
  assert.equal(b.wideawake, '0.1.1');
  assert.equal(b.core_hash, OTHER);
  assert.deepEqual({ ...b, wideawake: null, core_hash: null }, { ...a, wideawake: null, core_hash: null });
  // a plain value with no comment
  const bare = setVersionLines(text.replace('   # pinned here', ''), '0.1.1', OTHER);
  assert.equal(bare.problem, null);
  assert.match(bare.value, /^wideawake: 0\.1\.1$/m);
  // a repeated or quoted key, or no core_hash line, is a problem
  for (const bad of [`${text}wideawake: 0.1.0\n`, text.replace('wideawake: 0.1.0', 'wideawake: "0.1.0"'), text.replace(/^core_hash: .*\n/m, '')]) {
    const r = setVersionLines(bad, '0.1.1', OTHER);
    assert.equal(r.value, null);
    assert.equal(typeof r.problem, 'string');
  }
  assert.equal(compareVersions('0.1.1', '0.1.0'), 1);
  assert.equal(compareVersions('0.1.0', '0.1.0'), 0);
  assert.equal(compareVersions('0.9.0', '0.10.0'), -1);
  assert.equal(compareVersions('1.0.0', '0.9.9'), 1);
  assert.equal(crossesMajor('0.1.0', '0.9.0'), false);
  assert.equal(crossesMajor('0.1.0', '1.0.0'), true);
  assert.equal(crossesMajor('1.2.0', '0.1.0'), true);
});

// ---- the private copy, block.mjs's run, and what is refused ----

const BLOCK_PATH = ['core', 'scripts', 'block.mjs'];
const editBlock = (fn) => (dir) => {
  const f = path.join(dir, ...BLOCK_PATH);
  fs.writeFileSync(f, fn(fs.readFileSync(f, 'utf8')));
};

test('the private copy is made, hashed, run and removed with no await between', () => {
  // The copy lives only inside one synchronous helper, so no signal handler can run while it exists.
  const src = fs.readFileSync(new URL('../lib/land-upgrade.mjs', import.meta.url), 'utf8');
  const made = src.indexOf('mkdtempSync');
  const removed = src.indexOf('rmSync(tmp');
  assert.ok(made > 0 && removed > made, 'the copy is made and removed in the source');
  assert.equal(/\bawait\b/.test(src.slice(made, removed)), false, 'no await between the copy and its removal');
  const start = src.indexOf('export async function landUpgrade');
  const call = src.indexOf('copyAndBlock(', start);
  assert.ok(start > 0 && call > start, 'landUpgrade calls the helper');
  assert.equal(/\bawait\b/.test(src.slice(start, call)), false, 'no await before the helper runs');
  assert.equal(src.indexOf('mkdtempSync', made + 1), -1, 'one copy only');
});

test('a version folder that is a link is refused', () => {
  // Reached at the link check on the version folder; the plain-folder check on the copy follows it.
  const s = scenario();
  const real = path.join(mkTmp('real-'), '0.1.1');
  fs.renameSync(s.copy.dir, real);
  fs.symlinkSync(real, s.copy.dir);
  refusesWith(s, /is a link/);
});

test("block.mjs's answer is checked", () => {
  const lies = editBlock(() => `process.stdout.write(JSON.stringify({ value: 'x', problems: ['x'] }) + '\\n');\n`);
  refusesWith(scenario({ edit: lies }), /^land: refused: the installed Wideawake's block\.mjs made no rule page block: .+$/);
  const noValue = editBlock(() => `process.stdout.write(JSON.stringify({ problems: [] }) + '\\n');\n`);
  refusesWith(scenario({ edit: noValue }), /block\.mjs made no rule page block/);
  const failing = editBlock(() => `process.stdout.write(JSON.stringify({ value: 'x', problems: [] }) + '\\n');\nprocess.exitCode = 1;\n`);
  refusesWith(scenario({ edit: failing }), /block\.mjs made no rule page block/);
});

test('the system form with no installed root is refused with the system line', () => {
  // The first problem of the real chain on this machine: a folder it does not have, whichever comes first,
  // or, where /usr/local/lib is not root's, that.
  const first = systemVersion('0.1.1').problems[0];
  const missing = ['/usr/local/lib', '/usr/local/lib/wideawake', '/usr/local/lib/wideawake/0.1.1'].find((p) => !fs.existsSync(p));
  if (first.endsWith('(ENOENT)')) assert.equal(first, `${missing}: cannot be read (ENOENT)`);
  const literal = first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  refusesWith(scenario({ system: true }), new RegExp(`^land: refused: the installed Wideawake 0\\.1\\.1 in the system form: ${literal}$`));
});

test('block.mjs runs from the hashed copy with exactly PATH, HOME and TMPDIR', () => {
  const probe = editBlock((text) => `import __fs from 'node:fs';\n__fs.writeFileSync(\`\${process.env.TMPDIR}/probe.txt\`, \`\${Object.keys(process.env).sort().join(',')}\\n\${import.meta.url}\\n\${process.env.PATH}\\n\${process.env.HOME}\\n\${process.env.TMPDIR}\\n\`);\n${text}`);
  const s = scenario({ edit: probe });
  succeeds(s.dir, argvOf(s), s.env);
  const [keys, url, pathValue, homeValue, tmpValue] = fs.readFileSync(path.join(s.tmp, 'probe.txt'), 'utf8').trim().split('\n');
  assert.equal(pathValue, '/usr/bin:/bin');
  assert.equal(homeValue, s.home);
  assert.equal(tmpValue, s.tmp);
  // macOS adds __CF_USER_TEXT_ENCODING to every process it starts; the code passes only the three
  assert.equal(keys.split(',').filter((k) => k !== '__CF_USER_TEXT_ENCODING').join(','), 'HOME,PATH,TMPDIR');
  const file = new URL(url).pathname;
  assert.ok(file.startsWith(`${fs.realpathSync(s.tmp)}/wideawake-upgrade-`), file);
  assert.ok(!file.startsWith(fs.realpathSync(s.home)), 'not run from the installed folder');
  noCopyLeft(s);
});

test("the private copy's block.mjs runs with --disable-sigusr1", () => {
  const probe = editBlock((text) => `import __fs from 'node:fs';\n__fs.writeFileSync(\`\${process.env.TMPDIR}/execargv.json\`, JSON.stringify(process.execArgv));\n${text}`);
  const s = scenario({ edit: probe });
  succeeds(s.dir, argvOf(s), s.env);
  const execArgv = JSON.parse(fs.readFileSync(path.join(s.tmp, 'execargv.json'), 'utf8'));
  assert.ok(execArgv.includes('--disable-sigusr1'), `execArgv ${JSON.stringify(execArgv)}`);
});

test('a read-only folder in the installed copy does not keep the private copy', () => {
  const s = scenario();
  const locked = path.join(s.copy.dir, 'core', 'pages');
  fs.chmodSync(locked, 0o555);
  try {
    // folder modes are not in the hash: the copy still matches its entry
    assert.equal(dirHash(s.copy.dir).hash, s.copy.hash);
    succeeds(s.dir, argvOf(s), s.env);
    assert.match(show(s.dir, 'HEAD', 'wideawake.yaml'), /^wideawake: 0\.1\.1 {3}# pinned here$/m);
    noCopyLeft(s);
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

test('a block.mjs killed by a signal is named by its signal', () => {
  const killed = editBlock(() => `process.kill(process.pid, 'SIGKILL');\n`);
  refusesWith(scenario({ edit: killed }), /^land: refused: the installed Wideawake's block\.mjs made no rule page block: killed by SIGKILL$/);
});

test('a project with no rule page gets none', () => {
  const s = scenario({ page: false });
  succeeds(s.dir, argvOf(s), s.env);
  assert.match(show(s.dir, 'HEAD', 'wideawake.yaml'), /^wideawake: 0\.1\.1 {3}# pinned here$/m);
  assert.equal(sh(s.dir, 'ls-tree', '--name-only', 'HEAD', 'CLAUDE.md'), '');
  assert.equal(fs.existsSync(path.join(s.dir, 'CLAUDE.md')), false);
});

// Main's rule page is not UTF-8, so no block is placed in it.
test('an upgrade refuses a rule page on main that is not UTF-8', () => {
  const s = scenario();
  const bytes = Buffer.concat([Buffer.from('# Caf\xe9 rules\n', 'latin1'), Buffer.from(pageFor(s.yaml), 'utf8')]);
  // main's page put there by plumbing, after the install, and the checkout made to match it
  const f = path.join(mkTmp('blob-'), 'page');
  fs.writeFileSync(f, bytes);
  const blob = sh(s.dir, 'hash-object', '-w', f).trim();
  sh(s.dir, 'update-index', '--cacheinfo', `100644,${blob},CLAUDE.md`);
  const tree = sh(s.dir, 'write-tree').trim();
  const was = head(s.dir);
  const made = sh(s.dir, 'commit-tree', tree, '-p', was, '-m', 'the page in Latin-1').trim();
  sh(s.dir, 'update-ref', 'refs/heads/main', made, was);
  fs.writeFileSync(path.join(s.dir, 'CLAUDE.md'), bytes);
  assert.equal(sh(s.dir, 'diff', '--name-only', 'HEAD', '--', 'CLAUDE.md'), '');
  refusesWith(s, /^land: refused: CLAUDE\.md is not UTF-8; Wideawake places its block only in a UTF-8 page$/);
  assert.equal(sh(s.dir, 'rev-parse', 'refs/heads/main').trim(), made);
  assert.ok(fs.readFileSync(path.join(s.dir, 'CLAUDE.md')).equals(bytes), 'the page keeps its bytes');
});

test('a landing prints its Upgrade line after the landed line', () => {
  const s = scenario();
  const r = succeeds(s.dir, argvOf(s), s.env);
  assert.equal(r.stdout, [
    'landed upgrade',
    `Upgrade: 0.1.0 (${OLD_HASH}) to 0.1.1 (${s.copy.hash}), from the change log on ${s.upstream}'s main.`,
    'Next: each owner brings main into its branch at its next task boundary.',
    '',
  ].join('\n'));
});
