// @vitest-environment happy-dom
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { CONFIRM, CONFIRM_MORE, CONFIRM_THIS, W11, W2, W35, W36, resetCardState, tapOk, useAnswering, w30 } from '../public/app/view-confirm.js';
import { HOLD, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import type { FakeOpts } from './fake-answering.ts';


const NOW = new Date('2026-12-02T10:00:00Z'); // 23:00 on 2 December in the tests' zone
const AT = '2026-12-02T08:00:00Z'; // 21:00
const SESSION = { session: 's-open', mode: 'on' as const, until: '2026-12-02T11:30:00Z' };
const COORD = exampleDisplayV2.vocab.coordinator;
const TIMED = `This dashboard holds your answer to this item, given at 21:00. To change it, tell ${COORD} in its session.`;
const UNTIMED = `This dashboard holds your answer to this item. To change it, tell ${COORD} in its session.`;

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const text = () => app().textContent ?? '';
const press = (b: Element) => click(b, () => {});
const buttons = (label: string) => [...app().querySelectorAll('button')].filter((b) => b.textContent === label) as HTMLButtonElement[];
const btn = (label: string) => {
  const b = buttons(label)[0];
  expect(b, 'the button ' + label).toBeDefined();
  return b!;
};
const confirmsIn = (root: Element) => [...root.querySelectorAll('button.confirm')] as HTMLButtonElement[];
const confirmIn = (root: Element) => confirmsIn(root)[0] as HTMLButtonElement | undefined;
const noConfirm = () => {
  expect([...app().querySelectorAll('button.confirm, button.confirm-this')], 'Confirm').toHaveLength(0);
};

const live = (item = 'v2-tap', at: unknown = AT) => answeringState({ liveAnswers: [{ item, at }] });

// The router adds listeners to the window and the document on each load; take them away after each test.
const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
let realWindowAdd: typeof window.addEventListener;
let realDocAdd: typeof document.addEventListener;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  resetCardState();
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
  realWindowAdd = window.addEventListener.bind(window);
  realDocAdd = document.addEventListener.bind(document);
  vi.spyOn(window, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
    if (t === 'hashchange') added.push([window, t, l]);
    realWindowAdd(t, l, o);
  }) as any);
  vi.spyOn(document, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
    if (l !== undefined && t === 'visibilitychange') added.push([document, t, l]);
    realDocAdd(t, l, o);
  }) as any);
});
afterEach(() => {
  resetCardState();
  vi.restoreAllMocks();
  for (const [target, t, l] of added.splice(0)) target.removeEventListener(t, l);
  setVisibility('visible');
  vi.useRealTimers();
});

const realSetTimeout = globalThis.setTimeout;
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => realSetTimeout(r, 4));
    await advance(0);
  }
};

/** Plugs a fresh fake and loads the page on a hash through the real router and the real card slot. */
async function page(hash: string, states: any[], o: FakeOpts = {}, pass = true) {
  const f = await fakeDeps(o);
  useAnswering(f.deps);
  location.hash = hash;
  let n = 0;
  const fetcher = async (url: string) => ok(url === '/api/state' ? states[Math.min(n++, states.length - 1)] : {});
  const handle = await load(fetcher as any, undefined, SLOTS.map((s) => (s === holdSlot ? {} : s)));
  await flush();
  await settle();
  if (pass) await advance(600);
  return { ...f, handle };
}

const SURFACES = [
  ['the sheet', '#/item/v2-tap'],
  ["the run's card", '#/run/alpha/v2-tap'],
  ['the confirmation screen', '#/confirm/v2-tap/proposed'],
] as const;

/** Taps through to the give: the screen's one button, or the card's Confirm. */
async function tapThrough(hash: string) {
  if (hash.startsWith('#/confirm/')) {
    press(btn(CONFIRM_THIS));
  } else {
    press(confirmIn(app())!);
  }
  await settle();
}

describe("W30's words", () => {
  it("W30's words, both forms, exactly as ruled", () => {
    expect(w30(AT, 'the lead', NOW)).toBe('This dashboard holds your answer to this item, given at 21:00. To change it, tell the lead in its session.');
    expect(w30(null, 'the lead', NOW)).toBe('This dashboard holds your answer to this item. To change it, tell the lead in its session.');
    expect(w30(AT, COORD, NOW)).toBe(`This dashboard holds your answer to this item, given at 21:00. To change it, tell ${COORD} in its session.`);
    expect(w30(null, COORD, NOW)).toBe(UNTIMED);
  });
});

