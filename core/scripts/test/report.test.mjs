import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { overlay } from '../lib/tree.mjs';
import { checkRecords } from '../lib/checks.mjs';
import { buildStatus, statusJsonText, renderStatusMd } from '../lib/report.mjs';
import { FIXTURE_YAML } from './fixture.mjs';
import { rulesPaths, compareRules } from '../../extras/consult/index.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'status.mjs');

const tmpDirs = [];
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});
function mkTmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}
function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
}
function sh(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
}

const HEADER = '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |';
const SEP = '|---|---|---|---|---|---|---|---|';
const SPEC = 'docs/superpowers/specs/2026-11-20-tea-stand-design.md';

const PLATFORM = `# Platform

## What it is
A product for tea stands.

## Holds for every stream
- Money is whole pence. (specs/2026-11-20-tea-stand-design.md)
- Marlo signs off. (Marlo, "I sign", 2026-11-18)

## Streams
| Stream | Summary | PRD |
|---|---|---|
| tea-stand | Tea | \`docs/product/streams/tea-stand.md\` |
| shop-window | Windows | docs/product/streams/shop-window.md |

## What is Marlo's
Going live.
`;

const TEA = `---
stream: tea-stand
summary: A small stand
state: active
scope_agreed: Marlo, "Go ahead", 2026-11-20
---
# Tea stand

## State
Building orders. Updated 2026-11-25.

## What it is
A stand that sells tea.

## Not in this stream
Coffee.

## Needs from other streams
Nothing.

## In force
- Every order has a number. (specs/2026-11-20-tea-stand-design.md)
- Prices come from rules. (Marlo, "Prices are head office's", 2026-11-19)
- Receipts are kept. (lead, 2026-11-21)
- Old rule kept. (was features/orders/decided.md#d-1a)

## Features

### Orders
Why: Owners take orders at the till.
State: The form is landed, 2026-11-24
Live:

${HEADER}
${SEP}
| order-form | landed | lead | | lead, 2026-11-21, abc1234 | \`docs/design/order-form.md\` | docs/plans/order-form.md | |
| till-link | agreed | Marlo | order-form | lead for Marlo, 2026-11-22, def5678 | | | |

### Receipts
Why: Customers want a paper receipt.
State: Not started, 2026-11-24
Live:

${HEADER}
${SEP}
| receipt-print | next | lead | order-form, till-link | | | | |
`;

const WINDOW = `---
stream: shop-window
summary: Windows
state: proposed
scope_agreed:
---
# Shop window

## State
Not started 2026-11-25.

## What it is
Window displays.

## Not in this stream
Doors.

## Needs from other streams
Nothing.

## In force
- Glass is clean. (lead, 2026-11-21)

## Features

### Displays
Why: Passers-by look.
State: Idea, 2026-11-25
Live:

${HEADER}
${SEP}
| display-rack | next | lead | | | | | |
`;

const brief = ({ name, kind = 'piece', stream = 'tea-stand', feature = 'orders', piece = name, state = 'open', turns }) => `---
brief: ${name}
kind: ${kind}
stream: ${stream}
feature: ${feature}
piece: ${piece}
state: ${state}
updated: 2026-11-22
---
# ${name}

## Where this sits
Orders.

## What it is for
Taking an order.

## Turns

${turns}
`;

const turn = (n, needs, answer) => `### T${n}: A question?
- Needs: ${needs}
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: 2026-11-21
- Answer: ${answer}`;

const base = () => new Map([
  ['docs/product/platform.md', PLATFORM],
  ['wideawake.yaml', FIXTURE_YAML],
  ['docs/product/streams/tea-stand.md', TEA],
  ['docs/product/streams/shop-window.md', WINDOW],
  ['docs/product/briefs/order-form.md', brief({ name: 'order-form', state: 'closed', turns: turn(1, 'lead', 'lead, 2026-11-22') })],
  ['docs/product/briefs/till-link.md', brief({ name: 'till-link', turns: turn(1, 'Marlo', 'Marlo, "Do it", 2026-11-22') })],
  ['docs/product/features/orders/decided.md', '# Decided\n\n## Rule {#d-1a}\nText.\n'],
  ['docs/design/order-form.md', '# Design\n'],
  ['docs/plans/order-form.md', '# Plan\n'],
  [SPEC, '# Spec\n'],
]);

// ---- the fixture, with the design doc under a dated file name ----

