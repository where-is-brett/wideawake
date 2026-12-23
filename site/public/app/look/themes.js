// @ts-check
// The frozen list of themes; none ships yet. Data and `themeOf` only.

/** @typedef {{ id: string, name: string, bar: { light: string, dark: string } }} Theme */

/** The choice that keeps today's look. */
export const TODAY = 'today';
export const DEFAULT_THEME = 'harbour';

/** @type {readonly Theme[]} */
export const THEMES = Object.freeze([]);

/** Every word the phone may remember. @type {readonly string[]} */
export const CHOICES = Object.freeze([...THEMES.map((t) => t.id), TODAY]);

/**
 * The theme with that id, else the default one, else null.
 * @param {string | null} id @param {readonly Theme[]} [themes]
 * @returns {Theme | null}
 */
export function themeOf(id, themes = THEMES) {
  return themes.find((t) => t.id === id) ?? themes.find((t) => t.id === DEFAULT_THEME) ?? null;
}
