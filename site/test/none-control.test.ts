// @vitest-environment happy-dom
// Item replace: the "None of these" control on an answerable card. Fixtures are made-up displays.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fakeIdb } from './fake-idb.ts';
import { MODES, SIG, fakeFetch, fakeVisitKey, fullPreparedFor, type Mode } from './fake-hold.ts';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { heldEntriesForTests, holdAnswer, lineFor, resetCardLines, resetHoldState, useHold } from '../public/app/answer.js';
import { CONFIRM_MORE, CONFIRM_THIS, answeringChanged, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { resetAnnouncerForTests } from '../public/app/announce.js';
import { useMotion } from '../public/app/motion.js';
import { load } from '../public/app/router.js';
import { slot as cardSlot } from '../public/app/slots/card.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';


const T0 = new Date('2026-12-02T22:00:00Z');
const NONE = 'None of these';
const FAR: Mode = MODES[0]!;
/** The made-up display's cards: v2-tap is a tap card, v2-confirm a confirm card, v2-session a session card. */
const TAP = 'v2-tap';
const CONFIRM = 'v2-confirm';
const SESSION = 'v2-session';
/** The key the control's option has: the last `option-<n>` of each card. */
const NONE_KEY: Record<string, string> = { [TAP]: 'option-2', [CONFIRM]: 'option-4', [SESSION]: 'option-3' };

type Variant = { offersNone?: boolean; last?: string; vocab?: boolean };
/** The example display with "None of these" added as each answerable card's last option, and the item and vocab keys set. */
function display(v: Variant = {}): any {
  const d = structuredClone(exampleDisplayV2) as any;
  if (v.vocab !== false) d.vocab.noneOption = NONE;
  for (const it of d.items) {
    if (![TAP, CONFIRM, SESSION].includes(it.id)) continue;
    if (v.offersNone !== false) it.offersNone = true;
    const at = it.fields.findIndex((f: any) => f.name === 'why');
    it.fields.splice(at, 0, { name: 'option', text: v.last ?? NONE });
  }
  return d;
}
const itemOf = (d: any, id: string) => d.items.find((i: any) => i.id === id);

let idb: ReturnType<typeof fakeIdb>;
let net: ReturnType<typeof fakeFetch>;
let stateNow: any;
/** What `give` was called with, in order (the fake give, not the hold). */
let sent: any[] = [];
const added: [EventTarget, string, any][] = [];

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
const withHold = () => [{}, cardSlot, {}, holdSlot, {}, {}];
const strips = () => [...app().querySelectorAll('.hold-strip')] as HTMLElement[];
const press = (b: Element | null | undefined) => {
  expect(b, 'the button').toBeTruthy();
  b!.dispatchEvent(new Event('click', { bubbles: true }));
};
const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
const go = async (hash: string) => {
  if (location.hash === hash) return;
  const changed = hashChanged();
  location.hash = hash;
  await changed;
  await advance(0);
};
const unload = () => {
  for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
};

async function setup() {
  for (const target of [window, document] as EventTarget[]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
      if (fn !== null) added.push([target, type, fn]);
      real(type, fn, o);
    }) as never);
  }
  vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetHoldState();
  resetCardState();
  resetCardLines();
  resetAnnouncerForTests();
  useMotion(null);
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  net = fakeFetch();
  vi.stubGlobal('fetch', net.fetcher);
  sent = [];
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
  await go('#/list');
  await go('#/');
}
function teardown() {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  resetAnnouncerForTests();
  unload();
  setVisibility('visible');
  useIdbFactory(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
}
beforeEach(setup);
afterEach(teardown);

type Start = {
  d?: any;
  chat?: boolean;
  /** Answers of the fake give, in order: a value, an Error to throw, or a promise to return. */
  results?: unknown[];
  /** Give through the real hold, with the strip's words. */
  hold?: boolean;
  undoWait?: number;
  ids?: string[];
};
/** The page on `#/`, answering on, the card plugged with its fakes. */
async function start(o: Start = {}) {
  const d = o.d ?? display();
  stateNow = answeringState({
    display: d,
    chat: o.chat ?? true,
    answering: { ...ANSWERING_ON, mode: FAR.mode, ...(o.undoWait === undefined ? {} : { undoWait: o.undoWait }) },
  });
  useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(FAR), answeringChanged: vi.fn(answeringChanged) });
  const ids = o.ids ?? [TAP];
  const f = await fakeDeps({
    current: { session: 'A'.repeat(20) + '000900', mode: FAR.mode, until: FAR.until },
    prepareAnswers: ids.map((id, i) => fullPreparedFor(itemOf(d, id), FAR, i + 1)),
    signs: ids.map(() => SIG),
  });
  if (o.hold === true) {
    f.deps.give = holdAnswer;
    f.deps.lineFor = lineFor;
  } else {
    const results = [...(o.results ?? [])];
    f.deps.give = async (signed: any) => {
      sent.push(signed);
      const r = results.shift();
      if (r instanceof Error) throw r;
      return r === undefined ? { ok: true } : r;
    };
  }
  useAnswering(f.deps);
  await load(loader, () => {}, withHold());
  await advance(0);
  return f;
}

