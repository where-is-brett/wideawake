// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { answerHash, base64urlEncode, rev } from '../public/app/contract.js';
import { webcryptoSha256 } from '../src/passkey.ts';
import { dayOk } from '../src/answers-store.ts';
import { fakeCredentials } from './fake-authenticator.ts';
import { HOST, idOf } from './answer-chains.ts';
import { offers } from '../public/app/model.js';
import { prepareAnswer, dayShape } from '../public/app/answer.js';
import { VisitKey, makePost, noteState, resetVisitKey, useOffStart } from '../public/app/visit-key.js';
import { sessionWorld } from './session-world.ts';
import type { SessionWorld } from './session-world.ts';

const DISPLAY = exampleDisplayV2;
const PROJECT = DISPLAY.project.id;
const itemOf = (id: string) => DISPLAY.items.find((i) => i.id === id)!;
const STATE = { display: { project: { id: PROJECT } }, answering: { mode: 'on' } };
const T0 = new Date('2026-12-03T10:00:00Z');

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
  vi.stubGlobal('Request', OriginRequest);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  resetVisitKey();
  noteState(STATE);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetVisitKey();
});

/** The world's owner post, with a spy that counts and records each call. */
async function worldPost() {
  const w = await sessionWorld();
  const real = makePost(w.fetcherFor('owner'));
  const post = vi.fn((path: string, body: object) => real(path, body));
  return { w, post };
}
const sha = () => vi.fn(webcryptoSha256);
const issuedRows = (w: SessionWorld) => w.raw.prepare('SELECT * FROM issued ORDER BY answer').all() as unknown as { answer: string; project: string; item: string; day: string; built_from: string }[];

/** A post that gives one answer to every call, and counts them. */
const answers = (status: number, body: unknown) => vi.fn(async (_path: string, _body: object) => ({ status, body }));
const GOOD = { answer: idOf(7), day: '2026-12-03', builtFrom: 'a'.repeat(40), rpId: HOST };

/** The hash the contract gives for one offer of the item, from the issued row. */
async function expectedHash(item: string, kind: string, o: { choice: string; text: string }, row: { answer: string; day: string; built_from: string }) {
  const fields = itemOf(item).fields;
  const r = await rev(PROJECT, item, fields, webcryptoSha256);
  return answerHash({ id: row.answer, project: PROJECT, item, kind, choice: o.choice, text: o.text, day: row.day, rev: r, builtFrom: row.built_from }, webcryptoSha256);
}

describe('fresh ids every call', () => {
  it('two calls for v2-confirm post twice, give two ids, both issued', async () => {
    const { w, post } = await worldPost();
    const a = (await prepareAnswer('v2-confirm', DISPLAY, post, webcryptoSha256)) as { id: string };
    const b = (await prepareAnswer('v2-confirm', DISPLAY, post, webcryptoSha256)) as { id: string };
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['/api/answers/ids', { item: 'v2-confirm' }],
      ['/api/answers/ids', { item: 'v2-confirm' }],
    ]);
    expect(a.id).not.toBe(b.id);
    expect(issuedRows(w).map((r) => r.answer).sort()).toEqual([a.id, b.id].sort());
  });
});

describe("each offered answer's hash, kind included, is the contract's", () => {
  it('v2-confirm: the offers have the keys of offers(item), each hash recomputed, all frozen', async () => {
    const { w, post } = await worldPost();
    const r = (await prepareAnswer('v2-confirm', DISPLAY, post, webcryptoSha256)) as any;
    expect(r.error).toBeUndefined();
    const want = offers(itemOf('v2-confirm'));
    expect(Object.keys(r.offers)).toEqual(want.map((o) => o.key));
    expect(want.length).toBeGreaterThan(1);
    const [row] = issuedRows(w);
    expect(r.id).toBe(row!.answer);
    expect(r).toMatchObject({ project: PROJECT, item: 'v2-confirm', kind: 'confirmed', day: row!.day, builtFrom: row!.built_from });
    expect(r.rev).toBe(await rev(PROJECT, 'v2-confirm', itemOf('v2-confirm').fields, webcryptoSha256));
    for (const o of want) {
      expect(r.offers[o.key]).toEqual({ hash: await expectedHash('v2-confirm', 'confirmed', o, row!), choice: o.choice, text: o.text });
      expect(Object.isFrozen(r.offers[o.key])).toBe(true);
    }
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.offers)).toBe(true);
  });

  it('v2-tap: the kind is tap', async () => {
    const { w, post } = await worldPost();
    const r = (await prepareAnswer('v2-tap', DISPLAY, post, webcryptoSha256)) as any;
    expect(r.kind).toBe('tap');
    const [row] = issuedRows(w);
    for (const o of offers(itemOf('v2-tap'))) expect(r.offers[o.key].hash).toBe(await expectedHash('v2-tap', 'tap', o, row!));
  });
});

