import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SESSION_MAX_MS, base64urlDecode, base64urlEncode } from '../../format/contract.js';
import { madeUpKey, rawToDer } from '../../format/test-p256.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import {
  REVERIFY_CACHE_MAX,
  REVERIFY_PER_CALL,
  cachePut,
  answerRowOf,
  answerRowOfColumns,
  dayOk,
  issuedRowOf,
  issuedRowOfColumns,
  newReverifyCache,
  receiptRowOf,
  receiptRowOfColumns,
  sessionRowOf,
  sessionRowOfColumns,
  switchRowOf,
  switchRowOfColumns,
  reverifier,
  today,
} from '../src/answers-store.ts';
import type { AnswerRow, ChainCrypto, SessionRow, SwitchRow, Trust } from '../src/answers-store.ts';
import type { D1Like } from '../src/store.ts';
import { answersD1 } from './answers-d1.ts';
import { FROM, UNTIL, flipByte, idOf, makeChains, mirror, plusSecond, put } from './answer-chains.ts';

const AT_SHORT = '2026-12-03T10:00:00Z';
const minusSecond = (t: string): string => new Date(Date.parse(t) - 1000).toISOString().replace('.000Z', 'Z');

const allSpies: { outside: number }[] = [];
// Every verifier call must come from the contract's own frames, so a bare or aliased call in the store fails.
// The frame directly above the spy (line 0 is the error, 1 this function, 2 the spy, 3 its caller) must be the contract's.
// The frame must END in the location of this repository's own `format/contract.js` (its absolute path),
// `(<path>:line:col)`, so neither a function whose own name holds that text nor another file of the same name can satisfy it.
const CONTRACT_PATH = fileURLToPath(new URL('../../format/contract.js', import.meta.url));
const CONTRACT_FRAME = new RegExp(`(?:\\(|^\\s*at )(?:file://)?${CONTRACT_PATH.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:\\d+:\\d+\\)?$`);
const fromContract = () => CONTRACT_FRAME.test((new Error().stack ?? '').split('\n')[3] ?? '');

afterEach(() => {
  const bad = allSpies.filter((n) => n.outside > 0).length;
  allSpies.length = 0;
  expect(bad, 'a verifier was called from outside the contract').toBe(0);
});

function spies() {
  const n = { sha: 0, der: 0, raw: 0, outside: 0, keyHashes: 0 };
  allSpies.push(n);
  const c: ChainCrypto = {
    sha256: async (b) => {
      n.sha++;
      if (b.length === 91) n.keyHashes++;
      return webcryptoSha256(b);
    },
    verifyDer: async (s, d, m) => {
      n.der++;
      if (!fromContract()) n.outside++;
      return webcryptoVerifyDer(s, d, m);
    },
    verifyRaw: async (k, s, m) => {
      n.raw++;
      if (!fromContract()) n.outside++;
      return webcryptoVerifyRaw(k, s, m);
    },
  };
  return { c, n };
}

type Row = AnswerRow | SessionRow | SwitchRow;

/** One row checked through a reverifier made new, on a cache made new. */
async function check(db: D1Like, trust: Trust | null, row: unknown): Promise<boolean> {
  return reverifier(db, trust, newReverifyCache(), spies().c).chain(row as Row);
}

async function onWorld() {
  const ch = await makeChains();
  const t = answersD1();
  const { row: s, sessionKey } = await ch.onSession(idOf(1));
  put(t.raw, 'sessions', s);
  const a = await ch.answer(idOf(2), s, sessionKey);
  return { ch, ...t, s, sessionKey, a };
}

type Over<T> = Partial<T> | ((r: T) => Partial<T>);
const lay = <T>(o: Over<T> | undefined, r: T): Partial<T> => (typeof o === 'function' ? o(r) : (o ?? {}));

async function offWorld(o: { swPre?: Partial<SwitchRow>; swPost?: Over<SwitchRow>; sPre?: Partial<SessionRow>; sPost?: Over<SessionRow>; putSwitch?: boolean } = {}) {
  const ch = await makeChains();
  const t = answersD1();
  const device = await madeUpKey();
  const genuine = await ch.offSwitch(idOf(3), device, o.swPre);
  const sw: SwitchRow = { ...genuine, ...lay(o.swPost, genuine) };
  if (o.putSwitch !== false) put(t.raw, 'switches', sw);
  const made = await ch.offSession(idOf(4), genuine, device, o.sPre);
  const s: SessionRow = { ...made.row, ...lay(o.sPost, made.row) };
  put(t.raw, 'sessions', s);
  const a = await ch.answer(idOf(5), s, made.sessionKey);
  return { ch, ...t, device, sw, s, sessionKey: made.sessionKey, a };
}

describe('dayOk and today', () => {
  it('dayOk takes real days of this era only', () => {
    for (const d of ['2000-01-01', '2999-12-31', '2028-02-29', '2026-12-03', '2400-02-29']) expect(dayOk(d), d).toBe(true);
    const bad: unknown[] = ['1999-12-31', '3000-01-01', '2026-02-29', '2026-13-01', '2026-12-32', '2026-12-3', '20261203', ' 2026-12-03', '0001-06-01', 20261203, null, '2100-02-29'];
    for (const d of bad) expect(dayOk(d), String(d)).toBe(false);
  });

  it("today is the site's day, checked", () => {
    expect(today(Date.UTC(2026, 11, 2, 11, 0), 'Pacific/Auckland')).toBe('2026-12-03');
    expect(today(Date.UTC(2026, 11, 2, 10, 59), 'Pacific/Auckland')).toBe('2026-12-02');
    for (const ms of [NaN, 8.64e15, -8.64e15, Date.parse('0000-06-01T00:00:00Z')]) {
      expect(() => today(ms, 'Pacific/Auckland')).not.toThrow();
      expect(today(ms, 'Pacific/Auckland'), String(ms)).toBeNull();
    }
  });

  it('today across the daylight-saving changes', () => {
    const cases: [number, string][] = [
      [Date.UTC(2026, 8, 26, 11, 59), '2026-09-26'],
      [Date.UTC(2026, 8, 26, 12, 0), '2026-09-27'],
      [Date.UTC(2026, 8, 27, 10, 59), '2026-09-27'],
      [Date.UTC(2026, 8, 27, 11, 0), '2026-09-28'],
      [Date.UTC(2027, 3, 3, 10, 59), '2027-04-03'],
      [Date.UTC(2027, 3, 3, 11, 0), '2027-04-04'],
      [Date.UTC(2027, 3, 4, 11, 59), '2027-04-04'],
      [Date.UTC(2027, 3, 4, 12, 0), '2027-04-05'],
    ];
    for (const [ms, day] of cases) expect(today(ms, 'Pacific/Auckland'), String(ms)).toBe(day);
  });
});

