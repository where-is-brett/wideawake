// The ground the root-owned installer stands on: `adopt`, the check of each level, and the reading of
// an access list. Every row runs a copy of the program on a stand-in Mac under $TMPDIR.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { PROGRAM, MSG, ADMIN, makeMac, testCopy, run, adopt, refused, tree } from './root-installer-kit.mjs';
import { mkTmp } from './land-kit.mjs';

const source = () => fs.readFileSync(PROGRAM, 'utf8');
const BARE = ['d755 records', 'f755 installer'];
const STUCK = 'the installer could not be put in place. What was there before is still there. Try again';
const running = (mac) => `another run is going, or one was cut off. If none is going: sudo rm -rf ${mac.sys}/.work`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listing = (dir) => (fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? tree(dir) : []);

// The person's own copy, in a folder of theirs.
function personCopy(mac, name = 'person-installer', text = testCopy(mac)) {
  const file = path.join(mac.base, name);
  fs.writeFileSync(file, text);
  return file;
}
const again = (mac) => run(mac, ['adopt'], { program: personCopy(mac) });

// The line and nothing beside it: no program's own complaint reaches the screen.
function only(r, line, mac, before) {
  refused(r, line, mac, before);
  assert.equal(r.stderr, `${MSG(line)}\n`);
}

