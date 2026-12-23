// @vitest-environment happy-dom
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { CANCEL, CONFIRM, CONFIRM_MORE, CONFIRM_THIS, answeringChanged, confirmTap, openView, resetCardState, showFace, useAnswering } from '../public/app/view-confirm.js';
import { answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import type { FakeOpts } from './fake-answering.ts';


const T0 = new Date('2026-12-02T22:00:00Z');
const T0MS = T0.getTime();
const SESSION = { session: 's-open', mode: 'on' as const, until: '2026-12-02T23:30:00Z' };
const OPENED_Q = 'Which colour for the submit button?';
const NEW_Q = 'Which colour for the cancel button?';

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
const count = (log: string[], name: string) => log.filter((l) => l === name).length;
const press = (b: Element) => click(b, () => {});
const buttons = (label: string) => [...app().querySelectorAll('button')].filter((b) => b.textContent === label) as HTMLButtonElement[];
const btn = (label: string) => {
  const b = buttons(label)[0];
  expect(b, 'the button ' + label).toBeDefined();
  return b!;
};
const confirmsIn = (root: Element) => [...root.querySelectorAll('button.confirm')] as HTMLButtonElement[];
const confirmIn = (root: Element) => confirmsIn(root)[0] as HTMLButtonElement | undefined;
const para = (t: string) => {
  const p = document.createElement('p');
  p.textContent = t;
  return p;
};
const must = <T>(v: T | null): T => {
  expect(v).not.toBeNull();
  return v as T;
};

/** The display with each item edited, as a state. */
const stateWith = (edit: (items: Record<string, any>, d: any) => void, over: Record<string, unknown> = {}) => {
  const d = structuredClone(exampleDisplayV2) as any;
  const items: Record<string, any> = Object.fromEntries(d.items.map((i: any) => [i.id, i]));
  edit(items, d);
  return answeringState({ display: d, ...over });
};
const field = (it: any, name: string, nth = 0) => it.fields.filter((f: any) => f.name === name)[nth];
const setBy = (it: any, by: string) => {
  field(it, 'by').text = by;
};
const withNewQuestion = (over: Record<string, unknown> = {}) =>
  stateWith((i) => {
    field(i['v2-confirm'], 'question').text = NEW_Q;
  }, over);

// The router adds listeners to the window and the document on each load; take them away after each test so a
// stale load never draws over a later test through the module's one open view.
const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
let realWindowAdd: typeof window.addEventListener;
let realDocAdd: typeof document.addEventListener;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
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

/** Plugs a fresh fake and loads the page on a hash through the real router and the real card slot. */
async function page(hash: string, states: any[], o: FakeOpts = {}, pass = true) {
  const f = await fakeDeps(o);
  useAnswering(f.deps);
  location.hash = hash;
  let n = 0;
  const fetcher = async (url: string) => ok(url === '/api/state' ? states[Math.min(n++, states.length - 1)] : {});
  const handle = await load(fetcher as any, undefined, SLOTS.map((s) => (s === holdSlot ? {} : s)));
  await flush();
  await settle(); // the hash set above reaches the router's listener late
  if (pass) await advance(600);
  return { ...f, handle };
}
/** Lets the real asynchronous steps of a started session (the authenticator) finish. */
const realSetTimeout = globalThis.setTimeout;
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => realSetTimeout(r, 4));
    await advance(0);
  }
};
const go = async (hash: string) => {
  location.hash = hash;
  await settle();
};
const cardOf = () => app().querySelector('.run-card')?.getAttribute('data-item') ?? null;

