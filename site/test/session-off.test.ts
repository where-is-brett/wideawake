import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_MAX_MS, base64urlEncode, certJson, switchJson } from '../../format/contract.js';
import { madeUpKey, signRaw } from '../../format/test-p256.ts';
import type { MadeUpKey } from '../../format/test-p256.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { SESSION_PENDING_MS, d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { D1Like } from '../src/store.ts';
import { P, flipByte, idOf, makeChains, put } from './answer-chains.ts';
import { BEGIN_PATH, USE_PATH, assertionOver, switchWorld } from './fake-switch.ts';
import type { SwitchWorld } from './fake-switch.ts';

const BEGIN = '/api/answering/begin';
const START = '/api/answering/start';
const utf8 = (s: string) => new TextEncoder().encode(s);
const keyText = (k: MadeUpKey): string => base64urlEncode(k.raw65);

interface Row {
  id: string; mode: string; until_at: string; started_at: string | null; key: string | null; public_key: string | null;
  device_key: string | null; device_signature: string | null; switch: string | null; ended_at: string | null;
}
const rows = (w: SwitchWorld): Row[] => w.raw.prepare('SELECT * FROM sessions ORDER BY id').all() as unknown as Row[];
const rowOf = (w: SwitchWorld, id: string): Row | undefined => rows(w).find((r) => r.id === id);

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('../../format/contract.js');
  vi.resetModules();
});

/** The switch-off's signed time, before any session this file begins. */
const SW_FROM = '2026-12-03T09:00:00Z';

/** A genuine used switch-off in the store, under a device key of its own. */
async function putOff(w: SwitchWorld, id = idOf(900), from = SW_FROM) {
  const device = await madeUpKey();
  const sw = await w.chains.offSwitch(id, device, { from });
  put(w.raw, 'switches', sw);
  return { sw, device };
}

interface Begun { session: string; from: string; until: string; mode: string; rpId: string }
async function begunOf(w: SwitchWorld, mode: 'on' | 'off'): Promise<Begun> {
  const res = await w.call('owner', 'POST', BEGIN, {});
  expect(res.status).toBe(201);
  const b = (await res.json()) as Begun;
  expect(b.mode).toBe(mode);
  return b;
}

/** An off begun row put directly, as `begin` would keep it, so a case need not pass through the off begin. */
function putBegunOff(w: SwitchWorld, id = idOf(60)): Begun {
  const begunAt = new Date().toISOString();
  const from = begunAt.replace(/\.\d{3}Z$/, 'Z');
  put(w.raw, 'sessions', { id, project: P, mode: 'off', from, until: '-', begunAt });
  return { session: id, from, until: '-', mode: 'off', rpId: 'x' };
}

/** The off start body: `over` changes what is signed or sent, the device signs the certificate of the session unless it is given. */
async function offBody(device: MadeUpKey, b: Begun, over: Record<string, unknown> = {}, signer: MadeUpKey = device, fromSigned: string = b.from) {
  const publicKey = keyText(await madeUpKey());
  const cert = certJson({ session: b.session, project: P, mode: 'off', publicKey, from: fromSigned, until: '-' });
  const deviceSignature = base64urlEncode(await signRaw(signer, utf8(cert)));
  return { session: b.session, publicKey, deviceKey: keyText(device), deviceSignature, ...over };
}

/** A body of the on form's five keys, shaped right, signed by nobody that matters. */
async function onBody(w: SwitchWorld, session: string) {
  const a = await w.assertionOver('on form body');
  return { session, publicKey: keyText(await madeUpKey()), ...a };
}

const start = (w: SwitchWorld, body: unknown, e?: Record<string, unknown>) => w.call('owner', 'POST', START, body, e);

/** A store over the world's own database, reading under the trusted key as a reader's request does. */
function trustedStore(w: SwitchWorld) {
  const db = {
    prepare: (sql: string) => {
      if (!/^\s*(SELECT|PRAGMA|WITH)\b/i.test(sql)) throw new Error('this store only reads: ' + sql);
      return {
        bind: (...v: unknown[]) => ({
          sql,
          async run(): Promise<never> { throw new Error('this store only reads'); },
          async all<T>() { return { results: w.raw.prepare(sql).all(...(v as never[])) as T[] }; },
          async first<T>() { return (w.raw.prepare(sql).get(...(v as never[])) as T | undefined) ?? null; },
        }),
      };
    },
  } as unknown as D1Like;
  const verify = reverifier(db, w.chains.trust, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw });
  return d1AnswerStore(db, verify);
}

