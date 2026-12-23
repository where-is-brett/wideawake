import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { asCheckedOut, type AskGit, checkoutFault } from './checkout.ts';
import { type Checked, type HeadFile, headFiles } from './head-objects.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  cleanTmp();
});

const MB = 1024 * 1024;
const RUNS = 0o100755;
const LINK = 0o120000;

const blobId = (content: string | Buffer): string => createHash('sha1').update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest('hex');
const listed = (path: string | Buffer, content: string | Buffer, mode = 0o100644): HeadFile => ({ path: Buffer.from(path), id: blobId(content), mode });

function folder(files: Record<string, string | Buffer> = {}): string {
  const dir = realpathSync(makeTmp('checkout'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

const STEP = 'move that file out of the checkout, bring it back with git --attr-source=refs/heads/main checkout main -- and its path, and run restore again';
const STEP_FOR_ALL = 'move those files out of the checkout, bring them back with git --attr-source=refs/heads/main checkout main -- and their paths, and run restore again';
const notSigned = (...paths: string[]): string => `${paths.join(', ')} in the checkout ${paths.length === 1 ? `is not what was signed; ${STEP}` : `are not what was signed; ${STEP_FOR_ALL}`}`;
const stays = (...paths: string[]): string => `${paths.join(', ')} ${paths.length === 1 ? 'is still in the checkout and was to go; move it' : 'are still in the checkout and were to go; move them'} out of the checkout`;
const FILTER = 'its attributes name a filter, and restore runs none';
const BIG = 'it is over 128 MB';

// A head without an attributes file has nothing git could be asked about.
const noGit: AskGit = () => {
  throw new Error('git was asked');
};

describe('checkoutFault without attributes, where no git is asked', () => {
  const fault = (dir: string, files: HeadFile[], gone: string[] = []): string | null => checkoutFault(noGit, dir, files, gone.map((g) => Buffer.from(g)), new Map());

  test('is null when all is as listed: files, one that runs, links, folders, an empty file, a name with a newline', () => {
    const dir = folder({ 'a.txt': 'a', 'run.sh': 'r', 'deep/er/x.txt': 'x', 'empty.txt': '', 'two\nlines.txt': 'n' });
    // Whoever else may read or run it is no matter of the head's.
    chmodSync(join(dir, 'run.sh'), 0o700);
    chmodSync(join(dir, 'a.txt'), 0o600);
    symlinkSync('a.txt', join(dir, 'link'));
    symlinkSync('nowhere', join(dir, 'deep', 'dangling'));
    const files = [listed('a.txt', 'a'), listed('link', 'a.txt', LINK), listed('run.sh', 'r', RUNS), listed('empty.txt', ''), listed('two\nlines.txt', 'n'), listed('deep/dangling', 'nowhere', LINK), listed('deep/er/x.txt', 'x')];
    expect(fault(dir, files)).toBeNull();
  });

  test('what the list does not name is no matter', () => {
    expect(fault(folder({ 'a.txt': 'a', 'more.txt': 'm' }), [listed('a.txt', 'a')])).toBeNull();
  });

  const replace = (dir: string, target: string): void => {
    unlinkSync(join(dir, 'x'));
    symlinkSync(target, join(dir, 'x'));
  };
  test.each<[string, HeadFile, (dir: string) => void]>([
    ['a file with other bytes of the same length', listed('x', 'good'), (dir) => writeFileSync(join(dir, 'x'), 'evil')],
    ['a file with more behind it', listed('x', 'good'), (dir) => writeFileSync(join(dir, 'x'), 'good\nevil')],
    ['a file that is missing', listed('x', 'good'), (dir) => unlinkSync(join(dir, 'x'))],
    ['a file that may not be read', listed('x', 'good'), (dir) => chmodSync(join(dir, 'x'), 0o000)],
    ['a link to a file with the right bytes', listed('x', 'good'), (dir) => replace(dir, 'beside')],
    [
      'a folder where a file is listed',
      listed('x', 'good'),
      (dir) => {
        unlinkSync(join(dir, 'x'));
        mkdirSync(join(dir, 'x'));
      },
    ],
    [
      'a pipe where a file is listed, which is not waited for',
      listed('x', 'good'),
      (dir) => {
        unlinkSync(join(dir, 'x'));
        execFileSync('/usr/bin/mkfifo', [join(dir, 'x')]);
      },
    ],
    ['a file that holds what the link should say', listed('x', 'good', LINK), () => {}],
    ['a link that points elsewhere', listed('x', 'good', LINK), (dir) => replace(dir, 'evil')],
    ['a file that should run and does not', listed('x', 'good', RUNS), () => {}],
    ['a file that runs and should not', listed('x', 'good'), (dir) => chmodSync(join(dir, 'x'), 0o755)],
    ['a file with CRLF for its LF', listed('x', 'a\nb\n'), (dir) => writeFileSync(join(dir, 'x'), 'a\r\nb\r\n')],
    ['a file with LF for its CRLF', listed('x', 'a\r\nb\r\n'), (dir) => writeFileSync(join(dir, 'x'), 'a\nb\n')],
  ])('%s is wrong', (_name, file, change) => {
    const dir = folder({ x: 'good', beside: 'good' });
    change(dir);
    expect(fault(dir, [file])).toBe(notSigned('x'));
  });

  test.each<[string, (dir: string) => void]>([
    [
      'is a link to a folder with the right files',
      (dir) => {
        renameSync(join(dir, 'deep'), join(dir, 'elsewhere'));
        symlinkSync('elsewhere', join(dir, 'deep'));
      },
    ],
    ['is missing', (dir) => renameSync(join(dir, 'deep'), join(dir, 'elsewhere'))],
    [
      'is a file',
      (dir) => {
        renameSync(join(dir, 'deep'), join(dir, 'elsewhere'));
        writeFileSync(join(dir, 'deep'), 'x');
      },
    ],
  ])('a file is wrong when a folder on its way %s', (_name, change) => {
    const dir = folder({ 'deep/er/x.txt': 'x' });
    change(dir);
    expect(fault(dir, [listed('deep/er/x.txt', 'x')])).toBe(notSigned('deep/er/x.txt'));
  });

  test('of several wrong files each is named, in the order of the list', () => {
    const dir = folder({ a: 'evil', b: 'evil', c: 'good' });
    expect(fault(dir, [listed('c', 'good'), listed('b', 'good'), listed('a', 'good')])).toBe(notSigned('b', 'a'));
    expect(fault(dir, [listed('c', 'good'), listed('b', 'good'), listed('missing', 'x'), listed('a', 'good')])).toBe(notSigned('b', 'missing', 'a'));
  });

  test('of more than 50 wrong files 50 are named, and once those are right the next look names the others', () => {
    const names = Array.from({ length: 52 }, (_, i) => `f${i}`);
    const dir = folder(Object.fromEntries(names.map((n) => [n, 'evil'])));
    const files = names.map((n) => listed(n, 'good'));
    expect(fault(dir, files)).toBe(notSigned(...names.slice(0, 50), 'and 2 more'));
    for (const n of names.slice(0, 50)) writeFileSync(join(dir, n), 'good');
    expect(fault(dir, files)).toBe(notSigned('f50', 'f51'));
  });

  test('a name is shown so that it cannot write lines of its own', () => {
    expect(fault(folder(), [listed('ok\nrestored', 'x')])).toBe(notSigned('"ok\\nrestored"'));
  });

  // This disk takes no name that is not UTF-8, so such a file is always missing here. Read as text its name would be
  // that of the file beside it.
  test('a name that is no UTF-8 is looked for as its bytes', () => {
    const dir = folder({ 'b\ufffd': 'a' });
    expect(fault(dir, [listed(Buffer.from([0x62, 0xff]), 'a')])).toBe(notSigned('"b\ufffd"'));
    expect(fault(dir, [listed('b\ufffd', 'a')])).toBeNull();
  });

  test('where a link points is compared as bytes', () => {
    const dir = folder();
    symlinkSync(Buffer.from([0x62, 0xff]), join(dir, 'link'));
    expect(fault(dir, [listed('link', Buffer.from([0x62, 0xff]), LINK)])).toBeNull();
    expect(fault(dir, [listed('link', 'b\ufffd', LINK)])).toBe(notSigned('link'));
  });

  // ---- over 128 MB: no room is taken on the disk for what was never written ----

  test.each([
    [128 * MB + 1, `x was not checked: ${BIG}`],
    [3 * 1024 * MB, `x was not checked: ${BIG}`],
    [128 * MB, notSigned('x')],
  ])('a file of %i bytes: %s', (size, said) => {
    const dir = folder({ x: 'good' });
    truncateSync(join(dir, 'x'), size);
    expect(fault(dir, [listed('x', 'good')])).toBe(said);
  });

  test('of several that were not checked the first is named, with the number of the others; one that is wrong goes before them', () => {
    const dir = folder({ a: 'good', b: 'good', c: 'good', d: 'good' });
    for (const n of ['a', 'b', 'c']) truncateSync(join(dir, n), 129 * MB);
    const files = ['a', 'b', 'c', 'd'].map((n) => listed(n, 'good'));
    expect(fault(dir, files)).toBe(`a was not checked: ${BIG}; and 2 more`);
    writeFileSync(join(dir, 'd'), 'evil');
    expect(fault(dir, files)).toBe(notSigned('d'));
  });

  // ---- what was to go ----

  test('each file or link that was to go and still stands is named, beside a wrong file and before one not checked', () => {
    const dir = folder({ a: 'good', old: 'x', big: 'b' });
    symlinkSync('nowhere', join(dir, 'older'));
    truncateSync(join(dir, 'big'), 129 * MB);
    const files = [listed('big', 'b'), listed('a', 'good')];
    expect(fault(dir, files, ['no-more', 'old', 'older'])).toBe(stays('old', 'older'));
    expect(fault(dir, files, ['older'])).toBe(stays('older'));
    writeFileSync(join(dir, 'a'), 'evil');
    // No later run knows what was to go. Those come first, so that the last words are to run restore again.
    expect(fault(dir, files, ['old'])).toBe(`${stays('old')}; ${notSigned('a')}`);
  });

  test('of more than 50 files that were to go 50 are named, and the others are to be looked for with git status', () => {
    const names = Array.from({ length: 52 }, (_, i) => `f${i}`);
    const dir = folder(Object.fromEntries(names.map((n) => [n, 'x'])));
    expect(fault(dir, [], names.slice(0, 50))).toBe(stays(...names.slice(0, 50)));
    expect(fault(dir, [], names)).toBe(`${stays(...names.slice(0, 50), 'and 2 more')}, and look for the others with git status`);
  });

  test('what stands under the name of a file that was to go is no fault when it is a folder, or lies behind a file or a link', () => {
    const dir = folder({ 'other/y': 'y', file: 'f' });
    mkdirSync(join(dir, 'folder'));
    symlinkSync('other', join(dir, 'link'));
    expect(fault(dir, [listed('other/y', 'y'), listed('link', 'other', LINK), listed('file', 'f')], ['folder', 'link/y', 'file/y'])).toBeNull();
  });

  test('a file the head lists in other letters is no fault, but a second name of it is', () => {
    const dir = folder({ 'README.txt': 'r', 'docs/r.txt': 'r' });
    const files = [listed('README.txt', 'r'), listed('docs/r.txt', 'r')];
    expect(fault(dir, files, ['Readme.txt', 'Docs/r.txt'])).toBeNull();
    linkSync(join(dir, 'README.txt'), join(dir, 'old.txt'));
    expect(fault(dir, files, ['old.txt'])).toBe(stays('old.txt'));
  });
});

// The measure is the real git: what it writes is right, and nothing else is.
describe('checkoutFault by the attributes of the head', () => {
  const git = (repo: string, args: string[], input?: string | Buffer, more: Record<string, string> = {}): Buffer =>
    execFileSync('/usr/bin/git', args, {
      cwd: repo,
      env: { PATH: '/usr/bin:/bin', HOME: repo, DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test', ...more },
      input,
      maxBuffer: 256 * MB,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

  /** A commit of these very bytes, whatever the attributes would have git make of them, written out by git. */
  function written(files: Record<string, string | Buffer>) {
    const repo = folder();
    git(repo, ['init', '-q', '-b', 'main']);
    const ids = new Map<string, string>();
    const records = Object.entries(files).map(([path, content]) => {
      const key = blobId(content);
      if (!ids.has(key)) ids.set(key, git(repo, ['hash-object', '-w', '--stdin'], Buffer.from(content)).toString().trim());
      return `100644 ${ids.get(key)}\t${path}\0`;
    });
    git(repo, ['update-index', '-z', '--index-info'], records.join(''));
    git(repo, ['commit', '-q', '-m', 'files']);
    git(repo, ['checkout-index', '-f', '-a']);
    const calls: string[] = [];
    const ask: AskGit = (args, input, _outBytes, objects) => {
      calls.push(args[0]!);
      return git(repo, ['--attr-source=HEAD', ...args], input, objects === undefined ? {} : { GIT_OBJECT_DIRECTORY: objects });
    };
    const objects = new Map<string, Checked>();
    const found = headFiles(ask, git(repo, ['rev-parse', 'HEAD']).toString().trim(), objects);
    if (!('files' in found)) throw new Error(found.bad);
    calls.length = 0;
    return { repo, calls, ask, files: found.files, objects, fault: () => checkoutFault(ask, repo, found.files, [], objects), read: (path: string) => readFileSync(join(repo, path)) };
  }

  const CONTENTS: Record<string, string> = {
    empty: '',
    lines: 'a\nb\n',
    'no-end': 'a\nb',
    'only-ends': '\n\n\n',
    crlf: 'a\r\nb\r\n',
    mixed: 'a\r\nb\n',
    'cr-cr-lf': 'a\r\r\nb\n',
    'lone-cr': 'a\rb\n',
    'cr-at-end': 'a\n\r',
    nul: 'a\0b\n',
    // One control character among fewer than 128 others makes a file binary, among 128 it does not.
    'control-127': `${'p'.repeat(127)}\u0001\n`,
    'control-128': `${'p'.repeat(128)}\u0001\n`,
    'control-tab-esc': '\b\t\u001b\f\n',
    del: 'a\u007f\n',
    'dos-end': 'a\n\u001a',
    'dos-middle': 'a\u001a\n',
    'high-bytes': '\u00e9\u00e9\n',
    // Longer than what git handles at once, with ends at even and at odd places.
    long: 'line\n'.repeat(60_000),
    'long-crlf': `a${'\r\n'.repeat(60_000)}\n`,
  };
  const named = (dir: string): Record<string, string> => Object.fromEntries(Object.entries(CONTENTS).map(([n, c]) => [`${dir}/${n}`, c]));

  test('asCheckedOut makes of each content what git writes', () => {
    const w = written({ '.gitattributes': 'text/* text eol=crlf\nauto/* text=auto eol=crlf\n', ...named('text'), ...named('auto') });
    for (const [name, content] of Object.entries(CONTENTS)) {
      expect({ name, text: asCheckedOut(Buffer.from(content), false).equals(w.read(`text/${name}`)), auto: asCheckedOut(Buffer.from(content), true).equals(w.read(`auto/${name}`)) }).toEqual({ name, text: true, auto: true });
    }
    // Both ways are taken by some of them.
    expect(w.read('text/mixed').toString()).toBe('a\r\nb\r\n');
    expect(w.read('auto/mixed').toString()).toBe('a\r\nb\n');
    expect(w.read('auto/lines').toString()).toBe('a\r\nb\r\n');
  });

  const RULES = ['text eol=crlf', 'eol=crlf', 'text=auto eol=crlf', 'text=input eol=crlf', '-text eol=crlf', 'text eol=lf', 'text', 'text=auto', 'binary', 'crlf eol=crlf', '-crlf eol=crlf', 'crlf=auto eol=crlf', 'crlf=input', '-text crlf eol=crlf', '-filter eol=crlf'];
  test('every way to ask for line endings, or not to: what git writes is right', () => {
    const files = Object.assign({}, ...RULES.map((_, i) => named(`r${i}`))) as Record<string, string>;
    const w = written({ '.gitattributes': RULES.map((r, i) => `r${i}/* ${r}\n`).join(''), ...files });
    expect(w.fault()).toBeNull();
    const crlf = RULES.filter((_, i) => w.read(`r${i}/lines`).includes('\r'));
    expect(crlf).toEqual(['text eol=crlf', 'eol=crlf', 'text=auto eol=crlf', 'text=input eol=crlf', 'crlf eol=crlf', 'crlf=auto eol=crlf', '-filter eol=crlf']);
  });

  test.each<[string, string, string, string]>([
    ['CRLF where the attributes ask for none', '*.txt text', 'a\nb\n', 'a\r\nb\r\n'],
    ['CRLF where the attributes ask for LF', '*.txt text eol=lf', 'a\nb\n', 'a\r\nb\r\n'],
    ['CRLF where the attributes say it is no text', '*.txt -text eol=crlf', 'a\nb\n', 'a\r\nb\r\n'],
    ['CRLF with another change', '*.txt text eol=crlf', 'a\nb\n', 'a\r\nc\r\n'],
    ['CRLF in one line and LF in the other', '*.txt text eol=crlf', 'a\nb\n', 'a\r\nb\n'],
    ['a CR more than git writes', '*.txt text eol=crlf', 'a\nb\n', 'a\r\r\nb\r\n'],
    ['all CRLF where git leaves a mixed file as it is', '*.txt text=auto eol=crlf', 'a\r\nb\n', 'a\r\nb\r\n'],
  ])('%s is wrong', (_name, rule, content, there) => {
    const w = written({ '.gitattributes': `${rule}\n`, 'x.txt': content });
    expect(w.fault()).toBeNull();
    writeFileSync(join(w.repo, 'x.txt'), there);
    expect(w.fault()).toBe(notSigned('x.txt'));
  });

  test('attributes that lie in the checkout and not in the head are not asked', () => {
    const w = written({ '.gitattributes': '# none\n', 'x.txt': 'a\n', 'deep/y.txt': 'a\n' });
    writeFileSync(join(w.repo, 'deep', '.gitattributes'), '*.txt text eol=crlf\n');
    writeFileSync(join(w.repo, 'deep', 'y.txt'), 'a\r\n');
    expect(w.fault()).toBe(notSigned('deep/y.txt'));
  });

  test('many files with CRLF are read together, not one by one', () => {
    const w = written({ '.gitattributes': '* text eol=crlf\n', ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}`, `${i}\n`])) });
    expect(w.fault()).toBeNull();
    expect(w.read('f7').toString()).toBe('7\r\n');
    expect(w.calls.length).toBeLessThanOrEqual(4);
  });

  test('a file with a filter was not checked, whatever it holds; a wrong one goes before it', () => {
    const w = written({ '.gitattributes': '*.bin filter=lfs -text\n', 'a.bin': 'pointer\n', 'b.txt': 'b\n', 'deep/c.bin': 'pointer\n' });
    expect(w.fault()).toBe(`a.bin was not checked: ${FILTER}; and 1 more`);
    writeFileSync(join(w.repo, 'a.bin'), 'the large file itself');
    expect(w.fault()).toBe(`a.bin was not checked: ${FILTER}; and 1 more`);
    chmodSync(join(w.repo, 'deep', 'c.bin'), 0o755);
    expect(w.fault()).toBe(notSigned('deep/c.bin'));
    chmodSync(join(w.repo, 'deep', 'c.bin'), 0o644);
    writeFileSync(join(w.repo, 'b.txt'), 'evil\n');
    expect(w.fault()).toBe(notSigned('b.txt'));
  });

  test('git runs no filter on a link, so a link under such a rule is checked', () => {
    const repo = folder({ '.gitattributes': '* filter=lfs\n' });
    symlinkSync('there', join(repo, 'link'));
    git(repo, ['init', '-q', '-b', 'main']);
    const asked: string[] = [];
    const ask: AskGit = (args, input) => {
      asked.push(input!.toString());
      return git(repo, args, input);
    };
    const files = [listed('.gitattributes', '* filter=lfs\n'), listed('link', 'there', LINK)];
    const objects = new Map([[files[0]!.id, { type: 'blob', content: Buffer.from('* filter=lfs\n') }]]);
    expect(checkoutFault(ask, repo, files, [], objects)).toBe(`.gitattributes was not checked: ${FILTER}`);
    unlinkSync(join(repo, 'link'));
    symlinkSync('evil', join(repo, 'link'));
    expect(checkoutFault(ask, repo, files, [], objects)).toBe(notSigned('link'));
    expect(asked[0]).toBe('.gitattributes\0');
  });

  test('an answer about other paths than were asked for is no answer', () => {
    const dir = folder({ '.gitattributes': '', x: 'x' });
    const files = [listed('.gitattributes', ''), listed('x', 'x')];
    for (const answer of ['', 'x\0filter\0unspecified\0', '.gitattributes\0text\0unspecified\0'.repeat(8)]) {
      expect(() => checkoutFault(() => Buffer.from(answer), dir, files, [], new Map([[files[0]!.id, { type: 'blob', content: Buffer.alloc(0) }]]))).toThrow('git check-attr');
    }
  });

  test('a folder emptied and taken away: each of its files is wrong, and named', () => {
    const w = written({ '.gitattributes': '* text eol=crlf\n', 'deep/a': 'a\n', 'deep/b': 'b\n' });
    unlinkSync(join(w.repo, 'deep', 'a'));
    unlinkSync(join(w.repo, 'deep', 'b'));
    rmdirSync(join(w.repo, 'deep'));
    expect(w.fault()).toBe(notSigned('deep/a', 'deep/b'));
  });

  test('of files that differ under CRLF and others that are wrong, all are named in the order of the list', () => {
    const w = written({ '.gitattributes': '*.txt text eol=crlf\n', 'a.txt': 'a\n', 'b.bin': 'b\n', 'c.txt': 'c\n', 'd.txt': 'd\n' });
    writeFileSync(join(w.repo, 'b.bin'), 'evil\n');
    expect(w.fault()).toBe(notSigned('b.bin'));
    writeFileSync(join(w.repo, 'c.txt'), 'evil\r\n');
    expect(w.fault()).toBe(notSigned('b.bin', 'c.txt'));
    writeFileSync(join(w.repo, 'a.txt'), 'evil\r\n');
    expect(w.fault()).toBe(notSigned('a.txt', 'b.bin', 'c.txt'));
  });

  test('git is asked for attributes in a folder that holds only what was checked and says something of them; nobody else may look in, and nothing of it is left', () => {
    const w = written({ '.gitattributes': '*.txt text eol=crlf\n', 'sub/.gitattributes': '*.txt -text\n', 'sub/x.txt': 'a\n', 'x.txt': 'x\n' });
    const tmp = folder();
    vi.stubEnv('TMPDIR', tmp);
    const seen: { mode: number; ids: string[] }[] = [];
    const looking: AskGit = (args, input, outBytes, objects) => {
      if (args[0] === 'check-attr') {
        const ids = readdirSync(objects!).flatMap((d) => readdirSync(join(objects!, d)).map((f) => `${d}${f}`));
        seen.push({ mode: statSync(join(tmp, readdirSync(tmp)[0]!)).mode & 0o777, ids: ids.sort() });
      }
      return w.ask(args, input, outBytes, objects);
    };
    expect(checkoutFault(looking, w.repo, w.files, [], w.objects)).toBeNull();
    const id = (name: string): string => git(w.repo, ['rev-parse', name]).toString().trim();
    expect(seen).toEqual([{ mode: 0o700, ids: ['HEAD', 'HEAD^{tree}', 'HEAD:sub', 'HEAD:.gitattributes', 'HEAD:sub/.gitattributes'].map(id).sort() }]);
    expect(readdirSync(tmp)).toEqual([]);
    const failing: AskGit = (_args, _input, _outBytes, objects) => {
      throw new Error(`asked in ${readdirSync(tmp).length} folder, ${objects!.startsWith(tmp)}`);
    };
    expect(() => checkoutFault(failing, w.repo, w.files, [], w.objects)).toThrow('asked in 1 folder, true');
    expect(readdirSync(tmp)).toEqual([]);
  });

  // git itself says nothing of it, and answers that there are no attributes.
  test('a head whose attributes file was not handed on gets no answer', () => {
    const w = written({ '.gitattributes': '*.txt filter=lfs\n', 'x.txt': 'x\n' });
    expect(() => checkoutFault(w.ask, w.repo, w.files, [], new Map())).toThrow('an attributes file of the head was not handed on');
  });
});
