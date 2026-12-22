// land outside <name>: lands the branch outside/<name>, code the method does not gate. The rules
// (finishMerge) admit only paths under an outside entry of main's project file; a rule page or a
// .claude folder, at any depth, is never one of them, whatever outside lists and in any spelling.
import { treeId, diffNames } from './land-git.mjs';
import { norm } from './protected.mjs';
import { RULE_PAGE } from './rule-block.mjs';
import {
  refuse, requireClean, loadBranch, mergeBase, requireNoAttribution, startMerge, finishMerge, composeMessage, noteFor,
} from './landing.mjs';

export const OUTSIDE_LINE = 'Not reviewed: land outside lands code the method does not gate, and gated code must not depend on it.';

export async function landOutside(c) {
  const branch = `outside/${c.name}`;
  requireClean(c.root);
  const sha = loadBranch(c.root, branch);
  const baseId = treeId(c.root, mergeBase(c.root, c.head, sha, branch));
  const branchId = treeId(c.root, sha);
  const names = diffNames(c.root, baseId, branchId);
  if (names.length === 0) refuse(`${branch} changes nothing from its merge base`);
  // A rule page or a .claude folder at any depth, in any spelling, is never an outside path.
  const segs = (p) => norm(p).split('/');
  const page = names.find((p) => segs(p).at(-1) === norm(RULE_PAGE));
  if (page !== undefined) refuse(`${page} is the rule page, which land outside never lands`);
  const local = names.find((p) => segs(p).at(-1) === 'claude.local.md');
  if (local !== undefined) refuse(`${local} is a rule page, which land outside never lands`);
  const claude = names.find((p) => segs(p).includes('.claude'));
  if (claude !== undefined) refuse(`${claude} is under .claude/, which land outside never lands`);
  const note = [OUTSIDE_LINE, noteFor(c)].filter((x) => x !== null).join('\n\n');
  const message = composeMessage(c.message, { note });
  requireNoAttribution(message);
  const mergedId = startMerge(c, sha, branch);
  await finishMerge(c, { mergedId, edits: new Map(), rules: { form: 'outside', baseId, branchId }, branch, message, sha });
  c.lines.push(OUTSIDE_LINE);
}
