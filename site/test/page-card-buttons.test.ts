// @vitest-environment happy-dom
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Item } from '../../format/display.ts';
import { renderItem } from '../public/app/view-item.js';
import { renderRun } from '../public/app/view-run.js';
import { renderList } from '../public/app/view-list.js';
import { renderHome } from '../public/app/view-home.js';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { w4, W11, W35, answeringChanged, openView, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { ANSWERING_ON, HOLD, answeringState, fakeDeps } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import type { FakeOpts } from './fake-answering.ts';


const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-12-02T22:00:00Z');

const variants: [string, () => any][] = [
  ['answering-undefined', () => answeringState({ answering: undefined })],
  ['answering-null', () => answeringState({ answering: null })],
  ['answering-array', () => answeringState({ answering: [] })],
  ['answering-string', () => answeringState({ answering: 'on' })],
  ['other-reader', () => answeringState({ me: { label: 'Me', owner: false } })],
  ['no-me', () => answeringState({ me: undefined })],
  ['format-1', () => answeringState({ display: { ...exampleDisplayV2, format: 1 } })],
  ['on-chat-off', () => answeringState({ chat: false })],
  ['on-chat-on', () => answeringState({ chat: true })],
];

const addedL: [EventTarget, string, any][] = [];
beforeEach(() => {
  const w = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
    if (t === 'hashchange') addedL.push([window, t, l]);
    w(t, l, o);
  }) as any);

  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  resetCardState();
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  for (const [tg, t, l] of addedL.splice(0)) tg.removeEventListener(t, l);

  resetCardState();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const SESSION = { session: 's-open', mode: 'on' as const, until: '2026-12-02T21:30:00Z' };
const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const para = (text: string) => {
  const p = document.createElement('p');
  p.textContent = text;
  return p;
};
const item = (id: string): Item => exampleDisplayV2.items.find((i) => i.id === id)!;
const press = (b: Element) => click(b, () => {});
const buttons = (n: Element, label: string) => [...n.querySelectorAll('button')].filter((b) => b.textContent === label) as HTMLButtonElement[];
const btn = (n: Element, label: string) => {
  const b = buttons(n, label)[0];
  expect(b, 'the button ' + label).toBeDefined();
  return b!;
};
const confirmsIn = (root: Element) => [...root.querySelectorAll('button.confirm')] as HTMLButtonElement[];
const confirmIn = (root: Element) => confirmsIn(root)[0] as HTMLButtonElement | undefined;
const openMore = async (n: Element) => { press(n.querySelector('button.menu-more')!); await advance(600); return app().querySelector('.menu') as HTMLElement; };
const rowsOf = (n: Element) => {
  const box = n.querySelector('.answer-rows');
  expect(box, 'the answer rows').not.toBeNull();
  return [...box!.children] as HTMLElement[];
};
const text = (n: Element) => n.textContent ?? '';
const optionOf = (n: Element, key: string) => n.querySelector(`.option[data-key="${key}"]`) as HTMLButtonElement;
const marked = (n: Element) => [...n.querySelectorAll('.option')].filter((o) => o.getAttribute('aria-pressed') === 'true');
const stateWith = (edit: (d: any) => void, over: Record<string, unknown> = {}) => {
  const d = structuredClone(exampleDisplayV2) as any;
  edit(d);
  return answeringState({ display: d, ...over });
};

type Kind = 'item' | 'run';
/** Plugs a fresh fake, draws the card straight into the page, lets the asks come and passes the guard. */
async function card(kind: Kind, o: FakeOpts = {}, id = 'v2-tap', state: any = answeringState(), pass = true) {
  const f = await fakeDeps(o);
  useAnswering(f.deps);
  const node = (kind === 'item' ? renderItem(state, id, NOW) : renderRun(state, id, null, NOW)) as HTMLElement;
  app().replaceChildren(node);
  await flush();
  if (pass) await advance(600);
  return { ...f, state, node };
}
const sheetOrRun: [string, Kind][] = [['the sheet', 'item'], ['a run\'s card', 'run']];

