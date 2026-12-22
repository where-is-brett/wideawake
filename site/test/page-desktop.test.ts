// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { exampleDisplay } from '../../format/example-display.ts';
import { renderHome } from '../public/app/view-home.js';
import { renderGroup } from '../public/app/view-group.js';
import { renderList } from '../public/app/view-list.js';

const NOW = new Date('2026-12-02T12:00:00Z');
const state = (over = {}) => ({
  me: { label: 'Me', owner: true },
  chat: false,
  display: { ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T11:30:00Z' } },
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null as string | null,
  chats: {},
  ...over,
});

const ONE = 'Moving the intake form to one page.';
const FULL = 'Moving the intake form to one page. Then the copy review.\nSecond line.';
const marked = () => ({
  ...exampleDisplay,
  groups: exampleDisplay.groups.map((g) =>
    g.id === 'alpha'
      ? {
          ...g,
          name: '`Alpha`',
          working: 'Moving the `intake` form to **one page**. Then the [copy](https://example.invalid/c) review.\nSecond line.',
        }
      : g.id === 'beta'
        ? { ...g, working: '  \n ' }
        : g,
  ),
});
const home = (over = {}) => renderHome(state({ display: { ...marked(), built: exampleDisplay.built }, ...over }), NOW);
const classes = (n: Element) => [...n.children].map((c) => c.className);

describe('Home: one line of state', () => {
  it("each card's state is its first sentence, marks removed, with the full plain text as its title", () => {
    const w = home().querySelector('.needs a.group-card[data-group="alpha"] .working')!;
    expect(w.textContent).toBe(ONE);
    expect(w.getAttribute('title')).toBe(FULL);
  });

  it("each moving row's state is the same one line and title", () => {
    const w = home({ display: { ...marked(), items: [], built: exampleDisplay.built } }).querySelector('a.group-row[data-group="alpha"] .working')!;
    expect(w.textContent).toBe(ONE);
    expect(w.getAttribute('title')).toBe(FULL);
  });

  it('a state of white space only draws no state line', () => {
    expect(home().querySelector('.needs a.group-card[data-group="beta"] .working')).toBeNull();
    const quiet = home({ display: { ...marked(), items: [], built: exampleDisplay.built } });
    expect(quiet.querySelector('a.group-row[data-group="beta"] .working')).toBeNull();
  });

  it('the capsule and the dot sit in .group-name; the count stays in .group-head', () => {
    const root = home({ previousVisit: '2026-11-30T08:00:00Z' });
    const alpha = root.querySelector('.needs a.group-card[data-group="alpha"]')!;
    expect(classes(alpha.querySelector('.group-head')!)).toEqual(['group-name', 'group-count']);
    expect(classes(alpha.querySelector('.group-name')!)).toEqual(['capsule', 'dot']);
    const gamma = root.querySelector('.needs a.group-card[data-group="gamma"]')!;
    expect(classes(gamma.querySelector('.group-name')!)).toEqual(['capsule']);
  });

  it('names are drawn as typed', () => {
    expect(home().querySelector('.needs a.group-card[data-group="alpha"] .capsule')!.textContent).toBe('`Alpha`');
  });
});

const marked2 = () => {
  const d = marked();
  return {
    ...d,
    groups: d.groups.map((g) =>
      g.id === 'alpha'
        ? { ...g, waitsOn: 'An answer on `the first question`', news: [{ ...g.news[0], text: '**Form** layout agreed' }, ...g.news.slice(1)] }
        : g,
    ),
    items: d.items.map((it) =>
      it.id === 'q-1'
        ? {
            ...it,
            fields: it.fields.map((f) =>
              f.name === 'question'
                ? { ...f, text: 'Should the form ask for a `phone` number?' }
                : f.name === 'proposal'
                  ? { ...f, text: '_No_, email only.' }
                  : f,
            ),
          }
        : it,
    ),
  };
};
const st = (over = {}) => state({ display: { ...marked2(), built: exampleDisplay.built }, ...over });
const homeWith = () => renderHome(st(), NOW);
const homeNone = () => renderHome(st({ display: { ...marked2(), items: [], built: exampleDisplay.built } }), NOW);
const group = () => renderGroup(st(), 'alpha');
const list = () => renderList(st());
const roots = () => [homeWith(), homeNone(), group(), list()];

describe('the group screen and the list: marks removed', () => {
  it("the group's screen draws the whole state, marks removed", () => {
    expect(group().querySelector('.working-line')!.textContent).toBe(FULL);
  });

  it('"Waits on" and the news lines are drawn with marks removed', () => {
    const g = group();
    expect(g.querySelector('.waits-on')!.textContent).toBe('Waits on An answer on the first question');
    const texts = [...g.querySelectorAll('.news-text')].map((n) => n.textContent);
    expect(texts).toContain('Form layout agreed');
    expect(texts).not.toContain('**Form** layout agreed');
  });

  it('list rows draw the question and the recommendation with marks removed, on the list and on the group\'s screen', () => {
    for (const root of [list(), group()]) {
      const row = root.querySelector('[data-item="q-1"]')!;
      expect(row.querySelector('.row-q')!.textContent).toBe('Should the form ask for a phone number?');
      expect(row.querySelector('.row-p')!.textContent).toBe('Recommended: No, email only.');
    }
  });

  it('no backtick is left where the marks were paired', () => {
    for (const root of roots()) {
      const nodes = root.querySelectorAll('.working, .working-line, .news-text, .row-q, .row-p, .stack-question');
      expect(nodes.length).toBeGreaterThan(0);
      for (const n of nodes) expect(n.textContent).not.toContain('`');
    }
    expect(homeWith().querySelector('.stack-question')!.textContent).toBe('Should the form ask for a phone number?');
  });

  it('no code, b, i, strong or em element and no outward link anywhere', () => {
    for (const root of roots()) {
      expect(root.querySelectorAll('code, b, i, strong, em').length).toBe(0);
      for (const a of root.querySelectorAll('a[href]')) expect(a.getAttribute('href')!.startsWith('#')).toBe(true);
    }
  });

  it('the display is unchanged by drawing', () => {
    const display = { ...marked2(), built: exampleDisplay.built };
    const before = structuredClone(display);
    const s = state({ display });
    renderHome(s, NOW);
    renderHome(state({ display: { ...display, items: [] } }), NOW);
    renderGroup(s, 'alpha');
    renderList(s);
    expect(display).toEqual(before);
  });
});

describe('app.css at desktop width and on a phone', () => {
  const raw = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const walk = (from: number) => {
    let depth = 1;
    let i = from;
    while (depth > 0 && i < raw.length) {
      if (raw[i] === '{') depth++;
      else if (raw[i] === '}') depth--;
      i++;
    }
    return i;
  };
  const blocks: string[] = [];
  const ends: number[] = [];
  let outside = '';
  let at = 0;
  for (const m of raw.matchAll(/@media[^{]*\{/g)) {
    if (m.index! < at) continue;
    const start = m.index! + m[0].length;
    const end = walk(start);
    outside += raw.slice(at, m.index!);
    if (/^@media \(min-width: 1024px\)\s*\{$/.test(m[0])) {
      blocks.push(raw.slice(start, end - 1));
      ends.push(end);
    }
    at = end;
  }
  outside += raw.slice(at);
  const homeAt = blocks.map((b, i) => (b.includes('.group-card') ? i : -1)).filter((i) => i >= 0);
  const desktop = blocks[homeAt[0] ?? 0] ?? '';
  const rulesOf = (text: string) =>
    [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1]!.split(',').map((s) => s.trim()), body: m[2]! }));
  const body = (text: string, sel: string) =>
    rulesOf(text)
      .filter((r) => r.selectors.includes(sel))
      .map((r) => r.body)
      .join(';');
  const squash = (s: string) => s.replace(/\s+/g, ' ');
  const has = (text: string, sel: string, decl: string) =>
    squash(body(text, sel))
      .split(';')
      .map((d) => d.trim())
      .includes(decl);
  const G = 'minmax(0, 1fr) 240px 210px';

  it('there is a desktop block, and one of them holds the home row', () => {
    expect(blocks.length).toBeGreaterThan(0);
    expect(homeAt.length).toBe(1);
  });

  it("no later rule re-sets a property the home row's desktop block sets on that selector", () => {
    const later = raw.slice(ends[homeAt[0]!]);
    expect(later.length).toBeGreaterThan(0);
    const props = (b: string) =>
      b
        .split(';')
        .map((d) => d.split(':')[0]!.trim().toLowerCase())
        .filter(Boolean);
    // A shorthand re-sets its longhands and the reverse: margin and margin-top, grid-template and grid-template-columns; `all` re-sets everything.
    const overlaps = (a: string, b: string) => a === b || a === 'all' || a.startsWith(`${b}-`) || b.startsWith(`${a}-`);
    // The same selector, however it is spaced.
    const desktopRules = rulesOf(desktop).map((d) => ({ selectors: d.selectors.map(squash), props: props(d.body) }));
    for (const r of rulesOf(later)) {
      for (const sel of r.selectors.map(squash)) {
        if (!/\.(working|group-card|group-row|group-head)(?![\w-])/.test(sel)) continue;
        const set = desktopRules.filter((d) => d.selectors.includes(sel)).flatMap((d) => d.props);
        const again = props(r.body).filter((p) => set.some((q) => overlaps(p, q)));
        expect(again, `${sel} { ${again.join('; ')} }`).toEqual([]);
      }
    }
  });

  it('main is 960 px wide from 1024 px and 640 px below', () => {
    // `main`'s rule has a 1024 px block of its own, apart from the home row's.
    expect(has(blocks.find((b) => rulesOf(b).some((r) => r.selectors.includes('main'))) ?? '', 'main', 'max-width: 960px')).toBe(true);
    expect(has(outside, 'main', 'max-width: 640px')).toBe(true);
  });

  it('the card and the row share one grid of a 240 px and a 210 px column', () => {
    for (const sel of ['.group-card', '.group-row']) {
      const rs = rulesOf(desktop).filter((r) => r.selectors.includes(sel));
      const cols = rs.flatMap((r) => [...r.body.matchAll(/grid-template-columns\s*:\s*([^;]+)/g)].map((m) => squash(m[1]!.trim())));
      expect(cols).toEqual([G]);
      expect(has(desktop, sel, 'display: grid')).toBe(true);
    }
    expect(has(outside, '.row-main', 'min-width: 0')).toBe(true);
    expect(has(outside, '.group-name', 'min-width: 0')).toBe(true);
  });

  it('the state is one line with an ellipsis from 1024 px, and two lines below', () => {
    for (const d of ['display: block', 'white-space: nowrap', 'overflow: hidden', 'text-overflow: ellipsis']) {
      expect(has(desktop, '.working', d)).toBe(true);
    }
    for (const d of ['display: -webkit-box', '-webkit-box-orient: vertical', '-webkit-line-clamp: 2', 'overflow: hidden']) {
      expect(has(outside, '.working', d)).toBe(true);
    }
  });

  it("the name, the dot and the count take the grid's cells only from 1024 px", () => {
    expect(has(desktop, '.group-head', 'display: contents')).toBe(true);
    expect(has(outside, '.group-head', 'display: contents')).toBe(false);
  });

  it('the header row of step names sits over the 240 px column', () => {
    expect(has(desktop, '.lane-head', 'width: 240px')).toBe(true);
    expect(rulesOf(desktop).some((r) => r.selectors.includes('.lane-head::before'))).toBe(false);
  });

  it("the group's whole state is held to a 40em measure", () => {
    expect(has(outside, '.working-line', 'max-width: 40em')).toBe(true);
  });

  it('one face: the only font-family is the system stack on body', () => {
    expect(raw.match(/font-family\s*:/g)!.length).toBe(1);
    for (const m of raw.matchAll(/(^|[^\w-])font\s*:\s*([^;}]*)/g)) expect(m[2]!.trim()).toBe('inherit');
    expect(has(outside, 'body', 'font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif')).toBe(true);
  });
});

