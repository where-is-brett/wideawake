// The wall round a theme's files (theme-wall.ts), over made-up files and then over every theme there is. Made-up values
// only.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { THEMES } from '../public/app/look/themes.js';
import { GLOBALS, PROPERTIES, baseNames, dynamicImports, namedSelectors, themeVariables, wallFindings } from './theme-wall.ts';

// Read by a path in a variable, so that each case fails on its own while a module is missing.
const FILES_JS = '../public/app/look/theme-files.js';
const KIT_JS = '../public/app/look/theme-kit.js';
const PUBLIC = join(__dirname, '..', 'public');
const APP = join(PUBLIC, 'app');

/** Every file under a folder, by its path inside it. */
const filesUnder = (root: string): string[] =>
  !existsSync(root)
    ? []
    : (readdirSync(root, { recursive: true }) as string[])
        .filter((name) => statSync(join(root, name)).isFile())
        .map((name) => relative(root, join(root, name)).split(sep).join('/'));

// A clean theme, called "made", whose folder and class prefix are that word.
const SCRIPT = `import { draw, icon, SPOTS } from '../../look/theme-kit.js';
import { rows } from './rows.js';
export default Object.freeze({
  home(view, tools) {
    const node = draw('svg', { class: 'made-map' }, ...rows(view));
    const spots = SPOTS.map((name) => [name, draw('g', { class: 'made-' + name })]);
    requestAnimationFrame(() => tools.say(String(Math.round(performance.now()))));
    return { node, spots: Object.fromEntries(spots), update: () => {}, leave: () => {} };
  },
});
`;
const ROWS = `export const rows = (view) => view.areas.map((a) => a.name.length).filter(Number.isInteger).map(() => null);
`;
const SHEET = `/* the made theme: .status url( @import */
:root[data-theme="made"] { --bg: #000000; --font: ui-serif, serif; }
@media (prefers-color-scheme: dark) { :root[data-theme='made'] { --card: #111111; } }
:root[data-theme="made"] .made-map, .made-map > .made-road:hover, .made-map .made-road.made-far {
  color: var(--text);
  --accent: var(--muted);
}
.made-road::after { content: ''; }
.made-road::before { content: none; }
@keyframes made-rise { from { opacity: 0; } 50% { opacity: .5; } to { opacity: 1; } }
`;
const clean = () => ({ 'theme.js': SCRIPT, 'rows.js': ROWS, 'theme.css': SHEET });
const withScript = (code: string) => ({ ...clean(), 'theme.js': code });
const withSheet = (css: string) => ({ ...clean(), 'theme.css': css });

/** One finding, and it says this; the near miss beside it gives none. */
const oneFinding = (dirty: Record<string, string>, near: Record<string, string>, says: string) => {
  expect(wallFindings(near, 'made')).toEqual([]);
  const found = wallFindings(dirty, 'made');
  expect(found).toHaveLength(1);
  expect(found[0]).toContain(says);
};

describe('a clean theme', () => {
  it('gives no finding', () => {
    expect(wallFindings(clean(), 'made')).toEqual([]);
  });

  it('may name every global on the short list, and what it declares itself', () => {
    expect([...GLOBALS].sort()).toEqual(
      [
        'Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'Map', 'Set', 'JSON', 'Infinity', 'NaN', 'undefined',
        'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'ResizeObserver',
      ].sort(),
    );
    expect(wallFindings(withScript(`export const all = [${GLOBALS.join(', ')}];`), 'made')).toEqual([]);
    const own = `const document = 1;
function fetch(window) { let self = window; return [self, document, { location: 2, self: 3 }.location]; }
class WebSocket { setTimeout() { return this; } }
out: for (const indexedDB of [fetch, WebSocket]) { if (indexedDB) break out; }
export const all = (a) => [a.document, a.window, a.localStorage];
`;
    expect(wallFindings(withScript(own), 'made')).toEqual([]);
  });

  it('may build its own words and links with the h of the kit', () => {
    const script = `import { h } from '../../look/theme-kit.js';
export const own = (view, tools) => h('div', { class: 'made-own' },
  h('h2', { class: 'made-title' }, view.project),
  h('a', { href: tools.link('decided') }, 'Decided'),
  h('ul', null, ...view.areas.map((a) => h('li', null, h('a', { href: a.href }, a.name)))),
  h('button', { type: 'button', 'aria-label': 'Again' }, 'Again'));
`;
    expect(wallFindings(withScript(script), 'made')).toEqual([]);
  });

  it('takes its variables from the first block of base.css', () => {
    const variables = themeVariables();
    expect(variables.size).toBeGreaterThan(40);
    for (const name of ['--bg', '--accent', '--r-card', '--font-title']) expect(variables.has(name), name).toBe(true);
    expect(variables.has('--mine')).toBe(false);
  });
});

