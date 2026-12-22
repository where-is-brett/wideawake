// Planning records: `land pages` takes the milestones folder, and the planning landings
// run end to end through the landing kit. Local helpers only: plan briefs, pages and
// top pages are built here over the kit's makeRepo({ extra }); the kit itself stays as it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fsTree } from '../lib/tree.mjs';
import { buildStatus } from '../lib/report.mjs';
import {
  makeRepo, designRepo, prdBranchRepo, write, succeeds, refuses, show, head, sh, statusOk,
} from './land-kit.mjs';

const P = 'docs/product/platform.md';
const SP = (name) => `docs/product/streams/${name}.md`;
const B = (name) => `docs/product/briefs/${name}.md`;
const M = (id) => `docs/product/milestones/${id}.md`;
const STATUS_JSON = 'docs/product/status.json';
const PLAN = 'tea-stand-roadmap';
const ASKED = '2026-11-21';
const DATE = '2026-11-27';
const Q = 'go ahead';

// ---- the records ----

const ACCEPTED = `Marlo, "${Q}", ${DATE}`;
// A scope already on main: its words are not the answer's, so the answer is still fresh.
const OLDSCOPE = 'Marlo, "start the tea stand", 2026-11-20';
const streamOf = (name, scope = '') => `---
stream: ${name}
summary: A small stand
state: active
scope_agreed:${scope ? ` ${scope}` : ''}
---
# ${name}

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
`;

const FO = 'first-order: A customer orders one tea';
const PO = 'pay-online: A customer pays online';
const road = ({ now = [], next = [], later = ['Deliveries'] } = {}) => {
  const list = (xs) => xs.map((x) => `- ${x}\n`).join('');
  return `## Roadmap\n### Now\n${list(now)}### Next\n${list(next)}### Later\n${list(later)}\n`;
};
const DEST = '## Destination\nA regular orders and pays from their phone.\n\n';

const top = ({ dest = '', road: r = '', streams = ['tea-stand'] } = {}) => `# Top page

## What it is
A product.

${dest}${r}## Holds for every stream
- Money is whole pence. (specs/2026-11-26-x.md)

## Streams
| Stream | Summary | PRD |
|---|---|---|
${streams.map((s) => `| ${s} | Tea | ${SP(s)} |`).join('\n')}

## What is Marlo's
Going live.
`;
const THREE = ['tea-stand', 'shop-front', 'orders'];

const pageText = (id, { accepted = '', dropped = '' } = {}) => [
  '---', `milestone: ${id}`, `accepted:${accepted ? ` ${accepted}` : ''}`, `dropped:${dropped ? ` ${dropped}` : ''}`, '---', '',
  '# A customer orders one tea', '',
  '## Path', 'The menu page.', '',
  '## Legs', '| Stream | Leg |', '|---|---|', '| shop-front | The menu |', '',
  '## Joins', '- The shape of an order.', '',
  '## Proof', 'One made-up order followed by a test.', '',
  '## Unknowns', 'None open.', '',
  '## Check', '2026-11-21, round 1: eight of eight yes.', '',
  '## Result', '',
  '## Review', '',
].join('\n');

const turnText = (n, { answer = '', settles = null } = {}) => `### T${n}: Question ${n}?
- Needs: Marlo
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: ${ASKED}
${settles === null ? '' : `- Settles: ${settles}\n`}- Answer: ${answer}
`;
const planBrief = (turns, name = PLAN) => `---
brief: ${name}
kind: plan
stream:
feature:
piece:
state: open
updated: 2026-11-21
---
# ${name}

## Where this sits
Here.

## What it is for
Something.

## Turns

${turns.join('\n')}`;

const msg = (subject, brief = PLAN, n = 1) => `${subject}\n\nPrincipal-words: ${brief}#T${n}: "${Q}" (${DATE})`;
const NOT_A_PAGE = /is not a page that land pages may change/;

