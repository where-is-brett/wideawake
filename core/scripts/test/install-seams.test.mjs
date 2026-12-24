import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keptList, readProject } from '../lib/project.mjs';
import { overlay } from '../lib/tree.mjs';
import { ruleOutside } from '../lib/gate.mjs';
import { FIXTURE, FIXTURE_YAML } from './fixture.mjs';
import fs, { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { HASH_RE, dirHash } from '../lib/version.mjs';
import { mkTmp, write } from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { extractRuleBlock, BLOCK_BEGIN, BLOCK_END } from '../lib/pages.mjs';
import { ruleBlockSound } from '../lib/rule-block.mjs';
import { readChangelog, entryOn } from '../lib/changelog.mjs';
import { installedHere, readOwnVersion } from '../lib/own.mjs';
import { run as blockRun } from '../block.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { fileURLToPath } from 'node:url';
import { checkRuleBlock } from '../lib/pages.mjs';
import { run as landRun } from '../land.mjs';
import { FORMS } from '../lib/land-forms.mjs';
import {
  BRIEF, brief, landYaml, makeRepo, pieceRepo, refuses, sh as sh0, show as kitShow, succeeds, turn,
} from './land-kit.mjs';
import { treeWith } from '../lib/land-git.mjs';

test('the kit makes a version folder whose hash is its own', () => {
  const { dir, hash } = versionCopy(tmpHome(), '0.1.0');
  assert.match(hash, HASH_RE);
  assert.equal(dirHash(dir).hash, hash);
  assert.equal(readFileSync(path.join(dir, 'VERSION'), 'utf8'), '0.1.0\n');
  assert.ok(statSync(path.join(dir, 'core', 'scripts', 'handover', 'land')).mode & 0o100, 'land has no execute bit');
});

const HASH = `sha256:${'a'.repeat(64)}`;

test('the kit writes an Approved line for a minor or major, unless the entry says otherwise', () => {
  const log = (entries) => readFileSync(path.join(wideawakeRepo(entries), 'CHANGELOG.md'), 'utf8');
  const has = (text, version) => {
    const from = text.indexOf(`## ${version} `);
    assert.ok(from >= 0, version);
    const next = text.indexOf('\n## ', from + 1);
    return /^Approved: /m.test(next < 0 ? text.slice(from) : text.slice(from, next));
  };
  const text = log(['1.0.0', '0.2.0', '0.1.1', '0.0.0'].map((version) => ({ version, hash: HASH })));
  assert.deepEqual(
    ['1.0.0', '0.2.0', '0.1.1', '0.0.0'].map((v) => has(text, v)),
    [true, true, false, false],
  );
  assert.equal(has(log([{ version: '0.1.0', hash: HASH, approved: null }]), '0.1.0'), false);
  const dflt = log([{ version: '0.1.0', hash: HASH, approved: undefined }]);
  assert.equal(has(dflt, '0.1.0'), true);
  assert.ok(!dflt.includes('undefined'));
  assert.match(log([{ version: '0.1.1', hash: HASH, approved: 'Marlo, "yes", 2026-12-02' }]), /^Approved: Marlo, "yes", 2026-12-02$/m);
});

const fixtureRepo = (files) => {
  const from = mkTmp('fixture-');
  kitGit(from, 'init', '-q', '-b', 'main');
  kitGit(from, 'config', 'user.name', 'Lead');
  kitGit(from, 'config', 'user.email', 'lead@example.test');
  write(from, files);
  return from;
};
const commitAll = (from) => {
  kitGit(from, 'add', '-A');
  kitGit(from, 'commit', '-q', '-m', 'one');
};

test('the kit copies the working tree under core: tracked and untracked files, not ignored ones', () => {
  const from = fixtureRepo({ 'core/a.mjs': 'export const a = 1;\n', 'core/bin/run': '#!/bin/sh\n', 'core/gone.txt': 'x\n', '.gitignore': 'core/skipped.txt\n' });
  fs.chmodSync(path.join(from, 'core/bin/run'), 0o755);
  commitAll(from);
  fs.rmSync(path.join(from, 'core/gone.txt'));
  write(from, { 'core/new.mjs': 'export const n = 1;\n', 'core/newrun': '#!/bin/sh\n', 'core/skipped.txt': 'ignored\n', 'core/a.mjs': 'export const a = 2;\n' });
  fs.chmodSync(path.join(from, 'core/newrun'), 0o755);
  const { dir } = versionCopy(tmpHome(), '0.1.0', { from });
  const at = (p) => path.join(dir, 'core', p);
  assert.equal(readFileSync(at('new.mjs'), 'utf8'), 'export const n = 1;\n');
  assert.equal(readFileSync(at('a.mjs'), 'utf8'), 'export const a = 2;\n');
  assert.equal(fs.existsSync(at('skipped.txt')), false);
  assert.equal(fs.existsSync(at('gone.txt')), false);
  assert.equal(statSync(at('bin/run')).mode & 0o777, 0o755);
  assert.equal(statSync(at('newrun')).mode & 0o777, 0o755);
  assert.equal(statSync(at('new.mjs')).mode & 0o777, 0o644);
});

test('the kit refuses a tracked link under core', () => {
  const from = fixtureRepo({ 'core/a.mjs': 'x\n' });
  fs.symlinkSync('a.mjs', path.join(from, 'core/link.mjs'));
  commitAll(from);
  assert.throws(() => versionCopy(tmpHome(), '0.1.0', { from }), /versionCopy: core\/link\.mjs is a link/);
});

test('the kit refuses a version folder that does not hash, unless told to allow it', () => {
  const plant = (dir) => fs.symlinkSync('VERSION', path.join(dir, 'core', 'planted'));
  assert.throws(() => versionCopy(tmpHome(), '0.1.0', { edit: plant }), /planted/);
  const r = versionCopy(tmpHome(), '0.1.0', { edit: plant, allowBroken: true });
  assert.equal(r.hash, null);
  assert.ok(r.problems.some((p) => p.includes('planted')));
});

test('the kit\'s repositories take no git config from the machine', () => {
  for (const dir of [wideawakeRepo([{ version: '0.1.0', hash: HASH }]), projectRepo(), projectRepo({ claude: 'x\n' })]) {
    assert.equal(kitGit(dir, 'config', '--local', 'user.name').trim(), 'Lead');
    assert.equal(kitGit(dir, 'config', '--local', 'user.email').trim(), 'lead@example.test');
    assert.ok(kitGit(dir, 'config', '--local', 'core.hooksPath').trim().startsWith(dir));
  }
  assert.equal(kitGit(projectRepo(), 'symbolic-ref', '--short', 'HEAD').trim(), 'piece/wideawake-install');
});

test('the kit never reaches the real home', () => {
  const source = readFileSync(new URL('./install-kit.mjs', import.meta.url), 'utf8');
  assert.ok(!source.includes('process.env.HOME'));
  assert.ok(!source.includes('os.homedir'));
});

const withList = (key, entries, extra = '') => `${FIXTURE_YAML}${extra}${key}:\n${entries.map((e) => `  - ${e}\n`).join('')}`;

const LINE = /^wideawake\.yaml: outside: ".*" overlaps ".*", kept by the method$/;

test('outside never overlaps what the method keeps, in any spelling', () => {
  // [entries, extra lines before the outside key, the entry as named, the kept path named (when pinned)]
  const overlapping = [
    [['Scripts/'], '', 'Scripts', 'scripts/land'],
    [['Docs/Product/poc'], '', 'Docs/Product/poc', 'docs/product'],
    [['docs/superpowers/specs/poc']],
    [['docs/superpowers/plans']],
    [['ＤＯＣＳ/product']],
    [["'*/poc'"], '', '*/poc', 'wideawake.yaml'],
    [['WIDEAWAKE.yaml']],
    [['.Claude/x']],
    [['Rules/a'], 'protected:\n  - rules/\n'],
    [['Tools/'], 'check: tools/check\n'],
    [['rules/a'], 'protected:\n  - ＲＵＬＥＳ/＊\n'],
    [['＊/poc'], '', '＊/poc', 'wideawake.yaml'],
    [['poc/'], 'protected:\n  - "*"\n', 'poc', '*'],
  ];
  const mismatches = [];
  for (const [entries, extra = '', entry, named] of overlapping) {
    const r = readProject(withList('outside', entries, extra));
    const label = `${entries.join(',')}${extra ? ` with ${extra.trim()}` : ''}`;
    const lines = r.problems.filter((p) => p.startsWith('wideawake.yaml: outside: '));
    const ok = r.value === null && r.problems.length === 1 && LINE.test(lines[0] ?? '');
    if (!ok) mismatches.push(`not refused with one overlap problem: ${label} -> ${JSON.stringify(r.problems)}`);
    else if (named && lines[0] !== `wideawake.yaml: outside: "${entry}" overlaps "${named}", kept by the method`) {
      mismatches.push(`wrong line for ${label} -> ${lines[0]}`);
    }
  }
  for (const entries of [['poc/'], ['poc/*.js'], ['docsx/']]) {
    const r = readProject(withList('outside', entries));
    if (r.problems.length > 0 || r.value === null) mismatches.push(`not clean: ${entries.join(',')} -> ${JSON.stringify(r.problems)}`);
  }
  assert.deepEqual(mismatches, []);
});

test('keptList lists what the method keeps, in one order, with its mark, no slash and no duplicate', () => {
  const fixed = [
    { path: 'wideawake.yaml', protected: true },
    { path: 'scripts/land', protected: true },
    { path: 'scripts/check', protected: true },
    { path: 'scripts/status', protected: true },
    { path: '.claude', protected: true },
  ];
  const records = FIXTURE.records;
  assert.deepEqual(
    keptList({ protected: FIXTURE.protected, root: records.root, specs: records.specs, plans: records.plans, check: FIXTURE.check }),
    [
      ...fixed,
      { path: 'docs/product', protected: false },
      { path: 'docs/superpowers/specs', protected: false },
      { path: 'docs/superpowers/plans', protected: false },
      { path: 'scripts', protected: false },
      { path: '.mcp.json', protected: false },
    ],
  );
  assert.deepEqual(
    keptList({ protected: ['Rules/', 'SCRIPTS/land', '*'], root: 'docs/product/', specs: 'docs/s', plans: 'docs/p', check: 'tools/check' }),
    [
      ...fixed,
      { path: 'Rules', protected: true },
      { path: '*', protected: true },
      { path: 'docs/product', protected: false },
      { path: 'docs/s', protected: false },
      { path: 'docs/p', protected: false },
      { path: 'tools/check', protected: true },
      { path: 'scripts', protected: false },
      { path: '.mcp.json', protected: false },
    ],
  );
});

test('keptList: a path listed twice keeps its first place and its protected mark; empty values are dropped', () => {
  const list = keptList({ root: 'docs/product', specs: 'docs/s', plans: 'docs/p', check: 'docs/product' });
  assert.deepEqual(list.find((k) => k.path === 'docs/product'), { path: 'docs/product', protected: true });
  assert.deepEqual(list.map((k) => k.path), ['wideawake.yaml', 'scripts/land', 'scripts/check', 'scripts/status', '.claude', 'docs/product', 'docs/s', 'docs/p', 'scripts', '.mcp.json']);
  const empty = keptList({ protected: [''], root: '', specs: 'docs/s', plans: 'docs/p', check: '' });
  assert.deepEqual(empty.map((k) => k.path), ['wideawake.yaml', 'scripts/land', 'scripts/check', 'scripts/status', '.claude', 'docs/s', 'docs/p', 'scripts', '.mcp.json']);
});

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));