describe('a refresh never changes an open view', () => {
  it('a refresh with a changed item keeps the open screen and signs the hash it opened with', async () => {
    const changed = stateWith((i) => {
      field(i['v2-confirm'], 'question').text = NEW_Q;
      const opts = [0, 1, 2].map((n) => field(i['v2-confirm'], 'option', n));
      const texts = opts.map((o) => o.text).reverse();
      opts.forEach((o, n) => (o.text = texts[n]));
      setBy(i['v2-confirm'], 'tap');
    });
    const p = await page('#/confirm/v2-confirm/option-2', [answeringState(), changed]);
    const before = text();
    expect(before).toContain(OPENED_Q);
    await p.handle.refresh();
    await flush();
    expect(text()).toBe(before);
    expect(text()).not.toContain(NEW_Q);
    const at = p.log.length;
    press(btn(CONFIRM_THIS));
    // Real signing: wait for the last entry, up to 5 s, then once more so that an entry too many is seen.
    const limit = performance.now() + 5000;
    while (!p.log.slice(at).includes('give:option-2') && performance.now() < limit) await settle();
    await settle();
    expect(p.log.slice(at)).toEqual(['start:p1', 'prepareAnswer', 'sign:h2-option-2', 'give:option-2']);
    expect(count(p.log, 'prepareAnswer')).toBe(2);
    for (const args of p.askArgs) {
      const shown = (args[1] as any).items[0];
      expect(shown.id).toBe('v2-confirm');
      expect(field(shown, 'question').text).toBe(OPENED_Q);
      expect(field(shown, 'by').text).toBe('confirm');
    }
  });

  for (const [name, hash] of [['the open sheet', '#/item/v2-confirm'], ['a run\'s card', '#/run/alpha/v2-confirm']] as const) {
    it(`a refresh with a changed item keeps ${name}`, async () => {
      const changed = stateWith((i) => {
        field(i['v2-confirm'], 'question').text = NEW_Q;
        const opts = [0, 1, 2].map((n) => field(i['v2-confirm'], 'option', n));
        const texts = opts.map((o) => o.text).reverse();
        opts.forEach((o, n) => (o.text = texts[n]));
        setBy(i['v2-confirm'], 'tap');
      });
      const p = await page(hash, [answeringState(), changed]);
      expect(text()).toContain(OPENED_Q);
      const before = text();
      await p.handle.refresh();
      await flush();
      expect(text()).toBe(before);
      expect(text()).not.toContain(NEW_Q);
      expect(text()).toContain('Blue');
    });
  }

  describe('a refresh that reorders a run keeps the open card', () => {
    const reordered = () =>
      stateWith((i) => {
        i['v2-tap'].order = 0;
      });
    for (const hash of ['#/run', '#/run/alpha']) {
      it(`under ${hash} (change F)`, async () => {
        const p = await page(hash, [answeringState(), reordered()]);
        expect(cardOf()).toBe('v2-confirm');
        await p.handle.refresh();
        await flush();
        expect(cardOf()).toBe('v2-confirm');
        expect(text()).toContain(OPENED_Q);
      });
      it(`with answering off, the same refresh draws the first card, as Part A does (${hash})`, async () => {
        const off = (s: any) => ({ ...s, answering: null });
        const p = await page(hash, [off(answeringState()), off(reordered())]);
        expect(cardOf()).toBe('v2-confirm');
        await p.handle.refresh();
        await flush();
        expect(cardOf()).toBe('v2-tap');
      });
    }
  });

  it('an open view whose item becomes session keeps its snapshot and signs its hash (change F), on the screen', async () => {
    const changed = stateWith((i) => setBy(i['v2-confirm'], 'session'));
    const p = await page('#/confirm/v2-confirm/option-2', [answeringState(), changed]);
    const before = text();
    await p.handle.refresh();
    await flush();
    expect(text()).toBe(before);
    const at = p.log.length;
    press(btn(CONFIRM_THIS));
    await settle();
    expect(p.log.slice(at)).toEqual(['start:p1', 'prepareAnswer', 'sign:h2-option-2', 'give:option-2']);
    for (const args of p.askArgs) expect(field((args[1] as any).items[0], 'by').text).toBe('confirm');
  });

  it('an open view whose item becomes session keeps its snapshot and signs its hash (change F), on the sheet', async () => {
    const changed = stateWith((i) => setBy(i['v2-confirm'], 'session'));
    const p = await page('#/item/v2-confirm', [answeringState(), changed], { current: SESSION });
    const before = text();
    await p.handle.refresh();
    await flush();
    expect(text()).toBe(before);
    press(confirmIn(app())!);
    await settle();
    expect(location.hash).toBe('#/confirm/v2-confirm/proposed');
    await advance(600);
    const at = p.log.length;
    press(btn(CONFIRM_THIS));
    await advance(0);
    expect(p.log.slice(at)).toEqual(['sign:h-proposed', 'give:proposed']);
    for (const args of p.askArgs) expect(field((args[1] as any).items[0], 'by').text).toBe('confirm');
  });

  it('an open view whose item gains a barred character keeps its snapshot and signs its hash (change F)', async () => {
    const barred = stateWith((i) => {
      field(i['v2-confirm'], 'option', 1).text += '\u202E';
    });
    const p = await page('#/confirm/v2-confirm/option-2', [answeringState(), barred]);
    const before = text();
    expect(before).toContain('Black');
    await p.handle.refresh();
    await flush();
    expect(text()).toBe(before);
    expect(text()).not.toContain('\u202E');
    const at = p.log.length;
    press(btn(CONFIRM_THIS));
    await settle();
    expect(p.log.slice(at)).toEqual(['start:p1', 'prepareAnswer', 'sign:h2-option-2', 'give:option-2']);
    for (const args of p.askArgs) expect(field((args[1] as any).items[0], 'option', 1).text).toBe('Black');
  });

  it('a refresh that changes nothing he sees does not restart the guard', async () => {
    const heldOnly = stateWith(() => {}, { holds: ['v2-confirm'] });
    const p = await page('#/item/v2-tap', [answeringState(), heldOnly], { current: SESSION }, false);
    expect(Date.now()).toBe(T0MS);
    await advance(400);
    await p.handle.refresh();
    await flush();
    await advance(200);
    expect(Date.now()).toBe(T0MS + 600);
    press(confirmIn(app())!);
    await advance(0);
    expect(p.log.filter((l) => l.startsWith('give:'))).toEqual(['give:proposed']);
  });

  it('leaving and coming back opens afresh: new ids, and the guard restarted', async () => {
    const p = await page('#/item/v2-confirm', [answeringState()], { current: SESSION });
    expect(count(p.log, 'prepareAnswer')).toBe(1);
    await go('#/list');
    await advance(5000);
    await go('#/item/v2-confirm');
    expect(count(p.log, 'prepareAnswer')).toBe(2);
    await advance(0);
    press(confirmIn(app())!);
    expect(location.hash).toBe('#/item/v2-confirm');
    await advance(600);
    press(confirmIn(app())!);
    expect(location.hash).toBe('#/confirm/v2-confirm/proposed');
  });

  it('the item gone closes the view: it comes back with the new text, and asks afresh', async () => {
    const gone = stateWith((i, d) => {
      d.items = d.items.filter((x: any) => x.id !== 'v2-confirm');
    });
    const p = await page('#/item/v2-confirm', [answeringState(), gone, withNewQuestion()]);
    expect(text()).toContain(OPENED_Q);
    await p.handle.refresh();
    await flush();
    expect(text()).toContain('That one is no longer waiting.');
    await p.handle.refresh();
    await flush();
    expect(text()).toContain(NEW_Q);
    expect(text()).not.toContain(OPENED_Q);
    expect(count(p.log, 'prepareAnswer')).toBe(2);
  });

  it('the item gone closes the view, also on a run\'s card', async () => {
    const gone = stateWith((i, d) => {
      d.items = d.items.filter((x: any) => x.id !== 'v2-confirm');
    });
    const p = await page('#/run/alpha/v2-confirm', [answeringState(), gone, withNewQuestion()]);
    await p.handle.refresh();
    await flush();
    await p.handle.refresh();
    await flush();
    expect(text()).toContain(NEW_Q);
    // the card drawn while the item was gone opened its own view, so the new ask is the third
    expect(count(p.log, 'prepareAnswer')).toBe(3);
  });

  it('answering turning off closes the view: Part A\'s card, and a fresh ask when it is on again', async () => {
    const off = withNewQuestion({ answering: null });
    const on = stateWith((i) => {
      field(i['v2-confirm'], 'question').text = 'A third question?';
    });
    const p = await page('#/item/v2-confirm', [answeringState(), off, on]);
    await p.handle.refresh();
    await flush();
    expect(text()).toContain(NEW_Q);
    expect(confirmsIn(app()).length).toBe(0);
    // Part A's card: the plain bar, with no answer rows.
    expect(app().querySelector('.answer-bar')).not.toBeNull();
    expect(app().querySelector('.answer-rows')).toBeNull();
    await p.handle.refresh();
    await flush();
    expect(text()).toContain('A third question?');
    expect(count(p.log, 'prepareAnswer')).toBe(2);
  });

  it('a session item redraws as Part A does', async () => {
    const q = (s: string) =>
      stateWith((i) => {
        field(i['v2-session'], 'question').text = s;
      });
    const p = await page('#/item/v2-session', [q('Do we need a second reviewer?'), q('Do we need a third reviewer?')]);
    expect(text()).toContain('Do we need a second reviewer?');
    await p.handle.refresh();
    await flush();
    expect(text()).toContain('Do we need a third reviewer?');
    expect(p.log).toEqual([]);
  });
});

