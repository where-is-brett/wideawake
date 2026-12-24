// The root-owned installer's command line, the account the sessions run in, and the path to Node. Every
// row runs a copy of the program on a stand-in Mac under $TMPDIR; nothing here is run as root. A row
// that must get past the Node uses a made-up one or a tool of macOS's own, never the running Node,
// whose folders may be writable where the tests run.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { PROGRAM, MSG, SESSION, FOREIGN, uidOf, makeMac, run, adopt, refused, tree } from './root-installer-kit.mjs';
import { mkTmp } from './land-kit.mjs';

const V = '0.2.0';
const ASKED = 'The account your sessions run in: \n';
const me = process.getuid();
const usage = (sys) => [
  'Installer 1',
  '  sudo /bin/sh -p ./installer adopt',
  `  sudo ${sys}/installer install <version> --node <path>`,
  `  sudo ${sys}/installer remove <version>`,
  `  sudo ${sys}/installer check <project folder>`,
  '',
].join('\n');

const NO_ACCOUNT_NAME = (n) => `not an account name: ${n}`;
const NOT_THEIRS = (n) => `sessions must not run in this account: ${n}. Give them a standard account of their own; the guide says how`;
const ACTS_AS_ROOT = (n) => `${n} can act as root, so it could change anything installed here. Give the sessions a new standard account; the guide says why a new one`;
const NO_NODE = 'no Node was given. Install Node at this login, open a new window and try again';
const NOT_FULL = (p) => `Node: not a full path: ${p}. Type node -p process.execPath and give what it prints after --node`;
const ODD = (p) => `Node: ${p} holds a character the record does not take`;

// An adopted stand-in Mac; `set` changes it before the copy is made.
function ready(options, set) {
  const mac = makeMac(options);
  set?.(mac);
  adopt(mac);
  return { mac, before: tree(mac.sys) };
}
function install(mac, { version = V, node = '/x', input = `${SESSION}\n`, admin } = {}) {
  return run(mac, ['install', version, '--node', node], { input, admin });
}

// A refusal before any question: the line is all there is.
function atOnce(r, line, mac, before) {
  refused(r, line, mac, before);
  assert.equal(r.stderr, `${MSG(line)}\n`);
}
// A refusal after the one question.
function answered(r, line, mac, before) {
  refused(r, line, mac, before);
  assert.equal(r.stderr, `${ASKED}${MSG(line)}\n`);
}
// Past the account and the Node: `install` asks the project's id next, and the input ends there.
function passed(r, mac, before) {
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stderr, `${ASKED}The project's id (project: in its wideawake.yaml): \n${MSG('not a project id: ')}\n`);
  assert.equal(r.stdout, '');
  assert.deepEqual(tree(mac.sys), before);
}

// A shell file the copy's `as` reads first.
function hook(text) {
  const file = path.join(mkTmp('hook-'), 'hook');
  fs.writeFileSync(file, `${text}\n`);
  return file;
}

// A folder of made-up programs, by its physical path.
function made() {
  return fs.realpathSync(mkTmp('nodes-'));
}
function program(file, mode = 0o755) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(file, mode);
  return file;
}

describe('the command line', () => {
  it('U1: --node without its value, given twice, or an unknown option is met with the usage', () => {
    const { mac, before } = ready();
    const lines = [['install', V, '--node'], ['install', V, '--node', '/x', '--node', '/x'], ['install', V, '--x', '/x'], ['install', V, '--node', '/x', '--x'], ['--x']];
    for (const args of lines) {
      const r = run(mac, args);
      assert.equal(r.status, 3, r.stderr);
      assert.equal(r.stderr, usage(mac.sys), args.join(' '));
      assert.deepEqual(tree(mac.sys), before);
    }
  });

  it('U2: a version that is not three numbers is refused before any question', () => {
    const { mac, before } = ready();
    // Four numbers, built from pieces: written out, the export's scan takes them for an address.
    for (const version of ['1.2', 'v0.2.0', `${V}.1`, '0..2', '../0.2.0', '0.2.0-rc1', '']) {
      atOnce(install(mac, { version }), `not a version: ${version}`, mac, before);
      atOnce(run(mac, ['remove', version]), `not a version: ${version}`, mac, before);
    }
  });
});

