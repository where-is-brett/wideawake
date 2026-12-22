import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exampleDisplay } from '../../format/example-display.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import type { ChainCrypto } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { d1Store } from '../src/store.ts';
import { AT, BUILT, DAY, FROM, P, REV, idOf, makeChains, put } from './answer-chains.ts';
import { answersD1 } from './answers-d1.ts';

const crypto: ChainCrypto = { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw };
/** The test clock's start: D1's `strftime('now')` follows it. */
const T = Date.parse('2026-12-03T10:05:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const at = (ms: number): void => {
  vi.setSystemTime(T + ms);
};
const OTHER = 'other-project';
const SESSION_ID = idOf(1);
const ASSERTION = { authenticatorData: 'A'.repeat(60), clientDataJSON: 'B'.repeat(40), signature: 'C'.repeat(40) };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'] });
  at(0);
});
afterEach(() => {
  vi.useRealTimers();
});

/** A database with the real schema, a trusted passkey, one on-session, and a fresh store (and reverifier) per call. */
async function world() {
  const ch = await makeChains();
  const t = answersD1();
  const session = await ch.onSession(SESSION_ID);
  put(t.raw, 'sessions', session.row);
  const store = () => d1AnswerStore(t.db, reverifier(t.db, ch.trust, newReverifyCache(), crypto));
  let n = 0;
  /** An answer of the session, stored at T + ms, with its issued row stamped used. */
  const keep = async (ms = 0, project = P): Promise<string> => {
    n++;
    const id = idOf(300 + n);
    if (project === P) {
      const a = await ch.answer(id, session.row, session.sessionKey, { item: `q-${n}` }, { at: iso(T + ms) });
      put(t.raw, 'answers', a);
    } else {
      put(t.raw, 'answers', { id, project, item: `q-${n}`, kind: 'tap', choice: 'proposed', text: 'yes', rev: REV, builtFrom: BUILT, day: DAY, session: idOf(9), signature: 'x', at: iso(T + ms) });
    }
    put(t.raw, 'issued', { answer: id, project, item: `q-${n}`, day: DAY, builtFrom: BUILT, issuedAt: iso(T + ms - 1000), usedAt: iso(T + ms) });
    return id;
  };
  /** A wait row by hand. `used` null leaves it pending. */
  const wait = (id: string, toMode: string, used: string | null, project = P): void => {
    t.raw
      .prepare('INSERT INTO switches (id, project, to_mode, device_key, from_at, used_at) VALUES (?, ?, ?, NULL, ?, ?)')
      .run(id, project, toMode, used ?? iso(T), used);
  };
  const receipt = (answer: string, ms: number): void => {
    put(t.raw, 'answer_receipts', { answer, project: P, state: 'picked-up', commit: null, reason: null, at: iso(T + ms) });
  };
  const readyIds = async (): Promise<string[]> => (await store().ready(P, 20)).answers.map((a) => a.id);
  const waitRows = (): { id: string; to_mode: string; used_at: string | null; from_at: string; authenticator_data: string | null }[] =>
    t.raw.prepare("SELECT id, to_mode, used_at, from_at, authenticator_data FROM switches WHERE to_mode LIKE 'wait-%' ORDER BY rowid").all() as never;
  const answerRows = (id: string): unknown[] => t.raw.prepare('SELECT * FROM answers WHERE id = ?').all(id);
  return { ch, t, session, store, keep, wait, receipt, readyIds, waitRows, answerRows };
}

