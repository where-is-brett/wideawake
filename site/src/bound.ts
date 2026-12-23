import { d1AnswerStore, heldBusy, reverifier, yoursCut, yoursPast } from './answers-store.ts';
import type { AnswerStore, PastRow, Reverify, SignatureBudget, Trust } from './answers-store.ts';
import { heavyHolds } from './heavy-store.ts';
import type { HeavyStore } from './heavy-store.ts';
import type { LiveStore } from './live-store.ts';
import type { RoomPort } from './room-port.ts';
import { bump, macSeen, markSeen, readSeq } from './pulse.ts';
import type { WakeState, Which } from './pulse.ts';
import type { Deps } from './routes.ts';
import type { Store } from './store.ts';

export type ProjectStore = Omit<Store, 'forgetSettled'>;
export type ProjectAnswers = Omit<AnswerStore, 'forgetIssued' | 'forgetBegun'>;

export interface Pulse {
  bump(project: string, which: Which): Promise<void>;
  readSeq(project: string, which: 'mac' | 'page'): ReturnType<typeof readSeq>;
  markSeen(project: string, at: string, wake: WakeState): Promise<void>;
  macSeen(project: string): ReturnType<typeof macSeen>;
  heavyHolds(): Promise<boolean>;
}

export interface ProjectAnswering { store: ProjectAnswers; keys: Reverify; modeStore: () => ProjectAnswers }

// The heavy store without the three methods the site's code never reaches (see heavy-pause-dormant.test.ts).
export type ProjectHeavy = Omit<HeavyStore, 'pause' | 'issueResume' | 'resume'>;

export interface Stores {
  store: ProjectStore;
  answering(trust: Trust | null, budget: SignatureBudget): ProjectAnswering | null;
  heavy: ProjectHeavy | null;
  live: LiveStore | null;
  pulse: Pulse;
  room(project: string): RoomPort | null;
}

export function unboundStores(deps: Deps): Stores {
  const db = deps.db;
  return {
    store: deps.store,
    answering(trust, budget) {
      const a = deps.answering;
      if (a === undefined) return null;
      const c = { sha256: a.sha256, verifyDer: a.verifyDer, verifyRaw: a.verifyRaw };
      const verify = reverifier(a.db, trust, a.cache, c, budget);
      return {
        store: d1AnswerStore(a.db, verify),
        keys: verify,
        modeStore: () => d1AnswerStore(a.db, reverifier(a.db, trust, a.cache, c, budget)),
      };
    },
    heavy: deps.heavy ?? null,
    live: deps.live ?? null,
    room: (project) => deps.rooms?.(project) ?? null,
    pulse: {
      bump: (project, which) => (db === undefined ? Promise.resolve() : bump(db, project, which)),
      readSeq: async (project, which) => (db === undefined ? { ok: true, seq: 0 } : readSeq(db, project, which)),
      markSeen: (project, at, wake) => (db === undefined ? Promise.resolve() : markSeen(db, project, at, wake)),
      macSeen: async (project) => (db === undefined ? null : macSeen(db, project)),
      heavyHolds: async () => db !== undefined && (await heavyHolds(db)),
    },
  };
}

// Each bound answer store, with the raw store it wraps and its project. The raw store never leaves this file.
const BOUND = new WeakMap<object, { raw: AnswerStore; project: string }>();

/** `heldBusy` for a bound store reads the raw store's state; any other store passes straight through. */
export function boundHeldBusy(store: ProjectAnswers | AnswerStore): boolean {
  const b = BOUND.get(store);
  return heldBusy(b === undefined ? (store as AnswerStore) : b.raw);
}

/** `yoursCut`; a bound store given another project is refused without a read: false. */
export async function boundYoursCut(store: ProjectAnswers | AnswerStore, project: string, limit: number): Promise<boolean> {
  const b = BOUND.get(store);
  if (b === undefined) return yoursCut(store as AnswerStore, project, limit);
  return project === b.project ? yoursCut(b.raw, project, limit) : false;
}

/** `yoursPast`; a bound store given another project is refused without a read: none. */
export async function boundYoursPast(store: ProjectAnswers | AnswerStore, project: string, limit: number): Promise<PastRow[]> {
  const b = BOUND.get(store);
  if (b === undefined) return yoursPast(store as AnswerStore, project, limit);
  return project === b.project ? yoursPast(b.raw, project, limit) : [];
}