test('what land outside refuses as kept by the method, written out', () => {
  const yaml = `${FIXTURE_YAML}protected:\n  - rules/\ncheck: tools/check\noutside:\n  - poc/\n`;
  const before = tree({ 'wideawake.yaml': yaml });
  const samples = [
    'wideawake.yaml', 'scripts/land', 'scripts/check', 'scripts/status', 'scripts/other.sh', '.claude/x', 'Scripts/Land',
    'docs/product/platform.md', 'Docs/Product/x.md', 'docs/superpowers/specs/a.md', 'docs/superpowers/plans/a.md',
    'tools/check', 'rules/a.md', 'src/a.js', 'poc/a.js',
  ];
  const kept = samples.filter((p) => {
    const r = ruleOutside({ form: 'outside', changed: [p], before, after: overlay(before, new Map([[p, 'x']])) });
    return typeof r === 'string' && /kept by the method/.test(r);
  });
  assert.deepEqual(kept, [
    'wideawake.yaml', 'scripts/land', 'scripts/check', 'scripts/status', '.claude/x', 'Scripts/Land',
    'docs/product/platform.md', 'Docs/Product/x.md', 'docs/superpowers/specs/a.md', 'docs/superpowers/plans/a.md',
    'tools/check', 'rules/a.md',
  ]);
});

