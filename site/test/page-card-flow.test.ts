// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Item } from '../../format/display.ts';
import {
  CANCEL, CONFIRM, CONFIRM_MORE, CONFIRM_THIS, PREPARED_MARGIN_MS, W11, W2, W35, W36,
  answeringChanged, beginDraw, confirmFace, confirmTap, keyRow, modeOf, openView, ready, resetCardState,
  sessionLine, showFace, tapOk, takePrepared, useAnswering, w4, w5,
} from '../public/app/view-confirm.js';
import { ANSWERING_ON, HOLD, answeringState, fakeDeps, preparedFor, rejects, setVisibility, throwsAtOnce } from './fake-answering.ts';
import { click } from './fake-authenticator.ts';
import type { FakeOpts } from './fake-answering.ts';


const T0 = new Date('2026-12-02T20:00:00Z'); // 09:00 on 3 December in the tests' zone
const T0MS = T0.getTime();
const UNTIL = '2026-12-02T21:30:00Z';
const item = (id: string): Item => exampleDisplayV2.items.find((i) => i.id === id)!;
const SESSION = { session: 's-open', mode: 'on' as const, until: UNTIL };
const para = (text: string) => {
  const p = document.createElement('p');
  p.textContent = text;
  return p;
};

const must = <T>(v: T | null): T => {
  expect(v).not.toBeNull();
  return v as T;
};
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
};
const count = (log: string[], name: string) => log.filter((l) => l === name).length;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(T0);
  resetCardState();
});
afterEach(() => {
  resetCardState();
  setVisibility('visible');
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Plugs a fresh fake, opens the item, lets the asks come and passes the guard. */
async function opened(o: FakeOpts = {}, id = 'v2-tap', stateOver: Record<string, unknown> = {}) {
  const f = await fakeDeps(o);
  useAnswering(f.deps);
  const state = answeringState(stateOver);
  const view = must(openView(state, id, { key: 'item', from: null }));
  await flush();
  showFace('face');
  await advance(600);
  return { ...f, state, view };
}

/** The tap as a click: the sync part runs before the click returns. */
function tap(view: any, key: string, log?: string[]) {
  let pending: Promise<string> | undefined;
  const button = document.createElement('button');
  click(button, () => {
    pending = confirmTap(view, key);
  });
  const atReturn = log ? [...log] : [];
  return { atReturn, result: pending! };
}
const tapped = async (view: any, key: string) => await tap(view, key).result;

describe('the words are section 17\'s, exactly', () => {
  it('each constant and filled form equals its row', () => {
    expect(W2).toBe('You are answering as the owner.');
    expect(CANCEL).toBe('Cancel');
    expect(CONFIRM).toBe('Confirm');
    expect(CONFIRM_MORE).toBe('Confirm…');
    expect(CONFIRM_THIS).toBe('Confirm this answer');
    expect(W11).toBe('Not delivered: answering had closed. Confirm again to open it.');
    expect(W35).toBe('Not delivered: the site refused it: try again later.');
    expect(W36).toBe('Answering could not open: the site refused it: try again later.');
    expect(PREPARED_MARGIN_MS).toBe(60000);
  });
  it('w4, on and off, character for character', () => {
    expect(w4('on', '10:30')).toBe('Answering is open until 10:30. No Face ID check is asked.');
    expect(w4('off', '')).toBe('The Face ID check is off: no Face ID check is asked.');
    expect(w4('off', '10:30')).toBe('The Face ID check is off: no Face ID check is asked.');
  });
  it('w5, on and off, character for character', () => {
    expect(w5('on', 'q-1 T1', 'the coordinator')).toBe(
      'This is recorded as your decision on q-1 T1, the same as if you had typed it to the coordinator.',
    );
    expect(w5('off', 'q-1 T1', 'x')).toBe('This is recorded as your decision on q-1 T1, marked "Face ID check off".');
  });
  it('w5 filled from an adapter\'s own vocabulary and answer place', async () => {
    const adapter = join(process.cwd(), 'examples', 'adapters', 'tea-stand') + '/';
    const { mapStatus } = await import('../../examples/adapters/tea-stand/map.ts');
    const record = JSON.parse(readFileSync(`${adapter}fixtures/status.json`, 'utf8'));
    const display = mapStatus(record, { commit: 'abc1234', at: '2026-12-02T07:30:00Z' }, 2);
    const at: string = display.items[0].answerAt;
    expect(at).toMatch(/ Q\d+$/);
    expect(display.vocab.coordinator).toBe('the lead');
    expect(w5('on', at, display.vocab.coordinator)).toBe(`This is recorded as your decision on ${at}, the same as if you had typed it to the lead.`);
    expect(w5('off', at, display.vocab.coordinator)).toBe(`This is recorded as your decision on ${at}, marked "Face ID check off".`);
  });
});

describe('the stubs', () => {
  it('beginDraw and keyRow take one plain argument, and beginDraw with no open view does nothing', () => {
    expect(beginDraw.length).toBe(1);
    expect(keyRow.length).toBe(1);
    expect(beginDraw(answeringState())).toBeUndefined();
  });
});

describe('nothing opens without the plug, answering on and an answerable item', () => {
  const offStates: [string, any][] = [
    ['answering undefined', answeringState({ answering: undefined })],
    ['answering null', answeringState({ answering: null })],
    ['answering an array', answeringState({ answering: [] })],
    ['answering a string', answeringState({ answering: 'on' })],
    ['me.owner false', answeringState({ me: { label: 'Me', owner: false } })],
    ['me missing', answeringState({ me: undefined })],
    ['display null', answeringState({ display: null })],
    ['display format 1', answeringState({ display: { ...exampleDisplayV2, format: 1 } })],
    ['the state {}', {}],
  ];
  it('no plug', async () => {
    const f = await fakeDeps();
    expect(openView(answeringState(), 'v2-tap', { key: 'item', from: null })).toBeNull();
    expect(f.log).toEqual([]);
  });
  it('a plug missing give', async () => {
    const f = await fakeDeps();
    const bad = { ...f.deps };
    delete bad.give;
    useAnswering(bad as any);
    expect(openView(answeringState(), 'v2-tap', { key: 'item', from: null })).toBeNull();
    expect(f.log).toEqual([]);
  });
  it('a plug whose visitKey lacks drop, or whose lineFor is not a function', async () => {
    const f = await fakeDeps();
    const { drop: _drop, ...vk } = f.deps.visitKey as any;
    useAnswering({ ...f.deps, visitKey: vk } as any);
    expect(openView(answeringState(), 'v2-tap', { key: 'item', from: null })).toBeNull();
    useAnswering({ ...f.deps, lineFor: 5 } as any);
    expect(openView(answeringState(), 'v2-tap', { key: 'item', from: null })).toBeNull();
    useAnswering({ ...f.deps, lineForRefusal: 'x' } as any);
    expect(openView(answeringState(), 'v2-tap', { key: 'item', from: null })).toBeNull();
    useAnswering(null);
    expect(openView(answeringState(), 'v2-tap', { key: 'item', from: null })).toBeNull();
    expect(f.log).toEqual([]);
  });
  for (const [name, st] of offStates) {
    it(`off: ${name}`, async () => {
      const f = await fakeDeps();
      useAnswering(f.deps);
      expect(openView(st, 'v2-tap', { key: 'item', from: null })).toBeNull();
      expect(f.log).toEqual([]);
    });
  }
  it.each(['v2-session', 'v2-check', 'v2-not-in-the-display'])('not answerable: %s', async (id) => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    expect(openView(answeringState(), id, { key: 'item', from: null })).toBeNull();
    expect(f.log).toEqual([]);
  });
  it('an open item whose state switches answering off gives null and drops the view', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    const view = must(openView(answeringState(), 'v2-tap', { key: 'item', from: null }));
    expect(openView(answeringState({ answering: null }), 'v2-tap', { key: 'item', from: null })).toBeNull();
    expect(openView(answeringState(), 'v2-tap', { key: 'item', from: null })).not.toBe(view);
  });
  it('a dropped open view: opening something that is refused drops the view', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    const state = answeringState();
    const first = must(openView(state, 'v2-tap', { key: 'item', from: null }));
    expect(openView(state, 'v2-session', { key: 'item', from: null })).toBeNull();
    const again = must(openView(state, 'v2-tap', { key: 'item', from: null }));
    expect(again).not.toBe(first);
  });
});

