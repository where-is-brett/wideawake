// @vitest-environment happy-dom
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Display, Item } from '../../format/display.ts';
import { datedRows, fieldRows, itemModel } from '../public/app/model.js';
import { openView, renderConfirm, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { answeringState, fakeDeps } from './fake-answering.ts';


const ID = 'v2-confirm';
const T0 = new Date('2026-12-02T22:00:00Z');
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

/** The example display with the item's asked field set to the given text. */
function displayWith(asked: string): Display {
  const d = structuredClone(exampleDisplayV2) as Display;
  const it = d.items.find((i) => i.id === ID)!;
  it.fields = it.fields.map((f) => (f.name === 'asked' ? { ...f, text: asked } : f));
  return d;
}
const itemOf = (d: Display): Item => d.items.find((i) => i.id === ID)!;
/** The place of the asked row, read off fieldRows by its typed text. */
const askedAt = (d: Display, asked: string) => {
  const i = fieldRows(itemOf(d)).findIndex((r) => r.text === asked);
  expect(i, 'the asked row').toBeGreaterThanOrEqual(0);
  return i;
};
const datedText = (asked: string) => {
  const d = displayWith(asked);
  return datedRows(itemOf(d))[askedAt(d, asked)]?.text;
};
const moreText = (asked: string) => {
  const d = displayWith(asked);
  return itemModel(d, ID)!.more[askedAt(d, asked)]?.text;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetCardState();
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  resetCardState();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('dates that are not real days stay as typed', () => {
  for (const asked of ['Asked on 2026-02-31', 'Asked on 2026-13-01', 'Asked on 2026-00-10']) {
    it(asked, () => {
      expect(datedText(asked)).toBe(asked);
      expect(moreText(asked)).toBe(asked);
    });
  }
});

describe('leap days', () => {
  it('a real leap day takes the day form', () => {
    expect(datedText('Asked on 2028-02-29')).toBe('Asked on 29 Feb 2028');
    expect(moreText('Asked on 2028-02-29')).toBe('Asked on 29 Feb 2028');
  });
  it('29 February in a year that is not a leap year stays as typed', () => {
    expect(datedText('Asked on 2026-02-29')).toBe('Asked on 2026-02-29');
    expect(moreText('Asked on 2026-02-29')).toBe('Asked on 2026-02-29');
  });
});

describe('a date inside a word or an id stays as typed', () => {
  for (const asked of ['x2026-11-28', '2026-11-28-b']) {
    it(asked, () => {
      expect(datedText(asked)).toBe(asked);
      expect(moreText(asked)).toBe(asked);
    });
  }
});

describe('the confirm screen', () => {
  it('draws the asked date in the day form', async () => {
    const state = answeringState();
    const f = await fakeDeps();
    useAnswering(f.deps);
    const node = renderConfirm(state, ID, 'proposed', {}) as HTMLElement;
    document.getElementById('app')!.replaceChildren(node);
    await flush();
    openView(state, ID, { key: 'confirm:' + ID + '/proposed', from: null });
    const label = fieldRows(itemOf(exampleDisplayV2)).find((r) => r.text === 'Asked on 2026-11-28')!.label;
    const rows = [...node.querySelectorAll('.screen-row')].map((r) => r.textContent);
    expect(rows).toContain(label + 'Asked on 28 Nov 2026');
  });
});
