// The files of the spool that the chat reads. Every session of this Mac can write there, so nothing in them gives a
// right: a line that is not known means off, or nothing.
import { closeSync, constants, fstatSync, openSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { readUpTo } from '../spool.ts';
import { NAME, SESSION } from './copy.ts';

/** A file longer than this is not read. */
export const SETTING_MAX = 16 * 1024;
/** The most cold starts the file can ask for; the desk has its own most. */
const COLD_MAX = 20;

/** `unreadable`: something is there and is no plain file of a size that is read. */
export type Setting = { t: 'text'; text: string } | { t: 'missing' } | { t: 'unreadable' };

export interface Live { models: string[]; efforts: string[]; coldStarts: number }
/** The fixed word the log says. */
export type LiveFault = 'unreadable' | 'not on' | 'line' | 'twice' | 'name' | 'number';
/** `fault` is null where the file is missing, empty or says `off`: nothing is said of those. */
export type LiveSetting = { on: true; live: Live } | { on: false; fault: LiveFault | null };

export interface LeadSession { session: string; folder: string; model: string | null }

/** One reading: no link is followed, and no pipe holds it. */
export function readSetting(path: string, max: number = SETTING_MAX): Setting {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const bytes = fstatSync(fd).isFile() ? readUpTo(fd, max) : null;
    return bytes === null ? { t: 'unreadable' } : { t: 'text', text: bytes.toString('utf8') };
  } catch (error) {
    return { t: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unreadable' };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const linesOf = (text: string): string[] => text.split('\n').filter((line) => line !== '');

export function liveSetting(read: Setting): LiveSetting {
  if (read.t === 'missing') return { on: false, fault: null };
  if (read.t === 'unreadable') return { on: false, fault: 'unreadable' };
  const lines = linesOf(read.text);
  if (lines.length === 0 || (lines.length === 1 && lines[0] === 'off')) return { on: false, fault: null };
  const off = (fault: LiveFault): LiveSetting => ({ on: false, fault });
  const live: Live = { models: [], efforts: [], coldStarts: COLD_MAX };
  const seen = new Set<string>();
  for (const line of lines) {
    const [key, ...rest] = line.split(' ') as [string, ...string[]];
    if (key === 'on' && rest.length === 0) {
      // Nothing to take from it.
    } else if ((key === 'models' || key === 'efforts') && rest.length > 0) {
      if (!rest.every((name) => NAME.test(name))) return off('name');
      live[key] = rest;
    } else if (key === 'cold-starts') {
      const [value] = rest;
      if (rest.length !== 1 || !/^(0|[1-9]\d?)$/.test(value!) || Number(value) > COLD_MAX) return off('number');
      live.coldStarts = Number(value);
    } else return off('line');
    if (seen.has(key)) return off('twice');
    seen.add(key);
  }
  return seen.has('on') ? { on: true, live } : off('not on');
}

export function leadSession(read: Setting): LeadSession | null {
  if (read.t !== 'text') return null;
  const said = new Map<string, string>();
  for (const line of linesOf(read.text)) {
    const at = line.indexOf(' ');
    const key = line.slice(0, at);
    if (at < 0 || said.has(key) || (key !== 'session' && key !== 'folder' && key !== 'model')) return null;
    said.set(key, line.slice(at + 1));
  }
  const session = said.get('session');
  const folder = said.get('folder');
  const model = said.get('model') ?? null;
  if (session === undefined || !SESSION.test(session) || folder === undefined || !isAbsolute(folder)) return null;
  return model !== null && !NAME.test(model) ? null : { session, folder, model };
}

export function keepOutLines(read: Setting): string[] {
  return read.t === 'text' ? read.text.split('\n') : [];
}

/** The one line of a small file of git's; null where there is none. */
function lineOf(file: string): string | null {
  const read = readSetting(file);
  return read.t === 'text' ? read.text.replace(/\n$/, '') : null;
}

/**
 * The real path of `folder`, where it is the repository itself or a git worktree of it; null otherwise. A folder's own
 * `.git` file could say anything, so the repository's entry for that worktree has to name the folder back.
 */
export function repositoryFolder(folder: string, repo: string): string | null {
  const real = realpathSync.native;
  try {
    const at = real(folder);
    const top = real(repo);
    if (at === top) return at;
    const named = /^gitdir: (.+)$/.exec(lineOf(join(at, '.git')) ?? '')?.[1];
    if (named === undefined) return null;
    const entry = real(resolve(at, named));
    if (dirname(entry) !== join(real(join(top, '.git')), 'worktrees')) return null;
    const back = lineOf(join(entry, 'gitdir'));
    return back !== null && real(resolve(entry, back)) === join(at, '.git') ? at : null;
  } catch {
    return null;
  }
}