test('land outside: a fullwidth-asterisk outside entry is a glob, so nothing under it lands', () => {
  const yaml = `${FIXTURE_YAML}outside:\n  - poc/＊\n`;
  const before = tree({ 'wideawake.yaml': yaml });
  for (const p of ['poc/a.js', 'poc/＊/a.js']) {
    const r = ruleOutside({ form: 'outside', changed: [p], before, after: overlay(before, new Map([[p, 'x']])) });
    assert.match(String(r), /is not under outside/, p);
  }
});

test('land outside: a protected "*" keeps every path from land outside', () => {
  const yaml = `${FIXTURE_YAML}protected:\n  - '*'\noutside:\n  - poc/\n`;
  const before = tree({ 'wideawake.yaml': yaml });
  const p = 'poc/a.js';
  const r = ruleOutside({ form: 'outside', changed: [p], before, after: overlay(before, new Map([[p, 'x']])) });
  assert.match(String(r), /does not load: .*overlaps "\*", kept by the method/);
});

const BLOCK = `${BLOCK_BEGIN}\nrules here\n${BLOCK_END}`;

test('a rule block inside a tilde fence is not found, and the gate refuses the page', () => {
  const page = `# Page\n\n~~~\n${BLOCK}\n~~~\n`;
  assert.equal(extractRuleBlock(page), null);
  const project = readProject(FIXTURE_YAML).value;
  assert.notEqual(project, null);
  const r = ruleBlockSound({
    before: tree({}),
    after: tree({ 'CLAUDE.md': page }),
    changed: ['CLAUDE.md'],
    project,
  });
  assert.equal(typeof r, 'string');
  assert.match(r, /^refused: /);
});

test('a tilde fence elsewhere on the page leaves the block as it is', () => {
  const plain = `# Page\n\n${BLOCK}\n`;
  const withFence = `# Page\n\n~~~\nsome other text\n~~~\n\n${BLOCK}\n`;
  assert.notEqual(extractRuleBlock(plain), null);
  assert.equal(extractRuleBlock(withFence), extractRuleBlock(plain));
});

test('a shorter run of the same character does not close a fence', () => {
  const longer = `# Page\n\n\`\`\`\`\n\`\`\`\n${BLOCK}\n\`\`\`\`\n`;
  assert.equal(extractRuleBlock(longer), null);
});

