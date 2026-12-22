import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cleanNote } from '../adapters/records/clean.ts';
import { readFolder } from '../adapters/records/read.ts';
import { CROWDED_NOTE, commitProject, crowdedProject, fixtureFiles, largeProject } from '../adapters/records/test-kit.ts';
import { mapStatus, planFrom } from '../examples/adapters/tea-stand/map.ts';
import { validateDisplay } from '../format/display.ts';
import { screenDisplay } from '../format/screen.ts';
import { makeWorld } from '../site/test/harness/world.ts';
import type { World } from '../site/test/harness/world.ts';
import { lockState } from '../site/src/lock.ts';
import { webcryptoSha256 } from '../site/src/passkey.ts';
import { readSettingsChecked } from '../site/src/settings.ts';
import { listenOn, outputLines, previewArgs, previewDisplay, previewHandle, previewWorld, serverStoppedLine, writeRefusal } from './preview.ts';

const NOW = new Date('2026-12-21T09:00:00Z');
const FIXTURE = join(import.meta.dirname, '..', 'examples', 'adapters', 'tea-stand', 'fixtures', 'status.json');
const ch = (cp: number): string => String.fromCodePoint(cp);

const FIXED = [
  'Preview only: nothing can be answered here. Answer in your sessions.',
  'While it runs, any program on this computer can read this page. Stop it with Ctrl-C.',
  'preview on http://127.0.0.1:8790/__harness/',
];

test('no folder gives the tea stand, validated and clean', async () => {
  const built = await previewDisplay({ now: NOW });
  const mapped = mapStatus(JSON.parse(readFileSync(FIXTURE, 'utf8')), { commit: '0'.repeat(40), at: NOW.toISOString() }, 2, [], null);
  const checked = validateDisplay(mapped);
  expect(checked.ok).toBe(true);
  if (!checked.ok) return;
  expect(built).toEqual({ display: checked.display, notes: [] });
  expect(validateDisplay((built as { display: unknown }).display).ok).toBe(true);
  expect(screenDisplay(checked.display)).toEqual([]);
});

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});
function committed(files: Map<string, string>): string {
  const repo = commitProject(files);
  roots.push(dirname(repo));
  return repo;
}

describe.each(['quiet', 'busy', 'broken'] as const)('a committed %s project folder', (name) => {
  test('gives the adapter display and notes, unchanged, and the world serves it', async () => {
    const repo = committed(fixtureFiles(name));
    const want = readFolder(repo, NOW);
    if ('refusal' in want) throw new Error(want.refusal);
    const built = await previewDisplay({ folder: repo, now: NOW });
    expect(built).toEqual({ display: want.display, notes: want.notes });
    if (name === 'broken') expect(want.notes.length).toBeGreaterThan(0);

    const world = await previewWorld(want.display);
    const res = await world.handle(new Request(`${world.origin('127.0.0.1:8790')}/api/state`));
    expect(res.status).toBe(200);
    const state = (await res.json()) as { display: unknown };
    expect(state.display).toEqual(want.display);
  });
});

test('a committed planned project is previewed with its plan block', async () => {
  const repo = committed(fixtureFiles('planned'));
  const built = await previewDisplay({ folder: repo, now: NOW });
  if ('refusal' in built) throw new Error(built.refusal);
  const block = {
    now: { id: 'night-round', title: 'Every lamp lit on one night round', done: 1, total: 3 },
    next: [{ id: 'pier-lamps', title: 'Lamps along the pier' }],
    later: ['A lamp for every boat', 'A second harbour'],
  };
  expect(built.display.plan).toEqual(block);

  const world = await previewWorld(built.display);
  const res = await previewHandle(world)(new Request(`${world.origin('127.0.0.1:8790')}/api/state`));
  expect(res.status).toBe(200);
  const state = (await res.json()) as { display: { plan?: unknown } };
  expect(state.display.plan).toEqual(block);
});

