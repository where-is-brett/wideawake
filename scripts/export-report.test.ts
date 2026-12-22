import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Refusal, loadLists } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import type { Finding } from './export-scan.ts';
import { checkFiles, formatFindings, readTree, selectExport } from './export-tree.ts';
import type { TreeFile } from './export-tree.ts';

const CLI = path.resolve(import.meta.dirname, 'export.ts');

const GIT_ENV = {
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_DATE: '2026-01-02T03:04:05Z',
  GIT_COMMITTER_DATE: '2026-01-02T03:04:05Z',
};

const base = {
  allow: ['src/', 'notes/'],
  private: ['secret/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: ['ledger.quillbrook.net'],
  ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'],
  labels: ['com.oldnest.courier'],
  zones: ['Pacific/Fiji', 'America/Argentina/Salta', 'Etc/GMT+3'],
};

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-report-'));
}

function git(cwd: string, args: string[], input?: string | Buffer): string {
  return execFileSync('/usr/bin/git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    env: GIT_ENV,
    input,
    encoding: 'utf8',
  });
}

function makeRepo(files: Record<string, string | Uint8Array>, before?: (repo: string) => void): string {
  const repo = scratch();
  git(repo, ['init', '-q', '-b', 'main']);
  for (const [name, content] of Object.entries(files)) {
    const full = path.join(repo, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  git(repo, ['add', '-A']);
  if (before) before(repo);
  git(repo, ['commit', '-q', '-m', 'seed']);
  return repo;
}

function writeLists(obj: unknown): string {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, JSON.stringify(obj));
  return file;
}

function loaded(obj: unknown): Lists {
  const repo = scratch();
  git(repo, ['init', '-q']);
  return loadLists(writeLists(obj), repo);
}

function report(repo: string, rev: string, listsFile: string): { status: number | null; out: string; err: string } {
  const run = spawnSync(process.execPath, [CLI, '--report', rev, '--lists', listsFile], {
    cwd: repo,
    encoding: 'utf8',
    env: { PATH: GIT_ENV.PATH, HOME: scratch() },
  });
  return { status: run.status, out: run.stdout, err: run.stderr };
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

test('report on a tree seeded with every text kind lists each once', () => {
  const key = 'sk-' + 'abcdefghijklmnopqrstuvwx';
  const attribution = 'Co-Authored' + '-By: someone';
  const repo = makeRepo({
    'src/word.txt': 'the quillbrook thing\n',
    'src/old.txt': 'the oldnest thing\n',
    'src/host.txt': 'see ledger.quillbrook.net now\n',
    'src/id.txt': 'id 0f1e2d3c-4b5a-4968-8776-655443322110 here\n',
    'src/label.txt': 'com.oldnest.courier\n',
    'src/home.txt': 'cd /Users/zed/work\n',
    'src/mail.txt': 'write to a@sample-mail.net\n',
    'src/account.txt': 'https://acme.workers.dev\n',
    'src/conf.toml': 'name = "11111111-2222-3333-4444-555555555555"\n',
    'src/key.txt': `${key}\n`,
    'src/zone.txt': 'zone Pacific/Fiji\n',
    'src/attr.txt': `${attribution}\n`,
    'src/invis.txt': `a${String.fromCodePoint(0x200b)}b\n`,
    'src/bin.dat': new Uint8Array([0, 1, 2, 3]),
    'src/pic.svg': '<svg><metadata>x</metadata></svg>\n',
    'notes/quill-brook.md': 'hello\n',
    'extra/readme.txt': 'hello\n',
    'secret/words.txt': 'the quillbrook plan\n',
  });
  const listsFile = writeLists({ ...base, images: ['src/pic.svg'] });
  const run = report(repo, 'HEAD', listsFile);
  expect(run.status).toBe(1);
  expect(run.err).toBe('');
  expect(run.out).toBe(
    [
      'extra/readme.txt:0: unlisted-path',
      `path-sha256:${createHash('sha256').update('notes/quill-brook.md', 'utf8').digest('hex').slice(0, 12)}:0: private-word`,
      'src/account.txt:1: account-host',
      'src/attr.txt:1: ai-attribution',
      'src/bin.dat:0: binary',
      'src/conf.toml:1: id-shape',
      'src/home.txt:1: home-path',
      'src/host.txt:1: private-host',
      'src/host.txt:1: private-word',
      'src/id.txt:1: private-id',
      'src/invis.txt:1: invisible',
      'src/key.txt:1: key-shape',
      'src/label.txt:1: label',
      'src/label.txt:1: old-name',
      'src/mail.txt:1: email',
      'src/old.txt:1: old-name',
      'src/pic.svg:0: image-metadata',
      'src/word.txt:1: private-word',
      'src/zone.txt:1: time-zone',
      'findings: 19',
      '  account-host: 1',
      '  ai-attribution: 1',
      '  binary: 1',
      '  email: 1',
      '  home-path: 1',
      '  id-shape: 1',
      '  image-metadata: 1',
      '  invisible: 1',
      '  key-shape: 1',
      '  label: 1',
      '  old-name: 2',
      '  private-host: 1',
      '  private-id: 1',
      '  private-word: 3',
      '  time-zone: 1',
      '  unlisted-path: 1',
      '',
    ].join('\n'),
  );
  expect(run.out).not.toContain('secret');
  expect(run.out).not.toContain('quillbrook');
  expect(run.out).not.toContain('oldnest');
  expect(run.out).not.toContain('0f1e2d3c');
});

test('report on a clean tree prints no findings and exits 0', () => {
  const repo = makeRepo({ 'src/a.txt': 'hello\n', 'secret/words.txt': 'the quillbrook plan\n' });
  const run = report(repo, 'HEAD', writeLists(base));
  expect(run.status).toBe(0);
  expect(run.out).toBe('no findings\n');
  expect(run.err).toBe('');
});

test('report with no lists file exits 2 and says nothing was checked', () => {
  const repo = makeRepo({ 'src/a.txt': 'hello\n' });
  const run = report(repo, 'HEAD', path.join(scratch(), 'missing.json'));
  expect(run.status).toBe(2);
  expect(run.out).toBe('');
  expect(run.err).toContain('nothing was checked');
});

test('report on a rev that is not a commit exits 2', () => {
  const repo = makeRepo({ 'src/a.txt': 'hello\n' });
  const run = report(repo, 'no-such-rev', writeLists(base));
  expect(run.status).toBe(2);
  expect(run.out).toBe('');
  expect(run.err).toContain('no commit at no-such-rev');
});

test('a documents destination is scanned under its destination path', () => {
  const repo = makeRepo({
    'src/a.txt': 'hello\n',
    'secret/guide.md': 'the quillbrook plan\n',
  });
  const listsFile = writeLists({ ...base, documents: { 'docs/guide.md': 'secret/guide.md' } });
  const run = report(repo, 'HEAD', listsFile);
  expect(run.status).toBe(1);
  expect(run.out).toBe('docs/guide.md:1: private-word\nfindings: 1\n  private-word: 1\n');
  expect(run.out).not.toContain('secret');
});

test('a documents source that is not in the tree exits 2', () => {
  const repo = makeRepo({ 'src/a.txt': 'hello\n' });
  const listsFile = writeLists({ ...base, documents: { 'docs/guide.md': 'secret/guide.md' } });
  const run = report(repo, 'HEAD', listsFile);
  expect(run.status).toBe(2);
  expect(run.out).toBe('');
  expect(run.err).toContain('is not a tracked file');
  expect(run.err).toContain('is not a tracked file: nothing was checked');
});

test('a submodule entry is reported as a link and not read', () => {
  const repo = makeRepo({ 'src/a.txt': 'hello\n' }, (dir) => {
    git(dir, ['update-index', '--add', '--cacheinfo', '160000,0123456789abcdef0123456789abcdef01234567,sub']);
  });
  const run = report(repo, 'HEAD', writeLists({ ...base, allow: ['src/', 'sub'] }));
  expect(run.status).toBe(1);
  expect(run.out).toBe('sub:0: link\nfindings: 1\n  link: 1\n');
});

test('readTree gives the commit, the modes and the bytes', () => {
  const repo = makeRepo({ 'src/a.txt': 'hello\n', 'b.bin': new Uint8Array([0, 255, 7]) });
  const tip = git(repo, ['rev-parse', 'HEAD']).trim();
  const tree = readTree(repo, 'HEAD');
  expect(tree.commit).toBe(tip);
  expect(tree.files.map((f) => f.path)).toEqual(['b.bin', 'src/a.txt']);
  const a = tree.files.find((f) => f.path === 'src/a.txt') as TreeFile;
  expect(a.mode).toBe('100644');
  expect(Array.from(a.bytes)).toEqual(Array.from(bytes('hello\n')));
  const b = tree.files.find((f) => f.path === 'b.bin') as TreeFile;
  expect(Array.from(b.bytes)).toEqual([0, 255, 7]);
});

test('readTree refuses a rev that is not a commit and a rev that starts with a dash', () => {
  const repo = makeRepo({ 'a.txt': 'x\n', 'src/b.txt': 'y\n' });
  for (const rev of ['no-such-rev', '-x', '--all', 'HEAD:src']) {
    let caught: unknown;
    try {
      readTree(repo, rev);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Refusal);
    expect((caught as Refusal).message).toBe(`no commit at ${rev}`);
  }
});

test('readTree refuses a path that is not UTF-8', () => {
  const repo = makeRepo({ 'a.txt': 'x\n' });
  const blob = git(repo, ['hash-object', '-w', '--stdin'], 'x').trim();
  const entry = Buffer.concat([
    Buffer.from(`100644 blob ${blob}\t`),
    Buffer.from([0x66, 0xff, 0x67]),
    Buffer.from([0]),
  ]);
  const tree = git(repo, ['mktree', '-z'], entry).trim();
  const commit = git(repo, ['commit-tree', tree, '-m', 'odd']).trim();
  let caught: unknown;
  try {
    readTree(repo, commit);
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Refusal);
  expect((caught as Refusal).message).toBe('a path in the tree is not UTF-8');
});

test('selectExport keeps allowed files, swaps in document bytes, drops private, flags unlisted', () => {
  const lists = loaded({ ...base, documents: { 'docs/guide.md': 'secret/guide.md' } });
  const files: TreeFile[] = [
    { path: 'src/a.txt', mode: '100644', bytes: bytes('a') },
    { path: 'secret/guide.md', mode: '100755', bytes: bytes('guide') },
    { path: 'secret/other.md', mode: '100644', bytes: bytes('other') },
    { path: 'extra/z.txt', mode: '100644', bytes: bytes('z') },
    { path: 'top.txt', mode: '100644', bytes: bytes('t') },
  ];
  const picked = selectExport(files, lists);
  expect(picked.exported.map((f) => f.path)).toEqual(['docs/guide.md', 'src/a.txt']);
  const doc = picked.exported[0];
  expect(doc.mode).toBe('100755');
  expect(Array.from(doc.bytes)).toEqual(Array.from(bytes('guide')));
  expect(picked.findings).toEqual([
    { path: 'extra/z.txt', line: 0, kind: 'unlisted-path' },
    { path: 'top.txt', line: 0, kind: 'unlisted-path' },
  ]);
});

test('selectExport refuses a documents source that is not in the tree', () => {
  const lists = loaded({ ...base, documents: { 'docs/guide.md': 'secret/guide.md' } });
  let caught: unknown;
  try {
    selectExport([{ path: 'src/a.txt', mode: '100644', bytes: bytes('a') }], lists);
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(Refusal);
  expect((caught as Refusal).message).toContain('is not a tracked file');
});

test('checkFiles scans each file under its own path', () => {
  const lists = loaded(base);
  const found = checkFiles(
    [
      { path: 'src/a.txt', mode: '100644', bytes: bytes('x\nthe quillbrook thing\n') },
      { path: 'src/b.txt', mode: '100644', bytes: bytes('fine\n') },
    ],
    lists,
    {},
  );
  expect(found).toEqual([{ path: 'src/a.txt', line: 2, kind: 'private-word' }]);
});

test('formatFindings sorts by path, line and kind, then counts each kind', () => {
  const findings: Finding[] = [
    { path: 'b.txt', line: 2, kind: 'email' },
    { path: 'a.txt', line: 5, kind: 'label' },
    { path: 'a.txt', line: 5, kind: 'invisible' },
    { path: 'a.txt', line: 0, kind: 'binary' },
    { path: 'b.txt', line: 2, kind: 'binary' },
  ];
  expect(formatFindings(findings, loaded(base))).toBe(
    [
      'a.txt:0: binary',
      'a.txt:5: invisible',
      'a.txt:5: label',
      'b.txt:2: binary',
      'b.txt:2: email',
      'findings: 5',
      '  binary: 2',
      '  email: 1',
      '  invisible: 1',
      '  label: 1',
    ].join('\n'),
  );
  expect(formatFindings([], loaded(base))).toBe('no findings');
});

const FAKE_BLOB = '0123456789abcdef0123456789abcdef01234567';

function mktree(repo: string, entries: [string, string, string][], missing = false): string {
  const text = entries.map(([mode, oid, name]) => `${mode} ${mode === '040000' ? 'tree' : 'blob'} ${oid}\t${name}\n`).join('');
  return git(repo, ['mktree', ...(missing ? ['--missing'] : [])], text).trim();
}

function commitOf(repo: string, tree: string): string {
  return git(repo, ['commit-tree', tree, '-m', 'odd']).trim();
}

function nested(repo: string, names: string[], blob: string): string {
  let tree = mktree(repo, [['100644', blob, names[names.length - 1]]]);
  for (let i = names.length - 2; i >= 0; i--) tree = mktree(repo, [['040000', tree, names[i]]]);
  return tree;
}

test('a path with a dot segment or a git segment is refused and never named', () => {
  const repo = makeRepo({ 'src/a.txt': 'hello\n' });
  const blob = git(repo, ['hash-object', '-w', '--stdin'], 'x').trim();
  const listsFile = writeLists(base);
  for (const names of [
    ['src', '..', 'secret', 'x.txt'],
    ['src', '.git', 'x.txt'],
  ]) {
    const commit = commitOf(repo, nested(repo, names, blob));
    const run = report(repo, commit, listsFile);
    expect(run.status).toBe(2);
    expect(run.out + run.err).not.toContain('secret');
    expect(run.err).toContain('a path in the tree is not safe');
  }
});

test('a path that holds a private word is printed as a hash, never as itself', () => {
  const repo = makeRepo({
    'extra/quillbrook-notes.md': 'hello\n',
    'src/quillbrook-plan.md': 'hello\n',
  });
  const run = report(repo, 'HEAD', writeLists(base));
  const hash = (p: string): string => createHash('sha256').update(p, 'utf8').digest('hex').slice(0, 12);
  expect(run.status).toBe(1);
  expect(run.out).not.toContain('quillbrook');
  expect(run.out).toContain(`path-sha256:${hash('extra/quillbrook-notes.md')}:0: unlisted-path\n`);
  expect(run.out).toContain(`path-sha256:${hash('src/quillbrook-plan.md')}:0: private-word\n`);
});

test('a path with a newline and an escape character cannot forge or spoil the report', () => {
  const name = 'extra/a\nfindings: 0\u001bz.txt';
  const repo = makeRepo({ [name]: 'hello\n' });
  const run = report(repo, 'HEAD', writeLists(base));
  expect(run.status).toBe(1);
  expect(run.out).not.toContain('\u001b');
  expect(run.out.split('\n').some((l) => l.startsWith('findings: 0'))).toBe(false);
  expect(run.out).toContain('path-sha256:');
});

test('output is never cut short when it is read from a pipe', () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 3000; i++) files[`extra/file-${String(i).padStart(5, '0')}.txt`] = 'x\n';
  const repo = makeRepo(files);
  const listsFile = writeLists(base);
  let out = '';
  try {
    out = execFileSync(process.execPath, [CLI, '--report', 'HEAD', '--lists', listsFile], {
      cwd: repo,
      encoding: 'utf8',
      env: { PATH: GIT_ENV.PATH, HOME: scratch() },
      maxBuffer: 1 << 26,
    });
  } catch (e) {
    out = String((e as { stdout?: unknown }).stdout ?? '');
  }
  const lines = out.split('\n').filter((l) => l !== '');
  expect(lines[lines.length - 1]).toBe('  unlisted-path: 3000');
}, 120000);

test('a private blob that is missing from the object store is never read', () => {
  const repo = makeRepo({ 'src/a.txt': 'hello\n' });
  const blob = git(repo, ['hash-object', '-w', '--stdin'], 'hello\n').trim();
  const secret = mktree(repo, [['100644', FAKE_BLOB, 'gone.txt']], true);
  const top = mktree(
    repo,
    [
      ['040000', secret, 'secret'],
      ['040000', mktree(repo, [['100644', blob, 'a.txt']]), 'src'],
    ],
    true,
  );
  const run = report(repo, commitOf(repo, top), writeLists(base));
  expect(run.status).toBe(0);
  expect(run.out).toBe('no findings\n');
});

test('a tree in which every file is private would export nothing and is refused', () => {
  const repo = makeRepo({ 'secret/a.txt': 'hello\n' });
  const run = report(repo, 'HEAD', writeLists(base));
  expect(run.status).toBe(2);
  expect(run.out).toBe('');
  expect(run.err).toContain('the export would hold no files');
});

test('the export mode stops on an unlisted path and writes nothing', () => {
  const repo = makeRepo({ 'src/a.txt': 'hello\n', 'extra/z.txt': 'hello\n' });
  git(repo, ['tag', 'v1.0.0']);
  const out = path.join(scratch(), 'out');
  const run = spawnSync(
    process.execPath,
    [CLI, '1.0.0', out, '--author', 'Pat Doe <pat@example.com>', '--lists', writeLists(base)],
    { cwd: repo, encoding: 'utf8', env: { PATH: GIT_ENV.PATH, HOME: scratch() } },
  );
  expect(run.status).toBe(1);
  expect(run.stdout).toContain('extra/z.txt:0: unlisted-path');
  expect(!fs.existsSync(out) || fs.readdirSync(out).length === 0).toBe(true);
});

test('a path that the path scan flags is withheld, whatever the kind', () => {
  const repo = makeRepo({
    'src/pat@sample-mail.net.md': 'hello\n',
    'src/Users/zed/a.md': 'hello\n',
    'notes/Pacific/Fiji.md': 'hello\n',
    'notes/claude-opus.md': 'hello\n',
  });
  const run = report(repo, 'HEAD', writeLists(base));
  expect(run.status).toBe(1);
  for (const text of ['pat@corp', 'Users/zed', 'Pacific/Fiji', 'claude-opus']) {
    expect(run.out).not.toContain(text);
  }
  expect(run.out.split('\n').filter((l) => l.startsWith('path-sha256:'))).toHaveLength(4);
});

test('a path with a format or default-ignorable character is withheld', () => {
  const marks = [0x061c, 0x3164].map((c) => String.fromCodePoint(c));
  const files: Record<string, string> = {};
  for (const m of marks) files[`extra/a${m}b.txt`] = 'hello\n';
  const repo = makeRepo(files);
  const run = report(repo, 'HEAD', writeLists(base));
  expect(run.status).toBe(1);
  for (const m of marks) expect(run.out).not.toContain(m);
  expect(run.out.split('\n').filter((l) => l.startsWith('path-sha256:'))).toHaveLength(2);
});

test('a path that looks like a withheld name or a report line is withheld', () => {
  const repo = makeRepo({
    'path-sha256:0123456789ab': 'hello\n',
    'extra/x.md:5: email': 'hello\n',
  });
  const run = report(repo, 'HEAD', writeLists(base));
  expect(run.status).toBe(1);
  expect(run.out).not.toContain('path-sha256:0123456789ab');
  expect(run.out).not.toContain('x.md:5: email');
  expect(run.out.split('\n').filter((l) => l.startsWith('path-sha256:'))).toHaveLength(2);
});

test('a path with a no-break space is withheld', () => {
  const space = String.fromCodePoint(0xa0);
  const repo = makeRepo({ [`extra/a${space}b.txt`]: 'hello\n' });
  const run = report(repo, 'HEAD', writeLists(base));
  expect(run.status).toBe(1);
  expect(run.out).not.toContain(space);
  expect(run.out.split('\n').filter((l) => l.startsWith('path-sha256:'))).toHaveLength(1);
});

test('a withheld line sorts by the text as printed', () => {
  const repo = makeRepo({
    'notes/a.md': 'the quillbrook thing\n',
    'src/z.md': 'the quillbrook thing\n',
    'extra/quillbrook.md': 'hello\n',
  });
  const run = report(repo, 'HEAD', writeLists(base));
  const lines = run.out.split('\n');
  expect(lines[0]).toBe('notes/a.md:1: private-word');
  expect(lines[1]).toMatch(/^path-sha256:[0-9a-f]{12}:0: unlisted-path$/);
  expect(lines[2]).toBe('src/z.md:1: private-word');
});
