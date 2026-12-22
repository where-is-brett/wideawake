import { hasKeyMaterial } from '../src/key-material.ts';

test('finds each named key at any depth', () => {
  expect(hasKeyMaterial({ d: 'x' })).toBe(true);
  expect(hasKeyMaterial({ a: { privateKey: 1 } })).toBe(true);
  expect(hasKeyMaterial({ a: [{ b: [{ pkcs8: null }] }] })).toBe(true);
  expect(hasKeyMaterial({ jwk: {} })).toBe(true);
  expect(hasKeyMaterial({ a: { privateKey: 1 }, b: 2 })).toBe(true);
  expect(hasKeyMaterial({ a: 1, b: [3, { pkcs8: 1 }], c: 'x' })).toBe(true);
  expect(
    hasKeyMaterial(JSON.parse('{"x":{"kty":"EC","crv":"P-256","x":"a","y":"b","d":"c"}}')),
  ).toBe(true);
});

test('finds a key under an own __proto__', () => {
  expect(hasKeyMaterial(JSON.parse('{"__proto__":{"d":1}}'))).toBe(true);
});

test('ignores everything else', () => {
  const inherited = Object.create({ d: 1 });
  const values: unknown[] = [
    {},
    [],
    null,
    'd',
    5,
    { D: 1 },
    { dd: 1 },
    { x: 'd' },
    { publicKey: 'B…' },
    inherited,
  ];
  for (const v of values) expect(hasKeyMaterial(v)).toBe(false);
});

test('never throws, at any depth', () => {
  const build = (leaf: unknown): unknown => {
    let v: unknown = leaf;
    for (let i = 0; i < 100_000; i++) v = [v];
    return v;
  };
  expect(hasKeyMaterial(build({ d: 1 }))).toBe(true);
  expect(hasKeyMaterial(build({ e: 1 }))).toBe(false);
});

test('ends on a cyclic object', () => {
  let reads = 0;
  const a: Record<string, unknown> = {};
  Object.defineProperty(a, 'self', {
    enumerable: true,
    get: () => {
      if (++reads > 3) throw new Error('walk revisited a cyclic object');
      return a;
    },
  });
  expect(hasKeyMaterial(a)).toBe(false);
});

test('ends on a shared object', () => {
  let sharedReads = 0;
  const a2: Record<string, unknown> = {};
  Object.defineProperty(a2, 'v', {
    enumerable: true,
    get: () => {
      if (++sharedReads > 1) throw new Error('walk revisited a shared object');
      return 1;
    },
  });
  expect(hasKeyMaterial({ z: { jwk: 1 }, x: a2, y: a2 })).toBe(true);
});