test('a left-out waiting decision is the first printed line, ahead of many record problems', async () => {
  const built = await previewDisplay({ folder: committed(crowdedProject()), now: NOW });
  if ('refusal' in built) throw new Error(built.refusal);
  expect(built.notes.length).toBeGreaterThan(20);
  expect(outputLines(built.notes, 8790)[0]).toBe(CROWDED_NOTE);
});

test('a folder the adapter refuses gives its refusal line', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'preview-refused-'));
  roots.push(dir);
  const folder = join(dir, 'nowhere');
  const want = readFolder(folder, NOW);
  expect('refusal' in want).toBe(true);
  expect(await previewDisplay({ folder, now: NOW })).toEqual(want);
  expect(await previewDisplay({ folder: '/abs/folder', now: NOW })).toEqual({ refusal: '/abs/folder: not a folder' });
});

test('writeRefusal gives one line for each form of a refused write', () => {
  expect(writeRefusal({ ok: false, status: 413, error: 'display is too large' })).toBe('display refused (413): display is too large');
  expect(
    writeRefusal({
      ok: false,
      status: 422,
      error: 'display holds an email address or phone number',
      findings: [
        { path: 'items[0].question', rule: 'email' },
        { path: 'project.name', rule: 'phone' },
      ],
    }),
  ).toBe('display refused: items[0].question: email; project.name: phone');
});

test('a display over 1 MiB is refused with the write path status and error', async () => {
  const repo = committed(largeProject());
  const want = readFolder(repo, NOW);
  if ('refusal' in want) throw new Error(want.refusal);
  expect(new TextEncoder().encode(JSON.stringify(want.display)).length).toBeGreaterThan(1_048_576);
  expect(await previewDisplay({ folder: repo, now: NOW })).toEqual({ refusal: 'display refused (413): display is too large' });
});

test('the world serves the display with answering, chat and the Mac routes off', async () => {
  const built = await previewDisplay({ now: NOW });
  if ('refusal' in built) throw new Error(built.refusal);
  const world = await previewWorld(built.display);
  const origin = world.origin('127.0.0.1:8790');

  const res = await world.handle(new Request(`${origin}/api/state`));
  expect(res.status).toBe(200);
  const state = (await res.json()) as { display: unknown };
  expect(state.display).toEqual(built.display);

  expect(world.env.ANSWERS).not.toBe('on');
  expect(world.env.CHAT).toBe('off');
  expect(world.env.MAC_ROUTES).toBe('off');

  const item = built.display.items[0]!.id;
  const chatPost = (w: World, o: string) =>
    w.handle(
      new Request(`${o}/api/chat/${item}`, {
        method: 'POST',
        headers: { Origin: o, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'hello there' }),
      }),
    );
  expect((await chatPost(world, origin)).status).toBe(404);

  const body = JSON.stringify(built.display);
  const put = await world.macFetch('/mac/display', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
  expect(put.status).toBe(403);

  // The contrast: the same display in a plain world, with chat and the Mac routes on, takes the same message.
  const plain = await makeWorld({ answering: 'off' });
  plain.env.PROJECT = built.display.project.id;
  const stored = await plain.macFetch('/mac/display', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body });
  expect(stored.status).toBe(204);
  expect((await chatPost(plain, plain.origin('127.0.0.1:8790'))).status).toBe(201);
});

test('(i) the tea stand world has the plan setting on and its state carries the made-up plan', async () => {
  const { world, handle, origin } = await teaStand();
  expect(world.env.PLAN).toBe('on');
  const res = await handle(new Request(`${origin}/api/state`));
  expect(res.status).toBe(200);
  const state = (await res.json()) as { display: { plan?: { now: { done: number; total: number } } } };
  const part = JSON.parse(readFileSync(FIXTURE, 'utf8')).plan;
  expect(state.display.plan).toEqual(planFrom(part));
  expect(state.display.plan!.now.done).toBe(3);
  expect(state.display.plan!.now.total).toBe(5);
});

