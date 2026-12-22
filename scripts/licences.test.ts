import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PERMISSIVE, judge, readLock, report, type Row } from './licences.ts';

test('PERMISSIVE holds exactly the ten ids', () => {
  expect([...PERMISSIVE]).toEqual([
    'MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD', 'CC0-1.0', 'Unlicense', 'Zlib', 'BlueOak-1.0.0',
  ]);
});

test('each permissive id is permissive', () => {
  for (const id of PERMISSIVE) expect(judge(id)).toBe('permissive');
});

test('ids compare case-insensitively', () => {
  expect(judge('mit')).toBe('permissive');
  expect(judge('apache-2.0')).toBe('permissive');
  expect(judge('blueoak-1.0.0')).toBe('permissive');
});

test('OR is permissive when any side is', () => {
  expect(judge('GPL-3.0-only OR MIT')).toBe('permissive');
  expect(judge('MIT OR GPL-3.0-only')).toBe('permissive');
  expect(judge('GPL-3.0-only OR MPL-2.0')).toBe('not permissive');
});

test('AND is permissive only when every side is', () => {
  expect(judge('MIT AND ISC')).toBe('permissive');
  expect(judge('Apache-2.0 AND LGPL-3.0-or-later')).toBe('not permissive');
});

test('parentheses group', () => {
  expect(judge('(MIT OR Apache-2.0) AND BSD-3-Clause')).toBe('permissive');
  expect(judge('(GPL-3.0-only OR MPL-2.0) AND MIT')).toBe('not permissive');
  expect(judge('MIT AND (GPL-3.0-only OR ISC)')).toBe('permissive');
});

test('AND binds tighter than OR', () => {
  expect(judge('MIT OR GPL-3.0-only AND Apache-2.0')).toBe('permissive');
  expect(judge('GPL-3.0-only AND Apache-2.0 OR GPL-2.0-only')).toBe('not permissive');
});

test('WITH is judged as the left id', () => {
  expect(judge('Apache-2.0 WITH LLVM-exception')).toBe('permissive');
  expect(judge('GPL-2.0-only WITH Classpath-exception-2.0')).toBe('not permissive');
});

test('a trailing plus is ignored', () => {
  expect(judge('Apache-2.0+')).toBe('permissive');
  expect(judge('GPL-2.0+')).toBe('not permissive');
});

test('an id not on the list is not permissive', () => {
  expect(judge('MPL-2.0')).toBe('not permissive');
});

test('missing, empty, non-string and unparsable are unknown', () => {
  expect(judge(null)).toBe('unknown');
  expect(judge(undefined)).toBe('unknown');
  expect(judge('')).toBe('unknown');
  expect(judge('   ')).toBe('unknown');
  expect(judge(5 as unknown as string)).toBe('unknown');
  expect(judge('(MIT')).toBe('unknown');
  expect(judge('MIT)')).toBe('unknown');
  expect(judge('MIT OR')).toBe('unknown');
  expect(judge('AND MIT')).toBe('unknown');
  expect(judge('SEE LICENSE IN x')).toBe('unknown');
});

test('UNLICENSED is not permissive', () => {
  expect(judge('UNLICENSED')).toBe('not permissive');
});

const lock = (packages: Record<string, unknown>) => JSON.stringify({ lockfileVersion: 3, packages });

test('readLock skips the root and keeps scoped names', () => {
  const rows = readLock(lock({
    '': { name: 'root-thing', version: '1.0.0', license: 'MIT' },
    'node_modules/@scope/name': { version: '2.0.0', license: 'MIT' },
  }));
  expect(rows).toEqual([{ name: '@scope/name', version: '2.0.0', licence: 'MIT', dev: false, verdict: 'permissive' }]);
});

test('readLock takes the part after the last node_modules/', () => {
  const rows = readLock(lock({
    'node_modules/a': { version: '1.0.0', license: 'MIT' },
    'node_modules/a/node_modules/b': { version: '3.0.0', license: 'ISC' },
    'node_modules/a/node_modules/@s/c': { version: '4.0.0', license: 'ISC' },
  }));
  expect(rows.map((r) => r.name)).toEqual(['@s/c', 'a', 'b']);
});

test('an own name field wins over the key', () => {
  const rows = readLock(lock({ 'node_modules/alias-x': { name: 'real-name', version: '1.0.0', license: 'MIT' } }));
  expect(rows[0].name).toBe('real-name');
});

test('readLock keeps one row per name and version, the first seen', () => {
  const rows = readLock(lock({
    'node_modules/dup': { version: '1.0.0', license: 'MIT' },
    'node_modules/x/node_modules/dup': { version: '1.0.0', license: 'GPL-3.0-only' },
    'node_modules/y/node_modules/dup': { version: '2.0.0', license: 'MIT' },
  }));
  expect(rows.map((r) => [r.name, r.version, r.licence])).toEqual([
    ['dup', '1.0.0', 'MIT'],
    ['dup', '2.0.0', 'MIT'],
  ]);
});

