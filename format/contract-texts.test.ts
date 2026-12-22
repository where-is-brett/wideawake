import { createHash } from 'node:crypto';
import * as contract from './contract.js';
import { answerHash, answerMessage, base64urlEncode, certJson, certTimesOk, challengeOfJson, fingerprint, OFF_MAX_MS, PUBLIC_KEY_RE, rev, SESSION_MAX_MS, sessionDaysOk, switchJson, SWITCH_PENDING_MS, SWITCH_ON_NEEDS_CHECK } from './contract.js';

const webSha = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));
const nodeSha = async (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());
const utf8 = (s: string) => new TextEncoder().encode(s);
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const handSha = (s: string) => new Uint8Array(createHash('sha256').update(Buffer.from(s, 'utf8')).digest());

const KEY = 'B' + 'A'.repeat(86);
const BASE = { session: 'S', project: 'p', mode: 'on' as const, publicKey: KEY, from: '2026-12-02T13:30:00Z', until: '2026-12-02T19:30:00Z' };

test('the constants', () => {
  expect(SESSION_MAX_MS).toBe(43_200_000);
  expect(SWITCH_PENDING_MS).toBe(600_000);
  expect(SWITCH_ON_NEEDS_CHECK).toBe(true);
  expect(OFF_MAX_MS).toBeNull();
});

// A guard, which passes before the code: there is no out-of-sight ending.
test('HIDDEN_MAX_MS is not exported', () => {
  expect('HIDDEN_MAX_MS' in contract).toBe(false);
});

describe('the texts, exactly', () => {
  test('certJson', () => {
    expect(certJson(BASE)).toBe(JSON.stringify(['session', 'S', 'p', 'on', KEY, '2026-12-02T13:30:00Z', '2026-12-02T19:30:00Z']));
    expect(certJson({ ...BASE, mode: 'off', until: '-' })).toBe(JSON.stringify(['session', 'S', 'p', 'off', KEY, '2026-12-02T13:30:00Z', '-']));
    expect(certJson({ ...BASE, mode: 'off', until: '-' })).toBe(`["session","S","p","off","${KEY}","2026-12-02T13:30:00Z","-"]`);
  });

  test('certJson gives one text for one certificate', () => {
    expect(() => certJson({ ...BASE, mode: 'off', until: '2026-12-02T19:30:00Z' })).toThrow();
    expect(() => certJson({ ...BASE, mode: 'off', until: '' })).toThrow();
  });

  test('switchJson', () => {
    expect(switchJson({ switch: 'W', project: 'p', to: 'off', deviceKey: KEY, from: '2026-12-02T13:30:00Z' })).toBe(JSON.stringify(['switch', 'W', 'p', 'off', KEY, '2026-12-02T13:30:00Z']));
    expect(switchJson({ switch: 'W', project: 'p', to: 'on', from: '2026-12-02T13:30:00Z' })).toBe('["switch","W","p","on","2026-12-02T13:30:00Z"]');
    // on ignores a device key given to it
    expect(switchJson({ switch: 'W', project: 'p', to: 'on', deviceKey: KEY, from: '2026-12-02T13:30:00Z' })).toBe('["switch","W","p","on","2026-12-02T13:30:00Z"]');
  });

  test('switchJson refuses what has no one text', () => {
    expect(() => switchJson({ switch: 'W', project: 'p', to: 'off', from: '2026-12-02T13:30:00Z' })).toThrow();
    expect(() => switchJson({ switch: 'W', project: 'p', to: 'maybe' as 'on', from: '2026-12-02T13:30:00Z' })).toThrow();
  });

  test('answerMessage', () => {
    expect(answerMessage('S', 'h')).toBe('["answer","S","h"]');
  });
});

test('challengeOfJson', async () => {
  const text = certJson(BASE);
  const a = await challengeOfJson(text, webSha);
  const b = await challengeOfJson(text, nodeSha);
  expect(a.length).toBe(32);
  expect(hex(a)).toBe(hex(b));
  expect(hex(a)).toBe(hex(handSha(text)));
  const changed = await challengeOfJson(text.replace('S', 'T'), webSha);
  expect(hex(changed)).not.toBe(hex(a));
  // the text's UTF-8, not its code units
  expect(hex(await challengeOfJson('\u{1F600}', webSha))).toBe(hex(handSha('\u{1F600}')));
});

