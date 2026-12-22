import { base64urlEncode } from '../../format/contract.js';
import { madeUpKey } from '../../format/test-p256.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { REVERIFY_PER_CALL, d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { ChainCrypto } from '../src/answers-store.ts';
import { P, flipByte, idOf, makeChains, put } from './answer-chains.ts';
import { answersD1 } from './answers-d1.ts';

const T10 = '2026-12-03T10:10:00.000Z';
const rawKeyText = (k: { raw65: Uint8Array }) => base64urlEncode(k.raw65);
const crypto: ChainCrypto = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw };

describe('sessionOf', () => {
  it('sessionOf gives a session only after re-verifying it, on and off', async () => {
    const ch = await makeChains();
    const t = answersD1();
    const store = d1AnswerStore(t.db, reverifier(t.db, ch.trust, newReverifyCache(), crypto));
    const device = await madeUpKey();
    const { row: on } = await ch.onSession(idOf(1));
    const sw = await ch.offSwitch(idOf(2), device);
    const { row: off } = await ch.offSession(idOf(3), sw, device);
    const { row: ended } = await ch.onSession(idOf(4), {}, { endedAt: T10 });
    put(t.raw, 'sessions', on);
    put(t.raw, 'switches', sw);
    put(t.raw, 'sessions', off);
    put(t.raw, 'sessions', ended);

    expect(await store.sessionOf(P, idOf(1))).toEqual(on);
    expect(await store.sessionOf(P, idOf(3))).toEqual(off);
    expect(await store.sessionOf(P, idOf(4))).toEqual(ended);
    expect(await store.sessionOf(P, idOf(9))).toBeNull();
    expect(await store.sessionOf('other-project', idOf(1))).toBeNull();
    expect(await store.sessionOf('other-project', idOf(3))).toBeNull();

    const stranger = rawKeyText(await madeUpKey());
    t.raw.prepare('UPDATE sessions SET public_key = ? WHERE id = ?').run(stranger, idOf(1));
    expect(await store.sessionOf(P, idOf(1))).toBeNull();
    t.raw.prepare('UPDATE sessions SET public_key = ? WHERE id = ?').run(stranger, idOf(3));
    expect(await store.sessionOf(P, idOf(3))).toBeNull();
    t.raw.prepare('UPDATE sessions SET public_key = ?, device_signature = ? WHERE id = ?').run(off.publicKey, flipByte(off.deviceSignature!), idOf(3));
    expect(await store.sessionOf(P, idOf(3))).toBeNull();
  });

  it('sessionOf counts against the budget', async () => {
    const ch = await makeChains();
    const t = answersD1();
    const { row: genuine } = await ch.onSession(idOf(7));
    put(t.raw, 'sessions', genuine);
    for (let i = 0; i < REVERIFY_PER_CALL; i++) {
      const { row } = await ch.onSession(idOf(300 + i));
      put(t.raw, 'sessions', { ...row, signature: flipByte(row.signature!) });
    }

    const spent = d1AnswerStore(t.db, reverifier(t.db, ch.trust, newReverifyCache(), crypto));
    for (let i = 0; i < REVERIFY_PER_CALL; i++) expect(await spent.sessionOf(P, idOf(300 + i))).toBeNull();
    expect(await spent.sessionOf(P, idOf(7))).toBeNull();

    const cache = newReverifyCache();
    expect(await d1AnswerStore(t.db, reverifier(t.db, ch.trust, cache, crypto)).sessionOf(P, idOf(7))).toEqual(genuine);
    const fresh = d1AnswerStore(t.db, reverifier(t.db, ch.trust, cache, crypto));
    for (let i = 0; i < REVERIFY_PER_CALL; i++) expect(await fresh.sessionOf(P, idOf(300 + i))).toBeNull();
    expect(await fresh.sessionOf(P, idOf(7))).toEqual(genuine);
  });
});
