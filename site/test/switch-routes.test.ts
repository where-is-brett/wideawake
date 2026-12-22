import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_ID_RE, CERT_TIME_RE, base64urlEncode, switchJson } from '../../format/contract.js';
import { madeUpKey } from '../../format/test-p256.ts';
import { AT, FROM, HOST, P, UNTIL, flipByte, idOf, plusSecond, put } from './answer-chains.ts';
import { BEGIN_PATH, ENV_STATES, USE_PATH, WHO, switchWorld } from './fake-switch.ts';
import type { Assertion, SwitchWorld, Who } from './fake-switch.ts';

const NOW = Date.parse('2026-12-03T10:05:07.456Z');
const ROUTES: { name: string; path: string; body: unknown }[] = [
  { name: 'begin', path: BEGIN_PATH, body: { to: 'on' } },
  { name: 'use', path: USE_PATH, body: {} },
];

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('../../format/contract.js');
  vi.resetModules();
});

const begin = (w: SwitchWorld, body: unknown, who: Who = 'owner') => w.call(who, 'POST', BEGIN_PATH, body);
const ASSERTION_FIELDS = ['authenticatorData', 'clientDataJSON', 'signature'];
const holdsAssertion = (text: string): boolean => ASSERTION_FIELDS.some((f) => text.includes(f));

describe.each(ROUTES)('the gate, end to end, through the real routes.ts: $name', ({ path, body }) => {
  it('another reader and the Mac get 403 in every state, and no new table is read', async () => {
    const w = await switchWorld();
    for (const state of ENV_STATES) {
      for (const who of ['sam', 'mac'] as const) {
        const res = await w.call(who, 'POST', path, body, w.envWith(state.overlay));
        expect(res.status, `${state.name} ${who}`).toBe(403);
        expect(w.newTables(), `${state.name} ${who}`).toEqual([]);
      }
    }
  });

  it('no caller at all gets 403 in every state, and no new table is read', async () => {
    const w = await switchWorld();
    for (const state of ENV_STATES) {
      const res = await w.call('nobody', 'POST', path, body, w.envWith(state.overlay));
      expect(res.status, state.name).toBe(403);
      expect(w.newTables(), state.name).toEqual([]);
    }
  });

  it('the owner gets 404 in every state but ANSWERS and CHECK_OFF both live, and no new table is read', async () => {
    const w = await switchWorld();
    for (const state of ENV_STATES.filter((s) => !s.live)) {
      const res = await w.call('owner', 'POST', path, body, w.envWith(state.overlay));
      expect(res.status, state.name).toBe(404);
      expect(w.newTables(), state.name).toEqual([]);
    }
  });

  it('the owner reaches the route when both are live', async () => {
    const w = await switchWorld();
    for (const state of ENV_STATES.filter((s) => s.live)) {
      const res = await w.call('owner', 'POST', path, body, w.envWith(state.overlay));
      expect([403, 404], state.name).not.toContain(res.status);
      if (path === BEGIN_PATH) expect(res.status, state.name).toBe(201);
    }
  });
});

