// What the upgrade-frozen test files share: the question an upgrade needs and its answer, the next version,
// and what a move leaves.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { versionDir } from '../lib/version.mjs';
import { write } from './land-kit.mjs';
import { kitGit, versionCopy } from './install-kit.mjs';
import { ran, runScript, today } from './frozen-kit.mjs';
import { logUpgrade } from './sha256-kit.mjs';

// Each row runs several real landings, and one of them may take the whole limit of a command (frozen-kit.mjs).
export const LIMIT = { timeout: 1_800_000 };
export const BRIEF = 'docs/product/briefs/tea-stand-plan.md';
export const HANDOVER = ['land', 'check', 'status'];
export const released = (p, ...rel) => path.join(versionDir(p.home, '0.1.0'), 'core', ...rel);

// A plan brief whose one question lets an upgrade's two protected files change.
export const planBrief = ({ day, answer = '', state = 'open' }) => `---
brief: tea-stand-plan
kind: plan
stream:
feature:
piece:
state: ${state}
updated: ${day}
---

# The tea stand's plan

## Where this sits
The tea stand's set-up.

## What it is for
Moving the tea stand to the next version.

## Turns

### T1: Should the project move to Wideawake 0.1.1?
- Needs: Marlo
- Options: yes; not yet
- Proposed: yes
- Basis: guess
- If otherwise: the project stays where it is
- Meanwhile: the pieces go on
- Asked: ${day}
- Protected: CLAUDE.md; wideawake.yaml
- Answer:${answer}
`;

export function landQuestion(p, day) {
  write(p.repo, { [BRIEF]: planBrief({ day }) });
  return runScript(p, 'land', ['pages', '-m', 'Ask about the next version']);
}

// Lands the question, then leaves the answer and the closed brief uncommitted. Returns the
// upgrade's message file.
export function answered(p) {
  const day = today();
  ran(landQuestion(p, day), 'land pages');
  write(p.repo, { [BRIEF]: planBrief({ day, answer: ` Marlo, "yes", ${day}`, state: 'closed' }) });
  const message = path.join(p.tmp, 'upgrade-message.txt');
  fs.writeFileSync(message, `Move to Wideawake 0.1.1\n\nPrincipal-words: tea-stand-plan#T1: "yes" (${day})\n`);
  return message;
}

// This working tree's core as 0.1.1, installed in `home`, and the change log entries that name it.
export function nextVersion(p, home, edit) {
  const copy = versionCopy(home, '0.1.1', { edit });
  return { copy, entries: [{ version: '0.1.1', hash: copy.hash }, { version: '0.1.0', hash: p.hash }] };
}

export const upgrade = (p, from, message, version = '0.1.1') => ran(runScript(p, 'land', ['upgrade', version, '--from', from, '-F', message]), `land upgrade ${version}`);

export function assertMoved(p, hash, version = '0.1.1') {
  const yaml = kitGit(p.repo, 'show', 'main:wideawake.yaml').split('\n');
  assert.ok(yaml.includes(`wideawake: ${version}`), yaml.join('\n'));
  assert.ok(yaml.includes(`core_hash: ${hash}`), yaml.join('\n'));
  logUpgrade(p.repo);
}
