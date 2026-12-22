import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadLists } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import { scanListsIn, scanText } from './export-scan.ts';
import type { Kind } from './export-scan.ts';

const base = {
  allow: ['docs/'],
  private: ['secret/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: ['ledger.quillbrook.example'],
  ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'],
  labels: ['com.oldnest.courier'],
  zones: ['Pacific/Fiji', 'America/Argentina/Salta', 'Etc/GMT+3'],
};

const uuid = '0f1e2d3c-4b5a-4968-8776-655443322111';

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-shapes-'));
}

function make(over: Record<string, unknown> = {}): Lists {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, JSON.stringify({ ...base, ...over }));
  return loadLists(file, scratch());
}

function kinds(
  file: string,
  text: string,
  lists: Lists = make(),
  opts?: { authorEmail?: string },
): Kind[] {
  return [...new Set(scanText(file, text, lists, opts).map((f) => f.kind))];
}

function has(kind: Kind, file: string, text: string, lists?: Lists, opts?: { authorEmail?: string }) {
  return kinds(file, text, lists, opts).includes(kind);
}

test('home-path: other names are found, allowed and bare names are not', () => {
  for (const t of ['/Users/zed/x', '/home/zed', '-Users-zed-Projects-x', 'C:\\Users\\zed']) {
    expect(scanText('a.md', t, make())).toEqual([{ path: 'a.md', line: 1, kind: 'home-path' }]);
  }
  for (const t of ['/Users/owner/x', '/Users/<name>', '/home/Example/x', '/Users/runner']) {
    expect(has('home-path', 'a.md', t)).toBe(false);
  }
  expect(has('home-path', 'a.md', '/Users/kit')).toBe(true);
  expect(has('home-path', 'a.md', '/Users/kit', make({ homeNames: ['kit'] }))).toBe(false);
});

test('email: made-up addresses are found, allowed forms are not', () => {
  expect(scanText('a.md', 'x ana@quillbrook.net', make()).map((f) => f.kind)).toContain('email');
  expect(has('email', 'a.md', 'a.b+c@sample-mail.net')).toBe(true);
  for (const t of [
    'ana@example.com',
    'x@sub.example.org',
    'x@host.test',
    'x@y.invalid',
    '@types/node',
    'foo@1.2.3',
  ]) {
    expect(has('email', 'a.md', t)).toBe(false);
  }
  const own = 'me@sample-mail.net';
  expect(has('email', 'a.md', own, make(), { authorEmail: own })).toBe(false);
  expect(has('email', 'a.md', 'you@sample-mail.net', make(), { authorEmail: own })).toBe(true);
  const k = kinds('a.md', 'noreply@anthropic.com');
  expect(k).toContain('ai-attribution');
  expect(k).not.toContain('email');
});

test('account-host: account labels are found, example labels are not', () => {
  expect(has('account-host', 'a.md', 'quill.workers.dev')).toBe(true);
  expect(has('account-host', 'a.md', 'team-x.cloudflareaccess.com')).toBe(true);
  for (const t of ['example.workers.dev', 'example-app.pages.dev', '<account>.workers.dev']) {
    expect(has('account-host', 'a.md', t)).toBe(false);
  }
});

test('id-shape: only config files, not under vectors, 32 hex or more', () => {
  expect(has('id-shape', 'deploy/x.toml', `id = "${uuid}"`)).toBe(true);
  expect(has('id-shape', 'a.json', 'a'.repeat(16) + '0123456789abcdef')).toBe(true);
  expect(has('id-shape', '.env.local', `K=${uuid}`)).toBe(true);
  expect(has('id-shape', 'a.ts', uuid)).toBe(false);
  expect(has('id-shape', 'deploy/x.toml', uuid, make({ vectors: ['deploy/x.toml'] }))).toBe(false);
  expect(has('id-shape', 'a.json', 'a'.repeat(15) + '0123456789abcdef')).toBe(false);
});

