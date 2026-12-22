import { validateDisplay } from './display.ts';
import * as displayModule from './display.ts';
import { exampleDisplay } from './example-display.ts';
import { exampleDisplayV2 } from './example-display-v2.ts';

const v2 = (): any => structuredClone(exampleDisplayV2);

const entry = (over: Record<string, unknown> = {}): any => ({
  id: 'b#t1',
  group: null,
  text: 'Q?',
  day: '2026-12-15',
  replaces: null,
  replacedBy: 'b#t2',
  ...over,
});

// A display holding the chain b#t1 -> item b#t2.
function chain(): any {
  const d = v2();
  d.items[0].id = 'b#t2';
  d.items[0].replaces = 'b#t1';
  d.reworked = [entry()];
  return d;
}

// A display holding the chain b#t1 -> b#t2 (both reworked), head b#t2.
function headReworked(): any {
  const d = v2();
  d.reworked = [entry(), entry({ id: 'b#t2', replaces: 'b#t1', replacedBy: null })];
  return d;
}

function refused(d: any, path: string, words: string) {
  const r = validateDisplay(d);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toBe(`${path}: ${words}`);
}

test('a version 2 display without the new keys is unchanged', () => {
  const r = validateDisplay(v2());
  expect(r.ok).toBe(true);
  if (r.ok) {
    expect(r.display).toEqual(exampleDisplayV2);
    expect('reworked' in r.display).toBe(false);
  }
});

test('accepts a chain X replaced by item Y', () => {
  const r = validateDisplay(chain());
  expect(r.ok).toBe(true);
  if (r.ok) {
    expect(r.display.reworked).toEqual([entry()]);
    expect(r.display.items[0]!.replaces).toBe('b#t1');
  }
});

test('accepts a head that is reworked', () => {
  const r = validateDisplay(headReworked());
  expect(r.ok).toBe(true);
  if (r.ok) expect(r.display.reworked).toHaveLength(2);
});

test('accepts the optional item and vocab keys', () => {
  const d = v2();
  d.vocab.noneOption = 'None of these';
  d.items[0].offersNone = true;
  const r = validateDisplay(d);
  expect(r.ok).toBe(true);
  if (r.ok) {
    expect(r.display.vocab.noneOption).toBe('None of these');
    expect(r.display.items[0]!.offersNone).toBe(true);
  }
});

describe('refuses', () => {
  test('an id in both items and reworked', () => {
    const d = chain();
    d.reworked[0].id = d.items[1].id;
    d.items[0].replaces = d.items[1].id;
    refused(d, 'reworked[0].id', 'duplicate id');
  });
  test('replacedBy naming a missing id', () => {
    const d = chain();
    d.reworked[0].replacedBy = 'b#t77';
    refused(d, 'reworked[0].replacedBy', 'refers to no item or reworked entry');
  });
  test('replacedBy b#t2 while b#t2.replaces is b#t9', () => {
    const d = chain();
    d.items[0].replaces = 'b#t9';
    d.reworked.push(entry({ id: 'b#t9', replacedBy: 'b#t2' }));
    refused(d, 'reworked[0].replacedBy', 'is not mirrored by the replaces of its target');
  });
  test('Item.replaces naming an id not in reworked', () => {
    const d = v2();
    d.items[0].replaces = 'b#t1';
    refused(d, 'items[0].replaces', 'refers to no reworked entry');
  });
  test('replaces not mirrored by the earlier entry replacedBy', () => {
    const d = headReworked();
    d.reworked[0].replacedBy = null;
    refused(d, 'reworked[1].replaces', 'is not mirrored by the replacedBy of the earlier entry');
  });
  test('reworked on a format 1 display', () => {
    const d = structuredClone(exampleDisplay) as any;
    d.reworked = [];
    refused(d, 'reworked', 'unexpected key');
  });
  test('offersNone on a format 1 display', () => {
    const d = structuredClone(exampleDisplay) as any;
    d.items[0].offersNone = true;
    refused(d, 'items[0].offersNone', 'unexpected key');
  });
  test('vocab.noneOption on a format 1 display', () => {
    const d = structuredClone(exampleDisplay) as any;
    d.vocab.noneOption = 'None of these';
    refused(d, 'vocab.noneOption', 'unexpected key');
  });
  test('an item replacing a reworked entry whose replacedBy is null', () => {
    const d = chain();
    d.reworked[0].replacedBy = null;
    refused(d, 'items[0].replaces', 'is not mirrored by the replacedBy of the earlier entry');
  });
  test('an extra key in a reworked entry', () => {
    const d = chain();
    d.reworked[0].extra = 1;
    refused(d, 'reworked[0].extra', 'unexpected key');
  });
  test('offersNone: false', () => {
    const d = v2();
    d.items[0].offersNone = false;
    refused(d, 'items[0].offersNone', 'must be true');
  });
  test('a vocab.noneOption that is not a string', () => {
    const d = v2();
    d.vocab.noneOption = 5;
    refused(d, 'vocab.noneOption', 'must be a string');
  });
  test('a day that is not a real day', () => {
    const d = chain();
    d.reworked[0].day = '2026-02-30';
    refused(d, 'reworked[0].day', 'is not a day on the calendar');
  });
});

describe('chainIds', () => {
  test('lists reworked ids and items with replaces, sorted', () => {
    const chainIds = (displayModule as any).chainIds as (d: any) => string[];
    const d = v2();
    d.items[2].id = 'b#t5';
    d.items[2].replaces = 'b#t4';
    d.items[0].id = 'b#t2';
    d.items[0].replaces = 'b#t1';
    d.reworked = [
      entry({ id: 'b#t4', replacedBy: 'b#t5' }),
      entry({ id: 'b#t1', replacedBy: 'b#t2' }),
    ];
    expect(chainIds(d)).toEqual(['b#t1', 'b#t2', 'b#t4', 'b#t5']);
    expect(chainIds(v2())).toEqual([]);
  });
});
