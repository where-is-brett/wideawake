import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { loadLists } from './export-lists.ts';
import { exportedPaths } from './export-tree.ts';

// The shape the release uses: the adapters folder is private, and the general adapter inside it is not.
const scratch = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'export-adapters-'));
function kept(tracked: string[]): string[] {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, JSON.stringify({
    allow: ['README.md', 'adapters/records/'], private: ['adapters/'], words: ['quillbrook'], oldNames: ['oldnest'],
    hosts: ['ledger.quillbrook.example'], ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'], labels: ['com.oldnest.courier'], zones: 'none',
  }));
  const root = scratch();
  execFileSync('/usr/bin/git', ['init', '-q', root]);
  return exportedPaths(['README.md', ...tracked], loadLists(file, root)).map((e) => e.path);
}

test('the general adapter is exported from a private adapters folder', () => {
  expect(kept(['adapters/records/map.ts', 'adapters/records/fixtures/quiet/a.md'])).toEqual([
    'README.md', 'adapters/records/fixtures/quiet/a.md', 'adapters/records/map.ts',
  ]);
});

test('any other adapter is held back, one with a name that only begins the same included', () => {
  expect(kept(['adapters/some-project/index.ts', 'adapters/records-old/map.ts', 'adapters/records.ts', 'adapters/README.md'])).toEqual(['README.md']);
});
