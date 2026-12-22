// Planning records: the milestone page, its reader, its cross-file checks, its template.
// Local helpers only. The modules are imported as namespaces so a missing export fails its own row
// and not the whole file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { overlay } from '../lib/tree.mjs';
import * as records from '../lib/records.mjs';
import * as checks from '../lib/checks.mjs';
import * as pages from '../lib/pages.mjs';
import { CTX, withProject } from './fixture.mjs';

const TOP = CTX.top;
const DIR = `${CTX.root}/milestones/`;
const NOTHING = { list: () => [], read: () => null };
const treeOf = (files) => overlay(NOTHING, new Map(Object.entries(withProject(files))));

const readPage = (text, name = 'first-order') => records.readMilestone(text, `${DIR}${name}.md`, CTX);
const problemsOf = (text, name) => readPage(text, name).problems;
const lineOf = (text, s) => text.split('\n').indexOf(s) + 1;
const msg = (name, m) => `${DIR}${name}.md: ${m}`;

// A sample milestone page.
const front = (milestone = 'first-order', accepted = '', dropped = '') =>
  ['---', `milestone: ${milestone}`, `accepted:${accepted ? ' ' + accepted : ''}`, `dropped:${dropped ? ' ' + dropped : ''}`, '---', ''];
const TITLE = ['# A customer orders one tea and Marlo sees the order', ''];
const PATH = ['## Path', "The menu page, the order form, Marlo's order list.", ''];
const LEGS = ['## Legs', '| Stream | Leg |', '|---|---|', '| shop-front | The menu and the order form |',
  "| orders | Storing an order and listing it for Marlo |", ''];
const JOINS = ['## Joins', '- The shape of an order: what the form sends and the list reads.', ''];
const PROOF = ['## Proof', 'One made-up order followed from the form to Marlo\'s list by a test, built by `orders`.', ''];
const UNKNOWNS = ['## Unknowns', 'None open.', ''];
const CHECK = ['## Check', '2026-12-21, round 1: eight of eight yes.', ''];
const RESULT = ['## Result', ''];
const REVIEW = ['## Review', ''];
const page = ({ fm = front(), title = TITLE, path = PATH, legs = LEGS, joins = JOINS, proof = PROOF, unknowns = UNKNOWNS, check = CHECK, result = RESULT, review = REVIEW } = {}) =>
  [fm, title, path, legs, joins, proof, unknowns, check, result, review].flat().join('\n');
const PAGE = page();
const ACCEPTED = 'Marlo, "It works", 2026-12-21';

test('the 6.2 example reads', () => {
  const r = readPage(PAGE);
  assert.deepEqual(r.problems, []);
  const v = r.value;
  assert.equal(v.milestone, 'first-order');
  assert.equal(v.accepted, null);
  assert.equal(v.dropped, null);
  assert.equal(v.title, 'A customer orders one tea and Marlo sees the order');
  assert.equal(v.path, "The menu page, the order form, Marlo's order list.");
  assert.deepEqual(v.legs, [
    { stream: 'shop-front', leg: 'The menu and the order form', line: lineOf(PAGE, '| shop-front | The menu and the order form |') },
    { stream: 'orders', leg: 'Storing an order and listing it for Marlo', line: lineOf(PAGE, '| orders | Storing an order and listing it for Marlo |') },
  ]);
  assert.equal(v.joins, '- The shape of an order: what the form sends and the list reads.');
  assert.equal(v.proof, 'One made-up order followed from the form to Marlo\'s list by a test, built by `orders`.');
  assert.equal(v.unknowns, 'None open.');
  assert.equal(v.check, '2026-12-21, round 1: eight of eight yes.');
  assert.equal(v.result, '');
  assert.equal(v.review, '');
});

