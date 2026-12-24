// The rows of upgrade-frozen.test.mjs about a version with the same scripts, and about moving back to 0.1.0
// and forward again. A file of its own, so that the long rows run side by side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { write } from './land-kit.mjs';
import { kitGit } from './install-kit.mjs';
import { frozenProject, ran, runScript, today } from './frozen-kit.mjs';
import { LIMIT, HANDOVER, released, planBrief, answered, nextVersion, upgrade, assertMoved } from './upgrade-frozen-kit.mjs';

test('from 0.1.0 to a version with the same scripts, one landing is enough', LIMIT, () => {
  const p = frozenProject();
  // this working tree's scripts differ from 0.1.0's, so the next version is given 0.1.0's
  const sameScripts = (dir) => {
    for (const name of HANDOVER) fs.copyFileSync(released(p, 'scripts', 'handover', name), path.join(dir, 'core', 'scripts', 'handover', name));
  };
  const { entries } = nextVersion(p, p.home, sameScripts);
  const message = answered(p);
  const from = p.clone(entries);
  upgrade(p, from, message);

  const head = kitGit(p.repo, 'rev-parse', 'HEAD');
  const again = runScript(p, 'land', ['upgrade', '0.1.1', '--from', from, '-F', message]);
  assert.deepEqual([again.status, again.stderr], [1, 'land: refused: the project is on 0.1.1 and holds everything it hands over\n']);
  assert.equal(kitGit(p.repo, 'rev-parse', 'HEAD'), head);
  assert.equal(kitGit(p.repo, 'status', '--porcelain', '-uall'), '');
});

// A further question, about another move, landed with whatever version the project is on, and then
// answered. Returns the message file of the move.
function asked(p, { name, version, message }) {
  const file = `docs/product/briefs/${name}.md`;
  const brief = (o) => planBrief(o)
    .replace('brief: tea-stand-plan', `brief: ${name}`)
    .replace('Should the project move to Wideawake 0.1.1?', `Should the project move to Wideawake ${version}?`);
  const day = today();
  write(p.repo, { [file]: brief({ day }) });
  ran(runScript(p, 'land', ['pages', '-m', `Ask about ${version}`]), `land pages, about ${version}`);
  write(p.repo, { [file]: brief({ day, answer: ` Marlo, "yes", ${day}`, state: 'closed' }) });
  fs.writeFileSync(message, `Move to Wideawake ${version}\n\nPrincipal-words: ${name}#T1: "yes" (${day})\n`);
}

test('back to the real 0.1.0 and forward again', LIMIT, () => {
  const p = frozenProject();
  const { copy, entries } = nextVersion(p, p.home);
  const message = answered(p);
  const from = p.clone(entries);
  upgrade(p, from, message);
  assertMoved(p, copy.hash);

  asked(p, { name: 'tea-stand-back', version: '0.1.0', message });
  upgrade(p, from, message, '0.1.0');
  assertMoved(p, p.hash, '0.1.0');
  ran(runScript(p, 'status', ['--check']), 'status --check on 0.1.0 again');

  asked(p, { name: 'tea-stand-again', version: '0.1.1', message });
  upgrade(p, from, message);
  assertMoved(p, copy.hash);
  ran(runScript(p, 'status', ['--check']), 'status --check on 0.1.1 again');
  assert.equal(kitGit(p.repo, 'status', '--porcelain', '-uall'), '');
});
