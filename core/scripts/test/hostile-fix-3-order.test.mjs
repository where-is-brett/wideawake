import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mkTmp, succeeds, turn, pieceRepo, PRINCIPAL_ANSWER } from './land-kit.mjs';

// Copied from land.test.mjs (helpers local to that file).
const namingTurn = (...paths) => turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths: paths });
const LAND_WORDS = 'Land order form\n\nPrincipal-words: order-form#T1: "ship it" (2026-11-22)';

test("a landing that changes the check's folder runs main's own check to the end before the branch's check starts", () => {
  const log = path.join(mkTmp('order-'), 'order.log');
  const body = (who) => `#!/bin/sh\nset -eu\nprintf '%s\\n' '${who}' >> '${log}'\n`;
  const dir = pieceRepo({
    turns: [namingTurn('scripts/check')],
    extra: { 'scripts/check': body('main') },
    files: { 'scripts/check': body('branch') },
  });
  fs.chmodSync(path.join(dir, 'scripts/check'), 0o755);
  succeeds(dir, ['piece', 'order-form', '-m', LAND_WORDS]);
  assert.equal(fs.readFileSync(log, 'utf8'), 'main\nbranch\n');
});