test('accepted and dropped read as a Marlo value', () => {
  const a = readPage(page({ fm: front('first-order', ACCEPTED) }));
  assert.deepEqual(a.problems, []);
  assert.deepEqual(a.value.accepted, { quote: 'It works', date: '2026-12-21' });
  assert.equal(a.value.dropped, null);
  const d = readPage(page({ fm: front('first-order', '', 'Marlo, "Not now", 2026-12-22') }));
  assert.deepEqual(d.problems, []);
  assert.deepEqual(d.value.dropped, { quote: 'Not now', date: '2026-12-22' });
});

// ---- one row per milestone-page problem ----

test('a missing front-matter key is a problem', () => {
  const text = page({ fm: ['---', 'milestone: first-order', 'accepted:', '---', ''] });
  assert.deepEqual(problemsOf(text), [msg('first-order', 'front matter key "dropped" is missing')]);
});

test('an unknown front-matter key is a problem', () => {
  const text = page({ fm: ['---', 'milestone: first-order', 'accepted:', 'dropped:', 'state: now', '---', ''] });
  assert.deepEqual(problemsOf(text), [msg('first-order', 'front matter key "state" is unknown')]);
});

test('a section missing is a problem', () => {
  assert.deepEqual(problemsOf(page({ joins: [] })), [msg('first-order', 'section "Joins" is missing')]);
});

test('sections out of order are a problem', () => {
  const text = page({ proof: JOINS, joins: PROOF });
  assert.deepEqual(problemsOf(text), [msg('first-order',
    'sections are out of order (expected Path, Legs, Joins, Proof, Unknowns, Check, Result, Review)')]);
});

test('an unknown section is a problem', () => {
  const text = page({ review: [...REVIEW, '## Notes', 'Text.', ''] });
  assert.deepEqual(problemsOf(text), [msg('first-order', `unknown section "Notes" (line ${lineOf(text, '## Notes')})`)]);
});

test('a Legs table header that differs is a problem', () => {
  const legs = ['## Legs', '| Area | Leg |', '|---|---|', '| orders | Storing an order |', ''];
  assert.deepEqual(problemsOf(page({ legs })), [msg('first-order',
    `Legs: the table header (line ${lineOf(page({ legs }), '| Area | Leg |')}) is not "| Stream | Leg |"`)]);
});

test('Legs with no table is a problem', () => {
  assert.deepEqual(problemsOf(page({ legs: ['## Legs', 'Nothing yet.', ''] })), [msg('first-order', 'Legs: there is no table')]);
});

test('a stream cell that is not a stream name is a problem', () => {
  const legs = ['## Legs', '| Stream | Leg |', '|---|---|', '| Shop Front | The menu |', ''];
  const text = page({ legs });
  assert.deepEqual(problemsOf(text), [msg('first-order', `Legs: line ${lineOf(text, '| Shop Front | The menu |')}: "Shop Front" is not a stream name`)]);
});

test('accepted: yes is a problem, and so is dropped: yes', () => {
  assert.deepEqual(problemsOf(page({ fm: front('first-order', 'yes') })), [msg('first-order', 'accepted is neither empty nor a Marlo value')]);
  assert.deepEqual(problemsOf(page({ fm: front('first-order', '', 'yes') })), [msg('first-order', 'dropped is neither empty nor a Marlo value')]);
});

test('accepted and dropped both filled is a problem', () => {
  const text = page({ fm: front('first-order', ACCEPTED, 'Marlo, "Not now", 2026-12-22') });
  assert.deepEqual(problemsOf(text), [msg('first-order', 'accepted and dropped are both filled')]);
});

test('the file name pay-online.md holding milestone: first-order is a problem', () => {
  assert.deepEqual(problemsOf(PAGE, 'pay-online'), [msg('pay-online', 'front matter "milestone" is "first-order", not the file name "pay-online"')]);
});

test('none.md is a problem, since none is not a milestone id', () => {
  const text = page({ fm: front('none') });
  assert.deepEqual(problemsOf(text, 'none'), [msg('none', '"none" is not a milestone id')]);
  assert.ok(problemsOf(PAGE, 'none').includes(msg('none', '"none" is not a milestone id')));
});

