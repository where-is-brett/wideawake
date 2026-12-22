// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Display, Reworked } from '../../format/display.ts';
import { h } from '../public/app/h.js';
import { renderChat, resetChatState, allKeptText } from '../public/app/view-chat.js';
import { chatModel } from '../public/app/model.js';
import { resetPageMemory } from '../public/app/view-item.js';
import { load } from '../public/app/router.js';

const NOW = new Date(2026, 11, 3, 15, 0, 0);
const EARLIER = 'Earlier version';
const THIS = 'This version';
const RACE_LINE = 'A new version of this question is up.';
const RACE_BUTTON = 'Send to the new version';
const GONE_LINE = 'This decision is no longer waiting, so your message was not sent. Copy it if you want to keep it.';

const Y = 'v2-confirm';
const entry = (id: string, over: Partial<Reworked> = {}): Reworked => ({
  id,
  group: 'alpha',
  text: `Old question of ${id}?`,
  day: '2026-12-01',
  replaces: null,
  replacedBy: null,
  ...over,
});
/** The v2 example with entries added, and `replaces` set on the named items. */
const withReworked = (reworked: Reworked[], replaces: Record<string, string> = {}): Display => {
  const d = structuredClone(exampleDisplayV2) as Display;
  d.reworked = reworked;
  d.items = d.items.map((i) => (replaces[i.id] === undefined ? i : { ...i, replaces: replaces[i.id]! }));
  return d;
};
/** Chain W -> X -> item Y. */
const chain = () =>
  withReworked(
    [entry('w-old', { replacedBy: 'x-old' }), entry('x-old', { replaces: 'w-old', replacedBy: Y })],
    { [Y]: 'x-old' },
  );
/** X is Being reworked, with no head yet. */
const beingReworked = () => withReworked([entry('x-open')]);
/** X is Replaced by the live item Y. */
const replacedByY = () => withReworked([entry('x-open', { replacedBy: Y })], { [Y]: 'x-open' });
/** Chain W -> X, X Being reworked. */
const beingWithPast = () =>
  withReworked([entry('w-old', { replacedBy: 'x-open' }), entry('x-open', { replaces: 'w-old' })]);

const msg = (id: number, item: string, from: string, textIn: string, day: number, hh: number) => ({
  id: 'm-' + id,
  item,
  from,
  text: textIn,
  at: new Date(2026, 11, day, hh, 0, 0).toISOString(),
  pickedUpAt: null,
});
const thread = (...messages: ReturnType<typeof msg>[]) => ({ settledAt: null, messages });
const state = (display: Display, chats: Record<string, unknown> = {}) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats,
});
const text = (n: Element) => n.textContent ?? '';
const fakeAct = (impl?: (id: string, t: string) => Promise<unknown>) => {
  const calls: [string, string][] = [];
  const act = {
    hold: async () => ({ ok: true }),
    lift: async () => ({ ok: true }),
    send: async (id: string, t: string) => {
      calls.push([id, t]);
      return impl ? impl(id, t) : { ok: true };
    },
  };
  return { act: act as any, calls };
};
const draw = (st: unknown, id: string | null, act: any = fakeAct().act) => renderChat(st as any, id, NOW, act);
const type = (el: HTMLTextAreaElement, value: string) => {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
const dividers = (root: Element) => [...root.querySelectorAll('*')].filter((e) => e.children.length === 0 && [EARLIER, THIS].includes(text(e)));
const dividerTexts = (root: Element) => dividers(root).map(text);

const tick = () => new Promise((r) => setTimeout(r, 0));
const app = () => document.getElementById('app')!;
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const routerState = (display: unknown) => ({
  me: { label: 'Me', owner: true },
  chat: true,
  display,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [],
  previousVisit: null,
  chats: {},
});
const buttonNamed = (name: string) => [...app().querySelectorAll('button')].find((b) => text(b).trim() === name) as HTMLButtonElement | undefined;

/** The text is visible to him: a textarea holding exactly it, or a non-editable element whose text is exactly it. */
const keptShown = (value: string) =>
  [...app().querySelectorAll('textarea')].some((t) => (t as HTMLTextAreaElement).value === value) ||
  [...app().querySelectorAll('*')].some((e) => e.tagName !== 'TEXTAREA' && e.children.length === 0 && text(e) === value);

/** Moves Date.now past the tap guard, as if the sheet had been drawn a while ago. */
const pastGuard = () => {
  const t = Date.now() + 1000;
  vi.spyOn(Date, 'now').mockReturnValue(t);
};
const FAILED_LINE = "Not sent: couldn't reach the dashboard. Your message is still here. Try again.";
const SIGNIN_LINE = 'Your sign-in has ended, so this message was not sent. Copy it before you reload.';
const cssText = () => readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const ruleBodies = (css: string, selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector)).map((m) => m[2]!);

afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  resetChatState();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});

describe('a new version carries the earlier threads', () => {
  const chats = {
    'w-old': thread(msg(1, 'w-old', 'Me', 'oldest words', 1, 9)),
    'x-old': thread(msg(2, 'x-old', 'Me', 'middle words', 2, 9)),
    [Y]: thread(msg(3, Y, 'Me', 'live words', 3, 9)),
    'unrelated-thread': thread(msg(4, 'unrelated-thread', 'Me', 'stray words nobody should see', 3, 10)),
  };

  it('draws the chain oldest first under Earlier version, then This version and the live thread, and no other thread', () => {
    const root = draw(state(chain(), chats), Y);
    expect(dividerTexts(root)).toEqual([EARLIER, EARLIER, THIS]);
    const t = text(root);
    expect(t.indexOf('oldest words')).toBeGreaterThan(-1);
    expect(t.indexOf('oldest words')).toBeLessThan(t.indexOf('middle words'));
    expect(t.indexOf('middle words')).toBeLessThan(t.indexOf('live words'));
    const lastDivider = dividers(root)[2]!;
    const live = [...root.querySelectorAll('.bubble')].find((b) => text(b).includes('live words'))!;
    expect(lastDivider.compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const middle = [...root.querySelectorAll('.bubble')].find((b) => text(b).includes('middle words'))!;
    expect(lastDivider.compareDocumentPosition(middle) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(t).not.toContain('stray words');
  });

  it('puts each earlier block under its own Earlier version divider, read-only with no receipts', () => {
    const root = draw(state(chain(), chats), Y);
    const [first, second, thisOne] = dividers(root) as Element[];
    const pos = (a: Element, b: Element) => a.compareDocumentPosition(b);
    const oldest = [...root.querySelectorAll('.bubble')].find((b) => text(b).includes('oldest words'))!;
    const middle = [...root.querySelectorAll('.bubble')].find((b) => text(b).includes('middle words'))!;
    expect(pos(first!, oldest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pos(oldest, second!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pos(second!, middle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pos(middle, thisOne!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // No receipt line sits between the first divider and This version.
    const receipts = [...root.querySelectorAll('.receipt')];
    for (const r of receipts) expect(pos(thisOne!, r) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('gives the model the earlier threads oldest first, each with its id, question and entries, and an empty block for no messages', () => {
    const m: any = chatModel(state(chain(), { [Y]: chats[Y] }) as any, Y, NOW);
    expect(m.earlier.map((e: any) => e.id)).toEqual(['w-old', 'x-old']);
    expect(m.earlier[0].question).toBe('Old question of w-old?');
    expect(m.earlier[0].entries).toEqual([]);
    expect(m.readOnly).toBe(false);
    const full: any = chatModel(state(chain(), chats) as any, Y, NOW);
    expect(full.earlier[0].entries.length).toBe(1);
    expect(full.earlier[1].entries.length).toBe(1);
  });

  it('posts the composer to the new version item id', async () => {
    const f = fakeAct();
    const root = draw(state(chain(), chats), Y, f.act);
    document.body.append(root);
    type(root.querySelector('textarea')!, 'for the new one');
    (root.querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    expect(f.calls).toEqual([[Y, 'for the new one']]);
  });
});

describe('a sheet with no chain', () => {
  it('looks exactly as today: no dividers, the same composer, the same markup as the same state without reworked', () => {
    const plain = structuredClone(exampleDisplayV2) as Display;
    const withEmpty = structuredClone(exampleDisplayV2) as Display;
    withEmpty.reworked = [entry('x-elsewhere'), entry('x-elsewhere-2', { group: 'beta' })];
    const chats = { [Y]: thread(msg(3, Y, 'Me', 'live words', 3, 9)) };
    const a = draw(state(plain, chats), Y);
    const b = draw(state(withEmpty, chats), Y);
    expect(dividerTexts(b)).toEqual([]);
    expect(text(b)).not.toContain(EARLIER);
    expect(text(b)).not.toContain(THIS);
    expect(b.querySelector('textarea')).not.toBeNull();
    expect(b.querySelector('button.send')).not.toBeNull();
    expect(b.outerHTML).toBe(a.outerHTML);
  });
});

describe('a sheet of a question being reworked', () => {
  it('has the composer and posts to its own id, and draws its own predecessors under Earlier version', async () => {
    const chats = {
      'w-old': thread(msg(1, 'w-old', 'Me', 'past words', 1, 9)),
      'x-open': thread(msg(2, 'x-open', 'Me', 'own words', 2, 9)),
      stray: thread(msg(3, 'stray', 'Me', 'stray words', 2, 10)),
    };
    const f = fakeAct();
    const root = draw(state(beingWithPast(), chats), 'x-open', f.act);
    document.body.append(root);
    expect(root.querySelector('textarea')).not.toBeNull();
    expect(dividerTexts(root)).toEqual([EARLIER, THIS]);
    expect(text(root)).toContain('past words');
    expect(text(root)).toContain('own words');
    expect(text(root)).not.toContain('stray words');
    expect(text(root)).toContain('Old question of x-open?');
    type(root.querySelector('textarea')!, 'steer');
    (root.querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    expect(f.calls).toEqual([['x-open', 'steer']]);
  });

  it('is a model of kind reworked with no read-only flag and itself as head', () => {
    const m: any = chatModel(state(beingReworked()) as any, 'x-open', NOW);
    expect(m.kind).toBe('reworked');
    expect(m.readOnly).toBe(false);
    expect(m.headId).toBe('x-open');
    expect(m.tap).toBe(false);
    expect(m.earlier).toEqual([]);
  });
});

describe('a sheet of a replaced question', () => {
  it('has no composer, no textarea and no Send, and shows its thread under This version after its earlier block', () => {
    const display = withReworked([
      entry('w-old', { replacedBy: 'x-old' }),
      entry('x-old', { replaces: 'w-old', replacedBy: Y }),
    ], { [Y]: 'x-old' });
    const chats = {
      'w-old': thread(msg(1, 'w-old', 'Me', 'past words', 1, 9)),
      'x-old': thread(msg(2, 'x-old', 'Me', 'own words', 2, 9)),
    };
    const root = draw(state(display, chats), 'x-old');
    expect(root.querySelector('textarea')).toBeNull();
    expect(root.querySelector('button.send')).toBeNull();
    expect(root.querySelector('.composer')).toBeNull();
    expect(text(root)).toContain('own words');
    expect(text(root)).toContain('past words');
    expect(dividerTexts(root)).toEqual([EARLIER, THIS]);
    const m: any = chatModel(state(display, chats) as any, 'x-old', NOW);
    expect(m.kind).toBe('replaced');
    expect(m.readOnly).toBe(true);
    expect(m.headId).toBe(Y);
    expect(m.question).toBe('Old question of x-old?');
  });

  it('shows no extra line of its own when reached from the group row', () => {
    const root = draw(state(replacedByY()), 'x-open');
    expect(text(root)).not.toContain(RACE_LINE);
    expect(root.querySelector('textarea')).toBeNull();
  });
});

describe('a send that loses the race to a new version', () => {
  const failing404 = (display: () => unknown, onPost: (url: string, init: any) => void) => async (url: string, init: any) => {
    if (init?.method === 'POST' && url.startsWith('/api/chat/')) {
      onPost(url, init);
      return { ok: false, status: 404, json: async () => ({}) };
    }
    return ok(url === '/api/state' ? routerState(display()) : {});
  };
  const bodyOf = (init: any) => JSON.parse(init.body).text;

  it('branch A: keeps the text, shows the line and the button, sends nothing until the tap, then sends the same text to the head and goes there', async () => {
    let display: unknown = beingReworked();
    const posts: [string, string][] = [];
    let first = true;
    location.hash = '#/chat/x-open';
    const handle = await load(async (url: string, init: any) => {
      if (init?.method === 'POST' && url.startsWith('/api/chat/')) {
        posts.push([decodeURIComponent(url.slice('/api/chat/'.length)), bodyOf(init)]);
        if (first) {
          first = false;
          display = replacedByY();
          return { ok: false, status: 404, json: async () => ({}) };
        }
        display = replacedByY();
        return { ok: true, status: 201, json: async () => ({}) };
      }
      return ok(url === '/api/state' ? routerState(display) : {});
    });
    type(app().querySelector('textarea')!, 'my steer');
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    await tick();
    await tick();
    expect(handle.state()).not.toBeNull();
    expect(posts).toEqual([['x-open', 'my steer']]);
    expect(text(app())).toContain(RACE_LINE);
    expect(text(app())).not.toContain(GONE_LINE);
    expect(keptShown('my steer')).toBe(true);
    expect(app().querySelector('.question')?.textContent ?? text(app())).toContain('Old question of x-open?');
    const button = buttonNamed(RACE_BUTTON);
    expect(button).toBeDefined();
    // Before the tap there is no failure line, and the race line is a polite status.
    expect(app().querySelector('.write-failed')).toBeNull();
    const line = [...app().querySelectorAll('p')].find((p) => text(p) === RACE_LINE)!;
    expect(line.getAttribute('role')).toBe('status');
    // Nothing more is sent without the tap.
    await tick();
    await tick();
    expect(posts.length).toBe(1);

    pastGuard();
    button!.click();
    await tick();
    await tick();
    await tick();
    expect(posts).toEqual([
      ['x-open', 'my steer'],
      [Y, 'my steer'],
    ]);
    expect(location.hash).toBe('#/chat/' + encodeURIComponent(Y));
    await tick();
    expect(allKeptText()).toBe('');
    expect(text(app())).not.toContain(RACE_LINE);
  });

  it('branch A: a double tap on the button sends once', async () => {
    let display: unknown = beingReworked();
    const posts: string[] = [];
    let release: (v: any) => void = () => {};
    let first = true;
    location.hash = '#/chat/x-open';
    await load(async (url: string, init: any) => {
      if (init?.method === 'POST' && url.startsWith('/api/chat/')) {
        posts.push(decodeURIComponent(url.slice('/api/chat/'.length)));
        if (first) {
          first = false;
          display = replacedByY();
          return { ok: false, status: 404, json: async () => ({}) };
        }
        return new Promise((r) => {
          release = r;
        });
      }
      return ok(url === '/api/state' ? routerState(display) : {});
    });
    type(app().querySelector('textarea')!, 'my steer');
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    await tick();
    await tick();
    const button = buttonNamed(RACE_BUTTON)!;
    pastGuard();
    button.click();
    button.click();
    await tick();
    expect(posts).toEqual(['x-open', Y]);
    release({ ok: true, status: 201, json: async () => ({}) });
    await tick();
  });

  it('branch A: when the button send fails, the text is kept and the failure line shows', async () => {
    let display: unknown = beingReworked();
    const posts: string[] = [];
    let first = true;
    location.hash = '#/chat/x-open';
    await load(async (url: string, init: any) => {
      if (init?.method === 'POST' && url.startsWith('/api/chat/')) {
        posts.push(decodeURIComponent(url.slice('/api/chat/'.length)));
        if (first) {
          first = false;
          display = replacedByY();
          return { ok: false, status: 404, json: async () => ({}) };
        }
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return ok(url === '/api/state' ? routerState(display) : {});
    });
    type(app().querySelector('textarea')!, 'keep me');
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    await tick();
    await tick();
    pastGuard();
    buttonNamed(RACE_BUTTON)!.click();
    await tick();
    await tick();
    await tick();
    expect(posts).toEqual(['x-open', Y]);
    expect(keptShown('keep me')).toBe(true);
    expect(text(app().querySelector('.write-failed')!)).toBe(FAILED_LINE);
    expect(location.hash).toBe('#/chat/x-open');
    expect(allKeptText()).toBe('keep me');
  });

  it('branch A: a network failure on the button send keeps the text and shows the failure line too', async () => {
    let display: unknown = beingReworked();
    let first = true;
    location.hash = '#/chat/x-open';
    await load(async (url: string, init: any) => {
      if (init?.method === 'POST' && url.startsWith('/api/chat/')) {
        if (first) {
          first = false;
          display = replacedByY();
          return { ok: false, status: 404, json: async () => ({}) };
        }
        throw new Error('offline');
      }
      return ok(url === '/api/state' ? routerState(display) : {});
    });
    type(app().querySelector('textarea')!, 'keep me too');
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    await tick();
    await tick();
    pastGuard();
    buttonNamed(RACE_BUTTON)!.click();
    await tick();
    await tick();
    await tick();
    expect(keptShown('keep me too')).toBe(true);
    expect(app().querySelector('.write-failed')).not.toBeNull();
    expect(location.hash).toBe('#/chat/x-open');
  });

  it('branch B: with X gone from the refreshed display, draws today\'s state with the gone line and Copy, and no button', async () => {
    let display: unknown = beingReworked();
    const posts: string[] = [];
    location.hash = '#/chat/x-open';
    await load(
      failing404(
        () => display,
        (url) => {
          posts.push(url);
          display = structuredClone(exampleDisplayV2);
        },
      ),
    );
    type(app().querySelector('textarea')!, 'lost text');
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    await tick();
    await tick();
    expect(text(app())).toContain(GONE_LINE);
    expect(app().querySelector('.kept-text')!.textContent).toBe('lost text');
    expect(app().querySelector('button.copy-draft')).not.toBeNull();
    expect(app().querySelector('textarea')).toBeNull();
    expect(buttonNamed(RACE_BUTTON)).toBeUndefined();
    expect(text(app())).not.toContain(RACE_LINE);
    expect(posts.length).toBe(1);
  });

  it('a send from a Being-reworked sheet that succeeds behaves as today: draft cleared, no line, no button', async () => {
    const display = beingReworked();
    const posts: string[] = [];
    location.hash = '#/chat/x-open';
    await load(async (url: string, init: any) => {
      if (init?.method === 'POST' && url.startsWith('/api/chat/')) {
        posts.push(decodeURIComponent(url.slice('/api/chat/'.length)));
        return { ok: true, status: 201, json: async () => ({}) };
      }
      return ok(url === '/api/state' ? routerState(display) : {});
    });
    type(app().querySelector('textarea')!, 'all good');
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    await tick();
    await tick();
    expect(posts).toEqual(['x-open']);
    expect(allKeptText()).toBe('');
    expect(location.hash).toBe('#/chat/x-open');
    expect(app().querySelector('textarea')).not.toBeNull();
    expect(app().querySelector('.write-failed')).toBeNull();
    expect(text(app())).not.toContain(RACE_LINE);
    expect(buttonNamed(RACE_BUTTON)).toBeUndefined();
  });
});

describe('walks are bounded', () => {
  it('draws without throwing when a link leads to a missing id or loops', () => {
    const missing = structuredClone(exampleDisplayV2) as Display;
    missing.reworked = [entry('x-a', { replaces: 'nowhere', replacedBy: Y })];
    missing.items = missing.items.map((i) => (i.id === Y ? { ...i, replaces: 'x-a' } : i));
    const loop = structuredClone(exampleDisplayV2) as Display;
    loop.reworked = [entry('x-a', { replaces: 'x-b', replacedBy: 'x-b' }), entry('x-b', { replaces: 'x-a', replacedBy: 'x-a' })];
    loop.items = loop.items.map((i) => (i.id === Y ? { ...i, replaces: 'x-a' } : i));
    for (const display of [missing, loop]) {
      for (const id of [Y, 'x-a']) {
        expect(() => draw(state(display), id)).not.toThrow();
        expect(() => chatModel(state(display) as any, id, NOW)).not.toThrow();
      }
    }
    // A predecessor missing from reworked: Y replaces an id that is in no entry.
    const gap = structuredClone(exampleDisplayV2) as Display;
    gap.reworked = [];
    gap.items = gap.items.map((i) => (i.id === Y ? { ...i, replaces: 'x-missing' } : i));
    expect(() => draw(state(gap), Y)).not.toThrow();
    expect(() => chatModel(state(gap) as any, Y, NOW)).not.toThrow();
  });
});

describe('earlier blocks', () => {
  const chats = {
    'w-old': thread(msg(1, 'w-old', 'Me', 'oldest words', 1, 9)),
    'x-old': thread(msg(2, 'x-old', 'Me', 'middle words', 2, 9)),
    [Y]: thread(msg(3, Y, 'Me', 'live words', 3, 9)),
  };

  it('draws no old question inside an earlier block, and nothing in a block that can be acted on', () => {
    const root = draw(state(chain(), chats), Y);
    expect(root.querySelector('.earlier-question')).toBeNull();
    expect(text(root)).not.toContain('Old question of w-old?');
    expect(text(root)).not.toContain('Old question of x-old?');
    const blocks = [...root.querySelectorAll('.earlier-block')];
    expect(blocks.length).toBe(2);
    for (const b of blocks) {
      expect(b.querySelectorAll('button, a, textarea, input').length).toBe(0);
      expect(b.querySelector('.receipt')).toBeNull();
    }
  });

  it('dims the earlier bubbles like a settled chat, with no opacity and tokens only, and keeps the labels at full strength', () => {
    const css = cssText();
    const earlier = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => /earlier/.test(m[1]!));
    expect(earlier.length).toBeGreaterThan(0);
    for (const m of earlier) expect(m[2]).not.toMatch(/opacity/);
    expect(css).not.toContain('.earlier-question');
    expect(ruleBodies(css, '.earlier-block .msg.mine .bubble').join(';')).toMatch(/background:\s*var\(--muted\)/);
    expect(ruleBodies(css, '.earlier-block .msg.reply .bubble').join(';')).toMatch(/background:\s*var\(--hair\)/);
    for (const m of earlier) expect(m[2]).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(/);
  });

  it('draws no "This chat is closed" line on a read-only sheet, even when its thread is settled', () => {
    const display = withReworked([entry('x-old', { replacedBy: Y })], { [Y]: 'x-old' });
    const settled = { 'x-old': { settledAt: new Date(2026, 11, 3, 9, 0, 0).toISOString(), messages: [msg(2, 'x-old', 'Me', 'own words', 2, 9)] } };
    const root = draw(state(display, settled), 'x-old');
    expect(text(root)).toContain('own words');
    expect(text(root)).not.toContain('A message you send opens it again');
    expect(root.querySelector('.settled-note')).toBeNull();
  });

  it('gives the model the group page as back for a Replaced and a Being-reworked sheet, the loose group included', () => {
    const d = withReworked([
      entry('r-a', { replacedBy: 'r-b' }),
      entry('r-b', { replaces: 'r-a', group: 'alpha' }),
      entry('r-c', { group: null, replacedBy: 'r-d' }),
      entry('r-d', { group: null, replaces: 'r-c' }),
    ]);
    const back = (id: string) => (chatModel(state(d) as any, id, NOW) as any).back;
    expect(back('r-a')).toBe('#/group/alpha');
    expect(back('r-b')).toBe('#/group/alpha');
    expect(back('r-c')).toBe('#/group/' + encodeURIComponent('#loose'));
    expect(back('r-d')).toBe('#/group/' + encodeURIComponent('#loose'));
  });
});

describe('a read-only sheet', () => {
  it('has the no-composer class, lets go of the composer height, and has a bottom-padding rule for it', () => {
    app().style.setProperty('--composer-h', '120px');
    const root = draw(state(replacedByY()), 'x-open');
    expect(root.classList.contains('no-composer')).toBe(true);
    expect(app().style.getPropertyValue('--composer-h')).toBe('');
    const css = cssText();
    expect(css).toMatch(/\.sheet\.chat\.no-composer \.sheet-body[^{]*\{[^}]*padding-bottom:[^;}]*env\(safe-area-inset-bottom\)/);
  });

  it('keeps an unsent draft on screen when a rebuild replaces X: his text, the line and the button, and nothing sent', () => {
    const open = draw(state(beingReworked()), 'x-open');
    document.body.append(open);
    type(open.querySelector('textarea')!, 'an old unsent draft');
    const f = fakeAct();
    const root = draw(state(replacedByY()), 'x-open', f.act);
    expect(text(root)).toContain(RACE_LINE);
    expect(text(root.querySelector('.kept-text')!)).toBe('an old unsent draft');
    expect([...root.querySelectorAll('button')].map((b) => text(b))).toEqual([RACE_BUTTON]);
    expect(root.querySelector('textarea')).toBeNull();
    expect(f.calls).toEqual([]);
  });

  it('shows no race block for a Replaced sheet with no kept text', () => {
    const root = draw(state(replacedByY()), 'x-open');
    expect(text(root)).not.toContain(RACE_LINE);
    expect(root.querySelector('.race')).toBeNull();
    expect(root.querySelector('.kept-text')).toBeNull();
    expect(root.querySelectorAll('button').length).toBe(0);
  });

  it.each([
    ['reworked', beingReworked],
    ['replaced', replacedByY],
  ])('draws the empty-chat line of a %s sheet without telling him to answer anywhere', (_kind, make) => {
    const root = draw(state(make()), 'x-open');
    expect(text(root)).toContain('No messages yet.');
    expect(text(root)).not.toContain('answer in');
    expect(text(root)).not.toContain('Ask ');
    expect(text(root)).not.toContain('tap an option');
  });

  it('uses the failure-line look for the race line, with its own class only as a hook', () => {
    const css = cssText();
    const body = ruleBodies(css, '.race-line').join(';');
    expect(body).toMatch(/color:\s*var\(--danger\)/);
    expect(body).not.toMatch(/color:\s*var\(--text\)/);
  });
});

describe('the race, at the router', () => {
  const loseRace = async (second: (url: string, init: any) => any, after: () => Display = replacedByY) => {
    let display: unknown = beingReworked();
    const posts: [string, string][] = [];
    let first = true;
    location.hash = '#/chat/x-open';
    await load(async (url: string, init: any) => {
      if (init?.method === 'POST' && url.startsWith('/api/chat/')) {
        posts.push([decodeURIComponent(url.slice('/api/chat/'.length)), JSON.parse(init.body).text]);
        if (first) {
          first = false;
          display = after();
          return { ok: false, status: 404, json: async () => ({}) };
        }
        return second(url, init);
      }
      return ok(url === '/api/state' ? routerState(display) : {});
    });
    type(app().querySelector('textarea')!, 'my steer');
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    await tick();
    await tick();
    return posts;
  };
  const created = { ok: true, status: 201, json: async () => ({}) };

  it('keeps the same button element through the tap, disabled and saying Sending…, so focus stays', async () => {
    let release: (v: any) => void = () => {};
    await loseRace(() => new Promise((r) => (release = r)));
    const button = buttonNamed(RACE_BUTTON)!;
    pastGuard();
    button.click();
    await tick();
    const now = [...app().querySelectorAll('button.race-send')];
    expect(now.length).toBe(1);
    expect(now[0]).toBe(button);
    expect(button.isConnected).toBe(true);
    expect(button.disabled).toBe(true);
    expect(text(button)).toBe('Sending…');
    release(created);
    await tick();
  });

  it('adds the sign-in line and Copy under a refused (403) race send', async () => {
    await loseRace(async () => ({ ok: false, status: 403, json: async () => ({}) }));
    pastGuard();
    buttonNamed(RACE_BUTTON)!.click();
    await tick();
    await tick();
    await tick();
    expect(app().querySelector('.write-failed')).not.toBeNull();
    expect(app().querySelector('.copy-help p')!.textContent).toBe(SIGNIN_LINE);
    expect(app().querySelector('.copy-help button.copy-draft')).not.toBeNull();
    expect(keptShown('my steer')).toBe(true);
  });

  it('ignores a tap on the button within the tap guard of its being drawn', async () => {
    const posts = await loseRace(async () => created);
    buttonNamed(RACE_BUTTON)!.click();
    await tick();
    await tick();
    expect(posts.length).toBe(1);
    pastGuard();
    buttonNamed(RACE_BUTTON)!.click();
    await tick();
    await tick();
    await tick();
    expect(posts.map((p) => p[0])).toEqual(['x-open', Y]);
  });

  it('goes to the new version only while he is still on that chat', async () => {
    let release: (v: any) => void = () => {};
    await loseRace(() => new Promise((r) => (release = r)));
    pastGuard();
    buttonNamed(RACE_BUTTON)!.click();
    await tick();
    location.hash = '#/';
    await tick();
    release(created);
    await tick();
    await tick();
    await tick();
    expect(location.hash).toBe('#/');
  });

  it('sends to the item at the end of a two-step walk X -> Z -> item', async () => {
    const twoStep = () =>
      withReworked(
        [entry('x-open', { replacedBy: 'z-mid' }), entry('z-mid', { replaces: 'x-open', replacedBy: Y })],
        { [Y]: 'z-mid' },
      );
    const m: any = chatModel(state(twoStep()) as any, 'x-open', NOW);
    expect(m.headId).toBe(Y);
    const posts = await loseRace(async () => created, twoStep);
    pastGuard();
    buttonNamed(RACE_BUTTON)!.click();
    await tick();
    await tick();
    await tick();
    expect(posts).toEqual([
      ['x-open', 'my steer'],
      [Y, 'my steer'],
    ]);
    expect(location.hash).toBe('#/chat/' + encodeURIComponent(Y));
  });
});

describe('last fix: the race block follows the composer rule, 1 to 2000 trimmed characters', () => {
  const typeIntoOpen = (value: string) => {
    const open = draw(state(beingReworked()), 'x-open');
    document.body.append(open);
    type(open.querySelector('textarea')!, value);
  };

  it('draws no race block for a whitespace-only draft after a rebuild, and the read-only thread shows', () => {
    typeIntoOpen('   \n  ');
    const f = fakeAct();
    const root = draw(state(replacedByY()), 'x-open', f.act);
    expect(root.querySelector('.race')).toBeNull();
    expect(root.querySelector('.kept-text')).toBeNull();
    expect(root.querySelectorAll('button').length).toBe(0);
    expect(root.querySelector('textarea')).toBeNull();
    expect(text(root)).toContain('No messages yet.');
    expect(f.calls).toEqual([]);
  });

  it('keeps an over-length draft on screen with Copy and the count, and sends nothing even on a tap attempt', async () => {
    const long = 'x'.repeat(2001);
    typeIntoOpen(long);
    const f = fakeAct();
    const root = draw(state(replacedByY()), 'x-open', f.act);
    document.body.append(root);
    expect(text(root.querySelector('.kept-text')!)).toBe(long);
    expect(root.querySelector('button.copy-draft')).not.toBeNull();
    expect(text(root.querySelector('.race .count')!)).toBe('2001 / 2000');
    pastGuard();
    for (const b of root.querySelectorAll('button.race-send')) {
      expect((b as HTMLButtonElement).disabled).toBe(true);
      (b as HTMLButtonElement).click();
    }
    await tick();
    await tick();
    expect(f.calls).toEqual([]);
  });

  it('still offers the new version for a draft of exactly 2000 characters', () => {
    typeIntoOpen('y'.repeat(2000));
    const root = draw(state(replacedByY()), 'x-open');
    const button = root.querySelector('button.race-send') as HTMLButtonElement;
    expect(button).not.toBeNull();
    expect(button.disabled).toBe(false);
    expect(text(root)).toContain(RACE_LINE);
  });

  it('draws the read-only thread, not the gone card, for a whitespace-only draft on a Replaced X with no head', () => {
    typeIntoOpen(' \t ');
    const headless = withReworked([entry('x-open', { replacedBy: 'x-ghost' })]);
    const root = draw(state(headless), 'x-open');
    expect(text(root)).not.toContain(GONE_LINE);
    expect(root.querySelector('.kept-text')).toBeNull();
    expect(text(root)).toContain('No messages yet.');
    expect(root.querySelector('textarea')).toBeNull();
  });
});

describe('final wave: typed text never vanishes', () => {
  const created = { ok: true, status: 201, json: async () => ({}) };

  it('keeps his text and offers the new version after a send that failed (500) while the rebuild landed', async () => {
    let display: unknown = beingReworked();
    const posts: string[] = [];
    location.hash = '#/chat/x-open';
    const handle = await load(async (url: string, init: any) => {
      if (init?.method === 'POST' && url.startsWith('/api/chat/')) {
        posts.push(decodeURIComponent(url.slice('/api/chat/'.length)));
        display = replacedByY();
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return ok(url === '/api/state' ? routerState(display) : {});
    });
    type(app().querySelector('textarea')!, 'half sent');
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    await tick();
    await handle.refresh();
    await tick();
    expect(text(app())).toContain(RACE_LINE);
    expect(keptShown('half sent')).toBe(true);
    expect(buttonNamed(RACE_BUTTON)).toBeDefined();
    expect(posts).toEqual(['x-open']);
  });

  it('removes the race block when the original send comes back ok after the rebuild, and sends nothing else', async () => {
    let display: unknown = beingReworked();
    const posts: string[] = [];
    let release: (v: any) => void = () => {};
    location.hash = '#/chat/x-open';
    const handle = await load(async (url: string, init: any) => {
      if (init?.method === 'POST' && url.startsWith('/api/chat/')) {
        posts.push(decodeURIComponent(url.slice('/api/chat/'.length)));
        return new Promise((r) => (release = r));
      }
      return ok(url === '/api/state' ? routerState(display) : {});
    });
    type(app().querySelector('textarea')!, 'late but sent');
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    display = replacedByY();
    await handle.refresh();
    await tick();
    expect(text(app())).toContain(RACE_LINE);
    release(created);
    await tick();
    await tick();
    await tick();
    expect(text(app())).not.toContain(RACE_LINE);
    expect(app().querySelector('.race')).toBeNull();
    expect(buttonNamed(RACE_BUTTON)).toBeUndefined();
    expect(posts).toEqual(['x-open']);
  });
});

describe('later cases 2', () => {
  it('dresses his earlier bubbles in dark exactly as a settled chat: one added selector on the dark settled rule in app.css', () => {
    // The slot files hold no prefers-color-scheme; the dark line lives in app.css's dark block.
    const css = cssText();
    expect(css).not.toContain('prefers-color-scheme');
    // Light keeps --muted.
    expect(css).toMatch(/\.earlier-block \.msg\.mine \.bubble\s*\{\s*background:\s*var\(--muted\);\s*\}/);
    const app = readFileSync(process.cwd() + '/site/public/app.css', 'utf8');
    expect(app.split('\n')).toContain('  .sheet.chat.settled .msg.mine .bubble, .earlier-block .msg.mine .bubble { background: #636366; }');
  });

  const namedRefusal = (refused: string) => async () => ({ ok: false, status: 403, json: async () => ({ refused }) });
  const loseThen = async (second: () => Promise<any>) => {
    let display: unknown = beingReworked();
    let first = true;
    location.hash = '#/chat/x-open';
    await load(async (url: string, init: any) => {
      if (init?.method === 'POST' && url.startsWith('/api/chat/')) {
        if (first) {
          first = false;
          display = replacedByY();
          return { ok: false, status: 404, json: async () => ({}) };
        }
        return second();
      }
      return ok(url === '/api/state' ? routerState(display) : {});
    });
    type(app().querySelector('textarea')!, 'my steer');
    (app().querySelector('button.send') as HTMLButtonElement).click();
    await tick();
    await tick();
    await tick();
    pastGuard();
    buttonNamed(RACE_BUTTON)!.click();
    await tick();
    await tick();
    await tick();
  };
  for (const reason of ['origin', 'type']) {
    it(`adds Copy and no sign-in line under a race send refused for ${reason}`, async () => {
      await loseThen(namedRefusal(reason));
      expect(app().querySelector('.write-failed')).not.toBeNull();
      expect(app().querySelector('.copy-help button.copy-draft')).not.toBeNull();
      expect(text(app())).not.toContain(SIGNIN_LINE);
      expect(app().querySelector('.copy-help p.copy-status')).not.toBeNull();
      expect(keptShown('my steer')).toBe(true);
    });
  }

  describe('the Close link on a reworked sheet, from a fresh load straight to the chat', () => {
    const d = () =>
      withReworked([
        entry('r-a', { replacedBy: 'r-b' }),
        entry('r-b', { replaces: 'r-a' }),
        entry('r-c', { group: null, replacedBy: 'r-d' }),
        entry('r-d', { group: null, replaces: 'r-c' }),
      ]);
    for (const [id, href] of [
      ['r-a', '#/group/alpha'],
      ['r-b', '#/group/alpha'],
      ['r-c', '#/group/' + encodeURIComponent('#loose')],
      ['r-d', '#/group/' + encodeURIComponent('#loose')],
    ] as const) {
      it(`${id} closes to ${href}`, async () => {
        expect((chatModel(state(d()) as any, id, NOW) as any).back).toBe(href);
        resetPageMemory();
        location.hash = '#/chat/' + id;
        await load(async (url: string) => ok(url === '/api/state' ? routerState(d()) : {}));
        const close = app().querySelector('a.close') as HTMLAnchorElement;
        expect(close.getAttribute('href')).toBe(href);
      });
    }
  });
});
