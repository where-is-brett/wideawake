// Every file here is made up and lives under the temporary folder.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { manualClock } from './net-world.ts';
import { usedRecord, WRITE_MS } from './used.ts';

const base = mkdtempSync(join(tmpdir(), 'live-used-'));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

const ONE = { written: 1, read: 2, fresh: 3, out: 4 };
const day = (messages: number) => ({ messages, written: messages, read: 2 * messages, fresh: 3 * messages, out: 4 * messages });

/** The clock starts an hour before the midnight of 3 December in the project's zone. */
function world(start = Date.parse('2026-12-03T10:00:00Z')) {
  const clock = manualClock(start);
  const file = join(base, `usage-${n++}.json`);
  const log: string[] = [];
  const open = () => usedRecord({ file, timeZone: 'Pacific/Auckland', now: clock.now, after: clock.after, log: (line) => void log.push(line) });
  const read = (): { format: number; days: Record<string, unknown> } => JSON.parse(readFileSync(file, 'utf8'));
  return { clock, file, log, open, read };
}

it('writes nothing where nothing is counted', async () => {
  const w = world();
  const used = w.open();
  await w.clock.pass(60_000);
  used.close();
  expect([existsSync(w.file), w.clock.timers(), w.log]).toEqual([false, 0, []]);
});

it('writes at most every 10 seconds and at the close, mode 600, numbers only', async () => {
  const w = world();
  const used = w.open();
  used.add(ONE);
  used.add(ONE);
  expect(existsSync(w.file)).toBe(false);
  await w.clock.pass(WRITE_MS);
  expect(w.read()).toEqual({ format: 1, days: { '2026-12-03': day(2) } });
  expect(statSync(w.file).mode & 0o777).toBe(0o600);
  used.add(ONE);
  await w.clock.pass(WRITE_MS - 1);
  expect(w.read().days['2026-12-03']).toEqual(day(2));
  used.close();
  expect([w.read().days['2026-12-03'], w.clock.timers()]).toEqual([day(3), 0]);
});

it('goes on from what the file holds, and begins a new day at the project\'s midnight', async () => {
  const w = world();
  const first = w.open();
  first.add(ONE);
  first.close();
  const next = w.open();
  next.add(ONE);
  await w.clock.pass(3_600_000);
  next.add(ONE);
  next.close();
  expect(w.read().days).toEqual({ '2026-12-03': day(2), '2026-12-04': day(1) });
});

it('keeps 60 days', () => {
  const w = world();
  const days = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10), day(1)]));
  writeFileSync(w.file, JSON.stringify({ format: 1, days }));
  const used = w.open();
  used.add(ONE);
  used.close();
  const kept = Object.keys(w.read().days);
  expect([kept.length, kept.includes('2026-10-01'), kept.includes('2026-10-02'), kept.includes('2026-12-03')]).toEqual([60, false, true, true]);
});

it.each([
  ['no JSON', 'x'],
  ['another format', '{"format":2,"days":{}}'],
  ['another key', '{"format":1,"days":{},"more":1}'],
  ['days that are a list', '{"format":1,"days":[]}'],
  ['a day that is none', JSON.stringify({ format: 1, days: { today: day(1) } })],
  ['a number below nought', JSON.stringify({ format: 1, days: { '2026-12-03': { ...day(1), out: -1 } } })],
  ['a number with a part', JSON.stringify({ format: 1, days: { '2026-12-03': { ...day(1), out: 1.5 } } })],
  ['a number that is not safe', JSON.stringify({ format: 1, days: { '2026-12-03': { ...day(1), out: 2 ** 53 } } })],
  ['a day with a key more', JSON.stringify({ format: 1, days: { '2026-12-03': { ...day(1), more: 1 } } })],
  ['words', JSON.stringify({ format: 1, days: { '2026-12-03': { ...day(1), out: 'many' } } })],
  ['a huge file', JSON.stringify({ format: 1, days: {} }) + ' '.repeat(200_000)],
])('begins %s anew and says so', (_name, held) => {
  const w = world();
  writeFileSync(w.file, held);
  const used = w.open();
  used.add(ONE);
  used.close();
  expect(w.read()).toEqual({ format: 1, days: { '2026-12-03': day(1) } });
  expect(w.log).toHaveLength(1);
});

it('leaves what a link leads to as it was, and puts a file of its own in the link\'s place', () => {
  const w = world();
  writeFileSync(`${w.file}.target`, 'as it was');
  symlinkSync(`${w.file}.target`, w.file);
  const used = w.open();
  used.add(ONE);
  used.close();
  expect(readFileSync(`${w.file}.target`, 'utf8')).toBe('as it was');
  expect([lstatSync(w.file).isFile(), w.read().days['2026-12-03']]).toEqual([true, day(1)]);
});

it('stops no chat where it cannot write, and says so once', async () => {
  const w = world();
  mkdirSync(w.file);
  const used = w.open();
  used.add(ONE);
  await w.clock.pass(WRITE_MS);
  used.add(ONE);
  await w.clock.pass(WRITE_MS);
  expect(() => used.close()).not.toThrow();
  expect(w.log.filter((line) => line.includes('written'))).toHaveLength(1);
});
