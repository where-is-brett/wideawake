// Planning records: the cover rule, part 2. A plan turn settles the first scope
// of the streams it names; a milestone's accepted and dropped lines are covered by `accept <id>` and
// `drop <id>`; finishing a milestone moves the roadmap with it; a move of the records' place reads
// both places. Unit rows on trees first (the words fixture), then rows through `land pages`. Local
// helpers only; the landing kit is used as it stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { principalChanges, coverage } from '../lib/words.mjs';
import { ruleWords } from '../lib/gate.mjs';
import { CARRIED_YAML, WCTX, RULE_BLOCK } from './words-fixture.mjs';
import {
  makeRepo, write, succeeds, refuses, show, stream as kitStream,
} from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const P = 'docs/product/platform.md';
const S = 'wideawake.yaml';
const SP = (name) => `docs/product/streams/${name}.md`;
const B = (name) => `docs/product/briefs/${name}.md`;
const M = (id) => `docs/product/milestones/${id}.md`;
const PLAN = 'tea-stand-roadmap';
const ASKED = '2026-11-21';
const DATE = '2026-11-27';
const Q = 'go ahead';

// ---- the records ----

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
const DEL = 'delivery: A rider brings the tea';
const road = ({ now = [], next = [], later = ['Deliveries'] } = {}) => {
  const list = (xs) => xs.map((x) => `- ${x}\n`).join('');
  return `## Roadmap\n### Now\n${list(now)}### Next\n${list(next)}### Later\n${list(later)}\n`;
};
const DEST1 = '## Destination\nA regular orders and pays from their phone.\n\n';
const DEST2 = '## Destination\nA regular orders, pays and collects without queuing.\n\n';

const top = ({ dest = DEST1, road: r = road({ now: [FO], next: [PO] }) } = {}) => `# Top page

## What it is
A product.

${dest}${r}## Holds for every stream
- Money is whole pence. (specs/2026-11-26-x.md)

## Streams
| Stream | Summary | PRD |
|---|---|---|
| tea-stand | Tea | docs/product/streams/tea-stand.md |

## What is Marlo's
Going live.
`;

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

const turnText = (n, { needs = 'Marlo', answer = '', asked = ASKED, settles = null } = {}) => `### T${n}: Question ${n}?
- Needs: ${needs}
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: ${asked}
${settles === null ? '' : `- Settles: ${settles}\n`}- Answer: ${answer}
`;
const ansLine = (q = Q, d = DATE) => `Marlo, "${q}", ${d}`;

const briefHead = (name, kind) => `---
brief: ${name}
kind: ${kind}
stream: ${kind === 'plan' ? '' : 'tea-stand'}
feature: ${kind === 'piece' ? 'orders' : ''}
piece: ${kind === 'piece' ? name : ''}
state: open
updated: 2026-11-21
---
# ${name}

## Where this sits
Here.

## What it is for
Something.

## Turns

`;
const otherBrief = (name, kind, turns) => `${briefHead(name, kind)}${turns.join('\n')}`;
const planBrief = (turns, name = PLAN) => otherBrief(name, 'plan', turns);

// main before a landing: three streams (only tea-stand has a scope), two prepared milestone pages.
const world = (files = {}) => tree({
  [P]: top(),
  [S]: CARRIED_YAML(),
  [SP('tea-stand')]: streamOf('tea-stand', OLDSCOPE),
  [SP('shop-front')]: streamOf('shop-front'),
  [SP('orders')]: streamOf('orders'),
  [M('first-order')]: pageText('first-order'),
  [M('pay-online')]: pageText('pay-online'),
  ...files,
});
const trailer = (brief, n, q = Q, d = DATE) => ({ key: 'Principal-words', value: `${brief}#T${n}: "${q}" (${d})` });

const run = (b, a, trailers) => {
  const cs = principalChanges(b, a);
  return { cs, ...coverage(cs, trailers, a, [], WCTX) };
};
const kindsOf = (cs) => cs.map((c) => c.kind);
const ofKind = (cs, ...kinds) => cs.filter((c) => kinds.includes(c.kind));
const sorted = (cs) => kindsOf(cs).sort();

// One plan turn on main naming `settles`, answered in the landing; the roadmap and pages move from
// `roadB` to `roadA`, and the pages of `pagesA` change.
const landing = ({ settles, roadB, roadA, pagesB = {}, pagesA = {}, trailers }) => {
  const b = world({ [P]: top({ road: roadB }), ...pagesB, [B(PLAN)]: planBrief([turnText(1, { settles })]) });
  const a = change(b, {
    [P]: top({ road: roadA }),
    ...pagesA,
    [B(PLAN)]: planBrief([turnText(1, { settles, answer: ansLine() })]),
  });
  return { b, a, ...run(b, a, trailers ?? [trailer(PLAN, 1)]) };
};

const ROAD_BEFORE = road({ now: [FO], next: [PO] });
const ACCEPTED = ansLine();

// The landings that finish first-order (under Now, pay-online first under Next) and drop it, whole.
// Each refusal row below changes one thing in one of them, and checks that the whole one lands.
const finishWhole = () => landing({
  settles: 'accept first-order',
  roadB: ROAD_BEFORE,
  roadA: road({ now: [PO] }),
  pagesA: { [M('first-order')]: pageText('first-order', { accepted: ACCEPTED }) },
});
const dropNowWhole = () => landing({
  settles: 'drop first-order',
  roadB: road({ now: [FO], next: [PO, DEL] }),
  roadA: road({ now: [PO], next: [DEL] }),
  pagesA: { [M('first-order')]: pageText('first-order', { dropped: ACCEPTED }) },
});

