import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Refusal, classify, listsPath, loadLists, pathKey } from './export-lists.ts';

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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-lists-'));
}

function write(obj: unknown): { file: string; root: string } {
  const dir = scratch();
  const file = path.join(dir, 'lists.json');
  fs.writeFileSync(file, JSON.stringify(obj));
  return { file, root: scratch() };
}

function refusal(fn: () => unknown): Refusal {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(Refusal);
    return e as Refusal;
  }
  throw new Error('expected a Refusal');
}

test('a missing file is refused', () => {
  const file = path.join(scratch(), 'none.json');
  expect(refusal(() => loadLists(file, scratch())).message).toBe(`no export lists at ${file}: nothing was checked`);
});

test('a file that is not JSON, or is JSON but not an object, is refused', () => {
  for (const text of ['{', '[]', '"x"']) {
    const file = path.join(scratch(), 'lists.json');
    fs.writeFileSync(file, text);
    expect(refusal(() => loadLists(file, scratch()))).toBeInstanceOf(Refusal);
  }
});

test('a valid file loads, with defaults for the optional keys', () => {
  const { file, root } = write(base);
  const lists = loadLists(file, root);
  expect(lists.allow).toEqual(['docs/']);
  expect(lists.private).toEqual(['secret/']);
  expect(lists.homeNames).toEqual([]);
  expect(lists.vectors).toEqual([]);
  expect(lists.images).toEqual([]);
  expect(lists.documents).toBeInstanceOf(Map);
  expect(lists.documents.size).toBe(0);
  expect(lists.words[0].plain).toBe('quillbrook');
});

test('each required key missing is refused by name', () => {
  for (const key of ['allow', 'private', 'words', 'oldNames', 'hosts', 'ids', 'labels']) {
    const obj: Record<string, unknown> = { ...base };
    delete obj[key];
    const { file, root } = write(obj);
    expect(refusal(() => loadLists(file, root)).message).toBe(`export lists: ${key} is missing`);
  }
});

test('allow, words and oldNames may not be empty', () => {
  for (const key of ['allow', 'words', 'oldNames']) {
    const { file, root } = write({ ...base, [key]: [] });
    expect(refusal(() => loadLists(file, root)).message).toBe(`export lists: ${key} is empty`);
  }
});

test('an unknown key is refused', () => {
  const { file, root } = write({ ...base, word: ['x'] });
  expect(refusal(() => loadLists(file, root)).message).toBe('export lists: unknown key word');
});

test('an empty-string entry, a number entry and a bad re: entry are refused', () => {
  for (const bad of [[''], [5], ['re:(']]) {
    const { file, root } = write({ ...base, words: bad });
    expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
  }
  for (const extra of [{ hosts: [''] }, { labels: [5] }]) {
    const { file, root } = write({ ...base, ...extra });
    expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
  }
});

test('a path in both allow and private is refused', () => {
  const { file, root } = write({ ...base, allow: ['docs/', 'VERSION'], private: ['VERSION'] });
  expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
});

test('a documents destination that allow also exports is refused', () => {
  const { file, root } = write({ ...base, allow: ['docs/', 'CLAUDE.md'], documents: { 'CLAUDE.md': 'docs/public-guide.md' } });
  expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
  const ok = write({ ...base, documents: { 'CLAUDE.md': 'docs/public-guide.md' } });
  expect(loadLists(ok.file, ok.root).documents.get('CLAUDE.md')).toBe('docs/public-guide.md');
});

test('a lists file inside the repository is refused', () => {
  const repo = scratch();
  execFileSync('/usr/bin/git', ['init', '-q', repo]);
  fs.mkdirSync(path.join(repo, 'conf'));
  const file = path.join(repo, 'conf', 'lists.json');
  fs.writeFileSync(file, JSON.stringify(base));
  expect(refusal(() => loadLists(file, repo)).message).toBe('the export lists are inside the repository; keep them outside it');
});

test('listsPath prefers --lists, then WIDEAWAKE_EXPORT_LISTS, then HOME', () => {
  expect(listsPath(['--lists', '/a/b.json'], { WIDEAWAKE_EXPORT_LISTS: '/c.json', HOME: '/home/zed' })).toBe('/a/b.json');
  expect(listsPath([], { WIDEAWAKE_EXPORT_LISTS: '/c.json', HOME: '/home/zed' })).toBe('/c.json');
  expect(listsPath([], { HOME: '/home/zed' })).toBe('/home/zed/.wideawake/export-lists.json');
});

