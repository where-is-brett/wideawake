// A log in one file that stays small, by the courier's rule. Everything is under the temporary folder.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { appendLog } from './log-file.ts';

const LIMIT = 262_144;
const base = mkdtempSync(join(tmpdir(), 'log-file-'));
let n = 0;
const fresh = (): string => {
  const d = join(base, `d-${n++}`);
  mkdirSync(d);
  return d;
};
afterAll(() => rmSync(base, { recursive: true, force: true }));

const read = (file: string): string => readFileSync(file, 'utf8');
const mode = (file: string): number => statSync(file).mode & 0o777;

it('adds each line whole, to a file of mode 600', () => {
  const file = join(fresh(), 'log');
  appendLog(file, 'first');
  appendLog(file, 'second');
  expect(read(file)).toBe('first\nsecond\n');
  expect(mode(file)).toBe(0o600);
});

it('makes the file of mode 600 whatever was there or is asked of a new one', () => {
  const file = join(fresh(), 'log');
  writeFileSync(file, '');
  chmodSync(file, 0o644);
  appendLog(file, 'x');
  expect(mode(file)).toBe(0o600);
  const other = join(fresh(), 'log');
  const before = process.umask(0o777);
  try {
    appendLog(other, 'x');
  } finally {
    process.umask(before);
  }
  expect(mode(other)).toBe(0o600);
});

it('moves a file over 262,144 bytes to <name>.1 before a line, over an older one', () => {
  const dir = fresh();
  const file = join(dir, 'log');
  writeFileSync(`${file}.1`, 'older');
  writeFileSync(file, 'a'.repeat(LIMIT));
  appendLog(file, 'x');
  // Not over it yet.
  expect([statSync(file).size, read(`${file}.1`)]).toEqual([LIMIT + 2, 'older']);
  appendLog(file, 'y');
  expect([read(file), statSync(`${file}.1`).size, readdirSync(dir).sort()]).toEqual(['y\n', LIMIT + 2, ['log', 'log.1']]);
});

it.each(['a link to a file', 'a link to a folder', 'a link to nothing', 'a folder'])('moves nothing onto %s', (what) => {
  const dir = fresh();
  const file = join(dir, 'log');
  const old = `${file}.1`;
  const target = join(fresh(), 'target');
  if (what === 'a folder') mkdirSync(old);
  else {
    if (what === 'a link to a file') writeFileSync(target, 'theirs');
    if (what === 'a link to a folder') mkdirSync(target);
    symlinkSync(target, old);
  }
  writeFileSync(file, 'a'.repeat(LIMIT + 1));
  appendLog(file, 'x');
  // As the courier does, the line still goes to the file.
  expect(statSync(file).size).toBe(LIMIT + 3);
  expect(lstatSync(old).isSymbolicLink()).toBe(what !== 'a folder');
  if (what === 'a link to a file') expect(read(target)).toBe('theirs');
  if (what === 'a link to a folder' || what === 'a folder') expect(readdirSync(what === 'a folder' ? old : target)).toEqual([]);
});

it('never writes through a link, to a small file or a large one, and leaves the link', () => {
  for (const text of ['theirs', 'a'.repeat(LIMIT + 1)]) {
    const dir = fresh();
    const file = join(dir, 'log');
    const target = join(fresh(), 'target');
    writeFileSync(target, text);
    symlinkSync(target, file);
    appendLog(file, 'x');
    expect([read(target), lstatSync(file).isSymbolicLink(), readdirSync(dir)]).toEqual([text, true, ['log']]);
  }
  const nowhere = join(fresh(), 'nowhere');
  const file = join(fresh(), 'log');
  symlinkSync(nowhere, file);
  appendLog(file, 'x');
  expect(existsSync(nowhere)).toBe(false);
});

it.each(['a folder at <name>.1', 'a folder that takes no new name'])('adds no line over four times the size, with %s', (what) => {
  const dir = fresh();
  const file = join(dir, 'log');
  writeFileSync(file, 'a'.repeat(4 * LIMIT));
  if (what === 'a folder at <name>.1') mkdirSync(`${file}.1`);
  else chmodSync(dir, 0o555);
  try {
    // Not over it yet.
    appendLog(file, 'x');
    expect(statSync(file).size).toBe(4 * LIMIT + 2);
    appendLog(file, 'y');
    expect(statSync(file).size).toBe(4 * LIMIT + 2);
  } finally {
    chmodSync(dir, 0o755);
  }
});

it('moves a file of any size aside where it can, and adds the line', () => {
  const file = join(fresh(), 'log');
  writeFileSync(file, 'a'.repeat(5 * LIMIT));
  appendLog(file, 'x');
  expect([read(file), statSync(`${file}.1`).size]).toEqual(['x\n', 5 * LIMIT]);
});

it('lets the line go where the file has a second name, and leaves its mode', () => {
  const file = join(fresh(), 'log');
  const other = join(fresh(), 'other');
  writeFileSync(other, 'theirs');
  chmodSync(other, 0o644);
  linkSync(other, file);
  appendLog(file, 'x');
  expect([read(other), mode(other)]).toEqual(['theirs', 0o644]);
});

it('lets the line go where a folder or a pipe is in the file\'s place, or the folder is not there', () => {
  const folder = join(fresh(), 'log');
  mkdirSync(folder);
  appendLog(folder, 'x');
  expect(readdirSync(folder)).toEqual([]);
  // With nobody at the other end, which would hold an ordinary open for ever.
  const pipe = join(fresh(), 'log');
  expect(spawnSync('/usr/bin/mkfifo', [pipe], { timeout: 10_000 }).status).toBe(0);
  // In a process of its own, with a limit: an open that waited would hold this one, which no runner's limit ends.
  const module = JSON.stringify(new URL('./log-file.ts', import.meta.url).href);
  const call = `import { appendLog } from ${module}; appendLog(${JSON.stringify(pipe)}, 'x');`;
  expect(spawnSync(process.execPath, ['--input-type=module', '-e', call], { timeout: 10_000 }).status).toBe(0);
  expect(lstatSync(pipe).isFIFO()).toBe(true);
  const missing = join(fresh(), 'missing');
  appendLog(join(missing, 'log'), 'x');
  expect(existsSync(missing)).toBe(false);
});
