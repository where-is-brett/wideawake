import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { HeavyEntry } from '../../format/display.ts';
import { d1Store } from '../src/store.ts';
import type { D1Like } from '../src/store.ts';
import { d1AnswerStore, newReverifyCache, reverifier, signatureBudget } from '../src/answers-store.ts';
import type { AnswerRow, ChainCrypto } from '../src/answers-store.ts';
import { heavyStore } from '../src/heavy-store.ts';
import * as pulseModule from '../src/pulse.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import type { Deps } from '../src/routes.ts';
import { storeFor, unboundStores } from '../src/bound.ts';
import type { Stores } from '../src/bound.ts';
import { d1Calls } from './answers-d1.ts';
import { AT, BUILT, DAY, FROM, UNTIL, idOf, makeChains, put } from './answer-chains.ts';
import { heavyD1 } from './heavy-d1.ts';
import { boundHeldBusy, boundYoursCut, boundYoursPast } from '../src/bound.ts';
import { heldBusy, yoursCut, yoursPast } from '../src/answers-store.ts';

const PULSE_SQL = readFileSync(join(import.meta.dirname, '..', 'schema-pulse.sql'), 'utf8');
const A = 'alpha';
const B = 'beta';
const NOW = '2026-12-03T10:10:00.000Z';
const crypto: ChainCrypto = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw };
const ch = await makeChains();

// Ids of the rows made for each project: the first for alpha, the second for beta.
const SESSION = [idOf(1), idOf(2)];
const SWITCH = [idOf(3), idOf(4)];
const WAIT = [idOf(5), idOf(6)];
const ANSWER = [idOf(7), idOf(8)];
const ASSERTION = { authenticatorData: 'a'.repeat(60), clientDataJSON: 'c', signature: 'sssssssssss' };

function world() {
  const t = heavyD1();
  t.raw.exec(PULSE_SQL);
  const deps: Deps = {
    store: d1Store(t.db),
    keys: { async current() { return []; } } as unknown as Deps['keys'],
    now: () => Date.parse(NOW),
    newId: () => idOf(99),
    assets: { fetch: async () => new Response('') },
    answering: { db: t.db, cache: newReverifyCache(), ...crypto, newId: () => idOf(99) },
    heavy: heavyStore(t.db),
    db: t.db,
  };
  return { ...t, deps };
}
type World = ReturnType<typeof world>;

const answersOf = (s: Stores) => {
  const a = s.answering(ch.trust, signatureBudget())?.store;
  if (a === undefined) throw new Error('no answering');
  return a;
};

// The same rows in every world: sessions, switches and waits begun, answers issued, for both projects.
async function fill(w: World): Promise<void> {
  const u = answersOf(unboundStores(w.deps));
  for (const [i, p] of [A, B].entries()) {
    await u.beginSession({ id: SESSION[i]!, project: p, mode: 'on', from: FROM, until: UNTIL, begunAt: AT });
    await u.beginSwitch({ id: SWITCH[i]!, project: p, to: 'on', deviceKey: null, from: FROM });
    await u.beginWait({ id: WAIT[i]!, project: p, seconds: 10, from: FROM, shown: 60 });
    put(w.raw, 'sessions', MADE[i]!.row);
    const a = ANSWER_ROWS[i]!;
    await u.issue({ answer: a.id, project: p, item: a.item, day: a.day, builtFrom: a.builtFrom, issuedAt: AT });
  }
}
// Signed once, so that every world holds the same bytes.
const MADE = await Promise.all([A, B].map((p, i) => ch.onSession(idOf(20 + i), { project: p })));
const ANSWER_ROWS: AnswerRow[] = await Promise.all(MADE.map((m, i) => ch.answer(ANSWER[i]!, m.row, m.sessionKey, { project: [A, B][i]! })));