describe('W30 from liveAnswers', () => {
  for (const [name, hash] of SURFACES) {
    it(`W30 from liveAnswers, in place of every Confirm: ${name}`, async () => {
      const p = await page(hash, [live()], { current: SESSION });
      expect(text()).toContain(TIMED);
      noConfirm();
      expect(p.log).not.toContain('prepareAnswer');
    });
  }
  it('W30 from liveAnswers, in place of Confirm…, on an item that asks for it', async () => {
    const p = await page('#/item/v2-confirm', [live('v2-confirm')], { current: SESSION });
    expect(text()).toContain(TIMED);
    noConfirm();
    expect(p.log).not.toContain('prepareAnswer');
  });
  for (const [name, hash] of SURFACES) {
    for (const current of [SESSION, null]) {
      it(`W30 stands alone: no session lines beside it: ${name}, ${current ? 'session open' : 'no session'}`, async () => {
        await page(hash, [live()], { current });
        expect(text()).toContain(TIMED);
        for (const gone of [W2, 'Answering is open until', 'The Face ID check is off', 'This is recorded as your decision']) expect(text(), gone).not.toContain(gone);
      });
    }
  }
  it('R3: W30 follows liveAnswers alone, so a deleted receipt shows it falsely', async () => {
    await page('#/item/v2-tap', [answeringState({ liveAnswers: [{ item: 'v2-tap', at: '2020-01-01T08:00:00Z', extra: true }] })], { current: SESSION });
    expect(text()).toContain('This dashboard holds your answer to this item, given at 1 Jan 2020, 21:00.');
    noConfirm();
  });
});

describe('W30 from a live result', () => {
  for (const [name, hash] of SURFACES) {
    it(`W30 from a live result the state does not show: ${name}`, async () => {
      await page(hash, [answeringState({ liveAnswers: [] })], { current: SESSION, prepareAnswers: [{ error: 'live' }] });
      expect(text()).toContain(UNTIMED);
      expect(text()).not.toContain('given at');
      noConfirm();
    });
  }
  it('W30 from a live answer at the ids ask after start', async () => {
    const p = await page('#/item/v2-tap', [answeringState()], { prepareAnswers: [undefined, { error: 'live' }] });
    await tapThrough('#/item/v2-tap');
    expect(p.log.some((l) => l.startsWith('start:'))).toBe(true);
    expect(text()).toContain(UNTIMED);
    noConfirm();
    expect(p.log.filter((l) => l.startsWith('sign:'))).toHaveLength(0);
  });
});

describe('the guard restarts on W30 with no time', () => {
  it('a live ids ask after start on the screen restarts the guard at once', async () => {
    const p = await page('#/confirm/v2-tap/proposed', [answeringState()], { prepareAnswers: [undefined, { error: 'live' }] });
    await tapThrough('#/confirm/v2-tap/proposed');
    expect(p.log.some((l) => l.startsWith('start:'))).toBe(true);
    expect(text()).toContain(UNTIMED);
    noConfirm();
    expect(tapOk()).toBe(false);
    await advance(600);
    expect(tapOk()).toBe(true);
  });
});

describe('W30 from the hand-off', () => {
  for (const [name, hash] of SURFACES) {
    for (const withHook of [false, true]) {
      it(`a live hand-off draws W30 at once, with no Confirm and no other line: ${name}, ${withHook ? 'with' : 'without'} lineForRefusal`, async () => {
        const spy = vi.fn(() => null);
        const p = await page(hash, [answeringState()], { current: SESSION, gives: [{ error: 'live' }], ...(withHook ? { lineForRefusal: spy } : {}) });
        await tapThrough(hash);
        expect(p.log).toContain('give:proposed');
        expect(text()).toContain(UNTIMED);
        expect(text()).not.toContain('given at');
        expect(text()).not.toContain(W35);
        noConfirm();
        expect(tapOk()).toBe(false);
        expect(spy).not.toHaveBeenCalled();
        expect(p.log.slice(p.log.indexOf('give:proposed') + 1)).not.toContain('prepareAnswer');
      });
    }
  }
});

describe('what keeps Confirm', () => {
  for (const [name, o, line] of [
    ['W11', { current: SESSION, gives: [{ error: 'ended' }] }, W11],
    ['W35', { current: SESSION, gives: [{ error: 'other' }] }, W35],
    ['W36', { starts: [{ error: 'refused' }] }, W36],
  ] as [string, FakeOpts, string][]) {
    it(`refusals keep Confirm: ${name} on the screen`, async () => {
      await page('#/confirm/v2-tap/proposed', [answeringState()], o);
      press(btn(CONFIRM_THIS));
      await settle();
      expect(text()).toContain(line);
      expect(text()).not.toContain('This dashboard holds your answer');
      expect(buttons(CONFIRM_THIS)).toHaveLength(1);
    });
  }
  it('refusals keep Confirm: the sheet after W35', async () => {
    await page('#/item/v2-tap', [answeringState()], { current: SESSION, gives: [{ error: 'other' }] });
    await tapThrough('#/item/v2-tap');
    expect(text()).toContain(W35);
    expect(confirmsIn(app())).toHaveLength(1);
  });
  it('an item not in liveAnswers keeps Confirm', async () => {
    await page('#/item/v2-tap', [live('v2-confirm')], { current: SESSION });
    expect(text()).not.toContain('This dashboard holds your answer');
    expect(confirmsIn(app())).toHaveLength(1);
  });
});

