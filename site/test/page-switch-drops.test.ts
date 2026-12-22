// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { base64urlEncode, certJson, switchJson } from '../../format/contract.js';
import { madeUpKey, signRaw } from '../../format/test-p256.ts';
import { HOST, P } from './answer-chains.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { ANSWERING_ON, answeringState, preparedFor } from './fake-answering.ts';
import { BEGIN_PATH, USE_PATH, switchWorld } from './fake-switch.ts';
import type { SwitchWorld } from './fake-switch.ts';
import { h } from '../public/app/h.js';

type KeyMod = typeof import('../public/app/visit-key.js');
type SlotMod = typeof import('../public/app/slots/session.js');
type ConfirmMod = typeof import('../public/app/view-confirm.js');

// The same override as the session slot's own tests, for the drops only: every call is the real one.
const ov = vi.hoisted(() => ({ drops: [] as string[] }));
vi.mock('../public/app/visit-key.js', async (original) => {
  const actual = await original<typeof import('../public/app/visit-key.js')>();
  return {
    ...actual,
    VisitKey: Object.freeze({ ...actual.VisitKey, drop: (reason: string) => (ov.drops.push(reason), actual.VisitKey.drop(reason)) }),
  };
});

const T0 = new Date('2026-12-03T10:00:00Z');
const at = (time: string): number => Date.parse(`2026-12-03T${time}Z`);
const STATE = { display: { project: { id: P } }, answering: { mode: 'on', trustedKey: { fingerprint: ANSWERING_ON.trustedKey.fingerprint } } };
const OTHER_FP = 'tsrqponmlkjihgfedcba';

/** happy-dom's Request drops the forbidden Origin header; a browser's own request carries it, so this one puts it back. */
const RealRequest = Request;
class OriginRequest extends RealRequest {
  constructor(input: ConstructorParameters<typeof Request>[0], init?: RequestInit) {
    super(input, init);
    const origin = new Headers(init?.headers).get('Origin');
    if (origin !== null) this.headers.set('Origin', origin);
  }
}

// Each test imports the page's modules afresh, so the session slot registers its checker at load and has seen no state.
let VisitKey: KeyMod['VisitKey'];
let makePost: KeyMod['makePost'];
let noteState: KeyMod['noteState'];
let resetVisitKey: KeyMod['resetVisitKey'];
let useOffStart: KeyMod['useOffStart'];
let pageSha256: KeyMod['pageSha256'];
let PREPARED_MAX_MS: number;
let sessionSlot: SlotMod['slot'];
let dropReason: SlotMod['dropReason'];
let confirmFace: ConfirmMod['confirmFace'];
let confirmTap: ConfirmMod['confirmTap'];
let openView: ConfirmMod['openView'];
let ready: ConfirmMod['ready'];
let resetCardState: ConfirmMod['resetCardState'];
let showFace: ConfirmMod['showFace'];
let takePrepared: ConfirmMod['takePrepared'];
let useAnswering: ConfirmMod['useAnswering'];

const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
beforeEach(async () => {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
  vi.stubGlobal('Request', OriginRequest);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject | null, o?: unknown) => {
      if (fn !== null) added.push([target, type, fn]);
      real(type, fn, o as never);
    });
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  ov.drops.length = 0;
  vi.resetModules();
  const key = await import('../public/app/visit-key.js');
  ({ VisitKey, makePost, noteState, resetVisitKey, useOffStart, pageSha256 } = key);
  PREPARED_MAX_MS = key.PREPARED_MAX_MS;
  const slotMod = await import('../public/app/slots/session.js');
  ({ slot: sessionSlot, dropReason } = slotMod);
  const confirm = await import('../public/app/view-confirm.js');
  ({ confirmFace, confirmTap, openView, ready, resetCardState, showFace, takePrepared, useAnswering } = confirm);
  resetCardState();
  noteState(STATE);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  for (const [target, type, fn] of added.splice(0)) target.removeEventListener(type, fn);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetVisitKey();
  resetCardState();
});

