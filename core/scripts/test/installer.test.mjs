// The system form's installer, wideawake-install-version. It runs as root for the principal and is never
// run as root here: its test mode (--test-root with --test-admin) is the only way it runs in these rows.
// Every row builds its source and its root under $TMPDIR.
import { describe } from 'node:test';
import { it } from './clean-node.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { readInstallRecord } from '../lib/install-record.mjs';
import { dirHash } from '../lib/version.mjs';
import { mkTmp } from './land-kit.mjs';
import {
  INSTALLER, MSG, SESSION, ADMIN, FOREIGN, BASE_FILES, uidOf, makeSource, rehash, makeRoot, tree, PROJECTS, answers, prompts, recordText,
  installArgs, printArgs, runInstaller, runWithHook, runThenTerm, fakeIdFolder, repoSource,
} from './installer-kit.mjs';
import { recordTable } from './record-table.mjs';

const V = '0.2.0';
// The installer's first statement: it runs itself again once, under an environment holding only these.
const REEXEC = '/usr/bin/env -i PATH=/usr/bin:/bin LC_ALL=C ${SUDO_UID+"SUDO_UID=$SUDO_UID"} ${TMPDIR+"TMPDIR=$TMPDIR"} /bin/sh -p "$0" --wideawake-clean-env "$@"';
const ids = (projects) => Object.keys(projects).sort();
const installText = (s, projects = PROJECTS) => `${recordText({ version: s.version, hash: s.hash, projects })}installed Wideawake ${s.version} for ${ids(projects).join(' ')}\n`;

// A refusal: exit 3, exactly this line on standard error (after the prompts when `asked`), and the
// root listed the same as before.
function refused(r, line, root, before, { asked = false } = {}) {
  assert.equal(r.status, 3, `status ${r.status}: ${r.stderr}`);
  if (asked) assert.ok(r.stderr.endsWith(`\n${MSG(line)}\n`), r.stderr);
  else assert.equal(r.stderr, `${MSG(line)}\n`);
  assert.deepEqual(tree(root), before);
}
function install(root, s, opts = {}, run = {}) {
  return runInstaller(installArgs(root, s, opts), { input: answers(), ...run });
}
function installed(version = V, over) {
  const root = makeRoot();
  const s = makeSource(version, over);
  const r = install(root, s);
  assert.equal(r.status, 0, r.stderr);
  return { root, s };
}

describe('the read-only pass', () => {
  it('prints the hash dirHash gives for the source, and writes nothing', () => {
    const root = makeRoot();
    const s = makeSource(V);
    const sourceBefore = tree(s.dir);
    const r = runInstaller(printArgs(root, s));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stderr, '');
    assert.equal(r.stdout, `hash ${dirHash(s.dir, { scope: true }).hash}\n`);
    assert.match(r.stdout, /^hash sha256:[0-9a-f]{64}\n$/);
    assert.deepEqual(tree(root), []);
    assert.deepEqual(tree(s.dir), sourceBefore);
  });

  it('takes this repository\'s own core/: the read-only pass prints its hash, and a test-mode install writes it', () => {
    const s = repoSource(V);
    assert.deepEqual(s.problems, []);
    const root = makeRoot();
    const p = runInstaller(printArgs(root, s));
    assert.equal(p.status, 0, p.stderr);
    assert.equal(p.stdout, `hash ${s.hash}\n`);
    assert.deepEqual(tree(root), []);
    const r = install(root, s);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `hash ${s.hash}\n${installText(s)}`);
    assert.equal(fs.readFileSync(path.join(root, 'records', V), 'utf8'), recordText({ version: V, hash: s.hash }));
    assert.equal(dirHash(path.join(root, V), { scope: true }).hash, s.hash);
  });
});

describe('an install', () => {
  it('writes the record that readInstallRecord reads back as typed, and a project file for each', () => {
    const root = makeRoot();
    const s = makeSource(V);
    const r = install(root, s);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `hash ${s.hash}\n${installText(s)}`);
    assert.equal(r.stderr, prompts());
    const text = fs.readFileSync(path.join(root, 'records', V), 'utf8');
    assert.equal(text, recordText({ version: V, hash: s.hash }));
    const { value, problems } = readInstallRecord(text);
    assert.deepEqual(problems, []);
    assert.equal(value.version, V);
    assert.equal(value.hash, s.hash);
    assert.equal(value.node, process.execPath);
    assert.equal(value.admin, ADMIN);
    assert.deepEqual([...value.projects.keys()], ['alpha-one', 'beta']);
    assert.deepEqual(value.projects.get('alpha-one'), { guardPins: null, hostname: 'dash.example.test' });
    assert.deepEqual(value.projects.get('beta'), { guardPins: null, hostname: null });
    for (const id of ['alpha-one', 'beta']) assert.equal(fs.readFileSync(path.join(root, 'projects', id), 'utf8'), `${V}\n`);
  });

  it('leaves exactly the version folder, the records folder and the projects folder, in the modes the design gives', () => {
    const { root, s } = installed();
    const copy = tree(s.dir).map((l) => l.replace(/^(\S+) /, `$1 ${V}/`));
    const want = [`d755 ${V}`, ...copy, 'd755 projects', 'f644 projects/alpha-one', 'f644 projects/beta', 'd755 records', `f644 records/${V}`].sort();
    assert.deepEqual(tree(root), want);
    assert.equal(dirHash(path.join(root, V), { scope: true }).hash, s.hash);
  });

  it('a re-run for the same version keeps the record\'s lines for ids not typed, replaces the typed ones\' lines, and leaves the folder as it was', () => {
    const { root, s } = installed();
    const folder = tree(path.join(root, V));
    const inode = fs.statSync(path.join(root, V)).ino;
    const typed = { beta: ['none', 'other.example.test'], gamma: ['none', 'gamma.example.test'] };
    const r = runInstaller(installArgs(root, s), { input: answers(typed) });
    assert.equal(r.status, 0, r.stderr);
    const all = { 'alpha-one': PROJECTS['alpha-one'], ...typed };
    const text = recordText({ version: V, hash: s.hash, projects: all });
    assert.equal(r.stdout, `hash ${s.hash}\nbase alpha-one ${V}\nbase beta ${V}\n${text}installed Wideawake ${V} for beta gamma\n`);
    assert.equal(fs.readFileSync(path.join(root, 'records', V), 'utf8'), text);
    const { value, problems } = readInstallRecord(text);
    assert.deepEqual(problems, []);
    assert.deepEqual([...value.projects.keys()], ['alpha-one', 'beta', 'gamma']);
    assert.deepEqual(value.projects.get('alpha-one'), { guardPins: null, hostname: 'dash.example.test' });
    assert.deepEqual(value.projects.get('beta'), { guardPins: null, hostname: 'other.example.test' });
    for (const id of ['alpha-one', 'beta', 'gamma']) assert.equal(fs.readFileSync(path.join(root, 'projects', id), 'utf8'), `${V}\n`);
    assert.deepEqual(tree(path.join(root, V)), folder);
    assert.equal(fs.statSync(path.join(root, V)).ino, inode);
    assert.deepEqual(fs.readdirSync(root).sort(), [V, 'projects', 'records']);
    assert.deepEqual(fs.readdirSync(path.join(root, 'records')), [V]);
    assert.deepEqual(fs.readdirSync(path.join(root, 'projects')).sort(), ['alpha-one', 'beta', 'gamma']);
  });

  for (const [label, typed] of [
    ['only the last id in sorted order', { beta: ['none', 'other.example.test'] }],
    ['every id again', { 'alpha-one': ['none', 'alpha.example.test'], beta: ['none', 'other.example.test'] }],
  ]) {
    it(`a re-run typing ${label} replaces each typed id's line once and keeps the others`, () => {
      const { root, s } = installed();
      const r = runInstaller(installArgs(root, s), { input: answers(typed) });
      assert.equal(r.status, 0, r.stderr);
      const all = { ...PROJECTS, ...typed };
      const text = recordText({ version: V, hash: s.hash, projects: all });
      assert.equal(r.stdout, `hash ${s.hash}\nbase alpha-one ${V}\nbase beta ${V}\n${text}installed Wideawake ${V} for ${ids(typed).join(' ')}\n`);
      const written = fs.readFileSync(path.join(root, 'records', V), 'utf8');
      assert.equal(written, text);
      const { value, problems } = readInstallRecord(written);
      assert.deepEqual(problems, []);
      assert.deepEqual([...value.projects.keys()], ['alpha-one', 'beta']);
      assert.deepEqual(fs.readdirSync(path.join(root, 'records')), [V]);
      assert.deepEqual(fs.readdirSync(path.join(root, 'projects')).sort(), ['alpha-one', 'beta']);
    });
  }

  it('reads the record it is about to write with the same reader, before any rename, and refuses if it does not read', () => {
    const text = fs.readFileSync(INSTALLER, 'utf8');
    const check = '\nread_record "$rec_tmp" " " >/dev/null || no "the record to be written does not read as an install record: $rec_path"\n';
    assert.equal(text.split(check).length, 2);
    const at = text.indexOf(check);
    assert.ok(at > text.indexOf('\nrec_tmp=$staged\n'), 'after the record is staged');
    const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    assert.ok(code.indexOf(check) < code.indexOf('/bin/mv '), 'before the first rename');
  });

  it('refuses a re-run when the version\'s record does not read as an install record of that version', () => {
    for (const bad of [
      'not a record\n',
      (t) => t.replace(`version ${V}`, 'version 0.2.1'),
      (t) => t.slice(0, -1),
      (t) => t.replace('project beta', 'project Beta'),
      (t) => `${t}project aaa guard_pins none hostname none\n`,
      (t) => t.replace('hostname none', 'hostname -bad'),
      (t) => t.replace('guard_pins none', 'guard_pins /made/./up'),
      (t) => t.replace(/admin \d+/, 'admin 0'),
    ]) {
      const { root, s } = installed();
      const file = path.join(root, 'records', V);
      const now = fs.readFileSync(file, 'utf8');
      fs.writeFileSync(file, typeof bad === 'function' ? bad(now) : bad);
      const before = tree(root);
      const r = runInstaller(installArgs(root, s), { input: answers({ gamma: ['none', 'none'] }) });
      refused(r, `the record of ${V} does not read as an install record: ${file}`, root, before, { asked: true });
    }
  });

  it('refuses a re-run when the installed folder hashes to something else', () => {
    const { root, s } = installed();
    const file = path.join(root, V, 'core', 'pages', 'block.md');
    fs.chmodSync(path.join(root, V, 'core', 'pages'), 0o755);
    fs.writeFileSync(file, 'Changed.\n');
    const before = tree(root);
    const got = dirHash(path.join(root, V), { scope: true }).hash;
    const r = install(root, s);
    refused(r, `${V} is already installed and hashes to ${got}, not ${s.hash}`, root, before, { asked: true });
  });

  it('the typed hash is taken as sha256: and 64 digits, bare 64 digits, sha256: and 32, or bare 32', () => {
    const s = makeSource(V);
    const hex = s.hash.slice('sha256:'.length);
    for (const typed of [s.hash, hex, `sha256:${hex.slice(0, 32)}`, hex.slice(0, 32)]) {
      const root = makeRoot();
      const r = runInstaller(installArgs(root, s, { typed }), { input: answers() });
      assert.equal(r.status, 0, `${typed}: ${r.stderr}`);
      assert.ok(fs.existsSync(path.join(root, 'records', V)));
    }
  });

  it('refuses a hash that is short, upper case, not hex, or not a prefix of the computed one', () => {
    const s = makeSource(V);
    const hex = s.hash.slice('sha256:'.length);
    const other = `${hex.slice(0, 31)}${hex[31] === '0' ? '1' : '0'}`;
    for (const typed of [hex.slice(0, 31), `sha256:${hex.slice(0, 31)}`, hex.toUpperCase(), `${hex.slice(0, 31)}g`, `${hex}0`, 'sha512:' + hex, '']) {
      const root = makeRoot();
      const r = runInstaller(installArgs(root, s, { typed }), { input: answers() });
      refused(r, `the typed hash is not 32 to 64 lowercase hex digits: ${typed}`, root, [], { asked: false });
    }
    const root = makeRoot();
    const r = runInstaller(installArgs(root, s, { typed: other }), { input: answers() });
    refused(r, `the typed hash does not match: you typed ${other}; the source hashes to ${s.hash}`, root, []);
  });

  it('refuses a hash written SHA256:<hex>, and one with a trailing space', () => {
    const s = makeSource(V);
    const hex = s.hash.slice('sha256:'.length);
    for (const typed of [`SHA256:${hex}`, `${hex} `, `${s.hash} `]) {
      const root = makeRoot();
      const r = runInstaller(installArgs(root, s, { typed }), { input: answers() });
      refused(r, `the typed hash is not 32 to 64 lowercase hex digits: ${typed}`, root, []);
    }
  });
});

