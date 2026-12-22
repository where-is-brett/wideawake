import { createHash } from 'node:crypto';
import { base64urlDecode, base64urlEncode } from '../format/contract.js';
import { ID_RE } from '../format/display.ts';
import { madeUpKey, nodeVerifyDerForTest } from '../format/test-p256.ts';
import type { MadeUpKey } from '../format/test-p256.ts';
import { PROOF_CASES, madeUpAssertion, nodeSha256 } from './test-assertion.ts';
import type { ProofCase } from './test-assertion.ts';
import {
  MAX_LIFETIME_MS,
  PROOF_CHECKS,
  PROJECT_ID_RE,
  PROOF_FORMAT,
  SKEW_MS,
  approvalText,
  canonical,
  checkHeavyEntry,
  checkLines,
  heavyKey,
  parseApproval,
  proveApproval,
  resumeText,
  textHash,
} from './proof.js';
import type { Pins } from './proof.js';

const HOST = 'dash.example.test';
const PROJECT = 'example';
const ACTION = 'pick-option';
const ID = '0123456789ABCDEFGHJKMNPQRS';
const FROM = '2026-12-09T10:00:00.000Z';
const NOW = Date.parse(FROM) + 30_000;
const PARAMS = { item: 'B1', slot: 'T3', option: '2', rev: 'a1b2c3' };
const TEXT = ['Which way should the page go?', 'Chosen: the second one'];
const utf8 = (s: string) => new TextEncoder().encode(s);
const hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

let key: MadeUpKey;
beforeAll(async () => {
  key = await madeUpKey();
});

describe('canonical', () => {
  test('sorts object keys and leaves no spaces', () => {
    expect(canonical({ b: '1', a: ['x'] })).toBe('{"a":["x"],"b":"1"}');
  });
  test('sorts by code unit', () => {
    expect(canonical({ b: 'x', B: 'y', a: 'z' })).toBe('{"B":"y","a":"z","b":"x"}');
  });
  test('throws TypeError on a number, null, true and undefined', () => {
    for (const v of [1, null, true, undefined]) expect(() => canonical(v)).toThrow(TypeError);
  });
  test('throws on a number inside an array or object', () => {
    expect(() => canonical([1])).toThrow(TypeError);
    expect(() => canonical({ a: null })).toThrow(TypeError);
  });
});

describe('the texts that are signed', () => {
  test('approvalText is exactly this', () => {
    expect(approvalText('A'.repeat(26), 'p', 'pick-option', 'f'.repeat(64), FROM)).toBe(
      `["approve","AAAAAAAAAAAAAAAAAAAAAAAAAA","p","pick-option","${'f'.repeat(64)}","2026-12-09T10:00:00.000Z"]`,
    );
  });
  test('resumeText of the same id differs in its first element', () => {
    const a = JSON.parse(approvalText(ID, PROJECT, ACTION, 'f'.repeat(64), FROM)) as string[];
    const r = JSON.parse(resumeText(ID, PROJECT, FROM)) as string[];
    expect(a[0]).toBe('approve');
    expect(r[0]).toBe('resume');
    expect(r).toEqual(['resume', ID, PROJECT, FROM]);
  });
  test('heavyKey is the SHA-256 of the canonical list over project, action and params', async () => {
    const k = await heavyKey(PROJECT, ACTION, PARAMS, nodeSha256);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(k).toBe(hex(canonical(['heavy', PROJECT, ACTION, PARAMS])));
  });
  test('textHash also covers the lines, and a changed line changes it', async () => {
    const h = await textHash(PROJECT, ACTION, PARAMS, TEXT, nodeSha256);
    expect(h).toBe(hex(canonical(['heavy', PROJECT, ACTION, PARAMS, TEXT])));
    expect(await textHash(PROJECT, ACTION, PARAMS, [TEXT[0], 'Chosen: the third one'], nodeSha256)).not.toBe(h);
  });
  test('the format number and the check order are pinned', () => {
    expect(PROOF_FORMAT).toBe(1);
    expect(SKEW_MS).toBe(300_000);
    expect(MAX_LIFETIME_MS).toBe(86_400_000);
    expect([...PROOF_CHECKS]).toEqual(['shape', 'signature', 'project', 'action', 'text', 'time', 'used', 'own']);
  });
});