describe('adopt', () => {
  it('A1: puts the installer and records in place under a bare ground', () => {
    const mac = makeMac();
    const r = adopt(mac);
    assert.equal(r.stdout, `Installer 1 is in place: ${mac.sys}/installer\n`);
    assert.equal(r.stderr, '');
    assert.deepEqual(tree(mac.sys), BARE);
    assert.equal(fs.readFileSync(mac.installed, 'utf8'), testCopy(mac));
  });

  it('A2: makes the last level above the folder when only that one is missing', () => {
    const mac = makeMac();
    fs.rmdirSync(mac.up[2]);
    adopt(mac);
    assert.equal(fs.statSync(mac.up[2]).mode & 0o7777, 0o755);
    assert.deepEqual(tree(mac.sys), BARE);
  });

  it('A2: refuses when the last two levels are missing, and makes neither', () => {
    const mac = makeMac();
    fs.rmdirSync(mac.up[2]);
    fs.rmdirSync(mac.up[1]);
    only(again(mac), `${mac.up[1]} could not be read`, mac, []);
    assert.equal(fs.existsSync(mac.up[1]), false);
  });

  it('A3: says which installer it replaced', () => {
    const mac = makeMac();
    adopt(mac);
    const replaced = (old, was) => {
      fs.writeFileSync(mac.installed, old);
      const r = adopt(mac);
      assert.equal(r.stdout, `Installer 1 is in place. It replaced ${was}.\n`);
      assert.equal(r.stderr, '');
      assert.equal(fs.readFileSync(mac.installed, 'utf8'), testCopy(mac));
      assert.deepEqual(tree(mac.sys), BARE);
    };
    replaced(testCopy(mac), 'installer 1');
    replaced(testCopy(mac).replace(/^INSTALLER=1$/m, 'INSTALLER=2'), 'installer 2');
    replaced('#!/bin/sh\n', 'an unknown installer');
  });

  it('A4: leaves a version, a record and an old projects folder as they are', () => {
    const mac = makeMac();
    adopt(mac);
    const files = { '0.2.0/core/a.mjs': 'export const a = 1;\n', 'records/0.2.0': 'a record\n', 'projects/alpha-one': '0.2.0\n' };
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(mac.sys, rel)), { recursive: true });
      fs.writeFileSync(path.join(mac.sys, rel), text);
    }
    const before = tree(mac.sys);
    adopt(mac);
    assert.deepEqual(tree(mac.sys), before);
    for (const [rel, text] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(mac.sys, rel), 'utf8'), text);
  });

  it('A5: refuses while .work is there, and leaves it', () => {
    const mac = makeMac();
    adopt(mac);
    const lock = path.join(mac.sys, '.work');
    fs.mkdirSync(path.join(lock, 'other'), { recursive: true });
    fs.writeFileSync(path.join(lock, 'other', 'f'), 'x');
    only(again(mac), running(mac), mac, tree(mac.sys));
    fs.rmSync(lock, { recursive: true });
    fs.writeFileSync(lock, 'x');
    only(again(mac), running(mac), mac, tree(mac.sys));
  });

  it('A6: says so when .work cannot be made for another reason', () => {
    const mac = makeMac();
    adopt(mac);
    const before = tree(mac.sys);
    fs.chmodSync(mac.sys, 0o555);
    try {
      only(again(mac), `${mac.sys}/.work could not be made`, mac, before);
    } finally {
      fs.chmodSync(mac.sys, 0o755);
    }
  });

  it('A7: calls nothing a hook can stand in for, and every step of its own ends in the one line', () => {
    const lines = source().split('\n');
    const a = lines.indexOf('adopt() {');
    const b = lines.findIndex((l, i) => i > a && l === '}');
    assert.ok(a >= 0 && b > a, 'adopt not found');
    const body = lines.slice(a + 1, b).filter((l) => !/^\s*#/.test(l));
    assert.doesNotMatch(body.join('\n'), /\b(as|can_write|can_root|ground|acct)\b(?=[\s=])/);
    const steps = body.filter((l) => /\/bin\/(mkdir|chmod|cp|mv|cmp)\b/.test(l));
    for (const program of ['/bin/mkdir', '/bin/cp', '/bin/chmod', '/usr/bin/cmp', '/bin/mv']) assert.ok(steps.some((l) => l.includes(program)), program);
    for (const l of steps) assert.ok(l.endsWith('|| unplaced'), l);
    assert.deepEqual(lines.filter((l) => l.includes(STUCK)), [`unplaced() { no '${STUCK}'; }`]);
  });

  it('A8: a signal or a kill at any moment leaves the old installer or the new one, whole', async () => {
    const mac = makeMac();
    adopt(mac);
    const old = fs.readFileSync(mac.installed, 'utf8');
    const next = old.replace(/^INSTALLER=1$/m, 'INSTALLER=2');
    const copy = personCopy(mac, 'next-installer', next);
    const reset = () => fs.writeFileSync(mac.installed, old);
    const t0 = Date.now();
    const whole = run(mac, ['adopt'], { program: copy });
    assert.equal(whole.status, 0, whole.stderr);
    const took = Date.now() - t0;
    let cutByTerm = 0;
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      for (let i = 0; i < 20; i++) {
        reset();
        const child = spawn('/bin/sh', ['-p', copy, 'adopt'], { cwd: mac.base, env: { PATH: '/usr/bin:/bin', SUDO_UID: String(ADMIN) }, stdio: 'pipe' });
        child.stdout.resume();
        child.stderr.resume();
        // As a shell tells it: a run that a signal ended before its trap was set has 128 and its number.
        const done = new Promise((resolve) => child.on('close', (code, by) => resolve(code ?? 128 + os.constants.signals[by])));
        // From at once to past the end of a whole run, so the moments fall all through it.
        await sleep((took * 1.5 * i) / 19);
        child.kill(signal);
        const status = await done;
        const at = `${signal}, moment ${i}`;
        assert.ok([old, next].includes(fs.readFileSync(mac.installed, 'utf8')), at);
        if (signal === 'SIGTERM' && status !== 0) {
          assert.equal(status, 143, at);
          cutByTerm++;
          // The run takes away what it made. At most the lock itself stays, empty, when the signal fell
          // before the run had noted it.
          assert.deepEqual(tree(mac.sys).filter((l) => l !== 'd700 .work'), BARE, at);
        }
        let r = run(mac, ['adopt'], { program: copy });
        if (r.status !== 0) {
          assert.equal(r.stderr, `${MSG(running(mac))}\n`, at);
          fs.rmSync(path.join(mac.sys, '.work'), { recursive: true });
          r = run(mac, ['adopt'], { program: copy });
        }
        assert.equal(r.status, 0, `${at}: ${r.stderr}`);
        assert.equal(fs.readFileSync(mac.installed, 'utf8'), next, at);
        assert.deepEqual(tree(mac.sys), BARE, at);
      }
    }
    assert.ok(cutByTerm > 0, 'no run was cut off by SIGTERM');
  });

  it('A9: says so when the installer in place cannot be replaced, and changes nothing', () => {
    const mac = makeMac();
    adopt(mac);
    const before = tree(mac.sys);
    const was = fs.readFileSync(mac.installed, 'utf8');
    acl('+a', 'everyone deny delete', mac.installed);
    try {
      const next = personCopy(mac, 'next-installer', testCopy(mac).replace(/^INSTALLER=1$/m, 'INSTALLER=2'));
      only(run(mac, ['adopt'], { program: next }), STUCK, mac, before);
      assert.equal(fs.readFileSync(mac.installed, 'utf8'), was);
    } finally {
      acl('-N', mac.installed);
    }
  });
});