// A name or value outside the id grammar gets '"<id>" is not a milestone id'. The reader's list is not
// sorted, so these rows compare the sorted lists.
const sorted = (list) => [...list].sort();
const notId = (name, id) => msg(name, `"${id}" is not a milestone id`);
const mismatch = (name, value) => msg(name, `front matter "milestone" is "${value}", not the file name "${name}"`);

test('a capital letter in the name and the value gives the id line once', () => {
  assert.deepEqual(sorted(problemsOf(page({ fm: front('First-Order') }), 'First-Order')), [notId('First-Order', 'First-Order')]);
});

test('a space in the name and the value gives the id line once', () => {
  assert.deepEqual(sorted(problemsOf(page({ fm: front('first order') }), 'first order')), [notId('first order', 'first order')]);
});

test('an empty milestone value gives the id line and the mismatch line', () => {
  const text = page({ fm: ['---', 'milestone:', 'accepted:', 'dropped:', '---', ''] });
  assert.deepEqual(sorted(problemsOf(text, 'first-order')), sorted([notId('first-order', ''), mismatch('first-order', '')]));
});

test('a zero-width space in the name and the value gives the id line once', () => {
  const id = 'first\u200border';
  assert.deepEqual(sorted(problemsOf(page({ fm: front(id) }), id)), [notId(id, id)]);
});

test('a bad value in a well-named file gives the id line and the mismatch line', () => {
  assert.deepEqual(sorted(problemsOf(page({ fm: front('First-Order') }), 'first-order')),
    sorted([notId('first-order', 'First-Order'), mismatch('first-order', 'First-Order')]));
});

// ---- the cross-file checks ----

const STREAM_NAMES = ['tea-stand', 'shop-front', 'orders'];
const streamPage = (s) => ['---', `stream: ${s}`, `summary: The ${s} stream`, 'state: proposed', 'scope_agreed:', '---', '', `# ${s}`, '',
  '## State', 'Proposed at install, 2026-12-01. Its scope waits on Marlo.', '', '## What it is', `The ${s} stream`, '',
  '## Not in this stream', '', '## Needs from other streams', '', '## In force', '', '## Features', ''].join('\n');
const topPage = (road) => ['# Tea stand', '', '## What it is', 'A website where people order tea from the stand.', '',
  ...(road ? ['## Roadmap', ...road, ''] : []),
  '## Holds for every stream', '- Money is whole pence. (specs/2026-11-20-tea-stand-design.md)', '',
  '## Streams', '| Stream | Summary | PRD |', '|---|---|---|',
  ...STREAM_NAMES.map((s) => `| ${s} | The ${s} stream | \`${CTX.streamsDir}${s}.md\` |`), '',
  "## What is Marlo's", 'Going live.', ''].join('\n');
const SPEC = 'docs/superpowers/specs/2026-11-20-tea-stand-design.md';
const baseFiles = (road, extra = {}) => ({
  [TOP]: topPage(road),
  [SPEC]: '# Spec\n',
  ...Object.fromEntries(STREAM_NAMES.map((s) => [`${CTX.streamsDir}${s}.md`, streamPage(s)])),
  ...extra,
});
const FINISHED = page({ fm: front('first-order', ACCEPTED) });
const FINISHED_LINE = (under) => `${TOP}: Roadmap: milestone "first-order" is under ${under} and its page ${DIR}first-order.md is finished`;

test('a milestone listed under Now whose page is finished is a problem', () => {
  const road = ['### Now', '- first-order: One tea', '### Next', '### Later'];
  const files = baseFiles(road, { [`${DIR}first-order.md`]: FINISHED });
  assert.deepEqual(checks.checkRecords(treeOf(files)), [FINISHED_LINE('Now')]);
});

test('a milestone listed under Next whose page is finished is a problem', () => {
  const road = ['### Now', '### Next', '- first-order: One tea', '### Later'];
  const files = baseFiles(road, { [`${DIR}first-order.md`]: FINISHED });
  assert.deepEqual(checks.checkRecords(treeOf(files)), [FINISHED_LINE('Next')]);
});

