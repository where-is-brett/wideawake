import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import type { Shown } from './recording.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const readme = () => readFileSync(join(here, 'README.md'), 'utf8');

// Loaded inside each test, so that each one fails on its own.
const recording = () => import('./recording.ts');

async function theRun() {
  const { transcriptOf, pick, render } = await recording();
  const shown = pick(transcriptOf(readme()));
  return { shown, svg: render(shown) };
}

const texts = (shown: Shown[]) => shown.map((l) => l.text);

// A made-up run that holds the shown lines and nothing else.
const PIECE = '$ scripts/land piece price-list -m "Land the price list"';
const MADE = [
  '== 1. A landing refused: the design was never agreed ==',
  PIECE,
  'land: refused: land piece price-list: the row is "next", not agreed',
  "== 2. Sam's answer, recorded as a dated, numbered turn ==",
  '### T1: Is the price-list design agreed?',
  '- Answer: Sam, "Agreed: one page, prices in pence.", 2031-01-02',
  '== 3. The landing goes through ==',
  '$ scripts/land design price-list',
  'landed design price-list',
  PIECE,
  'landed piece price-list',
  '== 4. The dated trailer in git log ==',
  "$ git log --first-parent --format='%h %ad %s%n%(trailers)' --date=short main",
  'abc1234 2031-01-02 Land the price list',
  "def5678 2031-01-02 Record Sam's answer on the price-list design",
  'Principal-words: price-list#T1: "Agreed: one page, prices in pence." (2031-01-02)',
];

// The made-up run with more lines put before the line at a given place.
const madeWith = (place: number, lines: string[]) => [...MADE.slice(0, place), ...lines, ...MADE.slice(place)];

// The screen the made-up run makes, with a cut marked before each of the given places.
function screenOf(cuts: number[]): string[] {
  const body = MADE.flatMap((line, i) => [
    ...(cuts.includes(i) ? ['[...]'] : []),
    ...(line.startsWith('== ') ? [''] : []),
    line,
  ]);
  return ['$ scripts/demo', '[...]', ...body, '[...]'];
}

// The text with every block that opens with `head` taken out, braces counted.
function without(text: string, head: RegExp): string {
  let rest = text;
  for (let found = head.exec(rest); found; found = head.exec(rest)) {
    let depth = 0;
    let i = rest.indexOf('{', found.index);
    if (i < 0) break;
    for (; i < rest.length; i++) {
      if (rest[i] === '{') depth++;
      else if (rest[i] === '}' && --depth === 0) break;
    }
    rest = rest.slice(0, found.index) + rest.slice(i + 1);
  }
  return rest;
}

const movesUnasked = (svg: string) =>
  /\banimation(-[a-z-]+)?\s*:/.test(without(svg, /@media\s*\(prefers-reduced-motion:\s*no-preference\)/));
const hidesAtRest = (svg: string) => /opacity/.test(without(svg, /@keyframes\s/));

// Both margins are twice the left one, which is the smallest x of any text.
function holdsWidth(svg: string, longest: number): boolean {
  const width = Number(/viewBox="[\d.-]+\s+[\d.-]+\s+([\d.]+)/.exec(svg)?.[1]);
  const margin = Math.min(...[...svg.matchAll(/<text\b[^>]*?\sx="([\d.]+)"/g)].map((m) => Number(m[1])));
  return margin > 0 && width >= 8.65 * longest + 2 * margin;
}

// Whether the SVG's own timing is the lines': one animation of the given length for each line that
// is not blank, and each text's last keyframe where its line is due.
function keepsTime(svg: string, shown: Shown[], seconds: number): boolean {
  const lines = shown.filter((l) => l.text !== '');
  const animations = [...svg.matchAll(/\banimation:\s*([^;}]+)/g)].map((m) => m[1].trim());
  const whole = new RegExp(`^[\\w-]+ ${seconds}s step-end infinite$`);
  const lands = [...svg.matchAll(/<text\b[^>]*?\sclass="([^"]*)"/g)].map(([, classes]) => {
    const rule = (c: string) => new RegExp(`\\.${c}\\s*\\{\\s*animation:\\s*([\\w-]+)`).exec(svg)?.[1];
    const name = classes.split(' ').map(rule).find(Boolean);
    const frames = new RegExp(`@keyframes ${name}\\s*\\{((?:[^{}]*\\{[^{}]*\\})*)`).exec(svg)?.[1] ?? '';
    return Number([...frames.matchAll(/([\d.]+)%\s*\{/g)].at(-1)?.[1]);
  });
  return (
    animations.length === lines.length &&
    animations.every((value) => whole.test(value)) &&
    lands.length === lines.length &&
    lines.every((line, i) => Math.abs(lands[i] - (line.at / seconds) * 100) <= 0.01)
  );
}

