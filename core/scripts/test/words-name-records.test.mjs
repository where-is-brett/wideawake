// The optional "- Protected:" line on a principal's turn: the reader, the
// problems it reports, the identity, the status report's key, the kit's one parameter and the gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fsTree } from '../lib/tree.mjs';
import * as records from '../lib/records.mjs';
import { statusJsonText, buildStatus } from '../lib/report.mjs';
import { CTX } from './fixture.mjs';
import { turn, brief, makeRepo, write, refuses, BRIEF } from './land-kit.mjs';

// Every character outside plain ASCII is built from its code point, never typed.
const BS = String.fromCodePoint(92);
const cp = (n) => String.fromCodePoint(n);
const OLD_TURN = `### T1: Question 1?
- Needs: lead
- Options: a; b
- Proposed: a
- Basis: guess
- If otherwise: change it
- Meanwhile: use a
- Asked: 2026-11-21
- Answer: lead, 2026-11-22
`;

const { readBrief, protectedEntryProblem } = records;
const read = (turns) => readBrief(brief({ turns }), BRIEF, CTX);
const readOne = (entries) => read([turn(1, { protectedPaths: entries })]);
const bad = (entries, e) => {
  const r = readOne(entries);
  const hit = r.problems.filter((p) => p.includes(`turn T1: Protected entry "${e}" `));
  assert.equal(hit.length, 1, `one problem for ${JSON.stringify(e)}: ${JSON.stringify(r.problems)}`);
  assert.ok(hit[0].split(`Protected entry "${e}" `)[1].length > 0, 'a reason follows');
  return r;
};

test('the kit: turn without the option is byte-identical, with it the line sits between Asked and Answer', () => {
  assert.equal(turn(1), OLD_TURN);
  assert.equal(turn(1, { needs: 'Marlo', answer: 'x' }), OLD_TURN.replace('Needs: lead', 'Needs: Marlo').replace('lead, 2026-11-22', 'x'));
  assert.equal(
    turn(1, { protectedPaths: ['.claude/hooks/', 'scripts/land'] }),
    OLD_TURN.replace('- Answer:', '- Protected: .claude/hooks/; scripts/land\n- Answer:'),
  );
});

test('a turn without the line reads as before', () => {
  const r = read([turn(1)]);
  assert.deepEqual(r.problems, []);
  assert.equal(r.value.turns[0].protectedPaths, null);
  assert.equal(r.value.turns[0].identity, OLD_TURN.split('\n').slice(0, 8).join('\n'));
});

test('the line reads its entries', () => {
  const r = readOne(['.claude/hooks/', 'scripts/land']);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.value.turns[0].protectedPaths, ['.claude/hooks/', 'scripts/land']);
  assert.equal(
    r.value.turns[0].identity,
    OLD_TURN.split('\n').slice(0, 8).join('\n') + '\n- Protected: .claude/hooks/; scripts/land',
  );
});

test('the line joins the identity', () => {
  const a = readOne(['a/b']).value.turns[0].identity;
  const b = readOne(['a/c']).value.turns[0].identity;
  const none = read([turn(1)]).value.turns[0].identity;
  assert.notEqual(a, b);
  assert.notEqual(a, none);
});

test('the line is placed between Asked and Answer', () => {
  const text = turn(1).replace('- Asked: 2026-11-21\n', '- Protected: a/b\n- Asked: 2026-11-21\n');
  const r = read([text]);
  assert.ok(r.problems.some((p) => p.includes('turn T1: its lines are out of order')), JSON.stringify(r.problems));
  const after = turn(1).replace('- Answer: lead, 2026-11-22\n', '- Answer: lead, 2026-11-22\n- Protected: a/b\n');
  assert.ok(read([after]).problems.some((p) => p.includes('turn T1: its lines are out of order')));
});

test('bad entries are problems', () => {
  for (const e of ['/', '.', './', '**']) bad(['a/b', e], e);
  bad(['/abs/path'], '/abs/path');
  bad(['a/./b'], 'a/./b');
  bad(['a/../b'], 'a/../b');
  bad(['a/..'], 'a/..');
  bad([`a${BS}b`], `a${BS}b`);
  for (const e of ['a/*.js', 'a/?', 'a/[x]', 'a/{b,c}']) bad(['ok/x', e], e);
});

test('an empty entry is a problem, and so is a line with nothing after it', () => {
  const mid = readOne(['a/b', '', 'c/d']);
  assert.ok(mid.problems.some((p) => p.includes('turn T1: Protected entry "" ')), JSON.stringify(mid.problems));
  const none = readOne([]);
  assert.ok(none.problems.some((p) => p.includes('turn T1: Protected entry "" ')), JSON.stringify(none.problems));
});