const touchesSwitches = (w: SwitchWorld): boolean => w.log.some((sql) => /\bswitches\b/.test(sql));

describe('begin follows the mode', () => {
  it('begin follows the mode: on while the check is on, off once switched off', async () => {
    const w = await switchWorld();
    const on = await begunOf(w, 'on');
    expect(Date.parse(on.until) - Date.parse(on.from)).toBe(SESSION_MAX_MS);
    await putOff(w);
    const off = await begunOf(w, 'off');
    expect(off.until).toBe('-');
    expect(off.rpId).toBe(on.rpId);
    expect(rowOf(w, off.session)?.until_at).toBe('-');
    expect(rowOf(w, off.session)?.mode).toBe('off');
  });

  it('an off begin with an extra key is 400 and stores nothing', async () => {
    const w = await switchWorld();
    await putOff(w);
    expect((await w.call('owner', 'POST', BEGIN, { x: 1 })).status).toBe(400);
    expect(rows(w)).toEqual([]);
  });

  it('CHECK_OFF missing: begin is on and reads no switch', async () => {
    const w = await switchWorld();
    await putOff(w);
    const res = await w.call('owner', 'POST', BEGIN, {}, w.envWith({ CHECK_OFF: undefined }));
    expect(res.status).toBe(201);
    expect(((await res.json()) as { mode: string }).mode).toBe('on');
    expect(touchesSwitches(w)).toBe(false);
  });

  it('R5: an off row that fails re-verification makes begin on', async () => {
    const w = await switchWorld();
    const device = await madeUpKey();
    const good = await w.chains.offSwitch(idOf(900), device, { from: SW_FROM });
    put(w.raw, 'switches', { ...good, signature: flipByte(good.signature as string) });
    await begunOf(w, 'on');
  });
});