test('a line of the other fence character does not close a fence', () => {
  const other = `# Page\n\n\`\`\`\n~~~\n${BLOCK}\n\`\`\`\n`;
  assert.equal(extractRuleBlock(other), null);
});

test('the lead page says how the project check finds the project', () => {
  const page = (name) => readFileSync(new URL(`../../pages/${name}`, import.meta.url), 'utf8');
  const lead = page('lead.md');
  const from = lead.indexOf('## Landings');
  assert.ok(from >= 0);
  const rest = lead.slice(from + '## Landings'.length);
  const next = rest.search(/^## /m);
  const section = next < 0 ? rest : rest.slice(0, next);
  for (const s of [
    'finds the project from its working directory',
    'from a temporary folder',
    'refuses every landing that touches that folder',
    '`PATH=/usr/bin:/bin`, `HOME` and `TMPDIR`',
    'sets its own `PATH`',
    "starts in the repository's top folder",
  ]) assert.ok(section.includes(s), s);
  assert.ok(!page('method.md').includes('## The project check'));
});

test('status writes into a folder whose name ends in a space', async () => {
  const { run } = await import('../status.mjs');
  const { initFiles } = await import('../lib/pages.mjs');
  const parent = mkTmp('spaced-');
  const dir = path.join(parent, 'tea ');
  const twin = path.join(parent, 'tea');
  const made = initFiles(FIXTURE, { stream: 'tea-stand', stream_summary: 'Tea', what_it_is: 'A tea stand', date: '2026-12-01' });
  assert.ok(made.value, made.problems.join('\n'));
  // Both folders are repositories with the same files, so a trimmed top folder would write into the twin.
  for (const d of [dir, twin]) {
    fs.mkdirSync(d);
    kitGit(d, 'init', '-q', '-b', 'main');
    write(d, { 'wideawake.yaml': FIXTURE_YAML, ...made.value });
  }
  assert.equal(await run([], dir), 0);
  assert.ok(fs.existsSync(path.join(dir, 'docs/product/status.json')));
  assert.ok(!fs.existsSync(path.join(twin, 'docs/product/status.json')));

  // init, run in a folder whose name ends in a space with a sibling repository without the space,
  // writes only in its own folder.
  const { run: initRun } = await import('../init.mjs');
  const home = tmpHome();
  const { dir: versionRoot } = versionCopy(home, '0.1.0');
  const initParent = mkTmp('spaced-init-');
  const spaced = path.join(initParent, 'tea ');
  const sibling = path.join(initParent, 'tea');
  for (const d of [spaced, sibling]) {
    fs.mkdirSync(d);
    kitGit(d, 'init', '-q', '-b', 'piece/wideawake-install');
    kitGit(d, 'config', 'user.name', 'Lead');
    kitGit(d, 'config', 'user.email', 'lead@example.test');
    kitGit(d, 'config', 'core.hooksPath', path.join(d, '.git', 'hooks'));
  }
  const err = [];
  const o = process.stdout.write;
  const e = process.stderr.write;
  process.stdout.write = () => true;
  process.stderr.write = (s) => (err.push(String(s)), true);
  let code;
  try {
    code = await initRun(initAnswers(), { cwd: spaced, home, versionRoot, today: '2026-12-01' });
  } finally {
    process.stdout.write = o;
    process.stderr.write = e;
  }
  assert.equal(code, 0, err.join(''));
  assert.ok(fs.existsSync(path.join(spaced, 'wideawake.yaml')));
  assert.equal(kitGit(spaced, 'log', '-1', '--format=%s').trim(), 'Install Wideawake 0.1.0');
  assert.deepEqual(fs.readdirSync(sibling), ['.git']);
  assert.equal(kitGit(sibling, 'status', '--porcelain', '-uall'), '');
});

test('fetch finds the repository it sits in, whatever its folder name', () => {
  const text = readFileSync(new URL('../fetch.mjs', import.meta.url), 'utf8');
  const line = text.split('\n').find((l) => l.includes('--show-toplevel'));
  assert.ok(line, 'a --show-toplevel line');
  assert.ok(line.includes(".replace(/\\n$/, '')"), line);
  assert.ok(!line.includes('.trim()'), line);
});

const H = (c) => `sha256:${c.repeat(64)}`;
const APPROVED = 'Approved: Marlo, "go ahead", 2026-12-01';

test('the change log reads one entry per version, with its one hash', () => {
  const ok = readChangelog(
    `# Changes\n\n## 0.1.1 (2026-12-13)\n\nHash: ${H('b')}\nSafe mid-piece: yes\n\nA fix.\n\n## 0.1.0 (2026-12-01)\n\nHash: ${H('a')}\n${APPROVED}\n\nFirst.\n`,
  );
  assert.deepEqual(ok.problems, []);
  assert.deepEqual([...ok.value.keys()], ['0.1.1', '0.1.0']);
  assert.deepEqual(ok.value.get('0.1.1'), { hash: H('b'), date: '2026-12-13', safeMidPiece: true, approved: null });
  assert.deepEqual(ok.value.get('0.1.0'), { hash: H('a'), date: '2026-12-01', safeMidPiece: false, approved: 'Marlo, "go ahead", 2026-12-01' });

  const bad = (text, line, why) => {
    const r = readChangelog(text);
    assert.equal(r.value, null, text);
    assert.equal(r.problems.length, 1, r.problems.join('\n'));
    assert.ok(r.problems[0].startsWith(`CHANGELOG.md: line ${line}: `), r.problems[0]);
    if (why) assert.ok(r.problems[0].includes(why), r.problems[0]);
  };
  const entry = (v, extra = '') => `## ${v} (2026-12-01)\nHash: ${H('a')}\n${extra}`;
  bad(`${entry('0.1.1')}\n${entry('0.1.1')}`, 4);
  bad(entry('0.1.1', `Hash: ${H('b')}\n`), 3);
  bad(`Hash: ${H('a')}\n\n${entry('0.1.1')}`, 1);
  bad(`## 0.1.1 (2026-12-01)\nHash: sha256:ABC\n`, 2);
  bad(`## 0.1 (2026-12-13)\nHash: ${H('a')}\n`, 1);
  bad(`## 0.1.1 (2026-13-01)\nHash: ${H('a')}\n`, 1);
  bad(`## 01.2.1 (2026-12-01)\nHash: ${H('a')}\n`, 1, 'the heading');
  bad(`## 1.2.01 (2026-12-01)\nHash: ${H('a')}\n`, 1, 'the heading');
  bad(`## 0.1.1 (2026-12-01)\nHash:${H('a')}\n`, 2);
  bad(`## 0.1.1 (2026-12-01)\nHash: ${H('a')}\nSafe mid-piece: yes\nSafe mid-piece: no\n`, 4, '0.1.1 has a second Safe mid-piece line');
  bad(`## 0.1.1 (2026-12-01)\nHash: ${H('a')}\nSafe mid-piece: maybe\n`, 3);
  assert.deepEqual(readChangelog(`## 0.1.1 (2026-12-01)\nHash: ${H('a')}   \n`).problems, []);
  bad(`## 0.1.1 (2026-12-01)\nHash: ${H('a')}\t\n`, 2);
  bad(`## 0.1.1 (2026-12-01)\nHash: ${H('a')}\nSafe mid-piece:yes\n`, 3, 'malformed Safe mid-piece');
  bad(`## 0.1.1 (2026-12-01)\nHash: ${H('a')}\nSafe mid-piece:  yes\n`, 3, 'malformed Safe mid-piece');
  bad(`## 0.1.1 (2026-12-01)\nHash: ${H('a')}\nSafe mid-piece: yes\t\n`, 3, 'malformed Safe mid-piece');
  assert.equal(readChangelog(`## 0.1.1 (2026-12-01)\nHash: ${H('a')}\nSafe mid-piece: yes  \n`).value.get('0.1.1').safeMidPiece, true);
});

test('readChangelog never throws on odd options', () => {
  const text = `## 0.1.0 (2026-12-01)\nHash: ${H('a')}\n`;
  for (const opts of [null, 'x', 5, undefined]) {
    const r = readChangelog(text, opts);
    assert.deepEqual(r.problems, ['CHANGELOG.md: line 1: 0.1.0 has no Approved line']);
  }
  assert.deepEqual(readChangelog(text, { approval: false }).problems, []);
});

test('the change log wants an Approved line for a minor or major, and for nothing else', () => {
  const log = (v, approved) => `## ${v} (2026-12-01)\nHash: ${H('a')}\n${approved ? `${APPROVED}\n` : ''}`;
  const missing = readChangelog(log('0.1.0', false));
  assert.equal(missing.value, null);
  assert.deepEqual(missing.problems, ['CHANGELOG.md: line 1: 0.1.0 has no Approved line']);
  const off = readChangelog(log('0.1.0', false), { approval: false });
  assert.deepEqual(off.problems, []);
  assert.equal(off.value.get('0.1.0').approved, null);
  assert.deepEqual(readChangelog(log('0.1.1', false)).problems, []);
  assert.deepEqual(readChangelog(log('0.0.0', false)).problems, []);
  assert.equal(readChangelog(log('1.0.0', false)).value, null);
  assert.deepEqual(readChangelog(log('0.1.0', true)).problems, []);
});

test('entryOn reads main, not the checkout or a branch', () => {
  const repo = wideawakeRepo([{ version: '0.1.0', hash: H('a') }]);
  const log = path.join(repo, 'CHANGELOG.md');
  const main = readFileSync(log, 'utf8');
  kitGit(repo, 'checkout', '-q', '-b', 'other');
  fs.writeFileSync(log, main.replace(H('a'), H('c')));
  kitGit(repo, 'commit', '-q', '-am', 'branch says C');
  kitGit(repo, 'checkout', '-q', 'main');
  fs.writeFileSync(log, main.replace(H('a'), H('b')));
  const got = entryOn(repo, '0.1.0');
  assert.deepEqual(got.problems, []);
  assert.equal(got.entry.hash, H('a'));

  const missingEntry = entryOn(repo, '0.2.0');
  assert.equal(missingEntry.entry, null);
  assert.deepEqual(missingEntry.problems, [`no change log entry for 0.2.0 on ${repo}'s main; bring the clone up to date: git -C ${repo} pull --ff-only --tags`]);
  const missing = (r, expected) => {
    assert.equal(r.entry, null);
    assert.deepEqual(r.problems, [expected]);
  };
  const absent = path.join(mkTmp('none-'), 'absent');
  missing(entryOn(absent, '0.1.0'), `${absent} has no main to read the change log from; use a full clone, or a clone of the release's bundle`);
  const noFile = fixtureRepo({ 'README.md': 'x\n' });
  commitAll(noFile);
  missing(entryOn(noFile, '0.1.0'), `no change log entry for 0.1.0 on ${noFile}'s main; bring the clone up to date: git -C ${noFile} pull --ff-only --tags`);
});

test('entryOn does not read an enclosing repository', () => {
  const outer = wideawakeRepo([{ version: '0.1.0', hash: H('a') }]);
  const inner = path.join(outer, 'plain');
  fs.mkdirSync(inner);
  assert.equal(entryOn(outer, '0.1.0').entry.hash, H('a'));
  const r = entryOn(inner, '0.1.0');
  assert.equal(r.entry, null);
  assert.deepEqual(r.problems, [`${inner} has no main to read the change log from; use a full clone, or a clone of the release's bundle`]);
});

test('the running version is the installed folder, never a look-alike', () => {
  const home = tmpHome();
  const { dir } = versionCopy(home, '0.1.0');
  assert.equal(installedHere(dir, home, '0.1.0'), null);
  assert.equal(typeof installedHere(dir, home, '0.1.1'), 'string');
  assert.equal(typeof installedHere(home, home, '../..'), 'string');

  const elsewhere = versionCopy(tmpHome(), '0.1.0').dir;
  assert.equal(typeof installedHere(elsewhere, home, '0.1.0'), 'string');

  const linked = tmpHome();
  const copy = versionCopy(linked, '0.1.0');
  const store = mkTmp('store-');
  fs.renameSync(path.join(linked, '.wideawake'), path.join(store, '.wideawake'));
  fs.symlinkSync(path.join(store, '.wideawake'), path.join(linked, '.wideawake'));
  assert.equal(typeof installedHere(copy.dir, linked, '0.1.0'), 'string');

  assert.equal(readOwnVersion(dir).value, '0.1.0');
  const empty = readOwnVersion(mkTmp('noversion-'));
  assert.equal(empty.value, null);
  assert.equal(empty.problems.length, 1);
});

test('block.mjs places the block for the project it is given', () => {
  const good = blockRun(JSON.stringify({ page: 'intro\n', project: FIXTURE_YAML }));
  assert.equal(good.code, 0);
  assert.deepEqual(JSON.parse(good.out), { value: placeRuleBlock('intro\n', FIXTURE).value, problems: [] });
  const fresh = blockRun(JSON.stringify({ page: null, project: FIXTURE_YAML }));
  assert.equal(fresh.code, 0);
  assert.equal(JSON.parse(fresh.out).value, placeRuleBlock(null, FIXTURE).value);

  const refused = (stdin) => {
    const r = blockRun(stdin);
    assert.equal(r.code, 1, stdin);
    const out = JSON.parse(r.out);
    assert.equal(out.value, null);
    assert.ok(out.problems.length > 0);
    return out;
  };
  refused('not json');
  const system = blockRun(JSON.stringify({ page: 'x\n', project: FIXTURE_YAML.replace('wideawake: 0.1.0\n', 'wideawake: 0.1.0\ncore_from: system\n') }));
  assert.equal(system.code, 0);
  assert.ok(JSON.parse(system.out).value.includes('/usr/local/lib/wideawake/0.1.0/core/pages'), system.out);
  refused(JSON.stringify({ page: `${BLOCK_BEGIN}\nx\n${BLOCK_BEGIN}\n`, project: FIXTURE_YAML }));
});

test('run refuses a page that is not text', () => {
  const r = blockRun(JSON.stringify({ page: 5, project: FIXTURE_YAML }));
  assert.equal(r.code, 1);
  const out = JSON.parse(r.out);
  assert.equal(out.value, null);
  assert.ok(out.problems.length > 0);
});

test('block.mjs run directly refuses bytes that are not UTF-8, with JSON and exit 1', () => {
  const script = fileURLToPath(new URL('../block.mjs', import.meta.url));
  const refusedBytes = (input) => {
    const r = spawnSync(process.execPath, [script], { input });
    assert.equal(r.status, 1);
    const out = JSON.parse(r.stdout.toString('utf8'));
    assert.equal(out.value, null);
    assert.ok(out.problems.length > 0);
  };
  const json = JSON.stringify({ page: 'a~b', project: FIXTURE_YAML });
  const bytes = Buffer.from(json, 'utf8');
  const at = bytes.indexOf(Buffer.from('~'));
  refusedBytes(Buffer.concat([bytes.subarray(0, at), Buffer.from([0xff]), bytes.subarray(at + 1)]));
  refusedBytes(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]));
  const ok = spawnSync(process.execPath, [script], { input: JSON.stringify({ page: null, project: FIXTURE_YAML }) });
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout.toString('utf8')).value, placeRuleBlock(null, FIXTURE).value);
  // The 8 MiB cap is not exercised here: feeding that much through a child is slow.
});

