// @ts-check
// The only way a look builds a drawing: SVG elements with tags and attributes from allow-lists, and no text.

const SVG = 'http://www.w3.org/2000/svg';
const TAGS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line']);
const ATTRS = new Set([
  'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'class', 'transform', 'viewBox',
]);

/**
 * @param {string} tag
 * @param {Record<string, string | number> | null | undefined} attrs
 * @param {...(SVGElement | null)} children
 * @returns {SVGElement}
 */
export function draw(tag, attrs, ...children) {
  if (!TAGS.has(tag)) throw new Error('tag not allowed: ' + tag);
  const el = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attrs || {})) {
    if (!ATTRS.has(name) && !name.startsWith('data-')) throw new Error('attribute not allowed: ' + name);
    if (typeof value !== 'string' && !Number.isFinite(value)) throw new Error(name + ' must be a string or a finite number');
    el.setAttribute(name, String(value));
  }
  // A drawing is for the eye: words beside it say what it means.
  if (tag === 'svg') {
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('focusable', 'false');
  }
  for (const c of children) {
    if (c === null) continue;
    if (!(c instanceof Element) || c.namespaceURI !== SVG || !TAGS.has(c.localName)) throw new Error('child must be a drawing element or null');
    el.appendChild(c);
  }
  return el;
}
