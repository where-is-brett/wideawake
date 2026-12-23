// Test helper only: which value base.css gives an element at a size of the window, as a browser would pick it. It knows the
// sheet's own kind of rules: no layers, no !important but the one for reduced motion, and no shorthand taken apart.
import { readFileSync } from 'node:fs';
import { rulesOf, type Rule } from './css-rules.ts';

export type Size = { width: number; height: number };

/** Splits at the commas that stand in no bracket. */
function listOf(text: string): string[] {
  const out = [''];
  let depth = 0;
  for (const c of text) {
    if (c === '(' || c === '[') depth++;
    if (c === ')' || c === ']') depth--;
    if (c === ',' && depth === 0) out.push('');
    else out[out.length - 1] += c;
  }
  return out.map((s) => s.trim());
}

type Weight = [number, number, number];
const heavier = (a: Weight, b: Weight) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** A selector's weight: ids; classes, attributes and pseudo-classes; elements. `:not`, `:has` and `:is` weigh as their heaviest part. */
export function weightOf(selector: string): Weight {
  const sum: Weight = [0, 0, 0];
  const add = (w: Weight) => w.forEach((n, i) => (sum[i]! += n));
  let rest = selector;
  for (let m; (m = /:(not|has|is|where)\(/.exec(rest)); ) {
    let i = m.index + m[0].length;
    const from = i;
    for (let depth = 1; depth > 0; i++) depth += rest[i] === '(' ? 1 : rest[i] === ')' ? -1 : 0;
    const parts = listOf(rest.slice(from, i - 1)).map(weightOf);
    if (m[1] !== 'where') add(parts.sort(heavier).at(-1)!);
    rest = rest.slice(0, m.index) + rest.slice(i);
  }
  const take = (re: RegExp, w: Weight) => {
    rest = rest.replace(re, () => (add(w), ' '));
  };
  take(/\[[^\]]*\]/g, [0, 1, 0]);
  take(/::[\w-]+/g, [0, 0, 1]);
  take(/#[\w-]+/g, [1, 0, 0]);
  take(/[.:][\w-]+(\([^)]*\))?/g, [0, 1, 0]);
  take(/[a-z][\w-]*/gi, [0, 0, 1]);
  return sum;
}

/** Whether a media head holds at the size; one that asks for more than the size does not. */
export function holdsAt(head: string, { width, height }: Size): boolean {
  return listOf(head.replace(/^@media\s*/, '')).some((query) =>
    query.split(/\band\b/).every((part) => {
      const m = /^\(\s*(min|max)-(width|height):\s*(\d+)px\s*\)$/.exec(part.trim());
      if (m === null) return false;
      const now = m[2] === 'width' ? width : height;
      return m[1] === 'min' ? now >= Number(m[3]) : now <= Number(m[3]);
    }),
  );
}

export const baseRules = (): Rule[] => rulesOf(readFileSync('site/public/app/look/base.css', 'utf8'));

/** A selector as its compounds, each with the combinator before it. */
function stepsOf(selector: string): { by: string; compound: string }[] {
  const out = [{ by: ' ', compound: '' }];
  let depth = 0;
  for (const c of selector.trim()) {
    const last = out.at(-1)!;
    if (c === '(' || c === '[') depth++;
    if (c === ')' || c === ']') depth--;
    if (depth > 0 || !/[\s>+~]/.test(c)) last.compound += c;
    else if (last.compound !== '') out.push({ by: c.trim() || ' ', compound: '' });
    else if (c.trim() !== '') last.by = c;
  }
  return out;
}

/**
 * Whether the selector matches. happy-dom is asked for single compounds only: of `:has` it reads no more than the first
 * compound, and it keeps an answer that a change further down has made wrong. `scope` stands before the first compound.
 */
