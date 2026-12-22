// @vitest-environment happy-dom
// The switch's screens after the Home polish: the Face ID row on Settings, W21 drawn nowhere, the switch-off screen in
// four paragraphs with Keep it on first, Escape, the back link of the mode-off screens, W23's buttons, and the order of
// the switch calls (pinned as recorded on the code before this change).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deviceKeyMake, useIdbFactory } from '../public/app/device-key.js';
import { plugAnswering, resetCardLines, resetHoldState } from '../public/app/answer.js';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { resetVisitKey } from '../public/app/visit-key.js';
import { resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { notePlace, resetPageMemory } from '../public/app/view-item.js';
import {
  SWITCH_OFF_WARNING, W25, W28, formOf, plugSwitch, renderSwitch, resetSwitchState, switchBeforeDraw, switchHeader,
  switchSettingsRow, switchTap, w22Paragraphs,
} from '../public/app/view-switch.js';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import { W_LINES, switchDeps } from './fake-switch.ts';

const FROM = '2026-12-05T10:00:00Z';
const T0 = new Date(FROM);
const HOST = 'dash.example.test';
const TITLE = 'Face ID check';
const OFF_LABEL = W_LINES.W22_BUTTON;
const ON_LABEL = W_LINES.W21_OFF.button;

// The real timer, kept before the fake clock replaces it: WebCrypto and the fake IndexedDB finish in real time.
const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const sleep = (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms));
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
/** Waits for a condition, with no cap of its own (the test's timeout bounds it); true once it holds. */
async function until(cond: () => boolean): Promise<boolean> {
  for (;;) {
    await flush();
    if (cond()) return true;
    await sleep(1);
  }
}
const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await sleep(4);
    await advance(0);
  }
};

type Mode = 'on' | 'off';
const stateOf = (mode: Mode, answering: Record<string, unknown> = {}, over: Record<string, unknown> = {}) =>
  answeringState({ answering: { ...ANSWERING_ON, mode, offOffered: true, ...answering }, ...over });
