// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';

// PAGE_FIXES_APP_CSS, if set, points the CSS tests at another copy of the file (to show a test failing without its
// rule); unset (or empty) means the real file.
const REAL_CSS = process.cwd() + '/site/public/app.css';
const cssPath = process.env.PAGE_FIXES_APP_CSS || REAL_CSS;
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
const forSel = (rules: ReturnType<typeof parse>, s: string) => rules.filter((r) => r.selectors.includes(s));
// Specificity of one selector as [ids, classes, types]; :not(), :has() and :is() count their argument, :where() nothing.
const specificity = (sel: string): number[] => {
  const s = sel.replace(/:where\([^)]*\)/g, '').replace(/:(not|has|is)\(/g, ' (');
  return [
    (s.match(/#[\w-]+/g) ?? []).length,
    (s.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g) ?? []).length,
    (s.match(/(^|[\s>+~(])[a-z][\w-]*/gi) ?? []).length,
  ];
};
const lower = (a: number[], b: number[]) => a[0]! < b[0]! || (a[0] === b[0] && (a[1]! < b[1]! || (a[1] === b[1] && a[2]! < b[2]!)));
const STICKY_BAR = '.run > .answer-bar:not(:has(.answer-rows))';

describe('page fixes CSS', () => {
  it("the run's bar sits in the page at every width", () => {
    const bar = forSel(topRules, '.run > .answer-bar:not(:has(.answer-rows))');
    expect(bar.length).toBeGreaterThan(0);
    expect(bar.some((r) => /position:\s*sticky/.test(r.body) && /bottom:\s*0\b/.test(r.body))).toBe(true);
    const run = forSel(topRules, '.run:not(:has(.answer-rows))');
    expect(run.length).toBeGreaterThan(0);
    for (const r of run) expect(r.body).not.toContain('199px');
    expect(run.some((r) => /padding-bottom:/.test(r.body))).toBe(true);
    for (const r of mediaRules) {
      const reaches = r.selectors.includes('.run > .answer-bar:not(:has(.answer-rows))') && /position:\s*static/.test(r.body);
      expect(reaches).toBe(false);
    }
  });

  it('no wide rule with position: static wins over the run bar\'s sticky rule', () => {
    // Every 1024+ rule for an .answer-bar that is not only for answering bars (a positive :has(.answer-rows)).
    const statics = wideRules.flatMap((r) =>
      r.selectors
        .filter((s) => s.includes('.answer-bar'))
        .filter((s) => !s.replaceAll(':not(:has(.answer-rows))', '').includes('.answer-rows'))
        .filter(() => /position:\s*static/.test(r.body))
        .map((s) => ({ s, body: r.body })),
    );
    expect(statics.length).toBeGreaterThan(0);
    for (const { s, body } of statics) {
      expect(body).not.toMatch(/!important/);
      expect(lower(specificity(s), specificity(STICKY_BAR)), s).toBe(true);
    }
  });

  it('keeps the card look of the run bar on wide screens', () => {
    const bar = forSel(mediaRules, '.run > .answer-bar:not(:has(.answer-rows))');
    expect(bar.some((r) => /border-radius/.test(r.body) && /var\(--card\)/.test(r.body) && /border:\s*0\b/.test(r.body))).toBe(true);
  });

  it('the phone keeps the top hairline of the run bar', () => {
    const top = topRules.filter((r) => r.selectors.some((s) => s.startsWith('.run > .answer-bar')));
    expect(top.length).toBeGreaterThan(0);
    for (const r of [...top, ...narrowRules.filter((r) => r.selectors.some((s) => s.startsWith('.run > .answer-bar')))]) {
      expect(r.body).not.toMatch(/(^|[;\s])border:\s*0/);
      expect(r.body).not.toMatch(/border-top:\s*(0|none)/);
    }
  });

  it('a recommended option in the quiet list has no fill and no ring', () => {
    const rules = forSel(allRules, 'div.option.recommended');
    expect(rules.length).toBeGreaterThan(0);
    const body = rules.map((r) => r.body).join(';');
    expect(body).toMatch(/background:\s*(none|transparent)\s*(;|$)/);
    expect(body).toMatch(/box-shadow:\s*none\s*(;|$)/);
    expect(body).not.toMatch(/font-weight/);
  });

  it('options while answering is off read as a list', () => {
    const opt = forSel(allRules, 'div.option');
    expect(opt.length).toBeGreaterThan(0);
    const body = opt.map((r) => r.body).join(';');
    expect(body).toMatch(/background:\s*none/);
    expect(body).toMatch(/box-shadow:\s*none/);
    expect(body).toMatch(/cursor:\s*default/);
  });

  it('Copy keeps its width', () => {
    const copy = forSel(topRules, '.copy').filter((r) => r.selectors.length === 1);
    expect(copy.some((r) => /min-width:\s*[\d.]+em\b/.test(r.body))).toBe(true);
    const ems = copy.flatMap((r) => [...r.body.matchAll(/min-width:\s*([\d.]+)em\b/g)].map((m) => Number(m[1])));
    expect(ems.length).toBeGreaterThan(0);
    for (const em of ems) expect(em).toBeGreaterThanOrEqual(10);
    expect(copy.some((r) => /text-align:\s*center/.test(r.body))).toBe(true);
  });

  it('the chat head stays put', () => {
    const head = forSel(allRules, '.sheet.chat .sheet-head');
    expect(head.length).toBeGreaterThan(0);
    const body = head.map((r) => r.body).join(';');
    expect(body).toMatch(/position:\s*sticky/);
    expect(body).toMatch(/top:\s*0\b/);
    expect(body).toMatch(/background:\s*var\(--card\)/);
    expect(body).toMatch(/z-index:\s*\d+/);
  });

  it('the stuck chat head keeps a little room above it', () => {
    const body = forSel(allRules, '.sheet.chat .sheet-head').map((r) => r.body).join(';');
    const pad = body.match(/padding-top:\s*(\d+)px/);
    expect(pad).not.toBeNull();
    expect(Number(pad![1])).toBeGreaterThan(0);
  });

  it('the chat head stays put on wide screens: the chat sheet body is no scroll container there', () => {
    const chat = forSel(wideRules, '.sheet.chat .sheet-body');
    expect(chat.some((r) => /overflow(-y)?:\s*visible\s*(;|$)/.test(r.body))).toBe(true);
    for (const sel of ['.sheet-body', '.sheet .sheet-body', '.sheet.expanded .sheet-body']) {
      for (const r of forSel(allRules, sel)) expect(r.body).not.toMatch(/overflow(-y)?:\s*visible/);
    }
  });

  it("on the phone the run's bar spans edge to edge, cancelling main's side padding", () => {
    const main = forSel(topRules, 'main').map((r) => r.body).join(';');
    const pad = main.match(/padding:\s*(\d+)px\s*(;|$)/);
    expect(pad).not.toBeNull();
    const bar = forSel(narrowRules, '.run > .answer-bar:not(:has(.answer-rows))').map((r) => r.body).join(';');
    expect(bar).toMatch(new RegExp(`margin-inline:\\s*-${pad![1]}px\\s*(;|$)`));
    for (const r of [...topRules, ...wideRules]) {
      if (r.selectors.some((s) => s.includes('.answer-bar'))) expect(r.body).not.toMatch(/margin(-inline|-left|-right)?:\s*-/);
    }
  });

  it('on wide screens the run keeps no bottom padding', () => {
    const run = wideRules.filter((r) => r.selectors.some((s) => /^\.run:not\(:has\(\.answer-rows\)\)(:not\([^ ]*\))?$/.test(s)));
    expect(run.some((r) => /padding-bottom:\s*0\s*(;|$)/.test(r.body))).toBe(true);
  });

  it("on wide screens the run's end keeps its 16px", () => {
    const end = forSel(topRules, '.run:has(.run-end)');
    expect(end.some((r) => /padding-bottom:\s*16px\s*(;|$)/.test(r.body))).toBe(true);
    // A 1024+ rule on the run itself that sets its bottom padding either leaves the end out or loses to .run:has(.run-end).
    for (const r of wideRules) {
      if (!/padding(-bottom)?:/.test(r.body)) continue;
      for (const s of r.selectors) {
        if (!/^\.run(?![\w-])[^\s>+~]*$/.test(s) || s.includes(':not(:has(.run-end))')) continue;
        expect(lower(specificity(s), specificity('.run:has(.run-end)')), s).toBe(true);
      }
    }
  });

  // The phone run bar meets the bottom edge: on a short card and at the end of the scroll (fix wave, I3).
  // :has() may not sit inside :has(), so main's answering-off test is a :not(:has()) of its own.
  const PHONE_MAIN = 'main:has(> .run > .answer-bar):not(:has(.answer-rows))';
  const PHONE_RUN = '.run:not(:has(.answer-rows)):not(:has(.run-end))';

  it("on the phone main keeps no bottom padding under the run's bar", () => {
    const main = forSel(narrowRules, PHONE_MAIN);
    expect(main.some((r) => /padding-bottom:\s*0\s*(;|$)/.test(r.body))).toBe(true);
    for (const r of [...topRules, ...wideRules]) expect(r.selectors.includes(PHONE_MAIN)).toBe(false);
    // A browser drops a rule with :has() inside :has(); none may be written.
    const nestedHas = (sel: string) => {
      // The paren depth at which each open :has() began; a :has( while one is open is nested.
      const open: number[] = [];
      let depth = 0;
      for (let k = 0; k < sel.length; k++) {
        if (sel.startsWith(':has(', k)) {
          if (open.length > 0) return true;
          open.push(depth);
          depth++;
          k += 4;
        } else if (sel[k] === '(') depth++;
        else if (sel[k] === ')') {
          depth--;
          if (open.length > 0 && open[open.length - 1] === depth) open.pop();
        }
      }
      return false;
    };
    expect(nestedHas('main:has(> .run > .answer-bar:not(:has(.answer-rows)))')).toBe(true);
    for (const r of allRules) for (const sel of r.selectors) expect(nestedHas(sel), sel).toBe(false);
  });

  it("on the phone main with a run fills the screen's height and the run grows into it", () => {
    // The 1024+ rule of the same selector keeps only its padding: the height is the phone's alone.
    for (const r of [...topRules, ...wideRules]) if (r.selectors.includes(PHONE_RUN)) expect(r.body).not.toMatch(/min-height/);
    const body = forSel(narrowRules, PHONE_RUN).map((r) => r.body).join(';');
    expect(body).toMatch(/padding-bottom:\s*0\s*(;|$)/);
    expect(body).toMatch(/flex:\s*1\s+0\s+auto\s*(;|$)/);
    const main = forSel(narrowRules, PHONE_MAIN + ':not(:has(.run-end))').map((r) => r.body).join(';');
    expect(main).toMatch(/min-height:\s*100dvh\s*(;|$)/);
  });

  it("on the phone the run's bar is pushed to the bottom of a short run", () => {
    const bar = forSel(narrowRules, STICKY_BAR).map((r) => r.body).join(';');
    expect(bar).toMatch(/margin-top:\s*auto\s*(;|$)/);
    for (const r of [...topRules, ...wideRules]) {
      if (r.selectors.includes(STICKY_BAR)) expect(r.body).not.toMatch(/margin-top/);
    }
  });

  it("the held line's question keeps to one line", () => {
    const q = forSel(allRules, '.held-q');
    expect(q.length).toBeGreaterThan(0);
    const body = q.map((r) => r.body).join(';');
    expect(body).toMatch(/white-space:\s*nowrap/);
    expect(body).toMatch(/overflow:\s*hidden/);
    expect(body).toMatch(/text-overflow:\s*ellipsis/);
    expect(body).toMatch(/max-width:\s*100%/);
    expect(body).toMatch(/min-width:\s*0\b/);
  });
});

