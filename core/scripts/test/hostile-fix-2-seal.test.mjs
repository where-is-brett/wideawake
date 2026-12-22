// Main's copy of the check is sealed against what the landing itself wrote.
// Each file's baseline is taken from the landing's own descriptor, before it closes, and the seal taken
// after the folders are read-only must equal that baseline and main's blobs. A process present while the
// copy was being written (a leftover of an earlier landing) cannot map a file writable, swap or add a
// file, or replace a folder in the window before the seal without being refused, naming the path.
//
// The window is reached through the one test seam `beforeSeal(base)`, passed to `extractMainCheck` the
// way `lsTree` and `tamper` are passed to the writers: no landing-level path reaches it, so these rows
// call `extractMainCheck` directly with a repository tree as `c`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { mkTmp, KIT_FORMAT } from './land-kit.mjs';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { extractMainCheck } from '../lib/landing.mjs';
import { sealDiff, sealOf } from '../lib/seal.mjs';

const gitText = (cwd, input, ...args) => execFileSync('git', args, { cwd, input, encoding: 'utf8', env: cleanEnvCarryingNothing() }).trim();
// Trees made with plumbing only. `files` maps a path to { mode, content } (content a string or Buffer).
function plumbTree(files) {
  const root = mkTmp('seal-plumb-');
  gitText(root, undefined, 'init', '-q', `--object-format=${KIT_FORMAT}`);
  const nested = {};
  for (const [p, e] of Object.entries(files)) {
    const parts = p.split('/');
    let at = nested;
    for (const part of parts.slice(0, -1)) at = at[part] ??= {};
    at[parts.at(-1)] = e;
  }
  const build = (node) => {
    const lines = Object.entries(node).map(([name, e]) => {
      if (e.mode === undefined) return `040000 tree ${build(e)}\t${name}`;
      return `${e.mode} blob ${gitText(root, e.content, 'hash-object', '-w', '--stdin')}\t${name}`;
    });
    return gitText(root, `${lines.join('\n')}\n`, 'mktree', '--missing');
  };
  return { root, tree: build(nested) };
}
const CHECK_FILE = { mode: '100755', content: '#!/bin/sh\nexit 0\n' };
const HELPER_FILE = { mode: '100644', content: 'echo ok\n' };
const FILES = { 'scripts/check': CHECK_FILE, 'scripts/helper.sh': HELPER_FILE };

function unlock(p) {
  try {
    fs.chmodSync(p, 0o700);
    for (const n of fs.readdirSync(p)) if (fs.lstatSync(path.join(p, n)).isDirectory()) unlock(path.join(p, n));
  } catch {}
}
// Runs extractMainCheck on `files` with `beforeSeal`, cleans the copy up, and returns what it returned
// (or throws what it threw).
function extract(files, beforeSeal) {
  const { root, tree } = plumbTree(files);
  const temps = [];
  try {
    return extractMainCheck({ root, head: tree }, 'scripts/check', 'scripts', temps, { beforeSeal });
  } finally {
    for (const t of temps) {
      unlock(t);
      try {
        fs.rmSync(t, { recursive: true, force: true });
      } catch {}
    }
  }
}
const refusedAs = (p) => (e) => e.message === `refused: main's own copy of the check changed while it ran: ${p}`;
// a folder made writable for an edit of its entries, then read-only again
const withWritable = (dir, f) => {
  fs.chmodSync(dir, 0o700);
  try {
    f();
  } finally {
    fs.chmodSync(dir, 0o500);
  }
};
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const waitFile = (f, what) => {
  for (let i = 0; i < 1200; i++) {
    if (fs.existsSync(f)) return;
    nap(50);
  }
  throw new Error(`timed out waiting for ${what}`);
};

