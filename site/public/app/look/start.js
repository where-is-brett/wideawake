// @ts-check
// The start of a look: dress, then the lock, then the router.
import { load } from '../router.js';
import { pageFetch } from '../page-fetch.js';
import { openLock } from '../lock.js';
import { realMotion, useMotion } from '../motion.js';
import { aboveMoved } from '../view-held.js';
import { baseSheetLoaded } from './base-sheet.js';
import { change, dress, worn } from './dress.js';
import { writeChoice } from './choice.js';
import { THEMES, TODAY } from './themes.js';
import { mountedHome } from './home.js';
import { areaScreen } from './area.js';
import { cardScreens } from './card.js';
import { decidedItemScreen, decidedScreen } from './decided.js';
import { planScreen } from './plan.js';
import { settingsScreen } from './settings.js';
import { failureLine, themedHome } from './mount.js';
import { THEME_FILES } from './theme-files.js';

const TODAY_NAME = "Today's look";

/**
 * The lock opens whatever dressing does: on a throw or a rejection the page goes on as today's. Gives what the screens
 * are to be set for: a theme's id, today, or null for the plain look, with the line its home is to say, if any.
 * @returns {Promise<{ id: string | null, line?: string }>}
 */
async function dressed() {
  try {
    const dressing = dress({ moved });
    const kind = await dressing.ready;
    if (kind === 'today') return { id: TODAY };
    if (kind === 'plain' && dressing.today === true) return { id: null, line: `${TODAY_NAME} could not be loaded.` };
    return { id: dressing.theme?.id ?? null };
  } catch {
    document.documentElement.removeAttribute('data-theme');
    if (!baseSheetLoaded()) {
      const link = document.createElement('link');
      link.setAttribute('rel', 'stylesheet');
      link.setAttribute('href', '/app.css');
      link.addEventListener('load', aboveMoved);
      link.addEventListener('error', aboveMoved);
      document.head.append(link);
    }
    return { id: TODAY };
  }
}

/** The looks to choose among, in the order shown. */
const names = [...THEMES.map(({ id, name }) => ({ id, name })), { id: TODAY, name: TODAY_NAME }];
const settings = settingsScreen({ names, worn: () => worn(), pick: pickLook });
const cards = cardScreens({ redraw });
/** A screen asked for a draw before `load` had answered. */
let wanted = false;

/** Draws the page again, as a look's screen asks. */
function redraw() {
  if (page === undefined) wanted = true;
  else page.redraw();
}

/** A theme's own home, made once for its id and kept, so a return to it asks for nothing again. @type {Map<string, ReturnType<typeof themedHome>>} */
const homes = new Map();

/** @param {string | null} id */
function homeOf(id) {
  const theme = THEMES.find((t) => t.id === id);
  if (theme === undefined || !Object.hasOwn(THEME_FILES, theme.id)) return mountedHome;
  const home = homes.get(theme.id) ?? themedHome({ name: theme.name, load: THEME_FILES[theme.id] });
  homes.set(theme.id, home);
  return home;
}

/**
 * The screens that the plain look and every theme draw themselves. With a `line`, about a look whose sheet did not
 * come, the home is the plain one that says it.
 * @param {string | null} id @param {string} [line] @returns {import('../router.js').Look['screens']}
 */
const lookScreens = (id, line) => ({
  home:
    line === undefined
      ? homeOf(id)
      : (/** @type {import('../model.js').State} */ state, /** @type {import('../router.js').LookContext} */ ctx) =>
          mountedHome(state, ctx, line),
  group: areaScreen,
  decided: decidedScreen,
  'decided-item': decidedItemScreen,
  plan: planScreen,
  settings,
  ...cards,
});

/** Today's look draws its own screens; with a theme to go back to, Settings is the way there. @returns {import('../router.js').Look['screens']} */
const todayScreens = () => (names.length > 1 ? { settings } : {});

/** Always one object: the router asks it at each draw. @type {import('../router.js').Look} */
const look = { screens: {} };
/** What `load` gave. It draws Settings before it answers, so a tap may come while there is none yet. @type {Awaited<ReturnType<typeof load>> | undefined} */
let page;
/** What the screens were last set for, as `worn` names it; undefined until the lock opens. @type {string | null | undefined} */
let setFor;
/** A sheet answered while the lock was closed. */
let movedEarly = false;

/** @param {string | null} id @param {string} [line] */
function setScreens(id, line) {
  setFor = id;
  look.screens = id === TODAY ? todayScreens() : lookScreens(id, line);
}

/**
 * Another look from here on: its screens, today's motion until a home of it plugs its own, and the page drawn anew.
 * @param {string | null} id @param {string} [line]
 */
function changeScreens(id, line) {
  setScreens(id, line);
  useMotion(realMotion);
  page?.redraw();
}

/** Changes the screens when what is worn is no longer what they were set for. */
function follow() {
  const now = worn();
  if (now === setFor) return;
  // A theme that is worn no more, with no look picked: its sheet failed.
  const lost = now === null ? THEMES.find((t) => t.id === setFor) : undefined;
  changeScreens(now, lost === undefined ? undefined : failureLine(lost.name));
}

/** A sheet of the first dressing has loaded or failed; one that fails takes its look off. */
function moved() {
  aboveMoved();
  if (setFor === undefined) movedEarly = true;
  else follow();
}

/**
 * Wears another look without a reload, and remembers it. False, with the page as it was, when it cannot be worn.
 * @param {string} id a theme's id, or today
 */
async function pickLook(id) {
  try {
    if (!(await change(id, { moved: aboveMoved }))) return false;
    // A phone that refuses to store it wears it all the same.
    writeChoice(id);
    changeScreens(id);
    return true;
  } catch {
    return false;
  }
}

document.addEventListener('touchstart', () => {}, { passive: true });
// The lock first: nothing locked is called until it opens.
void dressed().then(async ({ id, line }) => {
  await openLock();
  setScreens(id, line);
  if (movedEarly) follow();
  const before = setFor;
  page = await load((url, init) => pageFetch(url, init), undefined, undefined, look);
  // Changed while it loaded, or a screen asked: the page may still be drawn as before.
  if (setFor !== before || wanted) page.redraw();
});
