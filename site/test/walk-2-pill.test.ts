// @vitest-environment happy-dom
// The pill on an answer held in this page's memory alone: Undo never shrinks below its word or breaks inside it, and the
// lose line takes a line of its own under "Sending in N s · Undo". The rules live in the answers slot's stylesheet.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeIdb } from './fake-idb.ts';
import { MODES, fakeFetch, fakeVisitKey, itemById, signedFor, type Mode } from './fake-hold.ts';
import { h } from '../public/app/h.js';
import { useIdbFactory } from '../public/app/device-key.js';
import { holdAnswer, resetCardLines, resetHoldState, stripNode, useHold } from '../public/app/answer.js';
import { resetCardState } from '../public/app/view-confirm.js';

type Decls = Map<string, string>;

/** The stylesheet's rules, comments dropped, nested at-rule blocks flattened: selector list and declarations. */
function rulesOf(css: string): { selectors: string[]; decls: Decls }[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: { selectors: string[]; decls: Decls }[] = [];
  let head = '';
  const stack: string[] = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '{') {
      stack.push(head.trim());
      head = '';
    } else if (c === '}') {
      const sel = stack.pop() ?? '';
      const body = head;
      head = '';
      if (!sel.startsWith('@') && body.trim() !== '') {
        const decls: Decls = new Map();
        for (const d of body.split(';')) {
          const at = d.indexOf(':');
          if (at > 0) decls.set(d.slice(0, at).trim(), d.slice(at + 1).trim());
        }
        out.push({ selectors: sel.split(',').map((s) => s.trim().replace(/\s+/g, ' ')), decls });
      }
    } else head += c;
  }
  return out;
}

/** The declarations of every rule whose selector list contains this selector exactly, merged in order. */
function declsFor(css: string, selector: string): Decls {
  const merged: Decls = new Map();
  for (const r of rulesOf(css)) {
    if (!r.selectors.includes(selector)) continue;
    for (const [k, v] of r.decls) merged.set(k, v);
  }
  return merged;
}

const ANSWERS_CSS = readFileSync('site/public/app/slots/answers.css', 'utf8');
const HOLD_CSS = readFileSync('site/public/app/slots/hold.css', 'utf8');
const LOSE = 'Closing this page will lose this answer.';

/** No shrink: `flex-shrink: 0`, or a `flex` shorthand that gives 0 for it. */
const noShrink = (d: Decls) => d.get('flex-shrink') === '0' || d.get('flex') === 'none' || /^\S+ 0(\s|$)/.test(d.get('flex') ?? '');

describe('F9: the pill, in the answers stylesheet', () => {
  it('the pill\'s line may wrap, so the lose line can go under the first line', () => {
    expect(declsFor(ANSWERS_CSS, '.hold-strip > p').get('flex-wrap'), '.hold-strip > p flex-wrap').toBe('wrap');
  });

  it('Undo on the pill never shrinks below its word', () => {
    expect(noShrink(declsFor(ANSWERS_CSS, '.hold-strip .held-undo')), '.hold-strip .held-undo does not shrink').toBe(true);
  });

  it('Undo on the pill never breaks inside its word', () => {
    expect(declsFor(ANSWERS_CSS, '.hold-strip .held-undo').get('white-space'), '.hold-strip .held-undo white-space').toBe('nowrap');
  });

  it('the lose line on the pill takes the whole width: a line of its own', () => {
    expect(declsFor(ANSWERS_CSS, '.hold-strip .held-lose').get('flex-basis'), '.hold-strip .held-lose flex-basis').toBe('100%');
  });
});

