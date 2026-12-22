// @ts-check
// Route parsing, loading the state, and the shell around the screens.
import { h, nothingHere } from './h.js';
import { macLine, renderHome } from './view-home.js';
import { renderItem, notePlace } from './view-item.js';
import { renderList } from './view-list.js';
import { renderRun } from './view-run.js';
import { renderGroup } from './view-group.js';
import { renderDecided, renderDecidedItem } from './view-decided.js';
import { renderChat, allKeptText } from './view-chat.js';
import { copyHelp, SIGNIN_ENDED } from './copy-help.js';
import { renderTokens } from './view-tokens.js';
import { renderSettings } from './view-settings.js';
import { renderPlan } from './view-plan.js';
import { markFetchedAt, staleLine } from './model.js';
import { closeMenu } from './menu.js';
import { aboveMoved } from './view-held.js';
import { heavyDeps, renderHeavyCard } from './view-heavy.js';
import { makeActions, endedSignIn } from './write.js';
import { slot as registerSlot } from './slots/register.js';
import { slot as cardSlot } from './slots/card.js';
import { slot as sessionSlot } from './slots/session.js';
import { slot as holdSlot } from './slots/hold.js';
import { slot as answersSlot } from './slots/answers.js';
import { slot as switchSlot } from './slots/switch.js';
import { slot as undoSlot } from './slots/undo.js';

/** @typedef {import('./model.js').State} State */
/** @typedef {import('./slots/types.js').PageSlot} PageSlot */

/** The page slots, in the order they draw. Each module fills only its own slot file. @type {PageSlot[]} */
export const SLOTS = [registerSlot, cardSlot, sessionSlot, holdSlot, answersSlot, switchSlot, undoSlot];

/** The first part of the hash each page slot owns, and the slot that owns it. */
export const SLOT_SCREENS = Object.freeze({ register: 'register', confirm: 'card', answers: 'answers', switch: 'switch', undo: 'undo' });

/** The slots' names, in the order of SLOTS. */
const SLOT_NAMES = ['register', 'card', 'session', 'hold', 'answers', 'switch', 'undo'];
Object.freeze(SLOTS);
Object.freeze(SLOT_NAMES);

/**
 * The slot screen a hash names, if any: the parts as `route` splits them, the first one of the four a slot owns.
 * Null for any other hash, and for one with a part that does not decode.
 * @param {string} hash
 * @returns {{ slot: string, screen: string, arg: string[] } | null}
 */
