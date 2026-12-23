// A reply may hold 16,000 characters and the host gives a request little time, so the check of its text asks each
// character one pattern, not the barred ranges one by one. No limit in milliseconds says that of every machine, so the
// check is compared, in the same run, with a walk that asks hasBarred of each character.
import { hasBarred } from './contract.js';
import { LIVE_REPLY_MAX, textFault } from './live-message.js';

const RUNS = 30;

const CHINESE = String.fromCharCode(0x4e2d);
const EMOJI = String.fromCodePoint(0x1f600);
const NO_DOTS = String.fromCharCode(0x2800);

/** The old way: each code point asked whether a person sees it, hasBarred among what is asked. */
function oldWay(text: string): number {
  let seen = 0;
  for (const ch of text) if (ch.trim() !== '' && ch !== NO_DOTS && !hasBarred(ch)) seen++;
  return seen;
}

function once(run: () => unknown): number {
  const from = performance.now();
  run();
  return performance.now() - from;
}

/** The quickest single run of each way, run one after the other, so that a busy machine slows both. */
function quickest(text: string): { now: number; old: number } {
  let now = Infinity;
  let old = Infinity;
  for (let i = 0; i < RUNS; i++) {
    now = Math.min(now, once(() => textFault(text, LIVE_REPLY_MAX)));
    old = Math.min(old, once(() => oldWay(text)));
  }
  return { now, old };
}

describe('a long reply', () => {
  it.each([
    ['x', 'x'.repeat(LIVE_REPLY_MAX)],
    ['a Chinese character', CHINESE.repeat(LIVE_REPLY_MAX)],
    ['emoji', EMOJI.repeat(LIVE_REPLY_MAX / 2)],
    ['mixed words', `the blue one, ${CHINESE}${CHINESE} ${EMOJI}\nand "two" more; `.repeat(1000).slice(0, LIVE_REPLY_MAX)],
  ])('is checked in less than half the time of asking hasBarred of each character: %s', (_name, text) => {
    expect(text.length).toBe(LIVE_REPLY_MAX);
    expect(textFault(text, LIVE_REPLY_MAX)).toBeNull();
    const { now, old } = quickest(text);
    expect(now).toBeLessThan(old / 2);
  });
});
