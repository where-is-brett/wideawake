import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadLists } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import { scanFile } from './export-scan.ts';

const base = {
  allow: ['docs/'],
  private: ['secret/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: [],
  ids: [],
  labels: [],
  zones: 'none',
};
const HASH = '9c4e1f7a'.repeat(8);
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-pictures-'));
}

function loadText(text: string): Lists {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, text);
  return loadLists(file, scratch());
}

function make(over: Record<string, unknown> = {}): Lists {
  return loadText(JSON.stringify({ ...base, ...over }));
}

test('pictures is read as path to hash, and missing means none', () => {
  expect(make({ pictures: { 'docs/a.png': HASH } }).pictures).toEqual(new Map([['docs/a.png', HASH]]));
  expect(make().pictures).toEqual(new Map());
});

test('a path in pictures counts as a listed image', () => {
  const kindsOf = (lists: Lists, p: string): string[] => scanFile(p, PNG, '100644', lists).map((f) => f.kind);
  const lists = make({ pictures: { 'docs/a.png': HASH } });
  expect(kindsOf(lists, 'docs/a.png')).toEqual([]);
  expect(kindsOf(lists, 'docs/b.png')).toEqual(['binary']);
  expect(kindsOf(make(), 'docs/a.png')).toEqual(['binary']);
});

test('a lists object made by hand without pictures is tolerated', () => {
  const lists = make() as Partial<Lists> & Lists;
  delete (lists as { pictures?: unknown }).pictures;
  expect(scanFile('docs/a.png', PNG, '100644', lists).map((f) => f.kind)).toEqual(['binary']);
});

test('pictures refuses a value that is no hash', () => {
  for (const value of ['', 'abc', HASH.slice(1), `${HASH}a`, HASH.toUpperCase(), `${HASH.slice(1)}g`, ` ${HASH}`, `${HASH}\n`, 1, null, [HASH]]) {
    expect(() => make({ pictures: { 'docs/a.png': value } })).toThrow(/pictures has an entry whose value is not/);
  }
});

test('pictures refuses a path that is also private', () => {
  for (const p of ['secret/a.png', 'Secret/a.png']) {
    expect(() => make({ pictures: { [p]: HASH } })).toThrow(/pictures has a path that is also private/);
  }
});

test('pictures takes a path that allow lists inside a private folder', () => {
  const lists = make({ allow: ['docs/', 'secret/open/'], pictures: { 'secret/open/a.png': HASH } });
  expect(lists.pictures.size).toBe(1);
});

test('pictures refuses an array or a plain value', () => {
  for (const value of [['docs/a.png'], 'docs/a.png', null, 1]) {
    expect(() => make({ pictures: value })).toThrow(/pictures must be an object/);
  }
});

test('pictures refuses a path given twice', () => {
  const text = JSON.stringify({ ...base, pictures: { 'docs/a.png': HASH } });
  const twice = text.replace(`"docs/a.png":"${HASH}"`, `"docs/a.png":"${HASH}","docs\\/a.png":"${'0'.repeat(64)}"`);
  expect(() => loadText(twice)).toThrow(/pictures has a path given twice/);
  expect(() => make({ pictures: { 'docs/a.png': HASH, 'docs/A.png': HASH } })).toThrow(/pictures has a path given twice/);
});

test('pictures refuses a path that is not a plain file path', () => {
  for (const p of ['', '/docs/a.png', 'docs/../a.png', 'docs/', 'docs/*.png', 're:a', 'docs/a\u200b.png']) {
    expect(() => make({ pictures: { [p]: HASH } })).toThrow(/pictures/);
  }
});
