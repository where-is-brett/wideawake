import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { screenText } from '../../format/screen.ts';
import { fakeBin, runZsh, testCopy } from './harness.ts';

// A whole sha256 hash is no phone number, to the courier as to the site. The texts are those of format/screen-hash.test.ts.

const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-screen-hash-'));
const home = join(dir, 'home');
mkdirSync(home);
const shipped = testCopy(script, join(dir, 'bin'));
const lifted = testCopy(script, join(dir, 'lifted'), 'lifted');
const fakes = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let counter = 0;
/** The courier's answer on a display that carries `text` as an item's field. */
function verdict(text: string, copy = lifted): string {
  const d = structuredClone(exampleDisplay);
  d.items[0]!.fields[0]!.text = text;
  const file = join(dir, `f${counter++}.json`);
  writeFileSync(file, JSON.stringify(d));
  const r = runZsh(copy, ['--check', file, '--kind', 'display'], { path: fakes, home, cwd: dir });
  expect(r.err).toBe('');
  return `${r.code} ${r.out.trimEnd()}`;
}
const answer = (rule: 'email' | 'phone' | null) => (rule === null ? '0 ok' : `1 refused items[0].fields[0].text ${rule}`);
/** The site's screen gives `rule` for the text, and the courier gives the same. */
function same(text: string, rule: 'email' | 'phone' | null): void {
  expect(screenText(text)).toBe(rule);
  expect(verdict(text)).toBe(answer(rule));
}

// The published 0.1.0's own hash: it holds the run 05350418660.
const HEX = 'b2808f828fe9429eb4354e635a05350418660ecd300e9612fa1ab77de3485c6a';
const HASH = `sha256:${HEX}`;
const basis = (hash: string): string => `sourced: change log entry 0.1.0, ${hash}`;

describe('a whole sha256 hash', { timeout: 120_000 }, () => {
  it.each([
    ['at the end of a line', basis(HASH)],
    ['alone', HASH],
    ['before a full stop', `${basis(HASH)}.`],
    ['in brackets', `the release (${HASH}) is out`],
    ['twice', `from ${HASH} to ${HASH}`],
    ['of digits alone', `sha256:${'0123456789'.repeat(6)}0123`],
  ])('is no phone number: %s', (_, text) => {
    same(text, null);
  });
});

describe('what is not a whole sha256 hash is screened as before', { timeout: 120_000 }, () => {
  it.each([
    ['63 digits', `sha256:${HEX.slice(0, 63)}`],
    ['65 digits', `sha256:${HEX}0`],
    ['a letter after it', `${HASH}z`],
    ['a letter with an accent after it', `${HASH}\u00E9`],
    ['a full-width digit after it', `${HASH}\uFF11`],
    ['a space after the colon', `sha256: ${HEX}`],
    ['a line break after the colon', `sha256:\n${HEX}`],
    ['no name before it', HEX],
    ['another name before it', `sha512:${HEX}`],
    ['capitals', `sha256:${HEX.toUpperCase()}`],
    ['a zero-width space in it', `sha256:${HEX.slice(0, 8)}\u200B${HEX.slice(8)}`],
    ['a soft hyphen in it', `sha256:${HEX.slice(0, 8)}\u00AD${HEX.slice(8)}`],
    ['a full-width digit in it', `sha256:${HEX.slice(0, 1)}\uFF12${HEX.slice(2)}`],
    // Of the courier's own.
    ['a combining accent after it', `${HASH}\u0301`],
    ['a vowel sign that takes room after it', `${HASH}\u093E`],
    ['another hash right after it', `${HASH}${HASH}`],
  ])('%s', (_, text) => {
    same(text, 'phone');
  });
});

describe('a phone number or an email address beside a hash is still found', { timeout: 120_000 }, () => {
  it.each([
    ['a phone number before it', `202 555 0143 ${HASH}`],
    ['a phone number right before it', `2025550143${HASH}`],
    ['a phone number after it', `${HASH} 202 555 0143`],
    ['a phone number right after it', `${HASH}-202-555-0143`],
    ['a phone number between two', `${HASH} 202 555 0143 ${HASH}`],
  ])('%s', (_, text) => {
    same(text, 'phone');
  });

  it.each([
    ['before it', `someone@example.test ${HASH}`],
    ['after it', `${HASH} someone@example.test`],
    ['with the hash as its name', `${HASH}@example.test`],
  ])('an email address %s', (_, text) => {
    same(text, 'email');
  });

  it('digits on both sides of it do not run together', () => {
    same(`2026 ${HASH} 1234`, null);
  });
});

describe('a long text full of hashes', { timeout: 120_000 }, () => {
  it('is read within the shipped clock', () => {
    const text = Array.from({ length: 111 }, () => HASH).join(' ').padEnd(8000, '.');
    expect(text).toHaveLength(8000);
    expect(screenText(text)).toBeNull();
    expect(verdict(text, shipped)).toBe('0 ok');
  });
});
