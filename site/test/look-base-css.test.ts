// base.css is loaded instead of app.css: today's rules, in today's order, with every colour a variable.
// Held to app.css and its slot files by reading both; no rule is written out here.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FIXED, ratio, rulesOf, strip, type Rule } from './css-rules.ts';

const BASE = 'site/public/app/look/base.css';

const DARK = '@media (prefers-color-scheme: dark)';
const MORE = '@media (prefers-contrast: more)';
const MORE_DARK = '@media (prefers-contrast: more) and (prefers-color-scheme: dark)';
const LESS_TRANSPARENCY = '@media (prefers-reduced-transparency: reduce)';
/** The at-rule heads of the five blocks of variables, the first one having none. */
const BLOCKS = ['', DARK, MORE, MORE_DARK, LESS_TRANSPARENCY];

const TABLE = [
  'bg', 'card', 'text', 'muted', 'tint', 'hair', 'track', 'danger', 'on-accent', 'accent',
  'accent-fill', 'soft', 'raised', 'chip', 'quiet', 'past', 'well', 'pill', 'pill-rim',
  'hero', 'on-hero', 'hero-soft', 'hero-button', 'on-hero-button', 'peek-1', 'peek-2', 'pile-1', 'pile-2',
  'bar', 'bar-line', 'field-line', 'row-line', 'stage-done', 'use-in', 'use-cached',
  'scrim', 'shadow', 'shadow-card', 'shadow-run', 'shadow-float', 'shadow-sheet', 'shadow-hero',
].map((n) => `--${n}`);

/** Variables that hold a length, not a colour. */
const LENGTHS = ['--strip-clear', '--answer-bar-max'];

/** The rules whose small text base.css draws at 13 px: their font-size is not held to today's. */
const RAISED = [
  '.new-version-tag',
  '.reworked-tag',
  '.answer-foot',
  '.stage',
  '.stage-pill',
  '@media (min-width: 1024px) .lane-head .lane-stage',
  '.pill',
  '.held-tag, .reply-tag',
  '.attention-tag',
  '.unverified',
  '.receipt, .msg-meta',
  '.composer .count',
  '.day-value',
  '.day-name',
];

/** Variables for corners, glass, the card's shadow and type, with today's values: put in before comparing. */
const SHAPE: Record<string, string> = {
  '--r-card': '20px',
  '--r-control': '14px',
  '--r-field': '12px',
  '--r-pill': '999px',
  '--glass': 'var(--card)',
  '--glass-blur': '0px',
  '--card-shadow': '0 1px 3px var(--shadow-card)',
  '--font': '-apple-system, BlinkMacSystemFont, system-ui, sans-serif',
  '--font-title': '-apple-system, BlinkMacSystemFont, system-ui, sans-serif',
  '--w-title': '700',
};
const shape = (value: string) => value.replace(/var\((--[\w-]+)\)/g, (all, name: string) => SHAPE[name] ?? all);

/**
 * Properties base.css adds to a rule. Selector (the rule's only one), property. The first three only today's dark block sets;
 * the last keeps a day's figure on one line at 13 px.
 */
const ADDED: [string, string][] = [
  ['.pill', 'box-shadow'],
  ['.copy-box', 'background'],
  ['.copy-box', 'color'],
  ['.day-value', 'white-space'],
];

const isDark = (r: Rule) => r.ctx[0] === DARK;
const isRoot = (r: Rule) => r.selectors.includes(':root');

