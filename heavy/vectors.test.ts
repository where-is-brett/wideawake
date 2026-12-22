import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { nodeVerifyDerForTest } from '../format/test-p256.ts';
import { OK_VECTORS, VECTOR_CASES, nodeSha256 } from './test-assertion.ts';
import * as fromJs from './proof.js';
import type { Pins } from './proof.js';

type Want = { ok: true } | { ok: false; check: string };
type Vector = {
  name: string;
  pins: Pins;
  now: number;
  used: [string, string][];
  expectedText: string[] | null | 'throw';
  own: boolean;
  approval: unknown;
  want: Want;
};

const file = resolve(import.meta.dirname, 'vectors.json');
const vectors = JSON.parse(readFileSync(file, 'utf8')) as Vector[];
const fromMjs = (await import('./proof.mjs')) as unknown as typeof fromJs;

/** Every key of every object in the value, however deep. */
function fieldNames(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) for (const x of v) fieldNames(x, out);
  else if (typeof v === 'object' && v !== null) {
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      fieldNames(x, out);
    }
  }
  return out;
}

describe('the fixed vectors', () => {
  test('there is one vector for each failing case, named after it, and the three that want ok, and no others', () => {
    expect([...vectors.map((v) => v.name)].sort()).toEqual([...OK_VECTORS, ...VECTOR_CASES].sort());
    expect(new Set(vectors.map((v) => v.name)).size).toBe(vectors.length);
  });

  test('no vector is named for the getter case, which cannot be written as JSON', () => {
    expect(vectors.map((v) => v.name)).not.toContain('a getter among the ten keys');
  });

  test('exactly good, the skew edge and the lifetime edge want ok', () => {
    expect(vectors.filter((v) => v.want.ok).map((v) => v.name).sort()).toEqual([...OK_VECTORS].sort());
    for (const name of VECTOR_CASES) expect(vectors.find((v) => v.name === name)?.want.ok).toBe(false);
  });

  test('the edge vectors sit exactly on the edge', () => {
    const skew = vectors.find((v) => v.name === 'good at the skew edge');
    const life = vectors.find((v) => v.name === 'good at the lifetime edge');
    const from = (v: Vector | undefined) => Date.parse((v?.approval as { from: string }).from);
    expect(from(skew)).toBe((skew as Vector).now + fromJs.SKEW_MS);
    expect((life as Vector).now).toBe(from(life) + (life as Vector).pins.actions[0].lifetimeMs);
  });

  test('every check of PROOF_CHECKS is the want of at least one vector', () => {
    const wanted = new Set(vectors.flatMap((v) => (v.want.ok ? [] : [v.want.check])));
    expect(wanted).toEqual(new Set(fromJs.PROOF_CHECKS));
  });

  test('the file holds no field named key, private or d', () => {
    const names = fieldNames(vectors);
    for (const bad of ['key', 'private', 'd']) expect(names.has(bad)).toBe(false);
  });

  for (const [label, mod] of [
    ['heavy/proof.js', fromJs],
    ['heavy/proof.mjs', fromMjs],
  ] as const) {
    describe(label, () => {
      for (const v of vectors) {
        test(`${v.name} gives its want`, async () => {
          const result = await mod.proveApproval(v.approval, v.pins, {
            sha256: nodeSha256,
            verifyDer: nodeVerifyDerForTest,
            now: v.now,
            used: (a) => v.used.some(([project, id]) => project === a.project && id === a.id),
            expectedText: async () => {
              if (v.expectedText === 'throw') throw new Error('made-up failure');
              return v.expectedText;
            },
            own: () => v.own,
          });
          expect(result.ok ? { ok: true } : { ok: false, check: result.check }).toEqual(v.want);
        });
      }
    });
  }
});
