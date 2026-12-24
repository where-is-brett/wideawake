// How the root-owned installer reads a version: the two questions about it, the copy made through the
// sessions' account, and the check of that copy. Every row runs a copy of the program on a stand-in Mac
// under $TMPDIR; nothing here is run as root. The sessions can write the source and change it while it
// is read, so most rows are a hostile source.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { PROGRAM, MSG, SESSION, makeMac, makeSource, BASE_FILES, run, adopt, refused, tree } from './root-installer-kit.mjs';
import { mkTmp } from './land-kit.mjs';
import { dirHash, versionDir } from '../lib/version.mjs';

const V = '0.2.0';
// The published address, read from the program: core/ names it in that one line only.
const PAGE = /^PAGE=(.*)$/m.exec(fs.readFileSync(PROGRAM, 'utf8'))?.[1];
const ASKED = 'The account your sessions run in: \n';
const ASKED_ID = `${ASKED}The project's id (project: in its wideawake.yaml): \n`;
const ASKED_HASH = `${ASKED_ID}Open this page yourself and copy the hash of ${V} from it, never from a session or a script:\n${PAGE}/blob/refs/tags/v${V}/CHANGELOG.md\nThe hash: \n`;

const UNFETCHED = `${SESSION} has not fetched ${V}. Ask your session to fetch Wideawake ${V}, then try again`;
const UNREAD = `the fetched copy of ${V} could not be read whole`;
const STRAY = `the fetched copy of ${V} holds a file that does not belong in a version`;
const NO_HASH = 'that is not a whole hash: sha256: and 64 characters';
const MISMATCH = `the fetched copy of ${V} is not the published one, or the hash was not copied whole. Compare the hash with the page again. If it is right, have the session delete its copy and fetch again. If it differs a second time, stop`;
const NO_FORMAT = `Wideawake ${V} does not say which installer it needs`;
const WRONG = `sha256:${'0'.repeat(64)}`;
const MOST = 4194304;

// A made-up Node: the running one's folders may be writable where the tests run.
const NODE = path.join(fs.realpathSync(mkTmp('node-')), 'node');
fs.writeFileSync(NODE, '#!/bin/sh\nexit 0\n');
fs.chmodSync(NODE, 0o755);

// An adopted stand-in Mac whose sessions' home holds `home`. `as` is a shell text read before each
// command the program runs as that account.
function ready({ home, as } = {}) {
  let hooks = {};
  if (as) {
    const file = path.join(mkTmp('hook-'), 'hook');
    fs.writeFileSync(file, `${as}\n`);
    hooks = { as: file };
  }
  const mac = makeMac({ home, listOnly: true, hooks });
  adopt(mac);
  return { mac, before: tree(mac.sys) };
}
const install = (mac, { project = 'alpha-one', typed = WRONG } = {}) =>
  run(mac, ['install', V, '--node', NODE], { input: `${SESSION}\n${project}\n${typed}\n` });
// A refusal of the copy: after all three questions, and with nothing left behind.
function copied(r, line, { mac, before }) {
  refused(r, line, mac, before);
  assert.equal(r.stderr, `${ASKED_HASH}${MSG(line)}\n`);
}
// The same for a version as the sessions hold it, with the hash its own files have unless given one.
function judged(s, line, { typed = s.hash, as } = {}) {
  const on = ready({ home: s.home, as });
  copied(install(on.mac, { typed }), line, on);
}
// A copy that is taken: the version is installed, and what is installed has the hash that was pasted.
// Every entry of the installed folder is a folder of mode 755 or a plain file of 644 or 755.
function taken(s, { on = ready({ home: s.home }), typed = s.hash } = {}) {
  const r = install(on.mac, { typed });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, ASKED_HASH);
  const dir = path.join(on.mac.sys, V);
  assert.equal(dirHash(dir, { scope: true }).hash, typed);
  const entries = tree(dir);
  for (const l of entries) assert.match(l, /^(d755|f644|f755) /);
  return entries.map((l) => l.slice(l.indexOf(' ') + 1));
}
// Shell text read before a command of the program's: before the one that lists, or each that reads.
const atList = (text) => `case \${3-} in *'/usr/bin/find'*) ${text} ;; esac`;
const atRead = (text) => `case \${3-} in 'exec /bin/cat '*) ${text} ;; esac`;
// The list is what `printf` makes of this.
const listed = (text) => atList(`set -- /usr/bin/printf '${text}'`);

