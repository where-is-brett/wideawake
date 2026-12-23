// What the attrs-land test files share: the check that does what a row says, the repositories, the landings
// and the rows about line endings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import {
  mkTmp, sh, write, land, head, lockDir, succeeds, makeRepo, designRepo, pieceRepo, prdBranchRepo, branch, landYaml,
  turn, brief, BRIEF, PRINCIPAL_ANSWER,
} from './land-kit.mjs';
import { tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { PROJECT_CHECK, holdScripts, quickCommands } from './handover-kit.mjs';

// ---- the fixed check, and what a row has it do ----

// The check first writes a marker line into the driver log (when the repository names one), so a row
// can tell what the landing's git commands did before the check from what ran after it started.
export const MARKER = 'CHECK-START';
export const CHECK = `l=$(git config wideawake-kit.driverlog)\nif [ -n "$l" ]; then echo ${MARKER} >> "$l"; fi\nif [ -f .git/test-do ]; then sh .git/test-do; fi`;
// A home of its own for every landing, so no real global or XDG attributes file is read.
export const ownHome = () => ({ HOME: mkTmp('home-'), XDG_CONFIG_HOME: mkTmp('xdg-') });
export const doing = (dir, text) => fs.writeFileSync(path.join(dir, '.git', 'test-do'), `${text}\ntrue\n`);

export const CHECK_CHANGED = /^land: refused: the check scripts\/check changed the checkout$/;

// ---- repositories ----

export const OUTSIDE_MESSAGE = 'Add the proof of concept\n\nReviewed-by: Test Lead';
export const UPGRADE_MESSAGE = 'Move to a new version\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)\n';
export const yamlOn = (version, hash) => landYaml({ check: PROJECT_CHECK })
  .replace(/^wideawake: .*$/m, `wideawake: ${version}   # pinned here`)
  .replace(/^core_hash: .*$/m, `core_hash: ${hash}  # of that version`);

// o.main: files on main from the start. o.branch: files the form's branch adds (not for upgrade, which
// has no branch). o.outsideEntries: extra `outside:` entries of main's project file.
// Returns { dir, args, env, skip }; skip is the paths a realign leaves alone.
export function build(form, o) {
  switch (form) {
    case 'prd':
      return { dir: prdBranchRepo(o.branch, { check: CHECK, extra: o.main }), args: ['prd', 'tea-stand'], env: ownHome(), skip: [] };
    case 'design':
      return { dir: designRepo({ repo: { check: CHECK, extra: o.main }, files: o.branch }), args: ['design', 'order-form'], env: ownHome(), skip: [] };
    case 'piece':
      return { dir: pieceRepo({ extra: o.main, repo: { check: CHECK }, files: o.branch }), args: ['piece', 'order-form'], env: ownHome(), skip: [] };
    case 'outside': {
      const yaml = { extra: `outside:\n  - poc/\n${(o.outsideEntries ?? []).map((e) => `  - ${e}\n`).join('')}` };
      const page = placeRuleBlock('intro\n', readProject(landYaml(yaml)).value).value;
      const dir = makeRepo({ yaml, check: CHECK, extra: { 'CLAUDE.md': page, ...o.main } });
      branch(dir, 'outside/tweak', [{ files: { 'poc/a.js': 'a\n', ...o.branch }, msg: 'outside work' }]);
      return { dir, args: ['outside', 'tweak', '-m', OUTSIDE_MESSAGE], env: ownHome(), skip: [] };
    }
    case 'upgrade': {
      const home = tmpHome();
      const tmp = mkTmp('tmp-');
      const copy = versionCopy(home, '0.1.1', { edit: quickCommands });
      const upstream = wideawakeRepo([{ version: '0.1.1', hash: copy.hash }]);
      const yaml = yamlOn('0.1.0', `sha256:${'a'.repeat(64)}`);
      const page = placeRuleBlock('# Rules\n\nPlain text of the project.\n', readProject(yaml).value).value;
      const dir = makeRepo({ turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] })], check: CHECK, extra: { 'wideawake.yaml': yaml, 'CLAUDE.md': page, ...o.main } });
      holdScripts(dir, { check: CHECK });
      write(dir, { [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: ['CLAUDE.md', 'wideawake.yaml'] })], state: 'closed' }) });
      const file = path.join(mkTmp('msg-'), 'message.txt');
      fs.writeFileSync(file, UPGRADE_MESSAGE);
      return { dir, args: ['upgrade', '0.1.1', '--from', upstream, '-F', file], env: { HOME: home, TMPDIR: tmp }, skip: [BRIEF] };
    }
    default:
      throw new Error(form);
  }
}

export const FORMS = ['prd', 'design', 'piece', 'outside', 'upgrade'];
// `land design` runs no check (landDesign never calls runProjectCheck), so the rows about what a
// check does cannot be set up for it; it stays in the rows about records and about branches.
export const CHECKED = FORMS.filter((f) => f !== 'design');