const flush = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};
const credsFor = (w: SwitchWorld) => fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
const utf8 = (s: string) => new TextEncoder().encode(s);

/** The state the Worker gives the owner now. */
async function stateOf(w: SwitchWorld): Promise<any> {
  const res = await w.call('owner', 'GET', '/api/state');
  expect(res.status).toBe(200);
  return res.json();
}

/** A post that records every path and body it is given and goes to the world. */
function postFor(w: SwitchWorld) {
  const real = makePost(w.fetcherFor('owner'));
  const posts: [string, any][] = [];
  const post = (path: string, body: object) => {
    posts.push([path, body]);
    return real(path, body);
  };
  const begins = () => posts.filter(([p]) => p === '/api/answering/begin').length;
  return { post, posts, begins };
}

const answeringWith = (over: Record<string, unknown>) => answeringState({ answering: { ...ANSWERING_ON, ...over } });

describe('P16: the switch is judged by its use', () => {
  it("P16: a session begun between the switch's from and its use is dropped by the page", async () => {
    // the Worker's clock is thirty seconds ahead of the phone's, so the session's from is 10:00:30Z
    const w = await switchWorld({ skewMs: 30_000 });
    const { post } = postFor(w);
    const startOne = async () => {
      const token = await VisitKey.prepare(post);
      expect('error' in token).toBe(false);
      expect(await VisitKey.start(token as object, credsFor(w))).toEqual({});
      expect(VisitKey.current()?.from).toBe('2026-12-03T10:00:30Z');
    };
    sessionSlot.beforeDraw(answeringState() as never);
    await startOne();

    // a use before the session's from does not end it
    sessionSlot.beforeDraw(answeringWith({ switchFrom: '2026-12-03T10:00:00Z', switchAt: '2026-12-03T10:00:29.999Z' }) as never);
    expect(ov.drops).toEqual([]);
    expect(VisitKey.current()).not.toBeNull();

    // a use after the session's from does, though the switch's from came before it: dropped before any screen is drawn
    sessionSlot.beforeDraw(answeringWith({ switchFrom: '2026-12-03T10:00:00Z', switchAt: '2026-12-03T10:01:00.000Z' }) as never);
    expect(ov.drops).toEqual(['switch']);
    expect(VisitKey.current()).toBeNull();

    // a malformed use is dropped too
    sessionSlot.beforeDraw(answeringState() as never);
    await startOne();
    sessionSlot.beforeDraw(answeringWith({ switchFrom: '2026-12-03T10:00:00Z', switchAt: 'garbage' }) as never);
    expect(ov.drops).toEqual(['switch', 'switch']);
    expect(VisitKey.current()).toBeNull();
  });

  /**
   * One row of the Worker's own states: a session begun and started after a second switch's from and before its use, which leaves the mode as it was.
   * The row 'off' has a first switch off used and kept; the row 'on' is a switch on while on.
   */
  it.each(['off', 'on'] as const)('P16, end to end on the Worker\'s state, a switch that leaves the mode as it was: %s', async (mode) => {
    const w = await switchWorld();
    const device = await madeUpKey();
    const deviceKey = base64urlEncode(device.raw65);
    const signed: string[] = [];
    useOffStart(async (cert) => {
      signed.push(cert);
      return { deviceKey, deviceSignature: base64urlEncode(await signRaw(device, utf8(cert))) };
    });
    const creds = credsFor(w);
    const { post, posts } = postFor(w);

    /** A switch begun at the clock now; its `use` makes the assertion over its text. */
    const begun = async () => {
      const res = await w.call('owner', 'POST', BEGIN_PATH, mode === 'off' ? { to: 'off', deviceKey } : { to: 'on' });
      expect(res.status).toBe(201);
      const out = (await res.json()) as { switch: string; from: string };
      const text = mode === 'off' ? switchJson({ switch: out.switch, project: P, to: 'off', deviceKey, from: out.from }) : switchJson({ switch: out.switch, project: P, to: 'on', from: out.from });
      return { ...out, use: async () => w.call('owner', 'POST', USE_PATH, { switch: out.switch, ...(await w.assertionOver(text)) }) };
    };

    if (mode === 'off') {
      // the first switch off: begun and used, so the mode is already off
      const first = await begun();
      expect((await first.use()).status).toBe(204);
    }
    vi.setSystemTime(at('10:01:00'));
    const second = await begun();
    expect(second.from).toBe('2026-12-03T10:01:00Z');

    // a session begun and started after the second switch's from
    vi.setSystemTime(at('10:01:30'));
    const seen = await stateOf(w);
    expect(seen.answering.mode).toBe(mode);
    sessionSlot.beforeDraw(seen);
    const token1 = await VisitKey.prepare(post);
    expect('error' in token1).toBe(false);
    expect(await VisitKey.start(token1 as object, creds)).toEqual({});
    expect(VisitKey.current()).toMatchObject({ mode, from: '2026-12-03T10:01:30Z' });
    // and a second begun row, never started
    vi.setSystemTime(at('10:01:45'));
    const token2 = await VisitKey.prepare(post);
    expect('error' in token2).toBe(false);

    // the second switch is used: the Worker ends the session
    vi.setSystemTime(at('10:02:00'));
    expect((await second.use()).status).toBe(204);
    const ended = w.raw.prepare('SELECT ended_at FROM sessions ORDER BY id').all() as { ended_at: string | null }[];
    expect(ended.length).toBeGreaterThan(0);
    expect(ended.every((r) => r.ended_at !== null)).toBe(true);

    // the page's next state still says the mode it had, so only switchAt can drop the session
    const next = await stateOf(w);
    expect(next.answering).toMatchObject({ mode, switchFrom: '2026-12-03T10:01:00Z' });
    const asked = { creds: creds.calls.length, signed: signed.length };
    posts.length = 0;
    ov.drops.length = 0;
    sessionSlot.beforeDraw(next);
    expect(ov.drops).toEqual(['switch']);
    expect(VisitKey.current()).toBeNull();

    // a start asked afterwards signs nothing and asks for no Face ID
    expect(await VisitKey.start(token2 as object, creds)).toEqual({ error: 'dismissed' });
    await flush(3);
    expect({ creds: creds.calls.length, signed: signed.length }).toEqual(asked);
    expect(posts.map(([path]) => path)).toEqual(['/api/answering/stop']);
    await expect(VisitKey.sign('ab'.repeat(32))).rejects.toThrow();
  });

  it('P16: a state without switchAt behaves as before', () => {
    const GOOD = answeringState();
    const SESSION = { session: 'x', mode: 'on' as const, from: '2026-12-03T10:00:00Z', until: '2026-12-03T22:00:00Z' };
    const FP = ANSWERING_ON.trustedKey.fingerprint;
    const reason = (over: Record<string, unknown>) => dropReason({ ...GOOD, answering: { ...ANSWERING_ON, ...over } }, SESSION, FP);
    expect(reason({ switchFrom: '2026-12-03T10:00:01Z' })).toBe('switch');
    expect(reason({ switchFrom: '2026-12-03T10:00:00Z' })).toBeNull();
    expect(reason({ switchFrom: '2026-12-03T09:59:59Z' })).toBeNull();
    expect(reason({ switchFrom: 'x' })).toBe('switch');
    expect(reason({ switchFrom: 12345 })).toBe('switch');
    expect(reason({ switchFrom: null })).toBeNull();
    // ANSWERING_ON has no switchAt at all, and null is as good as none
    expect('switchAt' in ANSWERING_ON).toBe(false);
    expect(reason({ switchFrom: '2026-12-03T09:59:59Z', switchAt: null })).toBeNull();
    expect(reason({ switchFrom: null, switchAt: null })).toBeNull();
  });

  it("P16: a switchAt exactly equal to the session's from does not end it, and one a millisecond later does", () => {
    const GOOD = answeringState();
    const SESSION = { session: 'x', mode: 'on' as const, from: '2026-12-03T10:00:30Z', until: '2026-12-03T22:00:30Z' };
    const FP = ANSWERING_ON.trustedKey.fingerprint;
    const reason = (over: Record<string, unknown>) => dropReason({ ...GOOD, answering: { ...ANSWERING_ON, ...over } }, SESSION, FP);
    expect(reason({ switchFrom: '2026-12-03T10:00:00Z', switchAt: '2026-12-03T10:00:30.000Z' })).toBeNull();
    expect(reason({ switchFrom: '2026-12-03T10:00:00Z', switchAt: '2026-12-03T10:00:30.001Z' })).toBe('switch');
    // the same edge for the switch's own from
    expect(reason({ switchFrom: '2026-12-03T10:00:30Z', switchAt: null })).toBeNull();
  });
});