test('classify takes the longest match', () => {
  const { file, root } = write({ ...base, allow: ['scripts/', 'docs/guide/'], private: ['scripts/no-names.ts', 'docs/'] });
  const lists = loadLists(file, root);
  expect(classify('scripts/a.ts', lists)).toBe('allow');
  expect(classify('scripts/no-names.ts', lists)).toBe('private');
  expect(classify('docs/guide/x.md', lists)).toBe('allow');
  expect(classify('docs/y.md', lists)).toBe('private');
  expect(classify('adapters/z', lists)).toBe('unlisted');
});

test('classify treats an entry without a trailing slash as one file only', () => {
  const { file, root } = write({ ...base, allow: ['VERSION'], private: [] });
  const lists = loadLists(file, root);
  expect(classify('VERSION', lists)).toBe('allow');
  expect(classify('VERSIONS/x', lists)).toBe('unlisted');
});

test('a plain entry matches as a case-insensitive substring; a re: entry as a regex', () => {
  const { file, root } = write({ ...base, words: ['a.b(c', 're:^zed\\d+$'] });
  const [plain, re] = loadLists(file, root).words;
  expect(plain.plain).toBe('a.b(c');
  expect(new RegExp(plain.re.source, plain.re.flags).test('xx A.B(C yy')).toBe(true);
  expect(new RegExp(plain.re.source, plain.re.flags).test('axb(c')).toBe(false);
  expect(re.plain).toBeNull();
  expect(re.re.flags).toContain('g');
  expect(re.re.flags).toContain('i');
  expect(new RegExp(re.re.source, re.re.flags).test('ZED42')).toBe(true);
  expect(new RegExp(re.re.source, re.re.flags).test('zed')).toBe(false);
});

test('a path entry that is not a plain repo-relative path is refused', () => {
  const bad = [
    '/docs/internal/',
    './docs/internal/',
    'docs/../docs/internal/',
    'docs/./x',
    'docs//x',
    'docs/internal/*',
    'docs/?',
    'docs/[a]',
    're:^docs/',
    ' docs/internal/',
    'docs/internal/ ',
    'docs\\internal',
    '..',
    '.',
  ];
  for (const entry of bad) {
    const { file, root } = write({ ...base, allow: ['docs/'], private: [entry] });
    expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
  }
  for (const key of ['vectors', 'images']) {
    const { file, root } = write({ ...base, [key]: ['docs/../x'] });
    expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
  }
  const { file, root } = write({ ...base, documents: { 'CLAUDE.md': 'docs/../a.md' } });
  expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
});

test('a plain folder and a plain file entry load', () => {
  const { file, root } = write({ ...base, allow: ['docs/guide/', 'VERSION', '.gitignore', 'a.b/c-d_e.txt'] });
  expect(loadLists(file, root).allow).toEqual(['docs/guide/', 'VERSION', '.gitignore', 'a.b/c-d_e.txt']);
});

test('a lists file reached through a differently cased path into the repository is refused', () => {
  const base1 = scratch();
  const repo = path.join(base1, 'RepoRoot');
  execFileSync('/usr/bin/git', ['init', '-q', repo]);
  fs.mkdirSync(path.join(repo, 'conf'));
  const file = path.join(repo, 'conf', 'lists.json');
  fs.writeFileSync(file, JSON.stringify(base));
  const lowerFile = path.join(base1, 'reporoot', 'conf', 'lists.json');
  if (!fs.existsSync(lowerFile)) return;
  const message = 'the export lists are inside the repository; keep them outside it';
  expect(refusal(() => loadLists(lowerFile, repo)).message).toBe(message);
  expect(refusal(() => loadLists(file, path.join(base1, 'REPOROOT'))).message).toBe(message);
});

test('a repository root that does not exist is refused', () => {
  const { file } = write(base);
  const missing = path.join(scratch(), 'nowhere');
  expect(refusal(() => loadLists(file, missing)).message).toBe(`no repository at ${missing}: nothing was checked`);
});