const TABLES = ['sessions', 'switches', 'answers', 'issued', 'message', 'chat', 'hold', 'visit', 'pulse'];
// A used_at is D1's own clock, so two worlds are compared by whether it is set.
const snapshot = (w: World): unknown[] =>
  TABLES.map((t) => w.raw.prepare(`SELECT * FROM ${t} ORDER BY 1`).all().map((r) => ('used_at' in r && r.used_at !== null ? { ...r, used_at: '<set>' } : r)));

interface Case {
  /** The call, with `p` as every project argument and `o` as the project inside every object. */
  call(s: Stores, p: string, o: string): Promise<unknown>;
  /** The method takes a project argument. */
  arg?: true;
  /** The method takes an object that names a project. */
  obj?: true;
  /** The method takes an id and reads the row's project first (answers store only). */
  id?: true;
}

// Fields the store accepts for an on session, so that an unguarded call would write the row it names.
const ON_FIELDS = () => {
  const r = MADE[0]!.row;
  return { key: r.key, publicKey: r.publicKey, authenticatorData: r.authenticatorData, clientDataJSON: r.clientDataJSON, signature: r.signature } as never;
};
const entry = (o: string): HeavyEntry => ({ key: 'k1', project: o, action: 'act', group: 'g', params: {}, title: 'T', text: ['x'] });
const display = (o: string) => ({ display: { project: { id: o, name: o }, items: [], decided: [] } as never, statements: [] });
const answerOf = (i: number, o: string): AnswerRow => ({ ...ANSWER_ROWS[i]!, project: o });

const STORE: Record<string, Case> = {
  display: { arg: true, call: (s, p) => s.store.display(p) },
  replaceDisplay: { obj: true, call: (s, _p, o) => s.store.replaceDisplay(display(o), NOW) },
  holds: { arg: true, call: (s, p) => s.store.holds(p) },
  setHold: { arg: true, call: (s, p) => s.store.setHold(p, 'i-1', NOW) },
  liftHold: { arg: true, call: (s, p) => s.store.liftHold(p, 'i-1') },
  chats: { arg: true, call: (s, p) => s.store.chats(p) },
  addMessage: { obj: true, call: (s, _p, o) => s.store.addMessage({ project: o, item: 'i-1', from: 'owner', text: 'hi' }, idOf(50), NOW) },
  waitingMessages: { arg: true, call: (s, p) => s.store.waitingMessages(p) },
  markPickedUp: { arg: true, call: (s, p) => s.store.markPickedUp(p, [idOf(50)], NOW) },
  settle: { arg: true, call: (s, p) => s.store.settle(p, 'i-1', NOW) },
  visit: { arg: true, call: (s, p) => s.store.visit('owner', p, NOW) },
  previousVisit: { arg: true, call: (s, p) => s.store.previousVisit('owner', p) },
  lastVisit: { arg: true, call: (s, p) => s.store.lastVisit('owner', p) },
};