describe('a version is read', () => {
  it('H1: no fetched folder, and an empty one', () => {
    const none = ready();
    copied(install(none.mac), UNFETCHED, none);
    const empty = ready();
    fs.mkdirSync(versionDir(empty.mac.home, V), { recursive: true });
    copied(install(empty.mac), UNFETCHED, empty);
  });

  it('H2: 2,001 files', () => {
    const s = makeSource(V, { bulk: 2001 - Object.keys(BASE_FILES).length });
    judged(s, UNREAD);
  });

  it('H2: a file of 4,194,305 bytes', () => {
    judged(makeSource(V, { edit: { 'core/big': 'x'.repeat(MOST + 1) } }), UNREAD);
  });

  it('H2: a file, or a folder, that the account cannot read', () => {
    // The last is the version's own folder.
    for (const [rel, mode] of [['core/pages/block.md', 0o644], ['core/pages', 0o755], ['', 0o755]]) {
      const s = makeSource(V);
      fs.chmodSync(path.join(s.dir, rel), 0o000);
      try {
        judged(s, UNREAD);
      } finally {
        fs.chmodSync(path.join(s.dir, rel), mode);
      }
    }
  });

  it('H3: exactly 2,000 files and one of exactly 4,194,304 bytes are read to the end', () => {
    const s = makeSource(V, { edit: { 'core/big': 'x'.repeat(MOST) }, bulk: 1999 - Object.keys(BASE_FILES).length });
    assert.equal(fs.readdirSync(s.dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length, 2000);
    judged(s, MISMATCH, { typed: WRONG });
  });

  it('H4: a name that does not belong in a version, which is not shown', () => {
    for (const name of ['README', 'core/a b', 'core/a ', `core/a${String.fromCharCode(27)}[2J`, 'core/a\nb', 'versions/x']) {
      // Such a folder has no hash, so any whole one is pasted.
      judged(makeSource(V, { edit: { [name]: 'x\n' } }), STRAY, { typed: WRONG });
    }
  });

  it('H5: a link and a named pipe are left out, and the hash decides', () => {
    const s = makeSource(V);
    fs.symlinkSync('../VERSION', path.join(s.dir, 'core/link'));
    execFileSync('/usr/bin/mkfifo', [path.join(s.dir, 'core/pipe')]);
    const names = taken(s);
    for (const name of ['core/link', 'core/pipe']) assert.ok(!names.includes(name), name);
  });

  it('H6: a file added after the list was made is not copied', () => {
    const s = makeSource(V);
    const on = ready({ home: s.home, as: atRead(`: >'${s.dir}/core/added'`) });
    assert.ok(!taken(s, { on }).includes('core/added'));
    assert.ok(fs.existsSync(path.join(s.dir, 'core/added')));
  });

  it('H8: only the copy counts: its modes, its owner and its access lists are its own', () => {
    // A file that its owner alone may run is run; one that only others may is not.
    const s = makeSource(V, { edit: { 'core/own': { text: 'x\n', mode: 0o700 }, 'core/others': { text: 'x\n', mode: 0o655 } } });
    fs.mkdirSync(path.join(s.home, '.git'));
    const open = [s.dir, path.join(s.dir, 'core'), path.join(s.dir, 'VERSION'), path.join(s.dir, 'core/pages/block.md')];
    for (const p of open) {
      fs.chmodSync(p, fs.statSync(p).mode | 0o222);
      execFileSync('/bin/chmod', ['+a', `everyone allow ${fs.statSync(p).isDirectory() ? 'add_file' : 'write'}`, p]);
    }
    // An entry that only denies stands in nobody's way either.
    const denied = path.join(s.dir, 'core/scripts/lib/a.mjs');
    execFileSync('/bin/chmod', ['+a', 'everyone deny delete', denied]);
    try {
      const on = ready({ home: s.home });
      const names = taken(s, { on });
      const dir = path.join(on.mac.sys, V);
      const mode = (name) => fs.statSync(path.join(dir, name)).mode & 0o7777;
      assert.deepEqual(['core/own', 'core/others', 'core/install/tool', 'VERSION'].map(mode), [0o755, 0o644, 0o755, 0o644]);
      const listing = execFileSync('/usr/bin/find', [dir, '-acl'], { encoding: 'utf8' });
      assert.equal(listing, '', names.join(' '));
    } finally {
      for (const p of [...open, denied]) execFileSync('/bin/chmod', ['-N', p]);
    }
  });

  it('H9: names that start like an option or with a dot, and every mark a name may hold', () => {
    const odd = ['core/-n', 'core/.keep', 'core/a@b+c'];
    const names = taken(makeSource(V, { edit: Object.fromEntries(odd.map((n) => [n, 'x\n'])) }));
    for (const name of odd) assert.ok(names.includes(name), name);
  });

  it('H11: with no installer-format, or one that reads 1, the version is installed', () => {
    taken(makeSource(V));
    taken(makeSource(V, { edit: { 'core/install/installer-format': '1\n' } }));
  });

  it('H6: a file that changes between the list and its reading', () => {
    const s = makeSource(V);
    judged(s, MISMATCH, { as: atRead(`printf 'x' >>'${s.dir}/core/scripts/lib/a.mjs'`) });
  });

  it('H6: a file swapped for a link that never ends, and one that goes away', () => {
    for (const act of [(f) => `/bin/ln -sfn /dev/zero '${f}'`, (f) => `/bin/rm -f '${f}'`]) {
      const s = makeSource(V);
      judged(s, UNREAD, { as: atRead(act(`${s.dir}/core/scripts/lib/a.mjs`)) });
    }
  });

  it('H7: a list that names a way out of the folder is refused before anything is read', () => {
    for (const list of ['644 core/../x\\n', '644 /etc/x\\n', '644 core/x\\000/../../x\\n', '600 core/x\\n', '644 core/\\n', '644 core//x\\n', '644 core/./x\\n']) {
      const s = makeSource(V);
      const note = path.join(mkTmp('read-'), 'read');
      judged(s, STRAY, { as: `${listed(`644 VERSION\\n${list}`)}\n${atRead(`: >'${note}'`)}` });
      assert.equal(fs.existsSync(note), false, list);
    }
  });

  it('H7: two names that differ in case alone do not make the published copy', () => {
    const s = makeSource(V, { edit: { 'core/a': 'x\n' } });
    judged(s, MISMATCH, { as: listed('644 VERSION\\n644 core/A\\n644 core/a\\n') });
  });

  it('H7: a list of names that no folder could hold ends in a line', () => {
    const s = makeSource(V, { edit: { 'core/a': 'x\n' } });
    // The second name needs a folder where the first put a file. Only a made-up list can say that.
    const as = `${listed('644 core/a\\n644 core/a/b\\n')}\n${atRead('set -- /usr/bin/true')}`;
    judged(s, `${V} could not be put in place. Try again`, { as });
  });

  it('H7: a list that ends half way through its only line says one line of its own', () => {
    judged(makeSource(V), MISMATCH, { as: listed('644 VERSION') });
  });

  it('H7: a list longer than 400,000 bytes', () => {
    const as = atList(`set -- /usr/bin/perl -e 'print "644 core/${'x'.repeat(200)}\\n" x 1990'`);
    judged(makeSource(V), UNREAD, { as });
  });
});

describe('the copy is judged', () => {
  it('H10: VERSION does not read the version', () => {
    for (const [text, read] of [['0.2.1\n', '0.2.1'], ['0.2.0', '0.2.0'], ['0.2.0 \n', '0.2.0 ']]) {
      judged(makeSource(V, { edit: { VERSION: text } }), `this is Wideawake ${read}, not ${V}`);
    }
  });

  it('H11: a version that needs a newer installer, and one that does not say', () => {
    const format = (text) => makeSource(V, { edit: { 'core/install/installer-format': text } });
    judged(format('2\n'), `Wideawake ${V} needs installer 2, and this is installer 1. Do block 1 from the guide of the newest release first: ${PAGE}`);
    for (const text of ['01\n', 'x\n', '', '1\n2\n', '1', '1 \n', '0\n']) judged(format(text), NO_FORMAT);
  });

  it('H12: a pasted hash that differs, and what is no whole hash; the worked-out one is never shown', () => {
    const s = makeSource(V);
    const hex = s.hash.slice('sha256:'.length);
    const on = ready({ home: s.home });
    const other = `sha256:${hex.slice(0, -1)}${hex.endsWith('0') ? '1' : '0'}`;
    const none = [`sha256:${hex.slice(0, 32)}`, `sha256:${hex.slice(0, 63)}`, `sha256:${hex.toUpperCase()}`, `sha512:${hex}`, `Hash: ${s.hash}`, hex, `${s.hash}0`, '', `SHA256:${hex}`, `sha256:${hex.slice(0, 63)}g`];
    for (const [typed, line] of [[other, MISMATCH], ...none.map((t) => [t, NO_HASH])]) {
      const r = install(on.mac, { typed });
      copied(r, line, on);
      assert.ok(!(r.stdout + r.stderr).includes(hex), typed);
    }
    // Nothing more comes after the project's id: the hash question gets no answer at all.
    copied(run(on.mac, ['install', V, '--node', NODE], { input: `${SESSION}\nalpha-one\n` }), NO_HASH, on);
  });

  it('H13: what is no project id is refused before the page is named', () => {
    const on = ready();
    for (const project of ['', 'Bad_ID', 'Alpha', 'a'.repeat(21), '-a', 'alpha-one beta']) {
      const r = install(on.mac, { project });
      refused(r, `not a project id: ${project}`, on.mac, on.before);
      assert.equal(r.stderr, `${ASKED_ID}${MSG(`not a project id: ${project}`)}\n`);
    }
  });

  it('H14: the three questions, and the page at the tag of the version', () => {
    assert.match(PAGE, /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/);
    judged(makeSource(V), MISMATCH, { typed: WRONG });
  });
});
