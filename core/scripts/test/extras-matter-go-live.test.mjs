// The matter_briefs and go_live extras: each adds a brief kind, and go_live adds a
// page file too. The status and landing rows run the real commands through the land kit; the rows on what
// a trailer covers use the words and gate functions with trees. Made-up names only. This file is in
// core/scripts/test/ because scripts/check runs only that folder and shadow/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { overlay, cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { ruleWords } from '../lib/gate.mjs';
import { CARRIED_YAML, RULE_BLOCK } from './words-fixture.mjs';
import {
  mkTmp, makeRepo, pieceRepo, refuses, succeeds, write, show, brief as kitBrief, turn as kitTurn, principalTurn, BRIEF,
} from './land-kit.mjs';

const CORE_SCRIPTS = fileURLToPath(new URL('..', import.meta.url));
const J = 'docs/product/status.json';

const MATTER = 'docs/product/briefs/tea-prices.md';
const GO_LIVE = 'docs/product/briefs/go-live-orders.md';
const CHECKLIST = 'docs/product/go-live-checklist.md';
const MATTER_ON = 'extras:\n  matter_briefs: on\n';
const MATTER_OFF = 'extras:\n  matter_briefs: off\n';
const GO_LIVE_ON = 'extras:\n  go_live: on\n';
const GO_LIVE_OFF = 'extras:\n  go_live: off\n';

// The kit's brief, made a matter brief (no feature, no piece) or a go-live brief (a feature, no piece).
const matterBrief = ({ turns = [kitTurn(1, { needs: 'Marlo', answer: '' })], state = 'open' } = {}) =>
  kitBrief({ turns, state, name: 'tea-prices' }).replace('kind: piece', 'kind: matter').replace('feature: orders', 'feature:').replace('piece: tea-prices', 'piece:');
const goLiveBrief = ({ turns = [kitTurn(1, { needs: 'Marlo', answer: '' })], state = 'open' } = {}) =>
  kitBrief({ turns, state, name: 'go-live-orders' }).replace('kind: piece', 'kind: go-live').replace('piece: go-live-orders', 'piece:');

const ownHome = () => ({ HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });
function core(file, dir, args = []) {
  const r = spawnSync(process.execPath, [path.join(CORE_SCRIPTS, file), ...args], { cwd: dir, encoding: 'utf8', env: { ...cleanEnvCarryingNothing(), ...ownHome() } });
  assert.equal(r.error, undefined, String(r.error));
  return r;
}
const statusText = (dir) => fs.readFileSync(path.join(dir, J), 'utf8');

// ---- matter_briefs, rows 1 to 5 ----

const SKIP_MATTER = 'skipped 1 brief(s) of kind "matter": extra off\n';

test('matter_briefs row 1: off (no key, and off), status names the skipped brief and leaves it out of status.json, and --check prints the two 0.1 lines for it', () => {
  for (const extra of ['', MATTER_OFF]) {
    const dir = makeRepo({ extra: { [MATTER]: matterBrief() }, yaml: { extra } });
    const r = core('status.mjs', dir);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.ok(r.stdout.includes(SKIP_MATTER), r.stdout);
    assert.ok(!statusText(dir).includes('tea-prices'), 'the brief is not in status.json');
    const check = core('status.mjs', dir, ['--check']);
    // --check is not clean here: the code (checks.mjs, records.mjs) prints these two lines,
    // as it did before the extras. The row pins them, so a change of that is seen.
    assert.deepEqual(check.stdout.split('\n').filter((l) => l !== ''), [
      'docs/product/briefs/: 1 brief(s) of kind "matter" belong to an extra that is off',
      'docs/product/briefs/tea-prices.md: kind "matter" is not one of piece, scope, plan',
    ]);
    assert.equal(check.status, 1);
  }
});