describe('the card holds a token the state may refuse', () => {
  /** The tap card of the example display, opened on the real visit key, over a real world; every prepare it asks is recorded. */
  async function card(w: SwitchWorld) {
    const creds = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
    const { post, begins } = postFor(w);
    const prepared: unknown[] = [];
    const visitKey = {
      ...VisitKey,
      prepare: async (p: never) => {
        const r = await VisitKey.prepare(p);
        prepared.push(r);
        return r;
      },
    };
    useAnswering({
      prepareAnswer: async (itemId: string, display: any) => preparedFor(display.items.find((i: { id: string }) => i.id === itemId), 'h') as object,
      visitKey: visitKey as never,
      preparedMaxMs: PREPARED_MAX_MS,
      post,
      sha256: pageSha256,
      credentials: creds,
      give: async () => ({ ok: true }),
    } as never);
    const first = answeringState();
    sessionSlot.beforeDraw(first as never);
    const view = openView(first, 'v2-tap', { key: 'item', from: null }) as any;
    await flush();
    showFace('face');
    await flush();
    return { creds, begins, prepared, view };
  }

  it('P4: a held token that a new state refuses is thrown away, and the next tap acts', async () => {
    const w = await switchWorld();
    const { creds, begins, prepared, view } = await card(w);
    // the card holds a token prepared under the first fingerprint
    expect(begins()).toBe(1);
    expect(prepared).toHaveLength(1);
    expect('error' in (prepared[0] as object)).toBe(false);

    // a state with another trusted key: after its draw the holder is empty, and one new begin is asked for
    sessionSlot.beforeDraw(answeringWith({ trustedKey: { fingerprint: OTHER_FP, from: '2026-12-01' } }) as never);
    expect(takePrepared()).toBeNull();
    await flush();
    expect(begins()).toBe(2);
    expect(prepared).toHaveLength(2);

    // a tap past the guard asks for Face ID once
    vi.setSystemTime(Date.now() + 700);
    let tapped: Promise<string> | undefined;
    click(document.createElement('button'), () => {
      tapped = confirmTap(view, 'proposed');
    });
    expect(creds.calls).toEqual([{ method: 'get', sync: true }]);
    await tapped;
  });

  it('P4: a held token the state still allows is kept', async () => {
    const w = await switchWorld();
    const { begins, prepared } = await card(w);
    expect(begins()).toBe(1);
    sessionSlot.beforeDraw(answeringState({ receivedAt: '2026-12-02T11:31:00Z' }) as never);
    await flush();
    expect(begins()).toBe(1);
    expect(prepared).toHaveLength(1);
    // the holder is as it was: the same token
    expect(takePrepared()).toBe(prepared[0]);
  });

  it('P5: a phone a second behind the switch still prepares', async () => {
    // the Worker's clock is a second ahead of the phone's: the switch's from and use are at 10:00:01
    const w = await switchWorld({ skewMs: 1000 });
    const first = answeringWith({ switchFrom: '2026-12-03T10:00:01Z', switchAt: '2026-12-03T10:00:01.000Z' });
    const { post, begins } = postFor(w);
    const prepared: unknown[] = [];
    const creds = credsFor(w);
    useAnswering({
      prepareAnswer: async (itemId: string, display: any) => preparedFor(display.items.find((i: { id: string }) => i.id === itemId), 'h') as object,
      visitKey: {
        ...VisitKey,
        prepare: async (p: never) => {
          const r = await VisitKey.prepare(p);
          prepared.push(r);
          return r;
        },
      } as never,
      preparedMaxMs: PREPARED_MAX_MS,
      post,
      sha256: pageSha256,
      credentials: creds,
      give: async () => ({ ok: true }),
    } as never);
    const state = answeringState(first);
    sessionSlot.beforeDraw(state as never);
    const view = openView(state, 'v2-tap', { key: 'item', from: null }) as any;
    await flush();
    showFace('face');
    await flush();
    vi.setSystemTime(Date.now() + 700);
    expect(prepared).toHaveLength(1);
    expect(prepared[0]).not.toEqual({ error: 'dismissed' });
    expect('error' in (prepared[0] as object)).toBe(false);
    expect(begins()).toBe(1);
    expect(ready(view)).toBe(true);
    expect(confirmFace(view)).toBe('enabled');
  });
});