test('a matcher used twice gives the same answer', () => {
  const { file, root } = write(base);
  const m = loadLists(file, root).words[0];
  expect([...'xx quillbrook'.matchAll(m.re)].length).toBe(1);
  expect([...'xx quillbrook'.matchAll(m.re)].length).toBe(1);
});

test('unsafe documents entries are refused', () => {
  const cases: [Record<string, string>, string[]][] = [
    [{ '../escape.md': 'docs/a.md' }, ['docs/']],
    [{ '.git/hooks/pre-commit': 'docs/a.md' }, ['docs/']],
    [{ '.git': 'docs/a.md' }, ['docs/']],
    [{ 'CLAUDE.md': '../../outside.md' }, ['docs/']],
    [{ 'CLAUDE.md': '/etc/hosts' }, ['docs/']],
    [{ './docs/x.md': 'docs/a.md' }, ['docs/']],
    [{ docs: 'docs/a.md' }, ['docs/']],
    [{ 'docs/guide': 'docs/a.md' }, ['docs/guide/x.md']],
  ];
  for (const [documents, allow] of cases) {
    const { file, root } = write({ ...base, allow, documents });
    expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
  }
});

test('a documents source in a private folder loads', () => {
  const { file, root } = write({ ...base, private: ['secret/'], documents: { 'CLAUDE.md': 'secret/public-claude.md' } });
  expect(loadLists(file, root).documents.get('CLAUDE.md')).toBe('secret/public-claude.md');
});

test('a dangling or joined --lists is refused', () => {
  const message = '--lists needs a file: nothing was checked';
  expect(refusal(() => listsPath(['--lists'], { HOME: '/home/zed' })).message).toBe(message);
  expect(refusal(() => listsPath(['--lists=/a.json'], { HOME: '/home/zed' })).message).toBe(message);
  expect(refusal(() => listsPath([], {})).message).toBe('no HOME and no --lists: nothing was checked');
  expect(refusal(() => listsPath([], { HOME: '' })).message).toBe('no HOME and no --lists: nothing was checked');
});

test('a re: entry that matches the empty string is refused', () => {
  for (const entry of ['re:', 're:x*', 're:a|', 're:(?:)']) {
    const { file, root } = write({ ...base, words: [entry] });
    expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
  }
});

test('a key given twice is refused', () => {
  const dir = scratch();
  const file = path.join(dir, 'lists.json');
  const text = '{"allow":["docs/"],"private":[],"words":["quillbrook"],"oldNames":["oldnest"],"hosts":[],"hosts" : [],"ids":[],"labels":[]}';
  fs.writeFileSync(file, text);
  expect(refusal(() => loadLists(file, scratch())).message).toBe('export lists: hosts is given twice');
});

test('entries with leading or trailing whitespace are refused in every list', () => {
  for (const entry of [' ', ' quillbrook', 'quillbrook ']) {
    const { file, root } = write({ ...base, words: [entry] });
    expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
  }
});

test('a wrong-typed optional key is refused', () => {
  for (const extra of [{ homeNames: 'x' }, { vectors: null }, { images: [1] }, { documents: [] }]) {
    const { file, root } = write({ ...base, ...extra });
    expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
  }
});

test('a lists file reached through a symlink into the repository is refused', () => {
  const repo = scratch();
  execFileSync('/usr/bin/git', ['init', '-q', repo]);
  fs.mkdirSync(path.join(repo, 'conf'));
  const target = path.join(repo, 'conf', 'lists.json');
  fs.writeFileSync(target, JSON.stringify(base));
  const link = path.join(scratch(), 'link.json');
  fs.symlinkSync(target, link);
  expect(refusal(() => loadLists(link, repo)).message).toBe('the export lists are inside the repository; keep them outside it');
});

test('a documents destination with a .git segment in any case is refused', () => {
  for (const dest of ['.GIT/hooks/pre-commit', '.Git/config', 'a/.git/x']) {
    const { file, root } = write({ ...base, documents: { [dest]: 'secret/public-claude.md' } });
    expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
  }
});