describe('a view asks once when it opens (section 6, steps 1 and 2)', () => {
  it('with no session current: the ids, then one prepare, over a snapshot', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    const state = answeringState();
    const view = must(openView(state, 'v2-tap', { key: 'item', from: '#/list' }));
    expect(f.log).toEqual(['prepareAnswer', 'prepare']);
    const display = f.askArgs[0]![1] as any;
    expect(display.items).toEqual([view.item]);
    expect(view.item).toEqual(item('v2-tap'));
    expect(view.item).not.toBe(state.display.items.find((i: Item) => i.id === 'v2-tap'));
    expect(view.itemId).toBe('v2-tap');
    expect(view.key).toBe('item');
    expect(view.from).toBe('#/list');
    expect(view.selected).toBe('proposed');
    await flush();
    expect(view.answer).toEqual(preparedFor(item('v2-tap')));
    const again = openView(state, 'v2-tap', { key: 'item', from: null });
    expect(again).toBe(view);
    expect(view.from).toBe('#/list');
    expect(f.log).toEqual(['prepareAnswer', 'prepare']);
  });
  it('the same item opened from another place takes the new key and from', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    const state = answeringState();
    const view = must(openView(state, 'v2-tap', { key: 'item', from: '#/list' }));
    const again = must(openView(state, 'v2-tap', { key: 'run:g', from: '#/group/g' }));
    expect(again).toBe(view);
    expect([view.key, view.from]).toEqual(['run:g', '#/group/g']);
  });
  it('an item with no proposal has nothing selected', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    const bare = structuredClone(exampleDisplayV2);
    const it = bare.items.find((i) => i.id === 'v2-tap')!;
    it.fields = it.fields.map((fl) => (fl.name === 'proposal' ? { ...fl, text: '' } : fl));
    const view = must(openView(answeringState({ display: bare }), 'v2-tap', { key: 'item', from: null }));
    expect(view.selected).toBeNull();
  });
  it('an open item keeps its snapshot when the state\'s item changes', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    const view = must(openView(answeringState(), 'v2-confirm', { key: 'item', from: null }));
    const changed = structuredClone(exampleDisplayV2);
    const it = changed.items.find((i) => i.id === 'v2-confirm')!;
    it.fields = it.fields.map((fl) => (fl.name === 'question' ? { ...fl, text: 'Another question?' } : fl));
    const again = must(openView(answeringState({ display: changed }), 'v2-confirm', { key: 'item', from: null }));
    expect(again).toBe(view);
    expect(view.item).toEqual(item('v2-confirm'));
    expect(count(f.log, 'prepareAnswer')).toBe(1);
  });
  it('with a session current, prepare is never called', async () => {
    const f = await fakeDeps({ current: SESSION });
    useAnswering(f.deps);
    openView(answeringState(), 'v2-tap', { key: 'item', from: null });
    await advance(3_600_000);
    expect(f.log).toEqual(['prepareAnswer']);
  });
});