describe("the sessions' account", () => {
  it('U3: an answer that is no plain account name', () => {
    const { mac, before } = ready();
    for (const name of ['', 'a b', '-x', '4242', 'a/b', "a'b"]) answered(install(mac, { input: `${name}\n` }), NO_ACCOUNT_NAME(name), mac, before);
    answered(install(mac, { input: '' }), NO_ACCOUNT_NAME(''), mac, before);
  });

  it('U4: a name no account has', () => {
    const { mac, before } = ready();
    answered(install(mac, { input: 'no-such-user-xyz\n' }), 'there is no account no-such-user-xyz on this Mac', mac, before);
  });

  it('U5: root, and the account that ran sudo', () => {
    const { mac, before } = ready();
    answered(install(mac, { input: 'root\n' }), NOT_THEIRS('root'), mac, before);
    answered(install(mac, { input: 'daemon\n', admin: uidOf('daemon') }), NOT_THEIRS('daemon'), mac, before);
  });

  it('U6: an account that can act as root', () => {
    const { mac, before } = ready({ canRoot: [SESSION] });
    answered(install(mac), ACTS_AS_ROOT(SESSION), mac, before);
  });

  it('U7: sudo cannot run a command as it, or runs it as another number', () => {
    for (const answer of ['/usr/bin/false', '/bin/echo 1']) {
      const as = hook(`if [ "$1 \${2-}" = '/usr/bin/id -u' ]; then set -- ${answer}; fi`);
      const { mac, before } = ready({ hooks: { as } });
      answered(install(mac), `could not run a command as ${SESSION}`, mac, before);
    }
  });

  const LEVELS = {
    'the second level above': (mac) => mac.up[1],
    'the last level above': (mac) => mac.up[2],
    'the install folder': (mac) => mac.sys,
    records: (mac) => `${mac.sys}/records`,
    'the installer': (mac) => mac.installed,
  };
  for (const [level, at] of Object.entries(LEVELS)) {
    it(`U8: ${level} can be written by the account`, () => {
      const { mac, before } = ready({}, (m) => (m.canWrite = [at(m)]));
      answered(install(mac), `${at(mac)} can be written by ${SESSION}`, mac, before);
    });
  }

  it('U9: a name typed in capitals is taken as the account spells it', () => {
    const root = ready({ canRoot: [SESSION] });
    answered(install(root.mac, { input: 'NOBODY\n' }), ACTS_AS_ROOT(SESSION), root.mac, root.before);
    const write = ready({}, (m) => (m.canWrite = [m.sys]));
    answered(install(write.mac, { input: 'NOBODY\n' }), `${write.mac.sys} can be written by ${SESSION}`, write.mac, write.before);
  });

  it('asks nothing while another run holds the lock', () => {
    const { mac } = ready();
    fs.mkdirSync(path.join(mac.sys, '.work'));
    const line = `another run is going, or one was cut off. If none is going: sudo rm -rf ${mac.sys}/.work`;
    atOnce(install(mac), line, mac, tree(mac.sys));
  });

  it('U10: a byte that could redraw the screen is shown as ?', () => {
    const { mac, before } = ready();
    const esc = String.fromCharCode(27);
    const plain = (r) => assert.match(r.stdout + r.stderr, /^[ -~\n]*$/);
    const account = install(mac, { input: `a${esc}b\n` });
    answered(account, NO_ACCOUNT_NAME('a?b'), mac, before);
    plain(account);
    const version = install(mac, { version: `0.2${esc}.0` });
    atOnce(version, 'not a version: 0.2?.0', mac, before);
    plain(version);
    const node = install(mac, { node: `/made/up/${esc}[2J` });
    atOnce(node, ODD('/made/up/?[2J'), mac, before);
    plain(node);
  });
});