describe('the begin route', () => {
  it('switch off begins a pending row and answers no more than its three values', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const w = await switchWorld();
    const deviceKey = await w.deviceKeyText();
    const res = await begin(w, { to: 'off', deviceKey });
    expect(res.status).toBe(201);
    const out = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(['switch', 'from', 'rpId']);
    expect(out.switch).toMatch(ANSWER_ID_RE);
    expect(out.from).toMatch(CERT_TIME_RE);
    expect(out.from).toBe('2026-12-03T10:05:07Z');
    expect(out.rpId).toBe(HOST);
    const rows = w.switches();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      id: out.switch,
      project: rows[0]!.project,
      to_mode: 'off',
      device_key: deviceKey,
      from_at: out.from,
      used_at: null,
      authenticator_data: null,
      client_data_json: null,
      signature: null,
    });
  });

  it('switch on begins a pending row with no device key', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const w = await switchWorld();
    const res = await begin(w, { to: 'on' });
    expect(res.status).toBe(201);
    const out = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(out)).toEqual(['switch', 'from', 'rpId']);
    expect(out.switch).toMatch(ANSWER_ID_RE);
    expect(out.from).toBe('2026-12-03T10:05:07Z');
    expect(out.rpId).toBe(HOST);
    const rows = w.switches();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: out.switch, to_mode: 'on', device_key: null, from_at: out.from, used_at: null, authenticator_data: null, client_data_json: null, signature: null });
  });

  it('a body that is not one of the two shapes is 400 and writes nothing', async () => {
    const w = await switchWorld();
    const deviceKey = await w.deviceKeyText();
    const first05 = 'BQ' + 'A'.repeat(85);
    const bodies: [string, unknown][] = [
      ['empty object', {}],
      ['off without a key', { to: 'off' }],
      ['on with a key', { to: 'on', deviceKey }],
      ['another direction', { to: 'x' }],
      ['a key starting 0x05', { to: 'off', deviceKey: first05 }],
      ['an extra key', { to: 'on', extra: 1 }],
      ['an extra key beside off', { to: 'off', deviceKey, extra: 1 }],
      ['a null key with on', { to: 'on', deviceKey: null }],
      ['a null body', 'null'],
      ['an array', []],
      ['not JSON', 'not json'],
    ];
    for (const [name, body] of bodies) {
      const res = await begin(w, body);
      expect(res.status, name).toBe(400);
      expect(w.switches(), name).toEqual([]);
    }
  });

  it('a device key that is not a point on the curve is 400 and stores nothing', async () => {
    const w = await switchWorld();
    const res = await begin(w, { to: 'off', deviceKey: 'B' + 'A'.repeat(86) });
    expect(res.status).toBe(400);
    expect(w.switches()).toEqual([]);
    expect(w.newTables()).toEqual([]);
  });

  it('refuses a body with key material', async () => {
    const w = await switchWorld();
    const deviceKey = await w.deviceKeyText();
    const res = await begin(w, { to: 'off', deviceKey, jwk: { d: 'x' } });
    expect(res.status).toBe(400);
    expect(w.switches()).toEqual([]);
    expect(w.newTables()).toEqual([]);
  });

  it('a refused write is 422 guard', async () => {
    const w = await switchWorld();
    w.raw.exec('CREATE TRIGGER t AFTER INSERT ON switches BEGIN DELETE FROM switches WHERE id = NEW.id; END');
    const res = await begin(w, { to: 'on' });
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'guard' });
    expect(w.switches()).toEqual([]);
  });

  it('R10: no answer of this route holds an assertion field', async () => {
    const w = await switchWorld();
    const deviceKey = await w.deviceKeyText();
    const bodies: unknown[] = [{ to: 'off', deviceKey }, { to: 'on' }, {}, { to: 'off' }, { to: 'on', deviceKey }, { to: 'off', deviceKey: 'B' + 'A'.repeat(86) }, { to: 'off', deviceKey, jwk: { d: 'x' } }, 'not json'];
    for (const body of bodies) {
      const res = await begin(w, body);
      expect(holdsAssertion(await res.text()), JSON.stringify(body)).toBe(false);
    }
    w.raw.exec('CREATE TRIGGER t AFTER INSERT ON switches BEGIN DELETE FROM switches WHERE id = NEW.id; END');
    const refused = await begin(w, { to: 'on' });
    expect(refused.status).toBe(422);
    expect(holdsAssertion(await refused.text())).toBe(false);
    for (const who of WHO.filter((x) => x !== 'owner')) expect(holdsAssertion(await (await begin(w, { to: 'on' }, who)).text()), who).toBe(false);
  });

  it('a flipped working value fails closed (Question 7)', async () => {
    for (const flipped of [{ OFF_MAX_MS: 600_000 }, { SWITCH_ON_NEEDS_CHECK: false }]) {
      vi.resetModules();
      vi.doMock('../../format/contract.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...flipped }));
      const { switchWorld: fresh } = await import('./fake-switch.ts');
      const w = await fresh();
      const deviceKey = await w.deviceKeyText();
      for (const { path, body } of [{ path: BEGIN_PATH, body: { to: 'off', deviceKey } }, { path: USE_PATH, body: {} }]) {
        const res = await w.call('owner', 'POST', path, body);
        expect(res.status, `${JSON.stringify(flipped)} ${path}`).toBe(404);
        expect(await res.json()).toEqual({ error: 'Not found' });
        expect(w.newTables(), `${JSON.stringify(flipped)} ${path}`).toEqual([]);
      }
      vi.doUnmock('../../format/contract.js');
    }
  });
});

