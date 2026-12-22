import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// CHAT_SHEET_TOP_CSS, if set, points these tests at another copy of the file (to show a test failing without its rule);
// unset (or empty) means the real file.
const cssPath = process.env.CHAT_SHEET_TOP_CSS || process.cwd() + '/site/public/app.css';
const raw = readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const media: string[] = [];
const conds: string[] = [];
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
    media.push(raw.slice(open + 1, j - 1));
    conds.push(raw.slice(i, open));
    i = j;
  } else {
    top += raw[i];
    i++;
  }
}
const parse = (css: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(',').map((s) => s.trim()), body: m[2]! }));
const rules = [...parse(top), ...media.flatMap(parse)];
const narrow = media.filter((_, k) => /max-width:\s*1023px/.test(conds[k]!)).flatMap(parse);
const wide = media.filter((_, k) => /min-width:\s*1024px/.test(conds[k]!)).flatMap(parse);
const bodyOf = (rules: ReturnType<typeof parse>, sel: string) =>
  rules.filter((r) => r.selectors.includes(sel)).map((r) => r.body).join(';');

describe('the chat sheet on a phone: nothing of the chat shows above its stuck head', () => {
  it('the chat scroller has no top padding, so the head stuck at top 0 meets the sheet\'s top edge', () => {
    // A sticky head sticks inside the scroller's top padding: any top padding is a see-through band above it.
    expect(bodyOf(narrow, '.sheet.chat .sheet-body')).toMatch(/padding-top:\s*0\s*(;|$)/);
  });

  it('the room above the head is a solid 8 px top border in the card colour, so the head rests where it did', () => {
    expect(bodyOf(narrow, '.sheet.chat .sheet-body')).toMatch(/border-top:\s*8px\s+solid\s+var\(--card\)\s*(;|$)/);
  });

  it("the border is as tall as the head's pulled-up padding, so the head's resting place does not move", () => {
    const head = rules.filter((r) => r.selectors.includes('.sheet.chat .sheet-head')).map((r) => r.body).join(';');
    const pull = /margin-top:\s*-(\d+)px/.exec(head);
    const border = /border-top:\s*(\d+)px/.exec(bodyOf(narrow, '.sheet.chat .sheet-body'));
    expect(pull).not.toBeNull();
    expect(border).not.toBeNull();
    expect(Number(border![1])).toBe(Number(pull![1]));
  });

  it('wide screens are untouched: no chat rule there sets a top padding or border', () => {
    const w = bodyOf(wide, '.sheet.chat .sheet-body');
    expect(w).not.toMatch(/padding-top|border-top/);
  });
});
