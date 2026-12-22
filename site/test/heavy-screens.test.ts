// @vitest-environment happy-dom
// The look of the heavy decisions: the card, Home's Decisions section and Your answers' Heavy section.
// Made-up values only.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dateText } from '../public/app/model.js';
import { renderHome } from '../public/app/view-home.js';
import { renderYourAnswers } from '../public/app/view-answers.js';
import { route } from '../public/app/router.js';
import { W13 } from '../public/app/view-held.js';
import {
  APPROVE_LABEL, CANCELLED, CHANGED, CLOCK_OFF, DECIDED, DECISIONS_TITLE, HEAVY_TITLE, NOT_APPROVED, NOT_UNDONE, OFF_LINE, RECORD_WORDS, heavyDeps, renderHeavyCard, resetHeavy,
} from '../public/app/view-heavy.js';
import { ANSWERING_ON, answeringState } from './fake-answering.ts';


const NOW = new Date('2026-12-09T10:00:00.000Z');
const ID = '01HZ0000000000000000000ABC';
const MIN = 60_000;
const KEY1 = 'a'.repeat(64);
const KEY2 = 'b'.repeat(64);
const KEY3 = 'c'.repeat(64);

const item = (key: string, group: string, title: string, text: string[], over: Record<string, unknown> = {}) => ({
  key,
  project: 'proj-a',
  action: 'do-it',
  params: { n: '1' },
  title,
  text,
  group,
  askedAt: '2026-12-09T09:00:00.000Z',
  goneAt: null,
  ...over,
});
const I1 = item(KEY1, 'g 1', 'Decision: option 1', ['Pick one.', 'Option one: go left.']);
const I2 = item(KEY2, 'g 1', 'Decision: option 2', ['Pick one.', 'Option two: go right.']);
const I3 = item(KEY3, 'g2', 'Other: only', ['Choose now.', 'Only option.']);

const record = (over: Record<string, unknown> = {}) => ({
  id: ID,
  key: KEY1,
  action: 'do-it',
  title: 'Decision: option 1',
  text: ['Pick one.', 'Option one: go left.'],
  group: 'g 1',
  from: '2026-12-09T09:59:00.000Z',
  approvedAt: '2026-12-09T09:59:00.000Z',
  state: 'approved',
  withdrawnBy: null,
  withdrawnAt: null,
  handedAt: null,
  deliveredAt: null,
  ...over,
});

const stateWith = (heavy: unknown, over: Record<string, unknown> = {}) => answeringState({ ...(heavy === undefined ? {} : { heavy }), ...over });
const heavyOf = (items: unknown[] = [I1, I2], records: unknown[] = [], pausedSince: string | null = null) => ({ items, records, pausedSince });

const ORIG = { approve: heavyDeps.approve, withdraw: heavyDeps.withdraw, now: heavyDeps.now, refresh: heavyDeps.refresh, redraw: heavyDeps.redraw };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(NOW);
  document.body.innerHTML = '';
  resetHeavy();
  heavyDeps.now = () => Date.now();
});
afterEach(() => {
  Object.assign(heavyDeps, ORIG);
  resetHeavy();
  vi.useRealTimers();
});

const draw = (state: any, group = 'g 1') => {
  const node = renderHeavyCard(state, group, new Date(Date.now())) as HTMLElement;
  document.body.replaceChildren(node);
  return node;
};
const options = (card: ParentNode) => [...card.querySelectorAll('[role="radiogroup"] button[role="radio"]')] as HTMLButtonElement[];
const approveBtn = (card: ParentNode) => [...card.querySelectorAll('button')].find((b) => b.textContent === APPROVE_LABEL) as HTMLButtonElement | undefined;
const drawnLines = (card: ParentNode) => [...card.querySelectorAll('.heavy-drawn p')].map((p) => p.textContent);
const settle = () => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const okReply = (secs = 60) => ({ ok: true as const, id: ID, holdUntil: new Date(Date.now() + secs * 1000).toISOString() });
const useApprove = (reply: unknown) => {
  const spy = vi.fn(async (..._a: unknown[]) => reply);
  heavyDeps.approve = spy as any;
  return spy;
};
/** Chooses the first option, waits out the guard. */
const chooseAndWait = async (card: HTMLElement, n = 0) => {
  options(card)[n]!.click();
  await advance(650);
};
const tap = async (card: HTMLElement) => {
  approveBtn(card)!.click();
  await settle();
};

