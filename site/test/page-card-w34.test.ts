// @vitest-environment happy-dom
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { resetCardState, useAnswering, w34 } from '../public/app/view-confirm.js';
import { ANSWERING_ON, answeringState, fakeDeps } from './fake-answering.ts';


const LINE = 'Key this dashboard trusts: abcdefghijklmnopqrst (from 2026-12-01)';
// On Settings the day is drawn as the page draws days (ruled, item 14).
const SETTINGS_LINE = 'Key this dashboard trusts: abcdefghijklmnopqrst (from 1 Dec 2026)';
const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const keyRows = () => [...app().querySelectorAll('[data-setting="key"]')];

// The router adds listeners to the window and the document on each load; take them away after each test.
const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
let realWindowAdd: typeof window.addEventListener;
let realDocAdd: typeof document.addEventListener;

beforeEach(() => {
  resetCardState();
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
  realWindowAdd = window.addEventListener.bind(window);
  realDocAdd = document.addEventListener.bind(document);
  vi.spyOn(window, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
    if (t === 'hashchange') added.push([window, t, l]);
    realWindowAdd(t, l, o);
  }) as any);
  vi.spyOn(document, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
    if (l !== undefined && t === 'visibilitychange') added.push([document, t, l]);
    realDocAdd(t, l, o);
  }) as any);
});
afterEach(() => {
  resetCardState();
  vi.restoreAllMocks();
  for (const [target, t, l] of added.splice(0)) target.removeEventListener(t, l);
});

/** Plugs a fresh fake and loads the page on a hash through the real router and the real card slot. */
async function page(hash: string, state: any) {
  const f = await fakeDeps({});
  useAnswering(f.deps);
  if (hash === '') history.replaceState(null, '', location.pathname + location.search);
  else location.hash = hash;
  const handle = await load((async (url: string) => ok(url === '/api/state' ? state : {})) as any, undefined, SLOTS.map((s) => (s === holdSlot ? {} : s)));
  await flush();
  return { ...f, handle };
}

const withKey = (trustedKey: unknown, over: Record<string, unknown> = {}) => answeringState({ answering: { ...ANSWERING_ON, trustedKey }, ...over });

describe("W34's words", () => {
  it('W34 as the design gives it, filled as given', () => {
    expect(w34('abcdefghijklmnopqrst', '2026-12-01')).toBe(LINE);
    expect(w34('zzzzzzzzzzzzzzzzzzzz', '2027-01-31')).toBe('Key this dashboard trusts: zzzzzzzzzzzzzzzzzzzz (from 2027-01-31)');
  });
});

describe('W34 on Settings', () => {
  it('W34 on Settings, exactly: on #/settings, one row of the Answering group, not a link', async () => {
    await page('#/settings', answeringState());
    expect(keyRows()).toHaveLength(1);
    const row = keyRows()[0]!;
    expect(row.classList.contains('role-row')).toBe(true);
    expect(row.closest('a')).toBeNull();
    expect(row.textContent).toBe(SETTINGS_LINE);
    expect(row.closest('.card.rows')).not.toBeNull();
  });
  it('W34 not on Home, with no hash at all', async () => {
    await page('', answeringState());
    expect(location.hash).toBe('');
    expect(keyRows()).toHaveLength(0);
    expect(app().textContent).not.toContain('Key this dashboard trusts');
  });
});

describe('W34 only on Settings', () => {
  for (const hash of ['#/', '#/list', '#/item/v2-confirm', '#/run', '#/confirm/v2-confirm/proposed', '#/nonsense']) {
    it(`only on Settings: no key line on ${hash}`, async () => {
      await page(hash, answeringState());
      expect(keyRows()).toHaveLength(0);
      expect(app().textContent).not.toContain('Key this dashboard trusts');
    });
  }
});

describe('R11: the line is the state\'s one key, and nothing else', () => {
  it('R11: two states with different fingerprints draw each its own, and nothing else is added', async () => {
    await page('#/settings', withKey({ fingerprint: 'bcdefghijklmnopqrstu', from: '2026-11-30' }));
    expect(keyRows()).toHaveLength(1);
    expect(keyRows()[0]!.textContent).toBe('Key this dashboard trusts: bcdefghijklmnopqrstu (from 30 Nov 2026)');
    expect([...keyRows()[0]!.querySelectorAll('*')].map((e) => e.className)).toEqual(['row-label', 'row-value']);
    document.body.replaceChildren(document.createElement('main'));
    document.body.firstElementChild!.id = 'app';
    await page('#/settings', withKey({ fingerprint: 'zyxwvutsrqponmlkjihg'.replace(/[0189]/g, 'a'), from: '2027-02-03' }));
    expect(keyRows()[0]!.textContent).toBe('Key this dashboard trusts: zyxwvutsrqponmlkjihg (from 3 Feb 2027)');
    expect(app().textContent).not.toContain('bcdefghijklmnopqrstu');
  });
});

describe('no line while off or misshapen', () => {
  const none: [string, () => any][] = [
    ['answering null', () => answeringState({ answering: null })],
    ['answering missing', () => answeringState({ answering: undefined })],
    ['answering an array', () => answeringState({ answering: [] })],
    ['answering a string', () => answeringState({ answering: 'on' })],
    ['me missing', () => answeringState({ me: undefined })],
    ['another reader', () => answeringState({ me: { label: 'Me', owner: false } })],
    ['trustedKey missing', () => answeringState({ answering: { mode: 'on', switchFrom: null, offOffered: false } })],
    ['trustedKey null', () => withKey(null)],
    ['trustedKey a string', () => withKey('abcdefghijklmnopqrst')],
    ['a fingerprint in upper case', () => withKey({ fingerprint: 'ABCDEFGHIJKLMNOPQRST', from: '2026-12-01' })],
    ['a fingerprint of 19 characters', () => withKey({ fingerprint: 'abcdefghijklmnopqrs', from: '2026-12-01' })],
    ['a fingerprint of 21 characters', () => withKey({ fingerprint: 'abcdefghijklmnopqrstu', from: '2026-12-01' })],
    ['a fingerprint holding 1', () => withKey({ fingerprint: 'abcdefghijklmnopqrs1', from: '2026-12-01' })],
    ['a fingerprint a number', () => withKey({ fingerprint: 5, from: '2026-12-01' })],
    ['a fingerprint missing', () => withKey({ from: '2026-12-01' })],
    ['from 2026-12-1', () => withKey({ fingerprint: 'abcdefghijklmnopqrst', from: '2026-12-1' })],
    ['from yesterday', () => withKey({ fingerprint: 'abcdefghijklmnopqrst', from: 'yesterday' })],
    ['from missing', () => withKey({ fingerprint: 'abcdefghijklmnopqrst' })],
    ['from with a trailing line', () => withKey({ fingerprint: 'abcdefghijklmnopqrst', from: '2026-12-01\nx' })],
    ['a fingerprint with a trailing line', () => withKey({ fingerprint: 'abcdefghijklmnopqrst\n', from: '2026-12-01' })],
  ];
  for (const [name, make] of none) {
    it(`no line: ${name}`, async () => {
      await page('#/settings', make());
      expect(keyRows()).toHaveLength(0);
      expect(app().textContent).not.toContain('Key this dashboard trusts');
    });
  }
});

describe('drawn with a version-1 display too', () => {
  it('drawn with a version-1 display too', async () => {
    await page('#/settings', answeringState({ display: { ...structuredClone(exampleDisplayV2), format: 1 } }));
    expect(keyRows()[0]!.textContent).toBe(SETTINGS_LINE);
  });
});
