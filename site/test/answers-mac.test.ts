import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { madeUpKey } from '../../format/test-p256.ts';
import type { MadeUpKey } from '../../format/test-p256.ts';
import { fakeBin, runZsh, testCopy } from '../../mac/courier/harness.ts';
import { RECEIPTS_BODY_MAX, getMacAnswers, postMacReceipts } from '../src/answer-routes.ts';
import { d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { AnswerRow, SessionRow, SwitchRow } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import type { Settings } from '../src/settings.ts';
import type { SlotContext } from '../src/slots/types.ts';
import { HOST, P, flipByte, idOf, put } from './answer-chains.ts';
import { MODES, answersWorld } from './answers-world.ts';

const GET = '/mac/answers';
const RECEIPTS = '/mac/answer-receipts';
const ANSWER_KEYS = ['id', 'session', 'item', 'kind', 'choice', 'text', 'day', 'rev', 'builtFrom', 'signature'];
const SESSION_KEYS = ['id', 'mode', 'key', 'publicKey', 'from', 'until', 'authenticatorData', 'clientDataJSON', 'signature', 'deviceKey', 'deviceSignature', 'switch', 'switchFrom'];
const COMMIT = 'c'.repeat(40);
const utf8 = (s: string): number => new TextEncoder().encode(s).length;

type World = Awaited<ReturnType<typeof answersWorld>>;
type Mode = (typeof MODES)[number];
type Served = { answers: Record<string, unknown>[]; sessions: Record<string, unknown>[] };

// The real courier, its check run on each body as written to a file.
const dir = mkdtempSync(join(tmpdir(), 'wideawake-answers-mac-'));
const home = join(dir, 'home');
mkdirSync(home);
const courier = testCopy(join(import.meta.dirname, '..', '..', 'mac', 'courier', 'courier'), join(dir, 'bin'));
const fakes = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let counter = 0;
function courierCheck(kind: 'answers' | 'outcome', text: string): string {
  const file = join(dir, `f${counter++}.json`);
  writeFileSync(file, text);
  const r = runZsh(courier, ['--check', file, '--kind', kind], { path: fakes, home, cwd: dir });
  return `${r.code} ${r.out.trimEnd()}`;
}

async function reply(r: Response) {
  return { status: r.status, type: r.headers.get('Content-Type'), text: await r.text() };
}
const word = (status: number, error: string) => ({ status, type: 'application/json', text: JSON.stringify({ error }) });
const marked = (n: number) => ({ status: 200, type: 'application/json', text: JSON.stringify({ marked: n }) });

/** An honest answer under `s`, kept in the store. */
async function kept(w: World, id: string, s: { session: SessionRow; sessionKey: MadeUpKey } = w, pre: Partial<AnswerRow> = {}): Promise<AnswerRow> {
  const a = await w.chains.answer(id, s.session, s.sessionKey, pre);
  put(w.raw, 'answers', a);
  return a;
}

/** A second started session in `mode`, kept in the store; an off one under its own switch when the world has none. */
async function another(w: World, mode: Mode, id: string, switchId = idOf(7)): Promise<{ session: SessionRow; sessionKey: MadeUpKey; sw: SwitchRow | null }> {
  if (mode === 'on') {
    const made = await w.chains.onSession(id);
    put(w.raw, 'sessions', made.row);
    return { session: made.row, sessionKey: made.sessionKey, sw: null };
  }
  let sw = w.sw;
  let device = w.device;
  if (sw === null || device === null) {
    device = await madeUpKey();
    sw = await w.chains.offSwitch(switchId, device, { from: '2026-12-03T09:00:00Z' });
    put(w.raw, 'switches', sw);
  }
  const made = await w.chains.offSession(id, sw, device);
  put(w.raw, 'sessions', made.row);
  return { session: made.row, sessionKey: made.sessionKey, sw };
}

/** The answer as the Mac takes it. */
const spoolAnswer = (a: AnswerRow) => ({
  id: a.id, session: a.session, item: a.item, kind: a.kind, choice: a.choice, text: a.text, day: a.day, rev: a.rev, builtFrom: a.builtFrom, signature: a.signature,
});
/** The session as the Mac takes it: on, its own row; off, its switch's assertion and `from`. */
const spoolSession = (s: SessionRow, sw: SwitchRow | null) => ({
  id: s.id,
  mode: s.mode,
  key: s.key,
  publicKey: s.publicKey,
  from: s.from,
  until: s.until,
  authenticatorData: sw === null ? s.authenticatorData : sw.authenticatorData,
  clientDataJSON: sw === null ? s.clientDataJSON : sw.clientDataJSON,
  signature: sw === null ? s.signature : sw.signature,
  deviceKey: s.deviceKey,
  deviceSignature: s.deviceSignature,
  switch: s.switch,
  switchFrom: sw === null ? null : sw.from,
});

async function served(w: World): Promise<{ text: string; body: Served }> {
  const r = await w.call('mac', 'GET', GET);
  expect(r.status).toBe(200);
  expect(r.headers.get('Content-Type')).toBe('application/json');
  const text = await r.text();
  return { text, body: JSON.parse(text) as Served };
}

const receiptRows = (w: World) => w.raw.prepare('SELECT * FROM answer_receipts ORDER BY answer').all();

/** A body text of exactly `bytes` UTF-8 bytes: `head` and a padding of two-byte characters, closed by `"}`. */
function sized(head: string, bytes: number): string {
  const need = bytes - utf8(head + '"}');
  return head + 'é'.repeat(Math.floor(need / 2)) + (need % 2 === 1 ? 'a' : '') + '"}';
}

/** A context whose store, answers and keys throw on any read: what a route reaches with it reads nothing. */
function trapped(project: string | null): SlotContext {
  const trap = new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : () => { throw new Error('the store was read'); }) });
  return { settings: { project } as unknown as Settings, store: trap, answers: trap, now: () => 0, newId: () => '', keys: trap } as unknown as SlotContext;
}