test('key-shape: headers, token prefixes and long mixed runs are found', () => {
  expect(has('key-shape', 'a.ts', '-----BEG' + 'IN PRIVATE KEY-----')).toBe(true);
  expect(has('key-shape', 'a.ts', 'gh' + 'p_' + 'A'.repeat(36))).toBe(true);
  expect(has('key-shape', 'a.ts', 'Ab1'.repeat(14))).toBe(true);
  expect(has('key-shape', 'a.ts', '-----BEG' + 'IN PRIVATE KEY-----', make({ vectors: ['a.ts'] }))).toBe(false);
  expect(has('key-shape', 'a.ts', 'sha512-' + 'Ab1'.repeat(30))).toBe(false);
  expect(has('key-shape', 'a.ts', 'abcdef0123456789'.repeat(4))).toBe(false);
  expect(has('key-shape', 'a.ts', 'a'.repeat(60))).toBe(false);
  expect(has('key-shape', 'a.ts', 'core/scripts/test/readers/one-two-three-four-five.mjs')).toBe(false);
});

test('time-zone: region names are found, UTC is not', () => {
  for (const t of ['Pacific/Fiji', 'America/Argentina/Salta', 'Etc/GMT+3']) {
    expect(has('time-zone', 'a.md', t)).toBe(true);
  }
  for (const t of ['UTC', 'Etc/UTC', 'Europe']) {
    expect(has('time-zone', 'a.md', t)).toBe(false);
  }
});

test('ai-attribution: attribution lines and model names are found', () => {
  for (const t of [
    'Co-Authored-By: X <a@example.com>',
    'Generated with [Claude Code]',
    'claude-opus-9',
    'GPT-5',
    'Claude Sonnet 9',
  ]) {
    expect(has('ai-attribution', 'a.md', t)).toBe(true);
  }
  for (const t of ['.claude/settings.json', 'CLAUDE.md', 'the claude folder']) {
    expect(has('ai-attribution', 'a.md', t)).toBe(false);
  }
});

test('invisible: the first and last of each range are found', () => {
  const ranges: [number, number][] = [
    [0x0, 0x8],
    [0xb, 0xc],
    [0xe, 0x1f],
    [0x7f, 0x9f],
    [0xad, 0xad],
    [0x200b, 0x200f],
    [0x2028, 0x2029],
    [0x202a, 0x202e],
    [0x2060, 0x2064],
    [0x2066, 0x2069],
    [0xfeff, 0xfeff],
    [0xfe00, 0xfe0f],
    [0xe0000, 0xe007f],
  ];
  for (const [lo, hi] of ranges) {
    for (const cp of [lo, hi]) {
      const text = 'a' + String.fromCodePoint(cp) + 'b';
      expect(scanText('a.md', text, make())).toEqual([{ path: 'a.md', line: 1, kind: 'invisible' }]);
    }
  }
  for (const t of ['a\tb', 'a\nb', 'caf' + String.fromCodePoint(0xe9)]) {
    expect(has('invisible', 'a.md', t)).toBe(false);
  }
});

test('a long line with no @ scans in linear time', () => {
  for (const text of ['a'.repeat(200000), 'a.'.repeat(100000) + '@']) {
    const start = performance.now();
    scanText('a.md', text, make());
    expect(performance.now() - start).toBeLessThan(8000);
  }
}, 120000);

test('scanListsIn gives only the five list kinds', () => {
  expect(scanListsIn('Wideawake <123+me@users.noreply.github.com>', make())).toEqual([]);
});

test('vectors exempts every shape kind except invisible', () => {
  const lists = make({ vectors: ['vec/a.ts'] });
  const text = '/Users/zed a.b+c@sample-mail.net Europe/Paris GPT-5';
  expect(scanText('vec/a.ts', text, lists)).toEqual([]);
  expect(scanText('vec/a.ts', text + ' quillbrook', lists)).toEqual([
    { path: 'vec/a.ts', line: 1, kind: 'private-word' },
  ]);
  const hidden = 'a' + String.fromCodePoint(0x200b);
  expect(scanText('vec/a.ts', hidden, lists)).toEqual([
    { path: 'vec/a.ts', line: 1, kind: 'invisible' },
  ]);
});