describe('the hold edge follows the wait', () => {
  it('no wait row: currentWait is 60, and an answer is ready only after 60 s', async () => {
    const w = await world();
    const id = await w.keep(0);
    expect(await w.store().currentWait(P)).toBe(60);
    at(59_999);
    expect(await w.readyIds()).toEqual([]);
    expect(await w.store().countReady(P)).toBe(0);
    at(60_000);
    expect(await w.readyIds()).toEqual([id]);
    expect(await w.store().countReady(P)).toBe(1);
  });

  it('a used wait-10 row: ready after 10 s, not at 9 s; countReady agrees; withdraw at 9 s answers withdrawn, at 11 s held', async () => {
    const w = await world();
    w.wait(idOf(2), 'wait-10', iso(T - 5_000));
    const id = await w.keep(0);
    expect(await w.store().currentWait(P)).toBe(10);
    at(9_000);
    expect(await w.readyIds()).toEqual([]);
    expect(await w.store().countReady(P)).toBe(0);
    at(10_000);
    expect(await w.readyIds()).toEqual([id]);
    expect(await w.store().countReady(P)).toBe(1);

    at(9_000);
    expect(await w.store().withdraw(P, id, iso(T + 9_000))).toBe('withdrawn');
    expect(w.answerRows(id)).toEqual([]);

    const v = await world();
    v.wait(idOf(2), 'wait-10', iso(T - 5_000));
    at(0);
    const kept = await v.keep(0);
    at(11_000);
    expect(await v.store().withdraw(P, kept, iso(T + 11_000))).toBe('held');
    expect(v.answerRows(kept)).toHaveLength(1);
  });

  it('wait-0: ready at once; withdraw answers held', async () => {
    const w = await world();
    w.wait(idOf(2), 'wait-0', iso(T - 5_000));
    const id = await w.keep(0);
    expect(await w.store().currentWait(P)).toBe(0);
    expect(await w.readyIds()).toEqual([id]);
    expect(await w.store().countReady(P)).toBe(1);
    expect(await w.store().withdraw(P, id, iso(T))).toBe('held');
    expect(w.answerRows(id)).toHaveLength(1);
  });

  it('two projects keep their own waits', async () => {
    const w = await world();
    w.wait(idOf(2), 'wait-10', iso(T - 5_000), P);
    w.wait(idOf(3), 'wait-0', iso(T - 5_000), OTHER);
    const a = await w.keep(0, P);
    expect(await w.store().currentWait(P)).toBe(10);
    expect(await w.store().currentWait(OTHER)).toBe(0);
    expect(await w.store().currentWait('third-project')).toBe(60);
    // A's own 10 s decides it, whatever another project's row says.
    at(5_000);
    expect(await w.readyIds()).toEqual([]);
    at(10_000);
    expect(await w.readyIds()).toEqual([a]);

    // Project B has no row of its own here, so its answer keeps 60 s while A's 10 s has passed.
    const v = await world();
    v.wait(idOf(2), 'wait-10', iso(T - 5_000), P);
    at(0);
    const mine = await v.keep(0, P);
    const theirs = await v.keep(0, 'third-project');
    at(20_000);
    expect(await v.store().withdraw(P, mine, iso(T + 20_000))).toBe('held');
    expect(await v.store().withdraw('third-project', theirs, iso(T + 20_000))).toBe('withdrawn');
  });

  it("the latest used row wins by D1's used_at, then rowid", async () => {
    const w = await world();
    const same = iso(T - 5_000);
    w.wait(idOf(2), 'wait-10', same);
    w.wait(idOf(3), 'wait-30', same);
    expect(await w.store().currentWait(P)).toBe(30);
    // An older used_at written later never wins, whatever its rowid.
    w.wait(idOf(4), 'wait-0', iso(T - 6_000));
    expect(await w.store().currentWait(P)).toBe(30);
    const id = await w.keep(0);
    at(29_999);
    expect(await w.readyIds()).toEqual([]);
    at(30_000);
    expect(await w.readyIds()).toEqual([id]);
    // A newer used_at wins.
    w.wait(idOf(5), 'wait-10', iso(T - 4_000));
    expect(await w.store().currentWait(P)).toBe(10);
  });

  it('a used wait row with a device key is never a wait', async () => {
    const w = await world();
    w.t.raw
      .prepare("INSERT INTO switches (id, project, to_mode, device_key, from_at, used_at) VALUES (?, ?, 'wait-10', ?, ?, ?)")
      .run(idOf(2), P, 'D'.repeat(87), iso(T - 5_000), iso(T - 5_000));
    const id = await w.keep(0);
    expect(await w.store().currentWait(P)).toBe(60);
    at(59_999);
    expect(await w.readyIds()).toEqual([]);
    expect(await w.store().countReady(P)).toBe(0);
    at(60_000);
    expect(await w.readyIds()).toEqual([id]);
  });

  it('a pending (unused) wait row changes nothing', async () => {
    const w = await world();
    w.wait(idOf(2), 'wait-0', null);
    const id = await w.keep(0);
    expect(await w.store().currentWait(P)).toBe(60);
    at(59_999);
    expect(await w.readyIds()).toEqual([]);
    expect(await w.store().withdraw(P, id, iso(T + 59_999))).toBe('withdrawn');
  });

  it('an odd to_mode is never a wait', async () => {
    const w = await world();
    w.wait(idOf(2), 'wait-5', iso(T - 5_000));
    w.wait(idOf(3), 'wait--5', iso(T - 4_000));
    w.wait(idOf(4), 'wait-x', iso(T - 3_000));
    w.wait(idOf(5), 'WAIT-10', iso(T - 2_000));
    const id = await w.keep(0);
    expect(await w.store().currentWait(P)).toBe(60);
    at(59_999);
    expect(await w.readyIds()).toEqual([]);
    at(60_000);
    expect(await w.readyIds()).toEqual([id]);
  });
});