export function slotRoute(hash) {
  const parts = String(hash || '').replace(/^#\/?/, '').split('/').filter((p) => p !== '');
  const first = parts[0];
  if (first === undefined || !Object.hasOwn(SLOT_SCREENS, first)) return null;
  /** @type {string[]} */
  const arg = [];
  for (const part of parts.slice(1)) {
    try { arg.push(decodeURIComponent(part)); } catch { return null; }
  }
  return { slot: /** @type {Record<string, string>} */ (SLOT_SCREENS)[first], screen: first, arg };
}

/** @param {string} hash @returns {{ screen: string, arg: string | null, item?: string | null }} */
export function route(hash) {
  const parts = String(hash || '').replace(/^#\/?/, '').split('/').filter((p) => p !== '');
  const [first, second] = parts;
  if (parts.length === 0) return { screen: 'home', arg: null };
  /** @param {string} s @returns {string | null} */
  const dec = (s) => {
    try { return decodeURIComponent(s); } catch { return null; }
  };
  if (parts.length === 1 && ['run', 'list', 'decided', 'tokens', 'settings', 'plan'].includes(first)) return { screen: first, arg: null };
  if (parts.length === 2 && first === 'run') return { screen: 'run', arg: dec(second) };
  if (parts.length === 3 && first === 'run') return { screen: 'run', arg: dec(second), item: dec(parts[2]) };
  if (parts.length === 2 && first === 'item') return { screen: 'item', arg: dec(second) };
  if (parts.length === 2 && first === 'group') return { screen: 'group', arg: dec(second) };
  if (parts.length === 2 && first === 'chat') return { screen: 'chat', arg: dec(second) };
  if (parts.length === 2 && first === 'decided') return { screen: 'decided-item', arg: dec(second) };
  if (parts.length === 2 && first === 'heavy') return { screen: 'heavy', arg: dec(second) };
  return { screen: 'home', arg: null };
}

/** Placeholder until the real screens arrive. @param {string} screen @param {string | null} arg */
function placeholder(screen, arg) {
  return h('section', { class: 'card', 'data-screen': screen }, arg ? screen + ' ' + arg : screen);
}

/** Retry is a full page load: signing in again after the 24-hour sign-in needs one. Each slot's error line follows it. @param {() => void} reload @param {PageSlot[]} slots */
function unreachable(reload, slots) {
  const button = h('button', { type: 'button', class: 'button' }, 'Retry');
  button.addEventListener('click', () => reload());
  /** @type {Node[]} */
  const lines = [];
  for (const slot of slots) {
    try {
      const line = slot.errorLine?.();
      if (line instanceof Node) lines.push(line);
    } catch {
      // a line that throws is left out
    }
  }
  return h('section', { class: 'card', role: 'alert' }, h('p', null, "Can't reach the dashboard right now."), button, ...lines);
}

/**
 * One line over the last good screen when a later refresh fails. Retry reloads when the sign-in has ended (a 403, a 401 or a redirect) and otherwise re-runs the refresh, so a typed draft stays.
 * @param {() => void} reload @param {() => void} refetch @param {boolean} refused the sign-in has ended (403, 401 or redirect)
 * @param {() => void} copyMoved called when the principal's Copy line or field has moved what is below the notice
 */
function refreshFailed(reload, refetch, refused, copyMoved) {
  const button = h('button', { type: 'button', class: 'button' }, 'Retry');
  button.addEventListener('click', () => (refused ? reload() : refetch()));
  const kept = allKeptText();
  // Its Copy's line and field come in under the notice, so what is below moves: the guard starts again (A118).
  const help = kept === '' || !refused ? [] : [copyHelp(SIGNIN_ENDED, () => allKeptText(), null, copyMoved)];
  return h('div', { class: 'notice', role: 'status' }, h('p', null, "Couldn't refresh just now"), button, ...help);
}

/**
 * @typedef {(url: string, init?: object) => Promise<{ ok: boolean, status: number, json: () => Promise<any> }>} Fetcher
 */

/**
 * Arrow keys follow the Back and Next links of the run's head (a disabled chevron does nothing); Escape on a sheet
 * follows its close link. Nothing happens when the event is composing, was already handled, or (arrows) carries a
 * modifier or comes from a field. An open menu takes an arrow first. Never throws.
 * @param {KeyboardEvent} e
 * @param {HTMLElement} root
 */
function keyDown(e, root) {
  try {
    if (e.defaultPrevented || e.isComposing) return;
    const t = e.target;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (t instanceof Element && (t.closest('input, textarea') !== null || t.closest('[contenteditable]') !== null)) return;
      // The More that opened the menu, found before the menu is closed: focus goes back to it.
      const more = /** @type {HTMLElement | null} */ (root.querySelector('button.menu-more[aria-expanded="true"]'));
      if (closeMenu()) {
        if (more !== null && more.isConnected) more.focus();
        return;
      }
      const link = root.querySelector('header.run-head a.' + (e.key === 'ArrowRight' ? 'run-next' : 'run-back'));
      const to = link === null ? null : link.getAttribute('href');
      if (to !== null) location.hash = to;
    } else if (e.key === 'Escape') {
      if (t instanceof HTMLTextAreaElement && t.value !== '') return;
      const close = root.querySelector('article.sheet a.close');
      const to = close === null ? null : close.getAttribute('href');
      if (to !== null) location.hash = to;
    }
  } catch {
    // a key never breaks the page
  }
}

/** How long one pulse is held, in seconds. */
export const PULSE_HOLD_S = 45;
/** The least wait after a pulse that failed or came back unchanged at once. */
export const PULSE_ERROR_FLOOR_MS = 10000;
/** Failed pulses in a row after which the loop stops until the page is next made visible. */
export const PULSE_ERRORS_STOP = 2;

/**
 * The page's pulse: while visible, hold a request for a change and call `refresh` when the answer has moved. It goes only
 * through `fetcher`. A failed or at-once unchanged answer waits the floor; two failures in a row, or any 401 or 403, stop
 * it until the page is next made visible. The first answer sets what "moved" is measured from and does not refresh.
 * @param {Fetcher} fetcher @param {() => unknown} refresh @param {() => number} now @param {(ms: number) => Promise<void>} sleep
 * @returns {{ restart: () => void, stop: () => void }}
 */
export function pulseLoop(fetcher, refresh, now, sleep) {
  const visible = () => typeof document !== 'undefined' && document.visibilityState === 'visible';
  /** @type {number | null} */
  let last = null;
  let running = false;
  let dead = false;
  const loop = async () => {
    if (running || dead) return;
    running = true;
    let errors = 0;
    try {
      while (!dead && visible()) {
        const began = now();
        let failed = false;
        try {
          const res = await fetcher(`/api/pulse?since=${last ?? 0}&hold=${PULSE_HOLD_S}`, { credentials: 'same-origin', redirect: 'manual' });
          if (endedSignIn(res)) return;
          if (!res.ok) throw new Error('status ' + res.status);
          const body = await res.json();
          if (!body || typeof body.seq !== 'number') throw new Error('no seq');
          errors = 0;
          const first = last === null;
          const moved = !first && body.seq !== last;
          last = body.seq;
          if (first) continue;
          if (moved) {
            try {
              await refresh();
            } catch {
              // a refresh that fails shows its own notice
            }
          } else if (now() - began < PULSE_ERROR_FLOOR_MS) {
            await sleep(PULSE_ERROR_FLOOR_MS);
          }
        } catch {
          failed = true;
        }
        if (failed) {
          errors += 1;
          if (errors >= PULSE_ERRORS_STOP) return;
          await sleep(PULSE_ERROR_FLOOR_MS);
        }
      }
    } finally {
      running = false;
    }
  };
  void loop();
  return {
    /** Starts the loop again if it has stopped and the page is visible. */
    restart: () => {
      if (visible()) void loop();
    },
    stop: () => {
      dead = true;
    },
  };
}

/**
 * `pulseLoop` with its own visibilitychange listener, for a caller with none of its own.
 * @param {Fetcher} fetcher @param {() => unknown} refresh @param {() => number} now @param {(ms: number) => Promise<void>} sleep
 * @returns {() => void} stops the loop for good
 */
export function startPulse(fetcher, refresh, now, sleep) {
  const loop = pulseLoop(fetcher, refresh, now, sleep);
  document.addEventListener('visibilitychange', loop.restart);
  return () => {
    loop.stop();
    document.removeEventListener('visibilitychange', loop.restart);
  };
}

/**
 * Fetch the state, draw it, record the visit, and keep it fresh.
 * The state's previousVisit is the reader's last recorded visit as of the first successful GET. It is kept
 * for the whole page load, so a refetch (after the visit is posted) does not move what counts as new.
 * @param {Fetcher} fetcher
 * @param {() => void} [reload]
 * @param {PageSlot[]} [slots] only tests pass this
 * @returns {Promise<{ refresh: () => Promise<void>, state: () => State | null }>}
 */
export async function load(fetcher, reload = () => location.reload(), slots = SLOTS) {
  const root = document.getElementById('app');
  /** @type {State | null} */
  let state = null;
  let visited = false;
  /** The last fetched state as text, so an unchanged refetch does not redraw. @type {string | null} */
  let lastText = null;
  /** The staleness line as last fetched, so it redraws when it starts or changes. @type {string | null} */
  let lastStale = null;
  /** The Mac line as last drawn, so it redraws when the clock alone moves it (a Mac that stopped). @type {string | null} */
  let lastMac = null;
  /** @type {string | null | undefined} */
  let pinnedVisit;
  /** True while the latest refresh failed and the last good state is still on screen. */
  let failed = false;
  /** True when the latest failed refresh found the sign-in ended (403, 401 or redirect). */
  let refusedRefresh = false;

  const act = makeActions(fetcher, () => refresh());
  heavyDeps.refresh = () => void refresh();
  heavyDeps.redraw = () => draw();

  /** The unreachable page draws no headers, so the switch's header is told there is no state: it forgets what it drew. Never throws. */
  const forgetSwitch = () => {
    try {
      slots[SLOT_NAMES.indexOf('switch')]?.header?.(/** @type {any} */ (null));
    } catch {
      // the result is not used
    }
  };

  /**
   * What the last draw put above the screen: nothing, the notice in its failed or refused form (with or without its
   * copy help), or the unreachable card in the screen's place. A draw that changes it moves the answer buttons, which
   * the view's own face does not see: the guard starts again (A118).
   */
  let above = 'none';
  /** @param {string} now */
  const drewAbove = (now) => {
    if (now === above) return;
    above = now;
    aboveMoved();
  };
  /**
   * The principal's Copy put its line or field under the notice: the guard starts again, and "above" is marked with a value no draw
   * gives, so the next draw, which builds the notice without them, starts it again once (A119).
   */
  const copyMoved = () => {
    above = 'copy help moved';
    aboveMoved();
  };

  const draw = () => {
    if (!root) return;
    for (const slot of slots) {
      try {
        slot.beforeDraw?.(state);
      } catch {
        // a slot that throws here does not stop the draw
      }
    }
    try {
      if (!state) {
        forgetSwitch();
        root.replaceChildren(unreachable(reload, slots));
        drewAbove('unreachable');
        return;
      }
      drawScreen(root);
      /** @type {HTMLElement | null} */
      const notice = failed ? refreshFailed(reload, () => void refresh(), refusedRefresh, copyMoved) : null;
      if (notice !== null) root.prepend(notice);
      drewAbove(notice === null ? 'none' : (refusedRefresh ? 'refused' : 'failed') + (notice.querySelector('.copy-help') !== null ? ' with help' : ''));
    } catch {
      forgetSwitch();
      root.replaceChildren(unreachable(reload, slots));
      drewAbove('unreachable');
    }
  };

  /** @param {HTMLElement} root */
  const drawScreen = (root) => {
    const r = route(location.hash);
    notePlace(location.hash, r.screen, slotRoute(location.hash) !== null);
    const mine = slotRoute(location.hash);
    /** The slots' Settings rows and Home entries, collected only for the screen that draws them. @type {Node[]} */
    const settingsRows = [];
    /** @type {Node[]} */
    const homeEntries = [];
    if (mine === null && (r.screen === 'settings' || r.screen === 'home')) {
      const part = r.screen === 'settings' ? 'settings' : 'homeEntry';
      const into = r.screen === 'settings' ? settingsRows : homeEntries;
      for (const slot of slots) {
        try {
          const node = slot[part]?.(/** @type {State} */ (state));
          if (node instanceof Node) into.push(node);
        } catch {
          // a part that throws is left out
        }
      }
    }
    /** @type {Record<string, () => Node>} */
    const screens = {
      home: () => renderHome(/** @type {State} */ (state), new Date(), homeEntries),
      settings: () => renderSettings(/** @type {State} */ (state), settingsRows, new Date()),
      item: () => renderItem(/** @type {State} */ (state), r.arg, new Date(), act),
      list: () => renderList(/** @type {State} */ (state)),
      group: () => renderGroup(/** @type {State} */ (state), r.arg),
      decided: () => renderDecided(/** @type {State} */ (state)),
      'decided-item': () => renderDecidedItem(/** @type {State} */ (state), r.arg),
      chat: () => renderChat(/** @type {State} */ (state), r.arg, new Date(), act),
      tokens: () => renderTokens(/** @type {State} */ (state)),
      plan: () => renderPlan(/** @type {State} */ (state)),
      heavy: () => renderHeavyCard(/** @type {State} */ (state), r.arg, new Date()),
      run: () => renderRun(/** @type {State} */ (state), r.arg, r.item ?? null, new Date(), act),
    };
    const make = screens[r.screen];
    // Keep a typed draft's focus and caret across the redraw.
    const active = document.activeElement;
    const draft = active instanceof HTMLTextAreaElement && active.dataset.draft !== undefined
      ? { key: active.dataset.draft, start: active.selectionStart, end: active.selectionEnd }
      : null;
    /** @type {Node} */
    let screen;
    if (mine) {
      const own = slots[SLOT_NAMES.indexOf(mine.slot)];
      const made = own?.screens?.[mine.screen];
      screen = typeof made === 'function'
        ? made(/** @type {State} */ (state), mine.arg, act)
        : nothingHere();
      if (!(screen instanceof Node)) throw new Error('a slot screen gave no node');
    } else {
      screen = make ? make() : placeholder(r.screen, r.arg);
    }
    /** @type {Node[]} */
    const headers = [];
    for (const slot of slots) {
      try {
        const head = slot.header?.(/** @type {State} */ (state));
        if (head instanceof Node) headers.push(head);
      } catch {
        // a header that throws is left out
      }
    }
    root.replaceChildren(...headers, screen);
    if (draft) {
      for (const el of root.querySelectorAll('textarea')) {
        if (el.dataset.draft === draft.key) {
          el.focus();
          el.setSelectionRange(draft.start, draft.end);
          break;
        }
      }
    }
  };

  /** Counts the refreshes started; only the latest one's outcome is applied, whichever answers first. */
  let latest = 0;

  // No pulse without a state: it starts on the first state read that succeeds, whenever that comes, and never from a
  // refused one (a refused sign-in has nothing to follow). Its first request waits one macrotask, so load's own requests
  // (the state, the visit mark) go out first.
  /** @type {{ restart: () => void, stop: () => void } | null} */
  let pulse = null;
  let pulseAsked = false;
  const pulseOnce = () => {
    if (pulseAsked || !root) return;
    pulseAsked = true;
    setTimeout(() => {
      pulse = pulseLoop(fetcher, refresh, () => Date.now(), (ms) => new Promise((r) => setTimeout(r, ms)));
    }, 0);
  };

  async function refresh() {
    const seq = ++latest;
    // When this fetch began: a state is marked with it, so a later verdict can tell a state fetched before it.
    const began = typeof performance !== 'undefined' ? performance.now() : Date.now();
    /** @type {boolean} */
    let refused = false;
    try {
      const res = await fetcher('/api/state', { credentials: 'same-origin', redirect: 'manual' });
      if (!res.ok) {
        refused = endedSignIn(res);
        throw new Error('status ' + res.status);
      }
      const fresh = await res.json();
      if (seq !== latest) return;
      if (pinnedVisit === undefined) pinnedVisit = fresh.previousVisit ?? null;
      const next = { ...fresh, previousVisit: pinnedVisit };
      markFetchedAt(next, began);
      const nextText = JSON.stringify(next);
      const stale = staleLine(next, new Date());
      const mac = JSON.stringify(macLine(next, new Date()));
      // The Mac line is drawn only on home, so only there does its change alone call for a redraw.
      const onHome = slotRoute(location.hash) === null && route(location.hash).screen === 'home';
      const same = state !== null && !failed && nextText === lastText && stale === lastStale && (!onHome || mac === lastMac);
      failed = false;
      refusedRefresh = false;
      state = next;
      lastText = nextText;
      lastStale = stale;
      lastMac = mac;
      // Every read that succeeded is told to the slots, whether or not it redraws.
      for (const slot of slots) {
        try {
          slot.stateRead?.(next, act);
        } catch {
          // a slot that throws here does not stop the read
        }
      }
      pulseOnce();
      if (same) return;
    } catch {
      if (seq !== latest) return;
      refusedRefresh = refused;
      // Keep drawing the last good state, with a line saying the refresh failed; the full card is for no state at all.
      failed = state !== null;
      if (state === null) {
        lastText = null;
        lastStale = null;
        lastMac = null;
      }
    }
    draw();
    if (state && !visited) {
      visited = true;
      try {
        await fetcher('/api/visit', {
          method: 'POST',
          credentials: 'same-origin',
          redirect: 'manual',
          referrerPolicy: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
      } catch {
        // the visit mark is best effort
      }
    }
  }

  await refresh();
  if (!root) return { refresh, state: () => state };
  window.addEventListener('hashchange', draw);
  document.addEventListener('keydown', (e) => keyDown(e, root));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void refresh();
      pulse?.restart();
    }
  });
  setInterval(() => {
    if (document.visibilityState === 'visible') void refresh();
  }, 60000);
  return { refresh, state: () => state };
}
