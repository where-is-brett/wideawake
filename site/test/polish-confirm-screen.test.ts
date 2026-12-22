// @vitest-environment happy-dom
// Polish: the confirmation screen. Its order and classes, the declaration, the one status line (A90), the roles,
// and the strip's padding (A24). No test here records an answer by pressing Confirm: answers are given through `confirmTap`.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import type { FakeOpts } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { addCardLines, resetCardLines, resetHoldState } from '../public/app/answer.js';
import { datedRows, itemModel } from '../public/app/model.js';
import { CANCEL, CONFIRM_THIS, W2, W11, W36, answeringChanged, confirmTap, openView, renderConfirm, resetCardState, tapOk, useAnswering, w4, w5 } from '../public/app/view-confirm.js';
import { W37, placeStrip } from '../public/app/view-held.js';
import { renderItem } from '../public/app/view-item.js';


const NOW = new Date('2026-12-02T20:00:00Z');
const ITEM = 'v2-confirm';
const KEY = 'proposed';
const SESSION = { session: 's-open', mode: 'on' as const, until: '2026-12-02T21:30:00Z' };
const GATE = 'Made-up gate words';
const LATER = 'Made-up later words';
const COORDINATOR = exampleDisplayV2.vocab.coordinator;
const ITEM_DATA = exampleDisplayV2.items.find((i) => i.id === ITEM)!;
const AT = ITEM_DATA.answerAt;
const QUESTION = ITEM_DATA.fields.find((f) => f.name === 'question')!.text;
const GROUP = itemModel(exampleDisplayV2 as never, ITEM)!.groupName;

type L = { line: Node; confirm: boolean } | null;
const line = (text: string, confirm: boolean, cls?: string): L => ({ line: h('p', cls === undefined ? null : { class: cls }, text), confirm });

let gate: L = null;
let later: L = null;

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const kids = (node: Element) => [...node.children].map((c) => c.textContent);
const sig = (c: Element) => c.tagName.toLowerCase() + [...c.classList].sort().map((x) => '.' + x).join('');
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  b!.dispatchEvent(new Event('click', { bubbles: true }));
};
const declarationOf = (node: Element) => node.querySelector(':scope > div.declaration') as HTMLElement;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  resetCardState();
  resetCardLines();
  resetHoldState();
  gate = null;
  later = null;
  addCardLines({ lineFor: (item) => (item === ITEM ? gate : null), gate: true });
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  placeStrip(null);
  useAnswering(null);
  resetCardState();
  resetCardLines();
  resetHoldState();
  setVisibility('visible');
  vi.useRealTimers();
});

type Kind = 'item' | 'confirm';

/** Plugs the card, opens its view, draws the screen into the page, and lets the opening asks land and the guard end. */
async function draw(kind: Kind, o: FakeOpts & { state?: any; wait?: boolean } = {}) {
  const { state: given, wait = true, ...opts } = o;
  const f = await fakeDeps({ current: SESSION, lineFor: () => later, ...opts });
  useAnswering(f.deps);
  const state = given ?? answeringState();
  const view = openView(state, ITEM, { key: kind === 'item' ? 'item:' + ITEM : 'confirm:' + ITEM + '/' + KEY, from: null })!;
  expect(view).not.toBeNull();
  const node = (kind === 'item' ? renderItem(state, ITEM, NOW) : renderConfirm(state, ITEM, KEY, null)) as HTMLElement;
  app().replaceChildren(node);
  await flush();
  if (wait) await advance(600);
  return { f, view, node, state };
}

const reset = () => {
  useAnswering(null);
  resetCardState();
};

