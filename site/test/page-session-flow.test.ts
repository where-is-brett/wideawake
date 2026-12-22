// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST, P, idOf, put } from './answer-chains.ts';
import { madeUpKey, nodeVerifyRawForTest } from '../../format/test-p256.ts';
import { answerHash, answerMessage, base64urlDecode, base64urlEncode, fingerprint, rev } from '../public/app/contract.js';
import { offers } from '../public/app/model.js';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { AnswerRow } from '../src/answers-store.ts';
import type { D1Like } from '../src/store.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { answeringState } from './fake-answering.ts';
import { sessionWorld } from './session-world.ts';
import type { SessionWorld } from './session-world.ts';
import { W36, confirmTap, openView, resetCardState, showFace, w30 } from '../public/app/view-confirm.js';
import { renderItem } from '../public/app/view-item.js';
import { addCardLines, plugAnswering, resetCardLines } from '../public/app/answer.js';
import { PREPARED_MAX_MS, VisitKey, noteState, pageSha256, resetVisitKey } from '../public/app/visit-key.js';
import { W10_ON, slot as sessionSlot, w8Text } from '../public/app/slots/session.js';
import { h } from '../public/app/h.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The card's engine, with its plug watched: every call goes through to the real one.
vi.mock('../public/app/view-confirm.js', async (original) => {
  const actual = await original<typeof import('../public/app/view-confirm.js')>();
  return { ...actual, useAnswering: vi.fn(actual.useAnswering) };
});
const { useAnswering: plugSpy } = (await import('../public/app/view-confirm.js')) as unknown as { useAnswering: ReturnType<typeof vi.fn> };

const T0 = new Date('2026-12-03T10:00:00Z'); // a whole second: the Worker cuts its time to seconds
const STATE = { display: { project: { id: P } }, answering: { mode: 'on' } };
const ON = { mode: 'on', switchFrom: null, offOffered: false, trustedKey: { fingerprint: 'abcdefghijklmnopqrst', from: '2026-12-01' } };
const HERE = dirname(fileURLToPath(import.meta.url));

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

const flushAll = async () => {
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
  vi.stubGlobal('Request', OriginRequest);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  resetVisitKey();
  resetCardState();
  resetCardLines();
  plugSpy.mockClear();
  noteState(STATE);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  plugAnswering(null);
  resetCardLines();
  resetCardState();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetVisitKey();
});

