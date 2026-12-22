// @vitest-environment happy-dom
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { runItemHash, runNextHash } from '../public/app/model.js';
import { CONFIRM_THIS, beginDraw, isOpenView, openView, renderConfirm, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { useMotion } from '../public/app/motion.js';
import { answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import type { FakeOpts } from './fake-answering.ts';


const T0 = new Date('2026-12-02T22:00:00Z');
const SESSION = { session: 's-open', mode: 'on' as const, until: '2026-12-02T23:30:00Z' };
const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};

/** The exact display with its items edited, as a state. */
function stateWith(edit: (d: any) => void, over: Record<string, unknown> = {}) {
  const d = structuredClone(exampleDisplayV2) as any;
  edit(d);
  return answeringState({ display: d, ...over });
}
/** The same display with these items held (Not now); the run puts them last. */
const heldState = (...ids: string[]) => answeringState({ chat: true, holds: ids });

// The display's all-groups order is v2-confirm, v2-tap (alpha), v2-session, v2-check (beta), v2-bare (loose).
describe('runNextHash', () => {
  const s = answeringState();

  it('gives the card after it in the group run', () => {
    expect(runNextHash(s, '#/run/alpha/v2-confirm', 'v2-confirm')).toBe('#/run/alpha/v2-tap');
    expect(runNextHash(s, '#/run/beta/v2-session', 'v2-session')).toBe('#/run/beta/v2-check');
  });
  it('goes across groups under #/run/<item>', () => {
    expect(runNextHash(s, '#/run/v2-confirm', 'v2-confirm')).toBe('#/run/v2-tap');
    expect(runNextHash(s, '#/run/v2-tap', 'v2-tap')).toBe('#/run/v2-session');
    expect(runNextHash(s, '#/run/v2-check', 'v2-check')).toBe('#/run/v2-bare');
  });
  it('puts held cards last', () => {
    const held = heldState('v2-tap');
    expect(runNextHash(held, '#/run/v2-confirm', 'v2-confirm')).toBe('#/run/v2-session');
    expect(runNextHash(held, '#/run/v2-bare', 'v2-bare')).toBe('#/run/v2-tap');
    expect(runNextHash(held, '#/run/v2-tap', 'v2-tap')).toBe('#/run/%23end');
  });
  it("gives '#end' after the last card, keeping the group", () => {
    expect(runNextHash(s, '#/run/alpha/v2-tap', 'v2-tap')).toBe('#/run/alpha/%23end');
    expect(runNextHash(s, '#/run/v2-bare', 'v2-bare')).toBe('#/run/%23end');
    expect(runNextHash(s, '#/run/%23loose/v2-bare', 'v2-bare')).toBe('#/run/%23loose/%23end');
  });
  it('is null for a hash that is not a run hash', () => {
    expect(runNextHash(s, '#/item/v2-confirm', 'v2-confirm')).toBeNull();
    expect(runNextHash(s, '#/', 'v2-confirm')).toBeNull();
    expect(runNextHash(s, '#/confirm/v2-confirm/proposed', 'v2-confirm')).toBeNull();
  });
  it('is null for an item that is not in the order', () => {
    expect(runNextHash(s, '#/run/alpha/v2-confirm', 'gone-item')).toBeNull();
    expect(runNextHash(s, '#/run/alpha/v2-confirm', 'v2-session')).toBeNull();
  });
});

describe('runItemHash', () => {
  const s = answeringState();

  it('gives the item\'s own run hash, keeping the group prefix', () => {
    expect(runItemHash(s, '#/run/alpha/v2-confirm', 'v2-tap')).toBe('#/run/alpha/v2-tap');
    expect(runItemHash(s, '#/run/v2-confirm', 'v2-session')).toBe('#/run/v2-session');
    expect(runItemHash(s, '#/run/%23loose/%23end', 'v2-bare')).toBe('#/run/%23loose/v2-bare');
  });
  it('is null for an item outside that run\'s order', () => {
    expect(runItemHash(s, '#/run/alpha/v2-confirm', 'v2-session')).toBeNull();
    expect(runItemHash(s, '#/run/v2-confirm', 'gone-item')).toBeNull();
  });
  it('is null for a hash that is not a run hash', () => {
    expect(runItemHash(s, '#/item/v2-tap', 'v2-tap')).toBeNull();
    expect(runItemHash(s, '#/list', 'v2-tap')).toBeNull();
  });
});

const addedL: [EventTarget, string, any][] = [];
beforeEach(() => {
  const w = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
    if (t === 'hashchange') addedL.push([window, t, l]);
    w(t, l, o);
  }) as any);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetCardState();
  useMotion(null);
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  for (const [tg, t, l] of addedL.splice(0)) tg.removeEventListener(t, l);
  resetCardState();
  setVisibility('visible');
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const button = (node: Element, label: string) => [...node.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement | undefined;
const btn = (node: Element, label: string) => {
  const b = button(node, label);
  expect(b, 'the button ' + label).toBeDefined();
  return b as HTMLButtonElement;
};
const press = (b: Element) => click(b, () => {});
const CONFIRM_HASH = '#/confirm/v2-confirm/proposed';

/** A give that settles when the test says so. */
function gate() {
  let open!: (v: unknown) => void;
  const promise = new Promise((resolve) => (open = resolve));
  return { promise, open: () => open({ ok: true }) };
}

/** Plugs a fresh fake, draws the confirm screen straight into the page, and lets the asks come. */
async function screen(o: FakeOpts = {}, from: string | null = null, state: any = answeringState()) {
  const f = await fakeDeps(o);
  useAnswering(f.deps);
  if (from !== null) openView(state, 'v2-confirm', { key: 'item', from });
  const node = renderConfirm(state, 'v2-confirm', 'proposed', {}) as HTMLElement;
  app().replaceChildren(node);
  await flush();
  return { ...f, node };
}

/** Presses Confirm after the guard and waits until the give is in flight. */
async function pressConfirm(a: Awaited<ReturnType<typeof screen>>) {
  await advance(600);
  location.hash = CONFIRM_HASH;
  press(btn(a.node, CONFIRM_THIS));
  await vi.waitFor(() => expect(a.log).toContain('give:proposed'));
}

describe('the confirm screen advances', () => {
  it('success from a run card goes to the card after it in the order at give time', async () => {
    const g = gate();
    const a = await screen({ gives: [g.promise] }, '#/run/v2-confirm');
    await pressConfirm(a);
    // A refresh reorders the run while give waits: the held card now goes last.
    beginDraw(heldState('v2-tap'));
    g.open();
    await vi.waitFor(() => expect(location.hash).toBe('#/run/v2-session'));
  });

  it('item gone from the order at give time goes to v.from', async () => {
    const g = gate();
    const a = await screen({ gives: [g.promise] }, '#/run/alpha/v2-confirm');
    await pressConfirm(a);
    beginDraw(stateWith((d) => (d.items = d.items.filter((i: any) => i.id !== 'v2-confirm'))));
    g.open();
    await vi.waitFor(() => expect(location.hash).toBe('#/run/alpha/v2-confirm'));
  });

  it('last card goes to #end', async () => {
    const state = stateWith((d) => (d.items = d.items.filter((i: any) => i.id !== 'v2-tap')));
    const a = await screen({}, '#/run/alpha/v2-confirm', state);
    beginDraw(state);
    await pressConfirm(a);
    await vi.waitFor(() => expect(location.hash).toBe('#/run/alpha/%23end'));
  });

  it('a sheet still goes back to the sheet', async () => {
    const g = gate();
    const a = await screen({ gives: [g.promise] }, '#/item/v2-confirm');
    await pressConfirm(a);
    g.open();
    await vi.waitFor(() => expect(location.hash).toBe('#/item/v2-confirm'));
  });

  it('the move holds only while he is on the screen', async () => {
    const g = gate();
    const a = await screen({ gives: [g.promise] }, '#/run/v2-confirm');
    await pressConfirm(a);
    location.hash = '#/list';
    g.open();
    await advance(0);
    await advance(600);
    expect(a.log).toContain('give:proposed');
    expect(location.hash).toBe('#/list');
  });

  it('after a session end the give-time state is the new one, not the old visit\'s', async () => {
    // Visit 1 under a session, drawn from a run card with the old order.
    const first = await screen({ current: SESSION }, '#/run/v2-confirm', answeringState());
    const old = openView(answeringState(), 'v2-confirm', { key: 'confirm:v2-confirm/proposed', from: null });
    expect(isOpenView(old)).toBe(true);
    // The session ends and the page draws a state with answering off: the old view is dropped.
    first.setCurrent(null);
    beginDraw(answeringState({ answering: null }));
    expect(isOpenView(old)).toBe(false);
    // A new visit opens from a run card under a state in which the held card goes last.
    const next = heldState('v2-tap');
    beginDraw(next);
    const opened = openView(next, 'v2-confirm', { key: 'item', from: '#/run/v2-confirm' });
    expect(opened).not.toBe(old);
    const node = renderConfirm(next, 'v2-confirm', 'proposed', {}) as HTMLElement;
    app().replaceChildren(node);
    await flush();
    await advance(600);
    location.hash = CONFIRM_HASH;
    press(btn(node, CONFIRM_THIS));
    await vi.waitFor(() => expect(first.log).toContain('give:proposed'));
    await vi.waitFor(() => expect(location.hash).toBe('#/run/v2-session'));
  });
});
