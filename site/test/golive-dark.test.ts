// Dark mode: one dark block in app.css, right before the polish marker. Read from the stylesheet's own rules and the page's metas.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Decls = Map<string, string>;
type Rule = { selectors: string[]; decls: Decls; ctx: string[] };

/** Comments and @import lines dropped. */
function strip(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@import[^;]*;/g, '');
}

/** The stylesheet's rules, nested at-rule blocks flattened; ctx lists the enclosing at-rule heads, outermost first. */
function rulesOf(css: string): Rule[] {
  const src = strip(css);
  const out: Rule[] = [];
  let head = '';
  const stack: string[] = [];
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '{') {
      stack.push(head.trim().replace(/\s+/g, ' '));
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
        out.push({
          selectors: sel.split(',').map((s) => s.trim().replace(/\s+/g, ' ')),
          decls,
          ctx: stack.filter((s) => s.startsWith('@')),
        });
      }
    } else head += c;
  }
  return out;
}

/** The heads of the top-level blocks in order, and any text after the last one. */
function topLevel(css: string): { heads: string[]; trailing: string } {
  const src = strip(css);
  const heads: string[] = [];
  let depth = 0;
  let tail = '';
  for (const c of src) {
    if (c === '{') {
      if (depth === 0) {
        heads.push(tail.trim().replace(/\s+/g, ' '));
        tail = '';
      }
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0) tail = '';
    } else if (depth === 0) tail += c;
  }
  return { heads, trailing: tail.trim() };
}

const DARK_HEAD = /^@media \(prefers-color-scheme: dark\)$/;
const isDark = (r: Rule) => r.ctx.length > 0 && DARK_HEAD.test(r.ctx[0]!);
// A fixed colour in a value: hex, any colour function, or a named colour as a whole word. Never transparent, currentColor, inherit, none or CanvasText.
const FIXED =
  /#[0-9a-fA-F]{3,8}\b|(?<![\w-])(?:rgba?|hsla?|color-mix|oklch|oklab|lab|lch|hwb)\(|(?<![\w-])(?:white|black|red|green|blue|gray|grey|silver|orange|yellow|navy|maroon|purple)(?![\w-])/i;

const css = readFileSync('site/public/app.css', 'utf8');
const html = readFileSync('site/public/index.html', 'utf8');
const appRules = rulesOf(css);
const darkRules = appRules.filter(isDark);
const lightRules = appRules.filter((r) => !isDark(r));

