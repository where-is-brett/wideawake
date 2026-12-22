// @ts-check
// Which project the page is for, and how its calls name it.

const PROJECT_PATH_RE = /^\/p\/([a-z0-9-]{1,20})\/$/;

/**
 * The project a page path names, or null.
 * @param {string} pathname
 * @returns {string | null}
 */
export function projectOfPath(pathname) {
  const m = PROJECT_PATH_RE.exec(pathname);
  return m === null ? null : m[1] ?? null;
}

/** The project of the page now, read from the location on each call. @returns {string | null} */
export function pageProject() {
  return projectOfPath(location.pathname);
}

/**
 * With a project, `/api/<rest>` becomes `/api/p/<project>/<rest>`; any other path is unchanged.
 * @param {string} path
 * @param {string | null} project
 * @returns {string}
 */
export function apiPath(path, project) {
  if (project === null || !path.startsWith('/api/')) return path;
  return `/api/p/${project}/${path.slice('/api/'.length)}`;
}