describe('the reverifier', () => {
  it('R1: each well-made chain holds under the one key', async () => {
    const on = await onWorld();
    expect(await check(on.db, on.ch.trust, on.s)).toBe(true);
    expect(await check(on.db, on.ch.trust, on.a)).toBe(true);
    const off = await offWorld();
    expect(await check(off.db, off.ch.trust, off.sw)).toBe(true);
    expect(await check(off.db, off.ch.trust, off.s)).toBe(true);
    expect(await check(off.db, off.ch.trust, off.a)).toBe(true);
    const ch = await makeChains();
    expect(await check(answersD1().db, ch.trust, await ch.onSwitch(idOf(7)))).toBe(true);
  });

  it('R1: one changed value breaks an on session', async () => {
    const other = await madeUpKey();
    const cases: [string, Partial<SessionRow>, Partial<SessionRow>][] = [
      ['publicKey', {}, { publicKey: Buffer.from(other.raw65).toString('base64url') }],
      ['from', {}, { from: plusSecond(FROM) }],
      ['until', {}, { until: plusSecond(UNTIL) }],
      ['key', {}, { key: 'cyj643p4n3uyufhmqg2b' }],
      ['signature', {}, {}],
      ['until over the longest', { until: new Date(Date.parse(FROM) + SESSION_MAX_MS + 1000).toISOString().replace('.000Z', 'Z') }, {}],
    ];
    for (const [name, pre, post] of cases) {
      const ch = await makeChains();
      const { row } = await ch.onSession(idOf(1), pre, post);
      const row2 = name === 'signature' ? { ...row, signature: flipByte(row.signature as string) } : row;
      expect(await check(answersD1().db, ch.trust, row2), name).toBe(false);
    }
    const ch = await makeChains();
    const { row } = await ch.onSession(idOf(1));
    const db = answersD1().db;
    expect(await check(db, ch.trust, row)).toBe(true);
    expect(await check(db, { ...ch.trust, hostname: 'other.example.test' }, row)).toBe(false);
    expect(await check(db, { ...ch.trust, project: 'other-project' }, row)).toBe(false);
  });

  it("R1: an answer under another session's id is refused", async () => {
    const ch = await makeChains();
    const t = answersD1();
    const a = await ch.onSession(idOf(1));
    const b = await ch.onSession(idOf(2));
    put(t.raw, 'sessions', a.row);
    put(t.raw, 'sessions', b.row);
    const own = await ch.answer(idOf(3), a.row, a.sessionKey);
    expect(await check(t.db, ch.trust, own)).toBe(true);
    const crossed = await ch.answer(idOf(4), b.row, a.sessionKey);
    expect(crossed.session).toBe(idOf(2));
    expect(await check(t.db, ch.trust, crossed)).toBe(false);
  });

  it('R1: one changed value breaks an answer', async () => {
    const w0 = await onWorld();
    const w = { ...w0, ch: { ...w0.ch, trust: { ...w0.ch.trust, zone: 'Pacific/Auckland' } } };
    expect(await check(w.db, w.ch.trust, w.a)).toBe(true);
    const changes: Partial<AnswerRow>[] = [
      { text: 'no' },
      { kind: 'confirmed' },
      { choice: 'option' },
      { day: '2026-12-04' },
      { rev: 'cd'.repeat(32) },
      { builtFrom: 'f'.repeat(40) },
      { item: 'q-2' },
      { id: idOf(9) },
    ];
    for (const post of changes) expect(await check(w.db, w.ch.trust, { ...w.a, ...post }), JSON.stringify(post)).toBe(false);
    const resigned = await w.ch.answer(idOf(2), w.s, w.sessionKey, { kind: 'tap-off' });
    expect(resigned.kind).toBe('tap-off');
    expect(await check(w.db, w.ch.trust, resigned)).toBe(false);
    // A day outside the session, signed over: the session's days are the day before its start to the day of its end.
    expect(await check(w.db, w.ch.trust, await w.ch.answer(idOf(2), w.s, w.sessionKey, { day: '2026-12-02' }))).toBe(true);
    expect(await check(w.db, w.ch.trust, await w.ch.answer(idOf(2), w.s, w.sessionKey, { day: '2026-12-04' }))).toBe(true);
    for (const day of ['2026-12-01', '2026-12-05']) {
      expect(await check(w.db, w.ch.trust, await w.ch.answer(idOf(2), w.s, w.sessionKey, { day })), day).toBe(false);
    }
  });

  it('R1: an off session rests on its switch', async () => {
    const base = await offWorld();
    expect(await check(base.db, base.ch.trust, base.s)).toBe(true);
    const other = await madeUpKey();
    const cases: [string, Parameters<typeof offWorld>[0]][] = [
      ['device signature', { sPost: (r) => ({ deviceSignature: flipByte(r.deviceSignature as string) }) }],
      ['switch device key', { swPost: { deviceKey: Buffer.from(other.raw65).toString('base64url') } }],
      ['session from before the switch', { sPre: { from: '2026-12-03T09:59:59Z' } }],
      ['switch assertion', { swPost: (r) => ({ signature: flipByte(r.signature as string) }) }],
      ['switch to on', { swPost: { to: 'on', deviceKey: null } }],
      ['switch unused', { swPost: { usedAt: null } }],
      ['switch missing', { putSwitch: false }],
    ];
    for (const [name, o] of cases) {
      const w = await offWorld(o);
      expect(await check(w.db, w.ch.trust, w.s), name).toBe(false);
      expect(await check(w.db, w.ch.trust, w.a), name + ' (answer)').toBe(false);
    }
  });

  it('R1: one changed value breaks an off session', async () => {
    const otherKey = await madeUpKey();
    const second = await madeUpKey();
    const cases: [string, (w: Awaited<ReturnType<typeof offWorld>>) => Partial<SessionRow>][] = [
      ['publicKey', () => ({ publicKey: Buffer.from(otherKey.raw65).toString('base64url') })],
      ['from', () => ({ from: plusSecond(FROM) })],
      ['key', () => ({ key: 'cyj643p4n3uyufhmqg2b' })],
      ['until', () => ({ until: UNTIL })],
      ['switch', () => ({ switch: idOf(6) })],
    ];
    for (const [name, post] of cases) {
      const w = await offWorld();
      const sw2 = await w.ch.offSwitch(idOf(6), second);
      put(w.raw, 'switches', sw2);
      expect(await check(w.db, w.ch.trust, w.s)).toBe(true);
      expect(await check(w.db, w.ch.trust, { ...w.s, ...post(w) }), name).toBe(false);
    }
  });

  it('R1: one changed value breaks a switch', async () => {
    const made = await madeUpKey();
    const madeText = Buffer.from(made.raw65).toString('base64url');
    const ch = await makeChains();
    const db = answersD1().db;
    const dev = await madeUpKey();
    const off = await ch.offSwitch(idOf(1), dev);
    const on = await ch.onSwitch(idOf(2));
    expect(await check(db, ch.trust, off)).toBe(true);
    expect(await check(db, ch.trust, on)).toBe(true);
    const offCases: Partial<SwitchRow>[] = [
      { id: idOf(8) },
      { project: 'other-project' },
      { to: 'on', deviceKey: null },
      { deviceKey: madeText },
      { from: plusSecond(FROM) },
    ];
    for (const post of offCases) {
      const trust = post.project === undefined ? ch.trust : { ...ch.trust, project: post.project };
      expect(await check(db, trust, { ...off, ...post }), 'off ' + JSON.stringify(post)).toBe(false);
    }
    const onCases: Partial<SwitchRow>[] = [
      { id: idOf(8) },
      { project: 'other-project' },
      { to: 'off', deviceKey: madeText },
      { deviceKey: madeText },
      { from: plusSecond(FROM) },
    ];
    for (const post of onCases) {
      const trust = post.project === undefined ? ch.trust : { ...ch.trust, project: post.project };
      expect(await check(db, trust, { ...on, ...post }), 'on ' + JSON.stringify(post)).toBe(false);
    }
    for (const sw of [off, on]) {
      expect(await check(db, { ...ch.trust, hostname: 'other.example.test' }, sw)).toBe(false);
      expect(await check(db, { ...ch.trust, project: 'other-project' }, sw)).toBe(false);
    }
  });

  it("R1: a store writer's device key under a genuine switch to off is refused", async () => {
    const ch = await makeChains();
    const t = answersD1();
    const device = await madeUpKey();
    const writer = await madeUpKey();
    const genuine = await ch.offSwitch(idOf(1), device);
    const forged: SwitchRow = { ...genuine, deviceKey: Buffer.from(writer.raw65).toString('base64url') };
    put(t.raw, 'switches', forged);
    const { row: s, sessionKey } = await ch.offSession(idOf(2), forged, writer);
    put(t.raw, 'sessions', s);
    const a = await ch.answer(idOf(3), s, sessionKey);
    expect(await check(t.db, ch.trust, s)).toBe(false);
    expect(await check(t.db, ch.trust, a)).toBe(false);
  });

  it('R1: a cached chain changed in any field is checked again (C1)', async () => {
    const other = await makeChains();
    const oDev = await madeUpKey();
    const oOn = await other.onSession(idOf(50));
    const oSw = await other.offSwitch(idOf(51), oDev);
    const oOff = await other.offSession(idOf(52), oSw, oDev);
    const oAns = await other.answer(idOf(53), oOn.row, oOn.sessionKey);
    const verifies = (n: { der: number; raw: number }) => n.der + n.raw;

    // The answer's own fields, changed in the row handed to chain.
    const answerNew: Record<string, unknown> = {
      id: idOf(60),
      project: 'other-project',
      item: 'q-2',
      kind: 'confirmed',
      choice: 'option',
      text: 'no',
      rev: 'cd'.repeat(32),
      builtFrom: 'f'.repeat(40),
      day: '2026-12-04',
      session: idOf(61),
      signature: oAns.signature,
    };
    const reaches = new Set(['id', 'item', 'kind', 'choice', 'text', 'rev', 'builtFrom', 'day', 'signature']);
    for (const [field, value] of Object.entries(answerNew)) {
      const w0 = await onWorld();
      const w = { ...w0, ch: { ...w0.ch, trust: { ...w0.ch.trust, zone: 'Pacific/Auckland' } } };
      const cache = newReverifyCache();
      const { c, n } = spies();
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(true);
      const before = verifies(n);
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain({ ...w.a, [field]: value } as AnswerRow), 'answer ' + field).toBe(false);
      if (reaches.has(field)) expect(verifies(n), 'answer ' + field + ' reached a verifier').toBeGreaterThan(before);
    }

    // The on session's fields, changed in the store.
    const onNew: Record<string, unknown> = {
      id: idOf(70),
      project: 'other-project',
      mode: 'off',
      key: other.trust.fingerprint,
      publicKey: oOn.row.publicKey,
      from: plusSecond(FROM),
      until: minusSecond(UNTIL),
      authenticatorData: flipByte(oOn.row.authenticatorData as string, 35),
      clientDataJSON: oOn.row.clientDataJSON,
      signature: oOn.row.signature,
    };
    for (const [field, value] of Object.entries(onNew)) {
      const w = await onWorld();
      const cache = newReverifyCache();
      const { c, n } = spies();
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(true);
      w.raw.prepare('DELETE FROM sessions WHERE id = ?').run(w.s.id);
      put(w.raw, 'sessions', { ...w.s, [field]: value });
      const before = verifies(n);
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a), 'on session ' + field).toBe(false);
      if (field === 'signature' || field === 'authenticatorData') {
        expect(verifies(n), 'on session ' + field + ' reached a verifier').toBeGreaterThan(before);
      }
    }

    // The off session's fields, changed in the store.
    const offNew: Record<string, unknown> = {
      id: idOf(71),
      project: 'other-project',
      mode: 'on',
      key: other.trust.fingerprint,
      publicKey: oOff.row.publicKey,
      from: plusSecond(FROM),
      deviceKey: oOff.row.deviceKey,
      deviceSignature: oOff.row.deviceSignature,
      switch: idOf(72),
    };
    for (const [field, value] of Object.entries(offNew)) {
      const w = await offWorld();
      const cache = newReverifyCache();
      const { c, n } = spies();
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(true);
      w.raw.prepare('DELETE FROM sessions WHERE id = ?').run(w.s.id);
      put(w.raw, 'sessions', { ...w.s, [field]: value });
      const before = verifies(n);
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a), 'off session ' + field).toBe(false);
      if (['publicKey', 'from', 'deviceSignature'].includes(field)) expect(verifies(n), 'off session ' + field + ' reached a verifier').toBeGreaterThan(before);
    }

    // The switch's fields, changed in the store (under the off answer) and in the row handed to chain.
    const switchNew: Record<string, unknown> = {
      id: idOf(73),
      project: 'other-project',
      to: 'on',
      deviceKey: oSw.deviceKey,
      from: plusSecond(FROM),
      authenticatorData: flipByte(oSw.authenticatorData as string, 35),
      clientDataJSON: oSw.clientDataJSON,
      signature: oSw.signature,
    };
    for (const [field, value] of Object.entries(switchNew)) {
      const w = await offWorld();
      const cache = newReverifyCache();
      const { c, n } = spies();
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(true);
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.sw)).toBe(true);
      w.raw.prepare('DELETE FROM switches WHERE id = ?').run(w.sw.id);
      put(w.raw, 'switches', { ...w.sw, [field]: value });
      const reached = field === 'authenticatorData' || field === 'signature';
      let before = verifies(n);
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a), 'switch ' + field + ' (stored)').toBe(false);
      if (reached) expect(verifies(n), 'switch ' + field + ' (stored) reached a verifier').toBeGreaterThan(before);
      before = verifies(n);
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain({ ...w.sw, [field]: value } as SwitchRow), 'switch ' + field + ' (handed)').toBe(false);
      if (reached) expect(verifies(n), 'switch ' + field + ' (handed) reached a verifier').toBeGreaterThan(before);
    }

    // The fields nothing signs and nothing checks against the key: a miss, checked again, and true.
    {
      const w = await onWorld();
      const cache = newReverifyCache();
      const { c, n } = spies();
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(true);
      const before = verifies(n);
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain({ ...w.a, at: '2026-12-03T10:02:00.000Z' })).toBe(true);
      expect(verifies(n), 'answer at').toBeGreaterThan(before);
    }
    for (const [field, value] of [
      ['begunAt', '2026-12-03T10:00:30.000Z'],
      ['startedAt', '2026-12-03T10:02:00.000Z'],
      ['endedAt', '2026-12-03T11:00:00.000Z'],
    ] as const) {
      const w = await onWorld();
      const cache = newReverifyCache();
      const { c, n } = spies();
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(true);
      w.raw.prepare('DELETE FROM sessions WHERE id = ?').run(w.s.id);
      put(w.raw, 'sessions', { ...w.s, [field]: value });
      const before = verifies(n);
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a), 'session ' + field).toBe(true);
      expect(verifies(n), 'session ' + field + ' checked again').toBeGreaterThan(before);
    }
    {
      const w = await offWorld();
      const cache = newReverifyCache();
      const { c, n } = spies();
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.sw)).toBe(true);
      const before = verifies(n);
      expect(await reverifier(w.db, w.ch.trust, cache, c).chain({ ...w.sw, usedAt: '2026-12-03T10:05:00.000Z' }), 'switch usedAt').toBe(true);
      expect(verifies(n), 'switch usedAt checked again').toBeGreaterThan(before);
    }
  });

  it('R1: an on session carries no device fields, and an off session no assertion', async () => {
    const on = await onWorld();
    const dev = Buffer.from((await madeUpKey()).raw65).toString('base64url');
    for (const post of [{ deviceKey: dev }, { deviceSignature: on.a.signature }, { switch: idOf(9) }, { publicKey: null }, { key: null }]) {
      expect(await check(on.db, on.ch.trust, { ...on.s, ...post }), JSON.stringify(post)).toBe(false);
    }
    const off = await offWorld();
    for (const post of [
      { authenticatorData: on.s.authenticatorData },
      { clientDataJSON: on.s.clientDataJSON },
      { signature: on.s.signature },
      { deviceSignature: null },
      { deviceKey: null },
      { publicKey: null },
      { switch: null },
    ]) {
      expect(await check(off.db, off.ch.trust, { ...off.s, ...post }), JSON.stringify(post)).toBe(false);
    }
  });

  it('R1: a switch needs its use and its assertion', async () => {
    const ch = await makeChains();
    const sw = await ch.onSwitch(idOf(1));
    const db = answersD1().db;
    for (const post of [{ usedAt: null }, { authenticatorData: null }, { clientDataJSON: null }, { signature: null }]) {
      expect(await check(db, ch.trust, { ...sw, ...post }), JSON.stringify(post)).toBe(false);
    }
  });

  it('no key, no chain', async () => {
    const w = await onWorld();
    const { c, n } = spies();
    expect(await reverifier(w.db, null, newReverifyCache(), c).chain(w.a)).toBe(false);
    expect(n).toEqual({ sha: 0, der: 0, raw: 0, outside: 0, keyHashes: 0 });
  });

  it('shapes before a hash: a misshapen row reaches no hash', async () => {
    const w = await onWorld();
    const { c, n } = spies();
    const rv = reverifier(w.db, w.ch.trust, newReverifyCache(), c);
    const bad: unknown[] = [
      { ...w.a, day: '2026-02-30' },
      { ...w.a, kind: 'other' },
      { ...w.a, text: '' },
      { ...w.a, signature: 'A'.repeat(85) },
      { ...w.a, rev: 'zz'.repeat(32) },
      { ...w.a, builtFrom: 'abc' },
      { ...w.a, item: 'Q 1' },
      { ...w.a, choice: 'maybe' },
      { ...w.a, project: 'Bad Project' },
      { ...w.a, session: w.a.session.toLowerCase().replace(/0/g, 'a') },
      { ...w.a, at: '2026-12-03T10:01:00Z' },
      { ...w.s, mode: 'maybe' },
      { ...w.s, begunAt: '2026-12-03T10:00:00Z' },
      { ...w.s, until: 'later' },
      { ...w.a, id: w.a.id.toLowerCase().replace(/0/g, 'a') },
      { ...w.s, from: '2026-12-03T10:00:00+00:00' },
    ];
    for (const row of bad) expect(await rv.chain(row as Row), JSON.stringify(row)).toBe(false);
    expect(n).toEqual({ sha: 0, der: 0, raw: 0, outside: 0, keyHashes: 0 });
  });

  it('a chain verified once is served from the cache', async () => {
    const w = await onWorld();
    const cache = newReverifyCache();
    const { c, n } = spies();
    expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(true);
    expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(true);
    expect(n.raw).toBe(1);
  });

  it("a mirrored signature of a stored row is checked again, not served from the isolate's cache", async () => {
    const w = await onWorld();
    const cache = newReverifyCache();
    const { c, n } = spies();
    expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(true);
    const rawBefore = n.raw;
    const mirrored = { ...w.a, signature: mirror(w.a.signature) };
    expect(mirrored.signature).not.toBe(w.a.signature);
    expect(await reverifier(w.db, w.ch.trust, cache, c).chain(mirrored)).toBe(true);
    expect(n.raw).toBeGreaterThan(rawBefore);
    // The session's DER signature, made into (r, n - s) and encoded again.
    const der = base64urlDecode(w.s.signature as string) as Uint8Array;
    const rLen = der[3];
    const sBytes = der.subarray(6 + rLen);
    const rBytes = der.subarray(4, 4 + rLen);
    const pad = (b: Uint8Array) => {
      const out = new Uint8Array(32);
      const trimmed = b[0] === 0 ? b.subarray(1) : b;
      out.set(trimmed, 32 - trimmed.length);
      return out;
    };
    const rawSig = new Uint8Array(64);
    rawSig.set(pad(rBytes), 0);
    rawSig.set(pad(sBytes), 32);
    const mirroredDer = base64urlEncode(rawToDer(base64urlDecode(mirror(base64urlEncode(rawSig))) as Uint8Array));
    expect(mirroredDer).not.toBe(w.s.signature);
    const derBefore = n.der;
    w.raw.prepare('DELETE FROM sessions WHERE id = ?').run(w.s.id);
    put(w.raw, 'sessions', { ...w.s, signature: mirroredDer });
    expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(true);
    expect(n.der).toBeGreaterThan(derBefore);
  });

  it('R11: another key, or another host, is a miss', async () => {
    const w = await onWorld();
    const cache = newReverifyCache();
    const { c, n } = spies();
    expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(true);
    const other = await makeChains();
    // Another key is refused before any hash or verifier: the session's key is not its fingerprint.
    const fresh = spies();
    expect(await reverifier(w.db, other.trust, cache, fresh.c).chain(w.a)).toBe(false);
    expect(fresh.n).toEqual({ sha: 0, der: 0, raw: 0, outside: 0, keyHashes: 0 });
    // A switch has no key field of its own: only the trust's key keeps one trust's cached switch from another's.
    const sw = await w.ch.onSwitch(idOf(20));
    expect(await reverifier(w.db, w.ch.trust, cache, c).chain(sw)).toBe(true);
    const derBefore = n.der;
    expect(await reverifier(w.db, { ...w.ch.trust, fingerprint: other.trust.fingerprint, spki: other.trust.spki }, cache, c).chain(sw)).toBe(false);
    expect(n.der).toBeGreaterThan(derBefore);
    // The same fingerprint over another key is a miss too: the key itself is in the cache key.
    const derBefore2 = n.der;
    expect(await reverifier(w.db, { ...w.ch.trust, spki: other.trust.spki }, cache, c).chain(sw)).toBe(false);
    expect(n.der).toBeGreaterThan(derBefore2);
    expect(await reverifier(w.db, { ...w.ch.trust, hostname: 'other.example.test' }, cache, c).chain(w.a)).toBe(false);
    expect(await reverifier(w.db, w.ch.trust, cache, c).chain(w.a)).toBe(true);
  });

  it('a session found false is not cached, and a failing row spends the budget', async () => {
    const ch = await makeChains();
    const db = answersD1().db;
    const { row } = await ch.onSession(idOf(1));
    const bad = { ...row, signature: flipByte(row.signature as string) };
    const cache = newReverifyCache();
    expect(await reverifier(db, ch.trust, cache, spies().c).chain(bad)).toBe(false);
    expect(cache.size).toBe(0);
    expect(await reverifier(db, ch.trust, cache, spies().c).chain(bad)).toBe(false);

    const w = await onWorld();
    const forged: AnswerRow[] = [];
    for (let i = 0; i < REVERIFY_PER_CALL + 5; i++) forged.push(await w.ch.answer(idOf(200 + i), w.s, w.sessionKey, {}, { text: 'changed' }));
    const { c, n } = spies();
    const rv = reverifier(w.db, w.ch.trust, newReverifyCache(), c);
    for (const r of forged) expect(await rv.chain(r)).toBe(false);
    expect(n.raw).toBe(REVERIFY_PER_CALL);
  });

  it("the trusted key is hashed once a reverifier, however many chains it checks", async () => {
    const w = await offWorld();
    const { c, n } = spies();
    const rv = reverifier(w.db, w.ch.trust, newReverifyCache(), c);
    for (const r of [w.a, w.s, w.sw]) expect(await rv.chain(r)).toBe(true);
    expect(w.ch.trust.spki.length).toBe(91);
    expect(n.keyHashes).toBe(1);
  });

  it('every cache key is a full SHA-256 in lower-case hex', async () => {
    const on = await onWorld();
    const off = await offWorld();
    const cache = newReverifyCache();
    for (const [w, rows] of [[on, [on.a, on.s]], [off, [off.a, off.s, off.sw]]] as const) {
      for (const r of rows) expect(await reverifier(w.db, w.ch.trust, cache, spies().c).chain(r)).toBe(true);
    }
    expect(cache.size).toBeGreaterThan(0);
    for (const k of cache.keys()) expect(k).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a cached session handed back changed in a field the key must hold is checked again', async () => {
    const w = await onWorld();
    const cache = newReverifyCache();
    expect(await reverifier(w.db, w.ch.trust, cache, spies().c).chain(w.s)).toBe(true);
    const handed = async (post: Partial<SessionRow>) => reverifier(w.db, w.ch.trust, cache, spies().c).chain({ ...w.s, ...post });
    expect(await handed({ id: idOf(9) }), 'id').toBe(false);
    expect(await handed({ until: minusSecond(UNTIL) }), 'until').toBe(false);
    // A character moved across the boundary of two neighbouring fields still shapes as both.
    const cd = w.s.clientDataJSON as string;
    expect(await handed({ authenticatorData: (w.s.authenticatorData as string) + cd[0], clientDataJSON: cd.slice(1) }), 'boundary').toBe(false);
    // The stored `until`, one second earlier, under the answer that names it.
    const answerCache = newReverifyCache();
    expect(await reverifier(w.db, w.ch.trust, answerCache, spies().c).chain(w.a)).toBe(true);
    w.raw.prepare('DELETE FROM sessions WHERE id = ?').run(w.s.id);
    put(w.raw, 'sessions', { ...w.s, until: minusSecond(UNTIL) });
    expect(await reverifier(w.db, w.ch.trust, answerCache, spies().c).chain(w.a), 'stored until').toBe(false);
  });

  it("an answer's session must be the session its signature names", async () => {
    const ch = await makeChains();
    const t = answersD1();
    const a = await ch.onSession(idOf(1));
    const b = await ch.onSession(idOf(2));
    put(t.raw, 'sessions', a.row);
    put(t.raw, 'sessions', b.row);
    // Signed over session B, naming session A; a store that answers A's lookup with B would pass it without the id check.
    const ans = await ch.answer(idOf(3), b.row, b.sessionKey, {}, { session: a.row.id });
    const lying: D1Like = {
      batch: (x) => t.db.batch(x),
      prepare: (sql) => ({
        bind: (...v: unknown[]) => t.db.prepare(sql).bind(...(sql.includes('FROM sessions') ? [v[0], b.row.id] : v)),
      }),
    };
    expect(await check(lying, ch.trust, ans)).toBe(false);
    expect(await check(lying, ch.trust, await ch.answer(idOf(4), b.row, b.sessionKey, {}, { session: b.row.id }))).toBe(true);
  });

  it('R7: the bound', async () => {
    const w = await onWorld();
    const rows: AnswerRow[] = [];
    for (let i = 0; i < REVERIFY_PER_CALL + 1; i++) rows.push(await w.ch.answer(idOf(100 + i), w.s, w.sessionKey));
    const cache = newReverifyCache();
    const { c, n } = spies();
    const first = reverifier(w.db, w.ch.trust, cache, c);
    const got: boolean[] = [];
    for (const r of rows) got.push(await first.chain(r));
    expect(got.slice(0, REVERIFY_PER_CALL).every((x) => x)).toBe(true);
    expect(got[REVERIFY_PER_CALL]).toBe(false);
    expect(n.raw).toBe(REVERIFY_PER_CALL);
    expect(n.der).toBe(1);
    const second = reverifier(w.db, w.ch.trust, cache, c);
    for (const r of rows) expect(await second.chain(r)).toBe(true);
    expect(n.raw).toBe(REVERIFY_PER_CALL + 1);
    expect(n.der).toBe(1);
  });

  it("the trust's key is copied when the reverifier is made", async () => {
    const w = await onWorld();
    const trust = { ...w.ch.trust, spki: new Uint8Array(w.ch.trust.spki) };
    const rv = reverifier(w.db, trust, newReverifyCache(), spies().c);
    trust.spki[5] ^= 0xff;
    expect(await rv.chain(w.a)).toBe(true);
  });

  it('the cache keeps at most REVERIFY_CACHE_MAX chains', () => {
    const cache = newReverifyCache();
    for (let i = 0; i <= REVERIFY_CACHE_MAX; i++) cachePut(cache, 'k' + i);
    expect(cache.size).toBe(REVERIFY_CACHE_MAX);
    expect(cache.has('k0')).toBe(false);
    expect(cache.has('k1')).toBe(true);
    expect(cache.has('k' + REVERIFY_CACHE_MAX)).toBe(true);
  });

  it('nothing throws', async () => {
    const w = await onWorld();
    const throwing = {
      get kind(): string {
        throw new Error('a getter that throws');
      },
    };
    const refuse = (c: ChainCrypto, db: D1Like = w.db) => reverifier(db, w.ch.trust, newReverifyCache(), c);
    const real = spies().c;
    for (const row of [throwing, null, undefined, 42, 'text', [], {}]) {
      await expect(refuse(real).chain(row as unknown as Row)).resolves.toBe(false);
    }
    const hasher: ChainCrypto = { ...real, sha256: async () => { throw new Error('no hash'); } };
    await expect(refuse(hasher).chain(w.a)).resolves.toBe(false);
    const raw: ChainCrypto = { ...real, verifyRaw: async () => { throw new Error('no verify'); } };
    await expect(refuse(raw).chain(w.a)).resolves.toBe(false);
    const db = { prepare: () => { throw new Error('no prepare'); }, batch: async () => [] } as unknown as D1Like;
    await expect(refuse(real, db).chain(w.a)).resolves.toBe(false);
  });

  it('each field of a row is read once', async () => {
    const w = await onWorld();
    const reads: Record<string, number> = {};
    const row: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(w.a)) {
      reads[k] = 0;
      Object.defineProperty(row, k, { enumerable: true, get: () => (reads[k]++, v) });
    }
    await reverifier(w.db, w.ch.trust, newReverifyCache(), spies().c).chain(row as unknown as Row);
    for (const k of Object.keys(w.a)) expect(reads[k], k).toBe(1);
  });

  it('a row that is two kinds at once is refused', async () => {
    const w = await onWorld();
    const { c, n } = spies();
    const rv = reverifier(w.db, w.ch.trust, newReverifyCache(), c);
    expect(await rv.chain({ ...w.a, mode: 'on' } as unknown as Row)).toBe(false);
    expect(await rv.chain({ ...w.s, to: 'on' } as unknown as Row)).toBe(false);
    const sw = await w.ch.onSwitch(idOf(7));
    expect(await rv.chain(sw)).toBe(true);
    expect(await rv.chain({ ...sw, mode: 'off' } as unknown as Row)).toBe(false);
    expect(await rv.chain({ ...sw, kind: 'tap' } as unknown as Row)).toBe(false);
    expect(await rv.chain(w.s)).toBe(true);
    expect(await rv.chain({ ...w.s, kind: 'tap' } as unknown as Row)).toBe(false);
    expect(n.raw + n.der).toBe(2);
  });
});