/** The control and the other things on the card. */
const control = () => app().querySelector('.options button[data-none]') as HTMLButtonElement | null;
const optionButtons = () => [...app().querySelectorAll('.options button:not([data-none])')] as HTMLButtonElement[];
const optionKeys = () => optionButtons().map((b) => b.getAttribute('data-key'));
const confirmButton = () => app().querySelector('.answer-bar button.confirm') as HTMLButtonElement | null;
const confirmThis = () => [...app().querySelectorAll('button')].find((b) => b.textContent === CONFIRM_THIS);
const hasChat = () => app().querySelector('article.sheet[data-screen="chat"]') !== null;
const CHAT = (id: string) => '#/chat/' + encodeURIComponent(id);

/** Selects by pressing the control or an option button, after the guard. The next press waits out the guard again. */
async function pick(b: Element | null | undefined) {
  await advance(600);
  press(b);
  await advance(0);
  await advance(600);
}
/** A tap card's Confirm. */
async function confirmTapCard() {
  const b = confirmButton();
  expect(b, 'Confirm').toBeTruthy();
  expect(b!.disabled).toBe(false);
  press(b);
  await advance(0);
  await advance(0);
}
/** Settles on the next hashchange after the confirm screen's Confirm this answer was pressed. @type {Promise<void>} */
let chatChanged: Promise<void> = Promise.resolve();
/** A confirm card's Confirm… to the confirm screen, then Confirm this answer. Gives the screen's text. */
async function confirmThroughScreen(itemId: string, key: string) {
  const b = confirmButton();
  expect(b, 'Confirm…').toBeTruthy();
  // Named by its selection, with the "…" of a card that asks again.
  expect(b!.textContent).toBe(`Confirm “${NONE}”…`);
  expect(b!.textContent!.endsWith(CONFIRM_MORE.slice(-1))).toBe(true);
  const changed = hashChanged();
  press(b);
  await changed;
  await advance(0);
  expect(location.hash).toBe('#/confirm/' + encodeURIComponent(itemId) + '/' + key);
  const screenText = app().querySelector('[data-screen="confirm"]')?.textContent ?? '';
  await advance(600);
  // The hashchange of the chat, if one follows the confirmation.
  chatChanged = hashChanged();
  press(confirmThis());
  await advance(0);
  await advance(0);
  return screenText;
}

