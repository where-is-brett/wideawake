import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadLists } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import { scanFile, scanMessage, scanText } from './export-scan.ts';

const base = {
  allow: ['docs/'],
  private: ['secret/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: [],
  ids: [],
  labels: [],
  zones: 'none',
};

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-gaps-'));
}

function make(over: Record<string, unknown> = {}): Lists {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, JSON.stringify({ ...base, ...over }));
  return loadLists(file, scratch());
}

function kinds(file: string, text: string, lists: Lists = make()): string[] {
  return [...new Set(scanText(file, text, lists).map((f) => f.kind as string))];
}

function said(text: string): string[] {
  return scanMessage(text, make()).map((f) => f.kind as string);
}

// Put together at run time, so this file holds no address or id the scan would flag.
const ip = (...parts: number[]): string => parts.join('.');
const uuid = (digits: string): string =>
  [digits.slice(0, 8), digits.slice(8, 12), digits.slice(12, 16), digits.slice(16, 20), digits.slice(20, 32)].join('-');

const MADE_UP = uuid('0123456789abcdef'.repeat(2));

test('an address outside the reserved ranges is found in any file', () => {
  for (const file of ['a.ts', 'a.md', 'a.toml', 'a']) {
    expect(kinds(file, `connect to ${ip(8, 8, 4, 4)} now`)).toContain('ip-address');
  }
});

test('an address is found at the end of a sentence, in a URL, with a port and when encoded', () => {
  const a = ip(203, 0, 114, 1);
  for (const text of [`it is ${a}.`, `http://${a}/x`, `${a}:8080`, `"${a}"`, a.replaceAll('.', '%2e')]) {
    expect(kinds('a.ts', text)).toContain('ip-address');
  }
});

test('the edges of each reserved range', () => {
  const inside = [
    ip(127, 0, 0, 1), ip(127, 255, 255, 254), ip(0, 0, 0, 0), ip(10, 0, 0, 1), ip(10, 255, 255, 255),
    ip(172, 16, 0, 1), ip(172, 31, 255, 255), ip(192, 168, 0, 1), ip(169, 254, 9, 9), ip(192, 0, 2, 7),
    ip(198, 51, 100, 7), ip(203, 0, 113, 7), ip(255, 255, 255, 255),
  ];
  for (const a of inside) expect(kinds('a.ts', `at ${a} now`)).not.toContain('ip-address');
  const outside = [
    ip(128, 0, 0, 1), ip(0, 0, 0, 1), ip(11, 0, 0, 1), ip(172, 15, 0, 1), ip(172, 32, 0, 1), ip(192, 169, 0, 1),
    ip(169, 253, 0, 1), ip(192, 0, 3, 1), ip(198, 51, 101, 1), ip(203, 0, 112, 1), ip(255, 255, 255, 254),
  ];
  for (const a of outside) expect(kinds('a.ts', `at ${a} now`)).toContain('ip-address');
});

test('a version of four numbers is no address', () => {
  const a = ip(8, 8, 4, 4);
  for (const text of [`v${a}`, `V${a}`, `${a}.5`, `1.${a}`, ip(300, 1, 2, 3), ip(8, 8, 4)]) {
    expect(kinds('a.md', `release ${text} is out`)).not.toContain('ip-address');
  }
});

test('an address is found under vectors too, and in a file name', () => {
  const lists = make({ vectors: ['vec/'] });
  expect(kinds('vec/a.ts', ip(8, 8, 4, 4), lists)).toContain('ip-address');
  expect(kinds('vec/a.ts', `at ${ip(127, 0, 0, 1)}`, lists)).not.toContain('ip-address');
  const found = scanFile(`vec/${ip(8, 8, 4, 4)}`, new TextEncoder().encode('x'), '100644', lists);
  expect(found.map((f) => f.kind)).toContain('ip-address');
});

test('a message: a bare host name is found, as in a .md file', () => {
  expect(said('fix: point at build.sample-mail.net')).toContain('host');
  expect(said('fix: edit export-scan.ts')).toEqual([]);
});

test('a message: the lists and the other shapes are checked', () => {
  expect(said('quillbrook work')).toContain('private-word');
  expect(said(`use ${ip(8, 8, 4, 4)}`)).toContain('ip-address');
});