// ---- finishing a milestone ----

test('one answer finishes a milestone', () => {
  const r = landing({
    settles: 'accept first-order',
    roadB: ROAD_BEFORE,
    roadA: road({ now: [PO] }),
    pagesA: { [M('first-order')]: pageText('first-order', { accepted: ACCEPTED }) },
  });
  const acc = ofKind(r.cs, 'accepted');
  assert.equal(acc.length, 1, JSON.stringify(kindsOf(r.cs)));
  assert.equal(acc[0].where, M('first-order'));
  assert.equal(acc[0].id, 'first-order');
  assert.equal(acc[0].quote, Q);
  assert.equal(acc[0].date, DATE);
  assert.equal(acc[0].wasEmpty, true);
  assert.equal(acc[0].placed, true);
  assert.equal(acc[0].settles, 'accept first-order');
  const rm = ofKind(r.cs, 'roadmap');
  assert.equal(rm.length, 1, JSON.stringify(kindsOf(r.cs)));
  assert.deepEqual(rm[0].finishing, { settles: 'accept first-order', quote: Q, date: DATE });
  assert.equal(kindsOf(r.cs).includes('top-page'), false);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
});

test('finishing is refused when the line is not filled in the same landing', () => {
  assert.deepEqual(finishWhole().uncovered, [], 'the whole landing lands');
  const r = landing({ settles: 'accept first-order', roadB: ROAD_BEFORE, roadA: road({ now: [PO] }) });
  assert.deepEqual(kindsOf(r.uncovered), ['roadmap']);
  assert.equal(ofKind(r.cs, 'roadmap')[0].finishing, undefined);
});

test('finishing is refused when the milestone was not under Now', () => {
  const r = landing({
    settles: 'accept first-order',
    roadB: road({ now: [PO], next: [FO] }),
    roadA: road({ now: [PO] }),
    pagesA: { [M('first-order')]: pageText('first-order', { accepted: ACCEPTED }) },
  });
  const acc = ofKind(r.cs, 'accepted');
  assert.equal(acc.length, 1);
  assert.equal(acc[0].placed, false);
  assert.ok(kindsOf(r.uncovered).includes('accepted'), JSON.stringify(kindsOf(r.uncovered)));
});

test('finishing is refused when a milestone not on the roadmap at all is accepted', () => {
  const r = landing({
    settles: 'accept first-order',
    roadB: road({ now: [PO] }),
    roadA: road({ now: [PO] }),
    pagesA: { [M('first-order')]: pageText('first-order', { accepted: ACCEPTED }) },
  });
  assert.equal(ofKind(r.cs, 'accepted')[0].placed, false);
  assert.deepEqual(kindsOf(r.uncovered), ['accepted']);
});

test('finishing is refused when another roadmap line also differs', () => {
  const r = landing({
    settles: 'accept first-order',
    roadB: ROAD_BEFORE,
    roadA: road({ now: [PO], later: ['Deliveries', 'Gift cards'] }),
    pagesA: { [M('first-order')]: pageText('first-order', { accepted: ACCEPTED }) },
  });
  assert.equal(ofKind(r.cs, 'accepted').length, 1);
  assert.deepEqual(kindsOf(r.uncovered), ['roadmap']);
  assert.equal(ofKind(r.cs, 'roadmap')[0].finishing, undefined);
});

test('finishing is refused when the moved line\'s title changes', () => {
  assert.deepEqual(finishWhole().uncovered, [], 'the whole landing lands');
  const r = landing({
    settles: 'accept first-order',
    roadB: ROAD_BEFORE,
    roadA: road({ now: ['pay-online: A customer pays online, with a card'] }),
    pagesA: { [M('first-order')]: pageText('first-order', { accepted: ACCEPTED }) },
  });
  assert.deepEqual(kindsOf(r.uncovered), ['roadmap']);
});

test('finishing is refused when the first Next does not move to Now', () => {
  assert.deepEqual(finishWhole().uncovered, [], 'the whole landing lands');
  const r = landing({
    settles: 'accept first-order',
    roadB: ROAD_BEFORE,
    roadA: road({ next: [PO] }),
    pagesA: { [M('first-order')]: pageText('first-order', { accepted: ACCEPTED }) },
  });
  assert.deepEqual(kindsOf(r.uncovered), ['roadmap']);
});

test('finishing is refused when accept is used to fill dropped', () => {
  const r = landing({
    settles: 'accept first-order',
    roadB: ROAD_BEFORE,
    roadA: road({ now: [PO] }),
    pagesA: { [M('first-order')]: pageText('first-order', { dropped: ACCEPTED }) },
  });
  const dr = ofKind(r.cs, 'dropped');
  assert.equal(dr.length, 1);
  assert.equal(dr[0].settles, 'drop first-order');
  assert.ok(kindsOf(r.uncovered).includes('dropped'), JSON.stringify(kindsOf(r.uncovered)));
});

test('finishing is refused when drop is used to fill accepted', () => {
  const r = landing({
    settles: 'drop first-order',
    roadB: ROAD_BEFORE,
    roadA: road({ now: [PO] }),
    pagesA: { [M('first-order')]: pageText('first-order', { accepted: ACCEPTED }) },
  });
  assert.ok(kindsOf(r.uncovered).includes('accepted'), JSON.stringify(kindsOf(r.uncovered)));
});

