// What the install tests share: a stand-in home, version folders copied from this checkout,
// a wideawake repository with a change log, and a project repository. Nothing here reads or
// writes the real home; every folder is a temp folder.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirHash, versionDir, NODE_RECORD } from '../lib/version.mjs';
import { mkTmp, write, KIT_FORMAT } from './land-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..', '..', '..');

// Git on a repository of the kit's, taking no configuration from the machine.
export function kitGit(cwd, ...args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function newRepo(prefix, branch, format = KIT_FORMAT) {
  const dir = mkTmp(prefix);
  kitGit(dir, 'init', '-q', '-b', branch, `--object-format=${format}`);
  kitGit(dir, 'config', 'user.name', 'Lead');
  kitGit(dir, 'config', 'user.email', 'lead@example.test');
  kitGit(dir, 'config', 'core.hooksPath', path.join(dir, '.git', 'hooks'));
  if (process.env.WIDEAWAKE_KIT_FORM_LOG) kitGit(dir, 'config', 'wideawake-kit.formlog', process.env.WIDEAWAKE_KIT_FORM_LOG);
  return dir;
}

export function tmpHome() {
  return mkTmp('home-');
}

// Copies the working tree under core/ in `from` (this checkout unless given): tracked files and
// untracked ones git does not ignore, in the two modes. Refuses a link or anything not a file.
export function versionCopy(home, version, { edit, from = ROOT, allowBroken = false } = {}) {
  const dir = versionDir(home, version);
  // Tracked lines read "<mode> <oid> <stage>\t<path>"; untracked, not ignored ones are bare paths.
  const listing = kitGit(from, 'ls-files', '-z', '-s', '--cached', '--others', '--exclude-standard', 'core');
  const seen = new Set();
  for (const line of listing.split('\0')) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    const mode = tab < 0 ? null : line.slice(0, tab).split(' ')[0];
    const rel = tab < 0 ? line : line.slice(tab + 1);
    if (seen.has(rel)) continue;
    seen.add(rel);
    if (mode === '120000') throw new Error(`versionCopy: ${rel} is a link`);
    if (mode === '160000') throw new Error(`versionCopy: ${rel} is not a file`);
    const source = path.join(from, rel);
    let st;
    try {
      st = fs.lstatSync(source);
    } catch {
      if (mode !== null) continue; // tracked, and gone from the working tree
      throw new Error(`versionCopy: ${rel} cannot be read`);
    }
    if (st.isSymbolicLink()) throw new Error(`versionCopy: ${rel} is a link`);
    if (!st.isFile()) throw new Error(`versionCopy: ${rel} is not a file`);
    const to = path.join(dir, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, fs.readFileSync(source));
    const exec = mode === null ? (st.mode & 0o100) !== 0 : mode === '100755';
    fs.chmodSync(to, exec ? 0o755 : 0o644);
  }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'VERSION'), `${version}\n`);
  if (edit) edit(dir);
  const record = path.join(home, NODE_RECORD);
  fs.mkdirSync(path.dirname(record), { recursive: true });
  fs.writeFileSync(record, `${fs.realpathSync(process.execPath)}\n`);
  const { hash, problems } = dirHash(dir);
  if (hash === null) {
    if (allowBroken) return { dir, hash: null, problems };
    throw new Error(`the version folder ${dir} does not hash: ${problems.join('; ')}`);
  }
  return { dir, hash };
}

const MINOR_OR_MAJOR = /^\d+\.\d+\.0$/;

// approved: absent = a made-up line for a minor or major; null = no line; a string = that text.
const entryText = (e) => {
  const { version, hash, safe, date = '2026-12-01' } = e;
  const lines = [`## ${version} (${date})`, '', `Hash: ${hash}`];
  if (safe !== undefined) lines.push(`Safe mid-piece: ${safe}`);
  const approved = e.approved !== undefined ? e.approved : MINOR_OR_MAJOR.test(version) && version !== '0.0.0' ? 'Marlo, "go ahead", 2026-12-01' : null;
  if (approved !== null) lines.push(`Approved: ${approved}`);
  lines.push('', `What changed in ${version}.`, '');
  return lines.join('\n');
};

export function wideawakeRepo(entries, { raw } = {}) {
  const dir = newRepo('wideawake-', 'main');
  write(dir, { 'CHANGELOG.md': raw ?? `# Changelog\n\n${entries.map(entryText).join('\n')}` });
  kitGit(dir, 'add', 'CHANGELOG.md');
  kitGit(dir, 'commit', '-q', '-m', 'change log');
  return dir;
}

export function projectRepo({ claude, settings, files } = {}) {
  const given = files !== undefined || claude !== undefined || settings !== undefined;
  const dir = newRepo('project-', given ? 'main' : 'piece/wideawake-install');
  if (given) {
    write(dir, {
      ...(files || {}),
      ...(claude !== undefined ? { 'CLAUDE.md': claude } : {}),
      ...(settings !== undefined ? { '.claude/settings.json': settings } : {}),
    });
    kitGit(dir, 'add', '-A');
    kitGit(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
    kitGit(dir, 'checkout', '-q', '-b', 'piece/wideawake-install');
  }
  return dir;
}

const ANSWERS = {
  project: 'tea-stand',
  principal: 'Marlo',
  stream: 'tea-stand',
  'stream-summary': 'Tea at the gate',
  'what-it-is': 'A tea stand at the farm gate',
};

// over: { flag: value | [values] } replaces that flag's value; a null value drops the flag.
export function initAnswers(over = {}) {
  const all = { ...ANSWERS, ...over };
  const argv = [];
  for (const [flag, value] of Object.entries(all)) {
    if (value === null || value === undefined) continue;
    for (const v of [].concat(value)) argv.push(`--${flag}`, v);
  }
  return argv;
}
