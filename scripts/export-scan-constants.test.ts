import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadLists } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import { scanText } from './export-scan.ts';
import type { Kind } from './export-scan.ts';

const base = {
  allow: ['docs/'],
  private: ['secret/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: ['ledger.quillbrook.example'],
  ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'],
  labels: ['com.oldnest.courier'],
  zones: 'none',
};

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-constants-'));
}

function make(over: Record<string, unknown> = {}): Lists {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, JSON.stringify({ ...base, ...over }));
  return loadLists(file, scratch());
}

function kinds(file: string, text: string): Kind[] {
  return [...new Set(scanText(file, text, make()).map((f) => f.kind))];
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const body = 'Zk3pQ9vLm2XcT7bHn4RdW8sYa5JfU6gE1iO0tNqVxMzKyBwAeCrDhFlGjIuSoP12';

test('the two base64 alphabets alone are not key-shaped', () => {
  for (const a of [B64, B64URL]) {
    expect(kinds('a.ts', `const A = '${a}';`)).not.toContain('key-shape');
    expect(kinds('a.ts', `const A = "${a}";`)).not.toContain('key-shape');
  }
});

test('an alphabet changed, extended or doubled is still key-shaped', () => {
  for (const a of [B64, B64URL]) {
    const changed = 'B' + a.slice(1);
    const swapped = a.slice(0, 5) + a[6] + a[5] + a.slice(7);
    for (const t of [changed, swapped, a + 'x', a + a, 'x' + a]) {
      expect(kinds('a.ts', `const A = '${t}';`)).toContain('key-shape');
    }
  }
});

test('public key header lines alone are not key-shaped', () => {
  expect(kinds('a.ts', "'-----BEGIN PUBLIC KEY-----'")).not.toContain('key-shape');
  expect(kinds('a.ts', "'-----END PUBLIC KEY-----'")).not.toContain('key-shape');
  const re = String.raw`/^-----BEGIN PUBLIC KEY-----\r?\n([A-Za-z0-9+/=\r\n]+)-----END PUBLIC KEY-----\s*$/`;
  expect(kinds('a.ts', re)).not.toContain('key-shape');
});

test('a key body after a public key header is still found', () => {
  const same = scanText('a.txt', `-----BEGIN PUBLIC KEY-----${body}`, make());
  expect(same.map((f) => [f.line, f.kind])).toContainEqual([1, 'key-shape']);
  const next = scanText('a.txt', `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----`, make());
  expect(next.map((f) => [f.line, f.kind])).toContainEqual([2, 'key-shape']);
});

test('every other header is still found', () => {
  for (const h of [
    '-----BEGIN PRIVATE KEY-----',
    '-----BEGIN RSA PRIVATE KEY-----',
    '-----BEGIN EC PRIVATE KEY-----',
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    '-----BEGIN CERTIFICATE-----',
  ]) {
    expect(kinds('a.txt', h)).toContain('key-shape');
  }
});

test('the contributor covenant host is not a host finding', () => {
  expect(
    kinds('CODE_OF_CONDUCT.md', 'https://www.contributor-covenant.org/version/2/1/code_of_conduct/'),
  ).not.toContain('host');
});

test('the two exact contributor covenant hosts pass in a URL and as a bare name', () => {
  for (const h of ['contributor-covenant.org', 'www.contributor-covenant.org']) {
    expect(kinds('a.md', `https://${h}/version/2/1/code_of_conduct/`)).not.toContain('host');
    expect(kinds('a.md', `see ${h} for the text`)).not.toContain('host');
  }
});

test('look-alikes and other subdomains of the covenant host are still host findings', () => {
  for (const h of [
    'contributor-covenant.org-mirror.com',
    'xcontributor-covenant.org',
    'contributor-covenant.org.example-mirror.com',
    'docs.contributor-covenant.org',
    'www.docs.contributor-covenant.org',
  ]) {
    expect(kinds('a.md', `https://${h}/version/2/1/`)).toContain('host');
    expect(kinds('a.md', `see ${h} for the text`)).toContain('host');
  }
});