test('two milestones filled in one landing without roadmap named', () => {
  // each page carries the words of its own turn
  const both = {
    [M('first-order')]: pageText('first-order', { accepted: ansLine('go 1') }),
    [M('pay-online')]: pageText('pay-online', { dropped: ansLine('go 2') }),
  };
  const turns = (withRoadmap) => {
    const ts = [turnText(1, { settles: 'accept first-order' }), turnText(2, { settles: 'drop pay-online' })];
    if (withRoadmap) ts.push(turnText(3, { settles: 'roadmap' }));
    return ts;
  };
  const answered = (withRoadmap) => turns(withRoadmap).map((t, i) => turnText(i + 1, {
    settles: ['accept first-order', 'drop pay-online', 'roadmap'][i],
    answer: ansLine(`go ${i + 1}`),
  }));
  const trailers = (withRoadmap) => [1, 2, 3].slice(0, withRoadmap ? 3 : 2).map((n) => trailer(PLAN, n, `go ${n}`));
  for (const withRoadmap of [false, true]) {
    const b = world({ [B(PLAN)]: planBrief(turns(withRoadmap)) });
    const a = change(b, { [P]: top({ road: road() }), ...both, [B(PLAN)]: planBrief(answered(withRoadmap)) });
    const cs = principalChanges(b, a);
    // each page, with its own words
    const r = { cs, ...coverage(cs, trailers(withRoadmap), a, [], WCTX) };
    assert.deepEqual(sorted(ofKind(r.cs, 'accepted', 'dropped')), ['accepted', 'dropped']);
    if (withRoadmap) assert.deepEqual(r.uncovered, [], `roadmap named: ${JSON.stringify(kindsOf(r.uncovered))}`);
    else assert.deepEqual(kindsOf(r.uncovered), ['roadmap'], 'roadmap not named');
  }
});

// ---- drop ----

test('drop of a Next milestone removes only its line', () => {
  const r = landing({
    settles: 'drop pay-online',
    roadB: ROAD_BEFORE,
    roadA: road({ now: [FO] }),
    pagesA: { [M('pay-online')]: pageText('pay-online', { dropped: ACCEPTED }) },
  });
  const dr = ofKind(r.cs, 'dropped');
  assert.equal(dr.length, 1);
  assert.equal(dr[0].where, M('pay-online'));
  assert.equal(dr[0].id, 'pay-online');
  assert.equal(dr[0].wasEmpty, true);
  assert.equal(dr[0].placed, true);
  assert.equal(dr[0].settles, 'drop pay-online');
  assert.deepEqual(ofKind(r.cs, 'roadmap')[0].finishing, { settles: 'drop pay-online', quote: Q, date: DATE });
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
});

test('drop of the Now milestone moves the first Next', () => {
  const r = landing({
    settles: 'drop first-order',
    roadB: road({ now: [FO], next: [PO, DEL] }),
    roadA: road({ now: [PO], next: [DEL] }),
    pagesA: { [M('first-order')]: pageText('first-order', { dropped: ACCEPTED }) },
  });
  assert.equal(ofKind(r.cs, 'dropped').length, 1);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
});

test('drop of the Now milestone is refused when the first Next does not move', () => {
  assert.deepEqual(dropNowWhole().uncovered, [], 'the whole landing lands');
  const r = landing({
    settles: 'drop first-order',
    roadB: road({ now: [FO], next: [PO, DEL] }),
    roadA: road({ next: [PO, DEL] }),
    pagesA: { [M('first-order')]: pageText('first-order', { dropped: ACCEPTED }) },
  });
  assert.deepEqual(kindsOf(r.uncovered), ['roadmap']);
});

test('drop of a milestone that is on no roadmap line is refused', () => {
  const r = landing({
    settles: 'drop loyalty',
    roadB: ROAD_BEFORE,
    roadA: ROAD_BEFORE,
    pagesB: { [M('loyalty')]: pageText('loyalty') },
    pagesA: { [M('loyalty')]: pageText('loyalty', { dropped: ACCEPTED }) },
  });
  const dr = ofKind(r.cs, 'dropped');
  assert.equal(dr.length, 1);
  assert.equal(dr[0].placed, false);
  assert.deepEqual(kindsOf(r.uncovered), ['dropped']);
});

// ---- the words in the line ----

test('accepted holding other words than the turn\'s is refused', () => {
  const finishWith = (line) => landing({
    settles: 'accept first-order',
    roadB: ROAD_BEFORE,
    roadA: road({ now: [PO] }),
    pagesA: { [M('first-order')]: pageText('first-order', { accepted: line }) },
  });
  // positive control: the line carries the turn's words
  assert.deepEqual(finishWith(ansLine()).uncovered, []);
  // other quote, other date
  for (const line of [ansLine('it works'), ansLine(Q, '2026-11-28')]) {
    const r = finishWith(line);
    assert.ok(kindsOf(r.uncovered).includes('accepted'), `${line}: ${JSON.stringify(kindsOf(r.uncovered))}`);
  }
});

test('dropped holding other words than the turn\'s is refused', () => {
  const dropWith = (line) => landing({
    settles: 'drop pay-online',
    roadB: ROAD_BEFORE,
    roadA: road({ now: [FO] }),
    pagesA: { [M('pay-online')]: pageText('pay-online', { dropped: line }) },
  });
  assert.deepEqual(dropWith(ansLine()).uncovered, []);
  for (const line of [ansLine('not now'), ansLine(Q, '2026-11-28')]) {
    const r = dropWith(line);
    assert.ok(kindsOf(r.uncovered).includes('dropped'), `${line}: ${JSON.stringify(kindsOf(r.uncovered))}`);
  }
});

