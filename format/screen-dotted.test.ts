// Telephone numbers of three, three and four digits written with dots or slashes: the screen's time on what comes close
// to one, and the made-up displays. What is one and what is not stands in screen-cases.json; what passes here and is
// stopped by the chat's screen, whose answers that file also holds, stands in screen-cases-dotted.json.
import { readFileSync } from 'node:fs';
import { realisticDisplay } from '../mac/courier/realistic-display.ts';
import { exampleDisplayV2 } from './example-display-v2.ts';
import { exampleDisplay } from './example-display.ts';
import { nearMisses } from './screen-near-misses.ts';
import { screenDisplay, screenText } from './screen.ts';

const LONG = 16_000;
const LIMIT_MS = 40;

describe('what is not such a number', () => {
  const passing = JSON.parse(readFileSync(new URL('./screen-cases-dotted.json', import.meta.url), 'utf8')) as { text: string }[];
  it.each(passing.map((c) => c.text))('screenText passes %j', (text) => {
    expect(screenText(text)).toBeNull();
  });
});

describe('a long text that comes close again and again', () => {
  it.each(nearMisses(LONG))(`is screened in under ${LIMIT_MS} ms: %s`, (_name, text) => {
    expect(text).toHaveLength(LONG);
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const from = performance.now();
      expect(screenText(text)).toBeNull();
      best = Math.min(best, performance.now() - from);
    }
    expect(best).toBeLessThan(LIMIT_MS);
  });
});

describe('the made-up displays', () => {
  it.each([
    ['the example', exampleDisplay],
    ['the example of version 2', exampleDisplayV2],
    ['27 items', realisticDisplay(27)],
    ['60 items', realisticDisplay(60)],
  ])('%s holds nothing the screen finds', (_name, display) => {
    expect(screenDisplay(display)).toEqual([]);
  });
});
