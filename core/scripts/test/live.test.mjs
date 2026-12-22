import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { liveReport } from '../lib/live.mjs';
import { FIXTURE_YAML } from './fixture.mjs';

const tmpDirs = [];
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});
function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
}
function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
}
function put(dir, files) {
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), text);
  }
}
function commit(dir, files, msg = 'change') {
  put(dir, files);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', msg);
}

const HEADER = '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |';
const SEP = '|---|---|---|---|---|---|---|---|';

// The fixture's project file with only a default ahead setting.
const projectYaml = (ahead) => FIXTURE_YAML.replace(/ahead_of_principal:[\s\S]*?decides:/, `ahead_of_principal:\n  default: ${ahead}\ndecides:`);

function stream(rows) {
  return `---
stream: tea-stand
summary: A small stand
state: active
scope_agreed:
---
# Tea stand

## State
Building. 2026-11-25.

## What it is
A stand.

## Not in this stream
Coffee.

## Needs from other streams
Nothing.

## In force
- Every order has a number. (lead, 2026-11-21)

## Features

### Orders
Why: Owners take orders.
State: Started, 2026-11-24
Live:

${HEADER}
${SEP}
${rows.map(([p, s]) => `| ${p} | ${s} | lead | | | | | |`).join('\n')}
`;
}

function brief(piece, turns) {
  return `---
brief: ${piece}
kind: piece
stream: tea-stand
feature: orders
piece: ${piece}
state: open
updated: 2026-11-25
---
# ${piece}

## Where this sits
Orders.

## What it is for
Taking orders.

## Turns
${turns
  .map(
    ([n, needs, answer]) => `### T${n}: A question?
- Needs: ${needs}
- Options: a, b
- Proposed: a
- Basis: guess
- If otherwise: redo
- Meanwhile: wait
- Asked: 2026-11-25
- Answer: ${answer}
`,
  )
  .join('\n')}`;
}

// rows: [piece, status]; briefs: { piece: turns }; ahead: the default setting
// project: false leaves the project file out; root: the records root folder
function makeRepo({ rows = [], briefs = {}, ahead = 'off', project = true, root = 'docs/product' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-'));
  tmpDirs.push(dir);
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'core.hooksPath', path.join(dir, '.git', 'hooks'));
  sh(dir, 'config', 'user.name', 'Test Person');
  sh(dir, 'config', 'user.email', 'test@example.invalid');
  const files = {
    [`${root}/streams/tea-stand.md`]: stream(rows),
    'README.md': 'hello\n',
  };
  if (project) {
    files['wideawake.yaml'] =
      root === 'docs/product' ? projectYaml(ahead) : projectYaml(ahead).replace('records:\n', `records:\n  root: ${root}\n`);
  }
  for (const [p, turns] of Object.entries(briefs)) files[`${root}/briefs/${p}.md`] = brief(p, turns);
  commit(dir, files, 'main start');
  return dir;
}
function branch(dir, name, files) {
  sh(dir, 'checkout', '-q', '-b', name);
  if (files) commit(dir, files, `work on ${name}`);
  sh(dir, 'checkout', '-q', 'main');
}

const WAIT = [[1, 'Marlo', '']];

test('a branch with no work beyond main is not listed; nothing in flight', () => {
  const dir = makeRepo({ rows: [['order-form', 'next']] });
  branch(dir, 'piece/order-form');
  assert.equal(liveReport(dir), 'Nothing in flight.');
});

test('a merged branch is not listed', () => {
  const dir = makeRepo({ rows: [['order-form', 'next']] });
  branch(dir, 'piece/order-form', { 'a.txt': 'x\n' });
  sh(dir, 'merge', '-q', '--no-ff', '-m', 'merge', 'piece/order-form');
  assert.equal(liveReport(dir), 'Nothing in flight.');
});

test('brainstorming, parked, building, no row', () => {
  const dir = makeRepo({
    rows: [['think', 'next'], ['park', 'next'], ['make', 'agreed']],
    briefs: { park: WAIT, think: [[1, 'Marlo', 'lead, 2026-11-25']] },
  });
  branch(dir, 'piece/think', { 'docs/a.md': 'x\n' });
  branch(dir, 'piece/park', { 'docs/b.md': 'x\n' });
  branch(dir, 'piece/make', { 'docs/c.md': 'x\n' });
  branch(dir, 'piece/ghost', { 'docs/d.md': 'x\n' });
  assert.equal(
    liveReport(dir),
    [
      'piece/ghost: no row on main',
      'piece/make: building',
      'piece/park: parked, waits on Marlo at park#T1',
      'piece/think: brainstorming',
    ].join('\n'),
  );
});

