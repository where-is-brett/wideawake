import type { HeavyEntry } from '../../format/display.ts';
import { heavyHolds, heavyStore } from '../src/heavy-store.ts';
import type { ApprovalRow, HeavyItemRow } from '../src/heavy-store.ts';
import type { D1Like } from '../src/store.ts';
import { heavyD1 } from './heavy-d1.ts';

const P = 'example-project';
const Q = 'other-project';
const T0 = '2026-12-09T10:00:00.000Z';
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;

const at = (ms: number): string => new Date(Date.parse(T0) + ms).toISOString();
const idN = (n: number): string => 'ID' + String(n).padStart(24, '0');
const ASSERT = { authenticatorData: 'a'.repeat(60), clientDataJSON: 'c'.repeat(20), signature: 's'.repeat(20) };
const HASH = 'f'.repeat(64);

function entry(key: string, group = 'g-1', over: Partial<HeavyEntry> = {}): HeavyEntry {
  return { key, project: P, action: 'approve-x', group, params: { option: '2' }, title: `Title ${key}`, text: ['Line one', 'Line two'], ...over };
}

function world(opts?: { heavy?: boolean; answers?: boolean }) {
  const t = heavyD1(opts);
  const store = heavyStore(t.db);
  const one = (sql: string, ...v: (string | number | null)[]) => t.raw.prepare(sql).get(...v) as Record<string, unknown> | undefined;
  const sent = new Map<string, HeavyEntry[]>();
  return { ...t, store, one, sent };
}
type World = ReturnType<typeof world>;

/** Moves the store clock (SQLite's strftime reads the faked Date) forward. */
const tick = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));

/**
 * Sends the project's items so far plus this one (so none goes gone), then issues and approves an id for it, all at
 * the clock as it is.
 */
async function approvedAt(w: World, key: string, id: string, group = 'g-1', project = P): Promise<void> {
  const list = w.sent.get(project) ?? [];
  list.push({ ...entry(key, group), project });
  w.sent.set(project, list);
  expect(await w.store.putItems(project, list, new Date().toISOString())).toBe('ok');
  expect(await w.store.issue(project, key, id)).toEqual({ from: new Date().toISOString() });
  expect(await w.store.approve(project, id, HASH, ASSERT)).toBe('ok');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(T0));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('putItems, item and liveItems', () => {
  it('stores each entry once, params and text as JSON, and reads it back', async () => {
    const w = world();
    expect(await w.store.putItems(P, [entry('k1'), entry('k2', 'g-2', { params: { a: 'b', c: 'd' }, text: ['Only line'] })], T0)).toBe('ok');
    expect(await w.store.item(P, 'k1')).toEqual<HeavyItemRow>({
      key: 'k1', project: P, action: 'approve-x', params: { option: '2' }, title: 'Title k1', text: ['Line one', 'Line two'], group: 'g-1', askedAt: T0, goneAt: null,
    });
    expect((await w.store.item(P, 'k2'))?.params).toEqual({ a: 'b', c: 'd' });
    expect(w.one('SELECT params, text, group_key FROM heavy_items WHERE key = ?', 'k2')).toEqual({ params: JSON.stringify({ a: 'b', c: 'd' }), text: JSON.stringify(['Only line']), group_key: 'g-2' });
    expect((await w.store.liveItems(P)).map((r) => r.key)).toEqual(['k1', 'k2']);
  });

  it('item gives null for a key it does not hold, and for another project', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    expect(await w.store.item(P, 'nope')).toBe(null);
    expect(await w.store.item(Q, 'k1')).toBe(null);
  });

  it('sets gone_at on a key no longer sent, and liveItems leaves it out; item still reads it', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1'), entry('k2')], T0);
    expect(await w.store.putItems(P, [entry('k2')], at(5 * SEC))).toBe('ok');
    expect((await w.store.item(P, 'k1'))?.goneAt).toBe(at(5 * SEC));
    expect((await w.store.item(P, 'k2'))?.goneAt).toBe(null);
    expect((await w.store.liveItems(P)).map((r) => r.key)).toEqual(['k2']);
  });

  it('keeps the first gone_at while a key stays unsent', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    await w.store.putItems(P, [], at(5 * SEC));
    await w.store.putItems(P, [], at(9 * SEC));
    expect((await w.store.item(P, 'k1'))?.goneAt).toBe(at(5 * SEC));
  });

  it('a key sent again keeps its row as it is, with gone_at cleared', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    await w.store.putItems(P, [], at(5 * SEC));
    expect(await w.store.putItems(P, [entry('k1', 'g-9', { title: 'Another title', text: ['Other'], params: { x: 'y' } })], at(9 * SEC))).toBe('ok');
    expect(await w.store.item(P, 'k1')).toEqual<HeavyItemRow>({
      key: 'k1', project: P, action: 'approve-x', params: { option: '2' }, title: 'Title k1', text: ['Line one', 'Line two'], group: 'g-1', askedAt: T0, goneAt: null,
    });
  });

  it('an empty list is ok and marks every live key of the project gone', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1'), entry('k2')], T0);
    expect(await w.store.putItems(P, [], at(SEC))).toBe('ok');
    expect(await w.store.liveItems(P)).toEqual([]);
  });

  it("another project's write never touches a key held by this one, nor this one's other keys", async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1'), entry('k2')], T0);
    await w.store.putItems(P, [entry('k2')], at(SEC));
    expect(await w.store.putItems(Q, [{ ...entry('k1'), project: Q }, { ...entry('kq'), project: Q }], at(2 * SEC))).toBe('ok');
    expect(await w.store.item(Q, 'k1')).toBe(null);
    expect((await w.store.item(Q, 'kq'))?.project).toBe(Q);
    expect(await w.store.item(P, 'k1')).toEqual<HeavyItemRow>({
      key: 'k1', project: P, action: 'approve-x', params: { option: '2' }, title: 'Title k1', text: ['Line one', 'Line two'], group: 'g-1', askedAt: T0, goneAt: at(SEC),
    });
    expect((await w.store.item(P, 'k2'))?.goneAt).toBe(null);
    expect(await w.store.putItems(Q, [], at(3 * SEC))).toBe('ok');
    expect((await w.store.item(P, 'k2'))?.goneAt).toBe(null);
    expect((await w.store.item(Q, 'kq'))?.goneAt).toBe(at(3 * SEC));
  });

  it('answers guard on a base-only schema and never throws', async () => {
    const w = world({ heavy: false });
    expect(await w.store.putItems(P, [entry('k1')], T0)).toBe('guard');
    expect(await w.store.item(P, 'k1')).toBe(null);
    expect(await w.store.liveItems(P)).toEqual([]);
  });

  it('answers guard when something extra is in the schema', async () => {
    const w = world();
    w.raw.exec('CREATE INDEX hi ON heavy_items (group_key)');
    expect(await w.store.putItems(P, [entry('k1')], T0)).toBe('guard');
  });

  it('reads give nothing once the schema no longer holds', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    w.raw.exec('CREATE INDEX hi ON heavy_items (group_key)');
    expect(await w.store.item(P, 'k1')).toBe(null);
    expect(await w.store.liveItems(P)).toEqual([]);
  });
});

describe('issue and issuedRow', () => {
  it("stamps from with D1's clock, stored and read back", async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    tick(1234);
    const got = await w.store.issue(P, 'k1', idN(1));
    expect(got).toEqual({ from: at(1234) });
    expect((got as { from: string }).from).toMatch(ISO);
    expect(await w.store.issuedRow(P, idN(1))).toEqual<ApprovalRow>({
      id: idN(1), project: P, key: 'k1', textHash: '', from: at(1234), issuedAt: at(1234), approvedAt: null,
      authenticatorData: null, clientDataJSON: null, signature: null, withdrawnAt: null, withdrawnBy: null, handedAt: null, deliveredAt: null,
    });
  });

  it('refuses a key that is unknown, gone or another project\'s, and writes nothing', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1'), entry('k2')], T0);
    await w.store.putItems(P, [entry('k2')], at(SEC));
    expect(await w.store.issue(P, 'nope', idN(1))).toBe('guard');
    expect(await w.store.issue(P, 'k1', idN(2))).toBe('guard');
    expect(await w.store.issue(Q, 'k2', idN(3))).toBe('guard');
    expect(w.one('SELECT COUNT(*) AS n FROM heavy_approvals')).toEqual({ n: 0 });
  });

  it('refuses an id already used, leaving the row as it was', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1'), entry('k2')], T0);
    await w.store.issue(P, 'k1', idN(1));
    tick(SEC);
    expect(await w.store.issue(P, 'k2', idN(1))).toBe('guard');
    expect((await w.store.issuedRow(P, idN(1)))?.key).toBe('k1');
  });

  it('issuedRow gives null for an unknown id and for another project', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    await w.store.issue(P, 'k1', idN(1));
    expect(await w.store.issuedRow(P, idN(9))).toBe(null);
    expect(await w.store.issuedRow(Q, idN(1))).toBe(null);
  });

  it('answers guard on a base-only schema and never throws', async () => {
    const w = world({ heavy: false });
    expect(await w.store.issue(P, 'k1', idN(1))).toBe('guard');
    expect(await w.store.issuedRow(P, idN(1))).toBe(null);
  });
});