describe('Part A cards', () => {
  it.runIf(process.env.PART_A_CAPTURE === '1')('capture Part A cards', () => {
    const out: Record<string, string> = {};
    const ser = new XMLSerializer();
    for (const [variant, make] of variants) {
      const state = make();
      for (const it of exampleDisplayV2.items) {
        out[`${variant}/item/${it.id}`] = ser.serializeToString(renderItem(state, it.id, NOW));
        out[`${variant}/run/${it.id}`] = ser.serializeToString(renderRun(state, it.id, null, NOW));
      }
    }
    writeFileSync(join(HERE, 'part-a-cards.json'), JSON.stringify(out, null, 2) + '\n');
  });
});

const fixture = (): Record<string, string> => JSON.parse(readFileSync(join(HERE, 'part-a-cards.json'), 'utf8'));
const serial = (n: Node) => new XMLSerializer().serializeToString(n);
const drawA = (state: any, view: string, id: string) => serial(view === 'item' ? renderItem(state, id, NOW) : renderRun(state, id, null, NOW));

describe('off: every card is Part A\'s, byte for byte', () => {
  it('with no plug, and with the plug set', async () => {
    const fx = fixture();
    expect(Object.keys(fx).length).toBe(90);
    for (const [k, v] of Object.entries(fx)) {
      const [variant, view, id] = k.split('/') as [string, string, string];
      expect(drawA(variants.find((x) => x[0] === variant)![1](), view, id), k).toBe(v);
    }
    const f = await fakeDeps();
    useAnswering(f.deps);
    for (const [k, v] of Object.entries(fx)) {
      const [variant, view, id] = k.split('/') as [string, string, string];
      const chat = variant === 'on-chat-off' || variant === 'on-chat-on';
      if (chat && !['v2-session', 'v2-bare', 'v2-check'].includes(id)) continue;
      expect(drawA(variants.find((x) => x[0] === variant)![1](), view, id), 'plugged ' + k).toBe(v);
    }
    expect(f.log).toEqual([]);
  });
});

describe('the button by kind', () => {
  for (const [name, kind] of sheetOrRun) {
    it(`${name}: tap draws Confirm, confirm draws Confirm…, neither draws Copy, both keep Chat and Not now`, async () => {
      const chat = answeringState({ chat: true });
      const t = await card(kind, {}, 'v2-tap', chat);
      expect(confirmsIn(t.node).filter((b) => !b.textContent!.endsWith('…')).length).toBe(1);
      expect(confirmsIn(t.node).filter((b) => b.textContent!.endsWith('…')).length).toBe(0);
      expect(text(t.node)).not.toContain('Answer in');
      expect(buttons(t.node, 'Copy').length).toBe(0);
      const tm = await openMore(t.node);
      expect(buttons(tm, 'Not now').length).toBe(1);
      expect(tm.querySelector('a.later-chat')).not.toBeNull();
      resetCardState();
      const c = await card(kind, {}, 'v2-confirm', chat);
      expect(confirmsIn(c.node).filter((b) => b.textContent!.endsWith('…')).length).toBe(1);
      expect(confirmsIn(c.node).filter((b) => !b.textContent!.endsWith('…')).length).toBe(0);
      expect(text(c.node)).not.toContain('Answer in');
      expect(buttons(c.node, 'Copy').length).toBe(0);
      const cm = await openMore(c.node);
      expect(buttons(cm, 'Not now').length).toBe(1);
      expect(cm.querySelector('a.later-chat')).not.toBeNull();
    });
  }
});

