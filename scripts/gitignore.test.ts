import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function git(args: string[]) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8' });
}

const ignored = [
  '.dev.vars',
  'site/.dev.vars',
  '.dev.vars.preview',
  '.env',
  '.env.local',
  'deploy/.env.production',
  '.claude/settings.local.json',
];

const notIgnored = ['.env.example', '.dev.vars.example', 'site/.dev.vars.example'];

for (const path of ignored) {
  test(`${path} is ignored`, () => {
    expect(git(['check-ignore', '-q', '--no-index', path]).status).toBe(0);
  });
}

for (const path of notIgnored) {
  test(`${path} is not ignored`, () => {
    expect(git(['check-ignore', '-q', '--no-index', path]).status).toBe(1);
  });
}

test('no tracked file is ignored', () => {
  const run = git(['ls-files', '-ci', '--exclude-standard']);
  expect(run.status).toBe(0);
  expect(run.stdout).toBe('');
});
