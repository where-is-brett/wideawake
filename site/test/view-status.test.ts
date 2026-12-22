// @vitest-environment happy-dom
// Polish Home: the build line is drawn on Home, the item sheet and the run only when the data is stale, and
// with no build hash. A stale line that comes or goes between two draws moves the answer buttons: the guard restarts (P42).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplay } from '../../format/example-display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { answeringState, fakeDeps } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { staleLine } from '../public/app/model.js';
import { staleEl } from '../public/app/view-status.js';
import { renderHome } from '../public/app/view-home.js';
import { renderItem } from '../public/app/view-item.js';
import { renderRun } from '../public/app/view-run.js';
import { resetCardState, tapOk, useAnswering } from '../public/app/view-confirm.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';


const NOW = new Date('2026-12-02T12:00:00Z');
const FRESH = '2026-12-02T11:30:00Z';
const OLD = '2026-12-02T08:00:00Z';
const state = (receivedAt: string) => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display: { ...exampleDisplay, built: { ...exampleDisplay.built, at: FRESH } },
  receivedAt,
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
});
const text = (n: Element) => n.textContent ?? '';

describe('staleEl', () => {
  it('staleEl is null when fresh', () => {
    expect(staleEl(state(FRESH) as never, NOW)).toBeNull();
  });
  it("staleEl draws staleLine's words with no build hash when stale", () => {
    const s = state(OLD) as never;
    const el = staleEl(s, NOW)!;
    expect(el).not.toBeNull();
    expect(el.textContent).toBe(staleLine(s, NOW));
    expect(el.textContent).not.toContain('from build');
    expect(el.textContent).not.toContain('abc1234');
    expect(el.classList.contains('status')).toBe(true);
    expect(el.classList.contains('stale')).toBe(true);
  });
});

describe('the screens that draw the stale line only', () => {
  const draws: Array<[string, (s: never) => HTMLElement]> = [
    ['renderHome', (s) => renderHome(s, NOW) as HTMLElement],
    ['renderItem', (s) => renderItem(s, 'q-1', NOW) as HTMLElement],
    ['renderRun', (s) => renderRun(s, null, 'q-1', NOW) as HTMLElement],
  ];
  for (const [name, draw] of draws) {
    it(`${name}: a fresh display draws no status line; a stale one draws staleLine's words`, () => {
      const fresh = draw(state(FRESH) as never);
      expect(fresh.querySelectorAll('.status').length).toBe(0);
      expect(text(fresh)).not.toContain('abc1234');
      const oldState = state(OLD) as never;
      const old = draw(oldState);
      expect(old.querySelectorAll('.status').length).toBe(1);
      expect(text(old.querySelector('.status')!)).toBe(staleLine(oldState, NOW));
      expect(text(old)).not.toContain('abc1234');
    });
  }
});

// ---- the guard (P42) ----

const T0 = new Date('2026-12-02T22:00:00Z');
const GUARD = 600;
const ITEM = 'v2-tap';
const FRESH_AT = '2026-12-02T21:30:00Z';
const STALE_AT = '2026-12-02T01:00:00Z';

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const until = async (label: string, cond: () => boolean) => {
  for (let rounds = 0; rounds < 50 && !cond(); rounds++) {
    await vi.advanceTimersByTimeAsync(0);
    await new Promise((res) => setImmediate(res));
  }
  expect(cond(), label).toBe(true);
};
const go = async (hash: string) => {
  const changed = new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  location.hash = hash;
  await changed;
  await advance(0);
};
const confirm = () => app().querySelector('button.confirm') as HTMLButtonElement | null;
const live = () => confirm() !== null && !confirm()!.disabled;
const statusCount = () => app().querySelectorAll('.status').length;

beforeEach(() => {
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetCardState();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  useAnswering(null);
  resetCardState();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

for (const [name, hash] of [['run card', '#/run/' + ITEM], ['item sheet', '#/item/' + ITEM]] as const) {
  describe(`the stale line coming or going on the ${name} (P42)`, () => {
    const open = async (receivedAt: string) => {
      vi.stubGlobal('innerWidth', 1024);
      const st = answeringState({ receivedAt, display: { ...exampleDisplayV2, built: { ...exampleDisplayV2.built, at: FRESH_AT } } });
      const f = await fakeDeps({ current: null });
      useAnswering(f.deps);
      const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? st : {}) });
      const page = await load(loader, () => {}, [{}, cardSlot, {}, {}, {}, {}]);
      await advance(0);
      await go(hash);
      await until('Confirm is live', live);
      await advance(GUARD);
      expect(tapOk(), 'past the guard').toBe(true);
      return { st, f, page };
    };
    // The page's own refresh draws the screen again when the stale line has changed.
    const redraw = async (page: { refresh: () => Promise<void> }) => {
      await page.refresh();
      await advance(0);
    };
    const guardRestarted = async () => {
      const at = Date.now();
      expect(tapOk(), 'the guard is running again at the draw').toBe(false);
      await advance(at + GUARD - 1 - Date.now());
      expect(tapOk(), 'still ignored at 599 ms').toBe(false);
      await advance(1);
      expect(tapOk(), 'taken at 600 ms').toBe(true);
    };

    it('a draw that adds the stale line restarts the guard: Confirm ignores a tap for 600 ms after it', async () => {
      const { st, page } = await open(FRESH_AT);
      expect(statusCount()).toBe(0);
      st.receivedAt = STALE_AT;
      await redraw(page);
      expect(statusCount(), 'the stale line is drawn').toBe(1);
      await guardRestarted();
    });

    it('a draw that takes the stale line away restarts the guard: Confirm ignores a tap for 600 ms after it', async () => {
      const { st, page } = await open(STALE_AT);
      expect(statusCount()).toBe(1);
      st.receivedAt = FRESH_AT;
      await redraw(page);
      expect(statusCount(), 'the stale line is gone').toBe(0);
      await guardRestarted();
    });

    it('a draw that leaves the stale line as it was does not restart the guard', async () => {
      const { st, page } = await open(STALE_AT);
      expect(statusCount()).toBe(1);
      st.receivedAt = '2026-12-02T01:30:00Z';
      await redraw(page);
      expect(statusCount()).toBe(1);
      expect(tapOk(), 'the guard was not restarted').toBe(true);
    });
  });
}
