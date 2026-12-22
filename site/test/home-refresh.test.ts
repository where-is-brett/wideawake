// @vitest-environment happy-dom
// Home on screen follows the hold in place: the hero and each group card are rewritten, nothing is redrawn.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { MODES, fakeFetch, fakeVisitKey, itemById, signedFor } from './fake-hold.ts';
import { ANSWERING_ON, answeringState } from './fake-answering.ts';
import { useIdbFactory } from '../public/app/device-key.js';
import { holdAnswer, resetHoldState, setCoordinatorForTests, useHold } from '../public/app/answer.js';
import '../public/app/slots/hold.js';
import { answeringChanged } from '../public/app/view-confirm.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { renderHome } from '../public/app/view-home.js';
import * as run from '../public/app/view-run.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const m = MODES[0]!;
const TAP = 'v2-tap';
const OTHER = 'v2-session';

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const text = (n: Element | null) => n?.textContent ?? '';
const stateOf = (items: string[] | null) =>
  answeringState({
    answering: { ...ANSWERING_ON, mode: m.mode },
    display: items === null ? exampleDisplayV2 : { ...exampleDisplayV2, items: items.map((id) => itemById(id)) },
  });
const hero = (root: ParentNode) => ({
  count: text(root.querySelector('.hero-count')),
  num: text(root.querySelector('.hero-num')),
  held: root.querySelector('.hero-held') ? text(root.querySelector('.hero-held')) : null,
  pending: root.querySelector('.hero-pending') ? text(root.querySelector('.hero-pending')) : null,
  start: root.querySelector('a.start') !== null,
});
const counts = (root: ParentNode) =>
  Object.fromEntries([...root.querySelectorAll('.group-card[data-group]')].map((c) => [c.getAttribute('data-group'), text(c.querySelector('.group-count'))]));
