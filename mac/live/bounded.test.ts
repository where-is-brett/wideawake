// A file of the spool can grow between the look at its size and its reading: `fstat` here says that every file is small,
// and what was read of it is counted.
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openRecord, RECORD_MAX } from './record.ts';
import { readSetting, SETTING_MAX } from './setting.ts';

const disk = vi.hoisted(() => ({ read: 0 }));
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return {
    ...real,
    fstatSync: (fd: number) => Object.assign(real.fstatSync(fd), { size: 3 }),
    readSync: (...args: Parameters<typeof real.readSync>) => {
      const got = real.readSync(...args);
      disk.read += got;
      return got;
    },
    readFileSync: (...args: Parameters<typeof real.readFileSync>) => {
      const got = real.readFileSync(...args);
      disk.read += got.length;
      return got;
    },
  };
});

const base = mkdtempSync(join(tmpdir(), 'live-bounded-'));
beforeEach(() => void (disk.read = 0));
afterAll(() => rmSync(base, { recursive: true, force: true }));

it('reads a file of the spool to its limit and one byte', () => {
  const file = join(base, 'live');
  writeFileSync(file, 'x'.repeat(SETTING_MAX));
  expect(readSetting(file)).toEqual({ t: 'text', text: 'x'.repeat(SETTING_MAX) });
  writeFileSync(file, 'x'.repeat(200 * SETTING_MAX));
  disk.read = 0;
  expect(readSetting(file)).toEqual({ t: 'unreadable' });
  expect(disk.read).toBeLessThanOrEqual(SETTING_MAX + 1);
});

it('reads a record to its limit and one byte, takes one above it as unreadable and leaves it as it is', () => {
  expect(RECORD_MAX).toBe(64 * 1024 * 1024);
  const file = join(base, 'live-record');
  const line = (o: unknown): string => `${JSON.stringify(o)}\n`;
  const first = line({ t: 'begun', at: 1 });
  const more = line({ t: 'cold', day: '2026-12-23' });
  const count = Math.floor((RECORD_MAX - first.length) / more.length);
  writeFileSync(file, first + more.repeat(count));
  const record = openRecord(file, 2);
  expect(record.coldOn('2026-12-23')).toBe(count);
  record.close();
  const size = 3 * RECORD_MAX;
  writeFileSync(file, first + more.repeat(Math.ceil(size / more.length)));
  const { size: was } = statSync(file);
  disk.read = 0;
  expect(() => openRecord(file, 2)).toThrow('record cannot be read');
  expect(disk.read).toBeLessThanOrEqual(RECORD_MAX + 1);
  expect(statSync(file).size).toBe(was);
});
