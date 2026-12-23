import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classify, loadLists } from './export-lists.ts';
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

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-read-'));
}

function loadText(text: string): Lists {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, text);
  return loadLists(file, scratch());
}

function make(over: Record<string, unknown> = {}): Lists {
  return loadText(JSON.stringify({ ...base, ...over }));
}

test('read is path to hash, and missing means none', () => {
  expect(make({ read: { 'docs/a.md': HASH } }).read).toEqual(new Map([['docs/a.md', HASH]]));
  expect(make().read).toEqual(new Map());
});

test('read neither allows a path nor lists an image', () => {
  const lists = make({ read: { 'extra/a.png': HASH } });
  expect(classify('extra/a.png', lists)).toBe('unlisted');
  expect(scanFile('extra/a.png', Uint8Array.from([0x89, 0]), '100644', lists).map((f) => f.kind)).toEqual(['binary']);
});

test('read refuses what pictures refuses', () => {
  for (const value of ['abc', HASH.toUpperCase(), `${HASH}a`, 1, null]) {
    expect(() => make({ read: { 'docs/a.md': value } })).toThrow(/read has an entry whose value is not/);
  }
  expect(() => make({ read: { 'secret/a.md': HASH } })).toThrow(/read has a path that is also private/);
  for (const value of [['docs/a.md'], 'docs/a.md', null]) {
    expect(() => make({ read: value })).toThrow(/read must be an object/);
  }
  const twice = JSON.stringify({ ...base, read: { 'docs/a.md': HASH } })
    .replace(`"docs/a.md":"${HASH}"`, `"docs/a.md":"${HASH}","docs/A.md":"${HASH}"`);
  expect(() => loadText(twice)).toThrow(/read has a path given twice/);
  for (const p of ['', '/docs/a.md', 'docs/../a.md', 'docs/', 'docs/*.md']) {
    expect(() => make({ read: { [p]: HASH } })).toThrow(/read/);
  }
});

test('read takes a documents destination that is also private; pictures does not', () => {
  const over = { private: ['NOTES.md', 'secret/'], documents: { 'NOTES.md': 'secret/public-notes.md' } };
  expect(make({ ...over, read: { 'NOTES.md': HASH } }).read.size).toBe(1);
  expect(() => make({ ...over, pictures: { 'NOTES.md': HASH } })).toThrow(/pictures has a path that is also private/);
  expect(() => make({ ...over, read: { 'secret/public-notes.md': HASH } })).toThrow(/read has a path that is also private/);
  expect(() => make({ ...over, read: { 'notes.md': HASH } })).toThrow(/read has a path that is also private/);
});
