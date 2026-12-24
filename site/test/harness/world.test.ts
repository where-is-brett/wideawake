import { readFileSync } from 'node:fs';
import { validateDisplay } from '../../../format/display.ts';
import { makeWorld, SITE_HOST } from './world.ts';
import type { World } from './world.ts';
import { harnessDisplay } from './display.ts';

const HOST = '127.0.0.1:8123';

let on: World;
let off: World;
beforeAll(async () => {
  on = await makeWorld({ answering: true });
  off = await makeWorld({ answering: false });
});

const get = (w: World, path: string) => w.handle(new Request(`${w.origin(HOST)}${path}`));
const post = (w: World, path: string, origin: string, body: unknown) =>
  w.handle(
    new Request(`${w.origin(HOST)}${path}`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );

test('the page is served and an unknown app file is a 404', async () => {
  const page = await get(on, '/');
  expect(page.status).toBe(200);
  expect(await page.text()).toBe(readFileSync(new URL('../../public/index.html', import.meta.url), 'utf8'));
  expect((await get(on, '/app/nope.js')).status).toBe(404);
});

test('state as the owner', async () => {
  const res = await get(on, '/api/state');
  expect(res.status).toBe(200);
  const s = (await res.json()) as { me: { owner: boolean }; display: { project: { id: string } }; chat: boolean };
  expect(s.me.owner).toBe(true);
  expect(s.display.project.id).toBe('example-project');
  expect(s.chat).toBe(true);
});

test('answering on and off', async () => {
  const s = (await (await get(on, '/api/state')).json()) as { answering: { trustedKey: { fingerprint: string } } | null };
  expect(s.answering).not.toBeNull();
  expect(s.answering!.trustedKey.fingerprint).toBe(on.key.fingerprint);
  for (const k of ['ANSWERS', 'REGISTRATION', 'CHECK_OFF', 'ANSWER_KEY']) expect(Object.keys(off.env)).not.toContain(k);
  const o = (await (await get(off, '/api/state')).json()) as { answering: unknown; rpId: unknown };
  expect(o.answering).toBeNull();
  expect(o.rpId).toBeNull();
});

test('a write passes only with the request own origin, and the Mac sees it', async () => {
  const own = on.origin(HOST);
  const ok = await post(on, '/api/chat/h-tap', own, { text: 'hello there' });
  expect(ok.status).toBe(201);
  const other = await post(on, '/api/chat/h-tap', 'http://evil.example.test', { text: 'no' });
  expect(other.status).toBe(403);
  const list = await on.macFetch('/mac/messages');
  expect(list.status).toBe(200);
  const body = (await list.json()) as { messages: { text: string }[] };
  expect(body.messages.map((m) => m.text)).toContain('hello there');
});

test('the made-up display', () => {
  const d = harnessDisplay();
  expect(validateDisplay(d).ok).toBe(true);
  for (const kind of ['tap', 'confirm', 'session']) {
    expect(d.items.some((i) => i.fields.some((f) => f.name === 'by' && f.text === kind))).toBe(true);
  }
  expect(d.decided.length).toBeGreaterThan(0);
  const groupOf = [...d.items, ...d.decided].filter((x) => x.id.startsWith('h-'));
  const ids = ['h-tap', 'h-confirm', 'h-session', 'h-barred', 'h-decided'];
  const fresh = ['h-tap-2', 'h-tap-3', 'h-tap-4', 'h-tap-5', 'h-tap-6', 'h-tap-7', 'h-tap-8', 'h-confirm-2'];
  expect(groupOf.map((x) => x.id).sort()).toEqual([...ids, ...fresh].sort());
  const groups = ids.map((id) => groupOf.find((x) => x.id === id)!.group);
  expect(new Set(groups).size).toBe(5);
  for (const g of groups) expect(d.groups.some((x) => x.id === g)).toBe(true);
  expect(d.project.id).toBe('example-project');
});

test('each answering step of the walk has its own fresh item, in the group of its kind', () => {
  const d = harnessDisplay();
  const by = (id: string) => d.items.find((i) => i.id === id)!;
  for (let n = 2; n <= 8; n++) {
    expect(by(`h-tap-${n}`).group).toBe('h-tap-group');
    expect(by(`h-tap-${n}`).fields.find((f) => f.name === 'by')!.text).toBe('tap');
  }
  expect(by('h-confirm-2').group).toBe('h-confirm-group');
  expect(by('h-confirm-2').fields.find((f) => f.name === 'by')!.text).toBe('confirm');
  const orders = d.items.map((i) => i.order);
  expect(new Set(orders).size).toBe(orders.length);
});

test('the rpId is the host the page is on, and /__harness/key says the same', async () => {
  const printed = new URL('http://127.0.0.1:8787/__harness/').hostname;
  expect(SITE_HOST).toBe(printed);
  const s = (await (await get(on, '/api/state')).json()) as { rpId: string };
  expect(s.rpId).toBe(printed);
});

test('registration mode has registration on and answering off', async () => {
  const reg = await makeWorld({ answering: 'register' });
  const s = (await (await get(reg, '/api/state')).json()) as { registration: boolean; answering: unknown };
  expect(s.registration).toBe(true);
  expect(s.answering).toBeNull();
  expect(reg.env.REGISTRATION).toBe('on');
  for (const k of ['ANSWERS', 'CHECK_OFF', 'ANSWER_KEY']) expect(Object.keys(reg.env)).not.toContain(k);
  const o = (await (await get(on, '/api/state')).json()) as { registration: boolean };
  expect(o.registration).toBe(false);
});

test('/index.html is a 307 to /', async () => {
  const r = await get(on, '/index.html');
  expect(r.status).toBe(307);
  expect(r.headers.get('Location')).toBe('/');
});

/** What a world has of the second tap: the setting, the table, the state's word and the route's status. */
const secondTap = async (w: World) => {
  const state = (await (await get(w, '/api/state')).json()) as Record<string, unknown>;
  const route = await post(w, '/api/answers/now', w.origin(HOST), { id: '0'.repeat(25) + '1' });
  return {
    setting: w.env.SEND_NOW,
    table: w.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'releases'").get() !== undefined,
    said: 'sendNow' in state ? state.sendNow : 'nothing',
    route: route.status,
  };
};
const NONE_OF_IT = { setting: undefined, table: false, said: 'nothing', route: 404 };

test('the second tap comes with the look and answering on', async () => {
  const look = await makeWorld({ answering: true, look: true });
  expect(await secondTap(look)).toEqual({ setting: 'on', table: true, said: true, route: 200 });
});

test('without the look the world is what it is today', async () => {
  expect(await secondTap(on)).toEqual(NONE_OF_IT);
});

test('the look with answering off, or registering, has no second tap', async () => {
  for (const answering of ['off', 'register'] as const) {
    expect(await secondTap(await makeWorld({ answering, look: true })), answering).toEqual(NONE_OF_IT);
  }
});
