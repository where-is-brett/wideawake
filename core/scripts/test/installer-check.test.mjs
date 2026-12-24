// `check`: whether a project's main and folder really use the installed version. The projects are
// throwaway repositories, the Mac is a stand-in under $TMPDIR, and `git` is the developer tools' own,
// reached and walked as the program does it. Every stand-in lists what its sessions' account can write
// (none, unless a row says), since `git` sits below folders an administrator's account can write.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { MSG, SESSION, uidOf, makeMac, makeSource, run, adopt, install, tree } from './root-installer-kit.mjs';
import { mkTmp, sh, write, KIT_FORMAT } from './land-kit.mjs';

const V = '0.2.0';
const ASKED = 'The account your sessions run in: \n';
const NAMES = ['land', 'check', 'status'];
const HANDOVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'handover');
const SCRIPT = Object.fromEntries(NAMES.map((n) => [n, fs.readFileSync(path.join(HANDOVER, n), 'utf8')]));

const CLEAN = (folder) => `At this moment ${folder} (project tea-stand) uses Wideawake ${V} from the administrator's folder, and its three scripts are that version's.\n`;
const USER = 'main of tea-stand says core_from: user';
const HASH = `main of tea-stand names another hash than the installed ${V}`;
const UNNAMED = (id) => `the record of ${V} does not name ${id}`;
const OTHER = (n, where) => `scripts/${n} ${where} is not the one Wideawake ${V} hands over`;
const NOT_YAML = 'wideawake.yaml on main is missing or cannot be read';
const NO_REPO = (p) => `${p} is not a git repository with a main branch`;
const NOT_PLAIN = 'main is not one plain branch: another branch or tag has its name, or it points elsewhere';
const NOT_PLAIN_OF = (p) => `main of ${p} is not one plain branch: another branch or tag has its name, or it points elsewhere`;
const UNREAD = (p) => `could not read ${p} as ${SESSION}`;
const NO_TOOLS = "Apple's developer tools are not installed: xcode-select --install";
const NO_GIT = "Apple's git could not be run. Update Apple's developer tools, or open Xcode once, then try again";

const real = (prefix) => fs.realpathSync(mkTmp(prefix));
const NODE = path.join(real('node-'), 'node');
fs.writeFileSync(NODE, '#!/bin/sh\nexit 0\n');
fs.chmodSync(NODE, 0o755);
const HOOK = path.join(real('hook-'), 'as');
fs.writeFileSync(HOOK, '');

// An installed version that holds the three hand-over scripts, but for the one it lacks, on a new
// stand-in Mac.
function holding({ node = NODE, lacks, ...options } = {}) {
  const mac = makeMac({ listOnly: true, hooks: { as: HOOK }, ...options });
  adopt(mac);
  const edit = Object.fromEntries(NAMES.filter((n) => n !== lacks).map((n) => [`core/scripts/handover/${n}`, { text: SCRIPT[n], mode: 0o755 }]));
  const s = makeSource(V, { edit, home: mac.home });
  const r = install(mac, s, { project: 'tea-stand', node });
  assert.equal(r.status, 0, r.stderr);
  return { mac, hash: s.hash, before: tree(mac.sys) };
}
// The same on a Mac where the account can write whatever `writes` names, from then on.
function writable() {
  const listed = path.join(real('listed-'), 'path');
  const hook = path.join(path.dirname(listed), 'can-write');
  fs.writeFileSync(hook, '');
  const at = holding({ canWrite: [listed], hooks: { as: HOOK, canWrite: hook } });
  return { at, writes: (p) => fs.writeFileSync(hook, `case $1 in '${p}') set -- '${listed}' ;; esac\n`) };
}
let held;
const shared = () => (held ??= holding());

const yaml = (hash, { version = V, from = 'system', id = 'tea-stand' } = {}) =>
  `wideawake: ${version}\ncore_hash: ${hash}\n${from === null ? '' : `core_from: ${from}\n`}project: ${id}\n`;