describe('the card', () => {
  it('shows the group title, its question line, every option, none chosen, the button disabled', () => {
    const card = draw(stateWith(heavyOf()));
    expect(card.getAttribute('data-screen')).toBe('heavy');
    expect(card.classList.contains('card')).toBe(true);
    expect(card.querySelector('h2')!.textContent).toBe('Decision');
    expect([...card.querySelectorAll('p')].map((p) => p.textContent)).toContain('Pick one.');
    const opts = options(card);
    expect(opts.map((o) => o.textContent)).toEqual(['Option one: go left.', 'Option two: go right.']);
    expect(card.querySelector('[role="radiogroup"]')).not.toBeNull();
    for (const o of opts) {
      expect(o.getAttribute('aria-checked')).toBe('false');
      expect(o.classList.contains('option')).toBe(true);
      expect(o.classList.contains('other')).toBe(true);
      expect(o.querySelector('span.option-text')).not.toBeNull();
    }
    expect(card.querySelector('.heavy-drawn')).toBeNull();
    expect(approveBtn(card)!.hasAttribute('disabled')).toBe(true);
    expect(approveBtn(card)!.classList.contains('button')).toBe(true);
  });

  it('enables the button only after a choice, and marks the chosen option', () => {
    const card = draw(stateWith(heavyOf()));
    options(card)[1]!.click();
    expect(options(card)[1]!.getAttribute('aria-checked')).toBe('true');
    expect(options(card)[0]!.getAttribute('aria-checked')).toBe('false');
    expect(approveBtn(card)!.hasAttribute('disabled')).toBe(false);
  });

  it("choosing draws that item's exact text lines above the button, and choosing another replaces them", () => {
    const card = draw(stateWith(heavyOf()));
    options(card)[0]!.click();
    expect(drawnLines(card)).toEqual(I1.text);
    const block = card.querySelector('div.heavy-drawn')!;
    expect(block.compareDocumentPosition(approveBtn(card)!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    options(card)[1]!.click();
    expect(drawnLines(card)).toEqual(I2.text);
    expect(card.querySelectorAll('.heavy-drawn').length).toBe(1);
  });

  it('passes the lines read back from the drawn paragraphs to approve', async () => {
    const spy = useApprove({ ok: false, reason: 'cancelled' });
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    card.querySelectorAll('.heavy-drawn p')[1]!.textContent = 'A changed line.';
    await tap(card);
    expect(spy).toHaveBeenCalledTimes(1);
    const [entry, drawn, call] = spy.mock.calls[0]!;
    expect(drawn).toEqual(['Pick one.', 'A changed line.']);
    expect(entry).toMatchObject({ key: KEY1, project: 'proj-a', action: 'do-it', group: 'g 1', params: { n: '1' }, title: 'Decision: option 1', text: I1.text });
    expect(call).toBe(heavyDeps.call);
  });

  it('does nothing on a tap within 600 ms of the draw', async () => {
    const spy = useApprove({ ok: false, reason: 'cancelled' });
    const card = draw(stateWith(heavyOf()));
    options(card)[0]!.click();
    await advance(500);
    await tap(card);
    expect(spy).not.toHaveBeenCalled();
    await advance(150);
    await tap(card);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('does nothing on a tap within 600 ms of an option change', async () => {
    const spy = useApprove({ ok: false, reason: 'cancelled' });
    const card = draw(stateWith(heavyOf()));
    await advance(1000);
    options(card)[0]!.click();
    await tap(card);
    expect(spy).not.toHaveBeenCalled();
    await advance(300);
    options(card)[1]!.click();
    await advance(500);
    await tap(card);
    expect(spy).not.toHaveBeenCalled();
    await advance(150);
    await tap(card);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![1]).toEqual(I2.text);
  });

  it('does nothing on a second tap while an approval is in flight, and disables the button', async () => {
    let finish: (v: unknown) => void = () => {};
    const spy = vi.fn(() => new Promise((r) => { finish = r; }));
    heavyDeps.approve = spy as any;
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    expect(approveBtn(card)!.hasAttribute('disabled')).toBe(true);
    approveBtn(card)!.click();
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);
    finish({ ok: false, reason: 'cancelled' });
    await settle();
    expect(approveBtn(card)!.hasAttribute('disabled')).toBe(false);
  });
});

describe('after approve', () => {
  it('shows the held line with the seconds, counting down each second', async () => {
    useApprove(okReply(60));
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    expect(approveBtn(card)).toBeUndefined();
    expect(card.querySelector('.held-seconds')!.textContent).toBe('Sending in 60 s');
    expect(card.querySelector('button.held-undo')!.textContent).toBe('Undo');
    await advance(10_000);
    expect(card.querySelector('.held-seconds')!.textContent).toBe('Sending in 50 s');
  });

  it('Undo calls withdraw with the id, then shows W13 and gives the choice back', async () => {
    useApprove(okReply(60));
    const withdraw = vi.fn(async (..._a: unknown[]) => ({ ok: true }));
    heavyDeps.withdraw = withdraw as any;
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    (card.querySelector('button.held-undo') as HTMLElement).click();
    await settle();
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(withdraw.mock.calls[0]![0]).toBe(ID);
    expect(withdraw.mock.calls[0]![1]).toBe(heavyDeps.call);
    expect(W13).toBe('Undone. Nothing was sent.');
    expect(card.textContent).toContain(W13);
    expect(card.querySelector('.held-seconds')).toBeNull();
    expect(approveBtn(card)).toBeDefined();
    expect(options(card).length).toBe(2);
  });

  it('shows the card as decided when the Undo is late', async () => {
    useApprove(okReply(60));
    heavyDeps.withdraw = (async () => ({ ok: false, reason: 'late' })) as any;
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    (card.querySelector('button.held-undo') as HTMLElement).click();
    await settle();
    expect(card.textContent).toContain(DECIDED);
    expect(approveBtn(card)).toBeUndefined();
  });

  it('shows Decided when the hold ends', async () => {
    useApprove(okReply(5));
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    expect(card.querySelector('.held-seconds')).not.toBeNull();
    await advance(6000);
    expect(card.querySelector('.held-seconds')).toBeNull();
    expect(card.textContent).toContain(DECIDED);
    expect(approveBtn(card)).toBeUndefined();
  });

  it('keeps the held line when the card is drawn again', async () => {
    useApprove(okReply(60));
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    await advance(3000);
    const again = draw(stateWith(heavyOf()));
    expect(again.querySelector('.held-seconds')!.textContent).toBe('Sending in 57 s');
  });

  it.each([
    ['cancelled', CANCELLED],
    ['clock', CLOCK_OFF],
    ['changed', CHANGED],
    ['site', NOT_APPROVED],
    ['whatever', NOT_APPROVED],
  ])('a refusal of %s shows its line and brings the button back', async (reason, line) => {
    useApprove({ ok: false, reason });
    const refresh = vi.fn();
    heavyDeps.refresh = refresh;
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    const status = card.querySelector('p[role="status"]')!;
    expect(status.textContent).toBe(line);
    expect(approveBtn(card)!.hasAttribute('disabled')).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(reason === 'changed' ? 1 : 0);
  });

  it('the refusal words are the ruled ones', () => {
    expect(CANCELLED).toBe('Face ID was cancelled. Nothing was approved.');
    expect(CLOCK_OFF).toBe("This phone's clock is more than 5 minutes off. Nothing was approved.");
    expect(CHANGED).toBe('This decision changed. Showing it again.');
    expect(NOT_APPROVED).toBe('Not approved. Try again.');
  });

  it('a refusal of decided shows the card as Decided', async () => {
    useApprove({ ok: false, reason: 'decided' });
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    expect(card.textContent).toContain(DECIDED);
    expect(approveBtn(card)).toBeUndefined();
  });
});

describe('decided, held on reload, and check-off', () => {
  it('a delivered record decides the group: Decided, no button, options drawn and disabled', () => {
    const card = draw(stateWith(heavyOf([I1, I2], [record({ state: 'delivered', deliveredAt: '2026-12-09T09:59:30.000Z' })])));
    expect(card.textContent).toContain(DECIDED);
    expect(approveBtn(card)).toBeUndefined();
    expect(options(card).length).toBe(2);
    for (const o of options(card)) expect(o.hasAttribute('disabled')).toBe(true);
  });

  it('an approved record past its hold decides the group', () => {
    const at = new Date(NOW.getTime() - 61_000).toISOString();
    const card = draw(stateWith(heavyOf([I1, I2], [record({ approvedAt: at })])));
    expect(card.textContent).toContain(DECIDED);
    expect(approveBtn(card)).toBeUndefined();
  });

  it('an approved record exactly at its hold decides the group', () => {
    const at = new Date(NOW.getTime() - MIN).toISOString();
    const card = draw(stateWith(heavyOf([I1, I2], [record({ approvedAt: at })])));
    expect(card.textContent).toContain(DECIDED);
  });

  it('a withdrawn record does not decide the group', () => {
    const card = draw(stateWith(heavyOf([I1, I2], [record({ state: 'withdrawn', withdrawnBy: 'undo', withdrawnAt: '2026-12-09T09:59:10.000Z' })])));
    expect(card.textContent).not.toContain(DECIDED);
    expect(approveBtn(card)).toBeDefined();
  });

  it('a group approved inside its hold shows the held line for that record on reload', async () => {
    const at = new Date(NOW.getTime() - 10_000).toISOString();
    const withdraw = vi.fn(async (..._a: unknown[]) => ({ ok: true }));
    heavyDeps.withdraw = withdraw as any;
    const card = draw(stateWith(heavyOf([I1, I2], [record({ approvedAt: at })])));
    expect(card.querySelector('.held-seconds')!.textContent).toBe('Sending in 50 s');
    expect(approveBtn(card)).toBeUndefined();
    (card.querySelector('button.held-undo') as HTMLElement).click();
    await settle();
    expect(withdraw.mock.calls[0]![0]).toBe(ID);
  });

  it('check-off: options drawn and disabled, no button, and the line', () => {
    const off = { ...ANSWERING_ON, offOffered: true, mode: 'off' };
    const card = draw(stateWith(heavyOf(), { answering: off }));
    expect(card.textContent).toContain(OFF_LINE);
    expect(OFF_LINE).toBe('Face ID is off for answers; decisions need it on.');
    expect(approveBtn(card)).toBeUndefined();
    expect(options(card).length).toBe(2);
    for (const o of options(card)) expect(o.hasAttribute('disabled')).toBe(true);
  });

  it('gives nothing-here for an unknown group', () => {
    const card = draw(stateWith(heavyOf()), 'nope');
    expect(card.getAttribute('data-screen')).toBe('nothing');
  });

  it('leaves out items that are gone, and malformed items and records', () => {
    const gone = item(KEY3, 'g 1', 'Decision: option 3', ['Pick one.', 'Option three: go up.'], { goneAt: '2026-12-09T09:30:00.000Z' });
    const card = draw(stateWith(heavyOf([I1, I2, gone, null, 7, { key: 1 }], [null, 'x', { id: 5 }])));
    expect(options(card).map((o) => o.textContent)).toEqual(['Option one: go left.', 'Option two: go right.']);
  });

  it("a group with one live item shows one option labelled with the item's title, and choosing it draws the whole text", () => {
    const card = draw(stateWith(heavyOf([I3])), 'g2');
    const opts = options(card);
    expect(opts.map((o) => o.textContent)).toEqual(['Other: only']);
    opts[0]!.click();
    expect(drawnLines(card)).toEqual(I3.text);
  });
});

describe('Home', () => {
  it('draws Decisions before the hero, one row per group, linking to the card', () => {
    const home = renderHome(stateWith(heavyOf([I1, I2, I3])), NOW) as HTMLElement;
    const title = [...home.querySelectorAll('h2')].find((e) => e.textContent === DECISIONS_TITLE)!;
    expect(DECISIONS_TITLE).toBe('Decisions');
    expect(title).toBeDefined();
    const section = title.parentElement!;
    const rows = [...section.querySelectorAll('a.card.entry')];
    expect(rows.map((r) => r.getAttribute('href'))).toEqual(['#/heavy/g%201', '#/heavy/g2']);
    expect(rows.map((r) => r.querySelector('.entry-label')!.textContent)).toEqual(['Decision', 'Other']);
    expect(rows.map((r) => r.querySelector('.entry-note')?.textContent)).toEqual(['Pick one.', 'Choose now.']);
    const hero = home.querySelector('.hero')!;
    expect(section.compareDocumentPosition(hero) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.nextElementSibling).toBe(hero);
  });

  it('a decided group says Decided', () => {
    const home = renderHome(stateWith(heavyOf([I1, I2, I3], [record({ state: 'delivered' })])), NOW) as HTMLElement;
    const rows = [...home.querySelectorAll('a.card.entry[href^="#/heavy/"]')];
    expect(rows.map((r) => r.querySelector('.entry-note')?.textContent)).toEqual([DECIDED, 'Choose now.']);
  });

  it('draws nothing heavy without the block, with no items, or when every item is gone', () => {
    const gone = { ...I1, goneAt: '2026-12-09T09:30:00.000Z' };
    for (const state of [stateWith(undefined), stateWith(heavyOf([])), stateWith(heavyOf([gone])), stateWith(null), stateWith([])]) {
      const home = renderHome(state, NOW) as HTMLElement;
      expect([...home.querySelectorAll('h2')].some((e) => e.textContent === DECISIONS_TITLE)).toBe(false);
      expect(home.querySelector('a[href^="#/heavy/"]')).toBeNull();
    }
  });
});

describe('Your answers', () => {
  const records = () => [
    record({ id: 'r1', title: 'Older one', text: ['Q one.', 'A one.'], approvedAt: '2026-12-08T01:00:00.000Z', state: 'delivered', deliveredAt: '2026-12-08T01:05:00.000Z' }),
    record({ id: 'r2', title: 'Newest one', text: ['Q two.', 'A two.'], approvedAt: '2026-12-09T01:00:00.000Z', state: 'approved' }),
    record({ id: 'r3', title: 'Middle one', text: ['Q three.', 'A three.'], approvedAt: '2026-12-08T09:00:00.000Z', state: 'withdrawn', withdrawnBy: 'replaced', withdrawnAt: '2026-12-08T09:30:00.000Z' }),
    record({ id: 'r4', title: 'Gone one', text: ['Q four.'], approvedAt: '2026-12-07T01:00:00.000Z', state: 'withdrawn', withdrawnBy: 'undo', withdrawnAt: '2026-12-07T01:00:30.000Z' }),
    record({ id: 'r5', title: 'Cut one', text: ['Q five.'], approvedAt: '2026-12-06T01:00:00.000Z', state: 'withdrawn', withdrawnBy: 'pause', withdrawnAt: '2026-12-06T01:00:30.000Z' }),
    record({ id: 'r6', title: 'Late one', text: ['Q six.'], approvedAt: '2026-12-05T01:00:00.000Z', state: 'expired' }),
  ];
  const heavySection = (node: Node) => [...(node as HTMLElement).querySelectorAll('h2')].find((e) => e.textContent === HEAVY_TITLE)?.parentElement ?? null;

  it('lists the Heavy section after the existing content, newest first, with every line and state word', () => {
    const node = renderYourAnswers(stateWith(heavyOf([], records()))) as HTMLElement;
    expect(HEAVY_TITLE).toBe('Heavy');
    const section = heavySection(node)!;
    expect(section).not.toBeNull();
    const rows = [...section.querySelectorAll('.answer-entry')] as HTMLElement[];
    expect(rows.map((r) => r.textContent!.match(/(Newest|Middle|Older|Gone|Cut|Late) one/)![0])).toEqual(['Newest one', 'Middle one', 'Older one', 'Gone one', 'Cut one', 'Late one']);
    const words = rows.map((r) => [...r.querySelectorAll('p')].map((p) => p.textContent).join('|'));
    expect(words[0]).toContain('Q two.');
    expect(words[0]).toContain('A two.');
    expect(words[0]).toContain(`Approved ${dateText(new Date('2026-12-09T01:00:00.000Z'))}`);
    expect(rows[0]!.textContent).toContain(RECORD_WORDS.approved);
    expect(rows[1]!.textContent).toContain('Replaced');
    expect(rows[2]!.textContent).toContain('Reached the Mac');
    expect(rows[3]!.textContent).toContain('Withdrawn');
    expect(rows[4]!.textContent).toContain('Withdrawn');
    expect(rows[5]!.textContent).toContain('Expired');
    expect(node.lastElementChild === section || section.contains(node.lastElementChild)).toBe(true);
  });

  it('a withdrawn-by-pause row says Withdrawn and nothing about a pause', () => {
    const node = renderYourAnswers(stateWith(heavyOf([], [records()[4]]))) as HTMLElement;
    const text = heavySection(node)!.textContent!;
    expect(text).toContain('Withdrawn');
    expect(text).not.toMatch(/paus/i);
  });

  it('draws no Heavy section without records, without the block, or with only malformed records', () => {
    for (const state of [stateWith(heavyOf([I1], [])), stateWith(undefined), stateWith(heavyOf([I1], [null, 'x', { id: 3 }])), stateWith(null)]) {
      const node = renderYourAnswers(state);
      expect(heavySection(node)).toBeNull();
    }
  });
});

describe('with no heavy block', () => {
  it('draws nothing heavy anywhere, and the card route gives nothing-here', () => {
    const state = stateWith(undefined);
    const home = renderHome(state, NOW) as HTMLElement;
    const answers = renderYourAnswers(state) as HTMLElement;
    const card = renderHeavyCard(state, 'g 1', NOW) as HTMLElement;
    expect(card.getAttribute('data-screen')).toBe('nothing');
    for (const node of [home, answers, card]) {
      expect(node.querySelector('[data-screen="heavy"]')).toBeNull();
      expect(node.querySelector('.heavy-drawn')).toBeNull();
      expect([...node.querySelectorAll('h2')].some((e) => e.textContent === DECISIONS_TITLE || e.textContent === HEAVY_TITLE)).toBe(false);
    }
  });

  it('treats a heavy value that is not a plain object as absent', () => {
    for (const bad of [null, [], 'x', 3]) {
      const card = renderHeavyCard(stateWith(bad), 'g 1', NOW) as HTMLElement;
      expect(card.getAttribute('data-screen')).toBe('nothing');
    }
  });
});

describe('no Pause and no Resume', () => {
  it('draws no such word anywhere when pausedSince is set', () => {
    const state = stateWith(heavyOf([I1, I2, I3], records0(), '2026-12-09T08:00:00.000Z'));
    const home = renderHome(state, NOW) as HTMLElement;
    const answers = renderYourAnswers(state) as HTMLElement;
    const card = draw(state);
    for (const node of [home, answers, card]) expect(node.textContent).not.toMatch(/paus|resume/i);
  });

  it("the page's heavy view names none of them", () => {
    const source = readFileSync(resolve(process.cwd(), 'site/public/app/view-heavy.js'), 'utf8');
    expect(source).not.toMatch(/paus/i);
    expect(source).not.toMatch(/resume/i);
  });
});

function records0() {
  return [record({ id: 'p1', state: 'withdrawn', withdrawnBy: 'pause', withdrawnAt: '2026-12-09T09:59:30.000Z' })];
}

describe('redraws, lines kept, guards', () => {
  it('a redraw during the Face ID sheet: the redrawn card is locked, and the reply lands on it (I1)', async () => {
    let finish: (v: unknown) => void = () => {};
    const approve = vi.fn((..._a: unknown[]) => new Promise((r) => { finish = r; }));
    heavyDeps.approve = approve as any;
    const state = stateWith(heavyOf());
    const first = draw(state);
    await chooseAndWait(first);
    await tap(first);
    const redraw = vi.fn(() => { draw(state); });
    heavyDeps.redraw = redraw;
    const second = draw(state);
    expect(approveBtn(second)!.hasAttribute('disabled')).toBe(true);
    for (const o of options(second)) expect(o.hasAttribute('disabled')).toBe(true);
    options(second)[1]!.click();
    approveBtn(second)!.removeAttribute('disabled');
    approveBtn(second)!.click();
    await settle();
    expect(approve).toHaveBeenCalledTimes(1);
    finish(okReply(60));
    await settle();
    expect(redraw).toHaveBeenCalledTimes(1);
    const shown = document.body.firstElementChild as HTMLElement;
    expect(shown.querySelector('.held-seconds')!.textContent).toBe('Sending in 60 s');
    expect(shown.querySelector('button.held-undo')).not.toBeNull();
  });

  it('does not ask for a redraw when the tapped card is still in the page (I1)', async () => {
    useApprove(okReply(60));
    const redraw = vi.fn();
    heavyDeps.redraw = redraw;
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    expect(redraw).not.toHaveBeenCalled();
  });

  it('a refusal that lands on a redrawn card shows its line (I1)', async () => {
    let finish: (v: unknown) => void = () => {};
    heavyDeps.approve = vi.fn(() => new Promise((r) => { finish = r; })) as any;
    const state = stateWith(heavyOf());
    const first = draw(state);
    await chooseAndWait(first);
    await tap(first);
    heavyDeps.redraw = () => { draw(state); };
    draw(state);
    finish({ ok: false, reason: 'cancelled' });
    await settle();
    const shown = document.body.firstElementChild as HTMLElement;
    expect(shown.querySelector('p[role="status"]')!.textContent).toBe(CANCELLED);
    expect(approveBtn(shown)).toBeDefined();
  });

  it('the changed line is kept for the next card of the group, until an option is chosen (I2)', async () => {
    useApprove({ ok: false, reason: 'changed' });
    heavyDeps.refresh = vi.fn();
    const state = stateWith(heavyOf());
    const card = draw(state);
    await chooseAndWait(card);
    await tap(card);
    const again = draw(state);
    expect(again.querySelector('p[role="status"]')!.textContent).toBe(CHANGED);
    options(again)[0]!.click();
    expect(again.querySelector('p[role="status"]')).toBeNull();
    expect(draw(state).querySelector('p[role="status"]')).toBeNull();
  });

  it('the changed line is gone from the next card once an approval succeeds (I2)', async () => {
    const state = stateWith(heavyOf());
    useApprove({ ok: false, reason: 'changed' });
    heavyDeps.refresh = vi.fn();
    const card = draw(state);
    await chooseAndWait(card);
    await tap(card);
    useApprove(okReply(60));
    const again = draw(state);
    await chooseAndWait(again);
    await tap(again);
    const third = draw(state);
    expect(third.querySelector('p[role="status"]')).toBeNull();
  });

  it('every refusal restarts the 600 ms guard (I3)', async () => {
    const spy = useApprove({ ok: false, reason: 'cancelled' });
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    expect(spy).toHaveBeenCalledTimes(1);
    await advance(100);
    await tap(card);
    expect(spy).toHaveBeenCalledTimes(1);
    await advance(550);
    await tap(card);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('a record undone on this page does not decide the group, even past its hold (I4)', async () => {
    const at = new Date(NOW.getTime() - 10_000).toISOString();
    heavyDeps.withdraw = (async () => ({ ok: true })) as any;
    const state = stateWith(heavyOf([I1, I2], [record({ approvedAt: at })]));
    const card = draw(state);
    (card.querySelector('button.held-undo') as HTMLElement).click();
    await settle();
    await advance(55_000);
    const again = draw(state);
    expect(again.textContent).not.toContain(DECIDED);
    expect(approveBtn(again)).toBeDefined();
  });

  it('choosing the second option passes the second item as the entry (M5)', async () => {
    const spy = useApprove({ ok: false, reason: 'cancelled' });
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card, 1);
    await tap(card);
    const [entry, drawn] = spy.mock.calls[0]!;
    expect((entry as any).key).toBe(KEY2);
    expect(drawn).toEqual(I2.text);
  });

  it('during a flight, an option click changes nothing and a live button still starts no second approval (M6)', async () => {
    const approve = vi.fn((..._a: unknown[]) => new Promise(() => {}));
    heavyDeps.approve = approve as any;
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card, 0);
    await tap(card);
    options(card)[1]!.click();
    expect(options(card)[0]!.getAttribute('aria-checked')).toBe('true');
    expect(options(card)[1]!.getAttribute('aria-checked')).toBe('false');
    expect(drawnLines(card)).toEqual(I1.text);
    approveBtn(card)!.removeAttribute('disabled');
    approveBtn(card)!.click();
    await settle();
    expect(approve).toHaveBeenCalledTimes(1);
  });

  it('a second Undo tap while the withdraw is in flight does nothing (M7)', async () => {
    useApprove(okReply(60));
    const withdraw = vi.fn((..._a: unknown[]) => new Promise(() => {}));
    heavyDeps.withdraw = withdraw as any;
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    (card.querySelector('button.held-undo') as HTMLElement).click();
    (card.querySelector('button.held-undo') as HTMLElement).click();
    await settle();
    expect(withdraw).toHaveBeenCalledTimes(1);
  });

  it('an Undo that fails (not late) says so and keeps the held line and Undo (M7)', async () => {
    useApprove(okReply(60));
    heavyDeps.withdraw = (async () => ({ ok: false, reason: 'site' })) as any;
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    (card.querySelector('button.held-undo') as HTMLElement).click();
    await settle();
    expect(NOT_UNDONE).toBe('Not undone. Try again.');
    expect(card.querySelector('p[role="status"]')!.textContent).toBe(NOT_UNDONE);
    expect(card.querySelector('.held-seconds')).not.toBeNull();
    expect(card.querySelector('button.held-undo')).not.toBeNull();
  });

  it('under check-off, an approval still in its hold shows its held line and Undo (M8)', async () => {
    const at = new Date(NOW.getTime() - 10_000).toISOString();
    const off = { ...ANSWERING_ON, offOffered: true, mode: 'off' };
    const card = draw(stateWith(heavyOf([I1, I2], [record({ approvedAt: at })]), { answering: off }));
    expect(card.querySelector('.held-seconds')!.textContent).toBe('Sending in 50 s');
    expect(card.querySelector('button.held-undo')).not.toBeNull();
    expect(approveBtn(card)).toBeUndefined();
    for (const o of options(card)) expect(o.hasAttribute('disabled')).toBe(true);
  });
});

describe('Undo in flight, kept line on a decided card', () => {
  it('a redraw during the withdraw: the redrawn card has Undo disabled, and the reply lands on it (R1)', async () => {
    useApprove(okReply(60));
    let finish: (v: unknown) => void = () => {};
    const withdraw = vi.fn((..._a: unknown[]) => new Promise((r) => { finish = r; }));
    heavyDeps.withdraw = withdraw as any;
    const state = stateWith(heavyOf());
    const first = draw(state);
    await chooseAndWait(first);
    await tap(first);
    (first.querySelector('button.held-undo') as HTMLElement).click();
    const redraw = vi.fn(() => { draw(state); });
    heavyDeps.redraw = redraw;
    const second = draw(state);
    const undo = second.querySelector('button.held-undo') as HTMLElement;
    expect(undo.hasAttribute('disabled')).toBe(true);
    undo.removeAttribute('disabled');
    undo.click();
    (first.querySelector('button.held-undo') as HTMLElement).click();
    await settle();
    expect(withdraw).toHaveBeenCalledTimes(1);
    finish({ ok: true });
    await settle();
    expect(redraw).toHaveBeenCalledTimes(1);
    const shown = document.body.firstElementChild as HTMLElement;
    expect(shown.querySelector('p[role="status"]')!.textContent).toBe(W13);
    expect(shown.querySelector('.held-seconds')).toBeNull();
    expect(shown.querySelector('button.held-undo')).toBeNull();
  });

  it('a late reply that lands on a redrawn card shows it decided (R1)', async () => {
    useApprove(okReply(60));
    let finish: (v: unknown) => void = () => {};
    heavyDeps.withdraw = vi.fn(() => new Promise((r) => { finish = r; })) as any;
    const state = stateWith(heavyOf());
    const first = draw(state);
    await chooseAndWait(first);
    await tap(first);
    (first.querySelector('button.held-undo') as HTMLElement).click();
    heavyDeps.redraw = () => { draw(state); };
    draw(state);
    finish({ ok: false, reason: 'late' });
    await settle();
    const shown = document.body.firstElementChild as HTMLElement;
    expect(shown.textContent).toContain(DECIDED);
    expect(shown.querySelector('button.held-undo')).toBeNull();
  });

  it('the Undo failure line is not drawn once the hold has ended and the group is decided (R2)', async () => {
    useApprove(okReply(5));
    heavyDeps.withdraw = (async () => ({ ok: false, reason: 'site' })) as any;
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    (card.querySelector('button.held-undo') as HTMLElement).click();
    await settle();
    expect(card.querySelector('p[role="status"]')!.textContent).toBe(NOT_UNDONE);
    await advance(6000);
    expect(card.textContent).toContain(DECIDED);
    expect(card.querySelector('p[role="status"]')).toBeNull();
    expect(card.textContent).not.toContain(NOT_UNDONE);
  });

  it('a refusal line is not drawn on a card whose group a delivered record has decided (R2)', async () => {
    useApprove({ ok: false, reason: 'cancelled' });
    const card = draw(stateWith(heavyOf()));
    await chooseAndWait(card);
    await tap(card);
    expect(card.querySelector('p[role="status"]')!.textContent).toBe(CANCELLED);
    const later = draw(stateWith(heavyOf([I1, I2], [record({ state: 'delivered', deliveredAt: '2026-12-09T09:59:30.000Z' })])));
    expect(later.textContent).toContain(DECIDED);
    expect(later.querySelector('p[role="status"]')).toBeNull();
    expect(later.textContent).not.toContain(CANCELLED);
  });
});

describe('the route', () => {
  it('#/heavy/<group> gives the heavy screen with the decoded group', () => {
    expect(route('#/heavy/g%201')).toEqual({ screen: 'heavy', arg: 'g 1' });
    expect(route('#/heavy/g2')).toEqual({ screen: 'heavy', arg: 'g2' });
  });
});