describe('the wall round a script: one finding for each', () => {
  it.each([
    ["import { draw } from '../../look/draw.js'; export const a = draw;", "import { draw } from '../../look/theme-kit.js'; export const a = draw;", '../../look/draw.js'],
    ["import { a } from '../other/x.js'; export const b = a;", "import { a } from './x.js'; export const b = a;", '../other/x.js'],
    ["import { a } from './../made-two/x.js'; export const b = a;", "import { a } from './../made/x.js'; export const b = a;", './../made-two/x.js'],
    ["import { h } from '../../h.js'; export const a = h;", "import { rows as h } from './rows.js'; export const a = h;", '../../h.js'],
    ["export * from '../../model.js';", "export * from './rows.js';", '../../model.js'],
    ["export { load } from '../../router.js';", "export { rows } from './rows.js';", '../../router.js'],
    ["import 'typescript';", "import './rows.js';", 'typescript'],
  ])('an import from outside the folder: %s', (dirty, near, says) => {
    oneFinding(withScript(dirty), withScript(near), `theme.js: import from outside the folder: ${says}`);
  });

  it('a dynamic import', () => {
    oneFinding(
      withScript("export const more = () => import('./rows.js');"),
      withScript("import * as all from './rows.js'; export const more = () => all;"),
      'theme.js: dynamic import',
    );
  });

  it.each([
    ['document', 'export const a = () => document.body;'],
    ['window', 'export const a = () => window.name;'],
    ['self', 'export const a = () => self;'],
    ['globalThis', "export const a = () => globalThis['name'];"],
    ['location', 'export const a = () => ({ location });'],
    ['fetch', "export const a = () => fetch('/x');"],
    ['WebSocket', "export const a = () => new WebSocket('wss://example.test');"],
    ['XMLHttpRequest', 'export const a = () => new XMLHttpRequest();'],
    ['EventSource', "export const a = () => new EventSource('/x');"],
    ['navigator', "export const a = () => navigator.sendBeacon('/x');"],
    ['localStorage', 'export const a = () => localStorage.length;'],
    ['sessionStorage', 'export const a = () => sessionStorage;'],
    ['indexedDB', "export const a = () => indexedDB.open('x');"],
    ['caches', 'export const a = () => caches;'],
    ['setTimeout', 'export const a = () => setTimeout(() => {}, 1);'],
    ['eval', "export const a = () => eval('1');"],
    ['Function', "export const a = () => Function('return this')();"],
    ['Image', 'export const a = () => new Image();'],
    ['Event', "export const a = () => new Event('x');"],
    ['Reflect', 'export const a = (x) => Reflect.get(x, x);'],
    ['history', 'export const a = `${history.length}`;'],
    ['postMessage', 'export { postMessage };'],
    ['open', 'export const a = (x = open) => x;'],
  ])('a global that is not on the short list: %s', (name, code) => {
    oneFinding(withScript(code), withScript(`export const a = (${name}) => ${name};`), `theme.js: global not on the list: ${name}`);
  });

  it.each(PROPERTIES)('the property %s, by dot and as a literal in brackets', (name) => {
    const near = withScript(`export const a = (node, key) => [node.nextSibling, node['${name}s'], node[key], { ${name}s: 1 }];`);
    for (const dirty of [
      `export const a = (n) => { const { ${name} } = n; return ${name}; };`,
      `export const a = (x) => ({ ${name}: x });`,
      `export const a = (x) => Object.assign(x, { '${name}': x });`,
      `export const a = (x) => ({ ['${name}']: x });`,
      `export const a = (node) => node.${name};`,
      `export const a = (node) => node?.${name};`,
      `export const a = (node) => node['${name}'];`,
      `export const a = (node) => node[\`${name}\`];`,
      `export const a = (node) => { const { ${name}: b } = node; return b; };`,
    ]) {
      oneFinding(withScript(dirty), near, `theme.js: property not allowed: ${name}`);
    }
  });

  it('names every property of the list', () => {
    expect([...PROPERTIES].sort()).toEqual(
      [
        'ownerDocument', 'defaultView', 'constructor', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'dispatchEvent', 'click',
        'getRootNode', 'closest', 'parentNode', 'parentElement',
      ].sort(),
    );
    // A class's own constructor is no property read.
    expect(wallFindings(withScript('export class A { constructor() { this.n = 1; } }'), 'made')).toEqual([]);
  });

  it.each([
    ["node.setAttribute('style', 'x')", "node.setAttribute('class', 'made-style')", 'attribute not allowed: style'],
    ["node.setAttribute('onclick', 'x')", "node.setAttribute('data-on', 'x')", 'attribute not allowed: onclick'],
    ["node['setAttribute']('STYLE', 'x')", "node['setAttribute']('role', 'x')", 'attribute not allowed: STYLE'],
    ['import.meta.url', 'new.target', 'import.meta'],
  ])('%s', (dirty, near, says) => {
    const script = (what: string) => withScript(`export function a(node) { return ${what}; }`);
    oneFinding(script(dirty), script(near), `theme.js: ${says}`);
  });

  it('reads the other scripts of the folder too, and names the file', () => {
    oneFinding({ ...clean(), 'rows.js': 'export const rows = () => [document];' }, clean(), 'rows.js: global not on the list: document');
  });

  it('a script that does not parse', () => {
    expect(wallFindings(withScript('export const a = (;'), 'made')).toContain('theme.js: does not parse');
  });
});