describe.each(MODES)('GET /mac/answers, %s', { timeout: 120_000 }, (mode) => {
  it('the courier takes the body as served', async () => {
    const w = await answersWorld(mode);
    const b = await another(w, mode, idOf(2));
    const a1 = await kept(w, idOf(301));
    const a2 = await kept(w, idOf(302), w, { item: 'q-2' });
    const a3 = await kept(w, idOf(303), b, { item: 'q-3' });
    const { text, body } = await served(w);
    expect(Object.keys(body)).toEqual(['answers', 'sessions']);
    for (const a of body.answers) expect(Object.keys(a)).toEqual(ANSWER_KEYS);
    for (const s of body.sessions) expect(Object.keys(s)).toEqual(SESSION_KEYS);
    expect(body.answers).toEqual([spoolAnswer(a1), spoolAnswer(a2), spoolAnswer(a3)]);
    expect(body.sessions).toEqual([spoolSession(w.session, w.sw), spoolSession(b.session, b.sw)]);
    expect(courierCheck('answers', text)).toBe('0 ok');
  });

  it('every session served is named by an answer, and every answer\'s session is served (O5)', async () => {
    const w = await answersWorld(mode);
    const other: Mode = mode === 'on' ? 'off' : 'on';
    const same = await another(w, mode, idOf(2));
    const cross = await another(w, other, idOf(3));
    const unnamed = await another(w, other, idOf(4), idOf(8));
    const done = await another(w, mode, idOf(9));
    await kept(w, idOf(301));
    await kept(w, idOf(302), same, { item: 'q-2' });
    await kept(w, idOf(303), same, { item: 'q-3' });
    await kept(w, idOf(304), cross, { item: 'q-4', kind: other === 'on' ? 'tap' : 'tap-off' });
    await kept(w, idOf(305), done, { item: 'q-5' });
    await kept(w, idOf(306), cross, { item: 'q-6', kind: other === 'on' ? 'tap' : 'tap-off' });
    put(w.raw, 'answer_receipts', { answer: idOf(303), project: P, state: 'picked-up', commit: null, reason: null, at: '2026-12-03T10:02:00.000Z' });
    put(w.raw, 'answer_receipts', { answer: idOf(305), project: P, state: 'landed', commit: COMMIT, reason: null, at: '2026-12-03T10:02:00.000Z' });
    put(w.raw, 'answer_receipts', { answer: idOf(306), project: P, state: 'not-recorded', commit: null, reason: 'answered', at: '2026-12-03T10:02:00.000Z' });
    const { text, body } = await served(w);
    expect(body.answers.map((a) => a.id)).toEqual([idOf(301), idOf(302), idOf(304)]);
    const sessionIds = body.sessions.map((s) => s.id);
    const named = new Set(body.answers.map((a) => a.session));
    expect(new Set(sessionIds)).toEqual(named);
    expect(sessionIds.length).toBe(named.size);
    expect([...named].sort()).toEqual([w.session.id, same.session.id, cross.session.id].sort());
    expect(sessionIds).not.toContain(unnamed.session.id);
    expect(sessionIds).not.toContain(done.session.id);
    expect(courierCheck('answers', text)).toBe('0 ok');
  });

  it('answers past the budget come on the next call (O1; R7)', async () => {
    const w = await answersWorld(mode);
    const ids = Array.from({ length: 25 }, (_, i) => idOf(500 + i));
    for (const [i, id] of ids.entries()) await kept(w, id, w, { item: `q-${i + 1}` });
    // One call's signature budget is 16: the session 1, the switch 1 off, then 1 an answer: 15 rows on, 14 off.
    const n = mode === 'on' ? 15 : 14;
    const first = (await served(w)).body;
    expect(first.answers.map((a) => a.id)).toEqual(ids.slice(0, n));
    expect(first.sessions.map((s) => s.id)).toEqual([w.session.id]);
    const picked = { receipts: ids.slice(0, n).map((id) => ({ id, state: 'picked-up', commit: null, reason: null })) };
    expect(await reply(await w.call('mac', 'POST', RECEIPTS, picked))).toEqual(marked(n));
    const second = (await served(w)).body;
    expect(second.answers.map((a) => a.id)).toEqual(ids.slice(n));
    expect(second.sessions.map((s) => s.id)).toEqual([w.session.id]);
  });

  it('the Mac\'s routes take the Mac\'s key only, under MAC_ROUTES', async () => {
    const w = await answersWorld(mode);
    await kept(w, idOf(301));
    const body = { receipts: [{ id: idOf(301), state: 'picked-up', commit: null, reason: null }] };
    const routes: [string, string][] = [['GET', GET], ['POST', RECEIPTS]];
    for (const [method, path] of routes) {
      expect((await w.call('owner', method, path, body)).status, `owner ${path}`).toBe(403);
      expect((await w.call('sam', method, path, body)).status, `sam ${path}`).toBe(403);
      expect((await w.call('mac', method, path, body, { MAC_ROUTES: undefined })).status, `MAC_ROUTES missing ${path}`).toBe(403);
      expect((await w.call('mac', method, path, body, { MAC_ROUTES: 'off' })).status, `MAC_ROUTES off ${path}`).toBe(403);
      expect((await w.call('mac', method, path, body, { ANSWERS: undefined })).status, `ANSWERS missing ${path}`).toBe(404);
      expect(w.newTables(), `ANSWERS missing ${path}`).toEqual([]);
    }
    expect(receiptRows(w)).toEqual([]);
  });
});

