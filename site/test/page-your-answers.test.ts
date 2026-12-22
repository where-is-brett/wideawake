// @vitest-environment happy-dom
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { RECEIPT_REASONS } from '../public/app/contract.js';
import { REASON_WORDS, W14, W17, W18, W19, W33, offLine, receiptText, renderYourAnswers, w16, yourAnswersOfState } from '../public/app/view-answers.js';
import { answeringState } from './fake-answering.ts';
import { fakeIdb } from './fake-idb.ts';
import { ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor } from './fake-hold.ts';
import { heldPut, useIdbFactory } from '../public/app/device-key.js';
import { HELD_ASK_MAX, checkHeld, holdAnswer, lineFor, liveIds, resetHoldState, setCoordinatorForTests, undo, undoneIds, useHold } from '../public/app/answer.js';
import { w31 } from '../public/app/view-held.js';
import { deps, openYourAnswers, resetYourAnswers, w32 } from '../public/app/view-answers.js';
import { h } from '../public/app/h.js';
import { load } from '../public/app/router.js';
import { slot as answersSlot } from '../public/app/slots/answers.js';


const NOW = new Date('2026-12-02T10:00:00Z'); // 23:00 on 2 December in the tests' zone
const VOCAB = { coordinator: 'the coordinator', answerPlace: "the coordinator's session" };
const AGAIN = ' The coordinator will tell you which answer was recorded.';

// The display with its own answerAt for each item drawn, so the card's first line is the item's.
const display = {
  ...exampleDisplayV2,
  items: exampleDisplayV2.items.map((i) => ({ ...i, answerAt: `${i.id} desk` })),
};

const row = (over: Record<string, unknown> = {}) => ({
  id: '00000000000000000000000001',
  item: 'v2-tap',
  kind: 'tap',
  choice: 'proposed',
  text: 'Yes',
  day: '2026-12-02',
  at: '2026-12-02T08:00:00Z',
  sessionFrom: '2026-12-02T07:30:00Z',
  receipt: null,
  ...over,
});

const stateWith = (yourAnswers: unknown) => answeringState({ display, yourAnswers });
const cards = (node: Node) => [...(node as Element).querySelectorAll('section.card')];
const lines = (card: Element) => [...card.children].map((c) => c.textContent ?? '');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('your answers: the words', () => {
  it("each word is the design's, character for character", () => {
    expect(W14).toEqual({ sent: 'Sent', pickedUp: 'Picked up', done: 'Done', notRecorded: 'Not delivered' });
    expect(w16('21:00')).toBe('Signed on this dashboard, in a session opened at 21:00');
    expect(W17).toBe('Given with the Face ID check off');
    expect(W18).toBe('Given with the Face ID check off: does not count until you decide');
    expect(W19).toBe('Reported by this Mac, not independently checked');
    expect(W33).toBe('Question as the dashboard showed it, not part of what you signed');
    expect(offLine(true)).toBe(W17);
    expect(offLine(false)).toBe(W18);
  });

  it('REASON_WORDS holds exactly the eight reasons with words, filled from the vocabulary', () => {
    expect(Object.keys(REASON_WORDS)).toEqual(['answer-signature', 'outside-session', 'check-off', 'changed', 'session', 'answered', 'behind', 'too-old']);
    const want: Record<string, string> = {
      'answer-signature': "the answer's signature did not check.",
      'outside-session': "it fell outside its session's times: please answer again." + AGAIN,
      'check-off': 'given with the Face ID check off, which does not count yet.',
      changed: 'the question changed since you saw it.',
      session: "this one is answered in the coordinator's session.",
      answered: 'already answered.',
      behind: 'the page was more than two days behind the record: please answer again.' + AGAIN,
      'too-old': 'too old: please answer again.' + AGAIN,
    };
    for (const [k, words] of Object.entries(REASON_WORDS)) {
      expect(words(VOCAB), k).toBe(want[k]);
      expect(RECEIPT_REASONS as readonly string[], k).toContain(k);
    }
  });

  it('receiptText for each state, and a plain Not recorded for a reason with no words', () => {
    const r = (state: string, reason: string | null = null, commit: string | null = null) => ({ state, commit, reason, at: '2026-12-02T09:00:00Z' });
    expect(receiptText(r('picked-up'), VOCAB)).toBe('Picked up');
    expect(receiptText(r('landed', null, 'a'.repeat(40)), VOCAB)).toBe('Done');
    expect(receiptText(r('not-recorded', 'changed'), VOCAB)).toBe('Not delivered: the question changed since you saw it.');
    expect(receiptText(r('not-recorded', 'kind'), VOCAB)).toBe('Not delivered');
    expect(receiptText(r('not-recorded', 'zzz'), VOCAB)).toBe('Not delivered');
    expect(receiptText(null, VOCAB)).toBeNull();
    expect(receiptText({ state: 'gone', commit: null, reason: null, at: '2026-12-02T09:00:00Z' }, VOCAB)).toBeNull();
    expect(receiptText('landed', VOCAB)).toBeNull();
  });
});

