import { configDefaults, defineConfig } from 'vitest/config';

import { COURIER } from './scripts/check-parts.ts';

const exclude = [...configDefaults.exclude, '.claude/**'];
const GUARD_INSTALL = 'mac/install/guard-install.test.ts';

// With CHECK_REPORTS set, scripts/check also wants a JSON report; the default reporter stays.
export function reportOptions(env: Record<string, string | undefined>) {
  const dir = env.CHECK_REPORTS;
  if (!dir) return {};
  return { reporters: [...configDefaults.reporters, 'json'], outputFile: { json: `${dir}/vitest.json` } };
}

// scripts/check --part courier runs the courier's files alone, --part guard those of the guard, and --part rest
// every other one. Vitest's own --exclude does not reach the projects below, so it is said here.
const part = process.env.CHECK_VITEST_PART;
if (part !== undefined) {
  if (part !== 'courier' && part !== 'rest' && part !== 'guard') throw new Error('CHECK_VITEST_PART must be courier, rest or guard');
  // To stderr, so that neither the JSON report nor the output of vitest list holds it.
  console.error(`vitest.config.ts: CHECK_VITEST_PART=${part}, so this run has only that part's files`);
  // Read once, then gone: a test that starts Vitest again, on files of another part, must get them all.
  delete process.env.CHECK_VITEST_PART;
}
const processes = part === 'courier' ? [`${COURIER}**/*.test.ts`] : ['mac/**/*.test.ts', 'deploy/**/*.test.ts'];
const notRest = part === 'rest' ? [`${COURIER}**`] : [];

const projects = [
  { extends: true as const, test: { name: 'processes', include: processes, exclude: [...exclude, ...notRest, GUARD_INSTALL], testTimeout: 60_000 } },
  // The guard's installer test is one of these: each file here must leave its temp folder empty.
  { extends: true as const, test: { name: 'guard', include: ['guard/**/*.test.ts', GUARD_INSTALL], exclude, setupFiles: ['guard/fixtures/own-tmp.ts'], pool: 'forks' as const, testTimeout: 60_000 } },
  { extends: true as const, test: { name: 'rest', include: ['**/*.test.ts'], exclude: [...exclude, 'mac/**', 'deploy/**', 'guard/**'], testTimeout: 60_000 } },
];
const inPart: Record<string, string[]> = { courier: ['processes'], guard: ['guard'], rest: ['processes', 'rest'] };

export default defineConfig({
  test: {
    ...reportOptions(process.env),
    globals: true,
    env: { TZ: 'Pacific/Auckland' },
    projects: projects.filter((p) => part === undefined || inPart[part]?.includes(p.test.name)),
  },
});
