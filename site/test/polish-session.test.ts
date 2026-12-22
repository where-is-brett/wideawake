// @vitest-environment happy-dom
// Polish: the session's status, shown once. No W3, the head row's slot, the caption under Confirm, and no head on answering screens.
// No test here records an answer by pressing Confirm.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWERING_ON, answeringState, fakeDeps } from './fake-answering.ts';
import type { FakeOpts } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { addCardLines, resetCardLines } from '../public/app/answer.js';
import { shortTime } from '../public/app/model.js';
import * as confirmModule from '../public/app/view-confirm.js';
import { renderConfirm, resetCardState, sessionLine, useAnswering, w4 } from '../public/app/view-confirm.js';
import { renderItem } from '../public/app/view-item.js';
import { renderRun } from '../public/app/view-run.js';
import { slot as sessionSlot } from '../public/app/slots/session.js';

/** The new module, loaded when asked, so its absence is a failed assertion and not a failed import. */
const ANSWERING_SCREEN = '../public/app/answering-screen.js';
const onAnsweringScreen = async (): Promise<boolean> => {
  const mod = (await import(/* @vite-ignore */ ANSWERING_SCREEN).catch(() => ({}))) as { onAnsweringScreen?: () => boolean };
  expect(typeof mod.onAnsweringScreen, 'answering-screen.js exports onAnsweringScreen').toBe('function');
  return mod.onAnsweringScreen!();
};

// A session and a closed mode laid over the real key, and the watcher the slot registers, kept so a test can fire it as a start or a drop does.
const ov = vi.hoisted(() => ({ current: null as unknown, closed: null as unknown, watcher: null as null | (() => void) }));
vi.mock('../public/app/visit-key.js', async (original) => {
  const actual = await original<typeof import('../public/app/visit-key.js')>();
  return {
    ...actual,
    VisitKey: Object.freeze({ ...actual.VisitKey, current: () => ov.current }),
    closedMode: () => ov.closed,
    watchSession: (fn: (() => void) | null) => {
      ov.watcher = fn;
      actual.watchSession(fn);
    },
  };
});


const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = new Date('2026-12-02T20:00:00Z');
const UNTIL = '2026-12-02T21:30:00Z';
const SESSION = { session: 's-open', mode: 'on' as const, from: '2026-12-02T19:30:00Z', until: UNTIL };
const OPEN_TEXT = `Open until ${shortTime(UNTIL, NOW)}`;
const CAPTION = 'Face ID check off';

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const slots = () => [...document.querySelectorAll('.session-until')];
const slotTexts = () => slots().map((s) => s.textContent);
const fire = () => {
  expect(ov.watcher).not.toBeNull();
  ov.watcher!();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(NOW);
  resetCardState();
  ov.current = null;
  ov.closed = null;
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
});
afterEach(() => {
  useAnswering(null);
  resetCardState();
  ov.current = null;
  ov.closed = null;
  vi.useRealTimers();
});

/** Draws a run card or an item sheet into the page as the router does: built, then put in the root, with the slot's header armed first. */
function drawInto(kind: 'run' | 'item', id = 'v2-tap') {
  const state = answeringState();
  sessionSlot.header(state);
  const node = (kind === 'run' ? renderRun(state, id, null, NOW) : renderItem(state, id, NOW)) as HTMLElement;
  app().replaceChildren(node);
  return { state, node };
}

describe('the answering screens, read from the hash', () => {
  const ANSWERING = ['#/run/v2-tap', '#/run/grp/v2-tap', '#/run/grp', '#/item/v2-tap', '#/confirm/v2-tap/proposed'];
  const OTHER = ['#/', '#/list', '#/run/%23end', '#/run/grp/%23end', '#/chat/v2-tap', '#/decided', '#/tokens', '#/group/grp'];

  it('onAnsweringScreen is true at a run card, an item sheet and the confirmation screen', async () => {
    for (const hash of ANSWERING) {
      location.hash = hash;
      expect(await onAnsweringScreen(), hash).toBe(true);
    }
  });

  it('onAnsweringScreen is true at a bare run hash, which draws a card (A91)', async () => {
    location.hash = '#/run';
    expect(await onAnsweringScreen()).toBe(true);
    // A session is current, so a head would be drawn were this not an answering screen.
    ov.current = SESSION;
    expect(sessionSlot.header(answeringState())).toBeNull();
  });

  it('onAnsweringScreen is false at the end of a run, Home, the list and every other screen', async () => {
    for (const hash of OTHER) {
      location.hash = hash;
      expect(await onAnsweringScreen(), hash).toBe(false);
    }
  });

  it('the session head is null at a run card, an item and a confirm hash, with a session open and with one closed', () => {
    const state = answeringState();
    for (const hash of ANSWERING) {
      location.hash = hash;
      ov.current = SESSION;
      expect(sessionSlot.header(state), hash).toBeNull();
      ov.current = null;
      ov.closed = 'on';
      expect(sessionSlot.header(state), hash).toBeNull();
    }
  });

  it('the head is drawn at #end, Home, the list and the chat', () => {
    const state = answeringState();
    ov.current = SESSION;
    for (const hash of ['#/run/%23end', '#/', '#/list', '#/chat/v2-tap']) {
      location.hash = hash;
      const head = sessionSlot.header(state) as HTMLElement | null;
      expect(head, hash).not.toBeNull();
      expect(head!.classList.contains('session-head'), hash).toBe(true);
    }
  });
});

