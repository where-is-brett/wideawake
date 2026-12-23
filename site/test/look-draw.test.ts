// @vitest-environment happy-dom
// The builder for drawings (look/draw.js), the eight pictures (look/icons.js), and what base.css holds through its
// variables and at what text sizes. That every other value is today's is held by look-base-css.test.ts.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { rulesOf, type Rule } from './css-rules.ts';

// Read by a path in a variable, so that each case fails on its own while a module is missing.
const DRAW_JS = '../public/app/look/draw.js';
const ICONS_JS = '../public/app/look/icons.js';
type Draw = (tag: string, attrs?: Record<string, unknown> | null, ...children: unknown[]) => SVGElement;
const loadDraw = async (): Promise<Draw> => (await import(/* @vite-ignore */ DRAW_JS)).draw;
const loadIcons = async (): Promise<{ icon: (name: string) => SVGElement; ICONS: readonly string[] }> =>
  await import(/* @vite-ignore */ ICONS_JS);

const SVG = 'http://www.w3.org/2000/svg';
const TAGS = ['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line'];

const attrsOf = (el: Element) => Object.fromEntries([...el.attributes].map((a) => [a.name, a.value]));

describe('draw', () => {
  it.each(TAGS)('makes a %s in the SVG namespace', async (tag) => {
    const draw = await loadDraw();
    const el = draw(tag, null);
    expect(el.namespaceURI).toBe(SVG);
    expect(el.localName).toBe(tag);
  });

  it('hides every svg from a screen reader and keeps it out of the tab order', async () => {
    const draw = await loadDraw();
    for (const el of [draw('svg', null), draw('svg', {}), draw('svg', { viewBox: '0 0 24 24' })]) {
      expect(el.getAttribute('aria-hidden')).toBe('true');
      expect(el.getAttribute('focusable')).toBe('false');
    }
  });

  it('writes each attribute it allows, under its own name', async () => {
    const draw = await loadDraw();
    const given = {
      d: 'M4 6h16', x: '1', y: '2', x1: '3', y1: '4', x2: '5', y2: '6', cx: '7', cy: '8', r: '9', rx: '10', ry: '11',
      width: '12', height: '13', class: 'one two', transform: 'rotate(45)', viewBox: '0 0 24 24',
      'data-step': 'a', 'data-long-name': 'b',
    };
    expect(attrsOf(draw('g', given))).toEqual(given);
  });

  it('writes a number as a string, width and height as attributes and never as a style', async () => {
    const draw = await loadDraw();
    const el = draw('rect', { x: 0, y: -1, width: 24, height: 5.5, 'data-n': 3 });
    expect(attrsOf(el)).toEqual({ x: '0', y: '-1', width: '24', height: '5.5', 'data-n': '3' });
    expect(el.hasAttribute('style')).toBe(false);
  });

  it.each([NaN, Infinity, -Infinity])('refuses the number %s', async (n) => {
    const draw = await loadDraw();
    expect(() => draw('circle', { r: n })).toThrow();
    expect(() => draw('g', { 'data-n': n })).toThrow();
  });

  it.each(['points', 'href', 'xlink:href', 'style', 'id', 'onclick', 'fill', 'stroke', 'aria-hidden', 'aria-label', 'focusable', 'xmlns'])(
    'refuses the attribute %s',
    async (name) => {
      const draw = await loadDraw();
      expect(() => draw('svg', { [name]: 'x' })).toThrow();
      expect(() => draw('path', { [name]: 'x' })).toThrow();
    },
  );

  it.each(['script', 'text', 'style', 'a', 'use', 'image', 'foreignObject', 'div', 'SVG', ''])('refuses the tag "%s"', async (tag) => {
    const draw = await loadDraw();
    expect(() => draw(tag, null)).toThrow();
  });

  it('holds its children in order and leaves out a null', async () => {
    const draw = await loadDraw();
    const line = draw('line', { x1: 0 });
    const circle = draw('circle', { r: 1 });
    const group = draw('g', null, circle);
    const svg = draw('svg', null, line, null, group);
    expect([...svg.childNodes]).toEqual([line, group]);
    expect([...group.childNodes]).toEqual([circle]);
  });

  const NOT_VALUES: [string, unknown][] = [['null', null], ['undefined', undefined], ['true', true], ['false', false], ['an object', {}], ['an array', ['a']]];

  it.each(NOT_VALUES)('refuses %s as the value of an attribute', async (_what, value) => {
    const draw = await loadDraw();
    for (const name of ['d', 'class', 'width', 'data-n']) expect(() => draw('path', { [name]: value }), name).toThrow();
  });

  it('refuses a child that is neither one of its seven elements nor null', async () => {
    const draw = await loadDraw();
    const others: [string, unknown][] = [
      ['a string', 'words'],
      ['an empty string', ''],
      ['a number', 3],
      ['undefined', undefined],
      ['false', false],
      ['a text node', document.createTextNode('words')],
      ['an HTML element', document.createElement('span')],
      ['an SVG script made by hand', document.createElementNS(SVG, 'script')],
    ];
    for (const [what, child] of others) expect(() => draw('svg', null, child), what).toThrow();
  });
});

