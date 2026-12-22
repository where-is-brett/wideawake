// @vitest-environment happy-dom
// The Undo setting: the words he sees. The Off warning on Confirm and on the card, Confirm's captured wait
// handed to give, the Settings row, and the screen at #/undo with its pre-begun rows and its Face ID tap.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { challengeOfJson, waitJson } from '../../format/contract.js';
import { SLOTS, load } from '../public/app/router.js';
import { slot as holdSlot } from '../public/app/slots/hold.js';
import { slot as undoSlot } from '../public/app/slots/undo.js';
import { openView, renderConfirm, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { renderItem } from '../public/app/view-item.js';
import { plugUndo, renderUndo, resetUndoState } from '../public/app/view-undo.js';
import { ANSWERING_ON, answeringState, fakeDeps, setVisibility } from './fake-answering.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';

// A page that holds an answer of its own in its wait: the count the test sets, read by the screen.
const held = vi.hoisted(() => ({ count: 0 }));
vi.mock('../public/app/answer.js', async (importOriginal) => ({ ...(await importOriginal<object>()), heldInMinute: () => held.count }));


const T0 = new Date('2026-12-09T10:00:00Z');
const HOST = 'dash.example.test';
const BEGIN = '/api/answering/wait/begin';
const USE = '/api/answering/wait';
const PENDING_MS = 600_000;
const MARGIN_MS = 60_000;
const RENEW_MS = PENDING_MS - 2 * MARGIN_MS;

const OFF_WARNING = 'Undo is off: this answer is sent at once. Once sent, it cannot be undone.';
const BUSY = 'An answer is still in its Undo wait. Try again in a minute.';
const STALE = 'The setting changed elsewhere. Look again.';
const LABEL = { 0: 'Off', 10: '10 seconds', 30: '30 seconds', 60: '60 seconds' } as const;
type Wait = 0 | 10 | 30 | 60;
const WAITS: Wait[] = [0, 10, 30, 60];

const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const sleep = (ms: number) => new Promise<void>((resolve) => realSetTimeout(resolve, ms));
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
async function until(cond: () => boolean, what = ''): Promise<void> {
  for (let i = 0; i < 300; i++) {
    await flush();
    if (cond()) return;
    await sleep(1);
  }
  throw new Error('the condition never held: ' + (what || cond.toString()));
}
const app = () => document.getElementById('app')!;
const text = (n: Element | Node) => n.textContent ?? '';
const paragraphs = (n: Element) => [...n.querySelectorAll('p')].map(text);
const stateWith = (wait: Wait | undefined, over: Record<string, unknown> = {}) =>
  answeringState({ answering: wait === undefined || wait === 60 ? { ...ANSWERING_ON } : { ...ANSWERING_ON, undoWait: wait }, ...over });
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  held.count = 0;
  resetUndoState();
  resetCardState();
  document.body.replaceChildren(document.createElement('main'));
  document.body.firstElementChild!.id = 'app';
  location.hash = '#/';
  setVisibility('visible');
});
afterEach(() => {
  plugUndo(null);
  resetUndoState();
  resetCardState();
  setVisibility('visible');
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ---- the Off warning and the captured wait ----

const PAGES = { confirm: 'the Confirm screen', card: 'the tap card' } as const;

/** Draws the Confirm screen or the tap card for a state, with a fake that logs what `give` was handed. */
async function drawn(page: keyof typeof PAGES, state: any, gives: unknown[][] = []) {
  const f = await fakeDeps({ current: { session: 's-open', mode: 'on', until: '2026-12-10T00:00:00Z' } });
  const give = f.deps.give;
  f.deps.give = (...args: unknown[]) => {
    gives.push(args);
    return give(args[0]);
  };
  useAnswering(f.deps);
  let node: HTMLElement;
  if (page === 'confirm') {
    node = renderConfirm(state, 'v2-confirm', 'proposed', {}) as HTMLElement;
  } else {
    openView(state, 'v2-tap', { key: 'item', from: null });
    node = renderItem(state, 'v2-tap', T0) as HTMLElement;
  }
  app().replaceChildren(node);
  await flush();
  return { ...f, node };
}

describe('the Off warning', () => {
  for (const page of ['confirm', 'card'] as const) {
    for (const wait of [0, 10, 30, 60, undefined] as const) {
      it(`${PAGES[page]} with the state's wait ${wait}: the warning shows only for 0, with exactly the spec's words`, async () => {
        const s = await drawn(page, stateWith(wait));
        const found = [...s.node.querySelectorAll('*')].filter((e) => e.children.length === 0 && text(e) === OFF_WARNING);
        expect(found.length).toBe(wait === 0 ? 1 : 0);
        expect(text(s.node).includes('Once sent')).toBe(wait === 0);
        expect(text(s.node).includes('Undo is off')).toBe(wait === 0);
      });
    }
  }
});

describe('Confirm hands its captured wait to holdAnswer', () => {
  for (const [wait, ms] of [[0, 0], [10, 10_000], [30, 30_000]] as const) {
    it(`a drawn wait of ${wait} is given as ${ms} ms, even if the state changes before the tap`, async () => {
      const gives: unknown[][] = [];
      const state = stateWith(wait);
      const s = await drawn('confirm', state, gives);
      // The state is changed under the drawn screen: the screen keeps the value it was drawn with.
      state.answering.undoWait = wait === 0 ? 30 : 0;
      await advance(600);
      const confirm = [...s.node.querySelectorAll('button')].find((b) => b.classList.contains('confirm-this'))!;
      expect(confirm.hasAttribute('disabled')).toBe(false);
      click(confirm, () => {});
      await until(() => gives.length === 1);
      expect(gives[0]![1]).toBe(ms);
    });
  }
});

// ---- Settings ----

describe('Settings shows Undo send with the current value', () => {
  /** The real router, the real slots (the hold slot left out), at #/settings. */
  async function settings(state: any) {
    location.hash = '#/settings';
    const fetcher = async (url: string) => ok(url === '/api/state' ? state : {});
    await load(fetcher as any, undefined, SLOTS.map((s) => (s === holdSlot ? {} : s)));
    await flush();
    return app().querySelector('[data-setting="undo"]');
  }

  for (const wait of WAITS) {
    it(`a state whose wait is ${wait} shows the row with ${LABEL[wait]}, leading to #/undo`, async () => {
      const row = await settings(stateWith(wait));
      expect(row).not.toBeNull();
      expect(row!.querySelector('.row-label')!.textContent).toBe('Undo send');
      expect(row!.querySelector('.row-value')!.textContent).toBe(LABEL[wait]);
      expect(row!.getAttribute('href')).toBe('#/undo');
    });
  }

  it('a state with no answering shows no row', async () => {
    expect(await settings(stateWith(undefined, { answering: null }))).toBeNull();
  });

  it('the slot gives the row from its own settings part', () => {
    const node = undoSlot.settings!(stateWith(30)) as HTMLElement;
    expect(node.getAttribute('data-setting')).toBe('undo');
    expect(undoSlot.screens!.undo).toBeTypeOf('function');
    expect(undoSlot.settings!(stateWith(30, { answering: null }))).toBeNull();
  });
});

// ---- #/undo ----

type Reply = { status: number; body: unknown };
type Harness = Awaited<ReturnType<typeof opened>>;

/** The fake world of the screen: the calls, the credentials, and a site that holds the wait. */
async function undoWorld(o: { wait: Wait; begin?: (body: any) => Reply | undefined | Promise<Reply | undefined>; use?: Reply[]; cancelGet?: boolean }) {
  let site = o.wait;
  let n = 0;
  const posts: { path: string; body: any }[] = [];
  const ids: Partial<Record<Wait, string>> = {};
  const froms: Partial<Record<Wait, string>> = {};
  const use = [...(o.use ?? [])];
  const refreshes: string[] = [];
  const idOf = (k: number) => '0'.repeat(24) + '0' + '0123456789ABCDEFGHJKMNPQRSTVWXYZ'[k % 32];
  const post = async (path: string, body: any): Promise<Reply> => {
    posts.push({ path, body });
    if (path === BEGIN) {
      const over = await o.begin?.(body);
      if ((over as unknown) === 'reject') throw new Error('down');
      if (over !== undefined) return over;
      // The real site's rule: a begin carries the wait the page shows. A missing or odd one is a guard refusal; one that
      // is not the site's wait is stale, and writes nothing. Only a longer choice, with a matching `from`, writes.
      if (Object.keys(body).sort().join() !== 'from,seconds' || !WAITS.includes(body.from)) return { status: 422, body: { error: 'guard' } };
      if (body.from !== site) return { status: 409, body: { error: 'stale' } };
      if (body.seconds > body.from) {
        site = body.seconds;
        return { status: 204, body: null };
      }
      if (body.seconds === body.from) return { status: 204, body: null };
      n += 1;
      ids[body.seconds as Wait] = idOf(n);
      froms[body.seconds as Wait] = new Date(Date.now()).toISOString().replace(/\.\d{3}Z$/, 'Z');
      return { status: 200, body: { wait: idOf(n), from: froms[body.seconds as Wait], rpId: HOST } };
    }
    const reply = use.shift() ?? { status: 204, body: null };
    if (reply.status === 204) {
      const id = body.wait;
      const found = (Object.keys(ids) as unknown as string[]).map(Number).find((s) => ids[s as Wait] === id);
      if (found !== undefined) site = found as Wait;
    }
    return reply;
  };
  const key = await madeUpKey();
  const base = fakeCredentials({ hostname: HOST, origin: 'https://' + HOST, key });
  const gets: any[] = [];
  let cancelNext = o.cancelGet === true;
  const credentials = {
    gets,
    calls: base.calls,
    get(opts: any) {
      gets.push(opts);
      const made = base.get(opts);
      if (cancelNext) {
        cancelNext = false;
        void made.catch(() => {});
        return Promise.reject(new DOMException('The operation was cancelled', 'NotAllowedError'));
      }
      return made;
    },
  };
  const sha256 = async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  return {
    posts, ids, froms, credentials, refreshes, sha256, post,
    site: () => site,
    setSite: (s: Wait) => {
      site = s;
    },
    begins: () => posts.filter((p) => p.path === BEGIN),
    uses: () => posts.filter((p) => p.path === USE),
  };
}

/** Plugs the world, draws the screen for the wait, lets the pre-begun rows arrive and passes the guard. */
async function opened(wait: Wait, o: { begin?: (body: any) => Reply | undefined | Promise<Reply | undefined>; use?: Reply[]; cancelGet?: boolean; site?: Wait; refreshFails?: boolean; slowRefresh?: boolean } = {}, rows = WAITS.filter((w) => w < wait).length) {
  // `site` is the wait the fake site holds when it differs from the one the page shows.
  const w = await undoWorld({ ...o, wait: o.site ?? wait });
  plugUndo({ post: w.post, sha256: w.sha256, credentials: { get: (x: object) => w.credentials.get(x) } } as any);
  let state = stateWith(wait);
  const holder: { node: HTMLElement } = { node: document.createElement('div') };
  const actions: any = {
    refresh: async () => {
      w.refreshes.push('refresh');
      // The state read takes a moment, as a fetch does: answers already on their way arrive before the redraw.
      if (o.slowRefresh === true) await sleep(30);
      // A state read that fails: the router still draws, with the state it already had.
      if (o.refreshFails === true) {
        holder.node = renderUndo(state, actions) as HTMLElement;
        app().replaceChildren(holder.node);
        return;
      }
      state = stateWith(w.site());
      holder.node = renderUndo(state, actions) as HTMLElement;
      app().replaceChildren(holder.node);
    },
  };
  holder.node = renderUndo(state, actions) as HTMLElement;
  app().replaceChildren(holder.node);
  await until(() => w.begins().length >= rows);
  // The challenges are made by WebCrypto, which finishes in real time.
  await sleep(50);
  await flush();
  await advance(600);
  const choice = (s: Wait) => holder.node.querySelector(`[data-wait="${s}"]`) as HTMLElement;
  const ticked = () => WAITS.filter((s) => choice(s)?.getAttribute('aria-pressed') === 'true');
  const lines = () => [...holder.node.querySelectorAll('.screen-line')].map(text);
  return { ...w, holder, choice, ticked, lines, state: () => state };
}

/** A tap as a click on the choice itself, so calls made before the click returns are the tap's own. */
const tapOn = (h: Harness, s: Wait) => click(h.choice(s), () => {});

describe('#/undo: the screen', () => {
  it('lists the four choices in order, Off first, with the current one ticked', async () => {
    for (const wait of WAITS) {
      const h = await opened(wait);
      expect([...h.holder.node.querySelectorAll('[data-wait]')].map((e) => e.getAttribute('data-wait'))).toEqual(['0', '10', '30', '60']);
      expect([...h.holder.node.querySelectorAll('[data-wait]')].map((e) => text(e).replace('✓', '').trim())).toEqual(['Off', '10 seconds', '30 seconds', '60 seconds']);
      expect(h.ticked()).toEqual([wait]);
      plugUndo(null);
      resetUndoState();
    }
  });

  it('draws nothing without answering in the state, and nothing when no plug is set', async () => {
    plugUndo(null);
    expect(renderUndo(stateWith(60), {} as any).textContent).not.toContain('seconds');
    const w = await undoWorld({ wait: 60 });
    plugUndo({ post: w.post, sha256: w.sha256, credentials: { get: (x: object) => w.credentials.get(x) } } as any);
    expect(renderUndo(stateWith(60, { answering: null }), {} as any).textContent).not.toContain('seconds');
  });
});

describe('#/undo: the pre-begun rows', () => {
  it('opening it begins one row per shorter choice, and none for a longer one', async () => {
    const h = await opened(60);
    expect(h.begins().map((p) => p.body).sort((a, b) => a.seconds - b.seconds)).toEqual([{ seconds: 0, from: 60 }, { seconds: 10, from: 60 }, { seconds: 30, from: 60 }]);
    const g = await opened(10);
    expect(g.begins().map((p) => p.body)).toEqual([{ seconds: 0, from: 10 }]);
    const f = await opened(0);
    expect(f.begins()).toEqual([]);
  });

  it('a hidden page begins none, and the screen begins them when the page shows', async () => {
    setVisibility('hidden');
    const w = await undoWorld({ wait: 60 });
    plugUndo({ post: w.post, sha256: w.sha256, credentials: { get: (x: object) => w.credentials.get(x) } } as any);
    const node = renderUndo(stateWith(60), { refresh: async () => {} } as any) as HTMLElement;
    app().replaceChildren(node);
    await advance(1000);
    // The screen is drawn while the page is hidden: only the asking waits.
    expect([...node.querySelectorAll('[data-wait]')].map((e) => e.getAttribute('data-wait'))).toEqual(['0', '10', '30', '60']);
    expect(w.begins()).toEqual([]);
    setVisibility('visible');
    await until(() => w.begins().length === 3);
    expect(w.begins().length).toBe(3);
  });

  it('the rows are renewed on the switch\'s cadence, and not before', async () => {
    const h = await opened(60);
    expect(h.begins().length).toBe(3);
    await advance(RENEW_MS - 5000);
    expect(h.begins().length).toBe(3);
    await advance(10_000);
    await until(() => h.begins().length === 6);
    expect(h.begins().length).toBe(6);
  });
});

describe('#/undo: tapping a choice', () => {
  for (const to of [10, 0] as const) {
    it(`a shorter choice (${LABEL[to]}) calls credentials.get in the same task as the tap, over the begun row, and then sends the use`, async () => {
      const h = await opened(60);
      const id = h.ids[to]!;
      const from = h.froms[to]!;
      tapOn(h, to);
      // Called before the click returned: nothing was awaited first.
      expect(h.credentials.gets.length).toBe(1);
      expect(h.credentials.calls.at(-1)).toEqual({ method: 'get', sync: true });
      const opts = h.credentials.gets[0].publicKey;
      expect(opts.userVerification).toBe('required');
      expect(opts.rpId).toBe(HOST);
      expect(opts.timeout).toBe(60_000);
      const text = waitJson({ wait: id, project: exampleDisplayV2.project.id, seconds: to, from });
      expect(Array.from(new Uint8Array(opts.challenge))).toEqual(Array.from(await challengeOfJson(text, h.sha256)));
      await until(() => h.uses().length === 1);
      const body = h.uses()[0]!.body;
      expect(Object.keys(body).sort()).toEqual(['authenticatorData', 'clientDataJSON', 'signature', 'wait']);
      expect(body.wait).toBe(id);
      await until(() => h.refreshes.length === 1);
      expect(h.ticked()).toEqual([to]);
    });
  }

  it('a longer choice is one begin call, with no prompt and no use', async () => {
    const h = await opened(10);
    tapOn(h, 30);
    await until(() => h.refreshes.length === 1);
    // Exactly one begin for 30 (the change itself); the redraw may begin rows for the new, shorter choices.
    expect(h.begins().filter((p) => p.body.seconds === 30).length).toBe(1);
    expect(h.credentials.gets.length).toBe(0);
    expect(h.uses()).toEqual([]);
    expect(h.ticked()).toEqual([30]);
  });

  it('tapping the choice already ticked does nothing', async () => {
    const h = await opened(30);
    const before = h.posts.length;
    tapOn(h, 30);
    await advance(10);
    expect(h.posts.length).toBe(before);
    expect(h.credentials.gets.length).toBe(0);
  });
});

describe('#/undo: refusals leave the value and show their line', () => {
  it('a longer choice refused busy shows the busy line', async () => {
    const h = await opened(10, { begin: (b) => (b.seconds === 30 ? { status: 409, body: { error: 'busy' } } : undefined) });
    tapOn(h, 30);
    await until(() => h.lines().includes(BUSY));
    expect(h.lines()).toContain(BUSY);
    expect(h.ticked()).toEqual([10]);
    expect(h.refreshes).toEqual([]);
  });

  it('a longer choice refused stale shows the stale line and redraws', async () => {
    const h = await opened(10, { begin: (b) => (b.seconds === 30 ? { status: 409, body: { error: 'stale' } } : undefined) });
    tapOn(h, 30);
    await until(() => h.refreshes.length === 1);
    expect(h.holder.node.textContent).toContain(STALE);
    expect(h.ticked()).toEqual([10]);
  });

  it('a use refused busy shows the busy line and keeps the value', async () => {
    const h = await opened(60, { use: [{ status: 409, body: { error: 'busy' } }] });
    tapOn(h, 10);
    await until(() => h.lines().includes(BUSY));
    expect(h.ticked()).toEqual([60]);
    expect(h.refreshes).toEqual([]);
  });

  it('a use refused stale shows the stale line and redraws', async () => {
    const h = await opened(60, { use: [{ status: 409, body: { error: 'stale' } }] });
    tapOn(h, 10);
    await until(() => h.refreshes.length === 1);
    expect(h.holder.node.textContent).toContain(STALE);
    expect(h.ticked()).toEqual([60]);
  });

  it('a cancelled prompt sends no use, keeps the value and shows the words for a check that did not pass', async () => {
    const h = await opened(60, { cancelGet: true });
    tapOn(h, 10);
    // The form of w24 in view-switch.js: `The Face ID check is still ${mode}. ${WHY[why]}`.
    await until(() => h.lines().includes('Undo send is still 60 seconds. the Face ID check did not pass'));
    expect(h.uses()).toEqual([]);
    expect(h.ticked()).toEqual([60]);
  });

  it('a use refused with a failed check shows the same words and keeps the value', async () => {
    const h = await opened(60, { use: [{ status: 422, body: { error: 'unlock-check' } }] });
    tapOn(h, 30);
    await until(() => h.lines().includes('Undo send is still 60 seconds. the Face ID check did not pass'));
    expect(h.ticked()).toEqual([60]);
  });

  it('a begin that answers not available shows the "not available yet" words', async () => {
    const w = await undoWorld({ wait: 10, begin: () => ({ status: 404, body: null }) });
    plugUndo({ post: w.post, sha256: w.sha256, credentials: { get: (x: object) => w.credentials.get(x) } } as any);
    const state = stateWith(10);
    const node = renderUndo(state, { refresh: async () => {} } as any) as HTMLElement;
    app().replaceChildren(node);
    await advance(600);
    const choice = node.querySelector('[data-wait="30"]') as HTMLElement;
    click(choice, () => {});
    await until(() => text(node).includes('answering is not available on the dashboard yet'));
    expect(text(node)).toContain('answering is not available on the dashboard yet');
  });
});

describe('#/undo: an answer of this page in its wait', () => {
  it('blocks a change with the busy line: no prompt, no begin for the tap, no use', async () => {
    const h = await opened(60);
    held.count = 1;
    const before = h.begins().length;
    tapOn(h, 10);
    await advance(10);
    expect(h.lines()).toContain(BUSY);
    expect(h.credentials.gets.length).toBe(0);
    expect(h.uses()).toEqual([]);
    tapOn(h, 0);
    await advance(10);
    expect(h.credentials.gets.length).toBe(0);
    expect(h.begins().length).toBe(before);
    expect(h.ticked()).toEqual([60]);
  });

  it('blocks a longer choice too', async () => {
    const h = await opened(10);
    held.count = 2;
    const before = h.posts.length;
    tapOn(h, 60);
    await advance(10);
    expect(h.lines()).toContain(BUSY);
    expect(h.posts.length).toBe(before);
  });
});

// ---- later cases 1 ----

describe('round 1, I-2: a shorter tap with no usable row says why', () => {
  it('after a 404 on the begins, it reads the "not available yet" line built as w24 is', async () => {
    const h = await opened(60, { begin: () => ({ status: 404, body: null }) });
    tapOn(h, 10);
    await until(() => h.lines().includes('Undo send is still 60 seconds. answering is not available on the dashboard yet'));
    expect(h.credentials.gets.length).toBe(0);
    expect(h.ticked()).toEqual([60]);
  });

  it('after a 422 guard on the begins, it reads the refused form', async () => {
    const h = await opened(60, { begin: () => ({ status: 422, body: { error: 'guard' } }) });
    tapOn(h, 0);
    await until(() => h.lines().includes('Undo send is still 60 seconds. the site refused it: try again later'));
    expect(h.credentials.gets.length).toBe(0);
  });

  it('after a begin that rejects, it reads the refused form', async () => {
    const h = await opened(60, { begin: () => 'reject' as any });
    tapOn(h, 30);
    await until(() => h.lines().includes('Undo send is still 60 seconds. the site refused it: try again later'));
  });
});

describe('round 2: a failed renewal drops its aged row and is asked again on the cadence', () => {
  for (const [name, reply, line] of [
    ['404', { status: 404, body: null }, 'Undo send is still 60 seconds. answering is not available on the dashboard yet'],
    ['422', { status: 422, body: { error: 'guard' } }, 'Undo send is still 60 seconds. the site refused it: try again later'],
  ] as const) {
    it(`every renewal answering ${name}: the begins stay on the cadence, and a tap draws the line`, async () => {
      let failing = false;
      const h = await opened(60, { begin: () => (failing ? reply : undefined) });
      expect(h.begins().length).toBe(3);
      failing = true;
      await advance(RENEW_MS + 1000);
      await advance(30_000);
      // One more begin for each choice at the renewal, and no more while the failures last.
      expect(h.begins().length).toBeLessThanOrEqual(6);
      tapOn(h, 10);
      await until(() => h.lines().includes(line));
      expect(h.credentials.gets.length).toBe(0);
      expect(h.ticked()).toEqual([60]);
    });
  }
});

describe('I-1, page side: opening the screen never changes the wait', () => {
  for (const shown of WAITS) {
    for (const site of WAITS) {
      it(`the page shows ${LABEL[shown]}, the site holds ${LABEL[site]}: opening, showing again and renewing leave the site's wait alone`, async () => {
        const h = await opened(shown, { site });
        // The page becomes hidden and visible again, then the renewal comes.
        setVisibility('hidden');
        setVisibility('visible');
        await advance(RENEW_MS + 1000);
        await sleep(50);
        await advance(1000);
        expect(h.site()).toBe(site);
        for (const p of h.begins()) {
          expect(Object.keys(p.body).sort(), JSON.stringify(p.body)).toEqual(['from', 'seconds']);
          expect(p.body.seconds, JSON.stringify(p.body)).toBeLessThan(p.body.from);
        }
        // A pre-begin is only asked when a shorter choice exists, so Off shown asks nothing and cannot be found stale.
        const found = shown !== site && shown > 0;
        expect(h.refreshes.length, 'refreshes').toBe(found ? 1 : 0);
        expect(h.holder.node.textContent?.includes(STALE), 'the stale line').toBe(found);
      });
    }
  }

  it('every begin carries the wait the screen was drawn with', async () => {
    const h = await opened(60);
    expect(h.begins().map((p) => p.body.from)).toEqual([60, 60, 60]);
    const g = await opened(10);
    tapOn(g, 30);
    await until(() => g.refreshes.length === 1);
    const longer = g.begins().find((p) => p.body.seconds === 30)!;
    expect(longer.body).toEqual({ seconds: 30, from: 10 });
  });

  it('a longer tap on a stale page shows the stale line, leaves the site where it is and refreshes', async () => {
    // The page shows 10 and the wait was lengthened elsewhere to 60 after it drew: 30 is longer for this page.
    const h = await opened(10);
    h.setSite(60);
    tapOn(h, 30);
    await until(() => h.refreshes.length === 1);
    expect(h.site()).toBe(60);
    expect(h.holder.node.textContent).toContain(STALE);
    // The one begin for 30 on the old wait is the tap's; the redraw's own begins carry the new wait.
    expect(h.begins().filter((p) => p.body.seconds === 30 && p.body.from === 10).length).toBe(1);
    expect(h.begins().every((p) => p.body.seconds < p.body.from || p.body.from === 10)).toBe(true);
    expect(h.credentials.gets.length).toBe(0);
  });

  it('after a stale begin the old page asks nothing more on its old wait', async () => {
    const h = await opened(60, { site: 30 });
    await until(() => h.refreshes.length === 1);
    // The refresh brought the new wait: its pre-begins go out at once, for the choices under 30, carrying 30.
    await until(() => h.begins().some((p) => p.body.from === 30));
    await sleep(50);
    const after = h.begins().filter((p) => p.body.from === 30);
    expect(after.map((p) => p.body.seconds).sort((a, b) => a - b)).toEqual([0, 10]);
    const before = h.begins().length;
    setVisibility('hidden');
    setVisibility('visible');
    await advance(RENEW_MS + 1000);
    await sleep(50);
    // Whatever is asked later carries the new, shown wait; nothing goes out on 60 again.
    expect(h.begins().length).toBeGreaterThan(before);
    for (const p of h.begins().slice(before)) expect(p.body.from).toBe(30);
    expect(h.begins().filter((p) => p.body.from === 60).length).toBe(3);
  });

  it('a stale answer then a state read that fails again and again: one begin per choice, one refresh', async () => {
    const h = await opened(60, { site: 30, refreshFails: true });
    await until(() => h.refreshes.length >= 1);
    // Redraws with the old state, the page showing again, and the renewal all pass.
    for (let i = 0; i < 3; i++) {
      setVisibility('hidden');
      setVisibility('visible');
      await advance(RENEW_MS + 1000);
      await sleep(30);
    }
    expect(h.begins().length).toBeLessThanOrEqual(3);
    expect(h.refreshes.length).toBe(1);
    expect(h.site()).toBe(30);
  });

  it('a halted screen: a shorter tap says stale and asks one refresh, never the refused line', async () => {
    const h = await opened(60, { site: 30, refreshFails: true });
    await until(() => h.refreshes.length >= 1);
    await sleep(50);
    await advance(700);
    const before = h.refreshes.length;
    tapOn(h, 10);
    await sleep(50);
    expect(h.holder.node.textContent).toContain(STALE);
    expect(h.holder.node.textContent).not.toContain('Undo send is still');
    expect(h.refreshes.length).toBe(before + 1);
    expect(h.credentials.gets.length).toBe(0);
  });

  it('a begin for an old wait that answers after the screen is drawn at another is not kept', async () => {
    let release: (r: any) => void = () => {};
    const held = new Promise<any>((r) => (release = r));
    const h = await opened(60, {
      begin: (b) => {
        if (b.from === 60 && b.seconds === 10) return held;
        if (b.from === 30) return { status: 422, body: { error: 'guard' } };
        return undefined;
      },
    });
    h.setSite(30);
    const actions: any = { refresh: async () => {} };
    // Drawn while the first page is still in the document, as the router does.
    const next = renderUndo(stateWith(30), actions) as HTMLElement;
    app().replaceChildren(next);
    await sleep(50);
    release({ status: 200, body: { wait: '0'.repeat(24) + '01', from: new Date(Date.now()).toISOString().replace(/\.\d{3}Z$/, 'Z'), rpId: HOST } });
    await sleep(100);
    await advance(700);
    click(next.querySelector('[data-wait="10"]') as HTMLElement, () => {});
    await sleep(50);
    expect(h.credentials.gets.length).toBe(0);
    expect(h.uses().length).toBe(0);
  });

  it('a stale longer tap refreshes once, even with a row due to be asked again', async () => {
    let rowFails = true;
    const h = await opened(10, { slowRefresh: true, begin: (b) => (b.seconds === 0 && rowFails ? { status: 404, body: null } : undefined) });
    rowFails = false;
    h.setSite(60);
    tapOn(h, 30);
    await until(() => h.refreshes.length >= 1);
    await sleep(100);
    await advance(10);
    expect(h.refreshes.length).toBe(1);
    expect(h.site()).toBe(60);
  });
});

describe('round 3: after a failed wait read, nothing is begun until the wait is read again', () => {
  it('every begin answering 422 guard: one begin per choice through a hide and show, the renewal and taps; a new state read begins again', async () => {
    const REFUSED = 'Undo send is still 30 seconds. the site refused it: try again later';
    const h = await opened(30, { begin: () => ({ status: 422, body: { error: 'guard' } }), refreshFails: true });
    setVisibility('hidden');
    setVisibility('visible');
    await advance(RENEW_MS + 1000);
    await sleep(50);
    await advance(1000);
    // A shorter tap draws the refused line; a longer one sends nothing and draws the same line.
    tapOn(h, 10);
    await sleep(30);
    expect(h.lines()).toEqual([REFUSED]);
    await advance(700);
    tapOn(h, 60);
    await sleep(30);
    expect(h.lines()).toEqual([REFUSED]);
    // The same state drawn again, as a failed read draws it, is no new read.
    const actions: any = { refresh: async () => {} };
    const again = renderUndo(h.state(), actions) as HTMLElement;
    app().replaceChildren(again);
    await sleep(50);
    await advance(RENEW_MS + 1000);
    await sleep(50);
    const per = (s: Wait) => h.begins().filter((p) => p.body.seconds === s).length;
    expect([per(0), per(10), per(30), per(60)]).toEqual([1, 1, 0, 0]);
    expect(h.refreshes.length).toBe(1);
    expect(h.credentials.gets.length).toBe(0);
    // A new state read, drawn: the begins go out again.
    const fresh = renderUndo(stateWith(30), actions) as HTMLElement;
    app().replaceChildren(fresh);
    await until(() => h.begins().length >= 4);
    expect(h.begins().slice(2).map((p) => p.body).sort((a, b) => a.seconds - b.seconds)).toEqual([{ seconds: 0, from: 30 }, { seconds: 10, from: 30 }]);
  });
});

describe('round 4: a guard asks one refresh, any good read lifts it, and a late guard halts only its own state', () => {
  it('after the begins answer 422 guard, one state refresh is asked', async () => {
    const h = await opened(60, { begin: () => ({ status: 422, body: { error: 'guard' } }), refreshFails: true });
    await sleep(50);
    await advance(700);
    expect(h.begins().length).toBe(3);
    expect(h.refreshes.length).toBe(1);
  });

  it('a good state read whose text is unchanged lifts the halt: the next look begins again', async () => {
    // The routers of earlier tests still answer a hash change: they draw while nothing is plugged, before this one starts.
    location.hash = '#/undo';
    await sleep(20);
    await flush();
    const w = await undoWorld({ wait: 60, begin: () => ({ status: 422, body: { error: 'guard' } }) });
    plugUndo({ post: w.post, sha256: w.sha256, credentials: { get: (x: object) => w.credentials.get(x) } } as any);
    const state = stateWith(60);
    // Every state read succeeds with the same text: the router redraws nothing after the first.
    const fetcher = async (url: string) => ok(url === '/api/state' ? state : {});
    const page = await load(fetcher as any, undefined, SLOTS.map((s) => (s === holdSlot ? {} : s)));
    await until(() => w.begins().length === 3);
    await sleep(50);
    await advance(700);
    // The guards begin nothing more by themselves.
    expect(w.begins().length).toBe(3);
    // A good read with the same state text: nothing is redrawn, and the halt lifts.
    await page.refresh();
    await flush();
    expect(w.begins().length).toBe(3);
    setVisibility('hidden');
    setVisibility('visible');
    await until(() => w.begins().length > 3, 'a begin after the good read');
    expect(w.begins().slice(3).every((p) => p.body.from === 60 && p.body.seconds < 60)).toBe(true);
  });

  it('a guard that answers late, for a begin made under an older state, does not halt the state drawn now', async () => {
    let release: (r: any) => void = () => {};
    const late = new Promise<any>((r) => (release = r));
    let first = true;
    const h = await opened(60, {
      begin: (b) => {
        if (b.seconds === 10 && first) {
          first = false;
          return late;
        }
        return undefined;
      },
    });
    // A newer state, the same wait, drawn while the begin made under the older one is still out.
    const actions: any = { refresh: async () => {} };
    const next = renderUndo(stateWith(60), actions) as HTMLElement;
    app().replaceChildren(next);
    await sleep(50);
    await flush();
    const before = h.begins().length;
    release({ status: 422, body: { error: 'guard' } });
    await sleep(50);
    await flush();
    setVisibility('hidden');
    setVisibility('visible');
    await until(() => h.begins().length > before, 'a begin on the newer state');
    expect(h.begins().slice(before).map((p) => p.body)).toContainEqual({ seconds: 10, from: 60 });
  });
});

describe('round 1, M-1: the tap keeps the wait it started with', () => {
  it('a redraw with a newer state while the tap is in flight does not change what give gets', async () => {
    const gives: unknown[][] = [];
    const s = await drawn('confirm', stateWith(0), gives);
    let release: () => void = () => {};
    s.deps.visitKey.sign = (hash: string) => new Promise<string>((resolve) => (release = () => resolve('sig-' + hash)));
    await advance(600);
    const confirm = [...s.node.querySelectorAll('button')].find((b) => b.classList.contains('confirm-this'))!;
    click(confirm, () => {});
    await flush();
    // The router draws the screen again with a newer state, while the tap waits for its signature.
    renderConfirm(stateWith(30), 'v2-confirm', 'proposed', {});
    release();
    await until(() => gives.length === 1);
    expect(gives[0]![1]).toBe(0);
  });
});

describe('round 1, M-2: a longer tap the site treats as shorter', () => {
  it('a 200 shows the stale line, not a false "still" line, and refreshes', async () => {
    const h = await opened(10, { begin: (b) => (b.seconds === 30 ? { status: 200, body: { wait: '0'.repeat(26), from: '2026-12-09T10:00:00Z', rpId: HOST } } : undefined) });
    tapOn(h, 30);
    await until(() => h.refreshes.length === 1);
    expect(h.holder.node.textContent).toContain(STALE);
    expect(h.holder.node.textContent).not.toContain('is still');
    expect(h.ticked()).toEqual([10]);
  });
});

describe('round 1, M-3: Space activates a choice as Enter does', () => {
  it('a Space keydown on a longer choice begins it, and is default-prevented', async () => {
    const h = await opened(10);
    const e = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    h.choice(30).dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    await until(() => h.begins().some((p) => p.body.seconds === 30));
    await until(() => h.refreshes.length === 1);
  });

  it('a Space keydown on a shorter choice asks for the prompt in the same task', async () => {
    const h = await opened(60);
    const e = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    h.choice(10).dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(h.credentials.gets.length).toBe(1);
  });

  it('other keys are left alone', async () => {
    const h = await opened(10);
    const e = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    h.choice(30).dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
    await advance(10);
    expect(h.begins().some((p) => p.body.seconds === 30)).toBe(false);
  });
});

describe('slots/undo.js', () => {
  it('the screen\'s calls go through pageFetch, as slots/switch.js\'s do', () => {
    const src = readFileSync(resolve('site/public/app/slots/undo.js'), 'utf8');
    expect(src).toMatch(/^import \{ pageFetch \} from '\.\.\/page-fetch\.js';$/m);
    expect(src).toContain('post: (path, body) => makePost(pageFetch)(path, body),');
    expect(src).not.toMatch(/makePost\(fetch\)/);
  });
});
