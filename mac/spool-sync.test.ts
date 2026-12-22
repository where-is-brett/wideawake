import { constants, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { syncDir, writeAtomic } from './spool.ts';

// The folder opens and fsyncs of each call are recorded; every call still runs for real.
const rec = vi.hoisted(() => ({ opens: [] as { path: string; flags: number }[], fsyncs: 0 }));
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  return {
    ...real,
    openSync: (path: string, flags: number, mode?: number) => {
      rec.opens.push({ path: String(path), flags });
      return real.openSync(path, flags, mode);
    },
    fsyncSync: (fd: number) => {
      rec.fsyncs++;
      return real.fsyncSync(fd);
    },
  };
});

const made: string[] = [];
afterEach(() => {
  rec.opens.length = 0;
  rec.fsyncs = 0;
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (label: string): string => {
  const d = mkdtempSync(join(tmpdir(), `spool-sync-${label}-`));
  made.push(d);
  return d;
};

describe('syncDir', () => {
  test('a folder is opened as a folder and fsynced, once', () => {
    const d = temp('dir');
    const real = syncDir(d);
    expect(real).toBeUndefined();
    expect(rec.fsyncs).toBe(1);
    const open = rec.opens.find((o) => o.path === d);
    expect(open).toBeDefined();
    expect(open!.flags & constants.O_DIRECTORY).toBe(constants.O_DIRECTORY);
  });

  test('a folder that is not there, and a file, are refused with a throw', () => {
    const d = temp('dir');
    expect(() => syncDir(join(d, 'absent'))).toThrow();
    writeFileSync(join(d, 'file'), 'x');
    expect(() => syncDir(join(d, 'file'))).toThrow();
    expect(rec.fsyncs).toBe(0);
  });

  test('writeAtomic never opens a folder or syncs one: its callers behave as before', () => {
    const d = temp('dir');
    writeAtomic(join(d, 'a.json'), 'x\n');
    expect(readFileSync(join(d, 'a.json'), 'utf8')).toBe('x\n');
    expect(statSync(join(d, 'a.json')).mode & 0o777).toBe(0o600);
    expect(rec.opens.some((o) => (o.flags & constants.O_DIRECTORY) !== 0)).toBe(false);
    expect(rec.fsyncs).toBe(1);
    expect(readdirSync(d)).toEqual(['a.json']);
  });
});