describe('Off: the kind carries the mode', () => {
  it('after a noted off, tap gives tap-off and confirm gives confirmed-off, each hash recomputed so', async () => {
    noteState({ answering: { mode: 'off' } });
    for (const [item, kind] of [['v2-tap', 'tap-off'], ['v2-confirm', 'confirmed-off']] as const) {
      const { w, post } = await worldPost();
      const r = (await prepareAnswer(item, DISPLAY, post, webcryptoSha256)) as any;
      expect(r.kind).toBe(kind);
      const [row] = issuedRows(w);
      for (const o of offers(itemOf(item))) expect(r.offers[o.key].hash, `${item} ${o.key}`).toBe(await expectedHash(item, kind, o, row!));
    }
  });

  it('with an off session current, the session mode wins over a noted on: tap-off and confirmed-off', async () => {
    const w = await sessionWorld();
    const ids = makePost(w.fetcherFor('owner'));
    const begin = { session: idOf(5), from: '2026-12-03T10:00:00Z', until: '-', mode: 'off', rpId: HOST };
    // The session's own post is scripted (begin, then start); the ids come from the world's route.
    const scripted = async (path: string) => (path.endsWith('/begin') ? { status: 201, body: begin } : { status: 204, body: null });
    noteState({ answering: { mode: 'off' } });
    const token = await VisitKey.prepare(scripted);
    const deviceKey = base64urlEncode((await madeUpKey()).raw65);
    useOffStart(async () => ({ deviceKey, deviceSignature: 'A'.repeat(86) }));
    const creds = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: await madeUpKey() });
    expect(await VisitKey.start(token as never, creds)).toEqual({});
    expect(VisitKey.current()?.mode).toBe('off');
    noteState({ answering: { mode: 'on' } });
    for (const [item, kind] of [['v2-tap', 'tap-off'], ['v2-confirm', 'confirmed-off']] as const) {
      const r = (await prepareAnswer(item, DISPLAY, ids, webcryptoSha256)) as any;
      expect(r.kind).toBe(kind);
      const row = issuedRows(w).find((x) => x.answer === r.id)!;
      for (const o of offers(itemOf(item))) expect(r.offers[o.key].hash, `${item} ${o.key}`).toBe(await expectedHash(item, kind, o, row));
    }
  });

  it('with an on session current, the session mode wins over a noted off', async () => {
    const w = await sessionWorld();
    const post = makePost(w.fetcherFor('owner'));
    const token = await VisitKey.prepare(post);
    const creds = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
    expect(await VisitKey.start(token as never, creds)).toEqual({});
    expect(VisitKey.current()?.mode).toBe('on');
    noteState({ answering: { mode: 'off' } });
    const r = (await prepareAnswer('v2-tap', DISPLAY, post, webcryptoSha256)) as any;
    expect(r.kind).toBe('tap');
    const row = issuedRows(w)[0]!;
    for (const o of offers(itemOf('v2-tap'))) expect(r.offers[o.key].hash).toBe(await expectedHash('v2-tap', 'tap', o, row));
  });

});

describe('shapes before a hash', () => {
  const withFields = (id: string, fields: { name: string; text: string }[]) => ({ ...DISPLAY, items: DISPLAY.items.map((i) => (i.id === id ? { ...i, fields } : i)) });
  const without = (id: string, name: string) => withFields(id, itemOf(id).fields.filter((f) => f.name !== name));

  const cases: [string, string, unknown, string][] = [
    ['an item not in the display', 'nope', DISPLAY, 'session'],
    ['display.format 1', 'v2-tap', { ...DISPLAY, format: 1 }, 'session'],
    ['display.project missing', 'v2-tap', { ...DISPLAY, project: undefined }, 'session'],
    ['display.project.id not a string', 'v2-tap', { ...DISPLAY, project: { ...DISPLAY.project, id: 5 } }, 'session'],
    ['fields failing checkFieldsV2', 'v2-tap', without('v2-tap', 'why'), 'session'],
    ['v2-session', 'v2-session', DISPLAY, 'session'],
    ['an option with a variation selector', 'v2-confirm', withFields('v2-confirm', itemOf('v2-confirm').fields.map((f) => (f.name === 'option' && f.text === 'Blue' ? { ...f, text: 'Blue\u{FE0F}' } : f))), 'barred'],
  ];
  for (const [name, item, display, error] of cases) {
    it(`${name} gives ${error}, asks nothing and hashes nothing`, async () => {
      const post = answers(201, GOOD);
      const hasher = sha();
      expect(await prepareAnswer(item, display as never, post, hasher)).toEqual({ error });
      expect(post).not.toHaveBeenCalled();
      expect(hasher).not.toHaveBeenCalled();
    });
  }
});