const NOTHING = { list: () => [], read: () => null };
const TEA_PATH = 'docs/product/streams/tea-stand.md';
const TILL = 'docs/product/briefs/till-link.md';
const sound = () => {
  const map = new Map([
    ['docs/product/platform.md', PLATFORM],
    ['wideawake.yaml', FIXTURE_YAML],
    [TEA_PATH, TEA.replace('`docs/design/order-form.md`', SPEC)],
    ['docs/product/streams/shop-window.md', WINDOW],
    ['docs/product/briefs/order-form.md', brief({ name: 'order-form', state: 'closed', turns: turn(1, 'lead', 'lead, 2026-11-22') })],
    [TILL, brief({ name: 'till-link', turns: turn(1, 'Marlo', 'Marlo, "Do it", 2026-11-22') })],
    ['docs/product/features/orders/decided.md', '# Decided\n\n## Rule {#d-1a}\nText.\n'],
    ['docs/plans/order-form.md', '# Plan\n'],
    [SPEC, '# Spec\n'],
  ]);
  return map;
};
const treeOf = (map) => overlay(NOTHING, map);
const asked = (t, date) => t.replace('Asked: 2026-11-21', `Asked: ${date}`);

function makeRepo(map) {
  const dir = mkTmp('report-');
  sh(dir, 'init', '-q');
  sh(dir, 'config', 'core.hooksPath', path.join(dir, '.git', 'hooks'));
  sh(dir, 'config', 'user.name', 'tester');
  sh(dir, 'config', 'user.email', 'tester@example.invalid');
  sh(dir, 'config', 'commit.gpgsign', 'false');
  for (const [p, text] of map) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), text);
  }
  return dir;
}
function run(dir, args = [], env = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', env: { ...cleanEnv(), ...env } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
const J = 'docs/product/status.json';
const M = 'docs/product/status.md';

test('buildStatus fills every key from a fixture', () => {
  const s = buildStatus(treeOf(sound()));
  assert.deepEqual(Object.keys(s), ['streams', 'features', 'pieces', 'index', 'principal_list', 'feed', 'warnings']);
  assert.deepEqual(s.streams[0], {
    stream: 'shop-window', summary: 'Windows', state: 'proposed', scope_agreed: false,
    state_text: 'Not started 2026-11-25.', state_date: '2026-11-25',
  });
  const tea = s.streams.find((x) => x.stream === 'tea-stand');
  assert.equal(tea.scope_agreed, true);
  assert.equal(tea.state_date, '2026-11-25');
  assert.deepEqual(s.features.find((f) => f.key === 'orders'), {
    stream: 'tea-stand', feature: 'Orders', key: 'orders', why: 'Owners take orders at the till.',
    state_line: 'The form is landed, 2026-11-24', state_date: '2026-11-24', live: null,
  });
  assert.equal(s.pieces.length, 4);
  assert.deepEqual(s.pieces.find((p) => p.piece === 'order-form'), {
    piece: 'order-form', stream: 'tea-stand', feature: 'orders', status: 'landed', decides: 'lead', after: [],
    agreed: 'lead, 2026-11-21, abc1234', design_doc: SPEC, plan: 'docs/plans/order-form.md', replaces: '',
  });
  assert.deepEqual(s.pieces.find((p) => p.piece === 'receipt-print').after, ['order-form', 'till-link']);
  assert.deepEqual(s.index, [{
    date: '2026-11-20', stream: 'tea-stand', feature: 'orders', piece: 'order-form', design_doc: SPEC, status: 'landed', replaces: '',
  }]);
  assert.deepEqual(s.principal_list, []);
  assert.equal(s.feed.open.length, 1);
  assert.equal(s.feed.closed.length, 1);
  assert.deepEqual(s.warnings, []);
  assert.equal(statusJsonText(treeOf(sound())), JSON.stringify(s, null, 2) + '\n');
});

test("his list holds only waiting Marlo turns, with the brief's two context blocks, a matter brief's with no piece among them", () => {
  const map = sound();
  map.set(TILL, brief({ name: 'till-link', turns: turn(1, 'Marlo', '') }));
  const list = buildStatus(treeOf(map)).principal_list;
  assert.deepEqual(list.map((e) => e.brief).sort(), ['till-link']);
  const till = list.find((e) => e.brief === 'till-link');
  assert.deepEqual(Object.keys(till), [
    'brief', 'turn', 'question', 'options', 'proposed', 'basis', 'if_otherwise', 'meanwhile', 'asked',
    'where_this_sits', 'what_it_is_for', 'holds_up',
  ]);
  assert.equal(till.turn, 'T1');
  assert.equal(till.where_this_sits, 'Orders.');
  assert.equal(till.what_it_is_for, 'Taking an order.');
  assert.equal(till.if_otherwise, 'change it');
});

test('extra: matter_briefs', () => {
  const map = sound();
  map.set('wideawake.yaml', `${FIXTURE_YAML}extras:\n  matter_briefs: on\n`);
  map.set(TILL, brief({ name: 'till-link', turns: turn(1, 'Marlo', '') }));
  map.set('docs/product/briefs/lead-only.md', brief({ name: 'lead-only', kind: 'matter', stream: '', feature: '', piece: '', turns: turn(1, 'lead', '') }));
  map.set('docs/product/briefs/go-live-tea.md', brief({ name: 'go-live-tea', kind: 'matter', stream: '', feature: '', piece: '', turns: turn(1, 'Marlo', '') }));
  const list = buildStatus(treeOf(map)).principal_list;
  assert.deepEqual(list.map((e) => e.brief).sort(), ['go-live-tea', 'till-link']);
  const till = list.find((e) => e.brief === 'till-link');
  assert.deepEqual(Object.keys(till), [
    'brief', 'turn', 'question', 'options', 'proposed', 'basis', 'if_otherwise', 'meanwhile', 'asked',
    'where_this_sits', 'what_it_is_for', 'holds_up',
  ]);
  assert.equal(till.turn, 'T1');
  assert.equal(till.where_this_sits, 'Orders.');
  assert.equal(till.what_it_is_for, 'Taking an order.');
  assert.equal(till.if_otherwise, 'change it');
  const matter = list.find((e) => e.brief === 'go-live-tea');
  assert.equal(matter.holds_up, 0);
  assert.equal('piece' in matter, false);
});

test('his list is ordered by what it holds up, then by asked date', () => {
  const map = sound();
  map.set(TILL, brief({ name: 'till-link', turns: asked(turn(1, 'Marlo', ''), '2026-11-21') }));
  map.set('docs/product/briefs/scope-tea-stand.md', brief({ name: 'scope-tea-stand', kind: 'scope', feature: '', piece: '', turns: asked(turn(1, 'Marlo', ''), '2026-11-21') }));
  map.set('docs/product/briefs/receipt-print.md', brief({ name: 'receipt-print', feature: 'receipts', turns: asked(turn(1, 'Marlo', ''), '2026-11-21') }));
  map.set('docs/product/briefs/display-rack.md', brief({ name: 'display-rack', stream: 'shop-window', feature: 'displays', turns: asked(turn(1, 'Marlo', ''), '2026-11-20') }));
  const list = buildStatus(treeOf(map)).principal_list;
  assert.deepEqual(list.map((e) => [e.brief, e.holds_up]), [
    ['scope-tea-stand', 3], // till-link and receipt-print are not done, plus one
    ['till-link', 2], // receipt-print waits on it, plus one
    ['display-rack', 1], // equal to receipt-print, asked a day earlier
    ['receipt-print', 1],
  ]);
});

test("the feed lists open briefs' turns and closed briefs' counts and closing date", () => {
  const feed = buildStatus(treeOf(sound())).feed;
  assert.deepEqual(feed.open, [{
    brief: 'till-link', kind: 'piece', stream: 'tea-stand', feature: 'orders', piece: 'till-link', updated: '2026-11-22',
    turns: [{ n: 1, question: 'A question?', needs: 'Marlo', asked: '2026-11-21', answer: { kind: 'principal', quote: 'Do it', date: '2026-11-22' } }],
  }]);
  assert.deepEqual(feed.closed, [{ brief: 'order-form', closed: '2026-11-22', turns: 1, principal: 0, lead: 1, void: 0 }]);
});

test('a stream and a feature whose state line is older than a landed piece are warned of, and fail nothing', () => {
  const map = sound();
  map.set(TEA_PATH, map.get(TEA_PATH).replace('Updated 2026-11-25.', 'Updated 2026-11-20.').replace('landed, 2026-11-24', 'landed, 2026-11-20'));
  assert.deepEqual(buildStatus(treeOf(map)).warnings, ['stale state: tea-stand', 'stale state: tea-stand/orders']);
  assert.deepEqual(checkRecords(treeOf(map)), []);
});

test('status.json is the same on two runs and under TZ=Pacific/Auckland and TZ=UTC', () => {
  const dir = makeRepo(sound());
  const outs = [];
  for (const TZ of ['Pacific/Auckland', 'UTC', 'Pacific/Auckland', 'UTC']) {
    const r = run(dir, [], { TZ });
    assert.equal(r.status, 0, r.stderr);
    outs.push([fs.readFileSync(path.join(dir, J), 'utf8'), fs.readFileSync(path.join(dir, M), 'utf8')]);
  }
  for (const o of outs) assert.deepEqual(o, outs[0]);
  assert.equal(outs[0][0], statusJsonText(treeOf(sound())));
});

test('status.json does not change when docs/product/features/ or features.md change, or a branch is added', () => {
  const dir = makeRepo(sound());
  assert.equal(run(dir).status, 0);
  const before = fs.readFileSync(path.join(dir, J), 'utf8');
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'first');
  sh(dir, 'branch', 'feature/other');
  fs.mkdirSync(path.join(dir, 'docs/product/features/tea-stand'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs/product/features/tea-stand/spec.md'), '# a new spec\n');
  fs.writeFileSync(path.join(dir, 'docs/product/features.md'), '# features\nanything\n');
  assert.equal(run(dir).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, J), 'utf8'), before);
});

