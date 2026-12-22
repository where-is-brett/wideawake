import { describe, expect, it } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { d1Store } from '../src/store.ts';
import { projectsWorld } from './projects-world.ts';

type World = Awaited<ReturnType<typeof projectsWorld>>;

// A made-up item whose id holds a `#`, which the page sends as `%23`.
const ITEM = 'v2-confirm#1';
const ENCODED = 'v2-confirm%231';

async function reply(r: Response) {
  return { status: r.status, type: r.headers.get('Content-Type'), text: await r.text() };
}

// Alpha's display, with its first item renamed to the made-up id; beta keeps the world's own.
async function seeded(opts: Parameters<typeof projectsWorld>[0] = {}): Promise<World> {
  const w = await projectsWorld({ pulse: true, ...opts });
  const display = { ...exampleDisplayV2, project: { id: 'alpha', name: 'alpha display' }, items: exampleDisplayV2.items.map((i, n) => (n === 0 ? { ...i, id: ITEM } : i)) };
  const at = new Date(Date.parse('2026-12-03T10:05:00Z')).toISOString();
  const prepared = await prepareDisplayWrite(JSON.stringify(display), at);
  if (!prepared.ok) throw new Error(prepared.error);
  await d1Store(w.db).replaceDisplay(prepared, at);
  return w;
}

// The two forms over the same rows, neither behind the lock, so the comparison is of the routes alone.
const pair = async (): Promise<{ list: World; single: World }> => ({
  list: await seeded({ unlocked: true }),
  single: await seeded({ unlocked: true, env: { PROJECTS: undefined, PROJECT: 'alpha', MAC_KEY_ID: 'a1'.repeat(16) + '.access' } }),
});

describe('an encoded item under a project', () => {
  it('can be held, lifted and chatted on, and only in its own project', async () => {
    const w = await seeded();
    const betaBefore = w.rows('beta');
    const put = await w.call('owner', 'PUT', `/api/p/alpha/holds/${ENCODED}`, undefined, 'alpha');
    expect(put.status).toBe(204);
    expect((w.rows('alpha').hold as { item: string }[]).map((r) => r.item)).toContain(ITEM);

    const lift = await w.call('owner', 'DELETE', `/api/p/alpha/holds/${ENCODED}`, undefined, 'alpha');
    expect(lift.status).toBe(204);
    expect((w.rows('alpha').hold as { item: string }[]).map((r) => r.item)).not.toContain(ITEM);

    const chat = await w.call('owner', 'POST', `/api/p/alpha/chat/${ENCODED}`, { text: 'a note for the lead' }, 'alpha');
    expect(chat.status).toBe(201);
    expect((w.rows('alpha').chat as { item: string }[]).map((r) => r.item)).toContain(ITEM);

    expect(w.rows('beta')).toEqual(betaBefore);
    expect(w.assetPaths).toEqual([]);
  });
});

describe('a percent sign in the project id', () => {
  it('is no match, as before', async () => {
    const w = await seeded();
    const before = w.calls();
    const betaBefore = w.rows('beta');
    for (const path of ['/api/p/alp%68a/state', '/api/p/%61lpha/state', `/api/p/alpha%2F/holds/${ENCODED}`, '/api/p/%2e%2e/state', '/mac/p/al%70ha/waiting']) {
      const res = await reply(await w.call('owner', 'GET', path));
      expect(res, path).toEqual({ status: 404, type: 'application/json', text: JSON.stringify({ error: 'Not found' }) });
    }
    expect(w.calls()).toBe(before);
    expect(w.rows('beta')).toEqual(betaBefore);
    expect(w.assetPaths).toEqual([]);
  });
});

describe('an encoded slash or dot-dot in the rest', () => {
  const RESTS: { method: string; rest: string }[] = [
    { method: 'PUT', rest: '/holds/a%2Fb' },
    { method: 'DELETE', rest: '/holds/a%2fb' },
    { method: 'PUT', rest: '/holds/x%2e%2e' },
    { method: 'POST', rest: '/chat/..%2Fbeta%2Fstate' },
    { method: 'GET', rest: '/state%2F..%2F..%2Fp%2Fbeta%2Fstate' },
    { method: 'GET', rest: '/%2e%2e%2f%2e%2e%2f' },
    { method: 'GET', rest: '/..%2Flist%2F' },
    { method: 'GET', rest: '/%2e%2e%2fp%2fbeta%2fstate' },
  ];

  // A whole segment of `%2e%2e` is a dot-dot to the URL parser, which folds it before the Worker sees the path, in both
  // forms and with or without this change. What the Worker sees is another path, so it is not compared to the single
  // form's: it must only reach no store of another project and no asset.
  it('a folded dot-dot reaches no other store, page or asset', async () => {
    const list = await seeded({ unlocked: true });
    const betaBefore = list.rows('beta');
    const alphaBefore = list.rows('alpha');
    for (const rest of ['/%2e%2e/state', '/%2e%2e/p/beta/state', '/%2e%2e/%2e%2e/', '/holds/%2e%2e', '/%2e%2e/list/']) {
      const res = await list.call('owner', 'GET', `/api/p/alpha${rest}`);
      expect([403, 404], rest).toContain(res.status);
      expect(list.rows('beta'), rest).toEqual(betaBefore);
      expect(list.rows('alpha'), rest).toEqual(alphaBefore);
      expect(list.assetPaths, rest).toEqual([]);
    }
  });

  it('gets the answer the single form gives for the same rest, and reaches no other store, page or asset', async () => {
    const { list, single } = await pair();
    const betaBefore = list.rows('beta');
    const alphaBefore = list.rows('alpha');
    for (const { method, rest } of RESTS) {
      const body = method === 'POST' ? { text: 'a note for the lead' } : undefined;
      const want = await reply(await single.call('owner', method, `/api${rest}`, body));
      const got = await reply(await list.call('owner', method, `/api/p/alpha${rest}`, body));
      expect(got, `${method} ${rest}`).toEqual(want);
      expect(list.rows('beta'), `${method} ${rest}: beta`).toEqual(betaBefore);
      expect(list.assetPaths, `${method} ${rest}: assets`).toEqual([]);
    }
    expect(list.rows('beta')).toEqual(betaBefore);
    expect(list.rows('alpha')).toEqual(alphaBefore);
    expect(list.assetPaths).toEqual([]);
    expect(single.assetPaths).toEqual([]);
  });

  it('the mac side too', async () => {
    const { list, single } = await pair();
    for (const rest of ['/waiting%2F..%2Fmessages', '/%2e%2e%2fp%2fbeta%2fwaiting', '/receipts%2F']) {
      const want = await reply(await single.callWith('alphaMac', 'GET', `/mac${rest}`));
      const got = await reply(await list.callWith('alphaMac', 'GET', `/mac/p/alpha${rest}`));
      expect(got, rest).toEqual(want);
    }
    expect(list.assetPaths).toEqual([]);
  });
});
