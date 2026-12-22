// The outbox's Cancel and Dismiss buttons, on the card and in Your answers: each rule declares a 44 px target, uses only
// the stylesheet's own colour tokens, and loads nothing. Read from the answers slot's stylesheet.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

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

const px = (v: string | undefined) => {
  const m = /^(\d+(?:\.\d+)?)px$/.exec(v ?? '');
  return m ? Number(m[1]) : 0;
};

const css = readFileSync('site/public/app/slots/answers.css', 'utf8');
const SELECTORS = ['.held-cancel', '.held-dismiss', '.answer-cancel', '.answer-dismiss'];

describe("the outbox's Cancel and Dismiss buttons", () => {
  it.each(SELECTORS)('%s has min-height: 44px', (sel) => {
    expect(px(declsFor(css, sel).get('min-height')), sel + ' min-height').toBeGreaterThanOrEqual(44);
  });

  it.each(SELECTORS)('%s has min-width: 44px', (sel) => {
    expect(px(declsFor(css, sel).get('min-width')), sel + ' min-width').toBeGreaterThanOrEqual(44);
  });

  it.each(SELECTORS)('%s is drawn like Undo: no border or fill, the accent colour token', (sel) => {
    const d = declsFor(css, sel);
    expect(d.get('color')).toBe('var(--accent)');
    expect(d.get('border')).toBe('0');
    expect(d.get('background')).toBe('none');
  });

  it('every colour in the stylesheet is a token, and nothing is loaded from data: or another site', () => {
    for (const r of rulesOf(css)) {
      for (const [k, v] of r.decls) {
        if (/color|background/.test(k)) expect(v, `${r.selectors.join(', ')} ${k}`).toMatch(/^(none|transparent|var\(--[a-z-]+\))$/);
      }
    }
    expect(css).not.toMatch(/data:/i);
    expect(css).not.toMatch(/url\(\s*['"]?(?:https?:)?\/\//i);
  });
});