const ANSWERS: Record<string, Case> = {
  issue: { obj: true, call: (s, _p, o) => answersOf(s).issue({ answer: idOf(51), project: o, item: 'q-1', day: DAY, builtFrom: BUILT, issuedAt: AT }) },
  issued: { arg: true, call: (s, p) => answersOf(s).issued(p, ANSWER[0]!) },
  beginSession: { obj: true, call: (s, _p, o) => answersOf(s).beginSession({ id: idOf(52), project: o, mode: 'on', from: FROM, until: UNTIL, begunAt: AT }) },
  startSession: { id: true, call: (s, p) => answersOf(s).startSession(SESSION[p === A ? 0 : 1]!, ON_FIELDS(), NOW) },
  liveSession: { arg: true, call: (s, p) => answersOf(s).liveSession(p, SESSION[0]!) },
  begunSession: { arg: true, call: (s, p) => answersOf(s).begunSession(p, SESSION[0]!) },
  endSession: { arg: true, call: (s, p) => answersOf(s).endSession(p, SESSION[0]!, NOW) },
  beginSwitch: { obj: true, call: (s, _p, o) => answersOf(s).beginSwitch({ id: idOf(53), project: o, to: 'on', deviceKey: null, from: FROM }) },
  useSwitch: { id: true, call: (s, p) => answersOf(s).useSwitch(SWITCH[p === A ? 0 : 1]!, ASSERTION, NOW) },
  currentWait: { arg: true, call: (s, p) => answersOf(s).currentWait(p) },
  beginWait: { obj: true, call: (s, _p, o) => answersOf(s).beginWait({ id: idOf(54), project: o, seconds: 10, from: FROM, shown: 60 }) },
  setLonger: { arg: true, call: (s, p) => answersOf(s).setLonger(p, WAIT[0]!, 60, 10) },
  pendingWait: { arg: true, call: (s, p) => answersOf(s).pendingWait(p, WAIT[0]!) },
  useWait: { id: true, call: (s, p) => answersOf(s).useWait(WAIT[p === A ? 0 : 1]!, ASSERTION, NOW) },
  currentMode: { arg: true, call: (s, p) => answersOf(s).currentMode(p) },
  switchOf: { arg: true, call: (s, p) => answersOf(s).switchOf(p, SWITCH[0]!) },
  sessionOf: { arg: true, call: (s, p) => answersOf(s).sessionOf(p, SESSION[0]!) },
  pendingSwitch: { arg: true, call: (s, p) => answersOf(s).pendingSwitch(p, SWITCH[0]!) },
  keep: { obj: true, id: true, call: (s, p, o) => answersOf(s).keep(answerOf(p === A ? 0 : 1, o)) },
  withdraw: { arg: true, call: (s, p) => answersOf(s).withdraw(p, ANSWER[0]!, NOW) },
  liveAnswer: { arg: true, call: (s, p) => answersOf(s).liveAnswer(p, 'q-1') },
  held: { arg: true, call: (s, p) => answersOf(s).held(p, ['q-1']) },
  ready: { arg: true, call: (s, p) => answersOf(s).ready(p, 5) },
  countReady: { arg: true, call: (s, p) => answersOf(s).countReady(p) },
  readyState: { arg: true, call: (s, p) => answersOf(s).readyState(p) },
  putReceipts: { arg: true, call: (s, p) => answersOf(s).putReceipts(p, [], NOW) },
  yours: { arg: true, call: (s, p) => answersOf(s).yours(p, 5) },
  setChallenge: { arg: true, call: (s, p) => answersOf(s).setChallenge(p, 'c', NOW) },
  takeChallenge: { arg: true, call: (s, p) => answersOf(s).takeChallenge(p, NOW) },
  putPendingKey: { arg: true, call: (s, p) => answersOf(s).putPendingKey(p, 'spki', 'fp', NOW) },
  pendingKey: { arg: true, call: (s, p) => answersOf(s).pendingKey(p) },
  pendingSince: { arg: true, call: (s, p) => answersOf(s).pendingSince('session', p, FROM) },
  release: { arg: true, call: (s, p) => answersOf(s).release(p, ANSWER[0]!) },
  releasedOf: { arg: true, call: (s, p) => answersOf(s).releasedOf(p, [ANSWER[0]!]) },
  canRelease: { arg: true, call: (s, p) => answersOf(s).canRelease(p) },
};

