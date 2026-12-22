import { configDefaults, defineConfig } from 'vitest/config';

const exclude = [...configDefaults.exclude, '.claude/**'];

// With CHECK_REPORTS set, scripts/check also wants a JSON report; the default reporter stays.
export function reportOptions(env: Record<string, string | undefined>) {
  const dir = env.CHECK_REPORTS;
  if (!dir) return {};
  return { reporters: [...configDefaults.reporters, 'json'], outputFile: { json: `${dir}/vitest.json` } };
}

export default defineConfig({
  test: {
    ...reportOptions(process.env),
    globals: true,
    env: { TZ: 'Pacific/Auckland' },
    projects: [
      { extends: true, test: { name: 'processes', include: ['mac/**/*.test.ts', 'deploy/**/*.test.ts'], exclude, testTimeout: 60_000 } },
      { extends: true, test: { name: 'guard', include: ['guard/**/*.test.ts'], exclude, pool: 'forks', testTimeout: 60_000 } },
      { extends: true, test: { name: 'rest', include: ['**/*.test.ts'], exclude: [...exclude, 'mac/**', 'deploy/**', 'guard/**'] } },
    ],
  },
});
