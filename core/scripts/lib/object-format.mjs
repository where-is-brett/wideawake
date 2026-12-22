// The object format of a repository: SHA-1 or SHA-256, read once. Object ids are 40 or 64 lower-case
// hex characters, and the landing's temporary git directory is made in the same format.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { cleanEnv, cleanEnvCarryingNothing } from './tree.mjs';
import { Refusal } from './refusal.mjs';

const refusal = (line) => new Refusal(`refused: ${line}`);

const LENGTH = { sha1: 40, sha256: 64 };

// 'sha1' or 'sha256'. The compatibility setting is read first, and under the same rules as every
// other git call here (the repository's own config only: user and system config are not read): a
// repository that sets it is refused whatever its value, and so is one whose configuration git cannot
// read. Git's own answer is never echoed.
export function objectFormat(root) {
  const cfg = spawnSync('git', ['config', '--get', 'extensions.compatObjectFormat'], { cwd: root, encoding: 'utf8', env: cleanEnvCarryingNothing(), stdio: ['ignore', 'pipe', 'ignore'] });
  if (cfg.status === 0) throw refusal('the repository sets extensions.compatObjectFormat; Wideawake reads one object format only');
  if (cfg.status !== 1) throw refusal("git cannot read the repository's configuration");
  const r = spawnSync('git', ['rev-parse', '--show-object-format'], { cwd: root, encoding: 'utf8', env: cleanEnv(root), stdio: ['ignore', 'pipe', 'ignore'] });
  const answer = r.status === 0 ? String(r.stdout).trim() : '';
  if (answer !== 'sha1' && answer !== 'sha256') throw refusal("the repository's object format is not one Wideawake reads");
  return answer;
}

export function idLength(format) {
  return LENGTH[format];
}

export function isObjectId(s, format) {
  return typeof s === 'string' && /^[0-9a-f]+$/.test(s) && s.length === idLength(format);
}

// A fresh, empty git directory of the given format that borrows only the object store `objects` (an
// alternate): none of the repository's own config is read. Returns the git directory.
export function borrowingGitDir(tmp, format, objects) {
  const env = { ...cleanEnvCarryingNothing(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1' };
  const work = path.join(tmp, 'g');
  const r = spawnSync('git', ['init', '-q', '--template=', `--object-format=${format}`, work], { cwd: tmp, env, encoding: 'utf8' });
  // git's own message names the folder; a fixed line instead
  if (r.status !== 0) throw new Error('git could not make a working folder');
  const gitDir = path.join(work, '.git');
  fs.mkdirSync(path.join(gitDir, 'objects', 'info'), { recursive: true });
  fs.writeFileSync(path.join(gitDir, 'objects', 'info', 'alternates'), `${objects}\n`);
  return gitDir;
}