describe("the route's answers", () => {
  const run = async (status: number, body: unknown) => {
    const post = answers(status, body);
    const hasher = sha();
    const r = await prepareAnswer('v2-tap', DISPLAY, post, hasher);
    return { r, post, hasher };
  };

  it('409 live gives live', async () => expect((await run(409, { error: 'live' })).r).toEqual({ error: 'live' }));
  it('422 barred gives barred', async () => expect((await run(422, { error: 'barred' })).r).toEqual({ error: 'barred' }));
  it('422 session gives session', async () => expect((await run(422, { error: 'session' })).r).toEqual({ error: 'session' }));
  it('404 gives gone', async () => expect((await run(404, null)).r).toEqual({ error: 'gone' }));
  it('500 gives site', async () => expect((await run(500, null)).r).toEqual({ error: 'site' }));
  it('a 409 or 422 word not of the shape gives site', async () => {
    expect((await run(409, { error: '<b>' })).r).toEqual({ error: 'site' });
    expect((await run(422, { error: 'x'.repeat(33) })).r).toEqual({ error: 'site' });
    expect((await run(409, {})).r).toEqual({ error: 'site' });
    expect((await run(409, null)).r).toEqual({ error: 'site' });
  });

  const bad: [string, Record<string, unknown>][] = [
    ['an answer that is not an id', { ...GOOD, answer: 'x' }],
    ['a day that is not a real day', { ...GOOD, day: '2026-02-30' }],
    ['a builtFrom of 39 characters', { ...GOOD, builtFrom: 'a'.repeat(39) }],
    ['no rpId', { answer: GOOD.answer, day: GOOD.day, builtFrom: GOOD.builtFrom }],
  ];
  for (const [name, body] of bad) {
    it(`a 201 with ${name} gives site, and nothing is hashed`, async () => {
      const { r, hasher } = await run(201, body);
      expect(r).toEqual({ error: 'site' });
      expect(hasher).not.toHaveBeenCalled();
    });
  }
  it('a 201 that is not an object gives site', async () => expect((await run(201, null)).r).toEqual({ error: 'site' }));

  it('a good 201 gives a prepared answer', async () => {
    const { r, post } = await run(201, GOOD);
    expect(post).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ id: GOOD.answer, item: 'v2-tap', kind: 'tap', day: GOOD.day, builtFrom: GOOD.builtFrom });
  });

  it('a rejected sha256 rejects, and a digest that is not 32 bytes rejects (the contract refuses it before any hex check)', async () => {
    const down = vi.fn(async () => {
      throw new Error('hash down');
    });
    await expect(prepareAnswer('v2-tap', DISPLAY, answers(201, GOOD), down)).rejects.toThrow('hash down');
    const short = vi.fn(async () => new Uint8Array(16));
    await expect(prepareAnswer('v2-tap', DISPLAY, answers(201, GOOD), short)).rejects.toThrow();
    expect(short).toHaveBeenCalledTimes(1);
    const second = vi.fn(async (b: Uint8Array) => (second.mock.calls.length === 1 ? webcryptoSha256(b) : new Uint8Array(16)));
    await expect(prepareAnswer('v2-tap', DISPLAY, answers(201, GOOD), second)).rejects.toThrow();
    expect(second.mock.calls.length).toBeGreaterThan(1);
  });

  it('a rejecting post rejects', async () => {
    const post = vi.fn(async () => {
      throw new Error('down');
    });
    await expect(prepareAnswer('v2-tap', DISPLAY, post, webcryptoSha256)).rejects.toThrow('down');
  });
});

describe("dayShape agrees with the store's dayOk", () => {
  it('over the listed days', () => {
    for (const d of ['2026-12-03', '2000-01-01', '2999-12-31', '1999-12-31', '3000-01-01', '2026-02-29', '2024-02-29', '2026-13-01', '2026-1-01', 'x', 20261203, null]) {
      expect(dayShape(d), String(d)).toBe(dayOk(d));
    }
    expect(dayShape('2026-12-03')).toBe(true);
    expect(dayShape('2026-02-29')).toBe(false);
  });
});
