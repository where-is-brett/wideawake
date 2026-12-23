// The seven parts of scripts/check, which GitHub runs side by side, at most five of them at once. The division follows
// measured times. scripts/check --part takes the node:test files from here,
// vitest.config.ts the folder of the part courier, and scripts/ci-workflow.ts the jobs of the workflow.
// The type check, the two scans and the dry runs belong to the part rest.
import { globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Part {
  name: string;
  runner: 'vitest' | 'node';
}

export const PARTS: Part[] = [
  { name: 'courier', runner: 'vitest' },
  { name: 'rest', runner: 'vitest' },
  // The guard's files have a part of their own, away from the rest: each must leave its temp folder empty.
  { name: 'guard', runner: 'vitest' },
  { name: 'core-a', runner: 'node' },
  { name: 'core-b', runner: 'node' },
  { name: 'core-sha256', runner: 'node' },
  { name: 'core-sha256-upgrade', runner: 'node' },
];

// The Vitest files of the part courier. The part guard has the guard's (vitest.config.ts), the part rest every other one.
export const COURIER = 'mac/courier/';

const CORE = 'core/scripts/test/';
// The core files that have a part of their own, by the part's name, and the name that divides the others.
const ALONE: Record<string, string> = {
  'core-sha256': 'sha256-run.test.mjs',
  'core-sha256-upgrade': 'sha256-upgrade-run.test.mjs',
};
const SPLIT = 'hooks';

// The node:test files of a core part.
export function partFiles(root: string, name: string): string[] {
  const files = (folder: string): string[] =>
    globSync(`${folder}**/*.test.{js,cjs,mjs,ts,cts,mts}`, { cwd: root }).sort();
  const alone = Object.values(ALONE).map((f) => CORE + f);
  if (Object.hasOwn(ALONE, name)) return files(CORE).filter((f) => f === CORE + ALONE[name]);
  const others = files(CORE).filter((f) => !alone.includes(f));
  if (name === 'core-a') return others.filter((f) => f.slice(CORE.length) < SPLIT);
  // shadow/ is an optional folder of more tests; there may be none.
  if (name === 'core-b') return [...others.filter((f) => f.slice(CORE.length) >= SPLIT), ...files('shadow/')];
  throw new Error(`no node:test files for the part ${name}`);
}

if (import.meta.main) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  for (const file of partFiles(root, process.argv[2] ?? '')) console.log(file);
}