// ---- the milestones folder is a page ----

test('land pages lands a prepared milestone page with no words', () => {
  const dir = makeRepo();
  const before = head(dir);
  write(dir, { [M('first-order')]: pageText('first-order') });
  succeeds(dir, ['pages', 'Prepare the first milestone']);
  assert.notEqual(head(dir), before);
  assert.equal(show(dir, 'HEAD', M('first-order')), pageText('first-order'));
  assert.equal(sh(dir, 'rev-parse', 'HEAD~1').trim(), before, 'one commit');
});

for (const [name, why] of [
  ['sub/x.md', 'a folder below the milestones folder'],
  ['X.md', 'a capital letter'],
  ['x.txt', 'a file that is not .md'],
]) {
  test(`land pages refuses milestones/${name}: ${why} is not a page`, () => {
    const dir = makeRepo();
    write(dir, { [`docs/product/milestones/${name}`]: pageText('x') });
    refuses(dir, ['pages', 'Prepare a page'], {}, NOT_A_PAGE);
  });
}

// ---- an owner's branch may not write a milestone page ----

test("an owner's branch may not write a milestone page: land prd", () => {
  const dir = prdBranchRepo({ [M('first-order')]: pageText('first-order') });
  refuses(dir, ['prd', 'tea-stand', '-m', 'Take the stream'], {},
    /^land: refused: stream\/tea-stand changes docs\/product\/milestones\/first-order\.md, and a stream branch may change only docs\/product\/streams\/tea-stand\.md$/);
});

