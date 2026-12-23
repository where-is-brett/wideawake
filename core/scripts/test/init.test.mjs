// init: writes a project's file, records, hand-over and rule block, commits them on the install
// branch, and prints the settings block by hand. Every repository and home here is a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run, closingBlock } from '../init.mjs';
import { readProject } from '../lib/project.mjs';
import { initFiles, checkRuleBlock, extractRuleBlock, ruleBlock } from '../lib/pages.mjs';
import { checkRecords } from '../lib/checks.mjs';
import { fsTree } from '../lib/tree.mjs';
import { mkTmp } from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy } from './install-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const SCRIPTS = ['land', 'check', 'status'];
const SETTINGS_JSON = '{"permissions":{"allow":["Bash(ls)"],"deny":["Bash(rm *)"]},"model":"x"}';
const SYSTEM_LINE = 'init: refused: core_from: system is installed by the principal; init makes only the user form';

// Today's template's denials, pinned as literals.
const DENY = [
  'Bash(git push *)',
  'Bash(git -C * push *)',
  'Bash(git -C * push)',
  'Bash(git -c * push *)',
  'Bash(git -c * push)',
  'Bash(git --git-dir* push *)',
  'Bash(git --git-dir* push)',
  'Bash(git --work-tree* push *)',
  'Bash(git --work-tree* push)',
  'Bash(wrangler deploy *)',
  'Bash(npx wrangler deploy *)',
  'Bash(wrangler versions deploy *)',
  'Bash(npx wrangler versions deploy *)',
  'Bash(wrangler pages deploy *)',
  'Bash(npx wrangler pages deploy *)',
  'Bash(vercel *)',
  'Bash(npx vercel *)',
  'Bash(npm run deploy*)',
  'Bash(git update-ref refs/heads/main *)',
  'Bash(git update-ref main *)',
  'Bash(git branch -f main *)',
  'Bash(git branch --force main *)',
  'Bash(git branch -m * main)',
  'Bash(git branch -M * main)',
  'Bash(git branch -m main)',
  'Bash(git branch -M main)',
  'Bash(git branch -C * main)',
  'Bash(git checkout -B main *)',
  'Bash(git switch -C main *)',
  'Bash(git switch --force-create main *)',
  'Bash(gh pr merge *)',
  'Read(//**/.env)',
  'Read(//**/.env.local)',
  'Read(//**/.env.*.local)',
  'Read(//**/.env.development)',
  'Read(//**/.env.production)',
  'Read(//**/.env.staging)',
  'Read(//**/.env.test)',
  'Read(//**/.dev.vars)',
  'Read(//**/.dev.vars.production)',
  'Read(//**/.dev.vars.staging)',
  'Read(~/.ssh/**)',
  'Read(~/.aws/**)',
  'Read(~/.config/gcloud/**)',
  'Read(~/.azure/**)',
  'Read(~/.kube/**)',
  'Read(~/**/.wrangler/config/**)',
];

// The settings block, as init prints it.
function settingsBlock() {
  const deny = DENY;
  const lines = deny.map((d, i) => `  "${d}"${i < deny.length - 1 ? ',' : ''}`);
  const checks = deny.map((d) => `grep -sqF '"${d}"' .claude/settings.json`).join(' && ');
  return [
    'For the principal, by hand: Wideawake writes no settings file.',
    'In .claude/settings.json, add these entries to the list at "permissions" > "deny" (make the file and the list if they are missing):',
    ...lines,
    'Check, from the repository\'s top folder (it prints one sentence and nothing from the file):',
    `  ${checks} && echo "The push and deploy denials are in place." || echo "Some push or deploy denials are missing."`,
    'Way back: remove those entries from "permissions" > "deny".',
    '',
  ].join('\n');
}

// Runs init in-process, catching what it writes to stdout and stderr.
async function call(argv, opts) {
  const out = [];
  const err = [];
  const o = process.stdout.write;
  const e = process.stderr.write;
  process.stdout.write = (s) => (out.push(String(s)), true);
  process.stderr.write = (s) => (err.push(String(s)), true);
  let code;
  try {
    code = await run(argv, opts);
  } finally {
    process.stdout.write = o;
    process.stderr.write = e;
  }
  return { code, out: out.join(''), err: err.join('') };
}

function setup() {
  const home = tmpHome();
  const copy = versionCopy(home, '0.1.0');
  return { home, copy, opts: { home, versionRoot: copy.dir, today: '2026-12-01' } };
}

