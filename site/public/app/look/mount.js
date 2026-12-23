// @ts-check
// A theme's own home: what it is given, what the base puts into it, and what stands when it cannot be drawn. The plain
// home stands while the theme's module is on its way, without a display, and whenever the theme has failed.
// What a theme may not do: give the panel's spot, or anything round it, a transform (translate, rotate, scale), filter,
// backdrop-filter, perspective, contain, will-change, z-index, opacity or mask, or a running animation of one, and raise
// nothing above 10: the panel's bar with Undo is fixed at the foot of the window, and each of these would move or cover it.
import { announce } from '../announce.js';
import { h } from '../h.js';
import { realMotion, useMotion } from '../motion.js';
import { aboveMoved } from '../view-held.js';
import { setHomeRefresh } from '../view-run.js';
import { dayView } from './day.js';
import { draw } from './draw.js';
import { goalPart, keepingFocus, mountedHome, noticeParts, watchingPanel } from './home.js';
import { icon } from './icons.js';
import { panel } from './panel.js';
import { SPOTS } from './theme-kit.js';

/** @typedef {import('../model.js').State} State */
/** @typedef {import('../router.js').LookContext} LookContext */
/** @typedef {import('./day.js').DayView} DayView */
/** @typedef {{ link: (name: string) => string | null, draw: typeof draw, icon: typeof icon, say: (text: string) => void, reduced: () => boolean, select: (id: string) => void }} Tools */
/** @typedef {Record<typeof SPOTS[number], Element>} Spots */
/** @typedef {{ node: Element, spots: Spots, update: (view: DayView) => void, leave: () => void }} Drawn */
/** @typedef {{ home: (view: DayView, tools: Tools) => Drawn, move?: import('../motion.js').MotionImpl }} ThemeModule */

/** The names of the themes that have failed in this load. @type {Set<string>} */
const failed = new Set();

/** Stands for the theme whose move was plugged last. @type {(() => void) | null} */
let mover = null;

/** @param {string} name */
export const failureLine = (name) => `${name} could not be drawn. Everything is here.`;

const LINKS = ['plan', 'list', 'decided', 'settings', 'tokens'];

/** @param {(id: string) => void} select the home's panel's @returns {Tools} */
const toolsFor = (select) => ({
  link: (name) => (LINKS.includes(name) ? `#/${name}` : null),
  draw,
  icon,
  say: announce,
  reduced: () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  select,
});

/**
 * Throws unless each of the four spots is an element inside the node, none of them another one or inside another.
 * @param {Drawn} made
 */
function checkSpots({ node, spots }) {
  const all = SPOTS.map((name) => spots[name]);
  const stand = all.every(
    (spot, i) => spot instanceof Element && spot !== node && node.contains(spot) && all.every((other, k) => i === k || !spot.contains(other)),
  );
  if (!stand) throw new Error('the spots are not in place');
}

/** @param {Drawn} made */
function checked(made) {
  const whole = made.node instanceof Element && typeof made.update === 'function' && typeof made.leave === 'function';
  if (!whole) throw new Error('not a home');
  checkSpots(made);
  return made;
}

/** @param {readonly Node[]} a @param {readonly Node[]} b */
const same = (a, b) => a.length === b.length && a.every((n, i) => n.isEqualNode(b[i]));

/**
 * A notice's kind, not its words: a text that grows a line moves the panel, which is seen for itself. A theme may have
 * left what is no element there.
 * @param {Node} n
 */
const kind = (n) => (n instanceof Element ? `${n.localName} ${n.className} ${n.getAttribute('href')}` : String(n.nodeType));

/** @param {readonly Node[]} a @param {readonly Node[]} b */
const sameKinds = (a, b) => a.length === b.length && a.every((n, i) => kind(n) === kind(b[i]));

/**
 * Puts the nodes into the spot, unless equal ones are there: those keep their focus.
 * @param {Element} spot @param {(Element | null)[]} parts
 */
function fill(spot, parts) {
  const nodes = parts.filter((x) => x !== null);
  if (same(nodes, [...spot.childNodes])) return;
  spot.replaceChildren(...nodes);
}

/**
 * Fills the base's spots; `strip` stays empty, as the panel holds the strip's place.
 * @param {Spots} spots @param {State} state @param {DayView} view @param {Date} now @param {Element} card the panel's node
 */
function fillSpots(spots, state, view, now, card) {
  const { heavy, stale, mac, failed: lost } = noticeParts(state, view, now);
  fill(spots.goal, [goalPart(view.goal)]);
  // That very node, and left where it is when it stands there.
  if (spots.panel.firstChild !== card || spots.panel.childNodes.length !== 1) spots.panel.replaceChildren(card);
  fill(spots.notices, [/** @type {Element | null} */ (heavy), stale, view.mac ? mac : null, lost]);
}

/**
 * A theme's home as a screen that stays on the page. Its node is the same for its whole life; in it stands either the
 * plain home or the theme's.
 * @param {{ name: string, load: () => Promise<unknown>, wait?: number }} options
 * @returns {(state: State, ctx: LookContext) => import('../router.js').Mounted}
 */
