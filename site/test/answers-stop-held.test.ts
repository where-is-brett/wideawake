import { describe, expect, it } from 'vitest';
import type { MadeUpKey } from '../../format/test-p256.ts';
import { HELD_BODY_MAX, STOP_BODY_MAX, postHeld, postStop } from '../src/answer-routes.ts';
import type { AnswerRow } from '../src/answers-store.ts';
import type { Settings } from '../src/settings.ts';
import type { SlotContext } from '../src/slots/types.ts';
import { AT, FROM, HOST, P, UNTIL, idOf, put } from './answer-chains.ts';
import { MODES, answersWorld } from './answers-world.ts';

const STOP = '/api/answering/stop';
const HELD = '/api/answers/held';
const ENDED_AT = '2026-12-03T10:05:00.000Z';
const utf8 = (s: string): number => new TextEncoder().encode(s).length;

type World = Awaited<ReturnType<typeof answersWorld>>;
type Mode = (typeof MODES)[number];

async function reply(r: Response) {
  return { status: r.status, type: r.headers.get('Content-Type'), text: await r.text() };
}
const word = (status: number, error: string) => ({ status, type: 'application/json', text: JSON.stringify({ error }) });
const heldOf = (ids: string[]) => ({ status: 200, type: 'application/json', text: JSON.stringify({ held: ids }) });

/** Every row of the tables a refused or unknown stop must leave as they were. */
const rows = (w: World) => ({
  sessions: w.raw.prepare('SELECT * FROM sessions ORDER BY id').all(),
  switches: w.raw.prepare('SELECT * FROM switches ORDER BY id').all(),
  answers: w.raw.prepare('SELECT * FROM answers ORDER BY id').all(),
});
const endedAt = (w: World, id: string) => (w.raw.prepare('SELECT ended_at FROM sessions WHERE id = ?').get(id) as { ended_at: string | null }).ended_at;

/** A second started session in the world's mode, kept in the store. */
async function another(w: World, mode: Mode, id: string) {
  const made = mode === 'on' ? await w.chains.onSession(id) : await w.chains.offSession(id, w.sw as NonNullable<World['sw']>, w.device as MadeUpKey);
  put(w.raw, 'sessions', made.row);
  return made.row;
}

/** An honest answer under the world's session, kept in the store; `post` changes it after signing. */
async function kept(w: World, id: string, post: Partial<AnswerRow> = {}): Promise<AnswerRow> {
  const a = await w.chains.answer(id, w.session, w.sessionKey, {}, post);
  put(w.raw, 'answers', a);
  return a;
}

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
const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  new Request(`https://${HOST}${path}`, { method: 'POST', headers: { Origin: `https://${HOST}`, 'Content-Type': 'application/json', ...headers }, body });

