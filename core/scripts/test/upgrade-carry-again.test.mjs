// The rows of upgrade-carry.test.mjs about a check that uses the project's own scripts, a recorded Node
// inside the project, and moving down and up again. A file of its own, so that the long rows run side by
// side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkTmp, sh, write, commit, show, exclude, row, BRIEF } from './land-kit.mjs';
import { versionCopy, wideawakeRepo } from './install-kit.mjs';
import { PROJECT_CHECK, shipped } from './handover-kit.mjs';
import {
  LIMIT, OLD_HASH, VERSION_PATHS, ALL_PATHS, SENTENCE, inVersion, noted, notedText, yamlOn, pageFor, answer, rig,
  settle, run, refused, lands, assertScripts, statusChecks,
} from './upgrade-carry-kit.mjs';

// ---- the versions ----

const swap = (rel, from, to) => (dir) => {
  const file = inVersion(dir, rel);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes(from), `${rel} holds: ${from}`);
  fs.writeFileSync(file, text.replace(from, () => to));
};

// ---- the project check, after the scripts were replaced ----

test('a project check that runs scripts/status --check, across a changed report', LIMIT, () => {
  const report = swap('lib/report.mjs', 'export function renderStatusMd(status) {', "export function renderStatusMd(status) {\n  return `${plainStatusMd(status)}Written by 0.1.1.\\n`;\n}\nfunction plainStatusMd(status) {");
  const s = rig({ old: true, edit: report, check: 'scripts/status --check', protectedPaths: VERSION_PATHS });
  refused(s, new RegExp(`${SENTENCE}$`), { copy: s.before });
  // without that line in the check, the move lands
  write(s.dir, { [PROJECT_CHECK]: '#!/bin/sh\nexit 0\n' });
  sh(s.dir, 'commit', '-q', '-m', 'the check without it', '--', PROJECT_CHECK);
  lands(s, run(s, { copy: s.before }));
  assert.ok(show(s.dir, 'HEAD', 'docs/product/status.md').endsWith('Written by 0.1.1.\n'));
});

test('the same check passes across a move that leaves the report as it was', LIMIT, () => {
  const s = rig({ old: true, edit: noted, check: 'scripts/status --check' });
  lands(s, run(s, { copy: s.before }));
});

test('a recorded Node inside the project is refused', LIMIT, () => {
  const s = rig({ protectedPaths: VERSION_PATHS });
  const inside = path.join(fs.realpathSync(s.dir), 'tools', 'node');
  write(s.dir, { 'tools/node': `#!/bin/sh\nexec '${process.execPath}' "$@"\n` });
  fs.chmodSync(inside, 0o755);
  exclude(s.dir, ['tools/']);
  const record = path.join(s.home, '.wideawake', 'node');
  // as written
  fs.writeFileSync(record, `${inside}\n`);
  refused(s, `the recorded Node is inside the project folder: ${inside}`);
  // only its real path
  const around = path.join(mkTmp('around-'), 'tools');
  fs.symlinkSync(path.dirname(inside), around);
  fs.writeFileSync(record, `${path.join(around, 'node')}\n`);
  refused(s, `the recorded Node is inside the project folder: ${path.join(around, 'node')}`);
  // only the path as written: a link in the project to a Node outside it
  const link = path.join(path.dirname(inside), 'outside-node');
  fs.symlinkSync(process.execPath, link);
  fs.writeFileSync(record, `${link}\n`);
  refused(s, `the recorded Node is inside the project folder: ${link}`);
});

const OWN_CHECK = 'wideawake.yaml says "check: scripts/check", and the move writes that file, so it would replace the project\'s own check; move the check to another file and name that file there first';
const ownCheck = (n) => (n === 'check' ? '#!/bin/sh\nexit 0\n' : shipped(n));

test("a project whose own check is at a script's path is refused", LIMIT, () => {
  refused(rig({ held: ownCheck, checkPath: 'scripts/check', protectedPaths: VERSION_PATHS }), OWN_CHECK);
  refused(settle({ held: ownCheck, checkPath: 'scripts/check' }), OWN_CHECK);
});

test('down to the version before and up again', LIMIT, () => {
  // the second brief's piece needs its row in the stream
  const s = rig({ from: '0.1.1', to: '0.1.0', edit: () => {}, pinned: OLD_HASH, held: notedText, second: ALL_PATHS, rows: [row('order-form'), row('pay-online')] });
  const next = versionCopy(s.home, '0.1.1', { edit: noted });
  // the project is pinned to 0.1.1 as installed, so that its own scripts start
  const yaml = yamlOn('0.1.1', next.hash, PROJECT_CHECK);
  const brought = fs.readFileSync(path.join(s.dir, BRIEF), 'utf8');
  sh(s.dir, 'checkout', '-q', '--', BRIEF);
  commit(s.dir, { 'wideawake.yaml': yaml, 'CLAUDE.md': pageFor(yaml) }, 'on 0.1.1');
  write(s.dir, { [BRIEF]: brought });

  lands(s, run(s, { copy: next }));
  assertScripts(s, s.copy);
  statusChecks(s);

  s.upstream = wideawakeRepo([{ version: '0.1.1', hash: next.hash }, { version: '0.1.0', hash: s.copy.hash }]);
  answer(s, 'pay-online', ALL_PATHS, { cur: '0.1.0', to: '0.1.1', hash: next.hash });
  lands(s, run(s, { to: '0.1.1' }));
  assertScripts(s, next);
  statusChecks(s);
});