describe('the wall round the folder', () => {
  const four = { ...clean(), 'more.js': 'export const a = 1;' };

  it('a fifth file', () => {
    oneFinding({ ...four, 'last.js': 'export const b = 2;' }, four, 'a fifth file');
  });

  it.each(['notes.txt', 'map.png', 'other.css'])('a file that is neither a script nor theme.css: %s', (name) => {
    const found = wallFindings({ ...clean(), [name]: '' }, 'made');
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(name);
  });
});

describe('the wall round the stylesheet: one finding for each', () => {
  it.each([
    ['.status { color: red; }', '.made-status { color: red; }'],
    ['p { color: red; }', 'p.made-a { color: red; }'],
    ['* { color: red; }', '*.made-a { color: red; }'],
    ['#app { color: red; }', '.made-app { color: red; }'],
    ['.other-a { color: red; }', '.made-a { color: red; }'],
    ['.made-a .status { color: red; }', '.made-a .made-status { color: red; }'],
    ['.made-a > p { color: red; }', '.made-a > p.made-b { color: red; }'],
    ['.made-a + * { color: red; }', '.made-a + .made-b { color: red; }'],
    ['.made-a.status { color: red; }', '.made-a.made-status { color: red; }'],
    ['.made-a#app { color: red; }', '.made-a.made-app { color: red; }'],
    ['.made-a, .status { color: red; }', '.made-a, .made-status { color: red; }'],
    [':root { --bg: #000000; }', ':root[data-theme="made"] { --bg: #000000; }'],
    [':root[data-theme="quay"] { --bg: #000000; }', ':root[data-theme="made"] { --bg: #000000; }'],
    [':root[data-theme="made"] .status { color: red; }', ':root[data-theme="made"] .made-status { color: red; }'],
    ["@media (min-width: 1px) { .status { color: red; } }", "@media (min-width: 1px) { .made-status { color: red; } }"],
    ["@keyframes rise { to { opacity: 1; } }", "@keyframes made-rise { to { opacity: 1; } }"],
    [".made-a::after { content: '}'; } .status { color: red; }", ".made-a::after { content: '}'; } .made-status { color: red; }"],
  ])("a selector without the theme's prefix: %s", (dirty, near) => {
    oneFinding(withSheet(dirty), withSheet(near), "theme.css: selector without the theme's prefix");
  });

  it.each([
    [':root[data-theme="made"] { display: none; }', ':root[data-theme="made"] { --bg: #000000; }', 'the root may set variables only'],
    [".made-a::after { content: 'Sent'; }", ".made-a::after { content: ''; }", 'content with words'],
    ['.made-a::after { content: "Nein"; }', '.made-a::after { content: "\u2022"; }', 'content with words'],
    [".made-a::after { content: '\\53 ent'; }", ".made-a::after { content: ' '; }", 'content with words'],
    ['.made-a::after { content: attr(title); }', '.made-a::after { content: none; }', 'content with words'],
    ['.made-a::after { content: var(--font); }', '.made-a::after { content: normal; }', 'content with words'],
    ['@import "more.css";', '/* @import "more.css"; */', '@import'],
    ['.made-a { background: url(map.png); }', '.made-a { background: none; }', 'url('],
    ['.made-a { background: URL("map.png"); }', '.made-a { background: none; }', 'url('],
    ['.made-a { --mine: 1px; }', '.made-a { --bg: #000000; }', 'variable not in the list: --mine'],
    [':root[data-theme="made"] { --mine: 1px; }', ':root[data-theme="made"] { --r-card: 1px; }', 'variable not in the list: --mine'],
    ['@keyframes made-a { to { --mine: 1px; } }', '@keyframes made-a { to { --bg: #000000; } }', 'variable not in the list: --mine'],
    ['@font-face { font-family: made; }', '.made-a { font-family: serif; }', 'at-rule not allowed'],
    ['.made-a { color: red; .status { display: none; } }', '.made-a { color: red; }', 'a rule inside a rule'],
    [':root[data-theme="made"], .made-a { display: none; }', ':root[data-theme="made"], .made-a { --bg: #000000; }', 'the root may set variables only'],
    [".made-a::after { CONTENT: 'Sent'; }", ".made-a::after { CONTENT: ''; }", 'content with words'],
    [".made-a::after { content: 'Sent' !important; }", ".made-a::after { content: '' !important; }", 'content with words'],
    ['.made-a:not(.made-b) { color: red; }', '.made-a:nth-child(2n+1) { color: red; }', 'a pseudo-class that takes a selector'],
    ['.made-a:is(.made-b, p) { color: red; }', '.made-a:active { color: red; }', 'a pseudo-class that takes a selector'],
    ['.made-a:WHERE(.made-b) { color: red; }', '.made-a::before { color: red; }', 'a pseudo-class that takes a selector'],
    ['.made-a:has(.status) { color: red; }', '.made-a:nth-of-type(odd) { color: red; }', 'a pseudo-class that takes a selector'],
    ['.made-a { color: var(--mine); }', '.made-a { color: var(--text); }', 'variable not in the list: --mine'],
    ['.made-a { color: VAR( --text , var(--mine)); }', '.made-a { color: var(--text, var(--muted)); }', 'variable not in the list: --mine'],
    ['.made-a { background: image-set("map.png" 1x); }', '.made-a { background: none; }', 'image-set('],
    ['.made-a { background: -webkit-Image-Set("map.png" 1x); }', '.made-a { background: none; }', 'image-set('],
    [".made-a { list-style: inside 'Sent'; }", '.made-a { list-style: inside none; }', 'a list marker with words'],
    [".made-a { list-style-type: 'a'; }", ".made-a { list-style-type: '\u2022'; }", 'a list marker with words'],
    [".made-a { LIST-STYLE-TYPE: '\\53'; }", ".made-a { list-style-type: disc; }", 'a list marker with words'],
  ])('%s', (dirty, near, says) => {
    oneFinding(withSheet(dirty), withSheet(near), `theme.css: ${says}`);
  });
});

