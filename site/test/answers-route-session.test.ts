import { describe, expect, it } from 'vitest';
import { rev } from '../../format/contract.js';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { MadeUpKey } from '../../format/test-p256.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { postAnswer } from '../src/answer-routes.ts';
import type { AnswerRow, IssuedRow, SessionRow } from '../src/answers-store.ts';
import { webcryptoSha256 } from '../src/passkey.ts';
import type { Settings } from '../src/settings.ts';
import type { SlotContext } from '../src/slots/types.ts';
import { BUILT, DAY, FROM, HOST, P, UNTIL, flipByte, idOf, plusSecond, put } from './answer-chains.ts';
import { MODES, answersWorld } from './answers-world.ts';

const A = '/api/answers';
type World = Awaited<ReturnType<typeof answersWorld>>;
type Mode = (typeof MODES)[number];
type Signer = { session: SessionRow; sessionKey: MadeUpKey };

async function refusal(r: Response) {
  return { status: r.status, type: r.headers.get('Content-Type'), text: await r.text() };
}
const word = (status: number, error: string) => ({ status, type: 'application/json', text: JSON.stringify({ error }) });
const created = (id: string) => ({ status: 201, type: 'application/json', text: JSON.stringify({ id }) });

const usedAt = (w: World, id: string) => (w.raw.prepare('SELECT used_at FROM issued WHERE answer = ?').get(id) as { used_at: string | null }).used_at;
const answerCount = (w: World) => (w.raw.prepare('SELECT COUNT(*) AS n FROM answers').get() as { n: number }).n;
const WRITES_RE = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b[\s\S]*\b(issued|answers)\b/i;

/** The kind a tap item takes in a mode. */
const tapKind = (mode: Mode): AnswerRow['kind'] => (mode === 'on' ? 'tap' : 'tap-off');

/** An answer signed by `by` (any session and key), over the given values, with the item's real rev. */
async function signAs(
  w: World,
  by: Signer,
  id: string,
  item: string,
  values: { kind: AnswerRow['kind']; choice: AnswerRow['choice']; text: string; day?: string },
  over: Record<string, unknown> = {},
) {
  const found = exampleDisplayV2.items.find((i) => i.id === item);
  if (found === undefined) throw new Error(`no item ${item}`);
  const r = await rev(P, item, found.fields, webcryptoSha256);
  const a = await w.chains.answer(id, by.session, by.sessionKey, { item, kind: values.kind, choice: values.choice, text: values.text, rev: r, builtFrom: BUILT, day: values.day ?? DAY });
  return { answer: { id: a.id, item: a.item, kind: a.kind, choice: a.choice, text: a.text, rev: a.rev, session: a.session, signature: a.signature, ...over } };
}

/** A second started session in the world's mode, kept in the store unless `store` is false. */
async function another(w: World, mode: Mode, id: string, store = true): Promise<Signer> {
  const made =
    mode === 'on'
      ? await w.chains.onSession(id)
      : await w.chains.offSession(id, w.sw as NonNullable<World['sw']>, w.device as MadeUpKey);
  if (store) put(w.raw, 'sessions', made.row);
  return { session: made.row, sessionKey: made.sessionKey };
}

/** A used switch that verifies, kept in the store. */
async function laterSwitch(w: World, id: string, to: 'on' | 'off', from: string): Promise<void> {
  const sw = to === 'on' ? await w.chains.onSwitch(id, { from }) : await w.chains.offSwitch(id, await madeUpKey(), { from });
  put(w.raw, 'switches', sw);
}

const tap = (w: World, id: string, over: Record<string, unknown> = {}) => w.signed(id, 'v2-tap', 'proposed', 'No, email only.', over);