describe('the screen, top to bottom', () => {
  it('draws the capsule, the question, the label, the chosen answer, the rows, the declaration, Confirm and Cancel, in that order', async () => {
    const s = await draw('confirm');
    const rows = datedRows(ITEM_DATA as never).length;
    expect(rows).toBeGreaterThan(0);
    const sigs = [...s.node.children].map(sig);
    expect(sigs.slice(0, 4)).toEqual(['span.capsule', 'h2.question', 'p.options-title', 'div.answer-chosen.option.selected']);
    expect(sigs.slice(4, 4 + rows)).toEqual(Array.from({ length: rows }, () => 'p.screen-row'));
    expect(sigs.slice(4 + rows)).toHaveLength(3);
    expect(sigs[4 + rows]).toBe('div.declaration');
    expect(s.node.querySelector(':scope > button.confirm-this.role-primary')).not.toBeNull();
    expect(s.node.lastElementChild!.matches('button.role-text[data-role="cancel"]')).toBe(true);
    expect(s.node.querySelector(':scope > .screen-question, :scope > .screen-answer')).toBeNull();
  });

  it('the capsule reads the group\'s name, and the question is the title', async () => {
    const s = await draw('confirm');
    expect(GROUP).toBe('Alpha');
    expect(s.node.firstElementChild!.textContent).toBe(GROUP);
    expect(s.node.querySelector(':scope > h2.question')!.textContent).toBe(QUESTION);
  });

  it('the label is a direct child p.options-title reading "Your answer"', async () => {
    const s = await draw('confirm');
    const label = s.node.querySelector(':scope > p.options-title');
    expect(label).not.toBeNull();
    expect(label!.textContent).toBe('Your answer');
  });

  it('the chosen answer is a div with its tick then the option\'s text, no button and no Recommended pill', async () => {
    const s = await draw('confirm');
    const chosen = s.node.querySelector(':scope > div.answer-chosen')!;
    expect(chosen.textContent).toBe('✓Green');
    expect(chosen.querySelector('span.selected-mark')!.textContent).toBe('✓');
    expect(chosen.querySelector('span.option-text')!.textContent).toBe('Green');
    expect(chosen.querySelector('.pill')).toBeNull();
    expect(chosen.querySelector('button')).toBeNull();
    expect(s.node.querySelector('button.option')).toBeNull();
  });

  it('draws the key\'s own option, not always the first', async () => {
    const f = await fakeDeps({ current: SESSION });
    useAnswering(f.deps);
    const state = answeringState();
    openView(state, ITEM, { key: 'confirm:' + ITEM + '/option-2', from: null });
    const node = renderConfirm(state, ITEM, 'option-2', null) as HTMLElement;
    app().replaceChildren(node);
    await flush();
    expect(node.querySelector(':scope > div.answer-chosen')!.textContent).toBe('✓Black');
  });
});

describe('the declaration', () => {
  it('holds W2, the session line, then W5, as its own children, with a session open', async () => {
    const s = await draw('confirm');
    expect(kids(declarationOf(s.node))).toEqual([W2, w4('on', '10:30'), w5('on', AT, COORDINATOR)]);
  });

  it('holds W2 and W5 only, with the check on and no session', async () => {
    const s = await draw('confirm', { current: null });
    expect(kids(declarationOf(s.node))).toEqual([W2, w5('on', AT, COORDINATOR)]);
  });

  it('holds W4 off between them, with the check off', async () => {
    const s = await draw('confirm', { current: null, state: answeringState({ answering: { ...ANSWERING_ON, mode: 'off' } }) });
    expect(kids(declarationOf(s.node))).toEqual([W2, w4('off', ''), w5('off', AT, COORDINATOR)]);
  });

  it('is above the one status line, which is above Confirm this answer', async () => {
    later = line(LATER, true);
    const s = await draw('confirm');
    const order = [...s.node.children].map((c) => (c.matches('div.declaration') ? 'declaration' : c.textContent === LATER ? 'line' : c.matches('button.confirm-this') ? 'confirm' : ''));
    expect(order.filter((x) => x !== '')).toEqual(['declaration', 'line', 'confirm']);
    expect(order.indexOf('confirm') - order.indexOf('line')).toBe(1);
  });

  it('is drawn in the text colour at 15 px, as the card\'s own CSS says, and is on the screen', async () => {
    const s = await draw('confirm');
    expect(declarationOf(s.node)).not.toBeNull();
    const css = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8');
    const rule = css.match(/(^|\n)\.declaration\s*\{([^}]*)\}/);
    expect(rule, 'the .declaration rule').not.toBeNull();
    expect(rule![2]).toMatch(/font-size:\s*15px/);
    expect(rule![2]).toMatch(/color:\s*var\(--text\)/);
    expect(rule![2]).toMatch(/line-height:\s*1\.35/);
    expect(rule![2]).not.toMatch(/muted/);
  });

  it('is not drawn while W30 is, and nor is W2, a session line or W5', async () => {
    const s = await draw('confirm', { state: answeringState({ liveAnswers: [{ item: ITEM, at: '2026-12-02T19:00:00Z' }] }) });
    expect(s.node.querySelector('.declaration')).toBeNull();
    expect(s.node.textContent).not.toContain(W2);
    expect(s.node.textContent).not.toContain(w4('on', '10:30'));
    expect(s.node.textContent).not.toContain(w5('on', AT, COORDINATOR));
    expect(s.node.querySelectorAll('.live-line')).toHaveLength(1);
    expect(s.node.querySelector('button.confirm-this')).toBeNull();
  });
});

