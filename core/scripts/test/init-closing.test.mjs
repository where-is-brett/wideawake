// The closing block init prints: its exact text, the quoting of the command, and a landing of
// exactly what it describes (the message written as step 2 says, step 3 followed as printed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { run, closingBlock } from '../init.mjs';
import { mkTmp } from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const BLOCK = (stepThree, command, trailer = 'Principal-words') =>
  [
    'Next, with the principal:',
    '1. Read them the whole of wideawake.yaml.',
    '2. Write the install message in a file outside this repository (under $TMPDIR, say): a first line "Install Wideawake", a blank line, the whole of wideawake.yaml, a blank line, then this one line, starting at the left edge, with their words and the date they said them:',
    `${trailer}: "<their words>" (<YYYY-MM-DD>)`,
    ...stepThree,
    `${command}`,
    'If the denials are not yet committed on main, make or change no .claude/settings.json until the landing has gone through: a new or changed file stops land install, so move it aside if you already have.',
    'Then do the settings step and commit that one file on main yourself; land install cannot take it:',
    'git add .claude/settings.json && git commit -m "Deny push and deploy to sessions"',
    '',
  ].join('\n');

const ON_MAIN = ['3. Switch to main and run:'];
const ON_BRANCH = ['3. Stay on piece/wideawake-install and run:'];
const ON_TRUNK = [
  '3. This version needs your trunk named main. Rename your local trunk with this command (it renames only the local branch, not any shared copy):',
  'git branch -m <your trunk> main',
  'Then switch to main and run:',
];
const cmd = (script) => `node ${script} install --from <your Wideawake clone> -F <that file>`;

test('the closing block, exactly', () => {
  assert.equal(
    closingBlock({ trailer: 'Principal-words', versionRoot: '/v/0.2.0', mainBorn: true }),
    BLOCK(ON_MAIN, cmd('/v/0.2.0/core/scripts/land.mjs')),
  );
});

test('a repository with no main stays on the install branch', () => {
  assert.equal(
    closingBlock({ trailer: 'Principal-words', versionRoot: '/v/0.2.0', mainBorn: false }),
    BLOCK(ON_BRANCH, cmd('/v/0.2.0/core/scripts/land.mjs')),
  );
});

test('a repository whose trunk is not main is told to rename it', () => {
  assert.equal(
    closingBlock({ trailer: 'Principal-words', versionRoot: '/v/0.2.0', mainBorn: false, born: true }),
    BLOCK(ON_TRUNK, cmd('/v/0.2.0/core/scripts/land.mjs')),
  );
  assert.equal(
    closingBlock({ trailer: 'Principal-words', versionRoot: '/v/0.2.0', mainBorn: false, born: false }),
    BLOCK(ON_BRANCH, cmd('/v/0.2.0/core/scripts/land.mjs')),
  );
});

test('the trailer line starts with the project\'s own key', () => {
  const text = closingBlock({ trailer: 'Owner-says', versionRoot: '/v/0.2.0', mainBorn: true });
  assert.equal(text, BLOCK(ON_MAIN, cmd('/v/0.2.0/core/scripts/land.mjs'), 'Owner-says'));
  assert.ok(text.split('\n').includes('Owner-says: "<their words>" (<YYYY-MM-DD>)'));
});

test('a path with a space is quoted whole', () => {
  assert.equal(
    closingBlock({ trailer: 'Principal-words', versionRoot: '/v/a b/0.2.0', mainBorn: true }),
    BLOCK(ON_MAIN, cmd("'/v/a b/0.2.0/core/scripts/land.mjs'")),
  );
});

test('a path with a single quote is quoted whole, the quote closed, escaped and reopened', () => {
  assert.equal(
    closingBlock({ trailer: 'Principal-words', versionRoot: "/v/it's/0.2.0", mainBorn: true }),
    BLOCK(ON_MAIN, cmd("'/v/it'\\''s/0.2.0/core/scripts/land.mjs'")),
  );
});

test('a path of only safe characters stays bare', () => {
  const root = '/v/A.b_c-d+e@f/0.2.0';
  assert.equal(
    closingBlock({ trailer: 'Principal-words', versionRoot: root, mainBorn: true }),
    BLOCK(ON_MAIN, cmd(`${root}/core/scripts/land.mjs`)),
  );
});

