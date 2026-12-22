// @ts-check
/** @typedef {import('../model.js').State} State */
/** @typedef {ReturnType<typeof import('../write.js').makeActions>} Actions */
/**
 * What a page slot may register. Every part is optional; an empty slot draws nothing.
 * @typedef {{
 *   screens?: Record<string, (state: State, arg: string[], actions: Actions) => Node>,
 *   header?: (state: State) => Node | null,
 *   beforeDraw?: (state: State | null) => void,
 *   stateRead?: (state: State, actions: Actions) => void,
 *   errorLine?: () => Node | null,
 *   settings?: (state: State) => Node | null,
 *   homeEntry?: (state: State) => Node | null,
 * }} PageSlot
 */
export {};