describe('answerHash', () => {
  const A = { id: 'A'.repeat(26), project: 'p', item: 'i', kind: 'confirmed', choice: 'proposed', text: 'yes', day: '2026-12-03', rev: 'r'.repeat(64), builtFrom: 'c'.repeat(40) };

  test('is the SHA-256 of the stated array, for each kind', async () => {
    for (const kind of ['tap', 'confirmed', 'tap-off', 'confirmed-off']) {
      const a = { ...A, kind };
      const stated = JSON.stringify([a.id, a.project, a.item, kind, a.choice, a.text, a.day, a.rev, a.builtFrom]);
      const want = hex(handSha(stated));
      expect(await answerHash(a, webSha)).toBe(want);
      expect(await answerHash(a, nodeSha)).toBe(want);
      expect(want).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  test('a digest that is bytes in another form, or not 32 bytes, never gives a hash of nothing', async () => {
    const want = await answerHash(A, webSha);
    const asBuffer = async (b: Uint8Array) => crypto.subtle.digest('SHA-256', b as BufferSource);
    expect(await answerHash(A, asBuffer as never)).toBe(want);
    const real = async (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());
    for (const [name, h] of [
      ['31 bytes', async (b: Uint8Array) => (await real(b)).subarray(0, 31)],
      ['33 bytes', async (b: Uint8Array) => Uint8Array.from([...(await real(b)), 0])],
      ['0 bytes', async () => new Uint8Array(0)],
      ['an empty array', async () => []],
      ['a string', async () => 'ab'.repeat(32)],
      ['undefined', async () => undefined],
      ['null', async () => null],
      ['a number', async () => 5],
      ['a Uint16Array of 32', async () => new Uint16Array(32)],
      ['a DataView over 32 bytes', async () => new DataView(new ArrayBuffer(32))],
      ['the string 32', async () => '32'],
      ['the number 32 (a buffer of 32 zeros if wrapped blindly)', async () => 32],
    ] as const) {
      await expect(answerHash(A, h as never), name).rejects.toThrow();
    }
  });

  test('the kind is inside the hash', async () => {
    expect(await answerHash({ ...A, kind: 'confirmed' }, webSha)).not.toBe(await answerHash({ ...A, kind: 'confirmed-off' }, webSha));
  });

  test('odd characters in the text', async () => {
    for (const text of ['"', '\\', '\u{1F600}', '\uD800']) {
      const a = { ...A, text };
      const stated = JSON.stringify([a.id, a.project, a.item, a.kind, a.choice, text, a.day, a.rev, a.builtFrom]);
      expect(await answerHash(a, webSha)).toBe(hex(handSha(stated)));
      expect(await answerHash(a, nodeSha)).toBe(hex(handSha(stated)));
    }
  });
});

describe('certTimesOk', () => {
  const FROM = '2026-12-02T13:30:00Z';
  test('on', () => {
    expect(certTimesOk({ mode: 'on', from: FROM, until: '2026-12-03T01:30:00Z' })).toBe(true);
    expect(certTimesOk({ mode: 'on', from: FROM, until: '2026-12-03T01:30:01Z' })).toBe(false);
    expect(certTimesOk({ mode: 'on', from: FROM, until: FROM })).toBe(false);
    expect(certTimesOk({ mode: 'on', from: FROM, until: '2026-12-02T13:30:01Z' })).toBe(true);
    expect(certTimesOk({ mode: 'on', from: FROM, until: '2026-12-02T13:29:59Z' })).toBe(false);
    expect(certTimesOk({ mode: 'on', from: FROM, until: '-' })).toBe(false);
    expect(certTimesOk({ mode: 'on', from: FROM, until: '2026-12-02T19:30:00Z' })).toBe(true);
  });

  test('off', () => {
    expect(certTimesOk({ mode: 'off', from: FROM, until: '-' })).toBe(true);
    expect(certTimesOk({ mode: 'off', from: FROM, until: '2026-12-02T19:30:00Z' })).toBe(false);
    expect(certTimesOk({ mode: 'off', from: FROM, until: '' })).toBe(false);
  });

  test('the mode, the shape and the calendar', () => {
    expect(certTimesOk({ mode: 'maybe', from: FROM, until: '-' })).toBe(false);
    const U = '2026-12-02T19:30:00Z';
    expect(certTimesOk({ mode: 'maybe', from: FROM, until: U })).toBe(false);
    expect(certTimesOk({ mode: 'ON', from: FROM, until: U })).toBe(false);
    expect(certTimesOk({ mode: 'Off', from: FROM, until: '-' })).toBe(false);
    expect(certTimesOk({ from: FROM, until: U } as never)).toBe(false);
    expect(certTimesOk({ from: FROM, until: '-' } as never)).toBe(false);
    expect(certTimesOk({ mode: 'on', from: '2026-12-02T13:30:00.000Z', until: '2026-12-02T19:30:00Z' })).toBe(false);
    expect(certTimesOk({ mode: 'on', from: '2026-12-02T13:30:00+05:30', until: '2026-12-02T19:30:00Z' })).toBe(false);
    expect(certTimesOk({ mode: 'on', from: '2026-12-02T13:30:00Z', until: '2026-12-02T19:30:00.5Z' })).toBe(false);
    expect(certTimesOk({ mode: 'on', from: '2026-02-30T10:00:00Z', until: '2026-03-01T10:00:00Z' })).toBe(false);
    expect(certTimesOk({ mode: 'on', from: '2026-12-02T10:00:00Z', until: '2026-02-30T10:00:00Z' })).toBe(false);
    expect(certTimesOk({ mode: 'off', from: '2026-02-30T10:00:00Z', until: '-' })).toBe(false);
  });

  test('every part is checked on its own', () => {
    const bad = ['2026-00-10T10:00:00Z', '2026-13-10T10:00:00Z', '2026-04-31T10:00:00Z', '2026-06-31T10:00:00Z', '2026-09-31T10:00:00Z', '2026-11-31T10:00:00Z', '2026-06-10T24:00:00Z', '2026-06-10T10:60:00Z', '2026-06-10T10:00:60Z', '2026-06-00T10:00:00Z', '2026-06-10T10:00:00z'];
    for (const t of bad) expect(certTimesOk({ mode: 'off', from: t, until: '-' }), t).toBe(false);
    // leap years are counted
    expect(certTimesOk({ mode: 'off', from: '2028-02-29T10:00:00Z', until: '-' })).toBe(true);
    expect(certTimesOk({ mode: 'off', from: '2026-02-29T10:00:00Z', until: '-' })).toBe(false);
    expect(certTimesOk({ mode: 'off', from: '2100-02-29T10:00:00Z', until: '-' })).toBe(false);
    expect(certTimesOk({ mode: 'off', from: '2000-02-29T10:00:00Z', until: '-' })).toBe(true);
    expect(certTimesOk({ mode: 'off', from: '2026-12-31T23:59:59Z', until: '-' })).toBe(true);
    // the 30-day months allow the 30th
    for (const t of ['2026-04-30T10:00:00Z', '2026-06-30T10:00:00Z', '2026-09-30T10:00:00Z', '2026-11-30T10:00:00Z', '2026-07-31T10:00:00Z']) expect(certTimesOk({ mode: 'off', from: t, until: '-' }), t).toBe(true);
  });

  test('never throws', () => {
    for (const c of [null, undefined, 5, {}, { mode: 'on' }, { mode: 'on', from: 5, until: 6 }, { mode: 'on', from: {}, until: [] }, { get from() { throw new Error('x'); }, mode: 'off', until: '-' }, { mode: { toString() { throw new Error('x'); } }, from: '2026-12-02T13:30:00Z', until: '-' }]) {
      expect(certTimesOk(c as never)).toBe(false);
    }
  });
});

describe('sessionDaysOk', () => {
  const on = { mode: 'on', from: '2026-12-02T13:30:00Z', until: '2026-12-02T19:30:00Z' };
  const off = { mode: 'off', from: '2026-12-02T13:30:00Z', until: '-' };

  test('on', () => {
    expect(sessionDaysOk(on, '2026-12-02', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(on, '2026-12-03', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(on, '2026-12-01', 'Pacific/Auckland')).toBe(false);
    expect(sessionDaysOk(on, '2026-12-04', 'Pacific/Auckland')).toBe(false);
  });

  test('off', () => {
    expect(sessionDaysOk(off, '2026-12-02', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(off, '2026-12-03', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(off, '2030-01-01', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(off, '2026-12-01', 'Pacific/Auckland')).toBe(false);
  });

  test('daylight saving: the day before is calendar arithmetic', () => {
    // Auckland's summer time starts at 02:00 on 27 September 2026, so that day has 23 hours: 00:30 on the 28th is 11:30 UTC on the 27th, and 24 hours before it is still the 26th
    for (const [from, day, before] of [['2026-09-27T10:59:59Z', '2026-09-26', '2026-09-25'], ['2026-09-27T11:30:00Z', '2026-09-27', '2026-09-26']]) {
      const a = { mode: 'off', from, until: '-' };
      expect(sessionDaysOk(a, day, 'Pacific/Auckland'), from).toBe(true);
      expect(sessionDaysOk(a, before, 'Pacific/Auckland'), from).toBe(false);
    }
    // and ends at 03:00 on 4 April 2027, so that day has 25 hours: 23:30 on the 4th is 11:30 UTC, and 24 hours before it is 00:30 on the 4th
    for (const [from, day, before] of [['2027-04-04T11:30:00Z', '2027-04-03', '2027-04-02'], ['2027-04-04T12:00:00Z', '2027-04-04', '2027-04-03']]) {
      const b = { mode: 'off', from, until: '-' };
      expect(sessionDaysOk(b, day, 'Pacific/Auckland'), from).toBe(true);
      expect(sessionDaysOk(b, before, 'Pacific/Auckland'), from).toBe(false);
    }
  });

  test('month, year and leap-day borders of the day before', () => {
    // 13:30 UTC on 29 February 2028 is Auckland's 1 March, 02:30, so the day before is 29 February
    const m = { mode: 'off', from: '2028-02-29T13:30:00Z', until: '-' };
    expect(sessionDaysOk(m, '2028-02-29', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(m, '2028-02-28', 'Pacific/Auckland')).toBe(false);
    const n = { mode: 'off', from: '2027-02-28T13:30:00Z', until: '-' };
    expect(sessionDaysOk(n, '2027-02-28', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(n, '2027-02-27', 'Pacific/Auckland')).toBe(false);
    const y = { mode: 'off', from: '2026-12-31T13:30:00Z', until: '-' };
    expect(sessionDaysOk(y, '2026-12-31', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(y, '2026-12-30', 'Pacific/Auckland')).toBe(false);
    const j = { mode: 'off', from: '2027-01-01T00:30:00Z', until: '-' };
    expect(sessionDaysOk(j, '2026-12-31', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(j, '2026-12-30', 'Pacific/Auckland')).toBe(false);
    const z = { mode: 'off', from: '2027-03-01T13:30:00Z', until: '-' };
    expect(sessionDaysOk(z, '2027-03-01', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(z, '2027-02-28', 'Pacific/Auckland')).toBe(false);
    // Auckland's 2 March 2028 (13:30 UTC on 1 March): the day before is 1 March, and 29 February is refused
    const w = { mode: 'off', from: '2028-03-01T13:30:00Z', until: '-' };
    expect(sessionDaysOk(w, '2028-03-01', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(w, '2028-02-29', 'Pacific/Auckland')).toBe(false);
    // M4: Auckland's 1 February 2027 (13:30 UTC on 31 January): the day before is 31 January
    const f = { mode: 'off', from: '2027-01-31T13:30:00Z', until: '-' };
    expect(sessionDaysOk(f, '2027-01-31', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(f, '2027-01-30', 'Pacific/Auckland')).toBe(false);
  });

  test('the last day of an on session is the day of its until', () => {
    // until 2026-12-02T13:30:00Z is Auckland's 3 December, 02:30
    const c = { mode: 'on', from: '2026-12-02T10:00:00Z', until: '2026-12-02T13:30:00Z' };
    expect(sessionDaysOk(c, '2026-12-03', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(c, '2026-12-04', 'Pacific/Auckland')).toBe(false);
  });

  test('no throw, and false unless the times hold', () => {
    expect(sessionDaysOk({ mode: 'off', from: 'x', until: '-' }, '2026-12-02', 'Pacific/Auckland')).toBe(false);
    expect(sessionDaysOk({ mode: 'on', from: '2026-12-02T13:30:00Z', until: '2026-02-30T00:00:00Z' }, '2026-12-02', 'Pacific/Auckland')).toBe(false);
    // until too long
    expect(sessionDaysOk({ mode: 'on', from: '2026-12-02T13:30:00Z', until: '2026-12-03T01:30:01Z' }, '2026-12-02', 'Pacific/Auckland')).toBe(false);
    expect(sessionDaysOk({ mode: 'maybe', from: '2026-12-02T13:30:00Z', until: '-' }, '2026-12-02', 'Pacific/Auckland')).toBe(false);
    expect(sessionDaysOk(null as never, '2026-12-02', 'Pacific/Auckland')).toBe(false);
    expect(sessionDaysOk(off, 5 as never, 'Pacific/Auckland')).toBe(false);
    expect(sessionDaysOk(off, undefined as never, 'Pacific/Auckland')).toBe(false);
  });

  test('the answer day must be a real day of the one shape', () => {
    for (const d of ['2026-13-01', '2026-12-3', '2026-02-30', '2026-12-00', '2026-12-32', '2026-12-03 ', ' 2026-12-03', '2026-12-03T00:00:00Z', '', '20261203', '2026-1-03', '+2026-12-03', '2026-12-03\n', '2027-01-00', '2027-00-15', '2027-06-31', '2027-09-31', '2027-11-31', '2027-04-31']) {
      expect(sessionDaysOk(off, d, 'Pacific/Auckland'), JSON.stringify(d)).toBe(false);
    }
    expect(sessionDaysOk(off, '2028-02-29', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(off, '2027-02-29', 'Pacific/Auckland')).toBe(false);
    for (const d of ['2027-04-30', '2027-06-30', '2027-09-30', '2027-11-30', '2027-07-31']) expect(sessionDaysOk(off, d, 'Pacific/Auckland'), d).toBe(true);
  });
});

describe('every use of a hasher checks its digest', () => {
  const real = async (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());
  const asBuffer = async (b: Uint8Array) => crypto.subtle.digest('SHA-256', b as BufferSource);
  const badHashers = [
    ['31 bytes', async (b: Uint8Array) => (await real(b)).subarray(0, 31)],
    ['33 bytes', async (b: Uint8Array) => Uint8Array.from([...(await real(b)), 0])],
    ['0 bytes', async () => new Uint8Array(0)],
    ['an empty array', async () => []],
    ['a string', async () => 'ab'.repeat(32)],
    ['undefined', async () => undefined],
    ['null', async () => null],
    ['the number 32', async () => 32],
    ['a Uint16Array of 32', async () => new Uint16Array(32)],
    ['a DataView over 32 bytes', async () => new DataView(new ArrayBuffer(32))],
    ['the string 32', async () => '32'],
  ] as const;
  const fields = [{ name: 'question', text: 'q' }];
  const spki = new Uint8Array(91).fill(7);

  test('rev', async () => {
    expect(await rev('p', 'i', fields, asBuffer as never)).toBe(await rev('p', 'i', fields, real));
    expect(await rev('p', 'i', fields, real)).toMatch(/^[0-9a-f]{64}$/);
    for (const [name, h] of badHashers) await expect(rev('p', 'i', fields, h as never), name).rejects.toThrow();
  });

  test('fingerprint', async () => {
    expect(await fingerprint(spki, asBuffer as never)).toBe(await fingerprint(spki, real));
    for (const [name, h] of badHashers) await expect(fingerprint(spki, h as never), name).rejects.toThrow();
  });

  test('challengeOfJson gives 32 bytes as a Uint8Array', async () => {
    const want = await challengeOfJson('t', real);
    const got = await challengeOfJson('t', asBuffer as never);
    expect(got).toBeInstanceOf(Uint8Array);
    expect(hex(got)).toBe(hex(want));
    for (const [name, h] of badHashers) await expect(challengeOfJson('t', h as never), name).rejects.toThrow();
  });
});

test('PUBLIC_KEY_RE: a real key starts with B (the first byte is 0x04)', async () => {
  const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const raw65 = new Uint8Array(await crypto.subtle.exportKey('raw', key.publicKey));
  expect(raw65[0]).toBe(4);
  expect(PUBLIC_KEY_RE.test(base64urlEncode(raw65))).toBe(true);
  expect(PUBLIC_KEY_RE.test('A'.repeat(87))).toBe(false);
  expect(PUBLIC_KEY_RE.test('C' + 'A'.repeat(86))).toBe(false);
  expect(PUBLIC_KEY_RE.test('b' + 'A'.repeat(86))).toBe(false);
  expect(PUBLIC_KEY_RE.test('B' + 'A'.repeat(86))).toBe(true);
  expect(PUBLIC_KEY_RE.test('B' + 'A'.repeat(85))).toBe(false);
  expect(PUBLIC_KEY_RE.test('B' + 'A'.repeat(87))).toBe(false);
});
