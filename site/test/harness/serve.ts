import { globSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { macRoute } from './mac-side.ts';
import type { MacPlug } from './mac-side.ts';
import { harnessRoute } from './page.ts';
import { makeWorld } from './world.ts';
import type { Answering } from './world.ts';

/** The only Host the harness answers: the loopback address and its own port. Anything else is a rebinding try. */
export function hostAllowed(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}`;
}

/** The one file a `--plug` pattern may match; none or several is a refusal in one line. */
export function onePlug(matches: string[]): string {
  if (matches.length !== 1) throw new Error(`--plug must match exactly one file, found ${matches.length}`);
  return matches[0]!;
}

interface Out {
  headersSent: boolean;
  destroy(): void;
  writeHead(status: number, headers: Record<string, string>): void;
  end(body: string): void;
}

/** A failure while answering: a plain 500 if nothing has gone out yet, otherwise the connection is cut. */
export function fail(out: Out): void {
  if (out.headersSent) {
    out.destroy();
    return;
  }
  out.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
  out.end('Harness error');
}

/** An incoming request as a `Request` on the loopback host; headers (Origin included) go through unchanged. */
export function toRequest(method: string, path: string, headers: IncomingHttpHeaders, body: Uint8Array | null, port: number): Request {
  const h = new Headers();
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined || k === 'host') continue;
    h.set(k, Array.isArray(v) ? v.join(', ') : v);
  }
  const hasBody = method !== 'GET' && method !== 'HEAD' && body !== null && body.length > 0;
  return new Request(`http://127.0.0.1:${port}${path}`, { method, headers: h, ...(hasBody ? { body: new Uint8Array(body) } : {}) });
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/** Loads the plug module and keeps every function the control actions use. */
export async function loadPlug(path: string | undefined): Promise<MacPlug | undefined> {
  if (path === undefined) return undefined;
  // A glob is allowed, so a launch entry can name the plug without naming a project.
  const found = onePlug(globSync(path));
  const mod = (await import(pathToFileURL(resolve(found)).href)) as { pickUp?: MacPlug['pickUp']; landed?: MacPlug['landed']; retired?: MacPlug['retired']; stop?: MacPlug['stop'] };
  if (typeof mod.pickUp !== 'function' || typeof mod.landed !== 'function') throw new Error('the plug must export pickUp and landed');
  return { pickUp: mod.pickUp, landed: mod.landed, ...(typeof mod.retired === 'function' ? { retired: mod.retired } : {}), ...(typeof mod.stop === 'function' ? { stop: mod.stop } : {}) };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const port = Number(flag(args, '--port') ?? '8787');
  const answeringArg = flag(args, '--answering') ?? 'on';
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('bad --port');
  if (answeringArg !== 'on' && answeringArg !== 'off' && answeringArg !== 'register') throw new Error('--answering must be on, off or register');
  const lookArg = flag(args, '--look') ?? 'off';
  if (lookArg !== 'on' && lookArg !== 'off') throw new Error('--look must be on or off');
  const plug = await loadPlug(flag(args, '--plug'));
  const world = await makeWorld({ answering: answeringArg as Answering, ...(lookArg === 'on' ? { look: true as const } : {}) });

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
          const res = (await macRoute(req.clone(), world, plug)) ?? (await harnessRoute(req.clone(), world)) ?? (await world.handle(req));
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

  await new Promise<void>((ok) => server.listen(port, '127.0.0.1', ok));
  console.log(`harness on http://127.0.0.1:${port}/__harness/`);

  const stop = (): void => {
    try {
      plug?.stop?.();
    } catch {
      // Nothing to show: the folder holds made-up data only.
    }
    server.close(() => process.exit(0));
    server.closeAllConnections();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (import.meta.main) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : 'harness failed');
    process.exit(1);
  });
}
