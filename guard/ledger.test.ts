import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendLine, headOf, lineFields, readChain, type LedgerLine } from './ledger.ts';
import { fingerprint, signBytes, testKeyPair } from './sign.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';

const ZERO = '0'.repeat(64);
type Keys = ReturnType<typeof testKeyPair>;
let dir: string;
let path: string;
beforeEach(() => {
  dir = makeTmp('ledger');
  path = join(dir, 'ledger.jsonl');
});
afterEach(cleanTmp);

const sha = (n: number) => String(n).repeat(40).slice(0, 40);

/** The next valid landing line after `lines` (an install line when there are none). */
function next(lines: LedgerLine[], over: Partial<LedgerLine> = {}): LedgerLine {
  const seq = lines.length;
  const base: LedgerLine =
    seq === 0
      ? { seq, prev: ZERO, project: 'acme-shop', kind: 'install', old: '', new: sha(1), ids: [], time: 1000 }
      : { seq, prev: headOf(lines), project: 'acme-shop', kind: 'landing', old: sha(seq), new: sha(seq + 1), ids: [], time: 1000 + seq };
  return { ...base, ...over };
}

/** Appends n well-formed lines (an install, then landings) and returns them. */
function build(key: Keys, n: number): LedgerLine[] {
  const lines: LedgerLine[] = [];
  for (let i = 0; i < n; i++) {
    const l = next(lines);
    appendLine(path, key.privateKey, l);
    lines.push(l);
  }
  return lines;
}

/** Writes a signed line with no checks at all, to make files the guard itself would never write. */
function writeRaw(key: Keys, l: LedgerLine): void {
  appendFileSync(path, JSON.stringify({ line: lineFields(l), sig: signBytes(key.privateKey, lineFields(l)) }) + '\n');
}

