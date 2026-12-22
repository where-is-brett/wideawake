// @vitest-environment happy-dom
// Home, its group cards and the list count as the run counts: one rule, the run's.
import { afterEach, describe, expect, it } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { renderHome } from '../public/app/view-home.js';
import { renderList } from '../public/app/view-list.js';
import { useAnswerPhase, useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';
import { ANSWERING_ON, answeringState } from './fake-answering.ts';


const NOW = new Date('2026-12-02T12:00:00Z');
const base = exampleDisplayV2.items[0]!;

/** A made-up display of n items: the first `inAlpha` in group alpha, the rest in beta. */
const displayOf = (n: number, inAlpha = n) => ({
  ...exampleDisplayV2,
  items: Array.from({ length: n }, (_, i) => ({
    ...base,
    id: 'i' + (i + 1),
    group: i < inAlpha ? 'alpha' : 'beta',
    order: i + 1,
    fields: base.fields.map((f) => (f.name === 'question' ? { ...f, text: `Question number ${i + 1}?` } : f)),
  })),
});
const ids = (k: number, from = 1) => Array.from({ length: k }, (_, i) => 'i' + (from + i));
const live = (items: string[]) => items.map((item) => ({ item, at: '2026-12-02T10:00:00Z' }));
const stateOf = (over: Record<string, unknown> = {}) =>
  answeringState({
    answering: ANSWERING_ON,
    receivedAt: '2026-12-02T11:30:00Z',
    display: { ...displayOf(3), built: { ...exampleDisplayV2.built, at: '2026-12-02T11:30:00Z' } },
    ...over,
  });
const withDisplay = (n: number, inAlpha: number, over: Record<string, unknown> = {}) =>
  stateOf({ display: { ...displayOf(n, inAlpha), built: { ...exampleDisplayV2.built, at: '2026-12-02T11:30:00Z' } }, ...over });
const text = (n: Element | null) => n?.textContent ?? '';
const card = (root: ParentNode, g: string) => root.querySelector(`.needs a.group-card[data-group="${g}"]`)!;
const count = (root: ParentNode, g: string) => text(card(root, g).querySelector('.group-count'));
const hero = (root: ParentNode) => ({
  count: text(root.querySelector('.hero-count')),
  num: text(root.querySelector('.hero-num')),
  held: root.querySelector('.hero-held') ? text(root.querySelector('.hero-held')) : null,
  pending: root.querySelector('.hero-pending') ? text(root.querySelector('.hero-pending')) : null,
});

const WIDTH = (window as any).innerWidth;
afterEach(() => {
  (window as any).innerWidth = WIDTH;
  useAnsweredNow(null);
  useAnswerPhase(null);
  useNeedsYou(null);
});

describe('Home counts as the run', () => {
  it('17 items, 2 live, 6 held: Home shows 9 and the held line; the list\'s group count and the group card agree', () => {
    const st = withDisplay(17, 9, { chat: true, holds: ids(6, 10), liveAnswers: live(ids(2)) });
    const root = renderHome(st, NOW);
    expect(hero(root)).toMatchObject({ num: '9', held: '6 not now' });
    expect(count(root, 'alpha')).toBe('7 decisions');
    expect(count(root, 'beta')).toBe('2 decisions · 6 not now');
    const list = renderList(st);
    const counts = (g: string) => text(list.querySelector(`.list-group[data-group="${g}"] .group-count`));
    expect(counts('alpha')).toBe('7');
    expect(counts('beta')).toBe('2 · 6 not now');
  });

  it('P13 in-load: three answered and unsent: 0 decisions and 3 sending, the group card 3 sending, not quiet, no All answered', () => {
    const sent = ids(3);
    useAnsweredNow((x) => sent.includes(x));
    const root = renderHome(stateOf(), NOW);
    expect(hero(root)).toMatchObject({ num: '0', pending: '3 sending' });
    expect(hero(root).count).toContain('0 decisions');
    expect(count(root, 'alpha')).toBe('3 sending');
    expect(root.querySelector('.hero.quiet')).toBeNull();
    expect(root.classList.contains('is-quiet')).toBe(false);
    expect(text(root)).not.toContain('All answered');
  });

  it('P13 after a reload: 3 decisions, not quiet', () => {
    const root = renderHome(stateOf(), NOW);
    expect(hero(root)).toMatchObject({ num: '3', pending: null });
    expect(hero(root).count).toContain('3 decisions');
    expect(root.querySelector('.hero.quiet')).toBeNull();
    expect(text(root)).not.toContain('All answered');
  });

  it('P26: an item dropped from the display while held: Home not quiet, 1 sending; settled, the line goes', () => {
    const st = stateOf({ liveAnswers: live(ids(3)) });
    useAnsweredNow(() => false, () => 1);
    const root = renderHome(st, NOW);
    expect(hero(root)).toMatchObject({ num: '0', pending: '1 sending' });
    expect(root.querySelector('.hero.quiet')).toBeNull();
    expect(root.classList.contains('is-quiet')).toBe(false);
    // The group card ignores away: the card has nothing left and nothing pending.
    expect(count(root, 'alpha')).toBe('All answered');
    useAnsweredNow(() => false, () => 0);
    const settled = renderHome(st, NOW);
    expect(settled.querySelector('.hero-pending')).toBeNull();
    expect(settled.querySelector('.hero.quiet')).not.toBeNull();
  });

  it('P25: another window\'s live answer makes the item answered; Home may be quiet', () => {
    const st = withDisplay(1, 1, { liveAnswers: live(['i1']) });
    useAnsweredNow(() => false);
    const root = renderHome(st, NOW);
    expect(root.querySelector('.hero.quiet')).not.toBeNull();
    expect(root.classList.contains('is-quiet')).toBe(true);
    expect(root.querySelector('.hero-pending')).toBeNull();
  });

  it('H1a: a send with the outcome unknown reads being checked, during and after its rounds', () => {
    useAnsweredNow((x) => x === 'i1' || x === 'i2');
    useAnswerPhase((x) => (x === 'i1' ? 'checking' : 'sending'));
    for (let round = 0; round < 2; round++) {
      const root = renderHome(stateOf(), NOW);
      expect(hero(root).pending).toBe('1 sending · 1 being checked');
      expect(count(root, 'alpha')).toBe('1 decision · 1 sending · 1 being checked');
    }
    useAnsweredNow((x) => x === 'i1');
    const only = renderHome(stateOf(), NOW);
    expect(hero(only).pending).toBe('1 being checked');
    expect(count(only, 'alpha')).toBe('2 decisions · 1 being checked');
  });

  it('P21: the stack has no link, no button and no tab stop, at 375 and 1440', () => {
    useAnsweredNow((x) => x === 'i1');
    for (const width of [375, 1440]) {
      (window as any).innerWidth = width;
      const root = renderHome(stateOf({ display: { ...displayOf(5), built: { ...exampleDisplayV2.built, at: '2026-12-02T11:30:00Z' } } }), NOW);
      const stack = root.querySelector('.stack')!;
      expect(stack.querySelector('a')).toBeNull();
      expect(stack.querySelector('button')).toBeNull();
      expect(stack.querySelector('[tabindex]')).toBeNull();
      expect(root.querySelector('a.open')).toBeNull();
      expect(text(stack.querySelector('.stack-card.first'))).toContain('Question number 2?');
      expect(stack.querySelectorAll('.stack-card').length).toBe(3);
    }
    // min(3, left + held): one left, none held.
    useAnsweredNow((x) => x !== 'i3');
    const one = renderHome(stateOf(), NOW);
    expect(one.querySelectorAll('.stack .stack-card').length).toBe(1);
    expect(text(one.querySelector('.stack .stack-card.first'))).toContain('Question number 3?');
    // Held items count in the size: one left and one not now make two.
    useAnsweredNow((x) => x === 'i2');
    const two = renderHome(stateOf({ chat: true, holds: ['i1'] }), NOW);
    expect(two.querySelectorAll('.stack .stack-card').length).toBe(2);
  });

  it('P22: with nothing left and nothing not now, no Start; Start comes back when an item returns to the count', () => {
    useAnsweredNow(() => true);
    const none = renderHome(stateOf(), NOW);
    expect(hero(none)).toMatchObject({ num: '0', pending: '3 sending' });
    expect(none.querySelector('a.start')).toBeNull();
    expect(none.querySelector('.stack')).toBeNull();
    useAnsweredNow((x) => x !== 'i2');
    const back = renderHome(stateOf(), NOW);
    expect(back.querySelector('a.start')).not.toBeNull();
    expect(hero(back).pending).toBe('2 sending');
  });

  it('I1: nothing left, some not now, nothing pending: Start, not quiet, the held line', () => {
    useAnsweredNow((x) => x !== 'i1');
    const root = renderHome(stateOf({ chat: true, holds: ['i1'] }), NOW);
    expect(hero(root)).toMatchObject({ num: '0', held: '1 not now', pending: '2 sending' });
    const only = renderHome(stateOf({ chat: true, holds: ['i1'], liveAnswers: live(['i2', 'i3']) }), NOW);
    useAnsweredNow(null);
    const held = renderHome(stateOf({ chat: true, holds: ids(3) , liveAnswers: [] }), NOW);
    expect(hero(held)).toMatchObject({ num: '0', held: '3 not now', pending: null });
    for (const r of [only, held]) {
      expect(r.querySelector('a.start')).not.toBeNull();
      expect(r.querySelector('.hero.quiet')).toBeNull();
      expect(r.classList.contains('is-quiet')).toBe(false);
    }
    expect(hero(only)).toMatchObject({ num: '0', held: '1 not now', pending: null });
  });

  it('a group with nothing left, nothing held and nothing pending says All answered; with pending it says the sending words', () => {
    const st = stateOf({ liveAnswers: live(ids(2)), display: { ...displayOf(3, 2), built: { ...exampleDisplayV2.built, at: '2026-12-02T11:30:00Z' } } });
    const root = renderHome(st, NOW);
    expect(count(root, 'alpha')).toBe('All answered');
    expect(count(root, 'beta')).toBe('1 decision');
    useAnsweredNow((x) => x === 'i3');
    const pend = renderHome(st, NOW);
    expect(count(pend, 'alpha')).toBe('All answered');
    expect(count(pend, 'beta')).toBe('1 sending');
    useAnsweredNow((x) => x === 'i1' || x === 'i2');
    const some = renderHome(stateOf({ display: { ...displayOf(3, 2), built: { ...exampleDisplayV2.built, at: '2026-12-02T11:30:00Z' } } }), NOW);
    expect(count(some, 'alpha')).toBe('2 sending');
    expect(text(some.querySelector('.needs'))).toContain('1 decision');
  });

  it('I1: a count of three parts draws each part as its own span, joined by " · " between them', () => {
    useAnsweredNow((x) => x === 'i1');
    const root = renderHome(withDisplay(6, 6, { chat: true, holds: ['i6'] }), NOW);
    expect(count(root, 'alpha')).toBe('4 decisions · 1 not now · 1 sending');
    const el = card(root, 'alpha').querySelector('.group-count')!;
    const nodes = [...el.childNodes].map((n) => (n instanceof Element ? `${n.tagName.toLowerCase()}.${n.className}|${n.textContent}` : `#text|${n.textContent}`));
    expect(nodes).toEqual([
      'span.count-part|4 decisions',
      '#text| · ',
      'span.count-part|1 not now',
      '#text| · ',
      'span.count-part|1 sending',
    ]);
  });

  it('M8: "most blocking first" is drawn only beside Start', () => {
    const withStart = renderHome(stateOf(), NOW);
    expect(withStart.querySelector('a.start')).not.toBeNull();
    expect(text(withStart.querySelector('.hero-sub'))).toBe('most blocking first');
    useAnsweredNow(() => true);
    const none = renderHome(stateOf(), NOW);
    expect(hero(none)).toMatchObject({ num: '0', pending: '3 sending' });
    expect(none.querySelector('a.start')).toBeNull();
    expect(none.querySelector('.hero-sub')).toBeNull();
    expect(text(none)).not.toContain('most blocking first');
  });

  it('k not recorded never exceeds left + held: an item that needs him again and that he has just answered again is not in it', () => {
    useNeedsYou(() => [
      { item: 'i1', at: 1 },
      { item: 'i2', at: 2 },
    ]);
    const st = stateOf();
    const before = renderHome(st, NOW);
    expect(text(before.querySelector('a.run-attention'))).toBe('2 not delivered');
    expect(renderList(st).querySelectorAll('.attention-tag').length).toBe(2);
    useAnsweredNow((x) => x === 'i1');
    const root = renderHome(st, NOW);
    expect(text(root.querySelector('a.run-attention'))).toBe('1 not delivered');
    expect(root.querySelector('a.run-attention')!.getAttribute('href')).toBe('#/run/i2');
    const list = renderList(st);
    expect(list.querySelectorAll('.attention-tag').length).toBe(1);
    expect(list.querySelector('.list-row[data-item="i1"] .attention-tag')).toBeNull();
    expect(list.querySelector('.list-row[data-item="i2"] .attention-tag')).not.toBeNull();
    useAnsweredNow(() => true);
    expect(renderHome(st, NOW).querySelector('a.run-attention')).toBeNull();
    expect(renderList(st).querySelector('.attention-tag')).toBeNull();
  });
});