describe('checkLines', () => {
  test('a good list gives null', () => {
    expect(checkLines(TEXT)).toBeNull();
  });
  test('lines: not an array, empty, over 40, an empty line, a non-string', () => {
    expect(checkLines('x')).toBe('lines');
    expect(checkLines([])).toBe('lines');
    expect(checkLines(Array.from({ length: 41 }, () => 'a'))).toBe('lines');
    expect(checkLines([''])).toBe('lines');
    expect(checkLines([1])).toBe('lines');
  });
  test('40 lines pass', () => {
    expect(checkLines(Array.from({ length: 40 }, () => 'a'))).toBeNull();
  });
  test('line-length: 8001 characters', () => {
    expect(checkLines(['a'.repeat(8000)])).toBeNull();
    expect(checkLines(['a'.repeat(8001)])).toBe('line-length');
  });
  test('text-size: over 16 384 bytes together', () => {
    expect(checkLines(['a'.repeat(6000), 'a'.repeat(6000), 'a'.repeat(6000)])).toBe('text-size');
  });
  test('text-size counts UTF-8 bytes, not characters', () => {
    expect(checkLines(['é'.repeat(5000), 'é'.repeat(5000), 'é'.repeat(5000)])).toBe('text-size');
  });
  test('barred: a line break inside a line', () => {
    expect(checkLines(['one\ntwo'])).toBe('barred');
  });
});

describe('checkHeavyEntry', () => {
  const good = () => ({ key: 'a'.repeat(64), project: PROJECT, action: ACTION, group: 'item-1', params: { ...PARAMS }, title: 'Decision', text: [...TEXT] });
  test('a good entry gives null', () => {
    expect(checkHeavyEntry(good())).toBeNull();
  });
  const bad: [string, (e: Record<string, unknown>) => unknown][] = [
    ['keys', (e) => ({ ...e, extra: 'x' })],
    ['key', (e) => ({ ...e, key: 'A'.repeat(64) })],
    ['project', (e) => ({ ...e, project: 'Has Space' })],
    ['action', (e) => ({ ...e, action: 'X' })],
    ['group', (e) => ({ ...e, group: '' })],
    ['params', (e) => ({ ...e, params: { item: 1 } })],
    ['title', (e) => ({ ...e, title: 42 })],
    ['lines', (e) => ({ ...e, text: [] })],
    ['line-length', (e) => ({ ...e, text: ['a'.repeat(8001)] })],
    ['text-size', (e) => ({ ...e, text: ['a'.repeat(6000), 'a'.repeat(6000), 'a'.repeat(6000)] })],
    ['barred', (e) => ({ ...e, text: ['one\ntwo'] })],
  ];
  for (const [reason, change] of bad) {
    test(`${reason}`, () => {
      expect(checkHeavyEntry(change(good()))).toBe(reason);
    });
  }
  test('params: none, nine, a bad key and a bad value are all refused', () => {
    expect(checkHeavyEntry({ ...good(), params: {} })).toBe('params');
    const nine = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`p${i}`, 'v']));
    expect(checkHeavyEntry({ ...good(), params: nine })).toBe('params');
    expect(checkHeavyEntry({ ...good(), params: { Item: 'x' } })).toBe('params');
    expect(checkHeavyEntry({ ...good(), params: { item: 'has space' } })).toBe('params');
  });
  test('a non-object gives keys, and it never throws', () => {
    for (const v of [null, 1, 'x', [], undefined]) expect(checkHeavyEntry(v)).toBe('keys');
  });
});