describe('the choices', () => {
  for (const [name, kind] of sheetOrRun) {
    it(`${name}: the proposal is picked first, and a pick moves the answer`, async () => {
      const c = await card(kind, {}, 'v2-confirm');
      const green = c.node.querySelector('.option.recommended') as HTMLButtonElement;
      expect(green.tagName).toBe('BUTTON');
      expect(text(green)).toContain('Green');
      expect(green.getAttribute('aria-pressed')).toBe('true');
      expect(green.getAttribute('data-key')).toBe('proposed');
      press(btn(c.node, 'Black'));
      expect(optionOf(c.node, 'option-2').getAttribute('aria-pressed')).toBe('true');
      expect(optionOf(c.node, 'proposed').getAttribute('aria-pressed')).toBe('false');
      await advance(600);
      press(confirmIn(c.node)!);
      expect(location.hash).toBe('#/confirm/v2-confirm/option-2');
    });
  }

  it('a pick before the guard has passed does nothing', async () => {
    const c = await card('item', {}, 'v2-confirm', answeringState(), false);
    press(btn(c.node, 'Black'));
    expect(optionOf(c.node, 'proposed').getAttribute('aria-pressed')).toBe('true');
    await advance(600);
    press(btn(c.node, 'Black'));
    expect(optionOf(c.node, 'option-2').getAttribute('aria-pressed')).toBe('true');
  });

  for (const [name, kind] of sheetOrRun) {
    it(`${name}: exactly one option carries the selected mark, and it is the one signed (change D)`, async () => {
      const c = await card(kind, { current: SESSION });
      const expectOne = () => {
        const on = marked(c.node);
        expect(on.length).toBe(1);
        const o = on[0] as HTMLElement;
        expect(o.getAttribute('data-key')).toBe('option-1');
        expect(o.classList.contains('selected')).toBe(true);
        const marks = c.node.querySelectorAll('.selected-mark');
        expect(marks.length).toBe(1);
        expect(o.firstElementChild).toBe(marks[0]);
        expect(marks[0]!.textContent).toBe('✓');
        expect(marks[0]!.getAttribute('aria-hidden')).toBe('true');
        expect(c.node.querySelectorAll('.option.selected').length).toBe(1);
        const proposal = optionOf(c.node, 'proposed');
        expect(proposal.querySelector('.pill')!.textContent).toBe('Recommended');
        expect(proposal.querySelector('.selected-mark')).toBeNull();
        expect(proposal.getAttribute('aria-pressed')).toBe('false');
        expect(proposal.classList.contains('selected')).toBe(false);
      };
      press(btn(c.node, 'Yes, optional'));
      expectOne();
      await advance(600);
      press(confirmIn(c.node)!);
      expectOne();
      for (const o of c.node.querySelectorAll('.option')) expect(o.hasAttribute('disabled')).toBe(true);
      await advance(0);
      expect(c.log.slice(-2)).toEqual(['sign:h-option-1', 'give:option-1']);
    });
  }

  it('with no proposal, nothing is picked for him', async () => {
    const state = stateWith((d) => {
      d.items[0].fields = d.items[0].fields.filter((f: any) => f.name !== 'proposal');
    });
    const c = await card('item', { current: SESSION }, 'v2-confirm', state);
    expect(confirmIn(c.node)!.hasAttribute('disabled')).toBe(true);
    expect(c.node.querySelectorAll('.selected-mark').length).toBe(0);
    expect(marked(c.node).length).toBe(0);
    press(btn(c.node, 'Blue'));
    expect(c.node.querySelectorAll('.selected-mark').length).toBe(1);
    expect(confirmIn(c.node)!.hasAttribute('disabled')).toBe(false);
  });
});