describe('your answers: the screen', () => {
  it("draws the Worker's rows as text, newest first", () => {
    const older = row({ text: '<b>x</b>' });
    const newer = row({
      id: '00000000000000000000000002',
      item: 'v2-confirm',
      kind: 'confirmed-off',
      choice: 'option',
      text: 'Blue',
      at: '2026-12-02T09:00:00Z',
      receipt: { state: 'picked-up', commit: null, reason: null, at: '2026-12-02T09:30:00Z' },
    });
    const gone = row({ id: '00000000000000000000000003', item: 'v2-gone', sessionFrom: null, at: '2026-12-02T07:45:00Z' });
    const node = renderYourAnswers(stateWith([older, newer, gone])) as Element;
    expect(node.matches('div.list[data-screen="answers"]')).toBe(true);
    const back = node.querySelector('header.list-head a.back');
    expect(back?.textContent).toBe('Home');
    expect(back?.getAttribute('href')).toBe('#/');
    expect(node.querySelector('header.list-head h1.list-title')?.textContent).toBe('Your answers');
    const [a, b, c] = cards(node);
    expect(cards(node)).toHaveLength(3);
    expect(lines(a!)).toEqual([
      'Which colour for the submit button?',
      W33,
      'Blue',
      'Picked up · 22:00',
      W19,
      w16('20:30'),
      W18,
    ]);
    expect(lines(b!)).toEqual(['Should the form ask for a phone number?', W33, '<b>x</b>', 'Sent · 21:00', w16('20:30')]);
    expect(b!.querySelector('b')).toBeNull();
    expect(lines(c!)).toEqual(['A decision no longer on the dashboard', 'Yes', 'Sent · 20:45']);
    expect(cards(node).flatMap(lines)).not.toContain(W17);
  });

  it('an id refused answered and then landed shows Not recorded: already answered', () => {
    const refused = row({ receipt: { state: 'not-recorded', commit: null, reason: 'answered', at: '2026-12-02T09:00:00Z' } });
    const all = cards(renderYourAnswers(stateWith([refused])));
    expect(all).toHaveLength(1);
    const status = all[0]!.querySelector('p.answer-status')!;
    expect(status.textContent).toBe('Not delivered: already answered. Dismiss · 21:00');
    expect(status.nextElementSibling!.textContent).toBe(W19);
  });

  it('a landed receipt draws Done with its commit as text beside it, before W19', () => {
    const commit = '0123456789abcdef0123456789abcdef01234567';
    const landed = row({ receipt: { state: 'landed', commit, reason: null, at: '2026-12-02T09:00:00Z' } });
    const all = cards(renderYourAnswers(stateWith([landed])));
    expect(all).toHaveLength(1);
    const status = all[0]!.querySelector('p.answer-status')!;
    expect([...status.children].map((c) => c.textContent)).toEqual(['Done', commit]);
    expect(status.textContent).toBe(`Done ${commit} · 21:00`);
    expect(status.nextElementSibling!.textContent).toBe(W19);
  });

  it('a null state, or one that is not an object, draws the heading and the empty state', () => {
    for (const state of [null, undefined, 'x', 7]) {
      let node = null as unknown as Element;
      expect(() => (node = renderYourAnswers(state as any) as Element), String(state)).not.toThrow();
      expect(node.matches('div.list[data-screen="answers"]')).toBe(true);
      expect(node.querySelector('h1.list-title')?.textContent).toBe('Your answers');
      expect([...node.children].slice(1).map((c) => c.textContent)).toEqual([
        'No answers yet.',
        'Answers you give on this dashboard are listed here, with what happened to each.',
      ]);
    }
  });

  it('misshapen yourAnswers entries are left out, and a missing list draws the heading alone', () => {
    const good = row();
    const bad = [
      null,
      'x',
      [],
      row({ id: 1 }),
      row({ item: null }),
      row({ kind: 'nod' }),
      row({ choice: 'maybe' }),
      row({ text: 7 }),
      row({ day: null }),
      row({ at: undefined }),
      row({ sessionFrom: 5 }),
      row({ receipt: 'landed' }),
      row({ receipt: { state: 'gone', commit: null, reason: null, at: '2026-12-02T09:00:00Z' } }),
      row({ receipt: { state: 'landed', commit: 3, reason: null, at: '2026-12-02T09:00:00Z' } }),
    ];
    expect(yourAnswersOfState(stateWith([...bad, good]))).toEqual([good]);
    expect(cards(renderYourAnswers(stateWith([...bad, good])))).toHaveLength(1);
    for (const missing of [undefined, null, 'x', {}]) {
      expect(yourAnswersOfState(stateWith(missing))).toEqual([]);
      const node = renderYourAnswers(stateWith(missing)) as Element;
      expect(cards(node)).toHaveLength(0);
      expect(node.querySelector('h1.list-title')?.textContent).toBe('Your answers');
      expect([...node.children].slice(1).map((c) => c.textContent)).toEqual([
        'No answers yet.',
        'Answers you give on this dashboard are listed here, with what happened to each.',
      ]);
    }
  });

  it('a list the Worker cut draws "Older answers are not listed here." at its foot, after every card, as text', () => {
    const newer = row({ id: '00000000000000000000000002', at: '2026-12-02T09:00:00Z' });
    const node = renderYourAnswers({ ...stateWith([row(), newer]), yourAnswersCut: true } as any) as Element;
    expect(cards(node)).toHaveLength(2);
    const foot = node.lastElementChild!;
    expect(foot.matches('p.list-foot')).toBe(true);
    expect(foot.textContent).toBe('Older answers are not listed here.');
    expect(foot.children).toHaveLength(0);
    expect(node.querySelectorAll('p.list-foot')).toHaveLength(1);
  });

  it('a list not cut, or with the flag missing or anything but true, draws no foot line', () => {
    for (const cut of [false, undefined, null, 'true', 1, {}]) {
      const node = renderYourAnswers({ ...stateWith([row()]), yourAnswersCut: cut } as any) as Element;
      expect(node.querySelector('p.list-foot'), String(cut)).toBeNull();
      expect(node.textContent, String(cut)).not.toContain('Older answers');
      expect(node.lastElementChild!.matches('section.card'), String(cut)).toBe(true);
    }
  });
});