describe('approve', () => {
  it('sets approved_at at the store clock with the hash and the assertion', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    await w.store.issue(P, 'k1', idN(1));
    tick(7 * SEC);
    expect(await w.store.approve(P, idN(1), HASH, ASSERT)).toBe('ok');
    expect(await w.store.issuedRow(P, idN(1))).toEqual<ApprovalRow>({
      id: idN(1), project: P, key: 'k1', textHash: HASH, from: T0, issuedAt: T0, approvedAt: at(7 * SEC),
      authenticatorData: ASSERT.authenticatorData, clientDataJSON: ASSERT.clientDataJSON, signature: ASSERT.signature,
      withdrawnAt: null, withdrawnBy: null, handedAt: null, deliveredAt: null,
    });
  });

  it('a second approve of the same id gives used and leaves the row', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(5 * SEC);
    expect(await w.store.approve(P, idN(1), 'e'.repeat(64), { ...ASSERT, signature: 'z'.repeat(20) })).toBe('used');
    const row = await w.store.issuedRow(P, idN(1));
    expect(row?.approvedAt).toBe(T0);
    expect(row?.textHash).toBe(HASH);
    expect(row?.signature).toBe(ASSERT.signature);
  });

  it("gives used for an unknown id, another project's id, and a withdrawn id", async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    await w.store.issue(P, 'k1', idN(1));
    await w.store.issue(P, 'k1', idN(2));
    w.raw.exec(`UPDATE heavy_approvals SET withdrawn_at = '${T0}', withdrawn_by = 'replaced' WHERE id = '${idN(2)}'`);
    expect(await w.store.approve(P, idN(9), HASH, ASSERT)).toBe('used');
    expect(await w.store.approve(Q, idN(1), HASH, ASSERT)).toBe('used');
    expect(await w.store.approve(P, idN(2), HASH, ASSERT)).toBe('used');
    expect((await w.store.issuedRow(P, idN(1)))?.approvedAt).toBe(null);
    expect((await w.store.issuedRow(P, idN(2)))?.approvedAt).toBe(null);
  });

  it('an id is fresh for ten minutes, then expired', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    await w.store.issue(P, 'k1', idN(1));
    await w.store.issue(P, 'k1', idN(2));
    tick(10 * MIN - 1);
    expect(await w.store.approve(P, idN(1), HASH, ASSERT)).toBe('ok');
    tick(1);
    expect(await w.store.approve(P, idN(2), HASH, ASSERT)).toBe('expired');
    expect((await w.store.issuedRow(P, idN(2)))?.approvedAt).toBe(null);
  });

  it('gives paused while paused, and ok again after the pause is cleared', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    await w.store.issue(P, 'k1', idN(1));
    w.raw.exec(`INSERT INTO paused (project, since) VALUES ('${P}', '${T0}')`);
    expect(await w.store.approve(P, idN(1), HASH, ASSERT)).toBe('paused');
    expect((await w.store.issuedRow(P, idN(1)))?.approvedAt).toBe(null);
    w.raw.exec(`UPDATE paused SET since = NULL WHERE project = '${P}'`);
    expect(await w.store.approve(P, idN(1), HASH, ASSERT)).toBe('ok');
  });

  it("another project's pause does not stop this one", async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    await w.store.issue(P, 'k1', idN(1));
    w.raw.exec(`INSERT INTO paused (project, since) VALUES ('${Q}', '${T0}')`);
    expect(await w.store.approve(P, idN(1), HASH, ASSERT)).toBe('ok');
  });

  it('refuses in the order used, expired, paused, decided', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1', 'g-1'), entry('k2', 'g-1')], T0);
    await w.store.issue(P, 'k1', idN(1));
    await w.store.issue(P, 'k2', idN(2));
    expect(await w.store.approve(P, idN(1), HASH, ASSERT)).toBe('ok');
    w.raw.exec(`INSERT INTO paused (project, since) VALUES ('${P}', '${T0}')`);
    tick(10 * MIN + 2 * MIN);
    // approved id, and paused and expired too: used
    expect(await w.store.approve(P, idN(1), HASH, ASSERT)).toBe('used');
    // expired and paused and decided: expired
    expect(await w.store.approve(P, idN(2), HASH, ASSERT)).toBe('expired');
    // fresh, paused and decided: paused
    await w.store.issue(P, 'k2', idN(3));
    expect(await w.store.approve(P, idN(3), HASH, ASSERT)).toBe('paused');
    // fresh, not paused, decided: decided
    w.raw.exec(`UPDATE paused SET since = NULL WHERE project = '${P}'`);
    expect(await w.store.approve(P, idN(3), HASH, ASSERT)).toBe('decided');
  });

  it('approve of option 3 withdraws a live option 2 of the same group, inside its hold, as replaced', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k2', 'g-1', { params: { option: '2' } }), entry('k3', 'g-1', { params: { option: '3' } })], T0);
    await w.store.issue(P, 'k2', idN(2));
    await w.store.issue(P, 'k3', idN(3));
    expect(await w.store.approve(P, idN(2), HASH, ASSERT)).toBe('ok');
    tick(30 * SEC);
    expect(await w.store.approve(P, idN(3), HASH, ASSERT)).toBe('ok');
    const two = await w.store.issuedRow(P, idN(2));
    expect(two?.withdrawnBy).toBe('replaced');
    expect(two?.withdrawnAt).toBe(at(30 * SEC));
    const three = await w.store.issuedRow(P, idN(3));
    expect(three?.approvedAt).toBe(at(30 * SEC));
    expect(three?.withdrawnAt).toBe(null);
  });

  it('replaces only the same group of the same project', async () => {
    const w = world();
    await approvedAt(w, 'ka', idN(1), 'g-1');
    await approvedAt(w, 'kb', idN(2), 'g-2');
    await approvedAt(w, 'kq', idN(3), 'g-1', Q);
    await w.store.putItems(P, [entry('ka', 'g-1'), entry('kb', 'g-2'), entry('kc', 'g-1')], T0);
    await w.store.issue(P, 'kc', idN(4));
    tick(SEC);
    expect(await w.store.approve(P, idN(4), HASH, ASSERT)).toBe('ok');
    expect((await w.store.issuedRow(P, idN(1)))?.withdrawnBy).toBe('replaced');
    expect((await w.store.issuedRow(P, idN(2)))?.withdrawnAt).toBe(null);
    expect((await w.store.issuedRow(Q, idN(3)))?.withdrawnAt).toBe(null);
  });

  it('approve of option 3 after option 2 is past its hold gives decided, and leaves everything as it was', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k2', 'g-1'), entry('k3', 'g-1')], T0);
    await w.store.issue(P, 'k2', idN(2));
    await w.store.issue(P, 'k3', idN(3));
    await w.store.approve(P, idN(2), HASH, ASSERT);
    tick(61 * SEC);
    expect(await w.store.approve(P, idN(3), HASH, ASSERT)).toBe('decided');
    expect((await w.store.issuedRow(P, idN(3)))?.approvedAt).toBe(null);
    expect((await w.store.issuedRow(P, idN(2)))?.withdrawnAt).toBe(null);
  });

  it('the hold ends at exactly sixty seconds: inside at 59.999 s (replaced), decided at 60 s', async () => {
    for (const [after, want] of [[60 * SEC - 1, 'ok'], [60 * SEC, 'decided']] as const) {
      vi.setSystemTime(new Date(T0));
      const w = world();
      await w.store.putItems(P, [entry('k2', 'g-1'), entry('k3', 'g-1')], T0);
      await w.store.issue(P, 'k2', idN(2));
      await w.store.issue(P, 'k3', idN(3));
      await w.store.approve(P, idN(2), HASH, ASSERT);
      tick(after);
      expect([after, await w.store.approve(P, idN(3), HASH, ASSERT)]).toEqual([after, want]);
    }
  });

  it('approve after option 2 has a receipt gives decided', async () => {
    const w = world();
    await approvedAt(w, 'k2', idN(2));
    await w.store.putItems(P, [entry('k2'), entry('k3')], T0);
    await w.store.issue(P, 'k3', idN(3));
    tick(61 * SEC);
    await w.store.ready(P, 10);
    await w.store.receipts(P, [idN(2)]);
    expect(await w.store.approve(P, idN(3), HASH, ASSERT)).toBe('decided');
  });

  it('a delivered approval decides the group even when its hold was never passed', async () => {
    const w = world();
    await approvedAt(w, 'k2', idN(2));
    await w.store.putItems(P, [entry('k2'), entry('k3')], T0);
    await w.store.issue(P, 'k3', idN(3));
    w.raw.exec(`UPDATE heavy_approvals SET delivered_at = '${T0}' WHERE id = '${idN(2)}'`);
    expect(await w.store.approve(P, idN(3), HASH, ASSERT)).toBe('decided');
  });

  it('a withdrawn approval past its hold does not decide the group, nor does another group or project', async () => {
    const w = world();
    await approvedAt(w, 'k2', idN(2), 'g-1');
    await approvedAt(w, 'kx', idN(5), 'g-2');
    await approvedAt(w, 'kq', idN(6), 'g-1', Q);
    await w.store.putItems(P, [entry('k2', 'g-1'), entry('kx', 'g-2'), entry('k3', 'g-1')], T0);
    await w.store.issue(P, 'k3', idN(3));
    w.raw.exec(`UPDATE heavy_approvals SET withdrawn_at = '${T0}', withdrawn_by = 'pause' WHERE id = '${idN(2)}'`);
    tick(5 * MIN);
    expect(await w.store.approve(P, idN(3), HASH, ASSERT)).toBe('ok');
  });

  it('a refused approve withdraws nothing of the group (paused, expired, used)', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k2', 'g-1'), entry('k3', 'g-1')], T0);
    await w.store.issue(P, 'k3', idN(3));
    tick(10 * MIN);
    await w.store.issue(P, 'k2', idN(2));
    expect(await w.store.approve(P, idN(2), HASH, ASSERT)).toBe('ok');
    // k3 is expired: k2 stays
    expect(await w.store.approve(P, idN(3), HASH, ASSERT)).toBe('expired');
    expect((await w.store.issuedRow(P, idN(2)))?.withdrawnAt).toBe(null);
    // an unknown id, and a used one
    expect(await w.store.approve(P, idN(8), HASH, ASSERT)).toBe('used');
    expect(await w.store.approve(P, idN(2), HASH, ASSERT)).toBe('used');
    expect((await w.store.issuedRow(P, idN(2)))?.withdrawnAt).toBe(null);
    // paused: fresh id, k2 stays
    await w.store.issue(P, 'k3', idN(4));
    w.raw.exec(`INSERT INTO paused (project, since) VALUES ('${P}', '${at(10 * MIN)}')`);
    expect(await w.store.approve(P, idN(4), HASH, ASSERT)).toBe('paused');
    expect((await w.store.issuedRow(P, idN(2)))?.withdrawnAt).toBe(null);
  });

  it('answers guard on a base-only schema and when the schema has something extra, and never throws', async () => {
    const base = world({ heavy: false });
    expect(await base.store.approve(P, idN(1), HASH, ASSERT)).toBe('guard');
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    await w.store.issue(P, 'k1', idN(1));
    w.raw.exec('CREATE TRIGGER ht AFTER UPDATE ON heavy_approvals BEGIN DELETE FROM heavy_approvals WHERE id = NEW.id; END');
    expect(await w.store.approve(P, idN(1), HASH, ASSERT)).toBe('guard');
  });
});