// M2: while a lose line shows, the page keeps room for a pill two lines taller. Read as golive-pill reads its CSS.
type Rule = { cond: string; selectors: string[]; decls: Map<string, string> };
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const parse = (src: string): Rule[] => {
  const raw = src.replace(/\/\*[\s\S]*?\*\//g, '');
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
const valIn = (rules: Rule[], cond: string, sel: string, prop: string) => {
  let v: string | undefined;
  for (const r of rules) if (r.cond === cond && r.selectors.includes(sel) && r.decls.has(prop)) v = r.decls.get(prop);
  return v;
};
const INSET = 'env(safe-area-inset-bottom)';
/** A px length from CSS (px, calc, max, the bottom inset), with the inset given. */
function lengthPx(css: string | undefined, inset: number): number {
  if (css === undefined) throw new Error('no value');
  const e = css.replaceAll(INSET, `${inset}px`).replace(/(\d+(?:\.\d+)?)px/g, '$1').replaceAll('calc(', '(').replaceAll('max(', 'Math.max(');
  if (!/^[\d\s.+\-*/(),]*$/.test(e.replaceAll('Math.max', ''))) throw new Error('not a length: ' + css);
  return Function(`return (${e});`)() as number;
}
const PHONE = '@media (max-width: 1023px)';
const APP_RULES = parse(readFileSync('site/public/app.css', 'utf8'));
const ANSWERS_RULES = parse(ANSWERS_CSS);
const WITH_STRIP = '#app:has(> .hold-strip)';
const WITH_LOSE = '#app:has(> .hold-strip .held-lose)';
const CHAT_BODY = ' .sheet.chat.answering .sheet-body';
/** Two lines of the lose line's 15 px text at 320 px wide. */
const TWO_LINES = 40;

describe('M2: the page keeps room for a two-line pill while a lose line shows', () => {
  it.each([0, 20, 34, 48])('the strip clearance grows by two lines, at a bottom inset of %i px', (inset) => {
    const base = lengthPx(valIn(APP_RULES, PHONE, WITH_STRIP, '--strip-clear'), inset);
    const mine = valIn(ANSWERS_RULES, PHONE, WITH_LOSE, '--strip-clear');
    expect(mine, `${WITH_LOSE} --strip-clear in the answers stylesheet`).toBeDefined();
    expect(lengthPx(mine, inset), 'clearance with a lose line').toBeGreaterThanOrEqual(base + TWO_LINES);
  });

  it.each([0, 20, 34, 48])('the chat sheet body\'s reserve grows by two lines too, at a bottom inset of %i px', (inset) => {
    const base = lengthPx(valIn(APP_RULES, PHONE, WITH_STRIP + CHAT_BODY, 'padding-bottom'), inset);
    const mine = valIn(ANSWERS_RULES, PHONE, WITH_LOSE + CHAT_BODY, 'padding-bottom');
    expect(mine, `${WITH_LOSE + CHAT_BODY} padding-bottom in the answers stylesheet`).toBeDefined();
    expect(lengthPx(mine, inset), 'chat reserve with a lose line').toBeGreaterThanOrEqual(base + TWO_LINES);
  });
});

let idb: ReturnType<typeof fakeIdb>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-12-02T22:00:00Z'));
  resetHoldState();
  resetCardState();
  resetCardLines();
  idb = fakeIdb();
  useIdbFactory(idb.factory);
  document.head.replaceChildren();
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
});
afterEach(() => {
  resetHoldState();
  useHold(null);
  resetCardState();
  resetCardLines();
  useIdbFactory(null);
  document.head.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each(MODES)('F9: the pill of a memory-only hold, in the page, $mode', (m: Mode) => {
  /** A memory-only hold's pill, in the document, with the hold and answers stylesheets applied. */
  const pill = async () => {
    useHold({ fetcher: fakeFetch().fetcher, visitKey: fakeVisitKey(m), answeringChanged: vi.fn() });
    idb.failNext('put');
    expect(await holdAnswer(signedFor(itemById('v2-tap'), 'proposed', m, 1))).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    const style = document.createElement('style');
    style.textContent = HOLD_CSS + '\n' + ANSWERS_CSS;
    document.head.append(style);
    const node = stripNode() as HTMLElement | null;
    expect(node, 'the pill').not.toBeNull();
    document.getElementById('app')!.prepend(node!);
    return node!;
  };

  it('the lose line is its own element on the pill, a line of its own under the first', async () => {
    const node = await pill();
    const p = node.querySelector(':scope > p')!;
    const lose = [...p.children].find((c) => (c.textContent ?? '').trim() === LOSE) as HTMLElement | undefined;
    expect(lose, 'the lose line is a child of its own on the pill\'s line').toBeTruthy();
    expect(getComputedStyle(lose!).flexBasis, 'the lose line takes the whole width').toBe('100%');
    expect(getComputedStyle(p).flexWrap, 'the line wraps').toBe('wrap');
  });

  it('Undo carries the no-shrink and no-break rules', async () => {
    const node = await pill();
    const undo = [...node.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!;
    expect(undo, 'Undo on the pill').toBeTruthy();
    expect(getComputedStyle(undo).flexShrink, 'Undo does not shrink').toBe('0');
    expect(getComputedStyle(undo).whiteSpace, 'Undo does not break').toBe('nowrap');
  });

  it('the pill says the same words as before', async () => {
    const node = await pill();
    expect(node.textContent).toBe(`Sending "No, email only." in 60 sUndo ${LOSE}`);
  });
});