test('a message: findings carry a line number', () => {
  expect(scanMessage(`subject\n\nsee ${ip(8, 8, 4, 4)}`, make())).toEqual([
    { path: 'message.md', line: 3, kind: 'ip-address' },
  ]);
});

test('a message: a vectors entry does not exempt it', () => {
  const found = scanMessage(`at ${ip(8, 8, 4, 4)}`, make({ vectors: ['message.md'] }));
  expect(found.map((f) => f.kind)).toContain('ip-address');
});

test('a message: any UUID is found, placeholders too', () => {
  for (const id of [MADE_UP, MADE_UP.toUpperCase(), uuid('0'.repeat(32)), uuid('0123456789abcdef0123456789abcdef')]) {
    expect(said(`fix row ${id}`)).toContain('id-shape');
  }
});

test('a message: a UUID is found when encoded', () => {
  expect(said(`row ${MADE_UP.replaceAll('-', '%2d')}`)).toContain('id-shape');
});

test('the same UUID in code gives nothing', () => {
  expect(kinds('a.ts', `const id = '${MADE_UP}';`)).toEqual([]);
});

test('a message: a UUID on the ids list gives private-id as well', () => {
  const found = scanMessage(`row ${MADE_UP}`, make({ ids: [MADE_UP] })).map((f) => f.kind);
  expect(found).toEqual(['id-shape', 'private-id']);
});

test('a word that ends in v does not hide an address; a version v still does', () => {
  const a = ip(203, 0, 114, 1);
  for (const text of [`srv${a}`, `dev${a}`, `DEV${a}`]) expect(kinds('a.ts', `host ${text} up`)).toContain('ip-address');
  for (const text of [`v${a}`, `release v${a}`, `(V${a})`]) expect(kinds('a.ts', text)).not.toContain('ip-address');
});

test('escaped and defanged dots are found', () => {
  for (const dot of ['\\.', '\\\\.', '[.]']) {
    expect(kinds('a.ts', `at ${['203', '0', '114', '1'].join(dot)} now`)).toContain('ip-address');
    expect(said(`at ${['203', '0', '114', '1'].join(dot)}`)).toContain('ip-address');
    for (const reserved of [['127', '0', '0', '1'], ['192', '168', '1', '1'], ['203', '0', '113', '9']]) {
      expect(kinds('a.ts', `/${reserved.join(dot)}/`)).not.toContain('ip-address');
    }
    expect(kinds('a.ts', `run ${['1', '2', '3', '4', '5'].map((n) => `${n}1`).join(dot)}`)).not.toContain('ip-address');
  }
});

test('an address split over joined string literals is found at its first line', () => {
  const [head, tail] = ['203.0.', ip(114, 1)];
  for (const text of [`'${head}' + '${tail}'`, `"${head}" +\n  "${tail}"`]) {
    expect(scanText('a.ts', `x\nconst a = ${text};`, make())).toContainEqual({ path: 'a.ts', line: 2, kind: 'ip-address' });
  }
  expect(kinds('a.ts', `'127.0.' + '0.1'`)).not.toContain('ip-address');
});

test('a message: 32 hex digits are an id shape; 40 and 64 pass', () => {
  const hex = '9c4e1f7a'.repeat(8);
  expect(said(`account ${hex.slice(0, 32)} moved`)).toContain('id-shape');
  expect(said(`account ${hex.slice(0, 32).toUpperCase()}`)).toContain('id-shape');
  for (const n of [31, 33, 40, 64]) expect(said(`at ${hex.slice(0, n)} now`)).not.toContain('id-shape');
  expect(kinds('a.ts', hex.slice(0, 32))).toEqual([]);
});

test('a link to an agent session is ai-attribution; a plain link is not', () => {
  const plain = ['https://claude.ai', 'code'].join('/');
  for (const link of [`${plain}/session_abc123`, `${plain}/session/abc`, `${plain}/session`]) {
    expect(said(`see ${link}`)).toContain('ai-attribution');
    for (const file of ['a.ts', 'a.md']) expect(kinds(file, `see ${link}`)).toContain('ai-attribution');
  }
  expect(said(`see ${plain}`)).not.toContain('ai-attribution');
  expect(said(`see ${plain}/routines`)).not.toContain('ai-attribution');
});

function named(text: string, over: Record<string, unknown>): boolean {
  return scanMessage(text, make(over)).some((f) => f.kind === 'unlisted-path');
}

