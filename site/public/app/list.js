// @ts-check
// The list page: the project ids the reader may see, each a link to its page, and nothing else.
import { h } from './h.js';
import { pageFetch } from './page-fetch.js';

// The shape of a project id, as the Worker holds it.
const PROJECT_ID_RE = /^[a-z0-9-]{1,20}$/;

/** @param {string} text @returns {HTMLElement} */
function line(text) {
  return h('section', { class: 'card' }, h('p', { class: 'muted' }, text));
}

/** @param {unknown} body @returns {string[] | null} the ids that match, or null when the body is not a project list */
function idsOf(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  const list = /** @type {{ projects?: unknown }} */ (body).projects;
  if (keys.length !== 1 || keys[0] !== 'projects' || !Array.isArray(list)) return null;
  const good = list.filter((id) => typeof id === 'string' && PROJECT_ID_RE.test(id));
  if (list.length > 0 && good.length === 0) return null;
  return good;
}

/** @param {HTMLElement} root @param {(u: string, i?: RequestInit) => Promise<Response>} [fetcher] @returns {Promise<void>} */
export async function showProjects(root, fetcher = pageFetch) {
  /** @type {string[] | null} */
  let ids = null;
  try {
    const res = await fetcher('/api/projects', { credentials: 'same-origin', redirect: 'manual' });
    if (res.status === 200) ids = idsOf(await res.json());
  } catch {
    ids = null;
  }
  if (ids === null) {
    root.replaceChildren(line('Projects could not be shown.'));
    return;
  }
  if (ids.length === 0) {
    root.replaceChildren(line('No projects.'));
    return;
  }
  const rows = ids.map((id) => {
    const a = h('a', { class: 'group-row' }, h('span', { class: 'row-main' }, h('span', { class: 'row-name' }, id)));
    a.setAttribute('href', '/p/' + id + '/');
    return a;
  });
  root.replaceChildren(h('div', { class: 'list' }, h('header', { class: 'list-head' }, h('h1', { class: 'list-title' }, 'Projects')), h('div', { class: 'card rows' }, ...rows)));
}

const app = typeof document === 'undefined' ? null : document.getElementById('app');
if (app) void showProjects(app);