describe('one status line', () => {
  const lines = (node: Element) => [...node.querySelectorAll(':scope > .screen-line')];

  it('draws one line when the opening\'s W36 and a later line are both there', async () => {
    later = line(LATER, true);
    const s = await draw('confirm', { prepareAnswers: [{ error: 'site' }] });
    expect(s.view.line).toBe(W36);
    expect(lines(s.node).map((l) => l.textContent)).toEqual([W36]);
    expect(s.node.textContent).not.toContain(LATER);
  });

  it('draws the gate\'s line alone, and no Confirm, when the chain gives one too', async () => {
    gate = line(GATE, false);
    later = line(LATER, true);
    const s = await draw('confirm');
    expect(lines(s.node).map((l) => l.textContent)).toEqual([GATE]);
    expect(s.node.querySelector('button.confirm-this')).toBeNull();
    expect(s.node.querySelector('[data-role="cancel"]')).not.toBeNull();
  });

  it('draws his tap\'s W11 over the opening\'s later line, as one', async () => {
    later = line(LATER, true);
    const s = await draw('confirm', { gives: [{ error: 'ended' }] });
    expect(await confirmTap(s.view, KEY)).toBe('refused');
    await flush();
    expect(lines(s.node).map((l) => l.textContent)).toEqual([W11]);
  });

  it('keeps the class screen-line on the line, even a later source\'s own, and none of them is a status-line', async () => {
    later = line('Made-up classless words', true);
    const s = await draw('confirm');
    const ls = lines(s.node);
    expect(ls.map((l) => l.textContent)).toEqual(['Made-up classless words']);
    expect(s.node.querySelectorAll('.status-line')).toHaveLength(0);
  });

  it('A90: a held or W37 line first drawn on the bar carries no status-line on the confirmation screen', async () => {
    const shared = line(W37, true, 'tone-neutral');
    later = shared;
    const bar = await draw('item');
    expect(bar.node.querySelectorAll('.status-line').length).toBeGreaterThan(0);
    expect((shared!.line as Element).classList.contains('status-line')).toBe(true);
    reset();
    later = shared;
    const s = await draw('confirm');
    expect(s.node.querySelectorAll('.status-line')).toHaveLength(0);
    expect(s.node.querySelectorAll(':scope > .screen-line')).toHaveLength(1);
    expect(s.node.querySelector(':scope > .screen-line')!.textContent).toBe(W37);
    expect(s.node.querySelector(':scope > .screen-line')!.classList.contains('tone-neutral')).toBe(true);
  });

  it('A90: the same for a gate line first drawn on the bar', async () => {
    const shared = line(GATE, false, 'tone-trouble');
    gate = shared;
    const bar = await draw('item');
    expect(bar.node.querySelectorAll('.status-line').length).toBeGreaterThan(0);
    reset();
    gate = shared;
    const s = await draw('confirm');
    expect(s.node.querySelectorAll('.status-line')).toHaveLength(0);
    expect(s.node.querySelector(':scope > .screen-line')!.textContent).toBe(GATE);
  });
});

describe('the roles', () => {
  it('Confirm this answer is role-primary and keeps its class and label, and Cancel is role-text, found by data-role', async () => {
    const s = await draw('confirm');
    const confirm = s.node.querySelector('button.confirm-this') as HTMLButtonElement;
    expect(confirm.classList.contains('role-primary')).toBe(true);
    expect(confirm.textContent).toBe(CONFIRM_THIS);
    const cancel = s.node.querySelector('button[data-role="cancel"]') as HTMLButtonElement;
    expect(cancel.classList.contains('role-text')).toBe(true);
    expect(cancel.textContent).toBe(CANCEL);
    expect(s.node.querySelectorAll('button')).toHaveLength(2);
  });
});

