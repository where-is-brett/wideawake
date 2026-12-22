// Every tap target is at least 44 x 44 px: read from the stylesheet's own rules.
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

const css = readFileSync('site/public/app.css', 'utf8');

describe('every control\'s rule declares a 44 px target', () => {
  it('the parser reads a rule by its selector, whatever else shares the list', () => {
    expect(declsFor('.a, .b { min-height: 44px; color: red } .c { height: 1px }', '.b').get('min-height')).toBe('44px');
    expect(declsFor('.a, .b { min-height: 44px }', '.c').size).toBe(0);
  });

  it.each(['.back', '.run-home', '.later > .later-chat', '.close'])('%s has min-width: 44px', (sel) => {
    expect(px(declsFor(css, sel).get('min-width')), sel + ' min-width').toBeGreaterThanOrEqual(44);
  });

  it.each(['.back', '.run-home', '.later > .later-chat', '.close', '.button'])('%s has min-height: 44px', (sel) => {
    expect(px(declsFor(css, sel).get('min-height')), sel + ' min-height').toBeGreaterThanOrEqual(44);
  });

  it('.more-toggle has height: 44px', () => {
    expect(px(declsFor(css, '.more-toggle').get('height'))).toBe(44);
  });

  it('.more-toggle still paints a 34 px pill: the clip is not reset by a background shorthand', () => {
    const d = declsFor(css, '.more-toggle');
    expect(d.get('border')).toBe('5px solid transparent');
    expect(d.get('background-clip')).toBe('padding-box');
    expect(d.has('background'), 'the background shorthand resets background-clip').toBe(false);
    expect(d.get('background-color')).toBe('var(--bg)');
  });

  it('a line right after a back control starts clear of its 44 px target', () => {
    expect(declsFor(css, '.back + .write-failed').get('margin-top')).toBe('1em');
  });

  it('.start has a height of at least 44 px', () => {
    expect(px(declsFor(css, '.start').get('height'))).toBeGreaterThanOrEqual(44);
  });
});