const head = (repo) => kitGit(repo, 'rev-parse', 'HEAD').trim();
const status = (repo) => kitGit(repo, 'status', '--porcelain');
const read = (repo, p) => fs.readFileSync(path.join(repo, p), 'utf8');
const inCommit = (repo) => kitGit(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort();
const BASE = { 'src/a.txt': 'a\n' };

test('init writes the project, its records, the hand-over and the block, and commits them', async () => {
  const { copy, opts } = setup();
  const repo = projectRepo({ files: BASE });
  const r = await call(initAnswers(), { ...opts, cwd: repo });
  assert.equal(r.err, '');
  assert.equal(r.code, 0);
  const modes = Object.fromEntries(
    kitGit(repo, 'ls-files', '-s').split('\n').filter(Boolean).map((l) => [l.split('\t')[1], l.split(' ')[0]]),
  );
  for (const s of SCRIPTS) {
    assert.equal(modes[`scripts/${s}`], '100755');
    assert.deepEqual(
      fs.readFileSync(path.join(repo, 'scripts', s)),
      fs.readFileSync(path.join(copy.dir, 'core', 'scripts', 'handover', s)),
    );
  }
  const project = readProject(read(repo, 'wideawake.yaml'), 'wideawake.yaml');
  assert.deepEqual(project.problems, []);
  assert.equal(project.value.wideawake, '0.1.0');
  assert.equal(project.value.core_hash, copy.hash);
  assert.equal(project.value.core_from, 'user');
  assert.equal(project.value.project, 'tea-stand');
  assert.equal(project.value.principal.name, 'Marlo');
  assert.deepEqual(checkRecords(fsTree(repo)), []);
  assert.deepEqual(checkRuleBlock(read(repo, 'CLAUDE.md'), project.value, 'CLAUDE.md'), []);

  const made = initFiles(project.value, {
    stream: 'tea-stand', stream_summary: 'Tea at the gate', what_it_is: 'A tea stand at the farm gate', date: '2026-12-01',
  });
  assert.deepEqual(made.problems, []);
  for (const [p, text] of Object.entries(made.value)) assert.equal(read(repo, p), text);
  const paths = ['wideawake.yaml', 'CLAUDE.md', ...SCRIPTS.map((s) => `scripts/${s}`), ...Object.keys(made.value)].sort();
  assert.deepEqual(inCommit(repo), paths);
  assert.equal(kitGit(repo, 'log', '-1', '--format=%s').trim(), 'Install Wideawake 0.1.0');
  assert.equal(status(repo), '');

  const block = settingsBlock();
  const at = r.out.indexOf(block);
  assert.ok(at > 0, 'stdout holds the settings block exactly');
  const before = r.out.slice(0, at).split('\n');
  assert.equal(before.pop(), '');
  const short = kitGit(repo, 'rev-parse', '--short', 'HEAD').trim();
  assert.match(before.pop(), new RegExp(`^committed ${short} on piece/wideawake-install$`));
  assert.deepEqual(before.sort(), paths.map((p) => `wrote ${p}`).sort());
  assert.equal(r.out.slice(at + block.length), closingBlock({ trailer: 'Principal-words', versionRoot: copy.dir, mainBorn: true }));
});

test('init keeps what is there', async () => {
  const { opts } = setup();
  const repo = projectRepo({
    claude: '# Tea\nOur own rules.\n',
    settings: SETTINGS_JSON,
    files: { 'scripts/build.sh': 'echo build\n', ...BASE },
  });
  const r = await call(initAnswers(), { ...opts, cwd: repo });
  assert.equal(r.code, 0);
  const project = readProject(read(repo, 'wideawake.yaml'), 'wideawake.yaml').value;
  const page = read(repo, 'CLAUDE.md');
  assert.ok(page.startsWith('# Tea\nOur own rules.\n'));
  assert.equal(extractRuleBlock(page), ruleBlock(project).value);
  assert.deepEqual(checkRuleBlock(page, project, 'CLAUDE.md'), []);
  assert.equal(read(repo, '.claude/settings.json'), SETTINGS_JSON);
  assert.equal(read(repo, 'scripts/build.sh'), 'echo build\n');
  assert.equal(read(repo, 'src/a.txt'), 'a\n');
  const committed = inCommit(repo);
  assert.ok(committed.includes('CLAUDE.md'));
  for (const p of ['scripts/build.sh', 'src/a.txt', '.claude/settings.json']) assert.ok(!committed.includes(p), p);
  assert.equal(status(repo), '');
});

test('init never touches settings, hooks or MCP files', async () => {
  const { opts } = setup();
  const files = {
    '.claude/settings.local.json': '{"local":true}\n',
    '.claude/hooks/x.sh': '#!/bin/sh\necho hook\n',
    '.mcp.json': '{"mcpServers":{}}\n',
    ...BASE,
  };
  const repo = projectRepo({ settings: SETTINGS_JSON, files });
  const r = await call(initAnswers(), { ...opts, cwd: repo });
  assert.equal(r.code, 0);
  const all = { '.claude/settings.json': SETTINGS_JSON, ...files };
  for (const [p, text] of Object.entries(all)) {
    assert.equal(read(repo, p), text, p);
    assert.ok(!inCommit(repo).includes(p), p);
  }
  assert.ok(r.out.includes(settingsBlock()));
  assert.equal(status(repo), '');
});

test('init makes no .claude folder', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: BASE });
  assert.ok(!fs.existsSync(path.join(repo, '.claude')));
  const r = await call(initAnswers(), { ...opts, cwd: repo });
  assert.equal(r.code, 0);
  assert.ok(!fs.existsSync(path.join(repo, '.claude')));
  assert.ok(!inCommit(repo).some((p) => p.startsWith('.claude')));
});

