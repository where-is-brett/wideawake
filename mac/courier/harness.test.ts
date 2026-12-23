import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeBin, passThroughPlutil, writeStandIn } from './harness.ts';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
const folder = (name = 'd'): string => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'wideawake-harness-'));
  roots.push(root);
  const d = join(root, name);
  mkdirSync(d);
  return d;
};
const ECHO = `printf '<%s>' "$@"
/bin/cat
exit 7`;

describe('writeStandIn', () => {
  it('a stand-in gets its arguments, its standard input and its exit code', () => {
    const file = join(folder(), 'curl');
    writeStandIn(file, ECHO);
    const r = spawnSync(file, ['a b', "c'd", ''], { encoding: 'utf8', input: 'in\n' });
    expect([r.status, r.stdout, r.stderr]).toEqual([7, "<a b><c'd><>in\n", '']);
    expect(statSync(file).mode & 0o777).toBe(0o755);
  });

  it('two stand-ins with different texts are the same bytes as programs', () => {
    const d = folder();
    writeStandIn(join(d, 'one'), 'echo one');
    writeStandIn(join(d, 'two'), '#!/bin/sh\necho two\n');
    expect(readFileSync(join(d, 'one'), 'utf8')).toBe('#!/bin/sh\n. "$0.body"\n');
    expect(readFileSync(join(d, 'two'))).toEqual(readFileSync(join(d, 'one')));
    expect(spawnSync(join(d, 'one'), { encoding: 'utf8' }).stdout).toBe('one\n');
    expect(spawnSync(join(d, 'two'), { encoding: 'utf8' }).stdout).toBe('two\n');
  });

  it('a text with another first line is written as it is', () => {
    const file = join(folder(), 'tool');
    const text = '#!/bin/zsh -f\nprint -r -- $ZSH_NAME\n';
    writeStandIn(file, text);
    expect(readFileSync(file, 'utf8')).toBe(text);
    expect(spawnSync(file, { encoding: 'utf8' }).stdout).toBe('zsh\n');
  });

  it('a stand-in found through PATH works', () => {
    const bin = fakeBin(folder(), { curl: ECHO });
    const r = spawnSync('/usr/bin/env', ['-i', `PATH=${bin}:/usr/bin:/bin`, 'curl', 'x'], { encoding: 'utf8', input: '' });
    expect([r.status, r.stdout, r.stderr]).toEqual([7, '<x>', '']);
  });

  it('a path with a space and a quote works', () => {
    const file = join(folder(`a b'c"d`), 'curl');
    writeStandIn(file, ECHO);
    const r = spawnSync(file, ['x'], { encoding: 'utf8', input: '' });
    expect([r.status, r.stdout, r.stderr]).toEqual([7, '<x>', '']);
  });
});

describe('passThroughPlutil', () => {
  it('one start is one line of its log, whatever the arguments hold', () => {
    const d = folder();
    const log = join(d, 'log');
    writeStandIn(join(d, 'plutil'), passThroughPlutil(log));
    spawnSync(join(d, 'plutil'), ['-extract', 'a\n\nb\n', 'raw', '-'], { input: '{}' });
    spawnSync(join(d, 'plutil'), ['-help']);
    expect(readFileSync(log, 'utf8')).toBe('-extract a  b  raw -\n-help\n');
  });
});
