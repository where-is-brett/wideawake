// @vitest-environment happy-dom
// The page forgets its own copy of an answer the site reports Not recorded: once "Your answers" opens with the site's list
// naming that record with a not-recorded receipt, the record goes from the held store. Only then.
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { answeringState } from './fake-answering.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID } from './fake-hold.ts';
import { heldPut, ownList, useIdbFactory } from '../public/app/device-key.js';
import { deps, openYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { TAP_GUARD_MS } from '../public/app/model.js';
import { h } from '../public/app/h.js';


const NOW = new Date('2026-12-02T12:00:00Z');
const MIN = 60_000;

const display = {
  ...exampleDisplayV2,
  items: exampleDisplayV2.items.map((i) => ({ ...i, answerAt: `${i.id} desk` })),
};

type Receipt = { state: string; commit: string | null; reason: string | null; at: string } | null;
const NR: Receipt = { state: 'not-recorded', commit: null, reason: 'changed', at: '2026-12-02T10:05:00Z' };

/** A row of the site's list for window record n. */
const row = (n: number, item: string, receipt: Receipt) => ({
  id: ID(n),
  item,
  kind: 'tap',
  choice: 'proposed',
  text: `window ${n}`,
  day: '2026-12-02',
  at: '2026-12-02T10:00:00Z',
  sessionFrom: '2026-12-02T09:30:00Z',
  receipt,
});

type Rec = { id: string; item: string; choice: 'proposed'; text: string; at: number; state: 'held' | 'sending' };
const rec = (n: number, item: string, minutes: number, state: Rec['state'] = 'sending'): Rec => ({
  id: ID(n),
  item,
  choice: 'proposed',
  text: `window ${n}`,
  at: NOW.getTime() - minutes * MIN,
  state,
});

let deleted: string[] = [];

/** The window's list, the held ask (it holds every id asked) and the store's delete, all faked. */
function fakeWindow(records: Rec[]) {
  deleted = [];
  deps.ownList = async () => records.map((r) => ({ ...r }));
  deps.post = (_path: string, body: unknown) => Promise.resolve({ status: 200, body: { held: (body as { ids: string[] }).ids } });
  deps.heldDelete = async (id: string) => {
    deleted.push(id);
    return true;
  };
}

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
async function opened(state: unknown) {
  openYourAnswers();
  const node = renderYourAnswers(state as any) as Element;
  app().replaceChildren(node);
  await flush();
  return node;
}
const texts = (node: Node) => [...(node as Element).querySelectorAll('section.card')].map((c) => [...c.children].map((x) => x.textContent ?? ''));
const dismissIn = (node: Element) => [...node.querySelectorAll('button')].find((b) => b.textContent === 'Dismiss');
/** Dismiss tapped inside its tap guard does nothing; tapped after it, it takes the page's copy of that row's id only. */
async function guardThenTap(node: Element, label: string) {
  expect(dismissIn(node), label + ': the row offers Dismiss').toBeTruthy();
  dismissIn(node)!.click();
  await flush();
  expect(deleted, label + ': a tap inside the guard deletes nothing').toEqual([]);
  await vi.advanceTimersByTimeAsync(TAP_GUARD_MS);
  dismissIn(node)!.click();
  await vi.waitFor(() => expect(deleted, label + ': a tap after it takes this copy').toEqual([ID(1)]));
}
const stateWith = (yourAnswers: unknown) => answeringState({ display, yourAnswers });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  resetYourAnswers();
});
afterEach(() => {
  resetYourAnswers();
  vi.useRealTimers();
});