describe('the prompt and the asks of a tap', () => {
  it('the prompt follows the tap: start is the first call after current(), made before the click returns', async () => {
    const f = await opened();
    expect(ready(f.view)).toBe(true);
    expect(confirmFace(f.view)).toBe('enabled');
    const { atReturn, result } = tap(f.view, 'proposed', f.log);
    expect(f.calls).toEqual([{ method: 'get', sync: true }]);
    expect(atReturn).toEqual(['prepareAnswer', 'prepare', 'start:p1']);
    expect(await result).toBe('given');
    expect(f.log).toEqual(['prepareAnswer', 'prepare', 'start:p1', 'prepareAnswer', 'sign:h2-proposed', 'give:proposed']);
  });
  it('nothing is awaited and no plugged call comes before start but current() and the lineFor read', async () => {
    const seen: string[] = [];
    const f = await opened({ lineFor: () => null });
    const spy = vi.spyOn(f.deps.visitKey as any, 'current');
    const lf = f.deps.lineFor as () => null;
    f.deps.lineFor = () => {
      seen.push('lineFor');
      return lf();
    };
    const { atReturn } = tap(f.view, 'proposed', f.log);
    expect(atReturn.slice(2)).toEqual(['start:p1']);
    expect(spy).toHaveBeenCalled();
    expect(new Set(seen)).toEqual(new Set(['lineFor']));
  });
  it('after a session begins, fresh ids are asked and their hash is signed (step 3)', async () => {
    const f = await opened({ prepareAnswers: [undefined, preparedFor(item('v2-tap'), 'fresh')] });
    expect(await tapped(f.view, 'proposed')).toBe('given');
    expect(f.log.filter((l) => l.startsWith('sign:'))).toEqual(['sign:fresh-proposed']);
    expect(f.view.answer).toEqual(preparedFor(item('v2-tap'), 'fresh'));
  });
  const badIds: [string, unknown][] = [
    ['null', null],
    ['offers 5', { offers: 5 }],
    ['offers empty', { offers: {} }],
    ['hash 5', { offers: { proposed: { hash: 5 } } }],
    ['entry a string', { offers: { proposed: 'h' } }],
    ['error barred', { error: 'barred' }],
    ['a rejection', rejects()],
  ];
  it.each(badIds)('the fresh ids are shape-checked before any hash is signed: %s', async (_name, bad) => {
    const f = await opened({ prepareAnswers: [undefined, bad] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.line).toBe(W35);
    expect(f.log.some((l) => l.startsWith('sign:') || l.startsWith('give:'))).toBe(false);
  });
  it('a live answer from the ids ask after start sets live, signs nothing, and draws no refusal line', async () => {
    const f = await opened({ prepareAnswers: [undefined, { error: 'live' }] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.live).toEqual({ at: null });
    expect(f.view.line).toBeNull();
    expect(confirmFace(f.view)).toBe('hidden');
    expect(f.log.some((l) => l.startsWith('sign:'))).toBe(false);
  });
  it('with a session open, no prompt', async () => {
    const f = await opened({ current: SESSION }, 'v2-confirm');
    const before = f.log.length;
    expect(await tapped(f.view, 'option-2')).toBe('given');
    expect(f.log.slice(before)).toEqual(['sign:h-option-2', 'give:option-2']);
    expect(f.calls).toEqual([]);
  });
  it('give gets the signed record: the item, the answer, the key, the session and the signature', async () => {
    const f = await opened({ current: SESSION });
    const give = vi.spyOn(f.deps as any, 'give');
    await tapped(f.view, 'option-1');
    expect(give).toHaveBeenCalledWith({
      item: 'v2-tap',
      answer: preparedFor(item('v2-tap')),
      key: 'option-1',
      session: 's-open',
      signature: 'sig-h-option-1',
    });
  });
});

describe('the guard', () => {
  it('a tap within 600 ms of a face shown does nothing', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    const view = must(openView(answeringState(), 'v2-tap', { key: 'item', from: null }));
    await flush();
    const t = Date.now();
    showFace('a');
    expect(tapOk()).toBe(false);
    await vi.advanceTimersByTimeAsync(599);
    expect(Date.now()).toBe(t + 599);
    expect(await tapped(view, 'proposed')).toBe('ignored');
    expect(f.log).toEqual(['prepareAnswer', 'prepare']);
    await vi.advanceTimersByTimeAsync(1);
    expect(tapOk()).toBe(true);
    expect(await tapped(view, 'proposed')).toBe('given');
    expect(f.log).toContain('start:p1');
  });
  it('the same face again does not restart it; another face does', async () => {
    showFace('a');
    await vi.advanceTimersByTimeAsync(500);
    showFace('a');
    await vi.advanceTimersByTimeAsync(100);
    expect(tapOk()).toBe(true);
    showFace('b');
    expect(tapOk()).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(tapOk()).toBe(true);
  });
  it('no record means the guard is shut (fail closed)', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    const view = must(openView(answeringState(), 'v2-tap', { key: 'item', from: null }));
    await flush();
    expect(tapOk()).toBe(false);
    expect(await tapped(view, 'proposed')).toBe('ignored');
    expect(f.log).toEqual(['prepareAnswer', 'prepare']);
  });
});

