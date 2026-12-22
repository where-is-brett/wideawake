import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { CHUNK_CHARS, decodeChunks, displayStatements, prepareDisplayWrite } from './store-sql.ts';
import { sha256Hex } from './hash.ts';
import { exampleDisplay } from './example-display.ts';
import { MAX_DISPLAY_BYTES } from './display.ts';

const schema = readFileSync(new URL('../site/schema.sql', import.meta.url), 'utf8');
const base = {
  project: 'demo-project',
  version: 'v-0001-abcdef',
  builtCommit: 'abc1234',
  builtAt: '2026-12-02T09:00:00.000Z',
  receivedAt: '2026-12-02T09:00:01.000Z',
};
const json = '{\n"t": ' + JSON.stringify(`'"</script>é漢` + 'x'.repeat(150_000)) + '\n}';

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  return db;
}
function readBack(db: DatabaseSync, project: string, version: string): string {
  const rows = db
    .prepare('SELECT data FROM display_chunk WHERE project = ? AND version = ? ORDER BY seq')
    .all(project, version) as { data: string }[];
  return decodeChunks(rows.map((r) => r.data));
}

describe('displayStatements', () => {
  it('splits a large display into chunks that each fit a D1 statement', () => {
    const stmts = displayStatements({ ...base, json });
    const chunks = stmts.filter((s) => s.startsWith('INSERT OR REPLACE INTO display_chunk'));
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const s of stmts) expect(new TextEncoder().encode(s).length).toBeLessThan(100_000);
    expect(CHUNK_CHARS).toBe(60_000);
  });

  it('round-trips the JSON byte for byte through an sqlite database', () => {
    const db = freshDb();
    for (const s of displayStatements({ ...base, json })) db.exec(s);
    expect(readBack(db, base.project, base.version)).toBe(json);
    const cur = db.prepare('SELECT * FROM display_current').get() as Record<string, string>;
    expect(cur.version).toBe(base.version);
    expect(cur.built_commit).toBe(base.builtCommit);
  });

  it('a second version leaves only the new version chunks', () => {
    const db = freshDb();
    for (const s of displayStatements({ ...base, json })) db.exec(s);
    const next = { ...base, version: 'v-0002-abcdef' };
    for (const s of displayStatements({ ...next, json: '{"a":1}' })) db.exec(s);
    const versions = db.prepare('SELECT DISTINCT version FROM display_chunk').all() as { version: string }[];
    expect(versions).toEqual([{ version: 'v-0002-abcdef' }]);
    expect(readBack(db, base.project, 'v-0002-abcdef')).toBe('{"a":1}');
  });

  it('accepts the built time of a valid display', () => {
    const stmts = displayStatements({ ...base, json: '{}', builtAt: exampleDisplay.built.at, receivedAt: exampleDisplay.built.at });
    expect(stmts.length).toBe(4);
  });

  it('is idempotent when the same version is pushed again', () => {
    const db = freshDb();
    const stmts = displayStatements({ ...base, json });
    for (const s of stmts) db.exec(s);
    for (const s of stmts) db.exec(s);
    expect(readBack(db, base.project, base.version)).toBe(json);
  });

  it('leaves another project chunks alone', () => {
    const db = freshDb();
    for (const s of displayStatements({ ...base, project: 'other-project', json: '{"o":1}' })) db.exec(s);
    for (const s of displayStatements({ ...base, json })) db.exec(s);
    for (const s of displayStatements({ ...base, version: 'v-0002-abcdef', json: '{"a":1}' })) db.exec(s);
    expect(readBack(db, 'other-project', base.version)).toBe('{"o":1}');
  });

  it('refuses inputs that could put text into SQL', () => {
    expect(() => displayStatements({ ...base, json, project: "x'; DROP TABLE message; --" })).toThrow();
    expect(() => displayStatements({ ...base, json, version: "abcdefgh'" })).toThrow();
    expect(() => displayStatements({ ...base, json, builtCommit: "abc1234'" })).toThrow();
    expect(() => displayStatements({ ...base, json, builtAt: "2026-12-02T09:00:00.000Z'" })).toThrow();
    expect(() => displayStatements({ ...base, json, receivedAt: 'yesterday' })).toThrow();
  });
});

