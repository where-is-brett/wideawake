// The consult extra: `status` compares a rules file kept in the repository (the copy) with the same file in
// a folder beside the main checkout (the source), and prints one line. It reads two files and a read-only
// git answer, writes nothing, and never changes the exit code. The setting names the folder, the two paths
// and what to call the source.
import crypto from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { gitTry, insideByIdentity } from '../../scripts/lib/tree.mjs';

export function register(project, setting) {
  return {
    protectedPatterns: [setting.copy],
    fileByFilePatterns: [setting.copy],
    loadRules: [(p) => folderProblems(p?.extras?.consult ?? setting)],
    statusLines: [(root) => [compareLine(root, setting)]],
  };
}

// One plain folder name: no slash or backslash, and no leading dot (which also rules out "." and "..").
const PLAIN_FOLDER = /^[^./\\][^/\\]*$/;

// Any control, format or line or paragraph separator character: none may reach a status line.
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

// Characters that make a path a pattern.
const GLOB = /[*?[\]{}]/;

// The problems with the name, the folder and the copy; no line echoes the value.
function folderProblems(setting) {
  const problems = [];
  if (typeof setting?.copy === 'string' && GLOB.test(setting.copy)) problems.push('wideawake.yaml: extras.consult.copy: must be one file path, with no pattern characters');
  for (const key of ['name', 'folder']) {
    if (typeof setting?.[key] === 'string' && INVISIBLE.test(setting[key])) problems.push(`wideawake.yaml: extras.consult.${key}: holds a control character`);
  }
  const folder = setting?.folder;
  if (typeof folder === 'string' && !INVISIBLE.test(folder) && !PLAIN_FOLDER.test(folder)) {
    problems.push('wideawake.yaml: extras.consult.folder: must be one folder name beside the main checkout');
  }
  return problems;
}

// What may follow the header and " @ " on a copy's first line: 7 to 40 lower-case hex digits (a short commit
// hash), ", copied " and a date, nothing else.
const COPIED_AT = /^[0-9a-f]{7,40}, copied [0-9]{4}-[0-9]{2}-[0-9]{2}$/;

// The text a rules file is compared by: trailing spaces off each line, the first line dropped only when it
// is exactly the expected header, or exactly the header, " @ ", a commit, ", copied " and a date (with no
// header given nothing is dropped; the header is compared as text, never built into a pattern), the whole
// trimmed.
export function rulesBody(text, header) {
  const lines = text.split('\n').map((line) => line.replace(/ +$/, ''));
  if (header !== undefined && (lines[0] === header || (lines[0].startsWith(`${header} @ `) && COPIED_AT.test(lines[0].slice(header.length + 3))))) lines.shift();
  return lines.join('\n').replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
}

// The copy sits in the work tree at `top`; the source sits beside the main checkout, which is the folder
// above the common git folder's parent.
export function rulesPaths(commonGitDir, top, setting) {
  return {
    copy: path.join(top, setting.copy),
    source: path.join(path.dirname(path.dirname(commonGitDir)), setting.folder, setting.source),
  };
}

const hash = (body) => crypto.createHash('sha256').update(body).digest('hex');

const CAP = 1024 * 1024;

// The bytes of a plain file read through one descriptor: opened with `flags`, checked to be a file of at most
// 1 MiB by its own fstat, read from the descriptor (one more byte is tried after, and a file that grew is
// refused), closed. Gives { bytes, dev, ino, nlink } of the descriptor, or null when anything fails.
function readPlain(file, flags) {
  let fd = null;
  try {
    fd = fs.openSync(file, flags);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > CAP) return null;
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < buf.length) {
      const n = fs.readSync(fd, buf, got, buf.length - got, null);
      if (n === 0) break;
      got += n;
    }
    if (fs.readSync(fd, Buffer.alloc(1), 0, 1, null) !== 0) return null;
    const bytes = buf.subarray(0, got);
    return { bytes, dev: st.dev, ino: st.ino, nlink: st.nlink };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // nothing to do
      }
    }
  }
}