describe('setLonger and useWait', () => {
  it('setLonger from 10 to 30 writes; a shorter or equal call is refused and writes nothing', async () => {
    const w = await world();
    w.wait(idOf(2), 'wait-10', iso(T - 5_000));
    at(5_000);
    expect(await w.store().setLonger(P, idOf(3), 30, 10)).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(30);
    const rows = w.waitRows();
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ id: idOf(3), to_mode: 'wait-30', used_at: iso(T + 5_000), from_at: iso(T + 5_000), authenticator_data: null });
    at(6_000);
    expect(await w.store().setLonger(P, idOf(4), 10, 30)).toBe('guard');
    expect(w.waitRows()).toHaveLength(2);
    expect(await w.store().currentWait(P)).toBe(30);
    // The same value is not longer.
    expect(await w.store().setLonger(P, idOf(5), 30, 30)).toBe('guard');
    expect(w.waitRows()).toHaveLength(2);
    expect(await w.store().currentWait(P)).toBe(30);
  });

  it('setLonger and useWait answer busy while an answer is in its last 60 s with no receipt, and write once it has a receipt', async () => {
    const w = await world();
    w.wait(idOf(9), 'wait-30', iso(T - 5_000));
    const id = await w.keep(0);
    expect(await w.store().beginWait({ id: idOf(2), project: P, seconds: 10, from: '2026-12-03T10:05:00Z', shown: 30 })).toBe('ok');
    at(30_000);
    expect(await w.store().setLonger(P, idOf(3), 60, 30)).toBe('busy');
    expect(await w.store().useWait(idOf(2), ASSERTION, iso(T + 30_000))).toBe('busy');
    expect(w.waitRows().map((r) => r.id)).toEqual([idOf(9), idOf(2)]);
    expect(w.waitRows()[1]!.used_at).toBeNull();
    expect(await w.store().currentWait(P)).toBe(30);

    at(59_999);
    expect(await w.store().setLonger(P, idOf(3), 60, 30)).toBe('busy');
    w.receipt(id, 59_999);
    expect(await w.store().useWait(idOf(2), ASSERTION, iso(T + 59_999))).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(10);
    expect(await w.store().setLonger(P, idOf(3), 30, 10)).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(30);
  });

  it('an answer past its last 60 s no longer blocks, with no receipt', async () => {
    const w = await world();
    w.wait(idOf(9), 'wait-10', iso(T - 5_000));
    await w.keep(0);
    at(60_000);
    // 60 is longer than the wait shown, so only the busy guard could refuse it.
    expect(await w.store().setLonger(P, idOf(3), 60, 10)).toBe('ok');
  });

  it('useWait sets exactly the signed seconds, even after a lengthening', async () => {
    const w = await world();
    w.wait(idOf(9), 'wait-30', iso(T - 5_000));
    expect(await w.store().beginWait({ id: idOf(2), project: P, seconds: 10, from: '2026-12-03T10:05:00Z', shown: 30 })).toBe('ok');
    const pending = await w.store().pendingWait(P, idOf(2));
    expect(pending).toMatchObject({ id: idOf(2), project: P, seconds: 10, usedAt: null, authenticatorData: null, clientDataJSON: null, signature: null });
    at(1_000);
    expect(await w.store().setLonger(P, idOf(3), 60, 30)).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(60);
    at(2_000);
    expect(await w.store().useWait(idOf(2), ASSERTION, iso(T + 2_000))).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(10);
    const used = await w.store().pendingWait(P, idOf(2));
    expect(used).toMatchObject({ seconds: 10, usedAt: iso(T + 2_000), ...ASSERTION });
  });

  it('a use in the same millisecond as a lengthening, written after it, still wins', async () => {
    const w = await world();
    w.wait(idOf(9), 'wait-10', iso(T - 5_000));
    expect(await w.store().beginWait({ id: idOf(2), project: P, seconds: 10, from: '2026-12-03T10:05:00Z', shown: 10 })).toBe('ok');
    at(1_000);
    expect(await w.store().setLonger(P, idOf(3), 60, 10)).toBe('ok');
    // The clock is not advanced: the use lands in the lengthening's millisecond, with an earlier rowid.
    expect(await w.store().useWait(idOf(2), ASSERTION, iso(T + 1_000))).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(10);
    const used = w.waitRows().filter((r) => r.id !== idOf(9)).map((r) => r.used_at as string);
    expect(used[0]! > used[1]!).toBe(true);
  });

  it('a lengthening in the same millisecond as a use, written after it, wins', async () => {
    const w = await world();
    expect(await w.store().beginWait({ id: idOf(2), project: P, seconds: 10, from: '2026-12-03T10:05:00Z', shown: 60 })).toBe('ok');
    at(1_000);
    expect(await w.store().useWait(idOf(2), ASSERTION, iso(T + 1_000))).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(10);
    expect(await w.store().setLonger(P, idOf(3), 60, 10)).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(60);
  });

  it("a lengthening written after a use that was stamped past the clock still wins (setLonger's stamp)", async () => {
    const w = await world();
    w.wait(idOf(9), 'wait-10', iso(T - 5_000));
    expect(await w.store().beginWait({ id: idOf(2), project: P, seconds: 10, from: '2026-12-03T10:05:00Z', shown: 10 })).toBe('ok');
    at(1_000);
    // One millisecond throughout: the lengthening, the use (stamped one ms past it), then a second lengthening.
    expect(await w.store().setLonger(P, idOf(3), 30, 10)).toBe('ok');
    expect(await w.store().useWait(idOf(2), ASSERTION, iso(T + 1_000))).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(10);
    expect(await w.store().setLonger(P, idOf(4), 60, 10)).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(60);
    const used = w.waitRows().filter((r) => r.id === idOf(3) || r.id === idOf(2) || r.id === idOf(4));
    const at3 = used.find((r) => r.id === idOf(3))!.used_at as string;
    const at2 = used.find((r) => r.id === idOf(2))!.used_at as string;
    const at4 = used.find((r) => r.id === idOf(4))!.used_at as string;
    expect(at2 > at3).toBe(true);
    expect(at4 > at2).toBe(true);
  });

  it("useWait: used twice answers used; after SWITCH_PENDING_MS answers stale; on a switch row's id answers stale and ends no session", async () => {
    const w = await world();
    await w.store().beginWait({ id: idOf(2), project: P, seconds: 0, from: '2026-12-03T10:05:00Z', shown: 60 });
    expect(await w.store().useWait(idOf(2), ASSERTION, iso(T))).toBe('ok');
    expect(await w.store().useWait(idOf(2), ASSERTION, iso(T))).toBe('used');
    expect(await w.store().currentWait(P)).toBe(0);

    await w.store().beginWait({ id: idOf(3), project: P, seconds: 30, from: '2026-12-03T10:05:00Z', shown: 0 });
    at(600_000);
    expect(await w.store().useWait(idOf(3), ASSERTION, iso(T + 600_000))).toBe('ok');
    await w.store().beginWait({ id: idOf(4), project: P, seconds: 10, from: '2026-12-03T10:05:00Z', shown: 30 });
    at(600_001);
    expect(await w.store().useWait(idOf(4), ASSERTION, iso(T + 600_001))).toBe('stale');
    expect(w.waitRows().find((r) => r.id === idOf(4))!.used_at).toBeNull();

    // An unused switch row's id is no wait.
    w.t.raw.prepare("INSERT INTO switches (id, project, to_mode, device_key, from_at) VALUES (?, ?, 'on', NULL, ?)").run(idOf(7), P, FROM);
    at(0);
    expect(await w.store().useWait(idOf(7), ASSERTION, iso(T))).toBe('stale');
    const sw = w.t.raw.prepare('SELECT used_at, authenticator_data FROM switches WHERE id = ?').get(idOf(7)) as { used_at: string | null; authenticator_data: string | null };
    expect(sw).toEqual({ used_at: null, authenticator_data: null });
    const sess = w.t.raw.prepare('SELECT ended_at FROM sessions WHERE id = ?').get(SESSION_ID) as { ended_at: string | null };
    expect(sess.ended_at).toBeNull();
    // And never the other way: an unknown id.
    expect(await w.store().useWait(idOf(8), ASSERTION, iso(T))).toBe('guard');
  });
});