// The use route. T0 is the Worker's clock; a begin at T0 keeps `from` at T0 exactly (whole seconds).
const T0 = Date.parse('2026-12-03T10:05:07.000Z');
const T0_TEXT = '2026-12-03T10:05:07Z';
const T0_ISO = '2026-12-03T10:05:07.000Z';

/** A world whose Worker clock reads T0. */
async function clocked(): Promise<SwitchWorld> {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  return switchWorld();
}

interface Made {
  id: string;
  from: string;
  deviceKey: string | null;
  /** The text the page signs. */
  text: string;
}

/** A begun switch, and the text its page signs over. */
async function made(w: SwitchWorld, to: 'on' | 'off', deviceKey?: string): Promise<Made> {
  const key = to === 'off' ? (deviceKey ?? (await w.deviceKeyText())) : null;
  const res = await begin(w, key === null ? { to } : { to, deviceKey: key });
  expect(res.status).toBe(201);
  const out = (await res.json()) as { switch: string; from: string };
  const text = key === null ? switchJson({ switch: out.switch, project: P, to: 'on', from: out.from }) : switchJson({ switch: out.switch, project: P, to: 'off', deviceKey: key, from: out.from });
  return { id: out.switch, from: out.from, deviceKey: key, text };
}

const useIt = (w: SwitchWorld, m: { id: string }, a: Assertion, who: Who = 'owner', extra: object = {}) => w.call(who, 'POST', USE_PATH, { switch: m.id, ...a, ...extra });

interface Shown {
  mode: string;
  switchFrom: string | null;
  switchAt: string | null;
  offOffered: boolean;
  trustedKey: { fingerprint: string; from: string };
}
const shown = async (w: SwitchWorld): Promise<Shown> => ((await (await w.call('owner', 'GET', '/api/state')).json()) as { answering: Shown }).answering;

/** One started and one begun session of the on mode, open. */
async function openSessions(w: SwitchWorld, ids: [string, string]): Promise<void> {
  const { row } = await w.chains.onSession(ids[0]);
  put(w.raw, 'sessions', row);
  put(w.raw, 'sessions', { id: ids[1], project: P, mode: 'on', from: FROM, until: UNTIL, begunAt: AT });
}
const ends = (w: SwitchWorld): (string | null)[] => (w.raw.prepare('SELECT ended_at FROM sessions ORDER BY id').all() as { ended_at: string | null }[]).map((r) => r.ended_at);