// ---- The window's own list, merged in; the slot ----

const MIN = 60_000;
const COORD = (display.vocab as { coordinator: string }).coordinator;
const W31_TEXT = w31(COORD);
const HELD_PATH = '/api/answers/held';

type Rec = { id: string; item: string; choice: 'proposed' | 'option'; text: string; at: number; state: 'held' | 'sending' };
/** A window record, `minutes` old. */
const rec = (n: number, item: string, minutes: number, state: Rec['state'] = 'sending'): Rec => ({
  id: ID(n),
  item,
  choice: 'proposed',
  text: `window ${n}`,
  at: Date.now() - minutes * MIN,
  state,
});

let lists = 0;
let posts: { path: string; body: any }[] = [];
let release: (reply: unknown) => void = () => {};

/** Replaces the window's list and the held ask. */
function fakeWindow(records: Rec[], reply: unknown = { status: 200, body: { held: [] } }) {
  lists = 0;
  posts = [];
  deps.ownList = async () => {
    lists++;
    return records.map((r) => ({ ...r }));
  };
  deps.post = (path: string, body: unknown) => {
    posts.push({ path, body });
    return Promise.resolve(reply as { status: number; body: unknown });
  };
}

const app = () => document.getElementById('app')!;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
/** Enters #/answers as the slot does: opens, draws, and waits for the list and the ask. */
async function opened(state: unknown) {
  openYourAnswers();
  const node = renderYourAnswers(state as any) as Element;
  app().replaceChildren(node);
  await flush();
  return node;
}
const texts = (node: Node) => cards(node).map(lines);

function freshPage() {
  document.body.replaceChildren(h('main', null));
  document.body.firstElementChild!.id = 'app';
  resetYourAnswers();
}