describe('Node', () => {
  it('N1: an empty --node', () => {
    const { mac, before } = ready();
    atOnce(install(mac, { node: '' }), NO_NODE, mac, before);
  });

  it('N2: not a full path', () => {
    const { mac, before } = ready();
    for (const node of ['node', 'alias node=/x', '~/node', '/opt//x', '/opt/./x', '/opt/../x', '/opt/x/', '/opt/x/.', '/opt/x/..']) {
      atOnce(install(mac, { node }), NOT_FULL(node), mac, before);
    }
  });

  it('N3: a character the record does not take, and what is no program', () => {
    const { mac, before } = ready();
    atOnce(install(mac, { node: '/made/up/no%de' }), ODD('/made/up/no%de'), mac, before);
    const dir = made();
    for (const node of [`${dir}/missing`, dir, program(`${dir}/flat`, 0o644)]) answered(install(mac, { node }), `Node: ${node} is not a program`, mac, before);
  });

  it("N4: a relative link of root's own is followed: /usr/bin/bzcmp", (t) => {
    const link = '/usr/bin/bzcmp';
    const st = fs.lstatSync(link, { throwIfNoEntry: false });
    if (!st?.isSymbolicLink() || fs.readlinkSync(link).startsWith('/') || st.uid !== 0) {
      t.skip(`${link} is not a root-owned relative link here`);
      return;
    }
    const seen = path.join(mkTmp('seen-'), 'seen');
    const as = hook(`if [ "\${2-}" = --version ]; then printf '%s\\n' "$*" >> '${seen}'; set -- /usr/bin/true; fi`);
    const { mac, before } = ready({ hooks: { as } });
    passed(install(mac, { node: link }), mac, before);
    assert.equal(fs.readFileSync(seen, 'utf8'), `${link} --version\n`);
  });

  it('N5: a chain owned by someone other than root and the one who ran sudo', { skip: FOREIGN === null }, () => {
    const { mac, before } = ready();
    answered(install(mac, { node: process.execPath, admin: 4242 }), `Node: ${FOREIGN} is not owned by root or you`, mac, before);
  });

  it('N6: a step the account can write, and a step with an allowing entry', () => {
    const dir = made();
    const node = program(`${dir}/bin/node`);
    const written = ready({ listOnly: true, canWrite: [`${dir}/bin`] });
    answered(install(written.mac, { node }), `Node: ${dir}/bin can be written by ${SESSION}`, written.mac, written.before);
    const listed = ready({ listOnly: true });
    execFileSync('/bin/chmod', ['+a', 'everyone allow add_file', `${dir}/bin`]);
    try {
      answered(install(listed.mac, { node }), `Node: ${dir}/bin has an access-list entry that allows`, listed.mac, listed.before);
    } finally {
      execFileSync('/bin/chmod', ['-N', `${dir}/bin`]);
    }
  });

  it('N8: `..` in the target of a link is read after the links before it, as the kernel reads it', () => {
    const dir = made();
    program(`${dir}/node`);
    program(`${dir}/other/node`);
    fs.mkdirSync(`${dir}/other/inner`);
    fs.symlinkSync('other/inner', `${dir}/sub`);
    fs.symlinkSync('sub/../node', `${dir}/start`);
    const node = `${dir}/start`;
    const right = ready({ listOnly: true, canWrite: [`${dir}/other/node`] });
    answered(install(right.mac, { node }), `Node: ${dir}/other/node can be written by ${SESSION}`, right.mac, right.before);
    // The file a reading of the text alone would end at is never asked about.
    const wrong = ready({ listOnly: true, canWrite: [`${dir}/node`] });
    passed(install(wrong.mac, { node }), wrong.mac, wrong.before);
  });

  it('N9: nothing of what it prints on --version reaches the screen', () => {
    const node = program(`${made()}/node`);
    fs.writeFileSync(node, '#!/bin/sh\necho v0.0.0\necho trouble >&2\n');
    const { mac, before } = ready({ listOnly: true });
    passed(install(mac, { node }), mac, before);
  });

  it('the variables perl reads never reach the perl that starts a command', () => {
    const lib = mkTmp('perllib-');
    fs.writeFileSync(path.join(lib, 'POSIX.pm'), 'die "read from PERL5LIB\\n";\n');
    const node = program(`${made()}/node`);
    // The copy's `as` has no perl of its own: the Node is started through the program's `apart`.
    const as = hook('if [ "${2-}" = --version ]; then set -- /usr/bin/perl -MPOSIX=setsid -e "$apart" "$@"; fi');
    const { mac, before } = ready({ listOnly: true, hooks: { as } });
    const args = ['install', V, '--node', node];
    const input = `${SESSION}\n`;
    for (const env of [{ PERL5LIB: lib }, { PERL5OPT: '-Mmade::up' }]) {
      passed(run(mac, args, { input, env }), mac, before);
      // A run that keeps them, as one with the internal marker typed first does, is bitten.
      answered(run(mac, ['--wideawake-clean-env', ...args], { input, env }), `Node: ${SESSION} cannot start ${node}`, mac, before);
    }
  });

  it('N9: the account cannot start it', () => {
    const node = program(`${made()}/node`);
    const as = hook('if [ "${2-}" = --version ]; then set -- /usr/bin/false; fi');
    const { mac, before } = ready({ listOnly: true, hooks: { as } });
    answered(install(mac, { node }), `Node: ${SESSION} cannot start ${node}`, mac, before);
  });
});

