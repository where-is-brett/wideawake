// The package file: what is in it, that it is the same bytes every time, and that the command packs a commit.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { sortText } from './rename.ts';
import type { RenameConfig } from './rename.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const USAGE = 'usage: node scripts/package.ts <commit> <out folder>';
const LONG = 120_000;

const made: string[] = [];
function scratch(tag: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `package-${tag}-`)));
  made.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function walk(dir: string, under = ''): string[] {
  return fs.readdirSync(path.join(dir, under), { withFileTypes: true }).flatMap((e) => {
    const rel = under ? `${under}/${e.name}` : e.name;
    return e.isDirectory() ? walk(dir, rel) : [rel];
  }).sort();
}

const sha = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// Node may keep its own compile cache in the temporary folder; that is not ours.
const left = (tmp: string) => fs.readdirSync(tmp).filter((n) => n !== 'node-compile-cache');

function unpack(file: string): string {
  const dir = scratch('unpacked');
  execFileSync('tar', ['-xpzf', file, '-C', dir]);
  return path.join(dir, 'package');
}

function withTmp<T>(tmp: string, f: () => T): T {
  const before = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  try {
    return f();
  } finally {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
  }
}

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' });

// The modules of the records adapter, compiled with their declarations, and what they run of the core.
const RECORDS = ['clean', 'core', 'map', 'plan', 'project', 'read', 'reasons'].flatMap((n) => [`adapters/records/${n}.d.ts`, `adapters/records/${n}.js`]);
const CORE = [
  ...['kinds', 'project', 'protected', 'records', 'refusal', 'report', 'settings', 'tree', 'words', 'yaml'].map((n) => `core/scripts/lib/${n}.mjs`),
  // The folders are listed, not named, as the packer does it: one is named with a word this file may not hold.
  ...fs.readdirSync(path.resolve(import.meta.dirname, '../core/extras'), { withFileTypes: true })
    .filter((e) => e.isDirectory()).map((e) => e.name).sort().map((n) => `core/extras/${n}/index.mjs`),
  'core/schema/wideawake.schema.json',
];

// The files that go in as they are, each under its own name.
const COPIED = [
  ...CORE,
  'format/contract.js', 'format/certificate.js', 'heavy/proof.mjs', 'guard/client.mjs',
  ...walk(path.join(ROOT, 'site/public')).filter((f) => !f.includes('.test.')).map((f) => `site/public/${f}`),
  ...fs.readdirSync(path.join(ROOT, 'site')).filter((f) => /^schema.*\.sql$/.test(f)).map((f) => `site/${f}`),
  'mac/courier/courier', 'mac/courier/wake', 'mac/courier/empty-mcp.json',
  'mac/install/wideawake-install', 'mac/install/answer-keys-install', 'mac/install/first-run.txt', 'mac/keychain-prompt',
  'deploy/h2-machine.sh', 'LICENSE', 'NOTICE', 'CHANGELOG.md',
];

