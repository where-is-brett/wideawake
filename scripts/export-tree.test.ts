import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Refusal, loadLists } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import { exportedPaths } from './export-tree.ts';

const base = {
  allow: ['src/', 'README.md'],
  private: ['notes/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: ['ledger.quillbrook.example'],
  ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'],
  labels: ['com.oldnest.courier'],
  zones: 'none',
};

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-tree-'));
}

function build(obj: unknown): Lists {
  const dir = scratch();
  const file = path.join(dir, 'lists.json');
  fs.writeFileSync(file, JSON.stringify(obj));
  const root = scratch();
  execFileSync('git', ['init', '-q', root]);
  return loadLists(file, root);
}

test('allowed tracked files are kept under their own names', () => {
  const lists = build(base);
  const tracked = ['src/a.ts', 'README.md', 'notes/x.md', 'other.txt'];
  expect(exportedPaths(tracked, lists)).toEqual([
    { path: 'README.md', from: 'README.md' },
    { path: 'src/a.ts', from: 'src/a.ts' },
  ]);
});

test('a documents entry adds its source under the new name', () => {
  const lists = build({ ...base, documents: { 'docs/guide.md': 'notes/public-guide.md' } });
  const result = exportedPaths(['src/a.ts', 'notes/public-guide.md'], lists);
  expect(result).toContainEqual({ path: 'docs/guide.md', from: 'notes/public-guide.md' });
  expect(result.map((r) => r.path)).not.toContain('notes/public-guide.md');
});

test('a documents source that is not tracked is refused', () => {
  const lists = build({ ...base, documents: { 'docs/guide.md': 'notes/public-guide.md' } });
  let caught: unknown;
  try {
    exportedPaths(['src/a.ts'], lists);
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Refusal);
  expect((caught as Refusal).message).toContain('is not a tracked file');
});

test('the result is sorted and the input is untouched', () => {
  const lists = build(base);
  const tracked = ['src/z.ts', 'src/b.ts', 'README.md', 'src/C.ts'];
  const copy = [...tracked];
  const result = exportedPaths(tracked, lists);
  expect(result.map((r) => r.path)).toEqual(['README.md', 'src/C.ts', 'src/b.ts', 'src/z.ts']);
  expect(tracked).toEqual(copy);
});

test('two result paths that differ only in case are refused without naming a path', () => {
  const lists = build(base);
  let caught: unknown;
  try {
    exportedPaths(['src/B.ts', 'src/b.ts'], lists);
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Refusal);
  expect((caught as Refusal).message).toBe('export lists: two exported paths differ only in case');
});

test('NFC and NFD forms of one path are refused as case twins', () => {
  const nfc = `caf${String.fromCodePoint(0xe9)}.md`;
  const nfd = `cafe${String.fromCodePoint(0x301)}.md`;
  const lists = build({ ...base, allow: [nfc, nfd] });
  let caught: unknown;
  try {
    exportedPaths([nfc, nfd], lists);
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Refusal);
  expect((caught as Refusal).message).toBe('export lists: two exported paths differ only in case');
});

test('a result path that is also a folder of another is refused without naming a path', () => {
  const lists = build({ ...base, documents: { 'README.md/x.md': 'notes/public-guide.md' } });
  let caught: unknown;
  try {
    exportedPaths(['README.md', 'notes/public-guide.md'], lists);
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Refusal);
  expect((caught as Refusal).message).toBe('export lists: a file and a folder share a name');
});

test('nothing is kept when nothing is allowed', () => {
  const lists = build({ ...base, allow: ['keep/'] });
  expect(exportedPaths(['src/a.ts', 'README.md'], lists)).toEqual([]);
});
