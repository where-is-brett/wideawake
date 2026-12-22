import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readYaml } from '../lib/yaml.mjs';

const ok = (text) => {
  const r = readYaml(text);
  assert.deepEqual(r.problems, []);
  return r.value;
};

const refused = (text, line, word) => {
  const r = readYaml(text, 'x.yaml');
  assert.ok(r.problems.length > 0, `no problem for ${JSON.stringify(text)}`);
  assert.ok(r.problems.every((p) => p.startsWith('x.yaml: ')), r.problems.join('\n'));
  assert.ok(
    r.problems.some((p) => p.includes(`line ${line}`) && (!word || p.includes(word))),
    `expected line ${line} ${word ?? ''} in:\n${r.problems.join('\n')}`,
  );
};

test('block mappings nest at two-space steps', () => {
  assert.deepEqual(ok('a: 1\nb:\n  c: x\n  d:\n    e: y\nf: z\n'), { a: '1', b: { c: 'x', d: { e: 'y' } }, f: 'z' });
});

test('block sequences of scalars', () => {
  assert.deepEqual(ok('a:\n  - x\n  - y z\nb: q\n'), { a: ['x', 'y z'], b: 'q' });
});

test('flow mappings and sequences of scalars on one line', () => {
  assert.deepEqual(ok('a: {b: c, d: e}\nf: [g, h]\ni: {}\nj: []\n'), { a: { b: 'c', d: 'e' }, f: ['g', 'h'], i: {}, j: [] });
  assert.deepEqual(ok('a: [x, "y, z", \'w\']\n'), { a: ['x', 'y, z', 'w'] });
});

test('plain, single-quoted and double-quoted scalars', () => {
  assert.deepEqual(ok("a: plain words\nb: 'it''s'\nc: \"say \\\"hi\\\"\"\nd: ''\ne: \"a # b\"\n"), {
    a: 'plain words',
    b: "it's",
    c: 'say "hi"',
    d: '',
    e: 'a # b',
  });
});

test('comments start after a space or at line start only', () => {
  assert.deepEqual(ok('# top\na: x # note\nb: c#d\n  # indented\nc: \'y # z\'\n'), { a: 'x', b: 'c#d', c: 'y # z' });
});

test('no value is coerced', () => {
  assert.deepEqual(readYaml('a: off\nb: 0.1.0\nc: yes\nd: 010\n').value, { a: 'off', b: '0.1.0', c: 'yes', d: '010' });
});

test('an empty text reads as an empty mapping', () => {
  assert.deepEqual(readYaml('').value, {});
  assert.deepEqual(readYaml('\n# only a comment\n').value, {});
});

test('a tab is a problem naming its line', () => refused('a: x\n\tb: y\n', 2, 'tab'));
test('an anchor is a problem', () => refused('a: &x y\n', 1, 'anchor'));
test('an alias is a problem', () => refused('a: *x\n', 1, 'alias'));
test('a tag is a problem', () => refused('a: !!str y\n', 1, 'tag'));
test('a document marker is a problem', () => refused('---\na: b\n', 1));
test('a multi-line scalar is a problem', () => refused('a: |\n  text\n', 1, 'multi-line'));
test('a folded scalar is a problem', () => refused('a: >\n  text\n', 1, 'multi-line'));
test('a key twice is a problem', () => refused('a: x\nb: y\na: z\n', 3, 'duplicate'));
test('an odd indent is a problem', () => refused('a:\n   b: x\n', 2, 'indent'));
test('a four-space step is a problem', () => refused('a:\n    b: x\n', 2, 'indent'));
test('a nested flow value is a problem', () => refused('a: [[x]]\n', 1));
test('an empty item in a flow list is a problem', () => refused('a: [x,,y]\n', 1, 'empty'));
test('a trailing comma in a flow list is a problem', () => refused('a: [a, ]\n', 1, 'empty'));
test('an empty item in a flow mapping is a problem', () => refused('a: {b: c,, d: e}\n', 1, 'empty'));
test('an unterminated flow value is a problem', () => refused('a: [x, y\nb: z\n', 1));
test('a mapping on one line outside braces is a problem', () => refused('a: b: c\n', 1));
test('a list item that is not a scalar is a problem', () => refused('a:\n  - {b: c}\n', 2));
test('a line that is not key: value is a problem', () => refused('a: x\njust words\n', 2));

test('the reader never throws', () => {
  for (const bad of [undefined, null, 5, '{', '- x\n', 'a: "unterminated\n', ':\n']) {
    const r = readYaml(bad);
    assert.ok(Array.isArray(r.problems));
  }
});