describe('Confirm and Cancel behave as before', () => {
  it('Cancel does nothing inside the guard, and goes back after it', async () => {
    location.hash = '#/confirm/' + ITEM + '/' + KEY;
    const s = await draw('confirm', { wait: false });
    expect(tapOk()).toBe(false);
    press(s.node.querySelector('[data-role="cancel"]'));
    expect(location.hash).toBe('#/confirm/' + ITEM + '/' + KEY);
    await advance(600);
    expect(tapOk()).toBe(true);
    press(s.node.querySelector('[data-role="cancel"]'));
    expect(location.hash).toBe('#/item/' + ITEM);
  });

  it('Confirm this answer is disabled until the answer is ready, and one click gives the key once', async () => {
    const s = await draw('confirm');
    const confirm = s.node.querySelector('button.confirm-this') as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
    press(confirm);
    await vi.waitFor(() => expect(s.f.log).toContain('give:' + KEY));
    expect(s.f.log.filter((x: string) => x === 'give:' + KEY)).toHaveLength(1);
  });
});

describe('a placed strip on a phone (A24)', () => {
  const strip = () => h('div', { class: 'hold-strip' }, h('p', null, 'Made-up strip words'));
  let HEIGHT = 61;
  let width = 0;
  beforeEach(() => {
    HEIGHT = 61;
    width = window.innerWidth;
    for (const proto of [HTMLElement.prototype, Element.prototype]) {
      vi.spyOn(proto, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const tall = this.classList.contains('hold-strip');
        return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: tall ? HEIGHT : 0, toJSON() {} } as DOMRect;
      });
    }
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('hold-strip') ? HEIGHT : 0;
    });
  });
  afterEach(() => {
    window.innerWidth = width;
  });

  it('takes bottom padding equal to the strip\'s height while it is placed, and gives it back when it leaves', async () => {
    window.innerWidth = 390;
    const s = await draw('confirm');
    expect(s.node.style.paddingBottom).toBe('');
    placeStrip(strip());
    await flush();
    expect(s.node.style.paddingBottom).toBe(HEIGHT + 'px');
    placeStrip(null);
    await flush();
    expect(s.node.style.paddingBottom).toBe('');
  });

  it('a strip already placed when the screen is drawn gives the padding at once', async () => {
    window.innerWidth = 390;
    const f = await fakeDeps({ current: SESSION });
    useAnswering(f.deps);
    placeStrip(strip());
    const state = answeringState();
    openView(state, ITEM, { key: 'confirm:' + ITEM + '/' + KEY, from: null });
    const node = renderConfirm(state, ITEM, KEY, null) as HTMLElement;
    app().replaceChildren(node);
    placeStrip(app().querySelector('.hold-strip') ?? strip());
    await flush();
    expect(node.style.paddingBottom).toBe(HEIGHT + 'px');
  });

  it('takes no padding at a wide width', async () => {
    window.innerWidth = 1280;
    const s = await draw('confirm');
    placeStrip(strip());
    await flush();
    expect(s.node.style.paddingBottom).toBe('');
  });

  it('a strip already in the page when the screen is drawn gives the padding, with no placeStrip call', async () => {
    window.innerWidth = 390;
    const f = await fakeDeps({ current: SESSION });
    useAnswering(f.deps);
    const state = answeringState();
    openView(state, ITEM, { key: 'confirm:' + ITEM + '/' + KEY, from: null });
    const node = renderConfirm(state, ITEM, KEY, null) as HTMLElement;
    app().replaceChildren(strip(), node);
    await flush();
    expect(app().querySelectorAll('.hold-strip')).toHaveLength(1);
    expect(node.style.paddingBottom).toBe(HEIGHT + 'px');
  });

  it('a window resize re-reads the strip\'s height into the padding', async () => {
    window.innerWidth = 390;
    const s = await draw('confirm');
    placeStrip(strip());
    await flush();
    expect(s.node.style.paddingBottom).toBe('61px');
    HEIGHT = 83;
    window.dispatchEvent(new Event('resize'));
    await flush();
    expect(s.node.style.paddingBottom).toBe('83px');
  });

  it('a resize with no confirmation screen in the page writes no padding anywhere', async () => {
    window.innerWidth = 390;
    const s = await draw('confirm');
    app().replaceChildren(strip(), h('div', { class: 'other' }));
    HEIGHT = 83;
    window.dispatchEvent(new Event('resize'));
    await flush();
    expect(s.node.style.paddingBottom).toBe('');
    expect([...document.querySelectorAll('*')].filter((e) => (e as HTMLElement).style?.paddingBottom !== '' && (e as HTMLElement).style?.paddingBottom !== undefined)).toHaveLength(0);
  });

  it('the strip arriving restarts the guard, so a click on Cancel 100 ms later goes nowhere', async () => {
    window.innerWidth = 390;
    location.hash = '#/confirm/' + ITEM + '/' + KEY;
    const s = await draw('confirm');
    expect(tapOk()).toBe(true);
    placeStrip(strip());
    await flush();
    expect(tapOk()).toBe(false);
    await advance(100);
    press(s.node.querySelector('[data-role="cancel"]'));
    expect(location.hash).toBe('#/confirm/' + ITEM + '/' + KEY);
    await advance(500);
    expect(tapOk()).toBe(true);
  });
});