describe('nothing happens for a key not offered, a busy view, a given view, a hidden Confirm, or before the asks have come', () => {
  const quiet = (f: { log: string[] }, before: number) => expect(f.log.length).toBe(before);
  it.each(['option-9', '__proto__', 'constructor', 'option-01'])('a key not offered: %s', async (key) => {
    const f = await opened();
    const before = f.log.length;
    expect(await tapped(f.view, key)).toBe('ignored');
    quiet(f, before);
  });
  it('a key the answer holds a hash for but the item does not offer', async () => {
    const f = await opened({ prepareAnswers: [{ offers: { proposed: { hash: 'h' }, 'option-9': { hash: 'x' } } }] });
    const before = f.log.length;
    expect(await tapped(f.view, 'option-9')).toBe('ignored');
    quiet(f, before);
  });
  it('a key preparedFor lacks', async () => {
    const f = await opened({ prepareAnswers: [{ offers: { proposed: { hash: 'h' } } }] });
    const before = f.log.length;
    expect(await tapped(f.view, 'option-1')).toBe('ignored');
    quiet(f, before);
  });
  it('a second tap while the first is in flight', async () => {
    const f = await opened();
    const first = tap(f.view, 'proposed', f.log);
    const before = f.log.length;
    expect(await tapped(f.view, 'proposed')).toBe('ignored');
    quiet(f, before);
    expect(await first.result).toBe('given');
    expect(count(f.log, 'start:p1')).toBe(1);
    expect(count(f.log, 'give:proposed')).toBe(1);
  });
  it('a tap after given, with no lineFor', async () => {
    const f = await opened({ current: SESSION });
    expect(await tapped(f.view, 'proposed')).toBe('given');
    const before = f.log.length;
    expect(await tapped(f.view, 'proposed')).toBe('ignored');
    quiet(f, before);
  });
  it('a tap while lineFor gives a line with confirm false', async () => {
    const f = await opened({ current: SESSION, lineFor: () => ({ line: para('held'), confirm: false }) });
    const before = f.log.length;
    expect(await tapped(f.view, 'proposed')).toBe('ignored');
    quiet(f, before);
  });
  it('a tap while the last refusal line has confirm false', async () => {
    const f = await opened({
      current: SESSION,
      gives: [{ error: 'read-back' }],
      lineForRefusal: () => ({ line: para('blocked'), confirm: false }),
    });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    const before = f.log.length;
    expect(await tapped(f.view, 'proposed')).toBe('ignored');
    quiet(f, before);
  });
  it('a tap while prepareAnswer is unresolved', async () => {
    const f = await opened({ prepareAnswers: [HOLD] });
    expect(f.view.answer).toBe('pending');
    expect(confirmFace(f.view)).toBe('disabled');
    const before = f.log.length;
    expect(await tapped(f.view, 'proposed')).toBe('ignored');
    quiet(f, before);
  });
  it('a tap while prepare is unresolved and no session is open', async () => {
    const f = await opened({ prepares: [HOLD] });
    expect(ready(f.view)).toBe(false);
    expect(confirmFace(f.view)).toBe('disabled');
    const before = f.log.length;
    expect(await tapped(f.view, 'proposed')).toBe('ignored');
    quiet(f, before);
    expect(f.calls).toEqual([]);
  });
  it('an ignored tap changes nothing: the line and the refusal stay', async () => {
    const f = await opened({ starts: [{ error: 'stale' }] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.line).toBe(W36);
    expect(await tapped(f.view, 'option-9')).toBe('ignored');
    expect(f.view.line).toBe(W36);
  });
  it('a tap on a view whose prepared result was never held ignores and asks', async () => {
    const f = await opened({ current: SESSION, prepares: [HOLD] });
    const redraw = vi.fn();
    f.view.redraw = redraw;
    expect(count(f.log, 'prepare')).toBe(0);
    f.setCurrent(null);
    expect(confirmFace(f.view)).toBe('disabled');
    expect(await tapped(f.view, 'proposed')).toBe('ignored');
    expect(count(f.log, 'prepare')).toBe(1);
    expect(redraw).toHaveBeenCalled();
    expect(confirmFace(f.view)).toBe('disabled');
    f.settle('prepare');
    await flush();
    expect(confirmFace(f.view)).toBe('enabled');
  });
});

describe('results become lines', () => {
  const afterGive = (log: string[]) => log.slice(log.indexOf('give:proposed') + 1);

  it('give ok: given, no line, Confirm gone', async () => {
    const f = await opened();
    expect(await tapped(f.view, 'proposed')).toBe('given');
    expect(f.view.line).toBeNull();
    expect(f.view.given).toBe(true);
    expect(confirmFace(f.view)).toBe('hidden');
  });
  it('give ended: W11, the key dropped, prepare again', async () => {
    const f = await opened({ gives: [{ error: 'ended' }] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.line).toBe(W11);
    expect(afterGive(f.log)).toEqual(['drop:ended', 'prepare']);
    expect((f.deps.visitKey as any).current()).toBeNull();
    expect(f.view.given).toBe(false);
    await flush();
    expect(confirmFace(f.view)).toBe('enabled');
  });
  it.each([true, false])('give live (with lineForRefusal: %s): W30 at once, no hook, no fresh ids', async (hook) => {
    const spy = vi.fn(() => ({ line: para('x'), confirm: true }));
    const f = await opened({ current: SESSION, gives: [{ error: 'live' }], ...(hook ? { lineForRefusal: spy } : {}) });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.live).toEqual({ at: null });
    expect(f.view.line).toBeNull();
    expect(f.view.refusal).toBeNull();
    expect(confirmFace(f.view)).toBe('hidden');
    expect(spy).not.toHaveBeenCalled();
    await advance(1000);
    expect(afterGive(f.log)).toEqual([]);
  });
  it.each(['used', 'answer-signature', 'guard'])('give %s with no hook: W35 and fresh ids at once', async (error) => {
    const f = await opened({ current: SESSION, gives: [{ error }] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.line).toBe(W35);
    expect(afterGive(f.log)).toEqual(['prepareAnswer']);
    expect(f.view.answer).toEqual(preparedFor(item('v2-tap'), 'h2'));
    expect(confirmFace(f.view)).toBe('enabled');
  });
  it('give read-back with a hook line that withholds Confirm', async () => {
    const spy = vi.fn(() => ({ line: para('blocked'), confirm: false }));
    const f = await opened({ current: SESSION, gives: [{ error: 'read-back' }], lineForRefusal: spy });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.line).toBeNull();
    expect(f.view.refusal!.line.textContent).toBe('blocked');
    expect(spy).toHaveBeenCalledWith('v2-tap', 'read-back');
    expect(confirmFace(f.view)).toBe('hidden');
  });
  it.each([
    ['throws', () => { throw new Error('x'); }],
    ['gives a string', () => 'x'],
    ['gives a line without confirm', () => ({ line: para('x') })],
  ])('give used with a hook that %s: W35', async (_n, hook) => {
    const f = await opened({ current: SESSION, gives: [{ error: 'used' }], lineForRefusal: hook as any });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.line).toBe(W35);
    expect(f.view.refusal).toBeNull();
  });
  it.each([
    ['rejects', rejects()],
    ['gives a number', 5],
    ['gives an object with neither', {}],
  ])('give %s: W35, fresh ids, the hook not called', async (_n, entry) => {
    const spy = vi.fn(() => null);
    const f = await opened({ current: SESSION, gives: [entry], lineForRefusal: spy });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.line).toBe(W35);
    expect(spy).not.toHaveBeenCalled();
    expect(afterGive(f.log)).toEqual(['prepareAnswer']);
  });
  it('sign rejects: W35, give not called', async () => {
    const f = await opened({ current: SESSION, signs: [rejects()] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.line).toBe(W35);
    expect(f.log.some((l) => l.startsWith('give:'))).toBe(false);
  });
  it('sign gives something that is not a string: W35, give not called', async () => {
    const f = await opened({ current: SESSION, signs: [5] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.line).toBe(W35);
    expect(f.log.some((l) => l.startsWith('give:'))).toBe(false);
  });
  it.each(['stale', 'mode', 'guard'])('start %s: W36, nothing signed, prepare again', async (error) => {
    const f = await opened({ starts: [{ error }] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.line).toBe(W36);
    expect(f.log.some((l) => l.startsWith('sign:') || l.startsWith('give:'))).toBe(false);
    expect(f.log.slice(f.log.indexOf('start:p1') + 1)).toEqual(['prepare']);
  });
  it('start rejects: W35, prepare again', async () => {
    const f = await opened({ starts: [rejects()] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.line).toBe(W35);
    expect(f.log.slice(f.log.indexOf('start:p1') + 1)).toEqual(['prepare']);
  });
  it('start throws at once: refused, W36, never a rejection', async () => {
    const f = await opened({ starts: [throwsAtOnce()] });
    const pending = tapped(f.view, 'proposed');
    await expect(pending).resolves.toBe('refused');
    expect(f.view.line).toBe(W36);
    expect(f.view.busy).toBe(false);
    expect(f.log.some((l) => l.startsWith('sign:'))).toBe(false);
  });
  it('current() throws at the tap: refused, W35, start not called', async () => {
    const f = await opened();
    f.setCurrent(() => {
      throw new Error('broke');
    });
    const pending = tapped(f.view, 'proposed');
    await expect(pending).resolves.toBe('refused');
    expect(f.view.line).toBe(W35);
    expect(f.view.busy).toBe(false);
    expect(f.log.some((l) => l.startsWith('start:'))).toBe(false);
  });
  it('start dismissed: no line, nothing signed, prepare again', async () => {
    const f = await opened({ starts: [{ error: 'dismissed' }] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.line).toBeNull();
    expect(f.log.some((l) => l.startsWith('sign:'))).toBe(false);
    expect(f.log.slice(f.log.indexOf('start:p1') + 1)).toEqual(['prepare']);
  });
  it('the open\'s prepare refused with an error: W36, not ready, no second prepare until a new view opens', async () => {
    const f = await opened({ prepares: [{ error: 'guard' }] });
    expect(f.view.line).toBe(W36);
    expect(ready(f.view)).toBe(false);
    await advance(3_600_000);
    expect(count(f.log, 'prepare')).toBe(1);
    const other = must(openView(f.state, 'v2-confirm', { key: 'item', from: null }));
    await flush();
    expect(other).not.toBe(f.view);
    expect(count(f.log, 'prepare')).toBe(2);
  });
  it('a refused prepare is not retried by flips, answeringChanged or an ignored tap until a new view opens', async () => {
    const f = await opened({ prepares: [{ error: 'guard' }] });
    expect(count(f.log, 'prepare')).toBe(1);
    for (let i = 0; i < 3; i++) {
      setVisibility('hidden');
      setVisibility('visible');
    }
    await flush();
    answeringChanged();
    expect(await tapped(f.view, 'proposed')).toBe('ignored');
    await flush();
    expect(count(f.log, 'prepare')).toBe(1);
  });
  it('a renewal refused after his answer is recorded draws nothing on the recorded card', async () => {
    const f = await opened({ prepares: [undefined, HOLD] });
    await advance(479_400);
    expect(Date.now()).toBe(T0MS + 480_000);
    expect(count(f.log, 'prepare')).toBe(2);
    expect(await tapped(f.view, 'proposed')).toBe('given');
    f.settle('prepare', { error: 'mode' });
    await flush();
    expect(f.view.line).toBeNull();
    expect(f.view.given).toBe(true);
    await advance(3_600_000);
    expect(count(f.log, 'prepare')).toBe(2);
  });
  it('a renewal refused while his tap is in flight leaves no line on the recorded card', async () => {
    const f = await opened({ prepares: [undefined, HOLD], prepareAnswers: [undefined, HOLD] });
    await advance(479_400);
    expect(count(f.log, 'prepare')).toBe(2);
    const pending = tapped(f.view, 'proposed');
    while (count(f.log, 'prepareAnswer') < 2) await new Promise((r) => setImmediate(r));
    expect(f.view.busy).toBe(true);
    f.settle('prepare', { error: 'mode' });
    await flush();
    expect(f.view.line).toBeNull();
    f.settle('prepareAnswer');
    expect(await pending).toBe('given');
    expect(f.view.line).toBeNull();
  });
  it('a refusal after his answer still counts for the holder: with the session ended it asks no more', async () => {
    const f = await opened({ prepares: [undefined, HOLD] });
    await advance(479_400);
    expect(await tapped(f.view, 'proposed')).toBe('given');
    f.settle('prepare', { error: 'mode' });
    await flush();
    f.setCurrent(null);
    answeringChanged();
    setVisibility('hidden');
    setVisibility('visible');
    await advance(3_600_000);
    expect(count(f.log, 'prepare')).toBe(2);
  });
  it('a refusal for a view he has left does not mark the new view, which asks as usual', async () => {
    const f = await opened({ prepares: [HOLD] });
    const b = must(openView(f.state, 'v2-confirm', { key: 'item', from: null }));
    await flush();
    expect(count(f.log, 'prepare')).toBe(1);
    f.settle('prepare', { error: 'guard' });
    await flush();
    expect(b.line).toBeNull();
    expect(count(f.log, 'prepare')).toBe(2);
    expect(ready(b)).toBe(true);
    expect(confirmFace(b)).toBe('enabled');
  });
  it('the open\'s prepare rejects: W36, not ready', async () => {
    const f = await opened({ prepares: [rejects()] });
    expect(f.view.line).toBe(W36);
    expect(ready(f.view)).toBe(false);
  });
  it.each([
    ['session', { error: 'session' }],
    ['barred', { error: 'barred' }],
    ['offers 5', { offers: 5 }],
    ['a rejection', rejects()],
  ])('the open\'s ids refused (%s): W36, not ready, Confirm disabled', async (_n, entry) => {
    const f = await opened({ prepareAnswers: [entry] });
    expect(f.view.line).toBe(W36);
    expect(ready(f.view)).toBe(false);
    expect(confirmFace(f.view)).toBe('disabled');
  });
  it('the open\'s ids say live: W30\'s form with no time, no line', async () => {
    const f = await opened({ prepareAnswers: [{ error: 'live' }] });
    expect(f.view.live).toEqual({ at: null });
    expect(f.view.line).toBeNull();
    expect(confirmFace(f.view)).toBe('hidden');
  });
  it('after a refusal a later tap can try again, and clears the line', async () => {
    const a = await opened({ starts: [{ error: 'stale' }] });
    expect(await tapped(a.view, 'proposed')).toBe('refused');
    await flush();
    expect(await tapped(a.view, 'proposed')).toBe('given');
    expect(a.view.line).toBeNull();
    resetCardState();
    const b = await opened({ current: SESSION, gives: [{ error: 'used' }] });
    expect(await tapped(b.view, 'proposed')).toBe('refused');
    expect(b.view.line).toBe(W35);
    expect(await tapped(b.view, 'proposed')).toBe('given');
    expect(b.view.line).toBeNull();
    resetCardState();
    const c = await opened({ current: SESSION, signs: [rejects()] });
    expect(await tapped(c.view, 'proposed')).toBe('refused');
    expect(await tapped(c.view, 'proposed')).toBe('given');
    expect(c.view.line).toBeNull();
  });
});

describe('a live answer from give draws W30 at once: no fresh ids, no refusal hook, no line', () => {
  it('a retry of his own answer included', async () => {
    const calls: string[] = [];
    const hook = (_item: string, error: string) => {
      calls.push(error);
      return null;
    };
    const f = await opened({ current: SESSION, gives: [{ error: 'used' }, { error: 'live' }], lineForRefusal: hook });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(calls).toEqual(['used']);
    const before = f.log.length;
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.view.live).toEqual({ at: null });
    expect(f.view.line).toBeNull();
    expect(f.view.refusal).toBeNull();
    expect(confirmFace(f.view)).toBe('hidden');
    expect(calls).toEqual(['used']);
    await advance(1000);
    expect(f.log.slice(before).filter((l) => l === 'prepareAnswer')).toEqual([]);
  });
});

describe('the prepared holder', () => {
  it('an ended session: the card drops the key and prepares again (W11\'s "Confirm again")', async () => {
    const f = await opened({ gives: [{ error: 'ended' }] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    await flush();
    const before = f.log.indexOf('give:proposed') + 1;
    const second = tap(f.view, 'proposed', f.log);
    expect(f.calls).toEqual([{ method: 'get', sync: true }, { method: 'get', sync: true }]);
    expect(second.atReturn.slice(before)).toEqual(['drop:ended', 'prepare', 'start:p2']);
    expect(await second.result).toBe('given');
    expect(f.log.slice(before)).toEqual(['drop:ended', 'prepare', 'start:p2', 'prepareAnswer', 'sign:h3-proposed', 'give:proposed']);
    expect(f.view.line).toBeNull();
  });
  it('a refused start prepares again, and no prepared result is passed to start twice', async () => {
    const f = await opened({ starts: [{ error: 'stale' }] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    expect(f.log.slice(f.log.indexOf('start:p1') + 1)).toEqual(['prepare']);
    await flush();
    const second = tap(f.view, 'proposed', f.log);
    expect(second.atReturn[second.atReturn.length - 1]).toBe('start:p2');
    expect(await second.result).toBe('given');
    expect(count(f.log, 'start:p1')).toBe(1);
  });
  it('the holder renews a prepared result before it ages out', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    const view = must(openView(answeringState(), 'v2-tap', { key: 'item', from: null }));
    await flush();
    await advance(479_999);
    expect(count(f.log, 'prepare')).toBe(1);
    await advance(1);
    expect(count(f.log, 'prepare')).toBe(2);
    showFace('face');
    await advance(600);
    const t = tap(view, 'proposed', f.log);
    expect(t.atReturn[t.atReturn.length - 1]).toBe('start:p2');
    expect(await t.result).toBe('given');
  });
  it('an aged result is never passed to start: the tap reads the holder synchronously', async () => {
    const f = await fakeDeps({ prepares: [undefined, HOLD] });
    useAnswering(f.deps);
    const view = must(openView(answeringState(), 'v2-tap', { key: 'item', from: null }));
    await flush();
    showFace('face');
    await advance(480_000);
    expect(count(f.log, 'prepare')).toBe(2);
    await advance(60_000);
    expect(Date.now()).toBe(T0MS + 540_000);
    expect(ready(view)).toBe(false);
    expect(confirmFace(view)).toBe('disabled');
    const before = f.log.length;
    expect(await tapped(view, 'proposed')).toBe('ignored');
    expect(f.log.length).toBe(before);
    expect(f.calls).toEqual([]);
    f.settle('prepare');
    await flush();
    expect(ready(view)).toBe(true);
    const t = tap(view, 'proposed', f.log);
    expect(t.atReturn[t.atReturn.length - 1]).toBe('start:p2');
    await t.result;
  });
  it('takePrepared gives a held result once while it is under the margin, else null', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    openView(answeringState(), 'v2-tap', { key: 'item', from: null });
    await flush();
    await advance(539_999);
    const first = takePrepared();
    expect(first).toEqual({ tag: expect.stringMatching(/^p\d$/) });
    expect(takePrepared()).toBeNull();
  });
  it('a hidden page does not renew: hidden at the renew age means no prepare', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    openView(answeringState(), 'v2-tap', { key: 'item', from: null });
    await flush();
    expect(count(f.log, 'prepare')).toBe(1);
    await advance(1000);
    setVisibility('hidden');
    await advance(3_600_000);
    expect(count(f.log, 'prepare')).toBe(1);
  });
  it('becoming visible with a view open prepares once', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    const state = answeringState();
    openView(state, 'v2-tap', { key: 'item', from: null });
    await flush();
    await advance(1000);
    setVisibility('hidden');
    await advance(599_000);
    expect(Date.now()).toBe(T0MS + 600_000);
    setVisibility('visible');
    await flush();
    expect(count(f.log, 'prepare')).toBe(2);
    await advance(1);
    setVisibility('hidden');
    setVisibility('visible');
    await flush();
    expect(count(f.log, 'prepare')).toBe(2);
    resetCardState();
    useAnswering(f.deps);
    setVisibility('hidden');
    await advance(1_000_000);
    setVisibility('visible');
    await flush();
    expect(count(f.log, 'prepare')).toBe(2);
  });
  it('a hidden page asks nothing, whoever calls: a tap that is ignored does not ask either', async () => {
    const f = await opened({ current: SESSION });
    f.setCurrent(null);
    setVisibility('hidden');
    expect(await tapped(f.view, 'proposed')).toBe('ignored');
    expect(count(f.log, 'prepare')).toBe(0);
  });
  it('a page left open and visible on one card makes at most 8 begin calls an hour', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    openView(answeringState(), 'v2-tap', { key: 'item', from: null });
    await flush();
    await advance(3_599_999);
    expect(count(f.log, 'prepare')).toBe(8);
  });
  it('the same with the page hidden and shown every minute', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    openView(answeringState(), 'v2-tap', { key: 'item', from: null });
    await flush();
    for (let i = 0; i < 59; i++) {
      await advance(60_000);
      setVisibility('hidden');
      setVisibility('visible');
      await flush();
    }
    await advance(59_999);
    expect(Date.now()).toBe(T0MS + 3_599_999);
    expect(count(f.log, 'prepare')).toBeGreaterThanOrEqual(7);
    expect(count(f.log, 'prepare')).toBeLessThanOrEqual(8);
  });
  it('the listener is added once per plug and removed on unplug and on reset', async () => {
    const f = await fakeDeps();
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const adds = () => add.mock.calls.filter((c) => c[0] === 'visibilitychange').length;
    const removes = () => remove.mock.calls.filter((c) => c[0] === 'visibilitychange').length;
    useAnswering(f.deps);
    useAnswering(f.deps);
    expect(adds()).toBe(1);
    openView(answeringState(), 'v2-tap', { key: 'item', from: null });
    await flush();
    setVisibility('hidden');
    await advance(600_000);
    setVisibility('visible');
    await flush();
    expect(count(f.log, 'prepare')).toBe(2);
    useAnswering(null);
    expect(removes()).toBe(1);
    setVisibility('hidden');
    await advance(600_000);
    setVisibility('visible');
    await flush();
    expect(count(f.log, 'prepare')).toBe(2);
    useAnswering(f.deps);
    expect(adds()).toBe(2);
    resetCardState();
    expect(removes()).toBe(2);
  });
  it('preparedMaxMs that is not a finite number above two margins means nothing is ever held (fail closed)', async () => {
    for (const bad of [0, 120_000, NaN, Infinity, '600000', undefined]) {
      resetCardState();
      const f = await fakeDeps();
      useAnswering({ ...f.deps, preparedMaxMs: bad } as any);
      const view = must(openView(answeringState(), 'v2-tap', { key: 'item', from: null }));
      await flush();
      expect(count(f.log, 'prepare')).toBe(0);
      expect(ready(view)).toBe(false);
      expect(takePrepared()).toBeNull();
    }
  });
  it('a prepare result with its own error is not held', async () => {
    const f = await opened({ prepares: [{ error: 'guard' }] });
    expect(takePrepared()).toBeNull();
    expect(f.view.line).toBe(W36);
  });
  it('the holder redraws the open view when a result comes', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    const view = must(openView(answeringState(), 'v2-tap', { key: 'item', from: null }));
    const redraw = vi.fn();
    view.redraw = redraw;
    await flush();
    expect(redraw).toHaveBeenCalled();
  });
});