describe.each(MODES)('POST /api/answering/stop, %s', (mode) => {
  it('stop ends the named session, and its answers are then ended', async () => {
    const w = await answersWorld(mode);
    const other = await another(w, mode, idOf(2));
    const otherBefore = w.raw.prepare('SELECT * FROM sessions WHERE id = ?').get(other.id);
    expect(await reply(await w.call('owner', 'POST', STOP, { session: w.session.id }))).toEqual({ status: 204, type: null, text: '' });
    expect(endedAt(w, w.session.id)).toBe(ENDED_AT);
    w.issue(idOf(200), 'v2-tap');
    const body = await w.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.');
    expect(await reply(await w.call('owner', 'POST', '/api/answers', body))).toEqual(word(409, 'ended'));
    expect(w.raw.prepare('SELECT * FROM sessions WHERE id = ?').get(other.id)).toEqual(otherBefore);
    expect(endedAt(w, other.id)).toBeNull();
  });

  it('stop ends a begun session the page never started', async () => {
    const w = await answersWorld(mode);
    const id = idOf(3);
    put(w.raw, 'sessions', { id, project: P, mode, from: FROM, until: mode === 'on' ? UNTIL : '-', begunAt: AT });
    expect(w.raw.prepare('SELECT started_at, ended_at FROM sessions WHERE id = ?').get(id)).toEqual({ started_at: null, ended_at: null });
    expect(await reply(await w.call('owner', 'POST', STOP, { session: id }))).toEqual({ status: 204, type: null, text: '' });
    expect(endedAt(w, id)).toBe(ENDED_AT);
  });

  it('stop is unsigned: R7, a denial only (key material: the shape check alone refuses it; see the note)', async () => {
    const w = await answersWorld(mode);
    await another(w, mode, idOf(2));
    const before = rows(w);
    expect(await reply(await w.call('owner', 'POST', STOP, { session: idOf(999) }))).toEqual({ status: 204, type: null, text: '' });
    expect(rows(w)).toEqual(before);
    const bodies: [string, unknown][] = [
      ['not JSON', '{'],
      ['an array', '[]'],
      ['an empty object', {}],
      ['a null session', { session: null }],
      ['a number', { session: 5 }],
      ['an id of 25 characters', { session: w.session.id.slice(1) }],
      ['an id in lower case', { session: 'a'.repeat(26) }],
      ['a second key', { session: w.session.id, other: 1 }],
      ['key material beside it', { session: w.session.id, d: 'x' }],
      ['key material inside', { session: { d: 'x' } }],
      ['a jwk', { session: w.session.id, jwk: { d: 'x' } }],
    ];
    for (const [name, body] of bodies) expect((await w.call('owner', 'POST', STOP, body)).status, name).toBe(400);
    expect(rows(w)).toEqual(before);
  });

  it('refuses a stop body over the cap with too-large, before any read', async () => {
    const w = await answersWorld(mode);
    const before = rows(w);
    const over = sized(`{"session":"${w.session.id}","pad":"`, STOP_BODY_MAX + 1);
    expect(utf8(over)).toBe(STOP_BODY_MAX + 1);
    expect(over.length).toBeLessThan(STOP_BODY_MAX);
    expect(await reply(await w.call('owner', 'POST', STOP, over))).toEqual(word(413, 'too-large'));
    expect(w.log).toEqual([]);
    expect(await reply(await postStop(post(STOP, over, { 'Content-Length': '10' }), trapped(P)))).toEqual(word(413, 'too-large'));
    const small = JSON.stringify({ session: w.session.id });
    expect(await reply(await postStop(post(STOP, small, { 'Content-Length': String(STOP_BODY_MAX + 1) }), trapped(P)))).toEqual(word(413, 'too-large'));
    expect(rows(w)).toEqual(before);
    expect(endedAt(w, w.session.id)).toBeNull();
  });

  it('a stop body exactly at the cap reaches the shape check', async () => {
    const w = await answersWorld(mode);
    const at = sized(`{"session":"${w.session.id}","pad":"`, STOP_BODY_MAX);
    expect(utf8(at)).toBe(STOP_BODY_MAX);
    expect((await w.call('owner', 'POST', STOP, at)).status).toBe(400);
    expect(endedAt(w, w.session.id)).toBeNull();
  });
});