describe('the row readers', () => {
  it('give a well-made row once and refuse each misshapen field', async () => {
    const ch = await makeChains();
    const dev = await madeUpKey();
    const on = await ch.onSession(idOf(1));
    const off = await ch.offSwitch(idOf(2), dev);
    const offS = await ch.offSession(idOf(3), off, dev);
    const ans = await ch.answer(idOf(4), on.row, on.sessionKey);
    expect(sessionRowOf(on.row)).toEqual(on.row);
    expect(sessionRowOf(offS.row)).toEqual(offS.row);
    expect(switchRowOf(off)).toEqual(off);
    expect(answerRowOf(ans)).toEqual(ans);
    const same = <T>(read: (r: unknown) => T | null, good: object, bad: object[]) => {
      for (const b of bad) expect(read({ ...good, ...b }), JSON.stringify(b)).toBeNull();
    };
    same(sessionRowOf, on.row, [{ id: 'x' }, { project: 'Bad' }, { mode: 'maybe' }, { key: 'x' }, { publicKey: 'x' }, { from: '2026-12-03T10:00:00.000Z' }, { until: 'later' }, { authenticatorData: 'x' }, { clientDataJSON: '' }, { signature: 'x' }, { deviceKey: 'x' }, { deviceSignature: 'x' }, { switch: 'x' }, { begunAt: AT_SHORT }, { startedAt: AT_SHORT }, { endedAt: 5 }, { id: undefined }]);
    same(switchRowOf, off, [{ id: 'x' }, { project: 'Bad' }, { to: 'maybe' }, { deviceKey: 'x' }, { from: 'x' }, { usedAt: AT_SHORT }, { authenticatorData: 'x' }, { clientDataJSON: '' }, { signature: 'x' }]);
    same(answerRowOf, ans, [{ id: 'x' }, { item: 'Q 1' }, { kind: 'other' }, { choice: 'maybe' }, { text: '' }, { text: 'a'.repeat(8001) }, { rev: 'x' }, { builtFrom: 'x' }, { day: '2026-02-30' }, { session: 'x' }, { signature: 'x' }, { at: AT_SHORT }]);
    expect(answerRowOf({ ...ans, text: 'a'.repeat(8000) })).not.toBeNull();
    expect(sessionRowOf({ ...offS.row, until: '-' })).not.toBeNull();
    for (const bad of [null, undefined, 4, 'x']) {
      expect(sessionRowOf(bad)).toBeNull();
      expect(switchRowOf(bad)).toBeNull();
      expect(answerRowOf(bad)).toBeNull();
      expect(issuedRowOf(bad)).toBeNull();
      expect(receiptRowOf(bad)).toBeNull();
    }
  });

  it('give an issued row and a receipt, and refuse the rest', () => {
    const issued = { answer: idOf(1), project: 'example-project', item: 'q-1', day: '2026-12-03', builtFrom: '0'.repeat(40), issuedAt: '2026-12-03T10:00:00.000Z', usedAt: null };
    expect(issuedRowOf(issued)).toEqual(issued);
    expect(issuedRowOf({ ...issued, usedAt: '2026-12-03T10:01:00.000Z' })).not.toBeNull();
    for (const b of [{ answer: 'x' }, { project: 'Bad' }, { item: 'Q' }, { day: '2026-02-30' }, { builtFrom: 'x' }, { issuedAt: 'x' }, { usedAt: 'x' }]) expect(issuedRowOf({ ...issued, ...b }), JSON.stringify(b)).toBeNull();
    const base = { answer: idOf(1), at: '2026-12-03T10:00:00.000Z' };
    const good = [
      { ...base, state: 'picked-up', commit: null, reason: null },
      { ...base, state: 'landed', commit: '0'.repeat(40), reason: null },
      { ...base, state: 'not-recorded', commit: null, reason: 'not-on-main' },
    ];
    for (const g of good) expect(receiptRowOf(g)).toEqual(g);
    const bad = [
      { ...base, state: 'picked-up', commit: '0'.repeat(40), reason: null },
      { ...base, state: 'picked-up', commit: null, reason: 'x' },
      { ...base, state: 'landed', commit: null, reason: null },
      { ...base, state: 'landed', commit: '0'.repeat(40), reason: 'x' },
      { ...base, state: 'not-recorded', commit: null, reason: null },
      { ...base, state: 'not-recorded', commit: '0'.repeat(40), reason: 'x' },
      { ...base, state: 'not-recorded', commit: null, reason: 'Not On Main' },
      { ...base, state: 'other', commit: null, reason: null },
      { ...good[0], answer: 'x' },
      { ...good[0], at: 'x' },
    ];
    for (const b of bad) expect(receiptRowOf(b), JSON.stringify(b)).toBeNull();
  });

  it('read a stored row by its column names', () => {
    const stored = { answer: idOf(1), project: 'example-project', item: 'q-1', day: '2026-12-03', built_from: '0'.repeat(40), issued_at: '2026-12-03T10:00:00.000Z', used_at: null };
    expect(issuedRowOfColumns(stored)).toEqual({ answer: idOf(1), project: 'example-project', item: 'q-1', day: '2026-12-03', builtFrom: '0'.repeat(40), issuedAt: '2026-12-03T10:00:00.000Z', usedAt: null });
    expect(issuedRowOfColumns({ ...stored, built_from: undefined })).toBeNull();
    expect(receiptRowOfColumns({ answer: idOf(1), project: 'example-project', state: 'landed', landed_commit: '0'.repeat(40), reason: null, at: '2026-12-03T10:00:00.000Z' })).toEqual({ answer: idOf(1), state: 'landed', commit: '0'.repeat(40), reason: null, at: '2026-12-03T10:00:00.000Z' });
    expect(sessionRowOfColumns(null)).toBeNull();
    expect(switchRowOfColumns({})).toBeNull();
    expect(answerRowOfColumns(7)).toBeNull();
  });

  it('read every column of the stored tables', async () => {
    const w = await offWorld();
    const read = async (sql: string, id: string) => w.db.prepare(sql).bind(id).first<Record<string, unknown>>();
    expect(sessionRowOfColumns(await read('SELECT * FROM sessions WHERE id = ?', w.s.id))).toEqual(w.s);
    expect(switchRowOfColumns(await read('SELECT * FROM switches WHERE id = ?', w.sw.id))).toEqual(w.sw);
    put(w.raw, 'answers', w.a);
    expect(answerRowOfColumns(await read('SELECT * FROM answers WHERE id = ?', w.a.id))).toEqual(w.a);
  });
});