test('the lowest waiting turn is named; a lead turn does not wait on Marlo', () => {
  const dir = makeRepo({
    rows: [['park', 'next']],
    briefs: { park: [[1, 'lead', ''], [2, 'Marlo', ''], [3, 'Marlo', '']] },
  });
  branch(dir, 'piece/park', { 'docs/b.md': 'x\n' });
  assert.equal(liveReport(dir), 'piece/park: parked, waits on Marlo at park#T2');
});

test('a landed or stopped row with work not on main says so', () => {
  const dir = makeRepo({ rows: [['old', 'landed'], ['cut', 'stopped']] });
  branch(dir, 'piece/old', { 'docs/a.md': 'x\n' });
  branch(dir, 'piece/cut', { 'docs/a.md': 'y\n' });
  assert.equal(liveReport(dir), 'piece/cut: stopped on main, work not on main\npiece/old: landed on main, work not on main');
});

test('stream and old feature branches; other branches are ignored', () => {
  const dir = makeRepo();
  branch(dir, 'stream/tea-stand', { 'docs/a.md': 'x\n' });
  branch(dir, 'feature/order-form', { 'src/a.js': 'x\n' });
  branch(dir, 'other/thing', { 'src/b.js': 'x\n' });
  assert.equal(liveReport(dir), 'old branch feature/order-form: work not on main\nstream/tea-stand: work not on main');
});

test('a plan flags under off and draft, not under plan', () => {
  const files = { 'docs/superpowers/plans/2026-11-25-park.md': 'plan\n' };
  const flag = (v) => `flag: piece/park holds a plan while park#T1 waits on Marlo and ahead_of_principal is ${v}`;
  for (const v of ['off', 'draft']) {
    const dir = makeRepo({ rows: [['park', 'next']], briefs: { park: WAIT }, ahead: v });
    branch(dir, 'piece/park', files);
    assert.equal(liveReport(dir), `piece/park: parked, waits on Marlo at park#T1\n${flag(v)}`);
  }
  const dir = makeRepo({ rows: [['park', 'next']], briefs: { park: WAIT }, ahead: 'plan' });
  branch(dir, 'piece/park', files);
  assert.equal(liveReport(dir), 'piece/park: parked, waits on Marlo at park#T1');
});

test('code flags under plan, not under build; a plan under plan is no code', () => {
  const flag = (v) => `flag: piece/park holds code while park#T1 waits on Marlo and ahead_of_principal is ${v}`;
  const dir = makeRepo({ rows: [['park', 'next']], briefs: { park: WAIT }, ahead: 'plan' });
  branch(dir, 'piece/park', { 'src/a.js': 'x\n', 'docs/superpowers/plans/p.md': 'plan\n' });
  assert.equal(liveReport(dir), `piece/park: parked, waits on Marlo at park#T1\n${flag('plan')}`);
  const dir2 = makeRepo({ rows: [['park', 'next']], briefs: { park: WAIT }, ahead: 'build' });
  branch(dir2, 'piece/park', { 'src/a.js': 'x\n' });
  assert.equal(liveReport(dir2), 'piece/park: parked, waits on Marlo at park#T1');
});

test('no flags when no turn waits on Marlo', () => {
  const dir = makeRepo({ rows: [['park', 'next']], briefs: { park: [[1, 'Marlo', 'lead, 2026-11-25']] }, ahead: 'off' });
  branch(dir, 'piece/park', { 'src/a.js': 'x\n', 'docs/superpowers/plans/p.md': 'plan\n' });
  assert.equal(liveReport(dir), 'piece/park: brainstorming');
});

test('records are read from main, not from the branch', () => {
  const dir = makeRepo({ rows: [['park', 'next']], briefs: { park: WAIT }, ahead: 'off' });
  sh(dir, 'checkout', '-q', '-b', 'piece/park');
  commit(dir, { 'wideawake.yaml': projectYaml('build'), 'src/a.js': 'x\n' });
  sh(dir, 'checkout', '-q', 'main');
  assert.match(liveReport(dir), /holds code while park#T1 waits on Marlo and ahead_of_principal is off/);
});

test('with no project file on main, the live report names it', () => {
  const dir = makeRepo({ rows: [['park', 'next']], project: false });
  branch(dir, 'piece/park', { 'src/a.js': 'x\n' });
  const out = liveReport(dir);
  assert.equal(out.split('\n')[0], 'wideawake.yaml: is missing');
  assert.ok(!out.includes('no row on main'), out);
});

test("a change under the project's own records root is not code", () => {
  const dir = makeRepo({ rows: [['park', 'next']], briefs: { park: WAIT }, ahead: 'off', root: 'records/product' });
  branch(dir, 'piece/park', { 'records/product/notes.md': 'x\n' });
  assert.equal(liveReport(dir), 'piece/park: parked, waits on Marlo at park#T1');
});

test('an unreadable branch list throws', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-notrepo-'));
  tmpDirs.push(dir);
  assert.throws(() => liveReport(dir), /branch/);
});