describe('an off start', () => {
  it('an off start under the switch\'s device key starts a session that re-verifies', async () => {
    const w = await switchWorld();
    const { sw, device } = await putOff(w);
    const b = await begunOf(w, 'off');
    const body = await offBody(device, b);
    const res = await start(w, body);
    expect(res.status).toBe(204);
    const row = rowOf(w, b.session);
    expect(row?.started_at).not.toBeNull();
    expect(row?.key).toBe(w.chains.trust.fingerprint);
    expect(row?.switch).toBe(sw.id);
    expect(row?.device_key).toBe(keyText(device));
    const live = await trustedStore(w).liveSession(P, b.session);
    expect(live).toMatchObject({ id: b.session, mode: 'off', switch: sw.id, until: '-', publicKey: body.publicKey });
  });

  const REFUSED: { name: string; run: (w: SwitchWorld) => Promise<{ b: Begun; body: Record<string, unknown> }> }[] = [
    {
      name: 'a device key no switch certified',
      run: async (w) => {
        await putOff(w);
        const b = await begunOf(w, 'off');
        return { b, body: await offBody(await madeUpKey(), b) };
      },
    },
    {
      name: 'the device signature by another key',
      run: async (w) => {
        const { device } = await putOff(w);
        const b = await begunOf(w, 'off');
        return { b, body: await offBody(device, b, {}, await madeUpKey()) };
      },
    },
    {
      name: 'the signature over another from',
      run: async (w) => {
        const { device } = await putOff(w);
        const b = await begunOf(w, 'off');
        return { b, body: await offBody(device, b, {}, device, '2026-12-03T10:00:00Z') };
      },
    },
    {
      name: 'the key of an older switch-off after a newer switch-off',
      run: async (w) => {
        const older = await putOff(w, idOf(900), '2026-12-03T08:00:00Z');
        await putOff(w, idOf(901), SW_FROM);
        const b = await begunOf(w, 'off');
        return { b, body: await offBody(older.device, b) };
      },
    },
    {
      name: 'the key of a switch-off after a later switch-on',
      run: async (w) => {
        const { device } = await putOff(w);
        const b = await begunOf(w, 'off');
        put(w.raw, 'switches', await w.chains.onSwitch(idOf(901), { from: '2026-12-03T10:05:00Z' }));
        return { b, body: await offBody(device, b) };
      },
    },
    {
      name: 'a switch whose from is after the session\'s from',
      run: async (w) => {
        const { device } = await putOff(w, idOf(900), '2099-01-01T00:00:00Z');
        const b = await begunOf(w, 'off');
        return { b, body: await offBody(device, b) };
      },
    },
    {
      name: 'a switch-off row that fails re-verification',
      run: async (w) => {
        const device = await madeUpKey();
        const good = await w.chains.offSwitch(idOf(900), device, { from: SW_FROM });
        put(w.raw, 'switches', { ...good, signature: flipByte(good.signature as string) });
        const b = await w.call('owner', 'POST', BEGIN, {}).then((r) => r.json() as Promise<Begun>);
        // The mode is on, so begin gave an on session; the same row's off form is asked for an off begun row put directly.
        put(w.raw, 'sessions', { id: idOf(77), project: P, mode: 'off', from: b.from, until: '-', begunAt: new Date().toISOString() });
        return { b: { ...b, session: idOf(77) }, body: await offBody(device, { ...b, session: idOf(77) }) };
      },
    },
  ];

  it.each(REFUSED)('an off start is refused 403 without a valid device-key chain: $name', async ({ run }) => {
    const w = await switchWorld();
    const { b, body } = await run(w);
    const res = await start(w, body);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'device-key' });
    const row = rowOf(w, b.session);
    expect(row?.started_at).toBeNull();
    expect(row?.key).toBeNull();
    expect(row?.switch).toBeNull();
  });

  it('CHECK_OFF missing: an off start is 422 mode and reads nothing', async () => {
    const w = await switchWorld();
    const { device } = await putOff(w);
    const b = putBegunOff(w);
    const body = await offBody(device, b);
    const res = await start(w, body, w.envWith({ CHECK_OFF: undefined }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'mode' });
    expect(w.newTables()).toEqual([]);
    expect(rowOf(w, b.session)?.started_at).toBeNull();
  });

  it('a flipped working value: the off start is 404 and reads nothing', async () => {
    for (const flipped of [{ OFF_MAX_MS: 600_000 }, { SWITCH_ON_NEEDS_CHECK: false }]) {
      vi.resetModules();
      vi.doMock('../../format/contract.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), ...flipped }));
      const { switchWorld: fresh } = await import('./fake-switch.ts');
      const w = await fresh();
      const device = await madeUpKey();
      const body = await offBody(device, { session: idOf(5), from: SW_FROM, until: '-', mode: 'off', rpId: 'x' });
      const res = await w.call('owner', 'POST', START, body);
      expect(res.status, JSON.stringify(flipped)).toBe(404);
      expect(await res.json()).toEqual({ error: 'Not found' });
      expect(w.newTables(), JSON.stringify(flipped)).toEqual([]);
      vi.doUnmock('../../format/contract.js');
    }
  });

  it('key material is refused before the form is picked', async () => {
    const w = await switchWorld();
    const { device } = await putOff(w);
    const b = putBegunOff(w);
    const body = await offBody(device, b);
    for (const env of [w.env, w.envWith({ CHECK_OFF: undefined })]) {
      const asKey = await start(w, { ...body, deviceKey: { d: 'x' } }, env);
      expect(asKey.status).toBe(400);
      const asSignature = await start(w, { ...body, deviceSignature: { kty: 'EC', d: 'x' } }, env);
      expect(asSignature.status).toBe(400);
    }
    expect(rowOf(w, b.session)?.started_at).toBeNull();
  });

  it('an off publicKey that is not a point on the curve is 400 and stores nothing', async () => {
    const w = await switchWorld();
    const { device } = await putOff(w);
    const b = await begunOf(w, 'off');
    const before = rows(w);
    const res = await start(w, await offBody(device, b, { publicKey: 'B' + 'A'.repeat(86) }));
    expect(res.status).toBe(400);
    expect(rows(w)).toEqual(before);
    expect(rowOf(w, b.session)?.started_at).toBeNull();
  });

  it('a start whose form does not match the begun row\'s mode is 422 mode: the on form for an off row', async () => {
    const w = await switchWorld();
    await putOff(w);
    const b = await begunOf(w, 'off');
    const res = await start(w, await onBody(w, b.session));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'mode' });
    expect(rowOf(w, b.session)?.started_at).toBeNull();
  });

  it('a start whose form does not match the begun row\'s mode is 422 mode: the off form for an on row', async () => {
    const w = await switchWorld();
    const b = await begunOf(w, 'on');
    const res = await start(w, await offBody(await madeUpKey(), b));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: 'mode' });
    expect(rowOf(w, b.session)?.started_at).toBeNull();
  });

  describe.each(['on', 'off'] as const)('used, stale and missing begun rows are 409: %s', (mode) => {
    const bodyFor = async (w: SwitchWorld, device: MadeUpKey, b: Begun) => (mode === 'on' ? onBody(w, b.session) : offBody(device, b));
    const worldFor = async () => {
      const w = await switchWorld();
      const device = mode === 'off' ? (await putOff(w)).device : await madeUpKey();
      return { w, device };
    };

    it('a row never begun is used', async () => {
      const { w, device } = await worldFor();
      const b = { ...(await begunOf(w, mode)), session: idOf(404) };
      const res = await start(w, await bodyFor(w, device, b));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'used' });
      expect(rowOf(w, idOf(404))).toBeUndefined();
    });

    it('a row already started is used', async () => {
      const { w, device } = await worldFor();
      const b = await begunOf(w, mode);
      w.raw.prepare('UPDATE sessions SET started_at = ? WHERE id = ?').run(new Date().toISOString(), b.session);
      const res = await start(w, await bodyFor(w, device, b));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'used' });
    });

    it('a row begun too long ago is stale', async () => {
      const { w, device } = await worldFor();
      const b = await begunOf(w, mode);
      w.clock.skewMs = SESSION_PENDING_MS + 1000;
      const res = await start(w, await bodyFor(w, device, b));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'stale' });
      expect(rowOf(w, b.session)?.started_at).toBeNull();
    });
  });

  it('refuses a body with key material', async () => {
    const w = await switchWorld();
    const { device } = await putOff(w);
    const b = putBegunOff(w);
    const { deviceKey: _gone, ...rest } = await offBody(device, b);
    for (const env of [w.env, w.envWith({ CHECK_OFF: undefined })]) {
      const res = await start(w, { ...rest, deviceKey: { d: 'x' } }, env);
      expect(res.status).toBe(400);
    }
    expect(rowOf(w, b.session)?.started_at).toBeNull();
    expect(rowOf(w, b.session)?.device_key).toBeNull();
  });
});