describe('Confirm records at once, behind the guard', () => {
  it('a double tap on Confirm never records', async () => {
    // v2-session made a tap card too, so the run's next card draws a Confirm that would record past the guard.
    const state = stateWith((d) => {
      d.items.find((i: any) => i.id === 'v2-session').fields = structuredClone(d.items.find((i: any) => i.id === 'v2-tap').fields);
    });
    const c = await card('run', { current: SESSION }, 'v2-tap', state);
    const rowA = (n: Element) => rowsOf(n)[0]!;
    const next = c.node.querySelector('a.run-next')!.getAttribute('href')!;
    press(rowA(c.node).querySelector('button')!);
    await advance(0);
    expect(c.log.slice(-1)).toEqual(['give:proposed']);
    expect(location.hash).toBe(next);
    // The second tap lands in the same place, on the next card's Confirm.
    const node = renderRun(state, 'v2-session', null, NOW) as HTMLElement;
    app().replaceChildren(node);
    await flush();
    const before = c.log.length;
    press(rowA(node).querySelector('button')!);
    await advance(599);
    press(rowA(node).querySelector('button')!);
    expect(c.log.slice(before)).toEqual([]);
    await advance(1);
    press(rowA(node).querySelector('button')!);
    await advance(0);
    expect(c.log.slice(before).filter((l) => l.startsWith('give:'))).toEqual(['give:proposed']);
  });

  it('a new line or a given answer restarts the guard (change E)', async () => {
    const c = await card('item', { current: SESSION });
    c.setLineFor(() => ({ line: para('undone'), confirm: true }));
    answeringChanged();
    await flush();
    expect(text(c.node)).toContain('undone');
    await advance(599);
    press(confirmIn(c.node)!);
    expect(confirmIn(c.node)!.disabled).toBe(false);
    await flush();
    expect(c.log.filter((l) => l.startsWith('give:'))).toEqual([]);
    await advance(1);
    press(confirmIn(c.node)!);
    await advance(0);
    expect(c.log.filter((l) => l.startsWith('give:'))).toEqual(['give:proposed']);
  });

  it('after a given answer on the sheet, fresh ids and a line that allows Confirm restart the guard', async () => {
    const c = await card('item', { current: SESSION });
    press(confirmIn(c.node)!);
    await advance(0);
    expect(confirmsIn(c.node).length).toBe(0);
    c.setLineFor(() => ({ line: para('undone'), confirm: true }));
    answeringChanged();
    await flush();
    expect(confirmsIn(c.node).length).toBe(1);
    await advance(599);
    press(confirmIn(c.node)!);
    expect(confirmIn(c.node)!.disabled).toBe(false);
    await flush();
    expect(c.log.filter((l) => l.startsWith('give:'))).toHaveLength(1);
    await advance(1);
    press(confirmIn(c.node)!);
    await advance(0);
    expect(c.log.filter((l) => l.startsWith('give:'))).toHaveLength(2);
  });

  it('a tap within 600 ms of a run\'s step change does nothing', async () => {
    const state = answeringState();
    const f = await fakeDeps({ current: SESSION });
    useAnswering(f.deps);
    let node = renderRun(state, 'v2-confirm', null, NOW) as HTMLElement;
    app().replaceChildren(node);
    await advance(1000);
    const next = node.querySelector('a.run-next')!.getAttribute('href')!;
    location.hash = next;
    node = renderRun(state, 'v2-tap', null, NOW) as HTMLElement;
    app().replaceChildren(node);
    await flush();
    await advance(599);
    press(confirmIn(node)!);
    expect(confirmIn(node)!.disabled).toBe(false);
    await flush();
    expect(f.log.filter((l) => l.startsWith('give:'))).toEqual([]);
    await advance(1);
    press(confirmIn(node)!);
    await advance(0);
    expect(f.log.filter((l) => l.startsWith('give:'))).toEqual(['give:proposed']);
  });
});

describe('what follows a given answer', () => {
  it('a run moves on to the next card; the sheet stays and draws no Confirm with no line', async () => {
    const r = await card('run', { current: SESSION });
    const next = r.node.querySelector('a.run-next')!.getAttribute('href')!;
    press(confirmIn(r.node)!);
    await advance(0);
    expect(r.log.slice(-1)).toEqual(['give:proposed']);
    expect(location.hash).toBe(next);
    resetCardState();
    location.hash = '#/item/v2-tap';
    const s = await card('item', { current: SESSION });
    press(confirmIn(s.node)!);
    await advance(0);
    expect(location.hash).toBe('#/item/v2-tap');
    expect(confirmsIn(s.node).length).toBe(0);
  });
});

describe('the tap card\'s lines', () => {
  for (const [name, kind] of sheetOrRun) {
    it(`${name}: no session line on the card: none with no session, none with one, the caption with the mode off`, async () => {
      const a = await card(kind, {});
      expect(a.node.querySelector('.answer-bar button.confirm')).not.toBeNull();
      expect(text(a.node)).not.toMatch(/Face ID check|Answering is open/);
      resetCardState();
      const b = await card(kind, { current: SESSION });
      expect(b.node.querySelector('.answer-bar button.confirm')).not.toBeNull();
      expect(text(b.node)).not.toContain(w4('on', '10:30'));
      resetCardState();
      const c = await card(kind, {}, 'v2-tap', answeringState({ answering: { ...ANSWERING_ON, mode: 'off' } }));
      expect(c.node.querySelector('.answer-bar button.confirm')).not.toBeNull();
      expect(text(c.node)).toContain('Face ID check off');
      expect(text(c.node)).not.toContain(w4('off', ''));
    });
    it(`${name}: a refusal line, and Confirm still there`, async () => {
      const a = await card(kind, { current: SESSION, gives: [{ error: 'ended' }] });
      press(confirmIn(a.node)!);
      await advance(0);
      expect(rowsOf(a.node)[1]!.textContent).toContain(W11);
      expect(confirmsIn(a.node).length).toBe(1);
      resetCardState();
      const b = await card(kind, { current: SESSION, gives: [{ error: 'other' }] });
      press(confirmIn(b.node)!);
      await advance(0);
      expect(rowsOf(b.node)[1]!.textContent).toContain(W35);
      expect(confirmsIn(b.node).length).toBe(1);
    });
  }
});

