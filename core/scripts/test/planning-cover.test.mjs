// Planning records: the cover rule, part 1. A landing that changes the top
// page's Destination or Roadmap carries the principal's fresh answer to a plan turn on main that
// names it. Unit rows on trees (the words fixture), then rows through `land pages`. Local helpers
// only; the landing kit is used as it stands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { overlay } from '../lib/tree.mjs';
import { principalChanges, coverage } from '../lib/words.mjs';
import { CARRIED_YAML, WCTX } from './words-fixture.mjs';
import {
  makeRepo, write, succeeds, refuses, show, brief as kitBrief, turn as kitTurn,
} from './land-kit.mjs';

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const change = (base, changes) => overlay(base, new Map(Object.entries(changes)));

const P = 'docs/product/platform.md';
const S = 'wideawake.yaml';
const ST = 'docs/product/streams/tea-stand.md';
const B = (name) => `docs/product/briefs/${name}.md`;
const PLAN = 'tea-stand-roadmap';
const ASKED = '2026-11-21';
const DATE = '2026-11-27';
const Q = 'go ahead';

const HEADER = '| Piece | Status | Decides | After | Agreed | Design doc | Plan | Replaces |';
const SEP = '|---|---|---|---|---|---|---|---|';
const stream = (scope = '') => `---
stream: tea-stand
summary: A small stand
state: active
scope_agreed: ${scope}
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
Live:

${HEADER}
${SEP}
| order-form | next | Marlo | | | | | |
`;

const DEST1 = '## Destination\nA regular orders and pays from their phone.\n\n';
const DEST2 = '## Destination\nA regular orders, pays and collects without queuing.\n\n';
const ROAD1 = '## Roadmap\n### Now\n- first-order: A customer orders one tea\n### Next\n- pay-online: A customer pays online\n### Later\n- Deliveries\n\n';
const ROAD2 = '## Roadmap\n### Now\n- first-order: A customer orders one tea\n### Next\n- pay-online: A customer pays online\n### Later\n- Deliveries\n- Gift cards\n\n';

const top = ({ dest = DEST1, road = ROAD1, summary = 'Tea', what = 'A product.' } = {}) => `# Top page

## What it is
${what}

${dest}${road}## Holds for every stream
- Money is whole pence. (specs/2026-11-26-x.md)

## Streams
| Stream | Summary | PRD |
|---|---|---|
| tea-stand | ${summary} | docs/product/streams/tea-stand.md |

## What is Marlo's
Going live.
`;

// The top page before and after a change to one section, the other left as it was.
const TOPS = {
  destination: [top(), top({ dest: DEST2 })],
  roadmap: [top(), top({ road: ROAD2 })],
};
const OTHER = { destination: 'roadmap', roadmap: 'destination' };
const SECTIONS = ['destination', 'roadmap'];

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

const otherBrief = (name, kind, turns) => `---
brief: ${name}
kind: ${kind}
stream: tea-stand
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

${turns.join('\n')}`;

const world = (files) => tree({ [P]: top(), [S]: CARRIED_YAML(), [ST]: stream(), ...files });
const trailer = (brief, n, q = Q, d = DATE) => ({ key: 'Principal-words', value: `${brief}#T${n}: "${q}" (${d})` });

// The changes, and what is left uncovered and unused, for a landing from `b` to `a`.
const run = (b, a, trailers) => {
  const cs = principalChanges(b, a);
  return { cs, ...coverage(cs, trailers, a, [], WCTX) };
};
const kindsOf = (cs) => cs.map((c) => c.kind);

// ---- unit rows ----

