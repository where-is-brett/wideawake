// fetch: unpack a tagged version of the core into <home>/.wideawake/versions/<v> (the user form).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION_RE, treeEntries, hashEntries, dirHash, hardGit, versionDir, NODE_RECORD } from './lib/version.mjs';

const USAGE = 'usage: fetch <version> --from <repo>';
const NO_CLONE_LINE =
  "fetch: this copy is not a git clone, and fetch reads a tag; clone the repository";
const SYSTEM_LINE =
  'the system form is installed by the principal at the admin login with its own installer; fetch makes only the user form';

function linkAt(p) {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

function exists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

// Writes the record to its own temporary file, then renames it into place. Returns the Node path, or a problem line.
// A path holding "=" or a newline is never recorded: the hand-over refuses it.
// node defaults to the real path of the Node that runs this.
function recordNode(home, node) {
  const record = path.join(home, NODE_RECORD);
  const partial = path.join(path.dirname(record), `node.partial-${process.pid}`);
  try {
    if (node === undefined) node = fs.realpathSync(process.execPath);
    if (node.includes('=') || node.includes('\n')) {
      return { problem: `${record} cannot be recorded (the Node path holds "=" or a newline)` };
    }
    fs.rmSync(partial, { force: true });
    fs.writeFileSync(partial, node + '\n', { flag: 'wx', mode: 0o644 });
    fs.renameSync(partial, record);
    return { node };
  } catch (e) {
    try {
      fs.rmSync(partial, { force: true });
    } catch {}
    return { problem: `${record} cannot be recorded (${e.code || e.message})` };
  }
}

// A VERSION text made safe to show: one trailing newline dropped, backslash and quote escaped, every
// control and format character written as \u{XXXX}, then cut to its first 40 code points.
function shownVersion(text) {
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  let out = '';
  let used = 0;
  for (const ch of body) {
    let unit;
    if (ch === '\\') unit = '\\\\';
    else if (ch === '"') unit = '\\"';
    else if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(ch)) unit = `\\u{${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}}`;
    else unit = ch;
    const size = [...unit].length;
    if (used + size > 40) break;
    out += unit;
    used += size;
  }
  return out;
}

