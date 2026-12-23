// @ts-check
// The base stylesheet of a look: its link in the start page, and whether it is there to be drawn with.

export const BASE_LINK = 'link[data-look="base"]';

/**
 * A sheet that failed may still have a `sheet`, an empty one, so it counts as loaded only with a rule in it.
 * Reading the rules of a sheet from elsewhere throws.
 * @returns {boolean}
 */
export function baseSheetLoaded() {
  try {
    const link = /** @type {HTMLLinkElement | null} */ (document.querySelector(BASE_LINK));
    return (link?.sheet?.cssRules.length ?? 0) > 0;
  } catch {
    return false;
  }
}
