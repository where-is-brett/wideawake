import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { fakeBin, passThroughPlutil, runZsh, testCopy } from './harness.ts';

const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-courier-early-'));
const home = join(dir, 'home');
mkdirSync(home);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const plutil = (args: string[]) => spawnSync('/usr/bin/plutil', args, { encoding: 'utf8' }).stdout;
const keyOf = (n: number) => [0, 1, 2, 3].map((p) => String.fromCharCode(97 + (Math.floor(n / 26 ** p) % 26))).join('');
const keys5001 = Array.from({ length: 5_001 }, (_, i) => keyOf(i));

let counter = 0;
/** The example display with `vocab` replaced by the given keys (each holding "x"), as raw JSON text. */
function bigDisplay(keys: string[], raw?: (text: string) => string): string {
  const d = structuredClone(exampleDisplay) as unknown as Record<string, unknown>;
  d.vocab = { __V__: 'x' };
  const body = keys.map((k) => `${JSON.stringify(k)}:"x"`).join(',');
  return JSON.stringify(d).replace('{"__V__":"x"}', `{${raw ? raw(body) : body}}`);
}
function put(text: string): string {
  const file = join(dir, `f${counter++}.json`);
  writeFileSync(file, text);
  return file;
}
const shippedCopy = testCopy(script, join(dir, 'shipped'));
const liftedCopy = testCopy(script, join(dir, 'lifted'), 'lifted');
const fakes = fakeBin(dir, {});
const check = (file: string, copy = shippedCopy, path = fakes) => runZsh(copy, ['--check', file, '--kind', 'display'], { path, home, cwd: dir });

describe('the budget is refused at once, in a few calls', () => {
  it('the container refusal names the first child certain to pass the limit, in a few calls', () => {
    const file = put(bigDisplay(keys5001));
    const log = join(dir, 'count.log');
    const path = fakeBin(join(dir, 'counting'), { plutil: passThroughPlutil(log) });
    const lines = (text: string) => text.split('\n').filter((l) => l !== '');
    const projectKeys = lines(plutil(['-extract', 'project', 'raw', '-o', '-', file])).length;
    const builtKeys = lines(plutil(['-extract', 'built', 'raw', '-o', '-', file])).length;
    const nodes = 1 + projectKeys + 1 + builtKeys + 1;
    expect(nodes).toBe(7);
    const order = lines(plutil(['-extract', 'vocab', 'raw', '-o', '-', file]));
    expect(order).toHaveLength(5_001);
    const key = order[5_000 - nodes]!;
    const t0 = Date.now();
    const r = check(file, shippedCopy, path);
    const took = Date.now() - t0;
    const calls = lines(readFileSync(log, 'utf8')).length;
    console.log(`plutil calls counted: ${calls}, ${took} ms`);
    expect(r.out).toBe(`refused vocab.${key} too-large\n`);
    expect(r.code).toBe(1);
    expect(calls).toBeLessThanOrEqual(25);
    expect(took).toBeLessThan(5_000);
  }, 60_000);

  it('the order: a bad key in an over-budget container refuses shape', () => {
    const keys = [...keys5001];
    keys[2_500] = 'a1b';
    const r = check(put(bigDisplay(keys)));
    expect(r.out).toBe('refused vocab shape\n');
    expect(r.out + r.err).not.toContain('a1b');
  }, 60_000);

  it('the order: a duplicate key in an over-budget container refuses shape', () => {
    // plutil keeps the last of two equal keys when it reads the file, so a duplicate cannot be written raw
    // and reach the courier: this stand-in answers for vocab's keys with the first one twice.
    const dup = `#!/bin/sh
if [ "$1" = -extract ] && [ "$2" = vocab ] && [ "$4" = -expect ]; then
  out=$(/usr/bin/plutil "$@") || exit 1
  printf '%s\\n' "$out"
  printf '%s\\n' "$out" | head -n 1
  exit 0
fi
exec /usr/bin/plutil "$@"
`;
    const path = fakeBin(join(dir, 'dup'), { plutil: dup });
    const r = check(put(bigDisplay(keys5001)), shippedCopy, path);
    expect(r.out).toBe('refused vocab shape\n');
  }, 60_000);

  it('the order: a good over-budget container refuses too-large', () => {
    const r = check(put(bigDisplay(keys5001)));
    expect(r.out).toMatch(/^refused vocab\.[a-z]{4} too-large\n$/);
    expect(r.code).toBe(1);
  }, 60_000);

  it('the order in the array branch', () => {
    const text = readFileSync(script, 'utf8');
    const walk = text.slice(text.indexOf('\nwalk() {'), text.indexOf('\ncheck_display() {'));
    const arrayBranch = walk.slice(walk.indexOf('\n    array)\n'));
    const count = arrayBranch.indexOf('(( n <= 1000 ))');
    const budget = arrayBranch.indexOf('(( NODES + n > 5000 ))');
    expect(count).toBeGreaterThan(0);
    expect(budget).toBeGreaterThan(count);
    const d = structuredClone(exampleDisplay) as unknown as Record<string, unknown>;
    d.groups = Array.from({ length: 1_001 }, () => ({}));
    expect(check(put(JSON.stringify(d))).out).toBe('refused groups shape\n');
  }, 60_000);

  it('the budget, with the clock lifted', () => {
    const log = join(dir, 'lifted-count.log');
    const path = fakeBin(join(dir, 'lifted-counting'), { plutil: passThroughPlutil(log) });
    const t0 = Date.now();
    const r = check(put(bigDisplay(keys5001)), liftedCopy, path);
    const took = Date.now() - t0;
    const calls = readFileSync(log, 'utf8').split('\n').filter((l) => l !== '').length;
    expect(r.out).toMatch(/^refused vocab\.[a-z]{4} too-large\n$/);
    expect(calls).toBeLessThanOrEqual(25);
    if (process.env.WIDEAWAKE_QUIET === '1') expect(took).toBeLessThan(5_000);
  }, 60_000);
});
