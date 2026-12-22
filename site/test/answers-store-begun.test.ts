import { d1AnswerStore } from '../src/answers-store.ts';
import type { Reverify, SessionRow } from '../src/answers-store.ts';
import { answersD1 } from './answers-d1.ts';
import { FROM, P, UNTIL, idOf, put } from './answer-chains.ts';

const BEGUN = '2026-12-03T10:00:00.000Z';
const NO_CHAIN: Reverify = { key: null, chain: async () => false };

function world() {
  const t = answersD1();
  return { ...t, store: d1AnswerStore(t.db, NO_CHAIN) };
}

const begun = (id: string, over: Partial<SessionRow> = {}): SessionRow => ({
  id,
  project: P,
  mode: 'on',
  key: null,
  publicKey: null,
  from: FROM,
  until: UNTIL,
  authenticatorData: null,
  clientDataJSON: null,
  signature: null,
  deviceKey: null,
  deviceSignature: null,
  switch: null,
  begunAt: BEGUN,
  startedAt: null,
  endedAt: null,
  ...over,
});

describe('the begun session read', () => {
  it('gives a begun row as stored', async () => {
    const w = world();
    const off = begun(idOf(1), { mode: 'off' });
    const on = begun(idOf(2), { mode: 'on', from: '2026-12-03T10:00:00Z', until: '2026-12-03T22:00:00Z' });
    put(w.raw, 'sessions', off);
    put(w.raw, 'sessions', on);
    expect(await w.store.begunSession(P, idOf(1))).toEqual(off);
    expect(await w.store.begunSession(P, idOf(2))).toEqual(on);
  });

  it('gives nothing once started or ended, for another project, a misshapen id, or a misshapen row', async () => {
    const w = world();
    put(w.raw, 'sessions', begun(idOf(1), { startedAt: '2026-12-03T10:01:00.000Z' }));
    put(w.raw, 'sessions', begun(idOf(2), { endedAt: '2026-12-03T10:02:00.000Z' }));
    put(w.raw, 'sessions', begun(idOf(3)));
    put(w.raw, 'sessions', begun(idOf(4), { mode: 'x' as 'on' }));
    expect(await w.store.begunSession(P, idOf(1)), 'started').toBeNull();
    expect(await w.store.begunSession(P, idOf(2)), 'ended').toBeNull();
    expect(await w.store.begunSession('other-project', idOf(3)), 'another project').toBeNull();
    expect(await w.store.begunSession(P, 'short'), 'misshapen id').toBeNull();
    expect(await w.store.begunSession(P, idOf(4)), 'misshapen row').toBeNull();
  });

  it('gives nothing while the schema guard fails', async () => {
    const w = world();
    put(w.raw, 'sessions', begun(idOf(1)));
    w.raw.exec('CREATE TRIGGER t AFTER UPDATE ON sessions BEGIN SELECT 1; END');
    expect(await w.store.begunSession(P, idOf(1))).toBeNull();
  });
});
