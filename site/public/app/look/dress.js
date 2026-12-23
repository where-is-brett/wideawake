// @ts-check
// Which stylesheet the page wears: settled before the lock opens, and changed later without a reload. The choice is
// read here, never written.
import { BASE_LINK, baseSheetLoaded } from './base-sheet.js';
import { readChoice } from './choice.js';
import { THEMES, TODAY, themeOf } from './themes.js';

/** @typedef {import('./themes.js').Theme} Theme */
/** @typedef {'today' | 'plain' | 'theme'} Kind */

export const SHEET_WAIT_MS = 4000;

/** What the page wears: a theme's id, today or neither, with the link of that sheet. @type {{ id: string | null, link: HTMLLinkElement | null }} */
let current = { id: null, link: null };
/** Whether base.css had arrived. Asked once: a disabled link may give no sheet. */
let hasBase = false;
/** The bar colours the start page had, before any theme. */
let startBars = { light: '', dark: '' };
/** Gives up the change still waiting, if there is one. */
let drop = () => {};

/** What the page wears: a theme's id, `today`, or null for the plain look. @returns {string | null} */
export function worn() {
  return current.id;
}

/** @param {'light' | 'dark'} scheme */
function barMeta(scheme) {
  return document.querySelector(`meta[name="theme-color"][media="(prefers-color-scheme: ${scheme})"]`);
}

/** The theme's attribute and bar colours; for null, no attribute and the start page's colours. @param {Theme | null} theme */
function paint(theme) {
  if (theme === null) document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme.id);
  for (const scheme of /** @type {const} */ (['light', 'dark'])) {
    barMeta(scheme)?.setAttribute('content', (theme?.bar ?? startBars)[scheme]);
  }
}

/** @param {() => void} moved @returns {() => void} */
function quietly(moved) {
  return () => {
    try {
      moved();
    } catch {
      // the page stays dressed as it is
    }
  };
}

/** @param {HTMLLinkElement} link */
function intoHead(link) {
  document.head.append(link);
}

/** @param {Theme} theme */
function themeLink(theme) {
  return sheetLink(`/app/themes/${theme.id}/theme.css`);
}

/** @param {string} href @returns {HTMLLinkElement} */
function sheetLink(href) {
  const link = document.createElement('link');
  link.setAttribute('rel', 'stylesheet');
  link.setAttribute('href', href);
  return link;
}

/** The link, loading its sheet without drawing it. @param {HTMLLinkElement} link */
function hidden(link) {
  link.setAttribute('media', 'not all');
  return link;
}

/** Draws a hidden sheet that has loaded. @param {HTMLLinkElement} link */
function show(link) {
  // On the sheet, not the attribute: WebKit fetches the file again when the attribute changes,
  // and the page would be without it until then.
  /** @type {CSSStyleSheet} */ (link.sheet).media.mediaText = 'all';
}

