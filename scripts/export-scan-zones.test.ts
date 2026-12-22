import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Refusal, loadLists } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import { scanText } from './export-scan.ts';
import type { Kind } from './export-scan.ts';

const base = {
  allow: ['docs/'],
  private: ['secret/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: ['ledger.quillbrook.example'],
  ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'],
  labels: ['com.oldnest.courier'],
  zones: ['Pacific/Fiji', 'America/Argentina/Salta', 'Etc/GMT+3'],
};

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-zones-'));
}

function writeLists(obj: Record<string, unknown>): string {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, JSON.stringify(obj));
  return file;
}

function make(over: Record<string, unknown> = {}): Lists {
  return loadLists(writeLists({ ...base, ...over }), scratch());
}

function kinds(text: string, lists: Lists = make()): Kind[] {
  return [...new Set(scanText('a.md', text, lists).map((f) => f.kind))];
}

const BS = '\\';

test('a named zone is flagged, in upper case and written with a backslash slash', () => {
  for (const t of ['Pacific/Fiji', 'PACIFIC/FIJI', `Pacific${BS}/Fiji`]) {
    expect(scanText('a.md', t, make())).toEqual([{ path: 'a.md', line: 1, kind: 'time-zone' }]);
  }
});

test('a zone that is not listed is not flagged', () => {
  expect(kinds('Europe/Paris')).toEqual([]);
});

test('look-alikes of a listed zone are not flagged', () => {
  for (const t of ['Etc/GMT+30', 'Pacific/Fijian', 'xPacific/Fiji']) {
    expect(kinds(t)).toEqual([]);
  }
});

test('a listed zone inside a path is flagged on either side', () => {
  for (const t of ['Pacific/Fiji/x', 'notes/Pacific/Fiji.md', 'x/Pacific/Fiji']) {
    expect(kinds(t)).toEqual(['time-zone']);
  }
});

test('an encoded zone is flagged as decoded', () => {
  expect(scanText('a.md', 'Pacific%2FFiji', make())).toContainEqual({
    path: 'a.md',
    line: 1,
    kind: 'time-zone',
    decoded: true,
  });
});

test('with zones none, no zone is flagged', () => {
  expect(kinds('Pacific/Fiji', make({ zones: 'none' }))).toEqual([]);
});

function refusal(over: Record<string, unknown>): Refusal {
  const file = writeLists({ ...base, ...over });
  try {
    loadLists(file, scratch());
  } catch (e) {
    expect(e).toBeInstanceOf(Refusal);
    return e as Refusal;
  }
  throw new Error('expected a Refusal');
}

test('refusal: zones missing, in one line', () => {
  const { zones: _zones, ...without } = base;
  const file = writeLists(without);
  let caught: unknown;
  try {
    loadLists(file, scratch());
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Refusal);
  const message = (caught as Refusal).message;
  expect(message).toBe(
    'export lists: zones is missing: add "zones": ["Area/City"] naming the time zones to flag, or "zones": "none"',
  );
  expect(message.includes('\n')).toBe(false);
});

const BAD: [string, unknown][] = [
  ['an empty list', []],
  ['the string None', 'None'],
  ['an empty string', ''],
  ['a number', 5],
  ['a re: entry', ['re:Pacific/.*']],
  ['an entry with no slash', ['Harbourtown']],
  ['an entry with four parts', ['a/b/c/d']],
  ['an entry with leading white space', [' Pacific/Fiji']],
  ['an entry with a hidden character', ['Pacific/Fiji' + String.fromCodePoint(0x200b)]],
];

for (const [name, zones] of BAD) {
  test(`refusal: zones as ${name}`, () => {
    expect(refusal({ zones }).message).toMatch(/^export lists: zones /);
  });
}

test('a listed zone is found in a vectors file too', () => {
  const lists = make({ vectors: ['vec/a.ts'] });
  expect(scanText('vec/a.ts', 'tz = "Pacific/Fiji"', lists)).toEqual([
    { path: 'vec/a.ts', line: 1, kind: 'time-zone' },
  ]);
});

test('a single backslash or a doubled backslash and slash separates the parts', () => {
  for (const t of [`Pacific${BS}Fiji`, `Pacific${BS}${BS}/Fiji`]) {
    expect(scanText('a.md', t, make())).toEqual([{ path: 'a.md', line: 1, kind: 'time-zone' }]);
  }
});