test('readLock sorts by name then version in code-unit order', () => {
  const rows = readLock(lock({
    'node_modules/b': { version: '1.0.0', license: 'MIT' },
    'node_modules/B': { version: '1.0.0', license: 'MIT' },
    'node_modules/a': { version: '10.0.0', license: 'MIT' },
    'node_modules/a/node_modules/a': { version: '2.0.0', license: 'MIT' },
  }));
  expect(rows.map((r) => `${r.name}@${r.version}`)).toEqual(['B@1.0.0', 'a@10.0.0', 'a@2.0.0', 'b@1.0.0']);
});

test('dev is true for dev or devOptional', () => {
  const rows = readLock(lock({
    'node_modules/a': { version: '1.0.0', license: 'MIT', dev: true },
    'node_modules/b': { version: '1.0.0', license: 'MIT', devOptional: true },
    'node_modules/c': { version: '1.0.0', license: 'MIT' },
  }));
  expect(rows.map((r) => r.dev)).toEqual([true, true, false]);
});

test('a link entry is kept with no licence, so it is unknown', () => {
  const rows = readLock(lock({ 'node_modules/local-pkg': { resolved: 'packages/local-pkg', link: true } }));
  expect(rows).toEqual([{ name: 'local-pkg', version: '', licence: null, dev: false, verdict: 'unknown' }]);
});

test('a licence that is not a string is null', () => {
  const rows = readLock(lock({ 'node_modules/a': { version: '1.0.0', license: { type: 'MIT' } } }));
  expect(rows[0].licence).toBeNull();
  expect(rows[0].verdict).toBe('unknown');
});

test('readLock throws on bad JSON and on no packages object', () => {
  expect(() => readLock('not json')).toThrow(Error);
  expect(() => readLock('{}')).toThrow(Error);
  expect(() => readLock('{"packages": 3}')).toThrow(Error);
  expect(() => readLock('null')).toThrow(Error);
});

test('report gives the exact text for three rows', () => {
  const rows: Row[] = [
    { name: 'acme-util', version: '1.0.0', licence: 'MIT', dev: false, verdict: 'permissive' },
    { name: 'left-pad-ish', version: '2.1.0', licence: 'MPL-2.0', dev: true, verdict: 'not permissive' },
    { name: 'no-licence-pkg', version: '0.1.0', licence: null, dev: false, verdict: 'unknown' },
  ];
  expect(report(rows)).toBe([
    '3 packages: 1 permissive, 1 not permissive, 1 unknown.',
    '',
    '| Licence | Packages |',
    '| --- | --- |',
    '| (none) | 1 |',
    '| MIT | 1 |',
    '| MPL-2.0 | 1 |',
    '',
    '| Package | Version | Licence | Dev only | Verdict |',
    '| --- | --- | --- | --- | --- |',
    '| left-pad-ish | 2.1.0 | MPL-2.0 | yes | not permissive |',
    '| no-licence-pkg | 0.1.0 | (none) | no | unknown |',
    '',
  ].join('\n'));
});

test('report with only permissive rows has no second table, and sorts by count', () => {
  const rows: Row[] = [
    { name: 'a', version: '1.0.0', licence: 'ISC', dev: false, verdict: 'permissive' },
    { name: 'b', version: '1.0.0', licence: 'MIT', dev: false, verdict: 'permissive' },
    { name: 'c', version: '1.0.0', licence: 'MIT', dev: false, verdict: 'permissive' },
  ];
  expect(report(rows)).toBe([
    '3 packages: 3 permissive, 0 not permissive, 0 unknown.',
    '',
    '| Licence | Packages |',
    '| --- | --- |',
    '| MIT | 2 |',
    '| ISC | 1 |',
    '',
  ].join('\n'));
});

const script = resolve(import.meta.dirname, 'licences.ts');
function runCli(lockText: string | null) {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'lic-'));
  try {
    const file = join(dir, 'package-lock.json');
    if (lockText !== null) writeFileSync(file, lockText);
    return spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('CLI exits 0 on an all-permissive lock', () => {
  const r = runCli(lock({ 'node_modules/acme-util': { version: '1.0.0', license: 'MIT' } }));
  expect(r.status).toBe(0);
  expect(r.stdout).toContain('1 packages: 1 permissive, 0 not permissive, 0 unknown.');
});

test('CLI exits 1 and names a package with a licence off the list', () => {
  const r = runCli(lock({
    'node_modules/acme-util': { version: '1.0.0', license: 'MIT' },
    'node_modules/odd-lib': { version: '1.0.0', license: 'MPL-2.0' },
  }));
  expect(r.status).toBe(1);
  expect(r.stdout).toContain('odd-lib');
});

test('CLI exits 2 with one line on stderr for a missing file', () => {
  const r = runCli(null);
  expect(r.status).toBe(2);
  expect(r.stderr.trim().split('\n')).toHaveLength(1);
  expect(r.stderr.trim().length).toBeGreaterThan(0);
});
