// `remove`: what the root-owned installer says it is about to take, what it takes, and what it leaves
// when it cannot or is stopped. Every row runs a copy of the program on a stand-in Mac under $TMPDIR;
// nothing here is run as root.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { MSG, ADMIN, makeMac, makeSource, recordText, run, adopt, install, start, refused, tree } from './root-installer-kit.mjs';
import { mkTmp } from './land-kit.mjs';
import { dirHash } from '../lib/version.mjs';

const V = '0.2.0';

const NAMED = (ids) => `Wideawake ${V} is installed for ${ids}. A project still pinned to it stops working until it is installed again; the installer cannot see which are.`;
const UNNAMED = `Wideawake ${V} is there, but no record says for which projects.`;
const ASKED = `Type ${V} again to take it away: \n`;
const REMOVED = `Removed Wideawake ${V}.\n`;
const ABSENT = `${V} is not installed`;
const STUCK = `${V} could not be taken away, and nothing has changed`;
const LEFTOVER = `${V} no longer works, but its folder is still there: run remove again`;
const RUNNING = (mac) => `another run is going, or one was cut off. If none is going: sudo rm -rf ${mac.sys}/.work`;

// A made-up Node: the running one's folders may be writable where the tests run.
const NODE = path.join(fs.realpathSync(mkTmp('node-')), 'node');
fs.writeFileSync(NODE, '#!/bin/sh\nexit 0\n');
fs.chmodSync(NODE, 0o755);

const vd = (mac, v = V) => `${mac.sys}/${v}`;
const rec = (mac, v = V) => `${mac.sys}/records/${v}`;
const there = (p) => fs.lstatSync(p, { throwIfNoEntry: false }) !== undefined;
const remove = (mac, input = `${V}\n`) => run(mac, ['remove', V], { input });

function empty() {
  const mac = makeMac({ listOnly: true });
  adopt(mac);
  return mac;
}
// A Mac with the version installed for each of the projects.
function holding(projects = ['alpha-one']) {
  const s = makeSource(V);
  const mac = makeMac({ home: s.home, listOnly: true });
  adopt(mac);
  for (const project of projects) assert.equal(install(mac, s, { node: NODE, project }).status, 0);
  return { mac, s };
}
// The install folder's listing without what a version's removal takes.
const without = (list) => list.filter((l) => !new RegExp(` (records/)?${V.replaceAll('.', '\\.')}(/|$)`).test(l));

// The version is taken away: the line, the question, and nothing of it left.
function gone(mac, line) {
  const rest = without(tree(mac.sys));
  const r = remove(mac);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, `${line}\n${ASKED}`);
  assert.equal(r.stdout, REMOVED);
  assert.deepEqual(tree(mac.sys), rest);
}
// A refusal after the question.
function said(r, line, about = NAMED('alpha-one')) {
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, `${about}\n${ASKED}${MSG(line)}\n`);
}

// Waits, a minute at most, until `seen` says so.
async function until(seen, what) {
  const t0 = Date.now();
  while (!seen()) {
    assert.ok(Date.now() - t0 < 60_000, `never ${what}`);
    await sleep(1);
  }
}

// A signal to a whole group, as a Terminal's Ctrl-C reaches it; false when nothing of the group is left.
function toGroup(child, signal) {
  try {
    return process.kill(-child.pid, signal);
  } catch (e) {
    // macOS answers EPERM, not ESRCH, for a group whose processes have ended and are not yet collected.
    if (e.code !== 'ESRCH' && e.code !== 'EPERM') throw e;
    return false;
  }
}

// A `remove`, its question answered, of a version given files enough that it is still deleting them
// when a signal comes. It leads a group of its own.
const FILES = 5000;
function deleting(mac) {
  fs.mkdirSync(`${vd(mac)}/core/data`);
  for (let i = 0; i < FILES; i++) fs.writeFileSync(`${vd(mac)}/core/data/f${i}`, '');
  const env = { PATH: '/usr/bin:/bin', TMPDIR: process.env.TMPDIR ?? '/tmp', SUDO_UID: String(ADMIN) };
  const child = spawn('/bin/sh', ['-p', mac.installed, 'remove', V], { cwd: mac.base, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
  child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
  const done = new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr })));
  child.stdin.end(`${V}\n`);
  return { child, done };
}