describe('the switch paths never see a wait row', () => {
  it('with a used wait-0 row newer than the last switch, nothing about the switch changes', async () => {
    const w = await world();
    const device = (await import('../../format/test-p256.ts')).madeUpKey;
    const sw = await w.ch.offSwitch(idOf(20), await device());
    w.t.raw.prepare('INSERT INTO switches (id, project, to_mode, device_key, from_at, used_at, authenticator_data, client_data_json, signature) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      sw.id, sw.project, 'off', sw.deviceKey, sw.from, sw.usedAt, sw.authenticatorData, sw.clientDataJSON, sw.signature,
    );
    const before = await w.store().currentMode(P);
    expect(before.mode).toBe('off');
    expect(before.switch).toEqual(sw);
    expect(await w.store().currentWait(P)).toBe(60);

    // Newer than the switch by both from_at and used_at.
    w.t.raw.prepare("INSERT INTO switches (id, project, to_mode, device_key, from_at, used_at) VALUES (?, ?, 'wait-0', NULL, ?, ?)").run(idOf(21), P, '2026-12-03T23:00:00Z', '2026-12-03T23:00:00.000Z');
    expect(await w.store().currentWait(P)).toBe(0);
    expect(await w.store().currentMode(P)).toEqual(before);
    expect(await w.store().pendingSwitch(P, idOf(21))).toBeNull();
    expect(await w.store().switchOf(P, idOf(21))).toBeNull();
    expect(await w.store().useSwitch(idOf(21), ASSERTION, iso(T))).toBe('guard');
    const sess = w.t.raw.prepare('SELECT ended_at FROM sessions WHERE id = ?').get(SESSION_ID) as { ended_at: string | null };
    expect(sess.ended_at).toBeNull();
    // The reverifier's chain on the store's own rows is as it was.
    const verify = reverifier(w.t.db, w.ch.trust, newReverifyCache(), crypto);
    expect(await verify.chain(sw)).toBe(true);
    expect(await w.store().switchOf(P, sw.id)).toEqual(sw);
  });
});

