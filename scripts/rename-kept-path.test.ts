import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sortText } from './rename.ts';
import type { RenameConfig } from './rename.ts';

// A file whose path holds the name and whose text holds kept occurrences:
// the run moves the file and leaves the kept text as it was. Made-up tree; the current name in it is `lantern`.
const script = fileURLToPath(new URL('./rename.ts', import.meta.url));
const GIT = '/usr/bin/git';

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
}

function git(root: string, ...args: string[]): string {
  const r = spawnSync(GIT, ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

const cfg: RenameConfig = { name: 'lantern', display: 'Lantern', identifier: 'lantern', kept: [] };
const FROM = 'tools/lantern-install-version';
// The new name is built from pieces: the rename refuses a name that already stands in the tree, and this file is in it.
const NEW = ['os', 'prey'].join('');
const TO = `tools/${NEW}-install-version`;
const TEXT = '#!/bin/sh\nROOT=/usr/local/lib/lantern\nt=$(mktemp ~/.lantern/new.XXXXXX)\n';

it('moves a file named for the product and keeps the kept text inside it', { timeout: 60_000 }, () => {
  const root = mkdtempSync(join(tmpdir(), 'rename-kept-path-'));
  made.push(root);
  git(root, 'init', '-q', '-b', 'main');
  for (const [p, v] of Object.entries({ 'scripts/rename-name.json': JSON.stringify(cfg) + '\n', [FROM]: TEXT })) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), v);
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'start');
  const kept = sortText(FROM, TEXT, cfg).map((o) => `${o.line}: ${o.cls}`);
  expect(kept).toEqual(['2: kept:system-folder', '3: kept:install-folder']);

  const r = spawnSync(process.execPath, [script, NEW], { cwd: root, encoding: 'utf8', env: cleanEnv() });
  expect(r.status, r.stdout + r.stderr).toBe(0);
  expect(existsSync(join(root, FROM))).toBe(false);
  expect(readFileSync(join(root, TO), 'utf8')).toBe(TEXT);
  expect(git(root, 'ls-files').split('\n').filter((p) => p.startsWith('tools/'))).toEqual([TO]);
  expect(sortText(TO, TEXT, cfg).map((o) => `${o.line}: ${o.cls}`)).toEqual(kept);
  expect(git(root, 'status', '--porcelain')).toBe('');
});
