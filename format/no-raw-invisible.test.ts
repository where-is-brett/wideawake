import { readdirSync, readFileSync } from 'node:fs';
import { BARRED, hasBarred } from './contract.js';

const dirs = ['format', 'site/test'];
const files = dirs.flatMap((d) =>
  readdirSync(new URL(`../${d}/`, import.meta.url))
    .filter((n) => n.endsWith('.test.ts'))
    .map((n) => ({ path: `${d}/${n}`, url: new URL(`../${d}/${n}`, import.meta.url) })),
);

/** A line of printable ASCII only holds nothing barred, so it is not given to hasBarred. */
const PLAIN = /^[\x20-\x7e]*$/;
/** Whether the scan reports this line. */
const caught = (line: string) => !PLAIN.test(line) && (hasBarred(line) || line.includes(String.fromCharCode(0xa0)));

test('there are test files to read', () => {
  expect(files.length).toBeGreaterThan(10);
});

test('no test file holds a raw invisible or reordering character', () => {
  const found: string[] = [];
  for (const { path, url } of files) {
    const lines = readFileSync(url, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (caught(line)) found.push(`${path}:${i + 1}`);
    });
  }
  expect(found).toEqual([]);
});

test('nothing in printable ASCII (0x20 to 0x7e) is barred, so skipping such lines skips nothing barred', () => {
  const barred: string[] = [];
  for (let cp = 0x20; cp <= 0x7e; cp++) {
    if (hasBarred(String.fromCodePoint(cp))) barred.push(cp.toString(16));
  }
  expect(barred).toEqual([]);
});

test('every code point of every BARRED range, and every lone surrogate 0xd800 to 0xdfff, alone in an otherwise plain line is caught', () => {
  const missed: string[] = [];
  const check = (ch: string, cp: number) => {
    if (!caught('plain text ' + ch + ' around it')) missed.push(cp.toString(16));
  };
  for (const [a, b] of BARRED) {
    for (let cp = a; cp <= b; cp++) check(String.fromCodePoint(cp), cp);
  }
  for (let cp = 0xd800; cp <= 0xdfff; cp++) check(String.fromCharCode(cp), cp);
  expect(missed).toEqual([]);
});

test('a line holding only 0xa0 is still scanned and caught', () => {
  expect(caught(String.fromCharCode(0xa0))).toBe(true);
});