// Each case: a way to prepare the repository, and the path the one refusal line must name.
const REFUSALS = [
  ['wideawake.yaml untracked in the checkout', {}, (repo) => fs.writeFileSync(path.join(repo, 'wideawake.yaml'), 'x\n'), 'wideawake.yaml'],
  [
    'wideawake.yaml on main only',
    { 'wideawake.yaml': 'x\n' },
    (repo) => {
      kitGit(repo, 'rm', '-q', 'wideawake.yaml');
      kitGit(repo, 'commit', '-q', '-m', 'drop it');
    },
    'wideawake.yaml',
  ],
  ['scripts/check present', { 'scripts/check': 'x\n' }, () => {}, 'scripts/check'],
  ['the top page present', { 'docs/product/product.md': 'x\n' }, () => {}, 'docs/product/product.md'],
  ['the stream record present', { 'docs/product/streams/tea-stand.md': 'x\n' }, () => {}, 'docs/product/streams/tea-stand.md'],
  [
    'CLAUDE.md already holding a block',
    {},
    (repo) => {
      fs.writeFileSync(
        path.join(repo, 'CLAUDE.md'),
        '# T\n\n<!-- wideawake: begin generated block, do not edit -->\nold\n<!-- wideawake: end generated block -->\n',
      );
      kitGit(repo, 'add', 'CLAUDE.md');
      kitGit(repo, 'commit', '-q', '-m', 'page');
    },
    'CLAUDE.md',
  ],
  [
    'CLAUDE.md with only a begin marker',
    {},
    (repo) => {
      fs.writeFileSync(path.join(repo, 'CLAUDE.md'), '# T\n<!-- wideawake: begin generated block, do not edit -->\n');
      kitGit(repo, 'add', 'CLAUDE.md');
      kitGit(repo, 'commit', '-q', '-m', 'page');
    },
    'CLAUDE.md',
  ],
  [
    'CLAUDE.md a link',
    { 'real.md': '# T\n' },
    (repo) => {
      fs.symlinkSync('real.md', path.join(repo, 'CLAUDE.md'));
      kitGit(repo, 'add', 'CLAUDE.md');
      kitGit(repo, 'commit', '-q', '-m', 'link');
    },
    'CLAUDE.md',
  ],
  [
    'a staged change',
    {},
    (repo) => {
      fs.writeFileSync(path.join(repo, 'src/a.txt'), 'changed\n');
      kitGit(repo, 'add', 'src/a.txt');
    },
    'src/a.txt',
  ],
  ['HEAD on main', {}, (repo) => kitGit(repo, 'checkout', '-q', 'main'), 'main'],
];

for (const [name, files, prep, named] of REFUSALS) {
  test(`init refuses over anything it would write: ${name}`, async () => {
    const { opts } = setup();
    const repo = projectRepo({ files: { ...BASE, ...files } });
    prep(repo);
    const before = { head: head(repo), status: status(repo) };
    const r = await call(initAnswers(), { ...opts, cwd: repo });
    assert.equal(r.code, 1);
    assert.equal(r.out, '');
    assert.match(r.err, /^init: refused: [^\n]*\n$/);
    assert.ok(r.err.includes(named), `${r.err} names ${named}`);
    assert.equal(head(repo), before.head);
    assert.equal(status(repo), before.status);
  });
}

