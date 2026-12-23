import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadLists } from '../scripts/export-lists.ts';
import { scanText } from '../scripts/export-scan.ts';
import { keySpans } from './key-shapes.ts';

// Every key-like value here is made up and put together from parts, so the scan of this repository finds none.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'key-shapes-'));
const file = path.join(dir, 'lists.json');
fs.writeFileSync(file, JSON.stringify({
  allow: ['docs/'], private: ['secret/'], words: ['quillbrook'], oldNames: ['oldnest'],
  hosts: ['ledger.quillbrook.example'], ids: [], labels: [], zones: 'none',
}));
// The second folder stands for the repository, which the lists must lie outside of.
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'key-shapes-repo-'));
const lists = loadLists(file, repo);
afterAll(() => {
  for (const d of [dir, repo]) fs.rmSync(d, { recursive: true, force: true });
});

/** What the scan finds in the raw line: a finding marked `decoded` is left out. */
const scanFinds = (line: string): boolean => scanText('a.md', line, lists).some((f) => f.kind === 'key-shape' && !f.decoded);

const D = '-'.repeat(5);
const mixed = (n: number): string => 'Ab3'.repeat(n).slice(0, n);
const lower = (n: number): string => 'q'.repeat(n);
const upper = (n: number): string => 'Q7'.repeat(n).slice(0, n);
// The fixed header of a public key, which the scan lets pass.
const HEADER = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' + 'abcdefghijklmnopqrstuvwxyz' + '0123456789';

const table: [string, boolean][] = [
  ['', false],
  ['a plain line of words', false],
  // A block's first line.
  [D + 'BEGIN PRIVATE KEY' + D, true],
  [D + ' BEGIN RSA PRIVATE KEY' + D, true],
  [D + '   begin openssh private key' + D, true],
  [D + 'BEGIN' + D, true],
  ['x ' + D + 'BEGIN CERTIFICATE' + D + ' y', true],
  [D + 'BEGIN PUBLIC KEY' + D, false],
  [D + 'begin public key' + D, false],
  [D + 'BEGIN RSA PUBLIC KEY' + D, true],
  [D + 'BEGIN PRIVATE KEY', false],
  [D + 'END PRIVATE KEY' + D, false],
  ['-'.repeat(4) + 'BEGIN PRIVATE KEY' + '-'.repeat(4), false],
  [D + '\tBEGIN PRIVATE KEY' + D, false],
  [D + ' a rule with words ' + D, false],
  // Each provider's shape, at its shortest and one short of it.
  ['sk-' + lower(20), true],
  ['sk-' + lower(19), false],
  ['xsk-' + lower(20), false],
  [' sk-' + lower(20) + '.', true],
  ['sk_live_' + lower(10), true],
  ['sk_live_' + lower(9), false],
  ['_sk_live_' + lower(10), false],
  ...['p', 'o', 'u', 's', 'r'].map((c): [string, boolean] => ['gh' + c + '_' + lower(30), true]),
  ['gh' + 'x_' + lower(30), false],
  ['gh' + 'p_' + lower(29), false],
  ['xgh' + 'p_' + lower(30), true],
  ['github' + '_pat_' + lower(20), true],
  ['github' + '_pat_' + lower(19), false],
  ...['a', 'b', 'p', 'r', 's'].map((c): [string, boolean] => ['xo' + 'x' + c + '-' + lower(10), true]),
  ['xo' + 'xz-' + lower(10), false],
  ['xo' + 'xb-' + lower(9), false],
  ['AK' + 'IA' + upper(16), true],
  ['AK' + 'IA' + upper(15), false],
  ['AI' + 'za' + lower(35), true],
  ['AI' + 'za' + lower(34), false],
  ['gl' + 'pat-' + lower(20), true],
  ['gl' + 'pat-' + lower(19), false],
  // Long runs.
  [mixed(32), true],
  [mixed(31), false],
  [mixed(32) + '==', true],
  ['path/' + mixed(30) + '+_-', true],
  [mixed(16) + '.' + mixed(16), false],
  [lower(40), false],
  [upper(40), false],
  [lower(20) + upper(20), true],
  [HEADER, false],
  [HEADER + 'Ab3', true],
  [ALPHABET + '+/', false],
  [ALPHABET + '-_', false],
  [ALPHABET, true],
  ...['1', '256', '384', '512'].map((n): [string, boolean] => ['sha' + n + '-' + mixed(40) + '==', false]),
  ['sha' + '256-' + mixed(40) + '_x', true],
  ['sha' + '224-' + mixed(40), true],
  // Line ends and what is not looked through.
  ['sk-' + lower(20) + '\r', true],
  [D + 'BEGIN PRIVATE KEY' + D + '\r', true],
  ['sk-' + lower(10) + String.fromCharCode(0x200b) + lower(10), false],
  [[...('sk-' + lower(20))].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join(''), false],
];

test('the table says what the scan says', () => {
  expect(table.filter(([line, want]) => scanFinds(line) !== want)).toEqual([]);
});

test('the shared shapes find a key exactly where the scan does', () => {
  expect(table.filter(([line, want]) => keySpans(line).length > 0 !== want).map(([line]) => line)).toEqual([]);
});

test('over lines put together at random the two agree', () => {
  const parts = [
    'sk-', 'sk_live_', 'gh' + 'p_', 'github' + '_pat_', 'xo' + 'xb-', 'AK' + 'IA', 'AI' + 'za', 'gl' + 'pat-', 'sha' + '256-', HEADER,
    D, 'BEGIN', ' PUBLIC KEY', ' ', '.', '=', '+', '/', '_', '-', '\r', 'a', 'Z', '7', lower(9), upper(11), mixed(13), lower(30),
  ];
  let seed = 7;
  const next = (n: number): number => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const differ: string[] = [];
  let found = 0;
  for (let i = 0; i < 3000; i++) {
    let line = '';
    for (let k = next(8) + 1; k > 0; k--) line += parts[next(parts.length)];
    const want = scanFinds(line);
    if (want) found++;
    if (keySpans(line).length > 0 !== want) differ.push(line);
  }
  expect(found).toBeGreaterThan(300);
  expect(differ.slice(0, 5)).toEqual([]);
});

test('the spans are where the key stands, in order and apart', () => {
  const a = 'sk-' + lower(24);
  const b = mixed(34) + '=';
  expect(keySpans('a ' + a + ' b ' + b + ' c')).toEqual([[2, 2 + a.length], [5 + a.length, 5 + a.length + b.length]]);
  // Two shapes over one run are one span.
  const both = 'sk-' + mixed(40);
  expect(keySpans('(' + both + ')')).toEqual([[1, 1 + both.length]]);
  const head = D + 'BEGIN PRIVATE KEY' + D;
  expect(keySpans('x ' + head + ' y')).toEqual([[2, 2 + head.length]]);
  expect(keySpans('nothing here')).toEqual([]);
});
