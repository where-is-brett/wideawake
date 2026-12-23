// What the upgrade-trial test files share: the version, the project, a trial, and what a trial that passes
// or is refused leaves.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTrial } from '../lib/trial.mjs';
import { treeWith, writeBlob } from '../lib/land-git.mjs';
import { live } from '../lib/landing.mjs';
import { BRIEF, PRD, brief, makeRepo, mkTmp, sh, stream } from './land-kit.mjs';
import { tmpHome, versionCopy } from './install-kit.mjs';
import { today } from './frozen-kit.mjs';

export const HANDOVER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'handover');
export const VERSION = '0.1.1';
export const JSON_FILE = 'docs/product/status.json';
export const MD_FILE = 'docs/product/status.md';
export const STATUS_PATHS = [JSON_FILE, MD_FILE];
export const CANNOT = `Wideawake ${VERSION} cannot run this project: scripts/`;

// ---- the version and the project ----

// Changes one text in a file of the version copy; the text must be there.
export const swap = (rel, from, to) => (dir) => {
  const file = path.join(dir, 'core', 'scripts', rel);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes(from), `${rel} holds: ${from}`);
  fs.writeFileSync(file, text.replace(from, () => to));
};

export function version(edit) {
  const home = tmpHome();
  return { home, ...versionCopy(home, VERSION, { edit }) };
}

// A project on main, pinned to an older version, with the version copy's three scripts. `tree` is
// what would land: the version lines moved to the copy, and a stream page changed, so that the
// status files on main are not the ones the new tree asks for.
export function project(v, { dir: to = null, briefState = 'open', format } = {}) {
  const scripts = Object.fromEntries(['status', 'land', 'check'].map((n) => [`scripts/${n}`, fs.readFileSync(path.join(HANDOVER, n), 'utf8')]));
  let root = makeRepo({
    yaml: { check: null },
    format,
    extra: { ...scripts, [BRIEF]: brief({ state: briefState }).replace('updated: 2026-11-21', `updated: ${today()}`) },
  });
  for (const p of Object.keys(scripts)) fs.chmodSync(path.join(root, p), 0o755);
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'the three scripts');
  if (to !== null) {
    fs.renameSync(root, to);
    root = to;
  }
  const yaml = fs.readFileSync(path.join(root, 'wideawake.yaml'), 'utf8');
  const moved = yaml.replace(/^wideawake: .*$/m, `wideawake: ${VERSION}`).replace(/^core_hash: .*$/m, `core_hash: ${v.hash}`);
  const tree = withEdits(root, sh(root, 'rev-parse', 'HEAD^{tree}').trim(), [
    ['wideawake.yaml', moved],
    [PRD, stream({ state: 'Building more. Updated 2026-11-27.' })],
  ]);
  return { root, tree };
}
export const withEdits = (root, tree, edits) => treeWith(root, tree, new Map(edits));
export const script = (root, body) => ({ oid: writeBlob(root, Buffer.from(`#!/bin/sh\n${body}\n`)), mode: '100755' });

// ---- the project is untouched ----

// Every entry under `dir` with its mode and bytes. `skip` leaves an entry out.
export function walk(dir, skip, rel = '', out = []) {
  for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
    const p = rel === '' ? name : `${rel}/${name}`;
    if (skip(p, name)) continue;
    const full = path.join(dir, p);
    const st = fs.lstatSync(full);
    if (st.isDirectory()) {
      out.push(`${p}/`);
      walk(dir, skip, p, out);
    } else {
      const bytes = st.isSymbolicLink() ? fs.readlinkSync(full) : fs.readFileSync(full);
      out.push(`${p} ${st.mode.toString(8)} ${crypto.createHash('sha256').update(bytes).digest('hex')}`);
    }
  }
  return out;
}

// HEAD, refs, index, config, hooks, packs and the files. Loose objects alone are left out. `status`
// may refresh the index, so it is read outside the two walks.
export function statusOf(root) {
  return [sh(root, 'rev-parse', 'HEAD'), sh(root, 'status', '--porcelain', '-uall')];
}
export function filesOf(root) {
  const common = sh(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  return {
    git: walk(common, (p) => /^objects\/[0-9a-f]{2}$/.test(p)),
    files: walk(root, (p, name) => name === '.git'),
  };
}

// Runs the trial and ends every row the same way: the project is as it was, and no trial folder, nor
// anything else, is left in the temp folder. `made` is each trial folder as `live` was told of it.
export async function trial(v, p, { tree = p.tree, timeout } = {}) {
  const tmp = fs.realpathSync(mkTmp('trial-tmp-'));
  const made = [];
  const live = new Proxy(
    { child: null, pgid: null, trial: null },
    {
      set(o, key, value) {
        if (key === 'trial' && value !== null) made.push({ path: value, mode: fs.statSync(value).mode & 0o7777 });
        o[key] = value;
        return true;
      },
    },
  );
  const status = statusOf(p.root);
  const files = filesOf(p.root);
  const was = process.env.TMPDIR;
  let result;
  process.env.TMPDIR = tmp;
  try {
    result = await runTrial({ root: p.root, treeId: tree, version: VERSION, statusPaths: STATUS_PATHS, home: v.home, live, ...(timeout === undefined ? {} : { timeout }) });
  } finally {
    if (was === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = was;
  }
  assert.deepEqual(filesOf(p.root), files, 'the project is untouched');
  assert.deepEqual(statusOf(p.root), status, 'HEAD and the status are as they were');
  assert.deepEqual(fs.readdirSync(tmp), [], 'nothing is left in the temp folder');
  assert.deepEqual({ child: live.child, pgid: live.pgid, trial: live.trial }, { child: null, pgid: null, trial: null });
  for (const f of made) assert.equal(fs.existsSync(f.path), false, 'the trial folder is gone');
  return { ...result, made, tmp };
}

// A pass: no problem, and a final tree the project's own store holds, which is the tree tried with
// the two status files returned.
export function passed(p, r, tree = p.tree) {
  assert.equal(r.problem, null);
  assert.deepEqual([...r.status.keys()].sort(), STATUS_PATHS);
  for (const [file, text] of r.status) assert.equal(sh(p.root, 'cat-file', 'blob', `${r.treeId}:${file}`), text);
  const changed = sh(p.root, 'diff-tree', '-r', '--name-only', '--no-renames', tree, r.treeId).split('\n').filter(Boolean);
  assert.deepEqual(changed.filter((f) => !STATUS_PATHS.includes(f)), []);
  return r;
}

export function refused(r, problem) {
  if (problem instanceof RegExp) assert.match(String(r.problem), problem);
  else assert.equal(r.problem, problem);
  assert.equal(r.status, null);
  assert.equal(r.treeId, null);
}
export const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
export const names = (name, rest = '') => new RegExp(`^${escaped(`${CANNOT}${name}: `)}${rest}`);