describe('GET /mac/answers, an off session', { timeout: 120_000 }, () => {
  it('an off session carries its switch\'s assertion and from', async () => {
    const w = await answersWorld('off');
    await kept(w, idOf(301));
    const sw = w.sw as SwitchRow;
    const { body } = await served(w);
    expect(body.sessions.length).toBe(1);
    const s = body.sessions[0]!;
    expect(s.authenticatorData).toBe(sw.authenticatorData);
    expect(s.clientDataJSON).toBe(sw.clientDataJSON);
    expect(s.signature).toBe(sw.signature);
    expect(s.switchFrom).toBe(sw.from);
    expect(s.until).toBe('-');
    expect(s.switch).toBe(sw.id);
    expect(s.deviceKey).toBe(w.session.deviceKey);
    expect(s.deviceSignature).toBe(w.session.deviceSignature);
  });

  it('an off session whose switch does not verify is left out with its answers', async () => {
    const w = await answersWorld('off');
    await kept(w, idOf(301));
    const sw = w.sw as SwitchRow;
    w.raw.prepare('UPDATE switches SET signature = ? WHERE id = ?').run(flipByte(String(sw.signature)), sw.id);
    const { text, body } = await served(w);
    expect(body).toEqual({ answers: [], sessions: [] });
    expect(courierCheck('answers', text)).toBe('0 ok');
  });

  it('an off session whose switch reads as null at serving is left out with its answers (direct)', async () => {
    const w = await answersWorld('off');
    const a = await w.chains.answer(idOf(301), w.session, w.sessionKey);
    const ctx = {
      settings: { project: P } as unknown as Settings,
      answers: {
        ready: async () => ({ answers: [a], sessions: [w.session] }),
        switchOf: async () => null,
      },
      now: () => Date.parse('2026-12-03T10:05:00Z'),
    } as unknown as SlotContext;
    const r = await getMacAnswers(new Request(`https://${HOST}${GET}`, { method: 'GET' }), ctx);
    expect(await reply(r)).toEqual({ status: 200, type: 'application/json', text: JSON.stringify({ answers: [], sessions: [] }) });
  });
});

