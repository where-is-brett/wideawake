// Makes the package file, an npm tarball: of a commit of this checkout as a command, of a tree as it lies with packFrom.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHECKOUT = path.resolve(import.meta.dirname, '..');
const USAGE = 'usage: node scripts/package.ts <commit> <out folder>';

const COPIED = [
  'mac/courier/courier', 'mac/courier/wake', 'mac/courier/empty-mcp.json',
  'mac/install/wideawake-install', 'mac/install/answer-keys-install', 'mac/install/first-run.txt', 'mac/keychain-prompt',
  'deploy/h2-machine.sh', 'LICENSE', 'NOTICE', 'CHANGELOG.md',
  // Over what the compiler wrote for them: it changes their bytes.
  'format/contract.js', 'format/certificate.js', 'heavy/proof.mjs', 'guard/client.mjs',
];

// What the records adapter runs of the core's library, copied as it is. A test follows the imports and holds that this,
// the extras and the schema are what is reached, and no more.
const CORE = ['kinds', 'project', 'protected', 'records', 'refusal', 'report', 'settings', 'tree', 'words', 'yaml'];

// A refusal is one line.
const refusal = (why: string) => new Error(`package: ${why}`);

function temporary<T>(use: (tmp: string) => T): T {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'package-')));
  try {
    return use(tmp);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function checkOut(out: string): void {
  const stat = fs.statSync(out, { throwIfNoEntry: false });
  if (stat === undefined) return;
  if (!stat.isDirectory()) throw refusal(`the out folder is a file: ${out}`);
  if (fs.readdirSync(out).length > 0) throw refusal(`the out folder is not empty: ${out}`);
}

function versionOf(root: string): string {
  let text: string;
  try {
    text = fs.readFileSync(path.join(root, 'VERSION'), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    throw refusal('the tree has no VERSION file');
  }
  const version = text.trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw refusal('VERSION is not three numbers with dots');
  return version;
}

// The first line that says something: not the place, the quoted source or the stack that Node prints around an error.
function firstLine(said: string, telling: RegExp): string | undefined {
  const lines = said.split('\n').map((l) => l.trim()).filter((l) => l !== '' && !/^(node:|file:|throw |at |\^)/.test(l));
  return lines.find((l) => telling.test(l)) ?? lines[0];
}

type Ran = { cwd?: string; env: NodeJS.ProcessEnv; telling?: RegExp; ownRefusal?: (stdout: string) => string | undefined; reasonOnStdout?: boolean };

// Runs a tool and, when it fails, refuses with the tool's own reason.
function tool(name: string, file: string, args: string[], { cwd, env, telling = /(?!)/, ownRefusal, reasonOnStdout }: Ran): string {
  try {
    return execFileSync(file, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
  } catch (e) {
    const { code, status, signal, stdout = '', stderr = '' } = e as NodeJS.ErrnoException & { status?: number | null; signal?: string | null; stdout?: string; stderr?: string };
    if (code === 'ENOENT') throw refusal(`${name} was not found`);
    // Neither an exit code nor a signal: it never ran.
    if (typeof status !== 'number' && !signal) throw refusal(`${name} could not be started: ${code}`);
    const own = ownRefusal?.(stdout);
    if (own !== undefined) throw refusal(own);
    const said = firstLine(stderr, telling) ?? (reasonOnStdout ? firstLine(stdout, telling) : undefined);
    const why = said ?? (signal ? `signal ${signal}` : `exit code ${status}`);
    throw refusal(`${name} failed: ${why}`);
  }
}

// Nothing of the caller's settings reaches a tool, and what a tool keeps lands in the run's own folder.
// The same bytes need the same tools: the same TypeScript, the same npm with the Node it finds on PATH,
// and the same kind of machine, since the compression is that Node's own.
const toolEnv = (tmp: string) => ({ PATH: process.env.PATH, HOME: tmp, TMPDIR: tmp, LC_ALL: 'C', TZ: 'UTC' });

// Returns the files the compiler says it wrote, under `built`.
function compile(root: string, built: string, tmp: string): string[] {
  const tsc = path.join(CHECKOUT, 'node_modules/typescript/bin/tsc');
  if (!fs.existsSync(tsc)) throw refusal(`the compiler is not installed; run npm ci --ignore-scripts in ${CHECKOUT}`);
  const args = [
    tsc, '-p', 'package/tsconfig.json', '--outDir', built,
    '--typeRoots', path.join(CHECKOUT, 'node_modules/@types'), '--listEmittedFiles', '--pretty', 'false',
  ];
  const said = tool('tsc', process.execPath, args, {
    cwd: root, env: toolEnv(tmp), telling: /^\w*Error\b/, reasonOnStdout: true,
    // The compiler writes what is wrong with the source to stdout.
    ownRefusal: (stdout) => {
      const error = stdout.split('\n').find((l) => /\berror TS\d+/.test(l));
      return error === undefined ? undefined : `does not compile: ${error}`;
    },
  });
  return said.split('\n').filter((l) => l.startsWith('TSFILE: ')).map((l) => path.relative(built, l.slice('TSFILE: '.length).trim()));
}

function filesUnder(root: string, folder: string): string[] {
  return fs.readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(root, `${folder}/${e.name}`) : [`${folder}/${e.name}`]);
}

// The entries of a folder that the packer lists instead of naming its files.
function listed(root: string, folder: string): fs.Dirent[] {
  try {
    return fs.readdirSync(path.join(root, folder), { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    throw refusal(`the tree has no folder: ${folder}`);
  }
}

// Every file of the core that goes into the package. The extras and the schema are listed: the name of one extra's folder
// is a word that no file here may hold, and the schema's file name is one that a new name changes.
function coreFiles(root: string): string[] {
  const extras = listed(root, 'core/extras').filter((e) => e.isDirectory() || e.isSymbolicLink());
  if (extras.length === 0) throw refusal('the tree has no folder in: core/extras');
  const schema = listed(root, 'core/schema').filter((e) => e.name.endsWith('.json'));
  if (schema.length === 0) throw refusal('the tree has no file: core/schema/*.json');
  return [
    ...CORE.map((n) => `core/scripts/lib/${n}.mjs`),
    ...extras.map((e) => `core/extras/${e.name}/index.mjs`),
    ...schema.map((e) => `core/schema/${e.name}`),
  ];
}

// Looked at step by step, since a link anywhere on the way would be followed without a word.
function plainFile(root: string, file: string): fs.Stats {
  const steps = file.split('/');
  let at = root;
  for (const [i, step] of steps.entries()) {
    at = path.join(at, step);
    const stat = fs.lstatSync(at, { throwIfNoEntry: false });
    if (stat === undefined) throw refusal(`the tree has no file: ${file}`);
    if (i === steps.length - 1 && stat.isFile()) return stat;
    if (i === steps.length - 1 || !stat.isDirectory()) break;
  }
  throw refusal(`not a plain file: ${file}`);
}

// The command is named as the package is. Written once: as a key of `bin` the word would not follow a new name.
const PACKAGE = { name: 'wideawake' };

function stage(root: string, version: string, dir: string, tmp: string): void {
  const write = (to: string, data: string | Buffer, mode = 0o644) => {
    const file = path.join(dir, to);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    // Set after writing: the mode given to a write is cut by the umask.
    fs.chmodSync(file, mode);
  };
  const copy = (from: string, to = from) => {
    const { mode } = plainFile(root, from);
    write(to, fs.readFileSync(path.join(root, from)), mode & 0o100 ? 0o755 : 0o644);
  };

  const built = path.join(tmp, 'built');
  for (const f of compile(root, built, tmp)) write(f, fs.readFileSync(path.join(built, f)));
  // npm marks a bin executable by its path with the first folder cut off, so it misses one in a folder named package/.
  fs.chmodSync(path.join(dir, 'package/bin.js'), 0o755);
  for (const f of COPIED) copy(f);
  for (const f of coreFiles(root)) copy(f);
  for (const f of filesUnder(root, 'site/public')) if (!f.includes('.test.')) copy(f);
  for (const f of fs.readdirSync(path.join(root, 'site'))) if (/^schema.*\.sql$/.test(f)) copy(`site/${f}`);
  copy('package/README.md', 'README.md');
  write('site/index.js', "export { default } from './src/index.js';\n");
  write('package.json', `${JSON.stringify({
    name: PACKAGE.name, version, private: true, type: 'module', license: 'Apache-2.0',
    bin: { [PACKAGE.name]: 'package/bin.js' }, engines: { node: '>=26' },
    peerDependencies: { wrangler: '^4.176.0' }, peerDependenciesMeta: { wrangler: { optional: true } },
    exports: {
      './adapter': './package/adapter.js', './certificate': './format/certificate.js', './contract': './format/contract.js', './proof': './heavy/proof.mjs',
      './guard-client': './guard/client.mjs', './testing': './package/testing.js',
      './records': './package/records.js', './answers': './package/answers.js',
    },
  }, null, 2)}\n`);
}

function npmPack(staged: string, to: string, tmp: string): void {
  tool('npm', 'npm', [
    'pack', '--ignore-scripts', '--offline', '--pack-destination', to, '--cache', path.join(tmp, 'npm-cache'),
    // Two files that are not there, so that no settings of this machine are read.
    '--userconfig', path.join(tmp, 'no-user-npmrc'), '--globalconfig', path.join(tmp, 'no-global-npmrc'), '--update-notifier=false',
  ], { cwd: staged, env: toolEnv(tmp), telling: /^npm (error|ERR!)/ });
}

// The finished file arrives in one step, so a stopped run leaves no half of it under its name.
function move(from: string, to: string): void {
  try {
    fs.renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    const part = `${to}.part`;
    try {
      fs.copyFileSync(from, part);
      fs.renameSync(part, to);
    } finally {
      fs.rmSync(part, { force: true });
    }
  }
}

function pack(root: string, out: string, tmp: string): { file: string; sha256: string } {
  checkOut(out);
  const version = versionOf(root);
  const staged = path.join(tmp, 'staged');
  stage(root, version, staged, tmp);
  const packed = path.join(tmp, 'packed');
  fs.mkdirSync(packed);
  npmPack(staged, packed, tmp);

  const name = `wideawake-${version}.tgz`;
  const built = path.join(packed, name);
  const sha256 = createHash('sha256').update(fs.readFileSync(built)).digest('hex');
  const file = path.resolve(out, name);
  const made = fs.mkdirSync(out, { recursive: true });
  try {
    move(built, file);
  } catch (e) {
    if (made !== undefined) fs.rmSync(made, { recursive: true, force: true });
    throw e;
  }
  return { file, sha256 };
}

export function packFrom(root: string, out: string): { file: string; sha256: string } {
  return temporary((tmp) => pack(path.resolve(root), path.resolve(out), tmp));
}

const git = (...args: string[]) => tool('git', '/usr/bin/git', ['-C', CHECKOUT, ...args], { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });

function packCommit(commit: string, out: string): { file: string; sha256: string } {
  checkOut(out);
  let id: string;
  // Asked first, so that a checkout git cannot read is not taken for a commit that is not there.
  git('rev-parse', '--git-dir');
  try {
    id = git('rev-parse', '--verify', '--end-of-options', `${commit}^{commit}`).trim();
  } catch {
    throw refusal(`no such commit: ${commit}`);
  }
  return temporary((tmp) => {
    const tree = path.join(tmp, 'tree');
    fs.mkdirSync(tree);
    git('archive', '--format=tar', `--output=${path.join(tmp, 'tree.tar')}`, id);
    tool('tar', '/usr/bin/tar', ['-xf', path.join(tmp, 'tree.tar'), '-C', tree], { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
    return pack(tree, out, tmp);
  });
}

if (import.meta.main) {
  try {
    const [commit, out, ...more] = process.argv.slice(2);
    if (!commit) throw refusal(`no commit given; ${USAGE}`);
    if (!out) throw refusal(`no out folder given; ${USAGE}`);
    if (more.length > 0) throw refusal(`too many arguments; ${USAGE}`);
    const { file, sha256 } = packCommit(commit, path.resolve(out));
    process.stdout.write(`${file}\n${sha256}\n`);
  } catch (e) {
    const line = (e as Error).message.split('\n')[0]!;
    process.stderr.write(`${line.startsWith('package: ') ? line : `package: ${line}`}\n`);
    process.exitCode = 2;
  }
}
