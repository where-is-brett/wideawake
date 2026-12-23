// The room on the host's own runtime: worker.ts bundled with a test Worker, and `workerd test` run once. It opens no
// port and fetches nothing. The runtime, its bundler and the date it is run as come from the deploy.
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { CASES } from './room-workerd/cases.ts';

const LIMIT_MS = 60_000;

/** The deploy tool brings the runtime and the bundler, so both are the ones a deploy uses. */
const fromDeployTool = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'));
const { build } = fromDeployTool('esbuild') as { build(options: Record<string, unknown>): Promise<unknown> };

const repo = fileURLToPath(new URL('../../', import.meta.url));

/** The one compatibility date of every deploy file. The live adapters' folder may be missing. */
function compatibilityDate(): string {
  const dates = ['examples/adapters', 'adapters'].flatMap((folder) =>
    existsSync(join(repo, folder))
      ? readdirSync(join(repo, folder))
          .map((d) => join(repo, folder, d, 'deploy/wrangler.toml'))
          .filter((file) => existsSync(file))
          .map((file) => /^compatibility_date = "([^"]*)"$/m.exec(readFileSync(file, 'utf8'))?.[1] ?? 'none')
      : [],
  );
  const found = [...new Set(dates)];
  if (found.length !== 1 || found[0] === 'none') throw new Error(`the deploy files do not agree on a compatibility date: ${found.join()}`);
  return found[0]!;
}

const config = (date: string): string => `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [ (name = "main", worker = .main) ],
);

const main :Workerd.Worker = (
  modules = [ (name = "worker.js", esModule = embed "worker.js") ],
  compatibilityDate = "${date}",
  durableObjectNamespaces = [ (className = "Room", uniqueKey = "room", enableSql = true) ],
  durableObjectStorage = (inMemory = void),
  bindings = [ (name = "ROOM", durableObjectNamespace = "Room") ],
);
`;

function binary(): string {
  const path = (fromDeployTool('workerd') as { default: string }).default;
  if (!existsSync(path)) throw new Error('the workerd binary is missing from node_modules');
  return path;
}

/** Each case's name and why it failed, or null. */
async function onTheRuntime(): Promise<Map<string, string | null>> {
  const folder = mkdtempSync(join(tmpdir(), 'room-workerd-'));
  try {
    await build({
      entryPoints: [join(import.meta.dirname, 'room-workerd', 'worker.ts')],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      external: ['cloudflare:workers'],
      outfile: join(folder, 'worker.js'),
      logLevel: 'silent',
    });
    writeFileSync(join(folder, 'config.capnp'), config(compatibilityDate()));
    const { stdout, stderr } = await promisify(execFile)(binary(), ['test', '--verbose', join(folder, 'config.capnp')], { timeout: LIMIT_MS });
    const found = [...`${stdout}\n${stderr}`.matchAll(/CASE (\{.*\})/g)].map((m) => JSON.parse(m[1]!) as { name: string; why: string | null });
    return new Map(found.map((c) => [c.name, c.why]));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

describe("the room on the host's own runtime", () => {
  let results: Map<string, string | null>;
  beforeAll(async () => {
    results = await onTheRuntime();
  }, LIMIT_MS + 10_000);

  it.each([...CASES])('%s', (name) => {
    expect(results.has(name), 'the case did not run').toBe(true);
    expect(results.get(name)).toBeNull();
  });
});