describe('stale chunks', () => {
  it('re-pushing a version with shorter content leaves only the new content', () => {
    const db = freshDb();
    for (const s of displayStatements({ ...base, json })) db.exec(s);
    for (const s of displayStatements({ ...base, json: '{"short":1}' })) db.exec(s);
    expect(readBack(db, base.project, base.version)).toBe('{"short":1}');
    const n = db.prepare('SELECT COUNT(*) AS n FROM display_chunk').get() as { n: number };
    expect(n.n).toBe(1);
  });
});

describe('prepareDisplayWrite', () => {
  const body = JSON.stringify(exampleDisplay);
  const run = (db: DatabaseSync, stmts: string[]): void => {
    for (const s of stmts) db.exec(s);
  };

  it('builds from a valid body statements whose chunks decode to the json', async () => {
    const r = await prepareDisplayWrite(body, base.receivedAt);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.display).toEqual(exampleDisplay);
    const db = freshDb();
    run(db, r.statements);
    expect(readBack(db, exampleDisplay.project.id, r.sha256)).toBe(r.json);
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(r.sha256).toBe(await sha256Hex(new TextEncoder().encode(r.json)));
    const cur = db.prepare('SELECT * FROM display_current').get() as Record<string, string>;
    expect(cur.version).toBe(r.sha256);
    expect(cur.built_commit).toBe(exampleDisplay.built.commit);
  });

  it('gives the same version for the same body twice and for a re-spaced copy', async () => {
    const a = await prepareDisplayWrite(body, base.receivedAt);
    const b = await prepareDisplayWrite(body, base.receivedAt);
    const c = await prepareDisplayWrite(JSON.stringify(exampleDisplay, null, 4), base.receivedAt);
    expect(a.ok && b.ok && c.ok).toBe(true);
    if (a.ok && b.ok && c.ok) {
      expect(b.sha256).toBe(a.sha256);
      expect(c.sha256).toBe(a.sha256);
      expect(c.json).toBe(a.json);
    }
  });

  it('refuses an oversized body with 413', async () => {
    const r = await prepareDisplayWrite('x'.repeat(MAX_DISPLAY_BYTES + 1), base.receivedAt);
    expect(r).toMatchObject({ ok: false, status: 413 });
  });
  it('counts bytes, not characters, for the size limit', async () => {
    const r = await prepareDisplayWrite('\u00e9'.repeat(MAX_DISPLAY_BYTES / 2 + 1), base.receivedAt);
    expect(r).toMatchObject({ ok: false, status: 413 });
  });
  it('refuses text that is not JSON with 400', async () => {
    expect(await prepareDisplayWrite('{nope', base.receivedAt)).toMatchObject({ ok: false, status: 400 });
  });
  it('refuses a display that does not validate with 422', async () => {
    const d = structuredClone(exampleDisplay) as any;
    d.format = 2;
    const r = await prepareDisplayWrite(JSON.stringify(d), base.receivedAt);
    expect(r).toMatchObject({ ok: false, status: 422 });
    if (!r.ok) expect(r.findings).toBeUndefined();
  });
  it('refuses a display holding an email with 422 and the findings', async () => {
    const d = structuredClone(exampleDisplay);
    d.groups[0]!.working = 'mail someone@example.test';
    const r = await prepareDisplayWrite(JSON.stringify(d), base.receivedAt);
    expect(r).toMatchObject({ ok: false, status: 422, findings: [{ path: 'groups[0].working', rule: 'email' }] });
  });
});

describe('sha256Hex', () => {
  it('hashes abc', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