test("an owner's branch may not write a milestone page: land design", () => {
  const dir = designRepo({ files: { [M('first-order')]: pageText('first-order') } });
  refuses(dir, ['design', 'order-form', '-m', 'Take the design'], {},
    /docs\/product\/milestones\/first-order\.md is changed, and a branch may change only docs\/product\/streams\/tea-stand\.md under docs\/product\//);
});

// ---- the one-yes landing ----

const ONE_YES = 'destination, roadmap, scope shop-front, scope orders';
const oneYesRepo = () => makeRepo({
  extra: { [P]: top(), [B(PLAN)]: planBrief([turnText(1, { settles: ONE_YES })]) },
});
const oneYesFiles = (brief = planBrief([turnText(1, { settles: ONE_YES, answer: ACCEPTED })])) => ({
  [P]: top({ dest: DEST, road: road({ now: [FO], next: [PO] }), streams: THREE }),
  [SP('shop-front')]: streamOf('shop-front', ACCEPTED),
  [SP('orders')]: streamOf('orders', ACCEPTED),
  [M('first-order')]: pageText('first-order'),
  [B(PLAN)]: brief,
});

test('the one-yes landing: one land pages with its trailer carries the plan, two scopes, a page and the answer, as one commit', () => {
  const dir = oneYesRepo();
  const before = head(dir);
  const files = oneYesFiles();
  write(dir, files);
  succeeds(dir, ['pages', msg('Settle the plan')]);
  assert.equal(sh(dir, 'rev-parse', 'HEAD~1').trim(), before, 'one commit');
  for (const [p, text] of Object.entries(files)) assert.equal(show(dir, 'HEAD', p), text, p);
  const changed = sh(dir, 'diff', '--name-only', before, 'HEAD').split('\n').filter((l) => l !== '').sort();
  assert.deepEqual(changed, [B(PLAN), M('first-order'), P, SP('orders'), SP('shop-front'), 'docs/product/status.json', 'docs/product/status.md'].sort());
  statusOk(dir);
});

test('the one-yes landing: the same landing without the trailer is refused', () => {
  const dir = oneYesRepo();
  write(dir, oneYesFiles());
  refuses(dir, ['pages', 'Settle the plan'], {}, /^land: refused: answer change at tea-stand-roadmap#T1 has no Principal-words trailer that covers it \(and 5 more\)$/);
});

test('the one-yes landing: with T1 written in the same landing it is refused', () => {
  const dir = makeRepo({ extra: { [P]: top() } });
  write(dir, oneYesFiles());
  refuses(dir, ['pages', msg('Settle the plan')], {}, /^land: refused: scope change at docs\/product\/streams\/orders\.md has no Principal-words trailer that covers it \(and 4 more\)$/);
});

test('a milestone page named none is refused', () => {
  const dir = makeRepo();
  write(dir, { [M('none')]: pageText('none') });
  refuses(dir, ['pages', 'Prepare a page'], {}, /^land: refused: docs\/product\/milestones\/none\.md: "none" is not a milestone id$/);
});

test('a milestone page whose milestone line differs from its file name is refused', () => {
  const dir = makeRepo();
  write(dir, { [M('first-order')]: pageText('pay-online') });
  refuses(dir, ['pages', 'Prepare a page'], {}, /^land: refused: docs\/product\/milestones\/first-order\.md: front matter "milestone" is "pay-online", not the file name "first-order"$/);
});

// ---- finishing end to end ----

test('finishing end to end: the accept and the roadmap move land, and the plan block shows first-order done and pay-online now', () => {
  const dir = makeRepo({
    extra: {
      [P]: top({ dest: DEST, road: road({ now: [FO], next: [PO] }), streams: THREE }),
      [SP('shop-front')]: streamOf('shop-front', OLDSCOPE),
      [SP('orders')]: streamOf('orders', OLDSCOPE),
      [M('first-order')]: pageText('first-order'),
      [M('pay-online')]: pageText('pay-online'),
      [B(PLAN)]: planBrief([turnText(1, { settles: 'accept first-order' })]),
    },
  });
  const before = head(dir);
  write(dir, {
    [P]: top({ dest: DEST, road: road({ now: [PO] }), streams: THREE }),
    [M('first-order')]: pageText('first-order', { accepted: ACCEPTED }),
    [B(PLAN)]: planBrief([turnText(1, { settles: 'accept first-order', answer: ACCEPTED })]),
  });
  succeeds(dir, ['pages', msg('Finish the first order')]);
  assert.equal(sh(dir, 'rev-parse', 'HEAD~1').trim(), before, 'one commit');
  statusOk(dir);
  const { plan } = JSON.parse(show(dir, 'HEAD', STATUS_JSON));
  assert.deepEqual(plan.done.map((d) => d.id), ['first-order']);
  assert.equal(plan.done[0].date, DATE);
  assert.equal(plan.done[0].dropped, false);
  assert.equal(plan.now.id, 'pay-online');
  assert.deepEqual(plan.next, []);
});

// ---- a plan warning does not stop a landing ----

test('a plan warning does not stop a landing: a project with warnings takes a landing that adds another', () => {
  const dir = makeRepo({
    extra: {
      [P]: top({ dest: DEST, road: road({ now: [FO], next: [PO] }), streams: THREE }),
      [SP('shop-front')]: streamOf('shop-front', OLDSCOPE),
      [SP('orders')]: streamOf('orders', OLDSCOPE),
      [M('first-order')]: pageText('first-order'),
      [M('pay-online')]: pageText('pay-online'),
    },
  });
  // the kit's open piece brief names no milestone, which is a plan warning
  const first = buildStatus(fsTree(dir)).plan.warnings;
  assert.deepEqual(first, ['piece brief order-form names no milestone']);
  const before = head(dir);
  write(dir, { [M('loyalty-draft')]: pageText('loyalty-draft') });
  succeeds(dir, ['pages', 'Prepare a draft page']);
  assert.notEqual(head(dir), before);
  assert.deepEqual(JSON.parse(show(dir, 'HEAD', STATUS_JSON)).plan.warnings, [
    'piece brief order-form names no milestone',
    'milestone loyalty-draft is neither on the roadmap nor finished',
  ]);
  statusOk(dir);
});
