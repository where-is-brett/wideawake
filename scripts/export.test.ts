import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The shared hashing helper is plain JavaScript under core/, which this repository's type check must not read.
const dirHash = createRequire(import.meta.url)('../core/scripts/lib/version.mjs').dirHash as (
  dir: string,
  opts: { scope: boolean },
) => { hash: string | null; problems: string[] };

import { GIT_FLAGS, gitEnv } from './export-git.ts';
import { loadLists } from './export-lists.ts';
import { scanListsIn } from './export-scan.ts';

const CLI = path.resolve(import.meta.dirname, 'export.ts');
const GIT = '/usr/bin/git';

const GIT_ENV = {
  PATH: '/usr/bin:/bin',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

const AUTHOR = 'Ana Sample <ana@sample-mail.net>';
const VERSION = '0.1.0';
// The tagged commit is made at 23:30 on the 2nd, five hours behind UTC: the UTC day is the 3rd.
const COMMIT_DATE = '2026-01-02T23:30:00-0500';
const EXPORT_SECONDS = Date.UTC(2026, 0, 3) / 1000;

const baseLists = {
  allow: ['core/', 'VERSION', 'CHANGELOG.md'],
  private: ['secret/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: ['ledger.quillbrook.example'],
  ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'],
  labels: ['com.oldnest.courier'],
  zones: 'none',
};

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-run-'));
}

function git(cwd: string, args: string[], extra?: Record<string, string>, input?: string): string {
  return execFileSync(GIT, args, { cwd, env: { ...GIT_ENV, ...extra }, encoding: 'utf8', input });
}

function gitBytes(cwd: string, args: string[]): Buffer {
  return execFileSync(GIT, args, { cwd, env: GIT_ENV, maxBuffer: 1 << 26 });
}

function writeTree(root: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(root, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

// The change log hash is over VERSION and core/ alone, computed on a tmp copy.
function versionHash(files: Record<string, string>, executable?: string): string {
  const copy = scratch();
  const inVersion: Record<string, string> = {};
  for (const [name, content] of Object.entries(files)) {
    if (name === 'VERSION' || name.startsWith('core/')) inVersion[name] = content;
  }
  writeTree(copy, inVersion);
  if (executable) fs.chmodSync(path.join(copy, executable), 0o755);
  const result = dirHash(copy, { scope: true });
  if (result.hash === null) throw new Error(result.problems.join('; '));
  return result.hash;
}

function changelog(hash: string, version = VERSION): string {
  return `# Change log\n\n## ${version} (2026-01-02)\nHash: ${hash}\n`;
}

type Source = { repo: string };

type RawEntry = { path: string; content: string; mode?: string };

// Entries put straight into the index: links, and names a working folder here cannot hold.
function makeSource(extra?: {
  core?: Record<string, string>;
  hash?: string;
  executable?: string;
  raw?: RawEntry[];
  authorEmail?: string;
}): Source {
  const repo = scratch();
  git(repo, ['init', '-q', '-b', 'main']);
  const core = extra?.core ?? { 'core/x.mjs': 'export const x = 1;\n' };
  const files: Record<string, string> = { ...core, VERSION: `${VERSION}\n` };
  writeTree(repo, { ...files, 'CHANGELOG.md': changelog(extra?.hash ?? versionHash(files, extra?.executable)) });
  if (extra?.executable) fs.chmodSync(path.join(repo, extra.executable), 0o755);
  git(repo, ['add', '--all']);
  for (const entry of extra?.raw ?? []) {
    const oid = git(repo, ['hash-object', '-w', '--stdin'], undefined, entry.content).trim();
    git(repo, ['update-index', '--add', '--cacheinfo', `${entry.mode ?? '100644'},${oid},${entry.path}`]);
  }
  const email = extra?.authorEmail ?? 't@example.com';
  const who = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: email };
  git(repo, ['commit', '-q', '-m', 'seed'], { ...who, GIT_AUTHOR_DATE: COMMIT_DATE, GIT_COMMITTER_DATE: COMMIT_DATE });
  git(repo, ['tag', `v${VERSION}`]);
  return { repo };
}

function writeLists(obj: unknown): string {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, JSON.stringify(obj));
  return file;
}

type Run = { status: number | null; out: string; err: string };

function runExport(repo: string, args: string[], env?: Record<string, string>): Run {
  const run = spawnSync(process.execPath, [CLI, ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: scratch(), TMPDIR: os.tmpdir(), ...env },
  });
  return { status: run.status, out: run.stdout, err: run.stderr };
}

