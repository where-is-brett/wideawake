import { describe, expect, it } from 'vitest';
import { ANSWER_KINDS } from '../../format/contract.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { ANSWER_BODY_MAX, postAnswer } from '../src/answer-routes.ts';
import type { Settings } from '../src/settings.ts';
import type { SlotContext } from '../src/slots/types.ts';
import { HOST, P, idOf } from './answer-chains.ts';
import { MODES, answersWorld } from './answers-world.ts';

const A = '/api/answers';
const KEYS = ['id', 'item', 'kind', 'choice', 'text', 'rev', 'session', 'signature'];
const utf8 = (s: string): number => new TextEncoder().encode(s).length;

type World = Awaited<ReturnType<typeof answersWorld>>;

/** What a refused answer must leave as it was: the answers kept, and the issued ids marked used. */
function written(w: World) {
  const n = (sql: string) => (w.raw.prepare(sql).get() as { n: number }).n;
  return { answers: n('SELECT COUNT(*) AS n FROM answers'), used: n('SELECT COUNT(*) AS n FROM issued WHERE used_at IS NOT NULL') };
}

async function refusal(r: Response) {
  return { status: r.status, type: r.headers.get('Content-Type'), text: await r.text() };
}
const word = (status: number, error: string) => ({ status, type: 'application/json', text: JSON.stringify({ error }) });

/** A context whose store, answers and keys throw on any read: what a route reaches with it reads nothing. */
function trapped(project: string | null): SlotContext {
  const trap = new Proxy({}, { get: (_t, k) => (k === 'then' ? undefined : () => { throw new Error('the store was read'); }) });
  return { settings: { project } as unknown as Settings, store: trap, answers: trap, now: () => 0, newId: () => '', keys: trap } as unknown as SlotContext;
}
const post = (body: string, headers: Record<string, string> = {}) =>
  new Request(`https://${HOST}${A}`, { method: 'POST', headers: { Origin: `https://${HOST}`, 'Content-Type': 'application/json', ...headers }, body });

/** The body text of `answer` with its text padded with two-byte characters, so its UTF-8 length is exactly `bytes`. */
function padded(answer: Record<string, unknown>, bytes: number): string {
  const need = bytes - utf8(JSON.stringify({ answer: { ...answer, text: '' } }));
  return JSON.stringify({ answer: { ...answer, text: 'é'.repeat(Math.floor(need / 2)) + (need % 2 === 1 ? 'a' : '') } });
}