describe('who decides Confirm', () => {
  it('lineFor with confirm true after a given answer shows Confirm again and asks fresh ids (B8)', async () => {
    const f = await opened({ current: SESSION, prepareAnswers: [undefined, HOLD] });
    expect(await tapped(f.view, 'proposed')).toBe('given');
    expect(confirmFace(f.view)).toBe('hidden');
    f.setLineFor(() => ({ line: para('undone'), confirm: true }));
    const before = f.log.length;
    answeringChanged();
    expect(f.log.slice(before)).toEqual(['prepareAnswer']);
    expect(confirmFace(f.view)).toBe('disabled');
    answeringChanged();
    expect(count(f.log, 'prepareAnswer')).toBe(2);
    f.settle('prepareAnswer');
    await flush();
    expect(f.view.given).toBe(false);
    expect(confirmFace(f.view)).toBe('enabled');
    const after = f.log.length;
    expect(await tapped(f.view, 'proposed')).toBe('given');
    expect(f.log.slice(after)).toEqual(['sign:h2-proposed', 'give:proposed']);
  });
  it('a given view whose lineFor switches to confirm true stays disabled until fresh ids come, and a tap signs nothing', async () => {
    const f = await opened({ current: SESSION });
    expect(await tapped(f.view, 'proposed')).toBe('given');
    const before = f.log.length;
    f.setLineFor(() => ({ line: para('undone'), confirm: true }));
    expect(confirmFace(f.view)).toBe('disabled');
    expect(await tapped(f.view, 'proposed')).toBe('ignored');
    expect(f.log.length).toBe(before);
  });
  it('lineFor with confirm false withholds Confirm, also on a view opened afresh during a hold', async () => {
    const f = await opened({ current: SESSION, lineFor: () => ({ line: para('held'), confirm: false }) });
    expect(confirmFace(f.view)).toBe('hidden');
    openView(f.state, 'v2-confirm', { key: 'item', from: null });
    const again = must(openView(f.state, 'v2-tap', { key: 'item', from: null }));
    expect(again).not.toBe(f.view);
    await flush();
    expect(confirmFace(again)).toBe('hidden');
    expect(await tapped(again, 'proposed')).toBe('ignored');
    expect(f.log.some((l) => l.startsWith('sign:') || l.startsWith('give:') || l.startsWith('start:'))).toBe(false);
  });
  it('lineFor with confirm true shows Confirm; a lineFor that throws or gives a non-line counts as no line', async () => {
    const f = await opened({ current: SESSION, lineFor: () => ({ line: para('x'), confirm: true }) });
    expect(confirmFace(f.view)).toBe('enabled');
    for (const bad of [() => { throw new Error('x'); }, () => 'x', () => ({ line: para('x'), confirm: 'yes' }), () => null]) {
      f.setLineFor(bad as any);
      expect(confirmFace(f.view)).toBe('enabled');
    }
    f.setLineFor(undefined);
    expect(confirmFace(f.view)).toBe('enabled');
  });
  it('live hides Confirm whatever lineFor says', async () => {
    const f = await opened({ current: SESSION, lineFor: () => ({ line: para('x'), confirm: true }) });
    f.view.live = { at: null };
    expect(confirmFace(f.view)).toBe('hidden');
  });
  it('enabled needs a selection and no busy flag', async () => {
    const f = await opened({ current: SESSION });
    f.view.selected = null;
    expect(confirmFace(f.view)).toBe('disabled');
    f.view.selected = 'proposed';
    f.view.busy = true;
    expect(confirmFace(f.view)).toBe('disabled');
  });
  it('answeringChanged never throws, with no plug or a lineFor that throws', async () => {
    expect(() => answeringChanged()).not.toThrow();
    const f = await opened({
      current: SESSION,
      lineFor: () => {
        throw new Error('x');
      },
    });
    expect(() => answeringChanged()).not.toThrow();
    expect(f.view.redraw).toBeNull();
  });
  it('answeringChanged calls holdPrepared, then redraw', async () => {
    const f = await opened({ current: SESSION });
    const redraw = vi.fn();
    f.view.redraw = redraw;
    f.setCurrent(null);
    answeringChanged();
    expect(count(f.log, 'prepare')).toBe(1);
    expect(redraw).toHaveBeenCalledTimes(1);
  });
});

