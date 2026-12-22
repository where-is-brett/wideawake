// @vitest-environment happy-dom
// R19: with the mode off, the tap calls neither credentials.get nor credentials.create. The card's own case pins `get` only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOST, P, idOf, put } from './answer-chains.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { plugAnswering, resetCardLines } from '../public/app/answer.js';
import { h } from '../public/app/h.js';
import { noteState, resetVisitKey, useOffStart } from '../public/app/visit-key.js';
import { confirmTap, openView, resetCardState, showFace } from '../public/app/view-confirm.js';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { answeringState } from './fake-answering.ts';
import { sessionWorld } from './session-world.ts';
import { offStarter } from '../public/app/view-switch.js';

const T0 = new Date('2026-12-03T10:00:00Z');
const STATE = { display: { project: { id: P } }, answering: { mode: 'off' } };
const ON = { mode: 'on', switchFrom: null, offOffered: false, trustedKey: { fingerprint: 'abcdefghijklmnopqrst', from: '2026-12-01' } };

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
  // The reset forgets the off starter the page registers at import: it is put back, so the tap goes the whole way.
  useOffStart(offStarter);
  resetCardState();
  resetCardLines();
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

describe('the off tap', () => {
  it('with the mode off, the tap calls neither credentials.get nor credentials.create', async () => {
    const w = await sessionWorld({ env: { ANSWERS: 'on', CHECK_OFF: 'on' } });
    // a genuine used off switch, so the site's current mode is off; no device key is kept in this window
    put(w.raw, 'switches', await w.chains.offSwitch(idOf(900), await madeUpKey()));
    const real = w.fetcherFor('owner');
    const paths: string[] = [];
    vi.stubGlobal('fetch', (path: string, init?: object) => {
      paths.push(path.replace(/^.*\/api\//, '/api/'));
      return real(path, init as never);
    });
    const credentials = fakeCredentials({ hostname: HOST, origin: `https://${HOST}`, key: w.chains.key });
    vi.stubGlobal('navigator', { ...globalThis.navigator, credentials });
    plugAnswering({ give: async () => ({ ok: true as const }) });
    const state = answeringState({ answering: { ...ON, mode: 'off' } });
    const view = openView(state, 'v2-tap', { key: 'item', from: null }) as { line: unknown } | null;
    await flushAll();
    showFace('face');
    vi.setSystemTime(Date.now() + 700);
    let result!: Promise<string>;
    click(document.body, () => {
      result = confirmTap(view as never, 'proposed');
    });
    await result;
    await flushAll();
    // the off begin was made, and the starter was asked and found no key: nothing was posted to start
    expect(paths).toContain('/api/answering/begin');
    expect(paths).not.toContain('/api/answering/start');
    expect(credentials.calls).toEqual([]);
    expect(credentials.calls.filter((c) => c.method === 'get')).toEqual([]);
    expect(credentials.calls.filter((c) => c.method === 'create')).toEqual([]);
  });
});
