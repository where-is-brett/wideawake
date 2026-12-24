// What plan-upgrade prints is what a lead lands: from the real released 0.1.0, with only the principal's
// answer and its day filled in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kitGit } from './install-kit.mjs';
import { frozenProject, today } from './frozen-kit.mjs';
import { BRIEFS, LIMIT, blocks, checked, commandOf, install, noted, nothingLeft, pinOn, planned, sameScripts, walk } from './upgrade-plan-kit.mjs';

test('from 0.1.0 with the same scripts it prints one brief, one message file and one command', LIMIT, () => {
  const p = frozenProject();
  const { from } = install(p, '0.1.1', { edit: sameScripts(p) });
  const out = planned(p, '0.1.1', ['--from', from]);
  assert.match(out, /^This landing moves the project from Wideawake 0\.1\.0 to 0\.1\.1, and changes CLAUDE\.md, wideawake\.yaml\.\n/);
  assert.match(out, /\nMarlo, compare the hash on the brief's Basis line, sha256:[0-9a-f]{64}, with the published release's own page, not with this output\.\n\n1\. /);
  assert.ok(out.includes(`\n${blocks(out).answer}\n`) && blocks(out).answer === '- Answer: Marlo, "<the answer>", <YYYY-MM-DD>', out);
  assert.equal(blocks(out).file, `${BRIEFS}/upgrade-0-1-1.md`);
  assert.ok(out.endsWith(`\nWhen it has landed, run this again: node ${commandOf(p, '0.1.1')} --from ${from}\n`), out);
  walk(p, out);
  assert.ok(kitGit(p.repo, 'log', '-1', '--format=%B', 'main').includes(`\nPrincipal-words: upgrade-0-1-1#T1: "yes" (${today()})\n`));
  assert.equal(pinOn(p), '0.1.1');
  checked(p);
  assert.equal(planned(p, '0.1.1', ['--from', from]), nothingLeft('0.1.1'));
});

test('from 0.1.0 with a changed script, the second run prints the settle', LIMIT, () => {
  const p = frozenProject();
  const { from } = install(p, '0.1.1', { edit: noted });
  walk(p, planned(p, '0.1.1', ['--from', from]));
  const second = planned(p, '0.1.1', ['--from', from]);
  assert.match(second, /^This landing takes the files Wideawake 0\.1\.1 hands over, and changes scripts\/check, scripts\/land, scripts\/status\.\n/);
  walk(p, second);
  checked(p);
  assert.equal(planned(p, '0.1.1', ['--from', from]), nothingLeft('0.1.1'));
});