const rewrite = (fn: (rows: { line: unknown[]; sig: string }[]) => void) => {
  const rows = readFileSync(path, 'utf8').trimEnd().split('\n').map((s) => JSON.parse(s));
  fn(rows);
  writeFileSync(path, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
};

/** Runs fn, which must throw, and checks the file is byte-for-byte as before. */
function refuses(fn: () => void, file = path, pattern?: RegExp) {
  const before = readFileSync(file);
  expect(fn).toThrow(pattern);
  expect(readFileSync(file).equals(before)).toBe(true);
}

test('the head of nothing is 64 zeros', () => {
  expect(headOf([])).toBe(ZERO);
});

test('three appended lines read back, each stored as {line, sig} on its own line', () => {
  const k = testKeyPair();
  const lines = build(k, 3);
  const text = readFileSync(path, 'utf8');
  expect(text.endsWith('\n')).toBe(true);
  expect(text.trimEnd().split('\n')).toHaveLength(3);
  expect(Object.keys(JSON.parse(text.split('\n')[0]!))).toEqual(['line', 'sig']);
  expect(JSON.parse(text.split('\n')[0]!).line).toEqual(['guard-ledger', 0, ZERO, 'acme-shop', 'install', '', sha(1), [], 1000]);
  expect(readChain(path, [k.publicKey])).toEqual({ ok: true, lines });
  expect(headOf(lines)).toMatch(/^[0-9a-f]{64}$/);
  expect(lines[1]!.prev).toBe(headOf(lines.slice(0, 1)));
});

test('a missing file is not a ledger, an empty one is an empty chain', () => {
  const k = testKeyPair();
  expect(readChain(path, [k.publicKey]).ok).toBe(false);
  writeFileSync(path, '');
  expect(readChain(path, [k.publicKey])).toEqual({ ok: true, lines: [] });
});

test('a changed field in line 1 gives signature', () => {
  const k = testKeyPair();
  build(k, 3);
  rewrite((rows) => { rows[1]!.line[6] = sha(9); });
  expect(readChain(path, [k.publicKey])).toEqual({ ok: false, why: 'signature' });
});

test('a wrong prev gives chain', () => {
  const k = testKeyPair();
  const lines = build(k, 2);
  writeRaw(k, next(lines, { prev: '1'.repeat(64) }));
  expect(readChain(path, [k.publicKey])).toEqual({ ok: false, why: 'chain' });
});

test('a seq gap gives seq', () => {
  const k = testKeyPair();
  const lines = build(k, 2);
  writeRaw(k, next(lines, { seq: 3 }));
  expect(readChain(path, [k.publicKey])).toEqual({ ok: false, why: 'seq' });
});

test('a torn last line gives torn, and appendLine refuses to extend it', () => {
  const k = testKeyPair();
  const lines = build(k, 2);
  writeFileSync(path, readFileSync(path, 'utf8').slice(0, -1));
  expect(readChain(path, [k.publicKey])).toEqual({ ok: false, why: 'torn' });
  refuses(() => appendLine(path, k.privateKey, next(lines)), path, /torn/);
});

test('an unknown kind gives kind', () => {
  const k = testKeyPair();
  const lines = build(k, 1);
  writeRaw(k, next(lines, { kind: 'mystery' as never }));
  expect(readChain(path, [k.publicKey])).toEqual({ ok: false, why: 'kind' });
});

test('a malformed line gives shape', () => {
  const k = testKeyPair();
  build(k, 1);
  writeFileSync(path, 'not json\n');
  expect(readChain(path, [k.publicKey])).toEqual({ ok: false, why: 'shape' });
  writeFileSync(path, '{"line":["guard-ledger",0],"sig":"x"}\n');
  expect(readChain(path, [k.publicKey])).toEqual({ ok: false, why: 'shape' });
});

test('a symlink, a folder or a FIFO is refused on read, and a FIFO does not hang it', () => {
  const k = testKeyPair();
  build(k, 1);
  const link = join(dir, 'link.jsonl');
  symlinkSync(path, link);
  expect(readChain(link, [k.publicKey])).toEqual({ ok: false, why: 'not a plain file' });
  const sub = join(dir, 'sub');
  mkdirSync(sub);
  expect(readChain(sub, [k.publicKey])).toEqual({ ok: false, why: 'not a plain file' });
  const fifo = join(dir, 'fifo');
  execFileSync('/usr/bin/mkfifo', [fifo]);
  expect(readChain(fifo, [k.publicKey])).toEqual({ ok: false, why: 'not a plain file' });
});

test('appendLine refuses a symlink, a folder and a FIFO, leaving the target as it was', () => {
  const k = testKeyPair();
  const lines = build(k, 1);
  const link = join(dir, 'link.jsonl');
  symlinkSync(path, link);
  refuses(() => appendLine(link, k.privateKey, next(lines)), path);
  const sub = join(dir, 'sub');
  mkdirSync(sub);
  expect(() => appendLine(sub, k.privateKey, next(lines))).toThrow();
  const fifo = join(dir, 'fifo');
  execFileSync('/usr/bin/mkfifo', [fifo]);
  expect(() => appendLine(fifo, k.privateKey, next(lines))).toThrow();
  const dangling = join(dir, 'dangling.jsonl');
  symlinkSync(join(dir, 'nowhere'), dangling);
  expect(() => appendLine(dangling, k.privateKey, next([]))).toThrow();
  expect(() => readFileSync(join(dir, 'nowhere'))).toThrow();
});

test('a line signed by another key gives signature', () => {
  const k = testKeyPair();
  build(k, 1);
  expect(readChain(path, [testKeyPair().publicKey])).toEqual({ ok: false, why: 'signature' });
});

test('a key line moves trust to the new key, which must be in pubs', () => {
  const oldK = testKeyPair();
  const newK = testKeyPair();
  const lines = build(oldK, 2);
  const keyLine = next(lines, { kind: 'key', old: fingerprint(oldK.publicKey), new: fingerprint(newK.publicKey) });
  appendLine(path, oldK.privateKey, keyLine);
  lines.push(keyLine);
  const after = next(lines);
  appendLine(path, newK.privateKey, after);
  lines.push(after);
  expect(readChain(path, [oldK.publicKey, newK.publicKey])).toEqual({ ok: true, lines });
  expect(readChain(path, [newK.publicKey, oldK.publicKey])).toEqual({ ok: false, why: 'signature' });
  expect(readChain(path, [oldK.publicKey])).toEqual({ ok: false, why: 'key' });
});

test('after a key line the old key no longer signs', () => {
  const oldK = testKeyPair();
  const newK = testKeyPair();
  const lines = build(oldK, 1);
  const keyLine = next(lines, { kind: 'key', old: fingerprint(oldK.publicKey), new: fingerprint(newK.publicKey) });
  appendLine(path, oldK.privateKey, keyLine);
  lines.push(keyLine);
  writeRaw(oldK, next(lines));
  expect(readChain(path, [oldK.publicKey, newK.publicKey])).toEqual({ ok: false, why: 'signature' });
});

// A key line may also be signed by the pinned key it names, so a lost key can be replaced.
test('a key line signed by the pinned key it names, not the old one, verifies (recovery)', () => {
  const oldK = testKeyPair();
  const newK = testKeyPair();
  const lines = build(oldK, 1);
  const keyLine = next(lines, { kind: 'key', old: fingerprint(oldK.publicKey), new: fingerprint(newK.publicKey) });
  writeRaw(newK, keyLine);
  lines.push(keyLine);
  expect(readChain(path, [oldK.publicKey, newK.publicKey])).toEqual({ ok: true, lines });
});

test('a key line signed by a third pinned key, neither in force nor named, gives signature', () => {
  const oldK = testKeyPair();
  const newK = testKeyPair();
  const third = testKeyPair();
  const lines = build(oldK, 1);
  writeRaw(third, next(lines, { kind: 'key', old: fingerprint(oldK.publicKey), new: fingerprint(newK.publicKey) }));
  expect(readChain(path, [oldK.publicKey, newK.publicKey, third.publicKey])).toEqual({ ok: false, why: 'signature' });
});

describe('recovery from a lost key', () => {
  /** install key k1, rotated to k2 by k1; k2 is lost, and k3 takes over with a line it signs itself. */
  function lostAndRecovered() {
    const k1 = testKeyPair();
    const k2 = testKeyPair();
    const k3 = testKeyPair();
    const lines = build(k1, 2);
    const rot = next(lines, { kind: 'key', old: fingerprint(k1.publicKey), new: fingerprint(k2.publicKey) });
    appendLine(path, k1.privateKey, rot);
    lines.push(rot);
    const land = next(lines, { old: sha(2), new: sha(3) });
    appendLine(path, k2.privateKey, land);
    lines.push(land);
    const rec = next(lines, { kind: 'key', old: fingerprint(k2.publicKey), new: fingerprint(k3.publicKey) });
    appendLine(path, k3.privateKey, rec, { inForce: fingerprint(k2.publicKey) });
    lines.push(rec);
    const after = next(lines, { old: sha(3), new: sha(4) });
    appendLine(path, k3.privateKey, after);
    lines.push(after);
    return { k1, k2, k3, lines };
  }

  test('a chain with an install key, a lost key and a recovered key verifies under the pinned set', () => {
    const { k1, k2, k3, lines } = lostAndRecovered();
    expect(readChain(path, [k1.publicKey, k2.publicKey, k3.publicKey])).toEqual({ ok: true, lines });
  });

  test('a key line naming a key that is not pinned gives key', () => {
    const { k1, k2 } = lostAndRecovered();
    expect(readChain(path, [k1.publicKey, k2.publicKey])).toEqual({ ok: false, why: 'key' });
  });

  test('a key line signed only by the key it names, when that key is not pinned, gives key', () => {
    const k1 = testKeyPair();
    const rogue = testKeyPair();
    const lines = build(k1, 1);
    writeRaw(rogue, next(lines, { kind: 'key', old: fingerprint(k1.publicKey), new: fingerprint(rogue.publicKey) }));
    expect(readChain(path, [k1.publicKey])).toEqual({ ok: false, why: 'key' });
  });

  test('a key line may not hand trust back to a key that was in force before', () => {
    const k1 = testKeyPair();
    const k2 = testKeyPair();
    const lines = build(k1, 1);
    const rot = next(lines, { kind: 'key', old: fingerprint(k1.publicKey), new: fingerprint(k2.publicKey) });
    appendLine(path, k1.privateKey, rot);
    lines.push(rot);
    writeRaw(k1, next(lines, { kind: 'key', old: fingerprint(k2.publicKey), new: fingerprint(k1.publicKey) }));
    expect(readChain(path, [k1.publicKey, k2.publicKey])).toEqual({ ok: false, why: 'key' });
  });

  test("appendLine checks a key line's old against the key in force it is given, not the signer", () => {
    const k1 = testKeyPair();
    const k2 = testKeyPair();
    const lines = build(k1, 1);
    const rec = next(lines, { kind: 'key', old: fingerprint(k1.publicKey), new: fingerprint(k2.publicKey) });
    refuses(() => appendLine(path, k2.privateKey, rec), path, /field/);
    appendLine(path, k2.privateKey, rec, { inForce: fingerprint(k1.publicKey) });
    lines.push(rec);
    expect(readChain(path, [k1.publicKey, k2.publicKey])).toEqual({ ok: true, lines });
  });
});

test("a key line's old must be the fingerprint of the key in force", () => {
  const oldK = testKeyPair();
  const newK = testKeyPair();
  const lines = build(oldK, 1);
  const bad = next(lines, { kind: 'key', old: sha(5).padEnd(64, '5'), new: fingerprint(newK.publicKey) });
  refuses(() => appendLine(path, oldK.privateKey, bad), path, /field/);
  writeRaw(oldK, bad);
  expect(readChain(path, [oldK.publicKey, newK.publicKey])).toEqual({ ok: false, why: 'field' });
});

test('lineFields is the ordered array', () => {
  const l = next([]);
  expect(lineFields(l)).toEqual(['guard-ledger', 0, ZERO, 'acme-shop', 'install', '', sha(1), [], 1000]);
});

test('line 0 must be an install, and an install only at line 0', () => {
  const k = testKeyPair();
  expect(() => appendLine(path, k.privateKey, next([], { kind: 'landing', old: sha(1) }))).toThrow(/field/);
  expect(() => readFileSync(path)).toThrow();
  const lines = build(k, 2);
  refuses(() => appendLine(path, k.privateKey, next(lines, { kind: 'install', old: '' })), path, /field/);
  writeRaw(k, next(lines, { kind: 'install', old: '' }));
  expect(readChain(path, [k.publicKey])).toEqual({ ok: false, why: 'field' });
  const other = join(dir, 'other.jsonl');
  writeFileSync(other, JSON.stringify({ line: lineFields(next([], { kind: 'landing', old: sha(1) })), sig: signBytes(k.privateKey, lineFields(next([], { kind: 'landing', old: sha(1) }))) }) + '\n');
  expect(readChain(other, [k.publicKey])).toEqual({ ok: false, why: 'field' });
});

test('time never goes backwards', () => {
  const k = testKeyPair();
  const lines = build(k, 3);
  refuses(() => appendLine(path, k.privateKey, next(lines, { time: 1001 })), path, /field/);
  appendLine(path, k.privateKey, next(lines, { time: 1002 }));
  writeRaw(k, next([...lines, next(lines, { time: 1002 })], { time: 5 }));
  expect(readChain(path, [k.publicKey])).toEqual({ ok: false, why: 'field' });
});

test('appendLine refuses a wrong seq, a wrong prev and field breaches, leaving the file as it was', () => {
  const k = testKeyPair();
  const lines = build(k, 2);
  refuses(() => appendLine(path, k.privateKey, next(lines, { seq: 3 })), path, /seq/);
  refuses(() => appendLine(path, k.privateKey, next(lines, { seq: 1 })), path, /seq/);
  refuses(() => appendLine(path, k.privateKey, next(lines, { prev: ZERO })), path, /chain/);
  refuses(() => appendLine(path, k.privateKey, next(lines, { project: 'Acme Shop' })), path, /field/);
  refuses(() => appendLine(path, k.privateKey, next(lines, { project: '-acme' })), path, /field/);
  refuses(() => appendLine(path, k.privateKey, next(lines, { old: sha(2).toUpperCase().replace(/[0-9]/g, 'A') })), path, /field/);
  refuses(() => appendLine(path, k.privateKey, next(lines, { new: 'abc' })), path, /field/);
  refuses(() => appendLine(path, k.privateKey, next(lines, { ids: ['x'] })), path, /field/);
  refuses(() => appendLine(path, k.privateKey, next(lines, { time: -1 })), path, /field/);
  refuses(() => appendLine(path, k.privateKey, next(lines, { time: 1.5 })), path, /shape/);
  refuses(() => appendLine(path, k.privateKey, next(lines, { kind: 'mystery' as never })), path, /kind/);
  refuses(() => appendLine(path, k.privateKey, next(lines, { old: '' })), path, /field/);
  expect(readChain(path, [k.publicKey])).toEqual({ ok: true, lines });
});

test('the file is created only for seq 0, and seq 0 never touches an existing file', () => {
  const k = testKeyPair();
  const lines = [next([])];
  expect(() => appendLine(path, k.privateKey, next(lines))).toThrow();
  expect(() => readFileSync(path)).toThrow();
  appendLine(path, k.privateKey, lines[0]!);
  refuses(() => appendLine(path, k.privateKey, lines[0]!), path);
});

test('a refused first line leaves no file behind', () => {
  const k = testKeyPair();
  expect(() => appendLine(path, k.privateKey, next([], { project: 'No Good' }))).toThrow();
  expect(() => readFileSync(path)).toThrow();
});

test('appendLine refuses an unreadable existing file', () => {
  const k = testKeyPair();
  const lines = build(k, 1);
  appendFileSync(path, 'junk\n');
  refuses(() => appendLine(path, k.privateKey, next(lines)), path, /unreadable/);
});

test('stored text must be canonical: whitespace, CR, key order and duplicate keys are refused', () => {
  const k = testKeyPair();
  build(k, 1);
  const raw = readFileSync(path, 'utf8').trimEnd();
  const o = JSON.parse(raw);
  const bad = [
    JSON.stringify(o, null, 1).replace(/\n/g, ' '),
    raw + '\r',
    JSON.stringify({ sig: o.sig, line: o.line }),
    raw.replace('{"line"', '{"line":0,"line"'),
    ' ' + raw,
  ];
  for (const b of bad) {
    writeFileSync(path, b + '\n');
    const r = readChain(path, [k.publicKey]);
    expect(r.ok).toBe(false);
  }
  writeFileSync(path, raw + '\n');
  expect(readChain(path, [k.publicKey]).ok).toBe(true);
});

test('ids must be empty in 1a', () => {
  const k = testKeyPair();
  const lines = build(k, 1);
  writeRaw(k, next(lines, { ids: ['a'] }));
  expect(readChain(path, [k.publicKey])).toEqual({ ok: false, why: 'field' });
});