describe('a later piece\'s line decides Confirm (B)', () => {
  it('confirm false: the line and no Confirm, also after the list and back; true: both; a throw: as without', async () => {
    const f = await fakeDeps({ current: SESSION, lineFor: () => ({ line: para('held'), confirm: false }) });
    useAnswering(f.deps);
    const state = answeringState();
    let node = renderItem(state, 'v2-tap', NOW) as HTMLElement;
    app().replaceChildren(node);
    await flush();
    expect(text(node)).toContain('held');
    expect(confirmsIn(node).length).toBe(0);
    app().replaceChildren(renderList(state));
    node = renderItem(state, 'v2-tap', NOW) as HTMLElement;
    app().replaceChildren(node);
    expect(text(node)).toContain('held');
    expect(confirmsIn(node).length).toBe(0);
    f.setLineFor(() => ({ line: para('held'), confirm: true }));
    node = renderItem(state, 'v2-tap', NOW) as HTMLElement;
    app().replaceChildren(node);
    expect(text(node)).toContain('held');
    expect(confirmsIn(node).length).toBe(1);
    app().replaceChildren(renderList(state));
    node = renderItem(state, 'v2-tap', NOW) as HTMLElement;
    app().replaceChildren(node);
    expect(text(node)).toContain('held');
    expect(confirmsIn(node).length).toBe(1);
    f.setLineFor(() => {
      throw new Error('broke');
    });
    node = renderItem(state, 'v2-tap', NOW) as HTMLElement;
    app().replaceChildren(node);
    expect(text(node)).not.toContain('held');
    expect(confirmsIn(node).length).toBe(1);
  });
});

describe('a barred character draws Part A\'s line and no Confirm (change G)', () => {
  const place = `Answer in ${exampleDisplayV2.vocab.answerPlace}`;
  for (const ch of ['\uFE0F', '\u202E', '\u200D']) {
    it(`U+${ch.codePointAt(0)!.toString(16).toUpperCase()}`, async () => {
      const state = stateWith((d) => {
        const f = d.items[0].fields.find((x: any) => x.text === 'Blue');
        f.text += ch;
      });
      const f = await fakeDeps({ current: SESSION });
      useAnswering(f.deps);
      for (const node of [renderItem(state, 'v2-confirm', NOW), renderRun(state, 'v2-confirm', null, NOW)]) {
        // Drawn as a plain card: its question and options, and a bar with no answer rows.
        expect(node.querySelector('h2.question')).not.toBeNull();
        expect(text(node)).toContain('Blue' + ch);
        const bar = node.querySelector('.answer-bar');
        expect(bar).not.toBeNull();
        expect(bar!.querySelector('.answer-rows')).toBeNull();
        expect(text(node)).not.toContain('Copy name');
        expect(text(node)).not.toContain('Confirm');
      }
      location.hash = '#/confirm/v2-confirm/proposed';
      const fetcher = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? state : {}) });
      await load(fetcher as any, undefined, SLOTS.map((s) => (s === holdSlot ? {} : s)));
      await flush();
      expect(text(app())).toContain(place);
      expect(text(app())).not.toContain('Confirm this answer');
      expect(f.log).toEqual([]);
    });
  }
});

describe('no Confirm on a list row (B3)', () => {
  it('renderList and the Home screen hold no Confirm', async () => {
    const f = await fakeDeps({ current: SESSION });
    useAnswering(f.deps);
    const state = answeringState();
    for (const node of [renderList(state), renderHome(state, NOW)]) {
      expect(confirmsIn(node).filter((b) => !b.textContent!.endsWith('…')).length).toBe(0);
      expect(confirmsIn(node).filter((b) => b.textContent!.endsWith('…')).length).toBe(0);
    }
  });
});

