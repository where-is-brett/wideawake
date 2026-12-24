// scripts/release-files against small made-up repositories: what it refuses, and what it writes.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { commit, git, scratch, sha256, write } from './repo-kit.ts';
import { DEV_TOOLS } from '../core/scripts/test/dev-tools.mjs';

const SCRIPT = fileURLToPath(new URL('release-files', import.meta.url));

const CORE = 'export const a = 1;\n';

// The hash of a version with these files, written out as core/scripts/lib/version.mjs says it.
const hashOf = (core: string): string =>
  `sha256:${sha256(`100644 ${sha256('1.2.3\n')} VERSION\n100644 ${sha256(core)} core/a.mjs\n`)}`;
const HASH = hashOf(CORE);
const OTHER = `sha256:${'0'.repeat(64)}`;

// A change log whose entry for 1.2.3 has these lines below its heading.
const logWith = (lines: string): string => `# Changelog

## 1.2.30 (2026-03-01)
Hash: ${OTHER}
A later one.

## 1.2.3 (2026-02-01)
${lines}It does one thing.

## 1.2.0 (2026-01-01)
Hash: ${OTHER}
Approved: the maintainer, 2026-01-01
The first one.
`;
const LOG = logWith(`Hash: ${HASH}\n`);

// A repository on main, with origin/main at the same commit and nothing tagged.
function repository(files: Record<string, string | null> = {}): { dir: string; head: string } {
  const dir = path.join(scratch(), 'repo');
  git(path.dirname(dir), ['init', '-q', '-b', 'main', dir]);
  const all = { VERSION: '1.2.3\n', 'core/a.mjs': CORE, 'CHANGELOG.md': LOG, ...files };
  const head = commit(dir, Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null)) as Record<string, string>);
  git(dir, ['update-ref', 'refs/remotes/origin/main', head]);
  return { dir, head };
}

function run(dir: string, tag: string, out: string): { code: number | null; err: string } {
  const got = spawnSync('/bin/bash', [SCRIPT, tag, out], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: scratch(), TMPDIR: os.tmpdir(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...DEV_TOOLS },
  });
  return { code: got.status, err: got.stderr };
}

function refused(dir: string, tag: string, say: RegExp): void {
  const out = path.join(scratch(), 'out');
  const got = run(dir, tag, out);
  expect(got.err).toMatch(say);
  expect(got.code).toBe(1);
  expect(fs.existsSync(out)).toBe(false);
}

test('it is a program, for bash, that stops at the first failure', () => {
  expect(fs.statSync(SCRIPT).mode & 0o111).not.toBe(0);
  const lines = fs.readFileSync(SCRIPT, 'utf8').split('\n');
  expect(lines[0]).toBe('#!/usr/bin/env bash');
  expect(lines).toContain('set -euo pipefail');
});

test('a tag of another form is refused', () => {
  const { dir } = repository();
  for (const tag of ['1.2.3', 'v1.2', 'v1.2.3.4', 'v1.2.3-rc1', 'v1.2.x', 'va.b.c', 'xv1.2.3', 'v1.2.3\nv1.2.3']) {
    refused(dir, tag, /is not v<number>\.<number>\.<number>/);
  }
});

test('a tag that is not there is refused, a branch of that name included', () => {
  const { dir } = repository();
  refused(dir, 'v1.2.3', /there is no tag v1\.2\.3/);
  git(dir, ['branch', 'v1.2.3']);
  refused(dir, 'v1.2.3', /there is no tag v1\.2\.3/);
});

test('a tag whose commit is not on origin/main is refused', () => {
  const { dir } = repository();
  git(dir, ['checkout', '-q', '-b', 'side']);
  commit(dir, { 'side.md': 'Aside.\n' });
  git(dir, ['tag', 'v1.2.3']);
  refused(dir, 'v1.2.3', /not on origin\/main/);
  git(dir, ['update-ref', '-d', 'refs/remotes/origin/main']);
  refused(dir, 'v1.2.3', /not on origin\/main/);
});

test('a VERSION at the tag that is not the number of the tag is refused', () => {
  for (const version of ['1.2.4\n', '1.2.30\n', 'v1.2.3\n', '', null]) {
    const { dir } = repository({ VERSION: version });
    git(dir, ['tag', 'v1.2.3']);
    refused(dir, 'v1.2.3', /VERSION at v1\.2\.3 is not 1\.2\.3/);
  }
});

