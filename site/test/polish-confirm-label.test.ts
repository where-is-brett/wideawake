// @vitest-environment happy-dom
// Polish: Confirm names the answer it would give, carries the primary role, and the confirmation screen's
// button carries confirm-this. Nothing here records: no test presses Confirm to give.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Item } from '../../format/display.ts';
import { ANSWERING_ON, answeringState, fakeDeps } from './fake-answering.ts';
import { CONFIRM, CONFIRM_MORE, CONFIRM_THIS, confirmLabel, cutChoice, renderConfirm, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { renderItem } from '../public/app/view-item.js';
import { renderRun } from '../public/app/view-run.js';


const NOW = new Date('2026-12-02T22:00:00Z');
const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const itemOf = (id: string): Item => structuredClone(exampleDisplayV2.items.find((i) => i.id === id) as Item);
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const points = (s: string) => Array.from(s).length;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  resetCardState();
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  resetCardState();
  vi.useRealTimers();
});

describe('cutChoice', () => {
  const text24 = 'abcdefghijklmnopqrstuvwx';
  const text25 = 'abcdefghijklmnopqrstuvwxy';

  it('keeps 24 code points whole and cuts 25 to 23 and an ellipsis', () => {
    expect(points(text24)).toBe(24);
    expect(cutChoice(text24, [])).toBe(text24);
    expect(points(text25)).toBe(25);
    expect(cutChoice(text25, [])).toBe('abcdefghijklmnopqrstuvw…');
  });

  it('trims the text first, and trims the cut before the ellipsis', () => {
    expect(cutChoice('  hello  ', [])).toBe('hello');
    expect(cutChoice('abcdefghijklmnopqrstuv ' + 'wxyz', [])).toBe('abcdefghijklmnopqrstuv…');
  });

  it('cuts a 100-character option to 24 code points with the ellipsis', () => {
    const long = 'x'.repeat(100);
    const cut = cutChoice(long, ['short']);
    expect(cut).toBe('x'.repeat(23) + '…');
    expect(points(cut)).toBe(24);
  });

  it('uses both options whole when they share their first 23 code points', () => {
    const a = 'The very long first answer here';
    const b = 'The very long first answer there';
    expect(a.slice(0, 23)).toBe(b.slice(0, 23));
    expect(cutChoice(a, [b])).toBe(a);
    expect(cutChoice(b, [a])).toBe(b);
    // A different cut stays cut.
    expect(cutChoice(a, ['Something else entirely, and long too'])).toBe('The very long first ans…');
  });

  it('never splits a surrogate pair, and keeps quotes in the text', () => {
    // The emoji's two code units sit at units 22 and 23: a cut by code units would leave one alone.
    const emoji = 'a'.repeat(22) + '\u{1F600}' + 'b'.repeat(10);
    const cut = cutChoice(emoji, []);
    expect(cut).toBe('a'.repeat(22) + '\u{1F600}…');
    expect(LONE.test(cut)).toBe(false);
    // An emoji past the cut goes whole with the rest.
    const past = 'a'.repeat(23) + '\u{1F600}'.repeat(5);
    expect(cutChoice(past, [])).toBe('a'.repeat(23) + '…');
    // An emoji-only text of 30 code points cuts at a pair, never inside one.
    const only = '\u{1F600}'.repeat(30);
    expect(LONE.test(cutChoice(only, []))).toBe(false);
    expect(points(cutChoice(only, []))).toBe(24);
    // Quotes in the text are the text.
    expect(cutChoice('He said “go” now', [])).toBe('He said “go” now');
    expect(cutChoice('“' + 'q'.repeat(30) + '”', [])).toBe('“' + 'q'.repeat(22) + '…');
  });
});

describe('confirmLabel', () => {
  const view = (id: string, selected: string | null) => ({ item: itemOf(id), selected }) as never;

  it('names the recommended answer when it is selected', () => {
    expect(confirmLabel(view('v2-tap', 'proposed'), false)).toBe('Confirm “No, email only.”');
  });

  it('names another answer when it is selected', () => {
    expect(confirmLabel(view('v2-tap', 'option-1'), false)).toBe('Confirm “Yes, optional”');
  });

  it('is today’s word with nothing selected', () => {
    expect(confirmLabel(view('v2-tap', null), false)).toBe(CONFIRM);
    expect(confirmLabel(view('v2-confirm', null), true)).toBe(CONFIRM_MORE);
  });

  it('ends a confirm-kind label with the ellipsis after the quote', () => {
    expect(confirmLabel(view('v2-confirm', 'proposed'), true)).toBe('Confirm “Green”…');
    expect(confirmLabel(view('v2-confirm', 'option-2'), true)).toBe('Confirm “Black”…');
  });

  it('cuts a long answer, and leaves two that cut alike whole', () => {
    const item = itemOf('v2-tap');
    const a = 'The very long first answer here';
    const b = 'The very long first answer there';
    item.fields = item.fields.filter((f) => f.name !== 'proposal' && f.name !== 'option');
    item.fields.push({ name: 'proposal', text: a }, { name: 'option', text: b }, { name: 'option', text: 'A third answer that is also long' });
    const v = { item, selected: 'proposed' } as never;
    expect(confirmLabel(v, false)).toBe(`Confirm “${a}”`);
    expect(confirmLabel({ item, selected: 'option-1' } as never, true)).toBe(`Confirm “${b}”…`);
    expect(confirmLabel({ item, selected: 'option-2' } as never, false)).toBe('Confirm “A third answer that is…”');
  });
});