const app = readFileSync('site/public/app.css', 'utf8');
const appRules = rulesOf(app);
const slotPaths = [...app.matchAll(/@import url\('([^']+)'\)/g)].map((m) => 'site/public' + m[1]!);
/** The slot files are @imported first, so their rules come before app.css's own. */
const todayAll = [...slotPaths.flatMap((p) => rulesOf(readFileSync(p, 'utf8'))), ...appRules];
const today = todayAll.filter((r) => !isDark(r) && !isRoot(r));
const todayDarkRules = appRules.filter((r) => isDark(r) && !isRoot(r));
/** The .plain- classes that today's sheets name: their rules are today's, not the look's own. */
const plainToday = new Set(todayAll.flatMap((r) => r.selectors.flatMap((s) => s.match(/\.plain-[\w-]+/g) ?? [])));
/** A rule of the look's own, left out of the comparison: every selector starts with a .plain- class that today's sheets do not name. */
const isPlain = (r: Rule) =>
  r.selectors.every((s) => {
    const first = /^\.plain-[\w-]+/.exec(s)?.[0];
    return first !== undefined && !plainToday.has(first);
  });

// base.css is read inside each test, so that a missing file fails the tests one by one.
const baseText = () => readFileSync(BASE, 'utf8');
const baseAll = () => rulesOf(baseText());
const base = () => baseAll().filter((r) => !isRoot(r) && !isPlain(r));

const where = (r: Rule | undefined) => (r ? [...r.ctx, r.selectors.join(', ')].join(' ') : '(no rule)');

/** The variables set by the :root rules whose at-rule heads are exactly this. */
function rootVars(rules: Rule[], head: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rules) {
    if (!isRoot(r) || r.ctx.join(' ') !== head) continue;
    for (const [k, v] of r.decls) if (k.startsWith('--')) out.set(k, v);
  }
  return out;
}

/** Every variable without a fallback replaced by its value; one that no :root sets stays as written. */
function resolve(value: string, vars: Map<string, string>): string {
  let v = value;
  for (let n = 0; n < 5; n++) v = v.replace(/var\((--[\w-]+)\)/g, (all, name: string) => vars.get(name) ?? all);
  return v;
}

/** One spelling for each colour: #fff, #FFFFFF and rgb(255, 255, 255) read the same. */
function canon(value: string): string {
  const rgba = (r: number, g: number, b: number, a: number) => `rgba(${r},${g},${b},${a})`;
  return value
    .replace(/#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g, (_all, h: string) => {
      const six = h.length === 3 ? [...h].map((c) => c + c).join('') : h;
      return rgba(parseInt(six.slice(0, 2), 16), parseInt(six.slice(2, 4), 16), parseInt(six.slice(4, 6), 16), 1);
    })
    .replace(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)/g, (_all, r, g, b, a) =>
      rgba(Number(r), Number(g), Number(b), a === undefined ? 1 : Number(a)),
    )
    .replace(/\s+/g, ' ')
    .trim();
}