describe('the head row\'s slot', () => {
  it('a session started at a run card leaves no head in the page, and fills the slot', () => {
    location.hash = '#/run/v2-tap';
    drawInto('run');
    expect(slotTexts()).toEqual(['']);
    ov.current = SESSION;
    fire();
    expect(document.querySelector('.session-head')).toBeNull();
    expect(slotTexts()).toEqual([OPEN_TEXT]);
    expect(OPEN_TEXT).toBe('Open until 10:30');
  });

  it('a session started at an item sheet fills its slot, and leaves no head', () => {
    location.hash = '#/item/v2-tap';
    drawInto('item');
    ov.current = SESSION;
    fire();
    expect(document.querySelector('.session-head')).toBeNull();
    expect(slotTexts()).toEqual([OPEN_TEXT]);
  });

  it('a run card drawn while a session is current shows the text after one microtask, with no session event', async () => {
    ov.current = SESSION;
    location.hash = '#/run/v2-tap';
    drawInto('run');
    await Promise.resolve();
    expect(slotTexts()).toEqual([OPEN_TEXT]);
  });

  it('an item sheet drawn while a session is current shows the text after one microtask, with no session event', async () => {
    ov.current = SESSION;
    location.hash = '#/item/v2-tap';
    drawInto('item');
    await Promise.resolve();
    expect(slotTexts()).toEqual([OPEN_TEXT]);
  });

  it('a drop at an item hash empties the slot and draws no head', async () => {
    ov.current = SESSION;
    location.hash = '#/item/v2-tap';
    drawInto('item');
    await Promise.resolve();
    expect(slotTexts()).toEqual([OPEN_TEXT]);
    ov.current = null;
    ov.closed = 'on';
    fire();
    expect(slotTexts()).toEqual(['']);
    expect(document.querySelector('.session-head')).toBeNull();
  });

  it('a drop at a run card empties the slot and draws no head', async () => {
    ov.current = SESSION;
    location.hash = '#/run/v2-tap';
    drawInto('run');
    await Promise.resolve();
    ov.current = null;
    ov.closed = 'off';
    fire();
    expect(slotTexts()).toEqual(['']);
    expect(document.querySelector('.session-head')).toBeNull();
  });

  it('a head already in the page is taken out when a session event comes at an answering screen', () => {
    ov.current = SESSION;
    location.hash = '#/';
    const head = sessionSlot.header(answeringState()) as HTMLElement | null;
    expect(head).not.toBeNull();
    location.hash = '#/run/v2-tap';
    drawInto('run');
    // The draw replaced the page's children; the head is put back, connected, as a start's watcher would have left it.
    app().prepend(head!);
    expect(head!.isConnected).toBe(true);
    fire();
    expect(head!.isConnected).toBe(false);
    expect(document.querySelector('.session-head')).toBeNull();
  });

  it('writes every slot in the page, not only those in the app root', () => {
    location.hash = '#/run/v2-tap';
    drawInto('run');
    const outside = document.createElement('span');
    outside.className = 'session-until';
    document.body.append(outside);
    ov.current = SESSION;
    fire();
    expect(slotTexts()).toEqual([OPEN_TEXT, OPEN_TEXT]);
  });

  it('at the end of a run the head is drawn and the end screen\'s own slot stays empty (A93)', () => {
    location.hash = '#/run/%23end';
    drawInto('run', '#end');
    expect(slots()).toHaveLength(1);
    ov.current = SESSION;
    fire();
    expect(app().querySelector(':scope > .session-head')).not.toBeNull();
    expect(slotTexts()).toEqual(['']);
  });

  it('a session with the check off leaves the slot empty', async () => {
    ov.current = { ...SESSION, mode: 'off' };
    location.hash = '#/run/v2-tap';
    drawInto('run');
    await Promise.resolve();
    fire();
    expect(slotTexts()).toEqual(['']);
  });

  it('at Home a start still prepends the head, with the old words', () => {
    location.hash = '#/';
    ov.current = SESSION;
    fire();
    const head = app().querySelector(':scope > .session-head') as HTMLElement;
    expect(head).not.toBeNull();
    expect(head.textContent).toBe(`Answering open until ${shortTime(UNTIL, NOW)}`);
  });
});

type Kind = 'item' | 'run';
/** Plugs a fresh fake, draws the card straight into the page, lets the asks come and passes the guard. */
async function card(kind: Kind, id: string, state: any, o: FakeOpts = {}) {
  const f = await fakeDeps(o);
  useAnswering(f.deps);
  const node = (kind === 'item' ? renderItem(state, id, NOW) : renderRun(state, id, null, NOW)) as HTMLElement;
  app().replaceChildren(node);
  await flush();
  await advance(600);
  return { node, f };
}
const OFF = () => answeringState({ answering: { ...ANSWERING_ON, mode: 'off' } });
const rowsOf = (node: Element) => node.querySelector('.answer-rows') as HTMLElement;
const captionsIn = (root: Element) => [...root.querySelectorAll('*')].filter((e) => e.children.length === 0 && e.textContent === CAPTION);

