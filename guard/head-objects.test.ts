import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, test } from 'vitest';
import { type Checked, type Git, headFiles, readFiles } from './head-objects.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';

afterEach(cleanTmp);

/** What the walk calls bad, or null when it lists the files. */
function badObject(git: Git, head: string): string | null {
  const found = headFiles(git, head);
  return 'bad' in found ? found.bad : null;
}

const MB = 1024 * 1024;
const IDENT = { GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' };
const env = (home: string) => ({ PATH: '/usr/bin:/bin', HOME: home, DEVELOPER_DIR: '/Applications/Xcode.app/Contents/Developer', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', ...IDENT });
const run = (repo: string, args: string[], input?: string | Buffer): Buffer =>
  execFileSync('/usr/bin/git', ['--no-replace-objects', ...args], { cwd: repo, env: env(repo), input, maxBuffer: 64 * MB });
const git = (repo: string, ...args: string[]): string => run(repo, args).toString().trim();

function repository(): string {
  const repo = realpathSync(makeTmp('head-objects'));
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'gc.auto', '0');
  git(repo, 'config', 'maintenance.auto', 'false');
  return repo;
}

function commitFiles(repo: string, files: Record<string, string | Buffer>): string {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(repo, name, '..'), { recursive: true });
    writeFileSync(join(repo, name), content);
  }
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'files');
  return git(repo, 'rev-parse', 'HEAD');
}

const id = (repo: string, spec: string): string => git(repo, 'rev-parse', spec);
const loose = (repo: string, object: string): string => join(repo, '.git', 'objects', object.slice(0, 2), object.slice(2));

/** Puts another content of the given type where the object lies. */
function forge(repo: string, object: string, type: string, text: string): void {
  unlinkSync(loose(repo, object));
  writeFileSync(loose(repo, object), deflateSync(Buffer.from(`${type} ${Buffer.byteLength(text)}\0${text}`)));
}

/** An object written as given, hash and all, however wrong its content is. */
const literal = (repo: string, type: string, content: Buffer): string => run(repo, ['hash-object', '-w', '-t', type, '--literally', '--stdin'], content).toString().trim();

const commitOfTree = (repo: string, tree: string): string => literal(repo, 'commit', Buffer.from(`tree ${tree}\nauthor a <a@example.test> 0 +0000\ncommitter a <a@example.test> 0 +0000\n\nm\n`));

/** One entry of a folder, as git stores it. */
const entry = (mode: string, name: Buffer | string, object: string): Buffer => Buffer.concat([Buffer.from(`${mode} `), Buffer.from(name), Buffer.from([0]), Buffer.from(object, 'hex')]);

type Call = { args: string[]; input?: string; bytes: number };

/** The check of `head`, with the calls it made of git. */
function check(repo: string, head: string): { bad: string | null; calls: Call[] } {
  const calls: Call[] = [];
  const bad = badObject((args, input, outBytes = 0) => {
    // The room restore's runner makes.
    const out = execFileSync('/usr/bin/git', ['--no-replace-objects', ...args], { cwd: repo, env: env(repo), input, maxBuffer: Math.max(16 * MB, outBytes), stdio: ['pipe', 'pipe', 'pipe'] });
    calls.push({ args, input, bytes: out.length });
    return out;
  }, head);
  return { bad, calls };
}

const readsContents = (arg: string): boolean => arg.startsWith('--batch=');
const parts = (calls: Call[]): Call[] => calls.filter((c) => c.args.some(readsContents));
/** The word a call asks git to put before each of its header lines. */
const markOf = (args: string[]): string | undefined => args.find((a) => a.startsWith('--batch='))?.slice('--batch='.length).split(' ')[0];
const asked = (c: Call): string[] => (c.input ?? '').split('\n').filter((l) => l !== '');

