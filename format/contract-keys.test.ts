import { base64urlEncode, fingerprint, keyForDay, parseAnswerKey } from './contract.js';
import type { KeyFileEntry } from './contract.js';
import { madeUpKey } from './test-p256.ts';
import { webcryptoSha256 } from '../site/src/passkey.ts';

const FP = 'mzxw6ytboi2dgnrs4v5a';

async function spkiBytes(): Promise<Uint8Array> {
  return (await madeUpKey()).spki;
}
const text = (b: Uint8Array) => base64urlEncode(b);
const withByte = (b: Uint8Array, at: number, v: number) => {
  const c = Uint8Array.from(b);
  c[at] = v;
  return c;
};
const entry = (spki: string, over: Record<string, unknown> = {}) => ({ fingerprint: FP, spki, from: '2026-12-03', until: null, ...over });
const one = (e: unknown) => JSON.stringify([e]);

describe('parseAnswerKey', () => {
  test('one key', async () => {
    const spki = text(await spkiBytes());
    const e = entry(spki);
    expect(parseAnswerKey(one(e))).toEqual(e);
  });

  test('the shape only: a fingerprint that is not the key\'s is still returned', async () => {
    const k = await madeUpKey();
    const spki = text(k.spki);
    const real = await fingerprint(k.spki, webcryptoSha256);
    expect(real).not.toBe(FP);
    expect(parseAnswerKey(one(entry(spki)))).toEqual(entry(spki));
  });

  test('the value returned has exactly the four fields', async () => {
    const spki = text(await spkiBytes());
    const got = parseAnswerKey(one(entry(spki)));
    expect(Object.keys(got as object).sort()).toEqual(['fingerprint', 'from', 'spki', 'until']);
    expect(Array.isArray(got)).toBe(false);
  });

  test('the key shapes that are refused, each built from a real key', async () => {
    const b = await spkiBytes();
    const bad: [string, string][] = [
      ['compressed 0x02', text(withByte(b, 26, 0x02))],
      ['compressed 0x03', text(withByte(b, 26, 0x03))],
      ['hybrid 0x06', text(withByte(b, 26, 0x06))],
      ['hybrid 0x07', text(withByte(b, 26, 0x07))],
      ['first byte 0x00', text(withByte(b, 26, 0x00))],
      ['wrong header (first byte)', text(withByte(b, 0, 0x31))],
      ['wrong header (curve byte)', text(withByte(b, 25, 0x01))],
      ['wrong header (middle)', text(withByte(b, 13, 0x07))],
      ['trailing byte', text(Uint8Array.from([...b, 0]))],
      ['short, 90 bytes', text(b.subarray(0, 90))],
      ['short, 65 bytes', text(b.subarray(26))],
      ['empty', ''],
      ['padding', text(b) + '='],
      ['standard alphabet', text(b).replace(/-/g, '+').replace(/_/g, '/') + '=='],
      ['a space', ' ' + text(b)],
      ['unused low bits set', text(b).slice(0, -1) + 'B'],
    ];
    for (const [name, spki] of bad) expect([name, parseAnswerKey(one(entry(spki)))]).toEqual([name, null]);
  });

  test('anything else is no key', async () => {
    const b = await spkiBytes();
    const spki = text(b);
    const other = text(await spkiBytes());
    const good = entry(spki);
    const cases: [string, unknown][] = [
      ['two entries', JSON.stringify([good, entry(other)])],
      ['the same entry twice', JSON.stringify([good, good])],
      ['a retired entry', one(entry(spki, { until: '2026-12-10' }))],
      ['until a number', one(entry(spki, { until: 0 }))],
      ['until the string null', one(entry(spki, { until: 'null' }))],
      ['an extra key', one({ ...good, note: 'x' })],
      ['a missing spki', one({ fingerprint: FP, from: '2026-12-03', until: null })],
      ['a missing until', one({ fingerprint: FP, spki, from: '2026-12-03' })],
      ['a missing fingerprint', one({ spki, from: '2026-12-03', until: null })],
      ['a missing from', one({ fingerprint: FP, spki, until: null })],
      ['an own __proto__ key', `[{"fingerprint":"${FP}","spki":"${spki}","from":"2026-12-03","until":null,"__proto__":{}}]`],
      ['uppercase fingerprint', one(entry(spki, { fingerprint: FP.toUpperCase() }))],
      ['a short fingerprint', one(entry(spki, { fingerprint: FP.slice(1) }))],
      ['a long fingerprint', one(entry(spki, { fingerprint: FP + 'a' }))],
      ['a fingerprint with 1', one(entry(spki, { fingerprint: FP.slice(1) + '1' }))],
      ['a fingerprint with a newline', one(entry(spki, { fingerprint: FP.slice(1) + '\n' }))],
      ['a fingerprint number', one(entry(spki, { fingerprint: 5 }))],
      ['a spki number', one(entry(spki, { spki: 5 }))],
      ['a spki null', one(entry(spki, { spki: null }))],
      ['a spki array', one(entry(spki, { spki: [spki] }))],
      ['from not real', one(entry(spki, { from: '2026-02-30' }))],
      ['from month 13', one(entry(spki, { from: '2026-13-01' }))],
      ['from day 00', one(entry(spki, { from: '2026-12-00' }))],
      ['from with a time', one(entry(spki, { from: '2026-12-03T00:00:00Z' }))],
      ['from a newline after', one(entry(spki, { from: '2026-12-03\n' }))],
      ['from a number', one(entry(spki, { from: 20261203 }))],
      ['from null', one(entry(spki, { from: null }))],
      ['an empty array', '[]'],
      ['a bare object', JSON.stringify(good)],
      ['an entry that is null', '[null]'],
      ['an entry that is an array', JSON.stringify([[FP, spki, '2026-12-03', null]])],
      ['an entry that is a string', JSON.stringify([spki])],
      ['a bare string', JSON.stringify(spki)],
      ['a bare null', 'null'],
      ['not json', 'not json'],
      ['the empty text', ''],
      ['a truncated value', one(good).slice(0, -1)],
      ['text after the value', one(good) + ' x'],
      ['null', null],
      ['undefined', undefined],
      ['a number', 5],
      ['an array of the entry (not a text)', [good]],
      ['the entry (not a text)', good],
      ['a String object', new String(one(good))],
      ['an array-like object with length 1', JSON.stringify({ length: 1, 0: good })],
      ['a fingerprint in an array', one(entry(spki, { fingerprint: [FP] }))],
      ['a key name holding a comma', `[{"fingerprint,from":"${FP}","spki":"${spki}","until":null}]`],
      ['two key names holding commas', `[{"fingerprint,from":"${FP}","spki,until":"${spki}"}]`],
    ];
    for (const [name, raw] of cases) expect([name, parseAnswerKey(raw)]).toEqual([name, null]);
  });

  test('the days: real days only, on both sides of the boundary', async () => {
    const spki = text(await spkiBytes());
    const ok = ['0001-01-01', '2024-02-29', '2000-02-29', '2026-01-31', '2026-12-31', '9999-12-31'];
    const no = ['2026-02-29', '1900-02-29', '2100-02-29', '2026-04-31', '2026-06-31', '2026-09-31', '2026-11-31', '2026-00-10', '2026-13-10', '2026-12-32', '2026-1-03', '26-12-03', '2026/12/03', '+2026-12-03', ''];
    for (const d of ok) expect([d, parseAnswerKey(one(entry(spki, { from: d })))?.from]).toEqual([d, d]);
    for (const d of no) expect([d, parseAnswerKey(one(entry(spki, { from: d })))]).toEqual([d, null]);
  });

  test('duplicate keys in the text: the last value is the one taken (what JSON.parse gives)', async () => {
    const spki = text(await spkiBytes());
    const other = text(await spkiBytes());
    const head = `"fingerprint":"${FP}","from":"2026-12-03"`;
    expect(parseAnswerKey(`[{${head},"spki":"${spki}","until":"2026-12-10","until":null}]`)).toEqual(entry(spki));
    expect(parseAnswerKey(`[{${head},"spki":"${spki}","until":null,"until":"2026-12-10"}]`)).toBeNull();
    expect(parseAnswerKey(`[{${head},"spki":"${other}","spki":"${spki}","until":null}]`)).toEqual(entry(spki));
    expect(parseAnswerKey(`[{${head},"spki":"${spki}","spki":"x","until":null}]`)).toBeNull();
  });

  test('white space around a good value is fine, and the order of the keys does not matter', async () => {
    const spki = text(await spkiBytes());
    const e = entry(spki);
    expect(parseAnswerKey(` \n${one(e)}\n `)).toEqual(e);
    expect(parseAnswerKey(JSON.stringify([{ until: null, from: e.from, spki, fingerprint: FP }]))).toEqual(e);
  });
});