describe('parseApproval', () => {
  test('gives null for what is not an object, and never throws', () => {
    for (const v of [null, undefined, 1, 'x', []]) expect(parseApproval(v)).toBeNull();
    const trap = {};
    Object.defineProperty(trap, 'id', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    expect(parseApproval(trap)).toBeNull();
  });
});

type Fields = { id: string; project: string; action: string; params: Record<string, unknown>; text: unknown[]; from: string };

/** An approval signed over the real challenge: the SHA-256 of the UTF-8 bytes of the text. Each option changes one thing. */
async function approvalOf(over: Partial<Fields> = {}, opts: { hash?: string; tag?: 'approve' | 'resume'; flags?: number } = {}): Promise<Record<string, unknown>> {
  const f: Fields = { id: ID, project: PROJECT, action: ACTION, params: PARAMS, text: TEXT, from: FROM, ...over };
  const hash = opts.hash ?? (await textHash(f.project, f.action, f.params as Record<string, string>, f.text as string[], nodeSha256));
  const signed = opts.tag === 'resume' ? resumeText(f.id, f.project, f.from) : approvalText(f.id, f.project, f.action, hash, f.from);
  const assertion = await madeUpAssertion(await nodeSha256(utf8(signed)), HOST, key, opts.flags);
  return { ...f, textHash: hash, ...assertion };
}

const pinsOf = (over: Partial<Pins> = {}, actionOver: Partial<Pins['actions'][number]> = {}): Pins => ({
  hostname: HOST,
  spki: base64urlEncode(key.spki),
  project: PROJECT,
  actions: [{ id: ACTION, kind: 'decision', params: ['item', 'slot', 'option', 'rev'], lifetimeMs: MAX_LIFETIME_MS, ...actionOver }],
  only: null,
  ...over,
});

type Scenario = { approval: Record<string, unknown>; pins: Pins; now: number; used: boolean; expected: string[] | null | 'throw'; own: boolean };
const baseline = async (): Promise<Scenario> => ({ approval: await approvalOf(), pins: pinsOf(), now: NOW, used: false, expected: TEXT, own: true });

async function run(s: Scenario) {
  const seen: unknown[] = [];
  const result = await proveApproval(s.approval, s.pins, {
    sha256: nodeSha256,
    verifyDer: nodeVerifyDerForTest,
    now: s.now,
    used: (a) => {
      seen.push(a);
      return s.used;
    },
    expectedText: async (a) => {
      seen.push(a);
      if (s.expected === 'throw') throw new Error('boom');
      return s.expected;
    },
    own: (a) => {
      seen.push(a);
      return s.own;
    },
  });
  return { result, seen };
}

const flipByte = (signature: unknown): string => {
  const bytes = base64urlDecode(signature as string) as Uint8Array;
  bytes[bytes.length - 1] ^= 1;
  return base64urlEncode(bytes);
};

/** Each case changes one thing from the good approval. Listed in the order of PROOF_CASES. */
const CASES: Record<ProofCase, { check: (typeof PROOF_CHECKS)[number]; make: () => Promise<Scenario> }> = {
  'an extra key': { check: 'shape', make: async () => ({ ...(await baseline()), approval: { ...(await approvalOf()), extra: 'x' } }) },
  'a number in params': { check: 'shape', make: async () => ({ ...(await baseline()), approval: await approvalOf({ params: { x: 1 } }, { hash: 'a'.repeat(64) }) }) },
  'a number in text': { check: 'shape', make: async () => ({ ...(await baseline()), approval: await approvalOf({ text: [1] }, { hash: 'a'.repeat(64) }) }) },
  'a flipped signature byte': {
    check: 'signature',
    make: async () => {
      const a = await approvalOf();
      return { ...(await baseline()), approval: { ...a, signature: flipByte(a.signature) } };
    },
  },
  'the wrong hostname in pins': { check: 'signature', make: async () => ({ ...(await baseline()), pins: pinsOf({ hostname: 'other.example.test' }) }) },
  'a resume signature': { check: 'signature', make: async () => ({ ...(await baseline()), approval: await approvalOf({}, { tag: 'resume' }) }) },
  'another project': { check: 'project', make: async () => ({ ...(await baseline()), approval: await approvalOf({ project: 'other' }) }) },
  'an undeclared action': { check: 'action', make: async () => ({ ...(await baseline()), approval: await approvalOf({ action: 'pick-other' }) }) },
  'only set to another action': { check: 'action', make: async () => ({ ...(await baseline()), pins: pinsOf({ only: 'pick-other' }) }) },
  'a missing param': {
    check: 'action',
    make: async () => ({ ...(await baseline()), approval: await approvalOf({ params: { item: 'B1', slot: 'T3', option: '2' } }) }),
  },
  'an extra param': { check: 'action', make: async () => ({ ...(await baseline()), approval: await approvalOf({ params: { ...PARAMS, extra: 'x' } }) }) },
  'expectedText gives other lines': { check: 'text', make: async () => ({ ...(await baseline()), expected: ['Some other line'] }) },
  'expectedText gives null': { check: 'text', make: async () => ({ ...(await baseline()), expected: null }) },
  'a textHash not matching the text': { check: 'text', make: async () => ({ ...(await baseline()), approval: await approvalOf({}, { hash: 'a'.repeat(64) }) }) },
  'expectedText throws': { check: 'text', make: async () => ({ ...(await baseline()), expected: 'throw' }) },
  'a from beyond the skew': {
    check: 'time',
    make: async () => ({ ...(await baseline()), approval: await approvalOf({ from: new Date(NOW + SKEW_MS + 1).toISOString() }) }),
  },
  'now past the lifetime': { check: 'time', make: async () => ({ ...(await baseline()), now: Date.parse(FROM) + MAX_LIFETIME_MS + 1 }) },
  'a lifetime over 24 hours': { check: 'time', make: async () => ({ ...(await baseline()), pins: pinsOf({}, { lifetimeMs: MAX_LIFETIME_MS + 1 }) }) },
  used: { check: 'used', make: async () => ({ ...(await baseline()), used: true }) },
  'own is false': { check: 'own', make: async () => ({ ...(await baseline()), own: false }) },
  'now past a shorter pinned lifetime': {
    check: 'time',
    make: async () => ({ ...(await baseline()), pins: pinsOf({}, { lifetimeMs: 3_600_000 }), now: Date.parse(FROM) + 3_600_001 }),
  },
  'a from without milliseconds': { check: 'shape', make: async () => ({ ...(await baseline()), approval: await approvalOf({ from: '2026-12-09T10:00:00Z' }) }) },
  'a from with a signed year': { check: 'shape', make: async () => ({ ...(await baseline()), approval: await approvalOf({ from: '+002026-12-09T10:00:00.000Z' }) }) },
  'an uppercase textHash': {
    check: 'shape',
    make: async () => ({ ...(await baseline()), approval: await approvalOf({}, { hash: (await textHash(PROJECT, ACTION, PARAMS, TEXT, nodeSha256)).toUpperCase() }) }),
  },
  'a bad id': { check: 'shape', make: async () => ({ ...(await baseline()), approval: await approvalOf({ id: 'A'.repeat(25) }) }) },
  'a padded base64url signature': {
    check: 'shape',
    make: async () => {
      const a = await approvalOf();
      return { ...(await baseline()), approval: { ...a, signature: `${a.signature as string}=` } };
    },
  },
  'user verification off': { check: 'signature', make: async () => ({ ...(await baseline()), approval: await approvalOf({}, { flags: 0x01 }) }) },
  'a getter among the ten keys': { check: 'shape', make: async () => ({ ...(await baseline()), approval: withGetter(await approvalOf(), 'id') }) },
};

/** The same ten keys, with one of them an accessor that gives the good value. */
function withGetter(a: Record<string, unknown>, name: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(a)) {
    if (k === name) Object.defineProperty(out, k, { enumerable: true, configurable: true, get: () => v });
    else out[k] = v;
  }
  return out;
}

