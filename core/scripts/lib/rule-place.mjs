// The rule page's block re-placed for a tree whose project file changed. It reads the page from the
// tree it is given (re-place, never create: a tree with no rule page gets none) and the landed
// project; a project that does not load is left to the rules, which refuse that landing themselves.
import { refTree } from './tree.mjs';
import { gitIn } from './land-git.mjs';
import { loadProject } from './project.mjs';
import { placeRuleBlock } from './pages.mjs';
import { RULE_PAGE } from './rule-block.mjs';

const PROJECT_FILE = 'wideawake.yaml';

export const NOT_UTF8 = `${RULE_PAGE} is not UTF-8; Wideawake places its block only in a UTF-8 page`;

// Whether the bytes decode as UTF-8 with no invalid sequence. A check only: callers keep decoding
// the text as they did, so a byte order mark is treated as before.
export function isUtf8(bytes) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

// The bytes of a blob, by id.
export const blobBytes = (root, oid) => gitIn(root, ['cat-file', 'blob', oid], { buffer: true });

export function blockEdits(c, treeId) {
  const edits = new Map();
  const mainT = refTree(c.root, c.mainTree);
  const tree = refTree(c.root, treeId);
  if (mainT.oid(PROJECT_FILE) === tree.oid(PROJECT_FILE)) return { edits, refusal: null };
  const project = loadProject(tree).value;
  if (project === null) return { edits, refusal: null };
  const page = tree.read(RULE_PAGE);
  if (page === null) return { edits, refusal: null };
  if (!isUtf8(blobBytes(c.root, tree.oid(RULE_PAGE)))) return { edits, refusal: `refused: ${NOT_UTF8}` };
  const placed = placeRuleBlock(page, project);
  if (placed.value === null) {
    return { edits, refusal: `refused: ${RULE_PAGE}: the Wideawake block cannot be placed: ${placed.problems[0]}` };
  }
  if (placed.value !== page) edits.set(RULE_PAGE, placed.value);
  return { edits, refusal: null };
}