/** Whether the sheet is there with a rule in it; reading the rules may throw. @param {HTMLLinkElement} link */
function hasRules(link) {
  try {
    return (link.sheet?.cssRules.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/** Takes the base sheet out of the page's look; its link stays. */
function disableBase() {
  const base = /** @type {HTMLLinkElement | null} */ (document.querySelector(BASE_LINK));
  if (base !== null) base.disabled = true;
}

/**
 * Attaches the sheet and says whether it loaded: false when it failed, had not answered in time or could not be
 * attached. Only the first of these counts, and `first` is told of it at once; `each` hears every load and error after
 * that, late ones included.
 * @param {HTMLLinkElement} link @param {(link: HTMLLinkElement) => void} attach
 * @param {(loaded: boolean) => void} first @param {(loaded: boolean) => void} each
 * @returns {Promise<boolean>}
 */
function answered(link, attach, first, each) {
  return new Promise((resolve) => {
    let open = true;
    /** @param {boolean} loaded */
    const done = (loaded) => {
      if (!open) return;
      open = false;
      clearTimeout(timer);
      resolve(loaded);
      first(loaded);
    };
    const timer = setTimeout(() => done(false), SHEET_WAIT_MS);
    for (const [type, loaded] of /** @type {const} */ ([['load', true], ['error', false]])) {
      link.addEventListener(type, () => {
        done(loaded);
        each(loaded);
      });
    }
    try {
      attach(link);
    } catch {
      done(false);
    }
  });
}

/**
 * The theme's attribute, sheet and bar colours, put on at once; all three go back if the sheet fails, has not
 * answered in time or cannot be attached, unless another look is worn by then. Only its first answer counts.
 * @param {Theme} theme @param {(link: HTMLLinkElement) => void} attach @param {() => void} told called once, at that answer or when it is given up
 * @returns {boolean} whether it was attached
 */
function wear(theme, attach, told) {
  const link = themeLink(theme);
  const undo = () => {
    if (current.link !== link) return;
    current = { id: null, link: null };
    paint(null);
    link.remove();
  };
  let open = true;
  /** @param {boolean} loaded */
  const done = (loaded) => {
    if (!open) return;
    open = false;
    clearTimeout(timer);
    if (!loaded) undo();
    told();
  };
  const timer = setTimeout(() => done(false), SHEET_WAIT_MS);
  link.addEventListener('load', () => done(true));
  link.addEventListener('error', () => done(false));
  current = { id: theme.id, link };
  paint(theme);
  try {
    attach(link);
    return true;
  } catch {
    open = false;
    clearTimeout(timer);
    undo();
    return false;
  }
}

/**
 * `ready` always resolves. A theme and the plain look give it at once, so the lock is not held back.
 * `moved` is called at every load and error of a sheet, for a theme's only at the first or when it is given up, after
 * what is done here: the whole page may have moved.
 * `today` is true when today's look was chosen and the base is there: with it, 'plain' means that app.css did not come.
 * @param {{ choice?: string | null, themes?: readonly Theme[], baseLoaded?: boolean, attach?: (link: HTMLLinkElement) => void, moved?: () => void }} [o]
 * @returns {{ theme: Theme | null, ready: Promise<Kind>, today?: boolean }}
 */
export function dress({
  choice = readChoice(),
  themes = THEMES,
  baseLoaded = baseSheetLoaded(),
  attach = intoHead,
  moved = () => {},
} = {}) {
  const told = quietly(moved);
  current = { id: null, link: null };
  hasBase = baseLoaded;
  startBars = { light: barMeta('light')?.getAttribute('content') ?? '', dark: barMeta('dark')?.getAttribute('content') ?? '' };
  drop = () => {};
  if (!baseLoaded) {
    const base = document.querySelector(BASE_LINK);
    base?.addEventListener('load', told);
    base?.addEventListener('error', told);
    // The base sheet and app.css must not be worn together, whichever of them arrives late.
    const link = sheetLink('/app.css');
    const ready = answered(
      link,
      attach,
      () => {
        current = { id: TODAY, link };
      },
      (loaded) => {
        if (loaded) disableBase();
        told();
      },
    ).then(/** @returns {Kind} */ () => 'today');
    return { theme: null, ready };
  }
  if (choice === TODAY) {
    const link = sheetLink('/app.css');
    const ready = answered(
      link,
      attach,
      (loaded) => {
        if (loaded) {
          disableBase();
          current = { id: TODAY, link };
        } else link.remove();
      },
      told,
    ).then(/** @returns {Kind} */ (loaded) => (loaded ? 'today' : 'plain'));
    return { theme: null, ready, today: true };
  }
  const theme = themeOf(choice, themes);
  if (theme === null || !wear(theme, attach, told)) return { theme: null, ready: Promise.resolve('plain') };
  return { theme, ready: Promise.resolve('theme') };
}

/**
 * Changes the look of a dressed page. What is new loads first, hidden: nothing drawn changes until all of it is there,
 * and then everything at once. False, with the page as it was, when that cannot be done. Each call wins over one still
 * waiting.
 * @param {string} id a theme's id, or today
 * @param {{ themes?: readonly Theme[], attach?: (link: HTMLLinkElement) => void, moved?: () => void }} [o]
 * @returns {Promise<boolean>}
 */
export function change(id, { themes = THEMES, attach = intoHead, moved = () => {} } = {}) {
  drop();
  const theme = themes.find((t) => t.id === id) ?? null;
  if (id !== TODAY && theme === null) return Promise.resolve(false);
  // Without base.css the page wears app.css and can wear nothing else.
  if (!hasBase) return Promise.resolve(id === TODAY);
  if (id === current.id) return Promise.resolve(true);

  const link = hidden(theme === null ? sheetLink('/app.css') : themeLink(theme));
  const base = document.querySelector(BASE_LINK);
  /** Today's look has base.css disabled, and a disabled link is not enabled again: a new one takes its place. @type {HTMLLinkElement | null} */
  let freshBase = null;
  if (current.id === TODAY) {
    const href = base?.getAttribute('href');
    if (!href) return Promise.resolve(false);
    freshBase = hidden(sheetLink(href));
  }
  const coming = freshBase === null ? [link] : [freshBase, link];

  return new Promise((resolve) => {
    let open = true;
    const waiting = new Set(coming);
    /** @param {boolean} swapped */
    const end = (swapped) => {
      open = false;
      drop = () => {};
      clearTimeout(timer);
      for (const l of coming) {
        l.removeEventListener('load', heard);
        l.removeEventListener('error', heard);
      }
      resolve(swapped);
    };
    const giveUp = () => {
      for (const l of coming) l.remove();
      end(false);
    };
    const swap = () => {
      try {
        coming.forEach(show);
      } catch {
        giveUp();
        return;
      }
      current.link?.remove();
      if (freshBase !== null) {
        base?.remove();
        freshBase.setAttribute('data-look', 'base');
      }
      if (theme === null) disableBase();
      current = { id, link };
      paint(theme);
      end(true);
      quietly(moved)();
    };
    /** @param {Event} event */
    const heard = (event) => {
      const from = /** @type {HTMLLinkElement} */ (event.currentTarget);
      if (event.type === 'error' || !hasRules(from)) {
        giveUp();
        return;
      }
      waiting.delete(from);
      if (waiting.size === 0) swap();
    };
    const timer = setTimeout(giveUp, SHEET_WAIT_MS);
    drop = giveUp;
    for (const l of coming) {
      l.addEventListener('load', heard);
      l.addEventListener('error', heard);
    }
    try {
      for (const l of coming) {
        if (open) attach(l);
      }
    } catch {
      if (open) giveUp();
    }
  });
}