function outFolder(): string {
  return path.join(scratch(), 'out');
}

function plainExport(source: Source, out: string, lists = baseLists, author = AUTHOR): Run {
  return runExport(source.repo, [VERSION, out, '--author', author, '--lists', writeLists(lists)]);
}

function headers(out: string): { head: string[]; message: string } {
  const raw = git(out, ['cat-file', 'commit', 'HEAD']);
  const at = raw.indexOf('\n\n');
  return { head: raw.slice(0, at).split('\n'), message: raw.slice(at + 2) };
}

test('a clean export makes one commit and one tag, with the neutral author, UTC midnight and the exact message', () => {
  const source = makeSource({ core: { 'core/x.mjs': 'export const x = 1;\n', 'core/run.mjs': '#!/usr/bin/env node\n' }, executable: 'core/run.mjs' });
  const out = outFolder();
  const run = plainExport(source, out);
  expect(run.err).toBe('');
  expect(run.status).toBe(0);
  expect(run.out).toBe(`exported v${VERSION} to ${out}: one commit, tag v${VERSION}, nothing pushed. Read the folder, then push it yourself.\n`);

  expect(git(out, ['for-each-ref', '--format=%(refname) %(objectname)']).trim().split('\n').map((l) => l.split(' ')[0])).toEqual([
    'refs/heads/main',
    `refs/tags/v${VERSION}`,
  ]);
  const head = git(out, ['rev-parse', 'HEAD']).trim();
  expect(git(out, ['rev-parse', 'refs/heads/main']).trim()).toBe(head);
  expect(git(out, ['rev-parse', `refs/tags/v${VERSION}`]).trim()).toBe(head);
  expect(git(out, ['cat-file', '-t', `v${VERSION}`]).trim()).toBe('commit');
  expect(git(out, ['rev-list', '--all']).trim().split('\n')).toEqual([head]);

  const { head: lines, message } = headers(out);
  expect(lines.map((l) => l.split(' ')[0])).toEqual(['tree', 'author', 'committer']);
  const identity = `Ana Sample <ana@sample-mail.net> ${EXPORT_SECONDS} +0000`;
  expect(lines[1]).toBe(`author ${identity}`);
  expect(lines[2]).toBe(`committer ${identity}`);
  expect(message).toBe(`Wideawake ${VERSION}\n`);
  const lists = loadLists(writeLists(baseLists), source.repo);
  expect(scanListsIn(lines[1], lists)).toEqual([]);
  expect(scanListsIn(lines[2], lists)).toEqual([]);
  expect(scanListsIn(message, lists)).toEqual([]);

  const inner = fs.readdirSync(path.join(out, '.git'));
  for (const entry of inner) expect(['HEAD', 'config', 'index', 'COMMIT_EDITMSG', 'objects', 'refs']).toContain(entry);
  expect(fs.readFileSync(path.join(out, '.git', 'HEAD'), 'utf8')).toBe('ref: refs/heads/main\n');
  const keys = [
    'core.repositoryformatversion',
    'core.filemode',
    'core.bare',
    'core.ignorecase',
    'core.precomposeunicode',
    'core.logallrefupdates',
  ];
  for (const l of git(out, ['config', '--local', '--list']).trim().split('\n')) {
    expect(keys).toContain(l.split('=')[0].toLowerCase());
  }
  const counts = git(out, ['count-objects', '-v']);
  expect(counts).not.toContain('alternate:');
  expect(counts).toContain('garbage: 0\n');
  const info = path.join(out, '.git', 'objects', 'info');
  expect(fs.existsSync(info) ? fs.readdirSync(info) : []).toEqual([]);
  const objects = git(out, ['rev-list', '--objects', '--all']).trim().split('\n').length;
  expect(counts).toContain(`count: ${objects}\n`);
  expect(counts).toContain('in-pack: 0\n');
  expect(counts).toContain('packs: 0\n');

  expect(fs.existsSync(path.join(out, '.git', 'logs'))).toBe(false);
  const hooks = path.join(out, '.git', 'hooks');
  expect(fs.existsSync(hooks) ? fs.readdirSync(hooks) : []).toEqual([]);
  const config = git(out, ['config', '--local', '--list']);
  expect(config).not.toMatch(/^(remote|user)\./m);

  const tracked = git(out, ['ls-files']).trim().split('\n');
  expect(tracked).toEqual(['CHANGELOG.md', 'VERSION', 'core/run.mjs', 'core/x.mjs']);
  for (const name of tracked) {
    expect(fs.readFileSync(path.join(out, name)).equals(gitBytes(out, ['cat-file', 'blob', `HEAD:${name}`]))).toBe(true);
    expect(fs.readFileSync(path.join(out, name)).equals(fs.readFileSync(path.join(source.repo, name)))).toBe(true);
  }
  expect(fs.statSync(path.join(out, 'core/run.mjs')).mode & 0o777).toBe(0o755);
  expect(fs.statSync(path.join(out, 'core/x.mjs')).mode & 0o777).toBe(0o644);
  expect(git(out, ['ls-tree', 'HEAD', 'core/run.mjs']).startsWith('100755 ')).toBe(true);
});