test('a plan brief turn written and answered in one landing does not cover an accepted line', () => {
  const b = world({ [P]: top({ road: ROAD_BEFORE }) });
  const a = change(b, {
    [P]: top({ road: road({ now: [PO] }) }),
    [M('first-order')]: pageText('first-order', { accepted: ACCEPTED }),
    [B(PLAN)]: planBrief([turnText(1, { settles: 'accept first-order', answer: ansLine() })]),
  });
  const r = run(b, a, [trailer(PLAN, 1)]);
  assert.ok(kindsOf(r.uncovered).includes('accepted'), JSON.stringify(kindsOf(r.uncovered)));
});

test('a piece turn answered in the landing does not cover an accepted line', () => {
  const b = world({ [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1)]) });
  const a = change(b, {
    [M('first-order')]: pageText('first-order', { accepted: ACCEPTED }),
    [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1, { answer: ansLine() })]),
  });
  const r = run(b, a, [trailer('order-form', 1)]);
  assert.deepEqual(kindsOf(r.uncovered), ['accepted']);
});

// ---- old words ----

for (const held of ['accepted', 'dropped']) {
  test(`old words: a ${held} value on main copied as a new answer settles nothing`, () => {
    const OLD = ansLine('it works', '2026-11-25');
    const settles = held === 'accepted' ? 'accept pay-online' : 'drop pay-online';
    const roadB = road({ now: [PO], next: [DEL] });
    const roadA = road({ now: [DEL] });
    const finished = { [M('first-order')]: pageText('first-order', { [held]: OLD }) };
    const attempt = (words, q, d) => {
      const b = world({ [P]: top({ road: roadB }), ...finished, [B(PLAN)]: planBrief([turnText(1, { settles })]) });
      const a = change(b, {
        [P]: top({ road: roadA }),
        [M('pay-online')]: pageText('pay-online', { [held]: words }),
        [B(PLAN)]: planBrief([turnText(1, { settles, answer: words })]),
      });
      return run(b, a, [trailer(PLAN, 1, q, d)]);
    };
    // control: fresh words land
    const fresh = attempt(ansLine(), Q, DATE);
    assert.equal(ofKind(fresh.cs, held).length, 1, JSON.stringify(kindsOf(fresh.cs)));
    assert.deepEqual(fresh.uncovered, [], 'fresh words');
    // the words already on main as the other milestone's line
    const old = attempt(OLD, 'it works', '2026-11-25');
    assert.equal(ofKind(old.cs, held).length, 1, JSON.stringify(kindsOf(old.cs)));
    assert.ok(kindsOf(old.uncovered).includes(held), `old words: ${JSON.stringify(kindsOf(old.uncovered))}`);
  });
}

// ---- blanking, deleting, renaming a finished page ----

const EVERY = 'destination, roadmap, scope tea-stand, scope shop-front, accept first-order, drop first-order, accept pay-online, drop pay-online';
const FINISHED = ansLine('it works', '2026-11-25');
const everyTrailer = () => [trailer(PLAN, 1), trailer('order-form', 1, 'okay', '2026-11-26')];
const everyWorld = (line) => world({
  [P]: top({ road: road({ now: [PO], next: [DEL] }) }),
  [M('first-order')]: pageText('first-order', { [line]: FINISHED }),
  [B(PLAN)]: planBrief([turnText(1, { settles: EVERY })]),
  [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1)]),
});
const everyAnswers = () => ({
  [B(PLAN)]: planBrief([turnText(1, { settles: EVERY, answer: ansLine() })]),
  [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1, { answer: ansLine('okay', '2026-11-26') })]),
});

for (const line of ['accepted', 'dropped']) {
  const mine = (cs) => ofKind(cs, 'accepted', 'dropped');
  const refusedAll = (r) => {
    assert.ok(mine(r.cs).length >= 1, JSON.stringify(kindsOf(r.cs)));
    assert.equal(mine(r.uncovered).length, mine(r.cs).length, `every ${line} change stays uncovered: ${JSON.stringify(kindsOf(r.uncovered))}`);
  };

  test(`blanking a filled ${line} line is refused with every trailer`, () => {
    const b = everyWorld(line);
    const a = change(b, { [M('first-order')]: pageText('first-order'), ...everyAnswers() });
    const r = run(b, a, everyTrailer());
    refusedAll(r);
    assert.equal(mine(r.cs)[0].quote, undefined);
  });

  test(`deleting a finished page (${line}) is refused with every trailer`, () => {
    const b = everyWorld(line);
    const a = change(b, { [M('first-order')]: null, ...everyAnswers() });
    const r = run(b, a, everyTrailer());
    refusedAll(r);
    const gone = mine(r.cs).filter((c) => c.where === M('first-order'));
    assert.equal(gone.length, 1);
    assert.equal(gone[0].quote, undefined);
  });

  test(`renaming a finished page (${line}) is refused with every trailer`, () => {
    const b = everyWorld(line);
    const renamed = pageText('first-order-again', { [line]: FINISHED });
    const a = change(b, { [M('first-order')]: null, [M('first-order-again')]: renamed, ...everyAnswers() });
    const r = run(b, a, everyTrailer());
    refusedAll(r);
    const gone = mine(r.cs).filter((c) => c.where === M('first-order'));
    assert.equal(gone.length, 1);
    assert.equal(gone[0].quote, undefined);
  });
}

test('a prepared draft deleted lands with no words', () => {
  const b = world({ [P]: top({ road: road({ now: [FO] }) }) });
  const a = change(b, { [M('pay-online')]: null });
  const r = run(b, a, []);
  assert.deepEqual(kindsOf(r.cs), []);
  assert.deepEqual(r.uncovered, []);
});

