// Planning records: the top page's two optional sections, Destination and Roadmap,
// and the three word limits. Local helpers only. The modules are imported as namespaces so a missing
// export fails its own row and not the whole file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import * as records from '../lib/records.mjs';
import * as checks from '../lib/checks.mjs';
import { CTX, withProject } from './fixture.mjs';

const TOP = CTX.top;
const NOTHING = { list: () => [], read: () => null };
const treeOf = (files) => overlay(NOTHING, new Map(Object.entries(withProject(files))));

const readTop = (text) => records.readTopPage(text, CTX);
const problemsOf = (text) => readTop(text).problems;
const only = (text, re) => {
  const p = problemsOf(text);
  assert.equal(p.length, 1, JSON.stringify(p));
  assert.match(p[0], re);
};

const WHAT = ['## What it is', 'A website where people order tea from the stand.', ''];
const HOLDS = ['## Holds for every stream', '- Money is whole pence. (specs/2026-11-20-tea-stand-design.md)', ''];
const STREAMS = ['## Streams', '| Stream | Summary | PRD |', '|---|---|---|', '| tea-stand | Tea | `docs/product/streams/tea-stand.md` |', ''];
const MARLO = ["## What is Marlo's", 'Going live.', ''];
const DEST = ['## Destination', 'A regular can order and pay from their phone and collect without queuing.',
  'Marlo sees every order as it arrives and knows the day\'s takings.', 'It never stores card details itself.', ''];
const ROAD = ['## Roadmap', '### Now', '- first-order: A customer orders one tea and Marlo sees the order', '### Next',
  '- pay-online: Paying online', '### Later', '- A loyalty card', '- A second stand', ''];

const join = (...parts) => ['# Tea stand', '', ...parts.flat()].join('\n');
const FULL = join(WHAT, DEST, ROAD, HOLDS, STREAMS, MARLO);
const PLAIN = join(WHAT, HOLDS, STREAMS, MARLO);
const lineOf = (text, s) => text.split('\n').indexOf(s) + 1;

test('a top page without the sections reads as before', () => {
  const r = readTop(PLAIN);
  assert.deepEqual(r.problems, []);
  assert.equal(r.value.destination, null);
  assert.equal(r.value.roadmap, null);
  assert.deepEqual(r.value.sections, ['What it is', 'Holds for every stream', 'Streams', "What is Marlo's"]);
  assert.equal(r.value.destinationWords, 0);
  assert.equal(r.value.roadmapWords, 0);
});

test('the 6.1 example reads', () => {
  const r = readTop(FULL);
  assert.deepEqual(r.problems, []);
  assert.equal(r.value.destination, DEST.slice(1, 4).join('\n'));
  const road = r.value.roadmap;
  assert.deepEqual(road.now, [{
    id: 'first-order',
    title: 'A customer orders one tea and Marlo sees the order',
    text: 'first-order: A customer orders one tea and Marlo sees the order',
    line: lineOf(FULL, '- first-order: A customer orders one tea and Marlo sees the order'),
  }]);
  assert.equal(road.next.length, 1);
  assert.equal(road.next[0].id, 'pay-online');
  assert.equal(road.next[0].title, 'Paying online');
  assert.deepEqual(road.later, ['A loyalty card', 'A second stand']);
  assert.deepEqual(r.value.sections, ['What it is', 'Destination', 'Roadmap', 'Holds for every stream', 'Streams', "What is Marlo's"]);
});

test('order: Destination after Roadmap gives out of order', () => {
  const p = problemsOf(join(WHAT, ROAD, DEST, HOLDS, STREAMS, MARLO));
  assert.equal(p.length, 1, JSON.stringify(p));
  assert.equal(p[0], `${TOP}: sections are out of order (expected What it is, Destination, Roadmap, Holds for every stream, Streams, What is Marlo's)`);
});

