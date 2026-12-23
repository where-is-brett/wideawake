// What this file proves of LOOK off: today's two pages name no file of a look; the wrapper and the Worker hand every
// request on unchanged; the state is the same; and main.js calls `load` with one argument (look-seam.test.ts holds what
// `load` then draws).
// What it does not prove: that the files themselves are unchanged.
// Made-up values only.
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import worker from '../src/index.ts';
import { lookAssets } from '../src/look-assets.ts';
import { d1Store } from '../src/store.ts';
import { HOST, P, idOf, makeChains, put } from './answer-chains.ts';
import { answersD1 } from './answers-d1.ts';
import { signedInit } from './lock-sign.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, TEAM, makeTeam } from './tokens.ts';

const ORIGIN = `https://${HOST}`;
/** Everything that is not exactly `on`. */
const OFF: [string, Record<string, unknown>][] = [
  ['missing', {}],
  ["'off'", { LOOK: 'off' }],
  ["'ON'", { LOOK: 'ON' }],
  ["'true'", { LOOK: 'true' }],
  ["'on '", { LOOK: 'on ' }],
  ["'1'", { LOOK: '1' }],
];

const PUBLIC = new URL('../public/', import.meta.url).pathname;
const textOf = (path: string): string => readFileSync(join(PUBLIC, path), 'utf8');
/** Comments out, so that a type's `import('…')` in a doc comment is not taken for a file the page loads. */
const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** What one file makes the browser ask for, as written in it. */
function refsOf(path: string): string[] {
  const all = (source: string, re: RegExp): string[] => [...source.matchAll(re)].map((m) => m.slice(1).find((g) => g !== undefined)!);
  if (path.endsWith('.html')) return all(textOf(path), /\b(?:href|src)="([^"]*)"/g);
  if (path.endsWith('.js')) {
    const source = code(textOf(path));
    const literal = all(source, /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g);
    // A dynamic import of anything but a written path could load a file this reader would not see.
    expect(literal.length, `${path}: dynamic imports`).toBe((source.match(/\bimport\s*\(/g) ?? []).length);
    return [...all(source, /(?:^|\n)\s*(?:import|export)\b[^'";]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g), ...literal];
  }
  if (path.endsWith('.css')) {
    const source = textOf(path).replace(/\/\*[\s\S]*?\*\//g, '');
    return all(source, /url\(\s*['"]?([^'")]+)['"]?\s*\)|@import\s+['"]([^'"]+)['"]/g);
  }
  return [];
}

/** Every file reached from today's two pages, as the paths a browser would ask for. */
function walk(): string[] {
  const seen = new Set<string>();
  const visit = (path: string): void => {
    for (const ref of refsOf(path)) {
      const next = posix.resolve(posix.dirname(path), ref);
      if (seen.has(next)) continue;
      seen.add(next);
      // A file that is named and not there fails here.
      readFileSync(join(PUBLIC, next));
      visit(next);
    }
  };
  visit('/index.html');
  visit('/list/index.html');
  return [...seen].sort();
}

const team = makeTeam();
const tokenOf = async (): Promise<string> =>
  (await team).sign({ iss: `https://${TEAM}`, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: 60_000_000_000 });

type Form = 'single' | 'list';
/** The made-up settings of one site form: the single one, or the list with the one project in it. */
const envOf = (answerKey: string, form: Form = 'single'): Record<string, unknown> => ({
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  ACCESS_AUD_MAC: AUD_MAC,
  READERS: 'owner=owner@example.test;sam=sam@example.test',
  MAC_ROUTES: 'on',
  CHAT: 'on',
  SITE_HOST: HOST,
  ANSWERS: 'on',
  ...(form === 'single'
    ? { PROJECT: P, MAC_KEY_ID: KEY_ID, ANSWER_KEY: answerKey }
    : { PROJECTS: JSON.stringify([{ id: P, readers: ['owner'], macKeyId: KEY_ID, answerKey }]) }),
});

beforeAll(async () => {
  const tm = await team;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: unknown) => {
    if (String(input).includes('/cdn-cgi/access/certs')) return Response.json(tm.jwks);
    throw new Error('unexpected fetch');
  });
});
afterAll(() => {
  vi.restoreAllMocks();
});

/** A page path asked of the Worker's own default export, and every request its assets were then given. */
async function throughWorker(look: Record<string, unknown>, path: string, form: Form = 'single') {
  const chains = await makeChains();
  const seen: Request[] = [];
  const env = {
    DB: answersD1().db,
    ASSETS: {
      fetch: async (r: Request) => {
        seen.push(r);
        return new Response('page');
      },
    },
    ...envOf(chains.answerKeyText(), form),
    ...look,
  };
  const req = new Request(ORIGIN + path, { headers: { 'Cf-Access-Jwt-Assertion': await tokenOf() } });
  const res = await worker.fetch(req, env as never, {});
  return { req, res, seen };
}

describe('1. the same files are asked for and served', () => {
  it('the walk finds the files of both pages', () => {
    const files = walk();
    for (const known of [
      '/app.css',
      '/app/main.js',
      '/app/list.js',
      '/app/router.js',
      '/app/lock.js',
      '/app/warning.svg',
      '/app/slots/card.css',
      '/app/slots/switch.css',
      '/app/slots/undo.js',
      '/manifest.webmanifest',
      '/icon-180.png',
    ]) {
      expect(files, known).toContain(known);
    }
  });

  it('none of them is a file of a look', () => {
    expect(walk().filter((p) => /^\/(look|app\/look|app\/themes)\//.test(p))).toEqual([]);
  });

  for (const [name, look] of OFF) {
    it(`LOOK ${name}: each is handed to the assets as the very same request`, async () => {
      const seen: Request[] = [];
      const wrapped = lookAssets(
        {
          fetch: async (r: Request) => {
            seen.push(r);
            return new Response('page');
          },
        },
        look,
      );
      for (const path of ['/', '/list/', ...walk()]) {
        seen.length = 0;
        const req = new Request(ORIGIN + path);
        await wrapped.fetch(req);
        expect(seen.length, path).toBe(1);
        expect(seen[0], path).toBe(req);
      }
    });

    it(`LOOK ${name}: the Worker hands each of them on as it came`, async () => {
      for (const path of ['/', ...walk()]) {
        const { req, res, seen } = await throughWorker(look, path);
        expect(res.status, path).toBe(200);
        expect(seen.length, path).toBe(1);
        expect(seen[0], path).toBe(req);
      }
    });

    it(`LOOK ${name}: in the list form the Worker asks for today's list at the root, and for today's page at a project`, async () => {
      for (const [path, served] of [['/', '/list/'], [`/p/${P}/`, '/']] as const) {
        const { res, seen } = await throughWorker(look, path, 'list');
        expect(res.status, path).toBe(200);
        expect(seen.map((r) => new URL(r.url).pathname), path).toEqual([served]);
      }
    });
  }

  // The control: the cases above can tell off from on.
  it("LOOK 'on': the Worker asks its assets for the look's page in place of the root", async () => {
    const { res, seen } = await throughWorker({ LOOK: 'on' }, '/');
    expect(res.status).toBe(200);
    expect(seen.map((r) => new URL(r.url).pathname)).toEqual(['/look/']);
  });
});

describe('2. the state is the same', () => {
  const NOW = Date.parse('2026-12-03T10:05:00Z');
  /** Time text of a certificate: whole seconds. */
  const certTime = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

  beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  for (const [name, look] of [...OFF, ["'on'", { LOOK: 'on' }] as [string, Record<string, unknown>]]) {
    it(`LOOK ${name}: GET /api/state has the same keys and body as without LOOK`, async () => {
      const chains = await makeChains();
      const t = answersD1();
      const { row, sessionKey } = await chains.onSession(idOf(1), { from: certTime(NOW - 60_000), until: certTime(NOW + 3_600_000) });
      put(t.raw, 'sessions', row);
      const at = new Date(NOW).toISOString();
      const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplayV2), at);
      if (!prepared.ok) throw new Error(prepared.error);
      await d1Store(t.db).replaceDisplay(prepared, at);
      const base = { DB: t.db, ASSETS: { fetch: async () => new Response('page') }, ...envOf(chains.answerKeyText()) };

      const state = async (env: Record<string, unknown>) => {
        const init = await signedInit(sessionKey, row.id, 'GET', '/api/state');
        const headers = new Headers(init.headers);
        headers.set('Cf-Access-Jwt-Assertion', await tokenOf());
        const res = await worker.fetch(new Request(ORIGIN + '/api/state', { headers }), env as never, {});
        expect(res.status).toBe(200);
        return (await res.json()) as { me: unknown; display: { project: unknown } };
      };

      const without = await state(base);
      expect(without.me).toEqual({ label: 'owner', owner: true });
      expect(without.display.project).toEqual(exampleDisplayV2.project);
      const withLook = await state({ ...base, ...look });
      expect(Object.keys(withLook)).toEqual(Object.keys(without));
      expect(withLook).toEqual(without);
    });
  }
});

describe("3. today's start is the same call", () => {
  it('main.js still calls load with one argument', () => {
    const source = code(textOf('/app/main.js'));
    const calls = [...source.matchAll(/\bload\s*\(/g)];
    expect(calls.length).toBe(1);
    // The arguments: from the call's bracket to the one that closes it, split at the commas that are not inside another.
    let depth = 1;
    let args = 1;
    let i = calls[0]!.index + calls[0]![0].length;
    for (; i < source.length && depth > 0; i++) {
      const c = source[i]!;
      if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) depth--;
      else if (c === ',' && depth === 1) args++;
    }
    expect(depth).toBe(0);
    expect(source.slice(calls[0]!.index, i)).toBe('load((url, init) => pageFetch(url, init))');
    expect(args).toBe(1);
  });
});