describe('redrawn in place (m-5)', () => {
  for (const [name, kind] of sheetOrRun) {
    it(`${name}: Confirm goes from disabled to enabled from the asks alone`, async () => {
      const c = await card(kind, { prepareAnswers: [HOLD], prepares: [HOLD] }, 'v2-tap', answeringState(), false);
      expect(confirmIn(c.node)!.hasAttribute('disabled')).toBe(true);
      c.settle('prepare');
      await flush();
      expect(confirmIn(c.node)!.hasAttribute('disabled')).toBe(true);
      c.settle('prepareAnswer');
      await flush();
      expect(app().firstElementChild).toBe(c.node);
      expect(confirmIn(c.node)!.hasAttribute('disabled')).toBe(false);
    });

    it(`${name}: a card for a view he has left does not redraw over the one now open`, async () => {
      const f = await fakeDeps({ prepareAnswers: [HOLD] });
      useAnswering(f.deps);
      const state = answeringState();
      const draw = (id: string) => (kind === 'item' ? renderItem(state, id, NOW) : renderRun(state, id, null, NOW)) as HTMLElement;
      const a = draw('v2-tap');
      app().replaceChildren(a);
      await flush();
      const aBefore = a.innerHTML;
      const b = draw('v2-confirm');
      app().replaceChildren(b);
      await flush();
      const bBefore = b.innerHTML;
      f.settle('prepareAnswer'); // the pending ask of the view he has left
      await flush();
      expect(app().firstElementChild).toBe(b);
      expect(b.innerHTML).toBe(bBefore);
      expect(a.innerHTML).toBe(aBefore);
    });
  }
});

describe('later cases 1', () => {
  it('a pick restarts the guard: Confirm at +599 ms is ignored, at +600 ms it records', async () => {
    const c = await card('item', { current: SESSION });
    press(btn(c.node, 'Yes, optional'));
    expect(marked(c.node).length).toBe(1);
    await advance(599);
    press(confirmIn(c.node)!);
    expect(confirmIn(c.node)!.disabled).toBe(false);
    await flush();
    expect(c.log.filter((l) => l.startsWith('give:'))).toEqual([]);
    await advance(1);
    press(confirmIn(c.node)!);
    await advance(0);
    expect(c.log.filter((l) => l.startsWith('give:'))).toEqual(['give:option-1']);
  });

  /** A run's card whose give waits until released; the hash is the card's own. */
  async function inFlight() {
    const state = answeringState();
    const f = await fakeDeps({ current: SESSION });
    const real = f.deps.give;
    let release: () => void = () => {};
    f.deps.give = (signed: unknown) => new Promise((r) => (release = () => r(real(signed))));
    useAnswering(f.deps);
    location.hash = '#/run/v2-tap';
    const node = renderRun(state, 'v2-tap', null, NOW) as HTMLElement;
    app().replaceChildren(node);
    await advance(600);
    const next = node.querySelector('a.run-next')!.getAttribute('href')!;
    press(confirmIn(node)!);
    await advance(0);
    return { state, next, release: () => release(), f };
  }

  it('a run moves on after a given answer although its card was redrawn while give was in flight', async () => {
    const t = await inFlight();
    app().replaceChildren(renderRun(t.state, 'v2-tap', null, NOW));
    t.release();
    await advance(0);
    expect(location.hash).toBe(t.next);
  });

  it('a run does not move on once he has left the card while give was in flight', async () => {
    const t = await inFlight();
    location.hash = '#/list';
    t.release();
    await advance(0);
    expect(t.f.log.slice(-1)).toEqual(['give:proposed']);
    expect(location.hash).toBe('#/list');
  });
});

