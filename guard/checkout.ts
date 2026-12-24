// Holds what stands in the checkout against the signed head, file by file. That the head is whole says nothing about
// what git wrote: it may have taken another copy of an object, or gone by the index and left a file as it was. So the
// files are read here, and the times and sizes in the index are not believed. What is wrong is put right once.
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readlinkSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { deflateSync } from 'node:zlib';
import { type Checked, type HeadFile, isAttributes, MAX_OBJECT, readFiles, shown } from './head-objects.ts';
import { exists, LinkInTheWay, ownFolder } from './second-main.ts';

/**
 * One git command with its output as bytes, by the attributes of the signed head and no others. With `objects` it finds
 * its objects in that folder and not in the repository.
 */
export type AskGit = (args: string[], input?: string | Buffer, outBytes?: number, objects?: string) => Buffer;

const KIND = 0o170000;
const FILE = 0o100000;
const LINK = 0o120000;
/** The owner's bit is the one git goes by. */
const RUNS = 0o100;
const PIECE = 1024 * 1024;
const ASKED = ['filter', 'text', 'eol', 'crlf', 'ident', 'working-tree-encoding'];
/** More than an attribute's name and value: git reads no longer line in an attributes file. */
const VALUE = 2100;
/** What git takes for no other encoding, and then converts nothing: an empty value, and UTF-8 however it is written. */
const NO_ENCODING = /^(utf-?8)?$/i;
/** What git fills under `ident`: `$Id$`, or `$Id:` with a `$` further on in its line. */
const AN_ID = /\$Id(\$|:[^\n$]*\$)/;
const [NUL, LF, CR, SLASH] = [0x00, 0x0a, 0x0d, 0x2f];

/**
 * Whether a filter is named, whether git is to write a hash into the file (`ident`) or another encoding, and how it ends
 * the lines: `auto` leaves some files as they are.
 */
type Attributes = { filter: boolean; ident: boolean; encoding: boolean; crlf: 'text' | 'auto' | null };

/** Of a file under no attribute. */
const PLAIN: Attributes = { filter: false, ident: false, encoding: false, crlf: null };

const isLink = (f: HeadFile): boolean => (f.mode & KIND) === LINK;
const under = (repo: string, path: Buffer): Buffer => Buffer.concat([Buffer.from(`${repo}/`), path]);
const blobId = (content: Buffer): string => createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex');

/** What `text`, or the older `crlf`, says of a file; undefined when it says nothing. */
function kindOf(value: string): 'text' | 'auto' | 'binary' | undefined {
  if (value === 'set' || value === 'input') return 'text';
  if (value === 'unset') return 'binary';
  return value === 'auto' ? 'auto' : undefined;
}

/** CRLF counts only where `eol` asks for it: what the config would have git write is not signed. */
function crlfOf(text: string, eol: string, crlf: string): Attributes['crlf'] {
  const kind = kindOf(text) ?? kindOf(crlf) ?? 'text';
  return eol !== 'crlf' || kind === 'binary' ? null : kind;
}

/** What stands before each NUL of an output of git. */
function split(out: Buffer, command: string): Buffer[] {
  const found: Buffer[] = [];
  for (let at = 0; at < out.length; ) {
    const end = out.indexOf(NUL, at);
    if (end < 0) throw new Error(`${command} gave a list that breaks off`);
    found.push(out.subarray(at, end));
    at = end + 1;
  }
  return found;
}

/**
 * Runs `ask` with a folder that holds those of `objects` whose content is known, and nothing else. In the repository
 * another copy of one of them could answer, and git would not notice.
 */