for (const sec of SECTIONS) {
  const [, pa] = TOPS[sec];

  test(`${sec} is refused when the turn on main already held an answer`, () => {
    const earlier = ansLine('earlier', '2026-11-22');
    const b = world({ [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: earlier })]) });
    const a = change(b, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine() })]) });
    const r = run(b, a, [trailer(PLAN, 1)]);
    assert.deepEqual(kindsOf(r.uncovered), [sec]);
  });

  test(`${sec} lands with an answer dated the same day as Asked`, () => {
    const b = world({ [B(PLAN)]: planBrief([turnText(1, { settles: sec })]) });
    const a = change(b, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine(Q, ASKED) })]) });
    const r = run(b, a, [trailer(PLAN, 1, Q, ASKED)]);
    assert.deepEqual(r.uncovered, []);
    assert.deepEqual(r.unused, []);
  });

  test(`${sec} is refused when the answer is words standing as scope_agreed on main`, () => {
    const b = world({ [ST]: stream(ansLine()), [B(PLAN)]: planBrief([turnText(1, { settles: sec })]) });
    const a = change(b, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine() })]) });
    const r = run(b, a, [trailer(PLAN, 1)]);
    assert.deepEqual(kindsOf(r.uncovered), [sec]);
  });

  test(`${sec} is refused when the turn's Asked is not a date`, () => {
    const b = world({ [B(PLAN)]: planBrief([turnText(1, { settles: sec, asked: '' })]) });
    const a = change(b, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, asked: '', answer: ansLine() })]) });
    const r = run(b, a, [trailer(PLAN, 1)]);
    assert.deepEqual(kindsOf(r.uncovered), [sec]);
  });

  test(`${sec} lands with a fresh answer to a plan turn on main naming it`, () => {
    const b = world({ [B(PLAN)]: planBrief([turnText(1, { settles: sec })]) });
    const a = change(b, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine() })]) });
    const r = run(b, a, [trailer(PLAN, 1)]);
    const mine = r.cs.filter((c) => c.kind === sec);
    assert.equal(mine.length, 1, `one ${sec} change: ${JSON.stringify(kindsOf(r.cs))}`);
    assert.equal(mine[0].where, `${P}#${sec}`);
    assert.equal(mine[0].settles, sec);
    assert.equal(kindsOf(r.cs).includes('top-page'), false, JSON.stringify(kindsOf(r.cs)));
    assert.deepEqual(r.uncovered, []);
    assert.deepEqual(r.unused, []);
  });

  test(`${sec} is refused with a turn that does not name it`, () => {
    const b = world({ [B(PLAN)]: planBrief([turnText(1, { settles: OTHER[sec] })]) });
    const a = change(b, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: OTHER[sec], answer: ansLine() })]) });
    const r = run(b, a, [trailer(PLAN, 1)]);
    assert.deepEqual(kindsOf(r.uncovered), [sec]);
    assert.equal(r.uncovered[0].where, `${P}#${sec}`);
  });

  test(`${sec} is refused when the turn is written and answered in one landing`, () => {
    const b = world({});
    const a = change(b, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine() })]) });
    const r = run(b, a, [trailer(PLAN, 1)]);
    assert.deepEqual(kindsOf(r.uncovered), [sec]);
  });

  test(`${sec} is refused when the turn's Settles line changed while open`, () => {
    const b = world({ [B(PLAN)]: planBrief([turnText(1, { settles: OTHER[sec] })]) });
    const a = change(b, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine() })]) });
    const r = run(b, a, [trailer(PLAN, 1)]);
    assert.deepEqual(kindsOf(r.uncovered), [sec]);
  });

  test(`${sec} is refused with an earlier answer copied in`, () => {
    const b = world({
      [B(PLAN)]: planBrief([turnText(1, { settles: sec }), turnText(2, { settles: OTHER[sec], answer: ansLine() })]),
    });
    const a = change(b, {
      [P]: pa,
      [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine() }), turnText(2, { settles: OTHER[sec], answer: ansLine() })]),
    });
    const r = run(b, a, [trailer(PLAN, 1)]);
    assert.deepEqual(kindsOf(r.uncovered), [sec]);
  });

  test(`${sec} is refused with an answer dated before Asked`, () => {
    const b = world({ [B(PLAN)]: planBrief([turnText(1, { settles: sec })]) });
    const a = change(b, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine(Q, '2026-11-20') })]) });
    const r = run(b, a, [trailer(PLAN, 1, Q, '2026-11-20')]);
    // The answer itself, dated before Asked, is uncovered too
    assert.deepEqual(kindsOf(r.uncovered), ['answer', sec]);
  });

  for (const kind of ['piece', 'scope']) {
    test(`${sec} is refused when the only fresh answer is to a ${kind} turn`, () => {
      const name = kind === 'piece' ? 'order-form' : 'scope-tea-stand';
      const b = world({ [B(name)]: otherBrief(name, kind, [turnText(1)]) });
      const a = change(b, { [P]: pa, [B(name)]: otherBrief(name, kind, [turnText(1, { answer: ansLine() })]) });
      const r = run(b, a, [trailer(name, 1)]);
      assert.deepEqual(kindsOf(r.uncovered), [sec]);
    });
  }

  test(`${sec} added is a change`, () => {
    const noSec = sec === 'destination' ? top({ dest: '' }) : top({ road: '' });
    const b = world({ [P]: noSec });
    const a = change(b, { [P]: top() });
    assert.deepEqual(kindsOf(principalChanges(b, a)), [sec]);
  });

  test(`${sec} removed is a change`, () => {
    const noSec = sec === 'destination' ? top({ dest: '' }) : top({ road: '' });
    const b = world({});
    const a = change(b, { [P]: noSec });
    assert.deepEqual(kindsOf(principalChanges(b, a)), [sec]);
    assert.deepEqual(kindsOf(run(b, a, []).uncovered), [sec]);
  });

  test(`${sec}: a turn in a non-plan brief with a Settles line covers nothing`, () => {
    const b = world({ [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1, { settles: sec })]) });
    const a = change(b, { [P]: pa, [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1, { settles: sec, answer: ansLine() })]) });
    const r = run(b, a, [trailer('order-form', 1)]);
    assert.deepEqual(kindsOf(r.uncovered), [sec]);
  });

  test(`${sec}: the trailer that covers is not reported unused`, () => {
    const b = world({ [B(PLAN)]: planBrief([turnText(1, { settles: sec })]) });
    const a = change(b, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine() })]) });
    assert.deepEqual(run(b, a, [trailer(PLAN, 1)]).unused, []);
    // A trailer for a different turn of the principal's is still reported unused beside it.
    const extra = trailer(PLAN, 2, 'other', DATE);
    assert.deepEqual(run(b, a, [trailer(PLAN, 1), extra]).unused, [extra.value]);
  });
}