const acl = (...args) => execFileSync('/bin/chmod', args);

// One level made wrong, and the line that says how.
const FAULTS = {
  'a link': (p) => {
    fs.renameSync(p, `${p}.real`);
    fs.symlinkSync(`${p}.real`, p);
    return `${p} is a link`;
  },
  'the wrong kind': (p) => {
    const folder = fs.statSync(p).isDirectory();
    fs.renameSync(p, `${p}.real`);
    if (folder) fs.writeFileSync(p, 'x');
    else fs.mkdirSync(p);
    return `${p} is not ${folder ? 'a folder' : 'a plain file'}`;
  },
  'mode 775': (p) => {
    fs.chmodSync(p, 0o775);
    return `${p} can be written by its group or others`;
  },
  'mode 757': (p) => {
    fs.chmodSync(p, 0o757);
    return `${p} can be written by its group or others`;
  },
  'an allowing entry': (p) => {
    acl('+a', `everyone allow ${fs.statSync(p).isDirectory() ? 'add_file' : 'write'}`, p);
    return `${p} has an access-list entry that allows`;
  },
};
const LEVELS = {
  'the second level above': (mac) => mac.up[1],
  'the last level above': (mac) => mac.up[2],
  'the install folder': (mac) => mac.sys,
  records: (mac) => `${mac.sys}/records`,
  'the installer': (mac) => mac.installed,
};
const INSTALLED_COMMANDS = [['install', '0.2.0', '--node', '/x'], ['remove', '0.2.0'], ['check', '/x']];

describe('the levels of the ground', () => {
  for (const [level, at] of Object.entries(LEVELS)) {
    for (const [fault, make] of Object.entries(FAULTS)) {
      it(`L1: ${level} made ${fault}`, () => {
        const mac = makeMac();
        adopt(mac);
        const line = make(at(mac));
        const before = listing(mac.sys);
        only(again(mac), line, mac, before);
        // Where the installer is no file at its path any more, there is no installed copy to run.
        if (!(fs.existsSync(mac.installed) && fs.statSync(mac.installed).isFile())) return;
        for (const args of INSTALLED_COMMANDS) only(run(mac, args), line, mac, before);
      });
    }
  }

  it('L2: a level that number 0 owns is not root\'s when another number stands for root', () => {
    const mac = makeMac();
    adopt(mac);
    const above = { ...mac, up: ['/', ...mac.up] };
    fs.writeFileSync(mac.installed, testCopy(above));
    const before = tree(mac.sys);
    only(again(above), '/ is not owned by root', mac, before);
    for (const args of INSTALLED_COMMANDS) only(run(mac, args), '/ is not owned by root', mac, before);
  });

  it('L3: a level with a deny entry passes', () => {
    const mac = makeMac();
    adopt(mac);
    const levels = [mac.up[2], mac.sys, `${mac.sys}/records`, mac.installed];
    try {
      for (const p of levels) acl('+a', 'everyone deny delete', p);
      // `install` goes on past both readings of the levels, so its end is the refusal of a made-up Node.
      const past = run(mac, ['install', '0.2.0', '--node', '/x'], { input: 'nobody\n' });
      assert.equal(past.status, 3);
      assert.equal(past.stderr, `The account your sessions run in: \n${MSG('Node: /x is not a program')}\n`);
      const r3 = run(mac, ['remove', '0.2.0']);
      assert.equal(r3.status, 3);
      assert.equal(r3.stderr, `${MSG('0.2.0 is not installed')}\n`);
      // An entry that denies delete also stops the installer being replaced, so `adopt` is asked
      // about the folders only.
      acl('-N', mac.installed);
      const r = again(mac);
      assert.equal(r.status, 0, r.stderr);
    } finally {
      for (const p of levels) acl('-N', p);
    }
  });
});

