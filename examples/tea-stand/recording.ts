// Makes the README's animated picture from the transcript under "A real run": node examples/tea-stand/recording.ts
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SECONDS = 24;
// When the last line lands; the full screen holds from here to the end.
const LAST = 17;
const OUTPUT = 'docs/guide/images/demo.svg';

export type Shown = {
  text: string;
  kind: 'command' | 'heading' | 'refused' | 'landed' | 'words' | 'cut' | 'plain' | 'blank';
  at: number;
};

// The whole lines to show, in order. <date> and <id> stand for the run's own.
export const PICKS: readonly string[] = [
  '== 1. A landing refused: the design was never agreed ==',
  '$ scripts/land piece price-list -m "Land the price list"',
  'land: refused: land piece price-list: the row is "next", not agreed',
  "== 2. Sam's answer, recorded as a dated, numbered turn ==",
  '### T1: Is the price-list design agreed?',
  '- Answer: Sam, "Agreed: one page, prices in pence.", <date>',
  '== 3. The landing goes through ==',
  '$ scripts/land design price-list',
  'landed design price-list',
  '$ scripts/land piece price-list -m "Land the price list"',
  'landed piece price-list',
  '== 4. The dated trailer in git log ==',
  "$ git log --first-parent --format='%h %ad %s%n%(trailers)' --date=short main",
  '<id> <date> Land the price list',
  "<id> <date> Record Sam's answer on the price-list design",
  'Principal-words: price-list#T1: "Agreed: one page, prices in pence." (<date>)',
];

// The first fenced block of the section. The next "## " line ends the section, unless it is inside the block.
export function transcriptOf(readme: string): string[] {
  const lines = readme.split('\n');
  const heading = lines.indexOf('## A real run');
  let first = -1;
  for (let i = heading + 1; heading >= 0 && i < lines.length; i++) {
    if (first < 0 && lines[i].startsWith('## ')) break;
    if (first < 0 && lines[i].startsWith('```')) first = i + 1;
    else if (lines[i] === '```') return lines.slice(first, i);
  }
  throw new Error('recording: no real run in the README');
}

function matches(pick: string): RegExp {
  const literal = pick.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${literal.replaceAll('<date>', '\\d{4}-\\d{2}-\\d{2}').replaceAll('<id>', '[0-9a-f]{7,40}')}$`);
}

function kindOf(text: string): Shown['kind'] {
  if (text === '') return 'blank';
  if (text === '[...]') return 'cut';
  if (text.startsWith('$ ')) return 'command';
  if (text.startsWith('== ')) return 'heading';
  if (text.startsWith('land: refused')) return 'refused';
  if (text.startsWith('landed ')) return 'landed';
  if (text.startsWith('- Answer:') || text.startsWith('Principal-words:')) return 'words';
  return 'plain';
}

// A heading comes 1.6 after what came before it, a command's first line 1.4 after it,
// any other line 0.8; then all are scaled to end at LAST. A blank takes no time.
function timed(screen: string[]): Shown[] {
  let total = 0;
  let before = '';
  const shown = screen.map((text) => {
    if (text !== '') {
      if (before !== '') total += text.startsWith('== ') ? 1.6 : before.startsWith('$ ') ? 1.4 : 0.8;
      before = text;
    }
    return { text, kind: kindOf(text), at: total };
  });
  return shown.map((line) => ({ ...line, at: (line.at / total) * LAST }));
}

export function pick(lines: string[]): Shown[] {
  const screen = ['$ scripts/demo', '[...]'];
  let from = 0;
  PICKS.forEach((wanted, n) => {
    const pattern = matches(wanted);
    const found = lines.findIndex((line, i) => i >= from && pattern.test(line));
    if (found < 0) throw new Error(`recording: the run has no line: ${wanted}`);
    if (n > 0 && lines.slice(from, found).some((line) => line !== '')) screen.push('[...]');
    if (lines[found].startsWith('== ')) screen.push('');
    screen.push(lines[found]);
    from = found + 1;
  });
  screen.push('[...]');
  return timed(screen);
}

const MARGIN = 20;
const LINE = 21;
// The widest listed font, SF Mono, is about 8.65 px a character at 14 px; a little over that.
const CHARACTER = 8.7;

const TITLE = "A landing is refused, goes through once Sam's dated answer is recorded, and the answer shows in git log.";

const STYLE = `text{font:14px ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace;fill:#c9d1d9}
.command{fill:#ffffff;font-weight:600}
.heading{fill:#79c0ff;font-weight:600}
.refused{fill:#ff7b72}
.landed{fill:#7ee787}
.words{fill:#e3b341}
.cut{fill:#8b949e}`;

const escaped = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

export function render(shown: Shown[]): string {
  const width = Math.ceil(Math.max(...shown.map((line) => line.text.length)) * CHARACTER) + 2 * MARGIN;
  const height = shown.length * LINE + 2 * MARGIN;
  const texts: string[] = [];
  const motion: string[] = [];
  const frames: string[] = [];
  shown.forEach(({ text, kind, at }, i) => {
    if (kind === 'blank') return;
    const name = `l${i}`;
    // The baseline sits 15 px down the line's 21.
    texts.push(`<text class="${kind} ${name}" x="${MARGIN}" y="${MARGIN + i * LINE + 15}">${escaped(text)}</text>`);
    motion.push(`.${name}{animation:${name} ${SECONDS}s step-end infinite}`);
    const from = Number(((at / SECONDS) * 100).toFixed(2));
    frames.push(`@keyframes ${name}{${from > 0 ? '0%{opacity:0}' : ''}${from}%{opacity:1}}`);
  });
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" xml:space="preserve">`,
    `<title>${TITLE}</title>`,
    '<style>',
    STYLE,
    ...frames,
    '@media (prefers-reduced-motion: no-preference){',
    ...motion,
    '}',
    '</style>',
    `<rect width="${width}" height="${height}" rx="10" fill="#0d1117"/>`,
    ...texts,
    '</svg>',
    '',
  ].join('\n');
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv.length > 2) {
    process.stderr.write('usage: node examples/tea-stand/recording.ts\n');
    process.exit(2);
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const file = join(resolve(here, '..', '..'), OUTPUT);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, render(pick(transcriptOf(readFileSync(join(here, 'README.md'), 'utf8')))));
  process.stdout.write(`${OUTPUT}\n`);
}