test('home-path: case, kebab words and escaped forms', () => {
  for (const t of ["fetch('/users/me')", "'/api/users/list'", 'list-users-page', '.nav-home-link {}']) {
    expect(has('home-path', 'a.md', t)).toBe(false);
  }
  for (const t of ['\\/Users\\/zed\\/x', '%2FUsers%2Fzed%2Fx', '%2fUsers%2fzed%2fx']) {
    expect(has('home-path', 'a.md', t)).toBe(true);
  }
});

test('key-shape: sk- needs a left boundary, headers are loose', () => {
  for (const t of [
    'ask-the-coordinator-before-anything-else-at-all',
    'the-task-description-for-the-reviewer-and-more',
  ]) {
    expect(has('key-shape', 'a.md', t)).toBe(false);
  }
  expect(has('key-shape', 'a.md', '----- BEG' + 'IN PRIVATE KEY -----')).toBe(true);
  expect(has('key-shape', 'a.md', '-----beg' + 'in private key-----')).toBe(true);
});

test('id-shape: a dash beside the id does not hide it', () => {
  expect(has('id-shape', 'a.toml', 'prod-' + uuid)).toBe(true);
  expect(has('id-shape', 'a.yaml', uuid + '-x')).toBe(true);
  expect(has('id-shape', '.dev.vars', `K=${uuid}`)).toBe(true);
  expect(has('id-shape', 'x/prod.vars', `K=${uuid}`)).toBe(true);
});

test('ai-attribution: quoted and list-marked lines, wide spaces', () => {
  for (const t of ['> Co-Authored-By: Zed', '- Co-Authored-By: Zed', '\t* > Co-Authored-By: Zed', 'Generated  with Claude']) {
    expect(has('ai-attribution', 'a.md', t)).toBe(true);
  }
});

test('key-shape: runs of 32 or more, with - and _, but not 31 or plain paths', () => {
  // 40 characters, digits, lower and upper case
  expect(has('key-shape', 'a.md', 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7bC9d')).toBe(true);
  // 33 characters, digits, lower and upper case, one - and one _
  expect(has('key-shape', 'a.json', 'aB3dE5fG7hJ9kL-mN4pQ6rS8tU1vW_xY5')).toBe(true);
  // 32 characters, digits, lower and upper case
  expect(has('key-shape', 'a.md', 'Qw7ErT2yUi9OpA4sDf6GhJ1kLz8XcV3b')).toBe(true);
  // 31 characters, digits, lower and upper case
  expect(has('key-shape', 'a.md', 'Qw7ErT2yUi9OpA4sDf6GhJ1kLz8XcV3')).toBe(false);
  // 40 characters, lower-case kebab path
  expect(has('key-shape', 'a.md', 'docs/superpowers/plans/2026-12-17-public')).toBe(false);
  // 7-character integrity prefix, then 40 characters, digits, lower and upper case
  expect(has('key-shape', 'a.json', 'sha512-aB3dE5fG7hJ9kL2mN4pQ6rS8tU1vW3xY5zA7bC9d')).toBe(false);
});

const P256 = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE';

test('P-256 header: the bare header is public, a longer run or a changed letter is not', () => {
  expect(has('key-shape', 'a.ts', `const H = '${P256}';`)).toBe(false);
  expect(has('key-shape', 'a.ts', '`' + P256 + "${'A'.repeat(85)}`")).toBe(false);
  expect(has('key-shape', 'a.ts', `const K = '${P256}${'A'.repeat(86)}';`)).toBe(true);
  expect(has('key-shape', 'a.ts', `const H = '${P256.slice(0, -1)}F';`)).toBe(true);
});