test('whitespace and invisible characters in a path entry are refused', () => {
  const zeroWidth = String.fromCharCode(0x200b);
  const softHyphen = String.fromCharCode(0x00ad);
  const cases: Record<string, unknown>[] = [
    { allow: ['CLAUDE.md'], documents: { 'CLAUDE.md ': 'secret/public-claude.md' } },
    { private: ['docs /internal/'] },
    { private: [`docs/internal/${zeroWidth}`] },
    { allow: [`docs/${softHyphen}`] },
  ];
  for (const extra of cases) {
    const { file, root } = write({ ...base, ...extra });
    expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
  }
});

test('documents destination edge cases are refused', () => {
  const cases: Record<string, unknown>[] = [
    { private: ['secret/'], documents: { 'secret/x.md': 'docs/a.md' } },
    { documents: { 'CLAUDE.md/': 'docs/a.md' } },
    { documents: { 'CLAUDE.md': 'docs/a/' } },
    { allow: ['docs/', 'claude.md'], documents: { 'CLAUDE.md': 'secret/public-claude.md' } },
    { allow: ['docs/'], documents: { 'Docs/x.md': 'secret/public-claude.md' } },
  ];
  for (const extra of cases) {
    const { file, root } = write({ ...base, ...extra });
    expect(refusal(() => loadLists(file, root))).toBeInstanceOf(Refusal);
  }
});

test('an exact private file may be a documents destination', () => {
  const { file, root } = write({ ...base, private: ['secret/', 'CLAUDE.md'], documents: { 'CLAUDE.md': 'secret/public-claude.md' } });
  expect(loadLists(file, root).documents.get('CLAUDE.md')).toBe('secret/public-claude.md');
});

test('a private entry wins over allow without regard to case', () => {
  const { file, root } = write({ ...base, allow: ['src/'], private: ['src/private/'] });
  const lists = loadLists(file, root);
  expect(classify('src/Private/a.txt', lists)).toBe('private');
  expect(classify('src/private/a.txt', lists)).toBe('private');
  expect(classify('src/public/a.txt', lists)).toBe('allow');
});

test('a documents destination under a private folder is refused in any case', () => {
  const { file, root } = write({ ...base, allow: ['src/'], private: ['docs/'], documents: { 'Docs/x.md': 'src/a.md' } });
  expect(refusal(() => loadLists(file, root)).message).toBe(
    'export lists: documents destination Docs/x.md is inside a private folder',
  );
});

test('a hidden character in any list entry is refused by key', () => {
  const zeroWidth = String.fromCodePoint(0x200b);
  const filler = String.fromCodePoint(0x3164);
  const { file, root } = write({ ...base, words: [`quill${zeroWidth}brook`] });
  expect(refusal(() => loadLists(file, root)).message).toBe('export lists: words holds a hidden character');
  const other = write({ ...base, allow: [`docs/a${filler}b.md`] });
  expect(refusal(() => loadLists(other.file, other.root)).message).toBe('export lists: allow holds a hidden character');
});

test('private wins across NFC and NFD forms, compatibility forms and sigma forms', () => {
  const nfc = `docs/caf${String.fromCodePoint(0xe9)}/`;
  const nfd = `docs/cafe${String.fromCodePoint(0x301)}/`;
  for (const [entry, p] of [[nfd, `${nfc}plan.md`], [nfc, `${nfd}plan.md`]]) {
    const { file, root } = write({ ...base, allow: ['docs/'], private: [entry] });
    expect(classify(p, loadLists(file, root))).toBe('private');
  }
  const long = write({ ...base, allow: ['docs/'], private: ['docs/secret/'] });
  expect(classify(`docs/${String.fromCodePoint(0x17f)}ecret/x`, loadLists(long.file, long.root))).toBe('private');
  const sigma = write({
    ...base,
    allow: ['docs/'],
    private: [`docs/${String.fromCodePoint(0x391, 0x3a3)}/`],
  });
  expect(classify(`docs/${String.fromCodePoint(0x3b1, 0x3c2)}/x`, loadLists(sigma.file, sigma.root))).toBe('private');
});

test('pathKey folds NFKC, case and final sigma', () => {
  expect(pathKey(`Caf${String.fromCodePoint(0xe9)}`)).toBe(pathKey(`cafe${String.fromCodePoint(0x301)}`));
  expect(pathKey(String.fromCodePoint(0x3c2))).toBe(String.fromCodePoint(0x3c3));
});

