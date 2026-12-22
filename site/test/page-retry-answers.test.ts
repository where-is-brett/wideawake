// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { answeringState } from './fake-answering.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor } from './fake-hold.ts';
import { useIdbFactory } from '../public/app/device-key.js';
import { holdAnswer, resetHoldState, useHold } from '../public/app/answer.js';
import { deps, openYourAnswers, renderYourAnswers, resetYourAnswers } from '../public/app/view-answers.js';
import { h } from '../public/app/h.js';

const NOW = new Date('2026-12-02T12:00:00Z');
const MIN = 60_000;
const HELD_PATH = '/api/answers/held';
const ITEM = 'v2-tap';

// The display with its own answerAt for each item drawn, so the card's first line is the item's.
const display = {
  ...exampleDisplayV2,
  items: exampleDisplayV2.items.map((i) => ({ ...i, answerAt: `${i.id} desk` })),
};

type Rec = { id: string; item: string; choice: 'proposed' | 'option'; text: string; at: number; state: 'held' | 'sending' };
const rec = (n: number, item: string, at: number): Rec => ({ id: ID(n), item, choice: 'proposed', text: `window ${n}`, at, state: 'sending' });

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const cards = (node: Node) => [...(node as Element).querySelectorAll('section.card')];
const lines = (card: Element) => [...card.children].map((c) => c.textContent ?? '');

describe.each(MODES)("Your answers and an id the page is still checking, $mode", (m) => {
  let net: ReturnType<typeof fakeFetch>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    resetYourAnswers();
    resetHoldState();
    useIdbFactory(fakeIdb().factory);
    net = fakeFetch();
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: () => {} });
  });
  afterEach(() => {
    resetHoldState();
    useHold(null);
    useIdbFactory(null);
    resetYourAnswers();
    vi.useRealTimers();
  });

  it('an id the page is still checking is left out of Your answers\' ask and drawn with its text and no line', async () => {
    // This page's own answer, held at NOW: every send rejects, and its last try begins at NOW + 103_000.
    // Every send is rejected (the retries go on every minute), so the answer is still waiting to send at the check.
    for (let i = 0; i < 20; i++) net.answers[i] = 'reject';
    await holdAnswer(signedFor(itemById(ITEM), 'proposed', m, 1));
    for (const ms of [60_000, 3_000, 10_000, 30_000]) await vi.advanceTimersByTimeAsync(ms);
    // NOW + 200_000: both window entries older than 3 min; ID(1) is still being checked (its grace runs to NOW + 223_000).
    await vi.advanceTimersByTimeAsync(97_000);
    const posts: { path: string; body: any }[] = [];
    deps.ownList = async () => [rec(1, ITEM, NOW.getTime()), rec(2, 'item-b', Date.now() - 4 * MIN)];
    deps.post = (path: string, body: unknown) => {
      posts.push({ path, body });
      return Promise.resolve({ status: 200, body: { held: [] } });
    };
    openYourAnswers();
    const node = renderYourAnswers(answeringState({ display, yourAnswers: [] }) as any) as Element;
    app().replaceChildren(node);
    await flush();
    // The ask names only the other.
    expect(posts).toEqual([{ path: HELD_PATH, body: { ids: [ID(2)] } }]);
    // The waiting entry shows its text and the outbox's line under it ("Waiting to send", with Cancel), so no W31.
    const entry = cards(node).find((c) => lines(c).includes('window 1'))!;
    // The time beside the line is the answer's own (NOW), on this machine's clock, as Your answers draws it today.
    const pad = (n: number) => String(n).padStart(2, '0');
    const clock = `${pad(NOW.getHours())}:${pad(NOW.getMinutes())}`;
    expect(lines(entry)).toEqual([
      'Should the form ask for a phone number?',
      'Question as the dashboard showed it, not part of what you signed',
      'window 1',
      `Waiting to send Cancel · ${clock}`,
    ]);
    expect(entry.textContent).not.toContain('This dashboard does not hold this answer');
  });
});
