// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { exampleDisplay } from '../../format/example-display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Item } from '../../format/display.ts';
import { datedRows, fieldRows } from '../public/app/model.js';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { CANCEL, CONFIRM_THIS, W11, W2, W35, W36, answeringChanged, openView, renderConfirm, resetCardState, useAnswering, w5 } from '../public/app/view-confirm.js';
import { ANSWERING_ON, HOLD, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import type { FakeOpts } from './fake-answering.ts';


const T0 = new Date('2026-12-02T20:00:00Z'); // 09:00 on 3 December in the tests' zone
const UNTIL = '2026-12-02T21:30:00Z';
const SESSION = { session: 's-open', mode: 'on' as const, until: UNTIL };
const item = (id: string): Item => exampleDisplayV2.items.find((i) => i.id === id)!;
const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const para = (text: string) => {
  const p = document.createElement('p');
  p.textContent = text;
  return p;
};

/** The exact display with its items edited, as a state. */
function stateWith(edit: (d: any) => void, over: Record<string, unknown> = {}) {
  const d = structuredClone(exampleDisplayV2) as any;
  edit(d);
  return answeringState({ display: d, ...over });
}
const ENCODE = (id: string) => '#/item/' + encodeURIComponent(id);
const keyOf = (id: string, key: string) => 'confirm:' + id + '/' + key;

const addedL: [EventTarget, string, any][] = [];
beforeEach(() => {
  const w = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
    if (t === 'hashchange') addedL.push([window, t, l]);
    w(t, l, o);
  }) as any);

  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetCardState();
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  for (const [tg, t, l] of addedL.splice(0)) tg.removeEventListener(t, l);

  resetCardState();
  setVisibility('visible');
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type Over = { id?: string; key?: string; state?: any; from?: string | null };

/** Plugs a fresh fake, draws the screen straight into the page, and lets the asks come. */
async function screen(o: FakeOpts = {}, over: Over = {}) {
  const { id = 'v2-confirm', key = 'proposed', state = answeringState(), from = null } = over;
  const f = await fakeDeps(o);
  useAnswering(f.deps);
  if (from !== null) openView(state, id, { key: 'item', from });
  const node = renderConfirm(state, id, key, {}) as HTMLElement;
  app().replaceChildren(node);
  await flush();
  const view = openView(state, id, { key: keyOf(id, key), from: null });
  return { ...f, state, node, view };
}

/** The screen through the real router and the real card slot (nothing passed in). */
async function routed(hash: string, state: any, f?: Awaited<ReturnType<typeof fakeDeps>>) {
  if (f) useAnswering(f.deps);
  location.hash = hash;
  const fetcher = async (url: string) => ok(url === '/api/state' ? state : {});
  await load(fetcher as any, undefined, SLOTS.map((s) => (s === holdSlot ? {} : s)));
  await flush();
}