describe('nothing removes a wait row', () => {
  it('forgetIssued, forgetSettled and a display replace leave the wait', async () => {
    const w = await world();
    await w.keep(0);
    w.wait(idOf(2), 'wait-10', iso(T - 5_000));
    const rows = w.waitRows();
    const after = '2099-01-01T00:00:00.000Z';
    expect(await w.store().forgetIssued(after)).toBeGreaterThan(0);
    expect(await d1Store(w.t.db).forgetSettled(after)).toBe(0);
    const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplay), '2026-12-03T10:00:00Z');
    if (!prepared.ok) throw new Error(prepared.error);
    await d1Store(w.t.db).replaceDisplay(prepared, '2026-12-03T10:00:00Z');
    expect(w.waitRows()).toEqual(rows);
    expect(await w.store().currentWait(P)).toBe(10);
  });

  it('no statement in the code deletes or replaces switches rows', () => {
    const root = join(import.meta.dirname, '..', '..');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.name === 'node_modules' || e.name === 'test' || e.name === '.git') continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|js|mjs|sql)$/.test(e.name) && !/\.test\.(ts|js|mjs)$/.test(e.name)) files.push(p);
      }
    };
    for (const d of ['site/src', 'format', 'mac', 'adapters']) {
      if (d === 'adapters' && !existsSync(join(root, 'adapters'))) continue;
      walk(join(root, d));
    }
    for (const d of ['site/src', 'format', 'mac']) expect(files.some((f) => f.startsWith(join(root, d) + sep)), d).toBe(true);
    // The schema files sit beside site/src, not under it.
    for (const e of readdirSync(join(root, 'site'), { withFileTypes: true })) if (e.isFile() && e.name.endsWith('.sql')) files.push(join(root, 'site', e.name));
    expect(files.length).toBeGreaterThan(20);
    expect(files.some((f) => f.endsWith(join('site', 'src', 'answers-store.ts')))).toBe(true);
    expect(files.some((f) => f.endsWith(join('site', 'schema-answers.sql')))).toBe(true);
    // The table named bare, quoted three ways, or schema-qualified.
    const name = '(?:main\\.)?(?:"switches"|`switches`|\\[switches\\]|switches)(?![\\w])';
    const bad = new RegExp(`\\b(?:delete\\s+from|replace\\s+into|drop\\s+table(?:\\s+if\\s+exists)?)\\s+${name}|\\bcreate\\s+(?:temp(?:orary)?\\s+)?trigger\\b[^;]*?\\b${name}`, 'i');
    // The pattern does see each form it is meant to refuse.
    for (const s of ['DELETE FROM switches', 'delete  from "switches"', 'DELETE FROM `switches`', 'DELETE FROM [switches]', 'delete from main.switches', 'INSERT OR REPLACE INTO switches', 'REPLACE INTO main."switches"', 'DROP TABLE IF EXISTS switches', 'CREATE TRIGGER t AFTER INSERT ON switches BEGIN SELECT 1; END', 'create temp trigger t before delete on "switches" begin select 1; end']) {
      expect(bad.test(s), s).toBe(true);
    }
    expect(bad.test('SELECT * FROM switches WHERE id = ?')).toBe(false);
    // The one delete allowed: the cron's forgetting of begun switches, which leaves every wait row alone.
    const allowed = 'DELETE FROM switches WHERE used_at IS NULL AND from_at < ? AND to_mode NOT IN ${WAIT_MODES_SQL}';
    // Pinned between its template delimiters, so nothing can follow it inside the same string.
    const pinned = '`' + allowed + '`';
    const refused = (text: string): boolean => bad.test(text.split(pinned).join('``'));
    expect(refused(pinned)).toBe(false);
    expect(refused(allowed)).toBe(true);
    // Without the wait-mode exclusion, or with any other condition, the same delete is still refused.
    expect(refused('DELETE FROM switches WHERE used_at IS NULL AND from_at < ?')).toBe(true);
    expect(refused('DELETE FROM switches WHERE used_at IS NULL AND from_at < ? AND to_mode NOT IN (\'on\')')).toBe(true);
    expect(refused('DELETE FROM switches WHERE to_mode NOT IN ${WAIT_MODES_SQL}')).toBe(true);
    expect(refused(allowed + '; DELETE FROM switches')).toBe(true);
    // Nothing may follow the statement inside its own template string.
    const quoted = (s: string): string => '`' + s + '`';
    expect(refused(quoted(allowed + ' OR 1=1'))).toBe(true);
    expect(refused(quoted(allowed + ' OR (to_mode IN (\'on\'))'))).toBe(true);
    expect(refused(quoted(allowed + ' OR to_mode IN ${WAIT_MODES_SQL}'))).toBe(true);
    const hits = files.filter((f) => refused(readFileSync(f, 'utf8'))).map((f) => f.slice(root.length));
    expect(hits).toEqual([]);
    // The allowed statement is written once, in the store, and nowhere else.
    const holders = files.filter((f) => readFileSync(f, 'utf8').includes(pinned)).map((f) => f.slice(root.length));
    expect(holders).toEqual([join('/site', 'src', 'answers-store.ts')]);
    expect(readFileSync(join(root, 'site', 'src', 'answers-store.ts'), 'utf8').split(pinned)).toHaveLength(2);
  });
});

