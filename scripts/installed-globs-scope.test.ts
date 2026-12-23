// The installed-files globs only choose what the check reads. The Mac installer takes its
// adapter's files from adapters/<name>/deploy/mac/ alone, or a project's own three from its
// deploy/mac/, so an example adapter's Mac files are checked but can never be installed.
import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const installer = readFileSync(join(root, 'mac', 'install', 'wideawake-install'), 'utf8');

test('the installer reads its adapter files only from adapters/<name>/deploy/mac/, and a project\'s three from deploy/mac/', () => {
  const own = ['deploy/mac/courier.plist', 'deploy/mac/settings', 'deploy/mac/wake.plist'];
  const refs = installer.match(/[^\s'"()]*deploy\/mac\/[^\s'"()]*/g) ?? [];
  expect(refs.length).toBeGreaterThan(0);
  expect(refs.filter((r) => own.includes(r)).sort()).toEqual(own);
  for (const r of refs) if (!own.includes(r)) expect(r).toMatch(/^adapters\/\$adapter\/deploy\/mac\/[a-z.]+$/);
});

test('the installer never names the examples folder', () => {
  expect(installer).not.toMatch(/examples/);
});

test('only the installed-files check reads the globs', () => {
  const user = readFileSync(join(root, 'scripts', 'installed-files.ts'), 'utf8');
  expect(user).toMatch(/for \(const g of INSTALLED_GLOBS\)/);
  expect(installer).not.toMatch(/INSTALLED_GLOBS|installed-files/);
});