const HEAVY: Record<string, Case> = {
  putItems: { arg: true, obj: true, call: (s, p, o) => s.heavy!.putItems(p, [entry(o)], NOW) },
  item: { arg: true, call: (s, p) => s.heavy!.item(p, 'k1') },
  liveItems: { arg: true, call: (s, p) => s.heavy!.liveItems(p) },
  issue: { arg: true, call: (s, p) => s.heavy!.issue(p, 'k1', idOf(60)) },
  issuedRow: { arg: true, call: (s, p) => s.heavy!.issuedRow(p, idOf(60)) },
  approve: { arg: true, call: (s, p) => s.heavy!.approve(p, idOf(60), 'h', ASSERTION as never) },
  withdraw: { arg: true, call: (s, p) => s.heavy!.withdraw(p, idOf(60), 'undo') },
  ready: { arg: true, call: (s, p) => s.heavy!.ready(p, 5) },
  heavyCount: { arg: true, call: (s, p) => s.heavy!.heavyCount(p) },
  nextHeavyEdge: { arg: true, call: (s, p) => s.heavy!.nextHeavyEdge(p) },
  receipts: { arg: true, call: (s, p) => s.heavy!.receipts(p, [idOf(60)]) },
  records: { arg: true, call: (s, p) => s.heavy!.records(p) },
  pausedSince: { arg: true, call: (s, p) => s.heavy!.pausedSince(p) },
};

const PULSE: Record<string, Case> = {
  bump: { arg: true, call: (s, p) => s.pulse.bump(p, 'both') },
  readSeq: { arg: true, call: (s, p) => s.pulse.readSeq(p, 'mac') },
  markSeen: { arg: true, call: (s, p) => s.pulse.markSeen(p, NOW, 'on') },
  macSeen: { arg: true, call: (s, p) => s.pulse.macSeen(p) },
};

// Methods the bound stores do not have, each with its reason.
const ABSENT: Record<string, string> = {
  forgetSettled: 'a clean-up across every project, not a request of one',
  forgetIssued: 'a clean-up across every project, not a request of one',
  forgetBegun: 'a clean-up across every project, not a request of one',
  pause: 'the pause mechanism is dormant: nothing outside heavy-store.ts may call it',
  issueResume: 'the pause mechanism is dormant: nothing outside heavy-store.ts may call it',
  resume: 'the pause mechanism is dormant: nothing outside heavy-store.ts may call it',
};
const FORGETS = Object.keys(ABSENT);
const GROUPS: [string, Record<string, Case>][] = [['store', STORE], ['answers', ANSWERS], ['heavy', HEAVY], ['pulse', PULSE]];

// Every function export of pulse.ts is either a case of PULSE or named here with the reason it takes no project.
const NO_PROJECT: Record<string, string> = {
  wakeOf: 'maps a header value to a wake state',
  holdUntil: 'the shared check loop; it takes options and touches no row',
};
const pulseExports = (): [string, string][] =>
  Object.entries(pulseModule).filter(([, f]) => typeof f === 'function').map(([name, f]) => [name, String(f)]);
