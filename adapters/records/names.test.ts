import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findNames } from '../../core/scripts/test/names.mjs';
import { findProjectNames, loadPrivateWords } from '../../scripts/no-project-names.ts';

// scripts/no-project-names.ts skips everything under adapters/, so this test reads the folder itself.
const HERE = import.meta.dirname;

// The private words, from the same two places scripts/no-project-names.ts takes them. A public copy
// may have none, and then the private-word row below has nothing to look for.
const { words } = loadPrivateWords(join(HERE, '..', '..'), process.env, homedir());

type Input = { path: string; text: string };

// The scan's input step: each file is given to the scans twice, as its path read as text and as its
// contents normalised: NFKD, with the combining marks, the zero-width characters and the soft hyphen
// removed, so a word split by one or written in fullwidth letters is still seen. (Before this, only the contents went
// in, as they were.)
const HIDDEN = new RegExp(
  `[${[0x200b, 0x200c, 0x200d, 0x2060, 0xfeff, 0x00ad].map((cp) => String.fromCharCode(cp)).join('')}]`,
  'g',
);
const MARKS = /\p{M}/gu;
const normalise = (text: string): string => text.normalize('NFKD').replace(MARKS, '').replace(HIDDEN, '');

function scanInputs(files: Input[]): Input[] {
  return files.flatMap((f) => [
    { path: f.path, text: f.path },
    { path: f.path, text: normalise(f.text) },
  ]);
}

function walk(rel: string, out: { path: string; text: string }[]): void {
  for (const e of readdirSync(join(HERE, rel), { withFileTypes: true })) {
    const path = rel === '' ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) walk(path, out);
    else out.push({ path, text: readFileSync(join(HERE, path), 'utf8') });
  }
}

const files: { path: string; text: string }[] = [];
walk('', files);

it('the folder holds files to scan', () => {
  expect(files.length).toBeGreaterThan(10);
});

it('the name scan finds nothing in any file, under the rule the core\'s files get', () => {
  // Each path is given as core/<path inside the folder>: the scan lets the core use the words
  // stream, brief and turn, and this adapter reads the core's records, so it uses them too.
  // The scan still bars the private words it is given.
  const asCore = scanInputs(files).map((f) => ({ path: `core/${f.path}`, text: f.text }));
  expect(findProjectNames(asCore, words)).toEqual([]);
});

it('the name scan finds a private word it is given, in a file name and in a text', () => {
  const inputs = scanInputs([{ path: 'fixtures/zorbwick-notes.md', text: 'see Zorbwick here' }]);
  const asCore = inputs.map((f) => ({ path: `core/${f.path}`, text: f.text }));
  expect(findProjectNames(asCore, ['zorbwick']).map((f) => f.word)).toEqual(['zorbwick', 'zorbwick']);
});

it('the core\'s own names rule finds nothing in any file', () => {
  const found = scanInputs(files).flatMap((f) => findNames(f.path, f.text));
  expect(found).toEqual([]);
});

// The input step, on made-up inputs and a made-up word. A scan here is a plain lower-case search.
describe('the scan input step catches a word the plain scan would miss', () => {
  const WORD = 'zorbwick';
  const ZWSP = String.fromCharCode(0x200b);
  const SHY = String.fromCharCode(0x00ad);
  const fullwidth = (s: string): string => [...s].map((c) => String.fromCharCode(c.charCodeAt(0) - 0x61 + 0xff41)).join('');
  const hits = (inputs: Input[]): boolean => scanInputs(inputs).some((i) => i.text.toLowerCase().includes(WORD));

  it('finds nothing in a clean file', () => {
    expect(hits([{ path: 'fixtures/quiet/notes.md', text: 'harbour lamps and ropes' }])).toBe(false);
  });
  it('the word as text (control)', () => {
    expect(hits([{ path: 'a.md', text: `see ${WORD} here` }])).toBe(true);
  });
  it('the word in a file name', () => {
    expect(hits([{ path: `fixtures/${WORD}-notes.md`, text: 'clean' }])).toBe(true);
  });
  it('the word split by a zero-width space', () => {
    expect(hits([{ path: 'a.md', text: `${WORD.slice(0, 4)}${ZWSP}${WORD.slice(4)}` }])).toBe(true);
  });
  it('the word split by a soft hyphen', () => {
    expect(hits([{ path: 'a.md', text: `${WORD.slice(0, 3)}${SHY}${WORD.slice(3)}` }])).toBe(true);
  });
  it('the word in fullwidth letters', () => {
    expect(hits([{ path: 'a.md', text: fullwidth(WORD) }])).toBe(true);
  });
  it('the word split by each of the other zero-width characters', () => {
    for (const cp of [0x200c, 0x200d, 0x2060, 0xfeff]) {
      expect(hits([{ path: 'a.md', text: `${WORD.slice(0, 4)}${String.fromCharCode(cp)}${WORD.slice(4)}` }])).toBe(true);
    }
  });
  it('the word with a combining acute accent after one of its letters', () => {
    const ACUTE = String.fromCharCode(0x0301);
    expect(hits([{ path: 'a.md', text: `${WORD.slice(0, 4)}${ACUTE}${WORD.slice(4)}` }])).toBe(true);
    expect(hits([{ path: 'a.md', text: `${WORD.slice(0, 1)}${ACUTE}${WORD.slice(1)}` }])).toBe(true);
  });
  it('gives each file twice, to both scans, under its own path', () => {
    const out = scanInputs([{ path: 'x/y.md', text: 'body' }]);
    expect(out).toHaveLength(2);
    expect(out.every((i) => i.path === 'x/y.md')).toBe(true);
  });
});