describe('badObject', () => {
  test('a whole head is null: folders, a link, an empty file, names with a newline', () => {
    const repo = repository();
    symlinkSync('a/b/c.txt', join(repo, 'link'));
    const head = commitFiles(repo, { 'a/b/c.txt': 'c', 'empty.txt': '', 'two\nlines.txt': 'n' });
    expect(check(repo, head).bad).toBeNull();
  });

  test('a submodule is passed over: its commit is never asked for', () => {
    const repo = repository();
    const blob = literal(repo, 'blob', Buffer.from('a'));
    const missing = 'e'.repeat(40);
    const head = commitOfTree(repo, literal(repo, 'tree', Buffer.concat([entry('100644', 'a.txt', blob), entry('160000', 'sub', missing)])));
    const { bad, calls } = check(repo, head);
    expect(bad).toBeNull();
    expect(calls.flatMap(asked)).not.toContain(missing);
  });

  test('a name that is no UTF-8 is read from its bytes, and the head is whole', () => {
    const repo = repository();
    const blob = literal(repo, 'blob', Buffer.from('a'));
    const head = commitOfTree(repo, literal(repo, 'tree', entry('100644', Buffer.from([0x62, 0xff]), blob)));
    expect(check(repo, head).bad).toBeNull();
  });

  test('a forged link is found as a file is', () => {
    const repo = repository();
    symlinkSync('a.txt', join(repo, 'link'));
    const head = commitFiles(repo, { 'a.txt': 'a' });
    forge(repo, id(repo, `${head}:link`), 'blob', '/etc');
    expect(check(repo, head).bad).toBe('link');
  });

  test('a commit of the right content under another type is bad', () => {
    const repo = repository();
    const head = commitFiles(repo, { 'a.txt': 'a' });
    const content = run(repo, ['cat-file', 'commit', head]).toString();
    forge(repo, head, 'blob', content);
    expect(check(repo, head).bad).toBe('the commit');
  });

  test('a file listed as a folder is bad, though its content matches its hash', () => {
    const repo = repository();
    const blob = literal(repo, 'blob', Buffer.from('a'));
    const head = commitOfTree(repo, literal(repo, 'tree', entry('40000', 'dir', blob)));
    expect(check(repo, head).bad).toBe('dir');
  });

  test.each<[string, Buffer]>([
    ['ends inside an entry', Buffer.concat([Buffer.from('100644 a\0'), Buffer.alloc(7)])],
    ['has no name ending', Buffer.from('100644 a')],
    ['has no space after the mode', Buffer.from('nonsense')],
  ])('a folder that matches its hash and %s is bad', (_name, content) => {
    const repo = repository();
    const head = commitOfTree(repo, literal(repo, 'tree', content));
    expect(check(repo, head).bad).toBe('the top folder');
  });

  test.each<[string, string, string]>([
    ['a newline', 'ok\nrestored', '"ok\\nrestored"'],
    ['a terminal escape', 'a\u001b[2Kb', '"a\\u001b[2Kb"'],
  ])('a bad file whose name holds %s is given as JSON writes it', (_name, file, shown) => {
    const repo = repository();
    const head = commitFiles(repo, { [`dir/${file}`]: 'a' });
    forge(repo, id(repo, `${head}:dir/${file}`), 'blob', 'b');
    expect(check(repo, head).bad).toBe(shown.replace('"', '"dir/'));
  });

  test('what JSON leaves as it is and a terminal may act on or hide is escaped too', () => {
    const repo = repository();
    const blob = literal(repo, 'blob', Buffer.from('a'));
    const head = commitOfTree(repo, literal(repo, 'tree', entry('100644', 'a\u007f\u009b\u2028\u202e\u200b\u2066\ufeffb', blob)));
    forge(repo, blob, 'blob', 'b');
    expect(check(repo, head).bad).toBe('"a\\u007f\\u009b\\u2028\\u202e\\u200b\\u2066\\ufeffb"');
  });

  test('a mark that reorders, a soft hyphen and a tag character are escaped, each half of the last', () => {
    const repo = repository();
    const blob = literal(repo, 'blob', Buffer.from('a'));
    const head = commitOfTree(repo, literal(repo, 'tree', entry('100644', 'a\u061cb\u00adc\u{e0041}', blob)));
    forge(repo, blob, 'blob', 'b');
    expect(check(repo, head).bad).toBe('"a\\u061cb\\u00adc\\udb40\\udc41"');
  });

  test('a letter that shows as nothing is escaped', () => {
    const repo = repository();
    const blob = literal(repo, 'blob', Buffer.from('a'));
    const head = commitOfTree(repo, literal(repo, 'tree', entry('100644', 'a\u3164b', blob)));
    forge(repo, blob, 'blob', 'b');
    expect(check(repo, head).bad).toBe('"a\\u3164b"');
  });

  test('a bad file whose name is no UTF-8 is given in quotes, and a name in other letters as it is', () => {
    const repo = repository();
    const blob = literal(repo, 'blob', Buffer.from('a'));
    const head = commitOfTree(repo, literal(repo, 'tree', entry('100644', Buffer.from([0x62, 0xff]), blob)));
    forge(repo, blob, 'blob', 'b');
    expect(check(repo, head).bad).toBe('"b\ufffd"');
    const other = repository();
    const second = commitFiles(other, { 'caf\u00e9.txt': 'a' });
    forge(other, id(other, `${second}:caf\u00e9.txt`), 'blob', 'b');
    expect(check(other, second).bad).toBe('caf\u00e9.txt');
  });

  test('sizes are asked first, and more than 8 MB of files comes in parts of at most 8 MB', () => {
    const repo = repository();
    const head = commitFiles(repo, Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`part${i}.bin`, Buffer.alloc(1.5 * MB, `${i} `)])));
    const { bad, calls } = check(repo, head);
    expect(bad).toBeNull();
    expect(calls.findIndex((c) => c.args.includes('--batch-check'))).toBeGreaterThanOrEqual(0);
    expect(calls.findIndex((c) => c.args.includes('--batch-check'))).toBeLessThan(calls.findIndex((c) => c.args.some(readsContents)));
    for (const part of parts(calls)) expect(part.bytes).toBeLessThanOrEqual(8 * MB + 100 * asked(part).length);
    expect(parts(calls).filter((p) => p.bytes > MB).length).toBeGreaterThanOrEqual(3);
  });

  test('a file over 8 MB is a part of its own', () => {
    const repo = repository();
    const head = commitFiles(repo, { 'big.bin': Buffer.alloc(17 * MB, 'b'), 'small.txt': 's' });
    const big = id(repo, `${head}:big.bin`);
    const { bad, calls } = check(repo, head);
    expect(bad).toBeNull();
    expect(parts(calls).filter((p) => asked(p).includes(big)).map(asked)).toEqual([[big]]);
  });

  test('each object is asked for once, however often it is listed', () => {
    const repo = repository();
    const head = commitFiles(repo, { 'a/x/same.txt': 's', 'b/x/same.txt': 's', 'same.txt': 's' });
    const { bad, calls } = check(repo, head);
    expect(bad).toBeNull();
    const ids = parts(calls).flatMap(asked);
    expect(ids).toHaveLength(new Set(ids).size);
    // The commit, the top folder, a, its x (which is b and its x too, up to the names), and the one file.
    expect(new Set(ids)).toEqual(new Set([head, id(repo, `${head}^{tree}`), id(repo, `${head}:a`), id(repo, `${head}:a/x`), id(repo, `${head}:same.txt`)]));
  });
});