/** A value with each gradient, colour variable and fixed colour replaced by C: what is left is everything that is not a colour. */
function blank(value: string): string {
  let v = value;
  for (let m; (m = /(?:repeating-)?(?:linear|radial|conic)-gradient\(/.exec(v)); ) {
    let i = m.index + m[0].length;
    for (let depth = 1; i < v.length && depth > 0; i++) depth += v[i] === '(' ? 1 : v[i] === ')' ? -1 : 0;
    v = v.slice(0, m.index) + 'C' + v.slice(i);
  }
  return v
    .replace(/var\((--[\w-]+)\)/g, (all, name: string) => (LENGTHS.includes(name) ? all : 'C'))
    .replace(/#[0-9a-fA-F]{3,8}\b|(?<![\w-])(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\([^()]*\)|(?<![\w-])(?:white|black|red|green|blue|gray|grey|silver|orange|yellow|navy|maroon|purple)(?![\w-])/gi, 'C')
    .replace(/\s+/g, ' ')
    .trim();
}

// One key for each context, selector and property; the last rule that sets it wins.
const keyOf = (ctx: string, sel: string, prop: string) => JSON.stringify([ctx, sel, prop]);
const partsOf = (key: string) => JSON.parse(key) as [string, string, string];

function valuesOf(rules: Rule[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rules) for (const sel of r.selectors) for (const [prop, val] of r.decls) out.set(keyOf(r.ctx.join(' '), sel, prop), val);
  return out;
}

/** Today's values in dark: the last dark rule whose nested media is the same; else the last with no nested media; else the light value. */
function darkValuesOf(light: Map<string, string>, dark: Rule[]): Map<string, string> {
  const nested = (r: Rule) => r.ctx.slice(1).join(' ');
  const keys = new Set(light.keys());
  const inLight = new Set([...light.keys()].map((k) => JSON.stringify(partsOf(k).slice(1))));
  for (const r of dark)
    for (const sel of r.selectors)
      for (const prop of r.decls.keys())
        if (nested(r) !== '' || !inLight.has(JSON.stringify([sel, prop]))) keys.add(keyOf(nested(r), sel, prop));
  const out = new Map<string, string>();
  for (const key of keys) {
    const [ctx, sel, prop] = partsOf(key);
    const last = (media: string) =>
      dark.filter((r) => nested(r) === media && r.selectors.includes(sel) && r.decls.has(prop)).at(-1)?.decls.get(prop);
    out.set(key, (last(ctx) ?? last('') ?? light.get(key))!);
  }
  return out;
}

type Scheme = 'light' | 'dark';

/** Places where base.css draws another colour than today, on purpose: the value it must draw instead. */
const EXCEPTIONS: { sel: string; prop: string; scheme: Scheme; value: string }[] = [
  { sel: '.hero', prop: 'background', scheme: 'light', value: '#1C1C1E' },
  { sel: '.hero', prop: 'background', scheme: 'dark', value: '#2C2C2E' },
  { sel: '.pill', prop: 'background', scheme: 'light', value: '#E3EEFA' },
  { sel: '.sheet.chat.settled .msg.reply .bubble', prop: 'background', scheme: 'dark', value: '#2C2C2E' },
  { sel: '.earlier-block .msg.reply .bubble', prop: 'background', scheme: 'dark', value: '#2C2C2E' },
];

/** What an added property draws in light, where today sets nothing: an unseen rim, the field's own white with the page's text, one line. */
const UNSET_TODAY: Record<string, string> = {
  '.pill box-shadow': 'inset 0 0 0 1px transparent',
  '.copy-box background': '#FFFFFF',
  '.copy-box color': '#1C1C1E',
  '.day-value white-space': 'nowrap',
};

const PAIRS: [string, string, string[]][] = (
  [
    ['text', ['bg', 'card', 'tint', 'raised', 'quiet', 'bar over bg']],
    ['muted', ['bg', 'card', 'chip', 'raised', 'quiet']],
    ['soft', ['bg', 'card']],
    ['accent', ['bg', 'card', 'tint', 'pill', 'bar over bg']],
    ['danger', ['bg', 'card']],
    ['on-accent', ['accent-fill', 'past']],
    ['on-hero', ['hero']],
    ['hero-soft', ['hero']],
    ['on-hero-button', ['hero-button']],
  ] as [string, string[]][]
).flatMap(([fg, ons]) => ons.map((on): [string, string, string[]] => [fg, on, on.split(' over ')]));

/** The variables in force: the blocks cascade in file order. */
const MODES: { name: string; heads: string[]; atLeast: number }[] = [
  { name: 'light', heads: [''], atLeast: 4.5 },
  { name: 'dark', heads: ['', DARK], atLeast: 4.5 },
  { name: 'light, more contrast', heads: ['', MORE], atLeast: 7 },
  { name: 'dark, more contrast', heads: ['', DARK, MORE, MORE_DARK], atLeast: 7 },
];

describe('the readers read what they claim to', () => {
  it('rulesOf records the at-rule context, and ratio gives the known values', () => {
    const sample = "@import url('/x.css');\n.a, .b  .c { color: #fff; margin: 0 }\n@media (min-width: 1px) { .d { color: red } }\n";
    expect(rulesOf(sample).map((r) => [r.selectors, [...r.decls.keys()], r.ctx])).toEqual([
      [['.a', '.b .c'], ['color', 'margin'], []],
      [['.d'], ['color'], ['@media (min-width: 1px)']],
    ]);
    expect(ratio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(ratio('#FFFFFF', 'rgba(255, 255, 255, .2)', '#000000')).toBeCloseTo(ratio('#FFFFFF', '#333333'), 5);
  });

  it('blank keeps what is not a colour, and canon gives one spelling for a colour', () => {
    expect(blank('1px solid #8E8E93')).toBe('1px solid C');
    expect(blank('0 14px 34px rgba(0, 0, 0, .18)')).toBe(blank('0 14px 34px var(--shadow-hero)'));
    expect(blank('radial-gradient(130% 120% at 100% 0%, #3C3C40 0%, #1C1C1E 58%)')).toBe(blank('var(--hero)'));
    expect(blank('calc(16px + var(--strip-clear))')).toBe('calc(16px + var(--strip-clear))');
    expect(blank('5px solid transparent')).toBe('5px solid transparent');
    expect(canon('1px solid #fff')).toBe(canon('1px  solid rgb(255, 255, 255)'));
    expect(canon('rgba(0, 0, 0, .18)')).toBe(canon('rgba(0,0,0,0.18)'));
  });

  it("today's rules are the six slot files' and then app.css's, without the dark block and the :root variables", () => {
    expect(slotPaths).toHaveLength(6);
    const at = (sel: string) => today.findIndex((r) => r.selectors.includes(sel));
    expect(at('.screen')).toBeGreaterThanOrEqual(0);
    expect(at('.screen')).toBeLessThan(at('.hold-strip'));
    expect(at('.hold-strip')).toBeLessThan(at('.answer-entry'));
    expect(at('.answer-entry')).toBeLessThan(at('.switch-head .plain-link'));
    expect(at('.switch-head .plain-link')).toBeLessThan(at('.home'));
    expect(today.some(isRoot) || today.some(isDark)).toBe(false);
  });

  it("leaves out a .plain- rule of the look's own, never one whose class today's sheets name", () => {
    const left = (css: string) => isPlain(rulesOf(css)[0]!);
    expect(left('.plain-link { color: inherit }')).toBe(false);
    expect(left('.plain-link:hover { color: inherit }')).toBe(false);
    expect(left('.plain-home { color: inherit }')).toBe(true);
    expect(left('.plain-home .plain-link, .plain-list { color: inherit }')).toBe(true);
    expect(left('.plain-home, .back { color: inherit }')).toBe(false);
  });

  it('rulesOf refuses what it cannot read: another at-rule, a property set twice in one rule, or a declaration directly in an at-rule', () => {
    expect(() => rulesOf('@supports (display: grid) { .a { color: red } }')).toThrow('@supports (display: grid)');
    expect(() => rulesOf('@font-face { font-family: a }')).toThrow('@font-face');
    expect(() => rulesOf('@charset "utf-8"; .a { color: red }')).toThrow('@charset');
    expect(() => rulesOf('.a { color: red } @namespace url(a);')).toThrow('@namespace');
    expect(() => rulesOf('@media (min-width: 1px) { .a { color: red } @layer b; }')).toThrow('@layer');
    expect(() => rulesOf('.a, .b { color: red; margin: 0; color: blue }')).toThrow('.a, .b sets color twice');
    // A declaration that stands directly in an at-rule: alone, after a rule and before one.
    expect(() => rulesOf('@media (min-width: 1px) { color: red; }')).toThrow('color: red');
    expect(() => rulesOf('@media (min-width: 1px) { .a { margin: 0 } color: red; }')).toThrow('color: red');
    expect(() => rulesOf('@media (min-width: 1px) { color: red; .a { margin: 0 } }')).toThrow('color: red');
    expect(() => rulesOf("@import url('/x.css');\n@media print { .a { color: red } }\n@keyframes k { 0% { opacity: 0 } }")).not.toThrow();
  });

  it("today's dark value comes from the nested media first, then the plain dark rule, then the light rule", () => {
    const light = valuesOf(rulesOf('.a { color: #111; margin: 0 } @media (min-width: 1px) { .a { color: #222 } .b { color: #333 } }'));
    const dark = rulesOf(`${DARK} { .a { color: #444; box-shadow: none } @media (min-width: 1px) { .a { color: #555 } } }`);
    const got = darkValuesOf(light, dark);
    expect(got.get(keyOf('', '.a', 'color'))).toBe('#444');
    expect(got.get(keyOf('@media (min-width: 1px)', '.a', 'color'))).toBe('#555');
    expect(got.get(keyOf('@media (min-width: 1px)', '.b', 'color'))).toBe('#333');
    expect(got.get(keyOf('', '.a', 'margin'))).toBe('0');
    expect(got.get(keyOf('', '.a', 'box-shadow'))).toBe('none');
  });
});

describe('base.css against app.css and its slot files', () => {
  it('keeps every rule of today, in order', () => {
    const mine = base();
    const problems: string[] = [];
    const used: string[] = [];
    for (let i = 0; i < Math.max(mine.length, today.length); i++) {
      const t = today[i];
      const b = mine[i];
      if (!t || !b) {
        problems.push(`rule ${i}: today ${where(t)}, base.css ${where(b)}`);
        continue;
      }
      const names = [...b.decls.keys()].filter((prop) => {
        const added = !t.decls.has(prop) && b.selectors.length === 1 && ADDED.some(([s, p]) => s === b.selectors[0] && p === prop);
        if (added) used.push(`${b.selectors[0]} ${prop}`);
        return !added;
      });
      if (t.ctx.join(' ') !== b.ctx.join(' ') || t.selectors.join(', ') !== b.selectors.join(', '))
        problems.push(`rule ${i}: today ${where(t)}, base.css ${where(b)}`);
      else if (names.join(' ') !== [...t.decls.keys()].join(' '))
        problems.push(`rule ${i}: ${where(t)}: today sets ${[...t.decls.keys()].join(' ')}, base.css sets ${names.join(' ')}`);
    }
    // The first few only: one rule out of place shifts every rule after it.
    expect(problems.slice(0, 8), `${problems.length} rules differ`).toEqual([]);
    expect(mine).toHaveLength(today.length);
    expect(used.sort()).toEqual(ADDED.map(([s, p]) => `${s} ${p}`).sort());
  });

  it('keeps every value that is not a colour', () => {
    const mine = base();
    const problems: string[] = [];
    today.forEach((t, i) => {
      const b = mine[i];
      for (const [prop, val] of t.decls) {
        if (prop === 'font-size' && RAISED.includes(where(t))) continue;
        const got = b?.decls.get(prop);
        if (got === undefined) problems.push(`${where(t)} { ${prop} }: missing in base.css`);
        else if (blank(shape(got)) !== blank(val)) problems.push(`${where(t)} { ${prop} }: today ${val}, base.css ${got}`);
      }
    });
    expect(problems.slice(0, 20), `${problems.length} values differ`).toEqual([]);
  });

  it.each(['light', 'dark'] as Scheme[])('gives every rule the colour it has today: %s', (scheme) => {
    const rules = baseAll();
    const heads = scheme === 'light' ? [''] : ['', DARK];
    const varsOf = (sheet: Rule[]) => new Map(heads.flatMap((h) => [...rootVars(sheet, h)]));
    const todayVars = varsOf(todayAll);
    const baseVars = varsOf(rules);

    const light = valuesOf(today);
    const want = scheme === 'light' ? light : darkValuesOf(light, todayDarkRules);
    const got = valuesOf(rules.filter((r) => !isRoot(r) && !isPlain(r)));

    const problems: string[] = [];
    const excepted = new Set<string>();
    const raised = new Set(
      today.filter((r) => RAISED.includes(where(r))).flatMap((r) => r.selectors.map((s) => keyOf(r.ctx.join(' '), s, 'font-size'))),
    );
    for (const key of new Set([...want.keys(), ...got.keys()])) {
      if (raised.has(key)) continue;
      const [ctx, sel, prop] = partsOf(key);
      const name = `${ctx ? ctx + ' ' : ''}${sel} { ${prop} }`;
      const b = got.get(key);
      const exception = EXCEPTIONS.find((e) => e.scheme === scheme && e.sel === sel && e.prop === prop);
      const t = exception?.value ?? want.get(key) ?? UNSET_TODAY[`${sel} ${prop}`];
      if (exception) excepted.add(`${sel} ${prop}`);
      if (b === undefined) problems.push(`${scheme}: ${name}: today ${t}, base.css does not set it`);
      else if (t === undefined) problems.push(`${scheme}: ${name}: base.css sets ${b}, today does not set it`);
      else if (canon(resolve(shape(b), baseVars)) !== canon(resolve(t, todayVars)))
        problems.push(`${scheme}: ${name}: today ${resolve(t, todayVars)}, base.css ${resolve(b, baseVars)} (${b})`);
    }
    expect(problems.slice(0, 30), `${problems.length} values differ`).toEqual([]);
    expect([...excepted].sort()).toEqual(EXCEPTIONS.filter((e) => e.scheme === scheme).map((e) => `${e.sel} ${e.prop}`).sort());
  });
});

describe('base.css on its own', () => {
  it('draws the raised text at 13 px, where today draws it smaller', () => {
    const sizes = (rules: Rule[], name: string) => rules.filter((r) => where(r) === name && r.decls.has('font-size')).map((r) => r.decls.get('font-size')!);
    const mine = base();
    expect(new Set(RAISED).size).toBe(14);
    for (const name of RAISED) {
      expect(sizes(mine, name), name).toEqual(['13px']);
      const was = sizes(today, name);
      expect(was, name).toHaveLength(1);
      expect(parseFloat(was[0]!), name).toBeLessThan(13);
    }
  });

  it("sets the variables for shape and type to today's values, in the light block only", () => {
    const rules = baseAll();
    for (const [name, value] of Object.entries(SHAPE)) {
      expect(canon(rootVars(rules, '').get(name) ?? '(not set)'), name).toBe(canon(value));
      for (const head of BLOCKS.slice(1)) expect([...rootVars(rules, head).keys()], head).not.toContain(name);
    }
  });

  it('holds no fixed colour outside :root', () => {
    const found: string[] = [];
    for (const r of baseAll()) {
      if (isRoot(r)) continue;
      for (const [prop, val] of r.decls) {
        if (r.selectors.join(', ') === '.ring' && (prop === 'mask' || prop === '-webkit-mask')) continue;
        if (FIXED.test(val)) found.push(`${where(r)} { ${prop}: ${val} }`);
      }
    }
    expect(found, found.join('\n')).toEqual([]);
  });

  it('sets variables in five blocks, in this order', () => {
    const rules = baseAll();
    const roots = rules.filter(isRoot);
    expect(roots.map((r) => r.ctx.join(' '))).toEqual(BLOCKS);
    for (const r of roots) {
      expect(r.selectors, where(r)).toEqual([':root']);
      expect([...r.decls.keys()].filter((k) => !k.startsWith('--')), where(r)).toEqual([]);
    }
    // None of these media heads stands anywhere else, and each block holds its :root rule alone.
    const heads = [...strip(baseText()).matchAll(/@media[^{]*/g)].map((m) => m[0].trim().replace(/\s+/g, ' '));
    expect(heads.filter((h) => /prefers-color-scheme|prefers-contrast|prefers-reduced-transparency/.test(h))).toEqual(BLOCKS.slice(1));
    for (const head of BLOCKS.slice(1)) expect(rules.filter((r) => r.ctx.includes(head)).map(where), head).toEqual([`${head} :root`]);

    const names = (head: string) => [...rootVars(rules, head).keys()];
    for (const n of [...TABLE, '--answer-bar-max']) expect(names(''), `light block: ${n}`).toContain(n);
    for (const n of TABLE) expect(names(DARK), `dark block: ${n}`).toContain(n);
    expect(names(MORE_DARK).sort()).toEqual(names(MORE).sort());
  });

  it('sets its own values for more contrast and less transparency', () => {
    const rules = baseAll();
    const block = (head: string) => Object.fromEntries([...rootVars(rules, head)].map(([k, v]) => [k, canon(v)]));
    // Name, light, dark.
    const more: [string, string, string][] = [
      // As today's light --bg: on white, a box drawn in --bg on a card would vanish.
      ['--bg', '#F2F2F7', '#000000'],
      ['--text', '#000000', '#FFFFFF'],
      ['--muted', '#3A3A3C', '#D1D1D6'],
      ['--soft', '#2C2C2E', '#E5E5EA'],
      ['--accent', '#004A94', '#8CC4FF'],
      ['--accent-fill', '#004A94', '#0A55A8'],
      ['--danger', '#9B1C18', '#FF9A94'],
      ['--hair', '#8E8E93', '#8E8E93'],
      ['--row-line', '#8E8E93', '#8E8E93'],
      ['--bar-line', '#8E8E93', '#8E8E93'],
      ['--field-line', '#8E8E93', '#8E8E93'],
      ['--hero', '#000000', '#1C1C1E'],
      ['--hero-soft', '#FFFFFF', '#FFFFFF'],
      ['--past', '#3A3A3C', '#48484A'],
      ['--pill', '#EAF2FB', '#0B2A4A'],
      ['--bar', '#FFFFFF', '#1C1C1E'],
    ];
    expect(block(MORE)).toEqual(Object.fromEntries(more.map(([name, light]) => [name, canon(light)])));
    expect(block(MORE_DARK)).toEqual(Object.fromEntries(more.map(([name, , dark]) => [name, canon(dark)])));
    const solid = ['--bar', '--peek-1', '--peek-2', '--pile-1', '--pile-2'];
    expect(block(LESS_TRANSPARENCY)).toEqual(Object.fromEntries(solid.map((name) => [name, 'var(--card)'])));
  });

  it('uses no variable that is not set', () => {
    const rules = baseAll();
    const set = rootVars(rules, '');
    const unset: string[] = [];
    for (const r of rules)
      for (const [prop, val] of r.decls)
        for (const m of val.matchAll(/var\(\s*(--[\w-]+)\s*([,)])/g))
          if (m[2] === ')' && m[1] !== '--strip-clear' && !set.has(m[1]!)) unset.push(`${where(r)} { ${prop} }: ${m[1]}`);
    expect(unset, unset.join('\n')).toEqual([]);
  });

  it.each(PAIRS)('%s on %s reads', (fg, _on, layers) => {
    const rules = baseAll();
    for (const mode of MODES) {
      const vars = new Map(mode.heads.flatMap((h) => [...rootVars(rules, h)]));
      const value = (name: string) => {
        const v = vars.get(`--${name}`);
        if (v === undefined) throw new Error(`${mode.name}: --${name} is not set`);
        return resolve(v, vars);
      };
      const got = ratio(value(fg), ...layers.map(value));
      expect(got, `${mode.name}: ${fg} on ${layers.join(' over ')}`).toBeGreaterThanOrEqual(mode.atLeast);
    }
  });

  it('draws tracks in --track: the accent stands out on it, and --hair is for lines', () => {
    const rules = baseAll();
    for (const mode of MODES) {
      const vars = new Map(mode.heads.flatMap((h) => [...rootVars(rules, h)]));
      const got = ratio(resolve('var(--accent)', vars), resolve('var(--track)', vars));
      expect(got, `${mode.name}: accent on track`).toBeGreaterThanOrEqual(3);
    }
    const filled: string[] = [];
    for (const r of rules)
      if (!isRoot(r))
        for (const [prop, val] of r.decls)
          if (prop.startsWith('background') && /var\(\s*--hair\s*[,)]/.test(val)) filled.push(`${where(r)} { ${prop}: ${val} }`);
    expect(filled, filled.join('\n')).toEqual([]);
  });

  // Two variables with one value in every mode could be swapped and every colour test would still pass, so their users are held by name.
  it('uses each variable that could be swapped unseen in its own place', () => {
    const rules = baseAll();
    const heads = MODES.flatMap((m) => [m.heads, [...m.heads, LESS_TRANSPARENCY]]);
    const vars = heads.map((hs) => new Map(hs.flatMap((h) => [...rootVars(rules, h)])));
    const alike = new Map<string, string[]>();
    for (const name of TABLE) {
      const values = vars.map((v) => canon(resolve(`var(${name})`, v))).join(' | ');
      alike.set(values, [...(alike.get(values) ?? []), name]);
    }
    expect([...alike.values()].filter((g) => g.length > 1)).toEqual([
      ['--on-accent', '--on-hero', '--hero-button'],
      ['--chip', '--quiet'],
      ['--shadow-sheet', '--shadow-hero'],
    ]);
    // --raised and --track match no other variable today; they are held all the same.
    const rings = Array.from({ length: 21 }, (_, i) => `.ring-${i * 5}`);
    const held: [string, string[]][] = [
      ['--track', ['.stage::before', '.ring', ...rings, '.run-bar', '.bar-track', '.key::before', 'a.role-row:active']],
      ['--chip', ['.held-tag']],
      ['--quiet', ['.sheet.chat.settled .msg.reply .bubble', '.earlier-block .msg.reply .bubble']],
      ['--on-accent', ['.button', '.role-primary', '.msg.mine .bubble', '.send', '.group-waiting .start']],
      ['--on-hero', ['.hero']],
      ['--hero-button', ['.start']],
      ['--raised', ['.stack-card', '.composer textarea', '.copy-box']],
      ['--shadow-sheet', ['.sheet-body']],
      ['--shadow-hero', ['.hero']],
    ];
    for (const [name, selectors] of held) {
      const use = new RegExp(`var\\(\\s*${name}\\s*[,)]`);
      const users = rules.filter((r) => !isRoot(r) && [...r.decls.values()].some((v) => use.test(v))).flatMap((r) => r.selectors);
      expect([...new Set(users)].sort(), name).toEqual([...selectors].sort());
    }
  });

  // Whichever rule it is in, at-rules and today's own .plain-link included. Nothing is let through: another unit, or a
  // min-height of 0, fails here and has to be named.
  it('sets no min-height under 44 px in a rule with a .plain- selector', () => {
    const heights = baseAll()
      .filter((r) => r.decls.has('min-height') && r.selectors.some((s) => s.includes('.plain-')))
      .map((r): [string, string] => [where(r), r.decls.get('min-height')!]);
    expect(heights.length).toBeGreaterThan(0);
    const low = heights.filter(([, v]) => !/^\d+(\.\d+)?px$/.test(v) || parseFloat(v) < 44);
    expect(low).toEqual([]);
  });

  it('loads nothing from outside', () => {
    const css = baseText().replace(/\/\*[\s\S]*?\*\//g, '');
    const urls = [...css.matchAll(/url\(\s*['"]?([^'")]*)/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.filter((u) => !u.startsWith('/app/'))).toEqual([]);
    expect(css).not.toMatch(/@import/);
  });
});