test('bad entries from addition a: control, invisible and edge-space characters', () => {
  for (const code of [0x07, 0x200b, 0xa0, 0xfeff, 0x2028, 0x2029]) {
    const e = `b${cp(code)}c`;
    bad(['ok/x', e], e);
  }
  // a leading and a trailing space after the split (the line is joined on "; ")
  const lead = readOne(['a/b', ' c/d']);
  assert.ok(lead.problems.some((p) => p.includes('turn T1: Protected entry " c/d" ')), JSON.stringify(lead.problems));
  const trail = readOne(['a/b ', 'c/d']);
  assert.ok(trail.problems.some((p) => p.includes('turn T1: Protected entry "a/b " ')), JSON.stringify(trail.problems));
});

test('an invisible character at the very start of the field is a problem', () => {
  for (const code of [0xa0, 0xfeff]) {
    const r = readOne([`${cp(code)}a/b`]);
    const hit = r.problems.filter((p) => p.includes('turn T1: Protected'));
    assert.equal(hit.length, 1, `one problem for U+${code.toString(16)}: ${JSON.stringify(r.problems)}`);
    assert.equal(r.problems.length, 1, JSON.stringify(r.problems));
  }
  assert.deepEqual(readOne(['a/b']).problems, []);
});

test('a repeated entry is a problem', () => {
  const r = bad(['a/b', 'A/b'], 'A/b');
  assert.equal(r.problems.length, 1);
  assert.deepEqual(readOne(['a/b', 'a/c']).problems, []);
});

test('protectedEntryProblem names a reason for a bad entry and null for a good one', () => {
  assert.equal(protectedEntryProblem('.claude/hooks/'), null);
  assert.equal(protectedEntryProblem('scripts/land'), null);
  for (const e of ['', '/', '.', './', '**', '/a', 'a/./b', 'a/../b', 'a*', `a${BS}b`, ' a', 'a ', `a${cp(0x200b)}b`]) {
    const p = protectedEntryProblem(e);
    assert.equal(typeof p, 'string', JSON.stringify(e));
    assert.ok(p.length > 0);
  }
});

const waiting = (protectedPaths) => makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths })] });

test('status.json carries the field verbatim, right after asked', () => {
  const dir = waiting(['.claude/hooks/', 'scripts/land']);
  const item = buildStatus(fsTree(dir)).principal_list[0];
  assert.deepEqual(item.protected, ['.claude/hooks/', 'scripts/land']);
  const keys = Object.keys(item);
  assert.equal(keys.indexOf('protected'), keys.indexOf('asked') + 1);
});

test('status.json of a turn without the line has no protected key and is unchanged', () => {
  const dir = waiting(undefined);
  const t = fsTree(dir);
  const item = buildStatus(t).principal_list[0];
  assert.equal('protected' in item, false);
  assert.deepEqual(Object.keys(item), [
    'brief', 'turn', 'question', 'options', 'proposed', 'basis', 'if_otherwise', 'meanwhile', 'asked',
    'where_this_sits', 'what_it_is_for', 'holds_up',
  ]);
  const text = statusJsonText(t);
  assert.equal(text.includes('"protected"'), false);
  assert.equal(JSON.stringify(JSON.parse(text), null, 2) + '\n', text);
  assert.equal(JSON.stringify(buildStatus(t), null, 2) + '\n', text);
});

test('compatibility forms are problems, because the checks also run on the normed entry', () => {
  const dots = cp(0xff0e) + cp(0xff0e);
  const stars = cp(0xff0a) + cp(0xff0a);
  const rows = [
    `a/${dots}/b`,
    stars,
    `a${cp(0xff3c)}b`,
    `${cp(0xff0f)}a`,
    `a/${cp(0xff0a)}`,
  ];
  for (const e of rows) {
    assert.equal(typeof protectedEntryProblem(e), 'string', JSON.stringify(e));
    bad(['ok/x', e], e);
  }
});

test('an entry holding a semicolon is a problem, and so is a last entry left by a line ending in "; "', () => {
  assert.equal(typeof protectedEntryProblem('a/b;c/d'), 'string');
  const mid = readOne(['a/b;c/d']);
  assert.ok(mid.problems.some((p) => p.includes('turn T1: Protected entry "a/b;c/d" ')), JSON.stringify(mid.problems));
  const tail = readOne(['a/b', '']);
  assert.deepEqual(tail.value.turns[0].protectedPaths, ['a/b;']);
  assert.ok(tail.problems.some((p) => p.includes('turn T1: Protected entry "a/b;" ')), JSON.stringify(tail.problems));
});

test('the gate freezes it: a pages landing that edits an open turn Protected line is refused', () => {
  const dir = makeRepo({ turns: [turn(1, { protectedPaths: ['a/b'] })] });
  write(dir, { [BRIEF]: brief({ turns: [turn(1, { protectedPaths: ['a/c'] })] }) });
  refuses(dir, ['pages', 'edit the protected line'], {}, /turn T1 is changed or removed \(only its Answer may change\)/);
});