// git prints the size an object's own header claims and then whatever inflates, so what comes back has to be exactly
// what was announced, or an object writes records of its own.
describe('badObject and what an object says of its size', () => {
  const SIGNED = 'echo signed\n';
  const N = SIGNED.length;

  /** Puts these bytes, header and all, where the object lies. */
  function forgeRaw(repo: string, object: string, bytes: Buffer): void {
    unlinkSync(loose(repo, object));
    writeFileSync(loose(repo, object), bytes);
  }
  const zipped = (raw: string): Buffer => deflateSync(Buffer.from(raw));

  function files(named: Record<string, string>) {
    const repo = repository();
    const head = commitFiles(repo, named);
    return { repo, head, object: (name: string) => id(repo, `${head}:${name}`) };
  }

  test.each<[string, (x: string) => string]>([
    ['says it is empty and has a true record behind other text', (x) => `blob 0\0echo evil\nexit 0\n${x} blob ${N}\n${SIGNED}`],
    ['says its true size and has text behind it', () => `blob ${N}\0${SIGNED}echo evil\n`],
  ])('a file that %s is bad', (_name, raw) => {
    const { repo, head, object } = files({ 'write.txt': SIGNED });
    forgeRaw(repo, object('write.txt'), zipped(raw(object('write.txt'))));
    expect(check(repo, head).bad).toBe('write.txt');
  });

  // The check is run in a process of its own: a loop that never yields is stopped by nothing less.
  test('a file with a line of three words behind it is bad, and the check ends', () => {
    const { repo, head, object } = files({ 'write.txt': SIGNED });
    forgeRaw(repo, object('write.txt'), zipped(`blob ${N}\0${SIGNED}a\nx y z\n`));
    const script = `
      import { execFileSync } from 'node:child_process';
      import { headFiles } from ${JSON.stringify(new URL('./head-objects.ts', import.meta.url).href)};
      const git = (args, input) => execFileSync('/usr/bin/git', ['--no-replace-objects', ...args], { cwd: ${JSON.stringify(repo)}, env: ${JSON.stringify(env(repo))}, input, stdio: ['pipe', 'pipe', 'pipe'] });
      console.log(JSON.stringify(headFiles(git, ${JSON.stringify(head)}).bad));
    `;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
    expect({ signal: r.signal, out: r.stdout.trim() }).toEqual({ signal: null, out: '"write.txt"' });
  });

  test('a true record in one file does not vouch for another forged file of its part', () => {
    const { repo, head, object } = files({ 'a.txt': SIGNED, 'z.txt': 'z\n' });
    const victim = object('a.txt');
    forgeRaw(repo, object('z.txt'), zipped(`blob 2\0z\n\n${victim} blob ${N}\n${SIGNED}`));
    forgeRaw(repo, victim, zipped(`blob ${N}\0echo forged\n`));
    expect(check(repo, head).bad).toBe('a.txt');
  });

  test('a file without its last newline is bad, though git writes one behind it', () => {
    const { repo, head, object } = files({ 'write.txt': SIGNED });
    forgeRaw(repo, object('write.txt'), zipped(`blob ${N}\0${SIGNED.slice(0, -1)}`));
    expect(check(repo, head).bad).toBe('write.txt');
  });

  const long = Array.from({ length: 2000 }, (_, i) => `line ${i * 7919}\n`).join('');
  test.each<[string, Buffer]>([
    ['a body that breaks off', zipped(`blob ${long.length}\0${long}`).subarray(0, 2000)],
    ['nothing that was ever compressed', Buffer.from('nothing that inflates')],
  ])('a file of %s is bad at its path', (_name, bytes) => {
    const { repo, head, object } = files({ 'a.txt': 'a', 'long.txt': long });
    forgeRaw(repo, object('long.txt'), bytes);
    expect(check(repo, head).bad).toBe('long.txt');
  });

  test('a forged file beside sound ones names its own path and no other', () => {
    const { repo, head, object } = files({ 'a.txt': 'a\n', 'm.txt': 'm\n', 'z.txt': SIGNED });
    forgeRaw(repo, object('z.txt'), zipped(`blob ${N}\0${SIGNED}echo evil\n`));
    expect(check(repo, head).bad).toBe('z.txt');
  });

  test('an object that claims more than 128 MB is bad at its path, and is never read', () => {
    const { repo, head, object } = files({ 'a.txt': 'a', 'big.txt': 'b' });
    const big = object('big.txt');
    forgeRaw(repo, big, zipped(`blob ${128 * MB + 1}\0b`));
    const { bad, calls } = check(repo, head);
    expect(bad).toBe('big.txt');
    expect(parts(calls).flatMap(asked)).not.toContain(big);
  });

  test.each<[string, string, string]>([
    ['a file', ':big.txt', 'big.txt'],
    ['the top folder', '^{tree}', 'the top folder'],
  ])('%s whose header claims more than 128 MB is told as too big', (_name, spec, place) => {
    const repo = repository();
    const head = commitFiles(repo, { 'a.txt': 'a', 'big.txt': 'b' });
    forgeRaw(repo, id(repo, `${head}${spec}`), zipped(`${spec === ':big.txt' ? 'blob' : 'tree'} ${128 * MB + 1}\0b`));
    expect(headFiles((args, input) => run(repo, args, input), head)).toEqual({ bad: place, tooBig: true });
  });

  test('a missing file is not told as too big, and neither is one before a file that claims to be', () => {
    const repo = repository();
    const head = commitFiles(repo, { 'a.txt': 'a', 'big.txt': 'b' });
    forgeRaw(repo, id(repo, `${head}:big.txt`), zipped(`blob ${128 * MB + 1}\0b`));
    unlinkSync(loose(repo, id(repo, `${head}:a.txt`)));
    expect(headFiles((args, input) => run(repo, args, input), head)).toEqual({ bad: 'a.txt' });
  });

  // The output of two forged files can be exactly what was announced, with the line of one standing in a signed file:
  // only a header that no file can hold tells git's lines from a file's.
  test('a signed file that holds the line of another file of its part does not stand in for it', () => {
    const y = run(repository(), ['hash-object', '--stdin'], SIGNED).toString().trim();
    const line = `${y} blob ${N}\n`;
    const signed = `intro\n${line}rest\n`;
    const { repo, head, object } = files({ 'f.txt': signed, 'z.txt': SIGNED });
    forgeRaw(repo, object('f.txt'), zipped(`blob ${signed.length}\0intro`));
    forgeRaw(repo, y, zipped(`blob ${N}\0rest\n\n${line}${SIGNED}`));
    expect(check(repo, head).bad).toBe('f.txt');
  });

  test('each reading of contents has a header word of its own, made anew', () => {
    const { repo, head } = files({ 'a.txt': 'a' });
    const marks = parts(check(repo, head).calls).map((c) => markOf(c.args));
    expect(marks.length).toBeGreaterThanOrEqual(3);
    for (const mark of marks) expect(mark).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set(marks).size).toBe(marks.length);
  });

  test('a header without the word asked for is bad', () => {
    const { repo, head } = files({ 'a.txt': 'a' });
    const bad = badObject((args, input) => {
      const out = run(repo, args, input);
      const mark = markOf(args);
      return mark === undefined ? out : Buffer.from(out.toString('latin1').replaceAll(`${mark} `, ''), 'latin1');
    }, head);
    expect(bad).toBe('the commit');
  });

  test('a line more than was asked for from the sizes call is not passed over', () => {
    const { repo, head } = files({ 'a.txt': 'a' });
    const bad = badObject((args, input) => {
      const out = run(repo, args, input);
      return args.includes('--batch-check') ? Buffer.concat([out, Buffer.from('more\n')]) : out;
    }, head);
    expect(bad).toBe('the commit');
  });
});