const slotPaths = [...css.matchAll(/@import url\('([^']+)'\)/g)].map((m) => 'site/public' + m[1]!);
const slotRules = slotPaths.map((p) => ({ path: p, rules: rulesOf(readFileSync(p, 'utf8')) }));

// Colours that are dark-safe by design: exact selector + property, each with its reason.
const ALLOW: [string, string, string][] = [
  ['.ring', 'mask', '#000 is a mask stop, not a colour'],
  ['.ring', '-webkit-mask', '#000 is a mask stop, not a colour'],
  ['.hero', 'color', 'white text on the dark hero in both schemes'],
  ['.hero-label', 'color', 'light text on the always-dark hero'],
  ['.hero-sub', 'color', 'light text on the always-dark hero'],
];
// box-shadow anywhere: shadows are dark-safe.
const allowed = (sel: string, prop: string) => prop === 'box-shadow' || ALLOW.some(([s, p]) => s === sel && p === prop);

/** A dark rule's own media context: the at-rule heads nested inside the dark block. */
const darkMedia = (d: Rule) => d.ctx.slice(1);
/** A dark rule can override a light rule when its nested media is empty or the very same as the light rule's. */
const mediaFits = (d: Rule, light: Rule) => darkMedia(d).length === 0 || darkMedia(d).join(' | ') === light.ctx.join(' | ');
/** The dark rules that apply on a phone: no nested media. */
const phoneRules = darkRules.filter((r) => darkMedia(r).length === 0);

/** Rules with a fixed colour outside the dark block and outside :root, that lack a dark rule for the same selector and property. */
function uncovered(rules: Rule[], dark: Rule[]): string[] {
  const missing = new Set<string>();
  for (const r of rules) {
    if (isDark(r) || r.selectors.includes(':root')) continue;
    for (const [prop, val] of r.decls) {
      if (!FIXED.test(val)) continue;
      for (const sel of r.selectors) {
        if (allowed(sel, prop)) continue;
        if (dark.some((d) => d.selectors.includes(sel) && d.decls.has(prop) && mediaFits(d, r))) continue;
        missing.add(`${r.ctx.length ? r.ctx.join(' ') + ' ' : ''}${sel} { ${prop}: ${val} } has no dark override`);
      }
    }
  }
  return [...missing];
}

// Colour maths.
type RGBA = { r: number; g: number; b: number; a: number };

function parseColor(s: string): RGBA {
  const v = s.trim();
  let m = /^#([0-9a-fA-F]{3})$/.exec(v);
  if (m) {
    const h = m[1]!;
    return { r: parseInt(h[0]! + h[0]!, 16), g: parseInt(h[1]! + h[1]!, 16), b: parseInt(h[2]! + h[2]!, 16), a: 1 };
  }
  m = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(v);
  if (m) {
    const h = m[1]!;
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: m[2] ? parseInt(m[2], 16) / 255 : 1 };
  }
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(v);
  if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  throw new Error(`not a plain colour: ${s}`);
}

const over = (top: RGBA, bottom: RGBA): RGBA => ({
  r: top.r * top.a + bottom.r * (1 - top.a),
  g: top.g * top.a + bottom.g * (1 - top.a),
  b: top.b * top.a + bottom.b * (1 - top.a),
  a: 1,
});

const lin = (c: number) => {
  const x = c / 255;
  return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
};
const lum = (c: RGBA) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);