test('init refuses the system form before it reads the rule page', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: { 'CLAUDE.md/inside': 'x\n', ...BASE } });
  const r = await call(initAnswers({ 'core-from': 'system' }), { ...opts, cwd: repo });
  assert.equal(r.code, 1);
  assert.equal(r.out, '');
  assert.equal(r.err, `${SYSTEM_LINE}\n`);
});

test('init refuses answers that would read back otherwise', async () => {
  const { opts } = setup();
  const cases = [
    { root: 'docs/x #y' },
    { principal: 'lead' },
    { project: 'Tea' },
    { 'top-page': 'x.txt' },
    { stream: 'Tea stand' },
  ];
  for (const over of cases) {
    const repo = projectRepo({ files: BASE });
    const before = { head: head(repo), status: status(repo) };
    const r = await call(initAnswers(over), { ...opts, cwd: repo });
    assert.equal(r.code, 1, JSON.stringify(over));
    assert.equal(r.out, '', JSON.stringify(over));
    assert.match(r.err, /^init: refused: /, JSON.stringify(over));
    assert.equal(head(repo), before.head);
    assert.equal(status(repo), before.status);
    assert.ok(!fs.existsSync(path.join(repo, 'wideawake.yaml')));
  }
});

test('init runs only from the installed version', async () => {
  const { home, copy, opts } = setup();
  const repo = projectRepo({ files: BASE });
  const outside = path.join(mkTmp('outside-'), 'copy');
  fs.cpSync(copy.dir, outside, { recursive: true });
  const r = await call(initAnswers(), { ...opts, versionRoot: outside, cwd: repo });
  assert.equal(r.code, 1);
  assert.match(r.err, /^init: refused: [^\n]*\n$/);
  assert.ok(r.err.includes(outside));
  assert.equal(status(repo), '');

  fs.rmSync(path.join(copy.dir, 'VERSION'));
  const s = await call(initAnswers(), { ...opts, home, cwd: repo });
  assert.equal(s.code, 1);
  assert.match(s.err, /^init: refused: [^\n]*\n$/);
  assert.equal(status(repo), '');
});

test('init, run directly from the installed copy, uses its own folder', () => {
  const home = tmpHome();
  const copy = versionCopy(home, '0.1.0');
  const repo = projectRepo({ files: BASE });
  const tmp = mkTmp('tmp-');
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], {
    cwd: repo,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS },
  });
  assert.equal(r.status, 0, r.stderr);
  const project = readProject(read(repo, 'wideawake.yaml'), 'wideawake.yaml').value;
  assert.equal(project.core_hash, copy.hash);
  assert.ok(read(repo, 'docs/product/streams/tea-stand.md').includes(`Proposed at install, ${new Date().toISOString().slice(0, 10)}.`));
});

// What init refuses, one line each, with nothing changed.

// HEAD's commit, or null when HEAD is unborn.
const headOf = (repo) => {
  try {
    return kitGit(repo, 'rev-parse', '-q', '--verify', 'HEAD').trim();
  } catch {
    return null;
  }
};
const index = (repo) => kitGit(repo, 'ls-files', '-s');
const state = (repo) => ({ head: headOf(repo), status: status(repo), index: index(repo) });

// One refusal: exit 1, nothing on stdout, one refused line naming `named`, and nothing changed.
async function refusedOnce(repo, argv, opts, named) {
  const hadClaude = fs.existsSync(path.join(repo, '.claude'));
  const before = state(repo);
  const r = await call(argv, { ...opts, cwd: repo });
  assert.equal(r.code, 1, r.err);
  assert.equal(r.out, '');
  assert.match(r.err, /^init: refused: [^\n]*\n$/);
  if (named !== undefined) assert.ok(r.err.includes(named), `${r.err} names ${named}`);
  assert.deepEqual(state(repo), before);
  assert.ok(!fs.existsSync(path.join(repo, 'wideawake.yaml')));
  assert.equal(fs.existsSync(path.join(repo, '.claude')), hadClaude);
  return r;
}

// The paths the principal chooses never reach .git, .claude or a fixed protected entry.
const CHOSEN = [
  [{ root: '.claude' }, '.claude'],
  [{ root: '.Claude' }, '.Claude'],
  [{ root: '.git' }, '.git'],
  [{ root: '.claude/hooks' }, '.claude/hooks'],
  [{ root: '.Claude/x' }, '.Claude/x'],
  [{ root: '.CLAUDE' }, '.CLAUDE'],
  [{ root: '．ｃｌａｕｄｅ' }, '．ｃｌａｕｄｅ'],
  [{ check: '.git/x' }, '.git/x'],
  [{ root: 'docs/.git' }, 'docs/.git'],
  [{ root: 'scripts' }, 'scripts'],
];
for (const [over, named] of CHOSEN) {
  test(`init refuses a chosen path under .git, .claude or a protected entry: ${JSON.stringify(over)}`, async () => {
    const { opts } = setup();
    const repo = projectRepo({ files: BASE });
    await refusedOnce(repo, initAnswers(over), opts, named);
  });
}