test("the machine's git settings do not reach the export", () => {
  const source = makeSource();
  const home = scratch();
  const marks = scratch();
  const template = path.join(scratch(), 'template');
  fs.mkdirSync(path.join(template, 'hooks'), { recursive: true });
  const hook = path.join(template, 'hooks', 'post-commit');
  const mark = path.join(marks, 'hook-ran');
  fs.writeFileSync(hook, `#!/bin/sh\necho ran > ${mark}\n`);
  fs.chmodSync(hook, 0o755);
  fs.writeFileSync(
    path.join(home, '.gitconfig'),
    `[user]\n\temail = leak@quillbrook.example\n\tname = Leaky\n[commit]\n\tgpgSign = true\n[init]\n\ttemplateDir = ${template}\n[core]\n\thooksPath = ${path.join(template, 'hooks')}\n[i18n]\n\tcommitEncoding = home-enc\n`,
  );
  const xdg = scratch();
  fs.mkdirSync(path.join(xdg, 'git'));
  fs.writeFileSync(path.join(xdg, 'git', 'config'), '[user]\n\temail = leak@quillbrook.example\n[i18n]\n\tcommitEncoding = xdg-enc\n');
  const system = path.join(scratch(), 'system-config');
  fs.writeFileSync(system, '[user]\n\temail = leak@quillbrook.example\n[i18n]\n\tcommitEncoding = system-enc\n');
  const out = outFolder();
  const run = runExport(
    source.repo,
    [VERSION, out, '--author', AUTHOR, '--lists', writeLists(baseLists)],
    {
      PATH: '/usr/bin:/bin',
      HOME: home,
      TZ: 'Pacific/Fiji',
      GIT_CONFIG_PARAMETERS: "'user.email=leak@quillbrook.example' 'commit.gpgsign=true' 'i18n.commitencoding=params-enc'",
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'user.email',
      GIT_CONFIG_VALUE_0: 'leak@quillbrook.example',
      GIT_CONFIG_KEY_1: 'i18n.commitEncoding',
      GIT_CONFIG_VALUE_1: 'count-enc',
      GIT_TEMPLATE_DIR: template,
      GIT_AUTHOR_DATE: '2001-01-01T00:00:00+0900',
      EMAIL: 'leak@quillbrook.example',
      XDG_CONFIG_HOME: xdg,
      GIT_CONFIG_SYSTEM: system,
    },
  );
  expect(run.err).toBe('');
  expect(run.status).toBe(0);
  const commit = git(out, ['cat-file', 'commit', 'HEAD']);
  expect(commit).not.toContain('leak');
  expect(commit).not.toContain('Leaky');
  expect(commit).not.toContain('gpgsig');
  expect(commit.split('\n\n')[0].split('\n').some((l) => l.startsWith('encoding '))).toBe(false);
  const offsets = commit.split('\n').filter((l) => l.startsWith('author ') || l.startsWith('committer '));
  expect(offsets).toHaveLength(2);
  for (const l of offsets) expect(l.endsWith(` ${EXPORT_SECONDS} +0000`)).toBe(true);
  expect(fs.existsSync(mark)).toBe(false);
  const hooks = path.join(out, '.git', 'hooks');
  expect(fs.existsSync(hooks) ? fs.readdirSync(hooks) : []).toEqual([]);
});