describe('the use route', () => {
  it('switch off: a verified assertion uses the switch, ends every open or begun session, and the mode is off', async () => {
    const w = await clocked();
    await openSessions(w, [idOf(50), idOf(51)]);
    const m = await made(w, 'off');
    const a = await w.assertionOver(m.text);
    const res = await useIt(w, m, a);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(w.switches()).toEqual([
      { id: m.id, project: P, to_mode: 'off', device_key: m.deviceKey, from_at: m.from, used_at: T0_ISO, authenticator_data: a.authenticatorData, client_data_json: a.clientDataJSON, signature: a.signature },
    ]);
    expect(ends(w)).toEqual([T0_ISO, T0_ISO]);
    expect(await shown(w)).toMatchObject({ mode: 'off', switchFrom: m.from, offOffered: true, trustedKey: { fingerprint: w.chains.trust.fingerprint, from: '2026-12-01' } });
    expect(await shown(w)).toEqual({ mode: 'off', switchFrom: m.from, switchAt: T0_ISO, offOffered: true, trustedKey: { fingerprint: w.chains.trust.fingerprint, from: '2026-12-01' } });
  });

  it('switch on: the same, and the mode is on', async () => {
    const w = await clocked();
    const off = await made(w, 'off');
    expect((await useIt(w, off, await w.assertionOver(off.text))).status).toBe(204);
    expect((await shown(w)).mode).toBe('off');
    w.clock.skewMs = 60_000;
    await openSessions(w, [idOf(50), idOf(51)]);
    const on = await made(w, 'on');
    const a = await w.assertionOver(on.text);
    const res = await useIt(w, on, a);
    expect(res.status).toBe(204);
    expect(w.switches().find((r) => r.id === on.id)).toMatchObject({ to_mode: 'on', device_key: null, used_at: new Date(T0 + 60_000).toISOString(), authenticator_data: a.authenticatorData, client_data_json: a.clientDataJSON, signature: a.signature });
    expect(ends(w)).toEqual([new Date(T0 + 60_000).toISOString(), new Date(T0 + 60_000).toISOString()]);
    expect(await shown(w)).toMatchObject({ mode: 'on', switchFrom: on.from });
  });

  const text8 = (s: string): Uint8Array => new TextEncoder().encode(s);
  const REASONS: [string, (w: SwitchWorld, text: string) => Promise<Assertion>][] = [
    ['challenge', (w, t) => w.assertionOver(t, { challengeOverride: new Uint8Array(32).fill(7) })],
    ['origin', (w, t) => w.assertionOver(t, { origin: 'https://other.example.test' })],
    ['cross-origin', (w, t) => w.assertionOver(t, { crossOrigin: true })],
    ['top-origin', (w, t) => w.assertionOver(t, { topOrigin: 'https://other.example.test' })],
    ['site-name', (w, t) => w.assertionOver(t, { hostname: 'other.example.test' })],
    ['user-present', (w, t) => w.assertionOver(t, { userPresent: false })],
    ['unlock-check', (w, t) => w.assertionOver(t, { userVerified: false })],
    ['signature', async (w, t) => {
      const a = await w.assertionOver(t);
      return { ...a, signature: flipByte(a.signature) };
    }],
    ['encoding', async (w, t) => ({ ...(await w.assertionOver(t)), clientDataJSON: base64urlEncode(text8('not json')) })],
    ['type', (w, t) => w.assertionOver(t, { type: 'webauthn.create' })],
  ];

  it.each(REASONS)('every AssertionFail of the assertion is 422 with its word, and nothing is written: %s', async (reason, make) => {
    const w = await clocked();
    await openSessions(w, [idOf(50), idOf(51)]);
    const m = await made(w, 'off');
    const before = w.switches();
    const res = await useIt(w, m, await make(w, m.text));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: reason });
    expect(w.switches()).toEqual(before);
    expect(w.switches()[0]!.used_at).toBeNull();
    expect(ends(w)).toEqual([null, null]);
  });

  it('the challenge is rebuilt from the kept row, never from the request', async () => {
    const w = await clocked();
    await openSessions(w, [idOf(50), idOf(51)]);
    const m = await made(w, 'off');
    const other = await w.deviceKeyText();
    const base = { switch: m.id, project: P, to: 'off' as const, deviceKey: m.deviceKey as string, from: m.from };
    const texts = {
      'another deviceKey': switchJson({ ...base, deviceKey: other }),
      'another from': switchJson({ ...base, from: plusSecond(m.from) }),
      'to changed': switchJson({ switch: m.id, project: P, to: 'on', from: m.from }),
    };
    for (const [name, text] of Object.entries(texts)) {
      const res = await useIt(w, m, await w.assertionOver(text));
      expect(res.status, name).toBe(422);
      expect(await res.json(), name).toEqual({ error: 'challenge' });
    }
    expect(w.switches()[0]!.used_at).toBeNull();
    expect(ends(w)).toEqual([null, null]);
  });

  it('R7: a pending row changed in the store only makes the switch fail', async () => {
    const w = await clocked();
    const m = await made(w, 'off');
    w.raw.prepare('UPDATE switches SET device_key = ? WHERE id = ?').run(await w.deviceKeyText(), m.id);
    const res = await useIt(w, m, await w.assertionOver(m.text));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'challenge' });
    expect(w.switches()[0]!.used_at).toBeNull();
    expect(await shown(w)).toMatchObject({ mode: 'on', switchFrom: null });
  });

  it('an id not issued, one already used, and one older than ten minutes are 409', async () => {
    const w = await clocked();
    const used = await made(w, 'on');
    const aged = await made(w, 'on');
    const edge = await made(w, 'on');
    const unknown = { id: idOf(999), text: used.text };
    const a = await w.assertionOver(used.text);
    expect((await useIt(w, used, a)).status).toBe(204);
    const kept = w.switches().find((r) => r.id === used.id);

    const replay = await useIt(w, used, a);
    expect(replay.status).toBe(409);
    expect(await replay.json()).toEqual({ error: 'used' });
    expect(w.switches().find((r) => r.id === used.id)).toEqual(kept);

    const never = await useIt(w, unknown, a);
    expect(never.status).toBe(409);
    expect(await never.json()).toEqual({ error: 'stale' });

    w.clock.skewMs = 600_000;
    expect((await useIt(w, edge, await w.assertionOver(edge.text))).status).toBe(204);
    w.clock.skewMs = 600_001;
    const old = await useIt(w, aged, await w.assertionOver(aged.text));
    expect(old.status).toBe(409);
    expect(await old.json()).toEqual({ error: 'stale' });
    expect(w.switches().find((r) => r.id === aged.id)!.used_at).toBeNull();
  });

  it('R5: the switch is ordered by signed from, never by when it was used', async () => {
    const w = await clocked();
    const off = await made(w, 'off');
    expect((await useIt(w, off, await w.assertionOver(off.text))).status).toBe(204);
    expect((await shown(w)).mode).toBe('off');
    // A genuine on switch whose kept `from` is earlier, used later: the off switch still wins.
    put(w.raw, 'switches', await w.chains.onSwitch(idOf(70), { from: '2026-12-03T09:00:00Z' }, { usedAt: '2026-12-03T10:30:00.000Z' }));
    expect(await shown(w)).toMatchObject({ mode: 'off', switchFrom: off.from });
    // An unverified on row with the latest `from` makes it on.
    put(w.raw, 'switches', await w.chains.onSwitch(idOf(71), {}, { from: '2026-12-03T11:00:00Z' }));
    expect(await shown(w)).toMatchObject({ mode: 'on', switchFrom: '2026-12-03T11:00:00Z' });
    // The residual: a far-future unverified on row stays the latest switch, so every later switch-off reads on.
    put(w.raw, 'switches', await w.chains.onSwitch(idOf(72), {}, { from: '2099-01-01T00:00:00Z' }));
    w.clock.skewMs = 120_000;
    const later = await made(w, 'off');
    expect((await useIt(w, later, await w.assertionOver(later.text))).status).toBe(204);
    expect(await shown(w)).toMatchObject({ mode: 'on', switchFrom: '2099-01-01T00:00:00Z' });
  });

  /**
   * Plants a trigger inside the batch's own transaction, as it begins: a trigger planted earlier makes the store's
   * schema check refuse the pending read first (409 stale), so only a late one reaches the batch.
   */
  const plantAtBatch = (w: SwitchWorld, sql: string): void => {
    const exec = w.raw.exec.bind(w.raw);
    w.raw.exec = (text: string): void => {
      exec(text);
      if (text === 'BEGIN') {
        w.raw.exec = exec;
        exec(sql);
      }
    };
  };

  it('the switch batch: a write that fails in it is 422 guard and ends nothing', async () => {
    const w = await clocked();
    await openSessions(w, [idOf(50), idOf(51)]);
    const m = await made(w, 'off');
    // Planted inside the batch's own transaction: planted earlier, the schema guard refuses `pendingSwitch` and the route answers 409 `stale` first.
    // The update of `switches` runs first and the update of `sessions` then fails: the transaction undoes both.
    plantAtBatch(w, "CREATE TRIGGER t BEFORE UPDATE ON sessions BEGIN SELECT RAISE(ABORT, 'refused'); END");
    const res = await useIt(w, m, await w.assertionOver(m.text));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'guard' });
    expect(w.switches()[0]!.used_at).toBeNull();
    expect(ends(w)).toEqual([null, null]);
  });

  it("the switch batch: a swallowed switches update is 422 guard and the project's sessions are ended", async () => {
    const w = await clocked();
    await openSessions(w, [idOf(50), idOf(51)]);
    const m = await made(w, 'off');
    // Planted inside the batch's own transaction: planted earlier, the schema guard refuses `pendingSwitch` and the route answers 409 `stale` first.
    // Nothing throws, so the batch commits; the guard then finds the planted trigger. Ending sessions is the safe direction.
    plantAtBatch(w, 'CREATE TRIGGER t BEFORE UPDATE ON switches BEGIN SELECT RAISE(IGNORE); END');
    const res = await useIt(w, m, await w.assertionOver(m.text));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'guard' });
    expect(w.switches()[0]!.used_at).toBeNull();
    expect(ends(w)).toEqual([T0_ISO, T0_ISO]);
  });

  it('refuses a body with key material', async () => {
    const w = await clocked();
    await openSessions(w, [idOf(50), idOf(51)]);
    const m = await made(w, 'off');
    const before = w.switches();
    const res = await useIt(w, m, await w.assertionOver(m.text), 'owner', { privateKey: {} });
    expect(res.status).toBe(400);
    expect(w.switches()).toEqual(before);
    expect(ends(w)).toEqual([null, null]);
  });

  it('a body that is not the four fields in their shapes is 400 and writes nothing', async () => {
    const w = await clocked();
    const m = await made(w, 'on');
    const a = await w.assertionOver(m.text);
    const whole = { switch: m.id, ...a };
    const bodies: [string, unknown][] = [
      ['empty', {}],
      ['no switch', { ...a }],
      ['a short switch id', { ...whole, switch: 'abc' }],
      ['a short authenticatorData', { ...whole, authenticatorData: 'AAAA' }],
      ['a misshapen clientDataJSON', { ...whole, clientDataJSON: '!' }],
      ['a long signature', { ...whole, signature: 'A'.repeat(97) }],
      ['a number for the signature', { ...whole, signature: 1 }],
      ['an extra key', { ...whole, extra: 1 }],
      ['an array', []],
      ['not JSON', 'not json'],
    ];
    for (const [name, body] of bodies) {
      const res = await w.call('owner', 'POST', USE_PATH, body);
      expect(res.status, name).toBe(400);
    }
    expect(w.switches()[0]!.used_at).toBeNull();
  });

  it('the Mac and another reader are 403', async () => {
    const w = await clocked();
    const m = await made(w, 'on');
    const a = await w.assertionOver(m.text);
    for (const who of ['sam', 'mac'] as const) {
      const res = await useIt(w, m, a, who);
      expect(res.status, who).toBe(403);
    }
    expect(w.switches()[0]!.used_at).toBeNull();
  });

  // The word `key` is the contract's for a trusted key that is not a P-256 key; settings never let one through, and
  // another made-up passkey is a P-256 key that does not verify, so its word is `signature`.
  it('a mail sign-in has no assertion to give: the owner with an assertion of another passkey is 422 signature', async () => {
    const w = await clocked();
    const m = await made(w, 'on');
    const res = await useIt(w, m, await w.assertionOver(m.text, { key: await madeUpKey() }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'signature' });
    expect(w.switches()[0]!.used_at).toBeNull();
  });

  it('R10: no reply body holds an assertion field', async () => {
    const w = await clocked();
    const ok = await made(w, 'on');
    const a = await w.assertionOver(ok.text);
    const replies: Response[] = [
      await useIt(w, ok, await w.assertionOver(ok.text, { userPresent: false })),
      await useIt(w, { id: idOf(999) }, a),
      await w.call('owner', 'POST', USE_PATH, { ...a }),
      await useIt(w, ok, a, 'sam'),
      await useIt(w, ok, a),
      await useIt(w, ok, a),
    ];
    expect(replies.map((r) => r.status)).toEqual([422, 409, 400, 403, 204, 409]);
    for (const r of replies) expect(holdsAssertion(await r.text())).toBe(false);
  });
});