// ---- the block re-placed by every landing that changes the project file; forms' own arguments ----

const T5_WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';
const T5_MESSAGE = `Land order form\n\n${T5_WORDS}`;
const T5_YAML = landYaml({ extra: 'tiers:\n  owner: mid' });
const t5Project = (yaml) => readProject(yaml).value;
const T5_PAGE = placeRuleBlock('intro\n', t5Project(landYaml())).value;
const t5Show = (dir, p) => kitShow(dir, 'HEAD', p);
const t5Replaced = (dir) => {
  const page = t5Show(dir, 'CLAUDE.md');
  assert.match(page, /owner mid/);
  assert.deepEqual(checkRuleBlock(page, t5Project(t5Show(dir, 'wideawake.yaml')), 'CLAUDE.md'), []);
  const from = page.indexOf(BLOCK_BEGIN);
  const to = page.indexOf(BLOCK_END) + BLOCK_END.length;
  assert.equal(`${page.slice(0, from)}${page.slice(to)}`.trim(), 'intro');
};

test('a pages landing that changes the project file re-places the block', () => {
  const open = turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] });
  const dir = makeRepo({ turns: [open], extra: { 'CLAUDE.md': T5_PAGE } });
  write(dir, {
    'wideawake.yaml': T5_YAML,
    [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "ship it", 2026-11-22', protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] })], state: 'closed' }),
  });
  succeeds(dir, ['pages', `Change the tiers\n\n${T5_WORDS}`]);
  t5Replaced(dir);
});