test('a seeded leak stops before any repository is made', () => {
  const source = makeSource({ core: { 'core/x.mjs': 'the quillbrook plan\n' } });
  const out = outFolder();
  const run = plainExport(source, out);
  expect(run.status).toBe(1);
  expect(run.out).toContain('core/x.mjs:1: private-word');
  expect(run.out).toContain(`the folder is left for reading: ${out}`);
  expect(fs.existsSync(out)).toBe(true);
  expect(fs.existsSync(path.join(out, '.git'))).toBe(false);
  expect(fs.existsSync(path.join(out, 'core', 'x.mjs'))).toBe(true);
});

test('a change log hash that does not match the exported core is a changelog finding', () => {
  const source = makeSource({ hash: 'sha256:' + '0'.repeat(64) });
  const out = outFolder();
  const run = plainExport(source, out);
  expect(run.status).toBe(1);
  expect(run.out).toContain('CHANGELOG.md:0: changelog');
  expect(fs.existsSync(path.join(out, '.git'))).toBe(false);
});

test('a missing change log entry for the version is a changelog finding', () => {
  const source = makeSource({ hash: 'sha256:' + '0'.repeat(64) });
  const file = path.join(source.repo, 'CHANGELOG.md');
  fs.writeFileSync(file, changelog('sha256:' + '0'.repeat(64), '0.0.9'));
  git(source.repo, ['add', 'CHANGELOG.md']);
  git(source.repo, ['commit', '-q', '-m', 'log'], { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' });
  git(source.repo, ['tag', '-f', `v${VERSION}`]);
  const out = outFolder();
  const run = plainExport(source, out);
  expect(run.status).toBe(1);
  expect(run.out).toContain('CHANGELOG.md:0: changelog');
});

// From about 170 of these files on, git's automatic maintenance after a commit packs the loose objects.
test('a tree large enough for automatic maintenance still exports as loose objects alone', () => {
  const core: Record<string, string> = {};
  for (let i = 1; i <= 250; i++) core[`core/f${i}.mjs`] = `export const x${i} = ${i};\n`;
  const source = makeSource({ core });
  const out = outFolder();
  const run = plainExport(source, out);
  expect(run.out + run.err).toBe(`exported v${VERSION} to ${out}: one commit, tag v${VERSION}, nothing pushed. Read the folder, then push it yourself.\n`);
  expect(run.status).toBe(0);
  expect(git(out, ['count-objects', '-v'])).toContain('packs: 0\n');
}, 240_000);

describe('refusals', () => {
  function refused(run: Run, message: RegExp, out: string, existed = false): void {
    expect(run.status).toBe(2);
    expect(run.out).toBe('');
    expect(run.err).toMatch(message);
    expect(run.err.trimEnd().endsWith('nothing was checked')).toBe(true);
    if (!existed) expect(fs.existsSync(out)).toBe(false);
  }

  test('an out-folder inside the repository read', () => {
    const source = makeSource();
    const out = path.join(source.repo, 'out');
    refused(plainExport(source, out), /inside a repository/, out);
  });

  test('an out-folder inside another repository', () => {
    const source = makeSource();
    const other = scratch();
    git(other, ['init', '-q']);
    const out = path.join(other, 'deep', 'out');
    refused(plainExport(source, out), /inside a repository/, out);
  });

  test('an out-folder that is not empty', () => {
    const source = makeSource();
    const out = scratch();
    fs.writeFileSync(path.join(out, 'keep.txt'), 'x\n');
    refused(plainExport(source, out), /is not empty/, out, true);
    expect(fs.readdirSync(out)).toEqual(['keep.txt']);
  });

  test('an author email equal to the tagged commit email, in another case', () => {
    const source = makeSource();
    const out = outFolder();
    refused(plainExport(source, out, baseLists, 'Ana Sample <T@EXAMPLE.COM>'), /private account/, out);
  });

  test('an author email at a domain on hosts', () => {
    const source = makeSource();
    const out = outFolder();
    const lists = { ...baseLists, hosts: [...baseLists.hosts, 'mail.sample-corp.example'] };
    refused(plainExport(source, out, lists, 'Ana Sample <ana@mail.sample-corp.example>'), /private lists/, out);
  });

  test('an author name holding the private word', () => {
    const source = makeSource();
    const out = outFolder();
    refused(plainExport(source, out, baseLists, 'Quillbrook Person <q@sample-mail.example>'), /private lists/, out);
  });

  test('an author that is not a name and an address', () => {
    const source = makeSource();
    const out = outFolder();
    refused(plainExport(source, out, baseLists, 'ana@sample-mail.example'), /--author/, out);
  });

  test('a missing tag', () => {
    const source = makeSource();
    const out = outFolder();
    const run = runExport(source.repo, ['0.2.0', out, '--author', AUTHOR, '--lists', writeLists(baseLists)]);
    refused(run, /no tag v0\.2\.0/, out);
  });

  test('a version 0.1', () => {
    const source = makeSource();
    const out = outFolder();
    const run = runExport(source.repo, ['0.1', out, '--author', AUTHOR, '--lists', writeLists(baseLists)]);
    refused(run, /not a version/, out);
  });

  test('a missing lists file', () => {
    const source = makeSource();
    const out = outFolder();
    const missing = path.join(scratch(), 'none.json');
    const run = runExport(source.repo, [VERSION, out, '--author', AUTHOR, '--lists', missing]);
    refused(run, /no export lists/, out);
  });
});

test('an author at an ordinary public domain is the caller\'s to choose', () => {
  const source = makeSource({ core: { 'core/x.mjs': '// write to ana@sample-mail.net\n' } });
  const out = outFolder();
  const run = plainExport(source, out);
  expect(run.err).toBe('');
  expect(run.out).not.toContain(': email');
  expect(run.status).toBe(0);
  expect(fs.readFileSync(path.join(out, 'core', 'x.mjs'), 'utf8')).toContain('ana@sample-mail.net');
});

test('the same address in an exported file is an email finding for another author', () => {
  const source = makeSource({ core: { 'core/x.mjs': '// write to ana@sample-mail.net\n' } });
  const out = outFolder();
  const run = plainExport(source, out, baseLists, 'Bo Sample <bo@sample-mail.net>');
  expect(run.status).toBe(1);
  expect(run.out).toContain('core/x.mjs:1: email');
});

describe('the selected set and the written set', () => {
  test('an allowed link stops the export with nothing written', () => {
    const source = makeSource({ raw: [{ path: 'core/link', content: 'x.mjs', mode: '120000' }] });
    const out = outFolder();
    const run = plainExport(source, out);
    expect(run.status).toBe(1);
    expect(run.out).toContain('core/link:0: link');
    expect(fs.existsSync(out)).toBe(false);
  });

  test('two allowed paths that differ only in case make no repository', () => {
    const source = makeSource({
      raw: [
        { path: 'docs/A.md', content: 'first\n' },
        { path: 'docs/a.md', content: 'second\n' },
      ],
    });
    const out = outFolder();
    const run = plainExport(source, out, { ...baseLists, allow: [...baseLists.allow, 'docs/'] });
    expect(run.status).toBe(2);
    expect(run.err).toContain('two exported paths differ only in case');
    expect(run.err).toContain('nothing was checked');
    expect(!fs.existsSync(out) || fs.readdirSync(out).length === 0).toBe(true);
    expect(fs.existsSync(path.join(out, '.git'))).toBe(false);
  });

  test('an allowed attributes file stops the export with nothing written', () => {
    const source = makeSource({ core: { 'core/x.mjs': 'export const x = 1;\n', 'core/.gitattributes': '* text=auto\n' } });
    const out = outFolder();
    const run = plainExport(source, out, { ...baseLists, allow: [...baseLists.allow] });
    expect(run.status).toBe(1);
    expect(run.out).toContain('core/.gitattributes:0: metadata');
    expect(fs.existsSync(out)).toBe(false);
  });

  test('an error after writing leaves the folder and says so', () => {
    const longName = `core/${'a'.repeat(300)}.mjs`;
    const source = makeSource({ raw: [{ path: longName, content: 'export const a = 1;\n' }] });
    const out = outFolder();
    const run = plainExport(source, out);
    expect(run.status).toBe(2);
    expect(run.out).toBe('');
    expect(run.err.trimEnd().endsWith(`the folder is left for reading: ${out}`)).toBe(true);
    expect(run.err).not.toContain('nothing was checked');
    expect(fs.existsSync(path.join(out, '.git'))).toBe(false);
  });

  test('an out-folder whose parent is missing is refused and the parent is not made', () => {
    const source = makeSource();
    const parent = path.join(scratch(), 'missing');
    const out = path.join(parent, 'out');
    const run = plainExport(source, out);
    expect(run.status).toBe(2);
    expect(run.err).toMatch(/parent/);
    expect(run.err.trimEnd().endsWith('nothing was checked')).toBe(true);
    expect(run.err).not.toContain('left for reading');
    expect(fs.existsSync(parent)).toBe(false);
  });
});

describe('the author', () => {
  function refusedAuthor(author: string, message?: RegExp, authorEmail?: string): void {
    const source = makeSource({ authorEmail });
    const out = outFolder();
    const run = plainExport(source, out, baseLists, author);
    expect(run.status).toBe(2);
    if (message) expect(run.err).toMatch(message);
    expect(fs.existsSync(out)).toBe(false);
  }

  test('the private address anywhere in the author is refused', () => {
    refusedAuthor('t@example.com <ana@sample-mail.example>', /private account/);
  });

  test('the private address in the name, in another case and a fullwidth form, is refused', () => {
    refusedAuthor('T@EXAMPLE.COM Sample <ana@sample-mail.example>', /private account/);
    refusedAuthor(`${String.fromCodePoint(0xff54)}@example.com <ana@sample-mail.example>`, /private account/);
  });

  test('forms of the private address are refused', () => {
    refusedAuthor('Ana Sample <"t"@example.com>', /private account/);
    refusedAuthor('Ana Sample <t@example.com.>');
    refusedAuthor('Ana Sample <t+x@example.com>', /private account/);
    refusedAuthor(`Ana Sample <${String.fromCodePoint(0xff54)}@example.com>`, /private account/);
  });

  test('every address in the author is compared, folded', () => {
    refusedAuthor('Ana "t@example.com" Sample <ana@sample-mail.example>', /private account/);
    refusedAuthor("Ana 't@example.com' Sample <ana@sample-mail.example>", /private account/);
    refusedAuthor('Ana "t"@example.com <ana@sample-mail.example>', /private account/);
    refusedAuthor('Ana t+x@example.com <ana@sample-mail.example>', /private account/);
    refusedAuthor(
      'Ana 12345+pat@users.noreply.example <ana@sample-mail.example>',
      /private account/,
      '12345+pat@users.noreply.example',
    );
  });

  test('the author is searched as one normalised string, by boundaries', () => {
    const quote = (text: string): string => `${String.fromCodePoint(0x201c)}${text}${String.fromCodePoint(0x201d)}`;
    refusedAuthor(`Ana ${quote('t@example.com')} Sample <ana@sample-mail.example>`);
    refusedAuthor(`Ana Sample <${quote('t@example.com')}>`);
    refusedAuthor('Ana t(x)@example.com <ana@sample-mail.example>');
    refusedAuthor('Ana Sample <t@(x)example.com>');
    refusedAuthor('Ana "\\t"@example.com <ana@sample-mail.example>');
    refusedAuthor(`Ana t${String.fromCodePoint(0x301)}@example.com <ana@sample-mail.example>`);
    refusedAuthor(
      'Ana t@xn--bcher-kva.example <ana@sample-mail.example>',
      undefined,
      `t@b${String.fromCodePoint(0xfc)}cher.example`,
    );
  });

  test('separators and comments round the address do not hide it', () => {
    const quote = (text: string): string => `${String.fromCodePoint(0x201c)}${text}${String.fromCodePoint(0x201d)}`;
    refusedAuthor('Ana Sample (t@example.com) <ana@sample-mail.example>');
    refusedAuthor('Ana:t@example.com <ana@sample-mail.example>');
    refusedAuthor('Ana,t@example.com <ana@sample-mail.example>');
    refusedAuthor('Ana/t@example.com <ana@sample-mail.example>');
    refusedAuthor(`Ana ${quote('t@example.com')}Sample <ana@sample-mail.example>`);
  });

  test('a separator before a quoted or commented address does not hide it', () => {
    const open = String.fromCodePoint(0x201c);
    const close = String.fromCodePoint(0x201d);
    refusedAuthor('Ana:"t"@example.com <ana@sample-mail.example>');
    refusedAuthor('Ana,"t"@example.com <ana@sample-mail.example>');
    refusedAuthor('Ana/t(x)@example.com <ana@sample-mail.example>');
    refusedAuthor('Ana:"\\t"@example.com <ana@sample-mail.example>');
    refusedAuthor(`Ana:${open}t${close}@example.com <ana@sample-mail.example>`);
  });

  test('a leading or trailing dash or dot does not hide the address', () => {
    refusedAuthor('Ana -t@example.com <ana@sample-mail.example>');
    refusedAuthor('Ana .t@example.com <ana@sample-mail.example>');
    refusedAuthor('Ana t@example.com- Sample <ana@sample-mail.example>');
  });

  test('marks in the domain do not hide the address', () => {
    refusedAuthor(`Ana t@exa${String.fromCodePoint(0x301)}mple.com <ana@sample-mail.example>`);
    refusedAuthor(`Ana Sample <t@ex${String.fromCodePoint(0xe1)}mple.com>`);
  });

  test('near addresses still export', () => {
    for (const author of ['Ana Sample <t.x@example.com>', 'Ana Sample <t@mail.example.com>']) {
      const source = makeSource();
      const out = outFolder();
      const run = plainExport(source, out, baseLists, author);
      expect(run.err).toBe('');
      expect(run.status).toBe(0);
    }
  });

  test('an address that merely ends with the private address is not the private address', () => {
    const source = makeSource();
    const out = outFolder();
    const run = plainExport(source, out, baseLists, 'Ana Sample <pat@example.com>');
    expect(run.err).toBe('');
    expect(run.status).toBe(0);
  });

  test('dots in other scripts are folded and combining marks in the address are refused', () => {
    refusedAuthor(`Ana Sample <t@example${String.fromCodePoint(0x3002)}com>`);
    refusedAuthor(`Ana Sample <t@example${String.fromCodePoint(0xff0e)}com>`, /private account/);
    refusedAuthor(`Ana Sample <t@example${String.fromCodePoint(0xff61)}com>`, /private account/);
    refusedAuthor(`Ana Sample <t${String.fromCodePoint(0x301)}@example.com>`);
  });

  test('a name or address that git would strip is refused up front', () => {
    refusedAuthor('Ana Sample, <ana@sample-mail.example>', /--author/);
    refusedAuthor('.Ana Sample <ana@sample-mail.example>', /--author/);
    refusedAuthor('Ana Sample <ana@sample-mail.example;>', /--author/);
  });
});

test('the guards of the fresh repository are pinned exactly', () => {
  expect(Object.keys(gitEnv('/h')).sort()).toEqual(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'HOME', 'PATH', 'TZ']);
  expect(gitEnv('/h')).toEqual({
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    HOME: '/h',
    PATH: '/usr/bin:/bin',
    TZ: 'UTC',
  });
  expect(gitEnv('/h', { TZ: 'X' }).TZ).toBe('X');
  expect([...GIT_FLAGS]).toEqual([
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
    '-c',
    'maintenance.auto=false',
    '-c',
    'gc.auto=0',
  ]);
});

test('the source holds no push or remote call', () => {
  const dir = import.meta.dirname;
  const names = fs.readdirSync(dir).filter((n) => /^export.*\.ts$/.test(n) && !n.endsWith('.test.ts'));
  expect(names).toContain('export-git.ts');
  for (const name of names) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    expect(text.match(/(['"`])(push|remote)\1/g)).toBeNull();
  }
});