// The parse, on fixed `ls -lde` text. Real access lists make the allow and deny cases; none can make a
// line that does not parse, so these rows are the pin for that: the program's own acl_allows is cut out
// of it, `ls -lde` is replaced by `cat`, and it runs under /bin/sh on files holding the text.
// acl_allows returns 0 when the path must be refused, 1 when it passes.
describe('acl_allows on fixed ls -lde text', () => {
  const dir = mkTmp('aclallows-');
  const LSL = 'drwxr-xr-x+ 2 someone  staff  64 Dec 21 10:00 /made/up/dir\n';
  let n = 0;
  function status(content) {
    const lines = source().split('\n');
    const a = lines.findIndex((l) => l.startsWith('acl_allows() {'));
    const b = lines.findIndex((l, i) => i > a && l === '}');
    assert.ok(a >= 0 && b > a, 'acl_allows not found');
    const text = lines.slice(a, b + 1).join('\n');
    assert.equal(text.split('/bin/ls -lde "$1"').length - 1, 1, 'ls -lde "$1" must occur once');
    const swapped = text.split('/bin/ls -lde "$1"').join('/bin/cat "$1"');
    assert.ok(swapped.includes('[ -e "$1" ]'), 'the existence guard is kept');
    let target = 'missing';
    if (content === 'dir') {
      target = 'a-folder';
      fs.mkdirSync(path.join(dir, target), { recursive: true });
    } else if (content !== null) {
      target = `f${n++}`;
      fs.writeFileSync(path.join(dir, target), content);
    }
    const nlDef = lines.find((l) => l.startsWith('nl=$(printf'));
    assert.equal(nlDef, "nl=$(printf '\\n.'); nl=${nl%.}", 'nl is not defined as the harness expects');
    // `no` is the program's refusal: here it names the line and ends the shell, so the row sees it.
    const prog = `${nlDef}\nno() { printf 'unread:%s\\n' "$1"; exit 0; }\n${swapped}\nif acl_allows "$1"; then echo 0; else echo 1; fi\n`;
    const r = spawnSync('/bin/sh', ['-c', prog, 'sh', target], { encoding: 'utf8', cwd: dir, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
    assert.equal(r.status, 0, r.stderr);
    return { got: r.stdout.trim(), target };
  }
  const cases = [
    ['the listing line only', LSL, '1'],
    ['a deny entry', `${LSL} 0: group:everyone deny delete\n`, '1'],
    ['a blank line among deny entries', `${LSL} 0: group:everyone deny delete\n\n 1: user:a deny add_file\n`, '1'],
    ['an allow entry', `${LSL} 0: group:everyone allow add_file\n`, '0'],
    ['a deny entry then an allow entry', `${LSL} 0: group:everyone deny delete\n 1: user:a allow add_file\n`, '0'],
    ['an unparseable line (garbage)', `${LSL}garbage\n`, 'unread'],
    ['an unparseable line (not a number)', `${LSL} x: group:everyone deny delete\n`, 'unread'],
    ['an entry that neither allows nor denies', `${LSL} 0: group:everyone read\n`, 'unread'],
    ['a deny entry then garbage', `${LSL} 0: group:everyone deny delete\ngarbage\n`, 'unread'],
    ['deny only as the tail of a word (undeny)', `${LSL} 0: user:undeny read\n`, 'unread'],
    ['deny only as the head of a word (denyx)', `${LSL} 0: user:denyx read\n`, 'unread'],
    ['allow only inside a longer word (allowed)', `${LSL} 0: group:everyone allowed read\n`, 'unread'],
    ['no output at all', '', 'unread'],
    ['a listing that fails (a folder, as ls failing)', 'dir', 'unread'],
    ['a missing path', null, '0'],
    ['a tab before an entry: only spaces come before one', `${LSL}\t0: group:everyone deny delete\n`, 'unread'],
  ];
  const named = { 0: 'refused as allows', 1: 'passes', unread: 'refused as could not be read' };
  for (const [name, content, want] of cases) {
    it(`K1: ${name} -> ${named[want]}`, () => {
      const { got, target } = status(content);
      assert.equal(got, want === 'unread' ? `unread:${target} could not be read` : want);
    });
  }
});