// The first bad object settles the answer, and a repository can be prepared so that each further question takes long.
describe('badObject after the first bad object', () => {
  /** Fifty files, their ids in the order git lists them. */
  function fifty() {
    const repo = repository();
    const names = Array.from({ length: 50 }, (_, i) => `f${String(i).padStart(2, '0')}`);
    const head = commitFiles(repo, Object.fromEntries(names.map((n) => [n, n])));
    return { repo, head, ids: names.map((n) => id(repo, `${head}:${n}`)) };
  }

  /** The check of `head` with a git that throws `error` for a call `fails` picks; what each such call asked for. */
  function withFault(repo: string, head: string, fails: (args: string[], asked: string[]) => boolean, error: object) {
    const failed: string[][] = [];
    const all: Call[] = [];
    const run_ = () =>
      badObject((args, input) => {
        const call = { args, input, bytes: 0 };
        all.push(call);
        if (fails(args, asked(call))) {
          failed.push(asked(call));
          throw Object.assign(new Error('git gave nothing'), error);
        }
        return run(repo, args, input);
      }, head);
    return { check: run_, failed, all };
  }

  const sizes = (args: string[]): boolean => args.includes('--batch-check');
  const reading = (args: string[]): boolean => args.some(readsContents);
  const KINDS: [string, (args: string[]) => boolean][] = [
    ['sizes', sizes],
    ['contents', reading],
  ];

  test.each(KINDS)('when the %s of fifty files cannot be had, nothing is asked after the first single failure', (_name, kind) => {
    const { repo, head, ids } = fifty();
    const fault = withFault(repo, head, (args, wanted) => kind(args) && wanted.some((w) => ids.includes(w)), { status: 128 });
    expect(fault.check()).toBe('f00');
    expect(fault.failed).toEqual([ids, [ids[0]]]);
    expect(fault.all.at(-1)!.input).toBe(`${ids[0]}\n`);
  });

  test('of two forged files in two parts, the second is never asked for', () => {
    const repo = repository();
    const head = commitFiles(repo, { 'a.bin': Buffer.alloc(5 * MB, 'a'), 'b.bin': Buffer.alloc(5 * MB, 'b') });
    const [a, b] = [id(repo, `${head}:a.bin`), id(repo, `${head}:b.bin`)];
    for (const object of [a, b]) forge(repo, object, 'blob', 'x'.repeat(5 * MB));
    const { bad, calls } = check(repo, head);
    expect(bad).toBe('a.bin');
    expect(parts(calls).flatMap(asked)).toContain(a);
    expect(parts(calls).flatMap(asked)).not.toContain(b);
  });

  test.each<[string, (repo: string, object: string) => void]>([
    ['is missing', (repo, object) => unlinkSync(loose(repo, object))],
    [
      'claims more than 128 MB',
      (repo, object) => {
        unlinkSync(loose(repo, object));
        writeFileSync(loose(repo, object), deflateSync(Buffer.from(`blob ${128 * MB + 1}\0b`)));
      },
    ],
  ])('behind a file that %s, no other is read', (_name, spoil) => {
    const { repo, head, ids } = fifty();
    spoil(repo, ids[1]!);
    const { bad, calls } = check(repo, head);
    expect(bad).toBe('f01');
    const read = parts(calls).flatMap(asked);
    expect(read).toContain(ids[0]);
    expect(read.filter((r) => ids.slice(1).includes(r))).toEqual([]);
  });

  // git that did not answer has said nothing about the object.
  test.each(KINDS)('a timed-out reading of the %s throws, and calls nothing bad', (_name, kind) => {
    const { repo, head } = fifty();
    const fault = withFault(repo, head, kind, { status: null, code: 'ETIMEDOUT' });
    expect(fault.check).toThrow('git gave nothing');
  });

  test.each(KINDS)('too much output for the %s is bad at its path', (_name, kind) => {
    const { repo, head } = fifty();
    const fault = withFault(repo, head, kind, { status: null, code: 'ENOBUFS' });
    expect(fault.check()).toBe('the commit');
  });
});

