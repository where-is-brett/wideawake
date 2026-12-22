import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { cleanNote } from '../adapters/records/clean.ts';
import { readFolder } from '../adapters/records/read.ts';
import { mapStatus } from '../examples/adapters/tea-stand/map.ts';
import type { Display } from '../format/display.ts';
import { prepareDisplayWrite } from '../format/store-sql.ts';
import { LOCK_PREVIEW } from '../site/public/app/view-lock.js';
import { fail, hostAllowed, toRequest } from '../site/test/harness/serve.ts';
import { harnessRoute } from '../site/test/harness/page.ts';
import { makeWorld } from '../site/test/harness/world.ts';
import type { World } from '../site/test/harness/world.ts';

export type Built = { display: Display; notes: string[] } | { refusal: string };

const FIXTURE = join(import.meta.dirname, '..', 'examples', 'adapters', 'tea-stand', 'fixtures', 'status.json');
const MAX_NOTES = 20;

/** The one line for a refused display write: its status and error, or its findings. */
export function writeRefusal(r: { ok?: false; status: number; error: string; findings?: { path: string; rule: string }[] }): string {
  if (r.findings !== undefined && r.findings.length > 0) return `display refused: ${r.findings.map((f) => `${f.path}: ${f.rule}`).join('; ')}`;
  return `display refused (${r.status}): ${r.error}`;
}

/** The display to show: the tea stand's made-up one, or a project folder's records through the adapter. */
export async function previewDisplay(o: { folder?: string; now: Date }): Promise<Built> {
  let shown: unknown;
  let notes: string[] = [];
  if (o.folder !== undefined) {
    const read = readFolder(o.folder, o.now);
    if ('refusal' in read) return { refusal: read.refusal };
    shown = read.display;
    notes = read.notes;
  } else {
    const record = JSON.parse(readFileSync(FIXTURE, 'utf8'));
    shown = mapStatus(record, { commit: '0'.repeat(40), at: o.now.toISOString() }, 2, [], null);
  }
  const prepared = await prepareDisplayWrite(JSON.stringify(shown), o.now.toISOString());
  if (!prepared.ok) return { refusal: writeRefusal(prepared) };
  return { display: prepared.display, notes };
}

/** A world holding the display, with answering, chat and the Mac routes off. */
export async function previewWorld(display: Display): Promise<World> {
  const world = await makeWorld({ answering: 'off' });
  world.env.PROJECT = display.project.id;
  const res = await world.macFetch('/mac/display', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(display),
  });
  if (res.status !== 204) throw new Error(`display not stored: ${res.status}`);
  world.env.CHAT = 'off';
  world.env.MAC_ROUTES = 'off';
  world.env.PLAN = 'on';
  return world;
}

export function previewArgs(argv: string[]): { port: number; folder?: string } | { refusal: string } {
  const usage = 'scripts/preview: expected --port <1-65535> and at most one absolute folder';
  if (argv[0] !== '--port' || argv[1] === undefined || !/^[0-9]+$/.test(argv[1])) return { refusal: usage };
  const port = Number(argv[1]);
  if (port < 1 || port > 65535) return { refusal: usage };
  const rest = argv.slice(2);
  if (rest.length > 1) return { refusal: usage };
  if (rest.length === 1) {
    if (!rest[0]!.startsWith('/')) return { refusal: usage };
    return { port, folder: rest[0]! };
  }
  return { port };
}

export function outputLines(notes: string[], port: number): string[] {
  const lines = notes.slice(0, MAX_NOTES).map((n) => cleanNote(n));
  if (notes.length > MAX_NOTES) lines.push(`and ${notes.length - MAX_NOTES} more; scripts/status --check lists the records' problems`);
  lines.push('Preview only: nothing can be answered here. Answer in your sessions.');
  lines.push('While it runs, any program on this computer can read this page. Stop it with Ctrl-C.');
  lines.push(`preview on http://127.0.0.1:${port}/__harness/`);
  return lines;
}

/** Listens on the loopback address; a failure rejects with one line holding only the error code. */
export function listenOn(
  server: {
    once(ev: 'error', cb: (e: Error) => void): unknown;
    off(ev: 'error', cb: (e: Error) => void): unknown;
    listen(port: number, host: string, cb: () => void): unknown;
  },
  port: number,
): Promise<void> {
  return new Promise<void>((ok, no) => {
    const onError = (e: Error): void => {
      const code = (e as { code?: unknown }).code;
      no(new Error(`scripts/preview: cannot listen on 127.0.0.1:${port}: ${typeof code === 'string' ? code : 'error'}`));
    };
    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onError);
      ok();
    });
  });
}

/** The one line printed when the server fails after it listens; it holds only the error code. */
export function serverStoppedLine(e: Error): string {
  const code = (e as { code?: unknown }).code;
  return `scripts/preview: the server stopped: ${typeof code === 'string' ? code : 'error'}`;
}

/** The response the preview serves for one request: reads only, and the lock answered as `preview`. */
export function previewHandle(world: World): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return new Response(JSON.stringify({ refused: 'preview', line: LOCK_PREVIEW }), { status: 405, headers: { 'Content-Type': 'application/json' } });
    }
    if (req.method === 'GET' && new URL(req.url).pathname === '/api/lock') {
      const res = await world.handle(req);
      if (res.status !== 200) return res;
      const text = await res.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return new Response(text, { status: res.status, headers: res.headers });
      }
      if (typeof body !== 'object' || body === null || Array.isArray(body)) return new Response(text, { status: res.status, headers: res.headers });
      return new Response(JSON.stringify({ ...body, answering: 'preview' }), { status: 200, headers: res.headers });
    }
    return (await harnessRoute(req.clone(), world)) ?? (await world.handle(req));
  };
}

async function main(): Promise<void> {
  const args = previewArgs(process.argv.slice(2));
  if ('refusal' in args) {
    console.error(args.refusal);
    process.exit(2);
  }
  const built = await previewDisplay({ ...(args.folder !== undefined ? { folder: args.folder } : {}), now: new Date() });
  if ('refusal' in built) {
    console.error(built.refusal);
    process.exit(1);
  }
  const { port } = args;
  const world = await previewWorld(built.display);
  const handle = previewHandle(world);

  const server = createServer((incoming, out) => {
    const chunks: Buffer[] = [];
    incoming.on('data', (c: Buffer) => chunks.push(c));
    incoming.on('end', () => {
      void (async () => {
        if (!hostAllowed(incoming.headers.host, port)) {
          out.writeHead(421, { 'Content-Type': 'text/plain; charset=utf-8' });
          out.end('Misdirected request');
          return;
        }
        try {
          const req = toRequest(incoming.method ?? 'GET', incoming.url ?? '/', incoming.headers, Buffer.concat(chunks), port);
          const res = await handle(req);
          const headers: Record<string, string | string[]> = {};
          res.headers.forEach((v, k) => {
            if (k !== 'set-cookie') headers[k] = v;
          });
          const cookies = res.headers.getSetCookie();
          if (cookies.length > 0) headers['set-cookie'] = cookies;
          out.writeHead(res.status, headers);
          out.end(Buffer.from(await res.arrayBuffer()));
        } catch {
          fail(out);
        }
      })();
    });
  });

  await listenOn(server, port);
  server.on('error', (e: Error) => {
    console.error(serverStoppedLine(e));
    process.exit(1);
  });
  for (const line of outputLines(built.notes, port)) console.log(line);

  const stop = (): void => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : 'preview failed');
    process.exit(1);
  });
}
