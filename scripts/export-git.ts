import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { domainToASCII, domainToUnicode } from 'node:url';
import { Refusal, listsPath, loadLists } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import { scanListsIn } from './export-scan.ts';
import type { Finding } from './export-scan.ts';
import { checkFiles, formatFindings, hardGit, readTree, selectExport, wantPath } from './export-tree.ts';
import type { TreeFile } from './export-tree.ts';

// The shared helpers are plain JavaScript under core/, which this repository's type check must not read.
const nodeRequire = createRequire(import.meta.url);
const versionLib = nodeRequire('../core/scripts/lib/version.mjs') as {
  VERSION_RE: RegExp;
  dirHash: (dir: string, opts: { scope: boolean }) => { hash: string | null; problems: string[] };
  inVersion: (p: string) => boolean;
};
const readChangelog = (nodeRequire('../core/scripts/lib/changelog.mjs') as {
  readChangelog: (
    text: string,
    opts: { approval: boolean },
  ) => { value: Map<string, { hash: string; approved: string | null }> | null; problems: string[] };
}).readChangelog;

const NOT_CHECKED = 'nothing was checked';
const GIT = '/usr/bin/git';
export const GIT_FLAGS: readonly string[] = [
  '--no-replace-objects',
  '--no-lazy-fetch',
  '--no-pager',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'commit.gpgSign=false',
  '-c',
  'tag.gpgSign=false',
  '-c',
  'core.logAllRefUpdates=false',
  '-c',
  'init.defaultBranch=main',
  // Automatic maintenance after a commit would pack the objects, and the checks expect loose objects only.
  '-c',
  'maintenance.auto=false',
  '-c',
  'gc.auto=0',
];

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// The whole environment of a git run: nothing is inherited.
export function gitEnv(home: string, extra?: Record<string, string>): Record<string, string> {
  return {
    PATH: '/usr/bin:/bin',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    HOME: home,
    TZ: 'UTC',
    ...extra,
  };
}

