// The helpers and fixtures the landing's tests share: throwaway repositories on main, the records
// they hold, and the one-line refusal checks. The command runs through the test entry land-at.mjs,
// which gives it a fixed day (no environment variable does that).
import { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnvCarryingNothing, fsTree } from '../lib/tree.mjs';
import { statusJsonText, buildStatus, renderStatusMd } from '../lib/report.mjs';
import { checkRecords } from '../lib/checks.mjs';
import { CARRIED_YAML } from './words-fixture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const LAND_CLI = path.join(here, 'land-at.mjs');
export const CORE_CLI = path.join(here, '..', 'land.mjs');
// The object format the kits' repositories get: sha1 unless WIDEAWAKE_KIT_FORMAT says sha256.
export const KIT_FORMAT = process.env.WIDEAWAKE_KIT_FORMAT ?? 'sha1';
if (KIT_FORMAT !== 'sha1' && KIT_FORMAT !== 'sha256') throw new Error('WIDEAWAKE_KIT_FORMAT must be sha1 or sha256');

const tmpDirs = [];
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});
export function mkTmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}
export function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnvCarryingNothing(), stdio: ['ignore', 'pipe', 'pipe'] });
}
export function write(dir, files) {
  for (const [p, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    if (c === null) fs.rmSync(path.join(dir, p), { force: true });
    else fs.writeFileSync(path.join(dir, p), c);
  }
}
export function commit(dir, files, msg) {
  write(dir, files);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', msg);
}
// The landing through the test entry: it runs on 2026-12-01 and reads no environment variable.
export function land(dir, args, env = {}) {
  return spawnSync('node', [LAND_CLI, '2026-12-01', ...args], { cwd: dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), ...env } });
}

export const head = (d) => sh(d, 'rev-parse', 'HEAD').trim();
export const porcelain = (d) => sh(d, 'status', '--porcelain', '-uall');
export const lockDir = (d) => path.join(d, '.git', 'land.lock');
export const show = (d, ref, p) => sh(d, 'show', `${ref}:${p}`);
export const message = (d, ref = 'HEAD') => sh(d, 'log', '-1', '--format=%B', ref);

// One refusal line, and nothing left behind.
export function refuses(dir, args, env, pattern) {
  const h = head(dir);
  const p = porcelain(dir);
  const staged = sh(dir, 'diff', '--cached');
  const r = land(dir, args, env);
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  const lines = (r.stdout + r.stderr).trim().split('\n');
  assert.equal(lines.length, 1, `one line expected: ${lines.join(' | ')}`);
  assert.match(lines[0], /^land: (refused|error): /);
  if (pattern) assert.match(lines[0], pattern);
  assert.equal(head(dir), h, 'HEAD moved');
  assert.equal(porcelain(dir), p, 'working tree changed');
  assert.equal(sh(dir, 'diff', '--cached'), staged, 'index changed');
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  assert.equal(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), false, 'merge left behind');
  assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
  return r;
}
export function succeeds(dir, args, env) {
  const r = land(dir, args, env);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
  return r;
}

// A refusal after which an undo left new untracked paths (a check or a hook made them) and named
// each on its own line. Same checks as `refuses`, then the leftovers are removed.
export function refusesLeaving(dir, args, env, pattern, left) {
  const h = head(dir);
  const staged = sh(dir, 'diff', '--cached');
  const before = porcelain(dir);
  const r = land(dir, args, env);
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  const lines = (r.stdout + r.stderr).trim().split('\n');
  const named = lines.filter((l) => l.startsWith('land: left untracked: ')).map((l) => l.slice('land: left untracked: '.length)).sort();
  assert.deepEqual(named, [...left].sort(), lines.join(' | '));
  const rest = lines.filter((l) => !l.startsWith('land: left untracked: '));
  assert.equal(rest.length, 1, `one refusal line expected: ${rest.join(' | ')}`);
  assert.match(rest[0], /^land: (refused|error): /);
  if (pattern) assert.match(rest[0], pattern);
  for (const p of left) assert.ok(fs.existsSync(path.join(dir, p)), `${p} is left alone`);
  for (const p of left) fs.rmSync(path.join(dir, p), { recursive: true, force: true });
  assert.equal(head(dir), h, 'HEAD moved');
  assert.equal(porcelain(dir), before, 'working tree changed');
  assert.equal(sh(dir, 'diff', '--cached'), staged, 'index changed');
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  assert.equal(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), false, 'merge left behind');
  assert.equal(fs.existsSync(lockDir(dir)), false, 'lock left behind');
  return r;
}