describe('the wall round the names of the page', () => {
  const inScript = (what: string) => withScript(`import { h, draw as line } from '../../look/theme-kit.js';
export function a(node, view, tools) { return [h, line, ${what}]; }`);

  it.each([
    ["h('p', { class: 'status' })", "h('p', { class: 'made-status' })", 'status'],
    ["h('p', { 'class': 'made-a status' })", "h('p', { 'class': 'made-a made-status' })", 'status'],
    ["line('g', { class: 'status' })", "line('g', { class: 'made-status' })", 'status'],
    ["tools.draw('g', { class: 'status' })", "tools.draw('g', { class: 'made-status' })", 'status'],
    ["h('p', { class: view.on ? 'made-on' : 'status' })", "h('p', { class: view.on ? 'made-on' : '' })", 'status'],
    ["h('p', { class: view.on && 'status' })", "h('p', { class: view.on && 'made-status' })", 'status'],
    ["h('p', { class: 'run-' + view.kind })", "h('p', { class: 'made-' + view.kind })", 'run-'],
    ['h(\'p\', { class: `made-a ${view.kind} status` })', 'h(\'p\', { class: `made-a ${view.kind} made-status` })', 'status'],
    ["node.className = 'status'", "node.className = 'made-status'", 'status'],
    ["node.className += ' status'", "node.className += ' made-status'", 'status'],
    ["node.classList.add('made-a', 'status')", "node.classList.add('made-a', 'made-status')", 'status'],
    ["node.classList.toggle('status', true)", "node.classList.toggle('made-status', true)", 'status'],
    ["node.classList.replace('made-a', 'status')", "node.classList.replace('made-a', 'made-b')", 'status'],
    ["node.setAttribute('class', 'status')", "node.setAttribute('class', 'made-status')", 'status'],
  ])("a class without the theme's prefix: %s", (dirty, near, word) => {
    oneFinding(inScript(dirty), inScript(near), `theme.js: a class without the theme's prefix: ${word}`);
  });

  it.each([
    ["h('p', { 'data-item': view.id })", "h('p', { 'data-made-item': view.id })", 'data-item'],
    ["node.setAttribute('data-screen', 'x')", "node.setAttribute('data-made-screen', 'x')", 'data-screen'],
    ['node.dataset.lookChoice', 'node.dataset.madeChoice', 'data-look-choice'],
    ["node.querySelector('[data-decided]')", "node.querySelector('[data-made-decided]')", 'data-decided'],
    ['node.getAttribute(`data-group`)', 'node.getAttribute(`data-grouped`)', 'data-group'],
  ])("a data- name of the base's: %s", (dirty, near, name) => {
    oneFinding(inScript(dirty), inScript(near), `theme.js: a data- name of the base's: ${name}`);
  });

  it("collects the base's data- names from its files", () => {
    const { data } = baseNames();
    for (const name of ['data-item', 'data-screen', 'data-group', 'data-setting', 'data-draft', 'data-look-choice']) expect(data).toContain(name);
    const script = `export const a = ${JSON.stringify(data)};`;
    expect(wallFindings(withScript(script), 'made')).toHaveLength(data.length);
  });

  it('is met by the made-up theme of look-theme.ts', () => {
    const code = readFileSync(join(__dirname, 'look-theme.ts'), 'utf8');
    const found = wallFindings({ 'theme.js': code }, 'made');
    expect(found.filter((f) => /a class without|a data- name/.test(f))).toEqual([]);
  });
});

