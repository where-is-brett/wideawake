// @ts-check
// The switch page slot: #/switch, the switch's line on Home and the notices of an off window, and the beforeDraw that
// ends a device key and drops a session key the switch no longer fits. The one `plugSwitch` call below gives the screen
// the page's own calls; each is read when called, so a test's stand-in for `fetch` or `navigator.credentials` counts.
import { sendHeld } from '../answer.js';
import { deviceKeyDelete, deviceKeyGet, deviceKeyMake } from '../device-key.js';
import { answeringChanged, holdPrepared, takePrepared } from '../view-confirm.js';
import { VisitKey, makePost, pageSha256 } from '../visit-key.js';
import { pageFetch } from '../page-fetch.js';
import { plugSwitch, renderSwitch, switchBeforeDraw, switchHeader, switchSettingsRow } from '../view-switch.js';

plugSwitch({
  post: (path, body) => makePost(pageFetch)(path, body),
  sha256: pageSha256,
  credentials: { get: (options) => navigator.credentials.get(options) },
  visitKey: VisitKey,
  sendHeld: (reason) => sendHeld(/** @type {any} */ (reason)),
  answeringChanged,
  card: { take: takePrepared, hold: holdPrepared },
  deviceKeys: { make: deviceKeyMake, get: deviceKeyGet, remove: deviceKeyDelete },
});

/** @type {import('./types.js').PageSlot} */
export const slot = {
  screens: { switch: (state, _arg, actions) => renderSwitch(state, actions) },
  header: switchHeader,
  settings: switchSettingsRow,
  beforeDraw: switchBeforeDraw,
};
