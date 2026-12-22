import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The core CSS of this piece, read as text from app.css. Each case names the rules it pins.
const root = process.cwd();
const raw = readFileSync(root + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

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
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    cond,
    selectors: m[1]!.split(',').map(squash),
    decls: parseBody(m[2]!),
  }));

const rules: Rule[] = [];
{
  let top = '';
  for (let i = 0; i < raw.length; ) {
    if (raw.startsWith('@media', i)) {
      const open = raw.indexOf('{', i);
      let depth = 1;
      let j = open + 1;
      while (depth > 0 && j < raw.length) {
        if (raw[j] === '{') depth++;
        else if (raw[j] === '}') depth--;
        j++;
      }
      const cond = squash(raw.slice(i + '@media'.length, open));
      rules.push(...parseFlat(raw.slice(open + 1, j - 1), cond));
      i = j;
    } else {
      top += raw[i];
      i++;
    }
  }
  rules.push(...parseFlat(top, ''));
}

/** The value a selector ends with in a given condition, the later rule winning: undefined when no rule sets it. */
const val = (cond: string, sel: string, prop: string): string | undefined => {
  let out: string | undefined;
  for (const r of rules) if (r.cond === cond && r.selectors.includes(sel) && r.decls.has(prop)) out = r.decls.get(prop);
  return out;
};
const rulesFor = (cond: string, sel: string) => rules.filter((r) => r.cond === cond && r.selectors.includes(sel));