describe('the package of this repository', () => {
  let pkg = '';
  let files: string[] = [];
  let version = '';
  let first: { file: string; sha256: string };
  let second: { file: string; sha256: string };
  let outA = '';
  let outB = '';
  let tmpA = '';
  let tmpB = '';
  let copy = '';

  beforeAll(async () => {
    const { packFrom } = await import('./package.ts');
    version = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();

    // The second tree: the same files in another folder, with other times and as a strict umask would leave them.
    copy = scratch('copy');
    const listed = git(ROOT, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean);
    const old = new Date('2001-02-03T04:05:06Z');
    for (const f of listed) {
      const from = path.join(ROOT, f);
      if (!fs.existsSync(from) || !fs.statSync(from).isFile()) continue;
      const to = path.join(copy, f);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      fs.chmodSync(to, fs.statSync(from).mode & 0o700);
      fs.utimesSync(to, old, old);
    }

    outA = scratch('out-a');
    outB = scratch('out-b');
    tmpA = scratch('tmp-a');
    tmpB = scratch('tmp-b');
    first = withTmp(tmpA, () => packFrom(ROOT, outA));
    second = withTmp(tmpB, () => packFrom(copy, outB));
    pkg = unpack(first.file);
    files = walk(pkg);
  }, LONG);

  const read = (f: string) => fs.readFileSync(path.join(pkg, f), 'utf8');

  it('is one file, named by the version, with its own hash, and leaves no temporary folder', () => {
    const name = `wideawake-${version}.tgz`;
    expect(first.file).toBe(path.join(outA, name));
    expect(fs.readdirSync(outA)).toEqual([name]);
    expect(first.sha256).toBe(sha(first.file));
    expect(left(tmpA)).toEqual([]);
  });

  it('two packs give the same bytes', () => {
    expect(second.sha256).toBe(first.sha256);
    expect(fs.readFileSync(second.file).equals(fs.readFileSync(first.file))).toBe(true);
  });

  it('holds these top folders and files and no other', () => {
    expect(fs.readdirSync(pkg).sort()).toEqual(
      ['CHANGELOG.md', 'LICENSE', 'NOTICE', 'README.md', 'adapters', 'core', 'deploy', 'format', 'guard', 'heavy', 'mac', 'machine', 'package', 'package.json', 'site'],
    );
  });

  it('guard/ holds the client and its declaration only', () => {
    expect(walk(path.join(pkg, 'guard'))).toEqual(['client.d.mts', 'client.mjs']);
  });

  it('has no test file, no .ts source, no adapter, and none of ledger, guard-install', () => {
    const barred = files.filter((f) =>
      /\.test\./.test(f)
      || (/\.[mc]?ts$/.test(f) && !/\.d\.[mc]?ts$/.test(f))
      || (/^(adapters|examples|scripts|core|node_modules)\//.test(f) && !RECORDS.includes(f) && !CORE.includes(f))
      || /^mac\/ledger/.test(f)
      || f === 'mac/install/guard-install'
      || f === 'package/tsconfig.json'
      || f === 'package/README.md');
    expect(barred).toEqual([]);
  });

  it.each(COPIED)('%s is byte for byte ours', (f) => {
    expect(fs.readFileSync(path.join(pkg, f)).equals(fs.readFileSync(path.join(ROOT, f)))).toBe(true);
  });

  it('README.md is package/README.md, names the eight entries and points to the guide', () => {
    const readme = read('README.md');
    expect(readme).toBe(fs.readFileSync(path.join(ROOT, 'package/README.md'), 'utf8'));
    for (const name of ['adapter', 'certificate', 'contract', 'proof', 'guard-client', 'testing', 'records', 'answers']) expect(readme).toContain(`wideawake/${name}`);
    expect(readme).toContain('docs/guide/dashboard.md');
    expect(readme).toContain('release file');
    expect(readme).toContain('npm registry');
    expect(readme).not.toMatch(/https?:\/\/|\]\(/);
  });

  it('site/index.js is the one line', () => {
    expect(read('site/index.js')).toBe("export { default } from './src/index.js';\n");
  });

  it('every name it offers is a file that is there, with its types', () => {
    for (const f of [
      'package/adapter.js', 'package/adapter.d.ts', 'format/contract.js', 'format/contract.d.ts', 'format/certificate.js', 'format/certificate.d.ts',
      'heavy/proof.mjs', 'heavy/proof.d.mts', 'guard/client.mjs', 'guard/client.d.mts',
      'package/testing.js', 'package/testing.d.ts', 'package/bin.js', 'mac/wideawake.js', 'site/src/index.js',
    ]) expect(files, f).toContain(f);
    expect(read('package/bin.js').startsWith('#!/usr/bin/env node\n')).toBe(true);
  });

  it('keeps the executable bit where it is, on package/bin.js too, and gives every other file one mode', () => {
    const executable: string[] = [];
    for (const f of files) {
      const mode = fs.statSync(path.join(pkg, f)).mode & 0o777;
      if (mode & 0o111) executable.push(f);
      expect(mode, f).toBe(mode & 0o111 ? 0o755 : 0o644);
    }
    expect(executable).toEqual(['deploy/h2-machine.sh', 'mac/courier/wake', 'mac/install/answer-keys-install', 'mac/keychain-prompt', 'package/bin.js']);
  });

  // The imports of a script: statements at the start of a line, and import() outside comment lines.
  function imports(f: string, text = read(f)): string[] {
    const code = text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
    return [
      ...code.matchAll(/^[ \t]*(?:import|export)\b[^;'"`]*?\bfrom\s*['"]([^'"\n]+)['"]/gm),
      ...code.matchAll(/^[ \t]*import\s*['"]([^'"\n]+)['"]/gm),
      ...code.matchAll(/(?<![\w.'"])import\(\s*['"]([^'"\n]+)['"]/g),
    ].map((m) => m[1]!);
  }
  const scripts = () => files.filter((f) => /\.m?js$/.test(f));

  it('imports nothing but its own files, node: and cloudflare:', () => {
    const all = scripts().flatMap((f) => imports(f).map((s) => ({ f, s })));
    expect(all.length).toBeGreaterThan(50);
    expect(all.filter(({ s }) => !/^(\.\.?\/|node:|cloudflare:)/.test(s))).toEqual([]);
  });

  it('every import of its own names a file that is there', () => {
    const own = scripts().flatMap((f) => imports(f).filter((s) => s.startsWith('.')).map((s) => ({ f, s })));
    expect(own.length).toBeGreaterThan(50);
    expect(own.filter(({ f, s }) => !files.includes(path.posix.join(path.posix.dirname(f), s)))).toEqual([]);
  });

  // The files whose places are promised: their places, not what is in them.
  const PROMISED = [
    'site/index.js', 'site/public/', 'site/schema*.sql', 'mac/install/wideawake-install', 'mac/install/first-run.txt',
    'mac/keychain-prompt', 'mac/courier/courier', 'mac/courier/wake',
  ];

  it('README.md names every promised place and no other, and each is in the package', async () => {
    const named = [...read('README.md').matchAll(/`((?:site|mac|deploy)\/[^`\s]*)`/g)].map((m) => m[1]!);
    expect(named.sort()).toEqual([...PROMISED].sort());
    // A place may be a folder, ending in a slash, or hold one `*` within a name.
    const there = (place: string) => {
      if (place.endsWith('/')) return files.some((f) => f.startsWith(place));
      const [start, end] = place.split('*') as [string, string?];
      return files.some((f) => (end === undefined ? f === start : f.startsWith(start) && f.endsWith(end)));
    };
    expect(PROMISED.filter((place) => !there(place))).toEqual([]);
    // The self-test finds the installer by its path, which no import shows.
    const packed = pathToFileURL(path.join(pkg, 'mac/selftest.js')).href;
    const { readTable } = (await import(/* @vite-ignore */ packed)) as typeof import('../mac/selftest.ts');
    expect(readTable().files.length).toBeGreaterThan(0);
  });

  it('package.json is exactly this', () => {
    const manifest = JSON.parse(read('package.json'));
    expect(manifest).toEqual({
      name: 'wideawake', version, private: true, type: 'module', license: 'Apache-2.0',
      bin: { [manifest.name]: 'package/bin.js' }, engines: { node: '>=26' },
      peerDependencies: { wrangler: '^4.176.0' }, peerDependenciesMeta: { wrangler: { optional: true } },
      exports: {
        './adapter': './package/adapter.js', './certificate': './format/certificate.js', './contract': './format/contract.js', './proof': './heavy/proof.mjs',
        './guard-client': './guard/client.mjs', './testing': './package/testing.js',
        './records': './package/records.js', './answers': './package/answers.js',
      },
    });
  });

  it('adapters/ and core/ hold the records adapter and what it runs of the core, and no file more', () => {
    expect(files.filter((f) => f.startsWith('adapters/'))).toEqual([...RECORDS].sort());
    expect(files.filter((f) => f.startsWith('core/'))).toEqual([...CORE].sort());
  });

  // What a script loads by a path of its own, as far as this sees: its static imports, each import() of a literal, and
  // each new URL from its own place, of a literal or of a template in one form, a helper called with fixed words.
  // Any other such template is given back as "not followed", which fails the row; so is, in a file of core/ or of
  // adapters/records/, every other import.meta, every createRequire and every import() of something else than a literal
  // or a call of that helper. The row starts from every script of the package outside core/.
  function targets(f: string, text = read(f)): string[] {
    const code = text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
    const out = imports(f, text).filter((s) => s.startsWith('.'));
    const urls = code.match(/new URL\([^;]*?import\.meta\.url\s*\)/g) ?? [];
    const helpers: string[] = [];
    for (const url of urls) {
      const literal = /^new URL\(\s*(['"])([^'"\n]+)\1\s*,\s*import\.meta\.url\s*\)$/.exec(url);
      if (literal) {
        out.push(literal[2]!);
        continue;
      }
      const template = /^new URL\(`([^`$]*)\$\{(\w+)\}([^`$]*)`,\s*import\.meta\.url\)$/.exec(url);
      const helper = template && new RegExp(`const (\\w+) = \\(${template[2]}\\) => new URL\\(`).exec(code)?.[1];
      const uses = helper ? [...code.matchAll(new RegExp(`(?<![\\w.])${helper}\\(`, 'g'))].length : 0;
      const words = helper ? [...code.matchAll(new RegExp(`(?<![\\w.])${helper}\\('([\\w-]+)'\\)`, 'g'))].map((m) => m[1]!) : [];
      if (!template || words.length === 0 || words.length !== uses) out.push(`not followed: ${url}`);
      else {
        helpers.push(helper!);
        out.push(...words.map((w) => `${template[1]}${w}${template[3]}`));
      }
    }
    if (/^(core|adapters\/records)\//.test(f)) {
      let rest = urls.reduce((text, url) => text.replace(url, ''), code);
      // The compiler puts its own helper around a specifier that is no literal.
      for (const h of helpers) {
        const call = `${h}\\('[\\w-]+'\\)`;
        rest = rest.replace(new RegExp(`(?<![\\w.'"])import\\(\\s*(?:__rewriteRelativeImportExtension\\(${call}\\)|${call})\\s*\\)`, 'g'), '');
      }
      const left = rest.match(/import\.meta[.\w]*|createRequire|(?<![\w.'"])import\((?!\s*(['"])[^'"\n]*\1\s*[),])[^;\n]*/g) ?? [];
      out.push(...left.map((l) => `not followed: ${l}`));
    }
    return out;
  }

  // Made-up lines, for the forms that no file of the package has today.
  it.each([
    ['const load = createRequire(import.meta.url);', ['not followed: createRequire', 'not followed: import.meta.url']],
    ["const at = path.join(import.meta.dirname, 'x');", ['not followed: import.meta.dirname']],
    ['const made = await import(name);', ['not followed: import(name)']],
    ["const made = await import('./x.mjs');", ['./x.mjs']],
  ])('of a core file, the form of loading in %s is given back', (text, given) => {
    expect(targets('core/scripts/lib/made.mjs', text)).toEqual(given);
  });

  it('from its own files, every import and new URL ends at a file that is there, and each core file is reached', () => {
    const reached = new Set(scripts().filter((f) => !f.startsWith('core/')));
    const missing: string[] = [];
    // A Set gives what is added to it while it is walked.
    for (const f of reached) {
      if (!/\.m?js$/.test(f)) continue;
      for (const s of targets(f)) {
        const to = path.posix.join(path.posix.dirname(f), s);
        if (s.startsWith('not followed: ') || !files.includes(to)) missing.push(`${f}: ${s}`);
        else reached.add(to);
      }
    }
    expect(missing).toEqual([]);
    expect(CORE.filter((f) => !reached.has(f))).toEqual([]);
    expect(files.filter((f) => f.startsWith('core/') && !reached.has(f))).toEqual([]);
  });

  it('every name package.json offers is a file that is there, with its types', () => {
    const offered = JSON.parse(read('package.json')).exports as Record<string, string>;
    expect(Object.keys(offered)).toEqual(expect.arrayContaining(['./records', './answers']));
    // package.json writes each with a leading "./", which the list of files has not.
    for (const file of Object.values(offered).map((f) => path.posix.normalize(f))) {
      expect(files, file).toContain(file);
      expect(files, file).toContain(file.replace(/\.js$/, '.d.ts').replace(/\.mjs$/, '.d.mts'));
    }
  });

  it('README.md says that wideawake/answers may change, and calls no answer a proof', () => {
    const readme = read('README.md');
    expect(readme).toMatch(/`wideawake\/answers`[^\n]*may change with any second-number version/);
    // Outside the names in backticks, the word is nowhere.
    expect(readme.replace(/`[^`\n]*`/g, '')).not.toMatch(/\bproofs?\b|\bprove[ns]?\b/i);
  });

  it('its name and its command follow a new name: the packer writes no word that a rename keeps', () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/rename-name.json'), 'utf8')) as RenameConfig;
    const classes = sortText('scripts/package.ts', fs.readFileSync(path.join(ROOT, 'scripts/package.ts'), 'utf8'), cfg).map((o) => o.cls);
    expect(classes).toContain('package');
    expect(classes.filter((c) => c.startsWith('kept:'))).toEqual([]);
  });

  it('holds no path of this Mac', () => {
    const ours = new Set(COPIED.concat('package/README.md').flatMap((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').split('\n')));
    const here = [ROOT, os.homedir(), copy, tmpA, tmpB, outA, outB];
    const found: string[] = [];
    for (const f of files) {
      const text = read(f);
      for (const p of here) if (text.includes(p)) found.push(`${f}: ${p}`);
      for (const line of text.split('\n')) if (line.includes('/Users/') && !ours.has(line)) found.push(`${f}: ${line}`);
    }
    expect(found).toEqual([]);
  });
});

// A small repository with stand-ins at the paths the package is made of, and the real script and compiler settings.
function smallRepo(): string {
  const repo = scratch('repo');
  const put = (f: string, text: string, mode = 0o644) => {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), text);
    fs.chmodSync(path.join(repo, f), mode);
  };
  put('.gitignore', 'node_modules\n');
  put('package.json', '{ "type": "module" }\n');
  put('VERSION', '9.9.1\n');
  for (const f of ['package/adapter.ts', 'package/testing.ts', 'package/records.ts', 'package/answers.ts', 'mac/wideawake.ts', 'mac/answer-keys.ts', 'format/contract.js', 'format/certificate.js', 'heavy/proof.mjs', 'guard/client.mjs']) {
    put(f, "export const made = 'first';\n");
  }
  put('package/bin.ts', "#!/usr/bin/env node\nexport const made = 'first';\n");
  put('site/src/index.ts', 'export default {};\n');
  for (const f of ['package/README.md', 'site/public/index.html', 'site/public/app/made.test.js', 'site/schema.sql',
    'mac/courier/courier', 'mac/courier/empty-mcp.json', 'mac/install/wideawake-install', 'mac/install/answer-keys-install', 'mac/install/first-run.txt',
    'LICENSE', 'NOTICE', 'CHANGELOG.md', ...CORE]) put(f, 'first\n');
  for (const f of ['mac/courier/wake', 'mac/keychain-prompt', 'deploy/h2-machine.sh']) put(f, 'first\n', 0o755);
  for (const f of ['tsconfig.json', 'package/tsconfig.json']) {
    if (fs.existsSync(path.join(ROOT, f))) put(f, fs.readFileSync(path.join(ROOT, f), 'utf8'));
  }
  git(repo, 'init', '-q');
  git(repo, 'config', 'gc.auto', '0');
  git(repo, 'config', 'maintenance.auto', 'false');
  git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'user.email', 't@example.invalid');
  git(repo, 'add', '--', ...walk(repo).filter((f) => !f.startsWith('.git/')));
  git(repo, 'commit', '-q', '-m', 'first');

  // The script as it is here, and the compiler, a link for each package: neither is committed.
  for (const f of fs.readdirSync(path.join(ROOT, 'scripts')).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))) {
    put(`scripts/${f}`, fs.readFileSync(path.join(ROOT, 'scripts', f), 'utf8'));
  }
  fs.mkdirSync(path.join(repo, 'node_modules/@types'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'node_modules/.bin'));
  for (const f of ['typescript', '@types/node']) fs.symlinkSync(path.join(ROOT, 'node_modules', f), path.join(repo, 'node_modules', f));
  fs.symlinkSync('../typescript/bin/tsc', path.join(repo, 'node_modules/.bin/tsc'));
  return repo;
}

function run(repo: string, args: string[], cwd = repo, env: Record<string, string> = {}) {
  const tmp = scratch('tmp-run');
  const r = spawnSync(process.execPath, [path.join(repo, 'scripts/package.ts'), ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env, TMPDIR: tmp } });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, left: left(tmp) };
}

describe('the command', () => {
  let repo = '';
  beforeAll(() => {
    repo = smallRepo();
  });

  it('a commit is packed from its own files, not from the working tree', async () => {
    const own = smallRepo();
    const write = (f: string, text: string) => fs.writeFileSync(path.join(own, f), text);
    write('VERSION', '9.9.2\n');
    write('site/schema.sql', 'second\n');
    git(own, 'commit', '-q', '-m', 'second', '--', 'VERSION', 'site/schema.sql');
    write('VERSION', '9.9.3\n');
    write('site/schema.sql', 'in the tree\n');
    write('package/bin.ts', "#!/usr/bin/env node\nexport const made = 'in the tree';\n");
    write('site/public/untracked.txt', 'untracked\n');

    const out = path.join(scratch('out'), 'new');
    const r = run(own, ['HEAD~1', out]);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const file = path.join(out, 'wideawake-9.9.1.tgz');
    expect(fs.readdirSync(out)).toEqual(['wideawake-9.9.1.tgz']);
    expect(r.stdout).toContain(file);
    expect(r.stdout).toContain(sha(file));
    expect(r.left).toEqual([]);
    const packed = unpack(file);
    expect(fs.readFileSync(path.join(packed, 'site/schema.sql'), 'utf8')).toBe('first\n');
    expect(fs.readFileSync(path.join(packed, 'package/bin.js'), 'utf8')).toContain("'first'");
    expect(walk(packed)).not.toContain('site/public/untracked.txt');

    // The same folder packed as it lies, for contrast.
    const { packFrom } = await import('./package.ts');
    const lying = unpack(packFrom(own, scratch('out-lying')).file);
    expect(JSON.parse(fs.readFileSync(path.join(lying, 'package.json'), 'utf8')).version).toBe('9.9.3');
    expect(fs.readFileSync(path.join(lying, 'package/bin.js'), 'utf8')).toContain("'in the tree'");
    expect(walk(lying)).toContain('site/public/untracked.txt');
    expect(walk(lying)).not.toContain('site/public/app/made.test.js');
  }, LONG);

  it('a commit that does not compile makes nothing', () => {
    const own = smallRepo();
    fs.writeFileSync(path.join(own, 'package/adapter.ts'), "export const made: number = 'not a number';\n");
    git(own, 'commit', '-q', '-m', 'broken', '--', 'package/adapter.ts');
    const out = scratch('out');
    const r = run(own, ['HEAD', out]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/^package: does not compile: [^\n]*package\/adapter\.ts[^\n]*\n$/);
    expect(fs.readdirSync(out)).toEqual([]);
    expect(r.left).toEqual([]);

    // An out folder that the run would have made is not left behind.
    const parent = scratch('out');
    expect(run(own, ['HEAD', path.join(parent, 'new')]).status).toBe(2);
    expect(fs.readdirSync(parent)).toEqual([]);
  }, LONG);

  it('run from another folder, it packs the repository the script is in', () => {
    const elsewhere = smallRepo();
    fs.writeFileSync(path.join(elsewhere, 'VERSION'), '8.8.8\n');
    git(elsewhere, 'commit', '-q', '-m', 'other', '--', 'VERSION');
    const r = run(repo, ['HEAD', 'out'], elsewhere);
    expect(r.stderr).toBe('');
    expect(fs.readdirSync(path.join(elsewhere, 'out'))).toEqual(['wideawake-9.9.1.tgz']);
    expect(r.stdout).toContain(path.join(elsewhere, 'out', 'wideawake-9.9.1.tgz'));
    expect(fs.existsSync(path.join(repo, 'out'))).toBe(false);
  }, LONG);

  it.each([
    ['no VERSION', null, 'package: the tree has no VERSION file'],
    ['two numbers', '1.2\n', 'package: VERSION is not three numbers with dots'],
    ['words after it', '1.2.3 final\n', 'package: VERSION is not three numbers with dots'],
  ])('packFrom refuses a tree with %s', async (_, text, line) => {
    const { packFrom } = await import('./package.ts');
    const own = smallRepo();
    if (text === null) fs.rmSync(path.join(own, 'VERSION'));
    else fs.writeFileSync(path.join(own, 'VERSION'), text);
    const out = scratch('out');
    const tmp = scratch('tmp-refused');
    expect(() => withTmp(tmp, () => packFrom(own, out))).toThrowError(new Error(line));
    expect(fs.readdirSync(out)).toEqual([]);
    expect(left(tmp)).toEqual([]);
  });

  it.each([
    [[] as string[], `package: no commit given; ${USAGE}`],
    [['HEAD'], `package: no out folder given; ${USAGE}`],
    [['no-such-commit', 'x'], 'package: no such commit: no-such-commit'],
    [['--list', 'x'], 'package: no such commit: --list'],
    [['HEAD', 'x', 'more'], `package: too many arguments; ${USAGE}`],
  ])('refuses %j with one line and code 2', (args, line) => {
    const r = run(repo, args);
    expect(r.stderr).toBe(`${line}\n`);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(fs.existsSync(path.join(repo, 'x'))).toBe(false);
    expect(r.left).toEqual([]);
  });

  it('refuses an out folder that holds something', () => {
    const out = scratch('out');
    fs.writeFileSync(path.join(out, 'kept'), 'kept\n');
    const r = run(repo, ['HEAD', out]);
    expect(r.stderr).toBe(`package: the out folder is not empty: ${out}\n`);
    expect(r.status).toBe(2);
    expect(walk(out)).toEqual(['kept']);
    expect(r.left).toEqual([]);
  });

  it('refuses an out path that is a file', () => {
    const out = path.join(scratch('out'), 'file');
    fs.writeFileSync(out, 'kept\n');
    const r = run(repo, ['HEAD', out]);
    expect(r.stderr).toBe(`package: the out folder is a file: ${out}\n`);
    expect(r.status).toBe(2);
    expect(fs.readFileSync(out, 'utf8')).toBe('kept\n');
    expect(r.left).toEqual([]);
  });

  // A run that a tool stops: one line, code 2, no out folder, no temporary folder.
  function failed(own: string, env: Record<string, string> = {}): string {
    const out = path.join(scratch('out'), 'new');
    const r = run(own, ['HEAD', out], own, env);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr).toMatch(/^[^\n]+\n$/);
    expect(fs.existsSync(out)).toBe(false);
    expect(r.left).toEqual([]);
    return r.stderr.slice(0, -1);
  }

  it('says that the compiler is not installed', () => {
    const own = smallRepo();
    fs.unlinkSync(path.join(own, 'node_modules/typescript'));
    expect(failed(own)).toBe(`package: the compiler is not installed; run npm ci --ignore-scripts in ${own}`);
  }, LONG);

  it.each([
    ['a word on stderr', "process.stderr.write('\\nmade-up trouble\\nmore\\n');\nprocess.exit(3);\n", 'made-up trouble'],
    ['a crash', "throw new Error('made-up trouble');\n", 'Error: made-up trouble'],
    ['nothing said', 'process.exit(3);\n', 'exit code 3'],
    ['words on stdout only', "process.stdout.write('\\nmade-up words\\nmore\\n');\nprocess.exit(3);\n", 'made-up words'],
    ['words on both', "process.stdout.write('made-up words\\n');\nprocess.stderr.write('made-up trouble\\n');\nprocess.exit(3);\n", 'made-up trouble'],
  ])('a compiler that fails with %s is not called a compile error', (_, script, line) => {
    const own = smallRepo();
    fs.unlinkSync(path.join(own, 'node_modules/typescript'));
    fs.mkdirSync(path.join(own, 'node_modules/typescript/bin'), { recursive: true });
    fs.writeFileSync(path.join(own, 'node_modules/typescript/bin/tsc'), script);
    expect(failed(own)).toBe(`package: tsc failed: ${line}`);
  }, LONG);

  it('a checkout that git cannot read is not a missing commit', () => {
    const own = smallRepo();
    fs.rmSync(path.join(own, '.git'), { recursive: true });
    expect(failed(own)).toMatch(/^package: git failed: fatal: not a git repository/);
  }, LONG);

  it('a git archive that fails says why', () => {
    const own = smallRepo();
    const blob = git(own, 'rev-parse', 'HEAD:VERSION').trim();
    fs.rmSync(path.join(own, '.git/objects', blob.slice(0, 2), blob.slice(2)), { force: true });
    expect(failed(own)).toMatch(/^package: git failed: (error|fatal): /);
  }, LONG);

  it('a tar that fails says why', () => {
    const own = smallRepo();
    const blob = git(own, 'rev-parse', 'HEAD:VERSION').trim();
    // A name that git holds and no file system here takes.
    git(own, 'update-index', '--add', '--cacheinfo', `100644,${blob},${'a'.repeat(300)}`);
    git(own, 'commit', '-q', '-m', 'long name');
    expect(failed(own)).toMatch(/^package: tar failed: .*File name too long/);
  }, LONG);

  it.each([
    ['notices before its error', "echo 'npm notice made-up' >&2\necho 'npm warn made-up' >&2\necho 'npm error code ENOSPC' >&2\necho 'npm error more' >&2\nexit 228\n", 'npm error code ENOSPC'],
    ['a line of its own', "echo >&2\necho 'made-up trouble' >&2\nexit 1\n", 'made-up trouble'],
    ['nothing said', 'exit 3\n', 'exit code 3'],
    ['a signal', 'kill -TERM $$\n', 'signal SIGTERM'],
  ])('an npm that fails with %s is reported in its own words', (_, script, line) => {
    const bin = scratch('bin');
    fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\n${script}`, { mode: 0o755 });
    expect(failed(repo, { PATH: `${bin}:${process.env.PATH}` })).toBe(`package: npm failed: ${line}`);
  }, LONG);

  it('says that npm was not found', () => {
    expect(failed(repo, { PATH: scratch('empty') })).toBe('package: npm was not found');
  }, LONG);

  it('says why an npm that is there could not be started', () => {
    const bin = scratch('bin');
    fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\n', { mode: 0o644 });
    expect(failed(repo, { PATH: bin })).toBe('package: npm could not be started: EACCES');
  }, LONG);

  it.each([
    ['a file that is a link', 'LICENSE', 'NOTICE'],
    ['a link among the page files', 'site/public/linked.txt', 'index.html'],
    ['a linked folder among the page files', 'site/public/linked', 'app'],
    ['a linked folder above a file', 'mac/install', '../mac-install'],
  ])('refuses %s and does not follow it', (_, at, to) => {
    const own = smallRepo();
    const target = path.join(own, at);
    if (at === 'mac/install') fs.renameSync(target, path.join(own, 'mac-install'));
    else fs.rmSync(target, { force: true });
    fs.symlinkSync(to === '../mac-install' ? '../mac-install' : to, target);
    git(own, 'add', '--', at, ...(at === 'mac/install' ? ['mac-install'] : []));
    git(own, 'commit', '-q', '-m', 'linked');
    const named = at === 'mac/install' ? 'mac/install/wideawake-install' : at;
    expect(failed(own)).toBe(`package: not a plain file: ${named}`);
  }, LONG);

  const gone = (own: string, f: string) => fs.rmSync(path.join(own, f), { recursive: true });
  it.each<[string, (own: string) => void, string]>([
    ['a core file that is not there', (own) => gone(own, 'core/scripts/lib/tree.mjs'), 'the tree has no file: core/scripts/lib/tree.mjs'],
    ['a folder where a core file is', (own) => {
      gone(own, 'core/scripts/lib/tree.mjs');
      fs.mkdirSync(path.join(own, 'core/scripts/lib/tree.mjs'));
    }, 'not a plain file: core/scripts/lib/tree.mjs'],
    ['a link where a core file is', (own) => {
      gone(own, 'core/scripts/lib/tree.mjs');
      fs.symlinkSync('yaml.mjs', path.join(own, 'core/scripts/lib/tree.mjs'));
    }, 'not a plain file: core/scripts/lib/tree.mjs'],
    ['an extra\'s folder without index.mjs', (own) => gone(own, 'core/extras/consult/index.mjs'), 'the tree has no file: core/extras/consult/index.mjs'],
    ['a link where an extra\'s folder is', (own) => {
      gone(own, 'core/extras/consult');
      fs.symlinkSync('go_live', path.join(own, 'core/extras/consult'));
    }, 'not a plain file: core/extras/consult/index.mjs'],
    ['no folder of extras', (own) => gone(own, 'core/extras'), 'the tree has no folder: core/extras'],
    ['no folder among the extras', (own) => {
      gone(own, 'core/extras');
      fs.mkdirSync(path.join(own, 'core/extras'));
      fs.writeFileSync(path.join(own, 'core/extras/made'), 'first\n');
    }, 'the tree has no folder in: core/extras'],
    ['no schema', (own) => gone(own, 'core/schema/wideawake.schema.json'), 'the tree has no file: core/schema/*.json'],
  ])('packFrom refuses %s', async (_, change, line) => {
    const { packFrom } = await import('./package.ts');
    const own = smallRepo();
    change(own);
    const out = scratch('out');
    expect(() => packFrom(own, out)).toThrowError(new Error(`package: ${line}`));
    expect(fs.readdirSync(out)).toEqual([]);
  }, LONG);

  it('refuses a folder where a file is copied', async () => {
    const { packFrom } = await import('./package.ts');
    const own = smallRepo();
    fs.rmSync(path.join(own, 'LICENSE'));
    fs.mkdirSync(path.join(own, 'LICENSE'));
    expect(() => packFrom(own, scratch('out'))).toThrowError(new Error('package: not a plain file: LICENSE'));
  }, LONG);
});
