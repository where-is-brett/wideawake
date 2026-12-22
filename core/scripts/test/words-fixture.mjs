// Shared by the words tests: the fixture project file carried over, and a stub rule block.
import { FIXTURE_YAML } from './fixture.mjs';
import { wordsContext } from '../lib/words.mjs';

// The fixture project file with the rule-block lists a landing reads: protected paths and a
// plain ahead_of_principal default.
export const CARRIED_YAML = (ahead = 'off') =>
  FIXTURE_YAML.replace(/ahead_of_principal:[\s\S]*$/, `protected: [scripts/, CLAUDE.md]\nahead_of_principal:\n  default: ${ahead}\n`);

// The words context of the carried project file.
export const WCTX = wordsContext(CARRIED_YAML());

const START = '<!-- wideawake:start -->';
const END = '<!-- wideawake:end -->';

// A stub: the lines between exactly one start line and one later end line, or null.
export const RULE_BLOCK = {
  page: 'CLAUDE.md',
  extract(text) {
    if (text === null || text === undefined) return null;
    const lines = text.split('\n');
    const starts = [];
    const ends = [];
    lines.forEach((l, i) => {
      if (l === START) starts.push(i);
      else if (l === END) ends.push(i);
    });
    if (starts.length !== 1 || ends.length !== 1 || ends[0] <= starts[0]) return null;
    return lines.slice(starts[0] + 1, ends[0]).join('\n');
  },
};