// blockEdits, directly, over trees of a kit repository.
const t5Trees = (page, yaml = T5_YAML) => {
  const dir = makeRepo(page === null ? {} : { extra: { 'CLAUDE.md': page } });
  const mainTree = sh0(dir, 'rev-parse', 'HEAD^{tree}').trim();
  const changed = yaml === null ? mainTree : treeWith(dir, mainTree, new Map([['wideawake.yaml', yaml]]));
  return { c: { root: dir, mainTree }, changed };
};

test('blockEdits re-places a placed block when the project file changes', async () => {
  const { blockEdits } = await import('../lib/rule-place.mjs');
  const { c, changed } = t5Trees(T5_PAGE);
  const r = blockEdits(c, changed);
  assert.equal(r.refusal, null);
  assert.deepEqual([...r.edits.keys()], ['CLAUDE.md']);
  const text = r.edits.get('CLAUDE.md');
  assert.match(text, /owner mid/);
  assert.deepEqual(checkRuleBlock(text, t5Project(T5_YAML), 'CLAUDE.md'), []);
});

test('blockEdits gives a tree with no rule page no edit and no refusal', async () => {
  const { blockEdits } = await import('../lib/rule-place.mjs');
  const { c, changed } = t5Trees(null);
  const r = blockEdits(c, changed);
  assert.equal(r.edits.size, 0);
  assert.equal(r.refusal, null);
});