// A rule page on HEAD must be in the working tree as committed.
test('init refuses a rule page with an unstaged edit', async () => {
  const { opts } = setup();
  const repo = projectRepo({ claude: '# Tea\n', files: BASE });
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), '# Tea, edited\n');
  const r = await refusedOnce(repo, initAnswers(), opts, 'CLAUDE.md');
  assert.equal(r.err, 'init: refused: CLAUDE.md has changes not committed; commit or undo them first\n');
  assert.equal(read(repo, 'CLAUDE.md'), '# Tea, edited\n');
});

test('init refuses a tracked rule page deleted from the working tree', async () => {
  const { opts } = setup();
  const repo = projectRepo({ claude: '# Tea\n', files: BASE });
  fs.rmSync(path.join(repo, 'CLAUDE.md'));
  const r = await refusedOnce(repo, initAnswers(), opts, 'CLAUDE.md');
  assert.equal(r.err, 'init: refused: CLAUDE.md has changes not committed; commit or undo them first\n');
  assert.ok(!fs.existsSync(path.join(repo, 'CLAUDE.md')));
});

test('init refuses an untracked rule page with no committed copy', async () => {
  const { opts } = setup();
  const line = 'init: refused: CLAUDE.md is not committed; commit it on main first, or remove it\n';
  // a main commit with no CLAUDE.md, the branch cut from it, the page only in the checkout
  const repo = projectRepo({ files: BASE });
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), '# Tea, not yet committed\n');
  assert.equal(status(repo), '?? CLAUDE.md\n');
  let r = await refusedOnce(repo, initAnswers(), opts, 'CLAUDE.md');
  assert.equal(r.err, line);
  assert.equal(status(repo), '?? CLAUDE.md\n');
  assert.equal(read(repo, 'CLAUDE.md'), '# Tea, not yet committed\n');
  // the same on an unborn HEAD with no main
  const bare = projectRepo();
  assert.equal(headOf(bare), null);
  fs.writeFileSync(path.join(bare, 'CLAUDE.md'), '# Tea, not yet committed\n');
  assert.equal(status(bare), '?? CLAUDE.md\n');
  r = await refusedOnce(bare, initAnswers(), opts, 'CLAUDE.md');
  assert.equal(r.err, line);
  assert.equal(status(bare), '?? CLAUDE.md\n');
  assert.equal(read(bare, 'CLAUDE.md'), '# Tea, not yet committed\n');
});

test('init refuses a rule page committed on the branch but not on main', async () => {
  const { opts } = setup();
  const line = 'init: refused: CLAUDE.md is not committed; commit it on main first, or remove it\n';
  let r;
  const branched = projectRepo({ files: BASE });
  fs.writeFileSync(path.join(branched, 'CLAUDE.md'), '# Tea, on the branch only\n');
  kitGit(branched, 'add', '--', 'CLAUDE.md');
  kitGit(branched, 'commit', '-q', '-m', 'page on the branch');
  assert.equal(status(branched), '');
  r = await refusedOnce(branched, initAnswers(), opts, 'CLAUDE.md');
  assert.equal(r.err, line);
  assert.equal(status(branched), '');
  assert.equal(read(branched, 'CLAUDE.md'), '# Tea, on the branch only\n');
});

test('init refuses a rule page that is a link on HEAD and a file with the same bytes in the working tree', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: { 'real.md': '# T\n', ...BASE } });
  fs.symlinkSync('real.md', path.join(repo, 'CLAUDE.md'));
  kitGit(repo, 'add', 'CLAUDE.md');
  kitGit(repo, 'commit', '-q', '-m', 'link');
  fs.rmSync(path.join(repo, 'CLAUDE.md'));
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), 'real.md');
  const r = await refusedOnce(repo, initAnswers(), opts, 'CLAUDE.md');
  assert.equal(r.err, 'init: refused: CLAUDE.md has changes not committed; commit or undo them first\n');
  assert.equal(read(repo, 'CLAUDE.md'), 'real.md');
});