// The same stores for one project: every method is written out, each check runs before any statement.
export function storeFor(project: string, deps: Deps): Stores {
  const u = unboundStores(deps);
  const is = (p: string): void => {
    if (p !== project) throw new Error('project');
  };
  // Whether the project has a row of that id in any state; the store's own reads give null for a used or ended row.
  // It never throws: a failed read answers false, so the method answers 'guard' as the unbound store does on a D1 error.
  const owns = async (sql: string, ...values: string[]): Promise<boolean> => {
    const db = deps.answering?.db;
    if (db === undefined) return false;
    try {
      return (await db.prepare(sql).bind(...values).first<{ x: number }>()) !== null;
    } catch {
      return false;
    }
  };
  const ownsSession = (id: string): Promise<boolean> => owns('SELECT 1 AS x FROM sessions WHERE project = ? AND id = ?', project, id);
  const ownsSwitch = (id: string): Promise<boolean> => owns('SELECT 1 AS x FROM switches WHERE project = ? AND id = ?', project, id);
  const ownsAnswer = (id: string): Promise<boolean> =>
    owns('SELECT 1 AS x FROM issued WHERE project = ? AND answer = ? UNION ALL SELECT 1 AS x FROM answers WHERE project = ? AND id = ?', project, id, project, id);
  const s = u.store;
  const store: ProjectStore = {
    display: async (p) => (is(p), s.display(p)),
    replaceDisplay: async (prepared, now) => (is(prepared.display.project.id), s.replaceDisplay(prepared, now)),
    holds: async (p) => (is(p), s.holds(p)),
    setHold: async (p, item, now) => (is(p), s.setHold(p, item, now)),
    liftHold: async (p, item) => (is(p), s.liftHold(p, item)),
    chats: async (p) => (is(p), s.chats(p)),
    addMessage: async (m, id, now) => (is(m.project), s.addMessage(m, id, now)),
    waitingMessages: async (p) => (is(p), s.waitingMessages(p)),
    markPickedUp: async (p, ids, now) => (is(p), s.markPickedUp(p, ids, now)),
    settle: async (p, item, now) => (is(p), s.settle(p, item, now)),
    visit: async (reader, p, now) => (is(p), s.visit(reader, p, now)),
    previousVisit: async (reader, p) => (is(p), s.previousVisit(reader, p)),
    lastVisit: async (reader, p) => (is(p), s.lastVisit(reader, p)),
  };

  const bindAnswers = (a: ProjectAnswers): ProjectAnswers => {
    const bound = bindMethods(a);
    BOUND.set(bound, { raw: a as AnswerStore, project });
    return bound;
  };
  const bindMethods = (a: ProjectAnswers): ProjectAnswers => ({
    issue: async (row) => (is(row.project), a.issue(row)),
    issued: async (p, id) => (is(p), a.issued(p, id)),
    beginSession: async (row) => (is(row.project), a.beginSession(row)),
    startSession: async (id, fields, now) => ((await ownsSession(id)) ? a.startSession(id, fields, now) : 'guard'),
    liveSession: async (p, id) => (is(p), a.liveSession(p, id)),
    begunSession: async (p, id) => (is(p), a.begunSession(p, id)),
    endSession: async (p, id, now) => (is(p), a.endSession(p, id, now)),
    beginSwitch: async (row) => (is(row.project), a.beginSwitch(row)),
    useSwitch: async (id, assertion, now) => ((await ownsSwitch(id)) ? a.useSwitch(id, assertion, now) : 'guard'),
    currentWait: async (p) => (is(p), a.currentWait(p)),
    beginWait: async (row) => (is(row.project), a.beginWait(row)),
    setLonger: async (p, id, seconds, from) => (is(p), a.setLonger(p, id, seconds, from)),
    pendingWait: async (p, id) => (is(p), a.pendingWait(p, id)),
    useWait: async (id, assertion, now) => ((await ownsSwitch(id)) ? a.useWait(id, assertion, now) : 'guard'),
    currentMode: async (p) => (is(p), a.currentMode(p)),
    switchOf: async (p, id) => (is(p), a.switchOf(p, id)),
    sessionOf: async (p, id) => (is(p), a.sessionOf(p, id)),
    pendingSwitch: async (p, id) => (is(p), a.pendingSwitch(p, id)),
    keep: async (row) => (is(row.project), (await ownsAnswer(row.id)) ? a.keep(row) : 'guard'),
    withdraw: async (p, id, now) => (is(p), a.withdraw(p, id, now)),
    release: async (p, id) => (is(p), a.release(p, id)),
    releasedOf: async (p, ids) => (is(p), a.releasedOf(p, ids)),
    canRelease: async (p) => (is(p), a.canRelease(p)),
    liveAnswer: async (p, item) => (is(p), a.liveAnswer(p, item)),
    held: async (p, ids) => (is(p), a.held(p, ids)),
    ready: async (p, limit) => (is(p), a.ready(p, limit)),
    countReady: async (p) => (is(p), a.countReady(p)),
    readyState: async (p) => (is(p), a.readyState(p)),
    putReceipts: async (p, rs, now) => (is(p), a.putReceipts(p, rs, now)),
    yours: async (p, limit) => (is(p), a.yours(p, limit)),
    setChallenge: async (p, challenge, now) => (is(p), a.setChallenge(p, challenge, now)),
    takeChallenge: async (p, now) => (is(p), a.takeChallenge(p, now)),
    putPendingKey: async (p, spki, fp, now) => (is(p), a.putPendingKey(p, spki, fp, now)),
    pendingKey: async (p) => (is(p), a.pendingKey(p)),
    pendingSince: async (kind, p, since) => (is(p), a.pendingSince(kind, p, since)),
  });

  const h = u.heavy;
  const heavy: ProjectHeavy | null =
    h === null
      ? null
      : {
          putItems: async (p, entries, at) => (is(p), entries.forEach((e) => is(e.project)), h.putItems(p, entries, at)),
          item: async (p, key) => (is(p), h.item(p, key)),
          liveItems: async (p) => (is(p), h.liveItems(p)),
          issue: async (p, key, id) => (is(p), h.issue(p, key, id)),
          issuedRow: async (p, id) => (is(p), h.issuedRow(p, id)),
          approve: async (p, id, textHash, assertion) => (is(p), h.approve(p, id, textHash, assertion)),
          withdraw: async (p, id, by) => (is(p), h.withdraw(p, id, by)),
          ready: async (p, limit) => (is(p), h.ready(p, limit)),
          heavyCount: async (p) => (is(p), h.heavyCount(p)),
          nextHeavyEdge: async (p) => (is(p), h.nextHeavyEdge(p)),
          receipts: async (p, ids) => (is(p), h.receipts(p, ids)),
          records: async (p) => (is(p), h.records(p)),
          pausedSince: async (p) => (is(p), h.pausedSince(p)),
        };

  const l = u.live;
  const live: LiveStore | null =
    l === null
      ? null
      : {
          holds: () => l.holds(),
          message: async (p, id) => (is(p), l.message(p, id)),
          chatsOf: async (p, ids) => (is(p), l.chatsOf(p, ids)),
          sessions: async (p, ids) => (is(p), l.sessions(p, ids)),
          say: async (m, now) => (is(m.project), l.say(m, now)),
          again: async (a, now) => (is(a.project), l.again(a, now)),
          chat: async (p, chat, before) => (is(p), l.chat(p, chat, before)),
          card: async (p, id) => (is(p), l.card(p, id)),
          sendCard: async (p, id, signed, now) => (is(p), l.sendCard(p, id, signed, now)),
          waiting: async (p, now) => (is(p), l.waiting(p, now)),
          read: async (p, ids, now) => (is(p), l.read(p, ids, now)),
          reply: async (p, r, now) => (is(p), l.reply(p, r, now)),
          stop: async (p, messages, reason, now) => (is(p), l.stop(p, messages, reason, now)),
          setCard: async (p, id, change, now) => (is(p), l.setCard(p, id, change, now)),
        };

  const pu = u.pulse;
  const pulse: Pulse = {
    bump: async (p, which) => (is(p), pu.bump(p, which)),
    readSeq: async (p, which) => (is(p), pu.readSeq(p, which)),
    markSeen: async (p, at, wake) => (is(p), pu.markSeen(p, at, wake)),
    macSeen: async (p) => (is(p), pu.macSeen(p)),
    heavyHolds: () => pu.heavyHolds(),
  };

  return {
    store,
    answering(trust, budget) {
      const a = u.answering(trust, budget);
      return a === null ? null : { store: bindAnswers(a.store), keys: a.keys, modeStore: () => bindAnswers(a.modeStore()) };
    },
    heavy,
    live,
    pulse,
    room: (p) => (is(p), u.room(p)),
  };
}
