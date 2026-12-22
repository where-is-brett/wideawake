// @vitest-environment happy-dom
// A held ask the Worker answers 503 busy (its budget cut the ask) says nothing about any answer: no W31, no Not delivered, no error.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answeringState } from './fake-answering.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey } from './fake-hold.ts';
import { heldList, heldPut, useIdbFactory } from '../public/app/device-key.js';
import { HELD_ASK_MAX, checkHeld, lineFor, resetHoldState, setCoordinatorForTests, useHold } from '../public/app/answer.js';
import { deps, openYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { h } from '../public/app/h.js';
import { w31 } from '../public/app/view-held.js';

const T0 = new Date('2026-12-02T22:00:00Z');
const MIN = 60_000;
const ASKED = '/api/answers/held';
const BUSY = { status: 503, body: { error: 'busy' } };
const COUNT = 20;

const item = (n: number): string => `item-${n}`;

describe('the card: a held ask answered 503 busy', () => {
  let idb: ReturnType<typeof fakeIdb>;
  let net: ReturnType<typeof fakeFetch>;
  let changed: ReturnType<typeof vi.fn>;

  /** One page load: the module state is fresh, the stored records (idb) are not. */
  function load() {
    net = fakeFetch();
    changed = vi.fn();
    resetHoldState();
    useIdbFactory(idb.factory);
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(MODES[0]!), answeringChanged: changed });
    setCoordinatorForTests('the coordinator');
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(T0);
    idb = fakeIdb();
    load();
    // Twenty old-shape records, each three minutes or more old, each for an item of its own.
    for (let n = 1; n <= COUNT; n++) {
      await heldPut({ id: ID(n), item: item(n), choice: 'proposed', text: `answer ${n}`, at: T0.getTime() - (4 + n) * MIN, state: 'sending' });
    }
  });
  afterEach(() => {
    resetHoldState();
    useHold(null);
    useIdbFactory(null);
    vi.useRealTimers();
  });

  it('on first load: no item gets W31, nothing is changed on the page, no record is deleted', async () => {
    net.held[0] = BUSY;
    await checkHeld();
    expect(net.calls.filter((c) => c.url === ASKED)).toHaveLength(1);
    for (let n = 1; n <= COUNT; n++) expect(lineFor(item(n)), item(n)).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    expect(await heldList()).toHaveLength(COUNT);
  });

  it('after a reload: the same, and the records are still there to be asked again', async () => {
    net.held[0] = BUSY;
    await checkHeld();
    load();
    net.held[0] = BUSY;
    await checkHeld();
    const asked = net.calls.filter((c) => c.url === ASKED);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.body.ids).toHaveLength(HELD_ASK_MAX);
    for (let n = 1; n <= COUNT; n++) expect(lineFor(item(n)), item(n)).toBeNull();
    expect(changed).not.toHaveBeenCalled();
    expect(await heldList()).toHaveLength(COUNT);
  });
});

describe('Your answers: a held ask answered 503 busy', () => {
  type Rec = { id: string; item: string; choice: 'proposed'; text: string; at: number; state: 'sending' };
  let posts: { path: string; body: unknown }[] = [];
  const flush = async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };

  function window(records: Rec[]): void {
    posts = [];
    deps.ownList = async () => records.map((r) => ({ ...r }));
    deps.post = (path: string, body: unknown) => {
      posts.push({ path, body });
      return Promise.resolve(BUSY);
    };
  }

  /** One opening of the screen: the screen's text, once the list and the ask are done. */
  async function opened(): Promise<string> {
    openYourAnswers();
    const node = renderYourAnswers(answeringState({ yourAnswers: [] }) as never) as Element;
    document.getElementById('app')!.replaceChildren(node);
    await flush();
    return node.textContent ?? '';
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    resetYourAnswers();
  });
  afterEach(() => {
    resetYourAnswers();
    vi.useRealTimers();
  });

  it('on first open and after a reload: no entry is drawn Not delivered or with W31, and no error is said', async () => {
    const records: Rec[] = Array.from({ length: COUNT }, (_, i) => ({ id: ID(i + 1), item: item(i + 1), choice: 'proposed', text: `window ${i + 1}`, at: T0.getTime() - (4 + i) * MIN, state: 'sending' }));
    window(records);
    for (const open of ['first open', 'after a reload']) {
      if (open === 'after a reload') {
        resetYourAnswers();
        window(records);
      }
      const text = await opened();
      expect(posts, open).toHaveLength(1);
      expect(text, open).not.toMatch(/Not delivered/);
      expect(text, open).not.toContain(w31('the coordinator'));
      expect(text, open).not.toMatch(/error|wrong|went wrong/i);
    }
  });
});
