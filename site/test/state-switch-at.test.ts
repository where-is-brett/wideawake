import { afterEach, describe, expect, it, vi } from 'vitest';
import { switchJson } from '../../format/contract.js';
import { P, idOf, put } from './answer-chains.ts';
import { BEGIN_PATH, USE_PATH, switchWorld } from './fake-switch.ts';
import type { SwitchWorld } from './fake-switch.ts';

// The Worker's clock is T0, a whole second, so a begin at T0 keeps `from` at T0 exactly.
const T0 = Date.parse('2026-12-03T10:05:07.000Z');

afterEach(() => {
  vi.useRealTimers();
});

async function clocked(): Promise<SwitchWorld> {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  return switchWorld();
}

/** The answering part of the state, as the owner reads it. */
async function answeringOf(w: SwitchWorld, env?: Record<string, unknown>): Promise<unknown> {
  const res = await w.call('owner', 'GET', '/api/state', undefined, env);
  expect(res.status).toBe(200);
  return ((await res.json()) as { answering: unknown }).answering;
}

/** A switch begun and used at the Worker's clock now; gives its `from`. */
async function usedSwitch(w: SwitchWorld, to: 'on' | 'off'): Promise<string> {
  const deviceKey = to === 'off' ? await w.deviceKeyText() : null;
  const begun = await w.call('owner', 'POST', BEGIN_PATH, deviceKey === null ? { to } : { to, deviceKey });
  expect(begun.status).toBe(201);
  const out = (await begun.json()) as { switch: string; from: string };
  const text = deviceKey === null ? switchJson({ switch: out.switch, project: P, to: 'on', from: out.from }) : switchJson({ switch: out.switch, project: P, to: 'off', deviceKey, from: out.from });
  const used = await w.call('owner', 'POST', USE_PATH, { switch: out.switch, ...(await w.assertionOver(text)) });
  expect(used.status).toBe(204);
  return out.from;
}

describe('the state carries the latest switch use', () => {
  it("the state's answering carries switchAt, the latest switch's use", async () => {
    const w = await clocked();
    const trustedKey = { fingerprint: w.chains.trust.fingerprint, from: '2026-12-01' };
    expect(await answeringOf(w)).toEqual({ mode: 'on', switchFrom: null, switchAt: null, offOffered: true, trustedKey });

    // a switch off begun at F and used a minute later
    const F = new Date(T0).toISOString().replace('.000Z', 'Z');
    const offBegin = await w.call('owner', 'POST', BEGIN_PATH, { to: 'off', deviceKey: await w.deviceKeyText() });
    expect(offBegin.status).toBe(201);
    const off = (await offBegin.json()) as { switch: string; from: string };
    expect(off.from).toBe(F);
    w.clock.skewMs = 60_000;
    const deviceKey = w.switches()[0]!.device_key!;
    const used = await w.call('owner', 'POST', USE_PATH, { switch: off.switch, ...(await w.assertionOver(switchJson({ switch: off.switch, project: P, to: 'off', deviceKey, from: off.from }))) });
    expect(used.status).toBe(204);
    const offRow = w.switches().find((r) => r.id === off.switch)!;
    expect(offRow.used_at).toBe(new Date(T0 + 60_000).toISOString());
    expect(await answeringOf(w)).toEqual({ mode: 'off', switchFrom: F, switchAt: offRow.used_at, offOffered: true, trustedKey });

    // a later switch on, with its own use
    w.clock.skewMs = 120_000;
    const onFrom = await usedSwitch(w, 'on');
    const onRow = w.switches().find((r) => r.to_mode === 'on')!;
    expect(onRow.from_at).toBe(onFrom);
    expect(onRow.used_at).toBe(new Date(T0 + 120_000).toISOString());
    expect(await answeringOf(w)).toEqual({ mode: 'on', switchFrom: onFrom, switchAt: onRow.used_at, offOffered: true, trustedKey });
  });

  it('switchAt is null whenever answering is null or the mode is read from no switch', async () => {
    const w = await clocked();
    // a switch used, so a row exists for the settings below to leave unread
    await usedSwitch(w, 'off');

    // CHECK_OFF missing: the mode is on whatever `switches` holds, and no switch time is shown
    const noCheck = (await answeringOf(w, w.envWith({ CHECK_OFF: undefined }))) as { mode: string; switchFrom: unknown; switchAt: unknown };
    expect(noCheck.mode).toBe('on');
    expect(noCheck.switchFrom).toBeNull();
    expect(noCheck.switchAt).toBeNull();

    // ANSWERS off: no answering at all
    expect(await answeringOf(w, w.envWith({ ANSWERS: undefined, CHECK_OFF: undefined }))).toBeNull();
    expect(await answeringOf(w, w.envWith({ ANSWERS: undefined, CHECK_OFF: 'on' }))).toBeNull();

    // a world with no switch row at all reads the mode from none: switchAt is null, not a placeholder
    const bare = await clocked();
    const shown = (await answeringOf(bare)) as { mode: string; switchAt: unknown };
    expect(shown.mode).toBe('on');
    expect(shown.switchAt).toBeNull();
  });

  it("switchAt keeps the row's used_at to the millisecond", async () => {
    const w = await clocked();
    put(w.raw, 'switches', await w.chains.onSwitch(idOf(70), { from: '2026-12-03T09:00:00Z' }, { usedAt: '2026-12-03T09:30:00.250Z' }));
    const shown = (await answeringOf(w)) as { mode: string; switchFrom: string; switchAt: string };
    expect(shown.mode).toBe('on');
    expect(shown.switchFrom).toBe('2026-12-03T09:00:00Z');
    expect(shown.switchAt).toBe('2026-12-03T09:30:00.250Z');
  });
});