describe('a version is taken away', () => {
  it('R1: two projects are named, and the other version and the installer stay', () => {
    const { mac, s } = holding(['beta', 'alpha-one']);
    const other = makeSource('0.3.0', { home: s.home });
    assert.equal(install(mac, other, { node: NODE }).status, 0);
    const before = tree(mac.sys);
    assert.notDeepEqual(without(before), before);
    gone(mac, NAMED('alpha-one, beta'));
    for (const p of [vd(mac, '0.3.0'), rec(mac, '0.3.0'), mac.installed]) assert.ok(there(p), p);
    assert.ok(!there(vd(mac)) && !there(rec(mac)) && !there(`${mac.sys}/.work`));
  });

  it('R2: anything but the version again takes nothing away', () => {
    const { mac } = holding();
    const before = tree(mac.sys);
    for (const input of ['yes\n', `v${V}\n`, '0.3.0\n', `${V}.\n`, '\n', '']) {
      const r = remove(mac, input);
      refused(r, 'not removed', mac, before);
      said(r, 'not removed');
    }
  });

  // What stands at a path the program must not follow, and what it leads to.
  const elsewhere = (mac) => `${mac.base}/elsewhere`;
  const record = (mac) => recordText({ version: V, hash: `sha256:${'a'.repeat(64)}`, node: NODE, admin: ADMIN });
  const linked = (mac) => {
    fs.renameSync(vd(mac), elsewhere(mac));
    fs.symlinkSync(elsewhere(mac), vd(mac));
  };
  const HALVES = {
    'a folder alone': [(mac) => fs.rmSync(rec(mac)), UNNAMED],
    'a record alone': [(mac) => fs.rmSync(vd(mac), { recursive: true }), NAMED('alpha-one')],
    'a record that does not read': [(mac) => fs.writeFileSync(rec(mac), 'not a record\n'), UNNAMED],
    'a record that cannot be opened': [(mac) => fs.chmodSync(rec(mac), 0o000), UNNAMED],
    // Its own project line would still give a name to whoever took the lines without reading the record.
    'a good record with one bad line added': [(mac) => fs.appendFileSync(rec(mac), 'project zz made-up\n'), UNNAMED],
    'a link that leads nowhere where the record is': [
      (mac) => {
        fs.rmSync(rec(mac));
        fs.symlinkSync(elsewhere(mac), rec(mac));
      },
      UNNAMED,
    ],
    'a link that leads nowhere where the version is, and no record': [
      (mac) => {
        fs.rmSync(rec(mac));
        fs.rmSync(vd(mac), { recursive: true });
        fs.symlinkSync(elsewhere(mac), vd(mac));
      },
      UNNAMED,
    ],
    'a record that is a folder': [
      (mac) => {
        fs.rmSync(rec(mac));
        fs.mkdirSync(`${rec(mac)}/inner`, { recursive: true });
      },
      UNNAMED,
    ],
    'a record that is a link to a good text': [
      (mac) => {
        fs.rmSync(rec(mac));
        fs.writeFileSync(elsewhere(mac), record(mac));
        fs.symlinkSync(elsewhere(mac), rec(mac));
      },
      UNNAMED,
    ],
    'a link where the version is, and no record': [
      (mac) => {
        fs.rmSync(rec(mac));
        linked(mac);
      },
      UNNAMED,
    ],
    'a file where the version is, and no record': [
      (mac) => {
        fs.rmSync(rec(mac));
        fs.rmSync(vd(mac), { recursive: true });
        fs.writeFileSync(vd(mac), 'x\n');
      },
      UNNAMED,
    ],
    'a link where the version is, and a good record': [linked, NAMED('alpha-one')],
  };
  const held = (p) => {
    if (!there(p)) return null;
    return fs.statSync(p).isDirectory() ? tree(p) : fs.readFileSync(p, 'utf8');
  };
  for (const [name, [spoil, line]] of Object.entries(HALVES)) {
    it(`R3: ${name} is taken away, and nothing a link leads to`, () => {
      const { mac } = holding();
      spoil(mac);
      const target = held(elsewhere(mac));
      gone(mac, line);
      assert.deepEqual(held(elsewhere(mac)), target);
    });
  }

  it('R4: with neither folder nor record it is not installed, and nothing is asked', () => {
    const mac = empty();
    const before = tree(mac.sys);
    const r = remove(mac);
    refused(r, ABSENT, mac, before);
    assert.equal(r.stderr, `${MSG(ABSENT)}\n`);
  });

  it('R5: a folder that cannot be deleted is left without its record, and the next run ends the work', () => {
    const { mac } = holding();
    const stuck = `${vd(mac)}/core/pages`;
    fs.chmodSync(stuck, 0o555);
    try {
      said(remove(mac), LEFTOVER);
      assert.ok(!there(rec(mac)) && there(`${stuck}/block.md`) && !there(`${mac.sys}/.work`));
    } finally {
      fs.chmodSync(stuck, 0o755);
    }
    gone(mac, UNNAMED);
  });

  // How many of the added files are still there.
  const left = (mac) => {
    try {
      return fs.readdirSync(`${vd(mac)}/core/data`).length;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return 0;
    }
  };

  // The kill comes once the deleting has begun. The whole group is killed: what deletes is a child, and
  // would go on alone. The folder is looked at only when nothing of the group is left.
  it('R6: SIGKILL while the folder is being deleted leaves what the next run takes', async () => {
    const { mac } = holding();
    const r = deleting(mac);
    try {
      await until(() => left(mac) < FILES, 'deleting');
    } finally {
      toGroup(r.child, 'SIGKILL');
    }
    await r.done;
    await until(() => !toGroup(r.child, 0), 'all gone');
    assert.ok(!there(rec(mac)) && there(vd(mac)), 'the run had ended');
    const first = remove(mac);
    assert.equal(first.status, 3, first.stderr);
    assert.equal(first.stderr, `${MSG(RUNNING(mac))}\n`);
    fs.rmSync(`${mac.sys}/.work`, { recursive: true });
    gone(mac, UNNAMED);
  });

  // A yes is carried through: a stop between the record and the folder would end without a word on a
  // version that no longer works.
  for (const signal of ['SIGHUP', 'SIGINT', 'SIGQUIT', 'SIGTERM']) {
    it(`R9: ${signal} once the record is gone does not stop the removal`, async () => {
      const { mac } = holding();
      const r = deleting(mac);
      try {
        await until(() => !there(rec(mac)), 'taken');
        toGroup(r.child, signal);
        assert.ok(there(vd(mac)), 'the run had ended');
        const got = await Promise.race([r.done, sleep(60_000, { status: 'still running' }, { ref: false })]);
        assert.deepEqual([got.status, got.signal, got.stdout], [0, null, REMOVED], got.stderr);
        assert.ok(!there(vd(mac)) && !there(rec(mac)) && !there(`${mac.sys}/.work`));
      } finally {
        toGroup(r.child, 'SIGKILL');
      }
    });
  }

  // With no record at the question nothing later needs the run's own folder, so it is asked for: without
  // it another run may have installed the version meanwhile.
  it('R10: a run whose lock was deleted by hand takes nothing, though the next run has installed', async () => {
    const { mac, s } = holding();
    fs.rmSync(rec(mac));
    const first = start(mac, ['remove', V]);
    try {
      await until(() => first.seen().includes(`Type ${V} again`), 'asked');
      fs.rmSync(`${mac.sys}/.work`, { recursive: true });
      const second = install(mac, s, { node: NODE });
      assert.equal(second.status, 0, second.stderr);
      const before = tree(mac.sys);
      first.child.stdin.end(`${V}\n`);
      said(await first.done, STUCK, UNNAMED);
      assert.deepEqual(tree(mac.sys), before);
      assert.equal(dirHash(vd(mac), { scope: true }).hash, s.hash);
    } finally {
      first.child.kill('SIGKILL');
    }
  });

  it('R7: a version taken away can be installed again', () => {
    const { mac, s } = holding();
    gone(mac, NAMED('alpha-one'));
    const r = install(mac, s, { node: NODE });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, `Installed Wideawake ${V} for alpha-one. Your sessions' account can run it and cannot change it.\n`);
  });

  // A record that is a folder, too: taken apart from inside it would be changed and still be there.
  it('R8: a record that cannot be taken leaves everything as it was', () => {
    for (const folder of [false, true]) {
      const { mac } = holding();
      if (folder) {
        fs.rmSync(rec(mac));
        fs.mkdirSync(`${rec(mac)}/inner`, { recursive: true });
      }
      const records = `${mac.sys}/records`;
      fs.chmodSync(records, 0o555);
      try {
        const before = tree(mac.sys);
        const r = remove(mac);
        refused(r, STUCK, mac, before);
        said(r, STUCK, folder ? UNNAMED : NAMED('alpha-one'));
      } finally {
        fs.chmodSync(records, 0o755);
      }
    }
  });
});