/** The adversarial texts at k times 8,000 characters, each built the same way at every size. */
const adversarial = (k: number) => [
  '**['.repeat(640 * k) + 'a](b)**'.repeat(640 * k) + ' (**a'.repeat(320 * k),
  '['.repeat(800 * k) + 'x' + '](#)'.repeat(800 * k) + ' ' + '**a '.repeat(1000 * k),
  '**a '.repeat(2000 * k),
  '[a]('.repeat(2000 * k),
  '['.repeat(4000 * k) + ']'.repeat(4000 * k),
  'A. '.repeat(2667 * k),
];
const ADVERSARIAL = adversarial(1);
const DOUBLED = adversarial(2);

/** One sample: renders again until at least 20 ms have passed, and gives the time per render. */
const sample = (fn: () => unknown) => {
  let count = 0;
  const t0 = performance.now();
  let total = 0;
  do {
    fn();
    count += 1;
    total = performance.now() - t0;
  } while (total < 20);
  return total / count;
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

/** The median of 5 samples of each, per render, interleaved (8k, 16k, 8k, 16k, ...). */
const timings = (at8: () => unknown, at16: () => unknown) => {
  const s8: number[] = [];
  const s16: number[] = [];
  for (let i = 0; i < 5; i++) {
    s8.push(sample(at8));
    s16.push(sample(at16));
  }
  return { t8: median(s8), t16: median(s16) };
};

/** Time per render at 16k over time per render at 8k under 3. */
const scales = (at8: () => unknown, at16: () => unknown, label: string) => {
  const { t8, t16 } = timings(at8, at16);
  expect(t16 / t8, `${label}: ${t8.toFixed(2)} ms at 8k, ${t16.toFixed(2)} ms at 16k`).toBeLessThan(3);
};

/** The best of 3 renders' times, under a ceiling of 500 ms. */
const underCeiling = (fn: () => unknown, label: string) => {
  let min = Infinity;
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now();
    fn();
    min = Math.min(min, performance.now() - t0);
  }
  expect(min, label).toBeLessThan(500);
};