describe('an unreadable wait is null, not 60', () => {
  it('a failing read, or a bad project, gives null; no used wait row is still 60', async () => {
    const w = await world();
    expect(await w.store().currentWait(P)).toBe(60);
    w.wait(idOf(2), 'wait-10', iso(T - 5_000));
    const real = w.t.db;
    const down: typeof real = {
      ...real,
      prepare: (sql: string) => {
        if (sql.startsWith('SELECT CAST(substr(to_mode, 6)')) throw new Error('down');
        return real.prepare(sql);
      },
    } as never;
    const store = d1AnswerStore(down, reverifier(down, w.ch.trust, newReverifyCache(), crypto));
    expect(await store.currentWait(P)).toBeNull();
    expect(await w.store().currentWait('Not a project!')).toBeNull();
    expect(await w.store().currentWait(P)).toBe(10);
  });
});

describe('queries stay within the budget', () => {
  it('currentWait is one data query', async () => {
    const w = await world();
    w.wait(idOf(2), 'wait-10', iso(T - 5_000));
    const store = w.store();
    const mark = w.t.log.length;
    expect(await store.currentWait(P)).toBe(10);
    // The schema check each guarded call makes (the sqlite_master read) is left out of the count, as for the other
    // store reads: the budget is the data queries, and currentWait makes exactly one.
    const data = w.t.log.slice(mark).filter((sql) => !sql.includes('sqlite_master'));
    expect(data).toHaveLength(1);
    expect(data[0]).toMatch(/switches/);
  });
});

