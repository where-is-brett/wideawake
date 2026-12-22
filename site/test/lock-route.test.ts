// GET /api/lock: the locked state's one read, exactly its nine keys.
import { answersWorld } from './answers-world.ts';
import { HOST, P } from './answer-chains.ts';

const KEYS = ['answering', 'mode', 'offOffered', 'switchFrom', 'switchAt', 'project', 'rpId', 'registration', 'trustedKey'];
const NEVER = ['display', 'chats', 'holds', 'yourAnswers', 'me', 'liveAnswers'];

async function lockOf(mode: 'on' | 'off', e: Record<string, unknown> = {}) {
  const w = await answersWorld(mode, { locked: true });
  const res = await w.send('owner', '/api/lock', {}, e);
  expect(res.status).toBe(200);
  const body = (await res.json()) as Record<string, unknown>;
  expect(Object.keys(body).sort()).toEqual([...KEYS].sort());
  for (const k of NEVER) expect(k in body, k).toBe(false);
  return { w, body };
}

describe('GET /api/lock', () => {
  it('on', async () => {
    const { w, body } = await lockOf('on');
    expect(body).toEqual({
      answering: 'on',
      mode: 'on',
      offOffered: false,
      switchFrom: null,
      switchAt: null,
      project: P,
      rpId: HOST,
      registration: false,
      trustedKey: { fingerprint: w.chains.trust.fingerprint, from: '2026-12-01' },
    });
  });

  it('off: CHECK_OFF on with an off switch', async () => {
    const { w, body } = await lockOf('off');
    expect(body).toEqual({
      answering: 'on',
      mode: 'off',
      offOffered: true,
      switchFrom: w.sw!.from,
      switchAt: w.sw!.usedAt,
      project: P,
      rpId: HOST,
      registration: false,
      trustedKey: { fingerprint: w.chains.trust.fingerprint, from: '2026-12-01' },
    });
  });

  it('off at the site: the fixed values, and nothing read', async () => {
    const { w, body } = await lockOf('off', { ANSWERS: undefined });
    expect(body).toEqual({
      answering: 'off-at-site',
      mode: 'on',
      offOffered: false,
      switchFrom: null,
      switchAt: null,
      project: P,
      rpId: null,
      registration: false,
      trustedKey: null,
    });
    expect(w.log).toEqual([]);
  });

  it('registration', async () => {
    const { w, body } = await lockOf('on', { REGISTRATION: 'on', ANSWERS: undefined });
    expect(body).toEqual({
      answering: 'off-at-site',
      mode: 'on',
      offOffered: false,
      switchFrom: null,
      switchAt: null,
      project: P,
      rpId: HOST,
      registration: true,
      trustedKey: null,
    });
    expect(w.log).toEqual([]);
  });
});
