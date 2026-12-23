import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEV_TOOLS, devToolsFor } from './dev-tools.mjs';

const made = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-tools-'));
after(() => fs.rmSync(made, { recursive: true, force: true }));

test('a folder that holds usr/bin/git is named as the developer folder', () => {
  const folder = path.join(made, 'there');
  fs.mkdirSync(path.join(folder, 'usr', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'usr', 'bin', 'git'), '');
  assert.deepEqual(devToolsFor(folder), { DEVELOPER_DIR: folder });
});

test('a folder that is not there, or holds no git, adds nothing', () => {
  assert.deepEqual(devToolsFor(path.join(made, 'absent')), {});
  assert.deepEqual(devToolsFor(made), {});
});

test('the constant is empty, or names a folder that holds usr/bin/git', () => {
  if (Object.keys(DEV_TOOLS).length === 0) return;
  assert.deepEqual(Object.keys(DEV_TOOLS), ['DEVELOPER_DIR']);
  assert.ok(fs.existsSync(path.join(DEV_TOOLS.DEVELOPER_DIR, 'usr', 'bin', 'git')));
});
