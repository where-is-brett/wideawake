// @vitest-environment happy-dom
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { resetChatState } from '../public/app/view-chat.js';
import { load } from '../public/app/router.js';
import { slot as registerSlot } from '../public/app/slots/register.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as sessionSlot } from '../public/app/slots/session.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';
import { slot as switchSlot } from '../public/app/slots/switch.js';
import { slot as undoSlot } from '../public/app/slots/undo.js';

const REAL = [registerSlot, cardSlot, sessionSlot, holdSlot, answersSlot, switchSlot, undoSlot];
const NAMES = ['register', 'card', 'session', 'hold', 'answers', 'switch', 'undo'];
const st = {
  me: { label: 'Me', owner: true },
  chat: true,
  display: exampleDisplay,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [],
  previousVisit: null,
  chats: {},
};
const good = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? st : {}) });

beforeEach(() => {
  resetChatState();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/register';
});

/** The arrays code walks while a draw runs (for-of, indexOf): how a test reaches the router's private lists. */
async function walked(run: () => Promise<unknown>): Promise<unknown[][]> {
  const seen = new Set<unknown[]>();
  const proto = Array.prototype as unknown as Record<string | symbol, unknown>;
  const names: (string | symbol)[] = [Symbol.iterator, 'indexOf'];
  const originals = names.map((n) => proto[n] as (...a: unknown[]) => unknown);
  names.forEach((n, i) => {
    proto[n] = function (this: unknown[], ...a: unknown[]) {
      seen.add(this);
      return originals[i].apply(this, a);
    };
  });
  try {
    await run();
  } finally {
    names.forEach((n, i) => {
      proto[n] = originals[i];
    });
  }
  return [...seen];
}

function expectFrozenArray(arr: unknown[], name: string): void {
  const before = [...arr];
  try {
    expect(Object.isFrozen(arr), name + ' is frozen').toBe(true);
    expect(() => arr.push('x'), name + ' push').toThrow(TypeError);
    expect(() => {
      arr[0] = 'x';
    }, name + ' assignment').toThrow(TypeError);
    expect(arr, name + ' unchanged').toEqual(before);
  } finally {
    if (!Object.isFrozen(arr)) {
      arr.length = 0;
      arr.push(...before);
    }
  }
}

describe("the page router's registries cannot be changed", () => {
  it('the slot list is frozen', async () => {
    const seen = await walked(() => load(good));
    const found = seen.filter((a) => a.length === 7 && a.every((s, i) => s === REAL[i]));
    expect(found.length, 'the slot list was walked').toBeGreaterThan(0);
    for (const arr of found) expectFrozenArray(arr, 'SLOTS');
  });

  it('the slot names are frozen', async () => {
    const seen = await walked(() => load(good));
    const found = seen.filter((a) => a.length === 7 && a.every((n, i) => n === NAMES[i]));
    expect(found.length, 'the slot names were walked').toBeGreaterThan(0);
    for (const arr of found) expectFrozenArray(arr, 'SLOT_NAMES');
  });
});
