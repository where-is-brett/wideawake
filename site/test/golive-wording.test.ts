// @vitest-environment happy-dom
// Go-live, 2026-12-08 (items 8, 9, 14): the wording outside the answer screens, dates with their year, the warning
// icon on red lines, and Bring back drawn as the control it is.
import { readFileSync } from 'node:fs';
import { exampleDisplay } from '../../format/example-display.ts';
import { dateText, dayLabel, relativeTime, shortTime } from '../public/app/model.js';
import { renderHome } from '../public/app/view-home.js';
import { renderTokens } from '../public/app/view-tokens.js';
import { listRow } from '../public/app/view-list.js';
import { GROUPS_TITLE } from '../public/app/view-run.js';

const NOW = new Date(2026, 11, 3, 15, 0, 0);
const state = (display: unknown) => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
});
const noAllowance = { ...exampleDisplay, usage: { ...exampleDisplay.usage!, allowance: null } };

describe('wording', () => {
  it('Home\'s Tokens entry says "Unavailable" when #/tokens has figures but no allowance; the page says "Allowance unavailable"', () => {
    const home = renderHome(state(noAllowance) as never, NOW);
    expect(home.querySelector('a.entry[href="#/tokens"] .entry-quiet')?.textContent).toBe('Unavailable');
    const page = (renderTokens(state(noAllowance) as never) as Element).querySelector('.allowance-none')?.textContent;
    expect(page).toBe('Allowance unavailable');
    expect(home.textContent).not.toContain('not available');
  });

  it('the groups are "Areas"', () => {
    expect(GROUPS_TITLE).toBe('Areas');
    const home = renderHome(state(exampleDisplay) as never, NOW);
    const titles = [...home.querySelectorAll('.section-title')].map((n) => n.textContent);
    expect(titles).toContain('Areas');
    expect(titles).not.toContain('Groups');
  });

  it('the list\'s tag says "Not delivered"', () => {
    const it0 = { id: 'q-1', question: 'Q?', proposal: null, held: false };
    const row = listRow(it0 as never, new Set(), new Set(['q-1']));
    expect(row.querySelector('.attention-tag')?.textContent).toBe('Not delivered');
  });

  it('no source outside the answer screens draws "not recorded"', () => {
    for (const f of ['view-home.js', 'view-run.js', 'view-list.js', 'view-chat.js', 'view-tokens.js']) {
      const src = readFileSync(process.cwd() + '/site/public/app/' + f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(src, f).not.toMatch(/not recorded/i);
    }
  });
});

describe('dates are drawn as 7 Dec 2026', () => {
  it('one helper', () => {
    expect(dateText(new Date(2026, 11, 7, 9, 5))).toBe('7 Dec 2026');
    expect(dateText(new Date(2027, 0, 1))).toBe('1 Jan 2027');
  });
  it('shortTime: the clock today, else the date with its year and the clock', () => {
    expect(shortTime(new Date(2026, 11, 3, 14, 5).toISOString(), NOW)).toBe('14:05');
    expect(shortTime(new Date(2026, 11, 2, 9, 7).toISOString(), NOW)).toBe('2 Dec 2026, 09:07');
  });
  it('dayLabel and relativeTime', () => {
    expect(dayLabel('2026-11-29')).toBe('29 Nov 2026');
    expect(dayLabel('2026-13-01')).toBe('');
    expect(relativeTime(new Date(2026, 10, 20, 9, 0).toISOString(), NOW)).toBe('20 Nov 2026');
  });
  it("Home's date line", () => {
    expect(renderHome(state(exampleDisplay) as never, NOW).textContent).toContain('Thu 3 Dec 2026');
  });
});

// The CSS, read as text with each rule's @media condition.
const css = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
type Rule = { cond: string; selectors: string[]; decls: Map<string, string> };
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const rules: Rule[] = (() => {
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
  for (let i = 0; i < css.length; ) {
    if (css.startsWith('@media', i)) {
      flat(top, '');
      top = '';
      const open = css.indexOf('{', i);
      let depth = 1;
      let j = open + 1;
      while (depth > 0 && j < css.length) {
        if (css[j] === '{') depth++;
        else if (css[j] === '}') depth--;
        j++;
      }
      flat(css.slice(open + 1, j - 1), squash(css.slice(i, open)));
      i = j;
    } else top += css[i++];
  }
  flat(top, '');
  return out;
})();
const ruleFor = (cond: string, sel: string) => rules.filter((r) => r.cond === cond && r.selectors.includes(sel));
const val = (cond: string, sel: string, prop: string) => {
  let v: string | undefined;
  for (const r of ruleFor(cond, sel)) if (r.decls.has(prop)) v = r.decls.get(prop);
  return v;
};

const ICON_ON = ['.tone-trouble:not(button, .role-text)::before', '.write-failed::before', '.attention-tag::before', '.run-attention::before'];

describe('trouble lines gain a warning icon', () => {
  it('every red line has the icon, drawn in its own text colour from the site\'s own SVG file', () => {
    for (const sel of ICON_ON) {
      expect(val('', sel, 'content'), sel).toBe('""');
      expect(val('', sel, 'background-color'), sel).toBe('currentColor');
      expect(val('', sel, 'width'), sel).toBe('1em');
      expect(val('', sel, 'height'), sel).toBe('1em');
      const mask = val('', sel, 'mask') ?? '';
      expect(mask, sel).toBe("url('/app/warning.svg')");
      expect(val('', sel, '-webkit-mask'), sel).toBe(mask);
    }
  });
  it('the lines stay red', () => {
    expect(val('', '.tone-trouble', 'color')).toBe('var(--danger)');
    expect(val('', '.write-failed', 'color')).toBe('#C9302C');
    expect(val('', '.attention-tag', 'color')).toBe('var(--danger)');
  });
  it('with forced colours the icon takes the text colour the system gives', () => {
    for (const sel of ICON_ON) expect(val('@media (forced-colors: active)', sel, 'background-color'), sel).toBe('CanvasText');
  });
  it('in a red held line the icon sits beside its words, not alone above them: the line is a block, not a wrapping row', () => {
    expect(val('', '.held-line', 'display')).toBe('flex');
    expect(val('', '.held-line.tone-trouble', 'display')).toBeUndefined();
    expect(val('', 'p.held-line.tone-trouble', 'display')).toBe('block');
  });
  it('only the lines named get the icon: never a red text button, and not the composer\'s over-limit count', () => {
    const iconed = rules.filter((r) => r.decls.get('content') === '""' && r.decls.has('-webkit-mask')).flatMap((r) => r.selectors);
    expect(iconed.every((s) => ICON_ON.includes(s))).toBe(true);
  });
});

describe('Bring back is drawn as the control it is', () => {
  it('in the held line: the accent, the weight and the 44 px tap of Undo beside it', () => {
    const sel = '.held-line .later-lift';
    expect(val('', sel, 'color')).toBe('var(--accent)');
    expect(val('', sel, 'font-weight')).toBe('600');
    expect(val('', sel, 'background')).toBe('none');
    expect(val('', sel, 'border')).toBe('0');
    expect(val('', sel, 'font')).toBe('inherit');
    expect(val('', sel, 'padding-block')).toBe('13px');
    expect(val('', sel, 'margin-block')).toBe('-13px');
  });
});