describe('the files of the page act by no data- or aria- name', () => {
  const scripts = () => filesUnder(PUBLIC).filter((name) => name.endsWith('.js'));
  const read = (name: string) => readFileSync(join(PUBLIC, name), 'utf8');

  it('finds a selector of closest or matches by such a name', () => {
    expect(namedSelectors("a.closest('[data-item]'); b?.matches(`p[aria-label=\"x\"]`); c.closest?.(\".x [data-a]\");")).toHaveLength(3);
    expect(namedSelectors("a.closest('a[href]'); b.matches('.hold-strip'); c.querySelector('[data-item]'); matches(v, ID_RE);")).toEqual([]);
  });

  it('by no selector of closest or matches', () => {
    expect(scripts().length).toBeGreaterThan(30);
    for (const name of scripts()) expect(namedSelectors(read(name)), name).toEqual([]);
  });
});

describe('every theme there is', () => {
  const root = join(APP, 'themes');
  const folders = () => (existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : []);

  it('has THEME_FILES, whose keys are the ids of THEMES and the names of the folders', async () => {
    const { THEME_FILES } = await import(/* @vite-ignore */ FILES_JS);
    expect(Object.isFrozen(THEME_FILES)).toBe(true);
    const ids = THEMES.map((t) => t.id).sort();
    expect(Object.keys(THEME_FILES).sort()).toEqual(ids);
    expect(folders().sort()).toEqual(ids);
    for (const load of Object.values(THEME_FILES)) expect(typeof load).toBe('function');
  });

  it('stands behind the wall, and nothing but folders stands under themes', () => {
    for (const file of filesUnder(root)) expect(file).toContain('/');
    for (const id of folders()) {
      const files = Object.fromEntries(filesUnder(join(root, id)).map((name) => [name, readFileSync(join(root, id, name), 'utf8')]));
      expect(wallFindings(files, id), id).toEqual([]);
    }
  });
});