// The program's walk, cut out of it, with the two tests of each step answering no unless a row says
// otherwise: what is left is how it follows a path.
describe('N7: the walk follows a path', () => {
  const dir = made();
  program(`${dir}/node`);
  fs.symlinkSync('node', `${dir}/ok`);
  fs.symlinkSync('node\n', `${dir}/nl`);
  for (let i = 1; i <= 17; i++) fs.symlinkSync(i === 17 ? 'node' : `l${i + 1}`, `${dir}/l${i}`);

  const lines = fs.readFileSync(PROGRAM, 'utf8').split('\n');
  // A function of the program, from the line that starts it to the brace that closes it.
  function cut(name) {
    const a = lines.findIndex((l) => l.startsWith(`${name}() {`));
    const b = lines.findIndex((l, i) => i > a && l === '}');
    assert.ok(a >= 0 && b > a, `${name} not found`);
    return lines.slice(a, b + 1).join('\n');
  }
  // The text with the one place that runs a program running something else.
  function swapped(text, from, to) {
    assert.equal(text.split(from).length, 2, `${from} must occur once`);
    return text.replace(from, () => to);
  }

  function walk(p, { acl = 'acl_allows() { return 1; }', root = me, owner } = {}) {
    const own = cut('walk');
    const text = [
      'set -eu',
      lines.find((l) => l.startsWith('nl=$(printf')),
      "no() { printf 'refused:%s\\n' \"$1\"; exit 0; }",
      'can_write() { return 1; }',
      acl,
      `ROOT_UID=${root}; SUDO_UID=${me}`,
      owner ?? '',
      owner ? swapped(own, '/usr/bin/stat -f %u "$next"', 'owner "$next"') : own,
      'walk "$1" Node',
      "printf 'walked\\n'",
    ].join('\n');
    const r = spawnSync('/bin/sh', ['-c', text, 'sh', p], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }

  it('a plain link passes', () => {
    assert.equal(walk(`${dir}/ok`), 'walked');
  });
  it('17 links are too many', () => {
    assert.equal(walk(`${dir}/l1`), `refused:Node: too many links at ${dir}/l17`);
  });
  it('a link whose target ends in a new line could not be read', () => {
    assert.equal(walk(`${dir}/nl`), `refused:Node: ${dir}/nl could not be read`);
  });
  it('the person who ran sudo may own the steps when root is another number', () => {
    assert.equal(walk(`${dir}/ok`, { root: 4242 }), 'walked');
  });
  it('a link is asked for its access list too', () => {
    const acl = 'acl_allows() { case $1 in */ok) return 0 ;; esac; return 1; }';
    assert.equal(walk(`${dir}/ok`, { acl }), `refused:Node: ${dir}/ok has an access-list entry that allows`);
  });
  it('a listing that cannot be read is told with the same start', () => {
    const acl = swapped(cut('acl_allows'), '/bin/ls -lde "$1"', '/usr/bin/false');
    assert.equal(walk(`${dir}/ok`, { acl }), 'refused:Node: / could not be read');
  });
  it('/ itself is asked who owns it', () => {
    const owner = 'owner() { if [ "$1" = / ]; then echo 4242; else /usr/bin/stat -f %u "$1"; fi; }';
    assert.equal(walk(`${dir}/ok`, { owner }), 'refused:Node: / is not owned by root or you');
  });
});
