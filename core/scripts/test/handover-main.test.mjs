// The three hand-over scripts take main only as one plain branch, by the rule of lib/main-ref.mjs held in shell.
// Every repository here is a temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { dirHash, versionDir, NODE_RECORD } from '../lib/version.mjs';
import { NOT_ONE_MAIN } from '../lib/main-ref.mjs';
import { gitIn, writeTree } from './version-kit.mjs';
import { FIXTURE_YAML } from './fixture.mjs';

const HANDOVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'handover');
const ENTRIES = ['status', 'land', 'check'];
const shipped = (entry) => fs.readFileSync(path.join(HANDOVER, entry), 'utf8');
const NO_FILE = 'wideawake.yaml is not on main';
const PINNED = '0.1.0';
const OTHER = '0.2.0';

const tmp = (label) => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), `handover-main-${label}-`));
const rp = (dir, rev) => gitIn(dir, 'rev-parse', rev).trim();

// Both versions are installed and each says which it is. main pins PINNED; the commit before it pins OTHER.
function setup({ format = 'sha1' } = {}) {
  const home = tmp('home');
  const tmpdir = tmp('tmpdir');
  const project = tmp('project');
  const yaml = {};
  for (const version of [PINNED, OTHER]) {
    const vdir = versionDir(home, version);
    writeTree(vdir, Object.fromEntries(ENTRIES.map((e) => [`core/scripts/${e}.mjs`, `process.stdout.write('${version} ${e}');\n`])));
    yaml[version] = FIXTURE_YAML.replace(/^wideawake: .*$/m, `wideawake: ${version}`).replace(/^core_hash: .*$/m, `core_hash: ${dirHash(vdir).hash}`);
  }
  fs.writeFileSync(path.join(home, NODE_RECORD), `${fs.realpathSync(process.execPath)}\n`);
  writeTree(project, {
    'wideawake.yaml': yaml[OTHER],
    ...Object.fromEntries(ENTRIES.map((e) => [`scripts/${e}`, { text: shipped(e), mode: 0o755 }])),
  });
  gitIn(project, 'init', `--object-format=${format}`);
  gitIn(project, 'add', '.');
  gitIn(project, 'commit', '-m', 'first');
  const older = rp(project, 'main');
  writeTree(project, { 'wideawake.yaml': yaml[PINNED] });
  gitIn(project, 'commit', '-am', 'pin');
  const run = (entry) =>
    spawnSync(path.join(project, 'scripts', entry), [], { cwd: project, env: { HOME: home, TMPDIR: tmpdir, PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 60_000 });
  return { project, older, run };
}

const TAKEN = [
  ['a plain main', {}, () => {}],
  ['a packed main', {}, ({ project }) => gitIn(project, 'pack-refs', '--all')],
  ['a SHA-256 main', { format: 'sha256' }, () => {}],
  ['a tag main beside the branch', {}, ({ project, older }) => gitIn(project, 'tag', 'main', older)],
];
for (const [what, opts, bend] of TAKEN) {
  test(`the hand-over scripts run the version pinned on ${what}`, () => {
    const t = setup(opts);
    bend(t);
    for (const entry of ENTRIES) {
      const r = t.run(entry);
      assert.equal(r.status, 0, `${entry}: exit ${r.status}, stderr ${r.stderr}`);
      assert.equal(r.stdout, `${PINNED} ${entry}`);
    }
  });
}

const REFUSED = [
  [
    'a tag named refs/heads/main in place of main',
    NO_FILE,
    ({ project, older }) => {
      gitIn(project, 'tag', 'refs/heads/main', older);
      gitIn(project, 'branch', '-m', 'main', 'other');
    },
  ],
  [
    'a symbolic main',
    NOT_ONE_MAIN,
    ({ project }) => {
      gitIn(project, 'branch', '-m', 'main', 'other');
      gitIn(project, 'symbolic-ref', 'refs/heads/main', 'refs/heads/other');
    },
  ],
  [
    // where the disk ignores case git's lookup of refs/heads/main then gives the older commit
    'a second branch Main beside a packed main',
    NOT_ONE_MAIN,
    ({ project, older }) => {
      gitIn(project, 'pack-refs', '--all');
      fs.mkdirSync(path.join(project, '.git', 'refs', 'heads'), { recursive: true });
      fs.writeFileSync(path.join(project, '.git', 'refs', 'heads', 'Main'), `${older}\n`);
    },
  ],
  ['no main at all', NO_FILE, ({ project }) => gitIn(project, 'branch', '-m', 'main', 'trunk')],
];
for (const [what, line, bend] of REFUSED) {
  test(`the hand-over scripts run nothing with ${what}`, () => {
    const t = setup();
    bend(t);
    for (const entry of ENTRIES) {
      const r = t.run(entry);
      assert.equal(r.stdout, '', entry);
      assert.equal(r.stderr, `${line}\n`, entry);
      assert.equal(r.status, 3, entry);
    }
  });
}

test("the hand-over scripts refuse in the words of the core's NOT_ONE_MAIN", () => {
  for (const entry of ENTRIES) {
    const found = shipped(entry).match(/^\[ "\$l" = "\$v commit refs\/heads\/main \$nl\." \] \|\| no '([^']*)'$/m);
    assert.ok(found, `${entry}: the rule's last line`);
    assert.equal(found[1], NOT_ONE_MAIN, entry);
  }
});

test('the hand-over scripts read main by the commit found, never by its name again', () => {
  for (const entry of ENTRIES) {
    const lines = shipped(entry).split('\n');
    const reads = lines.filter((l) => /\b(ls-tree|cat-file)\b/.test(l));
    assert.equal(reads.length, 2, entry);
    assert.ok(reads[0].includes(`ls-tree --format='%(objectmode)' "$v" -- wideawake.yaml`), `${entry}: ${reads[0]}`);
    assert.ok(reads[1].includes('cat-file blob "$v:wideawake.yaml"'), `${entry}: ${reads[1]}`);
    for (const l of reads) assert.ok(!l.includes('refs/heads/main'), `${entry}: ${l}`);
  }
});