test('a prepared draft renamed lands with no words', () => {
  const b = world({ [P]: top({ road: road({ now: [FO] }) }) });
  const a = change(b, { [M('pay-online')]: null, [M('pay-later')]: pageText('pay-later') });
  const r = run(b, a, []);
  assert.deepEqual(kindsOf(r.cs), []);
  assert.deepEqual(r.uncovered, []);
});

// ---- scopes ----

// A scope turn on main naming `settles`, answered in the landing, with the scopes in `scopesA`.
const scopeLanding = ({ settles, scopesA, answered = true, trailers = [trailer(PLAN, 1)] }) => {
  const b = world({ [B(PLAN)]: planBrief([turnText(1, { settles })]) });
  const files = {};
  for (const [name, scope] of Object.entries(scopesA)) files[SP(name)] = streamOf(name, scope);
  if (answered) files[B(PLAN)] = planBrief([turnText(1, { settles, answer: ansLine() })]);
  const a = change(b, files);
  return { b, a, ...run(b, a, trailers) };
};

test('a plan turn settles the first scope of exactly the streams it names', () => {
  const one = scopeLanding({ settles: 'scope shop-front', scopesA: { 'shop-front': ACCEPTED } });
  const sc = ofKind(one.cs, 'scope');
  assert.equal(sc.length, 1);
  assert.equal(sc[0].where, SP('shop-front'));
  assert.equal(sc[0].wasEmpty, true);
  assert.deepEqual(one.uncovered, []);
  assert.deepEqual(one.unused, []);
  // the same trailer does not cover orders
  const two = scopeLanding({ settles: 'scope shop-front', scopesA: { 'shop-front': ACCEPTED, orders: ACCEPTED } });
  assert.deepEqual(kindsOf(two.uncovered), ['scope']);
  assert.equal(two.uncovered[0].where, SP('orders'));
  // naming both covers both
  const both = scopeLanding({ settles: 'scope shop-front, scope orders', scopesA: { 'shop-front': ACCEPTED, orders: ACCEPTED } });
  assert.deepEqual(both.uncovered, []);
});

test('a plan turn does not settle the scope of a stream that already has one', () => {
  const r = scopeLanding({ settles: 'scope tea-stand', scopesA: { 'tea-stand': ACCEPTED } });
  const sc = ofKind(r.cs, 'scope');
  assert.equal(sc.length, 1);
  assert.equal(sc[0].wasEmpty, false);
  assert.deepEqual(kindsOf(r.uncovered), ['scope']);
});

test('a plan turn does not cover a scope that is blanked or removed', () => {
  assert.deepEqual(scopeLanding({ settles: 'scope shop-front', scopesA: { 'shop-front': ACCEPTED } }).uncovered, [], 'the first scope lands');
  const blank = scopeLanding({ settles: 'scope tea-stand', scopesA: { 'tea-stand': '' } });
  assert.equal(ofKind(blank.cs, 'scope')[0].quote, undefined);
  assert.deepEqual(kindsOf(blank.uncovered), ['scope']);
  const b = world({ [B(PLAN)]: planBrief([turnText(1, { settles: 'scope tea-stand' })]) });
  const a = change(b, { [SP('tea-stand')]: null, [B(PLAN)]: planBrief([turnText(1, { settles: 'scope tea-stand', answer: ansLine() })]) });
  const gone = run(b, a, [trailer(PLAN, 1)]);
  assert.deepEqual(kindsOf(gone.uncovered), ['scope']);
});

test('a plan turn covers a scope only with the turn\'s own words', () => {
  assert.deepEqual(scopeLanding({ settles: 'scope shop-front', scopesA: { 'shop-front': ACCEPTED } }).uncovered, [], 'the turn\'s words land');
  const r = scopeLanding({ settles: 'scope shop-front', scopesA: { 'shop-front': ansLine('other words') } });
  assert.deepEqual(kindsOf(r.uncovered), ['scope']);
  const date = scopeLanding({ settles: 'scope shop-front', scopesA: { 'shop-front': ansLine(Q, '2026-11-28') } });
  assert.deepEqual(kindsOf(date.uncovered), ['scope']);
});

test('a plan turn written and answered in one landing does not cover a scope', () => {
  assert.deepEqual(scopeLanding({ settles: 'scope shop-front', scopesA: { 'shop-front': ACCEPTED } }).uncovered, [], 'with the turn on main it lands');
  const b = world({});
  const a = change(b, {
    [SP('shop-front')]: streamOf('shop-front', ACCEPTED),
    [B(PLAN)]: planBrief([turnText(1, { settles: 'scope shop-front', answer: ansLine() })]),
  });
  assert.deepEqual(kindsOf(run(b, a, [trailer(PLAN, 1)]).uncovered), ['scope']);
});

test('a plan turn that does not name the scope covers nothing', () => {
  assert.deepEqual(scopeLanding({ settles: 'destination, scope shop-front', scopesA: { 'shop-front': ACCEPTED } }).uncovered, [], 'naming it lands');
  const r = scopeLanding({ settles: 'destination, roadmap, accept first-order', scopesA: { 'shop-front': ACCEPTED } });
  assert.deepEqual(kindsOf(r.uncovered), ['scope']);
});

test('a scope turn of a plan brief with an old answer copied in covers nothing', () => {
  assert.deepEqual(scopeLanding({ settles: 'scope shop-front', scopesA: { 'shop-front': ACCEPTED } }).uncovered, [], 'fresh words land');
  const OLD = ansLine('start', '2026-11-22');
  const b = world({
    [B(PLAN)]: planBrief([turnText(1, { settles: 'scope shop-front' }), turnText(2, { settles: 'scope orders', answer: OLD })]),
  });
  const a = change(b, {
    [SP('shop-front')]: streamOf('shop-front', OLD),
    [B(PLAN)]: planBrief([turnText(1, { settles: 'scope shop-front', answer: OLD }), turnText(2, { settles: 'scope orders', answer: OLD })]),
  });
  assert.deepEqual(kindsOf(run(b, a, [trailer(PLAN, 1, 'start', '2026-11-22')]).uncovered), ['scope']);
});