/*
 * The rule: a choice shorter than or equal to the wait the page shows (`from`) never writes the wait, and a write
 * needs the site's wait to equal `from`, in the same statement as the busy guard.
 */
describe('setLonger and beginWait carry the wait the page shows', () => {
  const PENDING = '2026-12-03T10:05:00Z';

  it('setLonger refuses a seconds at or below from, and writes nothing', async () => {
    const w = await world();
    w.wait(idOf(2), 'wait-30', iso(T - 5_000));
    const rows = w.waitRows();
    expect(await w.store().setLonger(P, idOf(3), 10, 30)).toBe('guard');
    expect(await w.store().setLonger(P, idOf(4), 30, 30)).toBe('guard');
    expect(await w.store().setLonger(P, idOf(5), 0, 10)).toBe('guard');
    expect(w.waitRows()).toEqual(rows);
    expect(await w.store().currentWait(P)).toBe(30);
  });

  it('setLonger with from not the site wait answers stale and writes nothing; with from equal it writes', async () => {
    const w = await world();
    w.wait(idOf(2), 'wait-10', iso(T - 5_000));
    at(5_000);
    expect(await w.store().setLonger(P, idOf(3), 60, 30)).toBe('stale');
    expect(await w.store().setLonger(P, idOf(4), 30, 0)).toBe('stale');
    expect(w.waitRows()).toHaveLength(1);
    expect(await w.store().currentWait(P)).toBe(10);
    expect(await w.store().setLonger(P, idOf(5), 30, 10)).toBe('ok');
    expect(await w.store().currentWait(P)).toBe(30);
    expect(w.waitRows()).toHaveLength(2);
  });

  it('the race: two lengthenings with the same from, together and in each order: exactly one writes, the other is stale', async () => {
    for (const sends of [[30, 60], [60, 30]] as const) {
      const w = await world();
      w.wait(idOf(2), 'wait-10', iso(T - 5_000));
      at(5_000);
      const [a, b] = await Promise.all([w.store().setLonger(P, idOf(3), sends[0], 10), w.store().setLonger(P, idOf(4), sends[1], 10)]);
      expect([a, b].sort(), sends.join()).toEqual(['ok', 'stale']);
      expect(w.waitRows(), sends.join()).toHaveLength(2);
      expect(await w.store().currentWait(P)).toBe(a === 'ok' ? sends[0] : sends[1]);
    }
    for (const sends of [[30, 60], [60, 30]] as const) {
      const w = await world();
      w.wait(idOf(2), 'wait-10', iso(T - 5_000));
      at(5_000);
      expect(await w.store().setLonger(P, idOf(3), sends[0], 10)).toBe('ok');
      expect(await w.store().setLonger(P, idOf(4), sends[1], 10)).toBe('stale');
      expect(w.waitRows()).toHaveLength(2);
      expect(await w.store().currentWait(P)).toBe(sends[0]);
    }
  });

  it('setLonger still answers busy (not stale) when from is right and an answer is in its last 60 s', async () => {
    const w = await world();
    w.wait(idOf(2), 'wait-10', iso(T - 5_000));
    await w.keep(0);
    at(5_000);
    expect(await w.store().setLonger(P, idOf(3), 30, 10)).toBe('busy');
    expect(w.waitRows()).toHaveLength(1);
  });

  it('beginWait with shown not the site wait answers stale and writes no row; with shown equal it writes the pending row', async () => {
    const w = await world();
    w.wait(idOf(2), 'wait-30', iso(T - 5_000));
    expect(await w.store().beginWait({ id: idOf(3), project: P, seconds: 10, from: PENDING, shown: 60 })).toBe('stale');
    expect(await w.store().beginWait({ id: idOf(4), project: P, seconds: 0, from: PENDING, shown: 10 })).toBe('stale');
    expect(w.waitRows()).toHaveLength(1);
    expect(await w.store().beginWait({ id: idOf(5), project: P, seconds: 10, from: PENDING, shown: 30 })).toBe('ok');
    expect(w.waitRows().map((r) => r.id)).toEqual([idOf(2), idOf(5)]);
    expect(w.waitRows()[1]!.used_at).toBeNull();
    expect(await w.store().currentWait(P)).toBe(30);
  });

  it('beginWait never writes the wait itself, whatever the site wait is', async () => {
    for (const site of [0, 10, 30, 60] as const) {
      const w = await world();
      w.wait(idOf(2), `wait-${site}`, iso(T - 5_000));
      for (const shown of [0, 10, 30, 60] as const) {
        await w.store().beginWait({ id: idOf(10 + shown), project: P, seconds: 0, from: PENDING, shown });
      }
      expect(w.waitRows().filter((r) => r.used_at !== null), String(site)).toHaveLength(1);
      expect(await w.store().currentWait(P)).toBe(site);
    }
  });

  it('source: the compare to the shown wait sits in the same INSERT … WHERE text as the busy guard in setLonger, and in the pending INSERT of beginWait', () => {
    const src = readFileSync(join(import.meta.dirname, '..', 'src', 'answers-store.ts'), 'utf8');
    const part = (from: string, to: string): string => {
      const a = src.indexOf(from);
      const b = src.indexOf(to, a + from.length);
      expect(a, from).toBeGreaterThan(-1);
      expect(b, to).toBeGreaterThan(a);
      return src.slice(a, b);
    };
    const insertOf = (text: string): string => {
      const i = text.indexOf('INSERT INTO switches');
      expect(i).toBeGreaterThan(-1);
      return text.slice(i).split('\n')[0]!;
    };
    const longer = insertOf(part('    setLonger: (', '    pendingWait: ('));
    const where = longer.slice(longer.indexOf('WHERE'));
    expect(longer).toContain('WHERE');
    expect(where).toMatch(/currentWaitSql\([^)]*\)\} = \?/);
    expect(where).toContain('${BUSY_GUARD}');
    const pending = insertOf(part('    beginWait: (', '    setLonger: ('));
    expect(pending).toContain('WHERE');
    expect(pending.slice(pending.indexOf('WHERE'))).toMatch(/currentWaitSql\([^)]*\)\} = \?/);
  });
});
