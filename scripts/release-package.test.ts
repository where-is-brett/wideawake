// scripts/release-package: what it refuses, against small made-up repositories, and what it writes, from this
// checkout with a made-up tag in a clone of it.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { commit, git, scratch, sha256, write } from './repo-kit.ts';

const SCRIPT = fileURLToPath(new URL('release-package', import.meta.url));
const ROOT = path.resolve(import.meta.dirname, '..');
const LONG = 240_000;

// A locale that sorts capitals among small letters, to hold the script to its own.
function run(dir: string, args: string[], script = SCRIPT): { code: number | null; out: string; err: string } {
  const got = spawnSync('/bin/bash', [script, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`, HOME: scratch(), TMPDIR: scratch(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'en_US.UTF-8' },
  });
  return { code: got.status, out: got.stdout, err: got.stderr };
}

function repository(version: string | null = '1.2.3\n'): string {
  const dir = path.join(scratch(), 'repo');
  git(path.dirname(dir), ['init', '-q', '-b', 'main', dir]);
  commit(dir, version === null ? { 'a.md': 'A.\n' } : { VERSION: version });
  return dir;
}

function refused(dir: string, tag: string, say: RegExp): void {
  const out = path.join(scratch(), 'out');
  const got = run(dir, [tag, out]);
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

test('a call without a tag and an out folder is refused', () => {
  const dir = repository();
  for (const args of [[], ['v1.2.3'], ['v1.2.3', 'out', 'more']]) {
    const got = run(dir, args);
    expect(got.err).toMatch(/give a tag and an out folder/);
    expect(got.code).toBe(1);
  }
});

test('a tag of another form is refused', () => {
  const dir = repository();
  for (const tag of ['1.2.3', 'v1.2', 'v1.2.3.4', 'v1.2.3-rc1', 'xv1.2.3', 'v1.2.3\nv1.2.3']) {
    refused(dir, tag, /is not v<number>\.<number>\.<number>/);
  }
});

test('a tag that is not there is refused, a branch of that name included', () => {
  const dir = repository();
  refused(dir, 'v1.2.3', /there is no tag v1\.2\.3/);
  git(dir, ['branch', 'v1.2.3']);
  refused(dir, 'v1.2.3', /there is no tag v1\.2\.3/);
});

test('a tag whose file would have another version than the tag is refused', () => {
  for (const version of ['1.2.4\n', '1.2.30\n', '', null]) {
    const dir = repository(version);
    git(dir, ['tag', 'v1.2.3']);
    refused(dir, 'v1.2.3', /VERSION at v1\.2\.3 is not 1\.2\.3/);
  }
});

test('an out folder that holds something, or is a file, is refused and left as it was', () => {
  const dir = repository();
  git(dir, ['tag', 'v1.2.3']);
  const full = scratch();
  write(full, { '.hidden': 'here\n' });
  const file = path.join(scratch(), 'a-file');
  fs.writeFileSync(file, 'here\n');
  for (const out of [full, file]) {
    const got = run(dir, ['v1.2.3', out]);
    expect(got.err).toMatch(/is not an empty folder/);
    expect(got.code).toBe(1);
  }
  expect(fs.readdirSync(full)).toEqual(['.hidden']);
  expect(fs.readFileSync(file, 'utf8')).toBe('here\n');
});

// The script and its packer are those of a clone, so that a made-up commit can stand on the tag.
test('it writes the package of the tag, alone, and prints the hash of each file inside', () => {
  const version = git(ROOT, ['show', 'HEAD:VERSION']).trim();
  const clone = path.join(scratch(), 'clone');
  git(path.dirname(clone), ['clone', '-q', ROOT, clone]);
  git(clone, ['tag', '-f', `v${version}`]);
  // A later commit and a working tree that say other things than the tag.
  commit(clone, { 'package/README.md': 'Not this.\n', VERSION: '8.8.8\n' });
  write(clone, { VERSION: '9.9.9\n' });
  const script = path.join(clone, 'scripts', 'release-package');
  fs.copyFileSync(SCRIPT, script);
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(clone, 'node_modules'));
  const out = path.join(scratch(), 'out');
  const got = run(clone, [`v${version}`, out], script);
  expect(got.err).toBe('');
  expect(got.code).toBe(0);

  const name = `wideawake-${version}.tgz`;
  expect(fs.readdirSync(out)).toEqual([name]);

  const unpacked = scratch();
  execFileSync('/usr/bin/tar', ['-xzf', path.join(out, name), '-C', unpacked]);
  const inside = path.join(unpacked, 'package');
  const files = fs.readdirSync(inside, { recursive: true, encoding: 'utf8' }).filter((f) => fs.statSync(path.join(inside, f)).isFile());
  // Sorted by their bytes, as LC_ALL=C does.
  files.sort();
  expect(files).toContain('package.json');
  expect(fs.readFileSync(path.join(inside, 'README.md'), 'utf8')).toBe(git(clone, ['show', `v${version}:package/README.md`]));
  expect(got.out).toBe(files.map((f) => `${sha256(fs.readFileSync(path.join(inside, f)))}  ${f}\n`).join(''));
}, LONG);