describe('withdraw', () => {
  it('undo inside the hold is ok, stamps the store clock, and a second one is none', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(59 * SEC + 999);
    expect(await w.store.withdraw(P, idN(1), 'undo')).toBe('ok');
    const row = await w.store.issuedRow(P, idN(1));
    expect(row?.withdrawnBy).toBe('undo');
    expect(row?.withdrawnAt).toBe(at(59 * SEC + 999));
    expect(await w.store.withdraw(P, idN(1), 'undo')).toBe('none');
    expect(await w.store.withdraw(P, idN(1), 'pause')).toBe('none');
    expect((await w.store.issuedRow(P, idN(1)))?.withdrawnBy).toBe('undo');
  });

  it('undo at 60 s and at 61 s gives late, leaving the row', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(60 * SEC);
    expect(await w.store.withdraw(P, idN(1), 'undo')).toBe('late');
    tick(SEC);
    expect(await w.store.withdraw(P, idN(1), 'undo')).toBe('late');
    expect((await w.store.issuedRow(P, idN(1)))?.withdrawnAt).toBe(null);
  });

  it("gives none for an unknown id, another project's id, and an id issued but not approved", async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    await w.store.issue(P, 'k1', idN(2));
    for (const by of ['undo', 'pause', 'replaced'] as const) {
      expect([by, await w.store.withdraw(P, idN(9), by)]).toEqual([by, 'none']);
      expect([by, await w.store.withdraw(Q, idN(1), by)]).toEqual([by, 'none']);
      expect([by, await w.store.withdraw(P, idN(2), by)]).toEqual([by, 'none']);
    }
    expect((await w.store.issuedRow(P, idN(1)))?.withdrawnAt).toBe(null);
  });

  it('pause and replaced have no hold check', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    await approvedAt(w, 'k2', idN(2), 'g-2');
    tick(5 * MIN);
    expect(await w.store.withdraw(P, idN(1), 'pause')).toBe('ok');
    expect(await w.store.withdraw(P, idN(2), 'replaced')).toBe('ok');
    expect((await w.store.issuedRow(P, idN(1)))?.withdrawnBy).toBe('pause');
    expect((await w.store.issuedRow(P, idN(2)))?.withdrawnBy).toBe('replaced');
  });

  it('never touches a delivered row, whoever asks', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(61 * SEC);
    await w.store.ready(P, 10);
    await w.store.receipts(P, [idN(1)]);
    for (const by of ['undo', 'pause', 'replaced'] as const) {
      expect([by, await w.store.withdraw(P, idN(1), by)]).toEqual([by, 'late']);
    }
    const row = await w.store.issuedRow(P, idN(1));
    expect(row?.withdrawnAt).toBe(null);
    expect(row?.withdrawnBy).toBe(null);
    expect(row?.deliveredAt).toBe(at(61 * SEC));
  });

  it('an undo of a row delivered inside the hold is late', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    w.raw.exec(`UPDATE heavy_approvals SET delivered_at = '${T0}' WHERE id = '${idN(1)}'`);
    expect(await w.store.withdraw(P, idN(1), 'undo')).toBe('late');
  });

  it('throws on a base-only schema, never reporting a withdrawal that was not made', async () => {
    const w = world({ heavy: false });
    await expect(w.store.withdraw(P, idN(1), 'undo')).rejects.toThrow();
    const t = world();
    await approvedAt(t, 'k1', idN(1));
    t.raw.exec('CREATE TRIGGER ht AFTER UPDATE ON heavy_approvals BEGIN DELETE FROM heavy_approvals WHERE id = NEW.id; END');
    await expect(t.store.withdraw(P, idN(1), 'undo')).rejects.toThrow();
  });
});

