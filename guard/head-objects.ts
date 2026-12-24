// Holds a commit and everything in it against its hashes. git does not check every object it writes out, so a file
// or a folder changed where it lies would reach a checkout under a signed commit's name.
import { createHash, randomBytes } from 'node:crypto';

/** One git command with its output as bytes. `outBytes` says how much output there is room to be made for. */
export type Git = (args: string[], input?: string, outBytes?: number) => Buffer;

/** Objects read together take at most this; one that is larger is read alone. */
const PART = 8 * 1024 * 1024;
/** An object that claims more is bad, and is not read: no file this large is taken by the remote. */
export const MAX_OBJECT = 128 * 1024 * 1024;
/** More than the line git puts before an object, or gives for one. */
const LINE = 100;
/** Room for what git says besides: a runner's limit counts that together with the output. */
const SPARE = 64 * 1024;
/** Control characters, and those that reorder text, part lines or cannot be seen. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

type Type = 'commit' | 'tree' | 'blob';
/** A place in the commit that lists an object. The commit and its top folder have no path. */
type Place = { id: string; type: Type; path: Buffer; mode: number };
/** A file or a link that a checkout of the commit must hold, with its mode as the folder lists it. */
export type HeadFile = { path: Buffer; id: string; mode: number };
/** An object that matches its hash. A file's content is not kept, but for an attributes file. */
export type Checked = { type: string; content?: Buffer };
/** Gets the content of each file that matches its hash; it is good for the length of the call. */
type TakeFile = (id: string, content: Buffer) => void;

const NONE = Buffer.alloc(0);
const SLASH = Buffer.of(0x2f);