test('one turn naming both sections covers an edit of both with one trailer', () => {
  const both = top({ dest: DEST2, road: ROAD2 });
  const b = world({ [B(PLAN)]: planBrief([turnText(1, { settles: 'destination, roadmap' })]) });
  const a = change(b, { [P]: both, [B(PLAN)]: planBrief([turnText(1, { settles: 'destination, roadmap', answer: ansLine() })]) });
  const r = run(b, a, [trailer(PLAN, 1)]);
  assert.deepEqual(kindsOf(r.cs).filter((k) => k !== 'answer').sort(), ['destination', 'roadmap']);
  assert.deepEqual(r.uncovered, []);
  assert.deepEqual(r.unused, []);
});

test('a turn naming only the destination leaves the roadmap uncovered when both are edited', () => {
  const both = top({ dest: DEST2, road: ROAD2 });
  const b = world({ [B(PLAN)]: planBrief([turnText(1, { settles: 'destination' })]) });
  const a = change(b, { [P]: both, [B(PLAN)]: planBrief([turnText(1, { settles: 'destination', answer: ansLine() })]) });
  assert.deepEqual(kindsOf(run(b, a, [trailer(PLAN, 1)]).uncovered), ['roadmap']);
});

test('a trailing-space edit and a CRLF edit inside the Destination are each a destination change', () => {
  const b = world({});
  const space = change(b, { [P]: top({ dest: DEST1.replace('phone.\n', 'phone. \n') }) });
  assert.deepEqual(kindsOf(principalChanges(b, space)), ['destination']);
  const crlf = change(b, { [P]: top({ dest: DEST1.replace('phone.\n', 'phone.\r\n') }) });
  assert.deepEqual(kindsOf(principalChanges(b, crlf)), ['destination']);
});

