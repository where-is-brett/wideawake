// @vitest-environment happy-dom
// With the page slots empty (the build with no slot filled), the page loads none of the answering modules.
import { h } from '../public/app/h.js';
import { exampleDisplay } from '../../format/example-display.ts';

const loaded = vi.hoisted(() => ({ answer: false, answers: false }));
vi.mock('../public/app/slots/register.js', () => ({ slot: {} }));
vi.mock('../public/app/slots/card.js', () => ({ slot: {} }));
vi.mock('../public/app/slots/session.js', () => ({ slot: {} }));
vi.mock('../public/app/slots/hold.js', () => ({ slot: {} }));
vi.mock('../public/app/slots/answers.js', () => ({ slot: {} }));
vi.mock('../public/app/slots/switch.js', () => ({ slot: {} }));
vi.mock('../public/app/slots/undo.js', () => ({ slot: {} }));
// Each factory runs only if some module imports it.
vi.mock('../public/app/answer.js', () => {
  loaded.answer = true;
  return {};
});
vi.mock('../public/app/view-answers.js', () => {
  loaded.answers = true;
  return {};
});

const st = { me: { label: 'Me', owner: true }, chat: true, display: exampleDisplay, receivedAt: '2026-12-02T11:30:00Z', holds: [], previousVisit: null, chats: {} };
const good = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? st : {}) });

describe('the answering modules with every slot empty', () => {
  it('neither answer.js nor view-answers.js is loaded, on Home and on an item', async () => {
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    const { load } = await import('../public/app/router.js');
    for (const hash of ['#/', '#/item/' + exampleDisplay.items[0]!.id]) {
      location.hash = hash;
      await load(good);
    }
    expect(document.getElementById('app')!.textContent).not.toBe('');
    expect(loaded).toEqual({ answer: false, answers: false });
  });
});

// With only the answers slot empty and the hold slot filled, the hold loads answer.js, and answer.js loads
// view-answers.js; both stay inert: nothing registers a card-lines source or a receipt source.
const seen = vi.hoisted(() => ({ answer: 0, answers: 0, cardLines: 0, receipt: 0 }));
describe('the answers slot empty, the hold slot filled', () => {
  it('answer.js and view-answers.js load, and register nothing, on Home and on an item', async () => {
    vi.resetModules();
    vi.doUnmock('../public/app/slots/hold.js');
    vi.doMock('../public/app/answer.js', async (orig) => {
      seen.answer++;
      const m = await orig<typeof import('../public/app/answer.js')>();
      return { ...m, addCardLines: (src: never) => (seen.cardLines++, m.addCardLines(src)) };
    });
    vi.doMock('../public/app/view-answers.js', async (orig) => {
      seen.answers++;
      return await orig<typeof import('../public/app/view-answers.js')>();
    });
    vi.doMock('../public/app/view-confirm.js', async (orig) => {
      const m = await orig<typeof import('../public/app/view-confirm.js')>();
      return { ...m, useReceiptLines: (fn: never) => (seen.receipt++, m.useReceiptLines(fn)) };
    });
    const { answeringState } = await import('./fake-answering.ts');
    const on = answeringState();
    const fetcher = async (url: string) => ({ ok: true, status: 200, json: async () => (url === '/api/state' ? on : {}) });
    // The hold's own asks go through the page's fetch; they get the same in-process answers.
    vi.stubGlobal('fetch', fetcher);
    document.body.replaceChildren(h('main', null));
    document.body.firstElementChild!.id = 'app';
    const { load } = await import('../public/app/router.js');
    for (const hash of ['#/', '#/item/' + on.display.items[0].id]) {
      location.hash = hash;
      await load(fetcher);
    }
    expect(document.getElementById('app')!.textContent).not.toBe('');
    expect({ answer: seen.answer > 0, answers: seen.answers > 0 }).toEqual({ answer: true, answers: true });
    expect({ receipt: seen.receipt }).toEqual({ receipt: 0 });
    // The card-lines check is an order probe: keepState calls the module-local addCardLines, past the wrapper, so a
    // sentinel source added now gives its own line for an item that has a receipt only if the answers module's own
    // source was not added before it, but at keepState, after the sentinel.
    const { addCardLines, keepState } = await import('../public/app/answer.js');
    const { cardLineOf } = await import('../public/app/view-confirm.js');
    const item = on.display.items[0].id;
    const sentinel = { line: h('p', null, 'the sentinel'), confirm: true };
    addCardLines({ lineFor: (i: string) => (i === item ? sentinel : null) });
    keepState(
      answeringState({
        yourAnswers: [
          { id: 'probe-answer', item, kind: 'tap', choice: 'proposed', text: 't', day: '2026-12-03', at: '2026-12-03T10:00:00.000Z', sessionFrom: null, receipt: { state: 'landed', commit: 'abc1234', reason: null, at: '2026-12-03T10:05:00.000Z' } },
        ],
      }),
    );
    expect(cardLineOf(item)).toBe(sentinel);
    vi.unstubAllGlobals();
  });
});
