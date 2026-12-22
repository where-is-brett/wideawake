import type { Probe, Stat } from './probe.ts';

export function writableByUser(s: Stat, u: { uid: number; gids: number[] }): boolean {
  if (s.uid === u.uid) return true;
  if ((s.mode & 0o020) !== 0 && u.gids.includes(s.gid)) return true;
  return (s.mode & 0o002) !== 0;
}

function elementsOf(path: string): string[] {
  const parts = path.split('/').filter((x) => x !== '');
  const out = ['/'];
  for (let i = 1; i <= parts.length; i++) out.push('/' + parts.slice(0, i).join('/'));
  return out;
}

export function chainProblems(
  p: Probe,
  path: string,
  adminUid?: number,
  show: (el: string) => string = (el) => el,
): { problems: string[]; cannotTell?: string } {
  const who = p.user();
  const problems: string[] = [];
  for (const el of elementsOf(path)) {
    const seen = p.stat(el);
    if (!seen.ok) {
      if (seen.why === 'absent') continue;
      return { problems, cannotTell: `${show(el)}: ${seen.reason}` };
    }
    const s = seen.value;
    if (s.kind === 'link') {
      problems.push(`${show(el)} is a link`);
      continue;
    }
    const problem = ownershipProblem(s, who, adminUid);
    if (problem !== undefined) problems.push(`${show(el)}${problem}`);
  }
  return { problems };
}

// The tail of the problem line for one element owned outside root and the admin login, or open to writing.
export function ownershipProblem(s: Stat, who: { uid: number; gids: number[] }, adminUid?: number): string | undefined {
  if (s.uid !== 0 && s.uid !== adminUid) return ' is not owned by root or the admin login';
  if (writableByUser(s, who)) return " can be written by the sessions' user";
  // The groups the system reports can be cut short and leave out nested ones, so any group but wheel counts.
  if ((s.mode & 0o020) !== 0 && s.gid !== 0) return ' can be written by a group other than wheel';
  return undefined;
}