// Files committed on main after the build, by path, so an attribute is not in force for the first commit.
export function lateCommit(dir, files) {
  write(dir, files);
  sh(dir, 'add', '--', ...Object.keys(files));
  sh(dir, 'commit', '-q', '-m', 'attributes');
}
// The files git would write now, as a checkout writes them (smudge, eol, encoding, ident).
export function remake(dir, paths) {
  for (const p of paths) fs.rmSync(path.join(dir, p), { force: true });
  if (paths.length > 0) sh(dir, 'checkout', '--', ...paths);
  age(dir, paths);
}
// Files older than the index, so git does not treat them as racily clean and run a filter to look.
export function age(dir, paths) {
  const t = new Date(Date.now() - 3600 * 1000);
  for (const p of paths) fs.utimesSync(path.join(dir, p), t, t);
  try {
    sh(dir, 'update-index', '--refresh');
  } catch {
    // a path that needs updating is listed, and the exit is 1
  }
}
export const tracked = (dir) => sh(dir, 'ls-files', '-z').split('\0').filter(Boolean);

// The fake filter driver, in the repository's own config. Smudge puts `S:` first; clean takes it off
// when it is there. Each run appends one line to a log in the test's own folder.
// `kind` is the driver's name ('fake', or a dotted one), or 'process': a driver with only a
// `process` command (a stub that logs and exits 1) that is required.
// The commands are one script the test writes under its own temporary folder, outside every work
// tree; each filter value is the script's path and one word, so the landing's filter-command rule
// can judge it. The script chooses by its first argument.
export function driver(dir, kind = 'fake') {
  const log = path.join(mkTmp('driverlog-'), 'log');
  fs.writeFileSync(log, '');
  sh(dir, 'config', 'wideawake-kit.driverlog', log);
  const script = path.join(mkTmp('driverbin-'), 'driver.sh');
  fs.writeFileSync(
    script,
    [
      '#!/bin/sh',
      'if [ "$1" = process ]; then',
      `  echo process >> "${log}"; exit 1`,
      'elif [ "$1" = clean ]; then',
      `  echo clean >> "${log}"; ps -o command= -p $(ps -o ppid= -p $PPID) >> "${log}"; x=$(cat; printf .); x=\${x%.}; case "$x" in S:*) printf "%s" "\${x#S:}";; *) printf "%s" "$x";; esac`,
      'elif [ "$1" = smudge ]; then',
      `  echo smudge >> "${log}"; printf "S:"; cat`,
      'fi',
      '',
    ].join('\n'),
  );
  fs.chmodSync(script, 0o755);
  if (kind === 'process') {
    sh(dir, 'config', 'filter.fake.process', `${script} process`);
    sh(dir, 'config', 'filter.fake.required', 'true');
    return log;
  }
  sh(dir, 'config', `filter.${kind}.clean`, `${script} clean`);
  sh(dir, 'config', `filter.${kind}.smudge`, `${script} smudge`);
  return log;
}
export const logLen = (log) => fs.readFileSync(log, 'utf8').length;

// o.late: files committed on main after the build. o.cfg: repository config. o.driver: a fake driver.
// o.realign: 'all' or a list of paths rewritten as a checkout writes them. o.age: paths made old.
export function prepare(form, o = {}) {
  const b = build(form, o);
  if (o.late && Object.keys(o.late).length > 0) lateCommit(b.dir, o.late);
  for (const [k, v] of o.cfg ?? []) sh(b.dir, 'config', k, v);
  const log = o.driver ? driver(b.dir, o.driver === true ? 'fake' : o.driver) : null;
  if (o.realign === 'all') remake(b.dir, tracked(b.dir).filter((p) => !b.skip.includes(p)));
  else if (Array.isArray(o.realign)) remake(b.dir, o.realign);
  if (o.age) age(b.dir, o.age);
  return { ...b, log, checks: form !== 'design', does: (text) => doing(b.dir, text) };
}

// ---- landings ----

