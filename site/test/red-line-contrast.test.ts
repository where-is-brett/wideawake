// @vitest-environment happy-dom
// The "not delivered" link on the home's dark card reads; read from the sheets themselves.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { refreshCount } from '../public/app/view-confirm.js';
import { renderHome } from '../public/app/view-home.js';
import { setHomeRefresh, useAnsweredNow, useNeedsYou } from '../public/app/view-run.js';
import { ratio, rulesOf, type Rule } from './css-rules.ts';
import { ANSWERING_ON, answeringState } from './fake-answering.ts';

const DARK = '@media (prefers-color-scheme: dark)';
const MORE = '@media (prefers-contrast: more)';
const MORE_DARK = '@media (prefers-contrast: more) and (prefers-color-scheme: dark)';

const appText = readFileSync('site/public/app.css', 'utf8');
/** The slot files are @imported first, so their rules come before app.css's own. */
const app = [
  ...[...appText.matchAll(/@import url\('([^']+)'\)/g)].flatMap((m) => rulesOf(readFileSync('site/public' + m[1]!, 'utf8'))),
  ...rulesOf(appText),
];
const base = rulesOf(readFileSync('site/public/app/look/base.css', 'utf8'));

/** A card with the link on it, and the run's head with the link in it. */
function draw() {
  document.body.innerHTML =
    '<div class="home"><section class="hero"><div class="hero-main"><div class="hero-status"><a class="run-attention" href="#/run/i1">1 not delivered</a></div></div></section></div>' +
    '<div class="run-head"><a class="run-attention" href="#/run/i1">1 not delivered</a></div>';
  return {
    card: document.querySelector('.hero')!,
    onCard: document.querySelector('.hero a.run-attention')!,
    outside: document.querySelector('.run-head a.run-attention')!,
  };
}

const specificity = (sel: string) => {
  const ids = sel.match(/#[\w-]+/g)?.length ?? 0;
  const classes = sel.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!not\()[\w-]+/g)?.length ?? 0;
  const types = sel.match(/(?<![\w.#:-])[a-z][\w-]*/g)?.length ?? 0;
  return ids * 10000 + classes * 100 + types;
};

/** The value that wins on the element: by specificity, then by order. Only the dark block may set it under a media. */
function winner(rules: Rule[], el: Element, prop: string, dark: boolean): string {
  let best: { weight: number; value: string } | undefined;
  for (const r of rules) {
    const value = r.decls.get(prop);
    if (value === undefined || (!dark && r.ctx[0] === DARK)) continue;
    const hits = r.selectors.filter((s) => !s.includes('::') && !s.includes('%') && s !== 'from' && s !== 'to' && el.matches(s));
    if (hits.length === 0) continue;
    if (r.ctx.join(' ') !== '' && r.ctx.join(' ') !== DARK) throw new Error(`${hits[0]} sets ${prop} under ${r.ctx.join(' ')}`);
    const weight = Math.max(...hits.map(specificity));
    if (best === undefined || weight >= best.weight) best = { weight, value };
  }
  if (best === undefined) throw new Error(`no rule sets ${prop}`);
  return best.value;
}

/** The variables of the :root rules under these heads, applied in this order. */
function varsOf(rules: Rule[], heads: string[]) {
  return new Map(
    heads.flatMap((h) =>
      rules.filter((r) => r.selectors.includes(':root') && r.ctx.join(' ') === h).flatMap((r) => [...r.decls]),
    ),
  );
}

function resolve(value: string, vars: Map<string, string>): string {
  let v = value;
  for (let n = 0; n < 5; n++) v = v.replace(/var\((--[\w-]+)\)/g, (all, name: string) => vars.get(name) ?? all);
  return v;
}

const GRADIENT = /^radial-gradient\(130% 120% at 100% 0%, (#[0-9a-fA-F]{6}) 0%, (#[0-9a-fA-F]{6}) 58%\)$/;

/** The gradient's colour at x from the left and y from the top, both as parts of the card. */
function colourAt(from: string, to: string, x: number, y: number): string {
  const t = Math.min(1, Math.hypot((1 - x) / 1.3, y / 1.2) / 0.58);
  const channel = (hex: string, i: number) => parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16);
  return (
    '#' +
    [0, 1, 2]
      .map((i) => Math.round(channel(from, i) + (channel(to, i) - channel(from, i)) * t).toString(16).padStart(2, '0'))
      .join('')
  );
}

describe('1. app.css: the link against every place in the lower half of the card', () => {
  it('the gradient reader gives the two ends', () => {
    expect(colourAt('#3c3c40', '#1c1c1e', 1, 0)).toBe('#3c3c40');
    expect(colourAt('#3c3c40', '#1c1c1e', 0, 1)).toBe('#1c1c1e');
  });

  it.each(['light', 'dark'])('%s: at least 4.5', (scheme) => {
    const dark = scheme === 'dark';
    const vars = varsOf(app, dark ? ['', DARK] : ['']);
    const { card, onCard } = draw();
    const fg = resolve(winner(app, onCard, 'color', dark), vars);
    const background = winner(app, card, 'background', dark);
    const stops = GRADIENT.exec(background);
    expect(stops, background).not.toBeNull();
    let lowest = Infinity;
    for (let i = 0; i <= 20; i++)
      for (let j = 10; j <= 20; j++) lowest = Math.min(lowest, ratio(fg, colourAt(stops![1]!, stops![2]!, i / 20, j / 20)));
    expect(lowest, `${fg} on ${background}`).toBeGreaterThanOrEqual(4.5);
  });
});

const NOW = new Date('2026-12-02T12:00:00Z');
const item = exampleDisplayV2.items[0]!;
const ids = ['i1', 'i2', 'i3'];
const stateOf = (over: Record<string, unknown> = {}) =>
  answeringState({
    answering: ANSWERING_ON,
    receivedAt: '2026-12-02T11:30:00Z',
    display: {
      ...exampleDisplayV2,
      items: ids.map((id, i) => ({ ...item, id, order: i + 1 })),
      built: { ...exampleDisplayV2.built, at: '2026-12-02T11:30:00Z' },
    },
    ...over,
  });

const needs = () => useNeedsYou(() => [{ item: 'i1', at: 1 }]);

/** The link is the last of the status lines, and those are the last of the card's main part, after the count. */
function expectPlace(root: Element) {
  const main = root.querySelector('.hero .hero-main')!;
  const status = main.lastElementChild!;
  expect(status.className).toBe('hero-status');
  expect(status.lastElementChild?.matches('a.run-attention')).toBe(true);
  const children = [...main.children];
  expect(children.indexOf(main.querySelector('.hero-count')!)).toBeGreaterThanOrEqual(0);
  expect(children.indexOf(main.querySelector('.hero-count')!)).toBeLessThan(children.indexOf(status));
}

afterEach(() => {
  setHomeRefresh(null);
  useAnsweredNow(null);
  useNeedsYou(null);
  document.body.replaceChildren();
});

describe('2. the link stands below the count, last on the card', () => {
  it.each([
    ['nothing else', {}, false, null, null],
    ['held back', { chat: true, holds: ['i2'] }, false, '1 not now', null],
    ['sending', {}, true, null, '1 sending'],
    ['held back and sending', { chat: true, holds: ['i2'] }, true, '1 not now', '1 sending'],
    ['only held back to start on', { chat: true, holds: ['i1', 'i2'] }, true, '2 not now', '1 sending'],
  ] as const)('with Start: %s', (_name, over, sending, held, pending) => {
    needs();
    if (sending) useAnsweredNow((x) => x === 'i3');
    const root = renderHome(stateOf(over), NOW);
    expect(root.querySelector('.hero a.start')).not.toBeNull();
    expect(root.querySelector('.hero-held')?.textContent ?? null).toBe(held);
    expect(root.querySelector('.hero-pending')?.textContent ?? null).toBe(pending);
    expectPlace(root);
  });

  // With nothing to start every card is answered, and an answered one is not in the link's count.
  it('without Start there is no link', () => {
    needs();
    useAnsweredNow(() => true);
    const root = renderHome(stateOf(), NOW);
    expect(root.querySelector('.hero a.start')).toBeNull();
    expect(root.querySelector('.hero-status')).not.toBeNull();
    expect(root.querySelector('a.run-attention')).toBeNull();
  });

  it.each([
    ['nothing else', {}, false],
    ['held back and sending', { chat: true, holds: ['i2'] }, true],
  ] as const)('a refresh in place adds it there: %s', (_name, over, sending) => {
    if (sending) useAnsweredNow((x) => x === 'i3');
    const root = renderHome(stateOf(over), NOW);
    document.body.replaceChildren(root);
    expect(root.querySelector('a.run-attention')).toBeNull();
    needs();
    refreshCount();
    expectPlace(root);
  });
});

/** As look-base-css.test.ts has them: the variables in force cascade in file order. */
const MODES = [
  { name: 'light', heads: [''], atLeast: 4.5 },
  { name: 'dark', heads: ['', DARK], atLeast: 4.5 },
  { name: 'light, more contrast', heads: ['', MORE], atLeast: 7 },
  { name: 'dark, more contrast', heads: ['', DARK, MORE, MORE_DARK], atLeast: 7 },
];

describe('3. base.css: the link against the card', () => {
  it.each(MODES)('$name: at least $atLeast', ({ heads, atLeast }) => {
    const vars = varsOf(base, heads);
    const { card, onCard } = draw();
    expect(winner(base, card, 'background', false)).toBe('var(--hero)');
    const fg = resolve(winner(base, onCard, 'color', false), vars);
    const bg = resolve('var(--hero)', vars);
    expect(ratio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(atLeast);
  });
});

describe('4. outside the card the link keeps --danger', () => {
  it.each([
    ['app.css, light', app, false],
    ['app.css, dark', app, true],
    ['base.css', base, false],
  ] as const)('%s', (_name, rules, dark) => {
    const { outside } = draw();
    expect(winner(rules, outside, 'color', dark)).toBe('var(--danger)');
  });
});