test('order: Roadmap after Holds gives out of order', () => {
  const p = problemsOf(join(WHAT, DEST, HOLDS, ROAD, STREAMS, MARLO));
  assert.equal(p.length, 1, JSON.stringify(p));
  assert.match(p[0], /sections are out of order \(expected What it is, Destination, Roadmap, Holds for every stream, Streams, What is Marlo's\)$/);
});

test('with only one new section the expected list holds that one alone', () => {
  const p = problemsOf(join(WHAT, HOLDS, DEST, STREAMS, MARLO));
  assert.equal(p.length, 1, JSON.stringify(p));
  assert.equal(p[0], `${TOP}: sections are out of order (expected What it is, Destination, Holds for every stream, Streams, What is Marlo's)`);
  const q = problemsOf(join(WHAT, HOLDS, ROAD, STREAMS, MARLO));
  assert.equal(q.length, 1, JSON.stringify(q));
  assert.equal(q[0], `${TOP}: sections are out of order (expected What it is, Roadmap, Holds for every stream, Streams, What is Marlo's)`);
});

test('a page with neither new section keeps today\'s messages, byte for byte', () => {
  const swapped = problemsOf(join(HOLDS, WHAT, STREAMS, MARLO));
  assert.deepEqual(swapped, [`${TOP}: sections are out of order (expected What it is, Holds for every stream, Streams, What is Marlo's)`]);
  const missing = problemsOf(join(WHAT, STREAMS, MARLO));
  assert.deepEqual(missing, [`${TOP}: section "Holds for every stream" is missing`]);
});

test('a Destination or Roadmap named twice is a problem', () => {
  assert.ok(problemsOf(join(WHAT, DEST, DEST, ROAD, HOLDS, STREAMS, MARLO)).some((s) => s === `${TOP}: section "Destination" appears more than once`));
  assert.ok(problemsOf(join(WHAT, DEST, ROAD, ROAD, HOLDS, STREAMS, MARLO)).some((s) => s === `${TOP}: section "Roadmap" appears more than once`));
});

// ---- the Roadmap reader ----

const withRoad = (...lines) => join(WHAT, ['## Roadmap', ...lines, ''], HOLDS, STREAMS, MARLO);
const SUBS_LINE = `${TOP}: Roadmap: the sub-headings must be ### Now, ### Next, ### Later, each once, in that order`;

test('Roadmap: a missing ### Later', () => {
  const text = withRoad('### Now', '- first-order: One tea', '### Next', '- pay-online: Paying online');
  assert.deepEqual(problemsOf(text), [SUBS_LINE]);
});

test('Roadmap: ### Next before ### Now', () => {
  const text = withRoad('### Next', '- pay-online: Paying online', '### Now', '- first-order: One tea', '### Later', '- A loyalty card');
  assert.deepEqual(problemsOf(text), [SUBS_LINE]);
});

test('Roadmap: a heading with nothing under it', () => {
  assert.deepEqual(problemsOf(withRoad()), [SUBS_LINE]);
});

test('Roadmap: an unknown ### Soon sub-heading', () => {
  assert.deepEqual(problemsOf(withRoad('### Now', '### Next', '### Later', '### Soon')), [SUBS_LINE]);
});

test('Roadmap: a bare - under Now and under Next', () => {
  const now = withRoad('### Now', '-', '### Next', '### Later', '- A loyalty card');
  assert.deepEqual(problemsOf(now), [`${TOP}: Roadmap: Now: line ${lineOf(now, '-')} is not "- <id>: <title>"`]);
  const next = withRoad('### Now', '### Next', '-', '### Later', '- A loyalty card');
  assert.deepEqual(problemsOf(next), [`${TOP}: Roadmap: Next: line ${lineOf(next, '-')} is not "- <id>: <title>"`]);
});

test('readTopPage on a CRLF page gives the same value and problems as on LF', () => {
  const crlf = (t) => t.replace(/\n/g, '\r\n');
  assert.deepEqual(readTop(crlf(FULL)), readTop(FULL));
  const bad = withRoad('Some words first.', '### Now', '-', '### Next', '### Later', '- ');
  assert.deepEqual(readTop(crlf(bad)), readTop(bad));
  assert.ok(readTop(bad).problems.length >= 3);
});

test('a records load with no top page gives the full top value', () => {
  const top = records.loadRecords(treeOf({})).top;
  assert.equal(top.destination, null);
  assert.equal(top.roadmap, null);
  assert.equal(top.destinationWords, 0);
  assert.equal(top.roadmapWords, 0);
});

test('Roadmap: text before ### Now', () => {
  const text = withRoad('Some words first.', '### Now', '- first-order: One tea', '### Next', '### Later', '- A loyalty card');
  only(text, new RegExp(`^${TOP}: Roadmap: line ${lineOf(text, 'Some words first.')} is not under ### Now, ### Next or ### Later$`));
});

test('Roadmap: a line that is not a bullet', () => {
  const text = withRoad('### Now', '- first-order: One tea', '### Next', 'pay-online: Paying online', '### Later', '- A loyalty card');
  only(text, new RegExp(`^${TOP}: Roadmap: line ${lineOf(text, 'pay-online: Paying online')} is not a "- " bullet$`));
});

test('Roadmap: a bullet in Now with no title', () => {
  const text = withRoad('### Now', '- first-order', '### Next', '### Later', '- A loyalty card');
  only(text, new RegExp(`^${TOP}: Roadmap: Now: line ${lineOf(text, '- first-order')} is not "- <id>: <title>"$`));
});

test('Roadmap: a bullet in Next with an empty title', () => {
  const text = withRoad('### Now', '### Next', '- pay-online:', '### Later', '- A loyalty card');
  only(text, new RegExp(`^${TOP}: Roadmap: Next: line ${lineOf(text, '- pay-online:')} is not "- <id>: <title>"$`));
});

test('Roadmap: an empty Later bullet', () => {
  const text = withRoad('### Now', '### Next', '### Later', '- ');
  assert.deepEqual(problemsOf(text), [`${TOP}: Roadmap: Later: line ${lineOf(text, '- ')} is empty`]);
});

test('Roadmap: two lines under Now', () => {
  const text = withRoad('### Now', '- first-order: One tea', '- pay-online: Paying online', '### Next', '### Later', '- A loyalty card');
  only(text, new RegExp(`^${TOP}: Roadmap: Now holds more than one milestone$`));
});

test('Roadmap: an id twice across Now and Next', () => {
  const text = withRoad('### Now', '- first-order: One tea', '### Next', '- first-order: Again', '### Later', '- A loyalty card');
  only(text, new RegExp(`^${TOP}: Roadmap: milestone "first-order" is listed more than once$`));
});

test('Roadmap: none is not a milestone id', () => {
  const text = withRoad('### Now', '- none: x', '### Next', '### Later', '- A loyalty card');
  only(text, new RegExp(`^${TOP}: Roadmap: "none" is not a milestone id$`));
});

test('a fenced ## Roadmap is not a section', () => {
  const fenced = join(['## What it is', 'Shown as an example:', '```', '## Roadmap', '### Now', '- not-real: Not a milestone', '```', ''], HOLDS, STREAMS, MARLO);
  const r = readTop(fenced);
  assert.deepEqual(r.problems, []);
  assert.equal(r.value.roadmap, null);
  assert.equal(r.value.roadmapWords, 0);
  assert.ok(!r.value.sections.includes('Roadmap'));
  assert.equal(records.planSections(fenced).roadmap, '');
});

// ---- planSections ----

test('planSections: an absent section is the empty string', () => {
  const s = records.planSections(PLAIN);
  assert.equal(s.destination, '');
  assert.equal(s.roadmap, '');
  assert.equal(s.rest, PLAIN);
  assert.equal(records.countWords(s.rest), records.countWords(PLAIN));
  const onlyDest = records.planSections(join(WHAT, DEST, HOLDS, STREAMS, MARLO));
  assert.equal(onlyDest.roadmap, '');
  assert.notEqual(onlyDest.destination, '');
});

test('planSections: a present section runs from its heading through the line before the next ## heading', () => {
  const s = records.planSections(FULL);
  assert.equal(s.destination, DEST.join('\n'));
  assert.equal(s.roadmap, ROAD.join('\n'));
  const rest = s.rest.split('\n');
  for (const line of [...DEST.slice(0, -1), ...ROAD.slice(0, -1)]) assert.ok(!rest.includes(line), `rest holds "${line}"`);
  for (const line of [...WHAT.slice(0, -1), ...HOLDS.slice(0, -1), ...STREAMS.slice(0, -1), ...MARLO.slice(0, -1)]) {
    assert.ok(rest.includes(line), `rest lost "${line}"`);
  }
});

test('planSections: CRLF input gives the same three texts with the carriage returns kept', () => {
  const lf = records.planSections(FULL);
  const crlf = records.planSections(FULL.replace(/\n/g, '\r\n'));
  // The blank line that closes a section is "\r" here, so each text ends with it.
  assert.equal(crlf.destination, lf.destination.replace(/\n/g, '\r\n') + '\r');
  assert.equal(crlf.roadmap, lf.roadmap.replace(/\n/g, '\r\n') + '\r');
  assert.equal(crlf.rest, lf.rest.replace(/\n/g, '\r\n'));
});

test('planSections: a section named twice is cut twice and joined', () => {
  const twice = join(WHAT, DEST, ['## Destination', 'Second copy.', ''], HOLDS, STREAMS, MARLO);
  const s = records.planSections(twice);
  assert.ok(s.destination.includes('A regular can order') && s.destination.includes('Second copy.'));
  assert.ok(!s.rest.includes('Second copy.'));
  assert.ok(problemsOf(twice).some((p) => p === `${TOP}: section "Destination" appears more than once`));
});

// ---- the limits ----

test('the three limits are exported', () => {
  assert.equal(checks.WORD_LIMIT, 800);
  assert.equal(checks.DESTINATION_LIMIT, 100);
  assert.equal(checks.ROADMAP_LIMIT, 200);
});

const STREAM_FILE = `---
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

## Features
`;
const check = (top) => checks.checkRecords(treeOf({ [TOP]: top, 'docs/product/streams/tea-stand.md': STREAM_FILE }));
const words = (n) => Array.from({ length: n }, () => 'w').join(' ');

// A page whose "What it is" holds `pad` filler words besides the fixed lines.
const pageWith = ({ pad = 0, dest = null, road = null }) => join(
  ['## What it is', 'Tea.', ...(pad ? [words(pad)] : []), ''],
  dest ? ['## Destination', ...dest, ''] : [],
  road ? ['## Roadmap', ...road, ''] : [],
  HOLDS, STREAMS, MARLO,
);
const REST_BASE = records.countWords(pageWith({}));

test('the baseline page has no problems', () => {
  assert.deepEqual(check(pageWith({})), []);
});

test('the page limit is counted without the two sections', () => {
  const sections = { dest: [words(100)], road: ['### Now', '### Next', '### Later', `- ${words(193)}`] };
  const at800 = pageWith({ pad: 800 - REST_BASE, ...sections });
  assert.equal(records.planSections(at800).rest.split(/\s+/).filter(Boolean).length, 800);
  assert.deepEqual(check(at800), []);
  assert.deepEqual(check(pageWith({ pad: 801 - REST_BASE, ...sections })), [`${TOP}: has 801 words; the limit is 800`]);
  // The whole text is far past 800 only because of the sections.
  assert.ok(records.countWords(pageWith({ pad: 700 - REST_BASE, ...sections })) > 800);
  assert.deepEqual(check(pageWith({ pad: 700 - REST_BASE, ...sections })), []);
});

test('the destination limit', () => {
  assert.deepEqual(check(pageWith({ dest: [words(100)] })), []);
  assert.deepEqual(check(pageWith({ dest: [words(101)] })), [`${TOP}: Destination has 101 words; the limit is 100`]);
});

const roadOf = (total) => {
  const fixed = ['### Now', '### Next', '### Later'];
  const base = records.countWords([...fixed, '- '].join('\n'));
  return [...fixed, `- ${words(total - base)}`];
};

test('the roadmap limit, sub-headings counted', () => {
  const at200 = roadOf(200);
  assert.equal(records.countWords(at200.join('\n')), 200);
  assert.deepEqual(check(pageWith({ road: at200 })), []);
  assert.deepEqual(check(pageWith({ road: roadOf(201) })), [`${TOP}: Roadmap has 201 words; the limit is 200`]);
});

test('a page without the sections counts as today', () => {
  const r = readTop(PLAIN);
  assert.equal(r.value.words, records.countWords(PLAIN));
  const s = readTop(FULL).value;
  assert.equal(s.words, records.countWords(records.planSections(FULL).rest));
  assert.equal(s.destinationWords, records.countWords(DEST.slice(1).join('\n')));
  assert.equal(s.roadmapWords, records.countWords(ROAD.slice(1).join('\n')));
});
