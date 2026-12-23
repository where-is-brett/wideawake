import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../format/example-display.ts';
import { sha256Hex } from '../format/hash.ts';
import type { Finding } from '../format/screen.ts';
import { prepareDisplayWrite } from '../format/store-sql.ts';
import type { PreparedWrite } from '../format/store-sql.ts';
import { buildDisplay, buildNotes, type BuildNotes } from './build.ts';
import { folderWasNamed, loadAdapter, projectFolder } from './registry.ts';

export type Source =
  | { kind: 'build'; project: string; now: Date; repo?: string; projectsDir?: string }
  // project: the one named on the command, when one is.
  | { kind: 'file'; path: string; sha256: string; now?: Date; project?: string }
  | { kind: 'example'; now: Date };

export interface Runner {
  (args: string[], env: Record<string, string>): { status: number; stdout: string; stderr: string };
}

export type Plan = { statements: string[]; sha256: string; items: number } & BuildNotes;
// exit 1: refused or differs; exit 2: a bad argument or a source that cannot be read.
export type PlanError = { error: string; exit: 1 | 2; status?: number; findings?: Finding[]; reason?: string; shown?: string };

export interface PushIO {
  out?: (text: string) => void;
  err?: (text: string) => void;
}

const SHA_RE = /^[0-9a-f]{64}$/;
// The project's own copy of the deploy tool, never a global one.
export const deployTool = (): string => join(projectFolder(), 'node_modules', '.bin', 'wrangler');

// Why the site's own check refuses a list: a place in the list and fixed words. The one word of the list's own, the name
// of an unexpected key, is left out; the place it is in stays.
export const fixedReason = (reason: string): string => reason.replace(/^(?:(.+)\.)?[A-Za-z]{1,40}: unexpected key$/, (_all, place?: string) => `${place ?? 'display'}: unexpected key`);

function planned(prepared: PreparedWrite): Plan | PlanError {
  if (!prepared.ok) {
    return { error: `refused: ${prepared.error}`, exit: 1, status: prepared.status, ...(prepared.findings === undefined ? { reason: prepared.error } : { findings: prepared.findings }) };
  }
  return { statements: prepared.statements, sha256: prepared.sha256, items: prepared.display.items.length };
}

export async function planPush(src: Source): Promise<Plan | PlanError> {
  if (src.kind === 'example') {
    const at = src.now.toISOString().replace(/\.\d+Z$/, 'Z');
    const display = { ...exampleDisplay, built: { ...exampleDisplay.built, at } };
    return planned(await prepareDisplayWrite(JSON.stringify(display), src.now.toISOString()));
  }
  if (src.kind === 'file') {
    const wanted = src.sha256.toLowerCase();
    if (!SHA_RE.test(wanted)) return { error: '--sha256 must be 64 hexadecimal characters', exit: 2 };
    let bytes: Buffer;
    try {
      bytes = readFileSync(src.path);
    } catch {
      return { error: `cannot read ${src.path}`, exit: 2 };
    }
    const actual = await sha256Hex(bytes);
    if (actual !== wanted) return { error: `the file's sha256 differs from --sha256 (file is ${actual}); nothing was pushed`, exit: 1 };
    const prepared = await prepareDisplayWrite(bytes.toString('utf8'), (src.now ?? new Date()).toISOString());
    if (folderWasNamed() && src.project !== undefined && prepared.ok && prepared.display.project.id !== src.project) {
      return { error: `wideawake: the file's project id is "${prepared.display.project.id}" and the project named is "${src.project}"; nothing was pushed`, exit: 1 };
    }
    return planned(prepared);
  }
  const loading = loadAdapter(src.project);
  if (loading === undefined) return { error: `unknown project: ${src.project}`, exit: 2 };
  const adapter = await loading;
  const repo = src.repo ?? adapter.defaultRepo;
  if (repo === undefined) return { error: 'wideawake: which repository? Set defaultRepo in the adapter', exit: 2 };
  const built = await buildDisplay({
    project: src.project,
    repo,
    now: src.now,
    projectsDir: src.projectsDir ?? join(homedir(), '.claude', 'projects'),
  });
  if ('findings' in built) return { error: 'refused: display holds an email address or phone number', exit: 1, status: built.status, findings: built.findings };
  if ('error' in built) return { ...built, exit: 1 };
  return { statements: built.prepared.statements, sha256: built.prepared.sha256, items: built.prepared.display.items.length, ...buildNotes(built) };
}

const lastLine = (text: string): string => text.split('\n').map((l) => l.trim()).filter((l) => l !== '').pop() ?? '';

// The real deploy tool, never asked a question.
export const wranglerRunner: Runner = (args, env) => {
  const tool = deployTool();
  if (folderWasNamed() && !existsSync(tool)) return { status: 1, stdout: '', stderr: 'the deploy tool is not installed in this project: npm install --save-dev wrangler' };
  const r = spawnSync(tool, args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10 * 60 * 1000 });
  if (r.error !== undefined) return { status: 1, stdout: '', stderr: (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT' ? 'the deploy tool timed out after 10 minutes' : r.error.message };
  return { status: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
};

const PASS_THROUGH = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE'];

// noted: given what the adapter says beside its list, once the list is pushed; a push that fails gives none.
export async function runPush(src: Source, opts: { database: string; config: string; run: Runner; noted?: (said: string[] | undefined, more?: true) => void } & PushIO): Promise<number> {
  const out = opts.out ?? ((s: string) => void process.stdout.write(s));
  const err = opts.err ?? ((s: string) => void process.stderr.write(s));
  const plan = await planPush(src);
  if ('error' in plan) {
    if (plan.status !== undefined) {
      out(`refused: status ${plan.status}\n`);
      for (const f of plan.findings ?? []) out(`refused: ${f.path} ${f.rule}\n`);
      if (folderWasNamed() && plan.reason !== undefined) out(`refused: ${fixedReason(plan.reason)}\n`);
    } else {
      err(`${plan.error}\n${plan.shown ?? ''}`);
    }
    return plan.exit;
  }
  for (const note of plan.notes ?? []) err(`${note}\n`);
  const file = join(process.env['TMPDIR'] || tmpdir(), `wideawake-push-${randomBytes(8).toString('hex')}.sql`);
  try {
    writeFileSync(file, plan.statements.map((s) => `${s};\n`).join(''), { mode: 0o600, flag: 'wx' });
    const env: Record<string, string> = {
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? homedir(),
      WRANGLER_SEND_METRICS: 'false',
      WRANGLER_LOG_PATH: process.env['WRANGLER_LOG_PATH'] || join(tmpdir(), 'wrangler-logs'),
    };
    if (process.env['TMPDIR']) env['TMPDIR'] = process.env['TMPDIR'];
    // The sandbox reaches the network only through its proxy; the tool needs these to get out. Never printed.
    for (const k of PASS_THROUGH) if (process.env[k]) env[k] = process.env[k]!;
    const r = opts.run(['d1', 'execute', opts.database, '--remote', '--file', file, '--config', opts.config, '--yes'], env);
    if (r.status !== 0) {
      err(`${lastLine(r.stderr) || lastLine(r.stdout) || `the deploy tool stopped with status ${r.status}`}\n`);
      return 1;
    }
  } catch (e) {
    err(`${(e as Error).message}\n`);
    return 1;
  } finally {
    rmSync(file, { force: true });
  }
  out(`pushed ${plan.items} items, sha256 ${plan.sha256}\n`);
  opts.noted?.(plan.said, plan.saidMore);
  return 0;
}
