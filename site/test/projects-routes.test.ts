import { describe, expect, it } from 'vitest';
import { LOCK_HEADER } from '../../format/contract.js';
import worker from '../src/index.ts';
import type { Env } from '../src/index.ts';
import { d1AnswerStore, newReverifyCache, reverifier } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { FROM, UNTIL, idOf } from './answer-chains.ts';
import { answersWorld } from './answers-world.ts';
import { PROJECTS, TABLES, projectsWorld } from './projects-world.ts';

const FORBIDDEN = { status: 403, type: 'text/plain; charset=utf-8', text: 'Forbidden' };
const NOT_FOUND = { status: 404, type: 'application/json', text: JSON.stringify({ error: 'Not found' }) };

async function reply(r: Response) {
  return { status: r.status, type: r.headers.get('Content-Type'), text: await r.text() };
}

describe('the world', () => {
  it('holds rows of every table for each project, and no row of another', async () => {
    const w = await projectsWorld();
    for (const p of PROJECTS) {
      const rows = w.rows(p);
      for (const table of TABLES) expect(rows[table]!.length, `${p}: ${table}`).toBeGreaterThan(0);
    }
    expect(w.rows('gamma')).toEqual(Object.fromEntries(TABLES.map((t) => [t, []])));
  });
});

describe('the list form', () => {
  it("/api/projects lists the owner's projects", async () => {
    const w = await projectsWorld();
    const before = w.calls();
    const owner = await w.call('owner', 'GET', '/api/projects');
    expect(owner.status).toBe(200);
    expect(await owner.json()).toEqual({ projects: ['alpha', 'beta'] });
    expect(await reply(await w.call('sam', 'GET', '/api/projects'))).toEqual(FORBIDDEN);
    expect(await reply(await w.call('none', 'GET', '/api/projects'))).toEqual(FORBIDDEN);
    expect(await reply(await w.call('alphaMac', 'GET', '/api/projects'))).toEqual(FORBIDDEN);
    expect(w.calls()).toBe(before);
  });

  it('a prefixed route reaches its own project', async () => {
    const w = await projectsWorld();
    for (const p of PROJECTS) {
      const res = await w.call('owner', 'GET', `/api/p/${p}/state`, undefined, p);
      expect(res.status, p).toBe(200);
      const body = (await res.json()) as { display: { project: { id: string; name: string } } };
      expect(body.display.project).toEqual({ id: p, name: `${p} display` });
    }
  });

  it("a reader who is not one of the project's readers is forbidden there", async () => {
    const w = await projectsWorld();
    // A reader of the project gets as far as the lock's own owner-only refusal; one who is not never does.
    expect(await reply(await w.call('sam', 'GET', '/api/p/alpha/state', undefined, 'alpha'))).toEqual({
      status: 403,
      type: 'application/json',
      text: JSON.stringify({ refused: 'owner-only' }),
    });
    const before = w.calls();
    expect(await reply(await w.call('sam', 'GET', '/api/p/beta/state', undefined, 'beta'))).toEqual(FORBIDDEN);
    expect(w.calls()).toBe(before);
  });

  it('the machine of a project reaches only its project', async () => {
    const w = await projectsWorld();
    expect((await w.call('alphaMac', 'GET', '/mac/p/alpha/messages')).status).toBe(200);
    const before = w.calls();
    expect(await reply(await w.call('alphaMac', 'GET', '/mac/p/beta/messages'))).toEqual(FORBIDDEN);
    expect(await reply(await w.call('betaMac', 'GET', '/mac/p/alpha/messages'))).toEqual(FORBIDDEN);
    expect(await reply(await w.call('owner', 'GET', '/mac/p/alpha/messages'))).toEqual(FORBIDDEN);
    expect(await reply(await w.call('none', 'GET', '/mac/p/alpha/messages'))).toEqual(FORBIDDEN);
    expect(w.calls()).toBe(before);
  });

  it('unprefixed routes are not found in the list form', async () => {
    const w = await projectsWorld();
    const before = w.calls();
    for (const who of ['owner', 'alphaMac'] as const) {
      for (const path of ['/api/state', '/mac/messages', '/api/lock']) {
        expect(await reply(await w.call(who, 'GET', path)), `${who} ${path}`).toEqual(NOT_FOUND);
      }
    }
    expect(w.calls()).toBe(before);
  });

  it('a percent sign or a bad id is not found', async () => {
    const w = await projectsWorld();
    const before = w.calls();
    for (const path of ['/api/p/al%70ha/state', '/api/p/Alpha/state', '/api/p/a.b/state', '/mac/p/al%70ha/messages']) {
      expect(await reply(await w.call(path.startsWith('/mac') ? 'alphaMac' : 'owner', 'GET', path)), path).toEqual(NOT_FOUND);
    }
    expect(w.calls()).toBe(before);
  });

  it('an unknown project is refused like a forbidden one, before any statement', async () => {
    const w = await projectsWorld();
    const before = w.calls();
    expect(await reply(await w.call('owner', 'GET', '/api/p/gamma/state', undefined, 'alpha'))).toEqual(FORBIDDEN);
    expect(await reply(await w.call('alphaMac', 'GET', '/mac/p/gamma/messages'))).toEqual(FORBIDDEN);
    expect(w.calls()).toBe(before);
  });

  it('the project list is GET only, and a bare /api or /mac is not found', async () => {
    const w = await projectsWorld();
    const before = w.calls();
    expect(await reply(await w.call('owner', 'POST', '/api/projects'))).toEqual(NOT_FOUND);
    expect(await reply(await w.call('owner', 'GET', '/api'))).toEqual(NOT_FOUND);
    expect(await reply(await w.call('alphaMac', 'GET', '/mac'))).toEqual(NOT_FOUND);
    expect(w.calls()).toBe(before);
  });

  it('a path that is not under /api or /mac is signed in as today', async () => {
    const w = await projectsWorld();
    const before = w.calls();
    for (const who of ['none', 'alphaMac'] as const) expect(await reply(await w.call(who, 'GET', '/')), who).toEqual(FORBIDDEN);
    for (const who of ['owner', 'sam'] as const) {
      const page = await w.call(who, 'GET', '/');
      expect(page.status, who).toBe(200);
      expect(await page.text(), who).toBe('page');
    }
    const crossed = await w.callWith('owner', 'POST', '/', undefined, { Origin: 'https://other.example.test' });
    expect(await reply(crossed)).toEqual({ status: 403, type: 'application/json', text: JSON.stringify({ refused: 'origin' }) });
    expect(await reply(await w.call('owner', 'POST', '/'))).toEqual(NOT_FOUND);
    expect(await reply(await w.call('none', 'POST', '/'))).toEqual(FORBIDDEN);
    expect(w.calls()).toBe(before);
  });

  it('robots.txt in the list form is the single form\'s answer', async () => {
    const w = await projectsWorld();
    const single = await answersWorld('on', { locked: true });
    const today = await reply(await single.call('owner', 'GET', '/robots.txt'));
    expect(today.status).toBe(200);
    expect(today.text).toBe('User-agent: *\nDisallow: /\n');
    expect(await reply(await w.call('owner', 'GET', '/robots.txt'))).toEqual(today);
    expect(await reply(await w.call('none', 'GET', '/robots.txt'))).toEqual(FORBIDDEN);
  });

  it('a same-origin POST of another type to a path outside /api and /mac is refused for its type', async () => {
    const w = await projectsWorld();
    const res = await w.callWith('owner', 'POST', '/', 'plain text', { 'Content-Type': 'text/plain' });
    expect(await reply(res)).toEqual({ status: 403, type: 'application/json', text: JSON.stringify({ refused: 'type' }) });
  });

  it("the lock's open routes stay open under the prefix", async () => {
    const w = await projectsWorld();
    const res = await w.call('owner', 'POST', '/api/p/alpha/answering/begin');
    const single = await answersWorld('on', { locked: true });
    const today = await single.call('owner', 'POST', '/api/answering/begin');
    expect(res.status).toBe(today.status);
    expect(res.status).not.toBe(401);
    expect((await w.call('owner', 'GET', '/api/p/alpha/lock')).status).toBe(200);
  });

  it('a route that needs the lock is locked without it', async () => {
    const w = await projectsWorld();
    expect(await reply(await w.call('owner', 'GET', '/api/p/alpha/state'))).toEqual({
      status: 401,
      type: 'application/json',
      text: JSON.stringify({ refused: 'locked', reason: 'none' }),
    });
  });

  it('a lock signature does not cross projects', async () => {
    const w = await projectsWorld();
    expect((await w.call('owner', 'GET', '/api/p/alpha/state', undefined, 'alpha')).status).toBe(200);
    const header = await w.lockOf('alpha', 'GET', '/api/p/alpha/state');
    const crossed = await w.callWith('owner', 'GET', '/api/p/beta/state', undefined, { [LOCK_HEADER]: header });
    expect(await reply(crossed)).toEqual({ status: 401, type: 'application/json', text: JSON.stringify({ refused: 'locked', reason: 'none' }) });
  });

  it('the daily timer forgets in the list form', async () => {
    const w = await projectsWorld();
    const store = d1AnswerStore(w.db, reverifier(w.db, null, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw }));
    const old = idOf(900);
    await store.beginSession({ id: old, project: 'alpha', mode: 'on', from: FROM, until: UNTIL, begunAt: '2020-01-01T00:00:00.000Z' });
    const count = () => (w.raw.prepare('SELECT COUNT(*) AS n FROM sessions WHERE id = ?').get(old) as { n: number }).n;
    expect(count()).toBe(1);
    const pending: Promise<unknown>[] = [];
    await worker.scheduled(null, w.timerEnv() as Env, { waitUntil: (p) => void pending.push(p) });
    await Promise.all(pending);
    expect(count()).toBe(0);
    // Each project's live session, begun and started, is not the timer's to take.
    for (const p of PROJECTS) expect(w.rows(p).sessions!.length, p).toBeGreaterThan(0);
  });

  it('the daily timer leaves the answering forgets alone when no project holds an answer key', async () => {
    const w = await projectsWorld({ env: { PROJECTS: JSON.stringify([{ id: 'alpha', readers: ['owner'] }]) } });
    const store = d1AnswerStore(w.db, reverifier(w.db, null, newReverifyCache(), { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw }));
    const old = idOf(901);
    await store.beginSession({ id: old, project: 'alpha', mode: 'on', from: FROM, until: UNTIL, begunAt: '2020-01-01T00:00:00.000Z' });
    const pending: Promise<unknown>[] = [];
    await worker.scheduled(null, w.timerEnv() as Env, { waitUntil: (p) => void pending.push(p) });
    await Promise.all(pending);
    expect((w.raw.prepare('SELECT COUNT(*) AS n FROM sessions WHERE id = ?').get(old) as { n: number }).n).toBe(1);
  });

  it('a failed held read under a project prefix is busy', async () => {
    const w = await projectsWorld();
    const asked = { ids: [idOf(50)] };
    expect((await w.call('owner', 'POST', '/api/p/alpha/answers/held', asked, 'alpha')).status).toBe(200);
    w.failRead('alpha', /FROM answers WHERE project = \? AND id IN/);
    expect(await reply(await w.call('owner', 'POST', '/api/p/alpha/answers/held', asked, 'alpha'))).toEqual({
      status: 503,
      type: 'application/json',
      text: JSON.stringify({ error: 'busy' }),
    });
  });

  it('the cut and past side reads stay in their project', async () => {
    const w = await projectsWorld();
    await w.seedCut('alpha', 20);
    await w.seedCut('beta', 20);
    const seen: Record<string, { items: string[]; cut: boolean }> = {};
    for (const p of PROJECTS) {
      const res = await w.call('owner', 'GET', `/api/p/${p}/state`, undefined, p);
      expect(res.status, p).toBe(200);
      const body = (await res.json()) as { liveAnswers: { item: string }[]; yourAnswersCut: boolean };
      seen[p] = { items: body.liveAnswers.map((a) => a.item), cut: body.yourAnswersCut };
    }
    for (const p of PROJECTS) {
      expect(seen[p]!.cut, `${p} cut`).toBe(true);
      // The world's own seeded answer carries the display's item; the seeded cut rows carry `<project>-<i>`.
      const other = p === 'alpha' ? 'beta' : 'alpha';
      expect(seen[p]!.items.filter((i) => i.startsWith(`${p}-`)).length, `${p} marks`).toBe(20);
      expect(seen[p]!.items.filter((i) => i.startsWith(`${other}-`)), `${p} foreign marks`).toEqual([]);
    }
  });
});
