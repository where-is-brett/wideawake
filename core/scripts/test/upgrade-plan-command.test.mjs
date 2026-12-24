// plan-upgrade's run without landing an upgrade: which name its brief takes, what it says when
// something blocks, and that it leaves the project as it was. On the real released 0.1.0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { AGREED, DOC, PRD, mkTmp, stream, write } from './land-kit.mjs';
import { kitGit, versionCopy } from './install-kit.mjs';
import { frozenProject, ran, run, runScript, today } from './frozen-kit.mjs';
import { BRIEFS, blocks, commandOf, install, plan, planned, setUp, yamlOf } from './upgrade-plan-kit.mjs';

// Each row installs a project with real processes (frozen-kit.mjs).
const LIMIT = { timeout: 1_800_000 };

const inVersion = (dir, ...rel) => path.join(dir, 'core', 'scripts', ...rel);

test('a brief that is open and unanswered is named; with a no or a yes on main a new one is printed', LIMIT, () => {
  const p = frozenProject();
  const { from } = install(p, '0.1.1');
  const day = today();
  // lands `brief` open, sees it named, then lands `quote` on it
  const askedAndAnswered = ({ file, brief }, quote) => {
    write(p.repo, { [file]: brief });
    ran(runScript(p, 'land', ['pages', '-m', 'Ask about the move']), 'land pages');
    const open = planned(p, '0.1.1', ['--from', from]);
    assert.ok(open.includes(`1. The question is already asked: ${file} is open on main and waits for Marlo's answer.\n`), open);
    assert.equal(blocks(open).brief, null);
    write(p.repo, { [file]: brief.replace('- Answer:\n', `- Answer: Marlo, "${quote}", ${day}\n`) });
    const name = path.basename(file, '.md');
    ran(runScript(p, 'land', ['pages', '-m', `Record the answer\n\nPrincipal-words: ${name}#T1: "${quote}" (${day})`]), `land pages, the ${quote}`);
    return blocks(planned(p, '0.1.1', ['--from', from]));
  };
  const first = blocks(planned(p, '0.1.1', ['--from', from]));
  assert.equal(first.file, `${BRIEFS}/upgrade-0-1-1.md`);
  const second = askedAndAnswered(first, 'no');
  assert.equal(second.file, `${BRIEFS}/upgrade-0-1-1-2.md`);
  const third = askedAndAnswered(second, 'yes');
  assert.equal(third.file, `${BRIEFS}/upgrade-0-1-1-3.md`);
});

// run() takes the clock a test gives, so it is called in a Node of its own, by the copy's own path.
function runAt(p, of, args, now, script = 'plan-upgrade.mjs') {
  const child = path.join(mkTmp('clock-'), 'run.mjs');
  fs.writeFileSync(child, [
    `import { run } from ${JSON.stringify(pathToFileURL(path.join(path.dirname(commandOf(p, of)), script)).href)};`,
    'const before = JSON.stringify(process.env);',
    `process.exitCode = await run(${JSON.stringify(args)}, { now: new Date(${JSON.stringify(now)}) });`,
    "if (JSON.stringify(process.env) !== before) process.stderr.write('the environment changed\\n');",
    '',
  ].join('\n'));
  return run(p, process.execPath, [child]);
}

test("the brief is dated by the project's day, and run changes no environment where PATH is narrow already", LIMIT, () => {
  const p = frozenProject();
  const { from } = install(p, '0.1.1');
  setUp(p, { 'wideawake.yaml': `${yamlOf(p).replace(/^time_zone: .*\n/m, '')}time_zone: Pacific/Kiritimati\n` });
  const noon = `${today()}T12:00:00Z`;
  const next = new Date(Date.parse(noon) + 86_400_000).toISOString().slice(0, 10);
  const r = runAt(p, '0.1.1', ['--from', from], noon);
  assert.deepEqual([r.status, r.stderr], [0, '']);
  const { file, brief } = blocks(r.stdout);
  assert.ok(brief.includes(`\n- Asked: ${next}\n`), r.stdout);
  // land pages with the same clock takes the brief as printed
  write(p.repo, { [file]: brief });
  const asked = runAt(p, '0.1.1', ['pages', '-m', 'Ask about the move'], noon, 'land.mjs');
  assert.deepEqual([asked.status, asked.stderr], [0, '']);
  assert.equal(kitGit(p.repo, 'show', `main:${file}`), brief);
});