const DESKTOP = '(min-width: 1024px)';
const WIDE = '(min-width: 1800px)';
const COLOUR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\bhwb\(|\blab\(|\blch\(|\boklch\(/;

describe('the row role', () => {
  it('has the section 0 values', () => {
    expect(val('', '.card.rows > .role-row + .role-row', 'border-top')).toBe('1px solid var(--hair)');
    const row = [
      ['display', 'flex'],
      ['align-items', 'center'],
      ['gap', '12px'],
      ['min-height', '44px'],
      ['padding', '11px 16px'],
      ['color', 'var(--text)'],
      ['text-decoration', 'none'],
      ['font-size', '17px'],
      ['line-height', '1.25'],
      ['-webkit-user-select', 'none'],
      ['user-select', 'none'],
    ];
    for (const [p, v] of row) expect(val('', '.role-row', p!), p).toBe(v);
    expect(val('', '.role-row .row-label', 'flex')).toBe('1 1 auto');
    expect(val('', '.role-row .row-label', 'min-width')).toBe('0');
    expect(val('', '.role-row .row-value', 'flex')).toBe('none');
    expect(val('', '.role-row .row-value', 'color')).toBe('var(--muted)');
    expect(val('', '.role-row .row-value', 'white-space')).toBe('nowrap');
    expect(val('', '.role-row .row-chev', 'flex')).toBe('none');
    expect(val('', '.role-row .row-chev', 'color')).toBe('var(--muted)');
    expect(val('', 'a.role-row:active', 'background')).toBe('var(--hair)');
  });
  it('presses as a background change, not a scale', () => {
    for (const r of rulesFor('', 'a.role-row:active')) expect(r.decls.has('transform')).toBe(false);
  });
});

describe('the row role: margins and the key row', () => {
  it('a paragraph row has no browser margin', () => {
    expect(val('', '.role-row', 'margin')).toBe('0');
  });
  it('the key row keeps its two lines, wrapping and selectable value', () => {
    const k = '.role-row.key-row';
    expect(val('', k, 'display')).toBe('block');
    expect(val('', k, 'user-select')).toBe('text');
    expect(val('', k, '-webkit-user-select')).toBe('text');
    expect(val('', k + ' .row-label', 'display')).toBe('block');
    expect(val('', k + ' .row-value', 'display')).toBe('block');
    expect(val('', k + ' .row-value', 'white-space')).toBe('normal');
    expect(val('', k + ' .row-value', 'overflow-wrap')).toBe('anywhere');
  });
});

describe('the entries on desktop', () => {
  it('are wide enough for three', () => {
    expect(val(DESKTOP, '.entries', 'max-width')).toBe('720px');
  });
});

describe('the lane head', () => {
  it('sits over the same column as the cards', () => {
    expect(val(DESKTOP, '.lane-head', 'margin')).toBe('0 calc(22px + 210px + 24px) 8px auto');
  });
});

describe('the off row on Home', () => {
  it('is styled in app.css, and the session slot stylesheet stays empty', () => {
    expect(val('', '.session-head:has(.off-row)', 'padding')).toBe('0');
    expect(val('', '.session-head:has(.off-row)', 'border')).toBe('0');
    expect(val('', '.session-head:has(.off-row)', 'background')).toBe('none');
    expect(val('', '.session-head .off-row', 'flex')).toBe('1 1 100%');
    expect(val('', '.session-head .off-row', 'border-radius')).toBe('20px');
    expect(val('', '.session-head .off-row', 'background')).toBe('var(--card)');
    expect(readFileSync(root + '/site/public/app/slots/session.css', 'utf8').trim()).toBe('');
  });
});

describe('no mid-word breaks (finding 15)', () => {
  it('counts and tags never wrap or break', () => {
    for (const sel of ['.run-count', '.held-tag', '.hero-held']) {
      expect(val('', sel, 'overflow-wrap'), sel).toBe('normal');
      expect(val('', sel, 'white-space'), sel).toBe('nowrap');
    }
  });
  it("a group card's count wraps between its parts, never inside one, right-aligned on desktop", () => {
    expect(val('', '.group-count', 'overflow-wrap')).toBe('normal');
    expect(val('', '.group-count', 'white-space')).toBe('normal');
    expect(val('', '.group-count .count-part', 'white-space')).toBe('nowrap');
    expect(val(DESKTOP, '.group-card .group-count', 'text-align')).toBe('right');
    expect(val(DESKTOP, '.group-card .group-count', 'white-space')).toBeUndefined();
  });
  it('the entry texts wrap at spaces only', () => {
    for (const sel of ['.entry-label', '.entry-note', '.entry-quiet']) expect(val('', sel, 'overflow-wrap'), sel).toBe('normal');
  });
  it('the count gives way down to its widest part and the name takes the rest', () => {
    expect(val('', '.group-count', 'flex')).toBe('0 1 auto');
    expect(val('', '.group-count', 'min-width')).toBeUndefined();
    expect(val('', '.group-name', 'flex')).toBe('1 1 auto');
    expect(val('', '.group-name', 'min-width')).toBe('0');
  });
  it('the sheet close and the pill do not wrap', () => {
    expect(val('', '.close', 'white-space')).toBe('nowrap');
    expect(val('', '.pill', 'white-space')).toBe('nowrap');
  });
});

describe('desktop hero and lanes (finding 16)', () => {
  it('the hero keeps its text on one line', () => {
    expect(val(DESKTOP, '.hero-main', 'flex')).toBe('0 0 auto');
    expect(val(DESKTOP, '.hero-main', 'min-width')).toBe('260px');
    expect(val(DESKTOP, '.hero-count', 'white-space')).toBe('nowrap');
  });
  it('every card shares one fixed last column of 210 px', () => {
    const grids = rules.filter(
      (r) => r.cond === DESKTOP && r.decls.has('grid-template-columns') && r.selectors.some((s) => s === '.group-card' || s === '.group-row'),
    );
    const cols = grids.map((r) => r.decls.get('grid-template-columns')!);
    expect(cols.length).toBeGreaterThan(0);
    for (const c of cols) expect(c).toMatch(/ 210px$/);
    expect(grids.some((r) => r.selectors.includes('.group-card'))).toBe(true);
    expect(grids.some((r) => r.selectors.includes('.group-row'))).toBe(true);
  });
});

describe('2560 (finding 26)', () => {
  it('widens main and the type from 1800 px', () => {
    expect(val(WIDE, 'main', 'max-width')).toBe('1120px');
    expect(val(WIDE, 'body', 'font-size')).toBe('17px');
    expect(val(WIDE, '.section-title', 'font-size')).toBe('24px');
  });
});

describe('the hero lines and the entries', () => {
  it('draws the sending line, muted, without a colour literal', () => {
    expect(val('', '.hero-pending', 'margin')).toBe('0');
    expect(val('', '.hero-pending', 'font-size')).toBe('14px');
    expect(val('', '.hero-pending', 'opacity')).toBe('.72');
    expect(val('', '.hero-pending', 'color')).toBe('inherit');
  });
  it('three entries share the row', () => {
    expect(val('', '.entries', 'gap')).toBe('8px');
    expect(val('', '.entries > .entry', 'flex')).toBe('1 1 0');
    expect(val('', '.entries > .entry', 'padding')).toBe('12px 14px');
  });
});

describe('a day with no figure (finding 28)', () => {
  it('is a 2 px hairline at the base with its name muted', () => {
    expect(val('', '.day[data-known="false"] .day-col', 'background')).toBe('none');
    expect(val('', '.day[data-known="false"] .day-col', 'border-bottom')).toBe('2px solid var(--hair)');
    expect(val('', '.day[data-known="false"] .day-name', 'color')).toBe('var(--muted)');
    expect(val('', '.day[data-known="false"] .day-name', 'opacity')).toBeUndefined();
  });
});

describe('colour', () => {
  it('no rule this task adds holds a colour literal', () => {
    const added: Array<[string, string]> = [
      ['', '.card.rows > .role-row + .role-row'],
      ['', '.role-row'],
      ['', '.role-row .row-label'],
      ['', '.role-row .row-value'],
      ['', '.role-row .row-chev'],
      ['', 'a.role-row:active'],
      ['', '.session-head:has(.off-row)'],
      ['', '.session-head .off-row'],
      ['', '.hero-pending'],
      ['', '.entries'],
      [DESKTOP, '.entries'],
      [DESKTOP, '.group-card'],
      [DESKTOP, '.lane-head'],
      ['', '.entries > .entry'],
      ['', '.day[data-known="false"] .day-col'],
      ['', '.day[data-known="false"] .day-name'],
      [DESKTOP, '.hero-main'],
      [DESKTOP, '.hero-count'],
      [WIDE, 'main'],
      [WIDE, 'body'],
      [WIDE, '.section-title'],
    ];
    for (const [cond, sel] of added) {
      const rs = rulesFor(cond, sel);
      expect(rs.length, sel).toBeGreaterThan(0);
      for (const r of rs) for (const [p, v] of r.decls) expect(`${p}: ${v}`, sel).not.toMatch(COLOUR);
    }
  });
  it('nothing appended after the polish marker holds a colour literal', () => {
    const file = readFileSync(root + '/site/public/app.css', 'utf8');
    const at = file.indexOf('/* Polish Home: the row role */');
    expect(at).toBeGreaterThan(0);
    expect(file.slice(at)).not.toMatch(COLOUR);
  });
});