const NAME: string = JSON.parse(readFileSync(join(root, 'scripts', 'rename-name.json'), 'utf8')).name;

function leaks(svg: string): string[] {
  const found = [];
  if (svg.includes('/Users/')) found.push('a home path');
  if (svg.includes('/private/')) found.push('a machine path');
  if (svg.toLowerCase().includes(NAME.toLowerCase())) found.push('the product name');
  if (/\d\d:\d\d/.test(svg)) found.push('a time');
  return found;
}

const OUTSIDE = ['<metadata', '<script', '<foreignObject', '<image', 'href', 'url(', '@import'];
const carried = (svg: string) => OUTSIDE.filter((part) => svg.includes(part));

test("every shown line is the run's own", async () => {
  const { transcriptOf } = await recording();
  const two = '```\nbefore\n```\n\n## A real run\n\n```\nfirst\n\nsecond\n```\n\n```\nlater\n```\n';
  expect(transcriptOf(two)).toEqual(['first', '', 'second']);
  const hashes = '## A real run\n\n```\n## printed\n### T1\n```\n';
  expect(transcriptOf(hashes)).toEqual(['## printed', '### T1']);
  const next = '## A real run\n\nNo block here.\n\n## Next\n\n```\nnot the run\n```\n';
  expect(() => transcriptOf(next)).toThrow(/^recording: no real run in the README$/);

  const run = transcriptOf(readme());
  const { shown } = await theRun();
  const own = texts(shown).filter((text) => !['$ scripts/demo', '[...]', ''].includes(text));
  expect(own).toHaveLength(MADE.length);
  for (const text of own) expect(run).toContain(text);
});

test('a cut is always marked', async () => {
  const { pick } = await recording();
  expect(texts(pick(MADE))).toEqual(screenOf([]));
  for (let place = 1; place < MADE.length; place++) {
    expect(texts(pick(madeWith(place, ['', 'left out', '']))), `left out before line ${place}`).toEqual(screenOf([place]));
    expect(texts(pick(madeWith(place, ['', '']))), `only blanks before line ${place}`).toEqual(screenOf([]));
  }
});

test('the second landing is the later one', async () => {
  const { pick } = await recording();
  const screen = texts(pick(madeWith(9, ['left out'])));
  const at = screen.indexOf('landed design price-list');
  expect(screen.slice(at, at + 4)).toEqual(['landed design price-list', '[...]', PIECE, 'landed piece price-list']);
});

test('a missing line stops it by name', async () => {
  const { transcriptOf, pick } = await recording();
  const short = transcriptOf(readme()).filter((line) => line !== 'landed piece price-list');
  expect(() => pick(short)).toThrow(/^recording: the run has no line: landed piece price-list$/);
  expect(() => transcriptOf('## A real run\n\nNo block here.\n')).toThrow(/^recording: no real run in the README$/);
});

test('the text is escaped', async () => {
  const { render } = await recording();
  const line = 'a <b> & "c"';
  const svg = render([{ text: line, kind: 'plain', at: 0 }]);
  expect(svg).toContain('a &lt;b&gt; &amp; ');
  const read = (source: string) =>
    [...new (new Window().DOMParser)().parseFromString(source, 'image/svg+xml').querySelectorAll('text')].map(
      (t) => t.textContent,
    );
  expect(read(svg)).toEqual([line]);
  expect(read(`<svg xmlns="http://www.w3.org/2000/svg"><text>${line}</text></svg>`)).not.toEqual([line]);
});