describe('carries: the ids ask once per Undo (coordinator)', () => {
  const lineOn = () => ({ line: para('undone'), confirm: true });

  it('after an Undo whose ids ask is refused, later passes and same-item opens ask nothing more until a new view opens', async () => {
    const refusals = Array.from({ length: 12 }, () => ({ error: 'guard' }));
    const f = await fakeDeps({ current: SESSION, prepareAnswers: [undefined, ...refusals] });
    useAnswering(f.deps);
    const state = answeringState();
    const view = must(openView(state, 'v2-tap', { key: 'item', from: null }));
    await flush();
    showFace('face');
    await advance(600);
    expect(await confirmTap(view, 'proposed')).toBe('given');
    f.setLineFor(lineOn);
    answeringChanged();
    await flush();
    await flush();
    const after = count(f.log, 'prepareAnswer');
    expect(after).toBe(2);
    for (let i = 0; i < 3; i++) {
      answeringChanged();
      await flush();
    }
    for (let i = 0; i < 2; i++) {
      must(openView(state, 'v2-tap', { key: 'item', from: null }));
      await flush();
    }
    expect(count(f.log, 'prepareAnswer')).toBe(after);
    must(openView(state, 'v2-confirm', { key: 'item', from: null }));
    await flush();
    expect(count(f.log, 'prepareAnswer')).toBe(after + 1);
  });

  it('a second Undo on the same view, after a second given tap, clears the refusal mark once again', async () => {
    const f = await fakeDeps({ prepares: [undefined, { error: 'mode' }, undefined, { error: 'mode' }] });
    useAnswering(f.deps);
    const state = answeringState();
    const view = must(openView(state, 'v2-tap', { key: 'item', from: null }));
    await flush();
    showFace('face');
    await advance(600);
    expect(await confirmTap(view, 'proposed')).toBe('given');
    f.setCurrent(null);
    answeringChanged();
    await flush();
    expect(count(f.log, 'prepare')).toBe(2); // refused: the mark is set
    f.setLineFor(lineOn);
    answeringChanged(); // the first Undo
    await flush();
    await flush();
    expect(count(f.log, 'prepare')).toBe(3);
    f.setLineFor(undefined);
    await advance(600);
    expect(await confirmTap(view, 'proposed')).toBe('given');
    f.setCurrent(null);
    answeringChanged();
    await flush();
    expect(count(f.log, 'prepare')).toBe(4); // refused again
    f.setLineFor(lineOn);
    answeringChanged(); // the second Undo
    await flush();
    await flush();
    expect(count(f.log, 'prepare')).toBe(5);
  });
});