// A rule page that is not UTF-8 is refused, never rewritten.
const LATIN1_PAGE = Buffer.from('# Caf\xe9 rules\n', 'latin1');
test('init refuses a rule page that is not UTF-8', async () => {
  const { opts } = setup();
  const repo = projectRepo({ claude: LATIN1_PAGE, files: BASE });
  const main = kitGit(repo, 'rev-parse', 'refs/heads/main').trim();
  const r = await refusedOnce(repo, initAnswers(), opts, 'CLAUDE.md');
  assert.equal(r.err, 'init: refused: CLAUDE.md is not UTF-8; Wideawake places its block only in a UTF-8 page\n');
  assert.ok(fs.readFileSync(path.join(repo, 'CLAUDE.md')).equals(LATIN1_PAGE), 'the page keeps its bytes');
  assert.equal(kitGit(repo, 'rev-parse', 'refs/heads/main').trim(), main);
});

// Targets never collide, and none is ignored.
test('init refuses a root that would make its rule page a folder: CLAUDE.md', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: BASE });
  const r = await refusedOnce(repo, initAnswers({ root: 'CLAUDE.md' }), opts, 'CLAUDE.md');
  assert.match(r.err, /both a file and the folder of/);
  assert.ok(!fs.existsSync(path.join(repo, 'CLAUDE.md')));
});

test('init refuses a root that is one of its own files: scripts/land', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: BASE });
  await refusedOnce(repo, initAnswers({ root: 'scripts/land' }), opts, 'scripts/land');
  assert.ok(!fs.existsSync(path.join(repo, 'scripts')));
});

test('init refuses a root that is one of its own files: wideawake.yaml', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: BASE });
  await refusedOnce(repo, initAnswers({ root: 'wideawake.yaml' }), opts, 'wideawake.yaml');
  assert.ok(!fs.existsSync(path.join(repo, 'scripts')));
});

test('init refuses a target the repository ignores', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: { '.gitignore': 'docs/\n', ...BASE } });
  await refusedOnce(repo, initAnswers(), opts, 'docs/product/');
  assert.ok(!fs.existsSync(path.join(repo, 'docs')));
});

// A staged gitlink that is ignored, a rule page .gitignore would match, and a linked folder.

test('init refuses a staged gitlink the config tells git to ignore', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: BASE });
  // .gitmodules maps the path to the name the ignore setting is keyed by.
  fs.writeFileSync(path.join(repo, '.gitmodules'), '[submodule "lib"]\n\tpath = lib\n\turl = ./lib\n');
  kitGit(repo, 'config', 'submodule.lib.ignore', 'all');
  kitGit(repo, 'update-index', '--add', '--cacheinfo', `160000,${head(repo)},lib`);
  assert.equal(kitGit(repo, 'diff', '--cached', '--name-only'), '');
  const before = state(repo);
  const r = await call(initAnswers(), { ...opts, cwd: repo });
  assert.equal(r.code, 1);
  assert.equal(r.out, '');
  assert.match(r.err, /^init: (refused|failed): /);
  assert.notEqual(kitGit(repo, 'log', '-1', '--format=%s').trim(), 'Install Wideawake 0.1.0');
  assert.deepEqual(state(repo), before);
});

test('init installs over a tracked rule page that .gitignore would match', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: BASE });
  kitGit(repo, 'checkout', '-q', 'main');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'CLAUDE.md\n');
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), '# Tea\n');
  kitGit(repo, 'add', '-f', '.gitignore', 'CLAUDE.md');
  kitGit(repo, 'commit', '-q', '-m', 'page');
  kitGit(repo, 'checkout', '-q', '-B', 'piece/wideawake-install');
  const r = await call(initAnswers(), { ...opts, cwd: repo });
  assert.equal(r.err, '');
  assert.equal(r.code, 0);
  assert.ok(inCommit(repo).includes('CLAUDE.md'));
  assert.ok(read(repo, 'CLAUDE.md').startsWith('# Tea\n'));
  assert.equal(status(repo), '');
});

test('init refuses a linked folder in the way of a target', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: BASE });
  fs.symlinkSync('src', path.join(repo, 'docs'));
  await refusedOnce(repo, initAnswers(), opts, 'docs');
});