test('matter_briefs row 2: on, status prints no skipped line and the brief waiting on the principal is in his list as a piece brief would be', () => {
  const dir = makeRepo({ extra: { [MATTER]: matterBrief() }, yaml: { extra: MATTER_ON } });
  const r = core('status.mjs', dir);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.ok(!r.stdout.includes('skipped'), r.stdout);
  const status = JSON.parse(statusText(dir));
  assert.deepEqual(status.principal_list, [{
    brief: 'tea-prices',
    turn: 'T1',
    question: 'Question 1?',
    options: 'a; b',
    proposed: 'a',
    basis: 'guess',
    if_otherwise: 'change it',
    meanwhile: 'use a',
    asked: '2026-11-21',
    where_this_sits: 'Here.',
    what_it_is_for: 'Something.',
    holds_up: 0,
  }]);
  assert.deepEqual(status.feed.open.map((e) => [e.brief, e.kind]).sort(), [['order-form', 'piece'], ['tea-prices', 'matter']]);
  const check = core('status.mjs', dir, ['--check']);
  assert.equal(check.stdout, '', `${check.stdout}${check.stderr}`);
  assert.equal(check.status, 0);
});

// ---- the words rows, on trees ----

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const HEADER = '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |';
const SEP = '|---|---|---|---|---|---|---|---|';

const stream = ({ live = '' } = {}) => `---
stream: tea-stand
summary: A small stand
state: active
scope_agreed:
---
# Tea stand

## State
Building. Updated 2026-11-25.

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
Live: ${live}

${HEADER}
${SEP}
| order-form | next | Marlo | | | | | |
`;

const turn = (n, { needs = 'Marlo', answer = '' } = {}) => `### T${n}: Question ${n}?
- Needs: ${needs}
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: 2026-11-21
- Answer: ${answer}
`;

const brief = (name, { kind, state = 'open', feature = '', turns = [turn(1)], stream: streamName = 'tea-stand' }) => `---
brief: ${name}
kind: ${kind}
stream: ${streamName}
feature: ${feature}
piece: ${kind === 'piece' ? name : ''}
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

const topPage = () => `# Top page

## What it is
A product.

## Holds for every stream
- Money is whole pence. (specs/2026-11-26-x.md)

## Streams
| Stream | Summary | PRD |
|---|---|---|
| tea-stand | Tea | docs/product/streams/tea-stand.md |

## What is Marlo's
Going live.
`;

const P = 'docs/product/platform.md';
const S = 'wideawake.yaml';
const ST = 'docs/product/streams/tea-stand.md';
const B = (name) => `docs/product/briefs/${name}.md`;

const ans = (q, d = '2026-11-22') => `Marlo, "${q}", ${d}`;
const named = (b, n, q, d = '2026-11-22') => ({ key: 'Principal-words', value: `${b}#T${n}: "${q}" (${d})` });

// main's tree: the project file holds `extras` (or none), a stream, and the brief given.
const mainTree = (extras, files = {}) => tree({
  [P]: topPage(),
  [S]: `${CARRIED_YAML()}${extras}`,
  [ST]: stream(),
  [B('order-form')]: brief('order-form', { kind: 'piece', feature: 'orders' }),
  ...files,
});

test('matter_briefs row 3: on, a closed matter brief with a fresh principal answer, named by its trailer, covers a settings change; off, the same change is refused', () => {
  const run = (extras) => {
    const before = mainTree(extras, { [B('tea-prices')]: brief('tea-prices', { kind: 'matter' }) });
    const after = change(before, {
      [B('tea-prices')]: brief('tea-prices', { kind: 'matter', state: 'closed', turns: [turn(1, { answer: ans('fresh words', '2026-11-26') })] }),
      [S]: `${CARRIED_YAML('build')}${extras}`,
    });
    return ruleWords({ changed: [S, B('tea-prices')], before, after, trailers: [named('tea-prices', 1, 'fresh words', '2026-11-26')], ruleBlock: RULE_BLOCK });
  };
  assert.equal(run(MATTER_ON), null);
  assert.match(String(run('')), /^refused: settings change at wideawake\.yaml has no Principal-words trailer that covers it/);
  assert.match(String(run(MATTER_OFF)), /^refused: settings change at wideawake\.yaml has no Principal-words trailer that covers it/);
});

const MATTER_WORDS = 'Edit the scripts\n\nPrincipal-words: tea-prices#T1: "ship it" (2026-11-22)';

test("matter_briefs row 4: on, a piece landing whose message names a matter brief's turn that the landing leaves open covers nothing protected", () => {
  const dir = pieceRepo({
    turns: [principalTurn(1)],
    extra: { [MATTER]: matterBrief({ turns: [principalTurn(1)] }) },
    files: { 'scripts/new.mjs': 'x\n' },
    repo: { yaml: { extra: MATTER_ON } },
  });
  refuses(dir, ['piece', 'order-form', '-m', MATTER_WORDS], {}, /^land: refused: scripts\/new\.mjs is protected and the commit message carries no Principal-words trailer that covers it$/);
});

