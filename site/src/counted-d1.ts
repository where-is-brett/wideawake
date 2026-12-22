import type { D1Like } from './store.ts';

/** A database that counts its queries: each `run`, `all`, `first` and `batch` is one. */
export function counted(db: D1Like): { db: D1Like; used(): number } {
  let n = 0;
  // A batch takes the database's own statements, so each wrapped one is looked up to the one it wraps.
  const inners = new WeakMap<object, unknown>();
  const wrapped: D1Like = {
    prepare(sql: string) {
      const inner = db.prepare(sql);
      return {
        bind(...v: unknown[]) {
          const b = inner.bind(...v);
          const w = {
            run: () => {
              n++;
              return b.run();
            },
            all: <T>() => {
              n++;
              return b.all<T>();
            },
            first: <T>() => {
              n++;
              return b.first<T>();
            },
          };
          inners.set(w, b);
          return w;
        },
      };
    },
    batch(s: unknown[]) {
      n++;
      return db.batch(s.map((x) => (typeof x === 'object' && x !== null && inners.has(x) ? inners.get(x) : x)));
    },
  };
  return { db: wrapped, used: () => n };
}