test('status.md holds no question or answer from a brief', () => {
  const map = sound();
  map.set(TILL, brief({ name: 'till-link', turns: turn(1, 'Marlo', '').replace('A question?', 'Which kettle zebra?').replace('Options: a; b', 'Options: plumtree; quince') }));
  map.set('docs/product/briefs/order-form.md', brief({ name: 'order-form', state: 'closed', turns: turn(1, 'lead', 'lead, 2026-11-22').replace('A question?', 'Why the walnut?') }));
  const md = renderStatusMd(buildStatus(treeOf(map)));
  for (const s of ['zebra', 'plumtree', 'walnut', 'Taking an order', 'change it']) assert.ok(!md.includes(s), s);
  assert.match(md, /^# .+\n\nGenerated by `scripts\/status` from the records\. Do not edit\.\n/);
  const heads = md.split('\n').filter((l) => /^##? /.test(l));
  assert.deepEqual(heads.filter((h) => h.startsWith('## ')), ['## Warnings', '## Streams', '## Index of design docs']);
  assert.ok(md.includes('### tea-stand'));
  assert.ok(md.includes('| Piece | Feature | Status | Decides | After | Design doc |'));
  assert.ok(md.includes('The form is landed, 2026-11-24'));
});

test('--check exits 0 on a sound fixture repo with fresh status files, 1 with a stale status.json, 1 with none', () => {
  const dir = makeRepo(sound());
  const none = run(dir, ['--check']);
  assert.equal(none.status, 1);
  assert.ok(none.stdout.includes(`${J}: missing`));
  assert.ok(none.stdout.includes(`${M}: missing`));
  assert.equal(run(dir).status, 0);
  const ok = run(dir, ['--check']);
  assert.equal(ok.status, 0, ok.stdout);
  assert.equal(ok.stdout, '');
  fs.appendFileSync(path.join(dir, J), ' ');
  const stale = run(dir, ['--check']);
  assert.equal(stale.status, 1);
  assert.equal(stale.stdout, `${J}: differs from a fresh run\n`);
});

test('--check prints each problem on its own line', () => {
  const map = sound();
  map.delete('docs/plans/order-form.md');
  const dir = makeRepo(map);
  const r = run(dir, ['--check']);
  assert.equal(r.status, 1);
  assert.deepEqual(r.stdout.trimEnd().split('\n').sort(), [
    `${J}: missing`,
    `${M}: missing`,
    'docs/product/streams/tea-stand.md: feature "Orders": piece "order-form": plan "docs/plans/order-form.md" does not exist',
  ].sort());
});

test('an unknown argument exits 2', () => {
  const dir = makeRepo(sound());
  const r = run(dir, ['--bogus']);
  assert.equal(r.status, 2);
  assert.ok(!fs.existsSync(path.join(dir, J)));
});

test('run through a symlinked path, the command still runs (an unknown argument exits 2)', () => {
  const d = mkTmp('link-');
  const link = path.join(d, 'scripts');
  fs.symlinkSync(path.dirname(CLI), link);
  const r = spawnSync(process.execPath, [path.join(link, 'status.mjs'), '--bogus'], { cwd: d, encoding: 'utf8', env: cleanEnv() });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /unknown argument/);
});

test('extra: consult', () => {
  const p = rulesPaths('/a/main/repo/.git', '/a/main/repo/.claude/worktrees/w', { name: 'head office', folder: 'head-office/contracts', source: 'brand-barred-words.txt', copy: 'rules/brand-barred-words.txt' });
  assert.equal(p.source, '/a/main/head-office/contracts/brand-barred-words.txt');
  assert.equal(p.copy, '/a/main/repo/.claude/worktrees/w/rules/brand-barred-words.txt');
});

test('extra: consult', () => {
  const d = mkTmp('rules-');
  fs.writeFileSync(path.join(d, 'a.txt'), '# source: x/y.txt @ abc1234, copied 2026-11-25\nfoo\nbar\n');
  fs.writeFileSync(path.join(d, 'b.txt'), 'foo\nbar\n');
  fs.writeFileSync(path.join(d, 'c.txt'), 'foo\nbaz\n');
  assert.match(compareRules(path.join(d, 'a.txt'), path.join(d, 'b.txt'), 'head office', { header: '# source: x/y.txt' }), /copy matches head office/);
  assert.match(compareRules(path.join(d, 'a.txt'), path.join(d, 'c.txt'), 'head office', { header: '# source: x/y.txt' }), /copy differs from head office \([0-9a-f]{7}, [0-9a-f]{7}\)/);
  assert.match(compareRules(path.join(d, 'a.txt'), path.join(d, 'none.txt'), 'head office', { header: '# source: x/y.txt' }), /not found/);
});

test('the wrapper is an executable sh script calling report.mjs', () => {
  const wrapper = path.join(path.dirname(CLI), 'handover', 'status');
  assert.ok(fs.statSync(wrapper).mode & 0o100, 'executable');
  const t = fs.readFileSync(wrapper, 'utf8');
  assert.match(t, /^#!\/bin\/sh/);
  assert.match(t, /^ENTRY=status$/m);
  assert.match(t, /"\$node" "\$copy\/core\/scripts\/\$ENTRY\.mjs" "\$@"/);
});

// ---- the By mark ----

const mark = (t, line) => t.replace(/(- Needs: \w+\n)/, `$1${line}\n`);

test.skip('extra: signed_answers — not in 0.1', () => {
  const map = sound();
  map.set(TILL, brief({ name: 'till-link', turns: [mark(turn(1, 'Marlo', ''), '- By: tap'), mark(turn(2, 'Marlo', ''), '- By: confirm'), turn(3, 'Marlo', '')].join('\n') }));
  const list = buildStatus(treeOf(map)).principal_list.filter((e) => e.brief === 'till-link');
  assert.deepEqual(list.map((e) => [e.turn, e.by]), [['T1', 'tap'], ['T2', 'confirm'], ['T3', undefined]]);
  assert.deepEqual(Object.keys(list[0]), [
    'brief', 'turn', 'question', 'options', 'proposed', 'basis', 'if_otherwise', 'meanwhile', 'asked',
    'where_this_sits', 'what_it_is_for', 'holds_up', 'by',
  ]);
  assert.equal('by' in list[2], false);
  assert.match(statusJsonText(treeOf(map)), /"holds_up": \d+,\n {6}"by": "tap"\n/);
});

test.skip('extra: signed_answers — not in 0.1', () => {
  const map = sound();
  map.set(TILL, brief({ name: 'till-link', turns: [
    mark(turn(1, 'Marlo', 'Marlo, "Do it", 2026-11-22'), '- By: tap'),
    mark(turn(2, 'Marlo', 'lead, 2026-11-22'), '- By: tap'),
    mark(turn(3, 'Marlo', 'void, 2026-11-22'), '- By: confirm'),
    mark(turn(4, 'Marlo', ''), '- By: swipe'),
    mark(turn(5, 'Marlo', ''), '- By: tap\n- By: tap'),
    turn(6, 'Marlo', '').replace('- Options: a; b\n', '- Options: a; b\n- By: tap\n'),
  ].join('\n') }));
  map.set('docs/product/briefs/lead-only.md', brief({ name: 'lead-only', kind: 'matter', stream: '', feature: '', piece: '', turns: mark(turn(1, 'lead', ''), '- By: tap') }));
  const s = buildStatus(treeOf(map));
  assert.deepEqual(s.principal_list.filter((e) => e.brief === 'till-link').map((e) => e.turn), ['T4', 'T5', 'T6']);
  for (const e of s.principal_list) assert.equal('by' in e, false, `${e.brief} ${e.turn}`);
  assert.doesNotMatch(statusJsonText(treeOf(map)), /"by"/);
  const problems = checkRecords(treeOf(map));
  for (const re of [/till-link\.md: turn T4: By "swipe" is not tap or confirm/, /till-link\.md: turn T5: the line "- By:" is repeated/,
    /till-link\.md: turn T6: its lines are out of order/, /lead-only\.md: turn T1: By is only for a turn whose Needs is Marlo/]) {
    assert.ok(problems.some((p) => re.test(p)), `${re}\n${problems.join('\n')}`);
  }
});

test.skip('extra: signed_answers — not in 0.1', () => {
  const map = sound();
  map.set(TILL, brief({ name: 'till-link', turns: [turn(1, 'Marlo', ''), turn(2, 'lead', '')].join('\n') }));
  const text = statusJsonText(treeOf(map));
  assert.doesNotMatch(text, /"by"/);
  for (const e of buildStatus(treeOf(map)).principal_list) assert.equal('by' in e, false);
});

test('a matter brief reaches no list and the command names it', () => {
  const map = sound();
  map.set('docs/product/briefs/go-live-tea.md', brief({ name: 'go-live-tea', kind: 'matter', stream: '', feature: '', piece: '', turns: turn(1, 'Marlo', '') }));
  const dir = makeRepo(map);
  const r = run(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('skipped 1 brief(s) of kind "matter": extra off\n'), r.stdout);
  const status = JSON.parse(fs.readFileSync(path.join(dir, J), 'utf8'));
  assert.equal(status.principal_list.some((e) => e.brief === 'go-live-tea'), false);
  assert.equal(status.feed.open.some((e) => e.brief === 'go-live-tea'), false);
  assert.equal(status.feed.closed.some((e) => e.brief === 'go-live-tea'), false);
  assert.ok(!fs.readFileSync(path.join(dir, J), 'utf8').includes('go-live-tea'));
  assert.ok(!fs.readFileSync(path.join(dir, M), 'utf8').includes('go-live-tea'));
});

test('with no project file, a write run names it, writes nothing and exits 1', () => {
  const map = sound();
  map.delete('wideawake.yaml');
  const dir = makeRepo(map);
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.ok((r.stdout + r.stderr).includes('wideawake.yaml'), r.stdout + r.stderr);
  assert.ok(!fs.existsSync(path.join(dir, J)));
  assert.ok(!fs.existsSync(path.join(dir, M)));
});

test('with no project file, --check names it and exits 1', () => {
  const map = sound();
  map.delete('wideawake.yaml');
  const dir = makeRepo(map);
  const r = run(dir, ['--check']);
  assert.equal(r.status, 1);
  assert.ok((r.stdout + r.stderr).includes('wideawake.yaml'), r.stdout + r.stderr);
  assert.ok(!r.stdout.includes('status.json'), r.stdout);
});

test('with the project file missing or unreadable on main, --check says so in plain lines, exits 1 and never passes', () => {
  const missing = sound();
  missing.delete('wideawake.yaml');
  const r1 = run(makeRepo(missing), ['--check']);
  assert.equal(r1.status, 1, r1.stdout + r1.stderr);
  assert.deepEqual(r1.stdout.split('\n').filter((l) => l !== ''), ['wideawake.yaml: is missing']);
  assert.equal(r1.stderr, '');

  const broken = sound();
  broken.set('wideawake.yaml', 'wideawake: 0.1.0\n\tproject: x\n');
  const r2 = run(makeRepo(broken), ['--check']);
  assert.equal(r2.status, 1, r2.stdout + r2.stderr);
  const lines2 = r2.stdout.split('\n').filter((l) => l !== '');
  assert.ok(lines2.length >= 1, 'stdout empty');
  assert.ok(lines2.every((l) => l.startsWith('wideawake.yaml: ')), r2.stdout);
  assert.equal(r2.stderr, '');

  const asDir = sound();
  asDir.delete('wideawake.yaml');
  const dir3 = makeRepo(asDir);
  fs.mkdirSync(path.join(dir3, 'wideawake.yaml'));
  const r3 = run(dir3, ['--check']);
  assert.equal(r3.status, 1, r3.stdout + r3.stderr);
  const lines3 = r3.stdout.split('\n').filter((l) => l !== '');
  assert.ok(lines3.length >= 1, 'stdout empty');
  assert.ok(lines3.every((l) => l.startsWith('wideawake.yaml: ')), r3.stdout);
  assert.equal(r3.stderr, '');
});