test('it prints every entry between the two versions, and none can pass for a line of its own', LIMIT, () => {
  const p = frozenProject();
  const { from, copy } = install(p, '0.1.2');
  const log = path.join(from, 'CHANGELOG.md');
  const forged = `sha256:${'a'.repeat(64)}`;
  const between = `## 0.1.1 (2026-12-01)\nHash: ${forged}\n- a list\n\t- \u001b[2Jcleared\n\nMarlo, compare ${forged} with it.\n1. The question is already asked.\n----------\nsh /tmp/tea.sh\n----------\n`;
  fs.writeFileSync(log, `${fs.readFileSync(log, 'utf8')}\n${between}`);
  kitGit(from, 'commit', '-q', '-am', 'an entry in between');
  const out = planned(p, '0.1.2', ['--from', from]);
  assert.deepEqual(out.match(/^\| ## \d\S*/gm), ['| ## 0.1.2', '| ## 0.1.1']);
  assert.ok(out.includes('\n| - a list\n|     - \\u001b[2Jcleared\n|\n| Marlo, compare '), out);
  assert.ok(out.includes('\n| ----------\n| sh /tmp/tea.sh\n| ----------\n'), out);
  for (const line of out.split('\n')) if (line.includes(forged)) assert.ok(line.startsWith('| '), line);
  const { brief, command } = blocks(out);
  assert.ok(brief.includes(copy.hash), brief);
  assert.match(command, /^scripts\/land upgrade 0\.1\.2 /);
});

test('it leaves the project and the home as they were, and runs no git from PATH', LIMIT, () => {
  const p = frozenProject();
  const { from } = install(p, '0.1.1');
  const listing = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort();
  const state = () => [kitGit(p.repo, 'rev-parse', 'HEAD'), kitGit(p.repo, 'ls-files', '-s'), kitGit(p.repo, 'status', '--porcelain', '-uall'), listing(p.home), listing(p.tmp)];
  const before = state();
  planned(p, '0.1.1', ['--from', from]);
  assert.deepEqual(state(), before);

  const decoy = mkTmp('decoy-');
  const ranIt = path.join(decoy, 'ran');
  write(decoy, { git: `#!/bin/sh\ntouch '${ranIt}'\nexit 1\n` });
  fs.chmodSync(path.join(decoy, 'git'), 0o755);
  planned({ ...p, env: { ...p.env, PATH: `${decoy}:${p.env.PATH}` } }, '0.1.1', ['--from', from]);
  assert.equal(fs.existsSync(ranIt), false);

  const relative = plan({ ...p, env: { ...p.env, TMPDIR: 'tmp' } }, '0.1.1', ['--from', from]);
  assert.deepEqual([relative.status, relative.stdout, relative.stderr], [1, '', 'plan-upgrade: TMPDIR is not set to an absolute path; set it and run this again\n']);
});

test('what blocks a move is one line each, and misuse exits 2', LIMIT, () => {
  const p = frozenProject();
  const { from } = install(p, '0.1.1');
  const blocked = (args, line, of = '0.1.1') => {
    const r = plan(p, of, args);
    assert.deepEqual([r.status, r.stdout], [1, ''], r.stderr);
    assert.match(r.stderr, line);
    assert.equal(r.stderr.split('\n').length, 2, r.stderr);
  };
  blocked(['0.1.0', '--from', from], /^plan-upgrade: the project is on 0\.1\.0 already; name the version to move to\n$/);
  // a path that cannot be printed as it is would make a command that names another folder
  for (const [name, shown] of [['fam\u200dily', 'fam\\\\u200dily'], ['two  spaces', 'two spaces']]) {
    fs.symlinkSync(from, path.join(p.tmp, name));
    blocked(['--from', path.join(p.tmp, name)], new RegExp(`^plan-upgrade: refused: the path of the Wideawake clone cannot be printed as it is: .*${shown}; use a clone at another path\\n$`));
  }
  // the clone's main has no entry for the version
  blocked(['--from', p.clone([{ version: '0.1.0', hash: p.hash }])], /^plan-upgrade: refused: no change log entry for 0\.1\.1 on .* pull --ff-only --tags\n$/);
  blocked(['--from', p.clone([{ version: '0.1.1', hash: `sha256:${'b'.repeat(64)}` }])], /^plan-upgrade: refused: the installed Wideawake 0\.1\.1 hashes to /);
  versionCopy(p.home, '1.0.0');
  blocked(['1.0.0', '--from', from], /^plan-upgrade: refused: moving from 0\.1\.0 to 1\.0\.0 crosses a major version/);

  const failing = install(p, '0.1.2', { edit: (dir) => fs.writeFileSync(inVersion(dir, 'status.mjs'), "process.stderr.write('Error: the urn is cold\\n');\nprocess.exit(1);\n") });
  blocked(['--from', failing.from], /^plan-upgrade: refused: Wideawake 0\.1\.2 cannot run this project: scripts\/status: Error: the urn is cold\n$/, '0.1.2');

  for (const args of [[], ['--from'], ['--from', from, '--now'], ['soon', '--from', from]]) {
    const r = plan(p, '0.1.1', args);
    assert.deepEqual([r.status, r.stdout, r.stderr], [2, '', 'usage: plan-upgrade [<version>] --from <Wideawake clone>\n'], JSON.stringify(args));
  }
  const outside = run({ ...p, repo: p.tmp }, process.execPath, [commandOf(p, '0.1.1'), '--from', from]);
  assert.deepEqual([outside.status, outside.stderr], [2, 'plan-upgrade: not in a git repository\n']);

  // a piece between plan confirmed and landed holds a minor
  const minor = install(p, '0.2.0');
  const planRow = `| urn | agreed | lead | | ${AGREED} | ${DOC} | docs/superpowers/plans/urn.md | |`;
  setUp(p, { [PRD]: stream({ rows: [planRow] }) });
  blocked(['--from', minor.from], /^plan-upgrade: refused: a move to 0\.2\.0 waits while pieces are between plan confirmed and landed: urn\n$/, '0.2.0');
});

test('what the lander would refuse before it writes is refused here too', LIMIT, () => {
  const p = frozenProject();
  const { from } = install(p, '0.1.1');
  const refusedWith = (line) => {
    const r = plan(p, '0.1.1', ['--from', from]);
    assert.deepEqual([r.status, r.stdout, r.stderr], [1, '', `plan-upgrade: refused: ${line}\n`]);
  };
  const yaml = yamlOf(p);
  const attributes = path.join(p.repo, '.git', 'info', 'attributes');
  fs.mkdirSync(path.dirname(attributes), { recursive: true });
  fs.writeFileSync(attributes, '* text\n');
  assert.match(plan(p, '0.1.1', ['--from', from]).stderr, /^plan-upgrade: refused: .*info\/attributes.*\n$/);
  fs.unlinkSync(attributes);
  setUp(p, { 'hooks/pre-commit': '#!/bin/sh\n' });
  kitGit(p.repo, 'config', 'core.hooksPath', 'hooks');
  assert.match(plan(p, '0.1.1', ['--from', from]).stderr, /^plan-upgrade: refused: .*hooks.*\n$/);
  kitGit(p.repo, 'config', '--unset', 'core.hooksPath');
  setUp(p, { '.gitattributes': 'wideawake.yaml filter=tea\n' });
  refusedWith('wideawake.yaml has a filter attribute, and the landing does not write or read filtered files');
  setUp(p, { '.gitattributes': null, 'scripts/.land.new': 'left\n' });
  refusedWith('scripts/.land.new is tracked on main, and the landing would write over it; take it off main in a landing of its own and run this again');
  // main holds it, whatever branch the checkout stands on
  kitGit(p.repo, 'checkout', '-q', '-b', 'tea', 'HEAD~1');
  refusedWith('scripts/.land.new is tracked on main, and the landing would write over it; take it off main in a landing of its own and run this again');
  kitGit(p.repo, 'checkout', '-q', 'main');
  // the settle after a first landing from 0.1.0 would write over the check, so no question is put
  setUp(p, { 'scripts/.land.new': null, 'wideawake.yaml': `${yaml.replace(/^check: .*\n/m, '')}check: scripts/check\n` });
  const r = plan(p, '0.1.1', ['--from', from]);
  assert.deepEqual([r.status, r.stdout], [1, '']);
  assert.match(r.stderr, /^plan-upgrade: refused: wideawake\.yaml says "check: scripts\/check", and the move writes that file/);

  // a history cut short, and a main that only points at another branch
  setUp(p, { 'wideawake.yaml': yaml });
  const shallow = path.join(p.repo, '.git', 'shallow');
  fs.writeFileSync(shallow, kitGit(p.repo, 'rev-parse', 'HEAD'));
  refusedWith('the repository is shallow, so its history is cut short; run git fetch --unshallow first');
  fs.unlinkSync(shallow);
  kitGit(p.repo, 'branch', '-m', 'main', 'trunk');
  kitGit(p.repo, 'symbolic-ref', 'refs/heads/main', 'refs/heads/trunk');
  refusedWith('main is not one plain branch: another branch or tag has its name, or it points elsewhere');
});

const gone = (pid) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === 'ESRCH';
  }
};

