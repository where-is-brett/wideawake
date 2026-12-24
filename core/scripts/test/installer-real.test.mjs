// The rows that use the real sudo, the real /usr/local/lib and accounts made for the run. They change
// the machine they run on, so they run only on a Mac GitHub lends and then throws away. Everything here
// that starts a program asks THROWAWAY first; row M0 alone runs anywhere, and starts only Node. Rows run
// in the order they stand, each on what the ones before it left; M7 stands last, as it takes all away.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { PROGRAM, MSG, chain, makeSource, repoSource } from './root-installer-kit.mjs';
import { mkTmp } from './land-kit.mjs';

const SYS = '/usr/local/lib/wideawake';
const ASKED = process.env.WIDEAWAKE_THROWAWAY_MAC === '1';
// Whether the rows may change this Mac: asked for, on a runner GitHub lends and throws away, and with no
// install folder of anyone's on it. M0 holds it to a table.
function throwaway(env, folderThere) {
  return env.WIDEAWAKE_THROWAWAY_MAC === '1' && env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' && !folderThere;
}
const THROWAWAY = throwaway(process.env, fs.lstatSync(SYS, { throwIfNoEntry: false }) !== undefined);
// Made-up environments for throwaway(), never one of a run: each with the folder there or not, and the answer.
function table() {
  const all = { WIDEAWAKE_THROWAWAY_MAC: '1', GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };
  const without = (name) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== name));
  return [
    [all, false, true],
    ...Object.keys(all).map((name) => [without(name), false, false]),
    [{ ...all, RUNNER_ENVIRONMENT: 'self-hosted' }, false, false],
    [{ ...all, GITHUB_ACTIONS: '1' }, false, false],
    [all, true, false],
  ];
}
const NEED = 'these rows need a throwaway GitHub Mac';
const WHY_SKIPPED = 'set WIDEAWAKE_THROWAWAY_MAC=1 on a throwaway GitHub Mac to run these rows';
// Set for the run of this file that M0 starts, so that it does not start itself again.
const CHILD_MARK = 'WIDEAWAKE_REAL_ROWS_CHILD';
const CHILD = process.env[CHILD_MARK] === '1';

const FILE = fileURLToPath(import.meta.url);
const GUIDE = path.join(path.dirname(FILE), '..', '..', '..', 'docs', 'guide', 'system-install.md');
const LIB = '/usr/local/lib';
const UP = ['/', '/usr', '/usr/local', LIB];
const ASIDE = `${LIB}.wwrow-aside`;
// Beside the install folder, for M9's stand-ins for Node: a path the installer takes.
const STANDS = `${LIB}/wideawake-row`;
const INSTALLER = `${SYS}/installer`;
// Built from pieces, as names.mjs builds them. Also how the directory service names an account.
const USERS = '/Us' + 'ers';
const SUDOERS = '/etc/sudoers.d/wideawake-row';
const [STANDARD, ADMINISTRATOR, SUDOER] = ['wwrow-std', 'wwrow-adm', 'wwrow-sudo'];
const OTHER_VERSION = '9.9.9';

// Every row but M0: skipped unless asked for, and asked for anywhere else it fails before it does a
// thing. M0 counts them.
let rows = 0;
function row(name, fn) {
  rows += 1;
  test(name, { skip: !ASKED && WHY_SKIPPED }, async (t) => {
    assert.ok(THROWAWAY, NEED);
    await fn(t);
  });
}

