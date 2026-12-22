import { describe, expect, it, vi } from 'vitest';
import { newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { AnswerRow, ChainCrypto } from '../src/answers-store.ts';

const c: ChainCrypto = {
  sha256: async () => new Uint8Array(32),
  verifyDer: async () => ({ ok: true }) as never,
  verifyRaw: async () => true,
};
const db = { prepare: () => { throw new Error('no read'); }, batch: async () => [] } as never;
const row = {} as AnswerRow;

// With no trust, the reverifier is the one shared refusing object, whoever asks.
const shared = () => reverifier(db, null, newReverifyCache(), c);

describe('the shared refusing reverifier is frozen', () => {
  it('is one object for every request, and is frozen', () => {
    expect(shared()).toBe(shared());
    expect(Object.isFrozen(shared())).toBe(true);
  });

  it('refuses an assignment to its chain, and still refuses afterwards', async () => {
    const r = shared();
    expect(() => { (r as { chain: unknown }).chain = async () => true; }).toThrow(TypeError);
    expect(await shared().chain(row)).toBe(false);
  });

  it('refuses an assignment to its key', () => {
    expect(() => { (shared() as { key: unknown }).key = 'x'; }).toThrow(TypeError);
    expect(shared().key).toBeNull();
  });

  it('refuses vi.spyOn on its chain, so a mock cannot leak into the next test', async () => {
    expect(() => vi.spyOn(shared(), 'chain').mockResolvedValue(true)).toThrow(TypeError);
    expect(await shared().chain(row)).toBe(false);
  });
});