describe('the control is drawn', () => {
  it.each([
    ['the item sheet', '#/item/' + TAP],
    ['the run card', '#/run/' + TAP],
  ])('on a tap card, %s, under the options, with the NONE option left out of the list', async (_name, hash) => {
    await start();
    await go(hash);
    const c = control();
    expect(c, 'the control').toBeTruthy();
    expect(c!.tagName).toBe('BUTTON');
    expect(c!.getAttribute('type')).toBe('button');
    expect(c!.textContent).toBe(NONE);
    expect(c!.getAttribute('data-none')).toBe('true');
    expect(c!.getAttribute('data-key')).toBe(NONE_KEY[TAP]);
    expect(c!.disabled).toBe(false);
    expect(c!.getAttribute('aria-pressed')).toBe('false');
    // Inside the options box, after the last option.
    const box = app().querySelector('.options')!;
    expect(box.contains(c)).toBe(true);
    expect(c!.compareDocumentPosition(optionButtons().at(-1)!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    // The options list has no button for the NONE key but the control itself.
    expect(optionKeys()).toEqual(['proposed', 'option-1']);
    expect(app().querySelectorAll(`[data-key="${NONE_KEY[TAP]}"]`)).toHaveLength(1);
    expect(box.textContent).toContain(NONE);
  });

  it('on a confirm card too', async () => {
    await start({ ids: [CONFIRM] });
    await go('#/item/' + CONFIRM);
    expect(control()?.getAttribute('data-key')).toBe(NONE_KEY[CONFIRM]);
    expect(optionKeys()).toEqual(['proposed', 'option-1', 'option-2', 'option-3']);
  });

  it('is redrawn with the options: it stays after a selection of another option', async () => {
    await start();
    await go('#/item/' + TAP);
    await pick(app().querySelector('[data-key="option-1"]'));
    expect(control()).toBeTruthy();
    expect(control()!.getAttribute('aria-pressed')).toBe('false');
    expect(control()!.classList.contains('selected')).toBe(false);
  });
});

describe('the control is not drawn: every option is ordinary', () => {
  it.each([
    ['offersNone is missing', { offersNone: false }, true, NONE],
    ['the last option text differs', { last: 'None of these.' }, true, 'None of these.'],
    ['vocab.noneOption is missing', { vocab: false }, true, NONE],
    ['chat is off', {}, false, NONE],
  ] as [string, Variant, boolean, string][])('%s', async (_name, v, chat, lastText) => {
    await start({ d: display(v), chat });
    for (const hash of ['#/item/' + TAP, '#/run/' + TAP]) {
      await go(hash);
      expect(control(), hash).toBeNull();
      expect(app().querySelector('[data-none]')).toBeNull();
      // The last option is a button like the others, and nothing is hidden.
      expect(optionKeys()).toEqual(['proposed', 'option-1', 'option-2']);
      const last = app().querySelector('.options [data-key="option-2"]')!;
      expect(last.tagName).toBe('BUTTON');
      expect(last.textContent).toContain(lastText);
    }
  });

  it('a session card shows its options as plain text and no control', async () => {
    await start();
    await go('#/item/' + SESSION);
    expect(control()).toBeNull();
    expect(app().querySelector('[data-none]')).toBeNull();
    const texts = [...app().querySelectorAll('.options .option')].map((e) => e.textContent);
    expect(texts.some((t) => t!.includes(NONE))).toBe(true);
    expect(app().querySelector('.options button')).toBeNull();
  });
});

describe('a tap on the control', () => {
  it('selects the NONE key, shown selected, and sends what the same option sends', async () => {
    await start();
    await go('#/item/' + TAP);
    await pick(control());
    expect(control()!.getAttribute('aria-pressed')).toBe('true');
    expect(control()!.classList.contains('selected')).toBe(true);
    // The other options are not selected.
    expect(optionButtons().map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false']);
    await confirmTapCard();
    expect(sent).toHaveLength(1);
    const viaControl = sent[0];
    expect(viaControl.key).toBe(NONE_KEY[TAP]);
    expect(viaControl.item).toBe(TAP);
    expect(viaControl.answer.offers[NONE_KEY[TAP]]).toMatchObject({ choice: 'option', text: NONE });
    // The twin: the same key as an ordinary option on a card that draws no control (the last text differs, so the same slot).
    await teardown();
    await setup();
    await start({ d: display({ offersNone: false }) });
    await go('#/item/' + TAP);
    expect(control()).toBeNull();
    await pick(app().querySelector(`[data-key="${NONE_KEY[TAP]}"]`));
    await confirmTapCard();
    expect(sent).toHaveLength(1);
    expect(viaControl).toEqual(sent[0]);
    // An ordinary option opens no chat.
    expect(location.hash).toBe('#/item/' + TAP);
    expect(hasChat()).toBe(false);
  });

  it('a second tap on another option moves the selection off the control', async () => {
    await start();
    await go('#/item/' + TAP);
    await pick(control());
    await pick(app().querySelector('[data-key="option-1"]'));
    expect(control()!.getAttribute('aria-pressed')).toBe('false');
    expect(app().querySelector('[data-key="option-1"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('while a tap is in flight the control is disabled with the options', async () => {
    let release!: (v: unknown) => void;
    const pending = new Promise((resolve) => (release = resolve));
    await start({ results: [pending] });
    await go('#/item/' + TAP);
    expect(control()!.disabled).toBe(false);
    await pick(control());
    press(confirmButton());
    await advance(0);
    expect(sent).toHaveLength(1);
    expect(control()).toBeTruthy();
    expect(control()!.disabled).toBe(true);
    expect(optionButtons().every((b) => b.disabled)).toBe(true);
    release({ ok: true });
    await advance(0);
  });

  it('is dead inside the tap guard, as an option is', async () => {
    await start();
    await go('#/item/' + TAP);
    expect(control()).toBeTruthy();
    // No wait: the guard of the card's first draw is still running.
    press(control());
    await advance(0);
    expect(control()!.getAttribute('aria-pressed')).toBe('false');
  });
});

describe('the chat opens after the answer is given', () => {
  it('tap kind, item sheet: the chat sheet opens on the item', async () => {
    await start();
    await go('#/item/' + TAP);
    await pick(control());
    const changed = hashChanged();
    await confirmTapCard();
    expect(sent.map((s) => s.key)).toEqual([NONE_KEY[TAP]]);
    expect(location.hash).toBe(CHAT(TAP));
    await changed;
    await advance(0);
    expect(app().querySelector(`article.sheet[data-screen="chat"][data-item="${TAP}"]`)).not.toBeNull();
  });

  it('tap kind, run card: the chat opens instead of the next card', async () => {
    await start();
    await go('#/run/' + TAP);
    await pick(control());
    const changed = hashChanged();
    await confirmTapCard();
    expect(sent.map((s) => s.key)).toEqual([NONE_KEY[TAP]]);
    expect(location.hash).toBe(CHAT(TAP));
    await changed;
    await advance(0);
    expect(app().querySelector(`article.sheet[data-screen="chat"][data-item="${TAP}"]`)).not.toBeNull();
  });

  it('tap kind with Undo off (wait 0): sent at once, and the chat opens', async () => {
    await start({ undoWait: 0 });
    await go('#/item/' + TAP);
    await pick(control());
    await confirmTapCard();
    expect(sent.map((s) => s.key)).toEqual([NONE_KEY[TAP]]);
    expect(location.hash).toBe(CHAT(TAP));
  });

  it.each([
    ['the item sheet', '#/item/' + CONFIRM],
    ['the run card', '#/run/' + CONFIRM],
  ])('confirm kind, %s: through the confirm screen, the chat opens once the confirmation is done', async (_name, hash) => {
    await start({ ids: [CONFIRM] });
    await go(hash);
    await pick(control());
    expect(control()!.getAttribute('aria-pressed')).toBe('true');
    const screenText = await confirmThroughScreen(CONFIRM, NONE_KEY[CONFIRM]);
    expect(screenText).toContain(NONE);
    expect(sent.map((s) => s.key)).toEqual([NONE_KEY[CONFIRM]]);
    expect(location.hash).toBe(CHAT(CONFIRM));
    await chatChanged;
    await advance(0);
    expect(app().querySelector(`article.sheet[data-screen="chat"][data-item="${CONFIRM}"]`)).not.toBeNull();
  });

  it('confirm kind, closing the chat: nothing offers a live Confirm that would send again', async () => {
    await start({ ids: [CONFIRM], hold: true });
    await go('#/item/' + CONFIRM);
    await pick(control());
    await confirmThroughScreen(CONFIRM, NONE_KEY[CONFIRM]);
    expect(location.hash).toBe(CHAT(CONFIRM));
    await chatChanged;
    await advance(0);
    const sheet = app().querySelector(`article.sheet[data-screen="chat"][data-item="${CONFIRM}"]`);
    expect(sheet, 'the chat sheet').not.toBeNull();
    const close = sheet!.querySelector('a.close') as HTMLAnchorElement | null;
    expect(close, 'Close').toBeTruthy();
    const back = close!.getAttribute('href')!;
    await advance(600);
    await go(back);
    await advance(600);
    expect(location.hash).toBe(back);
    expect(hasChat()).toBe(false);
    // No Confirm of any kind that is live.
    expect(confirmThis()).toBeUndefined();
    const c = confirmButton();
    expect(c === null || c.disabled).toBe(true);
    expect(net.calls.filter((x) => x.url === '/api/answers')).toHaveLength(1);
  });

  it('confirm kind: the chat does not open before the confirmation', async () => {
    await start({ ids: [CONFIRM] });
    await go('#/item/' + CONFIRM);
    await pick(control());
    expect(location.hash).toBe('#/item/' + CONFIRM);
    expect(sent).toEqual([]);
  });

  it.each([
    ['a refusal', { error: 'refused' }],
    ['a failed give', new Error('down')],
    ['a busy answer', { busy: true }],
  ])('%s: no chat opens, on either kind', async (_name, result) => {
    for (const [id, hash] of [
      [TAP, '#/item/' + TAP],
      [TAP, '#/run/' + TAP],
    ] as const) {
      await teardown();
      await setup();
      await start({ results: [result, result], ids: [id, id] });
      await go(hash);
      await pick(control());
      await confirmTapCard();
      await advance(1_000);
      expect(sent.length).toBeGreaterThan(0);
      expect(location.hash).toBe(hash);
      expect(hasChat()).toBe(false);
    }
    await teardown();
    await setup();
    await start({ results: [result, result], ids: [CONFIRM, CONFIRM] });
    await go('#/item/' + CONFIRM);
    await pick(control());
    await confirmThroughScreen(CONFIRM, NONE_KEY[CONFIRM]);
    await advance(1_000);
    expect(location.hash).not.toBe(CHAT(CONFIRM));
    expect(hasChat()).toBe(false);
  });

  it('an ordinary option behaves as before: the sheet stays, the run moves on, no chat', async () => {
    await start({ ids: [TAP, TAP] });
    await go('#/item/' + TAP);
    expect(control()).toBeTruthy();
    await pick(app().querySelector('[data-key="option-1"]'));
    expect(control()!.getAttribute('aria-pressed')).toBe('false');
    await confirmTapCard();
    expect(sent.map((s) => s.key)).toEqual(['option-1']);
    expect(location.hash).toBe('#/item/' + TAP);
    expect(hasChat()).toBe(false);
    await teardown();
    await setup();
    await start();
    await go('#/run/' + TAP);
    expect(control()).toBeTruthy();
    await pick(app().querySelector('[data-key="proposed"]'));
    await confirmTapCard();
    expect(sent.map((s) => s.key)).toEqual(['proposed']);
    expect(location.hash).toBe('#/run/' + SESSION);
  });
});

describe('the hold and Undo', () => {
  it('the strip names "None of these"', async () => {
    await start({ hold: true });
    await go('#/item/' + TAP);
    await pick(control());
    // The chat's draw rides on its hashchange: wait for that, not only for the hash.
    const toChat = hashChanged();
    await confirmTapCard();
    await toChat;
    await advance(1_000);
    expect(location.hash).toBe(CHAT(TAP));
    expect(hasChat()).toBe(true);
    expect(strips()).toHaveLength(1);
    const words = strips()[0]!.querySelector('.held-seconds')!.textContent!;
    expect(words).toMatch(/^Sending "None of these"( for ".*")? in \d+ s$/);
    // Confirm sends at once, so the site holds it for its minute.
    expect(heldEntriesForTests().map((e) => [e.item, e.state])).toEqual([[TAP, 'atSite']]);
  });

  it('Undo within the hold leaves the item open and answerable, with no Being-reworked state', async () => {
    await start({ hold: true });
    await go('#/item/' + TAP);
    await pick(control());
    const toChat = hashChanged();
    await confirmTapCard();
    await toChat;
    await advance(1_000);
    expect(location.hash).toBe(CHAT(TAP));
    expect(hasChat()).toBe(true);
    expect(app().textContent).not.toContain('Being reworked');
    const undo = [...strips()[0]!.querySelectorAll('button')].find((b) => b.textContent === 'Undo');
    press(undo);
    await advance(0);
    expect(heldEntriesForTests().map((e) => [e.item, e.state])).toEqual([[TAP, 'undone']]);
    await go('#/item/' + TAP);
    await advance(600);
    expect(control(), 'the control after Undo').toBeTruthy();
    expect(control()!.disabled).toBe(false);
    expect(optionButtons().every((b) => !b.disabled)).toBe(true);
    expect(confirmButton()).toBeTruthy();
    expect(app().textContent).not.toContain('Being reworked');
    expect(app().querySelector('.options')).not.toBeNull();
  });
});

describe('card.css', () => {
  it('styles the control: a rule on [data-none] with a 44 px minimum height', () => {
    const css = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8');
    const rules = [...css.matchAll(/([^{}]*\[data-none[^{}]*)\{([^}]*)\}/g)];
    expect(rules.length).toBeGreaterThan(0);
    const heights = rules.map((r) => /min-height:\s*(\d+)px/.exec(r[2]!)).filter((m) => m !== null).map((m) => Number(m![1]));
    expect(heights.some((n) => n >= 44)).toBe(true);
    for (const r of rules) {
      expect(r[2]).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|url\(|@import|line-clamp|text-overflow|max-height/);
    }
  });

  it('a selected control has the ring of a selected option, and the proposal loses its own ring', async () => {
    await start();
    await go('#/item/' + TAP);
    await pick(control());
    expect(control()!.classList.contains('selected')).toBe(true);
    const css = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8');
    const rule = (selector: string) => {
      const at = css.indexOf(selector + ' {');
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf('}', at));
    };
    expect(rule('button[data-none].selected')).toContain('box-shadow: inset 0 0 0 3px var(--text)');
    expect(rule('button[data-none].selected')).toContain('border-radius: 16px');
    expect(css).toContain('.options:has(button[data-none].selected) .option.recommended:not(.selected) { box-shadow: none; }');
    expect(rule('button[data-none] .selected-mark')).toContain('font-weight: 700');
    expect(rule('button[data-none] .selected-mark')).toContain('flex: none');
  });

  it('is quiet and disables as .role-text does: weight 400, no rule of its own for :disabled', () => {
    const css = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8');
    expect(css).not.toContain('button[data-none]:disabled');
    const base = css.slice(css.indexOf('button[data-none] {'), css.indexOf('}', css.indexOf('button[data-none] {')));
    expect(base).toContain('font-weight: 400');
  });

  it('takes its muted colour from its own rule, never from .tone-neutral, which the dark .role-text line would beat', async () => {
    await start();
    await go('#/item/' + TAP);
    expect(control()!.classList.contains('role-text')).toBe(true);
    expect(control()!.classList.contains('tone-neutral')).toBe(false);
    const css = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8');
    const base = css.slice(css.indexOf('button[data-none] {'), css.indexOf('}', css.indexOf('button[data-none] {')));
    expect(base).toContain('color: var(--muted)');
  });
});