describe('an HTML element as a child of a path', () => {
  it('is refused, one whose tag is among the seven too', async () => {
    const draw = await loadDraw();
    for (const tag of ['span', 'path']) {
      expect(() => draw('path', null, document.createElement(tag)), tag).toThrow('child must be a drawing element or null');
    }
  });
});

const NAMES = ['chat', 'plan', 'settings', 'decided', 'list', 'back', 'next', 'check'];

type Part = [string, Record<string, string>];
const path = (d: string): Part => ['path', { d }];
const c = (cx: string, cy: string, r: string): Part => ['circle', { cx, cy, r }];

/** The parts of each picture. */
const PICTURES: Record<string, Part[]> = {
  chat: [path('M7 4h10a4 4 0 0 1 4 4v5a4 4 0 0 1-4 4h-5l-5 4v-4a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4z')],
  plan: [c('5.5', '19', '2.5'), c('18.5', '5', '2.5'), path('M8 19h7.5a3.5 3.5 0 0 0 0-7h-7a3.5 3.5 0 0 1 0-7H16')],
  settings: [path('M4 8h8M18 8h2M4 16h2M12 16h8'), c('15', '8', '2.5'), c('9', '16', '2.5')],
  decided: [path('M4 7l2 2 3.5-4M4 17l2 2 3.5-4M13.5 7H20M13.5 17H20')],
  list: [path('M4 6h16M4 12h16M4 18h9')],
  back: [path('M15 5l-7 7 7 7')],
  next: [path('M9 5l7 7-7 7')],
  check: [path('M5 12.5l4.5 4.5L19 7.5')],
};

describe('the pictures', () => {
  it('are eight names, in this order, in a list that cannot change', async () => {
    const { ICONS } = await loadIcons();
    expect([...ICONS]).toEqual(NAMES);
    expect(Object.isFrozen(ICONS)).toBe(true);
  });

  it.each(NAMES)('%s is a 24 by 24 svg with its parts, painted by the sheet', async (name) => {
    const { icon } = await loadIcons();
    const el = icon(name);
    expect(el.namespaceURI).toBe(SVG);
    expect(el.localName).toBe('svg');
    expect(attrsOf(el)).toEqual({ viewBox: '0 0 24 24', width: '24', height: '24', class: 'icon plain-icon', 'aria-hidden': 'true', focusable: 'false' });
    const parts = [...el.children].map((p): Part => [p.localName, attrsOf(p)]);
    expect(parts).toEqual(PICTURES[name]);
    expect([...el.children].every((p) => p.namespaceURI === SVG && p.childNodes.length === 0)).toBe(true);
    expect(el.querySelectorAll('path').length).toBeGreaterThan(0);
  });

  it('are no two alike', async () => {
    const { icon, ICONS } = await loadIcons();
    const drawn = ICONS.map((name) => JSON.stringify([...icon(name).children].map((p) => [p.localName, attrsOf(p)])));
    expect(drawn.length).toBeGreaterThan(0);
    expect(new Set(drawn).size).toBe(drawn.length);
  });

  it('are drawn anew at each call', async () => {
    const { icon } = await loadIcons();
    expect(icon('chat')).not.toBe(icon('chat'));
  });

  it.each(['home', '', 'Chat', 'toString', 'constructor', '__proto__'])('has no picture "%s"', async (name) => {
    const { icon } = await loadIcons();
    expect(() => icon(name)).toThrow();
  });
});

// base.css is read inside each test.
const sheet = () => rulesOf(readFileSync('site/public/app/look/base.css', 'utf8'));
const notRoot = () => sheet().filter((r) => !r.selectors.includes(':root'));
const where = (r: Rule) => [...r.ctx, r.selectors.join(', ')].join(' ');
/** Each [rule, property, value] outside :root that the test says is wrong. */
const found = (wrong: (prop: string, value: string) => boolean) =>
  notRoot().flatMap((r) => [...r.decls].filter(([p, v]) => wrong(p, v)).map(([p, v]) => `${where(r)} { ${p}: ${v} }`));