test('a scope brief still covers a scope as today', () => {
  const name = 'scope-shop-front';
  const scopeBrief = (turns) => `${briefHead(name, 'scope').replace('stream: tea-stand', 'stream: shop-front')}${turns.join('\n')}`;
  const b = world({ [B(name)]: scopeBrief([turnText(1)]) });
  const a = change(b, {
    [SP('shop-front')]: streamOf('shop-front', ACCEPTED),
    [B(name)]: scopeBrief([turnText(1, { answer: ansLine() })]),
  });
  const r = run(b, a, [trailer(name, 1)]);
  assert.deepEqual(ofKind(r.cs, 'scope').length, 1);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
  // a plain trailer, and a turn of another kind of brief, do not
  assert.equal(ofKind(run(b, a, [{ key: 'Principal-words', value: `"${Q}" (${DATE})` }]).uncovered, 'scope').length, 1);
});

// ---- a move of the records' place ----

const MOVES = {
  root: {
    yaml: () => CARRIED_YAML().replace('  top_page: platform.md\n', '  root: docs/plan\n  top_page: platform.md\n'),
    top: 'docs/plan/platform.md',
    page: (id) => `docs/plan/milestones/${id}.md`,
  },
  top_page: {
    yaml: () => CARRIED_YAML().replace('  top_page: platform.md\n', '  top_page: plan.md\n'),
    top: 'docs/product/plan.md',
    page: (id) => `docs/product/milestones/${id}.md`,
  },
};
const MOVED_ROAD = road({ now: [PO], next: [DEL] });
const FIN = ansLine('it works', '2026-11-25');

// Main, with a finished first-order, a prepared pay-online, a plan turn naming `names`, and a piece turn.
const moveWorld = (names) => world({
  [P]: top({ road: MOVED_ROAD }),
  [M('first-order')]: pageText('first-order', { accepted: FIN }),
  [B(PLAN)]: planBrief([turnText(1, { settles: names })]),
  [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1)]),
});

// The landing that moves `how`: the project file changes, a copy of the top page and the pages stands at
// the new place (with `edits` laid over the copy), the piece turn is answered, and the plan turn when
// `planAnswered`.
const moveLanding = (how, { topText = top({ road: MOVED_ROAD }), pageFor = {}, names, planAnswered = false }) => {
  const mv = MOVES[how];
  const b = moveWorld(names);
  const files = {
    [S]: mv.yaml(),
    [mv.top]: topText,
    [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1, { answer: ansLine('okay', '2026-11-26') })]),
  };
  if (how === 'root') {
    files[mv.page('first-order')] = pageFor['first-order'] ?? pageText('first-order', { accepted: FIN });
    files[mv.page('pay-online')] = pageFor['pay-online'] ?? pageText('pay-online');
  } else {
    for (const [id, text] of Object.entries(pageFor)) files[mv.page(id)] = text;
  }
  if (planAnswered) files[B(PLAN)] = planBrief([turnText(1, { settles: names, answer: ansLine() })]);
  return { b, a: change(b, files), mv };
};
const pieceTrailer = trailer('order-form', 1, 'okay', '2026-11-26');
const PLAN_KINDS = ['destination', 'roadmap', 'accepted', 'dropped'];

for (const how of ['root', 'top_page']) {
  test(`a move (${how}) to a copy holding the same destination, roadmap and pages lands with the fresh answers the project file needs`, () => {
    const { b, a } = moveLanding(how, { names: 'destination, roadmap' });
    const r = run(b, a, [pieceTrailer]);
    assert.deepEqual(ofKind(r.cs, ...PLAN_KINDS), [], JSON.stringify(kindsOf(r.cs)));
    assert.deepEqual(kindsOf(r.cs).filter((k) => k !== 'answer'), ['settings']);
    assert.deepEqual(r.uncovered, []);
    assert.deepEqual(r.unused, []);
    // the project file's own answer is still needed
    assert.deepEqual(kindsOf(run(b, a, []).uncovered).filter((k) => k !== 'answer'), ['settings']);
  });

  for (const sec of ['roadmap', 'destination']) {
    const differs = sec === 'roadmap' ? top({ road: road({ now: [PO], next: [DEL], later: ['Deliveries', 'Gift cards'] }) }) : top({ dest: DEST2, road: MOVED_ROAD });
    const other = sec === 'roadmap' ? 'destination' : 'roadmap';

    test(`a move (${how}) to a copy with a different ${sec} is refused without a plan turn naming it, and lands with one`, () => {
      const refused = moveLanding(how, { topText: differs, names: other, planAnswered: true });
      const r1 = run(refused.b, refused.a, [pieceTrailer, trailer(PLAN, 1)]);
      const mine = ofKind(r1.cs, sec);
      assert.equal(mine.length, 1, JSON.stringify(kindsOf(r1.cs)));
      assert.equal(mine[0].where, `${MOVES[how].top}#${sec} (records moved)`);
      assert.deepEqual(kindsOf(r1.uncovered), [sec]);
      // with no plan answer at all
      const bare = moveLanding(how, { topText: differs, names: sec });
      assert.deepEqual(kindsOf(run(bare.b, bare.a, [pieceTrailer]).uncovered), [sec]);
      // a plan turn naming it
      const ok = moveLanding(how, { topText: differs, names: sec, planAnswered: true });
      const r2 = run(ok.b, ok.a, [pieceTrailer, trailer(PLAN, 1)]);
      assert.equal(ofKind(r2.cs, sec).length, 1);
      assert.deepEqual(r2.uncovered, []);
      assert.deepEqual(r2.unused, []);
    });
  }
}