// A failure after the first write leaves the worktree and the index as they were.
for (const [name, make] of [
  [
    'unborn HEAD',
    () => projectRepo(),
  ],
  ['one commit', () => projectRepo({ claude: '# Tea\nOur own rules.\n', files: BASE })],
]) {
  test(`init undoes its writes when the commit fails: ${name}`, async () => {
    const { opts } = setup();
    const repo = make();
    const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
    fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n');
    fs.chmodSync(hook, 0o755);
    const held = fs.existsSync(path.join(repo, 'CLAUDE.md'));
    assert.equal(held, name === 'one commit');
    if (held) assert.equal(kitGit(repo, 'show', 'HEAD:CLAUDE.md'), '# Tea\nOur own rules.\n');
    const page = held ? fs.readFileSync(path.join(repo, 'CLAUDE.md')) : null;
    const before = state(repo);
    const r = await call(initAnswers(), { ...opts, cwd: repo });
    assert.equal(r.code, 1);
    assert.equal(r.out, '');
    assert.match(r.err, /^init: failed: [^\n]*\n$/);
    assert.deepEqual(state(repo), before);
    if (held) assert.deepEqual(fs.readFileSync(path.join(repo, 'CLAUDE.md')), page);
    else assert.ok(!fs.existsSync(path.join(repo, 'CLAUDE.md')));
    for (const p of ['wideawake.yaml', 'scripts/land', 'scripts/check', 'scripts/status', 'docs/product/product.md', 'docs/product/streams/tea-stand.md']) {
      assert.ok(!fs.existsSync(path.join(repo, p)), p);
    }
  });
}

// An unborn HEAD.
test('init refuses on an unborn HEAD when main holds the project file', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: { 'wideawake.yaml': 'x\n', ...BASE } });
  kitGit(repo, 'checkout', '-q', 'main');
  kitGit(repo, 'branch', '-q', '-D', 'piece/wideawake-install');
  kitGit(repo, 'checkout', '-q', '--orphan', 'piece/wideawake-install');
  kitGit(repo, 'rm', '-rf', '-q', '--cached', '.');
  kitGit(repo, 'clean', '-fdq');
  assert.equal(headOf(repo), null);
  assert.equal(status(repo), '');
  await refusedOnce(repo, initAnswers(), opts, 'main');
});

test('init installs on an unborn HEAD with no main', async () => {
  const { opts } = setup();
  const repo = projectRepo();
  assert.equal(headOf(repo), null);
  const r = await call(initAnswers(), { ...opts, cwd: repo });
  assert.equal(r.err, '');
  assert.equal(r.code, 0);
  assert.equal(kitGit(repo, 'log', '-1', '--format=%s').trim(), 'Install Wideawake 0.1.0');
  assert.ok(inCommit(repo).includes('wideawake.yaml'));
  assert.equal(status(repo), '');
});

// No denials in the template, no install.
test('init refuses when the settings template holds no denials', () => {
  const home = tmpHome();
  const copy = versionCopy(home, '0.1.0', {
    edit: (dir) => fs.writeFileSync(path.join(dir, 'core', 'templates', 'claude', 'settings-deny.json'), '{"permissions":{"deny":[]}}\n'),
  });
  const repo = projectRepo({ files: BASE });
  const before = state(repo);
  const tmp = mkTmp('tmp-');
  const r = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers()], {
    cwd: repo,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS },
  });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, 'init: refused: the settings template holds no denials\n');
  assert.deepEqual(state(repo), before);
});

// Main is refs/heads/main, never a tag of that name.
test('init reads main as the branch, not a tag named main', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: BASE });
  kitGit(repo, 'checkout', '-q', '-b', 'side');
  fs.writeFileSync(path.join(repo, 'wideawake.yaml'), 'x\n');
  kitGit(repo, 'add', 'wideawake.yaml');
  kitGit(repo, 'commit', '-q', '-m', 'side');
  kitGit(repo, 'tag', 'main');
  kitGit(repo, 'checkout', '-q', 'piece/wideawake-install');
  const r = await call(initAnswers(), { ...opts, cwd: repo });
  assert.equal(r.err, '');
  assert.equal(r.code, 0);
});

// The hand-over scripts commit as executables when core.fileMode is false.
test('init commits the hand-over scripts at 100755 with core.fileMode false', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: BASE });
  kitGit(repo, 'config', 'core.fileMode', 'false');
  const r = await call(initAnswers(), { ...opts, cwd: repo });
  assert.equal(r.code, 0, r.err);
  for (const s of SCRIPTS) {
    assert.match(kitGit(repo, 'ls-tree', 'HEAD', '--', `scripts/${s}`), /^100755 /, s);
  }
});

// The status files are land install's to write.
const mainOf = (repo) => kitGit(repo, 'rev-parse', '--verify', '-q', 'refs/heads/main').trim();

