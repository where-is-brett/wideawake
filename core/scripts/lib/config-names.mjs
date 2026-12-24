// The keys of git's configuration that name a driver, filter or hook. A key is split at its first and
// its last dot: what stands between is the name, whatever it holds, the empty name too.
import { refuse } from './refusal.mjs';

// { section, name, variable }, section and variable in lower case, the name as written; null for a key
// with one dot or none.
export function splitKey(key) {
  const first = key.indexOf('.');
  const last = key.lastIndexOf('.');
  if (first === last) return null;
  return { section: key.slice(0, first).toLowerCase(), name: key.slice(first + 1, last), variable: key.slice(last + 1).toLowerCase() };
}

// The keys whose value git runs as a program, and the word the refusal uses for each. A hook's event
// too: git stops at it when the hook has no command and is not disabled.
const PROGRAMS = {
  hook: ['a hook', ['command', 'event']],
  filter: ['a filter', ['clean', 'smudge', 'process']],
  merge: ['a merge driver', ['driver']],
};

// The split keys of `git config --list --name-only -z`, taken as bytes. A program is switched off by its
// name, and node cannot put a name that is not UTF-8 into the environment: such a key is refused. With
// `odd: 'leave out'` it is left out of the answer instead, and its program stays on.
export function programKeys(out, { odd } = {}) {
  const keys = [];
  for (let from = 0, to = out.indexOf(0); to !== -1; from = to + 1, to = out.indexOf(0, from)) {
    const raw = out.subarray(from, to);
    const text = raw.toString('utf8');
    const key = splitKey(text);
    if (key === null) continue;
    const [what, variables] = Object.hasOwn(PROGRAMS, key.section) ? PROGRAMS[key.section] : [null, []];
    if (variables.includes(key.variable) && !Buffer.from(text, 'utf8').equals(raw)) {
      if (odd === 'leave out') continue;
      refuse(`${what} in the repository's git configuration has a name that is not UTF-8`);
    }
    keys.push(key);
  }
  return keys;
}
