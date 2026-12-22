import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The sheet head at 375 and 320 (walk 1.5): the capsule, More and Close never wrap or shrink; the open line takes the
// squeeze. Read as text from app.css, every condition included, the later rule winning.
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

/** Every rule in source order, each with its @media condition ('' at the top level). */
const rules: Rule[] = [];
{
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
      rules.push(...parseFlat(raw.slice(open + 1, j - 1), squash(raw.slice(i + '@media'.length, open))));
      i = j;
    } else {
      top += raw[i];
      i++;
    }
  }
  flushTop();
}

/** The top-level value of a property for a selector, the later rule winning; undefined when none sets it. */
const val = (sel: string, prop: string): string | undefined => {
  let out: string | undefined;
  for (const r of rules) if (r.cond === '' && r.selectors.includes(sel) && r.decls.has(prop)) out = r.decls.get(prop);
  return out;
};

const FIXED = ['.sheet-head > .menu-more', '.sheet-head > .close'];

describe('the sheet head at narrow widths (walk 1.5)', () => {
  it('keeps the capsule, More and Close whole: no shrinking, no wrapping', () => {
    for (const sel of FIXED) {
      expect(val(sel, 'flex'), sel).toBe('none');
      expect(val(sel, 'white-space'), sel).toBe('nowrap');
    }
  });

  it('caps a long group name with the capsule’s own ellipsis, so More and Close stay on the row', () => {
    expect(val('.sheet-head > .capsule', 'max-width')).toBe('45%');
    expect(val('.sheet-head > .capsule', 'white-space')).toBe('nowrap');
    // It never shrinks: flex none. With the Not now tag beside it, its cap is
    // 25%, so at 320 (a 280 px row) the tag, More, Close and the gaps still fit; only a long name meets the ellipsis.
    expect(val('.sheet-head > .capsule', 'flex')).toBe('none');
    expect(val('.sheet-head > .capsule', 'min-width')).toBeUndefined();
    expect(val('.sheet-head > .capsule:has(~ .held-tag)', 'max-width')).toBe('25%');
    expect(val('.capsule', 'overflow')).toBe('hidden');
    expect(val('.capsule', 'text-overflow')).toBe('ellipsis');
  });

  // The open line no longer takes the squeeze; it keeps one line and takes its own row when the head
  // is too narrow (walk-fix-home-2-css.test.ts). Kept: it still pushes the slot, More and Close to the right.
  it('lets the slot push itself, More and Close to the right', () => {
    expect(val('.sheet-head .session-until', 'margin-left')).toBe('auto');
  });

  it('is not undone at any width: no @media rule sets flex, white-space or max-width on those parts (H1 aside)', () => {
    const touched = rules.filter(
      (r) =>
        r.cond !== '' &&
        r.selectors.some((s) => /\.sheet-head\b.*(\.capsule|\.menu-more|\.close|\.session-until)\b/.test(s)) &&
        // Under 720 the open line takes its own full-width row, so that one rule may set its flex.
        ['flex', 'flex-shrink', 'white-space', 'max-width', 'min-width'].some(
          (p) => r.decls.has(p) && !(p === 'flex' && r.cond === '(max-width: 719px)' && r.selectors.every((s) => s === '.sheet-head .session-until')),
        ),
    );
    expect(touched.map((r) => `${r.cond} ${r.selectors.join(', ')}`)).toEqual([]);
  });
});