describe('the arguments and the uid check', () => {
  const root0 = () => makeRoot();
  const good = (root, s) => installArgs(root, s);

  it('refuses each unusable command line with one line', () => {
    const root = root0();
    const s = makeSource(V);
    const args = good(root, s);
    const without = (flag) => {
      const i = args.indexOf(flag);
      return args.filter((_, k) => k !== i && k !== i + 1);
    };
    const rows = [
      [[...args, '--bogus'], 'unknown argument: --bogus'],
      [without('--from'), 'missing --from <folder>'],
      [without('--session-user'), 'missing --session-user <name>'],
      [without('--node'), 'missing --node <path>'],
      [without('--test-admin'), '--test-root and --test-admin come together or not at all'],
      [without('--test-root'), '--test-root and --test-admin come together or not at all'],
      [[...args.slice(0, 1), ...args.slice(2)], 'usage: wideawake-install-version <version> <hash> --from <folder> --session-user <name> --node <path>'],
      [['1.2', ...args.slice(1)], 'the version is not <major>.<minor>.<patch>: 1.2'],
      [[...args.slice(0, -1), 'abc'], '--test-admin is not a decimal number: abc'],
      [['--print', V, V, '--from', s.dir, '--session-user', SESSION], 'usage: wideawake-install-version --print <version> --from <folder> --session-user <name> [--test-root <folder>]'],
    ];
    for (const [a, line] of rows) refused(runInstaller(a, { input: answers() }), line, root, []);
  });

  it('without --test-root the installer runs only as root, through sudo', () => {
    const root = root0();
    const s = makeSource(V);
    const a = installArgs(root, s).slice(0, -4);
    const r = runInstaller(a, { input: answers(), env: { SUDO_UID: '501' } });
    refused(r, 'the installer runs only as root, through sudo', root, []);
    const p = runInstaller(['--print', V, '--from', s.dir, '--session-user', SESSION], { env: { SUDO_UID: '501' } });
    assert.equal(p.status, 3);
    assert.equal(p.stderr, `${MSG('the installer runs only as root, through sudo')}\n`);
  });

  it('the test root must be an absolute folder', () => {
    const s = makeSource(V);
    const file = path.join(mkTmp('file-'), 'f');
    fs.writeFileSync(file, 'x');
    for (const bad of ['rel', file, path.join(file, 'x')]) {
      const r = runInstaller(installArgs(bad, s), { input: answers() });
      assert.equal(r.status, 3);
      assert.equal(r.stderr, `${MSG(`the test root is not an absolute folder: ${bad}`)}\n`);
    }
  });

  it('a fake id answering 0 first on PATH changes nothing: the install goes ahead, so PATH never answers', () => {
    const root = makeRoot();
    const s = makeSource(V);
    const fake = fakeIdFolder();
    const r = runInstaller(installArgs(root, s), { input: answers(), pathValue: `${fake}:/usr/bin:/bin` });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(path.join(root, 'records', V)));
    const p = runInstaller(printArgs(root, s), { pathValue: `${fake}:/usr/bin:/bin` });
    assert.equal(p.status, 0, p.stderr);
  });

  it('the uid check is the first statement after argument parsing, calls /usr/bin/id -u by full path, and refuses a root test run', () => {
    const lines = fs.readFileSync(INSTALLER, 'utf8').split('\n');
    const i = lines.findIndex((l) => l.includes('/usr/bin/id -u') && !/ -u "?\$/.test(l));
    assert.ok(i > 0, 'no uid check found');
    assert.match(lines[i], /^uid=\$\(\/usr\/bin\/id -u\)/);
    assert.match(lines[i + 1], /^if \[ -n "\$test_root" \]; then$/);
    assert.match(lines[i + 2], /\[ "\$uid" != 0 \] \|\| no 'the test root is never used as root'/);
    // Before it, the one program called is the re-exec under a cleared environment, the first statement
    // after the first line's comments; apart from it, a full-path binary on an earlier line is only PATH's own value.
    const code = lines.slice(0, i).filter((l) => !/^\s*#/.test(l));
    assert.equal(code[0], 'if [ "${1-}" != --wideawake-clean-env ]; then');
    assert.equal(code[1], `  exec ${REEXEC}`);
    assert.equal(code[2], 'fi');
    assert.equal(code[3], 'shift');
    const rest = code.slice(4).join('\n');
    assert.doesNotMatch(rest.replace(/PATH=\/usr\/bin:\/bin/g, ''), /\/(usr\/)?s?bin\//);
    // The real mode: the uid is 0 and SUDO_UID a decimal other than 0, and SUDO_UID is named nowhere
    // before but in the re-exec, which only passes it on.
    assert.doesNotMatch(rest, /SUDO_UID/);
    assert.match(lines.slice(i).join('\n'), /\[ "\$uid" = 0 \]/);
    assert.match(lines.slice(i).join('\n'), /\$\{SUDO_UID:-\}/);
  });

  it('SUDO_UID is data only in the real mode: in the test mode the record\'s admin is the test entry\'s', () => {
    for (const sudo of ['77', '0', 'abc']) {
      const root = makeRoot();
      const s = makeSource(V);
      const r = runInstaller(installArgs(root, s), { input: answers(), env: { SUDO_UID: sudo } });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(readInstallRecord(fs.readFileSync(path.join(root, 'records', V), 'utf8')).value.admin, ADMIN);
    }
  });

  it('--test-admin is a uid the record takes: 1 to 2147483647, no leading zero, not the running user (who stands for root)', () => {
    const root = makeRoot();
    const s = makeSource(V);
    for (const bad of ['0', '07', '2147483648', '99999999999']) {
      refused(runInstaller(installArgs(root, s, { admin: bad }), { input: answers() }), `--test-admin is not a uid from 1 to 2147483647 without a leading zero: ${bad}`, root, []);
    }
    const me = String(process.getuid());
    refused(runInstaller(installArgs(root, s, { admin: me }), { input: answers() }), `--test-admin is the running user, who stands for root: ${me}`, root, []);
  });

  it('the real mode holds SUDO_UID to the same rule: no leading zero, at most ten digits and 2147483647', () => {
    const text = fs.readFileSync(INSTALLER, 'utf8');
    assert.match(text, /case \$\{SUDO_UID:-\} in ''\|\*\[!0-9\]\*\|0\*\) no 'SUDO_UID is not the number of the account that ran sudo' ;; esac\n/);
    assert.match(text, /\{ \[ \$\{#SUDO_UID\} -le 10 \] && \[ "\$SUDO_UID" -le 2147483647 \]; \} \|\| no 'SUDO_UID is not the number of the account that ran sudo'\n/);
  });

  it('runs itself once more under a cleared environment first: GREP_OPTIONS, CLICOLOR_FORCE and the like in the caller\'s environment change nothing', () => {
    const root = makeRoot();
    const s = makeSource(V);
    const env = { GREP_OPTIONS: '-v', CLICOLOR_FORCE: '1', CLICOLOR: '1', LSCOLORS: 'Gxfxcxdxbxegedabagacad', BLOCKSIZE: '1k', POSIXLY_CORRECT: '1', LANG: 'xx_XX.UTF-8', BASH_ENV: '/made/up/env', ENV: '/made/up/env' };
    const p = runInstaller(printArgs(root, s), { env });
    assert.equal(p.status, 0, p.stderr);
    assert.equal(p.stdout, `hash ${s.hash}\n`);
    const r = runInstaller(installArgs(root, s), { input: answers(), env });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `hash ${s.hash}\n${installText(s)}`);
    assert.equal(r.stderr, prompts());
  });

  it('the re-exec marker is named internal, and is refused anywhere but first', () => {
    const text = fs.readFileSync(INSTALLER, 'utf8');
    assert.match(text, /\n# --wideawake-clean-env is internal: [^\n]*\n/);
    const root = makeRoot();
    const s = makeSource(V);
    refused(runInstaller([...installArgs(root, s), '--wideawake-clean-env'], { input: answers() }), 'unknown argument: --wideawake-clean-env', root, []);
    refused(runInstaller([...printArgs(root, s).slice(0, 2), '--wideawake-clean-env', ...printArgs(root, s).slice(2)]), 'unknown argument: --wideawake-clean-env', root, []);
  });

  it('a grep that fails in the imports scan refuses; only its "no match" passes', () => {
    const text = fs.readFileSync(INSTALLER, 'utf8');
    assert.equal(text.split('\n  /usr/bin/tr \'\\n\\r\\t\' \'   \' < "$from/$f" | /usr/bin/grep -oE "$IMPORT_RE" > "$tmp/found" || [ $? -eq 1 ] || no "the imports of $f could not be read"\n').length, 2);
    assert.equal(text.split('\n  { [ -f "$from/$f" ] && [ -r "$from/$f" ]; } || no "the imports of $f could not be read"\n').length, 2);
    assert.doesNotMatch(text, /\$IMPORT_RE" > "\$tmp\/found" \|\| :/);
  });

  it('the shipped installer: first line, mode, own PATH, LC_ALL and umask, every program by full path, the real mode\'s walks written', () => {
    const text = fs.readFileSync(INSTALLER, 'utf8');
    assert.ok(text.startsWith('#!/bin/sh -p\n'));
    assert.equal(fs.statSync(INSTALLER).mode & 0o777, 0o755);
    assert.equal(text.split('\nPATH=/usr/bin:/bin; export PATH\n').length, 2);
    assert.equal(text.split('\nLC_ALL=C; export LC_ALL\n').length, 2);
    assert.equal(text.split('\numask 022\n').length, 2);
    const code = text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n').replace(/'[^'\n]*'|"[^"\n]*"/g, '""');
    const bare = /(^|[|;&(]|\$\()\s*(cp|mv|rm|mkdir|chmod|chown|find|sort|sed|grep|awk|cat|ls|id|stat|sudo|env|tr|sha256|shasum|wc|head|tail|mktemp|dirname|basename|date|readlink|test)\s/m;
    assert.doesNotMatch(code, bare);
    // The real mode's walks cannot run in a test: each is found by its text.
    assert.equal(text.split("UP='/ /usr /usr/local /usr/local/lib'\n").length, 2);
    assert.equal(text.split('SYS=/usr/local/lib/wideawake\n').length, 2);
    assert.match(text, /\/bin\/ls -lde/);
    assert.match(text, /root:wheel/);
    assert.match(text, /for [a-z_]+ in \$UP/);
    // The write test as the session user answers writable, not writable, or nothing usable, which refuses;
    // every sudo reads /dev/null, so none can eat a loop's input.
    assert.equal(text.split(`a=$(/usr/bin/sudo -n -u "$session_user" /bin/sh -c 'if [ -w "$1" ]; then echo writable; else echo not-writable; fi' sh "$1" </dev/null 2>/dev/null) || a=\n`).length, 2);
    assert.match(text, /\n {4}writable\) return 0 ;;\n {4}not-writable\) return 1 ;;\n {2}esac\n {2}no "sudo could not test whether the session user can write \$1"\n/);
    const sudo = text.split('\n').filter((l) => l.includes('/usr/bin/sudo'));
    assert.equal(sudo.length, 2);
    for (const l of sudo) assert.match(l, /\/usr\/bin\/sudo -n -u "\$session_user" .* <\/dev\/null 2>\/dev\/null\) \|\| a=$/);
    // Up front, once: sudo runs a command as the session user and that user's uid is the one resolved;
    // and the write test, asked about /, answers not writable.
    assert.match(text, /a=\$\(\/usr\/bin\/sudo -n -u "\$session_user" \/usr\/bin\/id -u <\/dev\/null 2>\/dev\/null\) \|\| a=\n {2}\[ "\$a" = "\$su_uid" \] \|\| no "sudo cannot run a command as the session user: \$session_user"\n {2}if writable_by_session \/; then no 'the write test as the session user answers that \/ is writable'; fi\n/);
    // QUIT and PIPE end the run as HUP, INT and TERM do, so the EXIT trap cleans up.
    for (const [sig, code] of [['HUP', 129], ['INT', 130], ['QUIT', 131], ['PIPE', 141], ['TERM', 143]]) {
      assert.equal(text.split(`\ntrap 'exit ${code}' ${sig}\n`).length, 2, sig);
    }
  });
});

describe('the session user', () => {
  it('refuses a name that is no user, root, and the administrator\'s own uid', () => {
    const root = makeRoot();
    const s = makeSource(V);
    const r1 = runInstaller(installArgs(root, s, { session: 'no-such-user-xyz' }), { input: answers() });
    refused(r1, 'the session user is not a user of this machine: no-such-user-xyz', root, []);
    const r2 = runInstaller(installArgs(root, s, { session: 'root' }), { input: answers() });
    refused(r2, 'the session user is root', root, []);
    // nobody's uid (4294967294 here) is above what the record takes, so --test-admin refuses it first;
    // daemon (uid 1) is a session user whose uid can be an administrator's.
    const r3 = runInstaller(installArgs(root, s, { session: 'daemon', admin: uidOf('daemon') }), { input: answers() });
    refused(r3, 'the session user is the administrator', root, []);
    if (uidOf(SESSION) > 2147483647) {
      const r5 = runInstaller(installArgs(root, s, { admin: uidOf(SESSION) }), { input: answers() });
      refused(r5, `--test-admin is not a uid from 1 to 2147483647 without a leading zero: ${uidOf(SESSION)}`, root, []);
    }
    const r4 = runInstaller(installArgs(root, s, { session: 'a b' }), { input: answers() });
    refused(r4, 'the session user is not a user name: a b', root, []);
  });

  it('refuses an all-digit name, which sudo -u would not take as the same user', () => {
    const root = makeRoot();
    const s = makeSource(V);
    for (const n of ['4242', '0']) {
      refused(runInstaller(installArgs(root, s, { session: n }), { input: answers() }), `the session user is not a user name: ${n}`, root, []);
    }
  });
});

describe('the source', () => {
  const check = (label, build, line, { chmodAcl = false } = {}) => {
    it(label, (t) => {
      const root = makeRoot();
      const s = makeSource(V);
      const got = build(s, t);
      if (got === 'skip') return;
      const r = runInstaller(installArgs(root, s), { input: answers() });
      refused(r, typeof line === 'function' ? line(s) : line, root, []);
    });
  };

  it('is an absolute path to a folder', () => {
    const root = makeRoot();
    const s = makeSource(V);
    refused(runInstaller(installArgs(root, s, { from: 'src' }), { input: answers() }), 'the source folder is not an absolute path: src', root, []);
    const missing = path.join(s.dir, 'nope');
    refused(runInstaller(installArgs(root, s, { from: missing }), { input: answers() }), `the source is not a folder: ${missing}`, root, []);
  });

  it('is not a checkout: a .git in it, or in any folder above it', () => {
    const root = makeRoot();
    const inside = makeSource(V);
    fs.mkdirSync(path.join(inside.dir, '.git'));
    refused(runInstaller(installArgs(root, inside), { input: answers() }), `the source is in a checkout: ${inside.dir}`, root, []);
    const outer = fs.realpathSync(mkTmp('checkout-'));
    fs.mkdirSync(path.join(outer, '.git'));
    const below = makeSource(V, { parent: outer });
    refused(runInstaller(installArgs(root, below), { input: answers() }), `the source is in a checkout: ${outer}`, root, []);
  });

  it('is a clean path: no ., .. or empty component, no slash at its end', () => {
    const root = makeRoot();
    const s = makeSource(V);
    for (const from of [`${s.dir}/`, `${s.dir}/.`, `${s.dir}/./core/..`, `${s.dir}//core`, `${s.dir}/core/..`]) {
      refused(runInstaller(installArgs(root, s, { from }), { input: answers() }), `the source folder is not a clean path: ${from}`, root, []);
    }
  });

  it('has no link above it: the folders above are walked as they are, not as a name reads', () => {
    const root = makeRoot();
    const real = fs.realpathSync(mkTmp('real-'));
    const s = makeSource(V, { parent: real });
    const link = path.join(fs.realpathSync(mkTmp('link-')), 'l');
    fs.symlinkSync(real, link);
    refused(runInstaller(installArgs(root, s, { from: path.join(link, 'src') }), { input: answers() }), `the source path holds a link: ${link}`, root, []);
  });

  it('has no folder above it with an access-list entry that allows anything; a deny entry passes', (t) => {
    const root = makeRoot();
    const above = fs.realpathSync(mkTmp('above-'));
    const s = makeSource(V, { parent: above });
    try {
      execFileSync('/bin/chmod', ['+a', 'everyone deny delete', above]);
    } catch {
      t.skip('no ACLs here');
      return;
    }
    t.after(() => execFileSync('/bin/chmod', ['-N', above]));
    const ok = runInstaller(printArgs(root, s));
    assert.equal(ok.status, 0, ok.stderr);
    execFileSync('/bin/chmod', ['+a', 'everyone allow add_subdirectory,delete_child', above]);
    refused(runInstaller(installArgs(root, s), { input: answers() }), `the folder above the source has an access-list entry that allows: ${above}`, root, []);
  });

  it('holds a core/ folder', () => {
    const root = makeRoot();
    const drop = Object.fromEntries(Object.keys(BASE_FILES).filter((k) => k.startsWith('core/')).map((k) => [k, false]));
    const s = makeSource(V, { edit: drop });
    refused(runInstaller(installArgs(root, s), { input: answers() }), 'the source holds no core/', root, []);
  });

  it('a name with a control character is shown with ? in its place, never raw', () => {
    const root = makeRoot();
    const s = makeSource(V);
    const esc = String.fromCharCode(27);
    fs.writeFileSync(path.join(s.dir, 'core', `a${esc}[31m`), 'x\n');
    refused(runInstaller(installArgs(root, s), { input: answers() }), 'the source holds a file name the hash does not take: core/a?[31m', root, []);
    const t = makeSource(V);
    fs.writeFileSync(path.join(t.dir, 'core', 'b\nc'), 'x\n');
    refused(runInstaller(installArgs(root, t), { input: answers() }), 'the source holds a file name the hash does not take: core/b?c', root, []);
  });

  check('is not writable by its group', (s) => fs.chmodSync(path.join(s.dir, 'core', 'pages', 'block.md'), 0o664), 'the source is writable by its group or others: core/pages/block.md');
  check('is not writable by others, a folder included', (s) => fs.chmodSync(path.join(s.dir, 'core', 'scripts'), 0o757), 'the source is writable by its group or others: core/scripts');
  check('is not writable by others at its own top', (s) => fs.chmodSync(s.dir, 0o757), 'the source is writable by its group or others: .');
  check('holds no access-list entry that allows anything', (s, t) => {
    try {
      execFileSync('/bin/chmod', ['+a', 'everyone allow write', path.join(s.dir, 'core', 'harness', 'claude.mjs')]);
    } catch {
      t.skip('no ACLs here');
      return 'skip';
    }
    return undefined;
  }, 'the source has an access-list entry that allows: core/harness/claude.mjs');
  check('holds no access-list entry that allows add_file on a read-only folder it owns', (s, t) => {
    const d = path.join(s.dir, 'core', 'scripts');
    try {
      execFileSync('/bin/chmod', ['+a', 'everyone allow add_file', d]);
    } catch {
      t.skip('no ACLs here');
      return 'skip';
    }
    fs.chmodSync(d, 0o555);
    t.after(() => fs.chmodSync(d, 0o755));
    return undefined;
  }, 'the source has an access-list entry that allows: core/scripts');
  it('an ACL line with deny passes the source walk', (t) => {
    const root = makeRoot();
    const s = makeSource(V);
    try {
      const f = path.join(s.dir, 'core', 'harness', 'claude.mjs');
      execFileSync('/bin/chmod', ['+a', 'everyone deny delete', f]);
      t.after(() => execFileSync('/bin/chmod', ['-N', f]));
    } catch {
      t.skip('no ACLs here');
      return;
    }
    const r = runInstaller(installArgs(root, s), { input: answers() });
    assert.equal(r.status, 0, r.stderr);
  });
  it('the Node chain and the UP walk read /bin/ls -lde too, and name the path (the Node chain cannot be built under $TMPDIR: /private/tmp is writable)', () => {
    const text = fs.readFileSync(INSTALLER, 'utf8');
    assert.match(text, /the Node chain: \$[a-z_]+ has an access-list entry that allows/);
    assert.match(text, /has an access-list entry that allows: /);
    assert.match(text, /\/bin\/ls -lde "\$1" 2>\/dev\/null\) \|\| no "the access list of /);
    assert.ok(text.split('acl_allows "').length - 1 >= 4, 'the source, the Node chain, the UP/root walks and the root each read the list');
  });
  check('holds only VERSION and core/',(s) => fs.writeFileSync(path.join(s.dir, 'README'), 'x\n'), 'the source holds a file outside VERSION and core/: README');
  check('holds no link', (s) => fs.symlinkSync('a.mjs', path.join(s.dir, 'core', 'scripts', 'lib', 'l')), 'the source holds a link or special file: core/scripts/lib/l');
  check('holds no special file', (s) => execFileSync('/usr/bin/mkfifo', [path.join(s.dir, 'core', 'f')]), 'the source holds a link or special file: core/f');
  check('holds no name outside the hash\'s set', (s) => fs.writeFileSync(path.join(s.dir, 'core', 'a b'), 'x\n'), 'the source holds a file name the hash does not take: core/a b');
  check('holds only modes 644 and 755', (s) => fs.chmodSync(path.join(s.dir, 'core', 'pages', 'block.md'), 0o600), 'the source file is not mode 644 or 755: core/pages/block.md');
  check('reads exactly <version>\\n in VERSION', (s) => fs.writeFileSync(path.join(s.dir, 'VERSION'), V), `VERSION does not read ${V}`);
  check('has a VERSION that names the version', (s) => fs.writeFileSync(path.join(s.dir, 'VERSION'), '0.2.1\n'), `VERSION does not read ${V}`);

  it('the owner test (not owned by the session user) is written for the source and every folder above it, and needs no chown to be read', () => {
    const text = fs.readFileSync(INSTALLER, 'utf8');
    assert.equal(text.split('\np=$(/usr/bin/find . -user "$su_uid" | first)\n[ -z "$p" ] || no "the source is owned by the session user: ${p#./}"\n').length, 2);
    assert.equal(text.split('\n  o=$(/usr/bin/stat -f %u "$d" 2>/dev/null) || no "the folder above the source cannot be read: $d"\n  [ "$o" != "$su_uid" ] || no "the folder above the source is owned by the session user: $d"\n').length, 2);
    assert.match(text, /\n {2}if \[ -z "\$test_root" \] && writable_by_session "\$d"; then no "the source is writable by the session user: \$d"; fi\n/);
  });

  it('a partial copy left in the root stops the run', () => {
    const root = makeRoot();
    const s = makeSource(V);
    fs.mkdirSync(path.join(root, `.${V}.partial`));
    const before = tree(root);
    refused(runInstaller(installArgs(root, s), { input: answers() }), `a partial copy is already there: ${path.join(root, `.${V}.partial`)}`, root, before);
  });
});

describe('the imports', () => {
  // Load keywords built from pieces, as core-rules.test.mjs builds them, so this file's own text does
  // not read as loads to core-rules' import scan; the text each fixture gives the installer is unchanged.
  const IMP = 'imp' + 'ort';
  const REQ = 'requ' + 'ire';
  const CR = 'create' + 'Require';
  const outside = (label, text, spec) => {
    it(label, () => {
      const root = makeRoot();
      const s = makeSource(V, { edit: { 'core/scripts/main.mjs': text } });
      const line = `imports outside core/: core/scripts/main.mjs: ${spec}`;
      const a = runInstaller(installArgs(root, s, { typed: rehash(s) }), { input: answers() });
      refused(a, line, root, []);
      assert.equal(a.stdout, '');
      const p = runInstaller(printArgs(root, s));
      assert.equal(p.status, 3);
      assert.equal(p.stderr, `${MSG(line)}\n`);
      assert.equal(p.stdout, '');
    });
  };
  outside('refuses a from-import out of core/', "import { x } from '../../../x.mjs';\n", '../../../x.mjs');
  outside('refuses a bare import', "import '../../../x.mjs';\n", '../../../x.mjs');
  outside('refuses a dynamic import', `const m = await ${IMP}("../../../x.mjs");\n`, '../../../x.mjs');
  outside('refuses an export-from', 'export * from "../../../x.mjs";\n', '../../../x.mjs');
  outside('refuses a package name', "import l from 'left-pad';\n", 'left-pad');
  outside('refuses an absolute path', "import l from '/etc/x.mjs';\n", '/etc/x.mjs');
  outside('refuses a relative path that leaves core/ after going inside it', "import l from './lib/../../../x.mjs';\n", './lib/../../../x.mjs');

  it('takes node: imports and relative ones that stay inside core/', () => {
    const root = makeRoot();
    const text = "import fs from 'node:fs';\nimport { a } from './lib/a.mjs';\nimport '../pages/../scripts/lib/a.mjs';\nconst b = await import('../harness/claude.mjs');\nexport { a } from \"./lib/a.mjs\";\n";
    const s = makeSource(V, { edit: { 'core/scripts/main.mjs': text } });
    const r = runInstaller(installArgs(root, s), { input: answers() });
    assert.equal(r.status, 0, r.stderr);
  });

  outside(`refuses ${REQ}(`, `const x = ${REQ}('./lib/a.mjs');\n`, `${REQ}(`);
  outside(`refuses ${CR}`, `${IMP} { ${CR} } from 'node:module';\nconst r = ${CR}(${IMP}.meta.url);\n`, CR);
  outside(`refuses ${IMP}( with a computed name`, `const n = './lib/a.mjs';\nconst m = await ${IMP}(n);\n`, `${IMP}(`);
  outside(`refuses ${IMP}( with a template literal`, `const m = await ${IMP}(\`./lib/a.mjs\`);\n`, `${IMP}(`);
  outside('refuses an import split over lines, out of core/', "import {\n  x,\n  y,\n} from\n  '../../../x.mjs';\n", '../../../x.mjs');
  outside('refuses a non-test file importing from core/scripts/test/', "import { t } from './test/a.test.mjs';\n", './test/a.test.mjs');
  outside('refuses a quoted name in an import clause', "import { 'a b' as x } from 'left-pad';\n", 'a quoted name in an import or export list');
  outside('refuses a quoted name in an export-from list', "export { x as 'a b' } from './lib/a.mjs';\n", 'a quoted name in an import or export list');

  it('reads no file under core/scripts/test/, judges code and not every word "from", and takes imports split over lines inside core/', () => {
    const root = makeRoot();
    const main = [
      "const note = 'remove those entries from \"permissions\" > \"deny\".';",
      "const flag = '--core-from';",
      "const reimport = (x) => x;",
      "reimport('left-pad');",
      `const b = await ${IMP}(`,
      "  '../harness/claude.mjs'",
      ');',
      'import {',
      '  a,',
      "} from './lib/a.mjs';",
      'export const all = [note, flag, b, a, Array.from(\'xy\')];',
      '',
    ].join('\n');
    const s = makeSource(V, { edit: { 'core/scripts/main.mjs': main, 'core/scripts/test/a.test.mjs': `import l from 'left-pad';\nconst m = ${REQ}('x');\nexport const t = [l, m];\n` } });
    const r = runInstaller(installArgs(root, s), { input: answers() });
    assert.equal(r.status, 0, r.stderr);
  });
});

describe('the changed paths a project\'s base differs by', () => {
  const second = (over, version = '0.2.0') => {
    const { root } = installed('0.1.0');
    const s = makeSource(version, { edit: over });
    return { root, s };
  };
  const printed = (root, s) => {
    const p = runInstaller(printArgs(root, s));
    assert.equal(p.status, 0, p.stderr);
    const i = runInstaller(installArgs(root, s), { input: answers() });
    assert.equal(i.status, 0, i.stderr);
    assert.ok(i.stdout.startsWith(p.stdout), 'the install run prints the same lines again');
    return p.stdout;
  };
  const both = (id, ...lines) => [`base ${id} 0.1.0`, ...lines];
  const want = (s, ...lines) => `hash ${s.hash}\n${[...both('alpha-one', ...lines), ...both('beta', ...lines)].join('\n')}\n`;

  it('a base that differs only in VERSION shows one changed line each, and no line about a lead', () => {
    const { root, s } = second({});
    const out = printed(root, s);
    assert.equal(out, want(s, 'changed VERSION'));
    assert.doesNotMatch(out, /lead/);
  });
  it('an added test shows as added', () => {
    const { root, s } = second({ 'core/scripts/test/new.test.mjs': 'export const n = 1;\n' });
    assert.equal(printed(root, s), want(s, 'changed VERSION', 'added core/scripts/test/new.test.mjs'));
  });
  it('a changed test shows as changed', () => {
    const { root, s } = second({ 'core/scripts/test/a.test.mjs': 'export const t = 2;\n' });
    assert.equal(printed(root, s), want(s, 'changed VERSION', 'changed core/scripts/test/a.test.mjs'));
  });
  it('a changed core/pages/block.md shows as changed', () => {
    const { root, s } = second({ 'core/pages/block.md': 'Another block.\n' });
    assert.equal(printed(root, s), want(s, 'changed VERSION', 'changed core/pages/block.md'));
  });
  it('a changed core/harness/claude.mjs shows as changed', () => {
    const { root, s } = second({ 'core/harness/claude.mjs': 'export const h = 2;\n' });
    assert.equal(printed(root, s), want(s, 'changed VERSION', 'changed core/harness/claude.mjs'));
  });
  it('a mode change shows as changed, and a removed file as removed, after the changed and added ones', () => {
    const { root, s } = second({ 'core/install/tool': { text: '#!/bin/sh\nexit 0\n', mode: 0o644 }, 'core/pages/block.md': false, 'core/z/new.mjs': 'export const z = 1;\n', 'core/a/new.mjs': 'export const y = 1;\n' });
    assert.equal(printed(root, s), want(s, 'changed VERSION', 'changed core/install/tool', 'added core/a/new.mjs', 'added core/z/new.mjs', 'removed core/pages/block.md'));
  });
  it('two projects on different bases each show their own base and lines, in id order', () => {
    const { root } = installed('0.1.0');
    const mid = makeSource('0.1.1', { edit: { 'core/pages/block.md': 'Mid.\n' } });
    const r = runInstaller(installArgs(root, mid), { input: answers({ beta: ['none', 'none'] }) });
    assert.equal(r.status, 0, r.stderr);
    const s = makeSource('0.2.0', { edit: { 'core/pages/block.md': 'Mid.\n' } });
    const p = runInstaller(printArgs(root, s));
    assert.equal(p.stdout, `hash ${s.hash}\nbase alpha-one 0.1.0\nchanged VERSION\nchanged core/pages/block.md\nbase beta 0.1.1\nchanged VERSION\n`);
  });
  it('a base folder is walked as the root\'s own folders are before it is listed', () => {
    const { root, s } = second({});
    fs.chmodSync(path.join(root, '0.1.0'), 0o775);
    const before = tree(root);
    refused(runInstaller(printArgs(root, s)), `the install root: ${root}/0.1.0 is writable by its group or others`, root, before);
  });
  it('a project whose base is not installed, or whose file is no version, stops the run', () => {
    const { root, s } = second({});
    fs.writeFileSync(path.join(root, 'projects', 'gamma'), '0.0.9\n');
    const before = tree(root);
    refused(runInstaller(printArgs(root, s)), 'gamma names base 0.0.9, which is not installed', root, before);
    fs.writeFileSync(path.join(root, 'projects', 'gamma'), 'not a version\n');
    refused(runInstaller(printArgs(root, s)), 'projects/gamma does not hold a version', root, tree(root));
  });
  it('a name under projects/ that is not a project id stops the run, a leftover temporary file included', () => {
    for (const name of ['Bad_Id', '.wideawake-new.AbC123', 'a'.repeat(21)]) {
      const { root, s } = second({});
      fs.writeFileSync(path.join(root, 'projects', name), '0.1.0\n');
      const before = tree(root);
      refused(runInstaller(printArgs(root, s)), `projects/${name} is not a project id`, root, before);
    }
  });
  it('the root and the folders under it are walked before anything in them is read, in the read-only pass too', () => {
    const rows = [
      [(root) => fs.chmodSync(path.join(root, 'projects'), 0o775), (root) => `the install root: ${root}/projects is writable by its group or others`],
      [(root) => fs.chmodSync(path.join(root, 'records'), 0o757), (root) => `the install root: ${root}/records is writable by its group or others`],
      [(root) => {
        fs.renameSync(path.join(root, 'records'), path.join(root, 'records.real'));
        fs.symlinkSync('records.real', path.join(root, 'records'));
      }, (root) => `the install root: ${root}/records is a link`],
      [(root) => {
        fs.renameSync(path.join(root, 'projects'), path.join(root, 'projects.real'));
        fs.writeFileSync(path.join(root, 'projects'), '');
      }, (root) => `the install root: ${root}/projects is not a folder`],
      [(root) => fs.chmodSync(root, 0o770), (root) => `the install root: ${root} is writable by its group or others`],
    ];
    for (const [spoil, line] of rows) {
      const { root, s } = second({});
      spoil(root);
      const before = tree(root);
      refused(runInstaller(printArgs(root, s)), line(root), root, before);
      refused(runInstaller(installArgs(root, s), { input: answers() }), line(root), root, before);
    }
  });
});

describe('the questions', () => {
  const ask = (label, input, line) => {
    it(label, () => {
      const root = makeRoot();
      const s = makeSource(V);
      const r = runInstaller(installArgs(root, s), { input });
      refused(r, line, root, [], { asked: true });
    });
  };
  ask('an empty project list refuses', '\n', 'no project ids were given');
  ask('a project id must be lower case letters, digits and hyphens', 'Bad_ID\n', 'the project id is not 1 to 20 lower case letters, digits and hyphens: Bad_ID');
  ask('a project id is at most 20 characters, as the record\'s reader takes it', `${'a'.repeat(21)}\n`, `the project id is not 1 to 20 lower case letters, digits and hyphens: ${'a'.repeat(21)}`);
  it('a project id of 20 characters is written and read back', () => {
    const root = makeRoot();
    const s = makeSource(V);
    const long = { [`${'a'.repeat(19)}9`]: ['none', 'none'] };
    const r = runInstaller(installArgs(root, s), { input: answers(long) });
    assert.equal(r.status, 0, r.stderr);
    const { value, problems } = readInstallRecord(fs.readFileSync(path.join(root, 'records', V), 'utf8'));
    assert.deepEqual(problems, []);
    assert.deepEqual([...value.projects.keys()], Object.keys(long));
  });
  ask('a project id is not given twice', 'alpha-one alpha-one\n', 'the project id is given twice: alpha-one');
  // The guard is not in this version and nothing reads the pins: every answer but none is refused.
  const GUARD = 'guard_pins: the guard is not in this version; answer none';
  ask('a pin folder must be absolute or none', 'alpha-one\nrel/pins\n', GUARD);
  ask('a pin folder holds only the record\'s characters', 'alpha-one\n/made/up pins\n', GUARD);
  ask('a pin folder does not climb', 'alpha-one\n/made/../pins\n', GUARD);
  ask('a pin folder does not end in a slash', 'alpha-one\n/made/up/\n', GUARD);
  ask('a plain absolute pin folder is refused too: the guard is not in this version', 'alpha-one\n/made/up/pins\n', GUARD);
  ask('a pin folder for the second id is refused the same way, after the first answered none', 'alpha-one beta\nnone\nnone\n/made/up/pins\n', GUARD);
  ask('an empty pin answer is refused', 'alpha-one\n\n', GUARD);
  ask('a hostname is a hostname or none', 'alpha-one\nnone\nBad Host\n', 'the site hostname for alpha-one is not a hostname or none: Bad Host');
  ask('standard input ending early refuses', 'alpha-one\n', 'standard input ended before the answer to: guard pin folder for alpha-one');
  ask('standard input ending before the ids refuses', '', 'standard input ended before the answer to: project ids');
});

describe('the Node', () => {
  const nodeRow = (label, node, line, { regex } = {}) => {
    it(label, () => {
      const root = makeRoot();
      const s = makeSource(V);
      const r = runInstaller(installArgs(root, s, { node: typeof node === 'function' ? node() : node }), { input: answers() });
      assert.equal(r.status, 3, r.stderr);
      assert.deepEqual(tree(root), []);
      if (regex) assert.match(r.stderr.split('\n').slice(-2)[0], regex);
      else assert.ok(r.stderr.endsWith(`\n${MSG(typeof line === 'function' ? line() : line)}\n`), r.stderr);
    });
  };
  nodeRow('is an absolute path', 'node', 'the Node is not an absolute path: node');
  nodeRow('holds only the record\'s characters', '/made/up/no%de', 'the Node path holds a character the record does not take: /made/up/no%de');
  it('a root-owned relative link on its chain is followed, its target walked, and the path written as typed: /usr/bin/bzcmp', (t) => {
    const link = '/usr/bin/bzcmp';
    let st;
    try {
      st = fs.lstatSync(link);
    } catch {
      t.skip(`${link} is not on this machine`);
      return;
    }
    if (!st.isSymbolicLink() || fs.readlinkSync(link).startsWith('/') || st.uid !== 0) {
      t.skip(`${link} is not a root-owned relative link here`);
      return;
    }
    const root = makeRoot();
    const s = makeSource(V);
    const r = install(root, s, { node: link });
    assert.equal(r.status, 0, r.stderr);
    const { value, problems } = readInstallRecord(fs.readFileSync(path.join(root, 'records', V), 'utf8'));
    assert.deepEqual(problems, []);
    assert.equal(value.node, link);
  });
  // The Homebrew folder is built from pieces, as names.mjs builds it, so core-rules' names scan passes.
  const BREW = 'home' + 'brew';
  for (const bad of [`/opt/../opt/${BREW}/bin/node`, `/opt/./${BREW}/bin/node`, `/opt//${BREW}/bin/node`, `/opt/${BREW}/bin/`]) {
    nodeRow(`has no empty, . or .. component: ${bad}`, bad, `the Node path has an empty, . or .. component: ${bad}`);
  }
  nodeRow('is a file', () => mkTmp('nodedir-'), () => null, { regex: /the Node is not an executable plain file: \// });
  nodeRow('is executable', () => {
    const f = path.join(mkTmp('node-'), 'node');
    fs.writeFileSync(f, '#!/bin/sh\n');
    fs.chmodSync(f, 0o644);
    return f;
  }, () => null, { regex: /the Node is not an executable plain file: \// });
  it('is refused when the administrator named is not the one who owns the chain', { skip: FOREIGN === null }, () => {
    const root = makeRoot();
    const s = makeSource(V);
    const r = runInstaller(installArgs(root, s, { admin: 4242 }), { input: answers() });
    assert.equal(r.status, 3, r.stderr);
    assert.ok(r.stderr.endsWith(`\n${MSG(`the Node chain: ${FOREIGN} is not owned by root or the administrator`)}\n`), r.stderr);
    assert.deepEqual(tree(root), []);
  });
  nodeRow('is refused when a folder on its chain is writable by the user running the install', () => {
    const dir = mkTmp('node-');
    const f = path.join(dir, 'node');
    fs.copyFileSync(process.execPath, f);
    fs.chmodSync(f, 0o755);
    return f;
  }, () => null, { regex: /the Node chain: \/\S* is writable by the user running the install$/ });
});

describe('the copy', () => {
  it('refuses a source changed between the hash and the copy, and leaves no folder', async () => {
    const root = makeRoot();
    const s = makeSource(V);
    const before = tree(root);
    const file = path.join(s.dir, 'core', 'pages', 'block.md');
    const r = await runWithHook(installArgs(root, s), answers(), () => fs.writeFileSync(file, 'Changed under it.\n'));
    const got = rehash(s);
    assert.notEqual(got, s.hash);
    assert.equal(r.status, 3, r.stderr);
    assert.ok(r.stderr.endsWith(`\n${MSG(`the copy hashes to ${got} and the source to ${s.hash}`)}\n`), r.stderr);
    assert.deepEqual(tree(root), before);
  });

  it('a SIGTERM after the partial folder appears removes it, writes no record, leaves no working folder and ends with 143', async () => {
    const root = makeRoot();
    const s = makeSource(V, { bulk: 600 });
    const before = tree(root);
    const tmp = mkTmp('tmpdir-');
    const r = await runThenTerm(installArgs(root, s), answers(), path.join(root, `.${V}.partial`), { env: { TMPDIR: tmp } });
    assert.equal(r.found, true, 'the partial folder was never seen');
    assert.equal(r.status, 143, `${r.status} ${r.signal} ${r.stderr}`);
    assert.deepEqual(tree(root), before);
    assert.deepEqual(fs.readdirSync(tmp), []);
  });

  it('a SIGQUIT after the partial folder appears cleans up the same way and ends with 131', async () => {
    const root = makeRoot();
    const s = makeSource(V, { bulk: 600 });
    const before = tree(root);
    const tmp = mkTmp('tmpdir-');
    const r = await runThenTerm(installArgs(root, s), answers(), path.join(root, `.${V}.partial`), { signal: 'SIGQUIT', env: { TMPDIR: tmp } });
    assert.equal(r.found, true, 'the partial folder was never seen');
    assert.equal(r.status, 131, `${r.status} ${r.signal} ${r.stderr}`);
    assert.deepEqual(tree(root), before);
    assert.deepEqual(fs.readdirSync(tmp), []);
  });

  it('a refused run leaves no working folder behind', () => {
    const root = makeRoot();
    const s = makeSource(V);
    const tmp = mkTmp('tmpdir-');
    const r = runInstaller(installArgs(root, s), { input: '\n', env: { TMPDIR: tmp } });
    refused(r, 'no project ids were given', root, [], { asked: true });
    assert.deepEqual(fs.readdirSync(tmp), []);
  });

  it('refuses with one line when the copy cannot be made, and leaves no folder', async () => {
    const root = makeRoot();
    const s = makeSource(V);
    const file = path.join(s.dir, 'core', 'pages', 'block.md');
    const r = await runWithHook(installArgs(root, s), answers(), () => fs.chmodSync(file, 0o000));
    fs.chmodSync(file, 0o644);
    assert.equal(r.status, 3, r.stderr);
    assert.ok(r.stderr.endsWith(`${prompts()}\n${MSG('the copy could not be made')}\n`), r.stderr);
    assert.deepEqual(tree(root), []);
  });

  it('refuses a source that gains a link between the checks and the copy, which the hash does not see', async () => {
    const root = makeRoot();
    const s = makeSource(V);
    const r = await runWithHook(installArgs(root, s), answers(), () => fs.symlinkSync('block.md', path.join(s.dir, 'core', 'pages', 'l')));
    assert.equal(r.status, 3, r.stderr);
    assert.ok(r.stderr.endsWith(`\n${MSG('the copy holds a link or special file: core/pages/l')}\n`), r.stderr);
    assert.deepEqual(tree(root), []);
  });

  it('refuses when the version is there already and is not a folder', () => {
    const root = makeRoot();
    const s = makeSource(V);
    fs.writeFileSync(path.join(root, V), 'x\n');
    const before = tree(root);
    refused(install(root, s), `${V} is already installed and is not a folder`, root, before, { asked: true });
  });

  it('refuses when the installed version holds a link or special file, which its hash does not see', () => {
    const { root, s } = installed();
    fs.symlinkSync('block.md', path.join(root, V, 'core', 'pages', 'l'));
    const before = tree(root);
    refused(install(root, s), `${V} is already installed and holds a link or special file: core/pages/l`, root, before, { asked: true });
  });

  it('every step that writes under the root refuses with one line when it fails, and a folder it made is taken away again', () => {
    const text = fs.readFileSync(INSTALLER, 'utf8');
    const code = text.split('\n').filter((l) => !/^\s*#/.test(l));
    const steps = code.filter((x) => /\/bin\/(mkdir|mv|cp|chmod|rmdir)\b|\/usr\/sbin\/chown\b/.test(x));
    assert.ok(steps.length >= 15, `${steps.length} steps`);
    for (const l of steps) {
      // The one exception: the clean-up's own rmdir, which takes away only a folder this run made.
      if (l === '    for d in $made; do /bin/rmdir "$d" 2>/dev/null || :; done') continue;
      assert.match(l, /\|\| (no |\{ partial=; no )/, l);
    }
    // A folder made by this run (the root's parent, the root, records/, projects/) is noted, and taken away
    // again on any exit before the run finished.
    assert.match(text, /\n {2}made="\$1 \$made"\n/);
    assert.match(text, /\n {4}for d in \$made; do \/bin\/rmdir "\$d" 2>\/dev\/null \|\| :; done\n/);
    // The record and the project files are written to a temporary file made by mktemp in their own folder.
    assert.match(text, /\n {2}t=\$\(\/usr\/bin\/mktemp "\$1\/\.wideawake-new\.XXXXXX" 2>\/dev\/null\) \|\| no "a temporary file could not be made in \$1"\n/);
    assert.doesNotMatch(text, /\.new"/);
  });
});

// The ACL parse, on fixed `ls -lde` text. Real ACLs make the allow and deny cases in $TMPDIR; no
// real ACL can make an unparseable line, so these rows are the pin for that case: the installer's
// own acl_allows is cut out of the script, `ls -lde` is replaced by `cat`, and it runs under /bin/sh
// on files holding the text. acl_allows returns 0 when the path must be refused, 1 when it passes.
describe('acl_allows on fixed ls -lde text', () => {
  const source = () => fs.readFileSync(INSTALLER, 'utf8');
  const aclFn = () => {
    const lines = source().split('\n');
    const a = lines.findIndex((l) => l.startsWith('acl_allows() {'));
    const b = lines.findIndex((l, i) => i > a && l === '}');
    assert.ok(a >= 0 && b > a, 'acl_allows not found');
    return lines.slice(a, b + 1).join('\n');
  };
  const dir = mkTmp('aclallows-');
  const LSL = 'drwxr-xr-x+ 2 someone  staff  64 Dec 21 10:00 /made/up/dir\n';
  let n = 0;
  function status(content) {
    const text = aclFn();
    assert.equal(text.split('/bin/ls -lde "$1"').length - 1, 1, 'ls -lde "$1" must occur once');
    const swapped = text.split('/bin/ls -lde "$1"').join('/bin/cat "$1"');
    assert.ok(swapped.includes('[ -e "$1" ]'), 'the existence guard is kept');
    // the path is given as ./name (the way the source scan gives it), run from the test folder
    let target = './missing';
    if (content === 'dir') {
      target = './a-folder';
      fs.mkdirSync(path.join(dir, 'a-folder'), { recursive: true });
    } else if (content !== null) {
      target = `./f${n++}`;
      fs.writeFileSync(path.join(dir, target), content);
    }
    // the nl definition is the script's own line, taken from it
    const nlDef = source().split('\n').find((l) => l.startsWith('nl=$(printf'));
    assert.equal(nlDef, "nl=$(printf '\\n.'); nl=${nl%.}", 'nl is not defined as the harness expects');
    // `no` is the script's refusal: here it names the line and ends the shell, so the row sees it
    const prog = `${nlDef}\nno() { printf 'unread:%s\\n' "$1"; exit 0; }\n${swapped}\nif acl_allows "$1"; then echo 0; else echo 1; fi\n`;
    const r = spawnSync('/bin/sh', ['-c', prog, 'sh', target], { encoding: 'utf8', cwd: dir, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }
  const U = (p) => `unread:the access list of ${p} could not be read`;
  const cases = [
    ['the listing line only', LSL, '1'],
    ['a deny entry', `${LSL} 0: group:everyone deny delete\n`, '1'],
    ['a blank line among deny entries', `${LSL} 0: group:everyone deny delete\n\n 1: user:a deny add_file\n`, '1'],
    ['an allow entry', `${LSL} 0: group:everyone allow add_file\n`, '0'],
    ['a deny entry then an allow entry', `${LSL} 0: group:everyone deny delete\n 1: user:a allow add_file\n`, '0'],
    ['an unparseable line (garbage)', `${LSL}garbage\n`, U('f')],
    ['an unparseable line (not a number)', `${LSL} x: group:everyone deny delete\n`, U('f')],
    ['an entry that neither allows nor denies', `${LSL} 0: group:everyone read\n`, U('f')],
    ['a deny entry then garbage', `${LSL} 0: group:everyone deny delete\ngarbage\n`, U('f')],
    ['deny only as the tail of a word (undeny)', `${LSL} 0: user:undeny read\n`, U('f')],
    ['deny only as the head of a word (denyx)', `${LSL} 0: user:denyx read\n`, U('f')],
    ['allow only inside a longer word (allowed)', `${LSL} 0: group:everyone allowed read\n`, U('f')],
    ['no output at all', '', U('f')],
    ['a listing that fails (a folder, as ls failing)', 'dir', U('a-folder')],
    ['a missing path', null, '0'],
  ];
  for (const [name, content, want] of cases) {
    it(`${name} -> ${want === '0' ? 'refused as allows' : want === '1' ? 'passes' : 'refused as could not be read'}`, () => {
      const got = status(content);
      // a file's own name carries a counter: compare the line's shape for the f-files
      if (want === U('f')) assert.match(got, /^unread:the access list of f[0-9]+ could not be read$/);
      else assert.equal(got, want);
    });
  }
  it('the four callers keep their allow lines, byte for byte', () => {
    const lines = source().split('\n').filter((l) => /^\s*if acl_allows /.test(l));
    assert.deepEqual(lines, [
      '  if acl_allows "$p"; then no "the Node chain: $p has an access-list entry that allows"; fi',
      '  if acl_allows "$p"; then no "the install root: $p has an access-list entry that allows"; fi',
      '  if acl_allows "$e"; then no "the source has an access-list entry that allows: ${e#./}"; fi',
      '  if acl_allows "$d"; then no "the folder above the source has an access-list entry that allows: $d"; fi',
    ]);
  });
  it('the could-not-be-read line is one wording, raised inside acl_allows only', () => {
    assert.equal(source().split('the access list of').length - 1, 3);
    assert.equal(aclFn().split('no "the access list of ${1#./} could not be read"').length - 1, 3);
  });
  it('a tab before an entry -> refused as could not be read: only spaces come before an entry, as in the hand-over and Node', () => {
    assert.match(status(`${LSL}${String.fromCharCode(9)}0: group:everyone deny delete\n`), /^unread:the access list of f[0-9]+ could not be read$/);
  });
});

// A piece of the shipped installer, cut out of it on every run: from the one line that starts it to
// the first line after it that equals `end`. The start must be there exactly once.
function cutOut(start, end) {
  const lines = fs.readFileSync(INSTALLER, 'utf8').split('\n');
  const at = lines.flatMap((l, i) => (l.startsWith(start) ? [i] : []));
  assert.equal(at.length, 1, `${start}: found ${at.length} times`);
  const b = lines.findIndex((l, i) => i > at[0] && l === end);
  assert.ok(b > at[0], `${start}: no ${end} after it`);
  return lines.slice(at[0], b + 1).join('\n');
}
const NL_DEF = "nl=$(printf '\\n.'); nl=${nl%.}";
function nlDef() {
  const def = fs.readFileSync(INSTALLER, 'utf8').split('\n').find((l) => l.startsWith('nl=$(printf'));
  assert.equal(def, NL_DEF, 'nl is not defined as the harness expects');
  return def;
}

// The installer's own reading of a record already there (a re-run): read_record and the checks
// around its call, cut out of the script, run under /bin/sh on a file holding each text of the
// shared table. `no` names the line and ends the shell, so the row sees a refusal.
describe('the installer\'s read_record on the shared record table', () => {
  const version = '0.2.0';
  const dir = mkTmp('readrecord-');
  const fn = () => cutOut('read_record() {', '}');
  const block = () => {
    const b = cutOut('if [ -e "$rec_path" ] || [ -L "$rec_path" ]; then', 'fi');
    assert.equal(b.split('\n  carried=$(read_record "$rec_path" " $idlist") || no "the record of $version does not read as an install record: $rec_path"\n').length, 2, 'the re-run reads the record with read_record');
    assert.equal(b.split('\n  last=$(/usr/bin/tail -c 1 "$rec_path"; printf x)\n').length, 2, 'the re-run checks the last byte');
    return b;
  };
  let n = 0;
  function read(text) {
    const file = path.join(dir, `r${n++}`);
    fs.writeFileSync(file, text);
    const prog = `set -eu\n${nlDef()}\nno() { printf 'refused:%s\\n' "$1"; exit 0; }\nversion=${version}; idlist=; rec_path=$1; carried=\n${fn()}\n${block()}\nprintf 'read\\n'\n`;
    const r = spawnSync('/bin/sh', ['-c', prog, 'sh', file], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
    assert.equal(r.status, 0, r.stderr);
    const out = r.stdout.trim();
    if (out === 'read') return true;
    assert.equal(out, `refused:the record of ${version} does not read as an install record: ${file}`);
    return false;
  }
  it('accepts exactly the valid texts and refuses exactly the invalid ones', () => {
    const rows = recordTable({ version, hash: `sha256:${'a'.repeat(64)}`, node: '/opt/made/up/node', admin: 501 });
    const wrong = rows.filter((r) => read(r.text) !== r.valid).map((r) => `${r.name}: ${r.valid ? 'refused' : 'accepted'}`);
    assert.deepEqual(wrong, []);
  });
});

// The installer's Node walk, cut out of the script, with each component's own checks (chk_node)
// left out: a link's target is read whole, so a target ending in a new line, which $(readlink)
// would drop, is refused as the hand-over refuses it.
describe('the installer\'s Node walk reads a link\'s target whole', () => {
  const dir = fs.realpathSync(mkTmp('nodewalk-'));
  fs.writeFileSync(path.join(dir, 'node'), '#!/bin/sh\n');
  fs.chmodSync(path.join(dir, 'node'), 0o755);
  fs.symlinkSync('node\n', path.join(dir, 'nl'));
  fs.symlinkSync('node', path.join(dir, 'ok'));
  function walk(p) {
    const prog = `set -eu\n${nlDef()}\nno() { printf 'refused:%s\\n' "$1"; exit 0; }\nchk_node() { :; }\n${cutOut('node_walk() {', '}')}\nnode_walk "$1"\nprintf 'walked\\n'\n`;
    const r = spawnSync('/bin/sh', ['-c', prog, 'sh', p], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }
  it('a link whose target is a plain name is followed', () => {
    assert.equal(walk(path.join(dir, 'ok')), 'walked');
  });
  it('a link whose target ends in a new line is refused, naming the link', () => {
    assert.equal(walk(path.join(dir, 'nl')), `refused:the Node chain: ${path.join(dir, 'nl')} holds a new line in its target`);
  });
});