describe('the capsule keeps its pill (round 1)', () => {
  it('card.css has the rule .screen > .capsule with align-self: flex-start; alone', () => {
    const css = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8');
    const rule = css.match(/(^|\n)\.screen > \.capsule\s*\{([^}]*)\}/);
    expect(rule, 'the .screen > .capsule rule').not.toBeNull();
    expect(rule![2]!.trim()).toBe('align-self: flex-start;');
  });
});

describe('the guard follows the gate (round 1)', () => {
  /** A redraw of the open view, as a later change would make. */
  const redraw = async () => {
    answeringChanged();
    await flush();
  };
  const cancel = (node: Element) => node.querySelector('[data-role="cancel"]');
  const confirmBtn = (node: Element) => node.querySelector('button.confirm-this');
  const HASH = '#/confirm/' + ITEM + '/' + KEY;

  it('Confirm withheld by the gate line, and drawn again when it goes, each restart the 600 ms guard', async () => {
    location.hash = HASH;
    const s = await draw('confirm');
    expect(tapOk()).toBe(true);
    expect(confirmBtn(s.node)).not.toBeNull();
    // The gate's line comes: Confirm is withheld and Cancel moves up under his finger.
    gate = line(GATE, false);
    await redraw();
    expect(confirmBtn(s.node)).toBeNull();
    expect(tapOk()).toBe(false);
    await advance(100);
    press(cancel(s.node));
    expect(location.hash).toBe(HASH);
    await advance(500);
    expect(tapOk()).toBe(true);
    // The gate's line goes: Confirm is drawn again above Cancel.
    gate = null;
    await redraw();
    expect(confirmBtn(s.node)).not.toBeNull();
    expect(tapOk()).toBe(false);
    await advance(100);
    press(cancel(s.node));
    expect(location.hash).toBe(HASH);
    await advance(500);
    press(cancel(s.node));
    expect(location.hash).toBe('#/item/' + ITEM);
  });

  it('the gate\'s words changing, with Confirm still withheld, restart the guard', async () => {
    location.hash = HASH;
    gate = line(GATE, false);
    const s = await draw('confirm');
    expect(confirmBtn(s.node)).toBeNull();
    expect(s.node.textContent).toContain(GATE);
    expect(tapOk()).toBe(true);
    gate = line('Made-up other gate words', false);
    await redraw();
    expect(confirmBtn(s.node)).toBeNull();
    expect(s.node.textContent).toContain('Made-up other gate words');
    expect(s.node.textContent).not.toContain(GATE);
    expect(tapOk()).toBe(false);
    await advance(100);
    press(cancel(s.node));
    expect(location.hash).toBe(HASH);
    await advance(500);
    press(cancel(s.node));
    expect(location.hash).toBe('#/item/' + ITEM);
  });
});

describe('the declaration sits just before the one status line, or before Confirm, with the mode off', () => {
  const off = () => answeringState({ answering: { ...ANSWERING_ON, mode: 'off' } });

  it('is the line\'s previous sibling when a line is drawn', async () => {
    later = line(LATER, true);
    const s = await draw('confirm', { current: null, state: off() });
    const d = declarationOf(s.node);
    expect(d).not.toBeNull();
    expect(kids(d)).toEqual([W2, w4('off', ''), w5('off', AT, COORDINATOR)]);
    expect(d.nextElementSibling!.textContent).toBe(LATER);
  });

  it('is the previous sibling of Confirm this answer when no line is drawn', async () => {
    const s = await draw('confirm', { current: null, state: off() });
    const d = declarationOf(s.node);
    expect(d).not.toBeNull();
    expect(s.node.querySelectorAll(':scope > .screen-line')).toHaveLength(0);
    const next = d.nextElementSibling!;
    expect(next.textContent).toBe(CONFIRM_THIS);
    expect(next.matches('button.confirm-this')).toBe(true);
  });
});
