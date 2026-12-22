import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkInstalled, checkSettings } from './installed-files.ts';

// An adapter's Mac settings take one optional `zone=` line, for the zone of the site's day; no line is UTC.

const SIX = [
  'uid=501',
  'user=tester',
  'home=/Users/tester',
  'base=/Users/tester/Projects/example',
  'host=build.example.test',
  'claude=/Users/tester/.local/bin/claude',
];
const text = (...extra: string[]) => `${[...SIX, ...extra].join('\n')}\n`;

describe('checkSettings and the zone line', () => {
  it('accepts the six lines with no zone line', () => {
    expect(checkSettings('settings', text()).problems).toEqual([]);
  });

  it.each(['zone=UTC', 'zone=Pacific/Auckland'])('accepts %s', (line) => {
    const r = checkSettings('settings', text(line));
    expect(r.problems).toEqual([]);
    expect(r.values.zone).toBe(line.slice('zone='.length));
  });

  it.each([
    ['a command after the zone', 'zone=UTC; rm'],
    ['an empty zone', 'zone='],
    ['a path out of the zone folder', 'zone=../../etc/passwd'],
    ['a zone with a space', 'zone=Pacific/Auck land'],
  ])('refuses %s', (_why, line) => {
    expect(checkSettings('settings', text(line)).problems.length).toBeGreaterThan(0);
  });

  it('refuses two zone lines', () => {
    const r = checkSettings('settings', text('zone=UTC', 'zone=Pacific/Auckland'));
    expect(r.problems).toEqual(['settings:8: key zone repeated']);
  });
});

describe('checkInstalled and the zone line', () => {
  function adapterWith(...extra: string[]): string {
    const dir = mkdtempSync(join(tmpdir(), 'inst-zone-'));
    mkdirSync(join(dir, 'examples/adapters/example-adapter/deploy/mac'), { recursive: true });
    writeFileSync(join(dir, 'examples/adapters/example-adapter/deploy/mac/settings'), text(...extra));
    return dir;
  }

  it('passes an adapter settings file with one zone line', () => {
    expect(checkInstalled(adapterWith('zone=Pacific/Auckland'))).toEqual([]);
  });

  it('fails one with two', () => {
    expect(checkInstalled(adapterWith('zone=UTC', 'zone=UTC'))).toEqual([
      'examples/adapters/example-adapter/deploy/mac/settings:8: key zone repeated',
    ]);
  });
});