describe("your answers: the window's own list", () => {
  beforeEach(freshPage);
  afterEach(() => resetYourAnswers());

  it("W31 at once for each earlier-load entry the site does not hold, whatever its age; Sent for the one it holds", async () => {
    fakeWindow([rec(1, 'item-a', 2), rec(2, 'item-b', 4), rec(3, 'item-c', 4)], { status: 200, body: { held: [ID(2)] } });
    const node = await opened(stateWith([]));
    expect(posts).toEqual([{ path: HELD_PATH, body: { ids: [ID(1), ID(2), ID(3)] } }]);
    expect(app().firstElementChild).toBe(node);
    const all = texts(node);
    expect(all).toHaveLength(3);
    expect(all[0]).toEqual(['A decision no longer on the dashboard', 'window 1', W31_TEXT + ' · 22:58']);
    expect(all).toContainEqual(['A decision no longer on the dashboard', 'window 2', 'Sent · 22:56']);
    expect(all).toContainEqual(['A decision no longer on the dashboard', 'window 3', W31_TEXT + ' · 22:56']);
  });

  it('the held asks are at most HELD_ASK_MAX ids each, 20 asked in all, newest first and in order', async () => {
    // Oldest first, so an ask that does not sort sends the wrong ones.
    const records = Array.from({ length: 25 }, (_, i) => rec(i + 1, `item-${i + 1}`, 30 - i));
    fakeWindow(records);
    await opened(stateWith([]));
    const newest20 = Array.from({ length: 20 }, (_, i) => ID(25 - i));
    expect(posts.every((p) => p.body.ids.length > 0 && p.body.ids.length <= HELD_ASK_MAX)).toBe(true);
    expect(posts.map((p) => p.body.ids)).toEqual(Array.from({ length: Math.ceil(20 / HELD_ASK_MAX) }, (_, k) => newest20.slice(k * HELD_ASK_MAX, (k + 1) * HELD_ASK_MAX)));
  });

  it('a 503 on chunk k leaves the chunks from k on unasked and unmarked, and keeps the marks of the chunks before it', async () => {
    const records = Array.from({ length: 25 }, (_, i) => rec(i + 1, `item-${i + 1}`, 30 - i));
    fakeWindow(records);
    // The failure is on the third chunk, so the precondition is at least three chunks of the newest 20.
    const k = 2;
    expect(Math.ceil(20 / HELD_ASK_MAX)).toBeGreaterThan(k);
    // Chunk 0 does not hold its last id: that one is W31. Chunk 1 holds all. Chunk k is 503.
    const notHeld = ID(25 - (HELD_ASK_MAX - 1));
    deps.post = (path: string, body: unknown) => {
      posts.push({ path, body });
      const ids = (body as { ids: string[] }).ids;
      if (posts.length - 1 === k) return Promise.resolve({ status: 503, body: { error: 'busy' } });
      return Promise.resolve({ status: 200, body: { held: ids.filter((id) => id !== notHeld) } });
    };
    const node = await opened(stateWith([]));
    expect(posts).toHaveLength(k + 1);
    const newest = Array.from({ length: 25 }, (_, i) => ID(25 - i));
    // Only the chunks up to the failed one were asked.
    expect(posts.flatMap((p) => p.body.ids as string[])).toEqual(newest.slice(0, (k + 1) * HELD_ASK_MAX));
    // The mark of the chunk before the failure stands: exactly the one id not held is W31. The failed and unasked chunks get none.
    const w31Cards = texts(node).filter((t) => t.join(' ').includes(W31_TEXT));
    expect(w31Cards).toHaveLength(1);
    expect(w31Cards[0]!.join(' ')).toContain(`window ${25 - (HELD_ASK_MAX - 1)}`);
  });

  it('an answer the site and the window both hold is drawn once', async () => {
    fakeWindow([rec(7, 'v2-tap', 4)]);
    const node = await opened(stateWith([row({ id: ID(7) })]));
    expect(posts).toEqual([]);
    expect(texts(node)).toEqual([['Should the form ask for a phone number?', W33, 'Yes', 'Sent · 21:00', w16('20:30')]]);
  });

  it('W32 for an item answered twice, in both forms', async () => {
    const commit = '0123456789abcdef0123456789abcdef01234567';
    const landed = row({ receipt: { state: 'landed', commit, reason: null, at: '2026-12-02T09:30:00Z' } });
    const second = row({ id: '00000000000000000000000002', text: 'No', at: '2026-12-02T09:00:00Z' });
    fakeWindow([]);
    let all = texts(await opened(stateWith([landed, second])));
    expect(all.map((l) => l.at(-1))).toEqual([w32(false, COORD), w32(true, COORD)]);
    expect(w32(true, COORD)).toBe('You answered this item twice. This Mac reports this one as recorded; the coordinator will tell you which was.');
    expect(w32(false, COORD)).toBe('You answered this item twice. The coordinator will tell you which was recorded.');

    // A row refused not-recorded takes no part.
    const refused = row({ id: '00000000000000000000000002', at: '2026-12-02T09:00:00Z', receipt: { state: 'not-recorded', commit: null, reason: 'answered', at: '2026-12-02T09:30:00Z' } });
    freshPage();
    fakeWindow([]);
    all = texts(await opened(stateWith([landed, refused])));
    expect(all).toHaveLength(2);
    expect(all.flat().filter((l) => l.startsWith('You answered this item twice'))).toEqual([]);

    // A window entry drawn with W31 counts, beside a Worker's row of the same item.
    freshPage();
    fakeWindow([rec(5, 'v2-tap', 4)]);
    all = texts(await opened(stateWith([row()])));
    expect(all).toEqual([
      ['Should the form ask for a phone number?', W33, 'window 5', W31_TEXT + ' · 22:56', w32(false, COORD)],
      ['Should the form ask for a phone number?', W33, 'Yes', 'Sent · 21:00', w16('20:30'), w32(false, COORD)],
    ]);
  });
});