test('a writer present before the landing maps a file writable in the window before the seal, and is refused naming it', (t) => {
  const d = mkTmp('seal-marks-');
  const m = (n) => path.join(d, n);
  const writerSrc = path.join(d, 'writer.py');
  fs.writeFileSync(
    writerSrc,
    [
      'import mmap, os, sys, time',
      'd = sys.argv[1]',
      'def mark(n):',
      "    open(os.path.join(d, n), 'w').close()",
      'def wait(n):',
      '    for _ in range(600):',
      '        if os.path.exists(os.path.join(d, n)):',
      '            return',
      '        time.sleep(0.05)',
      '    sys.exit(3)',
      "wait('go')",
      "target = open(os.path.join(d, 'go')).read()",
      'os.chmod(target, 0o600)',
      'fd = os.open(target, os.O_RDWR)',
      'size = os.fstat(fd).st_size',
      'm = mmap.mmap(fd, size)',
      'os.chmod(target, 0o400)',
      "mark('mapped')",
      "wait('write')",
      'orig = bytes(m[:])',
      "m[:] = b'#' * size",
      'm.flush()',
      "mark('wrote')",
      "wait('back')",
      'm[:] = orig',
      'm.flush()',
      "mark('done')",
      '',
    ].join('\n'),
  );
  // started before the landing writes anything, as a prior landing's leftover would be
  const w = spawn('python3', ['-I', writerSrc, d], { detached: true, stdio: 'ignore' });
  w.unref();
  t.after(() => {
    try {
      process.kill(w.pid);
    } catch {}
  });
  try {
    assert.throws(
      () =>
        extract(FILES, (base) => {
          fs.writeFileSync(m('go.tmp'), path.join(base, 'scripts/helper.sh'));
          fs.renameSync(m('go.tmp'), m('go'));
          waitFile(m('mapped'), 'the writer to map the helper');
        }),
      refusedAs('scripts/helper.sh'),
    );
  } finally {
    // the writer's later write, while main's check would run, and its put-back
    fs.writeFileSync(m('write'), '');
    fs.writeFileSync(m('back'), '');
  }
});

test('a chmod and chmod back with no write, in the window, is refused naming the file (the baseline is the descriptor ctime)', () => {
  assert.throws(
    () =>
      extract(FILES, (base) => {
        const f = path.join(base, 'scripts/helper.sh');
        fs.chmodSync(f, 0o600);
        fs.chmodSync(f, 0o400);
      }),
    refusedAs('scripts/helper.sh'),
  );
});

test('a file main lacks, added in the window, is refused naming it', () => {
  assert.throws(
    () =>
      extract(FILES, (base) => {
        withWritable(path.join(base, 'scripts'), () => fs.writeFileSync(path.join(base, 'scripts/extra.sh'), 'echo extra\n', { mode: 0o400 }));
      }),
    refusedAs('scripts/extra.sh'),
  );
});

test('a file swapped in the window (unlinked and made again with other bytes) is refused naming it', () => {
  assert.throws(
    () =>
      extract(FILES, (base) => {
        const f = path.join(base, 'scripts/helper.sh');
        withWritable(path.join(base, 'scripts'), () => {
          fs.unlinkSync(f);
          fs.writeFileSync(f, 'echo swapped\n', { mode: 0o400 });
        });
      }),
    refusedAs('scripts/helper.sh'),
  );
});

test('a folder replaced in the window (renamed away and made again) is refused', () => {
  const files = { ...FILES, 'scripts/sub/x': { mode: '100644', content: 'x\n' } };
  assert.throws(
    () =>
      extract(files, (base) => {
        withWritable(path.join(base, 'scripts'), () => {
          fs.renameSync(path.join(base, 'scripts/sub'), path.join(base, 'scripts/sub.old'));
          fs.mkdirSync(path.join(base, 'scripts/sub'), { mode: 0o500 });
        });
      }),
    (e) => /^refused: main's own copy of the check changed while it ran: scripts(\/sub(\.old|\/x)?)?$/.test(e.message),
  );
});

test('a link whose target bytes are not UTF-8 is copied with exactly those bytes, and the landing goes on', () => {
  const bytes = Buffer.from([0x68, 0x65, 0xff, 0xfe, 0x2e, 0x73, 0x68]);
  const files = { ...FILES, 'scripts/l': { mode: '120000', content: bytes } };
  let got = null;
  const r = extract(files, (base) => {
    got = fs.readlinkSync(path.join(base, 'scripts/l'), { encoding: 'buffer' });
  });
  assert.ok(r.file.endsWith('scripts/check'), 'the landing went on');
  assert.deepEqual(got, bytes, 'the link holds the blob bytes as they are');
});

test('with nothing done in the window the copy is sealed as written, and a later change is still seen by the later comparison', () => {
  const { root, tree } = plumbTree(FILES);
  const temps = [];
  try {
    const main = extractMainCheck({ root, head: tree }, 'scripts/check', 'scripts', temps, { beforeSeal: () => {} });
    assert.equal(sealDiff(main.seal, sealOf(main.base, main.names)), null);
    fs.chmodSync(path.join(main.base, 'scripts/helper.sh'), 0o600);
    assert.equal(sealDiff(main.seal, sealOf(main.base, main.names)), 'scripts/helper.sh');
  } finally {
    for (const t of temps) {
      unlock(t);
      fs.rmSync(t, { recursive: true, force: true });
    }
  }
});