describe('carries: the confirmation screen moves on only while he is still on it (m-6)', () => {
  /** The screen through the router, with a give that waits until released. */
  async function waiting(states: any[]) {
    const p = await page('#/confirm/v2-confirm/proposed', states, { current: SESSION });
    const real = p.deps.give;
    let release: () => void = () => {};
    p.deps.give = (signed: unknown) => new Promise((r) => (release = () => r(real(signed))));
    press(btn(CONFIRM_THIS));
    await advance(0);
    return { p, release: () => release() };
  }
  it('he leaves while give is in flight: the hash is not moved', async () => {
    const w = await waiting([answeringState()]);
    await go('#/list');
    w.release();
    await advance(0);
    expect(w.p.log.slice(-1)).toEqual(['give:proposed']);
    expect(location.hash).toBe('#/list');
  });
  it('he leaves and comes back to the same screen while give is in flight: no move (a)', async () => {
    const w = await waiting([answeringState()]);
    await go('#/list');
    await go('#/confirm/v2-confirm/proposed');
    w.release();
    await advance(0);
    expect(w.p.log.slice(-1)).toContain('give:proposed');
    expect(location.hash).toBe('#/confirm/v2-confirm/proposed');
  });
  it('he stays: it moves to the item', async () => {
    const w = await waiting([answeringState()]);
    w.release();
    await advance(0);
    expect(location.hash).toBe('#/item/v2-confirm');
  });
  it('a same-screen redraw during give: it still moves', async () => {
    const w = await waiting([answeringState(), withNewQuestion()]);
    await w.p.handle.refresh();
    await flush();
    w.release();
    await advance(0);
    expect(location.hash).toBe('#/item/v2-confirm');
  });
});