test('the rest of the top page: a Streams-table edit needs a fresh answer to a plan turn, whatever it names', () => {
  const edited = top({ summary: 'Tea and cakes' });
  // a piece turn
  const b1 = world({ [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1)]) });
  const a1 = change(b1, { [P]: edited, [B('order-form')]: otherBrief('order-form', 'piece', [turnText(1, { answer: ansLine() })]) });
  const r1 = run(b1, a1, [trailer('order-form', 1)]);
  assert.deepEqual(kindsOf(r1.cs).filter((k) => k !== 'answer'), ['top-page']);
  assert.deepEqual(kindsOf(r1.uncovered), ['top-page']);
  assert.deepEqual(r1.unused, []);
  // a plan turn naming only the destination
  const b2 = world({ [B(PLAN)]: planBrief([turnText(1, { settles: 'destination' })]) });
  const a2 = change(b2, { [P]: edited, [B(PLAN)]: planBrief([turnText(1, { settles: 'destination', answer: ansLine() })]) });
  const r2 = run(b2, a2, [trailer(PLAN, 1)]);
  assert.deepEqual(kindsOf(r2.cs).filter((k) => k !== 'answer'), ['top-page']);
  assert.deepEqual(r2.uncovered, []);
  // with no fresh answer it is still refused
  assert.deepEqual(kindsOf(run(b2, change(b2, { [P]: edited }), []).uncovered), ['top-page']);
});

test('a fenced ## Roadmap edit is a top-page change, not a roadmap change', () => {
  const fenced = (text) => top({ dest: '', road: '', what: `A product.\n\n\`\`\`\n## Roadmap\n### Now\n- ${text}\n\`\`\`` });
  const b = world({ [P]: fenced('first-order: one'), [B(PLAN)]: planBrief([turnText(1)]) });
  const edit = change(b, { [P]: fenced('first-order: two') });
  assert.deepEqual(kindsOf(principalChanges(b, edit)), ['top-page']);
  const a = change(edit, { [B(PLAN)]: planBrief([turnText(1, { answer: ansLine() })]) });
  const r = run(b, a, [trailer(PLAN, 1)]);
  assert.equal(kindsOf(r.cs).includes('roadmap'), false);
  assert.deepEqual(r.uncovered, []);
  // and beside a real Roadmap, an edit in a fence elsewhere leaves the roadmap kind out
  const both = (text) => top({ what: `A product.\n\n\`\`\`\n## Roadmap\n- ${text}\n\`\`\`` });
  const b2 = world({ [P]: both('x') });
  assert.deepEqual(kindsOf(principalChanges(b2, change(b2, { [P]: both('y') }))), ['top-page']);
});

// ---- rows through the landing ----

const msg = (brief, n, q = Q, d = DATE) => `Settle the page\n\nPrincipal-words: ${brief}#T${n}: "${q}" (${d})`;
const refusal = (sec) => new RegExp(`${sec} change at docs/product/platform\\.md#${sec} has no Principal-words trailer that covers it`);

