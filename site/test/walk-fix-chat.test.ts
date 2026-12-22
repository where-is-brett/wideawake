// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { renderChat, resetChatState } from '../public/app/view-chat.js';
import { placeStrip } from '../public/app/view-held.js';
import { answeringState } from './fake-answering.ts';

// The chat residual: on phone widths, while answering is on, the composer keeps its field and Send above the strip's
// place at all times, so nothing moves when the strip comes or goes; the chat body ends above the composer. With
// answering off, chat is as it was. The CSS is read as text with each rule's @media condition, the later rule winning.

const strip = (path: string) => readFileSync(process.cwd() + path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
type Rule = { cond: string; selectors: string[]; decls: Map<string, string> };
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const parseBody = (body: string) => {
  const decls = new Map<string, string>();
  for (const d of body.split(';')) {
    const i = d.indexOf(':');
    if (i < 0) continue;
    decls.set(squash(d.slice(0, i)), squash(d.slice(i + 1)));
  }
  return decls;
};
const parseFlat = (css: string, cond: string): Rule[] =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ cond, selectors: m[1]!.split(',').map(squash), decls: parseBody(m[2]!) }));
const parse = (raw: string): Rule[] => {
  const rules: Rule[] = [];
  let top = '';
  const flushTop = () => {
    rules.push(...parseFlat(top, ''));
    top = '';
  };
  for (let i = 0; i < raw.length; ) {
    if (raw.startsWith('@media', i)) {
      flushTop();
      const open = raw.indexOf('{', i);
      let depth = 1;
      let j = open + 1;
      while (depth > 0 && j < raw.length) {
        if (raw[j] === '{') depth++;
        else if (raw[j] === '}') depth--;
        j++;
      }
      rules.push(...parseFlat(raw.slice(open + 1, j - 1), squash(raw.slice(i, open))));
      i = j;
    } else {
      top += raw[i];
      i++;
    }
  }
  flushTop();
  return rules;
};
const app = parse(strip('/site/public/app.css'));
const hold = parse(strip('/site/public/app/slots/hold.css'));
const val = (rules: Rule[], cond: string, sel: string, prop: string): string | undefined => {
  let out: string | undefined;
  for (const r of rules) if (r.cond === cond && r.selectors.includes(sel) && r.decls.has(prop)) out = r.decls.get(prop);
  return out;
};

const PHONE = '@media (max-width: 1023px)';
const DESK = '@media (min-width: 1024px)';

describe('walk-fix-chat: the chat sheet says when answering is on', () => {
  beforeEach(() => {
    resetChatState();
    document.body.innerHTML = '<div id="app"></div>';
    placeStrip(null);
  });
  const act = { hold: async () => ({ ok: true }), lift: async () => ({ ok: true }), send: async () => ({ ok: true }) } as any;
  const NOW = new Date('2026-12-03T04:00:00Z');

  it('answering on: the sheet carries `answering`, with or without a strip', () => {
    const st = answeringState({ chat: true });
    const sheet = renderChat(st, 'v2-confirm', NOW, act);
    expect(sheet.classList.contains('chat')).toBe(true);
    expect(sheet.classList.contains('answering')).toBe(true);
    const held = renderChat({ ...st, holds: ['v2-tap'] }, 'v2-confirm', NOW, act);
    expect(held.classList.contains('answering')).toBe(true);
  });

  it('answering off: the sheet is as today, without `answering`', () => {
    // Chat is the owner's alone, so off is answering missing or not an object.
    for (const over of [{ answering: null }, { answering: undefined }, { answering: [] }]) {
      const sheet = renderChat(answeringState({ chat: true, ...over }), 'v2-confirm', NOW, act);
      expect(sheet.className).toBe('sheet chat');
    }
  });

  it('the field keeps focus and its text while the strip comes and goes', () => {
    const sheet = renderChat(answeringState({ chat: true }), 'v2-confirm', NOW, act);
    document.getElementById('app')!.append(sheet);
    const field = sheet.querySelector('textarea') as HTMLTextAreaElement;
    field.value = 'half a thought';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.focus();
    field.setSelectionRange(4, 6);
    const s = document.createElement('div');
    s.className = 'hold-strip';
    placeStrip(s);
    expect(document.getElementById('app')!.firstElementChild).toBe(s);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('half a thought');
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 6]);
    placeStrip(null);
    expect(document.querySelector('.hold-strip')).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('half a thought');
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 6]);
  });
});

describe('walk-fix-chat: the composer above the strip on phones', () => {
  // The reserved band's four cases went with the band; golive-pill.test.ts carries their claims.
  it('the composer never moves for the strip: no rule for it looks at the strip', () => {
    const keyed = app.filter((r) => r.selectors.some((s) => s.includes('.composer') && s.includes('hold-strip')));
    expect(keyed.map((r) => r.selectors.join(', '))).toEqual([]);
  });

  it('desktop widths are unchanged: no answering rule there, and the strip and the composer are both in the flow', () => {
    const desk = app.filter((r) => r.cond.includes('min-width: 1024px') && r.selectors.some((s) => s.includes('.answering')));
    expect(desk).toEqual([]);
    expect(val(app, DESK, '.composer', 'position')).toBe('static');
    expect(val(hold, PHONE, '#app > .hold-strip', 'position')).toBe('fixed');
    expect(hold.filter((r) => r.cond === '' && r.decls.has('position'))).toEqual([]);
  });
});
