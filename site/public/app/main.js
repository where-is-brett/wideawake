// @ts-check
import { load } from './router.js';
import { pageFetch } from './page-fetch.js';
import { openLock } from './lock.js';

document.addEventListener('touchstart', () => {}, { passive: true });
// The lock first: nothing locked is called until it opens.
void openLock().then(() => load((url, init) => pageFetch(url, init)));
