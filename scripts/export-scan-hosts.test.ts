import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadLists } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import { scanText } from './export-scan.ts';

const base = {
  allow: ['docs/'],
  private: ['secret/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: ['ledger.quillbrook.net'],
  ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'],
  labels: ['com.oldnest.courier'],
  zones: 'none',
};

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-hosts-'));
}

function make(over: Record<string, unknown> = {}): Lists {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, JSON.stringify({ ...base, ...over }));
  return loadLists(file, scratch());
}

function kinds(file: string, text: string, lists: Lists = make()): string[] {
  return [...new Set(scanText(file, text, lists).map((f) => f.kind as string))];
}

test('host is found: bare name in prose', () => {
  expect(kinds('a.md', 'see build.sample-mail.net for it')).toContain('host');
});

test('host is found: URL host in code', () => {
  expect(kinds('a.ts', "fetch('https://ops.sample-corp.net/x')")).toContain('host');
});

test('host is found: bare name in a config file', () => {
  expect(kinds('a.toml', 'host = "sample-mail.net"')).toContain('host');
});

test('host is found: URL with credentials, subdomain and port', () => {
  expect(kinds('a.md', 'a link: https://user:pw@deep.sample-corp.net:8443/p')).toContain('host');
});

test('no host: property chain', () => {
  expect(kinds('a.md', 'when `state.me.owner === true`')).not.toContain('host');
});

test('no host: file names', () => {
  expect(kinds('a.md', 'edit export-scan.ts and wrangler.toml')).not.toContain('host');
});

test('no host: bare name in code', () => {
  expect(kinds('a.ts', 'const h = sample-mail.net')).not.toContain('host');
});

test('no host: email gives email only', () => {
  const k = kinds('a.md', 'ana@sample-mail.net');
  expect(k).not.toContain('host');
  expect(k).toContain('email');
});

test('no host: listed private host gives private-host only', () => {
  const k = kinds('a.md', 'ledger.quillbrook.net');
  expect(k).not.toContain('host');
  expect(k).toContain('private-host');
});

test('no host: a listed word inside the name gives private-word only', () => {
  const k = kinds('a.md', 'see quillbrook.net');
  expect(k).not.toContain('host');
  expect(k).toContain('private-word');
});

test('no host: account host gives account-host only', () => {
  const k = kinds('a.md', 'quill.workers.dev');
  expect(k).not.toContain('host');
  expect(k).toContain('account-host');
});

test('no host: public and reserved names', () => {
  expect(
    kinds(
      'a.md',
      'see https://developers.cloudflare.com/workers/ and www.w3.org and example.com and x.example.test',
    ),
  ).not.toContain('host');
});

test('no host: a line under vectors', () => {
  expect(kinds('vec/a.md', 'build.sample-mail.net', make({ vectors: ['vec/'] }))).not.toContain('host');
});

test('no host: IP addresses', () => {
  expect(kinds('a.md', 'served at 127.0.0.1 and http://10.0.0.1/x')).not.toContain('host');
});

test('no host: bare provider names', () => {
  expect(kinds('a.md', 'the bare workers.dev and cloudflareaccess.com names')).not.toContain('host');
});

test('host is found: wildcard certificate name', () => {
  expect(kinds('a.md', 'a wildcard cert for *.sample-corp.net')).toContain('host');
});

test('host is found: cookie domain with a leading dot', () => {
  expect(kinds('a.toml', 'cookie_domain = ".sample-corp.net"')).toContain('host');
});

test('host is found: name with a leading underscore label', () => {
  expect(kinds('a.md', 'add a TXT record at _dmarc.sample-corp.net')).toContain('host');
});

test('host is found: URL host followed by a query', () => {
  expect(kinds('a.ts', "fetch('https://ops.sample-corp.net?to=ana@example.com')")).toContain('host');
});

test('host is found: postgres URL', () => {
  expect(kinds('a.ts', "const db = 'postgres://u:pw@db.sample-corp.net/x'")).toContain('host');
});

test('host is found: sftp URL', () => {
  expect(kinds('a.ts', "const s = 'sftp://deploy.sample-corp.net'")).toContain('host');
});

test('host is found: URL host with an underscore label', () => {
  expect(kinds('a.ts', "const u = 'https://my_app.sample-corp.net'")).toContain('host');
});

test('host is found: JSON-escaped slashes in a URL', () => {
  expect(kinds('a.ts', '{"u":"https:\\/\\/ops.sample-corp.net"}')).toContain('host');
});

test('host is found: list regex matches the name but not the whole line', () => {
  // The entry is a re: entry anchored at the end of the name; it does not match the line.
  expect(kinds('a.md', 'see build.sample-corp.net now', make({ hosts: ['re:\\.sample-corp\\.net$'] }))).toContain('host');
});

test('private-host without host: subdomain of a listed host', () => {
  const k = kinds('a.md', 'x.ops.sample-corp.net', make({ hosts: ['ops.sample-corp.net'] }));
  expect(k).not.toContain('host');
  expect(k).toContain('private-host');
});

const BS = '\\';

test('host is found: URL wrapped in underscores', () => {
  expect(kinds('a.md', 'see _https://ops.sample-corp.net_ now')).toContain('host');
});

