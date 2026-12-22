// @vitest-environment happy-dom
// Go-live items 11 and 12: in chat, while answering is on, below 1024 px, the strip is a small pill whose bottom is
// always above the composer's top, measured live into `--composer-h` on #app, with a safe default before the first
// measurement. It fades in and out there, never rises across Send. The composer is back to its own size.
import { readFileSync } from 'node:fs';
import { h } from '../public/app/h.js';
import { renderChat, resetChatState } from '../public/app/view-chat.js';
import { move, realMotion, useMotion } from '../public/app/motion.js';
import { answeringState } from './fake-answering.ts';

const strip = (path: string) => readFileSync(process.cwd() + path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
type Rule = { cond: string; selectors: string[]; decls: Map<string, string> };
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const parse = (raw: string): Rule[] => {
  const out: Rule[] = [];
  const flat = (text: string, cond: string) => {
    for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const decls = new Map<string, string>();
      for (const d of m[2]!.split(/;(?![^(]*\))/)) {
        const i = d.indexOf(':');
        if (i >= 0) decls.set(squash(d.slice(0, i)), squash(d.slice(i + 1)));
      }
      out.push({ cond, selectors: m[1]!.split(/,(?![^(]*\))/).map(squash), decls });
    }
  };
  let top = '';
  for (let i = 0; i < raw.length; ) {
    if (raw.startsWith('@media', i)) {
      flat(top, '');
      top = '';
      const open = raw.indexOf('{', i);
      let depth = 1;
      let j = open + 1;
      while (depth > 0 && j < raw.length) {
        if (raw[j] === '{') depth++;
        else if (raw[j] === '}') depth--;
        j++;
      }
      flat(raw.slice(open + 1, j - 1), squash(raw.slice(i, open)));
      i = j;
    } else top += raw[i++];
  }
  flat(top, '');
  return out;
};
const app = parse(strip('/site/public/app.css'));
const val = (cond: string, sel: string, prop: string) => {
  let v: string | undefined;
  for (const r of app) if (r.cond === cond && r.selectors.includes(sel) && r.decls.has(prop)) v = r.decls.get(prop);
  return v;
};
const INSET = 'env(safe-area-inset-bottom)';
/** A px length from CSS (px, calc, max, env of the bottom inset), with the bottom inset and `--composer-h` given (null: unset). */
function px(css: string | undefined, inset: number, composerH: number | null = null): number {
  if (css === undefined) throw new Error('no value');
  let e = css;
  const at = e.indexOf('var(--composer-h, ');
  if (at >= 0) {
    // The var's own closing bracket, found by depth: its default holds brackets of its own.
    let depth = 0;
    let end = at + 3;
    for (; end < e.length; end++) {
      if (e[end] === '(') depth++;
      else if (e[end] === ')' && --depth === 0) break;
    }
    const dflt = e.slice(at + 'var(--composer-h, '.length, end);
    e = e.slice(0, at) + (composerH === null ? `(${dflt})` : `${composerH}px`) + e.slice(end + 1);
  }
  e = e.replaceAll(INSET, `${inset}px`).replace(/(\d+(?:\.\d+)?)px/g, '$1').replaceAll('calc(', '(').replaceAll('max(', 'Math.max(');
  if (!/^[\d\s.+\-*/(),]*$/.test(e.replaceAll('Math.max', ''))) throw new Error('not a length: ' + css);
  return Function(`return (${e});`)() as number;
}

const PHONE = '@media (max-width: 1023px)';
const PILL = '#app:has(.sheet.chat.answering) > .hold-strip';
const INSETS = [0, 20, 34, 48];