describe('proveApproval', () => {
  test('the cases are exactly the shared list, in its order', () => {
    expect(Object.keys(CASES)).toEqual([...PROOF_CASES]);
  });

  test('the good approval gives ok', async () => {
    const { result } = await run(await baseline());
    expect(result.ok).toBe(true);
  });

  test('a good approval at exactly now + skew and exactly from + lifetime still passes', async () => {
    const edge = { ...(await baseline()), approval: await approvalOf({ from: new Date(NOW + SKEW_MS).toISOString() }) };
    expect((await run(edge)).result.ok).toBe(true);
    const late = { ...(await baseline()), now: Date.parse(FROM) + MAX_LIFETIME_MS };
    expect((await run(late)).result.ok).toBe(true);
  });

  for (const name of PROOF_CASES) {
    test(`fails alone, with its check: ${name}`, async () => {
      const { check, make } = CASES[name];
      const { result } = await run(await make());
      expect(result).toEqual({ ok: false, check });
    });
  }

  test('every check of PROOF_CHECKS is the answer of at least one case', () => {
    expect(new Set(Object.values(CASES).map((c) => c.check))).toEqual(new Set(PROOF_CHECKS));
  });

  test('a callback that throws ends with the check in progress, and never throws out', async () => {
    const s = await baseline();
    const deps = { sha256: nodeSha256, verifyDer: nodeVerifyDerForTest, now: NOW, used: () => false, expectedText: async () => TEXT, own: () => true };
    const boom = () => {
      throw new Error('boom');
    };
    expect(await proveApproval(s.approval, s.pins, { ...deps, used: boom })).toEqual({ ok: false, check: 'used' });
    expect(await proveApproval(s.approval, s.pins, { ...deps, own: boom })).toEqual({ ok: false, check: 'own' });
    expect(await proveApproval(s.approval, s.pins, { ...deps, expectedText: async () => boom() })).toEqual({ ok: false, check: 'text' });
  });

  test('what is not an object gives shape, and never throws', async () => {
    const s = await baseline();
    for (const v of [null, undefined, 1, 'x', []]) {
      expect(await proveApproval(v, s.pins, { sha256: nodeSha256, verifyDer: nodeVerifyDerForTest, now: NOW, used: () => false, expectedText: async () => TEXT, own: () => true })).toEqual({
        ok: false,
        check: 'shape',
      });
    }
  });

  test('the parsed object is returned frozen, and the callbacks receive that same object', async () => {
    const { result, seen } = await run(await baseline());
    if (!result.ok) throw new Error('the good approval did not pass');
    expect(Object.isFrozen(result.approval)).toBe(true);
    expect(seen).toHaveLength(3);
    for (const a of seen) expect(a).toBe(result.approval);
  });

  test('the project rule is the display\'s own rule', () => {
    expect(PROJECT_ID_RE.source).toBe(ID_RE.source);
    expect(PROJECT_ID_RE.flags).toBe(ID_RE.flags);
  });
});

