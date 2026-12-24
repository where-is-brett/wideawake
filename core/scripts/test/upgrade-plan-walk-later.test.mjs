// The walk from this tree on, and what a question that leaves a path out is told apart by.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { write } from './land-kit.mjs';
import { frozenProject, ran, runScript } from './frozen-kit.mjs';
import { BRIEFS, LIMIT, blocks, checked, commandOf, install, noted, onThisTree, pinOn, plan, planned, walk } from './upgrade-plan-kit.mjs';

// The landing's own refusal does not say which path a question leaves out; the printed one shows it.
test('a brief whose Protected line leaves out a path the move changes is not taken for its question', LIMIT, () => {
  const p = frozenProject();
  const { from } = install(p, '0.1.1', { edit: noted });
  walk(p, planned(p, '0.1.1', ['--from', from]));
  const { file, brief } = blocks(planned(p, '0.1.1', ['--from', from]));
  write(p.repo, { [file]: brief.replace('scripts/check; ', '') });
  ran(runScript(p, 'land', ['pages', '-m', 'Ask about the files']), 'land pages');
  const next = blocks(planned(p, '0.1.1', ['--from', from]));
  assert.equal(next.file, `${BRIEFS}/settle-0-1-1-2.md`);
  assert.ok(next.brief.includes('\n- Protected: scripts/check; scripts/land; scripts/status\n'), next.brief);
});

test('from this version, its own copy prints the move to a later one', LIMIT, () => {
  const { p, first } = onThisTree();
  const { from } = install(p, '0.1.2', { entries: first.entries });
  const other = plan(p, '0.1.2', ['--from', from]);
  assert.deepEqual([other.status, other.stdout, other.stderr], [1, '', `plan-upgrade: main pins 0.1.1; run its own: node ${commandOf(p, '0.1.1')} 0.1.2 --from ${from}\n`]);
  walk(p, planned(p, '0.1.1', ['0.1.2', '--from', from]));
  assert.equal(pinOn(p), '0.1.2');
  checked(p);
});