test('it is short and still without motion', async () => {
  const { SECONDS } = await recording();
  const { shown, svg } = await theRun();
  expect(SECONDS).toBeLessThanOrEqual(30);
  shown.slice(1).forEach((line, i) => expect(line.at, line.text).toBeGreaterThanOrEqual(shown[i].at));
  expect(shown.at(-1)?.at).toBeLessThanOrEqual(SECONDS - 6);

  expect(svg).toMatch(/\banimation(-name)?\s*:/);
  expect(svg).toContain('@keyframes');
  expect(svg).toContain('opacity');
  expect(movesUnasked(svg)).toBe(false);
  expect(hidesAtRest(svg)).toBe(false);

  const asked = '@media (prefers-reduced-motion: no-preference) { .a { animation: k 24s } } @keyframes k { 0% { opacity: 0 } }';
  expect(movesUnasked(asked)).toBe(false);
  expect(hidesAtRest(asked)).toBe(false);
  expect(movesUnasked(`${asked} .b { animation: k 24s }`)).toBe(true);
  expect(hidesAtRest(`${asked} .b { opacity: 0 }`)).toBe(true);

  expect(keepsTime(svg, shown, SECONDS)).toBe(true);
  const due: Shown[] = [{ text: 'made up', kind: 'plain', at: 12 }];
  const made = (length: string) =>
    `<style>@keyframes a{0%{opacity:0}50%{opacity:1}}.a{animation:a ${length} step-end infinite}</style><text class="a">made up</text>`;
  expect(keepsTime(made('24s'), due, 24)).toBe(true);
  expect(keepsTime(made('48s'), due, 24)).toBe(false);
});

test('it keeps its pace', async () => {
  const { pick } = await recording();
  const shown = pick(MADE);
  const lines = shown.filter((l) => l.text !== '');
  const gaps = lines.slice(1).map((l, i) => (l.text.startsWith('== ') ? 1.6 : lines[i].text.startsWith('$ ') ? 1.4 : 0.8));
  const total = gaps.reduce((sum, gap) => sum + gap, 0);

  expect(shown[0].at).toBeCloseTo(0);
  expect(shown.at(-1)?.at).toBeCloseTo(17);
  let so = 0;
  lines.slice(1).forEach((line, i) => {
    so += gaps[i];
    expect(line.at, line.text).toBeCloseTo((so * 17) / total);
  });
  shown.forEach((line, i) => {
    if (line.text === '') expect(line.at, `the blank at ${i}`).toBe(shown[i - 1].at);
  });
});

test('an argument is refused', () => {
  const file = join(root, 'docs', 'guide', 'images', 'demo.svg');
  const picture = () => (existsSync(file) ? readFileSync(file, 'utf8') : null);
  const script = join(here, 'recording.ts');
  const node = (args: string[]) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  // A rewrite with the same bytes shows only in the time the file was changed.
  const changed = () => (existsSync(file) ? statSync(file).mtimeMs : null);
  const before = picture();
  const at = changed();

  const refused = node([script, 'again']);
  expect(refused.stderr).toBe('usage: node examples/tea-stand/recording.ts\n');
  expect(refused.stdout).toBe('');
  expect(refused.status).toBe(2);
  expect(picture()).toBe(before);
  expect(changed(), 'the refusal wrote the file').toBe(at);

  const imported = node(['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(script).href)})`]);
  expect(imported.status, imported.stderr).toBe(0);
  expect(imported.stdout).toBe('');
  expect(picture()).toBe(before);
  expect(changed(), 'the import wrote the file').toBe(at);
});

test('the screen holds its longest line', async () => {
  const { render } = await recording();
  const { shown, svg } = await theRun();
  expect(holdsWidth(svg, Math.max(...texts(shown).map((t) => t.length)))).toBe(true);
  expect(holdsWidth(render([{ text: 'm'.repeat(200), kind: 'plain', at: 0 }]), 200)).toBe(true);
  expect(holdsWidth('<svg viewBox="0 0 100 50"><text x="16">made up</text></svg>', 20)).toBe(false);
});

test('it names no product, path or time', async () => {
  const { svg } = await theRun();
  expect(leaks(svg)).toEqual([]);
  expect(leaks(`/Users/x /private/y ${NAME.toUpperCase()} 09:30`)).toEqual([
    'a home path',
    'a machine path',
    'the product name',
    'a time',
  ]);
});

test('it carries nothing but the picture', async () => {
  const { svg } = await theRun();
  expect(carried(svg)).toEqual([]);
  expect(carried(OUTSIDE.join(' '))).toEqual(OUTSIDE);
});

test("the committed file is this script's own output", async () => {
  const { svg } = await theRun();
  const file = join(root, 'docs', 'guide', 'images', 'demo.svg');
  expect(existsSync(file) ? readFileSync(file, 'utf8') : '', 'run node examples/tea-stand/recording.ts').toBe(svg);
});