describe('the files of a look', () => {
  const scripts = () => filesUnder(join(APP, 'look')).filter((name) => name.endsWith('.js'));

  it('find a path that is not written out', () => {
    expect(dynamicImports("const a = () => import('./a.js'); const b = (p) => import(p); const c = (n) => import(`./${n}.js`);")).toEqual([
      { literal: true },
      { literal: false },
      { literal: false },
    ]);
  });

  it('name the path of every dynamic import as a literal', () => {
    expect(scripts().length).toBeGreaterThan(8);
    for (const name of scripts()) {
      for (const found of dynamicImports(readFileSync(join(APP, 'look', name), 'utf8'))) expect(found, name).toEqual({ literal: true });
    }
  });

  it("give a theme the drawing, the page's builder, the icons and the names of the spots from theme-kit.js, and nothing else", async () => {
    const kit = await import(/* @vite-ignore */ KIT_JS);
    expect(Object.keys(kit).sort()).toEqual(['SPOTS', 'draw', 'h', 'icon']);
    expect(kit.h).toBe((await import('../public/app/h.js')).h);
    expect([...kit.SPOTS]).toEqual(['panel', 'goal', 'notices', 'strip']);
    expect(Object.isFrozen(kit.SPOTS)).toBe(true);
    expect(kit.draw).toBe((await import('../public/app/look/draw.js')).draw);
    expect(kit.icon).toBe((await import('../public/app/look/icons.js')).icon);
  });

  it('do not name the made-up theme, nor does anything else under site/public', () => {
    for (const name of filesUnder(PUBLIC).filter((n) => /\.(js|html|css|json)$/.test(n))) {
      expect(readFileSync(join(PUBLIC, name), 'utf8'), name).not.toMatch(/look-theme|theme-wall|madeUpTheme/);
    }
  });
});
