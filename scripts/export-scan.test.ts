import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadLists } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import { scanListsIn, scanText } from './export-scan.ts';

const base = {
  allow: ['docs/'],
  private: ['secret/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: ['ledger.quillbrook.net'],
  ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'],
  labels: ['com.oldnest.courier'],
  zones: 'none',
};

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-scan-'));
}

function make(over: Record<string, unknown> = {}): Lists {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, JSON.stringify({ ...base, ...over }));
  return loadLists(file, scratch());
}

test('a private word in any case is private-word at its line', () => {
  expect(scanText('a.md', 'a\nQuillBrook b', make())).toEqual([
    { path: 'a.md', line: 2, kind: 'private-word' },
  ]);
});

test('the old name, a host, an id and a label each give their own kind', () => {
  const text = [
    'oldnest',
    'ledger.quillbrook.net',
    '0f1e2d3c-4b5a-4968-8776-655443322110',
    'com.oldnest.courier',
  ].join('\n');
  expect(scanText('a.md', text, make())).toEqual([
    { path: 'a.md', line: 1, kind: 'old-name' },
    { path: 'a.md', line: 2, kind: 'private-host' },
    { path: 'a.md', line: 2, kind: 'private-word' },
    { path: 'a.md', line: 3, kind: 'private-id' },
    { path: 'a.md', line: 4, kind: 'label' },
    { path: 'a.md', line: 4, kind: 'old-name' },
  ]);
});

test("a word split by + across literals is found at the first part's line", () => {
  const expected = [{ path: 'a.ts', line: 1, kind: 'private-word' }];
  expect(scanText('a.ts', "const a = 'quill' + 'brook';", make())).toEqual(expected);
  expect(scanText('a.ts', "'quill' +\n  'brook'", make())).toEqual(expected);
  expect(scanText('a.ts', 'x\n"quill" +\n"brook"', make())).toEqual([
    { path: 'a.ts', line: 2, kind: 'private-word' },
  ]);
});

test('a host split by + across literals is found in the joined form', () => {
  expect(scanText('a.ts', "const h = 'ledger.' + 'quillbrook.net';", make())).toEqual([
    { path: 'a.ts', line: 1, kind: 'private-host' },
    { path: 'a.ts', line: 1, kind: 'private-word' },
  ]);
});

test('a word split by punctuation is found', () => {
  expect(scanText('a.md', 'q-u-i-l-l-b-r-o-o-k', make())).toEqual([
    { path: 'a.md', line: 1, kind: 'private-word' },
  ]);
});

test('a short plain entry is not matched letters-only', () => {
  const lists = make({ words: ['quillbrook'], oldNames: ['owl'] });
  expect(scanText('a.md', 'o wl', lists)).toEqual([]);
  expect(scanText('a.md', 'owl', lists)).toEqual([{ path: 'a.md', line: 1, kind: 'old-name' }]);
});

test('a re: entry is matched raw', () => {
  const lists = make({ oldNames: ['re:oldnest-[a-z]+'] });
  expect(scanText('a.md', 'oldnest-install', lists)).toEqual([
    { path: 'a.md', line: 1, kind: 'old-name' },
  ]);
});

test('CRLF, no final newline and the empty file', () => {
  const lists = make();
  expect(scanText('a.md', 'x\r\nquillbrook', lists)).toEqual([
    { path: 'a.md', line: 2, kind: 'private-word' },
  ]);
  expect(scanText('a.md', 'quillbrook\r\nx\r\n', lists)).toEqual([
    { path: 'a.md', line: 1, kind: 'private-word' },
  ]);
  expect(scanText('a.md', '', lists)).toEqual([]);
});

test('a split across CRLF lines is reported at the first part', () => {
  expect(scanText('a.ts', "x\r\n'quill' +\r\n  'brook'\r\ny", make())).toEqual([
    { path: 'a.ts', line: 2, kind: 'private-word' },
  ]);
});

test('one finding per line and kind', () => {
  expect(scanText('a.md', 'quillbrook and quillbrook', make())).toEqual([
    { path: 'a.md', line: 1, kind: 'private-word' },
  ]);
});

test('a clean text gives nothing', () => {
  expect(scanText('a.md', 'nothing here\nat all', make())).toEqual([]);
});

test('scanListsIn finds kinds in a short text', () => {
  const kinds = scanListsIn('Quill Brook <q@ledger.quillbrook.net>', make());
  expect(kinds).toContain('private-word');
  expect(kinds).toContain('private-host');
});

test('scanListsIn gives nothing for a clean text', () => {
  expect(scanListsIn('Pat Example <pat@example.org>', make())).toEqual([]);
});

test('matchers keep lastIndex at 0 after a scan', () => {
  const lists = make();
  scanText('a.md', 'quillbrook oldnest ledger.quillbrook.net', lists);
  scanText('a.md', "'quill' + 'brook'\n0f1e2d3c-4b5a-4968-8776-655443322110", lists);
  for (const group of [lists.words, lists.oldNames, lists.hosts, lists.ids, lists.labels]) {
    for (const matcher of group) expect(matcher.re.lastIndex).toBe(0);
  }
});

const cp = (...codes: number[]): string => String.fromCodePoint(...codes);
const word1 = [{ path: 'a.md', line: 1, kind: 'private-word' }];

test('folding: an accented letter, full-width letters, a dotless i and a long s are found', () => {
  expect(scanText('a.md', `qu${cp(0xed)}llbrook`, make())).toEqual(word1);
  const wide = [...'QUILLBROOK'].map((c) => cp(c.charCodeAt(0) + 0xfee0)).join('');
  expect(scanText('a.md', wide, make())).toEqual(word1);
  expect(scanText('a.md', `qu${cp(0x131)}llbrook`, make())).toEqual(word1);
  expect(scanText('a.md', `sa${cp(0x17f)}${cp(0x17f)}y`, make({ words: ['sassy'] }))).toEqual(word1);
});

