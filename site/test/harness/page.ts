import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { withHeaders } from '../../src/headers.ts';
import type { World } from './world.ts';

const ROOT = resolve(new URL('../../../', import.meta.url).pathname);
const START = 'site/test/fake-authenticator.ts';
const ALLOWED_DIRS = ['site/test/', 'format/'];
/** Today's page and the look's, each with the script line the made-up authenticator goes before. */
const TODAY = { file: 'site/public/index.html', script: '<script type="module" src="/app/main.js"></script>' };
const LOOK = { file: 'site/public/look/index.html', script: '<script type="module" src="/app/look/start.js"></script>' };
const HARNESS_LINE = '<script type="module" src="/__harness/passkey.js"></script>';

const JS = 'text/javascript; charset=utf-8';
const IMPORT_RE = /(?:^|\n)\s*(?:import|export)\b[^'";]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g;

const NAME_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** Words that cannot be an export name; `default` is already exported. */
const RESERVED = new Set(
  'default break case catch class const continue debugger delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static await implements interface package private protected public eval arguments'.split(' '),
);

/** What the browser gets in place of a Node-only module: the names the import asks for exist, calling one throws. */
function nodeStub(names: string[]): string {
  const lines = ["const __harnessNo = () => { throw new Error('Not available in the browser'); };", 'export default __harnessNo;'];
  for (const n of new Set(names)) if (NAME_RE.test(n) && !RESERVED.has(n) && n !== '__harnessNo') lines.push(`export const ${n} = __harnessNo;`);
  return `${lines.join('\n')}\n`;
}

const stubUrl = (names: string[]): string => `/__harness/node-stub.js?names=${names.join(',')}`;

/** Every `node:` import, static, re-export, bare or dynamic, pointed at a stub made from its own names. */
export function stubNodeImports(source: string): string {
  const named = (clause: string): string[] => {
    const inner = /\{([^}]*)\}/.exec(clause)?.[1] ?? '';
    return inner
      .split(',')
      .map((p) => p.trim().split(/\s+as\s+/)[0] ?? '')
      .filter((n) => n !== '');
  };
  return source
    .replace(/(\b(?:import|export)\b)([^'";]*?)(\bfrom\s*)(['"])node:[a-z/_]+\4/g, (_m, kw: string, clause: string, from: string) => `${kw}${clause}${from}'${stubUrl(named(clause))}'`)
    .replace(/(\bimport\s*)(['"])node:[a-z/_]+\2/g, `$1'${stubUrl([])}'`)
    .replace(/(\bimport\s*\(\s*)(['"])node:[a-z/_]+\2/g, `$1'${stubUrl([])}'`);
}

const text = (body: string, type: string, status = 200): Response =>
  withHeaders(new Response(body, { status, headers: { 'Content-Type': type } }));
const notFound = (): Response => text('Not found', 'text/plain; charset=utf-8', 404);

const inAllowedDir = (rel: string): boolean => ALLOWED_DIRS.some((d) => rel.startsWith(d));

/** The made-up authenticator and the relative modules it imports, kept to site/test and format. Worked out per call. */
export function allowedModules(): Set<string> {
  const seen = new Set<string>();
  const walk = (rel: string): void => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const source = readFileSync(join(ROOT, rel), 'utf8');
    for (const m of source.matchAll(IMPORT_RE)) {
      const spec = m[1] ?? m[2];
      if (spec === undefined || !spec.startsWith('.')) continue;
      const next = relative(ROOT, resolve(ROOT, dirname(rel), spec)).split(sep).join('/');
      if (next.startsWith('..') || !inAllowedDir(next)) continue;
      if (!existsSync(join(ROOT, next))) continue;
      walk(next);
    }
  };
  walk(START);
  return seen;
}

function sourceFor(rest: string): Response {
  let rel: string;
  try {
    rel = decodeURIComponent(rest);
  } catch {
    return notFound();
  }
  if (rel === '' || rel.startsWith('/') || rel.includes('\\') || rel.split('/').some((p) => p === '' || p === '.' || p === '..')) return notFound();
  if (!/\.(ts|js)$/.test(rel) || !inAllowedDir(rel)) return notFound();
  if (!allowedModules().has(rel)) return notFound();
  let source = readFileSync(join(ROOT, rel), 'utf8');
  if (rel.endsWith('.ts')) source = stripTypeScriptTypes(source);
  return text(stubNodeImports(source), JS);
}

function pageHtml(world: World): string {
  const { file, script } = world.env.LOOK === 'on' ? LOOK : TODAY;
  const html = readFileSync(join(ROOT, file), 'utf8');
  if (html.split(script).length !== 2) throw new Error(`${file}: the app script line is not there exactly once`);
  return html.replace(script, `${HARNESS_LINE}\n${script}`);
}

/** The harness's own paths, under /__harness/. Anything else is null and goes on to the Worker. */
export async function harnessRoute(req: Request, world: World): Promise<Response | null> {
  const path = new URL(req.url).pathname;
  if (!path.startsWith('/__harness/')) return null;
  if (req.method !== 'GET' && req.method !== 'HEAD') return text('Method not allowed', 'text/plain; charset=utf-8', 405);
  const sub = path.slice('/__harness/'.length);

  if (sub === '') return text(pageHtml(world), 'text/html; charset=utf-8');
  if (sub === 'passkey.js') return text(readFileSync(new URL('./passkey.js', import.meta.url), 'utf8'), JS);
  if (sub === 'node-stub.js') return text(nodeStub((new URL(req.url).searchParams.get('names') ?? '').split(',').filter((n) => n !== '')), JS);
  if (sub === 'key') {
    const body = { jwk: world.key.privateJwk, spki: world.key.spki, hostname: String(world.env.SITE_HOST), origin: `https://${String(world.env.SITE_HOST)}` };
    return text(JSON.stringify(body), 'application/json; charset=utf-8');
  }
  if (sub.startsWith('src/')) return sourceFor(sub.slice('src/'.length));
  return notFound();
}