// A refusal that names a path, with the checkout still on main and nothing left behind.
export function refusesNaming(dir, args, env, name) {
  const r = land(dir, args, env);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.stderr.includes(name), `${name} named: ${r.stderr}`);
  assert.equal(sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  assert.equal(fs.existsSync(lockDir(dir)), false);
  assert.equal(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), false);
  return r;
}

export function hook(dir, name, body) {
  const f = path.join(dir, '.git', 'hooks', name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}
export const exclude = (dir, lines) => {
  fs.mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
  fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), `${lines.join('\n')}\n`);
};

// ---- the project file ----

// The carried project file: protected paths, a check, and any extra lines at the end.
export function landYaml({ protectedList = ['scripts/', 'CLAUDE.md'], check = 'scripts/check', extra = '' } = {}) {
  const text = CARRIED_YAML().replace('protected: [scripts/, CLAUDE.md]\n', `${check === null ? '' : `check: ${check}\n`}protected: [${protectedList.join(', ')}]\n`);
  return extra === '' ? text : `${text}${extra.endsWith('\n') ? extra : `${extra}\n`}`;
}

// ---- fixture records ----

export const HEADER = '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |';
export const SEP = '|---|---|---|---|---|---|---|---|';
export const row = (piece, { status = 'next', decides = 'lead', after = '', agreed = '', doc = '' } = {}) => `| ${piece} | ${status} | ${decides} | ${after} | ${agreed} | ${doc} | | |`;
export const DOC = 'docs/superpowers/specs/2026-11-26-order-form-design.md';
export const PRD = 'docs/product/streams/tea-stand.md';
export const BRIEF = 'docs/product/briefs/order-form.md';

export const stream = ({ rows = [row('order-form')], state = 'Building. Updated 2026-11-25.', scope = 'Marlo, "start the tea stand", 2026-11-20', name = 'tea-stand', drop = '' } = {}) => `---
stream: ${name}
summary: A small stand
state: active
scope_agreed: ${scope}
---
# Tea stand

## State
${state}

## What it is
A stand.

## Not in this stream
Coffee.

## Needs from other streams
Nothing.

## In force

## Features

### Orders
Why: Orders at the till.
State: Started, 2026-11-24
Live:

${HEADER}
${SEP}
${rows.join('\n')}
`.replace(drop, '');

export const turn = (n, { needs = 'lead', answer = 'lead, 2026-11-22', protectedPaths } = {}) => `### T${n}: Question ${n}?
- Needs: ${needs}
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: 2026-11-21
${protectedPaths === undefined ? '' : `- Protected: ${protectedPaths.join('; ')}\n`}- Answer: ${answer}
`;
export const brief = ({ turns = [turn(1)], state = 'open', name = 'order-form' } = {}) => `---
brief: ${name}
kind: piece
stream: tea-stand
feature: orders
piece: ${name}
state: ${state}
updated: 2026-11-21
---
# ${name}

## Where this sits
Here.

## What it is for
Something.

## Turns

${turns.join('\n')}`;

export const topPage = (extra = '') => `# Top page

## What it is
A product.

## Holds for every stream
- Money is whole pence. (specs/2026-11-26-money.md)${extra}

## Streams
| Stream | Summary | PRD |
|---|---|---|
| tea-stand | Tea | docs/product/streams/tea-stand.md |

## What is Marlo's
Going live.
`;

export const PRINCIPAL_ANSWER = 'Marlo, "ship it", 2026-11-22';
export const principalTurn = (n = 1) => turn(n, { needs: 'Marlo', answer: PRINCIPAL_ANSWER });

