// @ts-check
// The Undo send page slot: the Settings row and the screen at #/undo. The one `plugUndo` call gives the screen the
// page's own calls; each is read when called, so a test's stand-in for `fetch` or `navigator.credentials` counts.
import { makePost, pageSha256 } from '../visit-key.js';
import { pageFetch } from '../page-fetch.js';
import { plugUndo, renderUndo, undoSettingsRow, undoStateRead } from '../view-undo.js';

plugUndo({
  post: (path, body) => makePost(pageFetch)(path, body),
  sha256: pageSha256,
  credentials: { get: (options) => navigator.credentials.get(options) },
});

/** @type {import('./types.js').PageSlot} */
export const slot = {
  screens: { undo: (state, _arg, actions) => renderUndo(state, actions) },
  settings: undoSettingsRow,
  stateRead: (_state, actions) => undoStateRead(actions),
};