/** Home drawn into the page, as the router leaves it. */
const mount = (st: unknown) => {
  const app = document.createElement('main');
  app.id = 'app';
  const root = renderHome(st as never, T0);
  app.append(root);
  document.body.replaceChildren(app);
  return root;
};
const plug = () => {
  net = fakeFetch();
  useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged });
  setCoordinatorForTests('the coordinator');
};
const hold = (item = TAP, n = 1) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetPageMemory();
  resetHoldState();
  location.hash = '#/';
  idb = fakeIdb();
  useIdbFactory(idb.factory as never);
  plug();
});
afterEach(() => {
  (run as any).setHomeRefresh?.(null);
  resetHoldState();
  useHold(null);
  useIdbFactory(null);
  resetPageMemory();
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('Home follows the hold in place', () => {
  it('on Home with 1 sending, a refusal rewrites the hero to 1 decision with no sending line, with no new state and no hash change', async () => {
    const st = stateOf([TAP]);
    const root = mount(st);
    const num = root.querySelector('.hero-num');
    expect(hero(root)).toMatchObject({ num: '1', pending: null, start: true });
    net.answers[0] = { status: 422, body: { error: 'rev' } };
    expect(await hold()).toEqual({ ok: true });
    expect(hero(root)).toMatchObject({ num: '0', pending: '1 sending', start: false });
    expect(hero(root).count).toContain('0 decisions');
    await advance(60_000);
    expect(hero(root)).toMatchObject({ num: '1', pending: null, start: true });
    expect(hero(root).count).toContain('1 decision');
    expect(hero(root).count).not.toContain('1 decisions');
    expect(root.querySelector('.hero-num')).toBe(num);
    expect(location.hash).toBe('#/');
  });

  it('a send settling as sent keeps the figures right in place; a W35 brings the item back to the count and Start back', async () => {
    const st = stateOf([TAP]);
    let root = mount(st);
    expect(await hold()).toEqual({ ok: true });
    expect(hero(root)).toMatchObject({ num: '0', start: false });
    await advance(60_000);
    // Whatever a fresh draw says for this state, the drawn Home says.
    // (Drawing registers the new Home, so the fresh one is the one on screen from here.)
    const old = root;
    root = mount(st);
    // The pending count drops at once on Sent, in place.
    expect(hero(old).pending).toBeNull();
    expect(hero(old).start).toBe(false);
    expect(hero(old).held).toBeNull();
    expect(hero(old).num).toBe('0');
    expect(hero(root).pending).toBeNull();
    // Residual: Home's in-place refresh does not switch to its quiet form; a follow-up piece.
    expect(hero(root).start).toBe(false);
    // A new answer, refused by the site: the item is back in the count, in place, and Start comes back.
    resetHoldState();
    plug();
    root = mount(st);
    expect(hero(root)).toMatchObject({ num: '1', pending: null, start: true });
    net.answers[0] = { status: 422, body: { error: 'rev' } };
    expect(await hold(TAP, 2)).toEqual({ ok: true });
    expect(hero(root)).toMatchObject({ num: '0', pending: '1 sending', start: false });
    await advance(60_000);
    expect(hero(root)).toMatchObject({ num: '1', pending: null, start: true });
    expect(root.querySelector('a.start')?.getAttribute('href')).toBe('#/run');
    expect(root.querySelectorAll('a.start').length).toBe(1);
  });

  it("each group card's count is rewritten in place", async () => {
    const st = stateOf(null);
    const root = mount(st);
    const before = counts(root);
    expect(before.alpha).toBe('2 decisions');
    const card = root.querySelector('.group-card[data-group="alpha"]');
    expect(await hold(TAP, 1)).toEqual({ ok: true });
    expect(counts(root).alpha).toBe('1 decision · 1 sending');
    expect([...card!.querySelectorAll('.group-count > span.count-part')].map(text)).toEqual(['1 decision', '1 sending']);
    expect(counts(root).beta).toBe(before.beta);
    expect(await hold('v2-confirm', 2)).toEqual({ ok: true });
    expect(counts(root).alpha).toBe('2 sending');
    expect(counts(root)).toEqual(counts(renderHome(st, T0)));
    expect(root.querySelector('.group-card[data-group="alpha"]')).toBe(card);
    expect(location.hash).toBe('#/');
  });

  it('M8: "most blocking first" goes with Start and comes back with it, in place, just before it', async () => {
    const st = stateOf([TAP]);
    const root = mount(st);
    const sub = () => root.querySelectorAll('.hero-sub');
    expect(sub().length).toBe(1);
    expect(sub()[0]!.nextElementSibling).toBe(root.querySelector('a.start'));
    net.answers[0] = { status: 422, body: { error: 'rev' } };
    expect(await hold()).toEqual({ ok: true });
    expect(hero(root)).toMatchObject({ num: '0', pending: '1 sending', start: false });
    expect(sub().length).toBe(0);
    await advance(60_000);
    expect(hero(root)).toMatchObject({ num: '1', pending: null, start: true });
    expect(sub().length).toBe(1);
    expect(text(sub()[0]!)).toBe('most blocking first');
    expect(sub()[0]!.nextElementSibling).toBe(root.querySelector('a.start'));
    expect(location.hash).toBe('#/');
  });

  it('with Home not on screen, a hold change changes nothing and throws nothing', async () => {
    const st = stateOf(null);
    const root = mount(st);
    const shown = { hero: hero(root), counts: counts(root) };
    document.body.replaceChildren();
    expect(root.isConnected).toBe(false);
    expect(await hold()).toEqual({ ok: true });
    expect(() => answeringChanged()).not.toThrow();
    await advance(60_000);
    expect({ hero: hero(root), counts: counts(root) }).toEqual(shown);
    expect(location.hash).toBe('#/');
  });

  it('a home refresh that throws does not stop the run count from following', async () => {
    const set = (run as any).setHomeRefresh;
    expect(typeof set).toBe('function');
    set(() => {
      throw new Error('broken');
    });
    const st = stateOf(null);
    const n = exampleDisplayV2.items.length;
    const el = run.renderRun(st, null, OTHER, T0);
    document.body.replaceChildren(el);
    const left = () => text(el.querySelector('.run-count'));
    expect(left()).toBe(`${n} left`);
    expect(await hold()).toEqual({ ok: true });
    expect(left()).toBe(`${n - 1} left`);
  });

  it("in one hold change the run's count is rewritten before Home's refresh runs", async () => {
    const st = stateOf(null);
    const n = exampleDisplayV2.items.length;
    const el = run.renderRun(st, null, OTHER, T0);
    document.body.replaceChildren(el);
    const seen: string[] = [];
    (run as any).setHomeRefresh(() => seen.push(text(el.querySelector('.run-count'))));
    expect(await hold()).toEqual({ ok: true });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toBe(`${n - 1} left`);
  });
});
