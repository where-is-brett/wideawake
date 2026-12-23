import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Made-up test files for guard/leaves-nothing.test.ts, under the real setup file. No other run picks them up.
export default defineConfig({
  test: {
    root: fileURLToPath(new URL('../../..', import.meta.url)),
    include: ['guard/fixtures/leaves/*.fixture.ts'],
    setupFiles: ['guard/fixtures/own-tmp.ts'],
    pool: 'forks',
  },
});