function commit(dir) {
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '--allow-empty', '-m', 'made up');
  return sh(dir, 'rev-parse', 'HEAD').trim();
}
// A project on main: its wideawake.yaml and the three scripts as the version hands them over.
function project(text, { format = KIT_FORMAT, branch = 'main', dir = real('project-') } = {}) {
  sh(dir, 'init', '-q', '-b', branch, `--object-format=${format}`);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.invalid'], ['gc.auto', '0'], ['core.hooksPath', path.join(dir, '.git', 'hooks')]]) sh(dir, 'config', k, v);
  write(dir, { 'wideawake.yaml': text });
  scripts(dir);
  commit(dir);
  return dir;
}
// The three scripts as the version hands them over, laid in a folder.
function scripts(dir) {
  write(dir, Object.fromEntries(NAMES.map((n) => [`scripts/${n}`, SCRIPT[n]])));
  for (const n of NAMES) fs.chmodSync(path.join(dir, 'scripts', n), 0o755);
}
// The top a hand-over script takes when it is run in this folder, asked by its own line; null when it has none.
const ASKS = SCRIPT.land.split('\n').filter((l) => l.startsWith('g() { '));
assert.equal(ASKS.length, 1);
function topOf(dir) {
  const r = spawnSync('/bin/sh', ['-c', `${ASKS[0]}\ng rev-parse --show-toplevel`], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
  return r.status === 0 ? r.stdout.slice(0, -1) : null;
}

// What the project's own hand-over script says when it is run there: a copy of it whose one line with the
// system folder names none, so that no version installed on this Mac is reached.
function handover(dir) {
  const text = fs.readFileSync(path.join(dir, 'scripts', 'check'), 'utf8');
  assert.equal(text.split('\nSYS=/usr/local/lib/wideawake\n').length, 2);
  const base = real('handover-');
  const copy = path.join(base, 'check');
  fs.writeFileSync(copy, text.replace('\nSYS=/usr/local/lib/wideawake\n', `\nSYS=${base}/none\n`));
  const r = spawnSync('/bin/sh', ['-p', copy], { cwd: dir, encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
  assert.equal(r.stdout, '');
  assert.equal(r.status, 3);
  return r.stderr;
}
// It got past main and wideawake.yaml, as far as the look for the installed version.
const PAST_MAIN = `Wideawake ${V} is not installed in the system form on this machine`;

const check = (mac, folder) => run(mac, ['check', folder], { input: `${SESSION}\n` });

// `seen` is the folder as the screen shows it.
function clean({ mac, before }, folder, seen = folder) {
  const r = check(mac, folder);
  assert.equal(r.stderr, ASKED);
  assert.equal(r.stdout, CLEAN(seen));
  assert.equal(r.status, 0);
  assert.deepEqual(tree(mac.sys), before);
}
// Exit 3 and these lines alone after the question, nothing on standard output, nothing written.
function says({ mac, before }, folder, ...lines) {
  const r = check(mac, folder);
  assert.equal(r.stderr, `${ASKED}${lines.map((l) => `${MSG(l)}\n`).join('')}`);
  assert.equal(r.stdout, '');
  assert.equal(r.status, 3);
  assert.deepEqual(tree(mac.sys), before);
}
// `as` reads this first, for this one call of `fn`.
function hooked(text, fn) {
  fs.writeFileSync(HOOK, `${text}\n`);
  try {
    return fn();
  } finally {
    fs.writeFileSync(HOOK, '');
  }
}

describe('check says whether a project uses the installed version', () => {
  it('C1: a project on system with its version installed, in both object formats, and nothing written', () => {
    const at = shared();
    for (const format of ['sha1', 'sha256']) {
      const dir = project(yaml(at.hash), { format });
      const was = tree(dir);
      clean(at, dir);
      assert.deepEqual(tree(dir), was);
    }
    assert.ok(!fs.existsSync(`${at.mac.sys}/.work`));
    // It takes no lock: another run's is no business of a command that writes nothing.
    fs.mkdirSync(`${at.mac.sys}/.work`);
    try {
      const r = check(at.mac, project(yaml(at.hash)));
      assert.equal(r.status, 0, r.stderr);
    } finally {
      fs.rmdirSync(`${at.mac.sys}/.work`);
    }
  });

  it('C2: core_from user or absent, another hash, and a record without the project', () => {
    const at = shared();
    for (const from of ['user', null]) says(at, project(yaml(at.hash, { from })), USER);
    const other = `sha256:${'a'.repeat(64)}`;
    says(at, project(yaml(other)), HASH);
    says(at, project(yaml(at.hash, { id: 'gamma' })), UNNAMED('gamma'));
    says(at, project(yaml(other, { from: 'user', id: 'tea' })), 'main of tea says core_from: user', `main of tea names another hash than the installed ${V}`, UNNAMED('tea'));
  });

  const changed = (file) => fs.appendFileSync(file, '# changed\n');
  const SPOILT = {
    changed,
    'mode 644': (file) => fs.chmodSync(file, 0o644),
    missing: (file) => fs.rmSync(file),
    'a link': (file) => {
      fs.renameSync(file, `${file}.real`);
      fs.symlinkSync(`${file}.real`, file);
    },
    'its last new line gone': (file) => fs.truncateSync(file, fs.statSync(file).size - 1),
    'a NUL byte more': (file) => fs.appendFileSync(file, Buffer.from([0])),
    'more than 1 MB of another': (file) => fs.writeFileSync(file, 'x\n'.repeat(600_000)),
  };

  it('C3: a script that differs on main, and one that differs in the folder', () => {
    const at = shared();
    for (const n of NAMES) {
      for (const [how, spoil] of Object.entries(SPOILT)) {
        if (n !== 'land' && how !== 'changed') continue;
        const big = how.startsWith('more than');
        const main = project(yaml(at.hash));
        const script = path.join(main, 'scripts', n);
        const whole = fs.readFileSync(script);
        spoil(script);
        commit(main);
        // The folder keeps the right script, so that main alone differs.
        fs.rmSync(script, { force: true });
        fs.writeFileSync(script, whole, { mode: 0o755 });
        fs.chmodSync(script, 0o755);
        says(at, main, big ? UNREAD(script) : OTHER(n, 'on main'));
        const folder = project(yaml(at.hash));
        spoil(path.join(folder, 'scripts', n));
        says(at, folder, big ? UNREAD(path.join(folder, 'scripts', n)) : OTHER(n, 'in the folder'));
      }
    }
  });

  it('C3: each difference has a line of its own', () => {
    const at = shared();
    const dir = project(yaml(at.hash, { from: 'user' }));
    changed(path.join(dir, 'scripts', 'land'));
    commit(dir);
    changed(path.join(dir, 'scripts', 'status'));
    says(at, dir, USER, OTHER('land', 'on main'), OTHER('land', 'in the folder'), OTHER('status', 'in the folder'));
  });

  it('C3: a folder or a submodule where a script belongs on main, a folder or a pipe in the folder', () => {
    const at = shared();
    const submodule = (dir) => sh(dir, 'update-index', '--add', '--cacheinfo', `160000,${sh(dir, 'rev-parse', 'HEAD').trim()},scripts/land`);
    const folder = (dir) => write(dir, { 'scripts/land/inner': 'x\n' });
    for (const put of [submodule, folder]) {
      const dir = project(yaml(at.hash));
      fs.rmSync(`${dir}/scripts/land`);
      if (put === submodule) sh(dir, 'rm', '-q', '--cached', 'scripts/land');
      put(dir);
      if (put === folder) sh(dir, 'add', '-A');
      sh(dir, 'commit', '-q', '-m', 'made up');
      // The folder keeps the right script, so that main alone differs.
      fs.rmSync(`${dir}/scripts/land`, { recursive: true, force: true });
      fs.writeFileSync(`${dir}/scripts/land`, SCRIPT.land, { mode: 0o755 });
      fs.chmodSync(`${dir}/scripts/land`, 0o755);
      says(at, dir, OTHER('land', 'on main'));
    }
    // A pipe nobody writes into would hold up whoever opens it.
    const pipe = (file) => execFileSync('/usr/bin/mkfifo', ['-m', '755', file]);
    for (const put of [(file) => fs.mkdirSync(file), pipe]) {
      const dir = project(yaml(at.hash));
      fs.rmSync(`${dir}/scripts/land`);
      put(`${dir}/scripts/land`);
      says(at, dir, OTHER('land', 'in the folder'));
    }
  });

  it('C3: a version that lacks one of the three scripts hands over none that could match', () => {
    const at = holding({ lacks: 'status' });
    says(at, project(yaml(at.hash)), OTHER('status', 'on main'), OTHER('status', 'in the folder'));
  });

  it('C3: a link on the way to a script, or to the project, is followed to the bytes that would run', () => {
    const at = shared();
    const dir = project(yaml(at.hash));
    fs.renameSync(`${dir}/scripts`, `${dir}/kept`);
    fs.symlinkSync('kept', `${dir}/scripts`);
    clean(at, dir);
    const link = path.join(real('link-'), 'project');
    fs.symlinkSync(dir, link);
    clean(at, link);
    changed(`${dir}/kept/land`);
    says(at, link, OTHER('land', 'in the folder'));
    // A link into a folder below the top is that folder.
    const inner = path.join(real('link-'), 'inner');
    fs.symlinkSync(`${dir}/kept`, inner);
    says(at, inner, NO_REPO(inner));
  });

  it('C4: a path that is not full is refused before any question', () => {
    const { mac, before } = shared();
    for (const p of ['project', './project', '~/project', '']) {
      const r = check(mac, p);
      assert.equal(r.stderr, `${MSG(`not a full path: ${p}`)}\n`);
      assert.equal(r.status, 3);
      assert.deepEqual(tree(mac.sys), before);
    }
  });

  it('C4: no folder, no repository, no main, and a folder below the top of one', () => {
    const at = shared();
    const dir = project(yaml(at.hash));
    for (const p of [`${dir}/wideawake.yaml`, `${dir}/not-there`]) says(at, p, `not a folder: ${p}`);
    const bare = real('empty-');
    says(at, bare, NO_REPO(bare));
    const other = project(yaml(at.hash), { branch: 'trunk' });
    says(at, other, NO_REPO(other));
    // The hand-over scripts read the top of the repository, so a folder below it is not the project.
    const inner = `${dir}/inner`;
    write(dir, { 'inner/wideawake.yaml': yaml(at.hash), ...Object.fromEntries(NAMES.map((n) => [`inner/scripts/${n}`, SCRIPT[n]])) });
    for (const n of NAMES) fs.chmodSync(`${inner}/scripts/${n}`, 0o755);
    commit(dir);
    says(at, inner, NO_REPO(inner));
  });

  // One setting is enough to send the hand-over scripts elsewhere, or nowhere, while main and the scripts
  // in the folder read as they should.
  it('C4: a repository whose top, as the hand-over scripts ask for it, is not the folder', () => {
    const at = shared();
    const other = project(yaml(at.hash));
    const set = (key, value) => {
      const dir = project(yaml(at.hash));
      sh(dir, 'config', key, value(dir));
      return dir;
    };
    const git = `${project(yaml(at.hash))}/.git`;
    scripts(git);
    const bare = real('bare-');
    sh(bare, 'clone', '-q', '--bare', other, '.');
    scripts(bare);
    const linked = path.join(real('linked-'), 'side');
    sh(other, 'worktree', 'add', '-q', linked, '-b', 'side');
    sh(other, 'config', 'extensions.worktreeConfig', 'true');
    sh(linked, 'config', '--worktree', 'core.worktree', other);
    // Settings git cannot read are the project's fault, not a git that does not start.
    const broken = project(yaml(at.hash));
    fs.appendFileSync(`${broken}/.git/config`, '[broken\n');
    const rows = [
      [broken, null],
      [set('core.worktree', () => other), other],
      [set('core.worktree', (dir) => `${dir}/scripts`), (dir) => `${dir}/scripts`],
      [set('core.worktree', (dir) => path.dirname(dir)), (dir) => path.dirname(dir)],
      [set('core.bare', () => 'true'), null],
      [git, null],
      [bare, null],
      [linked, other],
    ];
    for (const [dir, top] of rows) {
      assert.equal(topOf(dir), typeof top === 'function' ? top(dir) : top);
      says(at, dir, NO_REPO(dir));
    }
    // The scripts refuse a folder whose name holds a new line, and here it would hide where the top ends.
    const split = project(yaml(at.hash), { dir: fs.mkdtempSync(path.join(real('split-'), 'a\nb-')) });
    says(at, split, NO_REPO(split.replace('\n', '?')));
  });

  it('C4: a linked worktree, and a folder typed another way, are the project', () => {
    const at = shared();
    const dir = project(yaml(at.hash));
    const linked = path.join(real('linked-'), 'side');
    sh(dir, 'worktree', 'add', '-q', linked, '-b', 'side');
    for (const p of [linked, `${dir}/`, `${dir}/scripts/..`]) clean(at, p);
    // Where the disk does not tell capitals apart.
    const capitals = path.join(path.dirname(dir), path.basename(dir).toUpperCase());
    if (fs.existsSync(capitals)) clean(at, capitals);
  });

  // `check` is asked twice who can write: here the levels stand as they should until the account is known.
  it('C4: a level that the account can write, and one of a wrong mode', () => {
    const { at, writes } = writable();
    const dir = project(yaml(at.hash));
    for (const p of [at.mac.up[1], at.mac.up[2], at.mac.sys, `${at.mac.sys}/records`, at.mac.installed]) {
      writes(p);
      says(at, dir, `${p} can be written by ${SESSION}`);
    }
    writes('');
    clean(at, dir);
    fs.chmodSync(at.mac.up[2], 0o775);
    const r = check(at.mac, dir);
    assert.deepEqual([r.status, r.stdout, r.stderr], [3, '', `${MSG(`${at.mac.up[2]} can be written by its group or others`)}\n`]);
  });

  it('C4: a folder the account cannot read, and a script it cannot read, in the folder or on main', () => {
    const at = shared();
    const closed = (dir, target, named) => {
      const mode = fs.statSync(target).mode & 0o777;
      fs.chmodSync(target, 0o000);
      try {
        says(at, dir, UNREAD(named));
      } finally {
        fs.chmodSync(target, mode);
      }
    };
    const dir = project(yaml(at.hash));
    closed(dir, dir, dir);
    closed(dir, `${dir}/scripts/land`, `${dir}/scripts/land`);
    closed(dir, `${dir}/scripts`, `${dir}/scripts/land`);
    const blob = sh(dir, 'rev-parse', 'main:scripts/check').trim();
    closed(dir, `${dir}/.git/objects/${blob.slice(0, 2)}/${blob.slice(2)}`, `${dir}/scripts/check`);
  });

  it('C4: a script that ends in x, whose reading fails after its last byte, was not read', () => {
    const at = shared();
    const dir = project(yaml(at.hash));
    // One x more than the version's script: taken for the mark of a whole read, it would go unseen.
    fs.appendFileSync(`${dir}/scripts/land`, 'x');
    const fails = `case "\${6-}" in scripts/land) set -- /bin/sh -c 'printf +; /bin/cat "$1/$2"; exit 1' sh "$5" "$6" ;; esac`;
    hooked(fails, () => says(at, dir, UNREAD(`${dir}/scripts/land`)));
  });

  it('C4: a wideawake.yaml that is missing, or that the hand-over scripts would not read', () => {
    const at = shared();
    const good = yaml(at.hash);
    const bad = [
      `${good}core_from: system\n`,
      `${good}"project": other\n`,
      good.replace(at.hash, `"${at.hash}"`),
      good.replace(`wideawake: ${V}`, 'wideawake: 0.2'),
      good.replace('core_from: system', 'core_from: root'),
      good.replace('project: tea-stand\n', ''),
      `${good}note: a${String.fromCharCode(0)}b\n`,
      `${good}${String.fromCharCode(0).repeat(1_100_000)}`,
      `${good}${'\n'.repeat(1_048_576 - good.length)}core_from: user\n`,
      // Cut after 1 MB and two bytes, it would end in what reads as a whole answer, with a line unseen.
      `${good}#${'a'.repeat(1_048_576 - good.length - 1)}x\ncore_from: user\n`,
    ];
    for (const text of bad) says(at, project(text), NOT_YAML);
    // 1 MB to the byte is still read.
    clean(at, project(`${good}#${'x'.repeat(1_048_576 - good.length - 1)}`));
    const gone = project(good);
    fs.rmSync(`${gone}/wideawake.yaml`);
    commit(gone);
    says(at, gone, NOT_YAML);
    const run_ = project(good);
    fs.chmodSync(`${run_}/wideawake.yaml`, 0o755);
    commit(run_);
    says(at, run_, NOT_YAML);
    const link = project(good);
    fs.renameSync(`${link}/wideawake.yaml`, `${link}/real.yaml`);
    fs.symlinkSync('real.yaml', `${link}/wideawake.yaml`);
    commit(link);
    says(at, link, NOT_YAML);
  });

  it('C5: a version that is not installed, one without a record, and a damaged one', () => {
    const at = holding();
    const dir = project(yaml(at.hash));
    says(at, project(yaml(at.hash, { version: '0.3.0' })), '0.3.0 is not installed');
    const vd = `${at.mac.sys}/${V}`;
    const rec = `${at.mac.sys}/records/${V}`;
    const take = `sudo ${at.mac.sys}/installer remove ${V}`;
    const damaged = `the installed ${V} is not what its record says. Take it away, then install it again for each of its projects: ${take}`;
    const now = () => ({ mac: at.mac, before: tree(at.mac.sys) });
    fs.appendFileSync(`${vd}/core/scripts/handover/land`, '# changed\n');
    says(now(), dir, damaged);
    fs.renameSync(vd, `${vd}.away`);
    says(now(), dir, damaged);
    const text = fs.readFileSync(rec, 'utf8');
    fs.writeFileSync(rec, 'not a record\n');
    says(now(), dir, `the record of ${V} cannot be read. Take the version away and install it again: ${take}`);
    fs.writeFileSync(rec, text);
    fs.rmSync(rec);
    fs.renameSync(`${vd}.away`, vd);
    says(now(), dir, `${V} is not installed`);
  });

  it('C5: a version folder the account can write is refused as a level', () => {
    // The install refuses such a folder too, so it becomes writable only once the version stands.
    const { at, writes } = writable();
    const vd = `${at.mac.sys}/${V}`;
    writes(vd);
    says(at, project(yaml(at.hash)), `${vd} can be written by ${SESSION}`);
  });

  it('C5: a record of mode 666, one with an entry that allows, and one the account can write are refused as levels', () => {
    const { at, writes } = writable();
    const dir = project(yaml(at.hash));
    const rec = `${at.mac.sys}/records/${V}`;
    const now = () => ({ mac: at.mac, before: tree(at.mac.sys) });
    fs.chmodSync(rec, 0o666);
    says(now(), dir, `${rec} can be written by its group or others`);
    fs.chmodSync(rec, 0o644);
    execFileSync('/bin/chmod', ['+a', 'everyone allow write', rec]);
    says(now(), dir, `${rec} has an access-list entry that allows`);
    execFileSync('/bin/chmod', ['-N', rec]);
    writes(rec);
    says(now(), dir, `${rec} can be written by ${SESSION}`);
    writes('');
    clean(at, dir);
  });

  // Every hand-over script refuses there, so a yes would be false.
  it('C5: the recorded Node is gone, or the account cannot start it', () => {
    const node = path.join(real('node-'), 'node');
    fs.copyFileSync(NODE, node);
    const at = holding({ node });
    const dir = project(yaml(at.hash));
    hooked('if [ "${2-}" = --version ]; then set -- /usr/bin/false; fi', () => says(at, dir, `Node: ${SESSION} cannot start ${node}`));
    clean(at, dir);
    fs.renameSync(node, `${node}.away`);
    says(at, dir, `Node: ${node} is not a program`);
  });

  // The same record with another administrator in it.
  const administered = (at, uid) => {
    const rec = `${at.mac.sys}/records/${V}`;
    fs.writeFileSync(rec, fs.readFileSync(rec, 'utf8').replace(/^admin .*$/m, `admin ${uid}`));
  };

  // The hand-over scripts judge the Node by the administrator in the record, whoever asks here. Everything
  // the kit makes belongs to the account that runs the tests, which stands for root. So once the last level
  // is judged, just before the Node, a made-up number takes root's place, and that account is a person like
  // any other: the one the record names, or the one who ran sudo.
  it("C5: the recorded Node is judged for the record's administrator, not for the one who runs check", () => {
    const me = process.getuid();
    const hook = path.join(real('hook-'), 'can-write');
    fs.writeFileSync(hook, '');
    const at = holding({ hooks: { as: HOOK, canWrite: hook } });
    const dir = project(yaml(at.hash));
    const then = (settings) => fs.writeFileSync(hook, `case $1 in */records/${V}) ${settings} ;; esac\n`);
    const mine = NODE.split('/').map((_, i, all) => all.slice(0, i + 1).join('/') || '/').find((p) => fs.lstatSync(p).uid === me);
    then(`ROOT_UID=4243 SUDO_UID=${me}`);
    administered(at, 4242);
    says(at, dir, `Node: ${mine} is not owned by root or the administrator that the record of ${V} names`);
    then('ROOT_UID=4243 SUDO_UID=4242');
    administered(at, me);
    clean(at, dir);
  });

  it("C5: a record that names the sessions' account as its administrator", () => {
    const at = holding();
    const dir = project(yaml(at.hash));
    // The kit's usual account has a number that no record takes.
    const daemon = 'daemon';
    administered(at, uidOf(daemon));
    const before = tree(at.mac.sys);
    const r = run(at.mac, ['check', dir], { input: `${daemon}\n` });
    const line = `the record of ${V} names ${daemon} as its administrator. Take the version away and install it again: sudo ${at.mac.sys}/installer remove ${V}`;
    assert.deepEqual([r.status, r.stdout, r.stderr], [3, '', `${ASKED}${MSG(line)}\n`]);
    assert.deepEqual(tree(at.mac.sys), before);
  });

  // The fsmonitor program shows only that no question of `check` starts it. None of them reads the index, so
  // git would not start it without the option either: that one is there because the hand-over has it.
  it('C6: a replace ref and an alias in the project change nothing, and no question starts its fsmonitor program', () => {
    const at = shared();
    const dir = project(yaml(at.hash));
    const marker = path.join(real('marker-'), 'ran');
    const program = path.join(path.dirname(marker), 'program');
    fs.writeFileSync(program, `#!/bin/sh\n: >'${marker}'\n`);
    fs.chmodSync(program, 0o755);
    const good = sh(dir, 'rev-parse', 'main:wideawake.yaml').trim();
    write(dir, { other: yaml(at.hash, { from: 'user' }) });
    const bad = sh(dir, 'hash-object', '-w', 'other').trim();
    fs.rmSync(`${dir}/other`);
    sh(dir, 'replace', good, bad);
    for (const [k, v] of [['core.fsmonitor', program], ['alias.ls-tree', `!${program}`], ['alias.cat-file', `!${program}`]]) sh(dir, 'config', k, v);
    // The kit's own git leaves replace refs alone, so a git with nothing set shows that this one is in force.
    const plain = execFileSync('git', ['cat-file', 'blob', good], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(plain, yaml(at.hash, { from: 'user' }));
    clean(at, dir);
    assert.ok(!fs.existsSync(marker));
  });

  // A clone may leave files out and fetch them when they are first read, through a program that the
  // project's own settings name.
  it('C6: a file that a partial clone lacks is not fetched, and the program that would fetch it is not started', () => {
    const at = shared();
    const marker = path.join(real('marker-'), 'ran');
    const program = path.join(path.dirname(marker), 'program');
    fs.writeFileSync(program, `#!/bin/sh\n: >'${marker}'\nexit 1\n`);
    fs.chmodSync(program, 0o755);
    for (const [file, line] of [['wideawake.yaml', () => NOT_YAML], ['scripts/land', (dir) => UNREAD(`${dir}/scripts/land`)]]) {
      const dir = project(yaml(at.hash));
      const blob = sh(dir, 'rev-parse', `main:${file}`).trim();
      const settings = { 'core.repositoryFormatVersion': '1', 'extensions.partialClone': 'origin', 'remote.origin.url': 'ssh://made-up.invalid/x', 'remote.origin.promisor': 'true', 'core.sshCommand': program };
      for (const [k, v] of Object.entries(settings)) sh(dir, 'config', k, v);
      fs.rmSync(`${dir}/.git/objects/${blob.slice(0, 2)}/${blob.slice(2)}`);
      // A git with nothing set starts it, so the settings are in force.
      assert.throws(() => execFileSync('git', ['cat-file', 'blob', blob], { cwd: dir, env: { PATH: process.env.PATH }, stdio: 'ignore' }));
      assert.ok(fs.existsSync(marker), 'the program is never started');
      fs.rmSync(marker);
      says(at, dir, line(dir));
      assert.ok(!fs.existsSync(marker), file);
    }
  });

  it('C7: no developer tools, and a git that the account can write', () => {
    const at = shared();
    const dir = project(yaml(at.hash));
    const answers = (word) => `case $1 in /usr/bin/xcode-select) set -- ${word} ;; esac`;
    for (const word of ['/usr/bin/true', '/usr/bin/false', "/bin/echo 'not a path'"]) hooked(answers(word), () => says(at, dir, NO_TOOLS));
    const tools = real('tools-');
    const git = `${tools}/usr/bin/git`;
    write(tools, { 'usr/bin/git': '#!/bin/sh\nexit 0\n' });
    fs.chmodSync(git, 0o755);
    hooked(answers(`/bin/echo '${tools}/none'`), () => says(at, dir, `git: ${tools}/none could not be read`));
    // One that ends well without a word, tools too old for the options, a licence not yet accepted.
    for (const script of ['exit 0', "echo 'unknown option: --no-lazy-fetch' >&2; exit 129", 'exit 69']) {
      fs.writeFileSync(git, `#!/bin/sh\n${script}\n`);
      hooked(answers(`/bin/echo '${tools}'`), () => says(at, dir, NO_GIT));
    }
    const own = holding({ canWrite: [git] });
    hooked(answers(`/bin/echo '${tools}'`), () => says(own, project(yaml(own.hash)), `git: ${git} can be written by ${SESSION}`));
  });

  it('C8: main moves after it was read, and every read is of the first commit', () => {
    const at = shared();
    const dir = project(yaml(at.hash));
    const first = sh(dir, 'rev-parse', 'main').trim();
    write(dir, { 'wideawake.yaml': yaml(at.hash, { from: 'user' }), 'scripts/land': 'other\n' });
    const second = commit(dir);
    sh(dir, 'reset', '-q', '--hard', first);
    hooked(`case "$*" in *' ls-tree '*) /usr/bin/git -C '${dir}' update-ref refs/heads/main ${second} ;; esac`, () => clean(at, dir));
    assert.equal(sh(dir, 'rev-parse', 'main').trim(), second);
  });

  // `check` takes the hand-over scripts' rule for main, so each of these rows asks them too.
  const notPlain = (at, dir) => {
    assert.equal(handover(dir), `${NOT_PLAIN}\n`);
    says(at, dir, NOT_PLAIN_OF(dir));
  };

  it('C10: a main that is a pointer to another branch', () => {
    const at = shared();
    const dir = project(yaml(at.hash));
    sh(dir, 'branch', 'trunk');
    sh(dir, 'symbolic-ref', 'refs/heads/main', 'refs/heads/trunk');
    notPlain(at, dir);
  });

  // Where the disk does not tell capitals apart, a question for refs/heads/main finds Main.
  it('C10: a branch called Main, and none called main', () => {
    const at = shared();
    notPlain(at, project(yaml(at.hash), { branch: 'Main' }));
  });

  it('C10: main and Main side by side', () => {
    const at = shared();
    const dir = project(yaml(at.hash));
    // Packed, main leaves room for a file of the other name.
    sh(dir, 'pack-refs', '--all');
    sh(dir, 'update-ref', 'refs/heads/Main', sh(dir, 'rev-parse', 'HEAD').trim());
    assert.equal(sh(dir, 'for-each-ref', '--format=%(refname)', 'refs/heads'), 'refs/heads/Main\nrefs/heads/main\n');
    notPlain(at, dir);
  });

  // Where the disk does not tell capitals apart, the listing gives one clean line for main, and only
  // `show-ref --verify` finds that the name leads elsewhere.
  it('C10: Main as a pointer to a packed main', () => {
    const at = shared();
    const dir = project(yaml(at.hash));
    sh(dir, 'pack-refs', '--all');
    sh(dir, 'symbolic-ref', 'refs/heads/Main', 'refs/heads/main');
    notPlain(at, dir);
  });

  // git itself refuses to set a branch to a tag object, so it is written into the file.
  it('C10: a main that holds an annotated tag object', () => {
    const at = shared();
    const dir = project(yaml(at.hash));
    sh(dir, 'tag', '-a', '-m', 'made up', 'marked');
    fs.writeFileSync(`${dir}/.git/refs/heads/main`, sh(dir, 'rev-parse', 'refs/tags/marked'));
    assert.equal(sh(dir, 'cat-file', '-t', 'refs/heads/main'), 'tag\n');
    notPlain(at, dir);
  });

  it('C10: no main, and a tag whose name is refs/heads/main', () => {
    const at = shared();
    const dir = project(yaml(at.hash), { branch: 'trunk' });
    sh(dir, 'tag', 'refs/heads/main');
    assert.equal(handover(dir), 'wideawake.yaml is not on main\n');
    says(at, dir, NO_REPO(dir));
  });

  it('C10: main beside a tag whose name is refs/heads/main is a plain branch, and it is what is read', () => {
    const at = shared();
    const dir = project(yaml(at.hash, { from: 'user' }));
    sh(dir, 'tag', 'refs/heads/main');
    write(dir, { 'wideawake.yaml': yaml(at.hash) });
    commit(dir);
    assert.equal(handover(dir).split('\n')[0], PAST_MAIN);
    clean(at, dir);
  });

  it('C9: a byte that is not printable never reaches the screen', () => {
    const at = shared();
    const esc = String.fromCharCode(27);
    const gone = `${real('empty-')}/a${esc}[2Jb`;
    says(at, gone, `not a folder: ${gone.replace(esc, '?')}`);
    const odd = project(yaml(at.hash), { dir: fs.mkdtempSync(path.join(real('odd-'), `a${esc}b-`)) });
    clean(at, odd, odd.replace(esc, '?'));
    changed(path.join(odd, 'scripts', 'land'));
    says(at, odd, OTHER('land', 'in the folder'));
    fs.chmodSync(`${odd}/scripts/land`, 0o000);
    says(at, odd, UNREAD(`${odd.replace(esc, '?')}/scripts/land`));
    says(at, project(yaml(at.hash, { from: `user${esc}[2J` })), NOT_YAML);
  });
});