describe('a live entry with a view open', () => {
  it('a live entry arriving with a view open takes Confirm away at once and restarts the guard', async () => {
    const p = await page('#/item/v2-tap', [answeringState(), live()], { current: SESSION });
    expect(confirmsIn(app())).toHaveLength(1);
    expect(tapOk()).toBe(true);
    await p.handle.refresh();
    await flush();
    expect(text()).toContain(TIMED);
    noConfirm();
    expect(tapOk()).toBe(false);
    await advance(600);
    expect(tapOk()).toBe(true);
  });
});

describe('a mark from the state follows liveAnswers; a mark from a live result stays', () => {
  it('a state entry present then gone with the view open: W30, then Confirm back as a new face, the line again, and prepare asked once', async () => {
    const extra = () => {
      const p = document.createElement('p');
      p.textContent = 'a later line';
      return p;
    };
    const p = await page('#/item/v2-tap', [live(), answeringState()], { lineFor: () => ({ line: extra(), confirm: true }) });
    expect(text()).toContain(TIMED);
    expect(text()).not.toContain('a later line');
    noConfirm();
    expect(p.log).not.toContain('prepare');
    await advance(600);
    await p.handle.refresh();
    await settle();
    expect(text()).not.toContain('This dashboard holds your answer');
    expect(text()).toContain('a later line');
    expect(confirmsIn(app())).toHaveLength(1);
    expect(tapOk()).toBe(false);
    expect(p.log.filter((l) => l === 'prepare')).toHaveLength(1);
    expect(p.log.filter((l) => l === 'prepareAnswer')).toHaveLength(1);
    await advance(600);
    expect(tapOk()).toBe(true);
  });
  it('a mark from a live result stays when a later state has no entry', async () => {
    const p = await page('#/item/v2-tap', [answeringState(), answeringState()], { current: SESSION, prepareAnswers: [{ error: 'live' }] });
    expect(text()).toContain(UNTIMED);
    await p.handle.refresh();
    await settle();
    expect(text()).toContain(UNTIMED);
    noConfirm();
  });
  it('a state mark, then a live result: W30 with no time stays after the entry goes', async () => {
    const p = await page('#/item/v2-tap', [answeringState(), live(), answeringState()], { prepareAnswers: [undefined, HOLD] });
    press(confirmIn(app())!);
    await settle();
    await p.handle.refresh(); // the entry arrives while the ids ask is in flight
    await settle();
    p.settle('prepareAnswer', { error: 'live' });
    await settle();
    expect(text()).toContain(UNTIMED);
    await p.handle.refresh(); // the entry is gone
    await settle();
    expect(text()).toContain(UNTIMED);
    expect(text()).not.toContain('given at');
    noConfirm();
  });
});

describe('off, and misshapen entries', () => {
  const offStates: [string, any][] = [
    ['answering null', () => answeringState({ answering: null, liveAnswers: [{ item: 'v2-tap', at: AT }] })],
    ['answering missing', () => answeringState({ answering: undefined, liveAnswers: [{ item: 'v2-tap', at: AT }] })],
    ['answering an array', () => answeringState({ answering: [], liveAnswers: [{ item: 'v2-tap', at: AT }] })],
    ['answering a string', () => answeringState({ answering: 'on', liveAnswers: [{ item: 'v2-tap', at: AT }] })],
    ['me missing', () => answeringState({ me: undefined, liveAnswers: [{ item: 'v2-tap', at: AT }] })],
    ['another reader', () => answeringState({ me: { label: 'Me', owner: false }, liveAnswers: [{ item: 'v2-tap', at: AT }] })],
    ['a version-1 display', () => answeringState({ display: { ...structuredClone(exampleDisplayV2), format: 1 }, liveAnswers: [{ item: 'v2-tap', at: AT }] })],
  ];
  for (const [name, make] of offStates) {
    it(`off: no W30, ${name}`, async () => {
      await page('#/item/v2-tap', [make()], { current: SESSION });
      expect(text()).not.toContain('This dashboard holds your answer');
      expect(confirmsIn(app())).toHaveLength(0);
      // Part A's card: the plain bar, with no answer rows.
      expect(app().querySelector('.answer-bar')).not.toBeNull();
      expect(app().querySelector('.answer-rows')).toBeNull();
    });
  }
  const misshapen: [string, any][] = [
    ['at a number', [{ item: 'v2-tap', at: 5 }]],
    ['item missing', [{ at: AT }]],
    ['liveAnswers an object', { 'v2-tap': AT }],
  ];
  for (const [name, entries] of misshapen) {
    it(`misshapen entries draw no W30: ${name}`, async () => {
      await page('#/item/v2-tap', [answeringState({ liveAnswers: entries })], { current: SESSION });
      expect(text()).not.toContain('This dashboard holds your answer');
      expect(confirmsIn(app())).toHaveLength(1);
    });
  }
});