describe('your answers: which window records are drawn', () => {
  beforeEach(freshPage);
  afterEach(() => resetYourAnswers());

  it('a held record left after an Undo whose delete failed is not drawn', async () => {
    fakeWindow([rec(1, 'v2-tap', 4, 'held')], { status: 200, body: { held: [] } });
    const node = await opened(stateWith([row()]));
    expect(posts).toEqual([{ path: HELD_PATH, body: { ids: [ID(1)] } }]);
    const all = texts(node);
    expect(all).toHaveLength(1);
    expect(all.flat()).not.toContain('window 1');
    expect(all.flat().some((l) => l.startsWith(W31_TEXT))).toBe(false);
    expect(all.flat().filter((l) => l.startsWith('You answered this item twice'))).toEqual([]);
  });

  it('a held record the Worker holds is drawn Sent', async () => {
    fakeWindow([rec(1, 'item-a', 4, 'held')], { status: 200, body: { held: [ID(1)] } });
    const node = await opened(stateWith([]));
    expect(texts(node)).toEqual([['A decision no longer on the dashboard', 'window 1', 'Sent · 22:56']]);
  });

  it('a sending record the Worker does not hold draws W31', async () => {
    fakeWindow([rec(1, 'item-a', 4, 'sending')], { status: 200, body: { held: [] } });
    const node = await opened(stateWith([]));
    expect(texts(node)).toEqual([['A decision no longer on the dashboard', 'window 1', W31_TEXT + ' · 22:56']]);
  });

  it('an older record is left out when a later record of the item is held', async () => {
    fakeWindow([rec(2, 'item-a', 4), rec(1, 'item-a', 6)], { status: 200, body: { held: [ID(2)] } });
    const node = await opened(stateWith([]));
    expect(posts).toEqual([{ path: HELD_PATH, body: { ids: [ID(2), ID(1)] } }]);
    expect(texts(node)).toEqual([['A decision no longer on the dashboard', 'window 2', 'Sent · 22:56']]);
  });

  it('a failed held ask draws neither W31 nor Sent', async () => {
    // The ask's post rejects.
    fakeWindow([rec(1, 'item-a', 4, 'sending')]);
    deps.post = (path: string, body: unknown) => {
      posts.push({ path, body });
      return Promise.reject(new Error('down'));
    };
    let node = await opened(stateWith([]));
    expect(posts).toEqual([{ path: HELD_PATH, body: { ids: [ID(1)] } }]);
    expect(texts(node)).toEqual([['A decision no longer on the dashboard', 'window 1']]);

    // The ask answers with a status other than 200, its body naming no id.
    freshPage();
    fakeWindow([rec(1, 'item-a', 4, 'sending')], { status: 500, body: { held: [] } });
    node = await opened(stateWith([]));
    expect(posts).toEqual([{ path: HELD_PATH, body: { ids: [ID(1)] } }]);
    expect(texts(node)).toEqual([['A decision no longer on the dashboard', 'window 1']]);
  });

  it('a held ask answered 503 busy draws no W31, and the next opening asks again', async () => {
    fakeWindow([rec(1, 'item-a', 4, 'sending')], { status: 503, body: { error: 'busy' } });
    let node = await opened(stateWith([]));
    expect(posts).toEqual([{ path: HELD_PATH, body: { ids: [ID(1)] } }]);
    expect(texts(node)).toEqual([['A decision no longer on the dashboard', 'window 1']]);
    // Opened again, the Worker answering now: asked again, and W31 is drawn from the answer.
    deps.post = (path: string, body: unknown) => {
      posts.push({ path, body });
      return Promise.resolve({ status: 200, body: { held: [] } });
    };
    node = await opened(stateWith([]));
    expect(posts).toEqual([
      { path: HELD_PATH, body: { ids: [ID(1)] } },
      { path: HELD_PATH, body: { ids: [ID(1)] } },
    ]);
    expect(texts(node)).toEqual([['A decision no longer on the dashboard', 'window 1', W31_TEXT + ' · 22:56']]);
  });

  it('a malformed held reply draws neither W31 nor Sent', async () => {
    for (const body of [{ held: 'x' }, { held: [1] }, {}]) {
      freshPage();
      fakeWindow([rec(1, 'item-a', 4, 'sending')], { status: 200, body });
      const node = await opened(stateWith([]));
      expect(posts, JSON.stringify(body)).toEqual([{ path: HELD_PATH, body: { ids: [ID(1)] } }]);
      expect(texts(node), JSON.stringify(body)).toEqual([['A decision no longer on the dashboard', 'window 1']]);
    }
  });
});