describe('modeOf and sessionLine, on a fixed day', () => {
  it('no session line with the check on and no session', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    expect(modeOf(answeringState())).toBe('on');
    expect(sessionLine(answeringState(), new Date())).toBeNull();
  });
  it('W4 on, with a session open, the same day', async () => {
    const f = await fakeDeps({ current: { session: 's', mode: 'on', until: UNTIL } });
    useAnswering(f.deps);
    expect(sessionLine(answeringState(), new Date())).toBe('Answering is open until 10:30. No Face ID check is asked.');
  });
  it('W4 on, with the clock the evening before: the day shows', async () => {
    const f = await fakeDeps({ current: { session: 's', mode: 'on', until: UNTIL } });
    useAnswering(f.deps);
    expect(sessionLine(answeringState(), new Date('2026-12-02T10:00:00Z'))).toBe(
      'Answering is open until 3 Dec 2026, 10:30. No Face ID check is asked.',
    );
  });
  it('W4 off when the mode is off', async () => {
    const f = await fakeDeps();
    useAnswering(f.deps);
    const off = answeringState({ answering: { ...ANSWERING_ON, mode: 'off' } });
    expect(modeOf(off)).toBe('off');
    expect(sessionLine(off, new Date())).toBe('The Face ID check is off: no Face ID check is asked.');
  });
  it('a session\'s own mode wins over the state\'s', async () => {
    const f = await fakeDeps({ current: { session: 's', mode: 'off', until: UNTIL } });
    useAnswering(f.deps);
    expect(modeOf(answeringState())).toBe('off');
    expect(sessionLine(answeringState(), new Date())).toBe('The Face ID check is off: no Face ID check is asked.');
  });
  it('with nothing plugged the state decides', () => {
    expect(modeOf(answeringState())).toBe('on');
    expect(modeOf(answeringState({ answering: null }))).toBe('off');
    expect(modeOf({} as any)).toBe('off');
  });
});