describe('what the store can and cannot make', () => {
  it('R1: a session on the Mac with the owner\'s sign-in and the store cannot start an off session', async () => {
    const w = await switchWorld();
    const evil = await makeChains();
    const evilDevice = await madeUpKey();
    const evilSw = await evil.offSwitch(idOf(900), evilDevice, { from: SW_FROM });
    put(w.raw, 'switches', evilSw);
    const begunAt = new Date().toISOString();
    const from = begunAt.replace(/\.\d{3}Z$/, 'Z');
    put(w.raw, 'sessions', { id: idOf(77), project: P, mode: 'off', from, until: '-', begunAt });
    const b = { session: idOf(77), from, until: '-', mode: 'off', rpId: 'x' };
    const res = await start(w, await offBody(evilDevice, b));
    expect(res.status).toBe(403);
    expect(rowOf(w, idOf(77))?.started_at).toBeNull();

    const planted = await evil.offSession(idOf(78), evilSw, evilDevice);
    put(w.raw, 'sessions', planted.row);
    expect(await trustedStore(w).liveSession(P, idOf(78))).toBeNull();
  });

  it('R6: an ended session can be re-opened by a store writer for a page that holds its key', async () => {
    const w = await switchWorld();
    const id = idOf(300);
    put(w.raw, 'sessions', (await w.chains.onSession(id)).row);
    expect(await trustedStore(w).liveSession(P, id)).not.toBeNull();
    const deviceKey = keyText(await madeUpKey());
    const made = (await (await w.call('owner', 'POST', BEGIN_PATH, { to: 'off', deviceKey })).json()) as { switch: string; from: string };
    const a = await assertionOver(w.chains, switchJson({ switch: made.switch, project: P, to: 'off', deviceKey, from: made.from }));
    expect((await w.call('owner', 'POST', USE_PATH, { switch: made.switch, ...a })).status).toBe(204);
    expect(rowOf(w, id)?.ended_at).not.toBeNull();
    expect(await trustedStore(w).liveSession(P, id)).toBeNull();
    w.raw.prepare('UPDATE sessions SET ended_at = NULL WHERE id = ?').run(id);
    expect(await trustedStore(w).liveSession(P, id)).toMatchObject({ id, mode: 'on', endedAt: null });
  });
});
