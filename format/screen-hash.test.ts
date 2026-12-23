import { exampleDisplay } from './example-display.ts';
import { screenDisplay, screenText } from './screen.ts';

// The published 0.1.0's own hash: it holds the run 05350418660.
const HEX = 'b2808f828fe9429eb4354e635a05350418660ecd300e9612fa1ab77de3485c6a';
const HASH = `sha256:${HEX}`;
const basis = (hash: string): string => `sourced: change log entry 0.1.0, ${hash}`;

describe('a whole sha256 hash', () => {
  it.each([
    ['at the end of a line', basis(HASH)],
    ['alone', HASH],
    ['before a full stop', `${basis(HASH)}.`],
    ['in brackets', `the release (${HASH}) is out`],
    ['twice', `from ${HASH} to ${HASH}`],
    ['of digits alone', `sha256:${'0123456789'.repeat(6)}0123`],
  ])('is no phone number: %s', (_, text) => {
    expect(screenText(text)).toBeNull();
  });

  it('does not hide a display', () => {
    const d = structuredClone(exampleDisplay);
    d.items[0]!.fields[0]!.text = basis(HASH);
    expect(screenDisplay(d)).toEqual([]);
  });
});

describe('what is not a whole sha256 hash is screened as before', () => {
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
  ])('%s', (_, text) => {
    expect(screenText(text)).toBe('phone');
  });
});

describe('a phone number or an email address beside a hash is still found', () => {
  it.each([
    ['a phone number before it', `202 555 0143 ${HASH}`],
    ['a phone number right before it', `2025550143${HASH}`],
    ['a phone number after it', `${HASH} 202 555 0143`],
    ['a phone number right after it', `${HASH}-202-555-0143`],
    ['a phone number between two', `${HASH} 202 555 0143 ${HASH}`],
  ])('%s', (_, text) => {
    expect(screenText(text)).toBe('phone');
  });

  it.each([
    ['before it', `someone@example.test ${HASH}`],
    ['after it', `${HASH} someone@example.test`],
    ['with the hash as its name', `${HASH}@example.test`],
  ])('an email address %s', (_, text) => {
    expect(screenText(text)).toBe('email');
  });

  // Digits on both sides are two short runs, as they are with the hash between them.
  it('digits on both sides of it do not run together', () => {
    expect(screenText(`2026 ${HASH} 1234`)).toBeNull();
  });
});
