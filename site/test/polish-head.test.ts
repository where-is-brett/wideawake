// @vitest-environment happy-dom
// Polish: the run's head row (two lines, chevrons, the session slot) and the item sheet's head.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { answeringState } from './fake-answering.ts';
import { renderItem } from '../public/app/view-item.js';
import { renderRun, useNeedsYou } from '../public/app/view-run.js';
import { resetCardState } from '../public/app/view-confirm.js';


const NOW = new Date('2026-12-02T22:00:00Z');
// The order of the whole run: v2-confirm, v2-tap, v2-session, v2-check, v2-bare.
const run = (id: string, over: Record<string, unknown> = {}) => renderRun(answeringState(over), id, null, NOW);
const head = (root: Element) => root.querySelector('header.run-head') as HTMLElement;
const classes = (el: Element) => [...el.children].map((c) => c.className);

beforeEach(() => {
  resetCardState();
  document.body.replaceChildren(document.createElement('main'));
  location.hash = '#/';
});
afterEach(() => {
  useNeedsYou(null);
  resetCardState();
});

describe('the run head', () => {
  it('draws list, count, back, next, then the bar, the slot and the attention control', () => {
    useNeedsYou(() => [{ item: 'v2-check', at: 1 }]);
    const root = run('v2-tap');
    expect(classes(head(root))).toEqual(['run-home', 'run-count', 'run-back', 'run-next', 'run-bar bar-40', 'session-until', 'run-attention']);
  });

  it('draws no attention control when nothing needs him', () => {
    const root = run('v2-tap');
    expect(classes(head(root))).toEqual(['run-home', 'run-count', 'run-back', 'run-next', 'run-bar bar-40', 'session-until']);
  });

  it('keeps the hrefs and the text of the chevrons, each with its word hidden in a vh span', () => {
    const root = run('v2-tap');
    const back = head(root).querySelector('a.run-back') as HTMLElement;
    const next = head(root).querySelector('a.run-next') as HTMLElement;
    expect(back.getAttribute('href')).toBe('#/run/v2-confirm');
    expect(next.getAttribute('href')).toBe('#/run/v2-session');
    expect(back.textContent).toBe('Back');
    expect(next.textContent).toBe('Next');
    expect(back.querySelector('span.vh')!.textContent).toBe('Back');
    expect(next.querySelector('span.vh')!.textContent).toBe('Next');
    expect(head(root).querySelector('a.run-home')!.getAttribute('href')).toBe('#/');
    expect(head(root).querySelector('a.run-home')!.textContent).toBe('Home');
  });

  it('draws a disabled Back as a span with aria-disabled, still holding its word', () => {
    const root = run('v2-confirm');
    const back = head(root).querySelector('.run-back') as HTMLElement;
    expect(back.tagName).toBe('SPAN');
    expect(back.getAttribute('aria-disabled')).toBe('true');
    expect(back.getAttribute('href')).toBeNull();
    expect(back.textContent).toBe('Back');
    expect(back.querySelector('span.vh')!.textContent).toBe('Back');
  });

  it('leaves no run-nav under the card, on a card or at the end', () => {
    expect(run('v2-tap').querySelector('.run-nav')).toBeNull();
    expect(run('#end').querySelector('.run-nav')).toBeNull();
    expect(run('v2-confirm').querySelector('.run-nav')).toBeNull();
  });

  it('draws the slot, empty, before any session', () => {
    const slot = head(run('v2-tap')).querySelector('.session-until') as HTMLElement;
    expect(slot.tagName).toBe('SPAN');
    expect(slot.textContent).toBe('');
    expect(slot.children).toHaveLength(0);
  });

  it('the end screen’s head holds Back to the last card and a disabled Next, in the card’s order', () => {
    const root = run('#end');
    const h = head(root);
    const back = h.querySelector('.run-back') as HTMLElement;
    const next = h.querySelector('.run-next') as HTMLElement;
    expect(back, 'Back').not.toBeNull();
    expect(next, 'Next').not.toBeNull();
    expect(back.tagName).toBe('A');
    expect(back.getAttribute('href')).toBe('#/run/v2-bare');
    expect(back.querySelector('span.vh')!.textContent).toBe('Back');
    expect(next.tagName).toBe('SPAN');
    expect(next.getAttribute('aria-disabled')).toBe('true');
    expect(next.getAttribute('href')).toBeNull();
    expect(next.querySelector('span.vh')!.textContent).toBe('Next');
    expect(classes(h).map((c) => c.split(' ')[0])).toEqual(['run-home', 'run-count', 'run-back', 'run-next', 'run-bar', 'session-until']);
    expect(root.querySelector('a.run-home')).not.toBeNull();
  });
});

describe('an item sheet head', () => {
  const sheetHead = (state: unknown) => (renderItem(state as never, 'v2-tap', NOW) as HTMLElement).querySelector('.sheet-head') as HTMLElement;
  const order = (el: Element) => [...el.children].map((c) => (c.classList.contains('capsule') ? 'capsule' : c.classList.contains('session-until') ? 'slot' : c.classList.contains('menu-more') ? 'more' : c.classList.contains('close') ? 'close' : c.className));

  it('holds the empty slot after the capsule, before More and Close, chat on', () => {
    const el = sheetHead(answeringState({ chat: true }));
    expect(order(el)).toEqual(['capsule', 'slot', 'more', 'close']);
    expect(el.querySelector('.session-until')!.textContent).toBe('');
  });

  it('holds the empty slot after the capsule, before Close, chat off', () => {
    const el = sheetHead(answeringState({ chat: false }));
    expect(order(el)).toEqual(['capsule', 'slot', 'close']);
    expect(el.querySelector('.session-until')!.textContent).toBe('');
  });
});