export function fetchVersion({ version, from, home, node }) {
  if (typeof version !== 'string' || !VERSION_RE.test(version)) {
    return { ok: false, problems: [`version "${version}" is not MAJOR.MINOR.PATCH`] };
  }
  let homeOk = false;
  try {
    homeOk = typeof home === 'string' && path.isAbsolute(home) && fs.statSync(home).isDirectory();
  } catch {
    homeOk = false;
  }
  if (!homeOk) return { ok: false, problems: [`home "${home}" is not an absolute folder`] };

  const tag = `v${version}`;
  const { entries, commit, problems } = treeEntries(from, `refs/tags/${tag}`, { scope: true });
  if (commit === null) return { ok: false, problems: [`no tag ${tag} in ${from}`] };
  if (problems.length > 0) return { ok: false, problems };
  const hashed = hashEntries(entries);
  if (hashed.problems.length > 0) return { ok: false, problems: hashed.problems };
  const tagHash = hashed.hash;

  // The tag's VERSION must be exactly "<version>\n"; checked before any folder is made.
  const versionEntry = entries.find((e) => e.path === 'VERSION');
  if (!versionEntry) return { ok: false, problems: [`the tag ${tag} holds no VERSION`] };
  const versionText = hardGit(from, ['cat-file', 'blob', versionEntry.oid], { buffer: true }).toString('utf8');
  if (versionText !== `${version}\n`) {
    return { ok: false, problems: [`the tag ${tag} holds VERSION "${shownVersion(versionText)}", not "${version}"`] };
  }

  const base = path.join(home, '.wideawake');
  const versions = path.join(base, 'versions');
  const dir = versionDir(home, version);
  for (const p of [base, versions, dir]) {
    if (linkAt(p)) return { ok: false, problems: [`${p} is a link`] };
  }

  if (exists(dir)) {
    const have = dirHash(dir, { scope: true });
    if (have.hash !== tagHash) {
      const shown = have.hash === null ? have.problems.join('; ') : have.hash;
      return {
        ok: false,
        problems: [`${dir} holds a different copy (${shown}; the tag is ${tagHash}); remove it yourself to fetch again`],
      };
    }
    const rec = recordNode(home, node);
    if (rec.problem) return { ok: false, problems: [rec.problem] };
    return { ok: true, dir, hash: tagHash, already: true, node: rec.node };
  }

  let partial = null;
  try {
    fs.mkdirSync(base, { recursive: true, mode: 0o755 });
    fs.mkdirSync(versions, { recursive: true, mode: 0o755 });
    partial = fs.mkdtempSync(path.join(versions, `.${version}.partial-`));
    for (const e of entries) {
      const p = path.join(partial, ...e.path.split('/'));
      let folder = partial;
      for (const seg of e.path.split('/').slice(0, -1)) {
        folder = path.join(folder, seg);
        if (!fs.existsSync(folder)) {
          fs.mkdirSync(folder);
          fs.chmodSync(folder, 0o755);
        }
      }
      const buf = hardGit(from, ['cat-file', 'blob', e.oid], { buffer: true });
      fs.writeFileSync(p, buf, { flag: 'wx' });
      fs.chmodSync(p, e.mode === '100755' ? 0o755 : 0o644);
    }
    const unpacked = dirHash(partial, { scope: true });
    if (unpacked.hash !== tagHash) {
      const e = new Error("the unpacked copy's hash differs from the tag's");
      e.problems = unpacked.hash === null ? unpacked.problems : [];
      throw e;
    }
    fs.chmodSync(partial, 0o755);
    fs.renameSync(partial, dir);
    partial = null;
  } catch (e) {
    if (partial !== null) {
      try {
        fs.rmSync(partial, { recursive: true, force: true });
      } catch {}
    }
    return { ok: false, problems: [e.message, ...(e.problems ?? [])] };
  }
  const rec = recordNode(home, node);
  if (rec.problem) return { ok: false, problems: [rec.problem] };
  return { ok: true, dir, hash: tagHash, already: false, node: rec.node };
}

export async function run(argv, env = process.env) {
  const args = [...argv];
  let system = false;
  let from = null;
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--system') {
      system = true;
      continue;
    }
    if (args[i] === '--from') {
      if (from !== null || i + 1 >= args.length || args[i + 1] === '' || args[i + 1].startsWith('-')) {
        process.stderr.write(USAGE + '\n');
        return 2;
      }
      from = args[++i];
    } else rest.push(args[i]);
  }
  if (rest.length !== 1 || rest[0].startsWith('-')) {
    process.stderr.write(USAGE + '\n');
    return 2;
  }
  if (system) {
    process.stderr.write(SYSTEM_LINE + '\n');
    return 1;
  }
  if (from === null) {
    try {
      from = hardGit(path.dirname(fileURLToPath(import.meta.url)), ['rev-parse', '--show-toplevel']).replace(/\n$/, '');
    } catch {
      process.stderr.write(NO_CLONE_LINE + '\n');
      return 2;
    }
  }
  const r = fetchVersion({ version: rest[0], from, home: env.HOME });
  if (!r.ok) {
    process.stderr.write(r.problems.join('\n') + '\n');
    return 1;
  }
  const first = r.already ? `Wideawake ${rest[0]} is already in ${r.dir}` : `fetched Wideawake ${rest[0]} into ${r.dir}`;
  process.stdout.write(`${first}\nhash ${r.hash}\nnode ${r.node} recorded\n`);
  return 0;
}

// Run directly: compare real paths, so a symlinked path to this file still runs the command.
function runDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (runDirectly()) {
  process.exitCode = await run(process.argv.slice(2));
}
