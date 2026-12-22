import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { keyForDay, parseAnswerKey } from '../format/contract.js';
import { answerKeyCommand } from './answer-key.ts';

const root = join(import.meta.dirname, '..');
const SPKI_A =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA';
const FP_A = 'cvmlefwxx7jt253vyrk5';
// Another key: the same point with one coordinate byte changed.
const SPKI_B = SPKI_A.slice(0, 60) + (SPKI_A[60] === 'A' ? 'B' : 'A') + SPKI_A.slice(61);
const NOW = new Date('2026-12-03T13:30:00Z');
const FILE = 'pending-key.json';

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
function spool(): string {
  const d = mkdtempSync(join(tmpdir(), 'answer-key-'));
  made.push(d);
  return d;
}
function put(dir: string, body: unknown): void {
  writeFileSync(join(dir, FILE), typeof body === 'string' ? body : JSON.stringify(body));
}
const good = { spki: SPKI_A, fingerprint: FP_A, at: '2026-12-03T10:00:00Z' };

async function run(dir: string, args: string[] = [], now: Date = NOW) {
  let out = '';
  let err = '';
  const code = await answerKeyCommand(args, { spool: dir, now, zone: 'Pacific/Auckland', out: (s) => void (out += s), err: (s) => void (err += s) });
  return { code, out, err };
}

const ENTRY = { fingerprint: FP_A, spki: SPKI_A, from: '2026-12-04', until: null };

test('prints the fingerprint, the one-key ANSWER_KEY and the key file entry', async () => {
  const d = spool();
  put(d, good);
  const r = await run(d);
  expect(r.code).toBe(0);
  expect(r.err).toBe('');
  const e = JSON.stringify(ENTRY);
  expect(r.out).toBe(`fingerprint: ${FP_A}\nANSWER_KEY, to put as a secret (one line):\n[${e}]\nkey file entry:\n${e}\n`);
  const lines = r.out.split('\n');
  expect(parseAnswerKey(lines[2]!)).toEqual(ENTRY);
  const entry = JSON.parse(lines[4]!);
  expect(entry).toEqual(ENTRY);
  expect(keyForDay([entry], '2026-12-04')).toEqual({ spki: SPKI_A, from: '2026-12-04', until: null });
});

const NO_KEY = 'no pending key: register first, then wait for the courier\n';
const LINK = 'pending-key.json is a link or cannot be read\n';
const NOT_KEY = 'pending-key.json is not a pending key\n';
const REFUSED = "refused: the fingerprint is not this key's\n";

test("R7: a pending key whose fingerprint is not its own is refused, with nothing on stdout", async () => {
  const d = spool();
  put(d, { ...good, spki: SPKI_B });
  const r = await run(d);
  expect(r.code).toBe(1);
  expect(r.err).toBe(REFUSED);
  expect(r.out).toBe('');
});

test('each other file is refused', async () => {
  type Case = [string, (d: string) => void, string];
  const cases: Case[] = [
    ['absent', () => {}, NO_KEY],
    [
      'a link to a good file',
      (d) => {
        const real = join(d, 'real.json');
        writeFileSync(real, JSON.stringify(good));
        symlinkSync(real, join(d, FILE));
      },
      LINK,
    ],
    ['a folder', (d) => mkdirSync(join(d, FILE)), LINK],
    ['4097 bytes', (d) => put(d, JSON.stringify(good) + ' '.repeat(4097 - JSON.stringify(good).length)), LINK],
    ['not JSON', (d) => put(d, 'nope'), NOT_KEY],
    ['an array', (d) => put(d, [good]), NOT_KEY],
    ['a fourth key', (d) => put(d, { ...good, extra: 'x' }), NOT_KEY],
    ['spki of 121 characters', (d) => put(d, { ...good, spki: SPKI_A.slice(0, 121) }), NOT_KEY],
    [
      'spki decoding to a compressed point',
      (d) => {
        const b = Buffer.from(SPKI_A, 'base64url');
        b[26] = 0x02;
        put(d, { ...good, spki: b.toString('base64url') });
      },
      NOT_KEY,
    ],
    ['fingerprint uppercase', (d) => put(d, { ...good, fingerprint: FP_A.toUpperCase() }), NOT_KEY],
    ['at a number', (d) => put(d, { ...good, at: 5 }), NOT_KEY],
  ];
  for (const [name, setup, line] of cases) {
    const d = spool();
    setup(d);
    const r = await run(d);
    expect(r.code, name).toBe(1);
    expect(r.err, name).toBe(line);
    expect(r.out, name).toBe('');
  }
});

