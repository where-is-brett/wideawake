// The rows of upgrade-trial.test.mjs about what each run in a trial gets, leaves behind and answers. A file
// of its own, so that the long rows run side by side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cleanup, live } from '../lib/landing.mjs';
import { mkTmp } from './land-kit.mjs';
import { CANNOT, version, project, withEdits, script, trial, passed, refused, names } from './upgrade-trial-kit.mjs';

// ---- the rest of what a run promises ----

test('each run gets PATH, HOME and TMPDIR only, in the trial’s checkout', async () => {
  const v = version();
  const p = project(v);
  const probe = '/usr/bin/env > "$HOME/env.txt"\n/bin/pwd -P > "$HOME/cwd.txt"\necho "usage: check" >&2\nexit 2';
  const tree = withEdits(p.root, p.tree, [['scripts/check', script(p.root, probe)]]);
  process.env.TEA_STAND_EXTRA = 'kettle';
  let r;
  try {
    r = passed(p, await trial(v, p, { tree }), tree);
  } finally {
    delete process.env.TEA_STAND_EXTRA;
  }
  const lines = fs.readFileSync(path.join(v.home, 'env.txt'), 'utf8').split('\n').filter(Boolean);
  const env = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  // sh adds these three itself
  for (const k of ['PWD', 'SHLVL', '_']) delete env[k];
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'PATH', 'TMPDIR']);
  assert.equal(env.PATH, '/usr/bin:/bin');
  assert.equal(env.HOME, v.home);
  const folder = `${r.made[0].path}/`;
  assert.ok(env.TMPDIR.startsWith(folder), env.TMPDIR);
  const cwd = fs.readFileSync(path.join(v.home, 'cwd.txt'), 'utf8').trim();
  assert.ok(cwd.startsWith(folder), cwd);
  assert.equal(env.TMPDIR.startsWith(`${cwd}/`), false, 'TMPDIR is beside the checkout, not in it');
});

test('what a run leaves in its group is stopped before the next run', async (t) => {
  const v = version();
  const p = project(v);
  const leaves = '/bin/sleep 300 >/dev/null 2>&1 &\necho $! > "$HOME/left.pid"\necho "land: refused: nothing to land" >&2\nexit 1';
  const looks = 'if kill -0 "$(/bin/cat "$HOME/left.pid")" 2>/dev/null; then /bin/sleep 1; fi\nif kill -0 "$(/bin/cat "$HOME/left.pid")" 2>/dev/null; then echo "still running" >&2; exit 1; fi\necho "usage: check" >&2\nexit 2';
  const tree = withEdits(p.root, p.tree, [
    ['scripts/land', script(p.root, leaves)],
    ['scripts/check', script(p.root, looks)],
  ]);
  const seen = path.join(v.home, 'left.pid');
  // a sleeper that was not stopped is stopped here: it is this row's own
  t.after(() => {
    if (!fs.existsSync(seen)) return;
    try {
      process.kill(Number(fs.readFileSync(seen, 'utf8')), 'SIGKILL');
    } catch {}
  });
  passed(p, await trial(v, p, { tree }), tree);
  assert.ok(fs.existsSync(seen), 'the sleeper was started');
});

// A signal ends the process before any finally, so the landing's clean-up takes the folder away.
test('the landing’s clean-up removes a trial folder, a read-only folder in it included', () => {
  const dir = mkTmp('left-trial-');
  const locked = path.join(dir, 'tmp', 'copy.x', 'v');
  fs.mkdirSync(locked, { recursive: true });
  fs.writeFileSync(path.join(locked, 'file'), 'x\n');
  fs.chmodSync(locked, 0o500);
  live.trial = dir;
  try {
    cleanup();
    assert.equal(fs.existsSync(dir), false);
    assert.equal(live.trial, null);
  } finally {
    live.trial = null;
    if (fs.existsSync(locked)) fs.chmodSync(locked, 0o700);
  }
});

test('a run that answers wrongly is named by what it printed, else by its exit code', async () => {
  const v = version();
  const p = project(v);
  const answered = async (name, body) => trial(v, p, { tree: withEdits(p.root, p.tree, [[`scripts/${name}`, script(p.root, body)]]) });
  refused(await answered('check', 'exit 7'), `${CANNOT}check: it exited 7`);
  refused(await answered('check', "printf '\\n\\n' >&2\necho 'no usage here'\nexit 2"), `${CANNOT}check: no usage here`);
  refused(await answered('check', "echo 'on stdout'\necho 'on stderr' >&2\nexit 1"), `${CANNOT}check: on stderr`);
  refused(await answered('land', "echo 'land: refused: something else' >&2\nexit 1"), `${CANNOT}land: land: refused: something else`);
  // far more than is kept: not a crash, and the line stays within the bound
  const flood = await answered('check', "/usr/bin/head -c 3000000 /dev/zero | /usr/bin/tr '\\0' a\nexit 1");
  refused(flood, names('check', 'a{100}'));
  assert.ok(flood.problem.length <= `${CANNOT}check: `.length + 300, `${flood.problem.length}`);
});