describe.each(['quiet', 'busy', 'broken'] as const)('(j) a committed %s project folder', (name) => {
  test('the state holds no plan key', async () => {
    const repo = committed(fixtureFiles(name));
    const built = await previewDisplay({ folder: repo, now: NOW });
    if ('refusal' in built) throw new Error(built.refusal);
    const world = await previewWorld(built.display);
    const res = await previewHandle(world)(new Request(`${world.origin('127.0.0.1:8790')}/api/state`));
    expect(res.status).toBe(200);
    const state = (await res.json()) as { display: object };
    expect('plan' in state.display).toBe(false);
  });
});

test('arguments: exactly --port, then at most one absolute folder', () => {
  expect(previewArgs(['--port', '8790'])).toEqual({ port: 8790 });
  expect(previewArgs(['--port', '8790', '/abs/folder'])).toEqual({ port: 8790, folder: '/abs/folder' });
  const refusals = [
    ['--port', 'abc'],
    ['--port', '0'],
    ['--port', '70000'],
    ['--port', '8790', 'relative/folder'],
    ['--port', '8790', '/a', '/b'],
    [],
    ['/abs/folder'],
  ];
  const usage = 'scripts/preview: expected --port <1-65535> and at most one absolute folder';
  for (const argv of refusals) expect(previewArgs(argv)).toEqual({ refusal: usage });
});

test('cleanNote replaces control, invisible and reordering characters with ?, and cuts at 200', () => {
  const bad = [0x01, 0x1f, 0x7f, 0x85, 0x9f, 0x2028, 0x2029, 0x202e, 0x200b];
  for (const cp of bad) expect(cleanNote(`a${ch(cp)}b`)).toBe('a?b');
  expect(cleanNote('plain text')).toBe('plain text');
  expect(cleanNote('x'.repeat(250))).toBe('x'.repeat(200));
});

test('the printed lines', () => {
  expect(outputLines([], 8790)).toEqual(FIXED);
  const notes = Array.from({ length: 25 }, (_, i) => `note ${i}${ch(0x200b)}`);
  const lines = outputLines(notes, 8790);
  expect(lines.slice(0, 20)).toEqual(Array.from({ length: 20 }, (_, i) => `note ${i}?`));
  expect(lines[20]).toBe("and 5 more; scripts/status --check lists the records' problems");
  expect(lines.slice(21)).toEqual(FIXED);
  expect(lines).toHaveLength(24);
});

type Fake = { once(ev: 'error', cb: (e: Error) => void): unknown; off(ev: 'error', cb: (e: Error) => void): unknown; listen(port: number, host: string, cb: () => void): unknown };
const failing = (code?: string): Fake => {
  let handler: (e: Error) => void = () => {};
  return {
    once: (_ev, cb) => {
      handler = cb;
    },
    off: () => {},
    listen: () => handler(Object.assign(new Error('boom'), code === undefined ? {} : { code })),
  };
};

test('listenOn rejects with one line holding only the error code', async () => {
  await expect(listenOn(failing('EADDRINUSE'), 8790)).rejects.toThrow(new Error('scripts/preview: cannot listen on 127.0.0.1:8790: EADDRINUSE'));
  await expect(listenOn(failing(), 8790)).rejects.toThrow(new Error('scripts/preview: cannot listen on 127.0.0.1:8790: error'));
});

test('listenOn resolves when the server listens', async () => {
  const ok: Fake = { once: () => {}, off: () => {}, listen: (_p, _h, cb) => cb() };
  await expect(listenOn(ok, 8790)).resolves.toBeUndefined();
});

test('listenOn stops listening for a listen error once it is listening', async () => {
  const server = Object.assign(new EventEmitter(), {
    listen: (_p: number, _h: string, cb: () => void) => cb(),
  });
  const before = server.listenerCount('error');
  await listenOn(server, 8790);
  expect(server.listenerCount('error')).toBe(before);
});

const LINE = 'Preview: nothing can be answered here. Answer in your sessions.';
const REFUSED = `{"refused":"preview","line":"${LINE}"}`;

