// Small made-up repositories for tests, under the temporary folder.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

const GIT = '/usr/bin/git';

export const NAME = 'Sample Maker';
export const EMAIL = 'maker@example.com';
export const DAY = '2026-01-05T00:00:00+0000';

const made = new Set<string>();

export const scratch = (): string => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-test-'));
  made.add(folder);
  return folder;
};

// The folders that scratch() made here, and no other.
export function removeScratch(): void {
  for (const folder of made) {
    try {
      fs.rmSync(folder, { recursive: true, force: true });
    } catch {
      // A folder that cannot be removed stays: it is no fault of the test.
    }
  }
  made.clear();
}

afterAll(removeScratch);

export const sha256 = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');

export type Who = { name?: string; email?: string; date?: string; committerEmail?: string; committerDate?: string };

export function git(cwd: string, args: string[], who: Who = {}, input?: string | Buffer): string {
  return execFileSync(GIT, args, {
    cwd,
    input,
    encoding: 'utf8',
    env: {
      PATH: '/usr/bin:/bin',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: who.name ?? NAME,
      GIT_AUTHOR_EMAIL: who.email ?? EMAIL,
      GIT_AUTHOR_DATE: who.date ?? DAY,
      GIT_COMMITTER_NAME: who.name ?? NAME,
      GIT_COMMITTER_EMAIL: who.committerEmail ?? who.email ?? EMAIL,
      GIT_COMMITTER_DATE: who.committerDate ?? who.date ?? DAY,
    },
  });
}

export function write(root: string, files: Record<string, string | Buffer | null>): void {
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(root, name);
    if (content === null) {
      fs.rmSync(full);
      continue;
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

export function commit(
  clone: string,
  files: Record<string, string | Buffer | null>,
  message = 'Add a page',
  who: Who = {},
): string {
  write(clone, files);
  git(clone, ['add', '--all']);
  git(clone, ['commit', '-q', '--allow-empty', '--cleanup=verbatim', '-m', message], who);
  return git(clone, ['rev-parse', 'HEAD']).trim();
}
