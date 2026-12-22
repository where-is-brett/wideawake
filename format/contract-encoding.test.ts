import { createHash } from 'node:crypto';
import {
  base32,
  base64urlDecode,
  base64urlEncode,
  CERT_TIME_RE,
  fingerprint,
  FINGERPRINT_RE,
  PUBLIC_KEY_RE,
  RAW_SIGNATURE_RE,
} from './contract.js';

const webSha = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));
const nodeSha = async (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());

const utf8 = (s: string) => new TextEncoder().encode(s);
const hex = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));

test("base32, RFC 4648's vectors, lowercase", () => {
  const cases: [string, string][] = [
    ['', ''],
    ['f', 'my'],
    ['fo', 'mzxq'],
    ['foo', 'mzxw6'],
    ['foob', 'mzxw6yq'],
    ['fooba', 'mzxw6ytb'],
    ['foobar', 'mzxw6ytboi'],
  ];
  for (const [text, want] of cases) expect(base32(utf8(text))).toBe(want);
});

test('base64url round trip', () => {
  for (let n = 0; n <= 70; n++) {
    const b = new Uint8Array(n).map((_, i) => (i * 37 + n * 11 + 5) & 0xff);
    const s = base64urlEncode(b);
    expect(s).not.toMatch(/[=+/]/);
    expect(base64urlDecode(s)).toEqual(b);
  }
});

test("base64url, RFC 4648's known answers", () => {
  const cases: [string, string][] = [
    ['', ''],
    ['f', 'Zg'],
    ['fo', 'Zm8'],
    ['foo', 'Zm9v'],
    ['foob', 'Zm9vYg'],
    ['fooba', 'Zm9vYmE'],
    ['foobar', 'Zm9vYmFy'],
  ];
  for (const [text, want] of cases) {
    expect(base64urlEncode(utf8(text))).toBe(want);
    expect(base64urlDecode(want)).toEqual(utf8(text));
  }
  expect(base64urlEncode(hex('fbff'))).toBe('-_8');
  expect(base64urlDecode('-_8')).toEqual(hex('fbff'));
});

test('base64url, the one canonical form', () => {
  for (const bad of ['AA==', 'A+B/', 'A', 'AB', 'AAB', ' AA', 'AA\n', 'AAAAA', 'AA ', 'A\u0000A', 'A\u00C0', 'AAA=']) {
    expect(base64urlDecode(bad)).toBeNull();
  }
  expect(base64urlDecode('AA')).toEqual(new Uint8Array([0]));
  expect(base64urlDecode('AAA')).toEqual(new Uint8Array([0, 0]));
});

test("the fingerprint's vectors", async () => {
  const HEADER = hex('3059301306072a8648ce3d020106082a8648ce3d030107034200');
  const seq = new Uint8Array(64).map((_, i) => i + 1);
  const cases: [Uint8Array, string][] = [
    [seq, 'cvmlefwxx7jt253vyrk5'],
    [new Uint8Array(64), 'cyj643p4n3uyufhmqg2b'],
  ];
  for (const [point, want] of cases) {
    const spki = new Uint8Array([...HEADER, 0x04, ...point]);
    for (const sha of [webSha, nodeSha]) {
      const f = await fingerprint(spki, sha);
      expect(f).toBe(want);
      expect(f).toMatch(FINGERPRINT_RE);
    }
  }
});

test('the shapes', () => {
  const a = (n: number) => 'A'.repeat(n);
  expect(PUBLIC_KEY_RE.test('B' + a(86))).toBe(true);
  expect(PUBLIC_KEY_RE.test('BA-_09azAZ' + a(77))).toBe(true);
  for (const n of [85, 87]) expect(PUBLIC_KEY_RE.test('B' + a(n))).toBe(false);
  expect(PUBLIC_KEY_RE.test('B' + a(85) + '=')).toBe(false);
  expect(RAW_SIGNATURE_RE.test(a(86))).toBe(true);
  for (const n of [85, 87]) expect(RAW_SIGNATURE_RE.test(a(n))).toBe(false);
  expect(CERT_TIME_RE.test('2026-12-03T10:00:00Z')).toBe(true);
  for (const bad of ['2026-12-03T10:00:00.000Z', '2026-12-03T10:00:00+05:30', '2026-12-03 10:00:00Z', '2026-12-03T10:00:00Z\n'])
    expect(CERT_TIME_RE.test(bad)).toBe(false);
  for (const c of ['=', '+', '/', '.', ' ']) expect(RAW_SIGNATURE_RE.test(a(85) + c)).toBe(false);
  for (const c of ['+', '/', '\\', '^', '`', '[', ']']) expect(PUBLIC_KEY_RE.test('B' + a(85) + c)).toBe(false);
  for (const bad of ['x2026-12-03T10:00:00Z', ' 2026-12-03T10:00:00Z', 'abcd-ef-ghTij:kl:mnZ', '2026-12-03T10:00:00Zx'])
    expect(CERT_TIME_RE.test(bad)).toBe(false);
  expect(FINGERPRINT_RE.test('a'.repeat(20))).toBe(true);
  for (const bad of ['a'.repeat(19), 'a'.repeat(21), '1' + 'a'.repeat(19), 'A' + 'a'.repeat(19)]) expect(FINGERPRINT_RE.test(bad)).toBe(false);
});

test('base64url, every string of length 2 and 3 is accepted only in its canonical form', () => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const seen = new Map<string, string>();
  let accepted2 = 0;
  let accepted3 = 0;
  const visit = (s: string) => {
    const b = base64urlDecode(s);
    if (b === null) return;
    expect(base64urlEncode(b)).toBe(s);
    const key = Array.from(b).join(',');
    expect(seen.has(key)).toBe(false);
    seen.set(key, s);
    if (s.length === 2) accepted2++;
    else accepted3++;
  };
  for (const a of alphabet)
    for (const b of alphabet) {
      visit(a + b);
      for (const c of alphabet) visit(a + b + c);
    }
  expect(accepted2).toBe(4 * 64);
  expect(accepted3).toBe(16 * 4096);
});
