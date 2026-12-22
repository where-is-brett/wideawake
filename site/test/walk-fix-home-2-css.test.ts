import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The re-walk's H1 (the open line in the sheet head) and H2 (the last control scrolls clear of the strip), read as text
// from app.css with each rule's @media condition (an @container block too, should one come), the later rule winning.
const raw = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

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

const rules: Rule[] = [];
{
  let top = '';
  const flushTop = () => {
    rules.push(...parseFlat(top, ''));
    top = '';
  };
  for (let i = 0; i < raw.length; ) {
    const at = raw.startsWith('@media', i) ? '@media' : raw.startsWith('@container', i) ? '@container' : null;
    if (at !== null) {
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
}
const val = (cond: string, sel: string, prop: string): string | undefined => {
  let out: string | undefined;
  for (const r of rules) if (r.cond === cond && r.selectors.includes(sel) && r.decls.has(prop)) out = r.decls.get(prop);
  return out;
};

const SLOT = '.sheet-head .session-until';
const NARROW = '@media (max-width: 719px)';
const PHONE = '@media (max-width: 1023px)';
const CLEAR = 'calc(52px + max(8px, env(safe-area-inset-bottom)) + env(safe-area-inset-bottom))';

describe('H1: the open line in the sheet head', () => {
  it('never breaks: one line, never shrunk, no break inside a word', () => {
    expect(val('', SLOT, 'white-space')).toBe('nowrap');
    expect(val('', SLOT, 'flex')).toBe('none');
    expect(val('', SLOT, 'overflow-wrap')).toBe('normal');
    expect(val('', SLOT, 'min-width')).toBeUndefined();
    // The approved pin: the slot still pushes itself, More and Close to the right when it shares the row.
    expect(val('', SLOT, 'margin-left')).toBe('auto');
  });

  it('the item sheet head wraps', () => {
    expect(val('', '.sheet-head:has(> .session-until)', 'flex-wrap')).toBe('wrap');
  });

  it('in a head too narrow for the row it takes its own full-width row under the controls; More still sits at the right', () => {
    // Below 1024 the sheet is the page's width less its 20 px sides, so under 720 the head is under 680 px; 680 px holds
    // the worst row: the capsule at its 45% cap, Not now, the longest open line, More, Close and four gaps. At 1024 and
    // up the head is the 960 px column less its sides, wider than 680.
    expect(val(NARROW, SLOT, 'order')).toBe('1');
    expect(val(NARROW, SLOT, 'flex')).toBe('0 0 100%');
    expect(val(NARROW, SLOT, 'margin-left')).toBe('0');
    expect(val(NARROW, '.sheet-head > .menu-more', 'margin-left')).toBe('auto');
    // An empty slot draws no row of its own.
    expect(val(NARROW, '.sheet-head .session-until:empty', 'display')).toBe('none');
  });

  it("keeps G2's capsule, More and Close", () => {
    for (const sel of ['.sheet-head > .capsule', '.sheet-head > .menu-more', '.sheet-head > .close']) {
      expect(val('', sel, 'flex'), sel).toBe('none');
      expect(val('', sel, 'white-space'), sel).toBe('nowrap');
    }
    expect(val('', '.sheet-head > .capsule', 'max-width')).toBe('45%');
    expect(val('', '.sheet-head > .capsule:has(~ .held-tag)', 'max-width')).toBe('25%');
  });
});

describe('H2: the last control scrolls clear of the strip', () => {
  it('the clearance is the strip: 8 px above, a 44 px row, max(8 px, the inset) below, then the inset', () => {
    expect(val(PHONE, '#app:has(> .hold-strip)', '--strip-clear')).toBe(CLEAR);
  });

  it('while the strip is pinned to the page, the page ends its 16 px plus the clearance below the last control', () => {
    expect(val(PHONE, '#app:has(> .hold-strip)', 'padding-bottom')).toBe('calc(16px + var(--strip-clear))');
  });

  // Chat is left out: the strip covers its fixed composer, a residual owed before chat is switched on (build note).
  it('a sheet over the page, other than chat, ends its 20 px plus the clearance', () => {
    expect(val(PHONE, '#app:has(> .hold-strip) .sheet:not(.chat) .sheet-body', 'padding-bottom')).toBe('calc(20px + var(--strip-clear))');
  });

  it('only then: no rule pads for the strip outside a page that holds the strip itself', () => {
    const pads = rules.filter((r) => [...r.decls.values()].some((v) => v.includes('--strip-clear')) && !r.selectors.every((s) => s.startsWith('#app:has(> .hold-strip)')));
    expect(pads.map((r) => r.selectors.join(', '))).toEqual([]);
  });
});