// True when no segment from the work tree down to the file (each folder and the file) is a link.
function noLinks(root, file) {
  const rel = path.relative(root, file);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  let cur = root;
  for (const seg of rel.split(path.sep)) {
    cur = path.join(cur, seg);
    if (fs.lstatSync(cur).isSymbolicLink()) return false;
  }
  return true;
}

const OPEN_COPY = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | fs.constants.O_NOCTTY;
const OPEN_SOURCE = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK | fs.constants.O_NOCTTY;

// { body, dev, ino, nlink } of a plain file, or null.
function bodyOf(file, flags, root, header) {
  try {
    if (root !== undefined && (!insideByIdentity(root, file) || !noLinks(root, file))) return null;
    const got = readPlain(file, flags);
    // bytes that are not valid UTF-8 are compared as they are
    return got === null ? null : { ...got, body: isUtf8(got.bytes) ? rulesBody(got.bytes.toString('utf8'), header) : got.bytes };
  } catch {
    return null;
  }
}

// True when `real` is inside the real folder: a path whose first segment is exactly ".." is outside, one
// named "..x" is not.
function withinFolder(realFolder, real) {
  const rel = path.relative(realFolder, real);
  return !(rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel));
}

// `root` is the work tree the copy must sit in as a plain file; without it only the file itself is held to
// that. `header` is the one first line either file may carry, bare or dated as `rulesBody` says, which is not
// compared.
// After the source is read, the file it was read from must still be the real path inside `folder` (when
// given), and have no other name.
export function compareRules(copyPath, sourcePath, name, { root, header, folder } = {}) {
  const copy = bodyOf(copyPath, OPEN_COPY, root, header);
  const source = bodyOf(sourcePath, OPEN_SOURCE, undefined, header);
  if (copy === null || source === null) return `consult: ${name} file not found`;
  if (folder !== undefined) {
    try {
      const real = fs.realpathSync(sourcePath);
      const st = fs.statSync(real);
      if (st.dev !== source.dev || st.ino !== source.ino || !withinFolder(folder, real)) return `consult: ${name} file not found`;
    } catch {
      return `consult: ${name} file not found`;
    }
  }
  if (copy.dev === source.dev && copy.ino === source.ino) return `consult: ${name} source is inside the repository`;
  if (copy.nlink > 1 || (folder !== undefined && source.nlink > 1)) return `consult: ${name} file not found`;
  const a = hash(copy.body);
  const b = hash(source.body);
  if (a === b) return `consult: copy matches ${name}`;
  return `consult: copy differs from ${name} (${a.slice(0, 7)}, ${b.slice(0, 7)})`;
}

function compareLine(root, setting) {
  const notFound = `consult: ${setting.name} file not found`;
  try {
    const out = gitTry(root, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    const common = out === null ? '' : out.trim();
    if (common === '') return notFound;
    if (path.basename(common) !== '.git') return notFound;
    const main = path.dirname(common);
    const { copy, source } = rulesPaths(common, root, setting);
    try {
      fs.lstatSync(source);
    } catch (e) {
      // a folder that cannot be read decides nothing, so it is not the inside line
      if (e?.code !== 'ENOENT' && e?.code !== 'ENOTDIR') return notFound;
    }
    let realFolder;
    try {
      realFolder = fs.realpathSync(path.join(path.dirname(main), setting.folder));
      if (!withinFolder(realFolder, fs.realpathSync(source))) return notFound;
    } catch {
      return notFound;
    }
    if (insideByIdentity(main, source) || insideByIdentity(root, source)) return `consult: ${setting.name} source is inside the repository`;
    return compareRules(copy, source, setting.name, { root, header: `# source: ${setting.folder}/${setting.source}`, folder: realFolder });
  } catch {
    return notFound;
  }
}