describe('GET /mac/answers, on', { timeout: 120_000 }, () => {
  it('a body at the courier\'s limits', async () => {
    const w = await answersWorld('on');
    for (let i = 0; i < 20; i++) await kept(w, idOf(600 + i), w, { item: `q-${i + 1}`, text: '中'.repeat(8000) });
    // A first call warms the cache (the signature budget reaches 15 rows a call); the second serves all 20.
    await served(w);
    const { text, body } = await served(w);
    expect(body.answers.length).toBe(20);
    expect(body.answers.every((a) => a.text === '中'.repeat(8000))).toBe(true);
    expect(utf8(text)).toBeLessThan(1_048_576);
    expect(courierCheck('answers', text)).toBe('0 ok');
  });
});

describe.each(MODES)('POST /mac/answer-receipts, %s', (mode) => {
  it('receipts: a receipts body is taken as written', async () => {
    const w = await answersWorld(mode);
    for (const id of [idOf(301), idOf(302), idOf(303)]) await kept(w, id);
    const text = JSON.stringify({
      receipts: [
        { id: idOf(301), state: 'picked-up', commit: null, reason: null },
        { id: idOf(302), state: 'landed', commit: COMMIT, reason: null },
        { id: idOf(303), state: 'not-recorded', commit: null, reason: 'answered' },
      ],
    });
    expect(await reply(await w.call('mac', 'POST', RECEIPTS, text))).toEqual(marked(3));
    const at = '2026-12-03T10:05:00.000Z';
    expect(receiptRows(w)).toEqual([
      { answer: idOf(301), project: P, state: 'picked-up', landed_commit: null, reason: null, at },
      { answer: idOf(302), project: P, state: 'landed', landed_commit: COMMIT, reason: null, at },
      { answer: idOf(303), project: P, state: 'not-recorded', landed_commit: null, reason: 'answered', at },
    ]);
  });

  it('receipts: landed with no earlier row is stored', async () => {
    const w = await answersWorld(mode);
    await kept(w, idOf(301));
    const body = { receipts: [{ id: idOf(301), state: 'landed', commit: COMMIT, reason: null }] };
    expect(await reply(await w.call('mac', 'POST', RECEIPTS, body))).toEqual(marked(1));
    const store = d1AnswerStore(w.db, reverifier(w.db, w.chains.trust, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw }));
    const yours = await store.yours(P, 50);
    expect(yours.map((a) => [a.id, a.receipt])).toEqual([[idOf(301), { answer: idOf(301), state: 'landed', commit: COMMIT, reason: null, at: '2026-12-03T10:05:00.000Z' }]]);
  });

  it('receipts: a landed after a not-recorded is dropped', async () => {
    const w = await answersWorld(mode);
    await kept(w, idOf(301));
    const refused = { receipts: [{ id: idOf(301), state: 'not-recorded', commit: null, reason: 'answered' }] };
    expect(await reply(await w.call('mac', 'POST', RECEIPTS, refused))).toEqual(marked(1));
    const landed = { receipts: [{ id: idOf(301), state: 'landed', commit: COMMIT, reason: null }] };
    expect(await reply(await w.call('mac', 'POST', RECEIPTS, landed))).toEqual(marked(0));
    expect(receiptRows(w)).toEqual([{ answer: idOf(301), project: P, state: 'not-recorded', landed_commit: null, reason: 'answered', at: '2026-12-03T10:05:00.000Z' }]);
  });

  it('receipts refuse a misshapen body (key material: the shape check alone refuses it; see the note)', async () => {
    const w = await answersWorld(mode);
    await kept(w, idOf(301));
    const good = { id: idOf(301), state: 'picked-up', commit: null, reason: null };
    expect(await reply(await w.call('mac', 'POST', RECEIPTS, { receipts: Array.from({ length: 200 }, () => good) }))).toEqual(marked(1));
    w.raw.exec('DELETE FROM answer_receipts');
    const bodies: [string, unknown][] = [
      ['not JSON', '{'],
      ['an array', '[]'],
      ['an empty object', {}],
      ['a key beside receipts', { receipts: [good], other: 1 }],
      ['receipts not an array', { receipts: good }],
      ['0 receipts', { receipts: [] }],
      ['201 receipts', { receipts: Array.from({ length: 201 }, () => good) }],
      ['a null receipt', { receipts: [null] }],
      ['a fifth key', { receipts: [{ ...good, at: '2026-12-03T10:05:00.000Z' }] }],
      ['no reason', { receipts: [{ id: good.id, state: good.state, commit: null }] }],
      ['an id of 25 characters', { receipts: [{ ...good, id: idOf(301).slice(1) }] }],
      ['an unknown state', { receipts: [{ ...good, state: 'kept' }] }],
      ['landed with no commit', { receipts: [{ id: idOf(301), state: 'landed', commit: null, reason: null }] }],
      ['picked-up with a reason', { receipts: [{ ...good, reason: 'answered' }] }],
      ['a reason of A', { receipts: [{ id: idOf(301), state: 'not-recorded', commit: null, reason: 'A' }] }],
      ['one good and one bad', { receipts: [good, { ...good, state: 'landed' }] }],
      ['key material beside it', { receipts: [good], d: 'x' }],
      ['key material inside', { receipts: [{ ...good, d: 'x' }] }],
    ];
    for (const [name, body] of bodies) expect(await reply(await w.call('mac', 'POST', RECEIPTS, body)), name).toEqual({ status: 400, type: 'application/json', text: JSON.stringify({ error: 'Bad request' }) });
    expect(receiptRows(w)).toEqual([]);
  });

  it('refuses a receipts body over the cap with too-large, before any read', async () => {
    const w = await answersWorld(mode);
    await kept(w, idOf(301));
    const head = `{"receipts":[{"id":"${idOf(301)}","state":"picked-up","commit":null,"reason":null}],"pad":"`;
    const over = sized(head, RECEIPTS_BODY_MAX + 1);
    expect(utf8(over)).toBe(RECEIPTS_BODY_MAX + 1);
    expect(await reply(await w.call('mac', 'POST', RECEIPTS, over))).toEqual(word(413, 'too-large'));
    expect(w.log).toEqual([]);
    expect(receiptRows(w)).toEqual([]);
  });

  it('a receipts body exactly at the cap reaches the shape check', async () => {
    const w = await answersWorld(mode);
    await kept(w, idOf(301));
    const head = `{"receipts":[{"id":"${idOf(301)}","state":"picked-up","commit":null,"reason":null}],"pad":"`;
    const at = sized(head, RECEIPTS_BODY_MAX);
    expect(utf8(at)).toBe(RECEIPTS_BODY_MAX);
    expect((await w.call('mac', 'POST', RECEIPTS, at)).status).toBe(400);
    expect(receiptRows(w)).toEqual([]);
  });
});

describe('the Mac\'s routes with no project', () => {
  it('GET answers nothing and receipts mark none, reading nothing', async () => {
    const get = new Request(`https://${HOST}${GET}`, { method: 'GET' });
    expect(await reply(await getMacAnswers(get, trapped(null)))).toEqual({ status: 200, type: 'application/json', text: JSON.stringify({ answers: [], sessions: [] }) });
    const body = JSON.stringify({ receipts: [{ id: idOf(301), state: 'picked-up', commit: null, reason: null }] });
    const post = new Request(`https://${HOST}${RECEIPTS}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    expect(await reply(await postMacReceipts(post, trapped(null)))).toEqual(marked(0));
  });
});