function withObjects<T>(objects: Map<string, Checked>, ask: (folder: string) => T): T {
  const folder = mkdtempSync(join(tmpdir(), 'guard-attributes-'));
  try {
    for (const [id, { type, content }] of objects) {
      if (content === undefined) continue;
      mkdirSync(join(folder, id.slice(0, 2)), { recursive: true });
      writeFileSync(join(folder, id.slice(0, 2), id.slice(2)), deflateSync(Buffer.concat([Buffer.from(`${type} ${content.length}\0`), content])));
    }
    return ask(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The attributes of the head's files, asked for once; of none, without asking, when the head has no attributes file. */
function attributesOf(git: AskGit, files: HeadFile[], objects: Map<string, Checked>): Map<HeadFile, Attributes> {
  const found = new Map<HeadFile, Attributes>();
  const speaking = files.filter((f) => isAttributes(f.path));
  if (speaking.length === 0) return found;
  // git does not say when it finds no such object: it answers as if there were no attributes.
  if (speaking.some((f) => objects.get(f.id)?.content === undefined)) throw new Error('an attributes file of the head was not handed on');
  // git gives a link neither filter nor line endings.
  const plain = files.filter((f) => !isLink(f));
  const input = Buffer.concat(plain.flatMap((f) => [f.path, Buffer.of(NUL)]));
  const room = ASKED.length * (input.length + plain.length * VALUE);
  const said = split(withObjects(objects, (folder) => git(['check-attr', '-z', '--stdin', ...ASKED], input, room, folder)), 'git check-attr');
  let at = 0;
  const value = (path: Buffer, name: string): string => {
    const [ofPath, ofName, text] = said.slice(at, at + 3);
    if (text === undefined || !ofPath!.equals(path) || ofName!.toString('latin1') !== name) throw new Error('git check-attr gave another answer than was asked for');
    at += 3;
    return text.toString('latin1');
  };
  for (const f of plain) {
    const [filter, text, eol, crlf, ident, encoding] = ASKED.map((name) => value(f.path, name)) as [string, string, string, string, string, string];
    // These three name no filter. One that is called so passes unseen, and its file has to match byte for byte.
    found.set(f, { filter: !['unspecified', 'unset', 'set'].includes(filter), ident: ident === 'set', encoding: !['unspecified', 'unset'].includes(encoding) && !NO_ENCODING.test(encoding), crlf: crlfOf(text, eol, crlf) });
  }
  return found;
}

/** Whether git leaves a file alone that it is to judge by itself: one with a CR in it, or one it takes for binary. */
function leftAlone(content: Buffer): boolean {
  let [printable, other] = [0, 0];
  for (const c of content) {
    if (c === CR || c === NUL) return true;
    if (c === LF) continue;
    // Backspace, tab, escape and form feed count as text.
    if (c === 127 || (c < 32 && c !== 8 && c !== 9 && c !== 27 && c !== 12)) other += 1;
    else printable += 1;
  }
  // The end mark of old text files.
  if (content.at(-1) === 26) other -= 1;
  return Math.floor(printable / 128) < other;
}

/** What git writes for a signed content where CRLF is asked for: each LF gets a CR, unless one stands before it. */
export function asCheckedOut(content: Buffer, auto: boolean): Buffer {
  if (auto && leftAlone(content)) return content;
  const bare = (i: number): boolean => content[i] === LF && content[i - 1] !== CR;
  let more = 0;
  for (let i = 0; i < content.length; i++) if (bare(i)) more += 1;
  const out = Buffer.allocUnsafe(content.length + more);
  let at = 0;
  for (let i = 0; i < content.length; i++) {
    if (bare(i)) out[at++] = CR;
    out[at++] = content[i]!;
  }
  return out;
}

type Unchecked =
  | 'its attributes name a filter, and restore runs none'
  | 'its attributes ask for ident, and restore does not work out what git makes of it; look at it yourself'
  | 'its attributes ask for another encoding, and restore does not work out what git makes of it; look at it yourself'
  | 'it is over 128 MB';

/**
 * What stands where the head lists `file`: the hash of its bytes, or why they do not settle it. Null when it is missing,
 * of another kind, cannot be read, or has the wrong executable bit. No link is followed, and nothing is waited for.
 * Under another encoding git writes other bytes than the signed ones: the signed bytes are right all the same, and any
 * others are not called wrong. What `ident` makes of a file depends on its signed content, so that is judged later.
 */
function standing(path: Buffer, file: HeadFile, { filter, encoding }: Attributes): { hash: string } | { unchecked: Unchecked } | null {
  try {
    if (isLink(file)) return { hash: blobId(readlinkSync(path, 'buffer')) };
    if ((file.mode & KIND) !== FILE) return null;
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || ((st.mode ^ file.mode) & RUNS) !== 0) return null;
      if (filter) return { unchecked: 'its attributes name a filter, and restore runs none' };
      if (st.size > MAX_OBJECT) return { unchecked: 'it is over 128 MB' };
      const hash = createHash('sha1').update(`blob ${st.size}\0`);
      const piece = Buffer.allocUnsafe(Math.min(PIECE, st.size + 1));
      let total = 0;
      for (let n = -1; n !== 0 && total <= st.size; total += n) {
        n = readSync(fd, piece, 0, piece.length, null);
        hash.update(piece.subarray(0, n));
      }
      if (total !== st.size) return null;
      const found = hash.digest('hex');
      if (found !== file.id && encoding) return { unchecked: 'its attributes ask for another encoding, and restore does not work out what git makes of it; look at it yourself' };
      return { hash: found };
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** Tells of a path whether every folder on its way is a folder and no link. Each is looked at once. */
function onRealFolders(repo: string): (path: Buffer) => boolean {
  const known = new Map<string, boolean>();
  const isFolder = (path: Buffer): boolean => {
    try {
      return lstatSync(under(repo, path)).isDirectory();
    } catch {
      return false;
    }
  };
  const real = (path: Buffer): boolean => {
    const end = path.lastIndexOf(SLASH);
    if (end < 0) return true;
    const folder = path.subarray(0, end);
    const key = folder.toString('latin1');
    const is = known.get(key) ?? (real(folder) && isFolder(folder));
    known.set(key, is);
    return is;
  };
  return real;
}

/** A file whose bytes are not the signed ones, where the signed attributes ask for `ident` or for CRLF. */
type Differing = { file: HeadFile; hash: string; ident: boolean; crlf: Attributes['crlf'] };

/**
 * What the signed content says of each: `right` are those whose bytes are what git makes of it with CRLF, `noId` those
 * under `ident` whose content has nothing for git to fill. One whose content cannot be read is in neither.
 */
function bySigned(git: AskGit, differing: Differing[]): { right: Set<HeadFile>; noId: Set<HeadFile> } {
  const byId = new Map<string, Differing[]>();
  for (const d of differing) {
    const same = byId.get(d.file.id);
    if (same === undefined) byId.set(d.file.id, [d]);
    else same.push(d);
  }
  const right = new Set<HeadFile>();
  const noId = new Set<HeadFile>();
  readFiles(git, [...byId.keys()], (id, content) => {
    const filled = byId.get(id)!.some((d) => d.ident) && AN_ID.test(content.toString('latin1'));
    for (const d of byId.get(id)!) {
      if (d.ident && filled) continue;
      if (d.ident) noId.add(d.file);
      if (d.crlf !== null && blobId(asCheckedOut(content, d.crlf === 'auto')) === d.hash) right.add(d.file);
    }
  });
  return { right, noId };
}

/**
 * The files `base` has and the head has not: git is to remove them, and only warns when it cannot. One that has moved
 * is among them, which git would tell as a rename.
 */
export function toGo(git: AskGit, base: string, head: string): Buffer[] {
  return split(git(['diff', '--no-renames', '--name-only', '--diff-filter=D', '-z', base, head]), 'git diff');
}

/** Those of `gone` that still stand as a file or a link and are not the head's own. */
function stillThere(repo: string, files: HeadFile[], gone: Buffer[], real: (path: Buffer) => boolean): Buffer[] {
  const look = (path: Buffer) => {
    if (!real(path)) return null;
    try {
      const st = lstatSync(under(repo, path), { bigint: true });
      return st.isDirectory() ? null : { links: st.nlink, inode: `${st.dev} ${st.ino}` };
    } catch (e) {
      if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return null;
      throw e;
    }
  };
  let own: Set<string> | undefined;
  return gone.filter((path) => {
    const there = look(path);
    if (there === null) return false;
    // On a disk that ignores case, a file renamed only in case is found under its old name. With one link it has one
    // name, so when it is a file of the head, it is that file.
    own ??= new Set(files.flatMap((f) => look(f.path)?.inode ?? []));
    return there.links > 1n || !own.has(there.inode);
  });
}

const MOST_NAMED = 50;

export const named = (paths: Buffer[]): string =>
  [...paths.slice(0, MOST_NAMED).map(shown), ...(paths.length > MOST_NAMED ? [`and ${paths.length - MOST_NAMED} more`] : [])].join(', ');

/** `wrong` is not what was signed, `left` was to go and still stands. */
type Look = { wrong: Buffer[]; left: Buffer[]; unchecked: { file: HeadFile; why: Unchecked }[] };

/** Every file of the head held against what stands in the checkout. */
function look(git: AskGit, repo: string, files: HeadFile[], gone: Buffer[], objects: Map<string, Checked>): Look {
  const attributes = attributesOf(git, files, objects);
  const real = onRealFolders(repo);
  const differing: Differing[] = [];
  /** Those that are not simply right: missing or otherwise wrong, not to be checked, or to be judged by the signed content. */
  const open: { file: HeadFile; there: ReturnType<typeof standing>; ident: boolean }[] = [];
  for (const file of files) {
    const asked = attributes.get(file) ?? PLAIN;
    const { ident, crlf } = asked;
    const there = real(file.path) ? standing(under(repo, file.path), file, asked) : null;
    if (there !== null && 'hash' in there) {
      if (there.hash === file.id) continue;
      if (ident || crlf !== null) differing.push({ file, hash: there.hash, ident, crlf });
    }
    open.push({ file, there, ident });
  }
  const { right, noId } = differing.length === 0 ? { right: new Set<HeadFile>(), noId: new Set<HeadFile>() } : bySigned(git, differing);
  const wrong: Buffer[] = [];
  const unchecked: Look['unchecked'] = [];
  for (const { file, there, ident } of open) {
    if (there !== null && 'unchecked' in there) unchecked.push({ file, why: there.unchecked });
    else if (there !== null && ident && !noId.has(file)) unchecked.push({ file, why: 'its attributes ask for ident, and restore does not work out what git makes of it; look at it yourself' });
    else if (!right.has(file)) wrong.push(file.path);
  }
  return { wrong, left: stillThere(repo, files, gone, real), unchecked };
}

/** A look in words, or null when there is nothing to say. */
function inWords({ wrong, left, unchecked }: Look): string | null {
  const faults: string[] = [];
  if (left.length > 0) {
    const [are, them] = left.length === 1 ? ['is still in the checkout and was', 'it'] : ['are still in the checkout and were', 'them'];
    faults.push(`${named(left)} ${are} to go; move ${them} out of the checkout${left.length > MOST_NAMED ? ', and look for the others with git status' : ''}`);
  }
  if (wrong.length > 0) {
    const [are, those, them, their] = wrong.length === 1 ? ['is', 'that file', 'it', 'its path'] : ['are', 'those files', 'them', 'their paths'];
    // By the head's attributes, or those of a file that somebody has put into the checkout would have their say again;
    // and by the full name of the branch, since a tag main would be taken before it.
    const back = `bring ${them} back with git --attr-source=refs/heads/main checkout main -- and ${their}`;
    faults.push(`${named(wrong)} in the checkout ${are} not what was signed; move ${those} out of the checkout, ${back}, and run restore again`);
  }
  if (faults.length > 0) return faults.join('; ');
  const [first, ...others] = unchecked;
  if (first === undefined) return null;
  return `${shown(first.file.path)} was not checked: ${first.why}${others.length === 0 ? '' : `; and ${others.length} more`}`;
}

/**
 * What keeps the checkout from being what the head lists, or null: the files of `gone` that are still there and those
 * that are not what was signed, or else the first that was not checked. All are named, since git status may show none
 * of the wrong ones, and `gone` is known only to the run that moves the checkout: afterwards such a file is an
 * untracked one like any other, and those are not looked at. `objects` are the head's as they were checked.
 */
export function checkoutFault(git: AskGit, repo: string, files: HeadFile[], gone: Buffer[], objects: Map<string, Checked>): string | null {
  return inWords(look(git, repo, files, gone, objects));
}

/** The folders on the way to `path`, the outer ones first. */
function foldersOf(path: Buffer): Buffer[] {
  const found: Buffer[] = [];
  for (let end = path.indexOf(SLASH); end >= 0; end = path.indexOf(SLASH, end + 1)) found.push(path.subarray(0, end));
  return found;
}

/** Throws unless every folder on the way to `path` in the checkout is there and no link, as it is at this moment. */
function onlyFolders(repo: string, path: Buffer): void {
  for (const folder of foldersOf(path)) {
    const st = lstatSync(under(repo, folder));
    if (st.isSymbolicLink()) throw new LinkInTheWay(shown(folder), 'is a link');
    if (!st.isDirectory()) throw new Error(`${shown(folder)} is not a folder`);
  }
}

/**
 * Moves what stands at `path` in the checkout to the same path under `aside`, and never over anything. The folder that
 * holds `aside` is made as well. Every folder on both sides is looked at anew, since somebody may have put a link there.
 */
export function moveAside(repo: string, path: Buffer, aside: string): void {
  const into = relative(repo, aside);
  for (const folder of [Buffer.from(dirname(into)), Buffer.from(into), ...foldersOf(path).map((f) => under(into, f))]) ownFolder(under(repo, folder), shown(folder));
  const to = under(aside, path);
  // A rename would take the place of a file that is there, or of an empty folder.
  if (exists(to)) throw new Error('something of that name is there');
  onlyFolders(repo, path);
  renameSync(under(repo, path), to);
}

const MOST_SAID = 400;

/** Why git failed, in its own words and fit to be shown, or null when it said nothing. */
function reasonOf(error: unknown): string | null {
  const { stderr } = error as { stderr?: unknown };
  const lines = Buffer.isBuffer(stderr) ? stderr.toString('utf8').split('\n') : [];
  // What comes after the reason is advice; what comes before it can be a warning.
  const line = lines.find((l) => /^(fatal|error):/.test(l)) ?? lines.findLast((l) => l.trim() !== '');
  if (line === undefined) return null;
  const text = shown(Buffer.from(line));
  if (text.length <= MOST_SAID) return text;
  // A long path stands in the middle, and what is wrong with it at the end.
  const cut = ' ... ';
  const rest = MOST_SAID - cut.length;
  return text.slice(0, Math.ceil(rest / 2)) + cut + text.slice(-Math.floor(rest / 2));
}

/**
 * Has git write each file anew that is not what was signed, once, and says what `checkoutFault` says after that. What
 * stood there is moved under `aside`, since it may be somebody's work; `told` gets the paths of what was moved, before
 * anything else can fail. What cannot be moved stays, and the look afterwards names it, with git's reason if it had one.
 * A link that comes in the way while files are moved ends it there, and is a fault whatever the look finds: something may
 * have gone behind it already, and git would write there.
 */
export function putRight(git: AskGit, repo: string, files: HeadFile[], gone: Buffer[], objects: Map<string, Checked>, aside: string, told: (moved: Buffer[]) => void): string | null {
  const first = look(git, repo, files, gone, objects);
  if (first.wrong.length === 0) return inWords(first);
  const moved: Buffer[] = [];
  const free: Buffer[] = [];
  let link: string | null = null;
  // What lies behind a link from the start is not the checkout's.
  for (const path of first.wrong.filter(onRealFolders(repo))) {
    try {
      onlyFolders(repo, path);
      if (exists(under(repo, path))) {
        moveAside(repo, path, aside);
        moved.push(path);
      }
      free.push(path);
    } catch (e) {
      // For any other reason only this one stays where it is.
      if (!(e instanceof LinkInTheWay)) continue;
      link = e.folder;
      break;
    }
  }
  if (moved.length > 0) told(moved);
  let said: string | null = null;
  if (free.length > 0 && link === null) {
    try {
      // Without -f, so that git writes over nothing that has come there since.
      git(['checkout-index', '-u', '-z', '--stdin'], Buffer.concat(free.flatMap((path) => [path, Buffer.of(NUL)])));
    } catch (e) {
      said = reasonOf(e);
    }
  }
  const second = look(git, repo, files, gone, objects);
  const fault = inWords(second);
  if (link !== null) {
    return `${fault === null ? '' : `${fault}; `}${link} is a link: stop the sessions that work in this project, see what lies behind it, and run restore again`;
  }
  return second.wrong.length > 0 && said !== null ? `${fault}; git said: ${said}` : fault;
}