describe('ready, heavyCount and nextHeavyEdge', () => {
  it('excludes a row inside the hold and takes it at 60 s, as an approval row', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(60 * SEC - 1);
    expect(await w.store.ready(P, 10)).toEqual([]);
    expect(await w.store.heavyCount(P)).toBe(0);
    tick(1);
    const got = await w.store.ready(P, 10);
    expect(got).toEqual<ApprovalRow[]>([
      {
        id: idN(1), project: P, key: 'k1', textHash: HASH, from: T0, issuedAt: T0, approvedAt: T0,
        authenticatorData: ASSERT.authenticatorData, clientDataJSON: ASSERT.clientDataJSON, signature: ASSERT.signature,
        withdrawnAt: null, withdrawnBy: null, handedAt: at(60 * SEC), deliveredAt: null,
      },
    ]);
    expect(await w.store.heavyCount(P)).toBe(1);
  });

  it('marks what it returns with handed_at, and a second ready keeps the first mark', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1), 'g-1');
    tick(SEC);
    await approvedAt(w, 'k2', idN(2), 'g-2');
    tick(SEC);
    await approvedAt(w, 'k3', idN(3), 'g-3');
    await w.store.issue(P, 'k1', idN(9));
    tick(2 * MIN);
    const first = await w.store.ready(P, 2);
    expect(first.map((r) => [r.id, r.handedAt])).toEqual([[idN(1), at(2 * MIN + 2 * SEC)], [idN(2), at(2 * MIN + 2 * SEC)]]);
    expect((await w.store.issuedRow(P, idN(3)))?.handedAt).toBe(null);
    tick(10 * SEC);
    const second = await w.store.ready(P, 10);
    expect(second.map((r) => [r.id, r.handedAt])).toEqual([
      [idN(1), at(2 * MIN + 2 * SEC)],
      [idN(2), at(2 * MIN + 2 * SEC)],
      [idN(3), at(2 * MIN + 12 * SEC)],
    ]);
    expect(w.one('SELECT COUNT(*) AS n FROM heavy_approvals WHERE approved_at IS NULL')).toEqual({ n: 1 });
    expect(w.one('SELECT COUNT(*) AS n FROM heavy_approvals WHERE handed_at IS NOT NULL AND approved_at IS NULL')).toEqual({ n: 0 });
  });

  it('marks nothing and gives [] when the write cannot be made, and never gives an unmarked row', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(2 * MIN);
    const failing: D1Like = { prepare: (sql) => w.db.prepare(sql), batch: () => Promise.reject(new Error('no')) };
    expect(await heavyStore(failing).ready(P, 10)).toEqual([]);
    expect((await w.store.issuedRow(P, idN(1)))?.handedAt).toBe(null);
    // a pause landing between the read and the write: the write marks nothing, so nothing is given
    const racy = heavyStore(racing(w, () => w.raw.exec(`INSERT INTO paused (project, since) VALUES ('${P}', '${at(2 * MIN)}')`)));
    expect(await racy.ready(P, 10)).toEqual([]);
    expect((await w.store.issuedRow(P, idN(1)))?.handedAt).toBe(null);
  });

  it('a failing write gives [] even for a row handed over before, and keeps its first mark', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(2 * MIN);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(1)]);
    tick(SEC);
    const failing: D1Like = { prepare: (sql) => w.db.prepare(sql), batch: () => Promise.reject(new Error('no')) };
    expect(await heavyStore(failing).ready(P, 10)).toEqual([]);
    expect((await w.store.issuedRow(P, idN(1)))?.handedAt).toBe(at(2 * MIN));
  });

  it('never marks a withdrawn row or an expired row, which would take a limit slot from a live one', async () => {
    const w = world();
    await approvedAt(w, 'k2', idN(2), 'g-2');
    setClock(24 * HOUR);
    await approvedAt(w, 'k1', idN(1), 'g-1');
    await w.store.withdraw(P, idN(1), 'undo');
    await approvedAt(w, 'k3', idN(3), 'g-3');
    tick(61 * SEC);
    expect((await w.store.ready(P, 1)).map((r) => r.id)).toEqual([idN(3)]);
    expect((await w.store.issuedRow(P, idN(1)))?.handedAt).toBe(null);
    expect((await w.store.issuedRow(P, idN(2)))?.handedAt).toBe(null);
  });

  it('a row handed over, then paused away, is never handed over again: not while paused, not after Resume', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(2 * MIN);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(1)]);
    tick(MIN);
    await w.store.pause(P);
    expect(await w.store.ready(P, 10)).toEqual([]);
    tick(SEC);
    await w.store.issueResume(P, idN(20));
    expect(await w.store.resume(P, idN(20))).toBe('ok');
    expect(await w.store.ready(P, 10)).toEqual([]);
    expect(await w.store.heavyCount(P)).toBe(0);
    expect((await w.store.issuedRow(P, idN(1)))?.handedAt).toBe(at(2 * MIN));
  });

  it('a group decided by a receipt row holds back its other approvals: ready leaves them out', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1), 'g-1');
    await approvedAt(w, 'k2', idN(2), 'g-2');
    await approvedAt(w, 'kq', idN(3), 'g-1', Q);
    w.raw.exec(`INSERT INTO heavy_receipts (id, project, at) VALUES ('${idN(1)}', '${P}', '${T0}')`);
    await w.store.putItems(P, [entry('k1', 'g-1'), entry('k2', 'g-2'), entry('k5', 'g-1')], T0);
    await w.store.issue(P, 'k5', idN(5));
    w.raw.exec(`UPDATE heavy_approvals SET approved_at = '${T0}', text_hash = 'h', authenticator_data = 'a', client_data_json = 'c', signature = 's' WHERE id = '${idN(5)}'`);
    tick(2 * MIN);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(2)]);
    expect(await w.store.heavyCount(P)).toBe(1);
    expect((await w.store.ready(Q, 10)).map((r) => r.id)).toEqual([idN(3)]);
  });

  it('hands a row over again until its receipt arrives', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(2 * MIN);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(1)]);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(1)]);
    await w.store.receipts(P, [idN(1)]);
    expect(await w.store.ready(P, 10)).toEqual([]);
    expect(await w.store.heavyCount(P)).toBe(0);
  });

  it('leaves out a withdrawn row, an unapproved row, and another project', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    await approvedAt(w, 'k2', idN(2), 'g-2');
    await approvedAt(w, 'kq', idN(3), 'g-1', Q);
    await w.store.issue(P, 'k1', idN(4));
    await w.store.withdraw(P, idN(2), 'pause');
    tick(2 * MIN);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(1)]);
    expect((await w.store.ready(Q, 10)).map((r) => r.id)).toEqual([idN(3)]);
    expect(await w.store.heavyCount(P)).toBe(1);
  });

  it('never gives an expired approval: its lifetime is 24 hours from from_at', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(24 * HOUR - 1);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(1)]);
    expect(await w.store.heavyCount(P)).toBe(1);
    tick(1);
    expect(await w.store.ready(P, 10)).toEqual([]);
    expect(await w.store.heavyCount(P)).toBe(0);
    expect(await w.store.nextHeavyEdge(P)).toBe(null);
  });

  it('measures the lifetime from from_at, not from approval', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    await w.store.issue(P, 'k1', idN(1));
    tick(9 * MIN);
    await w.store.approve(P, idN(1), HASH, ASSERT);
    tick(24 * HOUR - 9 * MIN - 1);
    expect(await w.store.ready(P, 10)).toHaveLength(1);
    tick(1);
    expect(await w.store.ready(P, 10)).toEqual([]);
  });

  it('gives at most limit rows, oldest approval first, and nothing for a limit that is not a positive whole number', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1), 'g-1');
    tick(SEC);
    await approvedAt(w, 'k2', idN(2), 'g-2');
    tick(SEC);
    await approvedAt(w, 'k3', idN(3), 'g-3');
    tick(2 * MIN);
    expect((await w.store.ready(P, 2)).map((r) => r.id)).toEqual([idN(1), idN(2)]);
    expect((await w.store.ready(P, 1)).map((r) => r.id)).toEqual([idN(1)]);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(1), idN(2), idN(3)]);
    expect(await w.store.heavyCount(P)).toBe(3);
    for (const bad of [0, -1, 1.5, Number.NaN]) expect([bad, await w.store.ready(P, bad)]).toEqual([bad, []]);
  });

  it('gives nothing while paused, and the rows come back only when the pause did not withdraw them', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(2 * MIN);
    w.raw.exec(`INSERT INTO paused (project, since) VALUES ('${P}', '${at(2 * MIN)}')`);
    expect(await w.store.ready(P, 10)).toEqual([]);
    expect(await w.store.heavyCount(P)).toBe(0);
    expect(await w.store.nextHeavyEdge(P)).toBe(null);
    w.raw.exec(`UPDATE paused SET since = NULL WHERE project = '${P}'`);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(1)]);
  });

  it('after pause and resume, an approval the pause withdrew does not come back, and a later one does', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(2 * MIN);
    expect(await w.store.pause(P)).toBe('ok');
    const resume = await w.store.issueResume(P, idN(20));
    expect(resume).toEqual({ from: at(2 * MIN) });
    expect(await w.store.resume(P, idN(20))).toBe('ok');
    expect(await w.store.ready(P, 10)).toEqual([]);
    await approvedAt(w, 'k2', idN(2), 'g-2');
    tick(61 * SEC);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(2)]);
  });

  it('nextHeavyEdge gives the earliest hold end still ahead, and null when there is none', async () => {
    const w = world();
    expect(await w.store.nextHeavyEdge(P)).toBe(null);
    await approvedAt(w, 'k1', idN(1), 'g-1');
    tick(10 * SEC);
    await approvedAt(w, 'k2', idN(2), 'g-2');
    expect(await w.store.nextHeavyEdge(P)).toBe(at(60 * SEC));
    expect(await w.store.nextHeavyEdge(Q)).toBe(null);
    await w.store.withdraw(P, idN(1), 'undo');
    expect(await w.store.nextHeavyEdge(P)).toBe(at(70 * SEC));
    tick(60 * SEC);
    expect(await w.store.nextHeavyEdge(P)).toBe(null);
  });

  it('give nothing on a base-only schema', async () => {
    const w = world({ heavy: false });
    expect(await w.store.ready(P, 10)).toEqual([]);
    expect(await w.store.heavyCount(P)).toBe(0);
    expect(await w.store.nextHeavyEdge(P)).toBe(null);
  });
});