describe('P5, for the hostile read', () => {
  it('P5, for the hostile read: the probe skipping switch lets nothing be signed that the Worker would not then refuse', async () => {
    const w = await switchWorld();
    const creds = credsFor(w);
    const { post, posts } = postFor(w);
    // a switch on begun at 10:01:00, a row begun at 10:01:30, the switch used at 10:02:00: the row's from is earlier than the use
    vi.setSystemTime(at('10:01:00'));
    const res = await w.call('owner', 'POST', BEGIN_PATH, { to: 'on' });
    expect(res.status).toBe(201);
    const sw = (await res.json()) as { switch: string; from: string };
    const text = switchJson({ switch: sw.switch, project: P, to: 'on', from: sw.from });

    vi.setSystemTime(at('10:01:30'));
    sessionSlot.beforeDraw(await stateOf(w));
    const token = (await VisitKey.prepare(post)) as { session: string; from: string };
    expect('error' in token).toBe(false);
    expect(token.from).toBe('2026-12-03T10:01:30Z');

    vi.setSystemTime(at('10:02:00'));
    const used = await w.call('owner', 'POST', USE_PATH, { switch: sw.switch, ...(await w.assertionOver(text)) });
    expect(used.status).toBe(204);
    sessionSlot.beforeDraw(await stateOf(w));

    // the start is refused before Face ID is asked, and a stop is posted for the row
    posts.length = 0;
    expect(await VisitKey.start(token, creds)).toEqual({ error: 'dismissed' });
    await flush(3);
    expect(creds.calls).toEqual([]);
    expect(posts).toEqual([['/api/answering/stop', { session: token.session }]]);
    expect(VisitKey.current()).toBeNull();
    const row = w.raw.prepare('SELECT * FROM sessions WHERE id = ?').get(token.session) as Record<string, unknown>;
    expect(row.started_at).toBeNull();
    expect(row.signature).toBeNull();
    expect(row.device_signature).toBeNull();

    // and on the Worker the same row's on start and off start are both refused: the switch's batch ended it
    const publicKey = base64urlEncode((await madeUpKey()).raw65);
    const cert = certJson({ session: token.session, project: P, mode: 'on', publicKey, from: token.from, until: '2026-12-03T22:01:30Z' });
    const onStart = await w.call('owner', 'POST', '/api/answering/start', { session: token.session, publicKey, ...(await w.assertionOver(cert)) });
    expect(onStart.status).toBe(409);
    expect(await onStart.json()).toEqual({ error: 'used' });
    const device = await madeUpKey();
    const deviceSignature = base64urlEncode(await signRaw(device, utf8(cert)));
    const offStart = await w.call('owner', 'POST', '/api/answering/start', { session: token.session, publicKey, deviceKey: base64urlEncode(device.raw65), deviceSignature });
    expect(offStart.status).toBe(409);
    expect(await offStart.json()).toEqual({ error: 'used' });
  });

  it('P5, for the hostile read: a first switch ahead of the phone lets the probe skip, and a second switch used after the begin still stops the start', async () => {
    // the Worker's clock is thirty seconds ahead of the phone's: the first switch's from and use are at 10:00:30, ahead of the phone's 10:00:00
    const w = await switchWorld({ skewMs: 30_000 });
    const creds = credsFor(w);
    const { post, posts } = postFor(w);
    const begin = async () => {
      const res = await w.call('owner', 'POST', BEGIN_PATH, { to: 'on' });
      expect(res.status).toBe(201);
      const sw = (await res.json()) as { switch: string; from: string };
      const text = switchJson({ switch: sw.switch, project: P, to: 'on', from: sw.from });
      return { ...sw, use: async () => w.call('owner', 'POST', USE_PATH, { switch: sw.switch, ...(await w.assertionOver(text)) }) };
    };
    const first = await begin();
    expect(first.from).toBe('2026-12-03T10:00:30Z');
    expect((await first.use()).status).toBe(204);

    // the state carries a switchFrom and switchAt ahead of the phone's clock: only the probe's skip lets prepare begin
    const seen = await stateOf(w);
    expect(Date.parse(seen.answering.switchFrom)).toBeGreaterThan(Date.now());
    expect(Date.parse(seen.answering.switchAt)).toBeGreaterThan(Date.now());
    sessionSlot.beforeDraw(seen);
    const token = (await VisitKey.prepare(post)) as { session: string; from: string };
    expect('error' in token).toBe(false);
    expect(token.from).toBe('2026-12-03T10:00:30Z');

    // a second switch, begun and used after the row's begin: the Worker's batch ends the row
    vi.setSystemTime(at('10:01:00'));
    const second = await begin();
    expect(second.from).toBe('2026-12-03T10:01:30Z');
    vi.setSystemTime(at('10:01:30'));
    expect((await second.use()).status).toBe(204);
    const next = await stateOf(w);
    expect(next.answering.switchAt).toBe('2026-12-03T10:02:00.000Z');
    sessionSlot.beforeDraw(next);

    // the start is refused before Face ID is asked, a stop is posted for the row, and nothing is signed
    posts.length = 0;
    expect(await VisitKey.start(token, creds)).toEqual({ error: 'dismissed' });
    await flush(3);
    expect(creds.calls).toEqual([]);
    expect(posts).toEqual([['/api/answering/stop', { session: token.session }]]);
    expect(VisitKey.current()).toBeNull();
    const row = w.raw.prepare('SELECT * FROM sessions WHERE id = ?').get(token.session) as Record<string, unknown>;
    expect(row.started_at).toBeNull();
    expect(row.signature).toBeNull();
    expect(row.device_signature).toBeNull();

    // and on the Worker the row's start is refused: the second switch's batch ended it
    const publicKey = base64urlEncode((await madeUpKey()).raw65);
    const cert = certJson({ session: token.session, project: P, mode: 'on', publicKey, from: token.from, until: '2026-12-03T22:00:30Z' });
    const onStart = await w.call('owner', 'POST', '/api/answering/start', { session: token.session, publicKey, ...(await w.assertionOver(cert)) });
    expect(onStart.status).toBe(409);
    expect(await onStart.json()).toEqual({ error: 'used' });
  });

  const ROWS: [string, () => unknown][] = [
    ['reader', () => answeringState({ me: { label: 'Me', owner: false } })],
    ['off', () => {
      const s = answeringState();
      delete s.answering;
      return s;
    }],
    ['display', () => answeringState({ display: { ...answeringState().display, format: 3 } })],
    ['switch, a malformed switchFrom', () => answeringWith({ switchFrom: 'garbage' })],
    ['switch, a malformed switchAt', () => answeringWith({ switchFrom: '2026-12-03T09:00:00Z', switchAt: 'garbage' })],
  ];

  it.each(ROWS)('P5: every reason but the switch\'s time still refuses the probe: %s', async (_name, make) => {
    const w = await switchWorld();
    const { post, begins } = postFor(w);
    sessionSlot.beforeDraw(make() as never);
    expect(await VisitKey.prepare(post)).toEqual({ error: 'dismissed' });
    expect(begins()).toBe(0);
    expect(w.raw.prepare('SELECT * FROM sessions').all()).toHaveLength(0);
  });
});
