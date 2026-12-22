import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXAMPLE_FILES, readExample } from './files.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const filesDir = join(here, 'files');

const NAMES = [
  'scope-prices.md',
  'price-list-feature.md',
  'price-list-brief.md',
  'price-list-turn.md',
  'price-list-design.md',
  'prices.json',
  'prices.html',
  'prices.test.mjs',
];

test('EXAMPLE_FILES holds exactly the eight names', () => {
  expect([...EXAMPLE_FILES]).toEqual(NAMES);
});

test('the files folder holds no other file', () => {
  expect(readdirSync(filesDir).sort()).toEqual([...NAMES].sort());
});

test('the turn carries the dated answer, with no placeholder left', () => {
  const text = readExample('price-list-turn.md', '2026-12-17');
  expect(text).toContain('- Answer: Sam, "Agreed: one page, prices in pence.", 2026-12-17');
  expect(text).not.toContain('{{');
});

test('the turn follows the plan: basis sourced, asked on the day', () => {
  const text = readExample('price-list-turn.md', '2026-12-17');
  expect(text).toContain('### T1: Is the price-list design agreed?');
  expect(text).toContain('- Needs: Sam');
  expect(text).toContain('- Basis: sourced: docs/superpowers/specs/2026-12-17-price-list-design.md on piece/price-list');
  expect(text).toContain('- Asked: 2026-12-17');
});

test('the feature row names Sam as the one who decides', () => {
  const text = readExample('price-list-feature.md', '2026-12-17');
  expect(text).toContain('| price-list | next | Sam | | | | | |');
});

test('the scope brief holds turn T1, answered', () => {
  const text = readExample('scope-prices.md', '2026-12-17');
  expect(text).toContain('- Answer: Sam, "The price list and nothing else.", 2026-12-17');
});

test('the piece brief has no turns yet', () => {
  const text = readExample('price-list-brief.md', '2026-12-17');
  expect(text).toContain('## Turns');
  expect(text).not.toContain('### T1');
});

test('the date replaces every placeholder, whichever the date', () => {
  const text = readExample('price-list-turn.md', '2031-01-02');
  expect(text).toContain('2031-01-02');
  expect(text).not.toContain('2026-12-17');
});

test('every example file exists and holds no placeholder once read', () => {
  for (const name of EXAMPLE_FILES) {
    expect(existsSync(join(filesDir, name)), name).toBe(true);
    expect(readExample(name, '2026-12-17'), name).not.toContain('{{');
  }
});

test('no file holds an email address, a home path or a machine path', () => {
  for (const name of EXAMPLE_FILES) {
    const text = readFileSync(join(filesDir, name), 'utf8');
    expect(text, name).not.toMatch(/@[A-Za-z]/);
    expect(text, name).not.toContain('/Users/');
    expect(text, name).not.toContain('~/');
  }
});

test('an unknown name throws', () => {
  expect(() => readExample('nope.md', '2026-12-17')).toThrow();
});

// Whether a private word list is there, found here and not by the scan's own code, which is under test:
// a line that is neither blank nor a comment, in an adapter's names.txt or in the one file outside the tree.
function holdsAWord(file: string): boolean {
  if (!existsSync(file)) return false;
  return readFileSync(file, 'utf8')
    .split('\n')
    .some((line) => line.trim() !== '' && !line.trim().startsWith('#'));
}

function privateListIsThere(): boolean {
  const adapters = join(root, 'adapters');
  const files = existsSync(adapters) ? readdirSync(adapters).map((name) => join(adapters, name, 'names.txt')) : [];
  files.push(process.env.WIDEAWAKE_PRIVATE_WORDS || join(homedir(), '.wideawake', 'private-words'));
  return files.some(holdsAWord);
}

describe('the project-name scan', () => {
  let status: number | null = null;
  let output = '';
  beforeAll(() => {
    const r = spawnSync(process.execPath, ['scripts/no-project-names.ts'], { cwd: root, encoding: 'utf8' });
    status = r.status;
    output = `${r.stdout}${r.stderr}`;
  });
  test('exits 0', () => {
    // A tree with no private word list says so in one line; with a list there, it prints nothing.
    expect(output).toBe(privateListIsThere() ? '' : 'no private word list: names were not checked\n');
    expect(status).toBe(0);
  });
});
