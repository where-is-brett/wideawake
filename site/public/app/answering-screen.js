// @ts-check
// Whether the page is on a screen where the principal answers: a run card, an item sheet or the confirmation screen. Imports nothing.

/** The token a run's hash holds past the last card. */
const END_TOKEN = '#end';

/**
 * True at `#/run/…` with a card (not the end), `#/item/…` and `#/confirm/…`. A pure read of the hash; never throws.
 * @returns {boolean}
 */
export function onAnsweringScreen() {
  try {
    const parts = String(location.hash || '').replace(/^#\/?/, '').split('/').filter((p) => p !== '');
    const first = parts[0];
    if (first === 'item' || first === 'confirm') return parts.length >= 2;
    if (first === 'run') {
      // A bare `#/run` draws the card the principal has open, or the first.
      if (parts.length < 2) return true;
      let last;
      try {
        last = decodeURIComponent(/** @type {string} */ (parts[parts.length - 1]));
      } catch {
        return false;
      }
      return last !== END_TOKEN;
    }
    return false;
  } catch {
    return false;
  }
}
