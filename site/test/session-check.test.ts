import { describe, expect, it } from 'vitest';
import { madeUpKey } from '../../format/test-p256.ts';
import { d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { AnswerStore, SessionRow } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { modeCurrent, sessionStillOpen, sessionVerdict } from '../src/session-check.ts';
import type { Settings } from '../src/settings.ts';
import { FROM, P, UNTIL, idOf, plusSecond, put } from './answer-chains.ts';
import { answersWorld } from './answers-world.ts';

type World = Awaited<ReturnType<typeof answersWorld>>;

const settingsOf = (checkOff: boolean): Settings => ({ project: P, checkOff }) as unknown as Settings;
const storeOf = (w: World): AnswerStore =>
  d1AnswerStore(w.db, reverifier(w.db, w.chains.trust, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw }));
const UNTIL_MS = Date.parse(UNTIL);
const INSIDE = Date.parse('2026-12-03T10:05:00Z');

/** A used switch that verifies, kept in the store. */
async function laterSwitch(w: World, id: string, to: 'on' | 'off', from: string): Promise<void> {
  const sw = to === 'on' ? await w.chains.onSwitch(id, { from }) : await w.chains.offSwitch(id, await madeUpKey(), { from });
  put(w.raw, 'switches', sw);
}

describe('sessionVerdict', () => {
  it('a live on session before until is ok', async () => {
    const w = await answersWorld('on');
    const verdict = await sessionVerdict(storeOf(w), settingsOf(false), P, w.session.id, INSIDE);
    expect(verdict).toEqual({ ok: true, row: w.session });
    expect(await sessionStillOpen(storeOf(w), settingsOf(false), P, w.session.id, INSIDE)).toBe(true);
  });

  it('a live off session is ok', async () => {
    const w = await answersWorld('off');
    const verdict = await sessionVerdict(storeOf(w), settingsOf(true), P, w.session.id, INSIDE);
    expect(verdict).toEqual({ ok: true, row: w.session });
  });

  it('an ended session is ended', async () => {
    const w = await answersWorld('on');
    const store = storeOf(w);
    await store.endSession(P, w.session.id, '2026-12-03T10:04:30.000Z');
    expect(await sessionVerdict(store, settingsOf(false), P, w.session.id, INSIDE)).toEqual({ ok: false, reason: 'ended' });
    expect(await sessionStillOpen(store, settingsOf(false), P, w.session.id, INSIDE)).toBe(false);
  });

  it('a session that is not there is ended', async () => {
    const w = await answersWorld('on');
    expect(await sessionVerdict(storeOf(w), settingsOf(false), P, idOf(99), INSIDE)).toEqual({ ok: false, reason: 'ended' });
  });

  it('an on session at until is expired, with no grace', async () => {
    const w = await answersWorld('on');
    const store = storeOf(w);
    expect((await sessionVerdict(store, settingsOf(false), P, w.session.id, UNTIL_MS - 1)).ok).toBe(true);
    expect(await sessionVerdict(store, settingsOf(false), P, w.session.id, UNTIL_MS)).toEqual({ ok: false, reason: 'expired' });
    expect(await sessionVerdict(store, settingsOf(false), P, w.session.id, UNTIL_MS + 1)).toEqual({ ok: false, reason: 'expired' });
    expect(await sessionStillOpen(store, settingsOf(false), P, w.session.id, UNTIL_MS)).toBe(false);
  });

  it('a session older than the latest switch is ended', async () => {
    const w = await answersWorld('off');
    await laterSwitch(w, idOf(6), 'off', plusSecond(FROM));
    const store = storeOf(w);
    expect(await sessionVerdict(store, settingsOf(true), P, w.session.id, INSIDE)).toEqual({ ok: false, reason: 'ended' });
    // With the check off the switch is not read.
    expect((await sessionVerdict(store, settingsOf(false), P, w.session.id, INSIDE)).ok).toBe(false);
  });

  it('a mode that is not current is ended', async () => {
    const w = await answersWorld('on');
    await laterSwitch(w, idOf(6), 'off', plusSecond(FROM));
    const store = storeOf(w);
    expect(await sessionVerdict(store, settingsOf(true), P, w.session.id, INSIDE)).toEqual({ ok: false, reason: 'ended' });
    // With the check off the session is judged as on, and is ok.
    expect((await sessionVerdict(store, settingsOf(false), P, w.session.id, INSIDE)).ok).toBe(true);
  });

  it('an unstarted (begun) session is ended', async () => {
    const w = await answersWorld('on');
    const store = storeOf(w);
    await store.beginSession({ id: idOf(9), project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: '2026-12-03T10:04:00.000Z' });
    expect(await sessionVerdict(store, settingsOf(false), P, idOf(9), INSIDE)).toEqual({ ok: false, reason: 'ended' });
  });
});

describe('modeCurrent', () => {
  it('is true for a live session of the current mode, and false once a later switch is signed', async () => {
    const w = await answersWorld('on');
    const store = storeOf(w);
    const live = (await store.liveSession(P, w.session.id)) as SessionRow;
    expect(await modeCurrent(store, settingsOf(true), P, live)).toBe(true);
    await laterSwitch(w, idOf(6), 'off', plusSecond(FROM));
    expect(await modeCurrent(store, settingsOf(true), P, live)).toBe(false);
    expect(await modeCurrent(store, settingsOf(false), P, live)).toBe(true);
  });
});