test('a dropped page under Now is finished too', () => {
  const road = ['### Now', '- first-order: One tea', '### Next', '### Later'];
  const dropped = page({ fm: front('first-order', '', 'Marlo, "Not now", 2026-12-22') });
  const files = baseFiles(road, { [`${DIR}first-order.md`]: dropped });
  assert.deepEqual(checks.checkRecords(treeOf(files)), [FINISHED_LINE('Now')]);
});

test('a page that is not finished under Now is not that problem', () => {
  const road = ['### Now', '- first-order: One tea', '### Next', '### Later'];
  const files = baseFiles(road, { [`${DIR}first-order.md`]: PAGE });
  assert.ok(!checks.checkRecords(treeOf(files)).some((p) => /is finished/.test(p)));
});

test('a principal value in a page\'s body is a problem', () => {
  const text = page({ result: ['## Result', 'Marlo, "Looks good", 2026-12-21', ''] });
  const files = baseFiles(null, { [`${DIR}first-order.md`]: text });
  const line = text.split('\n').indexOf('Marlo, "Looks good", 2026-12-21') + 1;
  assert.deepEqual(checks.checkRecords(treeOf(files)), [msg('first-order', `line ${line} has a Marlo value outside accepted and dropped`)]);
});

test('a principal value on accepted: is not a problem', () => {
  const files = baseFiles(null, { [`${DIR}first-order.md`]: FINISHED });
  assert.deepEqual(checks.checkRecords(treeOf(files)), []);
});

test('a principal value on dropped: is not a problem', () => {
  const dropped = page({ fm: front('first-order', '', 'Marlo, "Not now", 2026-12-22') });
  assert.deepEqual(checks.checkRecords(treeOf(baseFiles(null, { [`${DIR}first-order.md`]: dropped }))), []);
});

test('a principal value inside a Legs cell is a problem', () => {
  const legs = ['## Legs', '| Stream | Leg |', '|---|---|', '| orders | Marlo, "x", 2026-12-21 |', ''];
  const text = page({ legs });
  const files = baseFiles(null, { [`${DIR}first-order.md`]: text });
  assert.deepEqual(checks.checkRecords(treeOf(files)), [
    msg('first-order', `line ${lineOf(text, '| orders | Marlo, "x", 2026-12-21 |')} has a Marlo value outside accepted and dropped`)]);
});

test('a stray ## Features line on a page gets only the page\'s own problem', () => {
  const text = page({ review: [...REVIEW, '## Features', 'Some text.', ''] });
  const files = baseFiles(null, { [`${DIR}first-order.md`]: text });
  assert.deepEqual(checks.checkRecords(treeOf(files)), [
    msg('first-order', `unknown section "Features" (line ${lineOf(text, '## Features')})`)]);
});

test('a principal value under a stray ## In force section on a page is a problem', () => {
  const bullet = '- It is so. (Marlo, "ok", 2026-12-21)';
  const text = page({ review: [...REVIEW, '## In force', bullet, ''] });
  const files = baseFiles(null, { [`${DIR}first-order.md`]: text });
  assert.deepEqual(checks.checkRecords(treeOf(files)), [
    msg('first-order', `line ${lineOf(text, bullet)} has a Marlo value outside accepted and dropped`),
    msg('first-order', `unknown section "In force" (line ${lineOf(text, '## In force')})`),
  ].sort());
});

