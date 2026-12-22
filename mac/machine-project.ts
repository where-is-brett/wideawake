import { parseMachineList } from '../machine/list.ts';

export type ResolvedProject = { id: string; repo: string; base: string; site: string | null };

// One project of a machine list: its repository, its base folder (the spool lives in <base>/spool) and its site.
// A project with no spool is not a dashboard project, so it is unknown here.
export function resolveProject(listText: string, id: string): ResolvedProject | { error: 'machine list refused' | 'unknown project' } {
  const parsed = parseMachineList(listText);
  if ('unknownFormat' in parsed || parsed.problems.length > 0) return { error: 'machine list refused' };
  const p = parsed.list.projects.find((x) => x.id === id);
  if (p === undefined || p.spool === undefined) return { error: 'unknown project' };
  return { id: p.id, repo: p.repo, base: p.spool, site: p.site ?? null };
}

const isValue = (v: string | undefined): v is string => v !== undefined && !v.startsWith('--');

// The two global options lead the command line, both or neither, in either order.
export function splitGlobal(argv: string[]): { list: string; project: string; rest: string[] } | { rest: string[] } | 'usage' {
  const first = argv[0];
  if (first !== '--list' && first !== '--project') return { rest: argv };
  const other = first === '--list' ? '--project' : '--list';
  if (argv[2] !== other || !isValue(argv[1]) || !isValue(argv[3])) return 'usage';
  const list = first === '--list' ? argv[1] : argv[3];
  const project = first === '--list' ? argv[3] : argv[1];
  return { list, project, rest: argv.slice(4) };
}