test('a message: a path under a private entry is unlisted-path', () => {
  const lists = { private: ['secret/', 'docs/notes', 'docs/one.md'] };
  for (const text of [
    'see secret/plan.md', 'see Secret/Plan.md', 'see `secret/`', 'see ./secret/a', '(docs/notes/a.md)',
    'read docs/notes.', 'read docs/one.md, then', 'see secret%2Fplan.md',
  ]) {
    expect(named(text, lists), text).toBe(true);
  }
  for (const text of [
    'see mysecret/plan.md', 'see top-secret/a', 'the .secret/ folder', 'a secret is kept', 'docs/notes-old/a.md',
    'docs/notesmore', 'docs/one.mdx', 'docs/one.md.bak', 'see docs/other.md',
  ]) {
    expect(named(text, lists), text).toBe(false);
  }
});

test('a message: a single-segment entry counts only with a dot or more than 8 letters', () => {
  const lists = { private: ['shadow', 'eightchr', 'ninechars', 'RULES.md'] };
  for (const text of ['edit RULES.md', 'edit rules.md.', 'the ninechars folder', 'ninechars/a']) {
    expect(named(text, lists), text).toBe(true);
  }
  for (const text of ['a shadow of it', 'eightchr', 'ninecharsx', 'my-ninechars', 'ninechars.ts', 'OLDRULES.md']) {
    expect(named(text, lists), text).toBe(false);
  }
});

test('a message: a path that allow names inside a private folder passes', () => {
  const lists = { allow: ['docs/', 'secret/open/'], private: ['secret/'] };
  expect(named('see secret/open/a.md', lists)).toBe(false);
  expect(named('see secret/open/a.md and secret/b.md', lists)).toBe(true);
});

test('a file that names a private path is not flagged', () => {
  expect(kinds('a.md', 'see secret/plan.md')).toEqual([]);
});

test('a message: a public path that holds a private name passes', () => {
  const documents = { private: ['CLAUDE.md', 'secret/'], documents: { 'CLAUDE.md': 'secret/public-claude.md' } };
  for (const text of ['Update CLAUDE.md', 'fix claude.md.', 'see ./CLAUDE.md', '_CLAUDE.md_']) {
    expect(named(text, documents), text).toBe(false);
  }
  expect(named('CLAUDE.md and secret/x', documents)).toBe(true);
  expect(named('see secret/public-claude.md', documents)).toBe(true);

  const allowed = { allow: ['docs/'], private: ['notes/', 'CLAUDE.md'] };
  for (const text of ['edit docs/notes/a.md', 'edit docs/CLAUDE.md', 'edit ./docs/notes/a.md...']) {
    expect(named(text, allowed), text).toBe(false);
  }
  expect(named('edit docs/notes/a.md and notes/b.md', allowed)).toBe(true);
  expect(named('edit other/notes/a.md', allowed)).toBe(true);

  const open = { allow: ['docs/', 'secret/open/'], private: ['secret/'] };
  expect(named('see secret/open/../b.md', open)).toBe(true);
});

test('a message: a folder entry with a slash inside is found without its last slash', () => {
  const lists = { private: ['docs/notes/', 'secret/'] };
  for (const text of ['remove docs/notes', 'remove docs/notes.', 'the docs/notes folder']) {
    expect(named(text, lists), text).toBe(true);
  }
  for (const text of ['remove docs/notes-old', 'docs/notesmore', 'docs/notes.d', 'keep a secret', 'secret.']) {
    expect(named(text, lists), text).toBe(false);
  }
});

test('a session link is found however its slashes and dot are written', () => {
  const link = (dot: string, host: string, slash: string): string =>
    ['claude', dot, 'ai', host, slash, 'code', slash, 'session_abc'].join('');
  for (const text of [
    link('.', '', '\\/'), link('.', '', '\\\\/'), link('\\.', '', '/'), link('[.]', '', '/'),
    link('.', '', '//'), link('.', ':443', '/'),
  ]) {
    expect(said(`see ${text}`), text).toContain('ai-attribution');
    expect(kinds('a.ts', `see ${text}`), text).toContain('ai-attribution');
  }
  expect(said(`see ${['claude.ai', 'code'].join('/')}`)).not.toContain('ai-attribution');
});