test('host is found: URL host followed by an underscore and a letter', () => {
  expect(kinds('a.ts', "const u = 'https://ops.sample-corp.net_x'")).toContain('host');
});

test('host is found: bare name wrapped in double underscores', () => {
  expect(kinds('a.md', '__ops.sample-corp.net__')).toContain('host');
});

test('host is found: bare name followed by a hyphen and a word', () => {
  expect(kinds('a.md', 'the sample-corp.net-hosted page')).toContain('host');
});

test('host is found: URL ended by a semicolon before an email', () => {
  expect(kinds('a.sh', 'URL=https://ops.sample-corp.net;MAIL=ana@example.com')).toContain('host');
});

test('host is found: JSON text with a backslash-escaped second slash', () => {
  expect(kinds('a.ts', '{"u":"https:/' + BS + '/ops.sample-corp.net"}')).toContain('host');
});

test('host is found: URL host followed by a fragment with an at sign', () => {
  expect(kinds('a.ts', "fetch('https://ops.sample-corp.net#a@example.com')")).toContain('host');
});

test('host is found: bare name inside emphasis underscores with a final period', () => {
  expect(kinds('a.md', '_See ops.sample-corp.net._')).toContain('host');
});

test('host is found: URL inside emphasis underscores with a final period', () => {
  expect(kinds('a.md', '_https://ops.sample-corp.net._')).toContain('host');
});

test('host is found: URL userinfo with a punctuation mark in the password', () => {
  expect(kinds('a.ts', "const u = 'https://deploy:pw2!@ops.sample-corp.net/x'")).toContain('host');
});

test('host is found: URL whose userinfo looks like a host name', () => {
  expect(kinds('a.ts', "const u = 'https://ops.sample-corp.net@example.com/x'")).toContain('host');
});

test('host is found: bare name followed by a hyphenated file name', () => {
  expect(kinds('a.md', 'restore ops.sample-corp.net-backup.txt first')).toContain('host');
});

test('host is found: bare name followed by an underscore and a dated file name', () => {
  expect(kinds('a.md', 'see ops.sample-corp.net_2026.log')).toContain('host');
});

test('host is found: URL password with an opening bracket', () => {
  expect(kinds('a.ts', "const u = 'https://deploy:pw(@ops.sample-corp.net/x'")).toContain('host');
});

test('host is found: URL password with a closing bracket', () => {
  expect(kinds('a.ts', "const u = 'https://deploy:pw)@ops.sample-corp.net/x'")).toContain('host');
});

test('host is found: URL password with a quote', () => {
  expect(kinds('a.md', "see https://deploy:pw'@ops.sample-corp.net/x")).toContain('host');
});

test('host is found: URL password with a mark, then a semicolon and an email', () => {
  expect(kinds('a.sh', 'URL=https://u:pw!@ops.sample-corp.net;MAIL=ana@example.com')).toContain('host');
});

test('host is found: URL host followed by dots', () => {
  expect(kinds('a.ts', '// see https://ops.samplecorp.net...')).toContain('host');
});

test('host is found: URL host after twenty hyphenated labels', () => {
  const pad = Array.from({ length: 20 }, (_v, i) => 'test-' + (i + 1) + '.').join('');
  expect(kinds('a.ts', 'const u = "https://' + pad + 'ops.sample-corp.net/x"')).toContain('host');
});

function timeMs(file: string, text: string): number {
  const lists = make();
  const t0 = performance.now();
  scanText(file, text, lists);
  const ms = performance.now() - t0;
  return ms;
}

const SLOW = ['a.', 'a-', 'a+', 'a:', '&#', '&#x', BS + 'u{', '%', '_.'];
for (const s of SLOW) {
  test('speed: 100000 repeats of ' + JSON.stringify(s) + ' finish in under 4000 ms', () => {
    expect(timeMs('a.ts', s.repeat(100000) + '//')).toBeLessThan(4000);
  });
}

test('speed: many listed-name repeats after a long word finish in under 4000 ms', () => {
  expect(timeMs('a.md', 'x'.repeat(100000) + ' quillbrook.net'.repeat(10000))).toBeLessThan(4000);
});

test('no host: public hosts added for the core schema files and the origin check', () => {
  for (const t of ['see https://json-schema.org/draft/x', 'https://bitbucket.org/a/b', 'https://gitlab.com/a/b']) {
    expect(kinds('a.md', t)).not.toContain('host');
  }
});

test('no host: funding links in a file named package-lock.json', () => {
  for (const url of ['https://opencollective.com/x', 'https://tidelift.com/x', 'https://paypal.me/x']) {
    for (const file of ['package-lock.json', 'sub/package-lock.json']) {
      expect(kinds(file, `"url": "${url}"`)).not.toContain('host');
    }
  }
});

test('host: funding names elsewhere are still found', () => {
  for (const file of ['a.md', 'package-lock.json.md', 'my-package-lock.json']) {
    expect(kinds(file, 'pay me at paypal.me/someone')).toContain('host');
  }
  expect(kinds('a.md', 'https://opencollective.com/x')).toContain('host');
});
