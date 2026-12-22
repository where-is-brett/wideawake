// The hand-over scripts refuse a recorded Node that lies inside the project folder (by its path or its physical path).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { dirHash, versionDir, NODE_RECORD } from '../lib/version.mjs';
import { makeRepo, writeTree } from './version-kit.mjs';
import { FIXTURE_YAML } from './fixture.mjs';
import { fetchLine as fetchHint } from '../lib/fetch-hint.mjs';

const HANDOVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'handover');
const ENTRIES = ['status', 'land', 'check'];
const script = (entry) => path.join(HANDOVER, entry);
const REAL_NODE = fs.realpathSync(process.execPath);

const stub = (entry) =>
  `process.stdout.write(JSON.stringify({ entry: ${JSON.stringify(entry)}, argv: process.argv.slice(2) }));\n`;

const TREE = {
  'core/scripts/status.mjs': stub('status'),
  'core/scripts/land.mjs': stub('land'),
  'core/scripts/check.mjs': stub('check'),
  'core/pages/method.md': 'How the tea stand keeps its books.\n',
};

function tmp(label) {
  return fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), `hnode-${label}-`));
}

function yamlFor(version, hash) {
  return FIXTURE_YAML.replace(/^wideawake: .*$/m, `wideawake: ${version}`).replace(/^core_hash: .*$/m, `core_hash: ${hash}`);
}

function setup(entry, version = '0.1.0') {
  const home = tmp('home');
  const tmpdir = tmp('tmpdir');
  const project = tmp('project');
  const vdir = versionDir(home, version);
  writeTree(vdir, TREE);
  const rec = path.join(home, NODE_RECORD);
  fs.writeFileSync(rec, REAL_NODE + '\n');
  makeRepo(project, {
    'wideawake.yaml': yamlFor(version, dirHash(vdir).hash),
    [`scripts/${entry}`]: { text: fs.readFileSync(script(entry), 'utf8'), mode: 0o755 },
  });
  const copyInto = (dir) => {
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, 'node');
    fs.copyFileSync(process.execPath, dest);
    fs.chmodSync(dest, 0o755);
    return dest;
  };
  const run = (top = project) =>
    spawnSync(path.join(top, 'scripts', entry), ['--x'], {
      cwd: top,
      env: { HOME: home, TMPDIR: tmpdir, PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
      timeout: 60_000,
    });
  const record = (p) => fs.writeFileSync(rec, `${p}\n`);
  return { home, tmpdir, project, rec, copyInto, run, record, version };
}

function refusedInside(r, t, recorded) {
  assert.equal(r.status, 3, `exit ${r.status}, stderr ${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, `Wideawake: the recorded Node is inside the project folder: ${recorded}\n${fetchHint(t.version)}\n`);
  assert.deepEqual(
    fs.readdirSync(t.tmpdir).filter((n) => n.startsWith('wideawake.')),
    [],
  );
}

for (const entry of ENTRIES) {
  test(`${entry}: a Node copied under the project folder and recorded is refused`, () => {
    const t = setup(entry);
    const node = t.copyInto(path.join(t.project, 'bin'));
    t.record(node);
    refusedInside(t.run(), t, node);
  });

  test(`${entry}: the project reached through a link, the Node recorded by the link path, is refused`, () => {
    const t = setup(entry);
    t.copyInto(path.join(t.project, 'bin'));
    const link = path.join(tmp('link'), 'proj');
    fs.symlinkSync(t.project, link);
    const recorded = path.join(link, 'bin', 'node');
    t.record(recorded);
    refusedInside(t.run(link), t, recorded);
  });

  test(`${entry}: the project reached through a link, the Node recorded by its physical path, is refused`, () => {
    const t = setup(entry);
    t.copyInto(path.join(t.project, 'bin'));
    const link = path.join(tmp('link'), 'proj');
    fs.symlinkSync(t.project, link);
    const recorded = path.join(fs.realpathSync(t.project), 'bin', 'node');
    t.record(recorded);
    refusedInside(t.run(link), t, recorded);
  });

  test(`${entry}: the real Node, and a copy in a folder outside the project, still run`, () => {
    const t = setup(entry);
    const real = t.run();
    assert.equal(real.status, 0, `exit ${real.status}, stderr ${real.stderr}`);
    assert.equal(JSON.parse(real.stdout).entry, entry);
    // A copy of the binary cannot load its library from another folder, so the outside Node is a small wrapper that runs the real one.
    const outside = path.join(tmp('outside'), 'node');
    fs.writeFileSync(outside, `#!/bin/sh\nexec '${REAL_NODE}' "$@"\n`, { mode: 0o755 });
    t.record(outside);
    const r = t.run();
    assert.equal(r.status, 0, `exit ${r.status}, stderr ${r.stderr}`);
    assert.equal(JSON.parse(r.stdout).entry, entry);
    assert.equal(r.stderr, '');
  });
}

test('land: a link then .. is resolved by the system, so a recorded Node that reaches the project through it is refused', () => {
  const t = setup('land');
  t.copyInto(path.join(t.project, 'bin'));
  fs.mkdirSync(path.join(t.project, 'sub'));
  const out = tmp('out');
  fs.mkdirSync(path.join(out, 'bin'));
  fs.writeFileSync(path.join(out, 'bin', 'node'), `#!/bin/sh\nexec '${REAL_NODE}' "$@"\n`, { mode: 0o755 });
  fs.symlinkSync(path.join(t.project, 'sub'), path.join(out, 'lnk'));
  const recorded = `${out}/lnk/../bin/node`;
  t.record(recorded);
  refusedInside(t.run(), t, recorded);
});

test('land: a link inside the project to a folder outside it, with a runnable Node, is refused by the recorded path', () => {
  const t = setup('land');
  const outside = tmp('outside');
  fs.writeFileSync(path.join(outside, 'node'), `#!/bin/sh\nexec '${REAL_NODE}' "$@"\n`, { mode: 0o755 });
  fs.symlinkSync(outside, path.join(t.project, 'lnk'));
  const recorded = path.join(fs.realpathSync(t.project), 'lnk', 'node');
  t.record(recorded);
  refusedInside(t.run(), t, recorded);
});

test('the three hand-over scripts are byte-identical but for the ENTRY line', () => {
  const same = ENTRIES.map((e) => fs.readFileSync(script(e), 'utf8').replace(/^ENTRY=.*\n/m, ''));
  assert.equal(same[1], same[0]);
  assert.equal(same[2], same[0]);
});