export function reaches(el: Element, selector: string, scope: Element | null = null): boolean {
  const steps = stepsOf(selector);
  const ups = (x: Element) => {
    const all: Element[] = [];
    for (let up = x.parentElement; up !== null; up = up.parentElement) all.push(up);
    return all;
  };
  const befores = (x: Element) => {
    const all: Element[] = [];
    for (let at = x.previousElementSibling; at !== null; at = at.previousElementSibling) all.push(at);
    return all;
  };
  const from = (x: Element, i: number): boolean => {
    if (!compound(x, steps[i]!.compound)) return false;
    if (i === 0 && scope === null) return true;
    const { by } = steps[i]!;
    const near = by === ' ' ? ups(x) : by === '>' ? ups(x).slice(0, 1) : by === '~' ? befores(x) : befores(x).slice(0, 1);
    return near.some((y) => (i === 0 ? y === scope : from(y, i - 1)));
  };
  return from(el, steps.length - 1);
}

function compound(el: Element, text: string): boolean {
  let rest = text;
  for (let m; (m = /:(not|has|is|where)\(/.exec(rest)); ) {
    let i = m.index + m[0].length;
    const start = i;
    for (let depth = 1; depth > 0; i++) depth += rest[i] === '(' ? 1 : rest[i] === ')' ? -1 : 0;
    const parts = listOf(rest.slice(start, i - 1));
    const round = () => [...(el.parentElement ?? el).querySelectorAll('*')];
    const any = m[1] === 'has' ? parts.some((p) => round().some((x) => reaches(x, p, el))) : parts.some((p) => reaches(el, p));
    if (any === (m[1] === 'not')) return false;
    rest = rest.slice(0, m.index) + rest.slice(i);
  }
  return rest === '' || el.matches(rest);
}

/** The rules that reach the element at the size, the winning one last. Of its own box only, none of its ::before. */
export function rulesFor(el: Element, size: Size, rules: Rule[] = baseRules()): { selector: string; rule: Rule }[] {
  return rules
    .filter((r) => r.ctx.every((c) => c.startsWith('@media') && holdsAt(c, size)))
    // rulesOf splits at every comma, one inside a bracket too.
    .flatMap((rule) => listOf(rule.selectors.join(', ')).filter((s) => !s.includes('::') && reaches(el, s)).map((selector) => ({ selector, rule })))
    .map((x, at) => ({ ...x, at, weight: weightOf(x.selector) }))
    .sort((a, b) => heavier(a.weight, b.weight) || a.at - b.at);
}

/** The value of the property that wins on the element, or null when no rule sets it. */
export function valueOf(el: Element, prop: string, size: Size, rules?: Rule[]): string | null {
  return rulesFor(el, size, rules).filter(({ rule }) => rule.decls.has(prop)).at(-1)?.rule.decls.get(prop) ?? null;
}

export const PHONE: Size = { width: 390, height: 800 };
export const LOW: Size = { width: 800, height: 390 };
export const WIDE: Size = { width: 1280, height: 800 };
export const WIDE_LOW: Size = { width: 1280, height: 480 };
export const WIDEST: Size = { width: 1920, height: 1000 };
export const SIZES: [string, Size][] = [
  ['a phone', PHONE],
  ['a phone on its side', LOW],
  ['a wide window', WIDE],
  ['a wide and low window', WIDE_LOW],
  ['the widest window', WIDEST],
];

/** What on an ancestor catches a fixed node, or shuts it in under what else the page raises. */
export const CATCHES = [
  'transform', 'translate', 'rotate', 'scale', 'perspective', 'filter', 'backdrop-filter', '-webkit-backdrop-filter', 'contain', 'container',
  'container-type', 'content-visibility', 'will-change', 'animation', 'animation-name', 'z-index', 'opacity', 'mix-blend-mode', 'isolation',
  'mask', '-webkit-mask', 'mask-image', '-webkit-mask-image', 'clip-path',
];
/** The ancestors of `el` that a rule of the sheet makes catch it at the size, each with what does. */
export function caughtBy(el: Element, size: Size, rules: Rule[] = baseRules()): string[] {
  const out: string[] = [];
  for (let up = el.parentElement; up !== null; up = up.parentElement) {
    const reach = rulesFor(up, size, rules);
    for (const prop of CATCHES) {
      const value = reach.filter(({ rule }) => rule.decls.has(prop)).at(-1)?.rule.decls.get(prop) ?? null;
      if (value !== null && !(prop === 'z-index' ? /^auto$/ : /^(none|auto|normal|visible|1)$/).test(value)) out.push(`${up.localName}.${up.className} { ${prop}: ${value} }`);
    }
  }
  return out;
}