describe('the pill, in CSS', () => {
  it('sits at the right, 16 px in, as wide as its words and never wider than the screen less 32 px', () => {
    expect(val(PHONE, PILL, 'left')).toBe('auto');
    expect(val(PHONE, PILL, 'right')).toBe('16px');
    expect(val(PHONE, PILL, 'max-width')).toBe('calc(100% - 32px)');
    expect(val(PHONE, PILL, 'border-radius')).toBe('22px');
    // Its words wrap at large text sizes; it grows upward from its bottom.
    expect(val(PHONE, `${PILL} > p`, 'flex-wrap')).toBe('wrap');
  });

  it("its bottom is always 8 px above the composer's top, as measured, so the field and Send are never under Undo", () => {
    // The composer is fixed to the bottom, the field and Send inside it, so its top is its height: what is measured.
    expect(val('', '.composer', 'position')).toBe('fixed');
    expect(val('', '.composer', 'bottom')).toBe('0');
    expect(val('@media (min-width: 1024px)', '.composer', 'position')).toBe('static');
    // The pill is fixed too, measured from the same bottom edge.
    expect(val(PHONE, PILL, 'top')).toBeUndefined();
    expect(readFileSync(process.cwd() + '/site/public/app/slots/hold.css', 'utf8')).toMatch(/#app > \.hold-strip \{ position: fixed; left: 0; right: 0; bottom: 0;/);
    // Any height the composer takes: one line, a grown field, a failure line, and 200% text at 320 px (about 260 to 400).
    for (const inset of INSETS) {
      for (const measured of [60, 74, 120, 260, 400]) {
        // The composer is fixed at the bottom, so its top is its measured height above the bottom.
        expect(px(val(PHONE, PILL, 'bottom'), inset, measured), `inset ${inset}, ${measured}`).toBe(measured + 8);
      }
    }
    // The pill has no bottom padding, so Undo's bottom is the pill's; the field and Send sit below the composer's
    // top border and top padding, so Send's rect and Undo's are at least 10 px apart.
    expect(val(PHONE, PILL, 'padding')!.split(' ')[2]).toBe('0');
    const topPad = px(val('', '.composer', 'padding')!.split(' ')[0], 0);
    const border = px(val('', '.composer', 'border-top')!.split(' ')[0], 0);
    expect(8 + topPad + border).toBeGreaterThanOrEqual(10);
  });

  it('before the first measurement the default is safe: never 0, and above a composer with its field at the tallest', () => {
    const base = val('', '.composer', 'padding')!.split(' ');
    // The grid always has its four rows, so three row gaps are always there.
    const rowGap = px(val('', '.composer', 'gap')!.split(' ')[0], 0);
    expect(val('', '.composer', 'grid-template-areas')!.match(/"[^"]*"/g)).toHaveLength(4);
    for (const inset of INSETS) {
      const bottomPad = px(base.slice(2).join(' '), inset);
      // Top padding, the field at its max height, the three row gaps, a line each for the count and a failure
      // (12 px and 13 px text, 20 px a line), bottom padding, the border.
      const tallest = px(base[0], inset) + 140 + 3 * rowGap + 20 + 20 + bottomPad + 1;
      const dflt = px(val(PHONE, PILL, 'bottom'), inset, null) - 8;
      expect(dflt, `inset ${inset}`).toBeGreaterThan(0);
      expect(dflt, `inset ${inset}`).toBeGreaterThanOrEqual(tallest);
    }
    expect(val('', '.composer textarea', 'max-height')).toBe('140px');
  });

  it('the composer is back to its own size: no answering rule pads it', () => {
    expect(app.filter((r) => r.selectors.some((s) => s.includes('.answering') && s.includes('.composer')))).toEqual([]);
  });

  it('while the pill shows, the chat body gains the pill\'s height so the last message scrolls clear of it', () => {
    const off = val(PHONE, '.sheet.chat .sheet-body', 'padding-bottom');
    const on = val(PHONE, '#app:has(> .hold-strip) .sheet.chat.answering .sheet-body', 'padding-bottom');
    for (const inset of INSETS) expect(px(on, inset) - px(off, inset)).toBe(60);
    expect(app.filter((r) => r.selectors.some((s) => s.includes('.sheet.chat.answering .sheet-body') && !s.startsWith('#app:has(> .hold-strip)')))).toEqual([]);
  });

  it('desktop is unchanged: no pill rule from 1024 px up', () => {
    expect(app.filter((r) => !r.cond.includes('max-width: 1023px') && r.selectors.some((s) => s.includes('.answering')))).toEqual([]);
  });
});

describe('the measurement', () => {
  type Cb = (entries: unknown[]) => void;
  let observers: { cb: Cb; seen: Element[]; opts: unknown[]; gone: boolean }[] = [];
  const act = { hold: async () => ({ ok: true }), lift: async () => ({ ok: true }), send: async () => ({ ok: true }) } as any;
  const NOW = new Date('2026-12-03T04:00:00Z');
  beforeEach(() => {
    resetChatState();
    observers = [];
    document.body.innerHTML = '<main id="app"></main>';
    vi.stubGlobal(
      'ResizeObserver',
      class {
        o: { cb: Cb; seen: Element[]; opts: unknown[]; gone: boolean };
        constructor(cb: Cb) {
          this.o = { cb, seen: [], opts: [], gone: false };
          observers.push(this.o);
        }
        observe(el: Element, opts?: unknown) {
          this.o.seen.push(el);
          this.o.opts.push(opts);
        }
        unobserve() {}
        disconnect() {
          this.o.gone = true;
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());
  const appEl = () => document.getElementById('app')!;
  const draw = (over: Record<string, unknown> = {}) => {
    const sheet = renderChat(answeringState({ chat: true, ...over }), 'v2-confirm', NOW, act);
    appEl().append(sheet);
    return sheet;
  };
  const sized = (el: Element, height: number) => vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ height } as DOMRect);

  it("a new draw starts from the safe default; each measurement sets the composer's height on #app", () => {
    appEl().style.setProperty('--composer-h', '33px');
    const sheet = draw();
    expect(appEl().style.getPropertyValue('--composer-h')).toBe('');
    const composer = sheet.querySelector('.composer')!;
    expect(observers).toHaveLength(1);
    expect(observers[0]!.seen).toEqual([composer]);
    // The border box, so a change in padding alone (the bottom inset) is measured too.
    expect(observers[0]!.opts).toEqual([{ box: 'border-box' }]);
    sized(composer, 118.4);
    observers[0]!.cb([]);
    expect(appEl().style.getPropertyValue('--composer-h')).toBe('119px');
    sized(composer, 190);
    observers[0]!.cb([]);
    expect(appEl().style.getPropertyValue('--composer-h')).toBe('190px');
  });

  it('a zero height (not laid out) keeps the last good value; a composer taken out stops the observer', () => {
    const sheet = draw();
    const composer = sheet.querySelector('.composer')!;
    sized(composer, 118.4);
    observers[0]!.cb([]);
    sized(composer, 0);
    observers[0]!.cb([]);
    expect(appEl().style.getPropertyValue('--composer-h')).toBe('119px');
    sheet.remove();
    observers[0]!.cb([]);
    expect(observers[0]!.gone).toBe(true);
  });

  it('with answering off, chat measures nothing and leaves #app alone', () => {
    appEl().style.setProperty('--composer-h', '33px');
    draw({ answering: null });
    expect(observers).toHaveLength(0);
    expect(appEl().style.getPropertyValue('--composer-h')).toBe('33px');
  });

  it('with no ResizeObserver, chat still draws and the default stands', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const sheet = draw();
    expect(sheet.querySelector('.composer')).not.toBeNull();
    expect(appEl().style.getPropertyValue('--composer-h')).toBe('');
  });
});

describe('the pill fades in and out, never rising across Send', () => {
  let calls: { keyframes: any[] }[] = [];
  const realAnimate = Element.prototype.animate;
  beforeEach(() => {
    calls = [];
    Element.prototype.animate = function (keyframes: any) {
      calls.push({ keyframes: Array.isArray(keyframes) ? keyframes : [] });
      const finished = new Promise<void>(() => {});
      return { finished, cancel() {}, finish() {} } as unknown as Animation;
    } as never;
    vi.spyOn(window, 'matchMedia').mockImplementation(((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never);
    vi.stubGlobal('innerWidth', 500);
    document.body.innerHTML = '<main id="app"></main>';
    useMotion(realMotion);
  });
  afterEach(() => {
    useMotion(null);
    Element.prototype.animate = realAnimate;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });
  const keys = (c: { keyframes: any[] }) => Object.keys(c.keyframes[0] ?? {}).filter((k) => k !== 'offset' && k !== 'easing').sort();

  it('with the chat sheet and answering on, the strip fades in and fades out', () => {
    const appEl = document.getElementById('app')!;
    appEl.append(h('article', { class: 'sheet chat answering' }));
    const s = h('div', { class: 'hold-strip' }, 'x');
    appEl.prepend(s);
    move('strip-in', s);
    expect(calls.map(keys)).toEqual([['opacity']]);
    calls = [];
    move('strip-out', s);
    expect(calls.map(keys)).toEqual([['opacity']]);
  });

  it("the pill's leaving copy keeps its shape: the rounded edge, the shadow, its padding, and its words wrapping as they did", () => {
    const appEl = document.getElementById('app')!;
    appEl.append(h('article', { class: 'sheet chat answering' }));
    const line = h('p', {}, 'Sending in 5 s');
    const s = h('div', { class: 'hold-strip' }, line);
    // As the pill rule draws it, from a sheet that reaches only #app's own strip: the layer is outside #app.
    const sheet = document.createElement('style');
    sheet.textContent =
      '#app > .hold-strip { border-radius: 22px; box-shadow: rgba(0, 0, 0, 0.14) 0px 4px 16px; padding-left: 16px; padding-right: 4px; }' +
      ' #app > .hold-strip > p { flex-wrap: wrap; justify-content: flex-end; }';
    document.head.append(sheet);
    appEl.prepend(s);
    expect(getComputedStyle(s).borderRadius).toBe('22px');
    move('strip-out', s);
    const copy = document.querySelector<HTMLElement>('body > .motion-layer > .hold-strip')!;
    expect(copy).not.toBeNull();
    expect(copy.style.borderRadius).toBe('22px');
    expect(copy.style.boxShadow).toBe('rgba(0, 0, 0, 0.14) 0px 4px 16px');
    expect(copy.style.paddingLeft).toBe('16px');
    expect(copy.style.paddingRight).toBe('4px');
    const copyLine = copy.querySelector<HTMLElement>(':scope > p')!;
    expect(copyLine.style.flexWrap).toBe('wrap');
    expect(copyLine.style.justifyContent).toBe('flex-end');
    sheet.remove();
  });

  it('elsewhere under 1024 px it still rises and falls', () => {
    const appEl = document.getElementById('app')!;
    appEl.append(h('article', { class: 'sheet chat' }));
    const s = h('div', { class: 'hold-strip' }, 'x');
    appEl.prepend(s);
    move('strip-in', s);
    expect(calls.map(keys)).toEqual([['transform']]);
  });
});
