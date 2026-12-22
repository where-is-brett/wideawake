// Writes heavy/vectors.json once. The signatures are random, so a test never regenerates it; this refuses to
// overwrite a file that is there. The key is made up here, held in memory and never written.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { base64urlDecode, base64urlEncode } from '../format/contract.js';
import { madeUpKey } from '../format/test-p256.ts';
import type { MadeUpKey } from '../format/test-p256.ts';
import { writeAtomic } from '../mac/spool.ts';
import { VECTOR_CASES, madeUpAssertion, nodeSha256 } from './test-assertion.ts';
import type { VectorCase } from './test-assertion.ts';
import { MAX_LIFETIME_MS, SKEW_MS, approvalText, resumeText, textHash } from './proof.js';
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

type Fields = { id: string; project: string; action: string; params: Record<string, unknown>; text: unknown[]; from: string };
type Vector = {
  name: string;
  pins: Pins;
  now: number;
  used: [string, string][];
  expectedText: string[] | null | 'throw';
  own: boolean;
  approval: Record<string, unknown>;
  want: { ok: true } | { ok: false; check: string };
};

const key: MadeUpKey = await madeUpKey();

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

const baseline = async (): Promise<Omit<Vector, 'name' | 'want'>> => ({ pins: pinsOf(), now: NOW, used: [], expectedText: TEXT, own: true, approval: await approvalOf() });

const flipByte = (signature: unknown): string => {
  const bytes = base64urlDecode(signature as string) as Uint8Array;
  bytes[bytes.length - 1] ^= 1;
  return base64urlEncode(bytes);
};

const CASES: Record<VectorCase, { check: string; make: () => Promise<Omit<Vector, 'name' | 'want'>> }> = {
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
  'expectedText gives other lines': { check: 'text', make: async () => ({ ...(await baseline()), expectedText: ['Some other line'] }) },
  'expectedText gives null': { check: 'text', make: async () => ({ ...(await baseline()), expectedText: null }) },
  'a textHash not matching the text': { check: 'text', make: async () => ({ ...(await baseline()), approval: await approvalOf({}, { hash: 'a'.repeat(64) }) }) },
  'expectedText throws': { check: 'text', make: async () => ({ ...(await baseline()), expectedText: 'throw' as const }) },
  'a from beyond the skew': {
    check: 'time',
    make: async () => ({ ...(await baseline()), approval: await approvalOf({ from: new Date(NOW + SKEW_MS + 1).toISOString() }) }),
  },
  'now past the lifetime': { check: 'time', make: async () => ({ ...(await baseline()), now: Date.parse(FROM) + MAX_LIFETIME_MS + 1 }) },
  'a lifetime over 24 hours': { check: 'time', make: async () => ({ ...(await baseline()), pins: pinsOf({}, { lifetimeMs: MAX_LIFETIME_MS + 1 }) }) },
  used: { check: 'used', make: async () => ({ ...(await baseline()), used: [[PROJECT, ID]] as [string, string][] }) },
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
};

const vectors: Vector[] = [
  { name: 'good', ...(await baseline()), want: { ok: true } },
  { name: 'good at the skew edge', ...(await baseline()), approval: await approvalOf({ from: new Date(NOW + SKEW_MS).toISOString() }), want: { ok: true } },
  { name: 'good at the lifetime edge', ...(await baseline()), now: Date.parse(FROM) + MAX_LIFETIME_MS, want: { ok: true } },
];
for (const name of VECTOR_CASES) vectors.push({ name, ...(await CASES[name].make()), want: { ok: false, check: CASES[name].check } });

const out = join(resolve(import.meta.dirname, '..'), 'heavy/vectors.json');
// The signatures are random, so the file is replaced only on purpose, with --replace.
if (existsSync(out) && !process.argv.includes('--replace')) throw new Error('heavy/vectors.json is there; it is written once, and replaced only with --replace');
writeAtomic(out, `${JSON.stringify(vectors, null, 2)}\n`, 0o644);