// ---- landing what the block describes ----

async function runInit(argv, opts) {
  const out = [];
  const write = process.stdout.write;
  const errWrite = process.stderr.write;
  const err = [];
  process.stdout.write = (s) => (out.push(String(s)), true);
  process.stderr.write = (s) => (err.push(String(s)), true);
  let code;
  try {
    code = await run(argv, opts);
  } finally {
    process.stdout.write = write;
    process.stderr.write = errWrite;
  }
  return { code, out: out.join(''), err: err.join('') };
}

// init, then the printed steps as printed: the message file of step 2, step 3's checkout, the
// printed command with its two placeholders filled.
async function landsAsPrinted({ mainBorn, trunk = null }) {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const upstream = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo(mainBorn || trunk ? { files: { 'src/a.txt': 'a\n' } } : {});
  if (trunk) kitGit(repo, 'branch', '-m', 'main', trunk);
  const r = await runInit(initAnswers(), { home, versionRoot: copy.dir, today: '2026-12-01', cwd: repo });
  assert.equal(r.err, '');
  assert.equal(r.code, 0);

  const block = closingBlock({ trailer: 'Principal-words', versionRoot: copy.dir, mainBorn, born: mainBorn || Boolean(trunk) });
  assert.ok(r.out.endsWith(block), 'stdout ends with the closing block for this run');

  const lines = block.split('\n');
  const three = lines.find((x) => x.startsWith('3. '));
  assert.ok(three.startsWith(trunk ? '3. This version needs your trunk named main.' : mainBorn ? '3. Switch to main' : '3. Stay on piece/wideawake-install'));
  const yaml = kitGit(repo, 'show', 'piece/wideawake-install:wideawake.yaml');
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake\n\n${yaml}\nPrincipal-words: "start the tea stand" (2026-12-01)\n`);
  const sandboxEnv = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
  if (trunk) {
    const rename = lines.find((x) => x.startsWith('git branch -m')).replace('<your trunk>', trunk);
    const rn = spawnSync('sh', ['-c', rename], { cwd: repo, env: sandboxEnv, encoding: 'utf8', timeout: 120_000 });
    assert.equal(rn.status, 0, `${rename}\nstdout: ${rn.stdout}\nstderr: ${rn.stderr}`);
    kitGit(repo, 'checkout', '-q', 'main');
  } else if (mainBorn) kitGit(repo, 'checkout', '-q', 'main');

  const command = lines.find((x) => x.startsWith('node ')).replace('<your Wideawake clone>', upstream).replace('<that file>', file);
  const l = spawnSync('sh', ['-c', command], {
    cwd: repo,
    env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, TMPDIR: tmp, ...DEV_TOOLS },
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { l, repo, command, copy, home, tmp, lines, out: r.out };
}

test('the printed steps land on a repository with main', async () => {
  const { l, repo, command } = await landsAsPrinted({ mainBorn: true });
  assert.equal(l.status, 0, `${command}\nstdout: ${l.stdout}\nstderr: ${l.stderr}`);
  assert.equal(l.stderr, '');
  assert.ok(kitGit(repo, 'ls-tree', '-r', '--name-only', 'refs/heads/main').split('\n').includes('wideawake.yaml'));
});

test('the printed steps land on an unborn HEAD with no main', async () => {
  const { l, repo, command } = await landsAsPrinted({ mainBorn: false });
  assert.equal(l.status, 0, `${command}\nstdout: ${l.stdout}\nstderr: ${l.stderr}`);
  assert.equal(l.stderr, '');
  assert.ok(kitGit(repo, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').includes('wideawake.yaml'));
});

test('the printed steps land on a repository whose trunk is master', async () => {
  const { l, repo, command } = await landsAsPrinted({ mainBorn: false, trunk: 'master' });
  assert.equal(l.status, 0, `${command}\nstdout: ${l.stdout}\nstderr: ${l.stderr}`);
  assert.equal(l.stderr, '');
  assert.ok(kitGit(repo, 'ls-tree', '-r', '--name-only', 'refs/heads/main').split('\n').includes('wideawake.yaml'));
});

test('after the landing, the settings step as printed commits one file and the next landing takes it', async () => {
  const { l, repo, command, copy, home, tmp, lines, out } = await landsAsPrinted({ mainBorn: true });
  assert.equal(l.status, 0, `${command}\nstdout: ${l.stdout}\nstderr: ${l.stderr}`);
  assert.equal(l.stderr, '');

  const settingsCommand = lines.find((x) => x.startsWith('git add .claude'));
  assert.equal(settingsCommand, 'git add .claude/settings.json && git commit -m "Deny push and deploy to sessions"');
  const outLines = out.split('\n');
  const from = outLines.findIndex((x) => x.includes('add these entries'));
  const to = outLines.findIndex((x) => x.startsWith('Check,'));
  assert.ok(from >= 0 && to > from, 'init prints the denial entries and the check');
  const deny = outLines
    .slice(from + 1, to)
    .filter((x) => x.startsWith('  "'))
    .map((x) => JSON.parse(x.trim().replace(/,$/, '')));
  assert.ok(deny.length > 0);
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude/settings.json'), `${JSON.stringify({ permissions: { deny } })}\n`);
  const settingsEnv = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, TMPDIR: tmp, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...DEV_TOOLS };
  const sc = spawnSync('sh', ['-c', settingsCommand], { cwd: repo, env: settingsEnv, encoding: 'utf8', timeout: 120_000 });
  assert.equal(sc.status, 0, `${settingsCommand}\nstdout: ${sc.stdout}\nstderr: ${sc.stderr}`);
  assert.equal(kitGit(repo, 'show', '--name-only', '--format=', 'HEAD'), '.claude/settings.json\n');
  const checkLine = outLines.find((x) => x.startsWith('  grep -sqF')).trim();
  const ck = spawnSync('sh', ['-c', checkLine], { cwd: repo, env: settingsEnv, encoding: 'utf8', timeout: 120_000 });
  assert.equal(ck.stdout, 'The push and deploy denials are in place.\n');

  // the stream scope, as docs/guide/first-piece.md section 1 has it: the scope brief with its answered
  // turn, the stream's page active with the scope agreed, landed with the trailer naming the turn
  const said = 'Marlo, "The price list and nothing else.", 2026-12-17';
  const brief = path.join(repo, 'docs/product/briefs/scope-tea-stand.md');
  fs.mkdirSync(path.dirname(brief), { recursive: true });
  fs.writeFileSync(
    brief,
    `---\nbrief: scope-tea-stand\nkind: scope\nstream: tea-stand\nfeature:\npiece:\nstate: open\nupdated: 2026-12-17\n---\n# Scope of tea-stand\n\n## Where this sits\nThe first stream of the tea stand's site.\n\n## What it is for\nAgreeing what the tea-stand stream covers.\n\n## Turns\n\n### T1: What does the tea-stand stream cover?\n- Needs: Marlo\n- Options: the price list only; prices and orders\n- Proposed: the price list only\n- Basis: guess\n- If otherwise: widen the stream later\n- Meanwhile: nothing starts\n- Asked: 2026-12-17\n- Answer: ${said}\n`,
  );
  const prdFile = path.join(repo, 'docs/product/streams/tea-stand.md');
  fs.writeFileSync(prdFile, fs.readFileSync(prdFile, 'utf8').replace('state: proposed', 'state: active').replace('scope_agreed:', `scope_agreed: ${said}`));
  const message = path.join(tmp, 'scope-message.txt');
  fs.writeFileSync(message, 'Agree the scope of tea-stand\n\nPrincipal-words: scope-tea-stand#T1: "The price list and nothing else." (2026-12-17)\n');
  const next = spawnSync('node', [path.join(copy.dir, 'core/scripts/land.mjs'), 'pages', '-F', message], {
    cwd: repo,
    env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, TMPDIR: tmp, ...DEV_TOOLS },
    encoding: 'utf8',
    timeout: 120_000,
  });
  assert.equal(next.status, 0, `stdout: ${next.stdout}\nstderr: ${next.stderr}`);
  assert.equal(next.stderr, '');
  assert.ok(next.stdout.startsWith('landed pages'), next.stdout);
  const tree = kitGit(repo, 'ls-tree', '-r', '--name-only', 'refs/heads/main').split('\n');
  assert.ok(tree.includes('.claude/settings.json'));
  assert.ok(tree.includes('docs/product/briefs/scope-tea-stand.md'));
});
