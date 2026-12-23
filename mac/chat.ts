import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ID_RE, TIME_RE } from '../format/display.ts';
import { Refused } from './shown.ts';
import { makeFolder, writeSpool } from './spool.ts';
import { screenText } from '../format/screen.ts';

export const MESSAGE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const SESSION_ID_RE = /^(local_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHAPE = 'inbox.json is not in the expected shape';
const MAX_INBOX_BYTES = 1048576;
const PICKED_KEPT = 1000;

export interface InboxMessage { id: string; item: string; text: string; at: string }

export function outboxName(now: Date, kind: 'reply' | 'settle' | 'receipt'): string {
  return `${String(now.getTime()).padStart(13, '0')}-${randomBytes(4).toString('hex')}-${kind}.json`;
}

// Reads a plain file without following a link; undefined when it is absent.
function readPlain(path: string, max: number): string | undefined {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new Error(`${path} is a link or cannot be read`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > max) throw new Error(`${path} is not a plain file within its size`);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function notLink(path: string, what: string): void {
  let st;
  try {
    st = lstatSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw e;
  }
  if (st.isSymbolicLink()) throw new Error(`${what} is a link`);
}

function outboxDir(spool: string): string {
  const dir = join(spool, 'outbox');
  notLink(dir, 'outbox');
  makeFolder(dir, 0o700);
  if (!lstatSync(dir).isDirectory()) throw new Error('outbox is not a folder');
  return dir;
}

function failure(e: unknown): { error: string } {
  if (e instanceof Refused) throw e;
  return { error: (e as Error).message };
}

export function readInbox(spool: string): InboxMessage[] | { error: string } {
  let text: string | undefined;
  try {
    text = readPlain(join(spool, 'inbox.json'), MAX_INBOX_BYTES);
  } catch (e) {
    return failure(e);
  }
  if (text === undefined) return [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: SHAPE };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return { error: SHAPE };
  const list = (data as Record<string, unknown>)['messages'];
  if (!Array.isArray(list) || list.length > 200) return { error: SHAPE };
  const out: InboxMessage[] = [];
  for (const m of list) {
    if (typeof m !== 'object' || m === null || Array.isArray(m)) return { error: SHAPE };
    const { id, item, text: body, at } = m as Record<string, unknown>;
    if (typeof id !== 'string' || !MESSAGE_ID_RE.test(id)) return { error: SHAPE };
    if (typeof item !== 'string' || !ID_RE.test(item)) return { error: SHAPE };
    if (typeof body !== 'string' || body.length > 2000) return { error: SHAPE };
    if (typeof at !== 'string' || !TIME_RE.test(at)) return { error: SHAPE };
    out.push({ id, item, text: body, at });
  }
  return out;
}

function readPicked(spool: string): string[] {
  const text = readPlain(join(spool, 'picked.json'), MAX_INBOX_BYTES);
  if (text === undefined) return [];
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && MESSAGE_ID_RE.test(x)) : [];
  } catch {
    return [];
  }
}

// Throws when the inbox is misshapen or a file cannot be written; the caller reports it.
export function pickUp(spool: string, now: Date): { shown: InboxMessage[]; receipt: string | null } {
  const inbox = readInbox(spool);
  if ('error' in inbox) throw new Error(inbox.error);
  const picked = readPicked(spool);
  const seen = new Set(picked);
  const shown = inbox.filter((m, i) => !seen.has(m.id) && inbox.findIndex((x) => x.id === m.id) === i);
  if (shown.length === 0) return { shown, receipt: null };
  const dir = outboxDir(spool);
  const name = outboxName(now, 'receipt');
  notLink(join(spool, 'picked.json'), 'picked.json');
  writeSpool(join(dir, name), JSON.stringify({ ids: shown.map((m) => m.id) }));
  writeSpool(join(spool, 'picked.json'), JSON.stringify([...picked, ...shown.map((m) => m.id)].slice(-PICKED_KEPT)));
  return { shown, receipt: join(dir, name) };
}

export function writeReply(spool: string, item: string, text: string, now: Date): { path: string } | { refused: 'email' | 'phone' } | { error: string } {
  if (!ID_RE.test(item)) return { error: 'item is not an id' };
  const length = [...text].length;
  if (length < 1 || length > 4000 || text.trim() === '' || text.length > 4000) return { error: 'text must be 1 to 4000 characters' };
  const rule = screenText(text);
  if (rule) return { refused: rule };
  try {
    const path = join(outboxDir(spool), outboxName(now, 'reply'));
    writeSpool(path, JSON.stringify({ item, text }));
    return { path };
  } catch (e) {
    return failure(e);
  }
}

export function writeSettle(spool: string, item: string, now: Date): { path: string } | { error: string } {
  if (!ID_RE.test(item)) return { error: 'item is not an id' };
  try {
    const path = join(outboxDir(spool), outboxName(now, 'settle'));
    writeSpool(path, JSON.stringify({ item }));
    return { path };
  } catch (e) {
    return failure(e);
  }
}

// The lead's name: one to four words of letters, digits and hyphen (a word does not begin with a hyphen), one
// space between words. The wake also holds it to 1 to 40 characters, which writeLead checks.
export const LEAD_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9-]*(?: [A-Za-z0-9][A-Za-z0-9-]*){0,3}$/;

export function writeLead(spool: string, name: string, opts: { chat?: number; tap?: number; cap?: number } = {}): { path: string } | { error: string } {
  if (name.length < 1 || name.length > 40 || !LEAD_NAME_RE.test(name)) return { error: 'lead name is not in the expected shape' };
  const { chat, tap, cap } = opts;
  if (chat !== undefined && !(Number.isInteger(chat) && chat >= 0 && chat <= 3600)) return { error: 'lead chat is not a whole number from 0 to 3600' };
  if (tap !== undefined && !(Number.isInteger(tap) && tap >= 0 && tap <= 3600)) return { error: 'lead tap is not a whole number from 0 to 3600' };
  if (cap !== undefined && !(Number.isInteger(cap) && cap >= 0 && cap <= 86400)) return { error: 'lead cap is not a whole number from 0 to 86400' };
  try {
    const path = join(spool, 'lead');
    notLink(path, 'the lead file');
    writeSpool(path, `name=${name}\n${chat === undefined ? '' : `chat=${chat}\n`}${tap === undefined ? '' : `tap=${tap}\n`}${cap === undefined ? '' : `cap=${cap}\n`}`);
    return { path };
  } catch (e) {
    return failure(e);
  }
}