describe.each(MODES)('POST /api/answers, %s', (mode) => {
  const kindOf = (k: 'tap' | 'confirmed') => (mode === 'on' ? k : `${k}-off`);

  it('refuses a body over the cap with too-large, before any read', async () => {
    const w = await answersWorld(mode);
    const id = idOf(200);
    w.issue(id, 'v2-tap');
    const good = (await w.signed(id, 'v2-tap', 'proposed', 'No, email only.')).answer;
    const over = padded(good, ANSWER_BODY_MAX + 1);
    expect(utf8(over)).toBe(ANSWER_BODY_MAX + 1);
    expect(over.length).toBeLessThan(ANSWER_BODY_MAX);
    expect(await refusal(await w.call('owner', 'POST', A, over))).toEqual(word(413, 'too-large'));
    expect(w.log).toEqual([]);
    expect(await refusal(await postAnswer(post(over, { 'Content-Length': '10' }), trapped(P)))).toEqual(word(413, 'too-large'));
    expect(await refusal(await postAnswer(post(JSON.stringify({ answer: good }), { 'Content-Length': String(ANSWER_BODY_MAX + 1) }), trapped(P)))).toEqual(word(413, 'too-large'));
    expect(written(w)).toEqual({ answers: 0, used: 0 });
  });

  it('a body exactly at the cap reaches the shape check', async () => {
    const w = await answersWorld(mode);
    const head = '{"answer":null,"pad":"';
    const need = ANSWER_BODY_MAX - utf8(head + '"}');
    const at = head + 'é'.repeat(Math.floor(need / 2)) + (need % 2 === 1 ? 'a' : '') + '"}';
    expect(utf8(at)).toBe(ANSWER_BODY_MAX);
    expect((await w.call('owner', 'POST', A, at)).status).toBe(400);
  });

  it('refuses a body that is not exactly one answer', async () => {
    const w = await answersWorld(mode);
    const id = idOf(200);
    w.issue(id, 'v2-tap');
    const good = (await w.signed(id, 'v2-tap', 'proposed', 'No, email only.')).answer;
    const rev = String(good.rev);
    expect(rev.toUpperCase()).not.toBe(rev);
    const without = (k: string) => {
      const a: Record<string, unknown> = { ...good };
      delete a[k];
      return { answer: a };
    };
    const bodies: [string, unknown][] = [
      ['not JSON', '{'],
      ['an array', '[]'],
      ['an empty object', {}],
      ['a null answer', { answer: null }],
      ['a ninth key', { answer: { ...good, ninth: 'x' } }],
      ['a key beside the answer', { answer: good, other: 1 }],
      ...KEYS.map((k): [string, unknown] => [`no ${k}`, without(k)]),
      ['an id of 25 characters', { answer: { ...good, id: String(good.id).slice(1) } }],
      ['kind session', { answer: { ...good, kind: 'session' } }],
      ['choice other', { answer: { ...good, choice: 'other' } }],
      ['an empty text', { answer: { ...good, text: '' } }],
      ['a text of 8001', { answer: { ...good, text: 'x'.repeat(8001) } }],
      ['rev in capitals', { answer: { ...good, rev: rev.toUpperCase() } }],
      ['a signature of 85', { answer: { ...good, signature: String(good.signature).slice(1) } }],
    ];
    const before = written(w);
    for (const [name, body] of bodies) expect((await w.call('owner', 'POST', A, body)).status, name).toBe(400);
    expect(written(w)).toEqual(before);
  });

  it('a body with key material is refused 400 and nothing is read (the shape check alone refuses it; see the note)', async () => {
    const w = await answersWorld(mode);
    const id = idOf(200);
    w.issue(id, 'v2-tap');
    const good = (await w.signed(id, 'v2-tap', 'proposed', 'No, email only.')).answer;
    const before = written(w);
    expect((await w.call('owner', 'POST', A, { answer: { ...good, d: 'x' } })).status).toBe(400);
    expect((await w.call('owner', 'POST', A, { answer: good, jwk: { d: 'x' } })).status).toBe(400);
    expect(written(w)).toEqual(before);
  });

  it('answers version with no project, reading nothing', async () => {
    const w = await answersWorld(mode);
    const body = await w.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.');
    expect(await refusal(await postAnswer(post(JSON.stringify(body)), trapped(null)))).toEqual(word(422, 'version'));
  });

  it('not-issued, used', async () => {
    const w = await answersWorld(mode);
    expect(await refusal(await w.call('owner', 'POST', A, await w.signed(idOf(201), 'v2-tap', 'proposed', 'No, email only.')))).toEqual(word(422, 'not-issued'));
    w.issue(idOf(202), 'v2-confirm');
    expect(await refusal(await w.call('owner', 'POST', A, await w.signed(idOf(202), 'v2-tap', 'proposed', 'No, email only.')))).toEqual(word(422, 'not-issued'));
    w.issue(idOf(203), 'v2-tap');
    w.raw.prepare('UPDATE issued SET used_at = ? WHERE answer = ?').run('2026-12-03T10:04:30.000Z', idOf(203));
    expect(await refusal(await w.call('owner', 'POST', A, await w.signed(idOf(203), 'v2-tap', 'proposed', 'No, email only.')))).toEqual(word(409, 'used'));
    expect(written(w)).toEqual({ answers: 0, used: 1 });
  });

  it('version', async () => {
    const v1 = await answersWorld(mode, { display: exampleDisplay });
    v1.issue(idOf(200), 'v2-tap');
    expect(await refusal(await v1.call('owner', 'POST', A, await v1.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.')))).toEqual(word(422, 'version'));
    const none = await answersWorld(mode);
    none.raw.exec('DELETE FROM display_current');
    none.issue(idOf(200), 'v2-tap');
    expect(await refusal(await none.call('owner', 'POST', A, await none.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.')))).toEqual(word(422, 'version'));
  });

  it('rev: an item gone, a changed rev; and a display moved on with the same rev is taken past this check', async () => {
    const gone = await answersWorld(mode, { display: { ...exampleDisplayV2, items: exampleDisplayV2.items.filter((i) => i.id !== 'v2-tap') } });
    gone.issue(idOf(200), 'v2-tap');
    expect(await refusal(await gone.call('owner', 'POST', A, await gone.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.')))).toEqual(word(422, 'rev'));

    const w = await answersWorld(mode);
    w.issue(idOf(201), 'v2-tap');
    expect(await refusal(await w.call('owner', 'POST', A, await w.signed(idOf(201), 'v2-tap', 'proposed', 'No, email only.', { rev: 'ab'.repeat(32) })))).toEqual(word(422, 'rev'));

    const moved = await answersWorld(mode, { display: { ...exampleDisplayV2, built: { commit: 'f'.repeat(40), at: '2026-12-03T09:30:00Z' } } });
    moved.issue(idOf(202), 'v2-tap');
    const r = await refusal(await moved.call('owner', 'POST', A, await moved.signed(idOf(202), 'v2-tap', 'proposed', 'No, email only.')));
    // Past rows 1 to 9, and kept.
    expect(r.status).toBe(201);
  });

  it('barred, kind, text', async () => {
    const items = exampleDisplayV2.items.map((i) =>
      i.id !== 'v2-tap' ? i : { ...i, fields: i.fields.map((f) => (f.name === 'option' ? { ...f, text: 'Yes, ' + '\u{202e}' + 'optional' } : f)) },
    );
    const barred = await answersWorld(mode, { display: { ...exampleDisplayV2, items } });
    barred.issue(idOf(200), 'v2-tap');
    expect(await refusal(await barred.call('owner', 'POST', A, await barred.signed(idOf(200), 'v2-tap', 'proposed', 'No, email only.')))).toEqual(word(422, 'barred'));

    const w = await answersWorld(mode);
    w.issue(idOf(201), 'v2-confirm');
    expect(await refusal(await w.call('owner', 'POST', A, await w.signed(idOf(201), 'v2-confirm', 'proposed', 'Green', { kind: kindOf('tap') })))).toEqual(word(422, 'kind'));
    w.issue(idOf(202), 'v2-session');
    for (const kind of ANSWER_KINDS) {
      expect(await refusal(await w.call('owner', 'POST', A, await w.signed(idOf(202), 'v2-session', 'proposed', 'Yes, for the last step.', { kind }))), kind).toEqual(word(422, 'kind'));
    }
    w.issue(idOf(203), 'v2-tap');
    expect(await refusal(await w.call('owner', 'POST', A, await w.signed(idOf(203), 'v2-tap', 'option', 'Maybe later')))).toEqual(word(422, 'text'));
    expect(await refusal(await w.call('owner', 'POST', A, await w.signed(idOf(203), 'v2-tap', 'proposed', 'Yes, optional')))).toEqual(word(422, 'text'));
    expect(written(w)).toEqual({ answers: 0, used: 0 });
  });

  it('the five routes are 404 and read no table while ANSWERS is off, and 403 for the wrong caller', async () => {
    const w = await answersWorld(mode);
    const reader: [string, string][] = [['POST', '/api/answering/stop'], ['POST', '/api/answers'], ['POST', '/api/answers/held']];
    const mac: [string, string][] = [['GET', '/mac/answers'], ['POST', '/mac/answer-receipts']];
    const offs: [string, Record<string, unknown>][] = [
      ['ANSWERS missing', { ANSWERS: undefined }],
      ['ANSWER_KEY misshapen', { ANSWER_KEY: 'not a key' }],
      ['both settings on', { REGISTRATION: 'on' }],
    ];
    for (const [name, env] of offs) {
      for (const [method, path] of reader) {
        expect((await w.call('owner', method, path, undefined, env)).status, `${name} ${path}`).toBe(404);
        expect(w.newTables(), `${name} ${path}`).toEqual([]);
      }
      for (const [method, path] of mac) {
        expect((await w.call('mac', method, path, undefined, env)).status, `${name} ${path}`).toBe(404);
        expect(w.newTables(), `${name} ${path}`).toEqual([]);
      }
    }
    for (const [method, path] of reader) {
      expect((await w.call('sam', method, path)).status, `sam ${path}`).toBe(403);
      expect((await w.call('mac', method, path)).status, `mac ${path}`).toBe(403);
    }
    for (const [method, path] of mac) expect((await w.call('owner', method, path)).status, `owner ${path}`).toBe(403);
  });
});
