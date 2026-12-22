import { exportRun } from './export-git.ts';
import { Refusal, listsPath, loadLists } from './export-lists.ts';
import { checkFiles, formatFindings, hardGit, readTree, selectExport, wantPath } from './export-tree.ts';

const NOT_CHECKED = 'nothing was checked';

export function report(argv: string[], env: NodeJS.ProcessEnv, cwd: string): { code: number; out: string; err: string } {
  try {
    const at = argv.indexOf('--report');
    const rev = at >= 0 ? argv[at + 1] : undefined;
    if (rev === undefined || rev === '') throw new Refusal('--report needs a revision');
    const rest = argv.filter((_, i) => i !== at && i !== at + 1);
    const listsAt = rest.indexOf('--lists');
    const stray = listsAt < 0 ? rest : rest.filter((_, i) => i !== listsAt && i !== listsAt + 1);
    if (stray.length > 0) throw new Refusal('unknown argument');
    let root: string;
    try {
      root = String(hardGit(cwd, ['rev-parse', '--show-toplevel'])).trim();
    } catch {
      throw new Refusal('not inside a git repository');
    }
    const lists = loadLists(listsPath(argv, env), root);
    const tree = readTree(root, rev, wantPath(lists));
    const { exported, findings } = selectExport(tree.files, lists);
    const all = [...findings, ...checkFiles(exported, lists, {})];
    return { code: all.length > 0 ? 1 : 0, out: formatFindings(all, lists) + '\n', err: '' };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const full = message.endsWith(NOT_CHECKED) ? message : `${message}: ${NOT_CHECKED}`;
    return { code: 2, out: '', err: full + '\n' };
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const result = args.includes('--report') ? report(args, process.env, process.cwd()) : exportRun(args, process.env, process.cwd());
  process.stdout.write(result.out);
  process.stderr.write(result.err);
  process.exitCode = result.code;
}