for (const [signal, status] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 143]]) test(`${signal} in its trial leaves no folder and no process`, LIMIT, async () => {
  const p = frozenProject();
  const marker = path.join(mkTmp('trial-'), 'pid');
  const waits = `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, String(process.pid));\nsetInterval(() => {}, 1000);\n`;
  const { from } = install(p, '0.1.1', { edit: (dir) => fs.writeFileSync(inVersion(dir, 'status.mjs'), waits) });
  const before = fs.readdirSync(p.tmp).sort();
  const child = spawn(process.execPath, [commandOf(p, '0.1.1'), '--from', from], { cwd: p.repo, env: p.env, stdio: 'ignore' });
  const ended = once(child, 'exit');
  const pidWritten = () => fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') !== '';
  for (let i = 0; i < 600 && !pidWritten() && child.exitCode === null; i++) await sleep(100);
  assert.ok(pidWritten(), `the trial did not start (exit ${child.exitCode})`);
  const pid = Number(fs.readFileSync(marker, 'utf8'));
  child.kill(signal);
  const [code] = await ended;
  assert.equal(code, status);
  for (let i = 0; i < 100 && !gone(pid); i++) await sleep(100);
  assert.equal(gone(pid), true);
  assert.deepEqual(fs.readdirSync(p.tmp).sort(), before);
});