describe("your answers: this page load's own answers", () => {
  let idb: ReturnType<typeof fakeIdb>;
  let net: ReturnType<typeof fakeFetch>;
  const m = MODES[0]!;
  const hold = (n: number, item: string) => holdAnswer(signedFor(itemById(item), 'proposed', m, n));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    freshPage();
    idb = fakeIdb();
    net = fakeFetch();
    resetHoldState();
    useIdbFactory(idb.factory);
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: () => {} });
  });
  afterEach(() => {
    resetHoldState();
    useHold(null);
    useIdbFactory(null);
    resetYourAnswers();
  });

  it('an undone answer is left out in the same load, and stays out once the ask returns', async () => {
    expect(await hold(1, 'v2-tap')).toEqual({ ok: true });
    // The send went at the Confirm: let the site's 201 land, so the Undo is a withdraw at the site (the stub says withdrawn).
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    idb.failNext('delete');
    expect(await undo(ID(1))).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    // The first delete was refused and is tried once more, so the record is gone: the withdrawn marker takes its place.
    expect(idb.dump('held')).toEqual([{ id: ID(1), state: 'withdrawn', at: NOW.getTime() }]);
    vi.setSystemTime(NOW.getTime() + 4 * MIN);
    posts = [];
    deps.post =(path: string, body: unknown) => {
      posts.push({ path, body });
      return new Promise<{ status: number; body: unknown }>((resolve) => (release = resolve as (r: unknown) => void));
    };
    const state = stateWith([]);
    const node = await opened(state);
    expect(posts).toEqual([]);
    // A draw while the ask is out.
    const again = renderYourAnswers(state);
    app().replaceChildren(again);
    expect(cards(again)).toHaveLength(0);
    expect(cards(node)).toHaveLength(0);
    // Left out always, whatever the reply says.
    release({ status: 200, body: { held: [ID(1)] } });
    await flush();
    expect(cards(app().firstElementChild!)).toHaveLength(0);
  });

  it('an answer whose send is still in flight is not asked about, and draws no W31', async () => {
    // The send goes at the Confirm and its reply is held back.
    net.answers.push('hold');
    expect(await hold(1, 'v2-tap')).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    // The send has started and its reply has not come.
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(1);
    expect([...liveIds()]).toEqual([ID(1)]);
    // The page was frozen: the clock moves past the hold and its grace, and no timer runs.
    vi.setSystemTime(NOW.getTime() + 60_000 + 5 * MIN);
    posts = [];
    deps.post = (path: string, body: unknown) => {
      posts.push({ path, body });
      return Promise.resolve({ status: 200, body: { held: [] } });
    };
    const node = await opened(stateWith([]));
    expect(posts).toEqual([]);
    expect(texts(node).flat().some((l) => l.startsWith(W31_TEXT))).toBe(false);
  });

  it('a send that got no reply waits to send: Your answers never asks about it and draws no W31, and it is sent by a later try', async () => {
    net.answers.push('hold');
    // The reply never comes (15 s); the resends at 3, 13 and 43 s after it fail, and so does the one a minute later.
    net.answers.push('reject', 'reject', 'reject', 'reject');
    expect(await hold(1, 'v2-tap')).toEqual({ ok: true });
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(net.calls.filter((c) => c.url === '/api/answers')).toHaveLength(1);
    // No reply by the deadline: the send ends waiting, and it is still this load's live answer.
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect([...liveIds()]).toEqual([ID(1)]);
    // Your answers opens past the hold and its grace: this load's own answer is not asked about.
    vi.setSystemTime(NOW.getTime() + 5 * MIN);
    posts = [];
    deps.post = (path: string, body: unknown) => {
      posts.push({ path, body });
      return Promise.resolve({ status: 200, body: { held: [] } });
    };
    const state = stateWith([]);
    const node = await opened(state);
    expect(posts).toEqual([]);
    expect(texts(node).flat().some((l) => l.startsWith(W31_TEXT))).toBe(false);
    // A later try is taken by the site: the answer is sent.
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect([...liveIds()]).toEqual([ID(1)]);
    const again = renderYourAnswers(state);
    app().replaceChildren(again);
    expect(texts(again).flat().some((l) => l.startsWith(W31_TEXT))).toBe(false);
  });

  it('undoneIds and liveIds: a new Set each call, and changing one changes nothing in the hold', async () => {
    await hold(1, 'v2-tap');
    await hold(2, 'v2-confirm');
    // Both sends went at their Confirm: let the site's 201s land, so the Undo is a withdraw at the site.
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(await undo(ID(1))).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    const tapLine = lineFor('v2-tap');
    const confirmLine = lineFor('v2-confirm');
    const u = undoneIds();
    const l = liveIds();
    expect([...u]).toEqual([ID(1)]);
    expect([...l]).toEqual([ID(2)]);
    expect(undoneIds()).not.toBe(u);
    expect(liveIds()).not.toBe(l);
    u.clear();
    u.add(ID(2));
    l.clear();
    l.add(ID(1));
    expect([...undoneIds()]).toEqual([ID(1)]);
    expect([...liveIds()]).toEqual([ID(2)]);
    expect(lineFor('v2-tap')).toEqual(tapLine);
    expect(lineFor('v2-tap')?.line).toBe(tapLine?.line);
    expect(lineFor('v2-confirm')?.line).toBe(confirmLine?.line);
    // Sent stays live.
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(net.calls.filter((c) => c.url === '/api/answers'), 'both went at their Confirm, none later').toHaveLength(2);
    expect(net.calls.filter((c) => c.url === '/api/answers/withdraw'), 'one was withdrawn').toHaveLength(1);
    expect([...liveIds()]).toEqual([ID(2)]);
    expect([...undoneIds()]).toEqual([ID(1)]);
  });
});

