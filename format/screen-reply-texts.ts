// Fifty-eight harmless texts a reply can hold, each with what becomes of it on its way to the reader. Made-up data.
// Anything with the shape of a key is put together from parts.

/** 'whole': nothing is taken out. 'number' and 'key': damaged on purpose, and what is found there. */
export type Becomes = 'whole' | 'number' | 'key';

const path = (...parts: string[]): string => parts.join('/');
const dashed = (...parts: string[]): string => parts.join('-');

/** Two made-up UUIDs. The second has figures in its middle that alone would read as a number. */
export const UUID = dashed('3fa9c1d2', 'b27d', '4e8b', 'a5c3', '07de92a14b6c');
export const UUID_FIGURES = dashed('3fa9c111', '1234', '4609', '8cf4', '07de92a14b6c');

const whole: string[] = [
  'see mac/live/desk.ts:120-140',
  'see mac/live/desk.ts:1200-1400',
  path('', 'Users', 'someone', 'Projects', 'app', 'src', 'index.ts'),
  path('', 'Users', 'someone', 'Projects', 'lantern2', 'mac', 'live', 'desk.ts'),
  'docs/superpowers/plans/2026-12-23-lantern-program.md',
  path('docs', 'superpowers', 'plans', '2026-12-23-Lantern-program.md'),
  path('site', 'src', 'components', 'Card2', 'PanelListHeader.tsx'),
  '.tool/worktrees/panel-view-sound-layout-73e5c1',
  path('https:', '', 'host.example', 'owner', 'repo', 'blob', 'main', 'lib', 'Internal2', 'reader.js#L10'),
  'commit 9d4e1b7a',
  'commit 9d4e1b7a0c6f2853ae91b4d7c05e8f2a13647980',
  `uuid ${UUID}`,
  `uuid ${UUID_FIGURES}`,
  'version 4.176.0, then v26.13.1',
  'runtime 26.13.1-nightly20261223',
  'at 2026-12-23 15:20',
  'at 2026-12-23T15:20:07.123Z',
  'at 23-12-2026',
  'at 23 12 2026',
  'at 20261223',
  'at 23.12.2026 or 12/23/2026',
  'from 2026-12-23 15:20 - 16:40',
  '15:20-16:40 and 09:00 - 17:30',
  '1766499600000 ms',
  '16,000 characters, 593,478 cuts',
  'EUR 1,250.00 and $51.25',
  '2024 2025 2026 were good',
  '2024-2026',
  '10-12, 14-18, 20-22',
  'npm i vitest@5.0.0',
  'npm i @types/node@26.0.0',
  "import x from '@scope/pkg'",
  'node_modules/@types/node/index.d.ts',
  'git clone git@host.example:owner/repo.git',
  'uses: actions/checkout@v4',
  'uses: actions/checkout@v4.2.0',
  '@media (max-width: 600px)',
  'user@host:~$ ls',
  'sha256-' + 'AbCdEf0123456789'.repeat(3).slice(0, 43) + '=',
  'model-alpha-5-6 and beta-oss-120b',
  path('piece', dashed('panel-checks', 'Round2', 'of-the-reader-list')),
  'CONSTANT_NAME_WITH_A_LONG_TAIL_AND_MORE_2',
  "test('a number', () => { expect(f(1)).toBe(2) })",
  '| 1200 | 1400 | 1600 |',
  '|------|------|',
  '0.123456789',
  '192.168.100.200',
];

const numbers: string[] = [
  'lines 1020-1043 of it',
  'commit 12345678',
  '16 000 000 bytes',
  '12345678 bytes',
  'sizes 10 20 30 40 50',
  '1 2 3 4 5 6 7 8',
  'rows (1) (2) (3) (4) (5) (6) (7) (8)',
  'ports 3000 8080',
  'id 400000000001',
  'ISBN 978-0-00-000000-2',
];

/** A long name of words with no slash. It holds no address and no number, so only the look for keys takes it out. */
const keys: string[] = [['TEST_that_a_long_name', 'of_a_case_stays_2'].join('_')];

export const TEXTS: { text: string; becomes: Becomes }[] = [
  ...whole.map((text) => ({ text, becomes: 'whole' as const })),
  ...numbers.map((text) => ({ text, becomes: 'number' as const })),
  ...keys.map((text) => ({ text, becomes: 'key' as const })),
];