test('blockEdits refuses a page whose block cannot be placed', async () => {
  const { blockEdits } = await import('../lib/rule-place.mjs');
  const { c, changed } = t5Trees(`intro\n${BLOCK_BEGIN}\nx\n${BLOCK_BEGIN}\ny\n${BLOCK_END}\n`);
  const r = blockEdits(c, changed);
  assert.equal(r.edits.size, 0);
  assert.match(r.refusal, /^refused: CLAUDE\.md: the Wideawake block cannot be placed: /);
});

// A page that is not UTF-8 gets no block re-placed in it.
test('blockEdits refuses a page that is not UTF-8', async () => {
  const { blockEdits } = await import('../lib/rule-place.mjs');
  const { c, changed } = t5Trees(Buffer.concat([Buffer.from('# Caf\xe9 rules\n', 'latin1'), Buffer.from(T5_PAGE, 'utf8')]));
  const r = blockEdits(c, changed);
  assert.equal(r.edits.size, 0);
  assert.equal(r.refusal, 'refused: CLAUDE.md is not UTF-8; Wideawake places its block only in a UTF-8 page');
});

// land pages never re-places a block in a page that is not UTF-8.
const LATIN1_PAGE = Buffer.concat([Buffer.from('# Caf\xe9 rules\n', 'latin1'), Buffer.from(T5_PAGE, 'utf8')]);

test('a pages landing that changes the project file refuses a rule page that is not UTF-8', () => {
  const open = turn(1, { needs: 'Marlo', answer: '' });
  const dir = makeRepo({ turns: [open], extra: { 'CLAUDE.md': LATIN1_PAGE } });
  const page = sh0(dir, 'rev-parse', 'HEAD:CLAUDE.md').trim();
  write(dir, {
    'wideawake.yaml': T5_YAML,
    [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: 'Marlo, "ship it", 2026-11-22' })], state: 'closed' }),
  });
  refuses(dir, ['pages', `Change the tiers\n\n${T5_WORDS}`], undefined, /^land: refused: CLAUDE\.md is not UTF-8; Wideawake places its block only in a UTF-8 page$/);
  assert.equal(sh0(dir, 'rev-parse', 'HEAD:CLAUDE.md').trim(), page);
});

