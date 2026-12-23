// The screen's time grows with the length of a text, not with its square: a reply may hold 16,000 characters, and the
// host gives a request little time.
import { screenText } from './screen.ts';

const LONG = 16_000;
const LIMIT_MS = 40;

/** The quickest of three runs, so that one pause of a busy machine is not counted. */
function quickest(text: string): number {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const from = performance.now();
    screenText(text);
    best = Math.min(best, performance.now() - from);
  }
  return best;
}

describe('a long run without spaces', () => {
  it.each([
    ['x', 'x'.repeat(LONG)],
    ['a Chinese character', String.fromCharCode(0x4e2d).repeat(LONG)],
    ['U+3316, of which NFKC makes six each', String.fromCharCode(0x3316).repeat(LONG)],
    ['x@ repeated', 'x@'.repeat(LONG / 2)],
  ])(`is screened in under ${LIMIT_MS} ms: %s`, (_name, text) => {
    expect(text.length).toBe(LONG);
    expect(screenText(text)).toBeNull();
    expect(quickest(text)).toBeLessThan(LIMIT_MS);
  });

  it.each([
    ['at the start', `a@b.cd${'x'.repeat(LONG)}`],
    ['in the middle', `${'x'.repeat(LONG / 2)}a@b.cd${'x'.repeat(LONG / 2)}`],
    ['at the end', `${'x'.repeat(LONG)}a@b.cd`],
  ])('holds an address %s, which is found', (_name, text) => {
    expect(screenText(text)).toBe('email');
  });
});

describe('the pattern for an address', () => {
  // As it was before a match was held to the start of a run.
  const BEFORE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
  const SEED = 20261223;
  const code = (...points: number[]): string => String.fromCodePoint(...points);
  // No digit, so that no text is a phone number. The spaces: a space, a tab, U+00A0, U+2009, U+3000, U+FEFF; the line
  // breaks: LF, CR, U+2028.
  const PARTS = [
    // Letters, dots and at signs stand more than once, so that addresses come up often.
    'a', 'a', 'a', 'b', 'b', 'c', 'c', 'x', 'x', 'y', 'y', 'z', '.', '.', '.', '.', '@', '@', '@',
    ' ', '\t', code(0xa0), code(0x2009), code(0x3000), code(0xfeff), '\n', '\r', code(0x2028),
    code(0x1f600),
  ];

  /** The same numbers for the same seed, so that a failure can be repeated: each is 48271 times the last, modulo 2^31 - 1. */
  function random(seed: number): () => number {
    const prime = 2 ** 31 - 1;
    let last = seed;
    return () => {
      last = (last * 48271) % prime;
      return last / prime;
    };
  }

  it('says of 100,000 short random texts what it said before', () => {
    const next = random(SEED);
    const differing: string[] = [];
    let found = 0;
    for (let n = 0; n < 100_000; n++) {
      let text = '';
      const length = Math.floor(next() * 32);
      for (let i = 0; i < length; i++) text += PARTS[Math.floor(next() * PARTS.length)];
      const want = BEFORE.test(text.normalize('NFKC')) ? 'email' : null;
      if (want !== null) found++;
      if (screenText(text) !== want) differing.push(JSON.stringify(text));
    }
    expect(differing.slice(0, 5)).toEqual([]);
    // Both answers come up often, so that the agreement says something.
    expect(found).toBeGreaterThan(2000);
    expect(found).toBeLessThan(98_000);
  });
});
