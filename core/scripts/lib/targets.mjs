// The paths the method keeps for itself, shared by init and land install.
import { FIXED_PROTECTED, norm } from './protected.mjs';

// Why a path the principal chose may not be used, or null: under .git or .claude, or being or
// holding a fixed protected entry, compared by norm.
export function reachesKept(p) {
  const n = norm(p).replace(/\/+$/, '');
  if (n.split('/').includes('.git')) return 'holds a .git folder, which init never writes';
  for (const d of ['.git', '.claude']) {
    if (n === d || n.startsWith(`${d}/`)) return `is under ${d}/, which init never writes`;
  }
  for (const f of FIXED_PROTECTED.map((e) => norm(e).replace(/\/+$/, ''))) {
    if (n === f) return `is the protected ${f}`;
    if (f.startsWith(`${n}/`)) return `holds the protected ${f}`;
  }
  return null;
}