test('a move (root) to a copy whose milestone line differs is a change of that page, refused without a turn naming it', () => {
  const moved = moveLanding('root', { names: 'roadmap', pageFor: { 'pay-online': pageText('pay-online', { accepted: ansLine('copied in', '2026-11-26') }) } });
  const r = run(moved.b, moved.a, [pieceTrailer]);
  const acc = ofKind(r.cs, 'accepted');
  assert.equal(acc.length, 1, JSON.stringify(kindsOf(r.cs)));
  assert.equal(acc[0].where, 'docs/plan/milestones/pay-online.md (records moved)');
  assert.ok(kindsOf(r.uncovered).includes('accepted'), JSON.stringify(kindsOf(r.uncovered)));
});

test('a move (root) to a copy missing a finished page is a change of that page, never covered', () => {
  const b = moveWorld('destination, roadmap, accept first-order, drop first-order');
  const mv = MOVES.root;
  const a = change(b, {
    [S]: mv.yaml(),
    [mv.top]: top({ road: MOVED_ROAD }),
    [mv.page('pay-online')]: pageText('pay-online'),
    [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1, { answer: ansLine('okay', '2026-11-26') })]),
    [B(PLAN)]: planBrief([turnText(1, { settles: 'destination, roadmap, accept first-order, drop first-order', answer: ansLine() })]),
  });
  const r = run(b, a, [pieceTrailer, trailer(PLAN, 1)]);
  const gone = ofKind(r.cs, 'accepted', 'dropped');
  assert.ok(gone.length >= 1, JSON.stringify(kindsOf(r.cs)));
  assert.equal(ofKind(r.uncovered, 'accepted', 'dropped').length, gone.length);
});

// ---- one filled line only: the finishing exception ----

test('finishing: two filled lines in one landing leave the roadmap uncovered unless it is named', () => {
  const PL = 'price-list: A price list on the menu';
  const roadB = road({ now: [FO], next: [PO, PL] });
  const roadA = road({ now: [PO], next: [PL] });
  const pages = {
    [M('first-order')]: pageText('first-order', { accepted: ansLine('go 1') }),
    [M('pay-online')]: pageText('pay-online', { dropped: ansLine('go 2') }),
  };
  const attempt = (withRoadmap) => {
    const names = ['accept first-order', 'drop pay-online', 'roadmap'].slice(0, withRoadmap ? 3 : 2);
    const b = world({ [P]: top({ road: roadB }), [B(PLAN)]: planBrief(names.map((s, i) => turnText(i + 1, { settles: s }))) });
    const a = change(b, {
      [P]: top({ road: roadA }),
      ...pages,
      [B(PLAN)]: planBrief(names.map((s, i) => turnText(i + 1, { settles: s, answer: ansLine(`go ${i + 1}`) }))),
    });
    return run(b, a, names.map((_, i) => trailer(PLAN, i + 1, `go ${i + 1}`)));
  };
  const without = attempt(false);
  assert.deepEqual(sorted(ofKind(without.cs, 'accepted', 'dropped')), ['accepted', 'dropped']);
  assert.deepEqual(kindsOf(without.uncovered), ['roadmap']);
  assert.equal(ofKind(without.cs, 'roadmap')[0].finishing, undefined);
  assert.deepEqual(attempt(true).uncovered, [], 'with the roadmap named it lands');
});

test('finishing: an accepted line that was already filled is not covered by a fresh plan turn', () => {
  const settles = 'accept first-order';
  const b = world({
    [P]: top({ road: ROAD_BEFORE }),
    [M('first-order')]: pageText('first-order', { accepted: ansLine('it works', '2026-11-25') }),
    [B(PLAN)]: planBrief([turnText(1, { settles })]),
  });
  const a = change(b, {
    [P]: top({ road: road({ now: [PO] }) }),
    [M('first-order')]: pageText('first-order', { accepted: ACCEPTED }),
    [B(PLAN)]: planBrief([turnText(1, { settles, answer: ansLine() })]),
  });
  const r = run(b, a, [trailer(PLAN, 1)]);
  const acc = ofKind(r.cs, 'accepted');
  assert.equal(acc.length, 1, JSON.stringify(kindsOf(r.cs)));
  assert.equal(acc[0].wasEmpty, false);
  assert.ok(kindsOf(r.uncovered).includes('accepted'), JSON.stringify(kindsOf(r.uncovered)));
});

// ---- finishing and moving in one landing ----