const takesProject = (source: string): boolean => /^\s*(async\s+)?function\s*\w*\s*\(\s*\w+\s*,\s*project\b/.test(source);

const allCases = (): [string, string, Case][] => GROUPS.flatMap(([g, t]) => Object.entries(t).map(([m, c]): [string, string, Case] => [g, m, c]));

describe('stores bound to one project', () => {
  it('every store method has a case', () => {
    const w = world();
    const names: Record<string, string[]> = {
      store: Object.keys(d1Store(w.db)),
      answers: Object.keys(d1AnswerStore(w.db, reverifier(w.db, null, newReverifyCache(), crypto))),
      heavy: Object.keys(heavyStore(w.db)),
      pulse: pulseExports().map(([n]) => n).filter((n) => !(n in NO_PROJECT)),
    };
    for (const [group, table] of GROUPS) {
      const have = names[group]!.filter((n) => !FORGETS.includes(n));
      expect(have.filter((n) => !(n in table)), `${group}: methods with no case`).toEqual([]);
      expect(Object.keys(table).filter((n) => !have.includes(n)), `${group}: cases with no method`).toEqual([]);
    }
  });

  it('every case declares a rule, and every pulse export is a case or named as taking no project', () => {
    expect(allCases().filter(([, , c]) => c.arg !== true && c.obj !== true && c.id !== true).map(([g, m]) => `${g}.${m}`)).toEqual([]);
    const exported = pulseExports();
    for (const [name, source] of exported) {
      if (name in NO_PROJECT) expect(takesProject(source), `${name} is listed as taking no project`).toBe(false);
      else expect(takesProject(source), `${name} is a case but takes no project parameter`).toBe(true);
    }
    expect(Object.keys(NO_PROJECT).filter((n) => !exported.some(([e]) => e === n))).toEqual([]);
  });

  it('every project method refuses a foreign project before any statement', async () => {
    const w = world();
    await fill(w);
    const s = storeFor(A, w.deps);
    for (const [g, m, c] of allCases().filter(([, , x]) => x.arg === true)) {
      const before = d1Calls(w.db);
      await expect(c.call(s, B, A), `${g}.${m}`).rejects.toThrow('project');
      expect(d1Calls(w.db), `${g}.${m}`).toBe(before);
    }
  });

  it('objects naming a foreign project are refused', async () => {
    const w = world();
    await fill(w);
    const s = storeFor(A, w.deps);
    const rows = snapshot(w);
    for (const [g, m, c] of allCases().filter(([, , x]) => x.obj === true)) {
      const before = d1Calls(w.db);
      await expect(c.call(s, A, B), `${g}.${m}`).rejects.toThrow('project');
      expect(d1Calls(w.db), `${g}.${m}`).toBe(before);
    }
    expect(snapshot(w)).toEqual(rows);
  });

  it('an id of the other project is a guard and writes nothing', async () => {
    const w = world();
    await fill(w);
    const s = storeFor(A, w.deps);
    const rows = snapshot(w);
    const ids = allCases().filter(([, , c]) => c.id === true);
    expect(ids.length).toBeGreaterThan(0);
    for (const [g, m, c] of ids) expect(await c.call(s, B, A), `${g}.${m}`).toBe('guard');
    expect(snapshot(w)).toEqual(rows);
  });

  it('an id of its own project behaves as the unbound store', async () => {
    const one = world();
    const two = world();
    await fill(one);
    await fill(two);
    const bound = storeFor(A, one.deps);
    const bare = unboundStores(two.deps);
    const ids = allCases().filter(([, , c]) => c.id === true);
    expect(ids.length).toBeGreaterThan(0);
    for (const [g, m, c] of ids) expect(await c.call(bound, A, A), `${g}.${m}`).toEqual(await c.call(bare, A, A));
    expect(snapshot(one)).toEqual(snapshot(two));
  });

  it('the forgets are not on the bound stores', () => {
    const w = world();
    const s = storeFor(A, w.deps);
    const a = answersOf(s);
    expect('forgetSettled' in s.store).toBe(false);
    expect('forgetIssued' in a).toBe(false);
    expect('forgetBegun' in a).toBe(false);
    const present = [s.store, a, s.heavy!, s.pulse].flatMap((o) => Object.keys(ABSENT).filter((n) => n in o));
    expect(present).toEqual([]);
  });

  it('unboundStores adds no query', async () => {
    const one = world();
    const two = world();
    await fill(one);
    await fill(two);
    const before = [d1Calls(one.db), d1Calls(two.db)];
    await answersOf(unboundStores(one.deps)).startSession(SESSION[0]!, {}, NOW);
    await d1AnswerStore(two.db, reverifier(two.db, ch.trust, newReverifyCache(), crypto, signatureBudget())).startSession(SESSION[0]!, {}, NOW);
    expect(d1Calls(one.db) - before[0]!).toBe(d1Calls(two.db) - before[1]!);
  });

  it('an id of its own project in a used state gives what the unbound store gives', async () => {
    // Each scenario brings the row of alpha's own id to a used state, in both worlds, then asks twice more.
    const used: Record<string, (w: World) => Promise<void>> = {
      startSession: async (w) => void (await answersOf(unboundStores(w.deps)).startSession(SESSION[0]!, ON_FIELDS(), NOW)),
      useSwitch: async (w) => void (await answersOf(unboundStores(w.deps)).useSwitch(SWITCH[0]!, ASSERTION, NOW)),
      useWait: async (w) => void (await answersOf(unboundStores(w.deps)).useWait(WAIT[0]!, ASSERTION, NOW)),
      keep: async (w) => put(w.raw, 'answers', ANSWER_ROWS[0]!),
    };
    const ids = allCases().filter(([, , c]) => c.id === true);
    expect(ids.map(([, m]) => m).filter((m) => !(m in used))).toEqual([]);
    for (const [g, m, c] of ids) {
      const one = world();
      const two = world();
      await fill(one);
      await fill(two);
      await used[m]!(one);
      await used[m]!(two);
      const got = await c.call(storeFor(A, one.deps), A, A);
      expect(got, `${g}.${m}`).toEqual(await c.call(unboundStores(two.deps), A, A));
      expect(got, `${g}.${m} is not refused as a guard`).not.toBe('guard');
      expect(snapshot(one)).toEqual(snapshot(two));
    }
  });

  it('a failed pre-check read answers guard and writes nothing', async () => {
    const failures: [string, (real: D1Like, sql: string) => ReturnType<D1Like['prepare']>][] = [
      ['first rejects', (real, sql) => ({ bind: (...v: unknown[]) => ({ ...real.prepare(sql).bind(...v), first: () => Promise.reject(new Error('down')) }) })],
      ['prepare throws', () => { throw new Error('down'); }],
    ];
    for (const [how, fail] of failures) {
      const w = world();
      await fill(w);
      const real = w.db;
      // Only the pre-check's own SELECT fails; every other statement reaches the real database.
      const flaky: D1Like = { prepare: (sql) => (sql.startsWith('SELECT 1 AS x FROM') ? fail(real, sql) : real.prepare(sql)), batch: (b) => real.batch(b) };
      const s = storeFor(A, { ...w.deps, answering: { ...w.deps.answering!, db: flaky } });
      const rows = snapshot(w);
      const ids = allCases().filter(([, , c]) => c.id === true);
      expect(ids.length).toBeGreaterThan(0);
      for (const [g, m, c] of ids) expect(await c.call(s, A, A), `${how}: ${g}.${m}`).toBe('guard');
      expect(snapshot(w)).toEqual(rows);
    }
  });
});

describe('the side reads of a bound answer store', () => {
  const trustOf = (p: string) => ({ ...ch.trust, project: p });
  const N = 20;
  // Keeps N honest answers of a project, each in a session of its own, so that a request's budget cuts the list.
  async function seed(w: World, p: string): Promise<void> {
    const base = p === A ? 3000 : 3100;
    for (let i = 0; i < N; i++) {
      const m = await ch.onSession(idOf(base + i), { project: p });
      put(w.raw, 'sessions', m.row);
      const at = new Date(Date.parse(AT) + (i + 1) * 1000).toISOString();
      put(w.raw, 'answers', await ch.answer(idOf(base + 50 + i), m.row, m.sessionKey, { project: p, item: `${p}-q-${i}` }, { at }));
    }
  }
  const bound = (w: World, p: string) => storeFor(p, w.deps).answering(trustOf(p), signatureBudget())!;
  const bare = (w: World, p: string) => unboundStores(w.deps).answering(trustOf(p), signatureBudget())!;
  const raw = (s: unknown) => s as never;

  it('a foreign project is refused: the answer is nothing and no read is made', async () => {
    const w = world();
    await fill(w);
    await seed(w, A);
    await seed(w, B);
    // The same rows, asked of an unbound store for beta, are cut: there is something to be refused.
    const other = bare(w, B);
    expect(await yoursCut(raw(other.store), B, N)).toBe(true);
    expect((await yoursPast(raw(other.store), B, N)).length).toBeGreaterThan(0);
    const a = bound(w, A);
    const before = d1Calls(w.db);
    for (const s of [a.store, a.modeStore()]) {
      expect(await boundYoursCut(s, B, N)).toBe(false);
      expect(await boundYoursPast(s, B, N)).toEqual([]);
    }
    expect(d1Calls(w.db)).toBe(before);
  });

  it('its own project gives what the unbound store gives', async () => {
    const one = world();
    const two = world();
    for (const w of [one, two]) {
      await fill(w);
      await seed(w, A);
      await seed(w, B);
    }
    const b = bound(one, A);
    const u = bare(two, A);
    const cut = await yoursCut(raw(u.store), A, N);
    const past = await yoursPast(raw(u.store), A, N);
    expect(cut).toBe(true);
    expect(past.length).toBeGreaterThan(0);
    expect(await boundYoursCut(b.store, A, N)).toBe(cut);
    expect(await boundYoursPast(b.store, A, N)).toEqual(past);
    // The mode store is a store of its own, bound the same way; in a world of its own, as the cache is the world's.
    const three = world();
    await fill(three);
    await seed(three, A);
    await seed(three, B);
    const m = bound(three, A).modeStore();
    expect(await boundYoursCut(m, A, N)).toBe(cut);
    expect(await boundYoursPast(m, A, N)).toEqual(past);
    // Another project's rows never appear among alpha's.
    const got = await boundYoursPast(b.store, A, N);
    expect(got.length).toBeGreaterThan(0);
    expect(got.filter((r) => !r.item.startsWith(`${A}-q-`))).toEqual([]);
  });

  it('the held read of a bound store says busy as the raw store does, and only after a failed read', async () => {
    const real = (w: World): D1Like => w.db;
    const failing = (db: D1Like): D1Like => {
      const down = (): Promise<never> => Promise.reject(new Error('down'));
      return {
        prepare: (sql) => (sql.startsWith('SELECT * FROM answers WHERE project = ? AND id IN') ? { bind: () => ({ run: down, all: down, first: down }) } : db.prepare(sql)),
        batch: (b) => db.batch(b),
      };
    };
    const one = world();
    const two = world();
    for (const w of [one, two]) await fill(w);
    const viaOne = { ...one.deps, answering: { ...one.deps.answering!, db: failing(real(one)) } };
    const viaTwo = { ...two.deps, answering: { ...two.deps.answering!, db: failing(real(two)) } };
    const b = storeFor(A, viaOne).answering(trustOf(A), signatureBudget())!;
    const u = unboundStores(viaTwo).answering(trustOf(A), signatureBudget())!;
    expect(boundHeldBusy(b.store)).toBe(false);
    expect(boundHeldBusy(b.modeStore())).toBe(false);
    expect(heldBusy(raw(u.store))).toBe(false);
    await b.store.held(A, [ANSWER[0]!]);
    await u.store.held(A, [ANSWER[0]!]);
    expect(heldBusy(raw(u.store))).toBe(true);
    expect(boundHeldBusy(b.store)).toBe(true);
    // A store of its own: the mode store has made no held read.
    expect(boundHeldBusy(b.modeStore())).toBe(false);
  });

  it('a store that is not bound passes straight through', async () => {
    const w = world();
    await fill(w);
    await seed(w, A);
    const s = d1AnswerStore(w.db, reverifier(w.db, trustOf(A), newReverifyCache(), crypto, signatureBudget()));
    const cut = await yoursCut(s, A, N);
    const past = await yoursPast(s, A, N);
    expect(cut).toBe(true);
    expect(past.length).toBeGreaterThan(0);
    expect(await boundYoursCut(s, A, N)).toBe(cut);
    expect(await boundYoursPast(s, A, N)).toEqual(past);
    expect(boundHeldBusy(s)).toBe(heldBusy(s));
    expect(boundHeldBusy(s)).toBe(false);
    // Nothing the stub registry holds: a store of no kind gives the raw read's own nothing.
    expect(await boundYoursCut(raw({}), A, N)).toBe(false);
    expect(await boundYoursPast(raw({}), A, N)).toEqual([]);
    expect(boundHeldBusy(raw({}))).toBe(false);
  });
});
