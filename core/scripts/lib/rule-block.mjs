// The rule block the landing reads: the block functions of pages.mjs, joined to the harness's rule page.
import { RULE_PAGE } from '../../harness/claude.mjs';
import { extractRuleBlock, checkRuleBlock } from './pages.mjs';
import { norm } from './protected.mjs';

export { RULE_PAGE };

export const RULE_BLOCK_OF = { page: RULE_PAGE, extract: extractRuleBlock };

// null, or 'refused: <first problem>'. Only a rule page that changed, and that has no readable
// block on either side, is checked; project is main's.
export function ruleBlockSound({ before, after, changed, project }) {
  const page = after.read(RULE_PAGE);
  const touched = changed.some((p) => norm(p) === norm(RULE_PAGE)) || before.read(RULE_PAGE) !== page;
  if (!touched) return null;
  if (extractRuleBlock(before.read(RULE_PAGE)) !== null || extractRuleBlock(page) !== null) return null;
  const problems = checkRuleBlock(page, project, RULE_PAGE);
  return problems.length === 0 ? null : `refused: ${problems[0]}`;
}