test('folding: a Greek word in capitals, split by hyphens, is found', () => {
  const lists = make({ words: [cp(0x3b5, 0x3bb, 0x3bb, 0x3ac, 0x3c2)] });
  const text = [cp(0x395), cp(0x39b), cp(0x39b), cp(0x386), cp(0x3a3)].join('-');
  expect(scanText('a.md', text, lists)).toEqual(word1);
});

test('a second form keeps letters and digits, so an id split by punctuation is found', () => {
  expect(scanText('a.md', "['0f1e2d3c-4b5a-4968', '-8776-655443322110'].join('')", make())).toEqual([
    { path: 'a.md', line: 1, kind: 'private-id' },
  ]);
  expect(scanText('a.md', "'0f1e2d3c-4b5a-4968' +\n\n'-8776-655443322110'", make())).toEqual([
    { path: 'a.md', line: 1, kind: 'private-id' },
  ]);
  expect(scanText('a.md', '"ledger." +\n\n"quillbrook.net"', make())).toEqual([
    { path: 'a.md', line: 1, kind: 'private-host' },
    { path: 'a.md', line: 3, kind: 'private-word' },
  ]);
});

test('the joined form also removes a template hole, a line comment and .concat', () => {
  expect(scanText('a.ts', 'const a = `quill${sep}brook`;', make())).toEqual(word1.map((f) => ({ ...f, path: 'a.ts' })));
  expect(scanText('a.ts', "'quill' + // x\n'brook'", make())).toEqual(word1.map((f) => ({ ...f, path: 'a.ts' })));
  expect(scanText('a.ts', "'quill'.concat('brook')", make())).toEqual(word1.map((f) => ({ ...f, path: 'a.ts' })));
  expect(scanText('a.ts', "'0f1e2d3c-4b5a-4968'.concat('-8776-655443322110')", make())).toEqual([
    { path: 'a.ts', line: 1, kind: 'private-id' },
  ]);
});

test('a chained or wrapped .concat is joined', () => {
  for (const text of [
    "'x'.concat('quill').concat('brook')",
    "('quill').concat('brook')",
    "String('quill').concat('brook')",
  ]) {
    expect(scanText('a.ts', text, make())).toEqual([{ path: 'a.ts', line: 1, kind: 'private-word' }]);
  }
});

test('a template hole stays on one line', () => {
  expect(scanText('a.ts', "a ${ b\n\n'zo' + 'rk'\n\n c }", make({ words: ['re:zork'] }))).toEqual([
    { path: 'a.ts', line: 3, kind: 'private-word' },
  ]);
});

test('a long line of + // comments scans in linear time', () => {
  const text = ("'a' + //" + 'x'.repeat(92)).repeat(20000);
  const start = performance.now();
  scanText('a.ts', text, make());
  expect(performance.now() - start).toBeLessThan(8000);
}, 120000);

test('the line maps stay right after a ligature or a lone combining mark', () => {
  expect(scanText('a.md', 'x\n' + String.fromCodePoint(0xfb01) + '\nquillbrook', make())).toEqual([
    { path: 'a.md', line: 3, kind: 'private-word' },
  ]);
  expect(scanText('a.md', 'x\n' + String.fromCodePoint(0x301) + 'quillbrook', make())).toEqual([
    { path: 'a.md', line: 2, kind: 'private-word' },
  ]);
});

test('a word split over two lines is found at the first line', () => {
  expect(scanText('a.md', 'quill\nbrook', make())).toEqual(word1);
});

test('a re: entry is also used in the folded forms', () => {
  expect(scanText('a.md', 'q-u-i-l-l-b-r-o-o-k', make({ words: ['re:quillbrook'] }))).toEqual(word1);
});

test('a re: word is found through spaces, hyphens and underscores', () => {
  for (const text of ['the Quill Brook plan', 'quill-brook', 'quill_brook']) {
    expect(scanText('a.md', text, make({ words: ['re:quillbrook'] }))).toEqual(word1);
  }
});

test('home paths: case, whole names and non-ASCII names', () => {
  const kinds = (t: string): string[] => scanText('a.md', t, make()).map((f) => f.kind);
  for (const t of ['/Users/owner-zed/', `/home/${String.fromCodePoint(0xd8)}yvind/`]) {
    expect(kinds(t)).toContain('home-path');
  }
  expect(kinds('/Users/owner/x')).not.toContain('home-path');
});

test('a line comment, or a newline before .concat, still joins the literals', () => {
  expect(scanText('a.ts', "'quill' + // note\n'brook'", make())).toEqual(word1.map((f) => ({ ...f, path: 'a.ts' })));
  expect(scanText('a.ts', "'quill'\n.concat('brook')", make())).toEqual(word1.map((f) => ({ ...f, path: 'a.ts' })));
});

test('a join inside a template hole is found by a re: entry', () => {
  const text = 'const a = `${' + "'quill' + 'brook'" + '}`;';
  expect(scanText('a.ts', text, make({ words: ['re:quillbrook'] }))).toEqual(word1.map((f) => ({ ...f, path: 'a.ts' })));
});

test('a zero-length re: match is reported', () => {
  const lists = make({ words: ['re:(?=quill)'] });
  expect(scanText('a.md', 'a quillbrook', lists)).toEqual([
    { path: 'a.md', line: 1, kind: 'private-word' },
  ]);
});
