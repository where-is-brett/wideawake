// @vitest-environment happy-dom
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { CONFIRM, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { HOLD, answeringState, fakeDeps } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';


const NOW = new Date('2026-12-02T12:00:00Z');
const AT = '2026-12-02T10:00:00Z';
const SESSION = { session: 's-open', mode: 'on' as const, until: '2026-12-02T13:30:00Z' };

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const btn = (label: string) => {
  const b = [...app().querySelectorAll('button')].find((x) => x.textContent === label);
  expect(b, 'the button ' + label).toBeDefined();
  return b as HTMLButtonElement;
};
const confirmIn = (root: Element) => [...root.querySelectorAll('button.confirm')][0] as HTMLButtonElement | undefined;
const live = () => answeringState({ liveAnswers: [{ item: 'v2-tap', at: AT }] });
const realSetTimeout = globalThis.setTimeout;
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => realSetTimeout(r, 4));
    await advance(0);
  }
};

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
  vi.useRealTimers();
});

/** Loads the page through the real router and card slot; the sign is held until the test lets it go, and each give is recorded. */
async function page(hash: string, states: any[], o: Parameters<typeof fakeDeps>[0] = {}, plug = true) {
  const f = await fakeDeps(o);
  const signed: string[] = [];
  const gave: any[] = [];
  let release: (() => void) | null = null;
  const realSign = f.deps.visitKey.sign;
  f.deps.visitKey.sign = (hash: string) => {
    signed.push(hash);
    const sig = realSign(hash);
    return new Promise((resolve) => {
      release = () => resolve(sig);
    });
  };
  const realGive = f.deps.give;
  f.deps.give = (s: any) => {
    gave.push(s);
    return realGive(s);
  };
  if (plug) useAnswering(f.deps);
  location.hash = hash;
  let n = 0;
  const fetcher = async (url: string) => ok(url === '/api/state' ? states[Math.min(n++, states.length - 1)] : {});
  const handle = await load(fetcher as any, undefined, SLOTS.map((s) => (s === holdSlot ? {} : s)));
  await flush();
  await settle();
  await advance(600);
  return { ...f, handle, signed, gave, letSignGo: () => release!(), signHeld: () => release !== null };
}

const refreshes = async (p: { handle: { refresh(): Promise<void> } }, times: number) => {
  for (let i = 0; i < times; i++) {
    await p.handle.refresh();
    await settle();
  }
};

describe('give gets the answer whose hash was signed', () => {
  it("give gets the answer whose hash was signed, when the state's live mark comes and goes during the sign", async () => {
    const p = await page('#/item/v2-tap', [answeringState(), live(), answeringState()], { current: SESSION });
    press();
    await settle();
    expect(p.signHeld()).toBe(true);
    expect(p.signed).toEqual(['h-proposed']);
    await refreshes(p, 2); // the mark comes, then goes: a fresh ask lands during the sign
    expect(p.log.filter((l) => l === 'prepareAnswer')).toHaveLength(2);
    p.letSignGo();
    await settle();
    expect(p.gave).toHaveLength(1);
    expect(p.gave[0].answer.offers[p.gave[0].key].hash).toBe(p.signed[0]);
    expect(p.gave[0].signature).toBe('sig-' + p.signed[0]);
  });

  it('give gets the answer whose hash was signed, when a late open ids ask lands during the sign', async () => {
    const p = await page('#/item/v2-tap', [answeringState(), live(), answeringState()], { current: SESSION, prepareAnswers: [undefined, HOLD] });
    press();
    await settle();
    expect(p.signed).toEqual(['h-proposed']);
    await refreshes(p, 2); // the clear's ask is held in flight
    p.settle('prepareAnswer'); // and lands during the sign
    await settle();
    p.letSignGo();
    await settle();
    expect(p.gave).toHaveLength(1);
    expect(p.gave[0].answer.offers[p.gave[0].key].hash).toBe(p.signed[0]);
  });
});

describe('the open ask is an ask in flight', () => {
  it('the open ask counts as an ask in flight: a clear during it makes no second ask', async () => {
    const p = await page('#/item/v2-tap', [answeringState(), live(), answeringState(), live(), answeringState()], { current: SESSION, prepareAnswers: [undefined, HOLD] });
    await refreshes(p, 2); // the mark comes and goes: a fresh open ask, held in flight
    expect(p.log.filter((l) => l === 'prepareAnswer')).toHaveLength(2);
    await refreshes(p, 2); // the mark comes and goes again while that ask is in flight
    expect(p.log.filter((l) => l === 'prepareAnswer')).toHaveLength(2);
  });
});

describe('W34 waits for the plug', () => {
  it('W34 waits for the plug: nothing plugged draws no key line, a plugged fake draws it', async () => {
    await page('#/settings', [answeringState()], {}, false);
    expect(app().querySelectorAll('[data-setting="key"]')).toHaveLength(0);
    resetCardState();
    document.body.replaceChildren(document.createElement('main'));
    document.body.firstElementChild!.id = 'app';
    await page('#/settings', [answeringState()], {}, true);
    expect(app().querySelectorAll('[data-setting="key"]')).toHaveLength(1);
  });
});

function press() {
  click(confirmIn(app())!, () => {});
}
