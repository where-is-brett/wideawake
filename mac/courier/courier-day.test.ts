import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeBin, runZsh, testCopy } from './harness.ts';

// The day the courier holds an answer against: the day in the site's zone (S_ZONE, here Pacific/Auckland), from zsh's own clock.

const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-courier-day-'));
const home = join(dir, 'home');
mkdirSync(home);
const copy = testCopy(script, join(dir, 'bin'));
const fakes = fakeBin(dir, {});
const wrapper = join(dir, 'day.zsh');
writeFileSync(wrapper, `source '${copy}'\nS_ZONE=Pacific/Auckland\nsite_day "$1"\nprint -r -- "$REPLY"\n`);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const intlDay = (ms: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

const CASES: [string, number, string][] = [
  ['one second before midnight, summer time', Date.UTC(2026, 11, 2, 10, 59, 59), '2026-12-02'],
  ['midnight, summer time', Date.UTC(2026, 11, 2, 11, 0, 0), '2026-12-03'],
  ['before the last midnight of summer time', Date.UTC(2027, 3, 3, 10, 59, 59), '2027-04-03'],
  ['the last midnight of summer time', Date.UTC(2027, 3, 3, 11, 0, 0), '2027-04-04'],
  ['before the first midnight after summer time ends', Date.UTC(2027, 3, 4, 11, 59, 59), '2027-04-04'],
  ['the first midnight after summer time ends', Date.UTC(2027, 3, 4, 12, 0, 0), '2027-04-05'],
  ['before the last midnight before summer time starts', Date.UTC(2027, 8, 25, 11, 59, 59), '2027-09-25'],
  ['the last midnight before summer time starts', Date.UTC(2027, 8, 25, 12, 0, 0), '2027-09-26'],
  ['before the first midnight of summer time', Date.UTC(2027, 8, 26, 10, 59, 59), '2027-09-26'],
  ['the first midnight of summer time', Date.UTC(2027, 8, 26, 11, 0, 0), '2027-09-27'],
];

describe('the day on either side of midnight', { timeout: 30_000 }, () => {
  it.each(CASES)('%s', (_why, ms, day) => {
    expect(intlDay(ms)).toBe(day);
    const r = runZsh(wrapper, [String(ms / 1000)], { path: fakes, home, cwd: dir });
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).toBe(`${day}\n`);
  });
});