describe('the clear of a state mark: one ask, and no stale refusal', () => {
  const extra = () => {
    const p = document.createElement('p');
    p.textContent = 'a later line';
    return p;
  };
  const count = (log: string[]) => log.filter((l) => l === 'prepareAnswer').length;

  it('M1: on a given view whose line keeps Confirm, the clear asks for ids once', async () => {
    let confirm = false;
    const p = await page('#/item/v2-tap', [answeringState(), live(), answeringState()], { current: SESSION, lineFor: () => (confirm ? { line: extra(), confirm: true } : null) });
    await tapThrough('#/item/v2-tap');
    expect(p.log).toContain('give:proposed');
    await p.handle.refresh(); // the entry arrives
    await settle();
    expect(text()).toContain(TIMED);
    confirm = true;
    const before = count(p.log);
    await p.handle.refresh(); // the entry is gone while the line keeps Confirm
    await settle();
    expect(text()).not.toContain('This dashboard holds your answer');
    expect(text()).toContain('a later line');
    expect(count(p.log) - before).toBe(1);
  });

  it('M1: with the Undo ask still in flight, the clear asks nothing more', async () => {
    const p = await page('#/item/v2-tap', [answeringState(), live(), answeringState()], { current: SESSION, prepareAnswers: [undefined, HOLD], lineFor: () => ({ line: extra(), confirm: true }) });
    await tapThrough('#/item/v2-tap');
    expect(count(p.log)).toBe(1);
    await p.handle.refresh(); // the entry arrives, and the Undo ask goes out and is held
    await settle();
    expect(count(p.log)).toBe(2);
    await p.handle.refresh(); // the entry is gone
    await settle();
    expect(count(p.log)).toBe(2);
    p.settle('prepareAnswer', undefined);
    await settle();
    expect(count(p.log)).toBe(2);
  });

  it('M2: after the clear and a good prepare, an earlier W36 is not drawn beside an enabled Confirm', async () => {
    const p = await page('#/item/v2-tap', [answeringState(), live(), answeringState()], { current: SESSION, prepareAnswers: [{ error: 'other' }] });
    expect(text()).toContain(W36);
    await p.handle.refresh(); // the entry arrives
    await settle();
    expect(text()).toContain(TIMED);
    await p.handle.refresh(); // the entry is gone, and the fresh ask succeeds
    await settle();
    expect(text()).not.toContain('This dashboard holds your answer');
    expect(count(p.log)).toBe(2);
    await advance(600);
    expect(text()).not.toContain(W36);
    expect(confirmsIn(app())).toHaveLength(1);
    expect(confirmsIn(app())[0]!.disabled).toBe(false);
  });

  it('M2: an earlier W36 on the screen is not drawn beside an enabled Confirm after the clear', async () => {
    const p = await page('#/confirm/v2-tap/proposed', [answeringState(), live(), answeringState()], { starts: [{ error: 'refused' }] });
    press(btn(CONFIRM_THIS));
    await settle();
    expect(text()).toContain(W36);
    await p.handle.refresh();
    await settle();
    expect(text()).toContain(TIMED);
    await p.handle.refresh();
    await settle();
    await advance(600);
    expect(text()).not.toContain(W36);
    expect(buttons(CONFIRM_THIS)).toHaveLength(1);
    expect(buttons(CONFIRM_THIS)[0]!.disabled).toBe(false);
  });

  it('M3: a result mark, then a state entry, then the entry gone: W30 stays and no Confirm', async () => {
    const p = await page('#/item/v2-tap', [answeringState(), live(), answeringState()], { current: SESSION, prepareAnswers: [{ error: 'live' }] });
    expect(text()).toContain(UNTIMED);
    await p.handle.refresh(); // the entry arrives over the result mark
    await settle();
    expect(text()).toContain('This dashboard holds your answer');
    await p.handle.refresh(); // the entry is gone
    await settle();
    await advance(600);
    expect(text()).toContain(UNTIMED);
    expect(text()).not.toContain('given at');
    noConfirm();
    expect(count(p.log)).toBe(1);
  });
});
