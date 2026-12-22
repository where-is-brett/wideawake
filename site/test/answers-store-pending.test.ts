import { ID_RE } from '../../format/display.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { ChainCrypto, Reverify, SwitchRow } from '../src/answers-store.ts';
import { FROM, P, idOf, makeChains, put } from './answer-chains.ts';
import { answersD1 } from './answers-d1.ts';

const crypto: ChainCrypto = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw };
const NO_CHAIN: Reverify = { key: null, chain: async () => false };

const pending = (id: string, over: Partial<SwitchRow> = {}): SwitchRow => ({
  id,
  project: P,
  to: 'on',
  deviceKey: null,
  from: FROM,
  usedAt: null,
  authenticatorData: null,
  clientDataJSON: null,
  signature: null,
  ...over,
});

describe('pendingSwitch', () => {
  it('pendingSwitch gives a switch row of its project, used or not', async () => {
    const ch = await makeChains();
    const t = answersD1();
    const store = d1AnswerStore(t.db, NO_CHAIN);
    const device = await madeUpKey();
    const none = { usedAt: null, authenticatorData: null, clientDataJSON: null, signature: null };
    const open = await ch.offSwitch(idOf(1), device, {}, none);
    const used = await ch.offSwitch(idOf(2), device);
    expect(open.deviceKey).not.toBeNull();
    expect(used.usedAt).not.toBeNull();
    put(t.raw, 'switches', open);
    put(t.raw, 'switches', used);
    expect(await store.pendingSwitch(P, idOf(1))).toEqual(open);
    expect(await store.pendingSwitch(P, idOf(2))).toEqual(used);
  });

  it("pendingSwitch gives null for another project's row", async () => {
    const t = answersD1();
    const store = d1AnswerStore(t.db, NO_CHAIN);
    put(t.raw, 'switches', pending(idOf(1)));
    expect(ID_RE.test('other-project')).toBe(true);
    expect(await store.pendingSwitch(P, idOf(1))).not.toBeNull();
    expect(await store.pendingSwitch('other-project', idOf(1))).toBeNull();
  });

  it('pendingSwitch gives null for an unknown id', async () => {
    const t = answersD1();
    const store = d1AnswerStore(t.db, NO_CHAIN);
    put(t.raw, 'switches', pending(idOf(1)));
    expect(await store.pendingSwitch(P, idOf(9))).toBeNull();
  });

  it('pendingSwitch gives null for a misshapen row', async () => {
    const t = answersD1();
    const store = d1AnswerStore(t.db, NO_CHAIN);
    put(t.raw, 'switches', pending(idOf(1), { to: 'x' as 'on' }));
    expect(await store.pendingSwitch(P, idOf(1))).toBeNull();
  });

  it('pendingSwitch gives null for a malformed id', async () => {
    const t = answersD1();
    const store = d1AnswerStore(t.db, NO_CHAIN);
    put(t.raw, 'switches', pending('short'));
    put(t.raw, 'switches', pending('0'.repeat(25) + 'U'));
    expect(await store.pendingSwitch(P, 'short')).toBeNull();
    expect(await store.pendingSwitch(P, '0'.repeat(25) + 'U')).toBeNull();
  });

  it('pendingSwitch gives null while the schema guard fails', async () => {
    const t = answersD1();
    const store = d1AnswerStore(t.db, NO_CHAIN);
    put(t.raw, 'switches', pending(idOf(1)));
    t.raw.exec('CREATE TRIGGER t AFTER UPDATE ON switches BEGIN SELECT 1; END');
    expect(await store.pendingSwitch(P, idOf(1))).toBeNull();
  });

  it('pendingSwitch never re-verifies', async () => {
    const ch = await makeChains();
    const t = answersD1();
    const device = await madeUpKey();
    const verified = await ch.offSwitch(idOf(1), device);
    put(t.raw, 'switches', verified);
    const real = reverifier(t.db, ch.trust, newReverifyCache(), crypto);
    let chains = 0;
    const spy: Reverify = {
      key: real.key,
      chain: (row) => {
        chains++;
        return real.chain(row);
      },
    };
    const store = d1AnswerStore(t.db, spy);
    await store.pendingSwitch(P, idOf(1));
    expect(chains).toBe(0);
    expect(await store.switchOf(P, idOf(1))).toEqual(verified);
    expect(chains).toBeGreaterThan(0);
  });
});
