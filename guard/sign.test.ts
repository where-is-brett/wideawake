import { generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { fingerprint, signBytes, testKeyPair, verifyBytes } from './sign.ts';

const fields = ['guard-signed', 'acme-shop', 3, 'a'.repeat(40), 'b'.repeat(40)];

test('a signature round trips and is 64 raw bytes in base64url', () => {
  const { privateKey, publicKey } = testKeyPair();
  const sig = signBytes(privateKey, fields);
  expect(sig).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(Buffer.from(sig, 'base64url').length).toBe(64);
  expect(verifyBytes(publicKey, fields, sig)).toBe(true);
});

test('one changed field fails', () => {
  const { privateKey, publicKey } = testKeyPair();
  const sig = signBytes(privateKey, fields);
  expect(verifyBytes(publicKey, [...fields.slice(0, 2), 4, ...fields.slice(3)], sig)).toBe(false);
  expect(verifyBytes(publicKey, [...fields, 'extra'], sig)).toBe(false);
});

test('another key fails', () => {
  const a = testKeyPair();
  const b = testKeyPair();
  expect(verifyBytes(b.publicKey, fields, signBytes(a.privateKey, fields))).toBe(false);
});

test('a DER-encoded signature is refused', () => {
  const { privateKey, publicKey } = testKeyPair();
  const bytes = Buffer.from(JSON.stringify(fields), 'utf8');
  const der = nodeSign('sha256', bytes, privateKey).toString('base64url');
  expect(verifyBytes(publicKey, fields, der)).toBe(false);
});

test('short, long, empty and malformed signatures are refused without throwing', () => {
  const { privateKey, publicKey } = testKeyPair();
  const raw = Buffer.from(signBytes(privateKey, fields), 'base64url');
  expect(verifyBytes(publicKey, fields, raw.subarray(0, 63).toString('base64url'))).toBe(false);
  expect(verifyBytes(publicKey, fields, Buffer.concat([raw, Buffer.from([0])]).toString('base64url'))).toBe(false);
  expect(verifyBytes(publicKey, fields, '')).toBe(false);
  expect(verifyBytes(publicKey, fields, '!!!')).toBe(false);
});

test('a key that is not P-256 is refused', () => {
  const other = generateKeyPairSync('ec', { namedCurve: 'P-384' });
  expect(() => signBytes(other.privateKey, fields)).toThrow();
  const { privateKey } = testKeyPair();
  expect(verifyBytes(other.publicKey, fields, signBytes(privateKey, fields))).toBe(false);
});

test('the fingerprint is the lowercase hex SHA-256 of the SPKI DER', () => {
  const { publicKey } = testKeyPair();
  const fp = fingerprint(publicKey);
  expect(fp).toMatch(/^[0-9a-f]{64}$/);
  expect(fp).toBe(fingerprint(publicKey));
  expect(fp).not.toBe(fingerprint(testKeyPair().publicKey));
});

const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const big = (b: Buffer) => BigInt('0x' + b.toString('hex'));

test('signBytes always gives the low-S form, and verifyBytes refuses the high-S twin', () => {
  const { privateKey, publicKey } = testKeyPair();
  for (let i = 0; i < 40; i++) {
    const f = [...fields, i];
    const raw = Buffer.from(signBytes(privateKey, f), 'base64url');
    const s = big(raw.subarray(32));
    expect(s <= N >> 1n).toBe(true);
    const high = Buffer.concat([raw.subarray(0, 32), Buffer.from((N - s).toString(16).padStart(64, '0'), 'hex')]);
    expect(verifyBytes(publicKey, f, raw.toString('base64url'))).toBe(true);
    expect(verifyBytes(publicKey, f, high.toString('base64url'))).toBe(false);
  }
});

test('a raw high-S signature from the platform signer is refused', () => {
  const { privateKey, publicKey } = testKeyPair();
  const bytes = Buffer.from(JSON.stringify(fields), 'utf8');
  let seenHigh = false;
  for (let i = 0; i < 60 && !seenHigh; i++) {
    const raw = nodeSign('sha256', bytes, { key: privateKey, dsaEncoding: 'ieee-p1363' });
    if (big(raw.subarray(32)) > N >> 1n) {
      seenHigh = true;
      expect(verifyBytes(publicKey, fields, raw.toString('base64url'))).toBe(false);
    }
  }
  expect(seenHigh).toBe(true);
});

test('only strings, safe integers and arrays of these can be signed', () => {
  const { privateKey, publicKey } = testKeyPair();
  const good = signBytes(privateKey, ['x']);
  for (const bad of [1.5, null, undefined, true, {}, NaN, 2 ** 60, [1, [null]], [{ a: 1 }]]) {
    expect(() => signBytes(privateKey, ['x', bad])).toThrow();
    expect(verifyBytes(publicKey, ['x', bad], good)).toBe(false);
  }
  expect(() => signBytes(privateKey, ['x', 1, ['y', [2]], []])).not.toThrow();
});