test('a change log without a section for the version, or with an empty one, is refused', () => {
  const logs = [
    null,
    '# Changelog\n',
    '# Changelog\n\n## 1.2.30 (2026-03-01)\nA later one.\n',
    '# Changelog\n\n## 1.2.3 (2026-02-01)\n## 1.2.0 (2026-01-01)\nThe first one.\n',
    '# Changelog\n\n## 1.2.3 (2026-02-01)\n\n  \n\n## 1.2.0 (2026-01-01)\nThe first one.\n',
    '# Changelog\n\n## 1.2.3 (2026-02-01)\n',
  ];
  for (const log of logs) {
    const { dir } = repository({ 'CHANGELOG.md': log });
    git(dir, ['tag', 'v1.2.3']);
    refused(dir, 'v1.2.3', /CHANGELOG\.md at v1\.2\.3 has no section for 1\.2\.3, or an empty one/);
  }
});

test('a section whose Hash line is missing, doubled, malformed or of another value is refused', () => {
  const cases: [string, RegExp][] = [
    ['', /1\.2\.3 has no Hash line/],
    [`Hash: ${HASH}\nHash: ${HASH}\n`, /1\.2\.3 has a second Hash line/],
    ['Hash: x\n', /the line is not "Hash: sha256:" and 64 lower-case hex digits/],
    [`Hash: ${OTHER}\n`, new RegExp(`the core at v1\\.2\\.3 is ${HASH}, and CHANGELOG\\.md says ${OTHER}`)],
  ];
  for (const [lines, say] of cases) {
    const { dir } = repository({ 'CHANGELOG.md': logWith(lines) });
    git(dir, ['tag', 'v1.2.3']);
    refused(dir, 'v1.2.3', say);
  }
});

// A freeze marks what it cannot know yet as "<open: ...>". The change log's reader takes such a line.
test('a section that still holds a mark "<open" is refused, wherever it stands; one in another section is not', () => {
  const open = [
    `Hash: ${HASH}\nSafe mid-piece: no\nApproved: <open: the yes and its date>\n`,
    `Hash: ${HASH}\n\nThree walks. <open: after the last run> It ran.\n`,
    `Hash: ${HASH}\n\n<Open>\n`,
  ];
  for (const lines of open) {
    const { dir } = repository({ 'CHANGELOG.md': logWith(lines) });
    git(dir, ['tag', 'v1.2.3']);
    refused(dir, 'v1.2.3', /the section for 1\.2\.3 in CHANGELOG\.md at v1\.2\.3 still has an open place: .*<open/i);
  }
  const { dir } = repository({
    'CHANGELOG.md': logWith(`Hash: ${HASH}\n\nType \`<commit>\`.\n`).replace('A later one.', '<open: later>'),
  });
  git(dir, ['tag', 'v1.2.3']);
  expect(run(dir, 'v1.2.3', scratch())).toEqual({ code: 0, err: '' });
});

test('the hash is of the core at the tag, not of the working tree', () => {
  const { dir } = repository({ 'core/a.mjs': 'export const a = 2;\n' });
  git(dir, ['tag', 'v1.2.3']);
  write(dir, { 'core/a.mjs': CORE });
  refused(dir, 'v1.2.3', new RegExp(`the core at v1\\.2\\.3 is ${hashOf('export const a = 2;\n')}`));
});

// The change log of this repository, with a made-up core: the entry of 0.1.0 is read as it stands.
test('the real entry of 0.1.0 is read, and passes with its own hash in the place of the published one', () => {
  const real = fs.readFileSync(fileURLToPath(new URL('../CHANGELOG.md', import.meta.url)), 'utf8');
  const published = 'sha256:b2808f828fe9429eb4354e635a05350418660ecd300e9612fa1ab77de3485c6a';
  expect(real).toContain(`Hash: ${published}\n`);
  const made = `sha256:${sha256(`100644 ${sha256('0.1.0\n')} VERSION\n100644 ${sha256(CORE)} core/a.mjs\n`)}`;

  const as = repository({ VERSION: '0.1.0\n', 'CHANGELOG.md': real });
  git(as.dir, ['tag', 'v0.1.0']);
  refused(as.dir, 'v0.1.0', new RegExp(`is ${made}, and CHANGELOG\\.md says ${published} for 0\\.1\\.0`));

  const own = repository({ VERSION: '0.1.0\n', 'CHANGELOG.md': real.replace(published, made) });
  git(own.dir, ['tag', 'v0.1.0']);
  const out = scratch();
  expect(run(own.dir, 'v0.1.0', out).code).toBe(0);
  expect(fs.readFileSync(path.join(out, 'notes.md'), 'utf8')).toContain(`Hash: ${made}\nSafe mid-piece: no\n`);
});