describe('your answers: the slot', () => {
  beforeEach(freshPage);
  afterEach(() => resetYourAnswers());

  const OFF: [string, () => any][] = [
    ['answering null', () => answeringState({ display, answering: null })],
    ['another reader', () => answeringState({ display, me: { label: 'Me', owner: false } })],
    ['a version-1 display', () => answeringState({ display: { ...display, format: 1 } })],
  ];

  it.each(OFF)('#/answers draws Nothing here. while off, and asks nothing (%s)', async (_name, make) => {
    fakeWindow([rec(1, 'item-a', 4)]);
    const node = answersSlot.screens!.answers!(make(), [], {} as any) as Element;
    app().replaceChildren(node);
    await flush();
    expect(node.matches('section.card[data-screen="nothing"]')).toBe(true);
    expect(node.textContent).toBe('HomeNothing here.');
    expect([lists, posts.length]).toEqual([0, 0]);
  });

  it('#/answers with more after it draws Nothing here., and asks nothing', async () => {
    fakeWindow([rec(1, 'item-a', 4)]);
    const node = answersSlot.screens!.answers!(stateWith([]), ['x'], {} as any) as Element;
    app().replaceChildren(node);
    await flush();
    expect(node.textContent).toBe('HomeNothing here.');
    expect([lists, posts.length]).toEqual([0, 0]);
  });

  it('the entry is offered while answering is on: a card to #/answers, its label and its note', () => {
    const on = stateWith([]);
    const entry = answersSlot.homeEntry!(on) as Element | null;
    expect(entry?.matches('a.card.entry[href="#/answers"]')).toBe(true);
    expect(entry?.querySelector('.entry-label')?.textContent).toBe('Your answers');
    expect(entry?.querySelector('.entry-quiet')?.textContent).toBe('None today');
    for (const [name, make] of OFF) expect(answersSlot.homeEntry!(make()), name).toBeNull();
  });
});