test('a CRLF page reads the same as an LF page', () => {
  const crlf = (t) => t.replace(/\n/g, '\r\n');
  assert.deepEqual(readPage(crlf(PAGE)), readPage(PAGE));
  const bad = page({ fm: front('first-order', 'yes'), legs: ['## Legs', '| Stream | Leg |', '|---|---|', '| Shop Front | x |', ''] });
  assert.deepEqual(readPage(crlf(bad)), readPage(bad));
  assert.ok(readPage(bad).problems.length >= 2);
  assert.deepEqual(readPage(crlf(FINISHED)), readPage(FINISHED));
  assert.deepEqual(checks.checkRecords(treeOf(baseFiles(null, { [`${DIR}first-order.md`]: crlf(FINISHED) }))), []);
  const body = page({ result: ['## Result', 'Marlo, "Looks good", 2026-12-21', ''] });
  const files = baseFiles(null, { [`${DIR}first-order.md`]: crlf(body) });
  assert.deepEqual(checks.checkRecords(treeOf(files)), checks.checkRecords(treeOf(baseFiles(null, { [`${DIR}first-order.md`]: body }))));
});

test('the misplaced-words line for a stream file is unchanged', () => {
  const stream = streamPage('orders').replace('## Not in this stream\n', '## Not in this stream\nMarlo, "no", 2026-12-21\n');
  const p = checks.checkRecords(treeOf(baseFiles(null, { [`${CTX.streamsDir}orders.md`]: stream })));
  assert.equal(p.length, 1, JSON.stringify(p));
  assert.match(p[0], /^docs\/product\/streams\/orders\.md: line \d+ has a Marlo value outside Holds or In force sources, scope_agreed and Live$/);
});

// ---- loadRecords ----

test('loadRecords reads milestones/*.md only', () => {
  const files = baseFiles(null, {
    [`${DIR}first-order.md`]: PAGE,
    [`${DIR}sub/pay-online.md`]: page({ fm: front('pay-online') }),
    [`${DIR}notes.txt`]: 'Some notes.\n',
  });
  const rec = records.loadRecords(treeOf(files));
  assert.equal(rec.ctx.milestonesDir, DIR);
  assert.deepEqual(rec.milestones.map((m) => m.file), [`${DIR}first-order.md`]);
  assert.equal(rec.milestones[0].milestone, 'first-order');
  assert.equal(rec.milestones[0].legs.length, 2);
  assert.deepEqual(rec.problems, []);
});

test('loadRecords lists milestones in the tree\'s list order', () => {
  const files = baseFiles(null, {
    [`${DIR}pay-online.md`]: page({ fm: front('pay-online') }),
    [`${DIR}first-order.md`]: PAGE,
  });
  const tree = treeOf(files);
  const want = tree.list(DIR).filter((f) => /^[^/]+\.md$/.test(f.slice(DIR.length)));
  assert.equal(want.length, 2);
  assert.deepEqual(records.loadRecords(tree).milestones.map((m) => m.file), want);
});

test('loadRecords gives milestones: [] without the folder and without a project', () => {
  assert.deepEqual(records.loadRecords(treeOf(baseFiles(null))).milestones, []);
  assert.deepEqual(records.loadRecords(overlay(NOTHING, new Map())).milestones, []);
});

// ---- as before ----

test('a project without the folder reads as before', () => {
  assert.deepEqual(checks.checkRecords(treeOf(baseFiles(null))), []);
  const files = baseFiles(null);
  delete files[`${CTX.streamsDir}orders.md`];
  assert.deepEqual(checks.checkRecords(treeOf(files)), [
    `${TOP}: stream "orders" has no file ${CTX.streamsDir}orders.md`,
  ]);
});

// ---- the template ----

test('the template renders and reads', () => {
  const text = fs.readFileSync(new URL('../../templates/records/milestone.md', import.meta.url), 'utf8');
  const r = pages.renderTemplate(text, { milestone: 'first-order', title: 'A customer orders one tea and Marlo sees the order' }, 'milestone.md');
  assert.deepEqual(r.problems, []);
  const read = readPage(r.value);
  assert.deepEqual(read.problems, []);
  assert.equal(read.value.milestone, 'first-order');
  assert.equal(read.value.title, 'A customer orders one tea and Marlo sees the order');
  assert.equal(read.value.accepted, null);
  assert.equal(read.value.dropped, null);
});
