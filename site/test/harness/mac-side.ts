import { readFileSync } from 'node:fs';
import type { Display } from '../../../format/display.ts';
import { withHeaders } from '../../src/headers.ts';
import { harnessDisplay } from './display.ts';
import type { RetiredKey, World } from './world.ts';

/** What the made-up Mac does with answers once the Worker serves them; supplied by the caller, never named here. */
export interface MacPlug {
  pickUp(world: World, repo: string): Promise<unknown>;
  landed(world: World, repo: string, ids: string[]): Promise<unknown>;
  /** Told when the world retires its answer key, with the old key and the day it stopped being trusted. */
  retired?(world: World, old: RetiredKey): Promise<unknown>;
  /** Called once when the server stops, so the plug can remove what it made. */
  stop?(): void;
}

const JSON_TYPE = 'application/json; charset=utf-8';
const JS = 'text/javascript; charset=utf-8';
const HTML = 'text/html; charset=utf-8';
const PLAIN = 'text/plain; charset=utf-8';

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': JSON_TYPE } });
const page = (body: string, type: string, status = 200): Response => withHeaders(new Response(body, { status, headers: { 'Content-Type': type } }));

/** The display each world last pushed, so a change or a drop builds on the one before. */
const current = new WeakMap<World, Display>();
const displayOf = (world: World): Display => {
  let d = current.get(world);
  if (d === undefined) {
    d = harnessDisplay();
    current.set(world, d);
  }
  return d;
};

async function push(world: World, display: Display): Promise<Response> {
  const res = await world.macFetch('/mac/display', { method: 'PUT', body: JSON.stringify(display) });
  if (res.status === 204) {
    current.set(world, display);
    return json(200, { pushed: true });
  }
  return json(502, { error: 'display not stored', status: res.status });
}

const itemOf = (body: unknown): string | null => {
  const item = (body as { item?: unknown } | null)?.item;
  return typeof item === 'string' && item !== '' ? item : null;
};

async function reply(world: World): Promise<Response> {
  const list = await world.macFetch('/mac/messages');
  if (list.status !== 200) return json(502, { error: 'messages not read', status: list.status });
  const { messages } = (await list.json()) as { messages: { id: string; item: string; text: string }[] };
  if (messages.length === 0) return json(200, { replied: 0 });
  const receipts = await world.macFetch('/mac/receipts', { method: 'POST', body: JSON.stringify({ ids: messages.map((m) => m.id) }) });
  if (receipts.status !== 200) return json(502, { error: 'receipts not stored', status: receipts.status });
  let replied = 0;
  for (const m of messages) {
    const text = `Made-up reply to: ${m.text.slice(0, 60)}`;
    const res = await world.macFetch('/mac/replies', { method: 'POST', body: JSON.stringify({ item: m.item, text }) });
    if (res.status === 201) replied += 1;
  }
  return json(200, { replied });
}

/** A `/mac/` route is there unless the Worker answers 404. */
async function routeThere(world: World, path: string): Promise<boolean> {
  return (await world.macFetch(path)).status !== 404;
}

/** The harmless extra table the schema guard sees and refuses on. */
export const TRIP = 'harness_guard_trip';

const isMarker = (v: unknown, key: string): boolean => typeof v === 'object' && v !== null && key in v;

/** The sessions table with its ended_at column, probed in sqlite_master. */
function sessionsThere(world: World): boolean {
  const row = world.raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get() as { sql?: string } | undefined;
  return typeof row?.sql === 'string' && row.sql.includes('ended_at');
}