test('a plain space is allowed in a path entry, a no-break space is not', () => {
  const { file, root } = write({ ...base, private: ['My Notes/'] });
  expect(loadLists(file, root).private).toEqual(['My Notes/']);
  const other = write({ ...base, private: [`My${String.fromCodePoint(0xa0)}Notes/`] });
  expect(refusal(() => loadLists(other.file, other.root)).message).toBe('export lists: private holds a hidden character');
});

test('a lone surrogate or a braille blank in a list entry is refused', () => {
  const label = write({ ...base, labels: [`com.${String.fromCodePoint(0xd800)}x`] });
  expect(refusal(() => loadLists(label.file, label.root)).message).toBe('export lists: labels holds a hidden character');
  const allow = write({ ...base, allow: [`docs/a${String.fromCodePoint(0x2800)}b`] });
  expect(refusal(() => loadLists(allow.file, allow.root)).message).toBe('export lists: allow holds a hidden character');
});

test('a hidden character in a documents entry is refused', () => {
  const { file, root } = write({
    ...base,
    documents: { [`CLAUDE${String.fromCodePoint(0x200b)}.md`]: 'secret/public-claude.md' },
  });
  expect(refusal(() => loadLists(file, root)).message).toBe('export lists: documents holds a hidden character');
});

test('private in another case wins over an equal-length allow, a longer allow still wins', () => {
  const a = write({ ...base, allow: ['src/Private/'], private: ['src/private/'] });
  expect(classify('src/Private/a.txt', loadLists(a.file, a.root))).toBe('private');
  const b = write({ ...base, allow: ['src/Private/pub/'], private: ['src/private/'] });
  expect(classify('src/Private/pub/a.txt', loadLists(b.file, b.root))).toBe('allow');
});

test('a tie in entry length is judged by the path key, so private still wins', () => {
  const nfd = `e${String.fromCodePoint(0x301)}`.repeat(3);
  const nfc = String.fromCodePoint(0xe9).repeat(3);
  const a = write({ ...base, allow: ['docs/', `docs/${nfd}/`], private: [`docs/${nfc}/`] });
  expect(classify(`docs/${nfc}/plan.md`, loadLists(a.file, a.root))).toBe('private');
  const b = write({ ...base, allow: ['docs/files/'], private: [`docs/${String.fromCodePoint(0xfb01)}les/`] });
  expect(classify('docs/files/x', loadLists(b.file, b.root))).toBe('private');
});

test('a private entry without a trailing slash also covers a folder', () => {
  const { file, root } = write({ ...base, allow: ['docs/'], private: ['docs/secret'] });
  const lists = loadLists(file, root);
  expect(classify('docs/secret/plan.md', lists)).toBe('private');
  expect(classify('docs/secret', lists)).toBe('private');
  expect(classify('docs/secret.md', lists)).toBe('allow');
  expect(classify('docs/secretary/x.md', lists)).toBe('allow');
});

test('a key repeated through an escape is refused like a literal repeat', () => {
  const dir = scratch();
  const file = path.join(dir, 'lists.json');
  const text =
    '{"words":["quillbrook"],"w\\u006frds":["zzzzzzzz"],"allow":["docs/"],"private":[],"oldNames":["oldnest"],"hosts":[],"ids":[],"labels":[]}';
  expect(text).toContain('\\u006f');
  fs.writeFileSync(file, text);
  expect(refusal(() => loadLists(file, scratch())).message).toBe('export lists: words is given twice');
});

test('the same entry with and without a trailing slash is in both lists', () => {
  for (const [allow, priv] of [['docs/secret/', 'docs/secret'], ['docs/secret', 'docs/secret/']]) {
    const { file, root } = write({ ...base, allow: [allow], private: [priv] });
    expect(refusal(() => loadLists(file, root)).message).toBe(`export lists: ${allow} is in both allow and private`);
  }
});

test('--lists given twice is refused', () => {
  expect(refusal(() => listsPath(['--lists', '/a.json', '--lists', '/b.json'], { HOME: '/home/zed' })).message).toBe(
    '--lists given twice: nothing was checked',
  );
});