const WIDE = '@media (min-width: 1024px)';
/** Where each variable for shape and type stands: every use outside :root, as "rule { property }". */
const USES: [string, string[]][] = [
  [
    '--r-card',
    [
      '.card', '.entry', '.group-card', `${WIDE} .stack-card`, `${WIDE} .answer-bar`,
      `${WIDE} .run > .answer-bar:not(:has(.answer-rows))`, '.msg.mine .bubble', '.msg.reply .bubble', `${WIDE} .composer`,
      '.session-head .off-row',
    ].map((rule) => `${rule} { border-radius }`),
  ],
  [
    '--r-control',
    ['.answer-text .capsule', '.role-primary', '.role-secondary', '.copy', '.menu', '.copy-draft'].map((rule) => `${rule} { border-radius }`),
  ],
  ['--r-field', ['.button', '.notice', '.copy-box'].map((rule) => `${rule} { border-radius }`)],
  [
    '--r-pill',
    ['.new-version-tag', '.reworked-tag', '.capsule', '.stage-pill', '.pill', '.more-toggle', '.held-tag, .reply-tag'].map(
      (rule) => `${rule} { border-radius }`,
    ),
  ],
  [
    '--card-shadow',
    [
      '.card', `${WIDE} .sheet .sheet-body, .sheet.expanded .sheet-body`, `${WIDE} .answer-bar`,
      `${WIDE} .run > .answer-bar:not(:has(.answer-rows))`, '.peek', `${WIDE} .composer`,
    ].map((rule) => `${rule} { box-shadow }`),
  ],
  ['--font', ['body { font-family }']],
];
/** Set, and used by no rule yet. */
const UNUSED = ['--glass', '--glass-blur', '--font-title', '--w-title'];
const usesOf = (name: string) => {
  const use = new RegExp(`var\\(\\s*${name}\\s*[,)]`);
  return notRoot().flatMap((r) => [...r.decls].filter(([, v]) => use.test(v)).map(([p]) => `${where(r)} { ${p} }`));
};

describe('base.css: where each variable for shape and type stands', () => {
  it.each(USES)('%s stands at these properties and no other', (name, uses) => {
    expect(usesOf(name).sort()).toEqual([...uses].sort());
  });

  it(`${UNUSED.join(', ')}: no rule uses them yet`, () => {
    expect(UNUSED.flatMap(usesOf)).toEqual([]);
  });
});

describe('base.css: the pictures, the text sizes and the variables', () => {
  it('paints a picture with one rule, on .plain-icon and never on .icon', () => {
    const rules = sheet();
    const mine = rules.filter((r) => r.selectors.some((s) => /\.plain-icon(?![\w-])/.test(s)));
    expect(mine.map(where)).toEqual(['.plain-icon']);
    expect(Object.fromEntries(mine[0]!.decls)).toEqual({
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      flex: 'none',
    });
    expect(rules.filter((r) => r.selectors.some((s) => /\.icon(?![\w-])/.test(s))).map(where)).toEqual([]);
  });

  it('has no text under 13 px', () => {
    // The one size of 0 draws no text: on wide screens the stage names stand once, over the column (.lane-stage).
    const low = found((p, v) => p === 'font-size' && !(/^\d+(\.\d+)?px$/.test(v) && parseFloat(v) >= 13));
    expect(low).toEqual(['@media (min-width: 1024px) .shared-stages .stage { font-size: 0 }']);
  });

  it('rounds a corner of 20, 14, 12 or 999 px only through its variable', () => {
    const fixed = found((p, v) => p.endsWith('radius') && /(?<![\d.])(20|14|12|999)px/.test(v));
    expect(fixed, fixed.join('\n')).toEqual([]);
  });

  it("casts the card's shadow only through --card-shadow", () => {
    const fixed = found((_p, v) => v.includes('--shadow-card') || v.includes('0 1px 3px'));
    expect(fixed, fixed.join('\n')).toEqual([]);
  });

  it("names the page's own family only through --font", () => {
    const allowed = ['var(--font)', 'inherit', 'ui-monospace, Menlo, monospace'];
    const fixed = found((p, v) => (p === 'font-family' || p === 'font') && !allowed.includes(v));
    expect(fixed, fixed.join('\n')).toEqual([]);
  });
});
