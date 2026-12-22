import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import type { Item } from '../../format/display.ts';
import { TAP_GUARD_MS, answersOn, cardKind, fieldRows, liveAt, offerOf, offers } from '../public/app/model.js';

const answering = { mode: 'on', switchFrom: null, offOffered: false, trustedKey: { fingerprint: 'abcdefghijklmnopqrst', from: '2026-12-01' } };

const on: any = {
  me: { label: 'Me', owner: true },
  chat: false,
  display: exampleDisplayV2,
  receivedAt: '2026-12-02T11:30:00Z',
  holds: [] as string[],
  previousVisit: null,
  chats: {},
  answering,
};

const item = (id: string): Item => exampleDisplayV2.items.find((i) => i.id === id)!;
const edit = (id: string, fn: (it: Item) => Item): Item => fn(structuredClone(item(id)));

const offStates: [string, any][] = [
  ['answering undefined', { ...on, answering: undefined }],
  ['answering null', { ...on, answering: null }],
  ['answering an array', { ...on, answering: [] }],
  ['answering a string', { ...on, answering: 'on' }],
  ['me.owner false', { ...on, me: { label: 'Me', owner: false } }],
  ['me missing', { ...on, me: undefined }],
  ['display null', { ...on, display: null }],
  ['display format 1', { ...on, display: { ...exampleDisplayV2, format: 1 } }],
  ['the state {}', {}],
];

const addTo = (it: Item, name: string, extra: string): Item => {
  let done = false;
  it.fields = it.fields.map((f) => {
    if (!done && f.name === name) {
      done = true;
      return { ...f, text: f.text + extra };
    }
    return f;
  });
  return it;
};

