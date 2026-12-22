import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import type { Display } from '../../format/display.ts';

// Pins what the courier relies on from /usr/bin/plutil as its JSON reader.
const PLUTIL = '/usr/bin/plutil';
const dir = mkdtempSync(join(tmpdir(), 'wideawake-json-reader-'));
const home = join(dir, 'home');
mkdirSync(home);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The courier's conditions: a temp HOME, system folders only on PATH, the courier's locale.
const ENV = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, LC_ALL: 'en_US.UTF-8' };

function plutil(file: string, ...args: string[]) {
  const r = spawnSync(PLUTIL, [...args, file], { encoding: 'utf8', env: ENV, timeout: 10_000 });
  return { status: r.status, out: r.stdout, err: r.stderr };
}
function write(name: string, text: string): string {
  const file = join(dir, name);
  writeFileSync(file, text);
  return file;
}
const ROOT_KEYS = ['format', 'project', 'built', 'vocab', 'groups', 'items', 'decided', 'usage'];
// Chain -remove of each known top-level key, then print what is left: '{}' means no other key.
function rootLeftover(file: string, n: string): { status: number | null; out: string } {
  let cur = file;
  ROOT_KEYS.forEach((k, i) => {
    const next = join(dir, `${n}-${i}.json`);
    const r = spawnSync(PLUTIL, ['-remove', k, '-o', next, cur], { encoding: 'utf8', env: ENV, timeout: 10_000 });
    if (r.status !== 0) throw new Error(`-remove ${k} (${r.status}): ${r.stderr}`);
    cur = next;
  });
  const r = spawnSync(PLUTIL, ['-convert', 'json', '-o', '-', cur], { encoding: 'utf8', env: ENV, timeout: 10_000 });
  return { status: r.status, out: r.stdout };
}
const type = (f: string, kp: string) => plutil(f, '-type', kp);
const raw = (f: string, kp: string) => plutil(f, '-extract', kp, 'raw', '-o', '-');

function bigDisplay(): Display {
  const d: Display = structuredClone(exampleDisplay);
  d.groups = Array.from({ length: 6 }, (_, i) => ({ ...structuredClone(exampleDisplay.groups[i % 3]!), id: `g-${i}`, name: `Group ${i}` }));
  d.items = Array.from({ length: 30 }, (_, i) => ({
    ...structuredClone(exampleDisplay.items[i % 8]!),
    id: `q-${i}`,
    group: i % 7 === 6 ? null : `g-${i % 6}`,
    order: i,
  }));
  d.decided = Array.from({ length: 30 }, (_, i) => ({ id: `d-${i}`, group: i % 5 === 4 ? null : `g-${i % 6}`, text: `Decision ${i} café`, day: '2026-11-29' }));
  return d;
}

