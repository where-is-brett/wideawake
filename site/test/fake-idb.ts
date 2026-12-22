// A fake IndexedDB for tests: exactly the calls the window's held store makes, and nothing more.
// Values go in and out through structuredClone. Events fire from queueMicrotask, so a fake clock does not hold them.

export type FailOp = 'open' | 'put' | 'delete' | 'get' | 'getAll' | 'commit';

type Listener = (event: any) => void;

class Target {
  private listeners = new Map<string, Listener[]>();
  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  fire(type: string, extra: object = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ type, target: this, ...extra });
  }
}

class Req extends Target {
  result: any = undefined;
  error: any = null;
}

interface StoreState {
  keyPath: string | undefined;
  data: Map<string | number, unknown>;
}
interface DbState {
  version: number;
  stores: Map<string, StoreState>;
  conns: Set<Target>;
}

const byKey = (a: string | number, b: string | number): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * @param o.trace each committed transaction and each fetch, in order
 * @param o.ordered transactions are scheduled as IndexedDB schedules them (see `liveOf`); without it, as before, every
 *   transaction runs at once, overlapping ones too
 */
export function fakeIdb(o: { trace?: string[]; ordered?: boolean } = {}) {
  const dbs = new Map<string, DbState>();
  const failures: FailOp[] = [];
  let stall = false;
  const transactions: { mode: string; durability: string | undefined }[] = [];

  const take = (op: FailOp): boolean => {
    const i = failures.indexOf(op);
    if (i < 0) return false;
    failures.splice(i, 1);
    return true;
  };

  /**
   * The transactions of each database that are not finished, in the order they were made. With `ordered`, a transaction starts as
   * IndexedDB says (the spec's "transaction scheduling"): a read-only one once no read-write one made before it with an
   * overlapping scope is unfinished; a read-write one once no transaction at all made before it with an overlapping
   * scope is unfinished. Read-only transactions do not wait for one another. Requests made before a transaction starts
   * wait, in order, and run when it starts.
   */
  const liveOf = new Map<DbState, Tx[]>();
  /** Starts every waiting transaction of the database that may start now. */
  const startReady = (state: DbState): void => {
    for (const tx of [...(liveOf.get(state) ?? [])]) tx.tryStart();
  };

  class Tx extends Target {
    private started = false;
    private queued: (() => void)[] = [];
    private finished = false;
    private pending = 0;
    private ops: string[] = [];
    private madePut = false;
    private madeDelete = false;
    private undo: (() => void)[] = [];
    private held: (() => void) | null = null;
    private stalled: boolean;
    private releaseNow = false;
    private state: DbState;
    private names: string[];
    readonly mode: string;
    constructor(state: DbState, names: string[], mode: string) {
      super();
      this.state = state;
      this.names = names;
      this.mode = mode;
      this.stalled = stall;
      stall = false;
      const live = liveOf.get(state) ?? [];
      live.push(this);
      liveOf.set(state, live);
      this.tryStart();
    }
    /** Whether an earlier unfinished transaction of the same database holds this one back. */
    private blocked(): boolean {
      if (o.ordered !== true) return false;
      for (const other of liveOf.get(this.state) ?? []) {
        if (other === this) return false;
        if (!other.names.some((n) => this.names.includes(n))) continue;
        if (this.mode === 'readwrite' || other.mode === 'readwrite') return true;
      }
      return false;
    }
    tryStart(): void {
      if (this.started || this.finished || this.blocked()) return;
      this.started = true;
      for (const run of this.queued.splice(0)) queueMicrotask(run);
      // A transaction that never made a request commits on its own, as IndexedDB's does, so it holds nothing back.
      if (o.ordered === true) queueMicrotask(() => {
        if (this.ops.length === 0 && !this.finished) this.end();
      });
    }
    /** The transaction is finished: the ones waiting behind it may start. */
    private end(): void {
      this.finished = true;
      const live = liveOf.get(this.state) ?? [];
      const i = live.indexOf(this);
      if (i >= 0) live.splice(i, 1);
      startReady(this.state);
    }
    release(): void {
      this.releaseNow = true;
      const h = this.held;
      this.held = null;
      if (h) h();
    }
    objectStore(name: string) {
      if (this.finished) throw new Error('InvalidStateError: the transaction has finished');
      if (!this.names.includes(name)) throw new Error('NotFoundError: ' + name);
      const store = this.state.stores.get(name);
      if (!store) throw new Error('NotFoundError: ' + name);
      return new Store(this, store);
    }
    abort(): void {
      if (this.finished) throw new Error('InvalidStateError: the transaction has finished');
      this.doAbort();
    }
    private doAbort(): void {
      for (const u of this.undo.reverse()) u();
      this.end();
      this.fire('abort');
    }
    request(op: 'put' | 'delete' | 'get' | 'getAll', exec: (record: (undo: () => void) => void) => unknown): Req {
      if (this.finished) throw new Error('TransactionInactiveError: the transaction has finished');
      if (this.pending === 0 && this.ops.length > 0 && this.closing) throw new Error('TransactionInactiveError');
      if (op !== 'get' && op !== 'getAll' && this.mode !== 'readwrite') throw new Error('ReadOnlyError');
      this.pending++;
      this.ops.push(op);
      if (op === 'put') this.madePut = true;
      if (op === 'delete') this.madeDelete = true;
      const req = new Req();
      const run = () => {
        if (this.finished) return;
        if (take(op)) {
          req.error = new Error('fake ' + op + ' failure');
          req.fire('error');
          this.fire('error');
          this.doAbort();
          return;
        }
        try {
          req.result = exec((u) => this.undo.push(u));
        } catch (e) {
          req.error = e;
          req.fire('error');
          this.fire('error');
          this.doAbort();
          return;
        }
        req.fire('success');
        this.pending--;
        queueMicrotask(() => this.maybeFinish());
      };
      // Before the transaction starts, its requests wait in order.
      if (this.started) queueMicrotask(run);
      else this.queued.push(run);
      return req;
    }
    private closing = false;
    private maybeFinish(): void {
      if (this.finished || this.closing || this.pending > 0) return;
      this.closing = true;
      if (take('commit')) {
        this.doAbort();
        return;
      }
      const commit = () => {
        if (this.finished) return;
        // The trace names one op per transaction: 'put' if it made any put, else 'delete' if it made any delete,
        // else its first request's op (a read-only transaction is 'get' or 'getAll'), else 'none'.
        const op = this.madePut ? 'put' : this.madeDelete ? 'delete' : (this.ops[0] ?? 'none');
        o.trace?.push('idb:' + op + ':complete');
        this.end();
        this.fire('complete');
      };
      if (this.stalled && !this.releaseNow) this.held = commit;
      else commit();
    }
  }

  class Store {
    private tx: Tx;
    private s: StoreState;
    constructor(tx: Tx, s: StoreState) {
      this.tx = tx;
      this.s = s;
    }
    private keyOf(value: unknown, key: unknown): string | number {
      if (this.s.keyPath !== undefined) {
        const k = (value as any)?.[this.s.keyPath];
        if (typeof k !== 'string' && typeof k !== 'number') throw new Error('DataError: no key in the value');
        return k;
      }
      if (typeof key !== 'string' && typeof key !== 'number') throw new Error('DataError: a key is needed');
      return key;
    }
    put(value: unknown, key?: unknown): Req {
      const k = this.keyOf(value, key);
      const copy = structuredClone(value);
      return this.tx.request('put', (record) => {
        const had = this.s.data.has(k);
        const prev = this.s.data.get(k);
        this.s.data.set(k, copy);
        record(() => (had ? this.s.data.set(k, prev) : this.s.data.delete(k)));
        return k;
      });
    }
    get(key: unknown): Req {
      return this.tx.request('get', () => structuredClone(this.s.data.get(key as string | number)));
    }
    delete(key: unknown): Req {
      return this.tx.request('delete', (record) => {
        const had = this.s.data.has(key as string | number);
        const prev = this.s.data.get(key as string | number);
        this.s.data.delete(key as string | number);
        record(() => {
          if (had) this.s.data.set(key as string | number, prev);
        });
        return undefined;
      });
    }
    getAll(): Req {
      return this.tx.request('getAll', () => [...this.s.data.keys()].sort(byKey).map((k) => structuredClone(this.s.data.get(k))));
    }
  }

  class Conn extends Target {
    closed = false;
    upgrading = false;
    private state: DbState;
    constructor(state: DbState) {
      super();
      this.state = state;
      state.conns.add(this);
    }
    get objectStoreNames() {
      const names = [...this.state.stores.keys()];
      return { contains: (n: string) => names.includes(n) };
    }
    createObjectStore(name: string, options?: { keyPath?: string }) {
      if (!this.upgrading) throw new Error('InvalidStateError: only in upgradeneeded');
      if (this.state.stores.has(name)) throw new Error('ConstraintError: ' + name);
      this.state.stores.set(name, { keyPath: options?.keyPath, data: new Map() });
    }
    transaction(names: string | string[], mode: string, options?: { durability?: string }): Tx {
      if (this.closed) {
        const e = new Error('the connection is closed');
        e.name = 'InvalidStateError';
        throw e;
      }
      const list = Array.isArray(names) ? names : [names];
      for (const n of list) if (!this.state.stores.has(n)) throw new Error('NotFoundError: ' + n);
      transactions.push({ mode, durability: options?.durability });
      const tx = new Tx(this.state, list, mode);
      txs.push(tx);
      return tx;
    }
    close(): void {
      this.closed = true;
      this.state.conns.delete(this);
    }
  }

  const txs: Tx[] = [];

  const factory = {
    open(name: string, version?: number): Req {
      const req = new Req();
      queueMicrotask(() => {
        if (take('open')) {
          req.error = new Error('fake open failure');
          req.fire('error');
          return;
        }
        const existing = dbs.get(name);
        const want = version ?? existing?.version ?? 1;
        if (existing && want < existing.version) {
          req.error = new Error('VersionError');
          req.fire('error');
          return;
        }
        const state = existing ?? { version: 0, stores: new Map(), conns: new Set() };
        dbs.set(name, state);
        const conn = new Conn(state);
        req.result = conn;
        if (want > state.version) {
          const oldVersion = state.version;
          for (const other of [...state.conns]) if (other !== conn) other.fire('versionchange', { oldVersion, newVersion: want });
          state.version = want;
          conn.upgrading = true;
          req.fire('upgradeneeded', { oldVersion, newVersion: want });
          conn.upgrading = false;
        }
        req.fire('success');
      });
      return req;
    },
  };

  return {
    factory,
    dump(store: string): unknown[] {
      for (const state of dbs.values()) {
        const s = state.stores.get(store);
        if (s) return [...s.data.keys()].sort(byKey).map((k) => structuredClone(s.data.get(k)));
      }
      return [];
    },
    /** The browser drops every open connection: their transaction() throws InvalidStateError, and `close` fires on each unless `event` is false. */
    fireClose(opts: { event?: boolean } = {}): void {
      for (const state of dbs.values()) {
        for (const c of [...state.conns]) {
          (c as Conn).close();
          if (opts.event !== false) c.fire('close');
        }
      }
    },
    failNext(op: FailOp): void {
      failures.push(op);
    },
    stallNext(): () => void {
      stall = true;
      const before = txs.length;
      return () => {
        // The stalled transaction is the first one made after the call.
        const tx = txs[before];
        if (tx) tx.release();
        else stall = false;
      };
    },
    transactions,
  };
}