const FINISH_AND_MOVED = 'first-order is finished in the landing that moves the records: finish it and move the records in two landings';
for (const how of ['root', 'top_page']) {
  const mv = MOVES[how];
  // main: first-order under Now with a prepared page; the landing fills it, moves the records and the roadmap.
  const finishMove = (move) => {
    const names = 'roadmap, accept first-order';
    const b = world({
      [P]: top({ road: ROAD_BEFORE }),
      [B(PLAN)]: planBrief([turnText(1, { settles: names })]),
      [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1)]),
    });
    const landedRoad = top({ road: road({ now: [PO] }) });
    const files = {
      [B(PLAN)]: planBrief([turnText(1, { settles: names, answer: ansLine() })]),
      [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1, { answer: ansLine('okay', '2026-11-26') })]),
    };
    if (move) {
      files[S] = mv.yaml();
      files[mv.top] = landedRoad;
      files[mv.page('first-order')] = pageText('first-order', { accepted: ACCEPTED });
      if (how === 'root') files[mv.page('pay-online')] = pageText('pay-online');
    } else {
      files[P] = landedRoad;
      files[M('first-order')] = pageText('first-order', { accepted: ACCEPTED });
    }
    return { b, a: change(b, files) };
  };
  const trailers = [trailer(PLAN, 1), pieceTrailer];

  test(`finishing and moving the records (${how}) in one landing is refused with its own line, whatever the turn names`, () => {
    const { b, a } = finishMove(true);
    const r = run(b, a, trailers);
    const fm = ofKind(r.uncovered, 'finished-and-moved');
    assert.equal(fm.length, 1, JSON.stringify(kindsOf(r.uncovered)));
    assert.equal(fm[0].id, 'first-order');
    assert.equal(fm[0].refusal, FINISH_AND_MOVED);
    // the rule's own text
    const line = ruleWords({ changed: [S], before: b, after: a, trailers, ruleBlock: RULE_BLOCK });
    assert.equal(line, `refused: ${FINISH_AND_MOVED}`);
  });

  test(`the same finish without the move lands (control for ${how})`, () => {
    const { b, a } = finishMove(false);
    const r = run(b, a, trailers);
    assert.deepEqual(r.uncovered, []);
    assert.deepEqual(r.unused, []);
    assert.equal(ofKind(r.cs, 'finished-and-moved').length, 0);
    assert.equal(ruleWords({ changed: [], before: b, after: a, trailers, ruleBlock: RULE_BLOCK }), null);
  });
}

test('a move (root) that replaces an already-filled accepted line gets the generic refusal, not the finish line', () => {
  const moved = moveLanding('root', {
    names: 'roadmap',
    pageFor: { 'first-order': pageText('first-order', { accepted: ansLine('copied in', '2026-11-26') }) },
  });
  const r = run(moved.b, moved.a, [pieceTrailer]);
  const acc = ofKind(r.cs, 'accepted');
  assert.equal(acc.length, 1, JSON.stringify(kindsOf(r.cs)));
  assert.equal(acc[0].wasEmpty, false);
  assert.equal(ofKind(r.cs, 'finished-and-moved').length, 0, 'no finish line: nothing was filled');
  const line = ruleWords({ changed: [S], before: moved.b, after: moved.a, trailers: [pieceTrailer], ruleBlock: RULE_BLOCK });
  assert.match(line, /^refused: accepted change at docs\/plan\/milestones\/first-order\.md \(records moved\) has no Principal-words trailer that covers it/);
});

// ---- rows through the landing ----

const msg = (brief, n, q = Q, d = DATE) => `Settle the scope\n\nPrincipal-words: ${brief}#T${n}: "${q}" (${d})`;
const scopeRefusal = /scope change at docs\/product\/streams\/tea-stand\.md has no Principal-words trailer that covers it/;
const prdWith = (scope) => kitStream({ scope });

test('land pages: a plan turn settles the first scope of a stream that has none', () => {
  const dir = makeRepo({ scope: '', extra: { [B(PLAN)]: planBrief([turnText(1, { settles: 'scope tea-stand' })]) } });
  write(dir, { [SP('tea-stand')]: prdWith(ACCEPTED), [B(PLAN)]: planBrief([turnText(1, { settles: 'scope tea-stand', answer: ansLine() })]) });
  succeeds(dir, ['pages', msg(PLAN, 1)]);
  assert.equal(show(dir, 'HEAD', SP('tea-stand')), prdWith(ACCEPTED));
});

test('land pages: a plan turn that names another stream does not settle the scope', () => {
  const dir = makeRepo({ scope: '', extra: { [B(PLAN)]: planBrief([turnText(1, { settles: 'scope orders' })]) } });
  write(dir, { [SP('tea-stand')]: prdWith(ACCEPTED), [B(PLAN)]: planBrief([turnText(1, { settles: 'scope orders', answer: ansLine() })]) });
  refuses(dir, ['pages', msg(PLAN, 1)], {}, scopeRefusal);
});

test('land pages: a plan turn does not settle a stream that already has a scope', () => {
  const dir = makeRepo({ extra: { [B(PLAN)]: planBrief([turnText(1, { settles: 'scope tea-stand' })]) } });
  write(dir, { [SP('tea-stand')]: prdWith(ACCEPTED), [B(PLAN)]: planBrief([turnText(1, { settles: 'scope tea-stand', answer: ansLine() })]) });
  refuses(dir, ['pages', msg(PLAN, 1)], {}, scopeRefusal);
});

test('land pages: a plan turn written and answered in one landing does not settle a scope', () => {
  const dir = makeRepo({ scope: '' });
  write(dir, { [SP('tea-stand')]: prdWith(ACCEPTED), [B(PLAN)]: planBrief([turnText(1, { settles: 'scope tea-stand', answer: ansLine() })]) });
  refuses(dir, ['pages', msg(PLAN, 1)], {}, scopeRefusal);
});

test('land pages: a scope brief still covers a scope as today', () => {
  const name = 'scope-tea-stand';
  const scopeBrief = (turns) => otherBrief(name, 'scope', turns);
  const dir = makeRepo({ scope: '', extra: { [B(name)]: scopeBrief([turnText(1)]) } });
  write(dir, { [SP('tea-stand')]: prdWith(ACCEPTED), [B(name)]: scopeBrief([turnText(1, { answer: ansLine() })]) });
  succeeds(dir, ['pages', msg(name, 1)]);
  assert.equal(show(dir, 'HEAD', SP('tea-stand')), prdWith(ACCEPTED));
});