describe('a spent tap clears the refusal mark (step 4b)', () => {
  /** Opens, lets the held result age to the renewal, and leaves that renewal pending. */
  const renewing = async (o: FakeOpts) => {
    const f = await opened({ prepares: [undefined, HOLD], ...o });
    await advance(479_400);
    expect(count(f.log, 'prepare')).toBe(2);
    return f;
  };
  it('PE: a renewal refused while his tap is in flight, then give ended: the next ask follows and Confirm follows it', async () => {
    const f = await renewing({ gives: [{ error: 'ended' }] });
    const t = tap(f.view, 'proposed');
    f.settle('prepare', { error: 'mode' });
    expect(await t.result).toBe('refused');
    await flush();
    expect(f.view.line).toBe(W11);
    expect(count(f.log, 'prepare')).toBe(3);
    expect(ready(f.view)).toBe(true);
    expect(confirmFace(f.view)).toBe('enabled');
  });
  it('PD: the same with start dismissed: no line, and the next ask follows', async () => {
    const f = await renewing({ starts: [{ error: 'dismissed' }] });
    const t = tap(f.view, 'proposed');
    f.settle('prepare', { error: 'mode' });
    expect(await t.result).toBe('refused');
    await flush();
    expect(f.view.line).toBeNull();
    expect(count(f.log, 'prepare')).toBe(3);
    expect(ready(f.view)).toBe(true);
    expect(confirmFace(f.view)).toBe('enabled');
  });
  it('PU: a refusal on a recorded view, the session ends, then he taps Undo: the next ask follows', async () => {
    const f = await renewing({});
    expect(await tapped(f.view, 'proposed')).toBe('given');
    f.settle('prepare', { error: 'mode' });
    await flush();
    f.setCurrent(null);
    answeringChanged();
    await flush();
    expect(count(f.log, 'prepare')).toBe(2);
    f.setLineFor(() => ({ line: para('undone'), confirm: true }));
    answeringChanged();
    await flush();
    await flush();
    expect(count(f.log, 'prepare')).toBe(3);
    expect(ready(f.view)).toBe(true);
    expect(confirmFace(f.view)).toBe('enabled');
  });
  it('the Undo clears the mark once: later passes and redraws do not retry a refused prepare', async () => {
    const refusals = Array.from({ length: 12 }, () => ({ error: 'mode' }));
    const f = await renewing({
      prepares: [undefined, HOLD, ...refusals],
      prepareAnswers: [undefined, undefined, ...Array.from({ length: 12 }, () => ({ error: 'guard' }))],
    });
    expect(await tapped(f.view, 'proposed')).toBe('given');
    f.settle('prepare', { error: 'mode' });
    await flush();
    f.setCurrent(null);
    answeringChanged();
    f.setLineFor(() => ({ line: para('undone'), confirm: true }));
    answeringChanged();
    await flush();
    await flush();
    const after = count(f.log, 'prepare');
    expect(after).toBe(3);
    for (let i = 0; i < 3; i++) {
      answeringChanged();
      await flush();
    }
    for (let i = 0; i < 2; i++) {
      must(openView(f.state, 'v2-tap', { key: 'item', from: null }));
      await flush();
    }
    expect(count(f.log, 'prepare')).toBe(after);
    must(openView(f.state, 'v2-confirm', { key: 'item', from: null }));
    await flush();
    expect(count(f.log, 'prepare')).toBe(after + 1);
  });
  it('other spends keep the mark: a renewal refused in flight, then start gives guard, asks nothing more', async () => {
    const f = await renewing({ starts: [{ error: 'guard' }] });
    const t = tap(f.view, 'proposed');
    f.settle('prepare', { error: 'mode' });
    expect(await t.result).toBe('refused');
    await flush();
    expect(f.view.line).toBe(W36);
    await advance(3_600_000);
    expect(count(f.log, 'prepare')).toBe(2);
  });
  it('the other order, chosen: give ended first, then the renewal is refused: marked, W36, no further ask', async () => {
    const f = await renewing({ gives: [{ error: 'ended' }] });
    expect(await tapped(f.view, 'proposed')).toBe('refused');
    await flush();
    expect(count(f.log, 'prepare')).toBe(2);
    f.settle('prepare', { error: 'mode' });
    await flush();
    expect(f.view.line).toBe(W36);
    expect(confirmFace(f.view)).toBe('disabled');
    await advance(3_600_000);
    expect(count(f.log, 'prepare')).toBe(2);
    must(openView(f.state, 'v2-confirm', { key: 'item', from: null }));
    await flush();
    expect(count(f.log, 'prepare')).toBe(3);
  });
  it('kept: a refusal with no tap in between is not retried until a new view opens', async () => {
    const f = await opened({ prepares: [{ error: 'guard' }] });
    expect(count(f.log, 'prepare')).toBe(1);
    setVisibility('hidden');
    setVisibility('visible');
    answeringChanged();
    await advance(3_600_000);
    expect(count(f.log, 'prepare')).toBe(1);
    must(openView(f.state, 'v2-confirm', { key: 'item', from: null }));
    await flush();
    expect(count(f.log, 'prepare')).toBe(2);
  });
});