describe('receipts', () => {
  it('sets delivered_at and a receipt row for ids that were ready, at the store clock', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(2 * MIN);
    await w.store.ready(P, 10);
    await w.store.receipts(P, [idN(1)]);
    expect((await w.store.issuedRow(P, idN(1)))?.deliveredAt).toBe(at(2 * MIN));
    expect(w.one('SELECT id, project, at FROM heavy_receipts')).toEqual({ id: idN(1), project: P, at: at(2 * MIN) });
  });

  it('ignores ids that were not ready: inside the hold, withdrawn, unapproved, unknown, another project', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1), 'g-1');
    await approvedAt(w, 'k2', idN(2), 'g-2');
    await w.store.withdraw(P, idN(2), 'undo');
    await w.store.issue(P, 'k1', idN(3));
    await approvedAt(w, 'kq', idN(4), 'g-1', Q);
    tick(30 * SEC);
    await w.store.receipts(P, [idN(1), idN(2), idN(3), idN(4), idN(9)]);
    tick(31 * SEC);
    await w.store.receipts(P, [idN(2), idN(3), idN(4), idN(9)]);
    expect(w.one('SELECT COUNT(*) AS n FROM heavy_receipts')).toEqual({ n: 0 });
    expect((await w.store.issuedRow(P, idN(1)))?.deliveredAt).toBe(null);
    expect((await w.store.issuedRow(Q, idN(4)))?.deliveredAt).toBe(null);
  });

  it('records a receipt for an id handed over before its lifetime ended and received after it, and it then decides the group', async () => {
    const w = world();
    await approvedAt(w, 'k2', idN(2));
    await w.store.putItems(P, [entry('k2'), entry('k3')], T0);
    setClock(61 * SEC);
    await w.store.ready(P, 10);
    setClock(24 * HOUR + 1);
    await w.store.receipts(P, [idN(2)]);
    expect(w.one('SELECT id, project, at FROM heavy_receipts')).toEqual({ id: idN(2), project: P, at: at(24 * HOUR + 1) });
    expect((await w.store.issuedRow(P, idN(2)))?.deliveredAt).toBe(at(24 * HOUR + 1));
    expect((await w.store.records(P))[0]?.state).toBe('delivered');
    await w.store.issue(P, 'k3', idN(3));
    expect(await w.store.approve(P, idN(3), HASH, ASSERT)).toBe('decided');
  });

  it('still ignores an id inside its hold, one withdrawn, one unapproved, and another project\'s, however late', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1), 'g-1');
    await approvedAt(w, 'k2', idN(2), 'g-2');
    await w.store.withdraw(P, idN(2), 'undo');
    await w.store.issue(P, 'k1', idN(3));
    await approvedAt(w, 'kq', idN(4), 'g-1', Q);
    setClock(60 * SEC - 1);
    await w.store.receipts(P, [idN(1)]);
    expect(w.one('SELECT COUNT(*) AS n FROM heavy_receipts')).toEqual({ n: 0 });
    setClock(24 * HOUR + 1);
    await w.store.receipts(P, [idN(2), idN(3), idN(4), idN(9)]);
    expect(w.one('SELECT COUNT(*) AS n FROM heavy_receipts')).toEqual({ n: 0 });
    expect((await w.store.issuedRow(P, idN(1)))?.deliveredAt).toBe(null);
    expect((await w.store.issuedRow(Q, idN(4)))?.deliveredAt).toBe(null);
  });

  it('a receipt for an id handed over and then withdrawn by the pause is recorded: delivered, both facts kept, the group decided, never handed over again', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    await w.store.putItems(P, [entry('k1'), entry('k3')], T0);
    tick(2 * MIN);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(1)]);
    tick(MIN);
    expect(await w.store.pause(P)).toBe('ok');
    tick(MIN);
    await expect(w.store.receipts(P, [idN(1)])).resolves.toBeUndefined();
    expect(w.one('SELECT id, project, at FROM heavy_receipts')).toEqual({ id: idN(1), project: P, at: at(4 * MIN) });
    const row = await w.store.issuedRow(P, idN(1));
    expect([row?.deliveredAt, row?.withdrawnBy, row?.withdrawnAt, row?.handedAt]).toEqual([at(4 * MIN), 'pause', at(3 * MIN), at(2 * MIN)]);
    const record = (await w.store.records(P)).find((r) => r.id === idN(1));
    expect(record).toMatchObject({ state: 'delivered', withdrawnBy: 'pause', withdrawnAt: at(3 * MIN), handedAt: at(2 * MIN), deliveredAt: at(4 * MIN) });
    await w.store.issueResume(P, idN(20));
    expect(await w.store.resume(P, idN(20))).toBe('ok');
    await w.store.issue(P, 'k3', idN(3));
    expect(await w.store.approve(P, idN(3), HASH, ASSERT)).toBe('decided');
    expect(await w.store.ready(P, 10)).toEqual([]);
    expect(await w.store.heavyCount(P)).toBe(0);
  });

  /** A handed over, Pause, Resume, then B of the same group approved (at 4 min) and past its hold; the clock is at 5 min 1 s. */
  async function afterResume(w: World): Promise<void> {
    await approvedAt(w, 'k1', idN(1), 'g-1');
    await w.store.putItems(P, [entry('k1', 'g-1'), entry('k3', 'g-1')], T0);
    tick(2 * MIN);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(1)]);
    tick(MIN);
    await w.store.pause(P);
    tick(MIN);
    await w.store.issueResume(P, idN(20));
    expect(await w.store.resume(P, idN(20))).toBe('ok');
    await w.store.issue(P, 'k3', idN(3));
    expect(await w.store.approve(P, idN(3), HASH, ASSERT)).toBe('ok');
    tick(61 * SEC);
  }

  it('A\'s receipt after Resume decides the group: B, approved and not handed over, is withdrawn as replaced and never handed', async () => {
    const w = world();
    await afterResume(w);
    await w.store.receipts(P, [idN(1)]);
    const b = await w.store.issuedRow(P, idN(3));
    expect([b?.withdrawnBy, b?.withdrawnAt, b?.handedAt, b?.deliveredAt]).toEqual(['replaced', at(5 * MIN + SEC), null, null]);
    expect(await w.store.ready(P, 10)).toEqual([]);
    expect(await w.store.heavyCount(P)).toBe(0);
    const records = await w.store.records(P);
    expect(records.find((r) => r.id === idN(1))).toMatchObject({ state: 'delivered', withdrawnBy: 'pause' });
    expect(records.find((r) => r.id === idN(3))).toMatchObject({ state: 'withdrawn', withdrawnBy: 'replaced' });
  });

  it('the B replaced by A\'s late receipt stays in the record with both times, beside A delivered at that same moment, and is never handed over', async () => {
    const w = world();
    await afterResume(w);
    await w.store.receipts(P, [idN(1)]);
    expect(await w.store.ready(P, 10)).toEqual([]);
    tick(MIN);
    expect(await w.store.ready(P, 10)).toEqual([]);
    const records = await w.store.records(P);
    expect(records.map((r) => r.id)).toEqual([idN(3), idN(1)]);
    const [b, a] = records;
    expect([b?.state, b?.withdrawnBy, b?.group, b?.approvedAt, b?.withdrawnAt, b?.handedAt, b?.deliveredAt]).toEqual([
      'withdrawn', 'replaced', 'g-1', at(4 * MIN), at(5 * MIN + SEC), null, null,
    ]);
    expect([a?.state, a?.group, a?.approvedAt, a?.handedAt, a?.deliveredAt]).toEqual(['delivered', 'g-1', T0, at(2 * MIN), at(5 * MIN + SEC)]);
    expect(b?.withdrawnAt).toBe(a?.deliveredAt);
    tick(25 * 60 * MIN);
    expect(await w.store.ready(P, 10)).toEqual([]);
    const later = await w.store.records(P);
    expect(later.map((r) => [r.id, r.state, r.withdrawnBy, r.approvedAt, r.withdrawnAt, r.deliveredAt])).toEqual([
      [idN(3), 'withdrawn', 'replaced', at(4 * MIN), at(5 * MIN + SEC), null],
      [idN(1), 'delivered', 'pause', T0, at(3 * MIN), at(5 * MIN + SEC)],
    ]);
  });

  it('a B that was already handed over is left alone by A\'s receipt, and its own receipt still counts', async () => {
    const w = world();
    await afterResume(w);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(3)]);
    await w.store.receipts(P, [idN(1)]);
    expect((await w.store.issuedRow(P, idN(3)))?.withdrawnAt).toBe(null);
    expect(await w.store.ready(P, 10)).toEqual([]);
    expect(await w.store.heavyCount(P)).toBe(0);
    await w.store.receipts(P, [idN(3)]);
    const records = await w.store.records(P);
    expect(records.find((r) => r.id === idN(1))?.state).toBe('delivered');
    expect(records.find((r) => r.id === idN(3))).toMatchObject({ state: 'delivered', withdrawnBy: null });
  });

  it('the group withdrawal takes only this project\'s group, and rows with no receipt after the batch', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1), 'g-1');
    await approvedAt(w, 'k2', idN(2), 'g-2');
    await approvedAt(w, 'kq', idN(3), 'g-1', Q);
    tick(2 * MIN);
    await w.store.ready(P, 1);
    await w.store.receipts(P, [idN(1)]);
    expect((await w.store.issuedRow(P, idN(2)))?.withdrawnAt).toBe(null);
    expect((await w.store.issuedRow(Q, idN(3)))?.withdrawnAt).toBe(null);
  });

  it('refuses a receipt for an approved, past-hold id that was never handed over, and changes nothing', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(2 * MIN);
    await expect(w.store.receipts(P, [idN(1)])).resolves.toBeUndefined();
    expect(w.one('SELECT COUNT(*) AS n FROM heavy_receipts')).toEqual({ n: 0 });
    const row = await w.store.issuedRow(P, idN(1));
    expect([row?.deliveredAt, row?.handedAt]).toEqual([null, null]);
    expect((await w.store.ready(P, 10)).map((r) => r.id)).toEqual([idN(1)]);
  });

  it('a receipt of this project is refused for another project\'s handed-over id', async () => {
    const w = world();
    await approvedAt(w, 'kq', idN(4), 'g-1', Q);
    tick(2 * MIN);
    await w.store.ready(Q, 10);
    await w.store.receipts(P, [idN(4)]);
    expect((await w.store.issuedRow(Q, idN(4)))?.deliveredAt).toBe(null);
    expect(w.one('SELECT COUNT(*) AS n FROM heavy_receipts')).toEqual({ n: 0 });
  });

  it('a second receipt for the same id changes nothing', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(2 * MIN);
    await w.store.ready(P, 10);
    await w.store.receipts(P, [idN(1)]);
    tick(MIN);
    await w.store.receipts(P, [idN(1)]);
    expect((await w.store.issuedRow(P, idN(1)))?.deliveredAt).toBe(at(2 * MIN));
    expect(w.one('SELECT COUNT(*) AS n, MIN(at) AS at FROM heavy_receipts')).toEqual({ n: 1, at: at(2 * MIN) });
  });

  it('takes an empty list and does nothing', async () => {
    const w = world();
    await expect(w.store.receipts(P, [])).resolves.toBeUndefined();
  });

  it('throws on a base-only schema', async () => {
    const w = world({ heavy: false });
    await expect(w.store.receipts(P, [idN(1)])).rejects.toThrow();
  });
});

