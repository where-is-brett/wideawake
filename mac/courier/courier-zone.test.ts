import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeBin, runZsh, testCopy } from './harness.ts';

// The day the courier holds an answer against is the day in the zone the settings' one optional `zone=` line names; no line is UTC.

const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-courier-zone-'));
const home = join(dir, 'home');
mkdirSync(home);
const copy = testCopy(script, join(dir, 'bin'));
const fakes = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const six = [`uid=${process.getuid!()}`, 'user=tester', `home=${home}`, `base=${home}/base`, 'host=dashboard.example.test', `claude=${home}/.local/bin/claude`];
let n = 0;
function settings(extra: string[]): string {
  const file = join(dir, `settings-${++n}`);
  writeFileSync(file, `${[...six, ...extra].join('\n')}\n`);
  chmodSync(file, 0o644);
  return file;
}

// Reads the settings the way the courier does, then asks for the day of an epoch; prints the zone read and the day.
const wrapper = join(dir, 'day.zsh');
writeFileSync(wrapper, `source '${copy}'\nread_settings "$1" || { print refused; exit 1 }\nsite_day "$2"\nprint -r -- "$S_ZONE $REPLY"\n`);

const check = (file: string) => runZsh(copy, ['--check-settings', file], { path: fakes, home, cwd: dir });
const dayOf = (file: string, ms: number) => runZsh(wrapper, [file, String(ms / 1000)], { path: fakes, home, cwd: dir });

describe('the settings with a zone line', { timeout: 60_000 }, () => {
  it('no zone line is accepted', () => {
    expect(check(settings([]))).toMatchObject({ code: 0, out: 'ok\n' });
  });

  it.each(['zone=UTC', 'zone=Pacific/Auckland'])('%s is accepted', (line) => {
    expect(check(settings([line]))).toMatchObject({ code: 0, out: 'ok\n' });
  });

  it('a zone line beside the heavy line is accepted', () => {
    expect(check(settings(['heavy=on', 'zone=Pacific/Auckland']))).toMatchObject({ code: 0, out: 'ok\n' });
  });

  it.each([
    ['a zone that is not in the zone folder', 'zone=Mars/Base'],
    ['a zone with a command after it', 'zone=UTC; rm'],
    ['an empty zone', 'zone='],
    ['a path out of the zone folder', 'zone=../../etc/passwd'],
    ['a folder of the zone folder, not a zone', 'zone=Pacific'],
  ])('%s is refused', (_why, line) => {
    expect(check(settings([line]))).toMatchObject({ code: 1, out: 'refused settings: zone\n' });
  });

  it('two zone lines are refused', () => {
    expect(check(settings(['zone=UTC', 'zone=Pacific/Auckland']))).toMatchObject({ code: 1, out: 'refused settings: zone\n' });
    expect(check(settings(['zone=UTC', 'zone=UTC']))).toMatchObject({ code: 1, out: 'refused settings: zone\n' });
  });
});

describe('the day on either side of midnight follows the line', { timeout: 60_000 }, () => {
  const UTC_CASES: [string, number, string][] = [
    ['one second before midnight', Date.UTC(2026, 11, 3, 23, 59, 59), '2026-12-03'],
    ['midnight', Date.UTC(2026, 11, 4, 0, 0, 0), '2026-12-04'],
    ['evening, the same day in UTC and already the next in a zone ahead', Date.UTC(2026, 11, 3, 20, 30, 0), '2026-12-03'],
  ];
  const AUCKLAND_CASES: [string, number, string][] = [
    ['one second before midnight, summer time', Date.UTC(2026, 11, 3, 10, 59, 59), '2026-12-03'],
    ['midnight, summer time', Date.UTC(2026, 11, 3, 11, 0, 0), '2026-12-04'],
    ['half past midnight, summer time, the same day in a zone two hours behind', Date.UTC(2026, 11, 3, 11, 30, 0), '2026-12-04'],
  ];

  it.each(UTC_CASES)('with no line, UTC, %s', (_why, ms, day) => {
    const r = dayOf(settings([]), ms);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).toBe(`UTC ${day}\n`);
  });

  it.each(UTC_CASES)('with zone=UTC, %s', (_why, ms, day) => {
    const r = dayOf(settings(['zone=UTC']), ms);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).toBe(`UTC ${day}\n`);
  });

  it.each(AUCKLAND_CASES)('with zone=Pacific/Auckland, %s', (_why, ms, day) => {
    const r = dayOf(settings(['zone=Pacific/Auckland']), ms);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).toBe(`Pacific/Auckland ${day}\n`);
  });

  it('a settings file read after another does not keep the first one\'s zone', () => {
    writeFileSync(wrapper, `source '${copy}'\nread_settings "$1" || exit 1\nread_settings "$2" || exit 1\nsite_day "$3"\nprint -r -- "$S_ZONE $REPLY"\n`);
    const ms = Date.UTC(2026, 11, 3, 20, 30, 0) / 1000;
    const r = runZsh(wrapper, [settings(['zone=Pacific/Auckland']), settings([]), String(ms)], { path: fakes, home, cwd: dir });
    expect(r).toMatchObject({ code: 0, err: '', out: 'UTC 2026-12-03\n' });
  });
});