describe('Confirm on the card', () => {
  async function drawn(kind: 'item' | 'run', id: string, state: any = answeringState()) {
    const f = await fakeDeps({ current: { session: 's-open', mode: 'on', until: '2026-12-02T23:30:00Z' } });
    useAnswering(f.deps);
    const node = (kind === 'item' ? renderItem(state, id, NOW) : renderRun(state, id, null, NOW)) as HTMLElement;
    app().replaceChildren(node);
    await flush();
    await advance(600);
    return { f, node };
  }
  const confirmOf = (root: Element) => root.querySelector('.answer-bar button.confirm') as HTMLButtonElement;

  it('Confirm carries role-primary beside button confirm', async () => {
    for (const kind of ['item', 'run'] as const) {
      for (const id of ['v2-tap', 'v2-confirm']) {
        const { node } = await drawn(kind, id);
        const b = confirmOf(app());
        expect(b, kind + ' ' + id).toBeTruthy();
        expect(b.classList.contains('button')).toBe(true);
        expect(b.classList.contains('confirm')).toBe(true);
        expect(b.classList.contains('role-primary')).toBe(true);
        expect(node.isConnected).toBe(true);
        resetCardState();
      }
    }
  });

  it('names the recommended answer on a tap card and a confirm-kind card, in the sheet and the run', async () => {
    for (const kind of ['item', 'run'] as const) {
      await drawn(kind, 'v2-tap');
      expect(confirmOf(app()).textContent).toBe('Confirm “No, email only.”');
      resetCardState();
      await drawn(kind, 'v2-confirm');
      expect(confirmOf(app()).textContent).toBe('Confirm “Green”…');
      resetCardState();
    }
  });

  it('follows the selected answer, and gives nothing', async () => {
    const { f } = await drawn('item', 'v2-tap');
    const other = app().querySelector('.option[data-key="option-1"]') as HTMLButtonElement;
    other.dispatchEvent(new Event('click', { bubbles: true }));
    await flush();
    expect(confirmOf(app()).textContent).toBe('Confirm “Yes, optional”');
    expect(f.log.filter((x) => x.startsWith('give:'))).toEqual([]);
  });

  it('is plain Confirm, disabled, with nothing selected', async () => {
    const d = structuredClone(exampleDisplayV2) as any;
    const it = d.items.find((i: any) => i.id === 'v2-tap');
    it.fields = it.fields.filter((x: any) => x.name !== 'proposal');
    it.fields.push({ name: 'proposal', text: '' });
    await drawn('item', 'v2-tap', answeringState({ display: d }));
    const b = confirmOf(app());
    expect(b.textContent).toBe(CONFIRM);
    expect(b.disabled).toBe(true);
    expect(b.classList.contains('role-primary')).toBe(true);
  });
});

describe('the confirmation screen', () => {
  it("the confirmation screen's button carries confirm-this, and its label is CONFIRM_THIS", async () => {
    const f = await fakeDeps({ current: { session: 's-open', mode: 'on', until: '2026-12-02T23:30:00Z' } });
    useAnswering(f.deps);
    const node = renderConfirm(answeringState({ answering: { ...ANSWERING_ON, mode: 'on' } }), 'v2-confirm', 'proposed', {}) as HTMLElement;
    app().replaceChildren(node);
    await flush();
    const b = [...node.querySelectorAll('button')].find((x) => x.textContent === CONFIRM_THIS) as HTMLButtonElement;
    expect(b).toBeTruthy();
    expect(b.classList.contains('confirm-this')).toBe(true);
    expect(b.classList.contains('button')).toBe(true);
    // Cancel is not it.
    expect(node.querySelectorAll('.confirm-this')).toHaveLength(1);
    expect(CONFIRM_THIS).toBe('Confirm this answer');
  });
});