describe('records', () => {
  it('gives a newest-first row per approved approval, joined to its item', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1), 'g-1');
    await w.store.issue(P, 'k1', idN(7));
    tick(5 * SEC);
    await approvedAt(w, 'k2', idN(2), 'g-2');
    await approvedAt(w, 'kq', idN(3), 'g-1', Q);
    expect(await w.store.records(P)).toEqual([
      { id: idN(2), key: 'k2', action: 'approve-x', title: 'Title k2', text: ['Line one', 'Line two'], group: 'g-2', from: at(5 * SEC), approvedAt: at(5 * SEC), state: 'approved', withdrawnBy: null, withdrawnAt: null, handedAt: null, deliveredAt: null },
      { id: idN(1), key: 'k1', action: 'approve-x', title: 'Title k1', text: ['Line one', 'Line two'], group: 'g-1', from: T0, approvedAt: T0, state: 'approved', withdrawnBy: null, withdrawnAt: null, handedAt: null, deliveredAt: null },
    ]);
    expect((await w.store.records(Q)).map((r) => r.id)).toEqual([idN(3)]);
  });

  it('has the state withdrawn with who withdrew, and delivered with its time', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1), 'g-1');
    await approvedAt(w, 'k2', idN(2), 'g-2');
    await w.store.withdraw(P, idN(1), 'undo');
    tick(2 * MIN);
    await w.store.ready(P, 10);
    await w.store.receipts(P, [idN(2)]);
    const got = await w.store.records(P);
    const by = (id: string) => got.find((r) => r.id === id);
    expect(by(idN(1))?.state).toBe('withdrawn');
    expect(by(idN(1))?.withdrawnBy).toBe('undo');
    expect(by(idN(2))?.state).toBe('delivered');
    expect(by(idN(2))?.deliveredAt).toBe(at(2 * MIN));
    expect(by(idN(2))?.withdrawnBy).toBe(null);
  });

  it('computes expired on read from from_at plus 24 hours', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(24 * HOUR - 1);
    expect((await w.store.records(P))[0]?.state).toBe('approved');
    tick(1);
    expect((await w.store.records(P))[0]?.state).toBe('expired');
  });

  it('orders the states delivered, then withdrawn, then expired, then approved', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1), 'g-1');
    await approvedAt(w, 'k2', idN(2), 'g-2');
    await approvedAt(w, 'k3', idN(3), 'g-3');
    await approvedAt(w, 'k4', idN(4), 'g-4');
    w.raw.exec(`UPDATE heavy_approvals SET delivered_at = '${T0}', withdrawn_at = '${T0}', withdrawn_by = 'pause' WHERE id = '${idN(1)}'`);
    w.raw.exec(`UPDATE heavy_approvals SET withdrawn_at = '${T0}', withdrawn_by = 'pause' WHERE id IN ('${idN(2)}')`);
    w.raw.exec(`UPDATE heavy_approvals SET delivered_at = '${T0}' WHERE id = '${idN(3)}'`);
    tick(25 * HOUR);
    const got = await w.store.records(P);
    const state = (id: string) => got.find((r) => r.id === id)?.state;
    expect(state(idN(1))).toBe('delivered');
    expect(state(idN(2))).toBe('withdrawn');
    expect(state(idN(3))).toBe('delivered');
    expect(state(idN(4))).toBe('expired');
  });

  it('gives nothing on a base-only schema', async () => {
    expect(await world({ heavy: false }).store.records(P)).toEqual([]);
  });
});

describe('pause', () => {
  it('sets since to the store clock, nulls the resume fields, and withdraws undelivered approvals as pause', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1), 'g-1');
    await approvedAt(w, 'k2', idN(2), 'g-2');
    await approvedAt(w, 'k3', idN(3), 'g-3');
    await approvedAt(w, 'kq', idN(4), 'g-1', Q);
    await w.store.issue(P, 'k1', idN(5));
    tick(2 * MIN);
    await w.store.ready(P, 10);
    await w.store.receipts(P, [idN(3)]);
    tick(SEC);
    w.raw.exec(`INSERT INTO paused (project, since, resume_id, resume_from) VALUES ('${P}', NULL, 'stale', '${T0}')`);
    expect(await w.store.pause(P)).toBe('ok');
    expect(w.one('SELECT since, resume_id, resume_from FROM paused WHERE project = ?', P)).toEqual({ since: at(2 * MIN + SEC), resume_id: null, resume_from: null });
    expect(await w.store.pausedSince(P)).toBe(at(2 * MIN + SEC));
    for (const id of [idN(1), idN(2)]) {
      const row = await w.store.issuedRow(P, id);
      expect([id, row?.withdrawnBy, row?.withdrawnAt]).toEqual([id, 'pause', at(2 * MIN + SEC)]);
    }
    const delivered = await w.store.issuedRow(P, idN(3));
    expect(delivered?.withdrawnAt).toBe(null);
    expect(delivered?.deliveredAt).toBe(at(2 * MIN));
    expect((await w.store.issuedRow(P, idN(5)))?.withdrawnAt).toBe(null);
    expect((await w.store.issuedRow(Q, idN(4)))?.withdrawnAt).toBe(null);
    expect(await w.store.pausedSince(Q)).toBe(null);
  });

  it('creates the paused row when there is none, and says already when since is set', async () => {
    const w = world();
    expect(w.one('SELECT COUNT(*) AS n FROM paused')).toEqual({ n: 0 });
    expect(await w.store.pause(P)).toBe('ok');
    expect(w.one('SELECT COUNT(*) AS n FROM paused')).toEqual({ n: 1 });
    tick(SEC);
    expect(await w.store.pause(P)).toBe('already');
    expect(await w.store.pausedSince(P)).toBe(T0);
  });

  it('can be set again after a resume', async () => {
    const w = world();
    await w.store.pause(P);
    await w.store.issueResume(P, idN(20));
    await w.store.resume(P, idN(20));
    tick(SEC);
    expect(await w.store.pause(P)).toBe('ok');
    expect(await w.store.pausedSince(P)).toBe(at(SEC));
  });

  it('throws on a base-only schema, never saying it paused', async () => {
    await expect(world({ heavy: false }).store.pause(P)).rejects.toThrow();
    const t = world();
    t.raw.exec('CREATE INDEX hi ON heavy_items (group_key)');
    await expect(t.store.pause(P)).rejects.toThrow();
  });
});