test('a message: an underscore with no letter or digit before it is a boundary', () => {
  const lists = { private: ['secret/', 'RULES.md'] };
  for (const text of ['_secret/plan.md_', '__secret/a__', '_RULES.md_', 'see _RULES.md']) {
    expect(named(text, lists), text).toBe(true);
  }
  for (const text of ['my_secret/plan.md', 'a2_secret/a', 'RULES.md_old', 'my_RULES.md']) {
    expect(named(text, lists), text).toBe(false);
  }
});

test('a message: a long unbroken path is read once', () => {
  const lists = make({ allow: ['docs/'], private: ['notes/'] });
  const long = `docs/${'notes/'.repeat(17_000)}`;
  const start = Date.now();
  expect(scanMessage(long, lists).some((f) => f.kind === 'unlisted-path')).toBe(false);
  expect(Date.now() - start).toBeLessThan(20_000);
});

test('a message: italics do not make a private path public', () => {
  const lists = { allow: ['docs/'], private: ['docs/plan.md', 'docs/notes/'] };
  for (const text of [
    '_see docs/plan.md_', '__see docs/plan.md__', 'docs/plan.md_', '_see docs/notes_', '_see docs/notes._',
    '_see docs/plan.md._', '__see docs/plan.md.__', '_see docs/plan.md_.',
  ]) {
    expect(named(text, lists), text).toBe(true);
  }
  for (const text of ['_see docs/other.md_', '_see docs/other.md._', '_docs/other.md_', '_./docs/other.md_']) {
    expect(named(text, lists), text).toBe(false);
  }
  const published = { private: ['CLAUDE.md', 'secret/'], documents: { 'CLAUDE.md': 'secret/public-claude.md' } };
  for (const text of ['_see CLAUDE.md_', '_see CLAUDE.md._', '_CLAUDE.md_']) {
    expect(named(text, published), text).toBe(false);
  }
  const underscored = { allow: ['drafts/'], private: ['_drafts/'] };
  expect(named('_drafts/plan.md_', underscored)).toBe(true);
  expect(named('see _drafts/plan.md', underscored)).toBe(true);
  expect(named('_see drafts/plan.md_', underscored)).toBe(false);
});

// GitHub's installation tokens of the newer form: a prefix, the app's number, and a JWT.
// Every part is short or of one case, so that no other rule finds them. All made up, and put
// together here so that this file holds none.
const part = (start: string, filler: string, n: number): string => `${start}${filler.repeat(n)}`;
const JWT = [part('ey' + 'J', 'a', 12), part('ey' + 'J', 'b', 14), part('', 'c-_', 6)].join('.');
const APP_TOKEN = ['ghs', '12345', JWT].join('_');
const SHORT_TOKEN = ['ghs', '1', ['ey' + 'Jh', 'b', 'c'].join('.')].join('_');

test('an installation token of the newer form is a key shape, however it stands', () => {
  for (const token of [APP_TOKEN, SHORT_TOKEN]) {
    const url = `https://${['x-access-token', token].join(':')}@github.com/o/r`;
    for (const text of [token, `'${token}'`, `TOKEN=${token}`, url, token.replaceAll('_', '%5f')]) {
      for (const file of ['a.ts', 'a.md', '.env']) expect(kinds(file, text), text).toContain('key-shape');
      expect(said(`use ${text}`), text).toContain('key-shape');
    }
  }
});

test('a JWT on its own is a key shape', () => {
  for (const text of [JWT, `Authorization: Bearer ${JWT}`, `'${JWT}'`]) {
    expect(kinds('a.ts', text), text).toContain('key-shape');
    expect(said(text), text).toContain('key-shape');
  }
});

test('a short prefix in prose is no key shape', () => {
  for (const text of [
    'a token starts with ghs_', 'ghs_12345 is the app', `the form ${['ghs', '12345', ''].join('_')} and a JWT`,
    ['ghs', 'APPID', 'JWT'].join('_'), `a header ${'ey' + 'J'} alone`, `${'ey' + 'Jx'}.data`,
  ]) {
    expect(kinds('a.md', text), text).not.toContain('key-shape');
    expect(said(text), text).not.toContain('key-shape');
  }
});

test('the earlier forms of GitHub tokens are still key shapes', () => {
  for (const p of ['p', 'o', 'u', 's', 'r']) expect(kinds('a.ts', `gh${p}_${'q'.repeat(36)}`), p).toContain('key-shape');
});
