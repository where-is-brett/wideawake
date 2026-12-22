// The running version: the version folder this code sits in, and whether it is the installed one.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION_RE, versionDir } from './version.mjs';

// Two folders above core/scripts/: the version folder's root.
export const OWN_ROOT = fs.realpathSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..'));

export function readOwnVersion(root) {
  let text;
  try {
    text = fs.readFileSync(path.join(root, 'VERSION'), 'utf8');
  } catch {
    return { value: null, problems: [`${path.join(root, 'VERSION')}: cannot be read`] };
  }
  const v = text.replace(/\n$/, '');
  if (!VERSION_RE.test(v)) return { value: null, problems: [`${path.join(root, 'VERSION')}: is not MAJOR.MINOR.PATCH`] };
  return { value: v, problems: [] };
}

const isLink = (p) => {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
};

// null when `root` is the installed folder for `version` under `home`; otherwise one line saying why not.
export function installedHere(root, home, version) {
  if (typeof version !== 'string' || !VERSION_RE.test(version)) return `${String(version)} is not a version`;
  const dir = versionDir(home, version);
  for (const p of [path.join(home, '.wideawake'), path.join(home, '.wideawake', 'versions'), dir]) {
    if (isLink(p)) return `${p} is a link`;
  }
  let a;
  let b;
  try {
    a = fs.realpathSync(root);
    b = fs.realpathSync(dir);
  } catch {
    return `${dir} is not installed, or ${root} cannot be read`;
  }
  if (a !== b) return `this code is in ${a}, not in the installed ${dir}`;
  return null;
}