describe('the answering reads', () => {
  it('TAP_GUARD_MS is 600', () => {
    expect(TAP_GUARD_MS).toBe(600);
  });

  describe('answersOn: off for every state that is not the owner\'s, with answering set and a version-2 display', () => {
    for (const [name, st] of offStates) {
      it(`false for ${name}, and never throws`, () => {
        expect(answersOn(st)).toBe(false);
      });
    }
    it('true for the owner with answering and a version-2 display', () => {
      expect(answersOn(on)).toBe(true);
    });
  });

  describe('cardKind by kind', () => {
    it('with on, by the by field', () => {
      expect(cardKind(item('v2-confirm'), on)).toBe('confirm');
      expect(cardKind(item('v2-tap'), on)).toBe('tap');
      expect(cardKind(item('v2-session'), on)).toBe('session');
      expect(cardKind(item('v2-bare'), on)).toBe('session');
      expect(cardKind(item('v2-check'), on)).toBe('session');
    });
    for (const [name, st] of offStates) {
      it(`session for all five with ${name}`, () => {
        for (const id of ['v2-confirm', 'v2-tap', 'v2-session', 'v2-bare', 'v2-check']) {
          expect(cardKind(item(id), st)).toBe('session');
        }
      });
    }
  });

  describe('cardKind: a barred character makes any item session (B3)', () => {
    it('a right-to-left override in an option', () => {
      expect(cardKind(addTo(edit('v2-confirm', (i) => i), 'option', '\u202E'), on)).toBe('session');
    });
    it('a variation selector in an option', () => {
      expect(cardKind(addTo(edit('v2-confirm', (i) => i), 'option', '\uFE0F'), on)).toBe('session');
    });
    it('a zero-width joiner in the question', () => {
      expect(cardKind(addTo(edit('v2-confirm', (i) => i), 'question', '\u200D'), on)).toBe('session');
    });
    it('a variation selector in a tap item\'s proposal', () => {
      expect(cardKind(addTo(edit('v2-tap', (i) => i), 'proposal', '\uFE0F'), on)).toBe('session');
    });
  });

  describe('liveAt', () => {
    const live = (liveAnswers: unknown) => ({ ...on, liveAnswers });
    it('gives the at of the item, null for another', () => {
      const st = live([{ item: 'v2-tap', at: '2026-12-02T10:00:00Z' }]);
      expect(liveAt(st, 'v2-tap')).toBe('2026-12-02T10:00:00Z');
      expect(liveAt(st, 'v2-confirm')).toBeNull();
    });
    it('null when off', () => {
      expect(liveAt({ ...live([{ item: 'v2-tap', at: '2026-12-02T10:00:00Z' }]), answering: null }, 'v2-tap')).toBeNull();
    });
    for (const [name, v] of [
      ['missing', undefined],
      ['a string', 'x'],
      ['a numeric at', [{ item: 'v2-tap', at: 5 }]],
      ['a null entry', [null]],
      ['a string entry', ['v2-tap']],
    ] as [string, unknown][]) {
      it(`null when liveAnswers is ${name}`, () => {
        expect(liveAt(live(v), 'v2-tap')).toBeNull();
      });
    }
  });

  describe('offers keys each shown answer by its field', () => {
    it('v2-confirm', () => {
      expect(offers(item('v2-confirm'))).toEqual([
        { key: 'proposed', choice: 'proposed', text: 'Green' },
        { key: 'option-1', choice: 'option', text: 'Blue' },
        { key: 'option-2', choice: 'option', text: 'Black' },
        { key: 'option-3', choice: 'option', text: 'Orange' },
      ]);
    });
    it('leaves out an option equal to the proposal, still counting it', () => {
      const changed = edit('v2-confirm', (i) => {
        const opts = ['Green!', 'Blue'];
        i.fields = i.fields.filter((f) => f.name !== 'option');
        const at = i.fields.findIndex((f) => f.name === 'proposal') + 1;
        i.fields.splice(at, 0, ...opts.map((text) => ({ name: 'option' as const, text })));
        return i;
      });
      expect(offers(changed)).toEqual([
        { key: 'proposed', choice: 'proposed', text: 'Green' },
        { key: 'option-2', choice: 'option', text: 'Blue' },
      ]);
    });
    it('no proposed with an empty proposal', () => {
      const changed = edit('v2-confirm', (i) => {
        i.fields = i.fields.map((f) => (f.name === 'proposal' ? { ...f, text: '' } : f));
        return i;
      });
      expect(offers(changed).map((o) => o.key)).toEqual(['option-1', 'option-2', 'option-3']);
    });
  });

  describe('offerOf refuses every key not drawn', () => {
    for (const k of ['option-0', 'option-01', 'option-4', 'Proposed', 'option-1 ', '__proto__', 'constructor', '']) {
      it(`null for ${JSON.stringify(k)}`, () => {
        expect(offerOf(item('v2-confirm'), k)).toBeNull();
      });
    }
    it('finds a drawn key', () => {
      expect(offerOf(item('v2-confirm'), 'option-2')).toEqual({ key: 'option-2', choice: 'option', text: 'Black' });
    });
    it('null for the left-out option\'s key', () => {
      const changed = edit('v2-confirm', (i) => {
        i.fields = i.fields.filter((f) => f.name !== 'option');
        const at = i.fields.findIndex((f) => f.name === 'proposal') + 1;
        i.fields.splice(at, 0, { name: 'option', text: 'Green!' }, { name: 'option', text: 'Blue' });
        return i;
      });
      expect(offerOf(changed, 'option-1')).toBeNull();
      expect(offerOf(changed, 'option-2')).toEqual({ key: 'option-2', choice: 'option', text: 'Blue' });
    });
  });

  describe('fieldRows draws fields only', () => {
    it('the six rows in Part A\'s labels and order, with no waiting row', () => {
      expect(item('v2-confirm').waiting).toBe(2);
      expect(fieldRows(item('v2-confirm'))).toEqual([
        { label: 'Why', text: 'Green reads as go.' },
        { label: 'If otherwise', text: 'Keep the current grey.' },
        { label: 'Meanwhile', text: 'Work continues on the form.' },
        { label: 'Where this sits', text: 'The button is on the last step.' },
        { label: 'What it is for', text: 'To finish the form.' },
        { label: 'Asked', text: 'Asked on 2026-11-28' },
      ]);
      expect(fieldRows(item('v2-confirm')).some((r) => r.label === 'What waits on it')).toBe(false);
    });
  });
  describe('misshapen input never throws', () => {
    const good = item('v2-confirm');
    const bad: [string, any][] = [
      ['a null item', null],
      ['fields not an array', { ...good, fields: 'x' }],
      ['a null field', { ...good, fields: [null, ...good.fields] }],
      ['a field that is a string', { ...good, fields: ['x'] }],
      ['a non-string text in by', { ...good, fields: [{ name: 'by', text: 5 }] }],
      ['a non-string text in the proposal', { ...good, fields: [{ name: 'proposal', text: 5 }, { name: 'option', text: 'Blue' }] }],
      ['a non-string option text', { ...good, fields: [{ name: 'option', text: 5 }] }],
      ['a non-string why text', { ...good, fields: [{ name: 'why', text: 5 }] }],
    ];
    for (const [name, bi] of bad) {
      it(`${name}: session, no offers, no offer, no rows`, () => {
        expect(cardKind(bi, on)).toBe('session');
        expect(offers(bi)).toEqual([]);
        expect(offerOf(bi, 'proposed')).toBeNull();
        expect(fieldRows(bi)).toEqual([]);
      });
    }
  });

  describe('liveAt takes the first entry that is the item\'s', () => {
    const st: any = {
      ...on,
      liveAnswers: [{ item: 'v2-confirm', at: 'A' }, null, { item: 'v2-tap', at: 'B' }, { item: 'v2-tap', at: 'C' }],
    };
    it('gives B for v2-tap', () => {
      expect(liveAt(st, 'v2-tap')).toBe('B');
    });
    it('gives null when the item id is not a string', () => {
      expect(liveAt({ ...on, liveAnswers: [{ at: 'A' }] }, undefined as any)).toBeNull();
    });
  });
});