/** A file name is any bytes, and must not be able to write lines of its own into a terminal. */
export function shown(path: Buffer): string {
  const text = path.toString('utf8');
  if (Buffer.from(text).equals(path) && text.search(UNSEEN) < 0) return text;
  // JSON leaves some of them as they are.
  return JSON.stringify(text).replace(UNSEEN, (c) =>
    Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`).join(''),
  );
}

/** Whether git reads attributes from what the head lists there, a link as well. */
export const isAttributes = (path: Buffer): boolean => /(^|\/)\.gitattributes$/.test(path.toString('latin1'));

const nameOf = (p: Place): string => (p.type === 'commit' ? 'the commit' : p.path.length === 0 ? 'the top folder' : shown(p.path));

/** What git says an object is, from the object's own header: the size may be any claim. */
type Told = { id: string; type: string; size: string };

/**
 * git that gave no exit status, and not for too much output, has said nothing about an object: asked for one alone,
 * that is thrown on, so that it is not told as a hash that does not match.
 */
function noAnswer(error: unknown, asked: number): void {
  const { status, code } = error as { status?: unknown; code?: unknown };
  if (asked === 1 && typeof status !== 'number' && code !== 'ENOBUFS') throw error;
}

/**
 * What `--batch-check` says of `ids`: one line for each, in the order asked; a missing one is left out. Null when the
 * call fails or its output is anything else.
 */
function told(git: Git, ids: string[]): Told[] | null {
  let lines: string[];
  try {
    lines = git(['cat-file', '--batch-check'], `${ids.join('\n')}\n`, ids.length * LINE + SPARE).toString('latin1').split('\n');
  } catch (e) {
    noAnswer(e, ids.length);
    return null;
  }
  if (lines.pop() !== '' || lines.length !== ids.length) return null;
  const found: Told[] = [];
  for (const [i, line] of lines.entries()) {
    const id = ids[i]!;
    if (line === `${id} missing`) continue;
    const m = /^([0-9a-f]{40}) (blob|tree|commit|tag) (\d+)$/.exec(line);
    if (m === null || m[1] !== id) return null;
    found.push({ id, type: m[2]!, size: m[3]! });
  }
  return found;
}

/**
 * The contents of the objects of a part, or null. git writes the size an object claims and then whatever inflates, so
 * the output is taken only when it is exactly what was announced: for each its line, that many bytes and a newline,
 * and nothing after the last. Each line begins with a word made for this call, which no file can hold since it did not
 * exist when the file was written, so what a file holds is never taken for one of git's lines.
 */
function contents(git: Git, part: Told[]): Buffer[] | null {
  const mark = randomBytes(16).toString('hex');
  let out: Buffer;
  try {
    const bytes = part.reduce((sum, o) => sum + Number(o.size), 0);
    const format = `--batch=${mark} %(objectname) %(objecttype) %(objectsize)`;
    out = git(['cat-file', format], part.map((o) => `${o.id}\n`).join(''), bytes + part.length * LINE + SPARE);
  } catch (e) {
    noAnswer(e, part.length);
    return null;
  }
  const found: Buffer[] = [];
  let at = 0;
  for (const { id, type, size } of part) {
    const line = Buffer.from(`${mark} ${id} ${type} ${size}\n`);
    if (!out.subarray(at, at + line.length).equals(line)) return null;
    at += line.length;
    const end = at + Number(size);
    if (out[end] !== 0x0a) return null;
    found.push(out.subarray(at, end));
    at = end + 1;
  }
  return at === out.length ? found : null;
}

/** Puts those of the objects that match their hash into `sound`. */
function keep(part: Told[], found: Buffer[], sound: Map<string, Checked>, take?: TakeFile): void {
  for (const [i, { id, type }] of part.entries()) {
    const content = found[i]!;
    const hash = createHash('sha1').update(`${type} ${content.length}\0`).update(content).digest('hex');
    if (hash !== id) continue;
    // A copy, so that a folder does not hold the whole part it came in.
    sound.set(id, { type, content: type === 'blob' ? undefined : Buffer.from(content) });
    if (type === 'blob') take?.(id, content);
  }
}

/** `told` of each id alone, up to the first that gives nothing. */
function toldSingly(git: Git, ids: string[]): Told[] {
  const found: Told[] = [];
  for (const id of ids) {
    const one = told(git, [id])?.[0];
    if (one === undefined) break;
    found.push(one);
  }
  return found;
}

/**
 * Reads the objects, in the order the walk names them, and puts those that match their hash into `sound`. The first
 * that does not settles the answer, so nothing behind it is asked for: every one before it has been read, so the walk
 * names the same place, and a repository made to answer slowly is not asked over and over. `big` gets the one that was
 * not read because git says it claims too much.
 */
function read(git: Git, ids: string[], sound: Map<string, Checked>, take?: TakeFile, big?: Set<string>): void {
  if (ids.length === 0) return;
  // When the lot cannot be read, each is asked alone, so that the one at fault is found.
  const all = told(git, ids) ?? toldSingly(git, ids);
  const parts: { objects: Told[]; bytes: number }[] = [];
  for (const [i, object] of all.entries()) {
    const bytes = Number(object.size);
    // One that is missing is not in the list; one that claims too much is not read.
    if (object.id !== ids[i]) break;
    if (bytes > MAX_OBJECT) {
      big?.add(object.id);
      break;
    }
    const last = parts.at(-1);
    if (last !== undefined && last.bytes + bytes <= PART) {
      last.objects.push(object);
      last.bytes += bytes;
    } else parts.push({ objects: [object], bytes });
  }
  for (const { objects } of parts) {
    const found = contents(git, objects);
    if (found !== null) keep(objects, found, sound, take);
    else if (objects.length > 1) {
      for (const object of objects) {
        const one = contents(git, [object]);
        if (one !== null) keep([object], one, sound, take);
        if (!sound.has(object.id)) return;
      }
    }
    if (objects.some((o) => !sound.has(o.id))) return;
  }
}

/** Reads files again, each once, held against its hash as in the walk. It ends at the first that does not match. */
export function readFiles(git: Git, ids: string[], take: TakeFile): void {
  read(git, ids, new Map(), take);
}

/** The entries of a folder, read from its own bytes: `<mode> <name>\0<20 bytes>`; null when they do not parse. */
function entries(tree: Buffer, under: Buffer): Place[] | null {
  const found: Place[] = [];
  for (let at = 0; at < tree.length; ) {
    const space = tree.indexOf(' ', at);
    const nul = space < 0 ? -1 : tree.indexOf(0, space + 1);
    if (nul < 0 || nul === space + 1 || nul + 21 > tree.length) return null;
    const digits = tree.toString('latin1', at, space);
    if (!/^[0-7]+$/.test(digits)) return null;
    const mode = parseInt(digits, 8);
    const kind = mode & 0o170000;
    const name = tree.subarray(space + 1, nul);
    const path = under.length === 0 ? name : Buffer.concat([under, SLASH, name]);
    // A submodule's commit belongs to another repository.
    if (kind !== 0o160000) found.push({ id: tree.toString('hex', nul + 1, nul + 21), type: kind === 0o040000 ? 'tree' : 'blob', path, mode });
    at = nul + 21;
  }
  return found;
}

/** `tooBig`: git says the object there claims over `MAX_OBJECT`. That is its own header, which may be forged. */
export type BadHead = { bad: string; tooBig?: true };

/**
 * What a checkout of the commit `head` must hold, or the first thing in it that does not match its own hash: `the
 * commit`, `the top folder`, or the path as git lists it. The walk goes by the bytes that were just checked, never by
 * git's own reading of them, level by level, and asks for each object once. A folder that is listed at two places is
 * walked at both, since its files must stand at both. `sound` gets every object that was checked: with the content of
 * the commit, its folders and its attributes files, which is all that git needs to tell the head's attributes.
 */
export function headFiles(git: Git, head: string, sound = new Map<string, Checked>()): BadHead | { files: HeadFile[] } {
  const asked = new Set<string>();
  const big = new Set<string>();
  const files: HeadFile[] = [];
  let level: Place[] = [{ id: head, type: 'commit', path: NONE, mode: 0 }];
  while (level.length > 0) {
    const speaking = new Set(level.filter((p) => isAttributes(p.path)).map((p) => p.id));
    // One that has been met as another file, whose content was not kept, is asked for once more.
    const ids = [...new Set(level.map((p) => p.id))].filter((id) => !asked.has(id) || (speaking.has(id) && sound.get(id)?.content === undefined));
    for (const id of ids) asked.add(id);
    read(git, ids, sound, (id, content) => {
      if (speaking.has(id)) sound.set(id, { type: 'blob', content: Buffer.from(content) });
    }, big);
    const next: Place[] = [];
    for (const place of level) {
      const object = sound.get(place.id);
      // An object of another type than the place asks for is bad too.
      if (object?.type !== place.type) return big.has(place.id) ? { bad: nameOf(place), tooBig: true } : { bad: nameOf(place) };
      if (place.type === 'blob') {
        if (speaking.has(place.id) && object.content === undefined) return { bad: nameOf(place) };
        files.push({ path: place.path, id: place.id, mode: place.mode });
      } else if (place.type === 'commit') {
        const tree = /^tree ([0-9a-f]{40})\n/.exec(object.content!.toString('latin1'))?.[1];
        if (tree === undefined) return { bad: nameOf(place) };
        next.push({ id: tree, type: 'tree', path: NONE, mode: 0 });
      } else {
        const listed = entries(object.content!, place.path);
        if (listed === null) return { bad: nameOf(place) };
        for (const entry of listed) next.push(entry);
      }
    }
    level = next;
  }
  return { files };
}
