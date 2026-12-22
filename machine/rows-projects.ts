import * as path from 'node:path';
import type { MachineList } from './list.ts';
import { chainProblems, ownershipProblem } from './owners.ts';
import type { Probe } from './probe.ts';
import { shown, shownIn, type Row } from './row.ts';
import { managedFiles } from './rows-files.ts';

const ADMIN = 'You, at the admin login: ';
const MAX_ENTRIES = 10000;
const SHOWN = 20;

function cannotTell(part: string, reason: string, at: string): Row {
  return { part, status: 'cannot tell', detail: [`not checked: ${reason}`], you: [`You: check '${at}' by hand`] };
}

const PROBLEM_TAILS = [
  ' is a link',
  ' is not owned by root or the admin login',
  " can be written by the sessions' user",
  ' can be written by a group other than wheel',
];

function elementOf(problem: string): string {
  for (const t of PROBLEM_TAILS) if (problem.endsWith(t)) return problem.slice(0, problem.length - t.length);
  return problem;
}

function isInside(p: string, folder: string): boolean {
  return p === folder || p.startsWith(folder + '/');
}

export function versionsRow(p: Probe, list: MachineList): Row {
  const part = 'Installed versions';
  const folder = list.versions;
  if (folder === undefined) {
    return {
      part,
      status: 'missing',
      detail: ['no versions= line in the machine list'],
      you: [
        `${ADMIN}add a line versions=<folder> to the machine list when a project first uses the system form of install`,
      ],
    };
  }
  const top = p.stat(folder);
  if (!top.ok) {
    if (top.why === 'absent') {
      return {
        part,
        status: 'missing',
        detail: [`no folder at ${folder}`],
        you: [`${ADMIN}sudo mkdir -p '${folder}' && sudo chown root:wheel '${folder}' && sudo chmod 755 '${folder}'`],
      };
    }
    return cannotTell(part, top.reason, folder);
  }
  const chain = chainProblems(p, folder, list.adminUid);
  if (chain.cannotTell !== undefined) return cannotTell(part, chain.cannotTell, folder);
  // Each problem keeps its element apart from its line, so a printed name never decides where it sits.
  const found: { el: string; line: string }[] = chain.problems.map((line) => ({ el: elementOf(line), line }));
  const who = p.user();

  let seen = 0;
  const stack: string[] = top.value.kind === 'folder' ? [folder] : [];
  while (stack.length > 0) {
    const at = stack.pop()!;
    const names = p.list(at);
    if (!names.ok) {
      if (names.why === 'absent') continue;
      return cannotTell(part, shownIn(`${at}: ${names.reason}`, at), shown(at));
    }
    for (const n of [...names.value].sort().reverse()) {
      seen++;
      if (seen > MAX_ENTRIES) return cannotTell(part, `more than ${MAX_ENTRIES} entries`, folder);
      const child = path.join(at, n);
      const s = p.stat(child);
      if (!s.ok) {
        if (s.why === 'absent') continue;
        return cannotTell(part, shownIn(`${child}: ${s.reason}`, child), shown(child));
      }
      if (s.value.kind === 'link') {
        found.push({ el: child, line: `${shown(child)} is a link` });
        continue;
      }
      const problem = ownershipProblem(s.value, who, list.adminUid);
      if (problem !== undefined) found.push({ el: child, line: `${shown(child)}${problem}` });
      if (s.value.kind === 'folder') stack.push(child);
    }
  }
  const problems = found.map((f) => f.line);

  if (problems.length === 0) {
    return {
      part,
      status: 'present',
      detail: [`${folder} and its ${seen} entries are owned by root or the admin login and closed to the sessions' user`],
      you: [],
    };
  }
  const detail = problems.slice(0, SHOWN);
  if (problems.length > SHOWN) detail.push(`and ${problems.length - SHOWN} more`);
  const you: string[] = [];
  const insideProblem = found.some((f) => isInside(f.el, folder));
  if (insideProblem) {
    you.push(`${ADMIN}sudo chown -R root:wheel '${folder}' && sudo chmod -R go-w '${folder}'`);
  }
  const above = new Set(found.map((f) => f.el).filter((e) => !isInside(e, folder)));
  for (const e of above) you.push(`${ADMIN}make '${e}' owned by root and closed to the sessions' user`);
  return { part, status: 'stale', detail, you };
}

type Kind = 'project' | 'user' | 'managed';