/** WCAG contrast of text over background layers listed top to bottom; the last layer must be opaque. */
function ratio(fg: string, ...layers: string[]): number {
  let bg = parseColor(layers[layers.length - 1]!);
  if (bg.a !== 1) throw new Error(`bottom layer is not opaque: ${layers[layers.length - 1]}`);
  for (let i = layers.length - 2; i >= 0; i--) bg = over(parseColor(layers[i]!), bg);
  const f = over(parseColor(fg), bg);
  const [hi, lo] = [lum(f), lum(bg)].sort((a, b) => b - a) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// Dark values, read from the dark block.
function darkTokens(): Map<string, string> {
  const t = new Map<string, string>();
  for (const r of darkRules) {
    if (!r.selectors.includes(':root')) continue;
    for (const [k, v] of r.decls) if (k.startsWith('--')) t.set(k, v);
  }
  return t;
}
function lightTokens(): Map<string, string> {
  const t = new Map<string, string>();
  for (const r of lightRules) {
    if (!r.selectors.includes(':root') || r.ctx.length) continue;
    for (const [k, v] of r.decls) if (k.startsWith('--')) t.set(k, v);
  }
  return t;
}

function resolve(value: string): string {
  const t = darkTokens();
  let v = value;
  for (let n = 0; n < 5 && v.includes('var('); n++) {
    v = v.replace(/var\((--[\w-]+)\)/g, (_all, name: string) => {
      const got = t.get(name);
      if (got === undefined) throw new Error(`the dark block does not set ${name}`);
      return got;
    });
  }
  return v;
}

/** A named token's dark value. */
const tok = (name: string) => resolve(`var(${name})`);

/** A selector's property as it reads in dark: the last dark rule that sets it, else the last light rule, variables resolved from the dark tokens. */
function dv(sel: string, prop: string): string {
  const pick = (rules: Rule[]) => {
    let got: string | undefined;
    for (const r of rules) if (r.selectors.includes(sel) && r.decls.has(prop)) got = r.decls.get(prop);
    return got;
  };
  const raw = pick(phoneRules) ?? pick(lightRules);
  if (raw === undefined) throw new Error(`no rule sets ${prop} on ${sel}`);
  return resolve(raw);
}

describe('the readers read what they claim to', () => {
  it('rulesOf records the at-rule context and topLevel the order of top-level blocks', () => {
    const sample = '@import url(\'/x.css\');\n.a { color: #fff }\n@media (min-width: 1px) { .b { color: red } }\n@media (prefers-color-scheme: dark) { .a { color: #000 } }\n';
    const r = rulesOf(sample);
    expect(r.map((x) => [x.selectors[0], x.ctx.length])).toEqual([['.a', 0], ['.b', 1], ['.a', 1]]);
    expect(isDark(r[2]!)).toBe(true);
    expect(isDark(r[1]!)).toBe(false);
    const top = topLevel(sample);
    expect(top.heads).toEqual(['.a', '@media (min-width: 1px)', '@media (prefers-color-scheme: dark)']);
    expect(top.trailing).toBe('');
  });

  it('the contrast maths gives the known values', () => {
    expect(ratio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(ratio('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 5);
    // a 20% white overlay on black composites to #333333 (255 x .2 = 51) before the ratio is taken
    expect(ratio('#FFFFFF', 'rgba(255, 255, 255, .2)', '#000000')).toBeCloseTo(ratio('#FFFFFF', '#333333'), 5);
  });

  it('the allow-list names only rules that exist in app.css', () => {
    for (const [sel, prop] of ALLOW) {
      expect(lightRules.some((r) => r.selectors.includes(sel) && r.decls.has(prop)), `${sel} { ${prop} }`).toBe(true);
    }
  });

  it('the stylesheet imports its six slot files and each one is read', () => {
    expect(slotPaths).toHaveLength(6);
    for (const p of slotPaths) expect(existsSync(p), p).toBe(true);
  });
});

describe('1. coverage: every fixed colour outside the dark block has a dark override', () => {
  it('app.css', () => {
    const missing = uncovered(lightRules, darkRules);
    expect(missing, missing.join('\n')).toEqual([]);
  });

  for (const slot of slotRules) {
    it(slot.path, () => {
      const missing = uncovered(slot.rules, darkRules);
      expect(missing, missing.join('\n')).toEqual([]);
    });
  }
});

describe('1b. the readers for coverage and fixed colours', () => {
  it('FIXED catches every colour form and none of the keywords that are not a fixed colour', () => {
    const caught = [
      '#fff', '#ABCDEF', '#12345678', 'rgb(1, 2, 3)', 'rgba(1, 2, 3, .5)', 'hsl(10 20% 30%)', 'hsla(10, 20%, 30%, .5)',
      'color-mix(in srgb, red 50%, blue)', 'oklch(60% .1 20)', 'oklab(60% .1 .1)', 'lab(50% 10 10)', 'lch(50% 10 10)', 'hwb(10 20% 30%)',
      'white', 'black', 'red', 'green', 'blue', 'gray', 'grey', 'silver', 'orange', 'yellow', 'navy', 'maroon', 'purple', 'WHITE',
      '1px solid white', 'linear-gradient(red, blue)',
    ];
    for (const v of caught) expect(FIXED.test(v), v).toBe(true);
    const free = ['transparent', 'currentColor', 'inherit', 'none', 'CanvasText', 'var(--text)', 'var(--red-ish)', '1px solid var(--hair)', '0'];
    for (const v of free) expect(FIXED.test(v), v).toBe(false);
  });

  it('a dark rule inside a nested media does not cover a light rule with no media, but one with the same media does', () => {
    const light = rulesOf('.a { color: #fff } @media (min-width: 1024px) { .b { color: #fff } }');
    const darkNested = rulesOf('@media (prefers-color-scheme: dark) { @media (min-width: 1024px) { .a { color: #000 } .b { color: #000 } } }').filter(isDark);
    expect(uncovered(light, darkNested)).toHaveLength(1);
    expect(uncovered(light, darkNested)[0]).toContain('.a');
    const darkPlain = rulesOf('@media (prefers-color-scheme: dark) { .a { color: #000 } .b { color: #000 } }').filter(isDark);
    expect(uncovered(light, darkPlain)).toEqual([]);
  });

  it('dv reads only the dark rules with no nested media', () => {
    const wide = rulesOf('@media (prefers-color-scheme: dark) { @media (min-width: 1024px) { .answer-bar { background: var(--card) } } }').filter(isDark);
    expect(wide.every((r) => darkMedia(r).length > 0)).toBe(true);
    expect(phoneRules.some((r) => r.selectors.includes('.answer-bar') && r.decls.get('background') === 'var(--card)')).toBe(false);
    expect(dv('.answer-bar', 'background')).toMatch(/^rgba\(/);
  });
});

// Same-element cascade: the page puts classes together on one element; a dark `.x` line, later and as specific, beats a light `.y` line for the same property.
const BARE_CLASS = /^\.[a-z][a-z0-9-]*$/;
const COMPOUND = /^(?:\.[a-z][a-z0-9-]*){2,}$/;
const CLASS_LIST =/^[a-z][a-z0-9-]*( [a-z][a-z0-9-]*)+$/;

function jsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = `${dir}/${name}`;
    if (statSync(p).isDirectory()) out.push(...jsFiles(p));
    else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

/** Every quoted string in the sources that reads as a list of two or more class-like words. */
function classLists(sources: string[]): string[][] {
  const lists: string[][] = [];
  for (const src of sources)
    for (const m of src.matchAll(/'([^'\\\n]*)'|"([^"\\\n]*)"|`([^`\\$\n]*)`/g)) {
      const s = m[1] ?? m[2] ?? m[3] ?? '';
      if (CLASS_LIST.test(s)) lists.push(s.split(' '));
    }
  return lists;
}

/** Clashes as `.x + .y { P }`. */
function sameElementClashes(dark: Rule[], light: Rule[], lists: string[][]): string[] {
  const together = new Map<string, Set<string>>();
  for (const l of lists)
    for (const a of l)
      for (const b of l) if (a !== b) (together.get(`.${a}`) ?? together.set(`.${a}`, new Set()).get(`.${a}`)!).add(`.${b}`);
  const clashes = new Set<string>();
  dark.forEach((d, at) => {
    if (d.selectors.includes(':root')) return;
    for (const x of d.selectors) {
      if (!BARE_CLASS.test(x)) continue;
      for (const prop of d.decls.keys())
        for (const y of together.get(x) ?? []) {
          // In light, .y must have won: its rule setting the property comes after .x's (or .x sets none).
          const lastLight = (sel: string) => {
            let got = -1;
            light.forEach((r, i) => {
              if (!isDark(r) && r.selectors.includes(sel) && r.decls.has(prop)) got = i;
            });
            return got;
          };
          if (lastLight(y) < 0 || lastLight(y) < lastLight(x)) continue;
          // A rule outside the dark block whose selector is a compound of classes that are all on the element is more specific and decides the property in both schemes.
          // Judged per element: the pair is skipped only when every class list holding both .x and .y carries such a compound.
          const together2 = lists.filter((l) => l.includes(x.slice(1)) && l.includes(y.slice(1)));
          const decidedOn = (l: string[]) =>
            light.some(
              (r) =>
                r.ctx.length === 0 &&
                r.decls.has(prop) &&
                r.selectors.some((s) => COMPOUND.test(s) && s.slice(1).split('.').every((c) => l.includes(c))),
            );
          if (together2.length > 0 && together2.every(decidedOn)) continue;
          // The dark .x value is the very string y has in light: y's tokens resolve to their dark values, so the element reads the same.
          const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
          if (norm(d.decls.get(prop)!) === norm(light[lastLight(y)]!.decls.get(prop)!)) continue;
          // A later dark .y answers it when it applies wherever the dark .x does: phone-wide, or in the same nested block.
          const answers = (e: Rule) => e.ctx.length === 1 || e.ctx.join(' | ') === d.ctx.join(' | ');
          if (dark.some((e, i) => i > at && answers(e) && e.selectors.includes(y) && e.decls.has(prop))) continue;
          clashes.add(`${x} + ${y} { ${prop} }`);
        }
    }
  });
  return [...clashes];
}

describe('2b. same-element cascade: a dark class line never silently beats another class on the same element', () => {
  const sources = jsFiles('site/public/app').map((p) => readFileSync(p, 'utf8'));
  const lists = classLists(sources);
  // The slot files are @imported first, so their rules come before app.css's own.
  const lightAll = [...slotRules.flatMap((s) => s.rules), ...lightRules];

  it('the readers find the class lists the page draws', () => {
    expect(lists.some((l) => l.includes('button') && l.includes('role-text'))).toBe(true);
    expect(lists.some((l) => l.includes('send') && l.includes('role-secondary'))).toBe(true);
  });

  it('the clash reader reports a later dark rule that beats a light rule, and not one the dark block answers after it', () => {
    const l = rulesOf('.y { color: #111 }');
    const bad = rulesOf('@media (prefers-color-scheme: dark) { .x { color: #fff } }').filter(isDark);
    const fixed = rulesOf('@media (prefers-color-scheme: dark) { .x { color: #fff } .y { color: #eee } }').filter(isDark);
    expect(sameElementClashes(bad, l, [['x', 'y']])).toEqual(['.x + .y { color }']);
    expect(sameElementClashes(fixed, l, [['x', 'y']])).toEqual([]);
  });

  it('a clash needs the light .y rule after the light .x rule; if .x already won in light, dark changes nothing', () => {
    const dark = rulesOf('@media (prefers-color-scheme: dark) { .x { color: #fff } }').filter(isDark);
    const yWon = rulesOf('.x { color: #000 } .y { color: #111 }');
    const xWon = rulesOf('.y { color: #111 } .x { color: #000 }');
    expect(sameElementClashes(dark, yWon, [['x', 'y']])).toEqual(['.x + .y { color }']);
    expect(sameElementClashes(dark, xWon, [['x', 'y']])).toEqual([]);
  });

  it('a pair is skipped when the dark .x value is the same string as the light .y value, and still a clash when it differs', () => {
    const light = rulesOf('.x { color: var(--a) } .y { color: var(--accent) }');
    const same = rulesOf('@media (prefers-color-scheme: dark) { .x { color:  var(--accent) } }').filter(isDark);
    const other = rulesOf('@media (prefers-color-scheme: dark) { .x { color: var(--danger) } }').filter(isDark);
    expect(sameElementClashes(same, light, [['x', 'y']])).toEqual([]);
    expect(sameElementClashes(other, light, [['x', 'y']])).toEqual(['.x + .y { color }']);
  });

  it('a compound rule whose classes are all on the element decides the property and skips the pair; one that is not all on it does not', () => {
    const dark = rulesOf('@media (prefers-color-scheme: dark) { .x { color: #fff } }').filter(isDark);
    const on = rulesOf('.x { color: #000 } .y { color: #111 } .y.x { color: #222 }');
    const off = rulesOf('.x { color: #000 } .y { color: #111 } .y.z { color: #222 }');
    expect(sameElementClashes(dark, on, [['x', 'y']])).toEqual([]);
    expect(sameElementClashes(dark, off, [['x', 'y']])).toEqual(['.x + .y { color }']);
    expect(sameElementClashes(dark, off, [['x', 'y', 'z']])).toEqual([]);
  });

  it('the compound skip is judged per element: a compound on one element does not silence the pair on another element without it', () => {
    const dark = rulesOf('@media (prefers-color-scheme: dark) { .x { color: #fff } }').filter(isDark);
    const light = rulesOf('.x { color: #000 } .y { color: #111 } .y.z { color: #222 }');
    expect(sameElementClashes(dark, light, [['x', 'y', 'z'], ['x', 'y']])).toEqual(['.x + .y { color }']);
    expect(sameElementClashes(dark, light, [['x', 'y', 'z'], ['x', 'y', 'z', 'w']])).toEqual([]);
    expect(sameElementClashes(dark, light, [['x', 'y'], ['x', 'y', 'z']])).toEqual(['.x + .y { color }']);
  });

  it('a compound that only applies on wide screens does not decide the pair on a phone', () => {
    const dark = rulesOf('@media (prefers-color-scheme: dark) { .x { color: #fff } }').filter(isDark);
    const light = rulesOf('.x { color: #000 } .y { color: #111 } @media (min-width: 1024px) { .x.y { color: #222 } }');
    expect(sameElementClashes(dark, light, [['x', 'y']])).toEqual(['.x + .y { color }']);
  });

  it('inside a nested media block, a later dark .y in the same block answers a dark .x there', () => {
    const light = rulesOf('.x { color: #000 } .y { color: #111 }');
    const sameBlock = rulesOf(
      '@media (prefers-color-scheme: dark) { @media (min-width: 1024px) { .x { color: #fff } .y { color: #eee } } }',
    ).filter(isDark);
    expect(sameElementClashes(sameBlock, light, [['x', 'y']])).toEqual([]);
  });

  it('a later dark .y answers the pair only on a phone: one inside a nested min-width block does not', () => {
    const light = rulesOf('.x { color: #000 } .y { color: #111 }');
    const wideOnly = rulesOf(
      '@media (prefers-color-scheme: dark) { .x { color: #fff } @media (min-width: 1024px) { .y { color: #eee } } }',
    ).filter(isDark);
    expect(sameElementClashes(wideOnly, light, [['x', 'y']])).toEqual(['.x + .y { color }']);
  });

  it('no clashes', () => {
    const clashes = sameElementClashes(darkRules, lightAll, lists);
    expect(clashes, clashes.join('\n')).toEqual([]);
  });
});

describe('2. tokens: the dark :root sets every named colour the light :root sets, plus --accent-fill', () => {
  it('names', () => {
    const light = [...lightTokens().keys()];
    expect(light.length).toBeGreaterThan(0);
    const dark = darkTokens();
    const missing = [...light, '--accent-fill'].filter((n) => !dark.has(n));
    expect(missing, 'not set in the dark :root: ' + missing.join(', ')).toEqual([]);
  });
});

// Raised surfaces: the stack card, the composer field and the copy box.
const RAISED: [string, string][] = [
  ['.stack-card', 'background'],
  ['.composer textarea', 'background'],
  ['.copy-box', 'background'],
];
const raisedName = ([s]: [string, string]) => s;

type Case = { name: string; run: () => number };
const cases: Case[] = [];
const add = (name: string, run: () => number) => cases.push({ name, run });

add('text on card', () => ratio(tok('--text'), tok('--card')));
add('muted on card', () => ratio(tok('--muted'), tok('--card')));
add('accent on card', () => ratio(tok('--accent'), tok('--card')));
add('accent on tint', () => ratio(tok('--accent'), tok('--tint')));
add('danger on card', () => ratio(tok('--danger'), tok('--card')));
add('danger on bg', () => ratio(tok('--danger'), tok('--bg')));
add('danger on #2C2C2E', () => ratio(tok('--danger'), '#2C2C2E'));
add('on-accent on accent-fill', () => ratio(tok('--on-accent'), tok('--accent-fill')));
for (const r of RAISED) {
  add(`muted on raised (${raisedName(r)})`, () => ratio(tok('--muted'), dv(...r)));
  add(`accent on raised (${raisedName(r)})`, () => ratio(tok('--accent'), dv(...r)));
  add(`danger on raised (${raisedName(r)})`, () => ratio(tok('--danger'), dv(...r)));
}
// Secondary text that was a fixed #48484A.
for (const sel of ['.working', '.model-nums', '.place-out']) add(`secondary text ${sel} on card`, () => ratio(dv(sel, 'color'), tok('--card')));
add('secondary text .stage-pill on its own background', () => ratio(dv('.stage-pill', 'color'), dv('.stage-pill', 'background')));
// The hero label and sub line over both stops of the dark hero gradient.
for (const sel of ['.hero-label', '.hero-sub']) {
  add(`${sel} on the hero (lightest stop)`, () => {
    const stops = dv('.hero', 'background').match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) ?? [];
    if (stops.length < 2) throw new Error('the dark .hero background has no gradient stops');
    return Math.min(...stops.map((s) => ratio(dv(sel, 'color'), s)));
  });
}
add('.hero text on the hero', () => {
  const stops = dv('.hero', 'background').match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g) ?? [];
  if (stops.length < 2) throw new Error('the dark .hero background has no gradient stops');
  return Math.min(...stops.map((s) => ratio(dv('.hero', 'color'), s)));
});
add('Start text on its white button', () => ratio(dv('.start', 'color'), dv('.start', 'background')));
// Filled buttons: text on the fill.
for (const sel of ['.button', '.role-primary', '.send', '.msg.mine .bubble', '.group-waiting .start']) {
  add(`filled ${sel}`, () => ratio(dv(sel, 'color'), dv(sel, 'background')));
}
// Red trouble text and the failed-write line, on the surfaces they sit on.
for (const sel of ['.write-failed', '.run-attention', '.tone-trouble', '.composer .count.over']) {
  add(`${sel} on card`, () => ratio(dv(sel, 'color'), tok('--card')));
  add(`${sel} on bg`, () => ratio(dv(sel, 'color'), tok('--bg')));
}
// Accent on the tinted and pill surfaces.
add('.pill on card', () => ratio(dv('.pill', 'color'), dv('.pill', 'background'), tok('--card')));
add('.pill on bg (inside an option row)', () => ratio(dv('.pill', 'color'), dv('.pill', 'background'), tok('--bg')));
add('.capsule on its tint', () => ratio(dv('.capsule', 'color'), dv('.capsule', 'background')));
// Bars: the translucent bar over the black page.
add('text on the answer bar over bg', () => ratio(tok('--text'), dv('.answer-bar', 'background'), tok('--bg')));
add('text on the composer over bg', () => ratio(tok('--text'), dv('.composer', 'background'), tok('--bg')));
add('muted on the answer bar over bg', () => ratio(tok('--muted'), dv('.answer-bar', 'background'), tok('--bg')));
add('muted on the composer over bg', () => ratio(tok('--muted'), dv('.composer', 'background'), tok('--bg')));
// The pill over the recommended option's tint, and the run's attention line on the hero's #2C2C2E stop.
add('.pill on tint (the recommended option)', () => ratio(dv('.pill', 'color'), dv('.pill', 'background'), tok('--tint')));
add('.run-attention on the hero #2C2C2E stop', () => ratio(dv('.run-attention', 'color'), '#2C2C2E'));
add('composer field text on its field', () => ratio(tok('--text'), dv('.composer textarea', 'background')));

describe('3. contrast in dark is at least 4.5 for every pair', () => {
  for (const c of cases) {
    it(c.name, () => {
      expect(c.run(), c.name).toBeGreaterThanOrEqual(4.5);
    });
  }
});

// Pairs beyond the design's table that the page also draws; read at the lead's call whether to keep them.
describe('3b. extra pairs the page draws', () => {
  it('muted on the hair background (.held-tag)', () => {
    expect(ratio(dv('.held-tag', 'color'), dv('.held-tag', 'background'))).toBeGreaterThanOrEqual(4.5);
  });
  it('white on the settled sent bubble (.sheet.chat.settled .msg.mine .bubble)', () => {
    expect(ratio(dv('.msg.mine .bubble', 'color'), dv('.sheet.chat.settled .msg.mine .bubble', 'background'))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('4. index.html metas', () => {
  const metas = html.match(/<meta\b[^>]*>/g) ?? [];
  const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

  it('exactly one color-scheme meta, "light dark"', () => {
    const cs = metas.filter((m) => attr(m, 'name') === 'color-scheme');
    expect(cs).toHaveLength(1);
    expect(attr(cs[0]!, 'content')).toBe('light dark');
  });

  it('exactly two theme-color metas, light and dark, each with its media', () => {
    const tc = metas.filter((m) => attr(m, 'name') === 'theme-color');
    expect(tc.map((m) => [attr(m, 'content'), attr(m, 'media')]).sort()).toEqual(
      [
        ['#000000', '(prefers-color-scheme: dark)'],
        ['#F2F2F7', '(prefers-color-scheme: light)'],
      ].sort(),
    );
  });

  it('no theme-color meta without a media', () => {
    const bare = metas.filter((m) => attr(m, 'name') === 'theme-color' && attr(m, 'media') === undefined);
    expect(bare).toEqual([]);
  });
});

const MARKER = '/* Polish Home: the row role */';

/** The top-level dark block's text, from its head to its closing brace, and where it starts and ends in the file. */
function darkBlockSpan(file: string): { start: number; end: number } {
  const start = file.indexOf('@media (prefers-color-scheme: dark)');
  if (start < 0) return { start: -1, end: -1 };
  let depth = 0;
  for (let i = start; i < file.length; i++) {
    if (file[i] === '{') depth++;
    else if (file[i] === '}' && --depth === 0) return { start, end: i + 1 };
  }
  return { start, end: -1 };
}

describe('5. the dark block sits right before the polish marker and is the only prefers-color-scheme rule', () => {
  it('the dark block ends just before the polish marker, with only comments and space between', () => {
    const at = css.indexOf(MARKER);
    const span = darkBlockSpan(css);
    expect(at).toBeGreaterThan(0);
    expect(span.start).toBeGreaterThan(0);
    expect(span.end).toBeGreaterThan(span.start);
    expect(span.end).toBeLessThanOrEqual(at);
    expect(strip(css.slice(span.end, at)).trim()).toBe('');
  });

  it('no rule after the polish marker re-sets a property the dark block sets for the same selector', () => {
    const later = rulesOf(css.slice(css.indexOf(MARKER)));
    const clashes: string[] = [];
    for (const d of darkRules) {
      if (d.selectors.includes(':root')) continue;
      for (const sel of d.selectors)
        for (const prop of d.decls.keys())
          if (later.some((r) => !isDark(r) && r.selectors.includes(sel) && r.decls.has(prop))) clashes.push(`${sel} { ${prop} }`);
    }
    expect(clashes).toEqual([]);
  });

  it('the parser finds a later rule that would win over a dark line', () => {
    const sample = '@media (prefers-color-scheme: dark) { .x { color: #fff } } ' + MARKER + ' .x { color: var(--text) }';
    const later = rulesOf(sample.slice(sample.indexOf(MARKER)));
    expect(later.some((r) => r.selectors.includes('.x') && r.decls.has('color'))).toBe(true);
  });

  it('there is exactly one prefers-color-scheme in app.css, and it is that block', () => {
    expect(strip(css).match(/prefers-color-scheme/g) ?? []).toHaveLength(1);
    expect(topLevel(css).heads.filter((h) => DARK_HEAD.test(h))).toHaveLength(1);
  });

  it('the slot files hold no prefers-color-scheme', () => {
    for (const p of slotPaths) expect(strip(readFileSync(p, 'utf8')), p).not.toMatch(/prefers-color-scheme/);
  });
});
