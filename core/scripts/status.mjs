// The status command: writes status.json and status.md from the records. --live prints what is in
// flight; --check fails on a broken record. The files sit in the records folder of the project file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitTry, narrowProcessPath, narrowToTop } from './lib/tree.mjs';
import { cleanTree } from './lib/attrs.mjs';
import { Refusal } from './lib/refusal.mjs';
import { registryFor } from './lib/kinds.mjs';
import { loadRecords } from './lib/records.mjs';
import { checkRecords } from './lib/checks.mjs';
import { buildStatus, statusJsonText, renderStatusMd } from './lib/report.mjs';

export const filteredLine = (p) => `${p} has a filter attribute, and Wideawake does not read filtered records`;

// The lines of `status --check` and the paths read as filtered, from the working tree read with filtered
// records collected. A path that was collected gets exactly one line, and no other line names it.
// Throws a Refusal or an Error as the readers do; `run` prints those, `check` makes a stage line.
export function checkLines(root) {
  const tree = cleanTree(root, { filtered: 'collect' });
  const rec = loadRecords(tree);
  const problems = checkRecords(tree);
  const jsonFile = rec.ctx ? `${rec.ctx.root}/status.json` : null;
  const mdFile = rec.ctx ? `${rec.ctx.root}/status.md` : null;
  // The status files are compared with a fresh run only on main (the landing writes them there);
  // an owner branch may not commit them, so off main only the records are checked.
  // The full name: with a tag main beside the branch, the short one is heads/main.
  const branch = (gitTry(root, 'symbolic-ref', '-q', 'HEAD') ?? '').trim();
  // With a record unread the fresh run means nothing, so the comparison is skipped.
  if (rec.ctx !== null && tree.filtered.size === 0 && (branch === 'refs/heads/main' || branch === 'refs/heads/master')) {
    for (const [file, make] of [
      [jsonFile, () => statusJsonText(tree)],
      [mdFile, () => renderStatusMd(buildStatus(tree))],
    ]) {
      const have = tree.read(file);
      if (have === null) problems.push(`${file}: missing`);
      else if (have !== make()) problems.push(`${file}: differs from a fresh run`);
    }
  }
  return { lines: withFiltered(problems, tree.filtered), filtered: tree.filtered };
}

// `lines` without any line whose subject is a collected path (it starts with `<path>:`),
// then one line for each of those paths. A line about another file that mentions a path stays.
export function withFiltered(lines, filtered) {
  const paths = [...filtered].sort();
  const about = (l) => paths.some((p) => l.startsWith(`${p}:`));
  // the filtered line is added once, also when `lines` already holds it (check passes status's lines in)
  const kept = lines.filter((l) => !about(l) && !paths.some((p) => l === filteredLine(p)));
  return [...kept, ...paths.map(filteredLine)];
}

// What to print for an error thrown anywhere in the body: a fixed line, never a stack.
function failure(e) {
  const first = String(e?.message ?? e).split('\n')[0];
  if (e instanceof Refusal) console.error(`status: refused: ${first.replace(/^refused: /, '')}`);
  // a system error's message names the file; its code (EACCES, ENOSPC, ...) does not
  else if (typeof e?.code === 'string') console.error(`status: error: ${e.code}`);
  else console.error(`status: error: ${first}`);
  return 2;
}

// Returns the exit code; a promise of it for --live.
export function run(argv, cwd = process.cwd()) {
  const arg = argv[0];
  if (arg !== undefined && arg !== '--check' && arg !== '--live') {
    console.error(`status: unknown argument ${arg}`);
    return 2;
  }
  let root = null;
  try {
    const { started } = narrowProcessPath(cwd);
    const top = gitTry(cwd, 'rev-parse', '--show-toplevel');
    if (top !== null) {
      root = top.replace(/\n$/, '');
      narrowToTop(root, started);
    }
  } catch (e) {
    return failure(e);
  }
  if (root === null) {
    console.error('status: not in a git repository');
    return 2;
  }
  try {
    const code = body(arg, root);
    return code instanceof Promise ? code.catch(failure) : code;
  } catch (e) {
    return failure(e);
  }
}

// The lines the extras a project has on add to `status`: information only, never a change of exit code.
export const extraStatusLines = (registry, root, project) => registry.statusLines.flatMap((f) => f(root, project));

function body(arg, root) {
  if (arg === '--live') {
    return import('./lib/live.mjs').then(async ({ liveReport }) => {
      console.log(await liveReport(root));
      return 0;
    });
  }
  if (arg === '--check') {
    const { lines } = checkLines(root);
    for (const p of lines) console.log(p);
    return lines.length ? 1 : 0;
  }
  const tree = cleanTree(root);
  const rec = loadRecords(tree);
  const jsonFile = rec.ctx ? `${rec.ctx.root}/status.json` : null;
  const mdFile = rec.ctx ? `${rec.ctx.root}/status.md` : null;
  if (rec.ctx === null) {
    for (const p of rec.problems) console.log(p);
    return 1;
  }
  const status = buildStatus(tree);
  fs.mkdirSync(path.join(root, rec.ctx.root), { recursive: true });
  fs.writeFileSync(path.join(root, jsonFile), JSON.stringify(status, null, 2) + '\n');
  fs.writeFileSync(path.join(root, mdFile), renderStatusMd(status));
  console.log(`wrote ${jsonFile} and ${mdFile}`);
  for (const l of extraStatusLines(registryFor(rec.project), root, rec.project)) console.log(l);
  if (rec.top.roadmap === null) console.log('no roadmap yet');
  for (const w of status.plan?.warnings ?? []) console.log(`warning: ${w}`);
  for (const [kind, n] of Object.entries(rec.skipped)) console.log(`skipped ${n} brief(s) of kind "${kind}": extra off`);
  return 0;
}

// Run directly: compare real paths, so a symlinked path to this file still runs the command.
function runDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (runDirectly()) {
  process.exitCode = await run(process.argv.slice(2));
}