test('any argument is the usage, exit 2', async () => {
  const d = spool();
  put(d, good);
  for (const args of [['x'], ['--help'], ['']]) {
    const r = await run(d, args);
    expect(r.code).toBe(2);
    expect(r.err).toBe('usage: wideawake answer-key\n');
    expect(r.out).toBe('');
  }
});

function snapshot(dir: string): Record<string, string> {
  const s: Record<string, string> = {};
  for (const n of readdirSync(dir).sort()) s[n] = readFileSync(join(dir, n)).toString('base64');
  return s;
}

test('writes nothing and reaches no network', async () => {
  const d = spool();
  put(d, good);
  const before = snapshot(d);
  await run(d);
  await run(d, ['x']);
  expect(snapshot(d)).toEqual(before);
  const text = readFileSync(join(root, 'mac', 'answer-key.ts'), 'utf8');
  const specs = [
    ...[...text.matchAll(/\bfrom\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]!),
    ...[...text.matchAll(/\bimport\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]!),
  ];
  expect([...new Set(specs)].sort()).toEqual(['../format/contract.js', 'node:crypto', 'node:fs', 'node:path']);
  expect(specs.length).toBe(4);
  for (const banned of ['getBuiltinModule', 'process.binding', 'import(', 'require(', 'fetch']) expect(text, banned).not.toContain(banned);
});

function wideawakeSpawn(d: string, args: string[]) {
  const home = mkdtempSync(join(tmpdir(), 'wideawake-home-'));
  made.push(home);
  const r = spawnSync('node', [join(root, 'mac', 'wideawake.ts'), ...args], {
    env: { ...process.env, WIDEAWAKE_SPOOL: d, HOME: home, WIDEAWAKE_ADAPTERS: join(root, 'examples', 'adapters') },
    encoding: 'utf8',
    timeout: 10_000,
  });
  return { code: r.status, signal: r.signal, error: r.error, out: r.stdout, err: r.stderr };
}

test('wideawake answer-key runs through wideawake.ts', () => {
  const d = spool();
  put(d, good);
  const ok = wideawakeSpawn(d, ['answer-key']);
  expect(ok.code).toBe(0);
  expect(ok.out.split('\n')[0]).toBe(`fingerprint: ${FP_A}`);
  expect(ok.err).toBe('');
  expect(wideawakeSpawn(d, ['answer-key', 'x']).code).toBe(2);
  expect(existsSync(join(d, FILE))).toBe(true);
});

test('a FIFO in place of the file is refused at once, never waited on', () => {
  const d = spool();
  const fifo = join(d, FILE);
  expect(spawnSync('/usr/bin/mkfifo', [fifo]).status).toBe(0);
  try {
    const r = wideawakeSpawn(d, ['answer-key']);
    expect(r.error, 'the child was not killed by the timeout').toBeUndefined();
    expect(r.signal).toBeNull();
    expect(r.code).toBe(1);
    expect(r.err).toBe(LINK);
    expect(r.out).toBe('');
  } finally {
    rmSync(fifo, { force: true });
  }
});

test("the day is the site's zone's", async () => {
  const d = spool();
  put(d, good);
  const entryAt = async (iso: string) => (await run(d, [], new Date(iso))).out.split('\n')[4];
  expect(await entryAt('2026-12-03T10:59:59Z')).toBe(JSON.stringify({ ...ENTRY, from: '2026-12-03' }));
  expect(await entryAt('2026-12-03T11:00:00Z')).toBe(JSON.stringify({ ...ENTRY, from: '2026-12-04' }));
});
