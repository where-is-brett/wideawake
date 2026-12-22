import { describe, expect, it } from 'vitest';
import type { MadeUpKey } from '../../format/test-p256.ts';
import { yourAnswersOf } from '../src/answer-routes.ts';
import { d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { AnswerRow, AnswerStore, SessionRow } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { FROM, P, idOf, put } from './answer-chains.ts';
import { MODES, answersWorld } from './answers-world.ts';

type World = Awaited<ReturnType<typeof answersWorld>>;

const YOUR_ANSWER_KEYS = ['id', 'item', 'kind', 'choice', 'text', 'day', 'at', 'sessionFrom', 'receipt'];

/** An honest answer under `s`, kept in the store with the time `at`; `post` changes stored fields after signing. */
async function kept(w: World, id: string, at: string, s: { session: SessionRow; sessionKey: MadeUpKey } = w, pre: Partial<AnswerRow> = {}, post: Partial<AnswerRow> = {}): Promise<AnswerRow> {
  const a = await w.chains.answer(id, s.session, s.sessionKey, pre, { at, ...post });
  put(w.raw, 'answers', a);
  return a;
}

/** A second started session of the world's mode, kept in the store; off, under the world's switch. */
async function another(w: World, id: string, pre: Partial<SessionRow> = {}): Promise<{ session: SessionRow; sessionKey: MadeUpKey }> {
  const made = w.session.mode === 'on' ? await w.chains.onSession(id, pre) : await w.chains.offSession(id, w.sw!, w.device!, pre);
  put(w.raw, 'sessions', made.row);
  return { session: made.row, sessionKey: made.sessionKey };
}

async function state(w: World, who: 'owner' | 'sam' = 'owner', e: Record<string, unknown> = {}): Promise<{ text: string; body: Record<string, unknown> }> {
  const r = await w.call(who, 'GET', '/api/state', undefined, e);
  expect(r.status).toBe(200);
  const text = await r.text();
  return { text, body: JSON.parse(text) as Record<string, unknown> };
}

const yoursOf = (body: Record<string, unknown>) => body.yourAnswers as Record<string, unknown>[];

describe.each(MODES)('/api/state yourAnswers, %s', { timeout: 120_000 }, (mode) => {
  it('yourAnswers holds each re-verified answer with its receipt and no signature (R10)', async () => {
    const w = await answersWorld(mode);
    const a1 = await kept(w, idOf(301), '2026-12-03T10:01:00.000Z');
    const a2 = await kept(w, idOf(302), '2026-12-03T10:02:00.000Z', w, { item: 'q-2', choice: 'option', text: 'later' });
    put(w.raw, 'answer_receipts', { answer: a1.id, project: P, state: 'picked-up', commit: null, reason: null, at: '2026-12-03T10:03:00.000Z' });
    const { text, body } = await state(w);
    const yours = yoursOf(body);
    expect(yours).toEqual([
      { id: a2.id, item: 'q-2', kind: a2.kind, choice: 'option', text: 'later', day: a2.day, at: '2026-12-03T10:02:00.000Z', sessionFrom: w.session.from, receipt: null },
      {
        id: a1.id,
        item: 'q-1',
        kind: a1.kind,
        choice: 'proposed',
        text: 'yes',
        day: a1.day,
        at: '2026-12-03T10:01:00.000Z',
        sessionFrom: w.session.from,
        receipt: { state: 'picked-up', commit: null, reason: null, at: '2026-12-03T10:03:00.000Z' },
      },
    ]);
    for (const y of yours) expect(Object.keys(y)).toEqual(YOUR_ANSWER_KEYS);
    for (const sig of [a1.signature, a2.signature]) expect(text).not.toContain(sig);
    const s = w.session;
    for (const v of [s.publicKey, s.signature, s.deviceSignature, s.authenticatorData]) if (v !== null) expect(text).not.toContain(v);
  });

  it('yourAnswers leaves out a forged row', async () => {
    const w = await answersWorld(mode);
    const good = await kept(w, idOf(301), '2026-12-03T10:01:00.000Z');
    const forged = await kept(w, idOf(302), '2026-12-03T10:02:00.000Z', w, {}, { text: 'no' });
    const yours = yoursOf((await state(w)).body);
    expect(yours).toEqual([expect.objectContaining({ id: good.id })]);
    expect(yours.map((y) => y.id)).not.toContain(forged.id);
  });

  it('yourAnswers is [] and reads no new table while ANSWERS is off, and another reader is refused', async () => {
    const w = await answersWorld(mode);
    await kept(w, idOf(301), '2026-12-03T10:01:00.000Z');
    const off = await state(w, 'owner', { ANSWERS: undefined, REGISTRATION: 'on' });
    expect(off.body.yourAnswers).toEqual([]);
    expect(w.newTables()).toEqual([]);
    const locked = await answersWorld(mode, { locked: true });
    await kept(locked, idOf(301), '2026-12-03T10:01:00.000Z');
    const sam = await locked.call('sam', 'GET', '/api/state');
    expect(sam.status).toBe(403);
    expect(await sam.json()).toEqual({ refused: 'owner-only' });
  });

  it('sessionFrom is the session\'s signed from', async () => {
    const w = await answersWorld(mode);
    const later = '2026-12-03T10:30:00Z';
    const b = await another(w, idOf(2), { from: later });
    expect(b.session.from).toBe(later);
    await kept(w, idOf(301), '2026-12-03T10:01:00.000Z');
    await kept(w, idOf(302), '2026-12-03T10:02:00.000Z', b, { item: 'q-2' });
    const yours = yoursOf((await state(w)).body);
    expect(yours).toEqual([
      expect.objectContaining({ id: idOf(302), sessionFrom: later }),
      expect.objectContaining({ id: idOf(301), sessionFrom: FROM }),
    ]);
  });

  it('yourAnswers reads each session once', async () => {
    const w = await answersWorld(mode);
    const b = await another(w, idOf(2));
    await kept(w, idOf(301), '2026-12-03T10:01:00.000Z');
    await kept(w, idOf(302), '2026-12-03T10:02:00.000Z', w, { item: 'q-2' });
    await kept(w, idOf(303), '2026-12-03T10:03:00.000Z', b, { item: 'q-3' });
    await kept(w, idOf(304), '2026-12-03T10:04:00.000Z', w, { item: 'q-4' });
    const store = d1AnswerStore(w.db, reverifier(w.db, w.chains.trust, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw }));
    const read: string[] = [];
    const counted: AnswerStore = {
      ...store,
      sessionOf: (project, id) => {
        read.push(id);
        return store.sessionOf(project, id);
      },
    };
    const yours = await yourAnswersOf(counted, P);
    expect(read.sort()).toEqual([w.session.id, b.session.id].sort());
    expect(yours.map((y) => [y.id, y.sessionFrom])).toEqual([
      [idOf(304), w.session.from],
      [idOf(303), b.session.from],
      [idOf(302), w.session.from],
      [idOf(301), w.session.from],
    ]);
  });
});
