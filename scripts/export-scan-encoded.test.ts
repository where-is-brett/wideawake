import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadLists } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import { decodeLine, scanFile, scanText } from './export-scan.ts';
import { formatFindings } from './export-tree.ts';

const base = {
  allow: ['docs/'],
  private: ['secret/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: ['ledger.quillbrook.example'],
  ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'],
  labels: ['com.oldnest.courier'],
  zones: 'none',
};

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-encoded-'));
}

function make(over: Record<string, unknown> = {}): Lists {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, JSON.stringify({ ...base, ...over }));
  return loadLists(file, scratch());
}

const BS = '\\';

test('found: decimal entity gives email, decoded', () => {
  expect(scanText('a.md', 'ok\n' + 'ana&#64;sample-mail.net', make())).toContainEqual({
    path: 'a.md',
    line: 2,
    kind: 'email',
    decoded: true,
  });
});

test('found: hex entity gives email, decoded', () => {
  expect(scanText('a.md', 'ok\n' + 'ana&#x40;sample-mail.net', make())).toContainEqual({
    path: 'a.md',
    line: 2,
    kind: 'email',
    decoded: true,
  });
});

test('found: named entity gives email, decoded', () => {
  expect(scanText('a.md', 'ok\n' + 'ana&commat;sample-mail.net', make())).toContainEqual({
    path: 'a.md',
    line: 2,
    kind: 'email',
    decoded: true,
  });
});

test('found: backslash-u escape gives private-word, decoded', () => {
  expect(scanText('a.md', 'ok\n' + BS + 'u0071' + 'uillbrook', make())).toContainEqual({
    path: 'a.md',
    line: 2,
    kind: 'private-word',
    decoded: true,
  });
});

test('found: percent escape gives private-word, decoded', () => {
  expect(scanText('a.md', 'ok\n' + 'quill%62rook', make())).toContainEqual({
    path: 'a.md',
    line: 2,
    kind: 'private-word',
    decoded: true,
  });
});

test('found: double percent encoding gives email, decoded', () => {
  expect(scanText('a.md', 'ok\n' + 'ana%2540sample-mail.net', make())).toContainEqual({
    path: 'a.md',
    line: 2,
    kind: 'email',
    decoded: true,
  });
});

test('found: double entity encoding gives email, decoded', () => {
  expect(scanText('a.md', 'ok\n' + 'ana&amp;#64;sample-mail.net', make())).toContainEqual({
    path: 'a.md',
    line: 2,
    kind: 'email',
    decoded: true,
  });
});

test('found: backslash-u with braces gives private-word, decoded', () => {
  expect(scanText('a.md', 'ok\n' + BS + 'u{71}' + 'uillbrook', make())).toContainEqual({
    path: 'a.md',
    line: 2,
    kind: 'private-word',
    decoded: true,
  });
});

test('found: backslash-x escape gives private-word, decoded', () => {
  expect(scanText('a.md', 'ok\n' + BS + 'x71' + 'uillbrook', make())).toContainEqual({
    path: 'a.md',
    line: 2,
    kind: 'private-word',
    decoded: true,
  });
});

test('raw wins: one email finding on line 1, no decoded property', () => {
  const found = scanText('a.md', 'ana@sample-mail.net &#64;', make()).filter(
    (f) => f.kind === 'email',
  );
  expect(found).toEqual([{ path: 'a.md', line: 1, kind: 'email' }]);
});

test('no invisible finding: the source holds the escape, not the character', () => {
  const text = "const zw = '" + BS + 'u200b' + "';";
  const found = scanText('a.ts', text, make()).filter((f) => f.kind === 'invisible');
  expect(found).toEqual([]);
});

test('no finding: a percent sign and a named space entity', () => {
  expect(scanText('a.md', 'up 100% and a&nbsp;b', make())).toEqual([]);
});

test('decodeLine: an encoded line break becomes a space', () => {
  const out = decodeLine('a%0Ab');
  expect(out).not.toContain('\n');
  const bad = [...out].filter((c) => {
    const n = c.codePointAt(0) as number;
    return n < 0x20 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029;
  });
  expect(bad).toEqual([]);
  expect(out).toBe('a b');
});

test('decodeLine: never longer than the raw line', () => {
  const s = '&#x10FFFF;'.repeat(200) + '%41'.repeat(200) + (BS + 'u{10FFFF}').repeat(200);
  expect(decodeLine(s).length).toBeLessThanOrEqual(s.length);
});

