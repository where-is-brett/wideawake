// The adapter's reading of one project folder: the core's records at the branch main, read-only.
// It checks the folder, never fetches and never writes; git objects only, by commit id.

import { statSync } from 'node:fs';
import type { Display } from '../../format/display.ts';
import { cleanNote } from './clean.ts';
import { clearEnvFor, cleanEnv, gitTry, refTree, useEnvFor } from './core.ts';
import { mapRecords } from './map.ts';

type Result = { display: Display; notes: string[] } | { refusal: string };

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

// The folder and the top folder git prints are the same folder, by device and inode.
function sameFolder(a: string, b: string): boolean {
  try {
    const x = statSync(a);
    const y = statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

// The folder's whole configuration as `config --list -z` prints it: entries end at NUL, a key ends at the
// first newline, an entry with no newline is a key with no value (which git reads as true).
// A partial clone: extensions.partialclone set at all, or a remote's promisor not clearly false.
const FALSE_VALUES = new Set(['false', 'no', 'off', '0', '']);
function isPartialClone(config: string): boolean {
  return config.split('\0').some((entry) => {
    const nl = entry.indexOf('\n');
    const key = (nl < 0 ? entry : entry.slice(0, nl)).toLowerCase();
    if (key === 'extensions.partialclone') return true;
    // A partial clone filter, with or without a value, makes the remote a promisor remote for git.
    if (/^remote\.(.*\.)?partialclonefilter$/.test(key)) return true;
    if (!/^remote\.(.*\.)?promisor$/.test(key)) return false;
    return nl < 0 || !FALSE_VALUES.has(entry.slice(nl + 1).toLowerCase());
  });
}

export function readFolder(folder: string, now: Date): Result {
  const label = cleanNote(folder);
  const no = (reason: string): { refusal: string } => ({ refusal: `${label}: ${reason}` });

  // 1. The folder exists and is a directory.
  if (!isFolder(folder)) return no('not a folder');

  try {
    useEnvFor(folder, { ...cleanEnv(folder), GIT_NO_LAZY_FETCH: '1' });

    // 2. The folder is the top folder of a repository.
    const top = gitTry(folder, 'rev-parse', '--show-toplevel');
    if (top === null || !sameFolder(folder, top.replace(/\n$/, ''))) return no('not the top folder of a git repository');

    // 3. A partial clone is refused.
    const config = gitTry(folder, 'config', '--list', '-z');
    if (config === null) return no('main cannot be read');
    if (isPartialClone(config)) return no('a partial clone; its records may not all be here');

    // 4. The commit of refs/heads/main, once.
    const found = gitTry(folder, 'rev-parse', '--verify', '--end-of-options', 'refs/heads/main^{commit}');
    if (found === null) return no('no branch main');
    const commit = found.trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) return no("main's commit is not 40 characters; the display takes a SHA-1 commit");

    // 5 to 7. The core's tree at that commit, mapped.
    const mapped = mapRecords(refTree(folder, commit), { commit, at: now.toISOString() });
    if ('refusal' in mapped) return no(mapped.refusal);
    return mapped;
  } catch {
    return no('main cannot be read');
  } finally {
    clearEnvFor(folder);
  }
}