describe('the Worker calls the verifiers only through the contract', () => {
  const dir = new URL('../src/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
  const text = (f: string) => readFileSync(new URL(f, dir), 'utf8');

  it('names the helpers and the WebCrypto verifier only where they belong', () => {
    expect(files).toContain('answers-store.ts');
    for (const f of files) {
      if (f !== 'passkey.ts') expect(text(f), f).not.toMatch(/webcryptoVerify(?:Der|Raw)\s*\(/);
      if (f !== 'passkey.ts' && f !== 'access.ts') expect(text(f), f).not.toMatch(/crypto\.subtle\.verify/);
    }
  });

  it('answers-store.ts hands a verifier to the contract and never calls one', () => {
    const t = text('answers-store.ts');
    expect(t).toMatch(/verifyPasskeyOver\(/);
    expect(t).toMatch(/verifyRawSignature\(/);
    expect(t).not.toMatch(/\.verify(?:Der|Raw)\s*\(/);
    expect(t).not.toMatch(/\bverify(?:Der|Raw)\s*\(/);
    // Each verifier goes to the contract unchanged, and from the reverifier's own fields.
    const rawCalls = t.match(/verifyRawSignature\(/g) ?? [];
    const rawUnchanged = t.match(/verifyRawSignature\((?:[^()]|\([^()]*\))*, verifyRaw\)/g) ?? [];
    expect(rawCalls.length).toBeGreaterThan(0);
    expect(rawUnchanged.length).toBe(rawCalls.length);
    const passkeyCalls = t.match(/verifyPasskeyOver\(/g) ?? [];
    const passkeyUnchanged = t.match(/verifyPasskeyOver\((?:[^()]|\([^()]*\))*\{ sha256, verifyDer \}\)/g) ?? [];
    expect(passkeyCalls.length).toBeGreaterThan(0);
    expect(passkeyUnchanged.length).toBe(passkeyCalls.length);
    for (const own of ['sha256 = h;', 'verifyDer = d;', 'verifyRaw = r;', 'const h = c.sha256;', 'const d = c.verifyDer;', 'const r = c.verifyRaw;']) {
      expect(t.split(own).length - 1, own).toBe(1);
    }
    expect(t.match(/\b(?:sha256|verifyDer|verifyRaw)\s*=[^=]/g)?.length).toBe(3);
    expect(t).not.toMatch(/\{[^}]*\bverify(?:Der|Raw)\b[^}]*\}\s*=/);
  });
});