describe('issueResume and resume', () => {
  it('issueResume says not-paused when there is no pause, or since is null', async () => {
    const w = world();
    expect(await w.store.issueResume(P, idN(20))).toBe('not-paused');
    w.raw.exec(`INSERT INTO paused (project, since) VALUES ('${P}', NULL)`);
    expect(await w.store.issueResume(P, idN(20))).toBe('not-paused');
    expect(w.one('SELECT resume_id FROM paused')).toEqual({ resume_id: null });
  });

  it("issueResume sets resume_id and resume_from at the store clock, and a later one replaces the id", async () => {
    const w = world();
    await w.store.pause(P);
    tick(3 * SEC);
    const got = await w.store.issueResume(P, idN(20));
    expect(got).toEqual({ from: at(3 * SEC) });
    expect((got as { from: string }).from).toMatch(ISO);
    expect(w.one('SELECT resume_id, resume_from FROM paused')).toEqual({ resume_id: idN(20), resume_from: at(3 * SEC) });
    tick(SEC);
    expect(await w.store.issueResume(P, idN(21))).toEqual({ from: at(4 * SEC) });
    expect(await w.store.resume(P, idN(20))).toBe('used');
    expect(await w.store.resume(P, idN(21))).toBe('ok');
  });

  it('resume clears since, and nulls the resume fields in the same write', async () => {
    const w = world();
    await w.store.pause(P);
    await w.store.issueResume(P, idN(20));
    tick(SEC);
    expect(await w.store.resume(P, idN(20))).toBe('ok');
    expect(w.one('SELECT since, resume_id, resume_from FROM paused')).toEqual({ since: null, resume_id: null, resume_from: null });
    expect(await w.store.pausedSince(P)).toBe(null);
  });

  it('resume, pause, then the same resume again gives used, and the project stays paused', async () => {
    const w = world();
    await w.store.pause(P);
    await w.store.issueResume(P, idN(20));
    expect(await w.store.resume(P, idN(20))).toBe('ok');
    tick(SEC);
    expect(await w.store.pause(P)).toBe('ok');
    expect(await w.store.resume(P, idN(20))).toBe('used');
    expect(await w.store.pausedSince(P)).toBe(at(SEC));
  });

  it('resume answers not-paused, then used, then expired, then ok', async () => {
    const w = world();
    expect(await w.store.resume(P, idN(20))).toBe('not-paused');
    w.raw.exec(`INSERT INTO paused (project, since) VALUES ('${P}', NULL)`);
    expect(await w.store.resume(P, idN(20))).toBe('not-paused');
    await w.store.pause(P);
    expect(await w.store.resume(P, idN(20))).toBe('used');
    await w.store.issueResume(P, idN(20));
    tick(10 * MIN);
    expect(await w.store.resume(P, idN(21))).toBe('used');
    expect(await w.store.resume(P, idN(20))).toBe('expired');
    expect(await w.store.pausedSince(P)).toBe(T0);
    expect(await w.store.issueResume(P, idN(22))).toEqual({ from: at(10 * MIN) });
    tick(10 * MIN - 1);
    expect(await w.store.resume(P, idN(22))).toBe('ok');
  });

  it("another project's pause is not resumed by this one", async () => {
    const w = world();
    await w.store.pause(P);
    await w.store.pause(Q);
    await w.store.issueResume(P, idN(20));
    expect(await w.store.resume(P, idN(20))).toBe('ok');
    expect(await w.store.pausedSince(Q)).toBe(T0);
    expect(await w.store.resume(Q, idN(20))).toBe('used');
  });

  it('throw on a base-only schema', async () => {
    const w = world({ heavy: false });
    await expect(w.store.issueResume(P, idN(20))).rejects.toThrow();
    await expect(w.store.resume(P, idN(20))).rejects.toThrow();
  });
});

describe('pausedSince', () => {
  it('is null with no row or a null since, and the time when paused', async () => {
    const w = world();
    expect(await w.store.pausedSince(P)).toBe(null);
    await w.store.pause(P);
    expect(await w.store.pausedSince(P)).toBe(T0);
    expect(await w.store.pausedSince(Q)).toBe(null);
  });

  it('throws on a failed read, and on a row that is not a time', async () => {
    const failing = (what: () => Promise<unknown>): D1Like => ({
      prepare: () => ({ bind: () => ({ run: what as () => Promise<unknown>, all: what as <T>() => Promise<{ results: T[] }>, first: what as <T>() => Promise<T | null> }) }),
      batch: () => Promise.reject(new Error('no')),
    });
    await expect(heavyStore(failing(() => Promise.reject(new Error('no')))).pausedSince(P)).rejects.toThrow();
    await expect(heavyStore(failing(() => Promise.resolve({ since: 5 }))).pausedSince(P)).rejects.toThrow();
    const throwing: D1Like = {
      prepare() {
        throw new Error('no');
      },
      batch: () => Promise.reject(new Error('no')),
    };
    await expect(heavyStore(throwing).pausedSince(P)).rejects.toThrow();
  });

  it('is null when the heavy tables are absent, as if HEAVY were off', async () => {
    expect(await world({ heavy: false }).store.pausedSince(P)).toBe(null);
  });

  it('throws when the heavy tables are absent and the schema also fails the guard', async () => {
    for (const sql of ['CREATE TABLE extra_table (x TEXT)', 'CREATE TRIGGER bt AFTER INSERT ON answers BEGIN SELECT 1; END', 'CREATE INDEX bi ON answers (item)']) {
      const w = world({ heavy: false });
      w.raw.exec(sql);
      await expect(w.store.pausedSince(P)).rejects.toThrow();
    }
    const half = world();
    half.raw.exec('DROP TABLE paused');
    await expect(half.store.pausedSince(P)).rejects.toThrow();
  });

  it('still throws when the master read itself fails, or the read on a heavy schema fails', async () => {
    const w = world();
    const failMaster: D1Like = {
      prepare: (sql) => (/sqlite_master/.test(sql) ? { bind: () => ({ run: () => Promise.reject(new Error('no')), all: () => Promise.reject(new Error('no')), first: () => Promise.reject(new Error('no')) }) } : w.db.prepare(sql)),
      batch: (s) => w.db.batch(s),
    };
    await expect(heavyStore(failMaster).pausedSince(P)).rejects.toThrow();
    const failSince: D1Like = {
      prepare: (sql) => (/FROM paused/.test(sql) ? { bind: () => ({ run: () => Promise.reject(new Error('no')), all: () => Promise.reject(new Error('no')), first: () => Promise.reject(new Error('no')) }) } : w.db.prepare(sql)),
      batch: (s) => w.db.batch(s),
    };
    await expect(heavyStore(failSince).pausedSince(P)).rejects.toThrow();
  });
});

describe('heavyHolds', () => {
  it('is true on the schema with the heavy file', async () => {
    expect(await heavyHolds(world().db)).toBe(true);
  });

  it('is false on base alone', async () => {
    expect(await heavyHolds(world({ heavy: false }).db)).toBe(false);
  });

  it('is false when the schema is changed, extended or short of a table', async () => {
    const attacks = [
      'DROP TABLE paused',
      'DROP TABLE heavy_receipts',
      'CREATE INDEX hi ON heavy_items (group_key)',
      'CREATE TEMP TABLE heavy_extra (x TEXT)',
      'DROP TABLE paused; CREATE TABLE paused (project TEXT PRIMARY KEY, since TEXT, resume_id TEXT)',
      'CREATE TRIGGER ht AFTER INSERT ON heavy_items BEGIN DELETE FROM heavy_items; END',
    ];
    for (const sql of attacks) {
      const w = world();
      w.raw.exec(sql);
      expect([sql, await heavyHolds(w.db)]).toEqual([sql, false]);
    }
  });

  it('is false when the answering file is missing', async () => {
    expect(await heavyHolds(world({ answers: false }).db)).toBe(false);
  });

  it('never throws', async () => {
    const throwing: D1Like = {
      prepare() {
        throw new Error('no');
      },
      batch: () => Promise.reject(new Error('no')),
    };
    const rejecting: D1Like = {
      prepare: () => ({ bind: () => ({ run: () => Promise.reject(new Error('no')), all: () => Promise.reject(new Error('no')), first: () => Promise.reject(new Error('no')) }) }),
      batch: () => Promise.reject(new Error('no')),
    };
    expect(await heavyHolds(throwing)).toBe(false);
    expect(await heavyHolds(rejecting)).toBe(false);
  });
});