// The only two ways a program is started here, M0's runs of Node apart.
function go(file, args, { input, env } = {}) {
  assert.ok(THROWAWAY, NEED);
  const stdin = input === undefined ? 'ignore' : 'pipe';
  const r = spawnSync(file, args, { cwd: '/', input, stdio: [stdin, 'pipe', 'pipe'], encoding: 'utf8', env: { PATH: '/usr/bin:/bin', ...env }, timeout: 600_000 });
  return { status: r.status, signal: r.signal, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}
// In a group of its own, so that a signal to the group reaches all of it and nothing of the tests.
function start(file, args) {
  assert.ok(THROWAWAY, NEED);
  const child = spawn(file, args, { cwd: '/', detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin' } });
  const run = { child, out: '', ended: false };
  child.stdin.on('error', () => {});
  for (const s of [child.stdout, child.stderr]) s.setEncoding('utf8').on('data', (d) => (run.out += d));
  run.done = new Promise((resolve) =>
    child.on('close', (status, signal) => {
      run.ended = true;
      resolve({ status, signal });
    }),
  );
  return run;
}
function must(file, args, options) {
  const r = go(file, args, options);
  assert.equal(r.status, 0, `${file} ${args.join(' ')}: ${r.status} ${r.stderr}${r.stdout}`);
  return r;
}
const sudo = (args, options) => go('/usr/bin/sudo', ['-n', ...args], options);
const mustSudo = (args, options) => must('/usr/bin/sudo', ['-n', ...args], options);

async function until(what, fn) {
  for (let i = 0; i < 600; i++) {
    const got = fn();
    if (got) return got;
    await sleep(200);
  }
  return assert.fail(`waited two minutes for ${what}`);
}
// The process numbers pgrep finds, asked as root so that every account's are seen.
const processes = (...pattern) => sudo(['/usr/bin/pgrep', ...pattern]).stdout.split('\n').filter(Boolean);
const ROOT_SHELL = 'installer --wideawake-clean-env';

// What the run has made on this Mac, so that it is all taken away however the rows end.
const accounts = new Set();
// Set once the sudoers file is seen not to be there, so that only a file of the run is ever removed.
let sudoers = false;
// Set once /usr/local/lib is the run's own: `aside` says that another one waits to be put back.
let lib = null;

const home = (name) => `${USERS}/${name}`;

// An account with no password, of no group but staff, with a home.
function makeAccount(name) {
  assert.notEqual(go('/usr/bin/id', ['-u', name]).status, 0, `an account ${name} is already there`);
  // Before the name is noted for the clean-up, which deletes the home: a folder already there is not ours.
  assert.equal(fs.lstatSync(home(name), { throwIfNoEntry: false }), undefined, `${home(name)} is already there`);
  const used = new Set(must('/usr/bin/dscl', ['.', '-list', USERS, 'UniqueID']).stdout.split('\n').map((l) => l.split(/\s+/)[1]));
  let uid = 610;
  while (used.has(String(uid))) uid += 1;
  accounts.add(name);
  const set = (...words) => mustSudo(['/usr/bin/dscl', '.', '-create', home(name), ...words]);
  set();
  set('UserShell', '/bin/sh');
  set('RealName', name);
  set('UniqueID', String(uid));
  set('PrimaryGroupID', '20');
  set('NFSHomeDirectory', home(name));
  mustSudo(['/bin/mkdir', '-m', '755', home(name)]);
  mustSudo(['/usr/sbin/chown', `${name}:staff`, home(name)]);
}
function removeAccount(name) {
  sudo(['/usr/bin/pkill', '-KILL', '-u', name]);
  sudo(['/usr/sbin/dseditgroup', '-o', 'edit', '-d', name, '-t', 'user', 'admin']);
  const gone = sudo(['/usr/bin/dscl', '.', '-delete', home(name)]);
  mustSudo(['/bin/rm', '-rf', home(name)]);
  assert.notEqual(go('/usr/bin/id', ['-u', name]).status, 0, `the account ${name} is still there; dscl -delete ended with ${gone.status}: ${gone.stderr}${gone.stdout}`);
  accounts.delete(name);
}

// A version as the account's session would have fetched it: the account's own files.
function give(name, s) {
  const to = `${home(name)}/.wideawake/versions/${s.version}`;
  mustSudo(['/bin/mkdir', '-p', to]);
  mustSudo(['/bin/cp', '-R', `${s.dir}/.`, to]);
  mustSudo(['/usr/sbin/chown', '-R', `${name}:staff`, `${home(name)}/.wideawake`]);
}
// A shell script run by the account, with nothing of the tests' environment.
const asAccount = (name, script, ...args) =>
  sudo(['-H', '-u', name, '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', 'LC_ALL=C', `HOME=${home(name)}`, '/bin/sh', '-c', script, 'sh', ...args]);

const installFor = (name, project, s) => sudo([INSTALLER, 'install', s.version, '--node', process.execPath], { input: `${name}\n${project}\n${s.hash}\n` });

// The guide's two blocks, and the version they name. Block 2 is the install that looks Node up itself;
// the guide's other install lines name a made-up one.
function guide() {
  const blocks = [...fs.readFileSync(GUIDE, 'utf8').matchAll(/^```sh\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
  const one = blocks.filter((b) => b.startsWith("/bin/sh <<'BLOCK'\n"));
  const two = blocks.filter((b) => /^sudo \S+\/installer install \S+ --node "\$\(command -v node\)"\n$/.test(b));
  assert.equal(one.length, 1, 'block 1 of the guide');
  assert.equal(two.length, 1, 'block 2 of the guide');
  return { one: one[0], two: two[0], version: /install (\d+\.\d+\.\d+) /.exec(two[0])[1] };
}
// Block 1 as pasted, but the program comes from this checkout in place of the download.
function blockOne() {
  const lines = guide().one.split('\n');
  const at = lines.flatMap((l, i) => (l.startsWith('/usr/bin/curl ') ? [i] : []));
  assert.equal(at.length, 1, 'the line that downloads');
  assert.ok(!PROGRAM.includes("'"), PROGRAM);
  lines[at[0]] = `/bin/cp '${PROGRAM}' installer`;
  return must('/bin/sh', [], { input: lines.join('\n'), env: { TMPDIR: process.env.TMPDIR ?? '/tmp' } });
}

// /usr/local/lib as it was before M1, and nothing of the run in it.
function restore() {
  if (lib === null) return;
  mustSudo(['/bin/rm', '-rf', SYS, STANDS]);
  if (fs.existsSync(LIB)) mustSudo(['/bin/rmdir', LIB]);
  if (lib.aside) mustSudo(['/bin/mv', ASIDE, LIB]);
  lib = null;
}
after(() => {
  if (!THROWAWAY) return;
  const failed = [];
  const attempt = (fn) => {
    try {
      fn();
    } catch (e) {
      failed.push(e.message);
    }
  };
  if (sudoers) attempt(() => mustSudo(['/bin/rm', '-f', SUDOERS]));
  for (const name of [...accounts]) attempt(() => removeAccount(name));
  attempt(restore);
  assert.deepEqual(failed, []);
});

// The version M2 installs, which the later rows use.
let installed = null;

// M0 runs wherever this file does. In the runs it starts it is a row like the others, and starts nothing.
rows += 1;
test('M0: here, every row is skipped, or fails before its first sudo', { skip: CHILD && !ASKED && WHY_SKIPPED }, () => {
  if (CHILD) {
    assert.ok(THROWAWAY, NEED);
    return;
  }
  // The runs below show the answer "no" for a whole run; the answer "yes" is only ever asked of the function.
  for (const [env, there, may] of table()) assert.equal(throwaway(env, there), may, `${JSON.stringify(env)}, folder there: ${there}`);
  // Loaded before this file in the run below: from then on no program can be started at all, sudo
  // among them.
  const guard = [
    "import cp from 'node:child_process';",
    "import { syncBuiltinESMExports } from 'node:module';",
    "for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {",
    "  cp[name] = (file) => { process.stderr.write('STARTED ' + file); throw new Error('STARTED ' + file); };",
    '}',
    'syncBuiltinESMExports();',
  ].join('\n');
  const preload = `--import=data:text/javascript,${encodeURIComponent(guard)}`;
  const env = { ...process.env, [CHILD_MARK]: '1' };
  for (const name of ['GITHUB_ACTIONS', 'RUNNER_ENVIRONMENT', 'NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'WIDEAWAKE_THROWAWAY_MAC']) delete env[name];
  const node = (args, more = {}) => spawnSync(process.execPath, [preload, ...args], { encoding: 'utf8', env: { ...env, ...more }, timeout: 120_000 });

  // The guard is in force, shown on a program that does nothing.
  const probe = node(['--input-type=module', '-e', "import { spawnSync } from 'node:child_process';\nspawnSync('/usr/bin/true');"]);
  assert.notEqual(probe.status, 0);
  assert.match(probe.stderr, /STARTED \/usr\/bin\/true/);

  const results = (r) => r.stdout.split('\n').filter((l) => /^(not )?ok \d+ - M\d/.test(l));
  const skipped = node(['--test-reporter=tap', FILE]);
  assert.equal(skipped.status, 0, skipped.stdout + skipped.stderr);
  assert.equal(results(skipped).length, rows, skipped.stdout);
  for (const l of results(skipped)) assert.ok(l.startsWith('ok ') && l.endsWith(` # SKIP ${WHY_SKIPPED}`), l);

  const failed = node(['--test-reporter=tap', FILE], { WIDEAWAKE_THROWAWAY_MAC: '1' });
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.equal(results(failed).length, rows, failed.stdout);
  for (const l of results(failed)) assert.ok(l.startsWith('not ok ') && !l.includes(' # SKIP'), l);
  assert.equal(failed.stdout.split('\n').filter((l) => l.trim() === NEED || l.trim() === `error: '${NEED}'`).length, rows, failed.stdout);

  for (const r of [skipped, failed]) assert.ok(!`${r.stdout}${r.stderr}`.includes('STARTED '), r.stdout + r.stderr);
});

row('M1: block 1 of the guide puts the installer in place on a Mac with no /usr/local/lib', () => {
  assert.equal(fs.lstatSync(ASIDE, { throwIfNoEntry: false }), undefined, `${ASIDE} is already there`);
  const aside = fs.lstatSync(LIB, { throwIfNoEntry: false }) !== undefined;
  if (aside) mustSudo(['/bin/mv', LIB, ASIDE]);
  lib = { aside };
  const r = blockOne();
  assert.equal(r.stdout, `installer: OK\nInstaller 1 is in place: ${INSTALLER}\n`, r.stderr);
  for (const p of [...UP, SYS, `${SYS}/records`, INSTALLER]) {
    const st = fs.lstatSync(p);
    assert.deepEqual([p, st.isSymbolicLink(), st.uid, (st.mode & 0o7777).toString(8)], [p, false, 0, '755']);
  }
});

row('M2: block 2 of the guide installs a version for a standard account', (t) => {
  const { two, version } = guide();
  makeAccount(STANDARD);
  installed = repoSource(version);
  give(STANDARD, installed);
  const began = Date.now();
  const r = go('/bin/sh', ['-c', two], {
    input: `${STANDARD}\nalpha-one\n${installed.hash}\n`,
    env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` },
  });
  t.diagnostic(`block 2 took ${(Date.now() - began) / 1000} seconds`);
  if (r.status !== 0) {
    // Every level of the Node handed over, so that a first run says why it was refused.
    const levels = [...new Set(chain(path.join(path.dirname(process.execPath), 'node')).map((c) => c.path))];
    assert.fail(`block 2 ended with ${r.status}: ${r.stderr}${go('/bin/ls', ['-lde', ...levels]).stdout}`);
  }
  assert.equal(r.stdout, `Installed Wideawake ${version} for alpha-one. Your sessions' account can run it and cannot change it.\n`, r.stderr);
});

row('M3: an administrator, and an account sudo lets run one thing, are refused; a standard one passes', () => {
  const refusal = (name) => {
    const r = installFor(name, 'beta', installed);
    assert.equal(r.status, 3, r.stderr);
    assert.equal(r.stdout, '');
    assert.equal(
      r.stderr.trimEnd().split('\n').at(-1),
      MSG(`${name} can act as root, so it could change anything installed here. Give the sessions a new standard account; the guide says why a new one`),
      r.stderr,
    );
  };
  makeAccount(ADMINISTRATOR);
  mustSudo(['/usr/sbin/dseditgroup', '-o', 'edit', '-a', ADMINISTRATOR, '-t', 'user', 'admin']);
  refusal(ADMINISTRATOR);

  makeAccount(SUDOER);
  const written = path.join(mkTmp('sudoers-'), 'line');
  fs.writeFileSync(written, `${SUDOER} ALL=(root) /usr/bin/true\n`);
  mustSudo(['/usr/sbin/visudo', '-cf', written]);
  assert.equal(fs.lstatSync(SUDOERS, { throwIfNoEntry: false }), undefined, `${SUDOERS} is already there`);
  sudoers = true;
  try {
    mustSudo(['/usr/bin/install', '-o', 'root', '-g', 'wheel', '-m', '440', written, SUDOERS]);
    refusal(SUDOER);
  } finally {
    mustSudo(['/bin/rm', '-f', SUDOERS]);
  }

  const r = installFor(STANDARD, 'beta', installed);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Installed Wideawake ${installed.version} for beta. Your sessions' account can run it and cannot change it.\n`, r.stderr);
});

// Every way the account has to change a folder or a file; a line for each that worked.
const TRY_ALL = `for p in "$@"; do
  if [ -d "$p" ]; then
    d=\${p%/}
    if (: >"$d/wwrow-new") 2>/dev/null; then echo "wrote in $p"; fi
    if /bin/mkdir "$d/wwrow-folder" 2>/dev/null; then echo "made a folder in $p"; fi
    if /bin/mv "$p" "$d.wwrow" 2>/dev/null; then echo "renamed $p"; fi
    if /bin/rmdir "$p" 2>/dev/null; then echo "deleted $p"; fi
  else
    if (: >>"$p") 2>/dev/null; then echo "wrote $p"; fi
    if /bin/mv "$p" "$p.wwrow" 2>/dev/null; then echo "renamed $p"; fi
    if /bin/rm "$p" 2>/dev/null; then echo "deleted $p"; fi
  fi
done
echo end`;

row('M4: the account can write, rename or delete nothing of what is installed', () => {
  const vd = `${SYS}/${installed.version}`;
  const all = [...UP, SYS, `${SYS}/records`, INSTALLER, `${SYS}/records/${installed.version}`, vd, `${vd}/core`, `${vd}/VERSION`, `${vd}/core/scripts/status.mjs`];
  const seen = () => all.map((p) => [p, fs.lstatSync(p).ino, fs.lstatSync(p).size]);
  const before = seen();
  const r = asAccount(STANDARD, TRY_ALL, ...all);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'end\n', r.stderr);
  assert.deepEqual(seen(), before);
});

// A project of the account's own, pinned to the installed version, with that version's hand-over script.
// The argument is one only the version's own status.mjs answers.
const HAND_OVER = `set -eu
/bin/mkdir "$HOME/tea-stand" "$HOME/tea-stand/scripts"
cd "$HOME/tea-stand"
/usr/bin/git init -q -b main
/usr/bin/git config user.name t
/usr/bin/git config user.email t@example.invalid
printf '%s\\n' "wideawake: $1" "core_hash: $2" 'project: alpha-one' 'core_from: system' >wideawake.yaml
/bin/cp "$3" scripts/status
/bin/chmod 755 scripts/status
/usr/bin/git add wideawake.yaml scripts/status
/usr/bin/git commit -q -m first
scripts/status --wwrow`;

row('M5: the account finds the installed version whole, and a hand-over script runs it', () => {
  const vd = `${SYS}/${installed.version}`;
  // The account's own fetched copy goes first, so that only the installed one is there to run.
  mustSudo(['/bin/rm', '-rf', `${home(STANDARD)}/.wideawake`]);
  const code = `import { systemVersion } from '${vd}/core/scripts/lib/install-record.mjs';
console.log(JSON.stringify(systemVersion('${installed.version}').problems));`;
  const found = sudo(['-H', '-u', STANDARD, '/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', `HOME=${home(STANDARD)}`, process.execPath, '--input-type=module', '-e', code]);
  assert.equal(found.status, 0, found.stderr);
  assert.equal(found.stdout, '[]\n', found.stderr);
  const r = asAccount(STANDARD, HAND_OVER, installed.version, installed.hash, `${vd}/core/scripts/handover/status`);
  assert.equal(r.status, 2, r.stderr + r.stdout);
  // The last line: in a new account git may say something of its own first.
  assert.equal(r.stderr.trimEnd().split('\n').at(-1), 'status: unknown argument --wwrow', r.stderr);
});

// The other two scripts the version hands over, for M5's project, which has `status` alone.
const THE_OTHERS = `set -eu
cd "$HOME/tea-stand"
/bin/cp "$1/land" "$1/check" scripts/
/bin/chmod 755 scripts/land scripts/check
/usr/bin/git add scripts/land scripts/check
/usr/bin/git commit -q -m second`;

row('M8: check says the project uses the version, until its account changes a script', () => {
  const v = installed.version;
  const others = asAccount(STANDARD, THE_OTHERS, `${SYS}/${v}/core/scripts/handover`);
  assert.equal(others.status, 0, others.stderr);
  const check = () => sudo([INSTALLER, 'check', `${home(STANDARD)}/tea-stand`], { input: `${STANDARD}\n` });
  const clean = check();
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stdout, `At this moment ${home(STANDARD)}/tea-stand (project alpha-one) uses Wideawake ${v} from the administrator's folder, and its three scripts are that version's.\n`, clean.stderr);
  const changed = asAccount(STANDARD, 'echo "# changed" >>"$HOME/tea-stand/scripts/land"');
  assert.equal(changed.status, 0, changed.stderr);
  const r = check();
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, `The account your sessions run in: \n${MSG(`scripts/land in the folder is not the one Wideawake ${v} hands over`)}\n`);
});

row('M6: Ctrl-C in the copy leaves nothing, and the next run installs', async () => {
  // Enough files that the copy takes a while.
  const s = makeSource(OTHER_VERSION, { bulk: 600 });
  give(STANDARD, s);
  const run = start('/usr/bin/sudo', ['-n', INSTALLER, 'install', s.version, '--node', process.execPath]);
  try {
    run.child.stdin.end(`${STANDARD}\nalpha-one\n${s.hash}\n`);
    await until('twenty copied files', () => {
      assert.ok(!run.ended, `the run ended first: ${run.out}`);
      return sudo(['/usr/bin/find', `${SYS}/.work`, '-path', '*/new/*', '-type', 'f']).stdout.split('\n').length > 20;
    });
    // What a Terminal does on Ctrl-C: the signal goes to the whole group.
    mustSudo(['/bin/kill', '-s', 'INT', '--', `-${run.child.pid}`]);
    const end = await run.done;
    assert.ok(end.status === 130 || end.signal === 'SIGINT', `${end.status} ${end.signal}: ${run.out}`);
  } finally {
    if (!run.ended) sudo(['/bin/kill', '-s', 'KILL', '--', `-${run.child.pid}`]);
  }
  for (const p of [`${SYS}/.work`, `${SYS}/${s.version}`, `${SYS}/records/${s.version}`]) assert.equal(fs.lstatSync(p, { throwIfNoEntry: false }), undefined, p);
  const again = installFor(STANDARD, 'alpha-one', s);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(again.stdout, `Installed Wideawake ${s.version} for alpha-one. Your sessions' account can run it and cannot change it.\n`, again.stderr);
});

// What the account can do with a terminal, asked from a command run through an `as` line.
const TERMINAL_PROBE = `if (: </dev/tty) 2>/dev/null; then echo tty=opens; else echo tty=refused; fi
if (: >/dev/tty) 2>/dev/null; then echo write=opens; else echo write=refused; fi
/usr/bin/find /dev -maxdepth 1 -name 'tty*' -user "$(/usr/bin/id -u)" 2>/dev/null | /usr/bin/sed 's/^/owns=/'
echo end`;
// The line as it stood before the command was given no terminal: plain sudo.
const OLD_AS = 'as() { /usr/bin/sudo -n -H -u "$acct" -- "$@" </dev/null 2>/dev/null; }';

row('M9: a command run as the account has no terminal', (t) => {
  // GitHub's runner has no terminal of its own, so script(1) gives the run one. The program around the
  // line is made here from the installer's own lines, so that only the command differs from a real run.
  const lines = fs.readFileSync(PROGRAM, 'utf8').split('\n');
  const [apart, as] = ['apart=', 'as() '].map((begin) => {
    const found = lines.filter((l) => l.startsWith(begin));
    assert.equal(found.length, 1, begin);
    return found[0];
  });
  const folder = mkTmp('terminal-');
  const probe = (name, asLine) => {
    const file = path.join(folder, name);
    fs.writeFileSync(
      file,
      `set -u\n${apart}\n${asLine}\nacct=$1\nif (: </dev/tty) 2>/dev/null; then echo root=terminal; else echo root=none; fi\nout=$(as /bin/sh -c "$2")\nprintf '%s\\n' "$out"\n`,
    );
    const r = must('/usr/bin/script', ['-q', '/dev/null', '/usr/bin/sudo', '-n', '/bin/sh', '-p', file, STANDARD, TERMINAL_PROBE]);
    // At the end of its input script(1) types end-of-file, which a new terminal echoes as ^D and two backspaces.
    return r.stdout.split('\n').map((l) => l.replace(/^\^D[\b]+/, '').trim()).filter(Boolean);
  };
  assert.deepEqual(probe('shipped', as), ['root=terminal', 'tty=refused', 'write=refused', 'end']);
  // Not asserted: it shows whether the danger was real on this Mac.
  t.diagnostic(`with plain sudo the account got: ${probe('old', OLD_AS).join(' ')}`);
});

// Temporary, on the trial branch alone: what the row above got, since a run on GitHub shows its log to nobody
// without a sign-in. Its lines begin with a word that the workflow's note takes up. It judges nothing, and as a
// row more than the workflow counts it keeps the run red.
row('M9 look: what the row before got, and what there is to see', (t) => {
  const say = (what, got) => t.diagnostic(`fail look ${what}: ${JSON.stringify(got).slice(0, 700)}`);
  const lines = fs.readFileSync(PROGRAM, 'utf8').split('\n');
  const [apart, as] = ['apart=', 'as() '].map((begin) => lines.find((l) => l.startsWith(begin)));
  const file = path.join(mkTmp('look-'), 'probe');
  const probe = (what, asLine, words) => {
    // The probe of the row, and then the terminal itself: whose it is, and whether the account can open it by name.
    fs.writeFileSync(
      file,
      `set -u\n${apart}\n${asLine}\nacct=$1\nif (: </dev/tty) 2>/dev/null; then echo root=terminal; else echo root=none; fi\nout=$(as /bin/sh -c "$2")\nprintf '%s\\n' "$out"\nt=$(/usr/bin/tty)\n/usr/bin/stat -f 'terminal=%N %Su:%Sg %Sp' "$t"\nas /bin/sh -c 'if (: <"$1") 2>/dev/null; then echo byname=opens; else echo byname=refused; fi; if (: >"$1") 2>/dev/null; then echo writename=opens; else echo writename=refused; fi; echo "ps=$(/bin/ps -o tty= -p $$)"' sh "$t"\n`,
    );
    // A minute each, since the lines of a row are told only when it ends.
    const r = go('/usr/bin/perl', ['-e', 'alarm 60; exec @ARGV', ...words, '/usr/bin/sudo', '-n', '/bin/sh', '-p', file, STANDARD, TERMINAL_PROBE]);
    say(what, [r.status, r.signal, r.stdout, r.stderr]);
  };
  const script = ['/usr/bin/script', '-q', '/dev/null'];
  say('versions', [go('/usr/bin/sw_vers', ['-productVersion']).stdout, go('/usr/bin/sudo', ['-V']).stdout.split('\n')[0], process.version]);
  probe('shipped', as, script);
  probe('plain sudo', OLD_AS, script);
  // With an input that does not end before the command does, script(1) types no end-of-file.
  probe('shipped, input open', as, ['/bin/sh', '-c', '/bin/sleep 10 | "$@"', 'sh', ...script]);
});

// Ctrl-C typed at a real terminal while the installer waits for a command of the account's. The command
// is a stand-in given as Node, which the installer starts once as the account: it sleeps, or first stops
// itself. script(1) takes its keys through cat, since it takes no terminal or pipe from Node itself.
async function ctrlC(stand, commandRuns) {
  const run = start('/bin/sh', ['-c', '/bin/cat | /usr/bin/script -q /dev/null /usr/bin/sudo -n "$1" install "$2" --node "$3"', 'sh', INSTALLER, installed.version, stand]);
  try {
    await until('the question', () => {
      assert.ok(!run.ended, run.out);
      return run.out.includes('The account your sessions run in:');
    });
    run.child.stdin.write(`${STANDARD}\n`);
    await until('the command', () => {
      assert.ok(!run.ended, run.out);
      return commandRuns();
    });
    run.child.stdin.write(String.fromCharCode(3));
    await until('the installer to end', () => processes('-f', ROOT_SHELL).length === 0);
    run.child.stdin.end();
    await until('the terminal to close', () => run.ended);
    assert.ok(!run.out.includes(MSG('')), run.out);
    assert.ok(!run.out.includes("The project's id"), run.out);
    // By its words and not by its account: the Mac may run programs of its own for an account.
    assert.deepEqual(processes('-f', `sleep 613|${STANDS}/`), [], 'something of the command is left');
    assert.equal(fs.lstatSync(`${SYS}/.work`, { throwIfNoEntry: false }), undefined);
  } finally {
    if (!run.ended) sudo(['/bin/kill', '-s', 'KILL', '--', `-${run.child.pid}`]);
    sudo(['/usr/bin/pkill', '-KILL', '-u', STANDARD]);
    sudo(['/usr/bin/pkill', '-KILL', '-f', ROOT_SHELL]);
    sudo(['/bin/rm', '-rf', `${SYS}/.work`]);
  }
}

row('M9: Ctrl-C ends the installer and the command, also a command the account has stopped', async () => {
  mustSudo(['/bin/mkdir', '-m', '755', STANDS]);
  const folder = mkTmp('stands-');
  const stand = (name, script) => {
    fs.writeFileSync(path.join(folder, name), script);
    mustSudo(['/usr/bin/install', '-o', 'root', '-g', 'wheel', '-m', '755', path.join(folder, name), `${STANDS}/${name}`]);
    return `${STANDS}/${name}`;
  };
  try {
    const sleeps = stand('sleeps', '#!/bin/sh\nexec /bin/sleep 613\n');
    await ctrlC(sleeps, () => processes('-u', STANDARD, '-f', 'sleep 613').length > 0);
    const stops = stand('stops', '#!/bin/sh\nkill -STOP $$\nexec /bin/sleep 613\n');
    await ctrlC(stops, () => processes('-u', STANDARD, '-f', `${STANDS}/stops`).some((pid) => go('/bin/ps', ['-o', 'state=', '-p', pid]).stdout.startsWith('T')));
  } finally {
    mustSudo(['/bin/rm', '-rf', STANDS]);
  }
});

row('M7: remove, then block 1 again, then /usr/local/lib is put back', () => {
  const v = installed.version;
  const r = sudo([INSTALLER, 'remove', v], { input: `${v}\n` });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `Removed Wideawake ${v}.\n`, r.stderr);
  assert.equal(
    r.stderr,
    `Wideawake ${v} is installed for alpha-one, beta. A project still pinned to it stops working until it is installed again; the installer cannot see which are.\nType ${v} again to take it away: \n`,
  );
  for (const p of [`${SYS}/${v}`, `${SYS}/records/${v}`]) assert.equal(fs.lstatSync(p, { throwIfNoEntry: false }), undefined, p);
  assert.equal(blockOne().stdout, `installer: OK\nInstaller 1 is in place. It replaced installer 1.\n`);
  const { aside } = lib;
  restore();
  assert.equal(fs.lstatSync(SYS, { throwIfNoEntry: false }), undefined);
  assert.equal(fs.lstatSync(ASIDE, { throwIfNoEntry: false }), undefined);
  assert.equal(fs.lstatSync(LIB, { throwIfNoEntry: false }) !== undefined, aside);
});