const buttonOf = (node: Node, text: string): HTMLButtonElement | undefined =>
  [...(node as Element).querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement | undefined;
const classesOf = (el: Element | undefined) => [...(el?.classList ?? [])];
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetSwitchState();
  resetCardState();
  document.body.replaceChildren();
  location.hash = '#/switch';
  setVisibility('visible');
});
afterEach(() => {
  plugSwitch(null);
  resetSwitchState();
  resetCardState();
  setVisibility('visible');
  useIdbFactory(null);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type Harness = Awaited<ReturnType<typeof switchDeps>>;

/** Plugs a fresh fake, opens the screen, lets the prepared switch arrive and passes the guard. */
async function opened(mode: Mode = 'on') {
  const f = await switchDeps();
  plugSwitch(f.deps as any);
  const state = stateOf(mode);
  const node = renderSwitch(state, f.actions as any);
  await until(() => {
    const b = buttonOf(node, mode === 'on' ? OFF_LABEL : ON_LABEL);
    return !!b && !b.hasAttribute('disabled');
  });
  await advance(600);
  return { ...f, state, node: node as HTMLElement };
}

/** The tap as a click on a button of its own: its synchronous part runs before the click returns. */
function tapNow(): Promise<string> {
  let result: Promise<string> | undefined;
  click(document.createElement('button'), () => {
    result = switchTap();
  });
  return result!;
}

/** Plugs a fresh fake and draws the screen at once, in the document, for a case that reads the focus or the keys. */
async function drawnAt(mode: Mode) {
  const f = await switchDeps();
  plugSwitch(f.deps as any);
  const node = renderSwitch(stateOf(mode), f.actions as any) as HTMLElement;
  document.body.appendChild(node);
  return { f, node };
}

describe('the Face ID row on Settings', () => {
  it('the Face ID row reads On or Off and links to the switch', () => {
    expect(typeof switchSettingsRow).toBe('function');
    for (const [mode, value] of [['on', 'On'], ['off', 'Off']] as const) {
      const row = switchSettingsRow(stateOf(mode)) as HTMLElement;
      expect(row.tagName).toBe('A');
      expect(row.classList.contains('role-row')).toBe(true);
      expect(row.getAttribute('data-setting')).toBe('face-id');
      expect(row.getAttribute('href')).toBe('#/switch');
      expect(row.querySelector('span.row-label')!.textContent).toBe(TITLE);
      expect(row.querySelector('span.row-value')!.textContent).toBe(value);
      expect(row.querySelector('span.row-chev')).not.toBeNull();
    }
  });
  it('the Face ID row is nothing when the switch is not offered', () => {
    expect(typeof switchSettingsRow).toBe('function');
    expect(switchSettingsRow(stateOf('on', { offOffered: false }))).toBeNull();
    expect(switchSettingsRow(answeringState({}))).toBeNull();
    expect(switchSettingsRow(null)).toBeNull();
  });
});

describe('W21 is drawn nowhere', () => {
  it.each([['on', '#/'], ['off', '#/'], ['on', '#/list'], ['off', '#/list'], ['on', '#/settings'], ['off', '#/settings']] as const)(
    'with the check %s, %s: the header holds neither Face ID check: on nor Face ID check: off',
    (mode, hash) => {
      location.hash = hash;
      const node = switchHeader(stateOf(mode));
      const shown = node === null ? '' : (node.textContent ?? '');
      expect(shown).not.toContain(W_LINES.W21_ON.text);
      expect(shown).not.toContain(W_LINES.W21_OFF.text);
      expect(node === null ? null : (node as Element).querySelector('a[href="#/switch"]')).toBeNull();
    },
  );
});

describe('the switch-off screen', () => {
  it('title, four paragraphs of W22 in order, Keep it on first and primary, the switch-off red and second, no back link', async () => {
    expect(typeof w22Paragraphs).toBe('function');
    const f = await opened('on');
    const node = f.node;
    expect(node.getAttribute('data-screen')).toBe('switch-page');
    expect(node.querySelector('h1.list-title')!.textContent).toBe(TITLE);
    expect(node.querySelector('a.back')).toBeNull();
    const form = formOf(SWITCH_OFF_WARNING);
    const paragraphs = w22Paragraphs(form);
    expect(paragraphs).toHaveLength(4);
    expect(paragraphs.join(' ')).toBe(form);
    const lines = [...node.querySelectorAll('.screen-line')].map((p) => p.textContent);
    expect(lines).toEqual(paragraphs);
    expect(lines.join(' ')).toBe(form);
    const actions = node.querySelector('.screen-actions.stacked')!;
    expect(actions).not.toBeNull();
    const first = actions.children[0]!;
    expect(first.tagName).toBe('A');
    expect(first.classList.contains('role-primary')).toBe(true);
    expect(first.textContent).toBe('Keep it on');
    expect(first.getAttribute('href')).toBe('#/settings');
    const second = actions.children[1]!;
    expect(second.tagName).toBe('BUTTON');
    expect(classesOf(second)).toEqual(expect.arrayContaining(['button', 'role-text', 'tone-trouble']));
    expect(second.textContent).toBe(OFF_LABEL);
    expect(actions.children).toHaveLength(2);
  });

  it('on arrival focus is on Keep it on', async () => {
    const { node } = await drawnAt('on');
    await Promise.resolve();
    const keep = node.querySelector('a.role-primary');
    expect(keep).not.toBeNull();
    expect(keep!.textContent).toBe('Keep it on');
    expect(document.activeElement).toBe(keep);
  });
});

describe('Escape', () => {
  const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  const withLength = (n: number, run: () => void) => {
    Object.defineProperty(window.history, 'length', { value: n, configurable: true });
    try {
      run();
    } finally {
      delete (window.history as any).length;
    }
  };

  beforeEach(() => {
    resetPageMemory();
  });
  afterEach(() => {
    resetPageMemory();
  });

  it('Escape on the switch-off screen goes back when the router has noted an earlier in-app place', async () => {
    notePlace('#/settings', 'settings', false);
    await drawnAt('on');
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    withLength(3, escape);
    expect(back).toHaveBeenCalledTimes(1);
    expect(location.hash).toBe('#/switch');
  });
  it('Escape on the switch-off screen with history but no in-app place noted goes to #/settings, not back', async () => {
    await drawnAt('on');
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    withLength(3, escape);
    expect(back).not.toHaveBeenCalled();
    expect(location.hash).toBe('#/settings');
  });
  it('Escape on the switch-off screen with no history goes to #/settings', async () => {
    await drawnAt('on');
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    withLength(1, escape);
    expect(back).not.toHaveBeenCalled();
    expect(location.hash).toBe('#/settings');
  });
  it('Escape on another screen does neither', async () => {
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    // the mode-off screen
    await drawnAt('off');
    withLength(3, escape);
    withLength(1, escape);
    expect(back).not.toHaveBeenCalled();
    expect(location.hash).toBe('#/switch');
    // a switch-off screen no longer in the page
    document.body.replaceChildren();
    resetSwitchState();
    const { node } = await drawnAt('on');
    node.remove();
    withLength(3, escape);
    withLength(1, escape);
    expect(back).not.toHaveBeenCalled();
    expect(location.hash).toBe('#/switch');
  });
  it('another key on the switch-off screen does nothing', async () => {
    await drawnAt('on');
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    withLength(3, () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })));
    expect(back).not.toHaveBeenCalled();
    expect(location.hash).toBe('#/switch');
  });
});

