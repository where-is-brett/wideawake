// @ts-check
// The only way the page builds DOM: text goes in as text, tags and attributes come from allow-lists.

const TAGS = new Set([
  'a', 'article', 'button', 'div', 'em', 'footer', 'h1', 'h2', 'h3', 'header', 'li', 'main', 'nav', 'ol', 'p', 'section', 'span', 'strong', 'textarea', 'ul',
]);
const PLAIN = new Set(['class', 'role', 'type', 'title', 'placeholder', 'rows']);

/** @param {HTMLElement} el @param {string} name @param {unknown} value */
function setAttr(el, name, value) {
  if (name === 'disabled') {
    if (typeof value !== 'boolean') throw new Error('disabled must be true or false');
    if (value) el.setAttribute('disabled', '');
    return;
  }
  const text = String(value);
  if (PLAIN.has(name) || name.startsWith('aria-') || name.startsWith('data-')) {
    el.setAttribute(name, text);
    return;
  }
  if (name === 'href') {
    if (typeof value !== 'string' || !value.startsWith('#')) throw new Error('href must start with #');
    el.setAttribute('href', value);
    return;
  }
  throw new Error('attribute not allowed: ' + name);
}

/**
 * @param {string} tag
 * @param {Record<string, string | number | boolean | null | undefined> | null | undefined} attrs
 * @param {...(Node | string | number | null | undefined | false)} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs, ...children) {
  if (!TAGS.has(tag)) throw new Error('tag not allowed: ' + tag);
  const el = document.createElement(tag);
  for (const [name, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || (v === false && name !== 'disabled')) continue;
    setAttr(el, name, v === true && name !== 'disabled' ? 'true' : v);
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (c instanceof Node) el.appendChild(c);
    else if (typeof c === 'string' || typeof c === 'number') el.appendChild(document.createTextNode(String(c)));
    else throw new Error('child must be a Node, a string or a number');
  }
  return el;
}

/** A back control: a plain link to the parent, named for it. @param {string} href @param {string} name @returns {HTMLElement} */
export function backLink(href, name) {
  return h('a', { class: 'back', href }, name);
}

/** The card for a screen with nothing to show: a way home, then the line. @returns {HTMLElement} */
export function nothingHere() {
  return h('section', { class: 'card', 'data-screen': 'nothing' }, backLink('#/', 'Home'), h('p', null, 'Nothing here.'));
}