describe('headFiles', () => {
  test('gives every file and link of the head with its mode, those of a folder listed twice at both places, and no submodule', () => {
    const repo = repository();
    symlinkSync('a.txt', join(repo, 'link'));
    commitFiles(repo, { 'a.txt': 'a', 'run.sh': 'r', 'one/x/same.txt': 's', 'two/x/same.txt': 's', 'two\nlines.txt': 'n' });
    git(repo, 'update-index', '--chmod=+x', 'run.sh');
    git(repo, 'update-index', '--add', '--cacheinfo', `160000,${'e'.repeat(40)},sub`);
    git(repo, 'commit', '-q', '-m', 'mode and submodule');
    const head = id(repo, 'HEAD');
    const found = headFiles((args, input) => run(repo, args, input), head);
    if (!('files' in found)) throw new Error(found.bad);
    expect(found.files.map((f) => `${f.mode.toString(8)} ${f.id} ${f.path.toString()}`).sort()).toEqual(
      [
        `100644 ${id(repo, 'HEAD:a.txt')} a.txt`,
        `120000 ${id(repo, 'HEAD:link')} link`,
        `100644 ${id(repo, 'HEAD:one/x/same.txt')} one/x/same.txt`,
        `100755 ${id(repo, 'HEAD:run.sh')} run.sh`,
        `100644 ${id(repo, 'HEAD:one/x/same.txt')} two/x/same.txt`,
        `100644 ${id(repo, 'HEAD:two\nlines.txt')} two\nlines.txt`,
      ].sort(),
    );
  });

  test('gives a name that is no UTF-8 as its bytes', () => {
    const repo = repository();
    const name = Buffer.from([0x62, 0xff]);
    const blob = literal(repo, 'blob', Buffer.from('a'));
    const head = commitOfTree(repo, literal(repo, 'tree', entry('100644', name, blob)));
    expect(headFiles((args, input) => run(repo, args, input), head)).toEqual({ files: [{ path: name, id: blob, mode: 0o100644 }] });
  });

  test('hands on what it checked of the commit, its folders and its attributes files, and of no other file', () => {
    const repo = repository();
    // The file `rules` stands higher up with the same bytes, so the walk has met them already.
    const head = commitFiles(repo, { rules: '*.x text\n', 'sub/.gitattributes': '*.x text\n', '.gitattributes': '*.y text\n', 'sub/b.txt': 'b' });
    const objects = new Map<string, Checked>();
    headFiles((args, input) => run(repo, args, input), head, objects);
    const said = [...objects].filter(([, o]) => o.content !== undefined).map(([object, o]) => `${object} ${o.type} ${o.content!.toString('latin1')}`);
    const names = ['', '^{tree}', ':sub', ':.gitattributes', ':sub/.gitattributes'];
    const expected = names.map((n) => id(repo, `${head}${n}`)).map((object) => {
      const type = git(repo, 'cat-file', '-t', object);
      return `${object} ${type} ${run(repo, ['cat-file', type, object]).toString('latin1')}`;
    });
    expect(said.sort()).toEqual(expected.sort());
  });

  test('gives the place of what does not match its hash, and no files', () => {
    const repo = repository();
    const head = commitFiles(repo, { 'a.txt': 'a' });
    forge(repo, id(repo, `${head}:a.txt`), 'blob', 'b');
    expect(headFiles((args, input) => run(repo, args, input), head)).toEqual({ bad: 'a.txt' });
  });
});

describe('readFiles', () => {
  test('hands on each file once, with its content, however many parts they come in', () => {
    const repo = repository();
    const contents = Array.from({ length: 4 }, (_, i) => Buffer.alloc(3 * MB, `${i} `));
    const ids = contents.map((c) => literal(repo, 'blob', c));
    const got = new Map<string, Buffer>();
    readFiles((args, input) => run(repo, args, input), ids, (object, content) => got.set(object, Buffer.from(content)));
    expect([...got.keys()]).toEqual(ids);
    expect(ids.every((object, i) => got.get(object)!.equals(contents[i]!))).toBe(true);
  });

  test('one that does not match its hash is not handed on', () => {
    const repo = repository();
    const [a, b] = ['a', 'b'].map((c) => literal(repo, 'blob', Buffer.from(c))) as [string, string];
    forge(repo, b, 'blob', 'evil');
    const got: string[] = [];
    readFiles((args, input) => run(repo, args, input), [a, b], (object) => got.push(object));
    expect(got).toEqual([a]);
  });
});