/** A world, its fetcher recording every path, and the plug over it: globalThis.fetch is the world's owner fetcher. */
async function plugged(o: Parameters<typeof sessionWorld>[0] = {}, give: (s: any) => Promise<any> = async () => ({ ok: true })) {
  const w = await sessionWorld(o);
  const paths: string[] = [];
  const bodies: { path: string; body: Record<string, any> }[] = [];
  const replies: { path: string; status: number; body: unknown }[] = [];
  const real = w.fetcherFor('owner');
  vi.stubGlobal('fetch', (path: string, init?: { body?: string }) => {
    const p = path.replace(/^.*\/api\//, '/api/');
    paths.push(p);
    bodies.push({ path: p, body: init?.body === undefined ? {} : JSON.parse(init.body) });
    return real(path, init as never).then(async (res) => {
      replies.push({ path: p, status: res.status, body: await res.clone().json().catch(() => null) });
      return res;
    });
  });
  const credentials = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
  vi.stubGlobal('navigator', { ...globalThis.navigator, credentials });
  const gave: any[] = [];
  plugAnswering({
    give: async (s: any) => {
      gave.push(s);
      return give(s);
    },
  });
  return { w, paths, bodies, replies, credentials, gave };
}

const rowsOf = (w: SessionWorld, table: string) => w.raw.prepare(`SELECT * FROM ${table} ORDER BY 1`).all() as Record<string, any>[];
const readOnlyDb = (w: SessionWorld) =>
  ({
    prepare: (sql: string) => ({
      bind: (...v: unknown[]) => ({
        sql,
        async run(): Promise<never> {
          throw new Error('this store only reads');
        },
        async all<T>() {
          return { results: w.raw.prepare(sql).all(...(v as never[])) as T[] };
        },
        async first<T>() {
          return (w.raw.prepare(sql).get(...(v as never[])) as T | undefined) ?? null;
        },
      }),
    }),
  }) as unknown as D1Like;

/** Opens the item's sheet and lets its prepare come; the face is shown and the guard passed. */
async function open(state: any, id = 'v2-tap') {
  const view = openView(state, id, { key: 'item', from: null }) as { line: unknown } | null;
  await flushAll();
  showFace('face');
  vi.setSystemTime(Date.now() + 700);
  return view!;
}
const tap = (view: unknown): Promise<string> => {
  let out!: Promise<string>;
  click(document.body, () => {
    out = confirmTap(view as never, 'proposed');
  });
  return out;
};

describe('plugAnswering plugs the real calls', () => {
  it('hands the card the real calls, its own give, and the lines read when called', async () => {
    const w = await sessionWorld();
    const fetchSpy = vi.fn((path: string, init?: object) => w.fetcherFor('owner')(path, init as never));
    vi.stubGlobal('fetch', fetchSpy);
    const credentials = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
    vi.stubGlobal('navigator', { ...globalThis.navigator, credentials });
    const give = async () => ({ ok: true as const });
    const own = { line: h('p', null, 'own'), confirm: false };
    const added = { line: h('p', null, 'added'), confirm: false };
    const refused = { line: h('p', null, 'refused'), confirm: false };
    const ownRefusal = { line: h('p', null, 'own refusal'), confirm: false };
    const hand = { give, lineFor: (item: string) => (item === 'a' ? own : null), lineForRefusal: (item: string, e: string) => (item === 'a' && e === 'x' ? ownRefusal : null), extra: 5 };
    plugAnswering(hand as never);
    expect(plugSpy).toHaveBeenCalledTimes(1);
    const deps = plugSpy.mock.calls[0]![0];
    expect(Object.keys(deps).sort()).toEqual(['credentials', 'give', 'lineFor', 'lineForRefusal', 'post', 'preparedMaxMs', 'prepareAnswer', 'sha256', 'visitKey'].sort());
    expect(deps.prepareAnswer).toBe((await import('../public/app/answer.js')).prepareAnswer);
    expect(deps.visitKey).toBe(VisitKey);
    expect(deps.preparedMaxMs).toBe(PREPARED_MAX_MS);
    expect(deps.sha256).toBe(pageSha256);
    expect(deps.credentials).toBe(credentials);
    expect(deps.give).toBe(give);
    // the post reaches globalThis.fetch
    const res = await deps.post('/api/answers/ids', { item: 'v2-tap' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(201);
    // the hand's line first, then an added source's, read when called
    expect(deps.lineFor('a')).toBe(own);
    expect(deps.lineFor('b')).toBeNull();
    addCardLines({ lineFor: (item) => (item === 'b' || item === 'a' ? added : null) });
    expect(deps.lineFor('a')).toBe(own);
    expect(deps.lineFor('b')).toBe(added);
    expect(deps.lineFor('c')).toBeNull();
    expect(deps.lineForRefusal('a', 'x')).toBe(ownRefusal);
    expect(deps.lineForRefusal('b', 'x')).toBeNull();
    addCardLines({ lineForRefusal: (item, e) => (item === 'b' && e === 'y' ? refused : null) });
    expect(deps.lineForRefusal('b', 'y')).toBe(refused);
    expect(deps.lineForRefusal('b', 'z')).toBeNull();
    // sources keep the order they were added in
    const second = { line: h('p', null, 'second'), confirm: false };
    addCardLines({ lineFor: (item) => (item === 'b' ? second : null) });
    expect(deps.lineFor('b')).toBe(added);
    // plugging null unplugs
    plugAnswering(null);
    expect(plugSpy).toHaveBeenCalledTimes(2);
    expect(plugSpy.mock.calls[1]).toEqual([null]);
  });

  it('a hand with only a give has lines that give null', async () => {
    plugAnswering({ give: async () => ({ ok: true }) });
    const deps = plugSpy.mock.calls[0]![0];
    expect(deps.lineFor('a')).toBeNull();
    expect(deps.lineForRefusal('a', 'x')).toBeNull();
  });
});

describe('nothing is plugged, so every card is Part A\'s', () => {
  it('v2-tap with answering on draws the fixture\'s bar, and no route is asked', () => {
    const fx = JSON.parse(readFileSync(join(HERE, 'part-a-cards.json'), 'utf8')) as Record<string, string>;
    const asked = vi.fn();
    vi.stubGlobal('fetch', asked);
    const state = answeringState({ chat: false, answering: ON });
    const drawn = new XMLSerializer().serializeToString(renderItem(state, 'v2-tap', new Date('2026-12-02T22:00:00Z')));
    const key = 'on-chat-off/item/v2-tap';
    expect(Object.hasOwn(fx, key)).toBe(true);
    expect(drawn).toBe(fx[key]);
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('one tap opens the session and hands on a signed answer that verifies', () => {
  it('asks ids then begin, one Face ID check, start, fresh ids, a verified signature', async () => {
    const { w, paths, credentials, gave } = await plugged();
    const state = answeringState();
    const view = await open(state);
    expect(paths).toEqual(['/api/answers/ids', '/api/answering/begin']);
    expect(rowsOf(w, 'issued')).toHaveLength(1);
    const begun = rowsOf(w, 'sessions');
    expect(begun).toHaveLength(1);
    expect(credentials.calls).toEqual([]);

    const result = await tap(view);
    expect(credentials.calls).toEqual([{ method: 'get', sync: true }]);
    expect(result).toBe('given');
    expect(paths.slice(2)).toEqual(['/api/answering/start', '/api/answers/ids']);
    const issued = rowsOf(w, 'issued');
    expect(issued).toHaveLength(2); // fresh ids per session
    expect(issued[0]!.answer).not.toBe(issued[1]!.answer);
    expect(rowsOf(w, 'sessions')).toHaveLength(1);

    expect(gave).toHaveLength(1);
    const signed = gave[0]!;
    const session = rowsOf(w, 'sessions')[0]!;
    expect(session.started_at).not.toBeNull();
    expect(signed.session).toBe(session.id);
    expect(signed.item).toBe('v2-tap');
    const second = issued.find((r) => r.answer === signed.answer.id)!;
    expect(second).toBeDefined();
    expect(signed.answer.id).toBe(issued[1]!.answer);
    const offer = signed.answer.offers.proposed;
    // kind, rev and text are the state item's own, not only what the signed answer says
    const item = state.display.items.find((i: { id: string }) => i.id === 'v2-tap');
    expect(signed.answer.kind).toBe('tap');
    expect(signed.answer.rev).toBe(await rev(P, 'v2-tap', item.fields, webcryptoSha256));
    expect(offer.text).toBe(offers(item).find((o) => o.key === 'proposed')!.text);
    const expected = await answerHash(
      { id: second.answer, project: second.project, item: second.item, kind: signed.answer.kind, choice: 'proposed', text: offer.text, day: second.day, rev: signed.answer.rev, builtFrom: second.built_from },
      webcryptoSha256,
    );
    expect(offer.hash).toBe(expected);
    expect(await nodeVerifyRawForTest(base64urlDecode(session.public_key)!, base64urlDecode(signed.signature)!, new TextEncoder().encode(answerMessage(session.id, offer.hash)))).toBe(true);

    // R1's chain, end to end: the store's reverifier takes the answer row built from what was handed on
    const row: AnswerRow = {
      id: signed.answer.id,
      project: second.project,
      item: signed.item,
      kind: signed.answer.kind,
      choice: 'proposed',
      text: offer.text,
      rev: signed.answer.rev,
      builtFrom: second.built_from,
      day: second.day,
      session: signed.session,
      signature: signed.signature,
      at: '2026-12-03T10:01:00.000Z',
    };
    const verify = reverifier(readOnlyDb(w), w.chains.trust, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw });
    expect(await verify.chain(row)).toBe(true);
    expect(await verify.chain({ ...row, text: row.text + ' x' })).toBe(false);
  });

  it('W8 shows on the session\'s start, with no router draw', async () => {
    await plugged();
    const state = answeringState();
    expect(sessionSlot.header(state)).toBeNull(); // nothing to show yet; this arms the watcher, as a draw does
    const view = await open(state);
    expect(document.querySelector('.session-head')).toBeNull();
    await tap(view);
    await flushAll();
    const cur = VisitKey.current()!;
    expect(cur).not.toBeNull();
    const head = document.querySelector('#app > .session-head') as HTMLElement;
    expect(head).not.toBeNull();
    expect(head.textContent).toBe(w8Text(cur.until, new Date()));
    expect(head.querySelector('button')).toBeNull();
  });

  it('an ended hand-off drops, prepares again, and the next tap prompts again', async () => {
    location.hash = '#/list';
    const { w, paths, credentials } = await plugged({}, async () => ({ error: 'ended' }));
    const state = answeringState();
    sessionSlot.header(state);
    const view = await open(state);
    await tap(view);
    await flushAll();
    expect(VisitKey.current()).toBeNull();
    expect(document.querySelector('#app > .session-head')!.textContent).toBe(W10_ON);
    // the drop prepared again: a new begin row
    expect(paths.filter((p) => p === '/api/answering/begin')).toHaveLength(2);
    expect(rowsOf(w, 'sessions')).toHaveLength(2);
    showFace('face');
    vi.setSystemTime(Date.now() + 700);
    await tap(view);
    // the next tap prompts again, and in the tap itself
    expect(credentials.calls).toEqual([
      { method: 'get', sync: true },
      { method: 'get', sync: true },
    ]);
    await flushAll();
    expect(paths.filter((p) => p === '/api/answering/begin')).toHaveLength(3);
    expect(rowsOf(w, 'sessions')).toHaveLength(3);
  });

  it('a refused start prepares again, and no begun session is started twice', async () => {
    // the world holds another made-up passkey, so the Face ID check made under the page's key fails the start
    const other = await madeUpKey();
    const entry = { fingerprint: await fingerprint(other.spki, webcryptoSha256), spki: base64urlEncode(other.spki), from: '2026-12-01', until: null };
    const { w, paths, bodies } = await plugged({ env: { ANSWER_KEY: JSON.stringify([entry]) } });
    const state = answeringState();
    const view = await open(state);
    expect(rowsOf(w, 'sessions')).toHaveLength(1);
    const result = await tap(view);
    await flushAll();
    expect(result).toBe('refused');
    expect(view.line).toBe(W36);
    expect(VisitKey.current()).toBeNull();
    expect(paths.filter((p) => p === '/api/answering/begin')).toHaveLength(2); // a new begin row follows
    expect(rowsOf(w, 'sessions')).toHaveLength(2);
    expect(rowsOf(w, 'sessions').filter((r) => r.started_at !== null)).toHaveLength(0);
    const started = bodies.filter((b) => b.path === '/api/answering/start').map((b) => b.body.session);
    expect(started).toHaveLength(1);
    expect(new Set(started).size).toBe(started.length); // no begun session was started twice
  });

  it('a live item draws W30 with no time, when the ids ask finds it', async () => {
    const { w, paths, credentials } = await plugged();
    const { sessionRow, answerRow } = await liveRows(w);
    put(w.raw as never, 'sessions', sessionRow);
    put(w.raw as never, 'answers', answerRow);
    // the state does not know of it: the ids ask finds it live
    const state = answeringState();
    const view = openView(state, 'v2-tap', { key: 'item', from: null }) as { live: unknown } | null;
    await flushAll();
    expect(view).not.toBeNull();
    expect(view!.live).toEqual({ at: null });
    expect(paths[0]).toBe('/api/answers/ids');
    expect(paths.filter((p) => p === '/api/answering/begin')).toHaveLength(1); // the card's own ask at open
    expect(rowsOf(w, 'sessions')).toHaveLength(2); // the live row and the begun row
    const drawn = (renderItem(state, 'v2-tap', new Date(Date.now())) as HTMLElement).textContent!;
    expect(drawn).toContain(w30(null, state.display.vocab.coordinator, new Date()));
    expect(drawn).not.toContain('Confirm');
    expect(credentials.calls).toEqual([]);
  });

  it('a live item the state already holds draws W30 with its time, and no route is asked', async () => {
    const { w, paths } = await plugged();
    const { sessionRow, answerRow } = await liveRows(w);
    put(w.raw as never, 'sessions', sessionRow);
    put(w.raw as never, 'answers', answerRow);
    const at = '2026-12-03T10:00:30Z';
    const state = answeringState({ liveAnswers: [{ item: 'v2-tap', at }] });
    const view = openView(state, 'v2-tap', { key: 'item', from: null }) as { live: unknown } | null;
    await flushAll();
    expect(view!.live).toEqual({ at });
    expect(paths).toEqual([]); // no ids, and no begin
    const drawn = (renderItem(state, 'v2-tap', new Date(Date.now())) as HTMLElement).textContent!;
    expect(drawn).toContain(w30(at, state.display.vocab.coordinator, new Date()));
  });
});

describe('Off', () => {
  it('with the mode off and no device key, the tap asks for no prompt and shows no W36', async () => {
    const { w, paths, replies, credentials } = await plugged({ env: { ANSWERS: 'on', CHECK_OFF: 'on' } });
    // a genuine used off switch, so the site's current mode is off
    put(w.raw, 'switches', await w.chains.offSwitch(idOf(900), await madeUpKey()));
    const state = answeringState({ answering: { ...ON, mode: 'off' } });
    noteState({ ...STATE, answering: { mode: 'off' } });
    const view = await open(state);
    expect(paths).toContain('/api/answers/ids');
    expect(paths).toContain('/api/answering/begin');
    expect(replies.filter((r) => r.path === '/api/answering/begin')).toMatchObject([{ status: 201, body: { mode: 'off' } }]);
    const result = await tap(view);
    await flushAll();
    expect(credentials.calls.filter((c) => c.method === 'get')).toEqual([]);
    expect(paths).not.toContain('/api/answering/start');
    expect(result).toBe('refused'); expect(view.line).toBeNull();
    expect(view.line).not.toBe(W36);
  });
});

/** A session row signed under the world's key, and an answer on it, for the item. */
async function liveRows(w: SessionWorld) {
  const { row, sessionKey } = await w.chains.onSession(idOf(900));
  const answerRow = await w.chains.answer(idOf(901), row, sessionKey, { item: 'v2-tap' });
  return { sessionRow: row, answerRow };
}