const kids = (node: Element) => [...node.children].map((c) => c.textContent);
const button = (node: Element, label: string) => [...node.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement | undefined;
const rowTexts = (id: string) => datedRows(item(id)).map((r) => r.label + r.text);
const btn = (node: Element, label: string) => {
  const b = button(node, label);
  expect(b, 'the button ' + label).toBeDefined();
  return b as HTMLButtonElement;
};
const press = (b: Element) => click(b, () => {});

describe('the screen\'s lines, in order', () => {
  const q = item('v2-confirm').fields.find((f) => f.name === 'question')!.text;
  const vocab = exampleDisplayV2.vocab;
  const at = item('v2-confirm').answerAt;

  it('with the check on and no session', async () => {
    const s = await screen();
    expect(s.node.tagName).toBe('SECTION');
    expect(s.node.getAttribute('data-screen')).toBe('confirm');
    expect(kids(s.node)).toEqual(['Alpha', q, 'Your answer', '✓Green', ...rowTexts('v2-confirm'), W2 + w5('on', at, vocab.coordinator), CONFIRM_THIS, CANCEL]);
    expect(fieldRows(item('v2-confirm')).length).toBe(6);
  });
  it('with a session open', async () => {
    const s = await screen({ current: SESSION });
    expect(kids(s.node.querySelector('.declaration')!)[1]).toBe('Answering is open until 10:30. No Face ID check is asked.');
    expect(kids(s.node.querySelector('.declaration')!)[2]).toBe(w5('on', at, vocab.coordinator));
    expect(kids(s.node)).toEqual(['Alpha', q, 'Your answer', '✓Green', ...rowTexts('v2-confirm'), W2 + 'Answering is open until 10:30. No Face ID check is asked.' + w5('on', at, vocab.coordinator), CONFIRM_THIS, CANCEL]);
  });
  it('with the check off', async () => {
    const s = await screen({}, { state: answeringState({ answering: { ...ANSWERING_ON, mode: 'off' } }) });
    expect(kids(s.node.querySelector('.declaration')!)[1]).toBe('The Face ID check is off: no Face ID check is asked.');
    expect(kids(s.node.querySelector('.declaration')!)[2]).toBe(w5('off', at, vocab.coordinator));
    expect(kids(s.node.querySelector('.declaration')!)[2]!.endsWith('marked "Face ID check off".')).toBe(true);
  });
  it('sets the selected key before anything else', async () => {
    const s = await screen({}, { key: 'option-2' });
    expect(s.view!.selected).toBe('option-2');
  });
  it('takes every text from the snapshot, not from the display the state holds now', async () => {
    const s = await screen({}, { state: stateWith(() => {}) });
    const view = s.view!;
    expect(typeof view.redraw).toBe('function');
    (s.state.display.items[0].fields[0] as any).text = 'Changed after.';
    s.state.display.vocab = { ...s.state.display.vocab, coordinator: 'someone else' };
    view.redraw!();
    expect(kids(s.node)).toContain(q);
    expect(kids(s.node.querySelector('.declaration')!)[1]).toBe(w5('on', at, vocab.coordinator));
  });
});

describe('the answer is the key\'s, whole', () => {
  it('option-2 draws Black', async () => {
    const s = await screen({}, { key: 'option-2' });
    expect(kids(s.node)[2]).toBe('Your answer');
    expect(kids(s.node)[3]).toBe('✓Black');
  });
  it('an option 3,000 characters long is drawn whole', async () => {
    const long = 'long answer ' .repeat(250).slice(0, 3000);
    const state = stateWith((d) => {
      d.items[0].fields.find((f: any) => f.name === 'option' && f.text === 'Black').text = long;
    });
    const s = await screen({}, { key: 'option-2', state });
    expect(kids(s.node)[3]).toBe('✓' + long);
    expect(long.length).toBe(3000);
  });
  it('a question as long is drawn whole too', async () => {
    const long = 'question '.repeat(400).slice(0, 3000);
    const state = stateWith((d) => {
      d.items[0].fields.find((f: any) => f.name === 'question').text = long;
    });
    const s = await screen({}, { state });
    expect(kids(s.node)[1]).toBe(long);
  });
  it('card.css clips no text and styles the lines', () => {
    const css = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8');
    expect(css).toContain('.screen-line');
    const outsideBar = css.replace(/@media[^{]*\{/g, '').replace(/\.answer-bar[^{]*\{[^}]*\}/g, '');
    for (const word of ['line-clamp', 'text-overflow', 'max-height']) expect(outsideBar).not.toContain(word);
  });
  it('has no row that is not a field', async () => {
    const s = await screen();
    expect(kids(s.node)).toContain('Your answer');
    expect(s.node.textContent).not.toContain('What waits on it');
  });
});

describe('nothing to draw', () => {
  const OFF: [string, (f: any) => any][] = [
    ['answering undefined', () => answeringState({ answering: undefined })],
    ['answering null', () => answeringState({ answering: null })],
    ['answering an array', () => answeringState({ answering: [] })],
    ['answering a string', () => answeringState({ answering: 'on' })],
    ['me.owner false', () => answeringState({ me: { label: 'Me', owner: false } })],
    ['me missing', () => answeringState({ me: undefined })],
    ['display null', () => answeringState({ display: null })],
    ['display format 1', () => answeringState({ display: { ...exampleDisplayV2, format: 1 } })],
    ['the state {}', () => ({})],
  ];
  it.each(OFF)('off: #/confirm draws "Nothing here." with %s', async (_n, make) => {
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
    const f = await fakeDeps();
    await routed('#/confirm/v2-confirm/proposed', make(f), f);
    expect(app().textContent).toBe('HomeNothing here.');
    expect(app().querySelector('[data-screen="nothing"]')).not.toBeNull();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    expect(f.log).toEqual([]);
  });
  it('off: no plug', async () => {
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
    await routed('#/confirm/v2-confirm/proposed', answeringState());
    expect(app().textContent).toBe('HomeNothing here.');
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
  it('no plug, a held session item is "Nothing here." too', async () => {
    await routed('#/confirm/v2-session/proposed', answeringState());
    expect(app().textContent).toBe('HomeNothing here.');
  });

  const green = () =>
    stateWith((d) => {
      const it = d.items[0];
      it.fields = it.fields.filter((f: any) => f.name !== 'option');
      const at = it.fields.findIndex((f: any) => f.name === 'proposal') + 1;
      it.fields.splice(at, 0, { name: 'option', text: 'Green!' }, { name: 'option', text: 'Blue' });
    });
  const NOT_DRAWN: [string, string, boolean][] = [
    ['option-0', '#/confirm/v2-confirm/option-0', false],
    ['option-01', '#/confirm/v2-confirm/option-01', false],
    ['option-9', '#/confirm/v2-confirm/option-9', false],
    ['Proposed', '#/confirm/v2-confirm/Proposed', false],
    ["the left-out option-1 of a 'Green!' item", '#/confirm/v2-confirm/option-1', true],
    ['an item that is not there', '#/confirm/no-such/proposed', false],
    ['one part', '#/confirm/v2-confirm', false],
    ['three parts', '#/confirm/v2-confirm/proposed/x', false],
  ];
  it.each(NOT_DRAWN)('%s is "Nothing here."', async (_n, hash, useGreen) => {
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
    const f = await fakeDeps();
    await routed(hash, useGreen ? green() : answeringState(), f);
    expect(app().textContent).toBe('HomeNothing here.');
    expect(app().querySelector('[data-screen="nothing"]')).not.toBeNull();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });
  it('draws the screen for the same state with a key it does offer', async () => {
    const f = await fakeDeps();
    await routed('#/confirm/v2-confirm/option-1', answeringState(), f);
    expect(app().querySelector('[data-screen="confirm"]')).not.toBeNull();
    expect(kids(app().firstElementChild!)).toContain('✓Blue');
  });
});

describe('a held item the page does not answer', () => {
  it.each(['v2-session', 'v2-check'])('%s sends him to the session, with no Confirm', async (id) => {
    const spies = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')];
    const f = await fakeDeps();
    await routed(`#/confirm/${id}/proposed`, answeringState(), f);
    expect(app().textContent).toBe("Answer in the coordinator's session");
    expect(app().querySelectorAll('button').length).toBe(0);
    expect(app().querySelector('[data-screen="confirm"]')).not.toBeNull();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    expect(f.log).toEqual([]);
  });
});

describe('the buttons', () => {
  it('the prompt follows the tap on Confirm this answer', async () => {
    const s = await screen();
    await advance(600);
    press(btn(s.node, CONFIRM_THIS));
    expect(s.calls).toEqual([{ method: 'get', sync: true }]);
    expect(s.log).toContain('start:p1');
  });

  it('the guard on the screen, Cancel included', async () => {
    location.hash = '#/confirm/v2-confirm/proposed';
    const s = await screen();
    await advance(599);
    expect(btn(s.node, CONFIRM_THIS).hasAttribute('disabled')).toBe(false);
    press(btn(s.node, CONFIRM_THIS));
    press(btn(s.node, CANCEL));
    expect(s.log.some((l) => l.startsWith('start'))).toBe(false);
    expect(s.calls).toEqual([]);
    expect(location.hash).toBe('#/confirm/v2-confirm/proposed');
    await advance(1);
    press(btn(s.node, CANCEL));
    expect(location.hash).toBe(ENCODE('v2-confirm'));
    location.hash = '#/confirm/v2-confirm/proposed';
    press(btn(s.node, CONFIRM_THIS));
    expect(s.log.some((l) => l.startsWith('start'))).toBe(true);
  });

  it('Cancel goes back to the run card he came from', async () => {
    location.hash = '#/confirm/v2-confirm/proposed';
    const a = await screen({}, { from: '#/run/alpha/v2-confirm' });
    await advance(600);
    press(btn(a.node, CANCEL));
    expect(location.hash).toBe('#/run/alpha/v2-confirm');
  });

  it('success from a run card goes to the next run card', async () => {
    location.hash = '#/confirm/v2-confirm/proposed';
    const a = await screen({}, { from: '#/run/alpha/v2-confirm' });
    await advance(600);
    location.hash = '#/confirm/v2-confirm/proposed';
    press(btn(a.node, CONFIRM_THIS));
    await advance(0);
    await vi.waitFor(() => expect(location.hash).toBe('#/run/alpha/v2-tap'));
    expect(a.log).toContain('give:proposed');
  });

  it('from a sheet, Cancel and success go back to the sheet', async () => {
    resetCardState();
    location.hash = '#/confirm/v2-confirm/proposed';
    const b = await screen();
    await advance(600);
    press(btn(b.node, CANCEL));
    expect(location.hash).toBe('#/item/v2-confirm');
    location.hash = '#/confirm/v2-confirm/proposed';
    press(btn(b.node, CONFIRM_THIS));
    await vi.waitFor(() => expect(location.hash).toBe('#/item/v2-confirm'));
  });

  it('a Confirm that gives nothing leaves the hash', async () => {
    location.hash = '#/confirm/v2-confirm/proposed';
    const s = await screen({ gives: [{ error: 'ended' }] });
    await advance(600);
    press(btn(s.node, CONFIRM_THIS));
    await vi.waitFor(() => expect(s.log).toContain('give:proposed'));
    await advance(0);
    expect(location.hash).toBe('#/confirm/v2-confirm/proposed');
  });
});

describe('refusals stay on the screen with Confirm this answer', () => {
  const texts = (n: Element) => [...n.querySelectorAll('.screen-line')].map((e) => e.textContent);
  it('give ended: W11', async () => {
    const s = await screen({ gives: [{ error: 'ended' }] });
    await advance(600);
    press(btn(s.node, CONFIRM_THIS));
    await vi.waitFor(() => expect(texts(s.node)).toContain(W11));
    expect(button(s.node, CONFIRM_THIS)).toBeDefined();
  });
  it('give guard: W35', async () => {
    const s = await screen({ gives: [{ error: 'guard' }] });
    await advance(600);
    press(btn(s.node, CONFIRM_THIS));
    await vi.waitFor(() => expect(texts(s.node)).toContain(W35));
    expect(button(s.node, CONFIRM_THIS)).toBeDefined();
  });
  it('start mode: W36', async () => {
    const s = await screen({ starts: [{ error: 'mode' }] });
    await advance(600);
    press(btn(s.node, CONFIRM_THIS));
    await vi.waitFor(() => expect(texts(s.node)).toContain(W36));
    expect(button(s.node, CONFIRM_THIS)).toBeDefined();
  });
  it('the line sits after the answer rows and before the buttons', async () => {
    const s = await screen({ gives: [{ error: 'ended' }] });
    await advance(600);
    press(btn(s.node, CONFIRM_THIS));
    await vi.waitFor(() => expect(kids(s.node)).toContain(W11));
    const k = kids(s.node);
    expect(k.slice(-3)).toEqual([W11, CONFIRM_THIS, CANCEL]);
  });
});

describe('a later piece\'s line on the screen decides Confirm this answer', () => {
  it('confirm false: the line, and no Confirm this answer', async () => {
    const s = await screen({ lineFor: () => ({ line: para('held'), confirm: false }) });
    expect(kids(s.node)).toContain('held');
    expect(button(s.node, CONFIRM_THIS)).toBeUndefined();
    expect(button(s.node, CANCEL)).toBeDefined();
  });
  it('confirm true: both', async () => {
    const s = await screen({ lineFor: () => ({ line: para('held'), confirm: true }) });
    expect(kids(s.node)).toContain('held');
    expect(button(s.node, CONFIRM_THIS)).toBeDefined();
  });
  it('a refusal line from lineForRefusal is drawn, and its confirm false hides the button', async () => {
    const s = await screen({ gives: [{ error: 'mine' }], lineForRefusal: () => ({ line: para('refused here'), confirm: false }) });
    await advance(600);
    press(btn(s.node, CONFIRM_THIS));
    await vi.waitFor(() => expect(kids(s.node)).toContain('refused here'));
    expect(button(s.node, CONFIRM_THIS)).toBeUndefined();
  });
});

describe('redrawn in place', () => {
  it('Confirm this answer goes from disabled to enabled from the asks alone', async () => {
    const s = await screen({ prepareAnswers: [HOLD], prepares: [HOLD] });
    const b0 = btn(s.node, CONFIRM_THIS);
    expect(b0).toBeDefined();
    expect(b0.hasAttribute('disabled')).toBe(true);
    s.settle('prepare');
    await flush();
    expect(btn(s.node, CONFIRM_THIS).hasAttribute('disabled')).toBe(true);
    s.settle('prepareAnswer');
    await flush();
    expect(app().firstElementChild).toBe(s.node);
    expect(btn(s.node, CONFIRM_THIS).hasAttribute('disabled')).toBe(false);
  });

  it('a view he has left does not rebuild its detached screen', async () => {
    const state = stateWith((d) => {
      const b = structuredClone(d.items[0]);
      b.id = 'v2-confirm-b';
      b.order = 9;
      b.fields.find((f: any) => f.name === 'question').text = 'Which size for the logo?';
      d.items.push(b);
    });
    const f = await fakeDeps({ prepareAnswers: [HOLD] });
    await routed('#/confirm/v2-confirm/proposed', state, f);
    const a = app().firstElementChild as HTMLElement;
    expect(a.textContent).toContain('Which colour for the submit button?');
    expect(btn(a, CONFIRM_THIS).hasAttribute('disabled')).toBe(true);
    const aBefore = a.innerHTML;

    location.hash = '#/confirm/v2-confirm-b/proposed';
    window.dispatchEvent(new Event('hashchange'));
    await flush();
    const b = app().firstElementChild as HTMLElement;
    expect(b).not.toBe(a);
    expect(b.textContent).toContain('Which size for the logo?');
    const bBefore = b.innerHTML;

    f.settle('prepareAnswer'); // the pending ask of the view he has left
    await flush();
    expect(app().firstElementChild).toBe(b);
    expect(b.innerHTML).toBe(bBefore);
    expect(a.innerHTML).toBe(aBefore);
  });
});

describe('the guard restarts when a line appears (change E)', () => {
  const starts = (log: string[]) => log.filter((l) => l.startsWith('start:')).length;
  /** Waits in real time, leaving the faked clock where it is (vi.waitFor would move it); the test's timeout bounds it. */
  const until = async (cond: () => boolean) => {
    while (!cond()) await new Promise((r) => setImmediate(r));
    expect(cond()).toBe(true);
  };
  it('after W11 a click at once does nothing and at 600 ms acts', async () => {
    const s = await screen({ gives: [{ error: 'ended' }] });
    await advance(600);
    press(btn(s.node, CONFIRM_THIS));
    await until(() => kids(s.node).includes(W11));
    await flush();
    expect(starts(s.log)).toBe(1);
    press(btn(s.node, CONFIRM_THIS));
    await flush();
    expect(starts(s.log)).toBe(1);
    await advance(599);
    press(btn(s.node, CONFIRM_THIS));
    await flush();
    expect(starts(s.log)).toBe(1);
    await advance(1);
    press(btn(s.node, CONFIRM_THIS));
    await until(() => starts(s.log) === 2);
  });
  it('after a new lineFor line a click at once does nothing and at 600 ms acts', async () => {
    const s = await screen({ current: SESSION });
    await advance(600);
    s.setLineFor(() => ({ line: para('undone'), confirm: true }));
    answeringChanged();
    await flush();
    expect(kids(s.node)).toContain('undone');
    press(btn(s.node, CONFIRM_THIS));
    await flush();
    expect(s.log.some((l) => l.startsWith('sign:'))).toBe(false);
    await advance(599);
    press(btn(s.node, CONFIRM_THIS));
    await flush();
    expect(s.log.some((l) => l.startsWith('sign:'))).toBe(false);
    await advance(1);
    press(btn(s.node, CONFIRM_THIS));
    await vi.waitFor(() => expect(s.log).toContain('give:proposed'));
  });
});

describe('a page that offers nothing opens nothing', () => {
  const green = () =>
    stateWith((d) => {
      const it = d.items[0];
      it.fields = it.fields.filter((f: any) => f.name !== 'option');
      const at = it.fields.findIndex((f: any) => f.name === 'proposal') + 1;
      it.fields.splice(at, 0, { name: 'option', text: 'Green!' }, { name: 'option', text: 'Blue' });
    });
  it.each(['option-9', 'option-0', 'Proposed', 'option-1'])('%s: no prepareAnswer and no prepare, at once or later', async (key) => {
    const f = await fakeDeps();
    await routed(`#/confirm/v2-confirm/${key}`, key === 'option-1' ? green() : answeringState(), f);
    expect(app().textContent).toBe('HomeNothing here.');
    expect(f.log).toEqual([]);
    await advance(500_000);
    expect(f.log).toEqual([]);
  });
  it('an open view of the same item keeps its key', async () => {
    const state = answeringState();
    const f = await fakeDeps();
    useAnswering(f.deps);
    const view = openView(state, 'v2-confirm', { key: 'item', from: null })!;
    await routed('#/confirm/v2-confirm/option-9', state);
    expect(app().textContent).toBe('HomeNothing here.');
    expect(view.key).toBe('item');
  });
});

describe('a misshapen vocab fails closed', () => {
  it.each([
    ['a confirm item, vocab missing', 'v2-confirm', (d: any) => delete d.vocab],
    ['a confirm item, no coordinator', 'v2-confirm', (d: any) => (d.vocab = { ...d.vocab, coordinator: 3 })],
    ['a session item, vocab missing', 'v2-session', (d: any) => delete d.vocab],
    ['a session item, answerPlace a number', 'v2-session', (d: any) => (d.vocab = { ...d.vocab, answerPlace: 3 })],
  ])('%s gives "Nothing here."', async (_n, id, edit) => {
    const f = await fakeDeps();
    await routed(`#/confirm/${id}/proposed`, stateWith(edit as any), f);
    expect(app().textContent).toBe('HomeNothing here.');
    expect(app().querySelector('[data-screen="nothing"]')).not.toBeNull();
  });
});