describe('the mode-off screens', () => {
  it.each([[false], [true]])('keep a back link to Settings and a primary Switch on (key held: %s)', async (held) => {
    const f = await switchDeps();
    if (held) {
      const made = await deviceKeyMake();
      expect(await made!.keep(FROM)).toBe(true);
    }
    plugSwitch(f.deps as any);
    const state = stateOf('off', { switchFrom: FROM });
    switchBeforeDraw(state);
    const node = renderSwitch(state, f.actions as any) as HTMLElement;
    const back = node.querySelector('a.back') as HTMLElement;
    expect(back).not.toBeNull();
    expect(back.getAttribute('href')).toBe('#/settings');
    expect(back.textContent).toBe('Settings');
    expect(classesOf(back)).toEqual(expect.arrayContaining(['back', 'role-text']));
    const title = node.querySelector('h1.list-title') as HTMLElement;
    expect(title).not.toBeNull();
    expect(title.textContent).toBe(TITLE);
    expect(back.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const on = buttonOf(node, ON_LABEL)!;
    expect(classesOf(on)).toEqual(expect.arrayContaining(['button', 'role-primary']));
    expect(node.textContent).toContain(W_LINES.W21_OFF.text);
  });

  it('W25 is still drawn by the header when there is no key, with no link added', async () => {
    const f = await switchDeps();
    plugSwitch(f.deps as any);
    const state = stateOf('off', { switchFrom: FROM });
    switchBeforeDraw(state);
    let node: Node | null = null;
    expect(
      await until(() => {
        node = switchHeader(state);
        return node !== null && (node.textContent ?? '').includes(W25);
      }),
    ).toBe(true);
    expect((node as unknown as Element).querySelectorAll('a')).toHaveLength(0);
  });

  it('after a 204 the back link reads Settings, with W28 drawn', async () => {
    const f = await opened('on');
    let next: HTMLElement | null = null;
    f.actions.refresh = async () => {
      next = renderSwitch(stateOf('off', { switchFrom: FROM }), f.actions as any) as HTMLElement;
      document.body.replaceChildren(next);
    };
    document.body.appendChild(f.node);
    expect(await tapNow()).toBe('done');
    expect(next).not.toBeNull();
    const shown = next as unknown as HTMLElement;
    expect(shown.querySelector('a.back')?.textContent).toBe('Settings');
    expect(shown.textContent).toContain(W28);
  });
});

describe("W23's buttons", () => {
  it("Continue is role-secondary and its link role-text, with button and plain-link kept", async () => {
    const f = await switchDeps();
    const made = await deviceKeyMake();
    expect(await made!.keep(FROM)).toBe(true);
    plugSwitch(f.deps as any);
    const state = stateOf('off', { switchFrom: FROM });
    switchBeforeDraw(state);
    let node: HTMLElement | null = null;
    expect(
      await until(() => {
        node = switchHeader(state) as HTMLElement | null;
        return node !== null && buttonOf(node, 'Continue') !== undefined;
      }),
    ).toBe(true);
    const shown = node as unknown as HTMLElement;
    expect(classesOf(buttonOf(shown, 'Continue'))).toEqual(expect.arrayContaining(['button', 'role-secondary']));
    const link = shown.querySelector('.notice a[href="#/switch"]')!;
    expect(link.textContent).toBe('Switch the Face ID check on');
    expect(classesOf(link)).toEqual(expect.arrayContaining(['plain-link', 'role-text']));
  });
});

// The log of the world's calls for a switch off and for a switch on, as the code before this change made them.
const ORDER = [
  'post:/api/answering/switch/begin',
  'sendHeld:switch',
  'post:/api/answering/switch',
  'drop:switch',
  'card.take',
  'card.hold',
  'answeringChanged',
  'refresh',
];
const ORDER_OFF = ORDER;
const ORDER_ON = ORDER;

describe('the switch calls', () => {
  it('the same switch calls in the same order, for a switch off', async () => {
    const f = await opened('on');
    expect(await tapNow()).toBe('done');
    expect(f.log).toEqual(ORDER_OFF);
  });
  it('the same switch calls in the same order, for a switch on', async () => {
    const f = await opened('off');
    expect(await tapNow()).toBe('done');
    expect(f.log).toEqual(ORDER_ON);
  });
});

describe('Settings through the real slots', () => {
  const added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
  beforeEach(() => {
    (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}/`);
    resetVisitKey();
    resetHoldState();
    document.body.replaceChildren(document.createElement('main'));
    document.body.firstElementChild!.id = 'app';
    const realAdd = window.addEventListener.bind(window);
    vi.spyOn(window, 'addEventListener').mockImplementation(((t: string, l: any, o: any) => {
      if (t === 'hashchange') added.push([window, t, l]);
      realAdd(t, l, o);
    }) as any);
  });
  afterEach(() => {
    plugAnswering(null);
    useAnswering(null);
    resetCardLines();
    resetHoldState();
    resetVisitKey();
    for (const [target, t, l] of added.splice(0)) target.removeEventListener(t, l);
  });

  it('the face-id row comes before the key row', async () => {
    const f = await switchDeps();
    plugSwitch(f.deps as any);
    useAnswering((await fakeDeps()).deps as any);
    const state = stateOf('on', { trustedKey: { fingerprint: 'abcdefghijklmnopqrst', from: '2026-12-01' } });
    location.hash = '#/settings';
    const slots = SLOTS.map((s) => (s === holdSlot ? {} : s));
    await load((async (url: string) => ok(url === '/api/state' ? state : {})) as any, undefined, slots as any);
    await settle();
    const head = [...document.querySelectorAll('h2')].find((n) => n.textContent === 'Answering')!;
    expect(head).toBeDefined();
    const rows = [...head.nextElementSibling!.children].map((r) => r.getAttribute('data-setting'));
    expect(rows).toEqual(['face-id', 'key', 'undo']);
  });
});
