import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The shared hashing helper is plain JavaScript under core/, which this repository's type check must not read.
const dirHash = createRequire(import.meta.url)('../core/scripts/lib/version.mjs').dirHash as (
  dir: string,
  opts: { scope: boolean },
) => { hash: string | null; problems: string[] };

const CLI = path.resolve(import.meta.dirname, 'export.ts');
const VERSION = '0.1.0';
const scratch = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'export-approved-'));

function git(cwd: string, args: string[]): void {
  execFileSync('/usr/bin/git', args, {
    cwd,
    env: {
      PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com',
    },
  });
}

// Exports a made-up tagged repository whose release entry carries this Approved line.
function exportWith(approved: string): { status: number | null; out: string; err: string; folder: string } {
  const repo = scratch();
  fs.mkdirSync(path.join(repo, 'core'));
  fs.writeFileSync(path.join(repo, 'core', 'x.mjs'), 'export const x = 1;\n');
  fs.writeFileSync(path.join(repo, 'VERSION'), `${VERSION}\n`);
  const { hash } = dirHash(repo, { scope: true });
  fs.writeFileSync(path.join(repo, 'CHANGELOG.md'), `# Change log\n\n## ${VERSION} (2026-01-02)\nHash: ${hash}\nApproved: ${approved}\n`);
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['add', '--all']);
  git(repo, ['commit', '-q', '-m', 'seed']);
  git(repo, ['tag', `v${VERSION}`]);
  const lists = path.join(scratch(), 'lists.json');
  fs.writeFileSync(lists, JSON.stringify({
    allow: ['core/', 'VERSION', 'CHANGELOG.md'], private: ['secret/'], words: ['quillbrook'], oldNames: ['oldnest'],
    hosts: ['ledger.quillbrook.example'], ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'], labels: ['com.oldnest.courier'], zones: 'none',
  }));
  const folder = path.join(scratch(), 'out');
  const r = spawnSync(process.execPath, [CLI, VERSION, folder, '--author', 'Example Person <person@example.com>', '--lists', lists], {
    cwd: repo, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: scratch(), TMPDIR: os.tmpdir() },
  });
  return { status: r.status, out: r.stdout, err: r.stderr, folder };
}

describe('the release entry\'s Approved line', () => {
  for (const placeholder of ['<waiting for the maintainer>', 'the maintainer, <date>']) {
    it(`a placeholder stops the export: ${placeholder}`, { timeout: 120_000 }, () => {
      const r = exportWith(placeholder);
      expect(r.status).toBe(1);
      expect(r.out).toMatch(/CHANGELOG\.md.*approval/);
      // As with every finding, the files stay for reading; no commit or tag is made of them.
      expect(fs.existsSync(path.join(r.folder, '.git'))).toBe(false);
    });
  }

  it('a filled-in line lets it through', { timeout: 120_000 }, () => {
    const r = exportWith('the maintainer, 2026-01-02');
    expect(r.err).toBe('');
    expect(r.status).toBe(0);
    expect(fs.existsSync(path.join(r.folder, 'CHANGELOG.md'))).toBe(true);
  });
});