describe('carries: after a refused tap the next tap is taken again', () => {
  type Where = 'start' | 'sign' | 'give';
  const outcomes: [Where, string, (r: { settle: (v: unknown) => void; fail: () => void }) => void][] = [
    ['start', 'fails', (r) => r.settle({ error: 'x' })],
    ['start', 'is dismissed', (r) => r.settle({ error: 'dismissed' })],
    ['sign', 'fails', (r) => r.fail()],
    ['give', 'fails', (r) => r.fail()],
  ];
  for (const [where, what, act] of outcomes) {
    it(`when ${where} ${what}`, async () => {
      const p = await page('#/item/v2-tap', [answeringState()], where === 'start' ? {} : { current: SESSION });
      let settle: (v: unknown) => void = () => {};
      let fail: () => void = () => {};
      const hold = () =>
        new Promise((res, rej) => {
          settle = res;
          fail = () => rej(new Error('down'));
        });
      if (where === 'start') p.deps.visitKey.start = hold;
      if (where === 'sign') p.deps.visitKey.sign = hold;
      if (where === 'give') p.deps.give = hold;
      press(confirmIn(app())!);
      await advance(0);
      act({ settle: (v) => settle(v), fail: () => fail() });
      await advance(0);
      await advance(600);
      expect(confirmIn(app())!.hasAttribute('disabled')).toBe(false);
      press(confirmIn(app())!);
      await advance(0);
      expect(app().querySelector('.answer-bar button.confirm')!.hasAttribute('disabled')).toBe(true);
    });
  }
});