test('an out folder that holds something, or is a file, is refused and left as it was', () => {
  const { dir } = repository();
  git(dir, ['tag', 'v1.2.3']);
  const full = scratch();
  write(full, { '.hidden': 'here\n' });
  const file = path.join(scratch(), 'a-file');
  fs.writeFileSync(file, 'here\n');
  for (const out of [full, file]) {
    const got = run(dir, 'v1.2.3', out);
    expect(got.err).toMatch(/is not an empty folder/);
    expect(got.code).toBe(1);
  }
  expect(fs.readdirSync(full)).toEqual(['.hidden']);
  expect(fs.readFileSync(file, 'utf8')).toBe('here\n');
});

for (const kind of ['lightweight', 'annotated']) {
  test(`with an ${kind} tag it writes a bundle to clone from, and the notes with its hash`, () => {
    const { dir, head } = repository();
    git(dir, ['tag', ...(kind === 'annotated' ? ['-a', '-m', 'A version'] : []), 'v1.2.3']);
    const tagged = git(dir, ['rev-parse', 'refs/tags/v1.2.3']).trim();
    // main has moved on, and the working tree says other things than the tag.
    git(dir, ['update-ref', 'refs/remotes/origin/main', commit(dir, { 'later.md': 'Later.\n' })]);
    write(dir, { VERSION: '9.9.9\n', 'core/a.mjs': 'changed\n', 'CHANGELOG.md': '## 1.2.3\nNot this.\n' });
    const out = scratch();
    expect(run(dir, 'v1.2.3', out).code).toBe(0);
    expect(fs.readdirSync(out).sort()).toEqual(['notes.md', 'wideawake-1.2.3.bundle']);

    const bundle = path.join(out, 'wideawake-1.2.3.bundle');
    expect(git(dir, ['bundle', 'list-heads', bundle]).trim().split('\n').sort()).toEqual(
      [`${head} HEAD`, `${head} refs/heads/main`, `${tagged} refs/tags/v1.2.3`].sort(),
    );
    const clone = path.join(scratch(), 'clone');
    git(path.dirname(clone), ['clone', '-q', bundle, clone]);
    expect(git(clone, ['symbolic-ref', 'HEAD']).trim()).toBe('refs/heads/main');
    expect(git(clone, ['rev-parse', 'HEAD']).trim()).toBe(head);
    expect(git(clone, ['rev-parse', 'refs/tags/v1.2.3']).trim()).toBe(tagged);
    expect(git(clone, ['cat-file', '-t', tagged]).trim()).toBe(kind === 'annotated' ? 'tag' : 'commit');
    expect(git(clone, ['show', 'HEAD:VERSION'])).toBe('1.2.3\n');

    expect(fs.readFileSync(path.join(out, 'notes.md'), 'utf8')).toBe(
      `Hash: ${HASH}\nIt does one thing.\n\n` +
        '**To install:** clone this repository, or download `wideawake-1.2.3.bundle` below and run `git clone wideawake-1.2.3.bundle wideawake`. The "Source code" archives cannot be installed from: Wideawake reads the git history, which they leave out.\n\n' +
        `SHA-256 of \`wideawake-1.2.3.bundle\`: \`${sha256(fs.readFileSync(bundle))}\`\n`,
    );
  });
}

test('the out folder is made when it is not there, also as a path from where it runs', () => {
  const { dir } = repository();
  git(dir, ['tag', 'v1.2.3']);
  expect(run(dir, 'v1.2.3', 'made/out').code).toBe(0);
  expect(fs.readdirSync(path.join(dir, 'made', 'out')).sort()).toEqual(['notes.md', 'wideawake-1.2.3.bundle']);
});