// A passing landing: no driver line after the check's marker (the lines git's own merge wrote through
// the repository's configured driver, before the check, are not counted).
export function passes(f) {
  const before = f.log ? logLen(f.log) : 0;
  const text = f.log ? fs.readFileSync(f.log, 'utf8') : null;
  const r = succeeds(f.dir, f.args, f.env);
  // a form that runs no check has no marker to count from: nothing at all may reach the driver
  if (f.log && !f.checks) assert.equal(fs.readFileSync(f.log, 'utf8'), text, 'a filter driver ran in a landing that runs no check');
  if (f.log) {
    const lines = fs.readFileSync(f.log, 'utf8').split('\n').filter(Boolean).slice(before === 0 ? 0 : fs.readFileSync(f.log, 'utf8').slice(0, before).split('\n').filter(Boolean).length);
    const at = lines.lastIndexOf(MARKER);
    if (f.checks) assert.ok(at >= 0, `the check wrote no marker: ${lines.join(',')}`);
    assert.deepEqual(at < 0 ? [] : lines.slice(at + 1), [], 'a filter driver ran after the check started');
  }
  return r;
}
// A refusal after a check ran: one line (the `left untracked` lines an undo adds are set aside), HEAD
// and the index as they were, no lock and no merge left. What the check itself did to the working
// tree is not asserted: a form that writes in place does not undo a check's edits.
export function refusesLine(f, pattern) {
  const h = head(f.dir);
  const staged = sh(f.dir, 'diff', '--cached');
  const r = land(f.dir, f.args, f.env);
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  const lines = (r.stdout + r.stderr).trim().split('\n').filter((l) => !l.startsWith('land: left untracked: '));
  assert.equal(lines.length, 1, lines.join(' | '));
  // the upgrade form's project keeps its check in another file, since a move writes scripts/check
  const named = f.args[0] === 'upgrade' ? new RegExp(pattern.source.replace('scripts\\/check', 'scripts\\/project-check')) : pattern;
  assert.match(lines[0], named);
  assert.equal(head(f.dir), h, 'HEAD moved');
  assert.equal(sh(f.dir, 'diff', '--cached'), staged, 'index changed');
  assert.equal(sh(f.dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  assert.equal(fs.existsSync(lockDir(f.dir)), false, 'lock left behind');
  assert.equal(fs.existsSync(path.join(f.dir, '.git', 'MERGE_HEAD')), false, 'merge left behind');
}

// Two repositories built alike, one whose check does something: the committed trees are equal, so
// what landed is what the rules read, byte for byte.
export function sameTreeAsControl(form, spec, text) {
  const a = prepare(form, spec);
  a.does(text);
  passes(a);
  const b = prepare(form, spec);
  passes(b);
  assert.equal(sh(a.dir, 'rev-parse', 'HEAD^{tree}').trim(), sh(b.dir, 'rev-parse', 'HEAD^{tree}').trim());
  const listing = sh(a.dir, 'ls-tree', '-r', '-z', 'HEAD');
  assert.equal(listing, sh(b.dir, 'ls-tree', '-r', '-z', 'HEAD'));
  for (const entry of listing.split('\0').filter(Boolean)) {
    const p = entry.slice(entry.indexOf('\t') + 1);
    assert.equal(sh(a.dir, 'show', `HEAD:${p}`), sh(b.dir, 'show', `HEAD:${p}`), `${p} differs`);
  }
}

// ---- line endings ----

// crlf: the checkout writes CRLF, so the byte-level changes are CRLF to LF (normalised) and a changed letter.
export const SETTINGS = {
  'eol=crlf': {
    spec: { late: { '.gitattributes': '* text=auto eol=crlf\nscripts/* eol=lf\n.gitattributes eol=lf\n' }, realign: 'all' },
    crlf: true,
  },
  'core.autocrlf=true': {
    spec: { late: { '.gitattributes': 'scripts/* eol=lf\n.gitattributes eol=lf\n' }, cfg: [['core.autocrlf', 'true']], realign: 'all' },
    crlf: true,
  },
  'core.autocrlf=input': {
    spec: { cfg: [['core.autocrlf', 'input']] },
    crlf: false,
  },
};

// The rows of each setting that `pick` takes, for every form that runs a check.
export function lineEndingRows(pick) {
  for (const [name, { spec, crlf }] of Object.entries(SETTINGS).filter(([n]) => pick(n))) {
    const oneByte = crlf ? "printf 'b\\r\\n' > src/a.txt" : "printf 'b\\n' > src/a.txt";
    // a change git normalises: CRLF to LF where the checkout wrote CRLF, LF to CRLF where it wrote LF
    const normalised = crlf ? "printf 'a\\n' > src/a.txt" : "printf 'a\\r\\n' > src/a.txt";
    const onDisk = crlf ? 'a\r\n' : 'a\n';
    for (const form of CHECKED) {
      test(`${name} (${form}): a landing passes`, () => {
        const f = prepare(form, spec);
        assert.equal(fs.readFileSync(path.join(f.dir, 'src', 'a.txt'), 'utf8'), onDisk, 'the checkout is written as git would write it');
        passes(f);
      });

      test(`${name} (${form}): a check that changes one byte of a text file is refused`, () => {
        const f = prepare(form, spec);
        f.does(oneByte);
        refusesLine(f, CHECK_CHANGED);
      });

      test(`${name} (${form}): line endings git normalises are not seen (known limit)`, () => {
        const f = prepare(form, spec);
        assert.equal(fs.readFileSync(path.join(f.dir, 'src', 'a.txt'), 'utf8'), onDisk);
        f.does(normalised);
        passes(f);
      });

      test(`${name} (${form}): after that, the committed tree is the tree the rules read, every blob byte for byte`, () => {
        sameTreeAsControl(form, spec, normalised);
      });
    }
  }
}