function runGit(dir: string, args: string[], env: Record<string, string> | undefined, buffer: boolean): string | Buffer {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'export-home-'));
  try {
    return execFileSync(GIT, [...GIT_FLAGS, ...args], {
      cwd: dir,
      env: gitEnv(home, env),
      encoding: buffer ? 'buffer' : 'utf8',
      maxBuffer: 1 << 30,
      timeout: 60_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    const stderr = (e as { stderr?: unknown }).stderr;
    throw new Error(`git ${args[0]} failed: ${String(stderr ?? '').trim()}`);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

export function newRepoGit(dir: string, args: string[], env?: Record<string, string>): string {
  return runGit(dir, args, env, false) as string;
}

function newRepoGitBytes(dir: string, args: string[]): Buffer {
  return runGit(dir, args, undefined, true) as Buffer;
}

function readFolder(root: string, skipGit: boolean): TreeFile[] {
  const files: TreeFile[] = [];
  const walk = (rel: string): void => {
    for (const d of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`;
      if (skipGit && rel === '' && d.name === '.git') continue;
      const full = path.join(root, p);
      if (d.isDirectory()) walk(p);
      else if (d.isFile()) {
        const mode = fs.statSync(full).mode & 0o100 ? '100755' : '100644';
        files.push({ path: p, mode, bytes: new Uint8Array(fs.readFileSync(full)) });
      } else throw new Error(`${p} is not a regular file`);
    }
  };
  walk('');
  return files.sort((a, b) => cmp(a.path, b.path));
}

function sameFiles(a: TreeFile[], b: TreeFile[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((f, i) => f.path === b[i].path && f.mode === b[i].mode && Buffer.from(f.bytes).equals(Buffer.from(b[i].bytes)));
}

function hasGit(dir: string): boolean {
  try {
    fs.lstatSync(path.join(dir, '.git'));
    return true;
  } catch {
    return false;
  }
}

// Returns true when the folder is missing at the check.
function checkOutFolder(out: string, root: string): boolean {
  let near = out;
  while (!fs.existsSync(near)) near = path.dirname(near);
  let real = fs.realpathSync(near);
  const rootReal = fs.realpathSync(root);
  const inside = new Refusal('the out folder is inside a repository');
  if (real === rootReal || real.startsWith(rootReal + path.sep)) throw inside;
  for (;;) {
    if (hasGit(real)) throw inside;
    const parent = path.dirname(real);
    if (parent === real) break;
    real = parent;
  }
  if (fs.existsSync(out)) {
    if (!fs.statSync(out).isDirectory()) throw new Refusal(`the out folder ${out} is not a folder`);
    if (fs.readdirSync(out).length > 0) throw new Refusal(`the out folder ${out} is not empty`);
    return false;
  }
  const parent = path.dirname(out);
  if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
    throw new Refusal(`the parent of the out folder ${out} does not exist`);
  }
  return true;
}

// U+3002, U+FF0E and U+FF61, built from their code points.
const DOTS = new RegExp(`[${String.fromCodePoint(0x3002, 0xff0e, 0xff61)}]`, 'gu');
const KEPT = new Set(['@', '.', '+', '-', '_', '%']);

// Every domain (the text after an @, up to the first character that cannot be in a host) in ASCII.
function domainsToAscii(text: string): string {
  return text.replace(/@([\p{L}\p{N}\p{M}.-]+)/gu, (whole, domain: string) => {
    // To Unicode, marks dropped, recomposed, then to ASCII: one form for every spelling of a domain.
    const plain = (domainToUnicode(domain) || domain).normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFKC');
    const ascii = domainToASCII(plain);
    return ascii === '' ? whole : `@${ascii}`;
  });
}

// The forms in which the author and each private address are searched.
//   plain:  comments and every punctuation or symbol character are removed.
//   spaced: comments keep their content, and each such character becomes one space.
//   quoted: comments are removed, quotes and backslashes are removed, and each other such
//           character becomes one space.
type Form = 'plain' | 'spaced' | 'quoted';
const QUOTES = /["'`\p{Pi}\p{Pf}\\]/u;

function normalise(text: string, form: Form = 'plain'): string {
  let t = text.normalize('NFKC').replace(DOTS, '.').toLowerCase();
  t = domainsToAscii(t);
  t = t.normalize('NFKD').replace(/\p{M}/gu, '').normalize('NFKC').toLowerCase().replace(DOTS, '.');
  // The spaced form keeps what is inside a comment: its brackets are punctuation and become spaces.
  for (let before = ''; form !== 'spaced' && before !== t; ) {
    before = t;
    t = t.replace(/\([^()]*\)/g, '');
  }
  const gap = (c: string): string => (form === 'plain' || (form === 'quoted' && QUOTES.test(c)) ? '' : ' ');
  t = Array.from(t)
    .map((c) => (KEPT.has(c) || !/[\p{P}\p{S}]/u.test(c) ? c : gap(c)))
    .join('');
  return domainsToAscii(t);
}

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The private address: normalised, without its +tag and without one trailing dot on the domain.
function privateParts(address: string): { local: string; domain: string } | null {
  const text = normalise(address);
  const at = text.lastIndexOf('@');
  if (at <= 0) return null;
  let local = text.slice(0, at);
  let domain = text.slice(at + 1);
  const plus = local.indexOf('+');
  if (plus >= 0) local = local.slice(0, plus);
  if (domain.endsWith('.')) domain = domain.slice(0, -1);
  return local === '' || domain === '' ? null : { local, domain };
}

// The normalised author holds the address, standing alone: no address character runs on either side.
function holdsPrivateAddress(author: string, privateRaw: string[]): boolean {
  const texts = [normalise(author), normalise(author, 'spaced'), normalise(author, 'quoted')];
  for (const raw of privateRaw) {
    const parts = privateParts(raw);
    if (parts === null) continue;
    const re = new RegExp(
      `(?<![a-z0-9_%+])${escapeRegex(parts.local)}(\\+[a-z0-9._%-]*)?@${escapeRegex(parts.domain)}\\.?(?![a-z0-9]|[.-][a-z0-9])`,
    );
    if (texts.some((text) => re.test(text))) return true;
  }
  return false;
}

const STRIPPED =new Set([' ', '.', ',', ';', ':', "'", '"', '\\']);
const strippable = (text: string): boolean => STRIPPED.has(text[0]) || STRIPPED.has(text[text.length - 1]);

// A folder that was missing at the check is made with a plain mkdir, which fails if anything has
// appeared there since; a folder that was empty at the check is written into as it is.
// onCreated runs as soon as the out folder, or anything inside it, has been made.
function writeFiles(out: string, files: TreeFile[], missingAtCheck: boolean, onCreated?: () => void): void {
  if (missingAtCheck) {
    fs.mkdirSync(out, { mode: 0o755 });
    onCreated?.();
    fs.chmodSync(out, 0o755);
  }
  for (const f of files) {
    const full = path.join(out, f.path);
    let dir = path.dirname(full);
    const made: string[] = [];
    while (dir !== out && !fs.existsSync(dir)) {
      made.push(dir);
      dir = path.dirname(dir);
    }
    fs.mkdirSync(path.dirname(full), { recursive: true, mode: 0o755 });
    if (made.length > 0) onCreated?.();
    for (const m of made) fs.chmodSync(m, 0o755);
    const mode = f.mode === '100755' ? 0o755 : 0o644;
    fs.writeFileSync(full, f.bytes, { mode });
    onCreated?.();
    fs.chmodSync(full, mode);
  }
}

function changelogFindings(files: TreeFile[], version: string, needsApproval: boolean): Finding[] {
  const bad: Finding[] = [{ path: 'CHANGELOG.md', line: 0, kind: 'changelog' }];
  const log = files.find((f) => f.path === 'CHANGELOG.md');
  if (log === undefined) return bad;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(log.bytes);
  } catch {
    return bad;
  }
  const read = readChangelog(text, { approval: false });
  const entry = read.value?.get(version);
  if (entry === undefined) return bad;
  // A `<...>` in the Approved line is a placeholder: the maintainer has not said yes to this release.
  // The two-commit form is the one that is published, so there the line must be present, on a patch too. Without
  // it no project can install a minor or a major.
  const approved = (entry.approved ?? '').trim();
  if (/<[^>]*>/.test(approved) || (needsApproval && approved === '')) return [{ path: 'CHANGELOG.md', line: 0, kind: 'approval' }];
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'export-version-'));
  try {
    writeFiles(copy, files.filter((f) => versionLib.inVersion(f.path)), false);
    const got = versionLib.dirHash(copy, { scope: true });
    if (got.problems.length > 0 || got.hash !== entry.hash) return bad;
    return [];
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}

function takeOption(argv: string[], name: string): { value: string | undefined; rest: string[] } {
  const at = argv.indexOf(name);
  if (at < 0) return { value: undefined, rest: argv };
  const value = argv[at + 1];
  const rest = argv.filter((_, i) => i !== at && i !== at + 1);
  if (value === undefined || value === '' || rest.includes(name)) throw new Refusal(`${name} needs one value`);
  return { value, rest };
}

const AUTHOR_RE = /^([^<>]+) <([^<>\s]+@[^<>\s]+)>$/;

type Failure = { code: number; out: string; err: string };

type Expected = { seconds: number; message: string; written: TreeFile[] };

function committedFiles(out: string, rev: string): TreeFile[] {
  const listing = newRepoGitBytes(out, ['ls-tree', '-r', '-z', '--full-tree', rev]);
  const committed: TreeFile[] = [];
  let start = 0;
  while (start < listing.length) {
    let end = listing.indexOf(0, start);
    if (end < 0) end = listing.length;
    const entry = listing.subarray(start, end);
    start = end + 1;
    if (entry.length === 0) continue;
    const tab = entry.indexOf(9);
    const [mode, , oid] = entry.subarray(0, tab).toString('latin1').split(' ');
    committed.push({
      path: entry.subarray(tab + 1).toString('utf8'),
      mode,
      bytes: new Uint8Array(newRepoGitBytes(out, ['cat-file', 'blob', oid])),
    });
  }
  return committed.sort((a, b) => cmp(a.path, b.path));
}

// The history is exactly the expected commits, linear, the tag on the last.
function metadataCheck(out: string, version: string, name: string, email: string, expected: Expected[], lists: Lists): string[] {
  const failed: string[] = [];
  const g = (args: string[]): string => newRepoGit(out, args);
  const head = g(['rev-parse', 'HEAD']).trim();
  const refs = g(['for-each-ref', '--format=%(refname) %(objectname)']).trim().split('\n').sort(cmp);
  const wantRefs = [`refs/heads/main ${head}`, `refs/tags/v${version} ${head}`].sort(cmp);
  if (JSON.stringify(refs) !== JSON.stringify(wantRefs)) failed.push('refs');
  const chain = g(['rev-list', '--reverse', 'HEAD']).trim().split('\n');
  const all = g(['rev-list', '--all']).trim().split('\n').sort(cmp);
  if (chain.length !== expected.length || JSON.stringify(all) !== JSON.stringify([...chain].sort(cmp))) failed.push('history');
  expected.forEach((want, i) => {
    const raw = g(['cat-file', 'commit', chain[i] ?? head]);
    const split = raw.indexOf('\n\n');
    const lines = (split < 0 ? raw : raw.slice(0, split)).split('\n');
    const message = split < 0 ? '' : raw.slice(split + 2);
    const names = i === 0 ? 'tree,author,committer' : 'tree,parent,author,committer';
    if (lines.length !== (i === 0 ? 3 : 4) || lines.some((l) => l.startsWith(' ')) || lines.map((l) => l.split(' ')[0]).join(',') !== names) {
      failed.push('headers');
    }
    if (i > 0 && lines[1] !== `parent ${chain[i - 1]}`) failed.push('headers');
    const identity = `${name} <${email}> ${want.seconds} +0000`;
    if (lines[lines.length - 2] !== `author ${identity}` || lines[lines.length - 1] !== `committer ${identity}`) failed.push('identity');
    if (message !== `${want.message}\n`) failed.push('message');
    if (scanListsIn(`${lines.slice(-2).join('\n')}\n${message}`, lists).length > 0) failed.push('private text in the commit');
  });
  if (fs.existsSync(path.join(out, '.git', 'logs'))) failed.push('logs');
  const hooks = path.join(out, '.git', 'hooks');
  if (fs.existsSync(hooks) && fs.readdirSync(hooks).length > 0) failed.push('hooks');
  const configLines = g(['config', '--local', '--list']).split('\n').filter((l) => l !== '');
  const configKeys = [
    'core.repositoryformatversion',
    'core.filemode',
    'core.bare',
    'core.ignorecase',
    'core.precomposeunicode',
    'core.logallrefupdates',
  ];
  if (configLines.some((l) => !configKeys.includes(l.split('=')[0].toLowerCase()))) failed.push('config');
  const objectsInfo = path.join(out, '.git', 'objects', 'info');
  if (fs.existsSync(objectsInfo) && fs.readdirSync(objectsInfo).length > 0) failed.push('object store info');
  const allowedTop = ['HEAD', 'config', 'index', 'COMMIT_EDITMSG', 'objects', 'refs'];
  if (fs.readdirSync(path.join(out, '.git')).some((n) => !allowedTop.includes(n))) failed.push('.git entries');
  if (fs.readFileSync(path.join(out, '.git', 'HEAD'), 'utf8') !== 'ref: refs/heads/main\n') failed.push('HEAD');
  const objectCount = g(['rev-list', '--objects', '--all']).trim().split('\n').length;
  const counts = new Map(
    g(['count-objects', '-v'])
      .trim()
      .split('\n')
      .map((l) => l.split(': ') as [string, string]),
  );
  if (
    counts.get('count') !== String(objectCount) ||
    counts.get('in-pack') !== '0' ||
    counts.get('packs') !== '0' ||
    counts.get('garbage') !== '0' ||
    counts.has('alternate')
  ) {
    failed.push('objects');
  }

  expected.forEach((want, i) => {
    const committed = committedFiles(out, chain[i] ?? head);
    const lastOne = i === expected.length - 1;
    if (!sameFiles(committed, want.written) || (lastOne && !sameFiles(readFolder(out, true), want.written))) failed.push('files');
    if (checkFiles(committed, lists, { authorEmail: email }).length > 0) failed.push('committed files');
  });
  return failed;
}

const TREE_RE = /^[0-9a-f]{40}$/;
const sameFile = (a: TreeFile | undefined, b: TreeFile | undefined): boolean =>
  a !== undefined && b !== undefined && a.mode === b.mode && Buffer.from(a.bytes).equals(Buffer.from(b.bytes));

// The paths that differ between two selections, each with A (added), M (changed) or D (removed).
function differences(one: TreeFile[], two: TreeFile[]): { path: string; mark: string }[] {
  const a = new Map(one.map((f) => [f.path, f]));
  const b = new Map(two.map((f) => [f.path, f]));
  return [...new Set([...a.keys(), ...b.keys()])]
    .sort(cmp)
    .filter((p) => !sameFile(a.get(p), b.get(p)))
    .map((p) => ({ path: p, mark: !a.has(p) ? 'A' : !b.has(p) ? 'D' : 'M' }));
}

function emptyFolderKeepingGit(out: string): void {
  for (const n of fs.readdirSync(out)) if (n !== '.git') fs.rmSync(path.join(out, n), { recursive: true, force: true });
}

export function exportRun(argv: string[], env: NodeJS.ProcessEnv, cwd: string): Failure {
  let wrote: string | null = null;
  try {
    const authorOpt = takeOption(argv, '--author');
    const secondOpt = takeOption(authorOpt.rest, '--second');
    const expectOpt = takeOption(secondOpt.rest, '--expect-trees');
    const stripped = expectOpt.rest;
    const listsAt = stripped.indexOf('--lists');
    const positional = listsAt < 0 ? stripped : stripped.filter((_, i) => i !== listsAt && i !== listsAt + 1);
    if (positional.length !== 2 || positional.some((a) => a.startsWith('-'))) {
      throw new Refusal('usage: export <version> <out-folder> --author "<Name> <email>" [--lists <file>] [--second <rev>] [--expect-trees <hash>[,<hash>]]');
    }
    const [version, outArg] = positional;
    if (!versionLib.VERSION_RE.test(version)) throw new Refusal(`${version} is not a version`);
    const commitCount = secondOpt.value === undefined ? 1 : 2;
    const expectTrees = expectOpt.value === undefined ? undefined : expectOpt.value.split(',');
    if (expectTrees !== undefined) {
      if (expectTrees.length !== commitCount) {
        throw new Refusal(`--expect-trees needs ${commitCount} hash${commitCount === 1 ? '' : 'es'}, ${expectTrees.length} given`);
      }
      if (expectTrees.some((h) => !TREE_RE.test(h))) throw new Refusal('--expect-trees: each hash must be 40 lowercase hex digits');
    }
    let root: string;
    try {
      root = String(hardGit(cwd, ['rev-parse', '--show-toplevel'])).trim();
    } catch {
      throw new Refusal('not inside a git repository');
    }
    const ref = `refs/tags/v${version}`;
    let tagged: string;
    try {
      tagged = String(hardGit(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim();
    } catch {
      tagged = '';
    }
    if (tagged === '') throw new Refusal(`no tag v${version} on a commit`);
    const revs = [tagged];
    if (secondOpt.value !== undefined) {
      let later: string;
      try {
        later = String(hardGit(root, ['rev-parse', '--verify', '--quiet', `${secondOpt.value}^{commit}`])).trim();
      } catch {
        later = '';
      }
      if (later === '') throw new Refusal(`--second ${secondOpt.value} is not a commit`);
      revs.push(later);
    }

    const author = authorOpt.value;
    const parsed = author === undefined ? null : AUTHOR_RE.exec(author);
    if (author === undefined || parsed === null || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(author) || parsed[1] !== parsed[1].trim()) {
      throw new Refusal('--author must be "<Name> <email>"');
    }
    const [, name, email] = parsed;

    const privateEmails = revs
      .flatMap((r) => String(hardGit(root, ['log', '-1', '--format=%ae%n%ce', r])).trim().split('\n'))
      .filter((e) => e !== '');
    if (holdsPrivateAddress(author, privateEmails)) {
      throw new Refusal("the author holds the private account's address");
    }
    if (/\p{M}/u.test(email.normalize('NFKD'))) throw new Refusal('--author: the email holds a combining mark');
    if (strippable(name) || strippable(email)) {
      throw new Refusal('--author must not begin or end with a space or one of . , ; : \' " \\');
    }

    const out = path.resolve(cwd, outArg);
    checkOutFolder(out, root);
    const lists = loadLists(listsPath(argv, env), root);

    if (scanListsIn(author, lists).length > 0) throw new Refusal('the author matches the private lists');

    const stages: { exported: TreeFile[]; day: string; exportSeconds: number }[] = [];
    for (const [n, rev] of revs.entries()) {
      const seconds = Number(String(hardGit(root, ['log', '-1', '--format=%ct', rev])).trim());
      const day = new Date(seconds * 1000).toISOString().slice(0, 10);
      const exportSeconds = Date.parse(`${day}T00:00:00Z`) / 1000;
      const tree = readTree(root, rev, wantPath(lists));
      const { exported, findings: unlisted } = selectExport(tree.files, lists);
      const which = commitCount === 2 ? `commit ${n + 1}:\n` : '';
      if (unlisted.length > 0) return { code: 1, out: `${which}${formatFindings(unlisted, lists)}\n`, err: '' };
      const before: Finding[] = [
        // Text findings are read on the written folder, which is left for reading; a link or a
        // submodule is never written.
        ...checkFiles(exported, lists, { authorEmail: email }).filter((f) => f.kind === 'link'),
        ...exported
          .filter((f) => (f.path.split('/').pop() ?? '').toLowerCase() === '.gitattributes')
          .map((f) => ({ path: f.path, line: 0, kind: 'metadata' as const })),
      ];
      if (before.length > 0) return { code: 1, out: `${which}${formatFindings(before, lists)}\n`, err: '' };
      stages.push({ exported, day, exportSeconds });
    }
    if (stages.length === 2) {
      const core = (f: TreeFile): boolean => f.path === 'VERSION' || f.path.startsWith('core/');
      const moved = differences(stages[0].exported.filter(core), stages[1].exported.filter(core));
      if (moved.length > 0) {
        const lines = moved.map((m) => `commit 2 changes ${m.path}`).join('\n');
        return { code: 1, out: `${lines}\ncommit 2 must not change core/ or VERSION: nothing was written\n`, err: '' };
      }
      if (stages[1].exportSeconds < stages[0].exportSeconds) {
        throw new Refusal(`the day of commit 2 (${stages[1].day}) is earlier than the day of commit 1 (${stages[0].day})`);
      }
    }

    const left = `the folder is left for reading: ${out}\n`;
    const template = fs.mkdtempSync(path.join(os.tmpdir(), 'export-template-'));
    const expected: Expected[] = [];
    const trees: string[] = [];
    try {
      for (const [n, stage] of stages.entries()) {
        const { exported, day } = stage;
        // The check again, immediately before the first write; its own answer says whether to make the folder.
        if (n === 0) {
          const missingAtCheck = checkOutFolder(out, root);
          writeFiles(out, exported, missingAtCheck, () => {
            wrote = out;
          });
        } else {
          emptyFolderKeepingGit(out);
          writeFiles(out, exported, false);
        }
        const written = readFolder(out, n > 0);
        const selected = [...exported].sort((a, b) => cmp(a.path, b.path));
        const wantByPath = new Map(selected.map((f) => [f.path, f]));
        const gotByPath = new Map(written.map((f) => [f.path, f]));
        const differing = [...new Set([...wantByPath.keys(), ...gotByPath.keys()])]
          .filter((p) => !sameFile(wantByPath.get(p), gotByPath.get(p)))
          .map((p) => ({ path: p, line: 0, kind: 'metadata' as const }));
        const findings: Finding[] = [
          ...differing,
          ...checkFiles(written, lists, { authorEmail: email }),
          // The change log entry is read on the last commit only: in the two-commit form it is commit 2 that adds it.
          ...(n === stages.length - 1 ? changelogFindings(written, version, commitCount === 2) : []),
        ];
        const which = commitCount === 2 ? `commit ${n + 1}:\n` : '';
        if (findings.length > 0) return { code: 1, out: `${which}${formatFindings(findings, lists)}\n${left}`, err: '' };

        if (n === 0) newRepoGit(out, ['init', '-q', `--template=${template}`]);
        newRepoGit(out, ['add', '--force', '--all']);
        const stamp = `${day}T00:00:00+0000`;
        const message = n === 0 ? `Wideawake ${version}` : `Wideawake ${version}: change log`;
        newRepoGit(out, ['commit', '-q', '--no-verify', '--no-gpg-sign', '-m', message], {
          GIT_AUTHOR_NAME: name,
          GIT_AUTHOR_EMAIL: email,
          GIT_COMMITTER_NAME: name,
          GIT_COMMITTER_EMAIL: email,
          GIT_AUTHOR_DATE: stamp,
          GIT_COMMITTER_DATE: stamp,
        });
        expected.push({ seconds: stage.exportSeconds, message, written });
        trees.push(newRepoGit(out, ['rev-parse', 'HEAD^{tree}']).trim());
      }
      newRepoGit(out, ['tag', `v${version}`]);
    } finally {
      fs.rmSync(template, { recursive: true, force: true });
    }

    const failed = metadataCheck(out, version, name, email, expected, lists);
    if (failed.length > 0) {
      const found: Finding[] = failed.map(() => ({ path: '.git', line: 0, kind: 'metadata' as const }));
      return { code: 1, out: `${formatFindings(found, lists)}\nfailed: ${failed.join(', ')}\n${left}`, err: '' };
    }
    if (expectTrees !== undefined) {
      const wrong = trees.flatMap((t, i) => (t === expectTrees[i] ? [] : [`commit ${i + 1} tree ${t} is not the expected ${expectTrees[i]}`]));
      if (wrong.length > 0) return { code: 1, out: `${wrong.join('\n')}\n${left}`, err: '' };
    }
    if (commitCount === 1) {
      return {
        code: 0,
        out: `exported v${version} to ${out}: one commit, tag v${version}, nothing pushed. Read the folder, then push it yourself.\n`,
        err: '',
      };
    }
    const added = differences(stages[0].exported, stages[1].exported).map((m) => `  ${m.mark} ${m.path}\n`).join('');
    return {
      code: 0,
      out:
        `exported v${version} to ${out}: two commits, tag v${version} on the second, nothing pushed. Read the folder, then push it yourself.\n` +
        `paths that differ in commit 2:\n${added}` +
        trees.map((t, i) => `commit ${i + 1} tree ${t}\n`).join(''),
      err: '',
    };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (wrote !== null) return { code: 2, out: '', err: `${message}: the folder is left for reading: ${wrote}\n` };
    const full = message.endsWith(NOT_CHECKED) ? message : `${message}: ${NOT_CHECKED}`;
    return { code: 2, out: '', err: `${full}\n` };
  }
}