describe('plutil as the courier JSON reader', () => {
  it('1. reads null, and -type tells it apart from the other types', () => {
    const f = write('types.json', '{"n":null,"s":"x","i":3,"b":true,"a":[],"d":{}}');
    expect(type(f, 'n')).toMatchObject({ status: 0, out: '(any)\n' });
    expect(type(f, 's').out).toBe('string\n');
    expect(type(f, 'i').out).toBe('integer\n');
    expect(type(f, 'b').out).toBe('bool\n');
    expect(type(f, 'a').out).toBe('array\n');
    expect(type(f, 'd').out).toBe('dictionary\n');
    const fl = write('float.json', '{"p":1.5,"q":2}');
    expect(type(fl, 'p').out).toBe('float\n');
    expect(raw(fl, 'p').out).toBe('1.500000\n');
    expect(type(fl, 'q').out).toBe('integer\n');
    const g = write('display.json', JSON.stringify(bigDisplay()));
    expect(type(g, 'items.0.group').out).toBe('string\n');
    expect(type(g, 'items.6.group').out).toBe('(any)\n');
    expect(raw(g, 'items.6.group').status).toBe(1); // null cannot be extracted as a string
  });

  it('2. gives strings decoded: escapes resolved, non-ASCII intact, newlines kept', () => {
    const f = write('str.json', '{"s":"caf\\u00e9 \\u65e5\\u672c \\ud83d\\ude00\\nline2 @ \\"q\\" <b>"}');
    const r = raw(f, 's');
    expect(r.status).toBe(0);
    // -o - adds one trailing newline; the courier removes exactly one.
    expect(r.out).toBe('café 日本 😀\nline2 @ "q" <b>\n');
    // an escaped at-sign decodes to a plain one, an escaped key is decoded, and trailing newlines are kept exactly
    const e = write('esc.json', '{"a\\u0062":"x\\u0040example.test","e":"","n":"ab\\n\\n"}');
    expect(raw(e, 'ab').out).toBe('x@example.test\n');
    expect(raw(e, 'e').out).toBe('\n');
    expect(raw(e, 'n').out).toBe('ab\n\n\n');
    expect(plutil(e, '-extract', '', 'raw', '-o', '-').status).toBe(1);
    expect(r.out.slice(0, -1)).toBe(JSON.parse(readFileSync(f, 'utf8')).s);
    const g = write('display-q3.json', JSON.stringify(bigDisplay()));
    expect(raw(g, 'items.2.fields.0.text').out).toBe(`${exampleDisplay.items[2]!.fields[0]!.text}\n`);
  });

  it('3. lists a dictionary keys one per line and an array count', () => {
    const g = write('display-k.json', JSON.stringify(bigDisplay()));
    expect(raw(g, 'items').out).toBe('30\n');
    expect(raw(g, 'groups').out).toBe('6\n');
    expect(raw(g, 'decided').out).toBe('30\n');
    expect(raw(g, 'items.1.fields').out).toBe('6\n');
    expect(raw(g, 'items.0').out.split('\n').filter(Boolean).sort()).toEqual(['answerAt', 'fields', 'group', 'id', 'order', 'waiting']);
    expect(rootLeftover(g, 'good')).toEqual({ status: 0, out: '{}' });
    const extra = write('display-extra.json', JSON.stringify({ ...bigDisplay(), x: 'a@b.example' }));
    const left = rootLeftover(extra, 'extra');
    expect(left.out).not.toBe('{}');
    expect(left.out).toContain('"x"');
    // a missing top-level key makes -remove exit non-zero, so the chain fails closed
    const { format: _f, ...lacking } = bigDisplay();
    expect(() => rootLeftover(write('display-lacking.json', JSON.stringify(lacking)), 'lack')).toThrow('-remove format (1)');
    // a root key path is refused, so plutil cannot list the root's keys directly
    expect(raw(g, '').status).toBe(1);
    expect(raw(g, '.').status).toBe(1);
    expect(raw(g, 'usage').out.split('\n').filter(Boolean).sort()).toEqual(['allowance', 'byModel', 'byPlace', 'outputByDay', 'weekStart']);
  });

  it('4. exits non-zero on malformed JSON, on \\u0000, and on a missing key path', () => {
    const bad = write('bad.json', '{"a":');
    expect(type(bad, 'a').status).toBe(1);
    expect(raw(bad, 'a').status).toBe(1);
    const nul = write('nul.json', '{"a":"x\\u0000y"}');
    expect(type(nul, 'a').status).toBe(1);
    expect(raw(nul, 'a').status).toBe(1);
    const ok = write('ok.json', '{"a":{"b":[1]}}');
    expect(type(ok, 'nope').status).toBe(1);
    expect(raw(ok, 'a.c').status).toBe(1);
    expect(raw(ok, 'a.b.5').status).toBe(1);
    expect(type(ok, 'a.b.0').status).toBe(0);
  });

  it('5. walks 30 items, 6 groups and 30 decided rows, one call per node, in under 20 seconds with WIDEAWAKE_QUIET=1, and 120 otherwise', () => {
    const display = bigDisplay();
    const f = write('walk.json', JSON.stringify(display));
    let calls = 0;
    const t = (kp: string) => { calls++; const r = type(f, kp); if (r.status !== 0) throw new Error(`type ${kp}: ${r.err}`); return r.out.trim(); };
    const x = (kp: string) => { calls++; const r = raw(f, kp); if (r.status !== 0) throw new Error(`raw ${kp}: ${r.err}`); return r.out; };
    const walk = (kp: string): void => {
      const ty = t(kp);
      if (ty === 'dictionary') for (const k of x(kp).split('\n').filter(Boolean)) walk(`${kp}.${k}`);
      else if (ty === 'array') for (let i = 0; i < Number(x(kp)); i++) walk(`${kp}.${i}`);
      else if (ty === 'string') x(kp);
    };
    const start = performance.now();
    // The root has no key path; the root's key set is checked by the -remove chain (point 3), then the walk starts from those keys.
    expect(rootLeftover(f, 'walk').out).toBe('{}');
    for (const k of ROOT_KEYS) walk(k);
    const ms = performance.now() - start;
    expect(calls).toBeGreaterThan(500);
    // The 20-second bound is asserted under WIDEAWAKE_QUIET=1 only; with other files running at once, a ceiling still catches a hang or a gross slowdown.
    if (process.env.WIDEAWAKE_QUIET === '1') expect(ms).toBeLessThan(20_000);
    expect(ms).toBeLessThan(120_000);
  }, 130_000);

  it('records duplicate keys: plutil vs JSON.parse (decides nothing; the site screens again)', () => {
    const text = '{"k":1,"k":2}';
    const f = write('dup.json', text);
    const r = raw(f, 'k');
    expect(r.status).toBe(0);
    expect(r.out.trim()).toBe(String(JSON.parse(text).k)); // both keep the last
  });
});