describe('your answers: the opening, through the router', () => {
  const added: [EventTarget, string, any][] = [];
  let stateNow: unknown;
  const loader = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? stateNow : {}) });
  const hashChanged = () => new Promise<void>((resolve) => window.addEventListener('hashchange', () => resolve(), { once: true }));
  const go = async (hash: string) => {
    if (location.hash === hash) return;
    const changed = hashChanged();
    location.hash = hash;
    await changed;
    await flush();
  };

  beforeEach(async () => {
    freshPage();
    await go('#/');
    for (const target of [window, document] as EventTarget[]) {
      const real = target.addEventListener.bind(target);
      vi.spyOn(target, 'addEventListener').mockImplementation(((type: string, fn: any, o?: any) => {
        if (fn !== null) added.push([target, type, fn]);
        real(type, fn, o);
      }) as never);
    }
    vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
  });
  afterEach(() => {
    for (const [t, type, fn] of added.splice(0)) t.removeEventListener(type, fn);
    vi.restoreAllMocks();
    resetYourAnswers();
  });

  it("the window's list is asked about once per opening, never on a redraw", async () => {
    stateNow = stateWith([]);
    fakeWindow([rec(1, 'item-a', 4)]);
    await go('#/answers');
    const handle = await load(loader as any, () => {}, [{}, {}, {}, {}, answersSlot, {}]);
    await flush();
    expect([lists, posts.length]).toEqual([1, 1]);
    // A second draw of #/answers, then a refresh with a changed state.
    window.dispatchEvent(new Event('hashchange'));
    await flush();
    stateNow = stateWith([row()]);
    await handle.refresh();
    await flush();
    expect(cards(app()).length).toBe(2);
    expect([lists, posts.length]).toEqual([1, 1]);
    // Leaving and entering again.
    await go('#/');
    expect([lists, posts.length]).toEqual([1, 1]);
    await go('#/answers');
    expect([lists, posts.length]).toEqual([2, 2]);
  });

  it.each([
    ['', 1], ['#/', 1], ['#/list', 0], ['#/answers', 0], ['#/confirm/v2-confirm/option-1', 0], ['#/register', 0], ['#/switch', 0],
  ] as const)("the entry is drawn on Home only, never above a slot's screen, while answering is on (%s)", async (hash, n) => {
    try {
      stateNow = stateWith([]);
      fakeWindow([]);
      location.hash = hash;
      await load(loader as any, () => {}, [{}, {}, {}, {}, answersSlot, {}]);
      await vi.waitFor(() => expect(app().firstElementChild).not.toBeNull());
      expect(app().querySelectorAll('a.entry[href="#/answers"]')).toHaveLength(n);
    } finally {
      location.hash = '#/';
    }
  });
});

describe('your answers: the slot and the router import each other', () => {
  afterEach(() => vi.resetModules());

  it('the slot loads before the router, reading nothing from it', async () => {
    // A fresh module graph, in the page's own order: router.js first, which loads slots/answers.js inside it, before
    // router.js's own body has run. Nothing of router.js that is not hoisted may be read while slots/answers.js loads.
    vi.resetModules();
    const router = await import('../public/app/router.js');
    const own = await import('../public/app/slots/answers.js');
    expect(Object.keys(own.slot).sort()).toEqual(['beforeDraw', 'homeEntry', 'screens']);
    expect(router.SLOTS[4]).toBe(own.slot);
  });
});

describe("the card's held check (8b's checkHeld, read only) and the Worker's busy", () => {
  let net: ReturnType<typeof fakeFetch>;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    net = fakeFetch();
    resetHoldState();
    useIdbFactory(fakeIdb().factory);
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(MODES[0]!), answeringChanged: () => {} });
    setCoordinatorForTests('the coordinator');
  });
  afterEach(() => {
    resetHoldState();
    useHold(null);
    useIdbFactory(null);
    vi.useRealTimers();
  });

  it('a held ask answered 503 busy draws no W31 on the card, and the next check asks again', async () => {
    await heldPut({ id: ID(1), item: 'v2-tap', choice: 'proposed', text: 'No, email only.', at: NOW.getTime() - 4 * MIN, state: 'sending' });
    net.held[0] = { status: 503, body: { error: 'busy' } };
    await checkHeld();
    const asked = () => net.calls.filter((c) => c.url === HELD_PATH).map((c) => c.body.ids);
    expect(asked()).toEqual([[ID(1)]]);
    expect(lineFor('v2-tap')).toBeNull();
    await checkHeld();
    expect(asked()).toEqual([[ID(1)], [ID(1)]]);
    expect(lineFor('v2-tap')?.line.textContent).toBe(W31_TEXT);
  });
});