describe('time, with no usable clock or lifetime', () => {
  for (const [label, now] of [['undefined', undefined], ['NaN', Number.NaN], ['Infinity', Number.POSITIVE_INFINITY]] as const) {
    test(`a now of ${label} gives time`, async () => {
      const s = { ...(await baseline()), now: now as unknown as number };
      expect((await run(s)).result).toEqual({ ok: false, check: 'time' });
    });
  }
  for (const lifetimeMs of [0, -1]) {
    test(`a pinned lifetime of ${lifetimeMs} gives time`, async () => {
      const s = { ...(await baseline()), pins: pinsOf({}, { lifetimeMs }), now: Date.parse(FROM) };
      expect((await run(s)).result).toEqual({ ok: false, check: 'time' });
    });
  }
});

describe('the order of the text checks', () => {
  test('expectedText is never called when the textHash does not match the text', async () => {
    const approval = await approvalOf({}, { hash: 'a'.repeat(64) });
    const spy = vi.fn(async () => TEXT);
    const result = await proveApproval(approval, pinsOf(), { sha256: nodeSha256, verifyDer: nodeVerifyDerForTest, now: NOW, used: () => false, expectedText: spy, own: () => true });
    expect(result).toEqual({ ok: false, check: 'text' });
    expect(spy).not.toHaveBeenCalled();
  });
  test('expectedText is called once when the hash matches', async () => {
    const spy = vi.fn(async () => TEXT);
    const result = await proveApproval(await approvalOf(), pinsOf(), { sha256: nodeSha256, verifyDer: nodeVerifyDerForTest, now: NOW, used: () => false, expectedText: spy, own: () => true });
    expect(result.ok).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('values that change between reads are refused with shape', () => {
  test('a params value that is a getter, good the first time and x/y after', async () => {
    let reads = 0;
    const params: Record<string, string> = { ...PARAMS };
    Object.defineProperty(params, 'item', { enumerable: true, configurable: true, get: () => (reads++ === 0 ? 'B1' : 'x/y') });
    const s = { ...(await baseline()), approval: { ...(await approvalOf()), params } };
    expect((await run(s)).result).toEqual({ ok: false, check: 'shape' });
  });

  test('a text that is a Proxy giving a good line the first time and x/y after', async () => {
    let reads = 0;
    const flip = () => (reads++ === 0 ? TEXT[0] : 'x/y');
    const text = new Proxy([...TEXT], {
      get: (t, p, r) => (p === '0' ? flip() : Reflect.get(t, p, r)),
      getOwnPropertyDescriptor: (t, p) => (p === '0' ? { enumerable: true, configurable: true, get: flip } : Reflect.getOwnPropertyDescriptor(t, p)),
    });
    const s = { ...(await baseline()), approval: { ...(await approvalOf()), text } };
    expect((await run(s)).result).toEqual({ ok: false, check: 'shape' });
  });

  test('a params object that is a Proxy is not trusted either: an accessor behind it gives shape', async () => {
    let reads = 0;
    const params = new Proxy({ ...PARAMS }, {
      getOwnPropertyDescriptor: (t, p) => (p === 'item' ? { enumerable: true, configurable: true, get: () => (reads++ === 0 ? 'B1' : 'x/y') } : Reflect.getOwnPropertyDescriptor(t, p)),
    });
    const s = { ...(await baseline()), approval: { ...(await approvalOf()), params } };
    expect((await run(s)).result).toEqual({ ok: false, check: 'shape' });
  });
});