// A throwaway repository on main: the records, the project file, a check that passes (or the
// command given), a code file and a fresh status report. Its own hooks folder and made-up user,
// whatever the machine's git config says.
export function makeRepo({ rows, turns, scope, extra = {}, topPageExtra, check, yaml, format = KIT_FORMAT } = {}) {
  const dir = mkTmp('lander-');
  sh(dir, 'init', '-q', '-b', 'main', `--object-format=${format}`);
  sh(dir, 'config', 'gc.auto', '0');
  sh(dir, 'config', 'maintenance.auto', 'false');
  sh(dir, 'config', 'user.email', 'lead@example.test');
  sh(dir, 'config', 'user.name', 'Test Lead');
  sh(dir, 'config', 'core.hooksPath', path.join(dir, '.git', 'hooks'));
  if (process.env.WIDEAWAKE_KIT_FORM_LOG) sh(dir, 'config', 'wideawake-kit.formlog', process.env.WIDEAWAKE_KIT_FORM_LOG);
  write(dir, {
    'docs/product/platform.md': topPage(topPageExtra),
    'wideawake.yaml': landYaml(yaml),
    [PRD]: stream({ rows, scope }),
    [BRIEF]: brief({ turns }),
    'scripts/check': `#!/bin/sh\n${check ?? 'exit 0'}\n`,
    'src/a.txt': 'a\n',
    ...extra,
  });
  fs.chmodSync(path.join(dir, 'scripts/check'), 0o755);
  writeStatus(dir);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'init');
  return dir;
}
export function writeStatus(dir) {
  const t = fsTree(dir);
  write(dir, { 'docs/product/status.json': statusJsonText(t), 'docs/product/status.md': renderStatusMd(buildStatus(t)) });
}
// A branch with commits (each { files, msg } or { empty, msgs }), then back on main.
export function branch(dir, name, commits) {
  sh(dir, 'checkout', '-q', '-b', name);
  for (const c of commits) {
    if (c.empty) sh(dir, 'commit', '-q', '--allow-empty', ...c.msgs.flatMap((m) => ['-m', m]));
    else commit(dir, c.files, c.msg);
  }
  sh(dir, 'checkout', '-q', 'main');
}
export const RULINGS = { empty: true, msgs: ['Rulings: order-form', 'Use whole pence.'] };

// design: main has the next row; piece/order-form adds the design doc, the row's doc cell and code.
export function designRepo(o = {}) {
  const dir = makeRepo(o.repo);
  branch(dir, 'piece/order-form', [
    { files: { [PRD]: stream({ rows: [row('order-form', { doc: DOC, decides: o.decides ?? 'lead' })], scope: o.repo?.scope, ...(o.branchStream ?? {}) }), [DOC]: '# Design\n', 'src/b.txt': 'b\n', ...(o.files ?? {}) }, msg: 'design' },
  ]);
  return dir;
}
// piece: main has the agreed row, its design doc and the open brief; piece/order-form ends in Rulings.
export const AGREED = 'lead, 2026-11-26, abcdef1';
export function pieceRepo(o = {}) {
  const dir = makeRepo({
    rows: [row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC })],
    extra: { [DOC]: '# Design\n', ...(o.extra ?? {}) },
    turns: o.turns,
    ...(o.repo ?? {}),
  });
  branch(dir, 'piece/order-form', [{ files: { 'src/b.txt': 'b\n', ...(o.files ?? {}) }, msg: o.msg ?? 'work' }, ...(o.tail ?? [RULINGS])]);
  return dir;
}
export const prdBranchRepo = (files, repo) => {
  const dir = makeRepo(repo);
  branch(dir, 'stream/tea-stand', [{ files: { [PRD]: stream({ state: 'Building more. Updated 2026-11-27.' }), ...(files ?? {}) }, msg: 'prd' }]);
  return dir;
};

// The committed status files equal a fresh run on the checkout, and the records are sound.
export const statusOk = (dir) => {
  const t = fsTree(dir);
  assert.equal(fs.readFileSync(path.join(dir, 'docs/product/status.json'), 'utf8'), statusJsonText(t));
  assert.equal(fs.readFileSync(path.join(dir, 'docs/product/status.md'), 'utf8'), renderStatusMd(buildStatus(t)));
  assert.equal(show(dir, 'HEAD', 'docs/product/status.json'), statusJsonText(t));
  assert.equal(show(dir, 'HEAD', 'docs/product/status.md'), renderStatusMd(buildStatus(t)));
  assert.deepEqual(checkRecords(t), []);
};