/** A context in which every read gives what lets the answer reach `keep`, and `keep` gives `result`. */
function reachesKeep(w: World, mode: Mode, id: string, result: string): SlotContext {
  const issued: IssuedRow = { answer: id, project: P, item: 'v2-tap', day: DAY, builtFrom: BUILT, issuedAt: '2026-12-03T10:04:00.000Z', usedAt: null };
  return {
    settings: { project: P, checkOff: mode === 'off', dayTimeZone: 'Pacific/Auckland' } as unknown as Settings,
    store: { display: async () => ({ display: exampleDisplayV2, receivedAt: '2026-12-03T10:05:00.000Z' }) },
    answers: {
      issued: async () => issued,
      liveSession: async () => w.session,
      currentMode: async () => ({ mode, switch: w.sw }),
      keep: async () => result,
    },
    now: () => Date.parse('2026-12-03T10:05:00Z'),
    newId: () => '',
    keys: { key: null, chain: async () => true },
  } as unknown as SlotContext;
}
const post = (body: unknown) =>
  new Request(`https://${HOST}${A}`, { method: 'POST', headers: { Origin: `https://${HOST}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe.each(MODES)('POST /api/answers, the session and keep, %s', (mode) => {
  it('keeps a genuine answer, and gives it to the Mac at once', async () => {
    const w = await answersWorld(mode);
    const id = idOf(200);
    w.issue(id, 'v2-tap');
    const body = await tap(w, id);
    expect(await refusal(await w.call('owner', 'POST', A, body))).toEqual(created(id));
    const at = '2026-12-03T10:05:00.000Z';
    expect(w.raw.prepare('SELECT * FROM answers WHERE id = ?').get(id)).toEqual({
      id,
      project: P,
      item: 'v2-tap',
      kind: tapKind(mode),
      choice: 'proposed',
      text: 'No, email only.',
      rev: body.answer.rev,
      built_from: BUILT,
      day: DAY,
      session: w.session.id,
      signature: body.answer.signature,
      at,
    });
    expect(usedAt(w, id)).toBe(at);
    const mac = await w.call('mac', 'GET', '/mac/answers');
    expect(mac.status).toBe(200);
    const served = (await mac.json()) as { answers: { id: string }[]; sessions: { id: string }[] };
    expect(served.answers.map((a) => a.id)).toEqual([id]);
    expect(served.sessions.map((s) => s.id)).toEqual([w.session.id]);
  });

  it('every cause gives its word, in table order', async () => {
    // 10: the session has ended.
    const ended = await answersWorld(mode);
    ended.issue(idOf(200), 'v2-tap');
    ended.raw.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run('2026-12-03T10:04:30.000Z', ended.session.id);
    expect(await refusal(await ended.call('owner', 'POST', A, await tap(ended, idOf(200))))).toEqual(word(409, 'ended'));

    // 11: the mode is not the session's.
    const moded = await answersWorld(mode);
    moded.issue(idOf(200), 'v2-tap');
    if (mode === 'on') await laterSwitch(moded, idOf(6), 'off', plusSecond(FROM));
    const env = mode === 'on' ? { CHECK_OFF: 'on' } : { CHECK_OFF: undefined };
    expect(await refusal(await moded.call('owner', 'POST', A, await tap(moded, idOf(200)), env))).toEqual(word(422, 'mode'));

    // 12: the kind does not fit the session's mode.
    const kinded = await answersWorld(mode);
    kinded.issue(idOf(200), 'v2-tap');
    const wrong = mode === 'on' ? 'tap-off' : 'tap';
    const kindBody = await signAs(kinded, kinded, idOf(200), 'v2-tap', { kind: wrong, choice: 'proposed', text: 'No, email only.' });
    expect(await refusal(await kinded.call('owner', 'POST', A, kindBody))).toEqual(word(422, 'kind'));

    // 13: the issued day is outside the session's days.
    const dayed = await answersWorld(mode);
    dayed.issue(idOf(200), 'v2-tap', '2026-12-01');
    const dayBody = await signAs(dayed, dayed, idOf(200), 'v2-tap', { kind: tapKind(mode), choice: 'proposed', text: 'No, email only.', day: '2026-12-01' });
    expect(await refusal(await dayed.call('owner', 'POST', A, dayBody))).toEqual(word(422, 'session'));

    // 14: the chain does not verify.
    const forged = await answersWorld(mode);
    forged.issue(idOf(200), 'v2-tap');
    const good = await tap(forged, idOf(200));
    const flipped = { answer: { ...good.answer, signature: flipByte(String(good.answer.signature)) } };
    expect(await refusal(await forged.call('owner', 'POST', A, flipped))).toEqual(word(422, 'answer-signature'));

    // 15: keep's own answers.
    const kept = await answersWorld(mode);
    kept.issue(idOf(200), 'v2-tap');
    expect(await refusal(await kept.call('owner', 'POST', A, await tap(kept, idOf(200))))).toEqual(created(idOf(200)));

    const usedW = await answersWorld(mode);
    usedW.issue(idOf(200), 'v2-tap');
    const row = await usedW.chains.answer(idOf(200), usedW.session, usedW.sessionKey, { item: 'v2-confirm' });
    put(usedW.raw, 'answers', row);
    expect(await refusal(await usedW.call('owner', 'POST', A, await tap(usedW, idOf(200))))).toEqual(word(409, 'used'));

    const liveW = await answersWorld(mode);
    liveW.issue(idOf(200), 'v2-tap');
    liveW.issue(idOf(201), 'v2-tap');
    expect((await liveW.call('owner', 'POST', A, await tap(liveW, idOf(200)))).status).toBe(201);
    expect(await refusal(await liveW.call('owner', 'POST', A, await tap(liveW, idOf(201))))).toEqual(word(409, 'live'));

    const guard = await answersWorld(mode);
    expect(await refusal(await postAnswer(post(await tap(guard, idOf(200))), reachesKeep(guard, mode, idOf(200), 'guard')))).toEqual(word(422, 'guard'));

    const back = await answersWorld(mode);
    const planted = await back.chains.answer(idOf(300), back.session, back.sessionKey, { item: 'v2-tap' }, { signature: 'A'.repeat(86) });
    put(back.raw, 'answers', planted);
    back.issue(idOf(200), 'v2-tap');
    expect(await refusal(await back.call('owner', 'POST', A, await tap(back, idOf(200))))).toEqual(word(422, 'read-back'));
  });

  it('ended: a stopped session, an unknown one, one not started, and one failing re-verification', async () => {
    const stopped = await answersWorld(mode);
    stopped.issue(idOf(200), 'v2-tap');
    stopped.raw.prepare('UPDATE sessions SET ended_at = ? WHERE id = ?').run('2026-12-03T10:04:30.000Z', stopped.session.id);
    expect(await refusal(await stopped.call('owner', 'POST', A, await tap(stopped, idOf(200))))).toEqual(word(409, 'ended'));

    const unknown = await answersWorld(mode);
    unknown.issue(idOf(200), 'v2-tap');
    const never = await another(unknown, mode, idOf(2), false);
    const neverBody = await signAs(unknown, never, idOf(200), 'v2-tap', { kind: tapKind(mode), choice: 'proposed', text: 'No, email only.' });
    expect(await refusal(await unknown.call('owner', 'POST', A, neverBody))).toEqual(word(409, 'ended'));

    const begun = await answersWorld(mode);
    begun.issue(idOf(200), 'v2-tap');
    begun.raw.prepare('UPDATE sessions SET started_at = NULL WHERE id = ?').run(begun.session.id);
    expect(await refusal(await begun.call('owner', 'POST', A, await tap(begun, idOf(200))))).toEqual(word(409, 'ended'));

    const changed = await answersWorld(mode);
    changed.issue(idOf(200), 'v2-tap');
    const column = mode === 'on' ? 'signature' : 'device_signature';
    const was = (changed.raw.prepare(`SELECT ${column} AS v FROM sessions WHERE id = ?`).get(changed.session.id) as { v: string }).v;
    changed.raw.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(flipByte(was), changed.session.id);
    expect(await refusal(await changed.call('owner', 'POST', A, await tap(changed, idOf(200))))).toEqual(word(409, 'ended'));
  });

  it('a session begun before the latest switch is refused mode', async () => {
    const w = await answersWorld(mode);
    w.issue(idOf(200), 'v2-tap');
    await laterSwitch(w, idOf(6), mode, plusSecond(FROM));
    expect(await refusal(await w.call('owner', 'POST', A, await tap(w, idOf(200)), { CHECK_OFF: 'on' }))).toEqual(word(422, 'mode'));
    expect(usedAt(w, idOf(200))).toBeNull();

    if (mode === 'on') {
      const off = await answersWorld(mode);
      off.issue(idOf(200), 'v2-tap');
      await laterSwitch(off, idOf(6), 'off', plusSecond(FROM));
      expect(await refusal(await off.call('owner', 'POST', A, await tap(off, idOf(200)), { CHECK_OFF: 'on' }))).toEqual(word(422, 'mode'));
    }
  });

  it('the kind must fit the session\'s mode', async () => {
    const w = await answersWorld(mode);
    w.issue(idOf(200), 'v2-tap');
    const wrong = mode === 'on' ? 'tap-off' : 'tap';
    const body = await signAs(w, w, idOf(200), 'v2-tap', { kind: wrong, choice: 'proposed', text: 'No, email only.' });
    expect(await refusal(await w.call('owner', 'POST', A, body))).toEqual(word(422, 'kind'));
    expect(answerCount(w)).toBe(0);
  });

  it('an issued day outside the session\'s days is refused session', async () => {
    const w = await answersWorld(mode);
    // The session's `from` day is 2026-12-03; two days before it.
    w.issue(idOf(200), 'v2-tap', '2026-12-01');
    const body = await signAs(w, w, idOf(200), 'v2-tap', { kind: tapKind(mode), choice: 'proposed', text: 'No, email only.', day: '2026-12-01' });
    expect(await refusal(await w.call('owner', 'POST', A, body))).toEqual(word(422, 'session'));
    expect(usedAt(w, idOf(200))).toBeNull();
  });

  it('R1: a certificate under another session\'s id is refused', async () => {
    const w = await answersWorld(mode);
    const b = await another(w, mode, idOf(2));
    const values = { kind: tapKind(mode), choice: 'proposed' as const, text: 'No, email only.' };

    // Signed with A's session key over ["answer", B, hash], naming B.
    w.issue(idOf(200), 'v2-tap');
    const underB = await signAs(w, { session: b.session, sessionKey: w.sessionKey }, idOf(200), 'v2-tap', values);
    expect(underB.answer.session).toBe(b.session.id);
    expect(await refusal(await w.call('owner', 'POST', A, underB))).toEqual(word(422, 'answer-signature'));

    // Signed over A's message, then naming B.
    w.issue(idOf(201), 'v2-tap');
    const renamed = await signAs(w, w, idOf(201), 'v2-tap', values, { session: b.session.id });
    expect(await refusal(await w.call('owner', 'POST', A, renamed))).toEqual(word(422, 'answer-signature'));

    expect(answerCount(w)).toBe(0);
    expect(usedAt(w, idOf(200))).toBeNull();
    expect(usedAt(w, idOf(201))).toBeNull();
  });

  it('an unverified answer never reaches keep and never uses up an issued id', async () => {
    const w = await answersWorld(mode);
    w.issue(idOf(200), 'v2-tap');
    const good = await tap(w, idOf(200));
    const flipped = { answer: { ...good.answer, signature: flipByte(String(good.answer.signature)) } };
    expect(await refusal(await w.call('owner', 'POST', A, flipped))).toEqual(word(422, 'answer-signature'));
    expect(usedAt(w, idOf(200))).toBeNull();
    expect(w.log.length).toBeGreaterThan(0);
    expect(w.log.filter((sql) => WRITES_RE.test(sql))).toEqual([]);
    expect(answerCount(w)).toBe(0);
  });

  it('used, live, read-back (R7: a store writer can block an item under the current key)', async () => {
    const w = await answersWorld(mode);
    w.issue(idOf(200), 'v2-tap');
    const body = await tap(w, idOf(200));
    expect(await refusal(await w.call('owner', 'POST', A, body))).toEqual(created(idOf(200)));
    expect(await refusal(await w.call('owner', 'POST', A, body))).toEqual(word(409, 'used'));

    w.issue(idOf(201), 'v2-tap');
    expect(await refusal(await w.call('owner', 'POST', A, await tap(w, idOf(201))))).toEqual(word(409, 'live'));

    const b = await answersWorld(mode);
    const planted = await b.chains.answer(idOf(300), b.session, b.sessionKey, { item: 'v2-tap' }, { signature: 'A'.repeat(86) });
    put(b.raw, 'answers', planted);
    b.issue(idOf(200), 'v2-tap');
    expect(await refusal(await b.call('owner', 'POST', A, await tap(b, idOf(200))))).toEqual(word(422, 'read-back'));
  });

  it('a refused answer frees the item', async () => {
    const w = await answersWorld(mode);
    w.issue(idOf(200), 'v2-tap');
    expect(await refusal(await w.call('owner', 'POST', A, await tap(w, idOf(200))))).toEqual(created(idOf(200)));
    put(w.raw, 'answer_receipts', { answer: idOf(200), project: P, state: 'not-recorded', commit: null, reason: 'The item had moved on.', at: '2026-12-03T10:05:30.000Z' });
    w.issue(idOf(201), 'v2-tap');
    expect(await refusal(await w.call('owner', 'POST', A, await tap(w, idOf(201))))).toEqual(created(idOf(201)));
  });
});

describe('POST /api/answers, an on session\'s until', () => {
  it('an on session past its until is ended', async () => {
    const at = await answersWorld('on', { now: '2026-12-03T22:02:00.001Z' });
    at.issue(idOf(200), 'v2-tap');
    expect(await refusal(await at.call('owner', 'POST', A, await tap(at, idOf(200))))).toEqual(word(409, 'ended'));

    const before = await answersWorld('on', { now: '2026-12-03T21:59:59Z' });
    before.issue(idOf(200), 'v2-tap');
    expect(await refusal(await before.call('owner', 'POST', A, await tap(before, idOf(200))))).toEqual(created(idOf(200)));
  });
});

describe('POST /api/answers, CHECK_OFF missing', () => {
  it('CHECK_OFF missing: an off session\'s answer is refused mode', async () => {
    const w = await answersWorld('off');
    w.issue(idOf(200), 'v2-tap');
    expect(await refusal(await w.call('owner', 'POST', A, await tap(w, idOf(200)), { CHECK_OFF: undefined }))).toEqual(word(422, 'mode'));
    expect(usedAt(w, idOf(200))).toBeNull();
  });
});