describe('the caption under Confirm', () => {
  for (const [kindName, id] of [['a tap card', 'v2-tap'], ['a confirm-kind card', 'v2-confirm']] as const) {
    for (const where of ['item', 'run'] as const) {
      it(`${kindName} in ${where === 'item' ? 'a sheet' : 'a run'}: with the mode off, the caption follows Confirm, once`, async () => {
        const { node } = await card(where, id, OFF());
        const confirm = rowsOf(node).querySelector('button.confirm');
        expect(confirm, 'Confirm is drawn').not.toBeNull();
        const found = captionsIn(rowsOf(node));
        expect(found).toHaveLength(1);
        expect(confirm!.compareDocumentPosition(found[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(found[0]!.closest('.status-line')).toBeNull();
        expect(captionsIn(node)).toHaveLength(1);
      });

      it(`${kindName} in ${where === 'item' ? 'a sheet' : 'a run'}: with the mode on, no caption, with or without a session`, async () => {
        const a = await card(where, id, answeringState());
        expect(captionsIn(a.node)).toHaveLength(0);
        resetCardState();
        const b = await card(where, id, answeringState(), { current: { session: 's-open', mode: 'on', until: UNTIL } });
        expect(captionsIn(b.node)).toHaveLength(0);
      });
    }
  }

  it('with the mode off and Confirm withheld by the gate\'s line, the caption is not drawn (A91)', async () => {
    addCardLines({ lineFor: () => ({ line: h('p', null, 'Made-up gate words'), confirm: false }), gate: true });
    try {
      const { node } = await card('run', 'v2-tap', OFF());
      expect(rowsOf(node).querySelector('button.confirm')).toBeNull();
      expect(rowsOf(node).textContent).toContain('Made-up gate words');
      expect(captionsIn(node)).toHaveLength(0);
    } finally {
      resetCardLines();
    }
  });

  it('the caption is a node of the caption class in the neutral tone, not a screen line (I1)', async () => {
    const { node } = await card('run', 'v2-tap', OFF());
    expect(rowsOf(node).querySelector('button.confirm')).not.toBeNull();
    const found = captionsIn(rowsOf(node));
    expect(found).toHaveLength(1);
    expect(found[0]!.classList.contains('answer-caption')).toBe(true);
    expect(found[0]!.classList.contains('tone-neutral')).toBe(true);
    expect(found[0]!.classList.contains('screen-line')).toBe(false);
  });

  it('the bar draws no session line of its own: neither the open nor the off form', async () => {
    const off = await card('run', 'v2-tap', OFF());
    expect(rowsOf(off.node).textContent).not.toContain(w4('off', ''));
    resetCardState();
    const on = await card('item', 'v2-tap', answeringState(), { current: { session: 's-open', mode: 'on', until: UNTIL } });
    expect(rowsOf(on.node).textContent).not.toContain(w4('on', shortTime(UNTIL, NOW)));
    expect(on.node.textContent).not.toContain('Answering is open until');
  });
});

describe('No W3 anywhere', () => {
  it('the constant is gone, and the line is null with the check on and no session', () => {
    expect('W3' in confirmModule).toBe(false);
    expect(sessionLine(answeringState(), NOW)).toBeNull();
  });

  it('the source holds no W3 words', () => {
    const src = readFileSync(join(HERE, '../public/app/view-confirm.js'), 'utf8');
    expect(src).not.toContain('opens answering for this session');
  });

  it('no card, sheet or confirmation screen draws the words, with the check on and no session', async () => {
    const run = await card('run', 'v2-tap', answeringState());
    const item = await card('item', 'v2-confirm', answeringState());
    const f = await fakeDeps({});
    useAnswering(f.deps);
    const screen = renderConfirm(answeringState(), 'v2-tap', 'proposed', null) as HTMLElement;
    for (const node of [run.node, item.node, screen]) expect(node.textContent).not.toContain('opens answering for this session');
    // No empty line stands in its place on the confirmation screen.
    expect([...screen.querySelectorAll('.screen-line')].filter((p) => p.textContent === '')).toHaveLength(0);
  });

  it('the confirmation screen keeps W4: open with a session, and the off form with the mode off', async () => {
    const f = await fakeDeps({ current: { session: 's-open', mode: 'on', until: UNTIL } });
    useAnswering(f.deps);
    const on = renderConfirm(answeringState(), 'v2-tap', 'proposed', null) as HTMLElement;
    expect(on.textContent).toContain(w4('on', shortTime(UNTIL, NOW)));
    resetCardState();
    const g = await fakeDeps({});
    useAnswering(g.deps);
    const off = renderConfirm(OFF(), 'v2-tap', 'proposed', null) as HTMLElement;
    expect(off.textContent).toContain(w4('off', ''));
  });
});
