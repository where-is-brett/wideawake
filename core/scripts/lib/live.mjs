// What is in flight: the branches that hold work not on main, read against the records on main.
import { git, gitTry, refTree, changedPaths } from './tree.mjs';
import { loadRecords, settingFor } from './records.mjs';
import { mainOf } from './main-ref.mjs';

function branchList(root) {
  let out;
  try {
    out = git(root, 'for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads/piece/', 'refs/heads/stream/', 'refs/heads/feature/');
  } catch (e) {
    throw new Error(`cannot read the branch list: ${e.message}`);
  }
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [commit, ref] = line.split(' ');
      return { name: ref.slice('refs/heads/'.length), commit };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// Paths the branch changes from its merge base with main to its tip, which is the commit git listed:
// a name looked up again can give another branch's commit.
function workOf(root, commit, main, mainTree) {
  const tip = refTree(root, commit);
  const base = (gitTry(root, 'merge-base', main, commit) ?? '').trim();
  return changedPaths(base ? refTree(root, base) : mainTree, tip);
}

export function liveReport(root) {
  const branches = branchList(root);
  const main = mainOf((args) => git(root, ...args));
  const mainTree = refTree(root, main);
  const records = loadRecords(mainTree);
  const ctx = records.ctx;
  if (ctx === null) return records.problems.join('\n');
  const PLANS = ctx ? `${ctx.plans}/` : '';

  const rows = new Map();
  for (const s of records.streams) {
    for (const f of s.features) {
      for (const r of f.rows) rows.set(r.piece, { row: r, stream: s.stream, feature: f.key });
    }
  }
  const waitingTurn = (piece) => {
    for (const b of records.briefs) {
      if (b.kind !== 'piece' || b.state !== 'open' || b.piece !== piece) continue;
      const t = b.turns.filter((x) => x.needs === ctx.principal && x.answer.kind === 'none').sort((x, y) => x.n - y.n)[0];
      if (t) return { brief: b.brief, n: t.n };
    }
    return null;
  };

  const lines = [];
  for (const { name, commit } of branches) {
    const paths = workOf(root, commit, main, mainTree);
    if (paths.length === 0) continue;
    if (name.startsWith('stream/')) {
      lines.push(`${name}: work not on main`);
    } else if (name.startsWith('feature/')) {
      lines.push(`old branch ${name}: work not on main`);
    } else {
      const piece = name.slice('piece/'.length);
      const hit = rows.get(piece);
      if (!hit) {
        lines.push(`${name}: no row on main`);
        continue;
      }
      const wait = waitingTurn(piece);
      const status = hit.row.status;
      if (status === 'next') {
        lines.push(wait ? `${name}: parked, waits on ${ctx.principal} at ${wait.brief}#T${wait.n}` : `${name}: brainstorming`);
      } else if (status === 'agreed') {
        lines.push(`${name}: building`);
      } else {
        lines.push(`${name}: ${status} on main, work not on main`);
      }
      if (wait) {
        const v = settingFor(records.settings, 'ahead', hit.stream, hit.feature);
        const where = `while ${wait.brief}#T${wait.n} waits on ${ctx.principal} and ahead_of_principal is ${v}`;
        if ((v === 'off' || v === 'draft') && paths.some((p) => p.startsWith(PLANS))) {
          lines.push(`flag: ${name} holds a plan ${where}`);
        }
        if (v !== 'build' && paths.some((p) => ![`docs/`, `${ctx.root}/`, `${ctx.specs}/`, PLANS].some((d) => p.startsWith(d)))) {
          lines.push(`flag: ${name} holds code ${where}`);
        }
      }
    }
  }
  return lines.length ? lines.join('\n') : 'Nothing in flight.';
}