test('a pages landing that leaves the project file alone lands over a rule page that is not UTF-8', () => {
  const dir = makeRepo({ extra: { 'CLAUDE.md': LATIN1_PAGE } });
  const page = sh0(dir, 'rev-parse', 'HEAD:CLAUDE.md').trim();
  write(dir, { 'docs/product/lead.md': '# Lead\n' });
  succeeds(dir, ['pages', 'Lead page']);
  assert.equal(sh0(dir, 'rev-parse', 'HEAD:CLAUDE.md').trim(), page);
});

test('blockEdits leaves a stale block alone when the project file is unchanged', async () => {
  const { blockEdits } = await import('../lib/rule-place.mjs');
  const { c, changed } = t5Trees(T5_PAGE.replace('### The gates', '### The gate'), null);
  const r = blockEdits(c, changed);
  assert.equal(r.edits.size, 0);
  assert.equal(r.refusal, null);
});

test('a landing that leaves the project file alone leaves the rule page alone', () => {
  const stale = T5_PAGE.replace('### The gates', '### The gate');
  assert.notEqual(stale, T5_PAGE);
  const dir = makeRepo({ extra: { 'CLAUDE.md': stale } });
  write(dir, { 'docs/product/lead.md': '# Lead\n' });
  succeeds(dir, ['pages', 'Lead page']);
  assert.equal(t5Show(dir, 'CLAUDE.md'), stale);
});

test('a page whose block cannot be placed refuses the landing', () => {
  const twice = `intro\n${BLOCK_BEGIN}\nx\n${BLOCK_BEGIN}\ny\n${BLOCK_END}\n`;
  const dir = pieceRepo({ extra: { 'CLAUDE.md': twice }, files: { 'wideawake.yaml': T5_YAML } });
  const before = sh0(dir, 'rev-parse', 'main').trim();
  refuses(dir, ['piece', 'order-form'], {}, /^land: refused: CLAUDE\.md: the Wideawake block cannot be placed: /);
  assert.equal(sh0(dir, 'rev-parse', 'main').trim(), before);
  assert.equal(sh0(dir, 'status', '--porcelain'), '');
});

test('blockEdits sees the project file changed by its blob, not by its decoded text', async () => {
  const { blockEdits } = await import('../lib/rule-place.mjs');
  const stale = T5_PAGE.replace('### The gates', '### The gate');
  const dir = makeRepo({ extra: { 'CLAUDE.md': stale } });
  const base = sh0(dir, 'rev-parse', 'HEAD^{tree}').trim();
  // two byte strings that both decode to the same replacement-character text
  const blob = (byte) => execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, env: cleanEnvCarryingNothing(), input: Buffer.concat([Buffer.from(landYaml()), Buffer.from('# '), Buffer.from([byte]), Buffer.from('\n')]) }).toString().trim();
  const [a, b] = [blob(0xff), blob(0xfe)];
  assert.notEqual(a, b);
  const withBlob = (oid) => treeWith(dir, base, new Map([['wideawake.yaml', { oid, mode: '100644' }]]));
  const r = blockEdits({ root: dir, mainTree: withBlob(a) }, withBlob(b));
  assert.equal(r.refusal, null);
  assert.deepEqual([...r.edits.keys()], ['CLAUDE.md']);
});

test('a form can read its own arguments, and a bare form runs before main is read', async () => {
  const dir = mkTmp('bare-');
  kitGit(dir, 'init', '-q', '-b', 'side');
  let seen = null;
  FORMS.probe = {
    takesName: false,
    usage: 'probe',
    bare: true,
    parse: (r) => (r[0] === 'x' ? { name: 'x', opts: { k: 1 }, args: r.slice(1) } : r[0] === 'z' ? { name: 'a b', opts: {}, args: [] } : null),
    land: async (c) => {
      seen = c;
      c.lines.push('said');
    },
  };
  const out = [];
  const log = console.log;
  const err = console.error;
  console.log = (...a) => out.push(a.join(' '));
  console.error = () => {};
  try {
    assert.equal(await landRun(['probe', 'x', '-m', 'hi'], { cwd: dir }), 0);
    assert.equal(seen.opts.k, 1);
    assert.equal(seen.message, 'hi');
    assert.equal(out.length, 3, out.join(' | '));
    assert.deepEqual(out.slice(0, 2), ['landed probe x', 'said']);
    assert.match(out[2], /^Next: /);
    assert.equal(await landRun(['probe', 'y'], { cwd: dir }), 2);
    assert.equal(await landRun(['probe', 'z'], { cwd: dir }), 2);
  } finally {
    console.log = log;
    console.error = err;
    delete FORMS.probe;
  }
});

test('no file of this piece uses exit 3', () => {
  const files = [
    '../init.mjs', '../check.mjs', '../block.mjs',
    '../lib/own.mjs', '../lib/changelog.mjs', '../lib/rule-place.mjs', '../lib/targets.mjs', '../lib/project-check.mjs',
    '../lib/land-install.mjs', '../lib/land-upgrade.mjs', '../lib/land-outside.mjs',
  ];
  for (const f of files) {
    const text = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /exit\(3\)|exitCode = 3|return 3/, f);
  }
});