for (const sec of SECTIONS) {
  const [pb, pa] = TOPS[sec];
  const repo = (turns) => makeRepo({ extra: { [P]: pb, [B(PLAN)]: planBrief(turns) } });

  test(`land pages: ${sec} lands with a fresh answer to a plan turn on main naming it`, () => {
    const dir = repo([turnText(1, { settles: sec })]);
    write(dir, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine() })]) });
    succeeds(dir, ['pages', msg(PLAN, 1)]);
    assert.equal(show(dir, 'HEAD', P), pa);
  });

  test(`land pages: ${sec} is refused when the turn on main already held an answer`, () => {
    const dir = repo([turnText(1, { settles: sec, answer: ansLine('earlier', '2026-11-22') })]);
    write(dir, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine() })]) });
    refuses(dir, ['pages', msg(PLAN, 1)], {}, refusal(sec));
  });

  test(`land pages: ${sec} is refused with a turn that does not name it`, () => {
    const dir = repo([turnText(1, { settles: OTHER[sec] })]);
    write(dir, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: OTHER[sec], answer: ansLine() })]) });
    refuses(dir, ['pages', msg(PLAN, 1)], {}, refusal(sec));
  });

  test(`land pages: ${sec} is refused when the turn is written and answered in one landing`, () => {
    const dir = makeRepo({ extra: { [P]: pb } });
    write(dir, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine() })]) });
    refuses(dir, ['pages', msg(PLAN, 1)], {}, refusal(sec));
  });

  test(`land pages: ${sec} is refused when the turn's Settles line changed while open`, () => {
    const dir = repo([turnText(1, { settles: OTHER[sec] })]);
    write(dir, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine() })]) });
    refuses(dir, ['pages', msg(PLAN, 1)], {}, /turn T1 is changed or removed \(only its Answer may change\)/);
  });

  test(`land pages: ${sec} is refused with an earlier answer copied in`, () => {
    const dir = repo([turnText(1, { settles: sec }), turnText(2, { settles: OTHER[sec], answer: ansLine() })]);
    write(dir, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine() }), turnText(2, { settles: OTHER[sec], answer: ansLine() })]) });
    refuses(dir, ['pages', msg(PLAN, 1)], {}, refusal(sec));
  });

  test(`land pages: ${sec} is refused with an answer dated before Asked`, () => {
    const dir = repo([turnText(1, { settles: sec })]);
    write(dir, { [P]: pa, [B(PLAN)]: planBrief([turnText(1, { settles: sec, answer: ansLine(Q, '2026-11-20') })]) });
    // The answer itself, dated before Asked, is uncovered too and is named first
    refuses(dir, ['pages', msg(PLAN, 1, Q, '2026-11-20')], {}, /answer change at tea-stand-roadmap#T1 has no Principal-words trailer that covers it \(and 1 more\)/);
    // the one more is the section: with the answer taken out again, its line is named
    write(dir, { [B(PLAN)]: planBrief([turnText(1, { settles: sec })]) });
    refuses(dir, ['pages', msg(PLAN, 1, Q, '2026-11-20')], {}, refusal(sec));
  });

  test(`land pages: ${sec} is refused when the only fresh answer is to a piece's turn`, () => {
    const dir = makeRepo({ extra: { [P]: pb }, turns: [kitTurn(1, { needs: 'Marlo', answer: '' })] });
    write(dir, {
      [P]: pa,
      'docs/product/briefs/order-form.md': kitBrief({ turns: [kitTurn(1, { needs: 'Marlo', answer: ansLine() })] }),
    });
    refuses(dir, ['pages', msg('order-form', 1)], {}, refusal(sec));
  });

  test(`land pages: ${sec} removed is refused without a fresh answer`, () => {
    const dir = makeRepo({ extra: { [P]: pb } });
    write(dir, { [P]: sec === 'destination' ? top({ dest: '' }) : top({ road: '' }) });
    refuses(dir, ['pages', 'Take the section out'], {}, refusal(sec));
  });
}

test('land pages: a Streams-table edit is refused with a fresh answer to a piece turn', () => {
  const dir = makeRepo({ extra: { [P]: top() }, turns: [kitTurn(1, { needs: 'Marlo', answer: '' })] });
  const edited = top({ summary: 'Tea and cakes' });
  write(dir, {
    [P]: edited,
    'docs/product/briefs/order-form.md': kitBrief({ turns: [kitTurn(1, { needs: 'Marlo', answer: ansLine() })] }),
  });
  refuses(dir, ['pages', msg('order-form', 1)], {}, /^land: refused: top-page change at docs\/product\/platform\.md has no Principal-words trailer that covers it$/);
});

test('land pages: a Streams-table edit lands with a plan turn answered, whatever it names', () => {
  const dir = makeRepo({ extra: { [P]: top(), [B(PLAN)]: planBrief([turnText(1, { settles: 'roadmap' })]) } });
  const edited = top({ summary: 'Tea and cakes' });
  write(dir, { [P]: edited, [B(PLAN)]: planBrief([turnText(1, { settles: 'roadmap', answer: ansLine() })]) });
  succeeds(dir, ['pages', msg(PLAN, 1)]);
  assert.equal(show(dir, 'HEAD', P), edited);
});