export async function macAction(world: World, name: string, body: unknown, plug?: MacPlug): Promise<Response> {
  switch (name) {
    case 'reply':
      return reply(world);
    case 'settle': {
      const item = itemOf(body);
      if (item === null) return json(400, { error: 'item needed' });
      const res = await world.macFetch('/mac/settle', { method: 'POST', body: JSON.stringify({ item }) });
      if (res.status === 204) return json(200, { settled: item });
      return json(res.status === 404 ? 404 : 502, { error: 'not settled', status: res.status });
    }
    case 'change-item':
    case 'drop-item': {
      const item = itemOf(body);
      if (item === null) return json(400, { error: 'item needed' });
      const d = displayOf(world);
      if (!d.items.some((i) => i.id === item)) return json(404, { error: 'unknown item' });
      if (name === 'drop-item') return push(world, { ...d, items: d.items.filter((i) => i.id !== item) });
      const items = d.items.map((i) =>
        i.id === item ? { ...i, fields: i.fields.map((f) => (f.name === 'question' ? { ...f, text: `${f.text} (changed)` } : f)) } : i,
      );
      return push(world, { ...d, items });
    }
    case 'answers':
    case 'landed': {
      if (!(await routeThere(world, '/mac/answers'))) return json(501, { waiting: 'piece 9' });
      if (plug === undefined) return json(501, { waiting: 'a plug' });
      const b = (body ?? {}) as { repo?: unknown; ids?: unknown };
      const repo = typeof b.repo === 'string' ? b.repo : '';
      const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string') : [];
      let out: unknown;
      try {
        out = name === 'answers' ? await plug.pickUp(world, repo) : await plug.landed(world, repo, ids);
      } catch {
        // A plug that throws is not a success; its message is never shown.
        return json(501, { waiting: 'the plug failed' });
      }
      if (isMarker(out, 'waiting')) return json(501, out);
      if (isMarker(out, 'error')) return json(502, out);
      return json(200, out);
    }
    case 'retire-key': {
      const old = await world.retireKey();
      if (plug?.retired !== undefined) {
        try {
          await plug.retired(world, old);
        } catch {
          return json(502, { error: 'the plug did not take the retired key', retired: old.fingerprint, now: world.key.fingerprint });
        }
      }
      return json(200, { retired: old.fingerprint, now: world.key.fingerprint });
    }
    case 'end-sessions': {
      if (!sessionsThere(world)) return json(501, { waiting: 'piece 8a' });
      const r = world.raw.prepare('UPDATE sessions SET ended_at = ? WHERE ended_at IS NULL').run(new Date().toISOString());
      return json(200, { ended: Number(r.changes) });
    }
    case 'now-as-is':
    case 'now-slow':
    case 'now-silent':
    case 'now-404':
      if (!hasSecondTap(world)) return json(404, { error: 'unknown action' });
      world.nowReply = name.slice('now-'.length) as World['nowReply'];
      return json(200, { sendNow: world.nowReply });
    case 'trip-guard':
      world.raw.exec(`CREATE TABLE IF NOT EXISTS ${TRIP} (x)`);
      return json(200, { tripped: true });
    case 'untrip-guard':
      world.raw.exec(`DROP TABLE IF EXISTS ${TRIP}`);
      return json(200, { tripped: false });
    default:
      return json(404, { error: 'unknown action' });
  }
}

const hasSecondTap = (world: World): boolean => world.env.SEND_NOW === 'on';

/** `second`: only for a world that has the second tap. */
const ACTIONS: { name: string; label: string; takes: boolean; second?: true }[] = [
  { name: 'reply', label: 'Reply to every waiting message', takes: false },
  { name: 'settle', label: 'Settle chat', takes: true },
  { name: 'change-item', label: 'Change item question', takes: true },
  { name: 'drop-item', label: 'Drop item', takes: true },
  { name: 'answers', label: 'Pick up answers', takes: false },
  { name: 'landed', label: 'Post landed (ids, comma between)', takes: true },
  { name: 'retire-key', label: 'Retire key', takes: false },
  { name: 'end-sessions', label: 'End every answering session', takes: false },
  { name: 'trip-guard', label: 'Trip the schema guard', takes: false },
  { name: 'untrip-guard', label: 'Untrip the schema guard', takes: false },
  { name: 'now-as-is', label: 'Send now: reply as it is', takes: false, second: true },
  { name: 'now-slow', label: 'Send now: reply after 5 seconds', takes: false, second: true },
  { name: 'now-silent', label: 'Send now: no reply', takes: false, second: true },
  { name: 'now-404', label: 'Send now: the route refuses (404) while the state still offers', takes: false, second: true },
];

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function controlHtml(world: World): string {
  const buttons = ACTIONS.filter((a) => a.second !== true || hasSecondTap(world)).map(
    (a) => `    <p><button type="button" data-action="${esc(a.name)}" data-takes="${a.takes ? 'item' : ''}">${esc(a.label)}</button></p>`,
  ).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Made-up Mac side</title>
</head>
<body>
  <h1>Made-up Mac side</h1>
  <p><label>Item id <input id="item" type="text" value="h-tap"></label></p>
  <div id="buttons">
${buttons}
  </div>
  <h2>Responses</h2>
  <div id="log"></div>
  <script type="module" src="/__harness/control.js"></script>
</body>
</html>
`;
}

/** `/__harness/mac/<name>` and the control page. Anything else is null. */
export async function macRoute(req: Request, world: World, plug?: MacPlug): Promise<Response | null> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (path === '/__harness/control' || path === '/__harness/control.js') {
    if (req.method !== 'GET' && req.method !== 'HEAD') return page('Method not allowed', PLAIN, 405);
    if (path === '/__harness/control') return page(controlHtml(world), HTML);
    return page(readFileSync(new URL('./control.js', import.meta.url), 'utf8'), JS);
  }
  if (!path.startsWith('/__harness/mac/')) return null;
  if (req.method !== 'POST') return page('Method not allowed', PLAIN, 405);
  const origin = req.headers.get('Origin');
  if (origin !== null && origin !== url.origin) return page('Forbidden', PLAIN, 403);
  const name = path.slice('/__harness/mac/'.length);
  let body: unknown = {};
  const text = await req.text();
  if (text !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      return withHeaders(json(400, { error: 'not json' }));
    }
  }
  return withHeaders(await macAction(world, name, body, plug));
}