describe.each(MODES)('POST /api/answers/held, %s', (mode) => {
  it('held gives the ids it holds after re-verifying each', async () => {
    const w = await answersWorld(mode);
    const [a, b, c] = [idOf(301), idOf(302), idOf(303)];
    for (const id of [a, b, c]) await kept(w, id);
    expect(await reply(await w.call('owner', 'POST', HELD, { ids: [c, idOf(999), a, c, b] }))).toEqual(heldOf([c, a, b]));
  });

  it('the held ask refuses a forged row', async () => {
    const w = await answersWorld(mode);
    await kept(w, idOf(301));
    await kept(w, idOf(302), { text: 'changed' });
    expect(await reply(await w.call('owner', 'POST', HELD, { ids: [idOf(302), idOf(301)] }))).toEqual(heldOf([idOf(301)]));
  });

  it('R7: held past the budget gives no id, never a wrong one', async () => {
    const w = await answersWorld(mode);
    const ids = Array.from({ length: 21 }, (_, i) => idOf(400 + i));
    for (const id of ids) await kept(w, id);
    const asked = [...ids].reverse();
    // The ask is past the call's signature budget (16 here): busy, never a partial list and never a wrong id; the checks done are kept.
    expect(await reply(await w.call('owner', 'POST', HELD, { ids: asked }))).toEqual(word(503, 'busy'));
    let all = await reply(await w.call('owner', 'POST', HELD, { ids: asked }));
    for (let ask = 2; ask < 4 && all.status !== 200; ask++) all = await reply(await w.call('owner', 'POST', HELD, { ids: asked }));
    expect(all.status).toBe(200);
    const first = (JSON.parse(all.text) as { held: string[] }).held;
    expect(first).toHaveLength(21);
    expect(first).toEqual(asked);
    expect(await reply(await w.call('owner', 'POST', HELD, { ids: [asked[20]] }))).toEqual(heldOf([asked[20] as string]));
  });

  it('held refuses 0 or 51 ids, a non-id, and key material (the shape check alone refuses key material; see the note)', async () => {
    const w = await answersWorld(mode);
    await kept(w, idOf(301));
    const fifty = Array.from({ length: 50 }, (_, i) => idOf(500 + i));
    expect((await w.call('owner', 'POST', HELD, { ids: fifty })).status).toBe(200);
    const bodies: [string, unknown][] = [
      ['not JSON', '{'],
      ['an array', '[]'],
      ['an empty object', {}],
      ['no ids', { ids: [] }],
      ['51 ids', { ids: [...fifty, idOf(600)] }],
      ['ids not an array', { ids: idOf(301) }],
      ['an id of 25 characters', { ids: [idOf(301).slice(1)] }],
      ['an id in lower case', { ids: ['a'.repeat(26)] }],
      ['a number', { ids: [idOf(301), 5] }],
      ['a null', { ids: [null] }],
      ['a second key', { ids: [idOf(301)], other: 1 }],
      ['key material beside it', { ids: [idOf(301)], d: 'x' }],
      ['key material inside', { ids: [{ d: 'x' }] }],
      ['a jwk', { ids: [idOf(301)], jwk: { d: 'x' } }],
    ];
    for (const [name, body] of bodies) expect((await w.call('owner', 'POST', HELD, body)).status, name).toBe(400);
  });

  it('refuses a held body over the cap with too-large, before any read', async () => {
    const w = await answersWorld(mode);
    await kept(w, idOf(301));
    const over = sized(`{"ids":["${idOf(301)}"],"pad":"`, HELD_BODY_MAX + 1);
    expect(utf8(over)).toBe(HELD_BODY_MAX + 1);
    expect(over.length).toBeLessThan(HELD_BODY_MAX);
    expect(await reply(await w.call('owner', 'POST', HELD, over))).toEqual(word(413, 'too-large'));
    expect(w.log).toEqual([]);
    expect(await reply(await postHeld(post(HELD, over, { 'Content-Length': '10' }), trapped(P)))).toEqual(word(413, 'too-large'));
    const small = JSON.stringify({ ids: [idOf(301)] });
    expect(await reply(await postHeld(post(HELD, small, { 'Content-Length': String(HELD_BODY_MAX + 1) }), trapped(P)))).toEqual(word(413, 'too-large'));
  });

  it('a held body exactly at the cap reaches the shape check', async () => {
    const w = await answersWorld(mode);
    const at = sized(`{"ids":["${idOf(301)}"],"pad":"`, HELD_BODY_MAX);
    expect(utf8(at)).toBe(HELD_BODY_MAX);
    expect((await w.call('owner', 'POST', HELD, at)).status).toBe(400);
  });
});

describe('with no project', () => {
  it('stop answers 204 and held answers no ids, reading nothing', async () => {
    const stop = await postStop(post(STOP, JSON.stringify({ session: idOf(1) })), trapped(null));
    expect(await reply(stop)).toEqual({ status: 204, type: null, text: '' });
    expect(await reply(await postHeld(post(HELD, JSON.stringify({ ids: [idOf(1)] })), trapped(null)))).toEqual(heldOf([]));
  });
});