// A piece landing closes only its own piece brief, never a matter brief, so the case of a landing that
// switches the extra on and closes a brief is covered by rows A and C, which run through pages.
// The landing that switches an extra on must not carry that kind's briefs: main's project skips the kind, so
// the words rule never reads those briefs' answers. A fresh piece-brief turn names wideawake.yaml in
// Protected:, is closed in the landing, and its trailer covers the project file.
const ASK_ON = [kitTurn(1, { needs: 'Marlo', answer: '', protectedPaths: ['wideawake.yaml'] })];
const SAID_ON = [kitTurn(1, { needs: 'Marlo', answer: 'Marlo, "turn it on", 2026-11-26', protectedPaths: ['wideawake.yaml'] })];
const ON_WORDS = 'Turn it on\n\nPrincipal-words: order-form#T1: "turn it on" (2026-11-26)';
const PLANTED = [kitTurn(1, { needs: 'Marlo', answer: 'Marlo, "planted", 2026-11-22' })];
const switchOn = (dir, extraText, files = {}) => write(dir, {
  'wideawake.yaml': fs.readFileSync(path.join(dir, 'wideawake.yaml'), 'utf8') + extraText,
  [BRIEF]: kitBrief({ turns: SAID_ON, state: 'closed' }),
  ...files,
});
const BELONGS = (n, kind) => new RegExp(`^land: refused: docs/product/briefs/: ${n} brief\\(s\\) of kind "${kind}" belong to an extra that is off on main$`);

test('matter_briefs row A: a landing that switches matter_briefs on and adds a matter brief holding a principal answer is refused, naming the kind; without the matter brief it lands', () => {
  const dir = makeRepo({ turns: ASK_ON });
  switchOn(dir, MATTER_ON, { [MATTER]: matterBrief({ turns: PLANTED }) });
  refuses(dir, ['pages', '-m', ON_WORDS], {}, BELONGS(1, 'matter'));
  assert.ok(!show(dir, 'HEAD', 'wideawake.yaml').includes('matter_briefs'));
  const control = makeRepo({ turns: ASK_ON });
  switchOn(control, MATTER_ON);
  succeeds(control, ['pages', '-m', ON_WORDS]);
  assert.ok(show(control, 'HEAD', 'wideawake.yaml').includes('matter_briefs: on'));
});