describe("your answers: the page forgets its own copy of an answer the site reports Not recorded", () => {
  it('a record the site lists with a not-recorded receipt is not deleted when Your answers opens: its row offers Dismiss, and only Dismiss takes the page\'s copy', async () => {
    useIdbFactory(fakeIdb().factory);
    try {
      expect(await heldPut(rec(1, 'item-a', 30))).toBe(true);
      fakeWindow([rec(1, 'item-a', 30)]);
      const node = await opened(stateWith([row(1, 'item-a', NR)]));
      expect(deleted, 'nothing is deleted at the opening').toEqual([]);
      expect((await ownList()).map((r) => r.id), 'the copy is still stored').toEqual([ID(1)]);
      const dismiss = [...node.querySelectorAll('button')].find((b) => b.textContent === 'Dismiss');
      expect(dismiss, 'the row offers Dismiss').toBeTruthy();
      await vi.advanceTimersByTimeAsync(1_000);
      dismiss!.click();
      // The store's delete here is the faked one: Dismiss asks it for this record, and only this one.
      await vi.waitFor(() => expect(deleted).toEqual([ID(1)]));
    } finally {
      useIdbFactory(null);
    }
  });

  it('the list reads the same: the row is drawn from the site, Not recorded, before and after the copy goes', async () => {
    fakeWindow([rec(1, 'item-a', 30)]);
    const withCopy = texts(await opened(stateWith([row(1, 'item-a', NR)])));
    resetYourAnswers();
    fakeWindow([]);
    const without = texts(await opened(stateWith([row(1, 'item-a', NR)])));
    expect(withCopy).toEqual(without);
    expect(withCopy).toHaveLength(1);
    expect(withCopy[0]!.some((l) => l.startsWith('Not delivered'))).toBe(true);
  });

  it('nothing is deleted for a row with no receipt, a picked-up one or a landed one', async () => {
    for (const receipt of [
      null,
      { state: 'picked-up', commit: null, reason: null, at: '2026-12-02T10:05:00Z' },
      { state: 'landed', commit: 'c0ffee', reason: null, at: '2026-12-02T10:05:00Z' },
    ] as Receipt[]) {
      resetYourAnswers();
      fakeWindow([rec(1, 'item-a', 30)]);
      await opened(stateWith([row(1, 'item-a', receipt)]));
      expect(deleted, JSON.stringify(receipt)).toEqual([]);
    }
  });

  it('nothing is deleted when the site lists no row for the record, or has no list', async () => {
    fakeWindow([rec(1, 'item-a', 30)]);
    await opened(stateWith([row(2, 'item-b', NR)]));
    expect(deleted).toEqual([]);
    resetYourAnswers();
    fakeWindow([rec(1, 'item-a', 30)]);
    await opened(answeringState({ display }));
    expect(deleted).toEqual([]);
    resetYourAnswers();
    fakeWindow([rec(1, 'item-a', 30)]);
    await opened(null);
    expect(deleted).toEqual([]);
  });

  it('nothing is deleted when another, older record of the same item is in the store: its own outcome is still asked', async () => {
    fakeWindow([rec(1, 'item-a', 30), rec(2, 'item-a', 60)]);
    const node = await opened(stateWith([row(1, 'item-a', NR)]));
    expect(deleted).toEqual([]);
    await guardThenTap(node, 'an older record beside it');
  });

  it("nothing is deleted for this load's own answer or an undone one, and a later load deletes nothing either: the row offers Dismiss each time", async () => {
    for (const which of ['liveIds', 'undoneIds'] as const) {
      resetYourAnswers();
      fakeWindow([rec(1, 'item-a', 30)]);
      deps[which] = () => new Set([ID(1)]);
      const own = await opened(stateWith([row(1, 'item-a', NR)]));
      expect(deleted, which).toEqual([]);
      expect([...own.querySelectorAll('button')].some((b) => b.textContent === 'Dismiss'), which + ': Dismiss').toBe(true);
      resetYourAnswers();
      fakeWindow([rec(1, 'item-a', 30)]);
      const later = await opened(stateWith([row(1, 'item-a', NR)]));
      expect(deleted, which).toEqual([]);
      expect([...later.querySelectorAll('button')].some((b) => b.textContent === 'Dismiss'), which + ' later: Dismiss').toBe(true);
      await guardThenTap(later, which + ' later');
    }
  });

  it('nothing is deleted when another record of the item has the same time, or the row names another item', async () => {
    const same = rec(2, 'item-a', 30);
    fakeWindow([rec(1, 'item-a', 30), same]);
    const node = await opened(stateWith([row(1, 'item-a', NR)]));
    expect(deleted).toEqual([]);
    await guardThenTap(node, 'a record of the same time');
    resetYourAnswers();
    fakeWindow([rec(1, 'item-a', 30)]);
    await opened(stateWith([row(1, 'item-b', NR)]));
    expect(deleted).toEqual([]);
  });

  it('a newer record of the same item changes nothing: nothing is deleted, and the not-recorded row offers Dismiss', async () => {
    fakeWindow([rec(1, 'item-a', 60), rec(2, 'item-a', 30)]);
    const node = await opened(stateWith([row(1, 'item-a', NR)]));
    expect(deleted).toEqual([]);
    expect([...node.querySelectorAll('button')].filter((b) => b.textContent === 'Dismiss')).toHaveLength(1);
    await guardThenTap(node, 'a newer record beside it');
  });

  it('only the not-recorded row offers Dismiss when others are listed beside it, and nothing is deleted', async () => {
    fakeWindow([rec(1, 'item-a', 30), rec(2, 'item-b', 30), rec(3, 'item-c', 30)]);
    const node = await opened(stateWith([row(1, 'item-a', NR), row(2, 'item-b', null)]));
    expect(deleted).toEqual([]);
    const buttons = [...node.querySelectorAll('section.card')].filter((c) => [...c.querySelectorAll('button')].some((b) => b.textContent === 'Dismiss'));
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.textContent).toContain('window 1');
  });

  it('a delete that throws or rejects changes nothing drawn', async () => {
    for (const fail of [() => { throw new Error('x'); }, () => Promise.reject(new Error('x'))]) {
      resetYourAnswers();
      fakeWindow([rec(1, 'item-a', 30)]);
      deps.heldDelete = fail as never;
      const node = await opened(stateWith([row(1, 'item-a', NR)]));
      expect(texts(node)).toHaveLength(1);
    }
  });

  it('Dismiss that runs into a failing delete: the row stays, still Not delivered, and the page says nothing untrue', async () => {
    for (const fail of [() => { throw new Error('x'); }, () => Promise.reject(new Error('x'))]) {
      resetYourAnswers();
      fakeWindow([rec(1, 'item-a', 30)]);
      deps.heldDelete = fail as never;
      const node = await opened(stateWith([row(1, 'item-a', NR)]));
      const before = texts(node);
      await vi.advanceTimersByTimeAsync(TAP_GUARD_MS);
      dismissIn(node)!.click();
      await flush();
      await vi.advanceTimersByTimeAsync(0);
      await flush();
      expect(texts(node), 'the row is drawn as it was').toEqual(before);
      expect(texts(node)[0]!.some((l) => l.startsWith('Not delivered')), 'still Not delivered').toBe(true);
      expect(node.textContent ?? '', 'nothing claims it went').not.toMatch(/Dismissed|Deleted|Removed|Sent\b/);
      expect(node.querySelector('.notice'), 'no notice').toBeNull();
    }
  });

  it('by default Dismiss takes the record from the real store, and the other record stays', async () => {
    useIdbFactory(fakeIdb().factory);
    try {
      expect(await heldPut(rec(1, 'item-a', 30))).toBe(true);
      expect(await heldPut(rec(2, 'item-b', 30))).toBe(true);
      const node = await opened(stateWith([row(1, 'item-a', NR)]));
      expect((await ownList()).map((r) => r.id), 'opening deletes nothing').toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1_000);
      [...node.querySelectorAll('button')].find((b) => b.textContent === 'Dismiss')!.click();
      await vi.waitFor(async () => expect((await ownList()).map((r) => r.id)).toEqual([ID(2)]));
    } finally {
      useIdbFactory(null);
    }
  });
});