describe('carries: a run on the bare hash moves on from the card he answered', () => {
  const first = (s: any) =>
    stateWith((i) => {
      i['v2-tap'].order = 0;
    }, s);
  const reordered = () =>
    stateWith((i) => {
      i['v2-tap'].order = 0;
      i['v2-session'].order = -1;
    });
  it('a reorder refresh while give is in flight keeps the card, and after given the hash moves to the card after it', async () => {
    const p = await page('#/run', [first({}), reordered()], { current: SESSION });
    expect(cardOf()).toBe('v2-tap');
    const real = p.deps.give;
    let release: () => void = () => {};
    p.deps.give = (signed: unknown) => new Promise((r) => (release = () => r(real(signed))));
    press(confirmIn(app())!);
    await advance(0);
    await p.handle.refresh();
    await flush();
    expect(cardOf()).toBe('v2-tap');
    expect(app().querySelector('a.run-next')!.getAttribute('href')).toBe('#/run/v2-confirm');
    release();
    await advance(0);
    expect(p.log).toContain('give:proposed');
    expect(location.hash).toBe('#/run/v2-confirm');
  });
});

describe('carries: no move fires from another card (second half)', () => {
  it('on the bare run, a refresh that switches answering off and reorders: after given the hash stays', async () => {
    const first = stateWith((i) => {
      i['v2-tap'].order = 0;
    });
    const offAndReordered = stateWith(
      (i) => {
        i['v2-tap'].order = 0;
        i['v2-confirm'].order = -1;
      },
      { answering: null },
    );
    const p = await page('#/run', [first, offAndReordered], { current: SESSION });
    expect(cardOf()).toBe('v2-tap');
    const real = p.deps.give;
    let release: () => void = () => {};
    p.deps.give = (signed: unknown) => new Promise((r) => (release = () => r(real(signed))));
    press(confirmIn(app())!);
    await advance(0);
    await p.handle.refresh();
    await flush();
    expect(cardOf()).toBe('v2-confirm');
    release();
    await advance(0);
    expect(p.log).toContain('give:proposed');
    expect(location.hash).toBe('#/run');
  });
});

describe('carries: a run card does not move on after he left and came back (probe)', () => {
  for (const hash of ['#/run', '#/run/alpha']) {
    it(`under ${hash}`, async () => {
      const first = stateWith((i) => {
        i['v2-tap'].order = 0;
      });
      const p = await page(hash, [first], { current: SESSION });
      expect(cardOf()).toBe('v2-tap');
      const real = p.deps.give;
      let release: () => void = () => {};
      p.deps.give = (signed: unknown) => new Promise((r) => (release = () => r(real(signed))));
      press(confirmIn(app())!);
      await advance(0);
      await go('#/list');
      await go(hash);
      expect(cardOf()).toBe('v2-tap');
      release();
      await advance(0);
      expect(p.log).toContain('give:proposed');
      expect(location.hash).toBe(hash);
    });
  }
});

describe('the screen keeps its snapshot when the refreshed item stops offering the key (I-1)', () => {
  const shows = () => {
    expect(text()).toContain('Your answer');
    expect(buttons(CONFIRM_THIS).length).toBe(1);
    expect(buttons(CANCEL).length).toBe(1);
    expect(text()).not.toContain('Nothing here.');
  };
  it('a refresh makes the proposal equal the open option: the screen stays as opened', async () => {
    const same = stateWith((i) => {
      field(i['v2-confirm'], 'proposal').text = 'Black';
    });
    const p = await page('#/confirm/v2-confirm/option-2', [answeringState(), same]);
    shows();
    const before = text();
    await p.handle.refresh();
    await flush();
    shows();
    expect(text()).toBe(before);
  });
  it('a refresh removes the open option: the screen stays as opened', async () => {
    const fewer = stateWith((i) => {
      const it = i['v2-confirm'];
      const at = it.fields.indexOf(field(it, 'option', 2));
      it.fields.splice(at, 1);
    });
    const p = await page('#/confirm/v2-confirm/option-3', [answeringState(), fewer]);
    shows();
    const before = text();
    expect(before).toContain('Orange');
    await p.handle.refresh();
    await flush();
    shows();
    expect(text()).toBe(before);
  });
  it('pin: a fresh open of a key the item does not offer draws Nothing here, and asks nothing', async () => {
    const p = await page('#/confirm/v2-confirm/option-9', [answeringState()]);
    expect(text()).toContain('Nothing here.');
    expect(p.log).toEqual([]);
  });
});
