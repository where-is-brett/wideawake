// The rows of upgrade-carry.test.mjs about what changes while the trial runs, and about pieces in flight. A
// file of its own, so that the long rows run side by side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkTmp, sh, head, lockDir, row, DOC, AGREED } from './land-kit.mjs';
import { shipped } from './handover-kit.mjs';
import { HANDOVER } from '../lib/move.mjs';
import {
  LIMIT, PLAN, SECOND, ALL_PATHS, inVersion, edits, noted, quickCommands, rig, settle, run, landLines, noTrialLeft,
  lands, assertScripts,
} from './upgrade-carry-kit.mjs';
const PLAN_ROW = `| order-form | agreed | lead | | ${AGREED} | ${DOC} | ${PLAN} | |`;

// ---- what changes while the trial runs ----

// The version's status does `lines` when it first runs, in the project: `dir` is its folder.
const meanwhile = (...lines) => (dir) => fs.appendFileSync(inVersion(dir, 'status.mjs'), [
  "import { execFileSync } from 'node:child_process';",
  "if (process.argv[2] !== '--check') {",
  "  const dir = fs.readFileSync(`${process.env.HOME}/project`, 'utf8');",
  ...lines,
  '}',
  '',
].join('\n'));
function meddled(line, expected, prepare = () => {}, options = {}) {
  const s = rig({ edit: edits(quickCommands, noted, meanwhile(line)), ...options });
  fs.writeFileSync(path.join(s.home, 'project'), s.dir);
  prepare(s);
  const before = head(s.dir);
  const r = run(s);
  assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
  assert.deepEqual(landLines(r), [`land: refused: ${expected}`]);
  assert.equal(fs.existsSync(lockDir(s.dir)), false);
  noTrialLeft(s);
  return { s, before };
}

test("a file of the lead's that changes during the trial is not written over", LIMIT, () => {
  const { s, before } = meddled("  fs.appendFileSync(`${dir}/scripts/land`, '# the lead\\n');", 'land upgrade writes scripts/land itself');
  assert.equal(head(s.dir), before);
  assert.equal(fs.readFileSync(path.join(s.dir, 'scripts/land'), 'utf8'), `${shipped('land')}# the lead\n`);
});

test('a commit on main during the trial is refused and kept', LIMIT, () => {
  const { s, before } = meddled("  execFileSync('git', ['-C', dir, 'commit', '-q', '--allow-empty', '-m', 'meanwhile']);", 'main moved during the landing');
  assert.equal(sh(s.dir, 'log', '-1', '--format=%s', 'HEAD').trim(), 'meanwhile');
  assert.equal(sh(s.dir, 'rev-parse', 'HEAD~1').trim(), before);
  assert.equal(fs.readFileSync(path.join(s.dir, 'scripts/land'), 'utf8'), shipped('land'));
});

// Nothing was written, and so nothing was put back.
function untouched({ s, before }) {
  assert.equal(head(s.dir), before);
  for (const n of HANDOVER) assert.equal(fs.readFileSync(path.join(s.dir, 'scripts', n), 'utf8'), shipped(n));
  assert.equal(fs.readFileSync(path.join(s.dir, 'wideawake.yaml'), 'utf8'), s.yaml);
}
const hook = (s, name) => path.join(s.dir, '.git', 'hooks', name);
const EDITED = '#!/bin/sh\n# edited meanwhile\n';
const writeInTrial = (name) => `  fs.writeFileSync(\`\${dir}/.git/hooks/${name}\`, '#!/bin/sh\\n# edited meanwhile\\n', { mode: 0o755 });`;
const gitInTrial = (...args) => `  execFileSync('git', ['-C', dir, ${args.map((a) => `'${a}'`).join(', ')}]);`;

test('a hook edited during the trial stays as edited', LIMIT, () => {
  const done = meddled(writeInTrial('pre-push'), 'a hook changed during the landing: pre-push', (s) => {
    fs.mkdirSync(path.dirname(hook(s, 'pre-push')), { recursive: true });
    fs.writeFileSync(hook(s, 'pre-push'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  });
  assert.equal(fs.readFileSync(hook(done.s, 'pre-push'), 'utf8'), EDITED);
  untouched(done);
});

test('a hook added during the trial stays', LIMIT, () => {
  const done = meddled(writeInTrial('post-merge'), 'a hook changed during the landing: post-merge');
  assert.equal(fs.readFileSync(hook(done.s, 'post-merge'), 'utf8'), EDITED);
  untouched(done);
});

test('core.hooksPath set during the trial stays set', LIMIT, () => {
  const done = meddled(gitInTrial('config', 'core.hooksPath', 'tools/hooks'), 'core.hooksPath changed during the landing');
  assert.equal(sh(done.s.dir, 'config', '--get', 'core.hooksPath').trim(), 'tools/hooks');
  untouched(done);
});

// The project's check leaves a marker outside the project: it runs after the files are written, so
// without the marker the refusal came before any of that.
function refusedBeforeWriting(line, expected) {
  const marker = path.join(mkTmp('ran-'), 'check');
  const done = meddled(line, expected, () => {}, { check: `echo ran > '${marker}'` });
  assert.equal(fs.existsSync(marker), false, "the project's check did not run");
  untouched(done);
  return done;
}

test('a watched branch made during the trial is refused before anything is written', LIMIT, () => {
  const done = refusedBeforeWriting(gitInTrial('branch', '-f', 'stream/meanwhile', 'HEAD'), 'a ref other than main changed during the landing: refs/heads/stream/meanwhile');
  assert.equal(sh(done.s.dir, 'rev-parse', 'stream/meanwhile').trim(), done.before);
});

test('configuration changed during the trial is refused before anything is written', LIMIT, () => {
  const done = refusedBeforeWriting(gitInTrial('config', 'tea.stand', 'note'), "git's configuration changed during the landing: tea.stand");
  assert.equal(sh(done.s.dir, 'config', '--get', 'tea.stand').trim(), 'note');
});

test('another brief saved during the trial is refused, not left out of the commit', LIMIT, () => {
  const done = meddled(
    `  fs.appendFileSync(\`\${dir}/${SECOND}\`, '\\nA note.\\n');`,
    `${SECOND} changed during the trial; run this again`,
    () => {},
    { second: ALL_PATHS, rows: [row('order-form'), row('pay-online')] },
  );
  untouched(done);
  assert.ok(fs.readFileSync(path.join(done.s.dir, SECOND), 'utf8').endsWith('A note.\n'));
});

test('a settle does not wait for pieces in flight', LIMIT, () => {
  const s = settle({ rows: [PLAN_ROW] });
  lands(s);
  assertScripts(s, s.copy);
});