test('decodeLine: stops after three rounds', () => {
  // The input is a percent sign, then five pairs of "25", then "41".
  // Each round changes the leading "%25" into "%", which removes one "25" pair.
  // After three rounds two pairs are left: "%" + "2525" + "41".
  expect(decodeLine('%252525252541')).toBe('%252541');
});

test('decodeLine: plain text is unchanged', () => {
  expect(decodeLine('plain text')).toBe('plain text');
});

test('report line: a decoded finding is marked', () => {
  const out = formatFindings([{ path: 'a.md', line: 2, kind: 'email', decoded: true }], make());
  expect(out.split('\n')).toContain('a.md:2: email (decoded)');
});

test('token: integrity prefix with a base64url run is a key shape', () => {
  const found = scanText('a.md', 'sha512-AAAA_aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7bC9d', make());
  expect(found.map((f) => f.kind as string)).toContain('key-shape');
});

test('encoded line: percent newline before an entity keeps the line number', () => {
  const found = scanText('a.md', 'a%0Ab\nana&#64;sample-mail.net\nok', make());
  expect(found).toContainEqual({ path: 'a.md', line: 2, kind: 'email', decoded: true });
  expect(found.filter((f) => f.line === 1 || f.line === 3)).toEqual([]);
});

test('encoded line: entity on the first line', () => {
  expect(scanText('a.md', 'ana&#64;sample-mail.net\nok\nok', make())).toContainEqual({
    path: 'a.md',
    line: 1,
    kind: 'email',
    decoded: true,
  });
});

test('encoded: decimal entity without a semicolon', () => {
  expect(scanText('a.md', 'ok\n' + 'ana&#64sample-mail.net', make())).toContainEqual({
    path: 'a.md',
    line: 2,
    kind: 'email',
    decoded: true,
  });
});

test('encoded: decimal entity with leading zeros', () => {
  expect(scanText('a.md', 'ok\n' + 'ana&#00000064;sample-mail.net', make())).toContainEqual({
    path: 'a.md',
    line: 2,
    kind: 'email',
    decoded: true,
  });
});

test('encoded: hex entity with leading zeros', () => {
  expect(scanText('a.md', 'ok\n' + 'ana&#x0000040;sample-mail.net', make())).toContainEqual({
    path: 'a.md',
    line: 2,
    kind: 'email',
    decoded: true,
  });
});

test('encoded: braced escape with leading zeros', () => {
  expect(scanText('a.md', BS + 'u{0000071}' + 'uillbrook', make())).toContainEqual({
    path: 'a.md',
    line: 1,
    kind: 'private-word',
    decoded: true,
  });
});

test('encoded: surrogate pair escape folds to a letter', () => {
  expect(scanText('a.md', BS + 'ud835' + BS + 'udc2a' + 'uillbrook', make())).toContainEqual({
    path: 'a.md',
    line: 1,
    kind: 'private-word',
    decoded: true,
  });
});

test('encoded: braced surrogate pair escape folds to a letter', () => {
  expect(scanText('a.md', BS + 'u{D835}' + BS + 'u{DC2A}' + 'uillbrook', make())).toContainEqual({
    path: 'a.md',
    line: 1,
    kind: 'private-word',
    decoded: true,
  });
});

test('encoded: plain high half with a braced low half folds to a letter', () => {
  expect(scanText('a.md', BS + 'uD835' + BS + 'u{DC2A}' + 'uillbrook', make())).toContainEqual({
    path: 'a.md',
    line: 1,
    kind: 'private-word',
    decoded: true,
  });
});

test('encoded: braced high half with a plain low half folds to a letter', () => {
  expect(scanText('a.md', BS + 'u{D835}' + BS + 'uDC2A' + 'uillbrook', make())).toContainEqual({
    path: 'a.md',
    line: 1,
    kind: 'private-word',
    decoded: true,
  });
});

test('token: long dashed base64url run after a hash prefix is a key shape', () => {
  const k = scanText('a.md', 'sha512-AAAA-aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7bC9d', make()).map((f) => f.kind);
  expect(k).toContain('key-shape');
});

test('path finding keeps the decoded mark', () => {
  const found = scanFile('docs/ana&#64;sample-mail.net.md', new TextEncoder().encode('ok\n'), '100644', make());
  expect(found).toContainEqual({ path: 'docs/ana&#64;sample-mail.net.md', line: 0, kind: 'email', decoded: true });
});
