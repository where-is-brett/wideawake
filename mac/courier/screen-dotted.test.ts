import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { exampleDisplay } from '../../format/example-display.ts';
import { nearMisses } from '../../format/screen-near-misses.ts';
import { fakeBin, runZsh, testCopy } from './harness.ts';
import { realisticDisplay } from './realistic-display.ts';

// Telephone numbers of three, three and four digits written with dots or slashes, to the courier as to the site: its
// time on what comes close to one, under the shipped clock, the made-up displays, and what passes it though the chat's
// screen stops it. What is one and what is not stands in format/screen-cases.json and format/screen-cases-dotted.json.

const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-screen-dotted-'));
const home = join(dir, 'home');
mkdirSync(home);
const shipped = testCopy(script, join(dir, 'bin'));
const lifted = testCopy(script, join(dir, 'lifted'), 'lifted');
const fakes = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let counter = 0;
function verdict(display: unknown, copy: string): string {
  const file = join(dir, `f${counter++}.json`);
  writeFileSync(file, JSON.stringify(display));
  const r = runZsh(copy, ['--check', file, '--kind', 'display'], { path: fakes, home, cwd: dir });
  expect(r.err).toBe('');
  return `${r.code} ${r.out.trimEnd()}`;
}

/** The most of one text of a display. */
const LONG = 8000;

describe('what is not such a number', { timeout: 120_000 }, () => {
  const passing = JSON.parse(readFileSync(join(import.meta.dirname, '../../format/screen-cases-dotted.json'), 'utf8')) as { text: string }[];
  it.each(passing.map((c) => c.text))('the courier passes %j', (text) => {
    const d = structuredClone(exampleDisplay);
    d.items[0]!.fields[0]!.text = text;
    expect(verdict(d, lifted)).toBe('0 ok');
  });
});

describe('a long text that comes close again and again', { timeout: 120_000 }, () => {
  it.each(nearMisses(LONG))('is read within the shipped clock: %s', (_name, text) => {
    expect(text).toHaveLength(LONG);
    const d = structuredClone(exampleDisplay);
    d.items[0]!.fields[0]!.text = text;
    expect(verdict(d, shipped)).toBe('0 ok');
  });
});

describe('the made-up displays', { timeout: 120_000 }, () => {
  it.each([
    ['the example', exampleDisplay],
    ['the example of version 2', exampleDisplayV2],
    ['27 items', realisticDisplay(27)],
    ['60 items', realisticDisplay(60)],
  ])('%s passes', (_name, display) => {
    expect(verdict(display, lifted)).toBe('0 ok');
  });
});
