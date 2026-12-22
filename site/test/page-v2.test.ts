// @vitest-environment happy-dom
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Display } from '../../format/display.ts';
import { itemModel } from '../public/app/model.js';
import { renderItem } from '../public/app/view-item.js';

const stateOf = (display: Display) => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
});

const twinDisplay: Display = {
  ...exampleDisplayV2,
  format: 1,
  items: exampleDisplayV2.items.map((it) => ({
    ...it,
    fields: it.fields.filter((f) => f.text !== '' && f.name !== 'by'),
  })),
};

describe('draws a version-2 item as its version-1 twin', () => {
  for (const item of exampleDisplayV2.items) {
    it(item.id, () => {
      expect(itemModel(exampleDisplayV2, item.id)).toEqual(itemModel(twinDisplay, item.id));
      const a = renderItem(stateOf(exampleDisplayV2), item.id).textContent;
      const b = renderItem(stateOf(twinDisplay), item.id).textContent;
      expect(a).toBe(b);
    });
  }

  it('draws no Recommended card for an empty proposal', () => {
    const root = renderItem(stateOf(exampleDisplayV2), 'v2-bare');
    expect(root.textContent).not.toContain('Recommended');
    expect(itemModel(exampleDisplayV2, 'v2-bare')!.proposal).toBeNull();
  });
});

describe('never draws the kind', () => {
  for (const [id, kind] of [['v2-tap', 'tap'], ['v2-session', 'session'], ['v2-check', 'check']] as const) {
    it(`${id} does not show ${kind}`, () => {
      const root = renderItem(stateOf(exampleDisplayV2), id);
      const texts = [root, ...root.querySelectorAll('*')].map((e) => (e.textContent ?? '').trim());
      expect(texts).not.toContain(kind);
    });
  }
});