import { cardLineOf } from '../public/app/view-confirm.js';

describe('cardLineOf gives the later piece\'s line, validated', () => {
  it('a CardLine comes back as it is', async () => {
    const line = { line: document.createElement('p'), confirm: true };
    const f = await fakeDeps({ lineFor: () => line });
    useAnswering(f.deps);
    expect(cardLineOf('v2-tap')).toBe(line);
  });
  it('anything that is not a CardLine is null', async () => {
    for (const bad of [undefined, null, 'x', { line: 'x', confirm: true }, { line: document.createElement('p'), confirm: 'yes' }, {}]) {
      const f = await fakeDeps({ lineFor: () => bad });
      useAnswering(f.deps);
      expect(cardLineOf('v2-tap')).toBeNull();
    }
  });
  it('a lineFor that throws is null, and nothing throws', async () => {
    const f = await fakeDeps({
      lineFor: () => {
        throw new Error('broke');
      },
    });
    useAnswering(f.deps);
    expect(cardLineOf('v2-tap')).toBeNull();
  });
  it('with no plug, or a plug with no lineFor, it is null', async () => {
    resetCardState();
    expect(cardLineOf('v2-tap')).toBeNull();
    const f = await fakeDeps();
    useAnswering(f.deps);
    expect(cardLineOf('v2-tap')).toBeNull();
  });
});