export function themedHome({ name, load, wait = 4000 }) {
  /** The module's theme once it has come, kept for every later visit. @type {ThemeModule | null} */
  let theme = null;
  let asked = false;
  /** Draws the home that is on the page, or null when there is none. @type {(() => void) | null} */
  let current = null;

  const fail = () => {
    failed.add(name);
    // Only its own move is taken off: another theme's home may have plugged one since.
    if (mover !== fail) return;
    useMotion(realMotion);
    mover = null;
  };
  const broke = () => {
    fail();
    current?.();
  };

  const ask = () => {
    asked = true;
    const timer = setTimeout(broke, wait);
    new Promise((resolve) => resolve(load())).then(
      (module) => {
        clearTimeout(timer);
        if (failed.has(name)) return;
        const given = /** @type {{ default?: ThemeModule }} */ (module).default;
        if (typeof given?.home !== 'function') return broke();
        theme = given;
        current?.();
      },
      () => {
        clearTimeout(timer);
        broke();
      },
    );
  };

  /** Plugged anew at each draw: answering plugs today's motion when it comes on. */
  const plug = () => {
    const own = theme?.move;
    if (own === undefined) return;
    mover = fail;
    useMotion({
      move: (kind, node) => {
        try {
          own.move(kind, node);
        } catch {
          broke();
        }
      },
    });
  };

  return (state, ctx) => {
    if (!asked && !failed.has(name)) ask();
    const root = h('div', { class: 'look-home' });
    let newest = { state, ctx };
    let left = false;
    /** @type {ReturnType<typeof mountedHome> | null} */
    let plain = null;
    /** The line the plain home was mounted with. @type {string | undefined} */
    let line;
    /** @type {Drawn | null} */
    let drawn = null;
    const refresh = () => {
      if (!left && root.isConnected) redraw();
    };
    /** Whether a draw is running, and whether the one that follows a selection is. */
    let drawing = false;
    let following = false;
    /** Selected while a draw ran. @type {string | null} */
    let wanted = null;
    // One for both homes, for as long as this one stands. Once left it selects nothing. The draw that follows a
    // selection runs also before the home is in the page.
    const card = panel({ redraw: () => (following ? redraw() : refresh()), say: announce });
    const tools = toolsFor((id) => {
      if (drawing) wanted = id;
      else card.select(id);
    });

    /** What `next` gives takes the root's place. @param {() => Element} next */
    const swap = (next) => {
      const stood = root.firstChild !== null;
      root.replaceChildren(next());
      // The plain home keeps its own room for the bar at the foot.
      root.classList.toggle('plain-themed', plain === null);
      if (stood) aboveMoved();
    };

    const dropTheme = () => {
      const old = drawn;
      drawn = null;
      try {
        old?.leave();
      } catch {
        fail();
      }
    };

    const lineNow = () => (failed.has(name) ? failureLine(name) : undefined);

    const showPlain = () => {
      if (drawn === null && plain !== null && line === lineNow()) return plain.update(newest.state, newest.ctx);
      swap(() => {
        // Its `leave` may fail the theme, so the line is asked for afterwards.
        dropTheme();
        line = lineNow();
        plain = mountedHome(newest.state, newest.ctx, line, card);
        // The plain home's own refresh shows no panel.
        setHomeRefresh(refresh);
        return plain.node;
      });
    };

    /** @param {ThemeModule} module @param {DayView} view */
    const showTheme = (module, view) => {
      if (drawn === null) {
        const made = checked(module.home(view, tools));
        fillSpots(made.spots, newest.state, view, newest.ctx.now, card.node);
        plain = null;
        swap(() => made.node);
        drawn = made;
        setHomeRefresh(refresh);
      } else {
        // Noted before the theme's `update`, which may empty the spot.
        const noticed = [...drawn.spots.notices.childNodes];
        drawn.update(view);
        checkSpots(drawn);
        fillSpots(drawn.spots, newest.state, view, newest.ctx.now, card.node);
        if (!sameKinds(noticed, [...drawn.spots.notices.childNodes])) aboveMoved();
      }
      plug();
    };

    /** The theme's home or the plain one, round the panel. @param {Readonly<DayView> | null} day */
    const stand = (day) => {
      if (theme !== null && !failed.has(name) && day !== null) {
        try {
          return showTheme(theme, Object.freeze({ ...day, at: card.at() }));
        } catch {
          fail();
        }
      }
      showPlain();
    };

    /** Stands the home, which may move the panel's node: it has its focus and scroll again. @param {Readonly<DayView> | null} day */
    const carrying = (day) => {
      const top = card.node.scrollTop;
      keepingFocus(root, () => {
        stand(day);
        return root;
      });
      if (card.node.scrollTop !== top) card.node.scrollTop = top;
    };

    const drawOnce = () =>
      watchingPanel(card.node, () =>
        // Round the panel's draw as well, which may take away the link that has the focus.
        keepingFocus(root, () => {
          const day = newest.state.display ? dayView(newest.state, newest.ctx.now) : null;
          // Before the theme is told, which hears where it stands. A throw of its own is no failure of the theme's.
          if (day !== null) card.show(newest.state, day, newest.ctx.act);
          carrying(day);
          return root;
        }),
      );

    const redraw = () => {
      if (left) return;
      const within = drawing;
      if (!within) wanted = null;
      drawing = true;
      try {
        drawOnce();
      } finally {
        drawing = within;
      }
      if (within || following || wanted === null) return;
      // One draw more and no more: what is selected during that one is dropped.
      following = true;
      try {
        card.select(wanted);
      } finally {
        following = false;
      }
    };

    const leave = () => {
      left = true;
      dropTheme();
      card.leave();
      if (current === redraw) current = null;
    };

    current = redraw;
    try {
      redraw();
    } catch (error) {
      // The router never gets this home, so it cannot leave it.
      leave();
      throw error;
    }
    return {
      node: root,
      update: (next, nextCtx) => {
        newest = { state: next, ctx: nextCtx };
        redraw();
      },
      leave,
    };
  };
}
