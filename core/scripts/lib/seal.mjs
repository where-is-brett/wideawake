// A seal records the identity of files before a check runs and compares it afterwards. Each entry holds
// the inode, the change time (to the nanosecond), the mode, the size and, for a file or a link, the
// sha256 of its content. No process running as the user can set a change time back, so a write that is
// put back, or a folder renamed and renamed back, still shows. A path that is missing is recorded as
// missing, so its later appearance differs too.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sha256Of = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function recordOf(p) {
  let st;
  try {
    st = fs.lstatSync(p, { bigint: true });
  } catch {
    return null;
  }
  let sha256 = null;
  try {
    if (st.isFile()) sha256 = sha256Of(fs.readFileSync(p));
    else if (st.isSymbolicLink()) sha256 = sha256Of(fs.readlinkSync(p, { encoding: 'buffer' }));
  } catch {
    sha256 = null;
  }
  return { ino: st.ino, ctime: st.ctimeNs, mode: st.mode, size: st.size, sha256 };
}

// `paths` are relative to `dir`; '.' is `dir` itself. Returns a Map from each path to its record, or
// null when the path is missing.
export function sealOf(dir, paths) {
  const seal = new Map();
  for (const p of [...paths].sort()) seal.set(p, recordOf(p === '.' ? dir : path.join(dir, p)));
  return seal;
}

const same = (a, b) => {
  if (a === null || b === null) return a === b;
  return a.ino === b.ino && a.ctime === b.ctime && a.mode === b.mode && a.size === b.size && a.sha256 === b.sha256;
};

// The first path, in sorted order, whose record differs between two seals (a side that lacks the path
// counts as missing), or null.
export function sealDiff(a, b) {
  const names = [...new Set([...a.keys(), ...b.keys()])].sort();
  for (const n of names) if (!same(a.get(n) ?? null, b.get(n) ?? null)) return n;
  return null;
}

// '.' and every entry under `dir`, as paths relative to it. Links are listed, never followed.
export function entriesUnder(dir) {
  const out = ['.'];
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
      const r = rel === '' ? name : `${rel}/${name}`;
      out.push(r);
      if (fs.lstatSync(path.join(dir, r)).isDirectory()) walk(r);
    }
  };
  walk('');
  return out;
}

export { sha256Of };