test('matter_briefs row B: with matter_briefs on in main, the same matter brief added alone is refused by the words rule', () => {
  const dir = makeRepo({ yaml: { extra: MATTER_ON } });
  write(dir, { [MATTER]: matterBrief({ turns: PLANTED }) });
  refuses(dir, ['pages', '-m', 'Add it'], {}, /^land: refused: answer change at tea-prices#T1 has no Principal-words trailer that covers it$/);
});

test('go_live row C: a landing that switches go_live on and adds a go-live brief holding a principal answer is refused, naming the kind; without the go-live brief it lands', () => {
  const dir = makeRepo({ turns: ASK_ON });
  switchOn(dir, GO_LIVE_ON, { [GO_LIVE]: goLiveBrief({ turns: PLANTED }) });
  refuses(dir, ['pages', '-m', ON_WORDS], {}, BELONGS(1, 'go-live'));
  assert.ok(!show(dir, 'HEAD', 'wideawake.yaml').includes('go_live'));
  const control = makeRepo({ turns: ASK_ON });
  switchOn(control, GO_LIVE_ON);
  succeeds(control, ['pages', '-m', ON_WORDS]);
  assert.ok(show(control, 'HEAD', 'wideawake.yaml').includes('go_live: on'));
});

// The kinds are named in code order, so with one brief of each kind the refusal names go-live first.
test('a landing that switches both extras on with one brief of each kind is refused naming "go-live" first', () => {
  const dir = makeRepo({ turns: ASK_ON });
  switchOn(dir, `${MATTER_ON}  go_live: on\n`, { [MATTER]: matterBrief({ turns: PLANTED }), [GO_LIVE]: goLiveBrief({ turns: PLANTED }) });
  refuses(dir, ['pages', '-m', ON_WORDS], {}, BELONGS(1, 'go-live'));
});

// ---- go_live, rows 6 to 9 ----

const liveCase = (extras, { feature = 'orders', kind = 'go-live', stream: streamName = 'tea-stand' } = {}) => {
  const before = mainTree(extras, { [B('go-live-orders')]: brief('go-live-orders', { kind, feature, stream: streamName }) });
  const after = change(before, {
    [ST]: stream({ live: ans('Live it') }),
    [B('go-live-orders')]: brief('go-live-orders', { kind, feature, stream: streamName, state: 'closed', turns: [turn(1, { answer: ans('Live it') })] }),
  });
  return ruleWords({ changed: [ST, B('go-live-orders')], before, after, trailers: [named('go-live-orders', 1, 'Live it')], ruleBlock: RULE_BLOCK });
};
const LIVE_REFUSED = /^refused: live change at tea-stand\/orders has no Principal-words trailer that covers it/;

test('go_live row 6: on, a Live line change with an answered go-live brief turn for that stream and feature, named by its trailer, lands; a go-live brief of another feature, of another stream, or a matter brief with the same words does not cover it', () => {
  assert.equal(liveCase(GO_LIVE_ON), null);
  assert.match(String(liveCase(GO_LIVE_ON, { feature: 'receipts' })), LIVE_REFUSED);
  assert.match(String(liveCase(GO_LIVE_ON, { stream: 'coffee-cart' })), LIVE_REFUSED);
  assert.match(String(liveCase(`${GO_LIVE_ON}  matter_briefs: on\n`, { kind: 'matter', feature: 'orders' })), LIVE_REFUSED);
});

test('go_live row 7: off, the same Live change is refused, and the go-live brief is skipped and counted', () => {
  assert.match(String(liveCase('')), LIVE_REFUSED);
  assert.match(String(liveCase(GO_LIVE_OFF)), LIVE_REFUSED);
  for (const extra of ['', GO_LIVE_OFF]) {
    const dir = makeRepo({ extra: { [GO_LIVE]: goLiveBrief() }, yaml: { extra } });
    const r = core('status.mjs', dir);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.ok(r.stdout.includes('skipped 1 brief(s) of kind "go-live": extra off\n'), r.stdout);
    assert.ok(!statusText(dir).includes('go-live-orders'));
  }
});

test('go_live row 8: on, land pages may change the go-live checklist; off, it refuses it as any unknown file', () => {
  const on = makeRepo({ yaml: { extra: GO_LIVE_ON } });
  write(on, { [CHECKLIST]: '# Checklist\n- Orders work.\n' });
  succeeds(on, ['pages', 'Add the checklist']);
  assert.equal(show(on, 'HEAD', CHECKLIST), '# Checklist\n- Orders work.\n');
  for (const extra of ['', GO_LIVE_OFF]) {
    const off = makeRepo({ yaml: { extra } });
    write(off, { [CHECKLIST]: '# Checklist\n- Orders work.\n' });
    refuses(off, ['pages', 'Add the checklist'], {}, /^land: refused: docs\/product\/go-live-checklist\.md is not a page that land pages may change$/);
  }
});

test("go_live row 8's twin: a pages landing that switches go_live on and adds the go-live checklist is refused for the checklist as an unknown page; main decides", () => {
  const dir = makeRepo({ turns: ASK_ON });
  switchOn(dir, GO_LIVE_ON, { [CHECKLIST]: '# Checklist\n- Orders work.\n' });
  refuses(dir, ['pages', '-m', ON_WORDS], {}, /^land: refused: docs\/product\/go-live-checklist\.md is not a page that land pages may change$/);
});

test('go_live row 9: both extras off, status.json is byte-identical to the same records with no extras key', () => {
  const records = { [MATTER]: matterBrief(), [GO_LIVE]: goLiveBrief() };
  const offDir = makeRepo({ extra: records, yaml: { extra: `${'extras:\n  matter_briefs: off\n  go_live: off\n'}` } });
  const noneDir = makeRepo({ extra: records });
  assert.equal(core('status.mjs', offDir).status, 0);
  assert.equal(core('status.mjs', noneDir).status, 0);
  assert.equal(statusText(offDir), statusText(noneDir));
  assert.equal(fs.readFileSync(path.join(offDir, 'docs/product/status.md'), 'utf8'), fs.readFileSync(path.join(noneDir, 'docs/product/status.md'), 'utf8'));
});
