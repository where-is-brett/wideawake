// Helpers for the version tests. Defines functions only; nothing runs on load.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DEV_TOOLS } from './dev-tools.mjs';

export function gitIn(dir, ...args) {
  return execFileSync(
    '/usr/bin/git',
    ['-c', 'user.name=Marlo', '-c', 'user.email=marlo', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args],
    {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...DEV_TOOLS },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

// files: path -> text, or { text, mode }.
export function writeTree(dir, files) {
  for (const [rel, value] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const spec = typeof value === 'string' ? { text: value } : value;
    fs.writeFileSync(file, spec.text);
    if (spec.mode !== undefined) fs.chmodSync(file, spec.mode);
  }
}

export function makeRepo(dir, files, tag) {
  writeTree(dir, files);
  gitIn(dir, 'init');
  gitIn(dir, 'add', '.');
  gitIn(dir, 'commit', '-m', 'first');
  if (tag) gitIn(dir, 'tag', tag);
}

export function sha(text) {
  return createHash('sha256').update(text).digest('hex');
}