async function teaStand(): Promise<{ world: World; handle: (req: Request) => Promise<Response>; origin: string }> {
  const built = await previewDisplay({ now: NOW });
  if ('refusal' in built) throw new Error(built.refusal);
  const world = await previewWorld(built.display);
  return { world, handle: previewHandle(world), origin: world.origin('127.0.0.1:8790') };
}

test('GET /api/lock through the preview says preview, for the tea stand', async () => {
  const { handle, origin } = await teaStand();
  const res = await handle(new Request(`${origin}/api/lock`));
  expect(res.status).toBe(200);
  expect(res.headers.get('Content-Type')).toContain('application/json');
  const body = (await res.json()) as { answering: string; project: string };
  expect(body.answering).toBe('preview');
  expect(body.project).toBe('tea-stand');
});

test('every write is refused with one fixed line, and the display stays as it was', async () => {
  const { world, handle, origin } = await teaStand();
  const shown = async () => (await world.handle(new Request(`${origin}/api/state`))).json();
  const before = await shown();
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'patch']) {
    for (const path of ['/api/visit', '/api/answers', '/api/hold', '/mac/display', '/__harness/anything']) {
      const init: RequestInit = { method, headers: { Origin: origin, 'Content-Type': 'application/json' } };
      if (method !== 'OPTIONS') init.body = JSON.stringify({ text: 'hello there' });
      const res = await handle(new Request(`${origin}${path}`, init));
      expect(res.status, `${method} ${path}`).toBe(405);
      expect(res.headers.get('Content-Type'), `${method} ${path}`).toBe('application/json');
      expect(await res.text(), `${method} ${path}`).toBe(REFUSED);
    }
  }
  expect(await shown()).toEqual(before);
});

test('HEAD passes through the preview and is not refused', async () => {
  const { world, handle, origin } = await teaStand();
  const want = await world.handle(new Request(`${origin}/api/state`, { method: 'HEAD' }));
  const got = await handle(new Request(`${origin}/api/state`, { method: 'HEAD' }));
  expect(got.status).not.toBe(405);
  expect(got.status).toBe(want.status);
  expect(await got.text()).not.toBe(REFUSED);
});

test('GET /api/state through the preview is the world state, with answering null', async () => {
  const { world, handle, origin } = await teaStand();
  const want = await world.handle(new Request(`${origin}/api/state`));
  const got = await handle(new Request(`${origin}/api/state`));
  expect(got.status).toBe(want.status);
  const wantBody = (await want.json()) as { answering: unknown };
  expect(await got.json()).toEqual(wantBody);
  expect(wantBody.answering).toBeNull();
});

test('the real site never says preview, whatever the world or the settings hold', async () => {
  for (const answering of ['off', 'on', 'register'] as const) {
    for (const key of ['ANSWERS', 'ANSWERING', 'PREVIEW', 'MODE']) {
      const world = await makeWorld({ answering });
      world.env[key] = 'preview';
      const res = await world.handle(new Request(`${world.origin('127.0.0.1:8790')}/api/lock`));
      expect(res.status, `${answering} ${key}`).toBe(200);
      expect(((await res.json()) as { answering: unknown }).answering, `${answering} ${key}`).not.toBe('preview');
      const asked = await world.handle(new Request(`${world.origin('127.0.0.1:8790')}/api/lock?answering=preview&mode=preview`));
      expect(asked.status, `${answering} ${key} query`).toBe(200);
      expect(((await asked.json()) as { answering: unknown }).answering, `${answering} ${key} query`).not.toBe('preview');
      const settings = await readSettingsChecked(world.env, webcryptoSha256);
      expect(['on', 'off-at-site'], `${answering} ${key}`).toContain((await lockState(settings, null)).answering);
    }
  }
}, 60_000);

test('a server error after listening is one line holding only the code', () => {
  expect(serverStoppedLine(Object.assign(new Error('boom\nmore'), { code: 'ECONNRESET' }))).toBe('scripts/preview: the server stopped: ECONNRESET');
  expect(serverStoppedLine(new Error('boom\nmore'))).toBe('scripts/preview: the server stopped: error');
});