const GLOB = /[*?[]/;

function clean(p: string): string {
  const n = path.posix.normalize(p);
  return n.length > 1 && n.endsWith('/') ? n.slice(0, -1) : n;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function at(obj: unknown, ...keys: string[]): unknown {
  let cur = obj;
  for (const k of keys) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur)) return undefined;
    if (!Object.hasOwn(cur, k)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

function resolveHomeOrAbsolute(e: string, home: string): string | undefined {
  if (e === '~') return clean(home);
  if (e.startsWith('~/')) return clean(path.posix.join(home, e.slice(2)));
  if (e.startsWith('//')) return clean(e.slice(1));
  if (e.startsWith('/')) return clean(e);
  return undefined;
}

export function writePaths(
  json: unknown,
  kind: Kind,
  projectRoot: string,
  home: string,
): { paths: string[]; unresolved: string[] } {
  const paths: string[] = [];
  const unresolved: string[] = [];

  for (const e of strings(at(json, 'sandbox', 'filesystem', 'allowWrite'))) {
    if (GLOB.test(e)) {
      unresolved.push(e);
      continue;
    }
    const abs = resolveHomeOrAbsolute(e, home);
    if (abs !== undefined) {
      paths.push(abs);
      continue;
    }
    if (kind === 'managed') {
      unresolved.push(e);
      continue;
    }
    const base = kind === 'project' ? projectRoot : path.posix.join(home, '.claude');
    paths.push(clean(path.posix.join(base, e)));
  }

  for (const e of strings(at(json, 'permissions', 'additionalDirectories'))) {
    const abs = GLOB.test(e) ? undefined : resolveHomeOrAbsolute(e, home);
    if (abs === undefined) unresolved.push(e);
    else paths.push(abs);
  }
  return { paths, unresolved };
}

function below(p: string, parent: string): boolean {
  return parent === '/' ? p !== '/' : p.startsWith(parent + '/');
}

// The disk ignores case by default, so the comparison does too.
export function reaches(p: string, folder: string): boolean {
  const a = clean(p).toLowerCase();
  const b = clean(folder).toLowerCase();
  return a === b || below(a, b) || below(b, a);
}

// The path with its deepest existing folder made real and the rest put back; undefined when none can be.
function realForm(p: Probe, written: string): string | undefined {
  let at = clean(written);
  let rest = '';
  for (;;) {
    const r = p.realpath(at);
    if (r.ok) return clean(rest === '' ? r.value : path.posix.join(r.value, rest));
    if (r.why !== 'absent' || at === '/') return undefined;
    rest = rest === '' ? path.posix.basename(at) : path.posix.join(path.posix.basename(at), rest);
    at = path.posix.dirname(at);
  }
}

// Both forms of a path: as written, and real when that differs.
function forms(p: Probe, written: string): string[] {
  const real = realForm(p, written);
  return real === undefined || real === clean(written) ? [written] : [written, real];
}

// A reach on the written or the real form counts.
function reachesAny(a: string[], b: string[]): boolean {
  return a.some((x) => b.some((y) => reaches(x, y)));
}

function elementsOf(p: string): string[] {
  const parts = p.split('/').filter((x) => x !== '');
  return parts.map((_, i) => '/' + parts.slice(0, i + 1).join('/'));
}

// A link owned by root is the system's own (as /tmp, /var and /etc are) and is passed over;
// any other link, or a folder that cannot be looked at, stops the walk. Absent folders are passed over.
function walkProblem(p: Probe, writePath: string): 'link' | 'denied' | undefined {
  for (const el of elementsOf(writePath)) {
    const s = p.stat(el);
    if (!s.ok) {
      if (s.why === 'absent') continue;
      return 'denied';
    }
    if (s.value.kind === 'link' && s.value.uid !== 0) return 'link';
  }
  return undefined;
}

type Source = { file: string; kind: Kind; json: unknown };
type Loaded = { sources: Source[] } | { tell: string; file: string };

function load(p: Probe, files: string[], kind: Kind): Loaded {
  const sources: Source[] = [];
  for (const f of files) {
    const read = p.readText(f);
    if (!read.ok) {
      if (read.why === 'absent') continue;
      return { tell: `${shown(f)} cannot be read`, file: f };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(read.value);
    } catch {
      return { tell: `${shown(f)} is not valid JSON`, file: f };
    }
    sources.push({ file: f, kind, json: parsed });
  }
  return { sources };
}

export function projectRows(p: Probe, list: MachineList): Row[] {
  const home = p.user().home;

  const managedList = managedFiles(p, list.managedSettings);
  const managed: Loaded =
    'reason' in managedList
      ? { tell: `${managedList.at} cannot be read`, file: managedList.at }
      : load(p, managedList.files, 'managed');
  const user = load(p, [path.join(home, '.claude', 'settings.json')], 'user');

  return list.projects.map((proj) => {
    const part = `Project ${proj.id}`;
    const tells: { reason: string; file: string }[] = [];
    const stale: string[] = [];
    const you: string[] = [];
    const addYou = (l: string) => {
      if (!you.includes(l)) you.push(l);
    };

    const repo = p.stat(proj.repo);
    if (!repo.ok) {
      if (repo.why === 'absent') {
        return {
          part,
          status: 'missing',
          detail: [`no folder at ${proj.repo}`],
          you: [
            `You: clone or make the repository at '${proj.repo}', then open the folder once in the app and answer its trust question yourself`,
          ],
        } satisfies Row;
      }
      return cannotTell(part, repo.reason, proj.repo);
    }

    const git = p.stat(path.join(proj.repo, '.git'));
    if (!git.ok) {
      if (git.why === 'absent') {
        stale.push(`${proj.repo} holds no .git`);
        addYou(`You: '${proj.repo}' is not a git repository; clone or make it there`);
      } else {
        tells.push({ reason: git.reason, file: path.join(proj.repo, '.git') });
      }
    }

    let spoolMissing = false;
    if (proj.spool !== undefined) {
      const sp = p.stat(proj.spool);
      if (!sp.ok) {
        if (sp.why === 'absent') {
          spoolMissing = true;
          addYou(
            `You: the dashboard's installer makes '${proj.spool}'; rerun it, or remove the spool line from the machine list`,
          );
        } else {
          tells.push({ reason: sp.reason, file: proj.spool });
        }
      }
    }

    const own = load(p, [path.join(proj.repo, '.claude', 'settings.json'), path.join(proj.repo, '.claude', 'settings.local.json')], 'project');
    const sources: Source[] = [];
    for (const l of [managed, user, own]) {
      if ('tell' in l) tells.push({ reason: l.tell, file: l.file });
      else sources.push(...l.sources);
    }

    // The project's own folders are written by its sessions whatever the settings say.
    const ownFolders: [string | undefined, string][] = [[proj.repo, 'folder'], [proj.spool, 'spool']];
    for (const [mine, which] of ownFolders) {
      if (mine === undefined) continue;
      for (const other of list.projects) {
        if (other.id === proj.id) continue;
        const targets: [string, string][] = [[other.repo, 'its repository']];
        if (other.spool !== undefined) targets.push([other.spool, 'its spool']);
        for (const [folder, what] of targets) {
          if (!reachesAny(forms(p, mine), forms(p, folder))) continue;
          stale.push(`'${mine}', this project's own ${which}, reaches ${other.id}, ${what}`);
          addYou("You: move one project's folder so they do not nest");
        }
      }
    }

    for (const s of sources) {
      const { paths, unresolved } = writePaths(s.json, s.kind, proj.repo, home);
      const f = shown(s.file);
      if (unresolved.length > 0) {
        tells.push({
          reason: `an entry in '${f}' that this checker cannot resolve (a relative or patterned path)`,
          file: s.file,
        });
      }
      const walked = paths.map((w) => walkProblem(p, w));
      const writeForms = paths.flatMap((w) => forms(p, w));
      if (walked.includes('link')) {
        tells.push({ reason: `a write path in '${f}' passes through a link`, file: s.file });
      }
      if (walked.includes('denied')) {
        tells.push({ reason: `a write path in '${f}' could not be followed`, file: s.file });
      }
      for (const other of list.projects) {
        if (other.id === proj.id) continue;
        const targets: [string, string][] = [[other.repo, 'its repository']];
        if (other.spool !== undefined) targets.push([other.spool, 'its spool']);
        for (const [folder, what] of targets) {
          if (!reachesAny(writeForms, forms(p, folder))) continue;
          stale.push(`'${f}' holds a write path that reaches ${other.id}, ${what}`);
          if (s.kind === 'project') {
            addYou(
              `You: remove the write path from '${f}' that reaches ${other.id}, or move one project's folder so they do not nest`,
            );
          } else {
            addYou(
              `${s.kind === 'managed' ? ADMIN : 'You: '}narrow the write path in '${f}' so it names one project's folder`,
            );
          }
        }
      }
    }

    if (tells.length > 0) {
      const seen = new Set<string>();
      const detail: string[] = [];
      const youTell: string[] = [];
      for (const t of tells) {
        const line = `not checked: ${t.reason}`;
        if (!seen.has(line)) {
          seen.add(line);
          detail.push(line);
        }
        const y = `You: check '${shown(t.file)}' by hand`;
        if (!youTell.includes(y)) youTell.push(y);
      }
      return { part, status: 'cannot tell', detail, you: youTell };
    }

    const detail = [...new Set(stale)];
    if (spoolMissing) detail.push(`no folder at ${proj.spool}`);
    if (stale.length > 0) return { part, status: 'stale', detail, you };
    if (spoolMissing) return { part, status: 'missing', detail, you };
    return { part, status: 'present', detail: [proj.repo], you: [] };
  });
}
