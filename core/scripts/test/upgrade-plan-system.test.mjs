// plan-upgrade in the system form: the installed folder's own copy prints the settle, and land takes
// it with only the answer and its day filled in.
import { after } from 'node:test';
import { test } from './clean-node.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import { HANDOVER } from '../lib/move.mjs';
import { landYaml, makeRepo, sh, show, write } from './land-kit.mjs';
import { wideawakeRepo } from './install-kit.mjs';
import { repoSource, installVersion } from './root-installer-kit.mjs';
import { PROJECT_CHECK, holdScripts, scriptFor } from './handover-kit.mjs';
import { answeredText, blocks } from './upgrade-plan-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const LAND = path.join(path.dirname(fileURLToPath(import.meta.url)), 'land-system-at.mjs');
const ME = process.getuid();
const VERSION = '0.1.1';

// The installed tree is made read-only to this test, and needs write back before it can be removed.
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-system-')));
after(() => {
  execFileSync('/bin/chmod', ['-R', 'u+w', base]);
  fs.rmSync(base, { recursive: true, force: true });
});
const folder = (name) => {
  fs.mkdirSync(path.join(base, name));
  return path.join(base, name);
};

test('in the system form the installed copy prints the settle, and land takes it', { timeout: 600_000 }, () => {
  const over = folder('over');
  const sys = path.join(over, 'sysroot');
  fs.mkdirSync(sys);
  const script = (n) => scriptFor(n, { sys, uid: ME, up: [over], trust: over });
  const src = repoSource(VERSION, {
    edit(dir) {
      for (const n of HANDOVER) fs.writeFileSync(path.join(dir, 'core/scripts/handover', n), `${script(n)}# a tea stand note\n`);
    },
  });
  const installed = installVersion(sys, src, { projects: ['tea-stand'] });
  assert.equal(installed.status, 0, installed.stderr);
  const upstream = wideawakeRepo([{ version: VERSION, hash: src.hash }]);
  const yaml = `${landYaml({ check: PROJECT_CHECK })
    .replace(/^wideawake: .*$/m, `wideawake: ${VERSION}`)
    .replace(/^core_hash: .*$/m, `core_hash: ${src.hash}`)}core_from: system\n`;
  const dir = makeRepo({ extra: { 'wideawake.yaml': yaml, 'CLAUDE.md': placeRuleBlock('# Rules\n', readProject(yaml).value).value } });
  holdScripts(dir, { text: script });
  execFileSync('/bin/chmod', ['-R', 'a-w', over]);

  const system = { root: sys, rootUid: ME, up: [over] };
  const env = { ...cleanEnvCarryingNothing(), HOME: folder('home'), TMPDIR: folder('tmp'), ...DEV_TOOLS };
  const node = (...args) => spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', env, timeout: 300_000 });
  const own = path.join(sys, VERSION, 'core', 'scripts', 'plan-upgrade.mjs');
  const child = path.join(folder('child'), 'run.mjs');
  fs.writeFileSync(child, `import { run } from ${JSON.stringify(pathToFileURL(own).href)};\nprocess.exitCode = await run(['--from', ${JSON.stringify(upstream)}], { system: ${JSON.stringify(system)}, now: new Date('2026-12-01T12:00:00Z') });\n`);

  const r = node(child);
  assert.deepEqual([r.status, r.stderr], [0, '']);
  assert.match(r.stdout, /^This landing takes the files Wideawake 0\.1\.1 hands over, and changes scripts\/check, scripts\/land, scripts\/status\.\n/);
  assert.ok(r.stdout.endsWith(`\nWhen it has landed, run this again: node ${own} --from ${upstream}\n`), r.stdout);
  assert.deepEqual(fs.readdirSync(env.TMPDIR), []);

  const printed = blocks(r.stdout);
  const day = /^- Asked: (.*)$/m.exec(printed.brief)[1];
  write(dir, { [printed.file]: printed.brief });
  sh(dir, 'add', printed.file);
  sh(dir, 'commit', '-q', '-m', 'Ask about the files');
  write(dir, { [printed.file]: answeredText(printed, day, 'yes') });
  const message = path.join(folder('message'), 'message.txt');
  fs.writeFileSync(message, printed.message.replace('<the answer>', 'yes').replace('<YYYY-MM-DD>', day));
  const landed = node(LAND, day, JSON.stringify(system), 'upgrade', VERSION, '--from', upstream, '-F', message);
  assert.equal(landed.status, 0, `${landed.stdout}${landed.stderr}`);
  for (const n of HANDOVER) assert.equal(show(dir, 'HEAD', `scripts/${n}`), `${script(n)}# a tea stand note\n`);
  const again = node(child);
  assert.deepEqual([again.status, again.stdout], [0, 'the project is on 0.1.1 and holds everything it hands over\n'], again.stderr);
});
