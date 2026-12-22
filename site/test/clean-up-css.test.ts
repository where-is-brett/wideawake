import { readFileSync } from 'node:fs';

// CLEAN_UP_APP_CSS, if set, points these tests at another copy of the file (to show a test failing without its
// rule); unset (or empty) means the real file.
const REAL_CSS = process.cwd() + '/site/public/app.css';
const cssPath = process.env.CLEAN_UP_APP_CSS || REAL_CSS;
const raw = readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
// Split the file into top-level text and the text inside each @media block.
const media: string[] = [];
const mediaConds: string[] = [];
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
    mediaConds.push(raw.slice(i, open));
    i = j;
  } else {
    top += raw[i];
    i++;
  }
}
const parse = (css: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1]!.split(',').map((s) => s.trim()),
    body: m[2]!,
  }));
const topRules = parse(top);
const mediaRules = media.flatMap(parse);
const allRules = [...topRules, ...mediaRules];
const wideRules = media.filter((_, k) => /min-width:\s*1024px/.test(mediaConds[k]!)).flatMap(parse);
const narrowRules = media.filter((_, k) => /max-width:\s*1023px/.test(mediaConds[k]!)).flatMap(parse);
const tinyRules = media.filter((_, k) => /max-width:\s*359px/.test(mediaConds[k]!)).flatMap(parse);
const forSel = (rules: ReturnType<typeof parse>, s: string) => rules.filter((r) => r.selectors.includes(s));

const PHONE_MAIN = 'main:has(> .run > .answer-bar):not(:has(.answer-rows)):not(:has(.run-end))';
const PHONE_RUN = '.run:not(:has(.answer-rows)):not(:has(.run-end))';

describe('clean-up CSS', () => {
  it('the name takes the whole line at every width and breaks inside it', () => {
    for (const r of allRules) expect(r.selectors.some((s) => s.includes('.answer-line')), r.selectors.join(', ')).toBe(false);
    const bar = forSel(topRules, '.answer-bar').map((r) => r.body).join(';');
    expect(bar).toMatch(/flex-direction:\s*column\s*(;|$)/);
    const at = forSel(topRules, '.answer-at').map((r) => r.body).join(';');
    expect(at).toMatch(/overflow-wrap:\s*anywhere\s*(;|$)/);
    expect(at).toMatch(/min-width:\s*0\s*(;|$)/);
    const copy = forSel(topRules, '.copy').filter((r) => r.selectors.length === 1);
    expect(copy.some((r) => /min-width:\s*10em\s*(;|$)/.test(r.body))).toBe(true);
  });

  it('the chat head pulls its top padding into the gap: margin-top equals minus padding-top', () => {
    const body = forSel(allRules, '.sheet.chat .sheet-head').map((r) => r.body).join(';');
    const pad = body.match(/padding-top:\s*(\d+)px\s*(;|$)/);
    expect(pad).not.toBeNull();
    expect(Number(pad![1])).toBe(8);
    expect(body).toMatch(new RegExp(`margin-top:\\s*-${pad![1]}px\\s*(;|$)`));
  });

  it("on the phone main with a run is a column of the screen's height, and the run grows into it", () => {
    const main = forSel(narrowRules, PHONE_MAIN).map((r) => r.body).join(';');
    expect(main).toMatch(/display:\s*flex\s*(;|$)/);
    expect(main).toMatch(/flex-direction:\s*column\s*(;|$)/);
    expect(main).toMatch(/min-height:\s*100dvh\s*(;|$)/);
    for (const r of [...topRules, ...wideRules]) expect(r.selectors.includes(PHONE_MAIN)).toBe(false);
    const run = forSel(narrowRules, PHONE_RUN).map((r) => r.body).join(';');
    expect(run).toMatch(/flex:\s*1\s+0\s+auto\s*(;|$)/);
    expect(run).toMatch(/padding-bottom:\s*0\s*(;|$)/);
  });

  it('no run rule carries a min-height', () => {
    const runRules = allRules.filter((r) => r.selectors.some((s) => /^\.run(?![\w-])/.test(s)));
    expect(runRules.length).toBeGreaterThan(0);
    for (const r of runRules) expect(r.body, r.selectors.join(', ')).not.toMatch(/min-height/);
  });
});
