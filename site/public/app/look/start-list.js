// @ts-check
// The start of a look's list page: dress, then today's list, which draws itself.
import { dress } from './dress.js';

/** A throw or a rejection in dressing does not leave the list empty. */
async function dressed() {
  try {
    await dress().ready;
  } catch {
    // the list is drawn either way
  }
}

void dressed().then(() => import('../list.js'));