describe('keyForDay', () => {
  const K = async () => text(await spkiBytes());
  const e = (spki: string, from: string, until: string | null): KeyFileEntry => ({ spki, from, until });

  test('a retired key and a current one', async () => {
    const a = e(await K(), '2026-01-01', '2026-06-01');
    const b = e(await K(), '2026-06-01', null);
    const list = [a, b];
    expect(keyForDay(list, '2026-05-31')).toEqual(a);
    expect(keyForDay(list, '2026-06-01')).toEqual(b);
    expect(keyForDay(list, '2026-06-02')).toEqual(b);
    expect(keyForDay(list, '2099-12-31')).toEqual(b);
    expect(keyForDay(list, '2026-01-01')).toEqual(a);
    expect(keyForDay(list, '2025-12-31')).toBeNull();
    expect(keyForDay([b, a], '2026-05-31')).toEqual(a);
  });

  test('the first and last day of one closed entry, and the days either side', async () => {
    const a = e(await K(), '2026-03-01', '2026-03-05');
    expect(keyForDay([a], '2026-02-28')).toBeNull();
    expect(keyForDay([a], '2026-03-01')).toEqual(a);
    expect(keyForDay([a], '2026-03-04')).toEqual(a);
    expect(keyForDay([a], '2026-03-05')).toBeNull();
    expect(keyForDay([a], '2026-03-06')).toBeNull();
  });

  test('a one-day entry: until the day after from', async () => {
    const a = e(await K(), '2026-02-28', '2026-03-01');
    expect(keyForDay([a], '2026-02-27')).toBeNull();
    expect(keyForDay([a], '2026-02-28')).toEqual(a);
    expect(keyForDay([a], '2026-03-01')).toBeNull();
  });

  test('overlapping days make the whole list no key', async () => {
    const a = e(await K(), '2026-01-01', '2026-06-02');
    const b = e(await K(), '2026-06-01', null);
    for (const d of ['2025-12-31', '2026-01-01', '2026-05-31', '2026-06-01', '2026-06-02', '2026-07-01']) expect([d, keyForDay([a, b], d)]).toEqual([d, null]);
    expect(keyForDay([b, a], '2026-05-31')).toBeNull();
  });

  test('touching entries are not overlapping, and one inside another is', async () => {
    const a = e(await K(), '2026-01-01', '2026-06-01');
    const b = e(await K(), '2026-06-01', '2026-07-01');
    expect(keyForDay([a, b], '2026-06-01')).toEqual(b);
    const inner = e(await K(), '2026-02-01', '2026-03-01');
    expect(keyForDay([a, inner], '2026-02-15')).toBeNull();
    expect(keyForDay([a, inner], '2026-01-15')).toBeNull();
    const open = e(await K(), '2026-01-01', null);
    const early = e(await K(), '2025-01-01', '2026-01-02');
    expect(keyForDay([open, early], '2025-06-01')).toBeNull();
  });

  test('a gap is no key for its days only', async () => {
    const a = e(await K(), '2026-01-01', '2026-06-01');
    const b = e(await K(), '2026-06-05', null);
    const list = [a, b];
    expect(keyForDay(list, '2026-05-31')).toEqual(a);
    for (const d of ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04']) expect([d, keyForDay(list, d)]).toEqual([d, null]);
    expect(keyForDay(list, '2026-06-05')).toEqual(b);
  });

  test('two open entries make the whole list no key', async () => {
    const a = e(await K(), '2026-01-01', null);
    const b = e(await K(), '2026-06-01', null);
    for (const d of ['2026-01-01', '2026-05-31', '2026-06-01', '2027-01-01']) expect([d, keyForDay([a, b], d)]).toEqual([d, null]);
  });

  test('the same key twice is allowed only without overlap', async () => {
    const s = await K();
    const a = e(s, '2026-01-01', '2026-03-01');
    const b = e(s, '2026-04-01', null);
    expect(keyForDay([a, b], '2026-02-01')).toEqual(a);
    expect(keyForDay([a, b], '2026-04-01')).toEqual(b);
    expect(keyForDay([a, e(s, '2026-02-01', null)], '2026-02-15')).toBeNull();
  });

  test('a bad entry makes the whole list no key', async () => {
    const good = e(await K(), '2026-01-01', '2026-06-01');
    const next = e(await K(), '2026-06-01', null);
    const b = Uint8Array.from(await spkiBytes());
    const bads: [string, unknown][] = [
      ['until equal to from', e(await K(), '2026-07-01', '2026-07-01')],
      ['until before from', e(await K(), '2026-07-02', '2026-07-01')],
      ['from not real', e(await K(), '2026-02-30', null)],
      ['until not real', e(await K(), '2026-07-01', '2026-02-30')],
      ['until a number', { ...e(await K(), '2026-07-01', null), until: 7 }],
      ['until undefined', { spki: await K(), from: '2026-07-01' }],
      ['hybrid 0x06', e(text(withByte(b, 26, 0x06)), '2026-07-01', null)],
      ['hybrid 0x07', e(text(withByte(b, 26, 0x07)), '2026-07-01', null)],
      ['compressed', e(text(withByte(b, 26, 0x02)), '2026-07-01', null)],
      ['wrong header', e(text(withByte(b, 0, 0x31)), '2026-07-01', null)],
      ['trailing byte', e(text(Uint8Array.from([...b, 0])), '2026-07-01', null)],
      ['short key', e(text(b.subarray(0, 90)), '2026-07-01', null)],
      ['padded key', e(text(b) + '=', '2026-07-01', null)],
      ['spki a number', { spki: 5, from: '2026-07-01', until: null }],
      ['null entry', null],
      ['an array entry', ['a', '2026-07-01', null]],
      ['a string entry', 'x'],
    ];
    for (const [name, bad] of bads) {
      for (const d of ['2026-03-01', '2026-06-01', '2026-07-01', '2026-07-02']) {
        expect([name, d, keyForDay([good, next, bad] as KeyFileEntry[], d)]).toEqual([name, d, null]);
        expect([name, d, keyForDay([bad] as KeyFileEntry[], d)]).toEqual([name, d, null]);
      }
    }
  });

  test('an until that is not after its from makes the list no key, with nothing overlapping it', async () => {
    const good = e(await K(), '2026-01-01', '2026-06-01');
    const reversed = e(await K(), '2026-07-02', '2026-07-01');
    const same = e(await K(), '2026-07-01', '2026-07-01');
    for (const bad of [reversed, same]) {
      for (const d of ['2026-03-01', '2026-07-01', '2026-07-02']) {
        expect([d, keyForDay([good, bad], d)]).toEqual([d, null]);
        expect([d, keyForDay([bad, good], d)]).toEqual([d, null]);
      }
    }
    expect(keyForDay([good, e(await K(), '2026-07-01', '2026-07-02')], '2026-03-01')).toEqual(good);
  });

  test('overlap between entries that are not next to each other, in both orders', async () => {
    const a = e(await K(), '2026-01-01', '2026-06-02');
    const x = e(await K(), '2025-01-01', '2025-06-01');
    const b = e(await K(), '2026-06-01', null);
    for (const list of [[a, x, b], [b, x, a], [x, a, b], [a, b, x], [x, b, a], [b, a, x]]) {
      for (const d of ['2025-03-01', '2026-03-01', '2026-06-01', '2026-07-01']) expect([d, keyForDay(list, d)]).toEqual([d, null]);
    }
    const ok = [e(await K(), '2026-01-01', '2026-02-01'), x, e(await K(), '2026-02-01', null)];
    expect(keyForDay(ok, '2026-03-01')).toEqual(ok[2]);
    expect(keyForDay(ok, '2025-03-01')).toEqual(x);
  });

  test('an empty list, and anything that is not a list', async () => {
    expect(keyForDay([], '2026-06-01')).toBeNull();
    const a = e(await K(), '2026-01-01', null);
    for (const l of [null, undefined, a, 'x', 5, { length: 1, 0: a }, new Set([a])]) expect([l, keyForDay(l as never, '2026-06-01')]).toEqual([l, null]);
  });

  test('the day must be a real day', async () => {
    const a = e(await K(), '2026-01-01', null);
    for (const d of ['2026-02-30', '2026-13-01', '2026-6-1', '', '2026-06-01\n', ' 2026-06-01', '2026-06-01T00:00:00Z', '20260601']) expect([d, keyForDay([a], d)]).toEqual([d, null]);
    for (const d of [null, undefined, 20260601, ['2026-06-01'], { toString: () => '2026-06-01' }, new String('2026-06-01')]) expect([d, keyForDay([a], d as never)]).toEqual([d, null]);
    expect(keyForDay([a], '2026-06-01')).toEqual(a);
  });

  test('a leap day is a day, in a leap year only', async () => {
    const a = e(await K(), '2024-02-29', '2024-03-01');
    expect(keyForDay([a], '2024-02-29')).toEqual(a);
    expect(keyForDay([a], '2024-02-28')).toBeNull();
    expect(keyForDay([a], '2024-03-01')).toBeNull();
    expect(keyForDay([e(a.spki, '2025-02-29', null)], '2025-03-01')).toBeNull();
  });

  test('read once: a getter that changes its answer is read once and its first value used; a Proxy that throws gives no key', async () => {
    const s = await K();
    let n = 0;
    const flip = { spki: s, get from() { return n++ === 0 ? '2026-01-01' : '2026-02-30'; }, until: null };
    expect(keyForDay([flip] as never, '2026-06-01')).toEqual({ spki: s, from: '2026-01-01', until: null });
    expect(n).toBe(1);
    let m = 0;
    const flipSpki = { get spki() { return m++ === 0 ? s : 'x'; }, from: '2026-01-01', until: null };
    expect(keyForDay([flipSpki] as never, '2026-06-01')).toEqual({ spki: s, from: '2026-01-01', until: null });
    expect(m).toBe(1);
    const boom = new Proxy({}, { get() { throw new Error('no'); }, ownKeys() { throw new Error('no'); } });
    expect(keyForDay([boom] as never, '2026-06-01')).toBeNull();
    expect(keyForDay(new Proxy([], { get() { throw new Error('no'); } }) as never, '2026-06-01')).toBeNull();
    let k = 0;
    const dayObj = { toString() { return k++ === 0 ? '2026-06-01' : 'x'; } };
    expect(keyForDay([e(s, '2026-01-01', null)], dayObj as never)).toBeNull();
  });

  test('an extra field on an entry is ignored, the three fields are returned', async () => {
    const a = e(await K(), '2026-01-01', null);
    expect(keyForDay([{ ...a, fingerprint: FP }] as never, '2026-06-01')).toEqual(a);
  });

  test('the answer is a fresh object, not the one in the list', async () => {
    const a = e(await K(), '2026-01-01', null);
    const got = keyForDay([a], '2026-06-01');
    expect(got).toEqual(a);
    expect(got).not.toBe(a);
  });

  test('an own getter read once decides: the entry the list gave is the one checked', async () => {
    const s = await K();
    let n = 0;
    const tricky = { spki: s, from: '2026-01-01', get until() { return n++ === 0 ? null : '2026-02-01'; } };
    const got = keyForDay([tricky] as never, '2026-06-01');
    expect(got).toEqual({ spki: s, from: '2026-01-01', until: null });
    expect(n).toBe(1);
  });
});

describe('parseAnswerKey reads its raw once', () => {
  test('a String-like with a changing toString is not a text', async () => {
    const spki = text(await spkiBytes());
    let n = 0;
    const raw = { toString: () => (n++ === 0 ? one(entry(spki)) : 'x') };
    expect(parseAnswerKey(raw)).toBeNull();
  });
});