// Every run checks the 500 ms ceiling at 8k, best of 3. The ratio of timings is not steady while other work shares
// the machine, so the scaling from 8k to 16k is checked only on a quiet machine, with WIDEAWAKE_QUIET=1.
const QUIET = process.env.WIDEAWAKE_QUIET === '1';
const QUIET_TIMEOUT = 60_000;

describe('adversarial text: under 500 ms at 8,000 characters in every run; scaling from 8,000 to 16,000 with WIDEAWAKE_QUIET=1', () => {
  const evil = (text: string) => {
    const d = marked2();
    return {
      ...d,
      groups: d.groups.map((g) =>
        g.id === 'alpha' ? { ...g, working: text, waitsOn: text, news: [{ ...g.news[0], text }, ...g.news.slice(1)] } : g,
      ),
      items: d.items.map((it) =>
        it.id === 'q-1' ? { ...it, fields: it.fields.map((f) => (f.name === 'question' ? { ...f, text } : f)) } : it,
      ),
    };
  };
  const s = (text: string, items = true) =>
    state({ display: { ...evil(text), ...(items ? {} : { items: [] }), built: exampleDisplay.built } });

  it("the group's screen takes under 500 ms at 8,000 characters (best of 3)", () => {
    for (const text of ADVERSARIAL) {
      expect(text.length).toBeGreaterThanOrEqual(7900);
      const st = s(text);
      underCeiling(() => renderGroup(st, 'alpha'), text.slice(0, 12));
    }
  });

  it('Home, with items and with none, takes under 500 ms at 8,000 characters (best of 3)', () => {
    for (const text of ADVERSARIAL) {
      expect(text.length).toBeGreaterThanOrEqual(7900);
      for (const items of [true, false]) {
        const st = s(text, items);
        underCeiling(() => renderHome(st, NOW), text.slice(0, 12) + items);
      }
    }
  });

  it('the list takes under 500 ms at 8,000 characters (best of 3)', () => {
    for (const text of ADVERSARIAL) {
      expect(text.length).toBeGreaterThanOrEqual(7900);
      const st = s(text);
      underCeiling(() => renderList(st), text.slice(0, 12));
    }
  });

  it.runIf(QUIET)("WIDEAWAKE_QUIET=1: the group's screen costs under 3 times as much at twice the length", () => {
    ADVERSARIAL.forEach((text, i) => {
      expect(text.length).toBeGreaterThanOrEqual(7900);
      expect(DOUBLED[i]!.length).toBeGreaterThanOrEqual(15800);
      const st = s(text);
      const st16 = s(DOUBLED[i]!);
      scales(() => renderGroup(st, 'alpha'), () => renderGroup(st16, 'alpha'), text.slice(0, 12));
    });
  }, QUIET_TIMEOUT);

  it.runIf(QUIET)('WIDEAWAKE_QUIET=1: Home, with items and with none, costs under 3 times as much at twice the length', () => {
    ADVERSARIAL.forEach((text, i) => {
      expect(text.length).toBeGreaterThanOrEqual(7900);
      expect(DOUBLED[i]!.length).toBeGreaterThanOrEqual(15800);
      for (const items of [true, false]) {
        const st = s(text, items);
        const st16 = s(DOUBLED[i]!, items);
        scales(() => renderHome(st, NOW), () => renderHome(st16, NOW), text.slice(0, 12) + items);
      }
    });
  }, QUIET_TIMEOUT);

  it.runIf(QUIET)('WIDEAWAKE_QUIET=1: the list costs under 3 times as much at twice the length', () => {
    ADVERSARIAL.forEach((text, i) => {
      expect(text.length).toBeGreaterThanOrEqual(7900);
      expect(DOUBLED[i]!.length).toBeGreaterThanOrEqual(15800);
      const st = s(text);
      const st16 = s(DOUBLED[i]!);
      scales(() => renderList(st), () => renderList(st16), text.slice(0, 12));
    });
  }, QUIET_TIMEOUT);
});