/** A D1 that runs `run` just ahead of every batch, after the store's own reads have been made. */
const racing = (w: World, run: () => void): D1Like => ({
  prepare: (sql) => w.db.prepare(sql),
  batch: async (s) => {
    run();
    return w.db.batch(s);
  },
});
const setClock = (ms: number) => vi.setSystemTime(new Date(at(ms)));

describe('an approval that expired without a receipt no longer decides its group', () => {
  it('a later approval in the group is accepted once it has expired, and not a millisecond before', async () => {
    const w = world();
    await approvedAt(w, 'k2', idN(2));
    await w.store.putItems(P, [entry('k2'), entry('k3'), entry('k4')], T0);
    setClock(24 * HOUR - 1);
    await w.store.issue(P, 'k3', idN(3));
    expect(await w.store.approve(P, idN(3), HASH, ASSERT)).toBe('decided');
    tick(1);
    await w.store.issue(P, 'k4', idN(4));
    expect(await w.store.approve(P, idN(4), HASH, ASSERT)).toBe('ok');
    expect((await w.store.issuedRow(P, idN(4)))?.approvedAt).toBe(at(24 * HOUR));
    expect((await w.store.records(P)).find((r) => r.id === idN(2))?.state).toBe('expired');
  });

  it('an approval with a receipt row still decides for good, delivered_at set or not', async () => {
    const a = world();
    await approvedAt(a, 'k2', idN(2));
    await a.store.putItems(P, [entry('k2'), entry('k3')], T0);
    tick(61 * SEC);
    await a.store.ready(P, 10);
    await a.store.receipts(P, [idN(2)]);
    setClock(24 * HOUR);
    await a.store.issue(P, 'k3', idN(3));
    expect(await a.store.approve(P, idN(3), HASH, ASSERT)).toBe('decided');

    vi.setSystemTime(new Date(T0));
    const b = world();
    await approvedAt(b, 'k2', idN(2));
    await b.store.putItems(P, [entry('k2'), entry('k3')], T0);
    b.raw.exec(`INSERT INTO heavy_receipts (id, project, at) VALUES ('${idN(2)}', '${P}', '${T0}')`);
    setClock(24 * HOUR);
    await b.store.issue(P, 'k3', idN(3));
    expect(await b.store.approve(P, idN(3), HASH, ASSERT)).toBe('decided');
    expect((await b.store.issuedRow(P, idN(3)))?.approvedAt).toBe(null);
  });
});

describe('a state change between the store\'s read and its batch is caught by the batch\'s own conditions', () => {
  let hook: () => void = () => {};
  const raced = (w: World) => heavyStore(racing(w, () => hook()));
  afterEach(() => {
    hook = () => {};
  });

  /** k2 approved inside its hold, k3 issued, both of group g-1. */
  async function twoOptions(w: World): Promise<void> {
    await approvedAt(w, 'k2', idN(2));
    await w.store.putItems(P, [entry('k2'), entry('k3')], T0);
    await w.store.issue(P, 'k3', idN(3));
  }

  it('a pause that lands in the gap gives paused, approves nothing, and withdraws nothing', async () => {
    const w = world();
    await twoOptions(w);
    hook = () => w.raw.exec(`INSERT INTO paused (project, since) VALUES ('${P}', '${T0}')`);
    expect(await raced(w).approve(P, idN(3), HASH, ASSERT)).toBe('paused');
    expect((await w.store.issuedRow(P, idN(3)))?.approvedAt).toBe(null);
    expect((await w.store.issuedRow(P, idN(2)))?.withdrawnAt).toBe(null);
  });

  it('a pause in the gap stops the replace on its own: the live option 2 is not withdrawn', async () => {
    const w = world();
    await twoOptions(w);
    hook = () => w.raw.exec(`INSERT INTO paused (project, since) VALUES ('${P}', '${T0}')`);
    await raced(w).approve(P, idN(3), HASH, ASSERT);
    expect((await w.store.issuedRow(P, idN(2)))?.withdrawnBy).toBe(null);
    expect((await w.store.issuedRow(P, idN(2)))?.approvedAt).toBe(T0);
  });

  it('a delivery of the other option in the gap gives decided, approves nothing, and withdraws nothing', async () => {
    const w = world();
    await twoOptions(w);
    hook = () => w.raw.exec(`UPDATE heavy_approvals SET delivered_at = '${T0}' WHERE id = '${idN(2)}'`);
    expect(await raced(w).approve(P, idN(3), HASH, ASSERT)).toBe('decided');
    expect((await w.store.issuedRow(P, idN(3)))?.approvedAt).toBe(null);
    expect((await w.store.issuedRow(P, idN(2)))?.withdrawnAt).toBe(null);
  });

  it('the id going stale in the gap gives expired (the clock moves ten minutes)', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    await w.store.issue(P, 'k1', idN(1));
    hook = () => setClock(10 * MIN);
    expect(await raced(w).approve(P, idN(1), HASH, ASSERT)).toBe('expired');
    expect((await w.store.issuedRow(P, idN(1)))?.approvedAt).toBe(null);
  });

  it('an approval of the same id that lands in the gap with other values is not overwritten', async () => {
    const w = world();
    await w.store.putItems(P, [entry('k1')], T0);
    await w.store.issue(P, 'k1', idN(1));
    hook = () => w.raw.exec(`UPDATE heavy_approvals SET approved_at = '${T0}', text_hash = 'x', authenticator_data = 'x', client_data_json = 'x', signature = 'x' WHERE id = '${idN(1)}'`);
    expect(await raced(w).approve(P, idN(1), HASH, ASSERT)).toBe('used');
    const row = await w.store.issuedRow(P, idN(1));
    expect([row?.textHash, row?.signature]).toEqual(['x', 'x']);
  });

  it('an undo whose hold ends in the gap gives late and withdraws nothing (the clock moves to 61 s)', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    tick(59 * SEC);
    hook = () => setClock(61 * SEC);
    expect(await raced(w).withdraw(P, idN(1), 'undo')).toBe('late');
    expect((await w.store.issuedRow(P, idN(1)))?.withdrawnAt).toBe(null);
  });

  it('a delivery in the gap stops a withdrawal of any kind: late, and nothing withdrawn', async () => {
    for (const by of ['pause', 'replaced'] as const) {
      const w = world();
      await approvedAt(w, 'k1', idN(1));
      tick(2 * MIN);
      hook = () => w.raw.exec(`UPDATE heavy_approvals SET delivered_at = '${at(2 * MIN)}' WHERE id = '${idN(1)}'`);
      expect([by, await raced(w).withdraw(P, idN(1), by)]).toEqual([by, 'late']);
      expect([by, (await w.store.issuedRow(P, idN(1)))?.withdrawnAt]).toEqual([by, null]);
      hook = () => {};
    }
  });

  it('a resume id that goes stale in the gap gives expired, and the project stays paused', async () => {
    const w = world();
    await w.store.pause(P);
    await w.store.issueResume(P, idN(20));
    tick(9 * MIN);
    hook = () => setClock(10 * MIN);
    expect(await raced(w).resume(P, idN(20))).toBe('expired');
    expect(await w.store.pausedSince(P)).toBe(T0);
  });
});

describe('the store clock', () => {
  it('every comparison with now is in SQL through strftime, never julianday, datetime or CURRENT_TIMESTAMP', async () => {
    const w = world();
    await approvedAt(w, 'k1', idN(1));
    await approvedAt(w, 'k2', idN(2), 'g-2');
    await w.store.withdraw(P, idN(2), 'undo');
    tick(2 * MIN);
    await w.store.ready(P, 5);
    await w.store.heavyCount(P);
    await w.store.nextHeavyEdge(P);
    await w.store.receipts(P, [idN(1)]);
    await w.store.records(P);
    await w.store.pause(P);
    await w.store.issueResume(P, idN(20));
    await w.store.resume(P, idN(20));
    await w.store.pausedSince(P);
    const heavy = w.log.filter((q) => /heavy_|paused/.test(q));
    expect(heavy.length).toBeGreaterThan(10);
    for (const q of heavy) expect([q, /julianday|datetime\(|\bdate\(|\btime\(|CURRENT_TIMESTAMP|unixepoch/i.test(q)]).toEqual([q, false]);
    expect(heavy.some((q) => /strftime\('%Y-%m-%dT%H:%M:%fZ','now'/.test(q))).toBe(true);
  });
});