describe('Confirm is disabled while start, sign or give is in flight', () => {
  const disabledOnes = (n: Element) => [...n.querySelectorAll('.answer-bar button.confirm')].filter((b) => b.hasAttribute('disabled'));
  const present = (n: Element) => [...n.querySelectorAll('.answer-bar button.confirm')];
  type Where = 'start' | 'sign' | 'give';
  const setups: [Where, string, (release: (v?: any) => void, fail: () => void) => void][] = [];
  const outcomes: [Where, string, (r: any) => void][] = [
    ['start', 'fails', (r) => r.settle({ error: 'x' })],
    ['start', 'is dismissed', (r) => r.settle({ error: 'dismissed' })],
    ['sign', 'fails', (r) => r.fail()],
    ['give', 'fails', (r) => r.fail()],
  ];
  void setups;
  async function run(where: Where) {
    const c = await card('item', where === 'start' ? {} : { current: SESSION });
    let settle: (v: unknown) => void = () => {};
    let fail: () => void = () => {};
    const hold = () => new Promise((res, rej) => {
      settle = res;
      fail = () => rej(new Error('down'));
    });
    if (where === 'start') c.deps.visitKey.start = hold;
    if (where === 'sign') c.deps.visitKey.sign = hold;
    if (where === 'give') c.deps.give = hold;
    press(confirmIn(c.node)!);
    await advance(0);
    return { c, r: { settle: (v: unknown) => settle(v), fail: () => fail() } };
  }
  for (const where of ['start', 'sign', 'give'] as Where[]) {
    it(`Confirm is disabled while ${where} is in flight`, async () => {
      const { c } = await run(where);
      expect(present(c.node).length).toBe(1);
      expect(disabledOnes(c.node).length).toBe(1);
    });
  }
  for (const [where, what, act] of outcomes) {
    it(`when ${where} ${what}, Confirm is not left disabled`, async () => {
      const { c, r } = await run(where);
      expect(disabledOnes(c.node).length).toBe(1);
      act(r);
      await advance(0);
      expect(present(c.node).length).toBe(1);
      expect(disabledOnes(c.node).length).toBe(0);
    });
  }
});

describe('card.css', () => {
  const css = () => readFileSync(join(HERE, '../public/app/slots/card.css'), 'utf8');
  const appCss = () => readFileSync(join(HERE, '../public/app.css'), 'utf8');
  const rule = (src: string, selector: string) => {
    const at = src.indexOf(selector + ' {');
    expect(at, 'a rule for ' + selector).toBeGreaterThanOrEqual(0);
    return src.slice(at, src.indexOf('}', at) + 1);
  };
  it('stacks the two rows and marks the selected answer apart from Recommended', () => {
    expect(rule(css(), '.answer-rows')).toMatch(/flex-direction:\s*column/);
    const sel = rule(css(), '.option.selected');
    const shadow = (src: string) => /box-shadow:\s*([^;]+);/.exec(src)![1];
    expect(shadow(sel)).toBe('inset 0 0 0 3px var(--text)');
    expect(shadow(sel)).not.toBe(shadow(rule(appCss(), '.option.recommended')));
    expect(css()).not.toContain('line-clamp');
  });
  it('keeps the selected answer\'s text where every other answer\'s sits, and the choices\' line height Part A\'s (read as text)', () => {
    const text = rule(css(), 'button.option .option-text');
    expect(text).toMatch(/flex:\s*1 1 auto/);
    expect(text).toMatch(/min-width:\s*0/);
    const b = rule(css(), 'button.option');
    expect(b).not.toMatch(/(^|[\s;{])font:/);
    expect(b).toMatch(/font-family:\s*inherit/);
  });
  it('keeps the bar in the flow and its cap (read as text: happy-dom does no layout)', () => {
    const c = css();
    const max = /--answer-bar-max:\s*(\d+)px/.exec(c);
    expect(max).not.toBeNull();
    expect(Number(max![1])).toBeGreaterThanOrEqual(215);
    const media = c.slice(c.indexOf('@media (max-width: 1023px)'));
    expect(media).toContain('@media (max-width: 1023px)');
    const expr = /(calc\(var\(--answer-bar-max\) \+ max\(20px, env\(safe-area-inset-bottom\)\)\))/;
    const bar = rule(media, '.answer-bar:has(.answer-rows)');
    const run = rule(media, '.run:has(.answer-rows)');
    const runBar = rule(media, '.run > .answer-bar:has(.answer-rows)');
    const maxH = /max-height:\s*(calc\([^;]+\));/.exec(bar)![1];
    expect(c).not.toContain('.sheet:has(.answer-rows) .sheet-body');
    expect(run).toMatch(/padding-bottom:\s*0/);
    expect(maxH).toMatch(expr);
    expect(runBar).toMatch(/position:\s*sticky/);
    expect(runBar).toMatch(/bottom:\s*0/);
    expect(bar).toMatch(/box-sizing:\s*border-box/);
    expect(bar).toMatch(/overflow-y:\s*auto/);
  });
});