test('init refuses when main holds status.json, gone from the branch', async () => {
  const { opts } = setup();
  const p = 'docs/product/status.json';
  const repo = projectRepo({ files: { ...BASE, [p]: '{}\n' } });
  kitGit(repo, 'rm', '-q', '--', p);
  kitGit(repo, 'commit', '-q', '-m', 'drop it');
  assert.ok(!fs.existsSync(path.join(repo, p)));
  const main = mainOf(repo);
  const r = await refusedOnce(repo, initAnswers(), opts, p);
  assert.equal(r.err, `init: refused: ${p} already exists; land install writes the status files\n`);
  assert.equal(mainOf(repo), main);
  assert.ok(!fs.existsSync(path.join(repo, p)));
});

test('init refuses when status.md is tracked', async () => {
  const { opts } = setup();
  const p = 'docs/product/status.md';
  const repo = projectRepo({ files: { ...BASE, [p]: '# Status\n' } });
  const main = mainOf(repo);
  const r = await refusedOnce(repo, initAnswers(), opts, p);
  assert.equal(r.err, `init: refused: ${p} already exists; land install writes the status files\n`);
  assert.equal(mainOf(repo), main);
  assert.equal(read(repo, p), '# Status\n');
});

// --check names a regular file on main, and with no main there is none.
test('init refuses a --check that is not a regular file on main', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: BASE });
  let r = await refusedOnce(repo, initAnswers({ check: 'tools/check' }), opts, 'tools/check');
  assert.equal(r.err, 'init: refused: the check tools/check is not a regular file on main\n');
  const bare = projectRepo();
  r = await refusedOnce(bare, initAnswers({ check: 'tools/check' }), opts, 'tools/check');
  assert.equal(
    r.err,
    'init: refused: the project file names the check tools/check, and with no main there is no tools/check to be checked; set check later by land pages\n',
  );
});

test('init reads the --check path literally, never as a pattern', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: { ...BASE, 'tools/check': '#!/bin/sh\nexit 0\n' } });
  for (const check of [':/tools/check', ':!x']) {
    const r = await refusedOnce(repo, initAnswers({ check }), opts, check);
    assert.equal(r.err, `init: refused: the check ${check} is not a regular file on main\n`);
  }
});

// The usage shows a runnable example and the rules.
const SCHEMA_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'schema', 'wideawake.schema.json');
const PROJECT_PATTERN = '^[a-z0-9-]{1,20}$';
const PRINCIPAL_PATTERN = '^[A-Z][A-Za-z-]{0,29}$';

test('a bad call prints the usage, an example and the rules', async () => {
  const schema = JSON.parse(fs.readFileSync(SCHEMA_FILE, 'utf8'));
  assert.equal(schema.properties.project.pattern, PROJECT_PATTERN);
  assert.equal(schema.properties.principal.properties.name.pattern, PRINCIPAL_PATTERN);
  assert.deepEqual(schema.properties.principal.properties.name['x-not'], ['lead', 'void']);
  const { opts } = setup();
  const r = await call([], opts);
  assert.equal(r.code, 2);
  assert.equal(r.out, '');
  assert.equal(
    r.err,
    [
      'usage: init --project <id> --principal <Name> --stream <stream> --stream-summary <text> --what-it-is <text> [--root <path>] [--top-page <name>.md] [--check <path>] [--core-from user]',
      'example: node ~/.wideawake/versions/<v>/core/scripts/init.mjs --project tea-stand --principal Robin --stream shop --stream-summary "The shop\'s pages" --what-it-is "A tea stand\'s website"',
      '--project: 1 to 20 of a-z, 0-9 and -. --principal: one word of up to 30 letters or -, a capital first, not Lead or Void.',
      "Run it inside your project's checkout, on a new branch piece/wideawake-install, made from main, or as the first branch of an empty repository.",
      '',
    ].join('\n'),
  );
});

test('a principal that breaks the rule is refused with the rule', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: BASE });
  const r = await call(initAnswers({ project: 'tea-stand', principal: 'robin', stream: 'shop' }), { ...opts, cwd: repo });
  assert.equal(r.code, 1);
  assert.equal(r.out, '');
  assert.equal(r.err, `init: refused: wideawake.yaml: principal.name: "robin" does not match ${PRINCIPAL_PATTERN}\n`);
});

test('a project of 21 characters is refused with the rule', async () => {
  const { opts } = setup();
  const repo = projectRepo({ files: BASE });
  const long = 'a'.repeat(21);
  const r = await call(initAnswers({ project: long, principal: 'Robin', stream: 'shop' }), { ...opts, cwd: repo });
  assert.equal(r.code, 1);
  assert.equal(r.out, '');
  assert.equal(r.err, `init: refused: wideawake.yaml: project: "${long}" does not match ${PROJECT_PATTERN}\n`);
});
