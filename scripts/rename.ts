// Changes the working name everywhere it is a name. The current name is read from
// scripts/rename-name.json; no form of it is written in this file.

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize } from 'node:path';

export type Forms = { slug: string; display: string; pascal: string; camel: string; upper: string };
export type RenameConfig = { name: string; display: string; identifier: string; kept: string[] };
export type FormLabel = 'slug' | 'display' | 'pascal' | 'camel' | 'upper' | 'other';
export type ClassName =
  | 'kept:snippet'
  | 'kept:project-file'
  | 'kept:install-folder'
  | 'kept:system-folder'
  | 'kept:key'
  | 'kept:key-line'
  | 'kept:key-weak'
  | 'environment'
  | 'pascal'
  | 'camel'
  | 'display'
  | 'command'
  | 'package'
  | 'installed'
  | 'record'
  | 'unsorted';
export type Occurrence = { line: number; col: number; form: FormLabel; cls: ClassName };
type Located = Occurrence & { start: number; end: number; owner: Owner };

// The classes that hold the identifier word: kept unless the --identifiers switch is on.
const isKept = (cls: ClassName): boolean => cls.startsWith('kept:');

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export function formsOf(name: string, display?: string): Forms {
  const parts = name.split('-');
  return {
    slug: name,
    display: display ?? parts.map(cap).join(' '),
    pascal: parts.map(cap).join(''),
    camel: parts[0] + parts.slice(1).map(cap).join(''),
    upper: parts.join('_').toUpperCase(),
  };
}

export function validName(name: string): boolean {
  return name.length >= 2 && name.length <= 32 && /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(name);
}

export function isRecord(path: string): boolean {
  const base = path.slice(path.lastIndexOf('/') + 1);
  return /^\d{4}-\d{2}-\d{2}-/.test(base);
}

const WORD = /[A-Za-z0-9_]/;
const endsWord = (s: string): boolean => s.length > 0 && WORD.test(s.charAt(s.length - 1));
const startsWord = (s: string): boolean => s.length > 0 && WORD.test(s.charAt(0));
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const patternOf = (slug: string): string => slug.split('-').map(escapeRe).join('[-_ ]?');

// After a member-access dot of an identifier, except `local.` (a job label, which is renamed).
const memberBefore = (b: string): boolean => /[A-Za-z0-9_\])]\??\.$/.test(b) && !/local\.$/.test(b);

function hasMemberKey(line: string, slug: string): boolean {
  for (const m of line.matchAll(new RegExp(`\\.${escapeRe(slug)}(?![A-Za-z0-9_])`, 'g'))) {
    if (memberBefore(line.slice(0, m.index + 1))) return true;
  }
  return false;
}

function labelOf(t: string, f: Forms): FormLabel {
  for (const k of ['slug', 'display', 'pascal', 'camel', 'upper'] as const) if (t === f[k]) return k;
  return 'other';
}

type Owner = 'both' | 'name' | 'identifier';

// The word as a whole quoted string, on a line that names installed folders: a joined path, a folder listing,
// or a list of words that also quotes `courier`. A quoted word on any other line is not sorted by this.
function isInstalledString(b: string, a: string, line: string): boolean {
  const quote = b.slice(-1);
  if (!/^['"`]$/.test(quote) || !a.startsWith(quote)) return false;
  return /(?<![\w.])join\(/.test(line) || /\breaddirSync\(/.test(line) || /(['"`])courier\1/.test(line);
}

// The package that a project installs: its name in a manifest written in code, the word given to npx, and its import
// path inside a regex, where the slash is escaped. An import path in plain code is sorted by its slash, as installed.
function isPackageName(b: string, a: string): boolean {
  if (/^\\\//.test(a)) return /['"|(]$/.test(b);
  const quote = b.slice(-1);
  return /^['"]$/.test(quote) && a.startsWith(quote) && /(?:\bname: |['"]--no-install['"], )['"]$/.test(b);
}

function classify(t: string, b: string, a: string, line: string, f: Forms, owner: Owner): ClassName {
  const keptOk = owner !== 'name';
  const renameOk = owner !== 'identifier';
  const alone = !endsWord(b) && !startsWord(a);
  const slug = t === f.slug;
  if (keptOk) {
    // The project file, its schema, its numbered forms and the notes page; also as written inside a regex (`\.`).
    if (/^\\?\.(schema\\?\.json|ya?ml)/i.test(a) || /^-(?:\d+\\?\.)*\d+\\?\.ya?ml/i.test(a) || /^-notes\\?\.md/i.test(a)) return 'kept:project-file';
    if (/(^|[\s~/'"`(=$:\\])\.$/.test(b)) return 'kept:install-folder';
    if (/\/usr\/local\/(etc|lib)\/$/.test(b)) return 'kept:system-folder';
  }
  if (labelOf(t, f) === 'other') return 'unsorted';
  if (keptOk) {
    if (slug && (/^"?:/.test(a) || memberBefore(b) || /\bval $/.test(b))) return 'kept:key';
    if (slug && alone && (/core_hash|core_from/.test(line) || hasMemberKey(line, f.slug))) return 'kept:key-line';
  }
  // The weak key's own test, shared with the two rules below that must not apply where it would.
  const weakKeyLine = keptOk && (/yaml/i.test(line) || line.includes(`${f.slug}:`));
  if (renameOk) {
    // Before `command`, which would otherwise take a backtick-quoted whole string.
    if (slug && alone && !weakKeyLine && isInstalledString(b, a, line)) return 'installed';
    if (t === f.upper && !endsWord(b) && (/^(_|-[A-Z])/.test(a) || (f.upper.includes('_') && alone))) return 'environment';
    if (t === f.pascal && !endsWord(b) && (/^([A-Za-z0-9]|-[A-Z])/.test(a) || f.pascal !== f.display)) return 'pascal';
    if (t === f.camel && !endsWord(b) && (/^[A-Z0-9]/.test(a) || f.camel !== f.slug)) return 'camel';
    if (t === f.display && !startsWord(a) && (!endsWord(b) || /\\[rnt]$/.test(b))) return 'display';
    if (slug && alone && isPackageName(b, a)) return 'package';
    if (slug && !endsWord(b) && (/^ (\[--|\(\[a-z|(fetch|init|install|doctor|preview|build|allowance|chat|lead|selftest|push|answers|answer-key|heavy|keeper)\b)/.test(a) || (b.endsWith('`') && a.startsWith('`')) || /bin\/$/.test(b))) return 'command';
    if (
      slug &&
      alone &&
      (a.startsWith('-') || b.endsWith('-') || b.endsWith('/') || a.startsWith('/') || /local\.$/.test(b) || b.endsWith('<') ||
        /^\\?\.(['"`]|\[|<|[A-Z]{6}|(test\\?\.)?ts\b)/.test(a) || /"name": "$/.test(b) || /^ (repository|repo)\b/.test(a) || (!weakKeyLine && /^ tree\b/.test(a) && /\ba $/.test(b)) || /\bcd $/.test(b) ||
        line.includes('git clone ') || (b.match(/`/g) ?? []).length % 2 === 1)
    ) {
      return 'installed';
    }
  }
  if (weakKeyLine && slug && alone) return 'kept:key-weak';
  return 'unsorted';
}

function scan(path: string, text: string, cfg: RenameConfig, ids = false): Located[] {
  const same = cfg.identifier === cfg.name;
  const nameForms = formsOf(cfg.name, cfg.display);
  const idForms = formsOf(cfg.identifier);
  const nameRe = new RegExp(patternOf(cfg.name), 'gi');
  const displayRe = new RegExp(escapeRe(cfg.display), 'gi');
  const idRe = new RegExp(patternOf(cfg.identifier), 'gi');
  // The name's own pattern first; the display text counts only where it is longer or starts earlier; no two overlap.
  const matchesIn = (line: string): { index: number; text: string; identifier: boolean }[] => {
    const all: { index: number; text: string; identifier: boolean }[] = [];
    for (const m of line.matchAll(nameRe)) all.push({ index: m.index, text: m[0], identifier: false });
    if (cfg.display !== '') for (const m of line.matchAll(displayRe)) all.push({ index: m.index, text: m[0], identifier: false });
    if (!same) for (const m of line.matchAll(idRe)) all.push({ index: m.index, text: m[0], identifier: true });
    all.sort((a, b) => a.index - b.index || b.text.length - a.text.length);
    const out: typeof all = [];
    let until = 0;
    for (const c of all) {
      if (c.index < until) continue;
      out.push(c);
      until = c.index + c.text.length;
    }
    return out;
  };
  const record = isRecord(path);
  const snippetRanges: [number, number][] = [];
  for (const s of cfg.kept) {
    if (s === '') continue;
    for (let at = text.indexOf(s); at !== -1; at = text.indexOf(s, at + 1)) snippetRanges.push([at, at + s.length]);
  }
  const found: Located[] = [];
  let offset = 0;
  text.split('\n').forEach((line, i) => {
    for (const m of matchesIn(line)) {
      const t = m.text;
      const col0 = m.index;
      const start = offset + col0;
      const end = start + t.length;
      const owner: Owner = same ? 'both' : m.identifier ? 'identifier' : 'name';
      const f = owner === 'identifier' ? idForms : nameForms;
      let cls: ClassName;
      if (record) cls = 'record';
      else if (snippetRanges.some(([s, e]) => start >= s && end <= e)) cls = 'kept:snippet';
      else cls = classify(t, line.slice(0, col0), line.slice(col0 + t.length), line, f, owner);
      const form = labelOf(t, f);
      // With the switch, a kept occurrence is renamed by its case; a case with no form to follow is never guessed.
      if (ids && owner !== 'name' && isKept(cls) && form === 'other') cls = 'unsorted';
      found.push({ line: i + 1, col: col0 + 1, form, cls, start, end, owner });
    }
    offset += line.length + 1;
  });
  return found;
}

export function sortText(path: string, text: string, cfg: RenameConfig, ids = false): Occurrence[] {
  return scan(path, text, cfg, ids).map(({ line, col, form, cls }) => ({ line, col, form, cls }));
}

export function rewriteText(path: string, text: string, cfg: RenameConfig, to: Forms, ids = false): string {
  const replacement: Partial<Record<ClassName, string>> = {
    environment: to.upper,
    pascal: to.pascal,
    camel: to.camel,
    display: to.display,
    command: to.slug,
    package: to.slug,
    installed: to.slug,
  };
  let out = text;
  // The identifier word's own case: lowercase to the slug, UPPER to the upper form, Pascal or capitalised to the Pascal form.
  const byForm: Partial<Record<FormLabel, string>> = { slug: to.slug, camel: to.slug, upper: to.upper, pascal: to.pascal, display: to.pascal };
  for (const o of scan(path, text, cfg, ids).reverse()) {
    const r = ids && isKept(o.cls) && o.owner !== 'name' ? byForm[o.form] : replacement[o.cls];
    if (r !== undefined) out = out.slice(0, o.start) + r + out.slice(o.end);
  }
  return out;
}

// ---- the run ----

const GIT = '/usr/bin/git';
const CONFIG_PATH = 'scripts/rename-name.json';
const USAGE = 'usage: scripts/rename <name> [--display "<text>"] [--dry-run] [--identifiers]';

export type RenameOpts = { display?: string; dryRun?: boolean; identifiers?: boolean };
export type UnsortedLine = { path: string; line: number; text: string };
export type Plan = {
  refusals: string[];
  alreadyNamed: boolean;
  counts: Partial<Record<ClassName, number>>;
  records: number;
  unsorted: UnsortedLine[];
  edits: string[];
  moves: { from: string; to: string }[];
  identifiers: boolean;
};
export type RenameResult = { ok: boolean; reasons: string[]; commit?: string; plan?: Plan };

// Git runs with no GIT_ variable from the caller's environment, so it acts on the repository at `root` and no other.
function git(root: string, args: string[]): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // The author and committer stay: they say who commits. Every other GIT_ variable goes.
  for (const k of Object.keys(env)) if (k.startsWith('GIT_') && !/^GIT_(AUTHOR|COMMITTER)_/.test(k)) delete env[k];
  return execFileSync(GIT, args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, env });
}

const DISPLAY_FORM = /^[A-Z0-9][A-Za-z0-9]*( [A-Z0-9][A-Za-z0-9]*)*$/;

function emptyPlan(): Plan {
  return { refusals: [], alreadyNamed: false, counts: {}, records: 0, unsorted: [], edits: [], moves: [], identifiers: false };
}

function readConfig(root: string): RenameConfig | undefined {
  try {
    const c = JSON.parse(readFileSync(join(root, CONFIG_PATH), 'utf8')) as Partial<RenameConfig>;
    if (typeof c.name === 'string' && typeof c.display === 'string' && typeof c.identifier === 'string' && Array.isArray(c.kept) && c.kept.every((s) => typeof s === 'string')) {
      return { name: c.name, display: c.display, identifier: c.identifier, kept: c.kept };
    }
  } catch {
    // reported below
  }
  return undefined;
}

const KEPT_CLASSES: ClassName[] = ['kept:snippet', 'kept:project-file', 'kept:install-folder', 'kept:system-folder', 'kept:key', 'kept:key-line', 'kept:key-weak'];

// A run to the name that is already the name (only the identifiers differ) keeps the display text it has.
function targetForms(cfg: RenameConfig, newName: string, opts: RenameOpts): Forms {
  return formsOf(newName, opts.display ?? (newName === cfg.name ? cfg.display : undefined));
}

function configText(c: RenameConfig): string {
  return `{ "name": ${JSON.stringify(c.name)}, "display": ${JSON.stringify(c.display)}, "identifier": ${JSON.stringify(c.identifier)}, "kept": ${JSON.stringify(c.kept)} }\n`;
}

export function planRename(root: string, newName: string, opts: RenameOpts): Plan {
  const plan = emptyPlan();
  const ids = opts.identifiers === true;
  plan.identifiers = ids;
  if (!validName(newName)) {
    plan.refusals.push(`invalid name "${newName}": use 2 to 32 characters, a-z, 0-9 and single hyphens, starting with a letter`);
    return plan;
  }
  if (ids && !/^[a-z][a-z0-9]*$/.test(newName)) {
    plan.refusals.push(`--identifiers needs a single word, a-z and 0-9 only: the identifier also stands as a member (project.<identifier>) and a YAML key, where a hyphen does not fit`);
    return plan;
  }
  const cfg = readConfig(root);
  if (cfg === undefined) {
    plan.refusals.push(`cannot read ${CONFIG_PATH}`);
    return plan;
  }
  if (newName === cfg.name && (!ids || newName === cfg.identifier)) {
    plan.alreadyNamed = true;
    return plan;
  }
  if (opts.display !== undefined) {
    const f = formsOf(newName);
    const dl = opts.display.toLowerCase();
    // The normal display (the Pascal form with spaces) is exempt; any other text that is a prefix of a form, or that a form leads, is not.
    const normal = opts.display.replace(/ /g, '') === f.pascal;
    const related = [f.slug, f.camel, f.pascal, f.upper].some((x) => x.toLowerCase().startsWith(dl) || dl.startsWith(x.toLowerCase()));
    if (!DISPLAY_FORM.test(opts.display) || [f.slug, f.camel, f.upper].includes(opts.display) || (!normal && related)) {
      plan.refusals.push(`invalid display ${JSON.stringify(opts.display)}: use capitalised words of letters and digits, one space apart, and not a prefix of, or led by, a form of the name`);
      return plan;
    }
  }
  const idSlug = cfg.identifier;
  if (newName !== idSlug && (newName.includes(idSlug) || idSlug.includes(newName))) {
    plan.refusals.push(`name ${newName} overlaps the identifier word ${idSlug}: a name must not contain it or sit inside it`);
    return plan;
  }
  const to = targetForms(cfg, newName, opts);
  if (opts.dryRun !== true && git(root, ['status', '--porcelain']) !== '') {
    plan.refusals.push('working tree is not clean: commit or remove every change first');
  }
  const listed = git(root, ['ls-files', '-v', '-z']).split('\0').filter((p) => p !== '');
  for (const entry of listed) {
    const tag = entry.charAt(0);
    if (tag === 'S') plan.refusals.push(`skip-worktree entry: ${entry.slice(2)}; clear it first`);
    else if (/[a-z]/.test(tag)) plan.refusals.push(`assume-unchanged entry: ${entry.slice(2)}; clear it first`);
  }
  const gitlinks = new Set(
    git(root, ['ls-files', '-s', '-z']).split('\0').filter((e) => e.startsWith('160000 ')).map((e) => e.slice(e.indexOf('\t') + 1)),
  );
  const tracked = git(root, ['ls-files', '-z']).split('\0').filter((p) => p !== '' && !gitlinks.has(p));
  const trackedSet = new Set(tracked);
  // A tracked link, wherever it is, as a path that a move must not pass through.
  const linkPaths = new Set<string>();
  for (const p of tracked) {
    try {
      if (lstatSync(join(root, p)).isSymbolicLink()) linkPaths.add(p);
    } catch {
      // a file missing from the tree is not a link
    }
  }
  // The new name as the scanner finds it: any case, an optional hyphen, underscore or space between parts, no word boundary.
  const collisions: { label: string; re: RegExp }[] = [{ label: newName, re: new RegExp(patternOf(newName), 'i') }];
  if (opts.display !== undefined) collisions.push({ label: to.display, re: new RegExp(escapeRe(to.display), 'i') });
  // A hit inside a span that the scanner sorts as the current name, in a class that is renamed, goes away with the run.
  const RENAMED = new Set<ClassName>(['environment', 'pascal', 'camel', 'display', 'command', 'package', 'installed']);
  if (ids) for (const c of KEPT_CLASSES) RENAMED.add(c);
  const collide = (where: string, text: string, withLine: boolean, occurrences: Located[]): void => {
    const spans = occurrences.filter((o) => RENAMED.has(o.cls));
    for (const { label, re } of collisions) {
      const lines = withLine ? text.split('\n') : [text];
      let offset = 0;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] as string;
        const hit = [...line.matchAll(new RegExp(re.source, 'gi'))].find((m) => !spans.some((s) => s.start <= offset + m.index && offset + m.index + m[0].length <= s.end));
        if (hit !== undefined) {
          const inside = /[A-Za-z0-9]/.test(line.charAt(hit.index - 1)) || /[A-Za-z0-9]/.test(line.charAt(hit.index + hit[0].length));
          plan.refusals.push(`${label} already appears${inside ? ' inside another word' : ''} in ${withLine ? `${where}:${i + 1}` : where}`);
          break;
        }
        offset += line.length + 1;
      }
    }
  };
  const holdsOld = new RegExp(`${patternOf(cfg.name)}|${patternOf(cfg.identifier)}`, 'i');
  const bodies: string[] = [];
  const targets = new Set<string>();
  for (const path of tracked) {
    if (path === CONFIG_PATH) continue;
    let st;
    try {
      st = lstatSync(join(root, path));
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) {
      const target = readlinkSync(join(root, path));
      if (scan('x', path, cfg, ids).length > 0 || scan('x', target, cfg, ids).length > 0) plan.refusals.push(`link ${path} -> ${target} holds the working name; replace the link by hand first`);
      collide(path, path, false, scan('x', path, cfg, ids));
      collide(`${path} -> ${target}`, target, false, scan('x', target, cfg, ids));
      continue;
    }
    if (st.isDirectory()) continue;
    // The path itself, part by part.
    const pathOccurrences = scan(path, path, cfg, ids);
    if (isRecord(path)) {
      if (scan('x', dirname(path), cfg, ids).length > 0) plan.refusals.push(`record ${path} sits in a folder named for the working name; move it by hand first`);
    } else {
      collide(path, path, false, pathOccurrences);
      for (const o of pathOccurrences) if (o.cls === 'unsorted') plan.unsorted.push({ path, line: 0, text: path });
      const moved = rewriteText(path, path, cfg, to, ids);
      if (moved !== path) {
        const norm = normalize(moved);
        if (norm !== moved || isAbsolute(norm) || norm === '..' || norm.startsWith('../')) plan.refusals.push(`move target ${moved} is not a plain path inside the repository`);
        const parts = norm.split('/');
        for (let i = 1; i < parts.length; i++) {
          const through = parts.slice(0, i).join('/');
          if (linkPaths.has(through)) plan.refusals.push(`move target ${moved} passes through the link ${through}`);
        }
        if (trackedSet.has(moved) || targets.has(moved)) plan.refusals.push(`move target ${moved} already exists`);
        targets.add(moved);
        plan.moves.push({ from: path, to: moved });
      }
    }
    const buf = readFileSync(join(root, path));
    const record = isRecord(path);
    const asText = buf.toString('utf8');
    if (buf.includes(0) || !Buffer.from(asText, 'utf8').equals(buf)) {
      if (!record && holdsOld.test(buf.toString('latin1'))) plan.unsorted.push({ path, line: 0, text: 'binary or not UTF-8, and holds the working name' });
      continue;
    }
    const text = asText;
    const occurrences = scan(path, text, cfg, ids);
    if (!record) {
      bodies.push(text);
      collide(path, text, true, occurrences);
    }
    const lines = text.split('\n');
    for (const o of occurrences) {
      if (o.cls === 'record') plan.records += 1;
      else if (o.cls === 'unsorted') plan.unsorted.push({ path, line: o.line, text: (lines[o.line - 1] ?? '').trim() });
      else plan.counts[o.cls] = (plan.counts[o.cls] ?? 0) + 1;
    }
    if (!record && rewriteText(path, text, cfg, to, ids) !== text) plan.edits.push(path);
  }
  for (const s of cfg.kept) {
    if (!bodies.some((b) => b.includes(s))) plan.refusals.push(`stale kept snippet, not found in any file: "${s}"`);
  }
  if (plan.unsorted.length > 0) {
    plan.refusals.push(`unsorted: ${plan.unsorted.length} occurrence${plan.unsorted.length === 1 ? '' : 's'} fit no class`);
    for (const u of plan.unsorted) plan.refusals.push(u.line > 0 ? `${u.path}:${u.line}: ${u.text}` : `${u.path}: ${u.text}`);
  }
  return plan;
}

function removeEmptyParents(root: string, path: string): void {
  for (let d = dirname(path); d !== '.' && d !== '/'; d = dirname(d)) {
    try {
      rmdirSync(join(root, d));
    } catch {
      return;
    }
  }
}

export function rename(root: string, newName: string, opts: RenameOpts): RenameResult {
  const plan = planRename(root, newName, opts);
  if (plan.refusals.length > 0) return { ok: false, reasons: plan.refusals, plan };
  if (plan.alreadyNamed || opts.dryRun === true) return { ok: true, reasons: [], plan };
  const cfg = readConfig(root) as RenameConfig;
  const ids = opts.identifiers === true;
  const to = targetForms(cfg, newName, opts);
  const staged = [CONFIG_PATH];
  const created: string[] = [];
  try {
    for (const path of plan.edits) {
      const text = readFileSync(join(root, path), 'utf8');
      writeFileSync(join(root, path), rewriteText(path, text, cfg, to, ids));
      staged.push(path);
    }
    for (const m of plan.moves) {
      // Note the top-most folder this move creates, so a failure can take it away again.
      let top: string | undefined;
      for (let d = dirname(m.to); d !== '.' && !existsSync(join(root, d)); d = dirname(d)) top = d;
      if (top !== undefined) created.push(top);
      mkdirSync(dirname(join(root, m.to)), { recursive: true });
      git(root, ['mv', '--', m.from, m.to]);
      removeEmptyParents(root, m.from);
      staged.push(m.to);
    }
    // The kept snippets are rewritten by the same rule, as whole texts of their own.
    const kept = ids ? [...new Set(cfg.kept.map((k) => rewriteText('x', k, { ...cfg, kept: [k] }, to, true)))] : cfg.kept;
    writeFileSync(join(root, CONFIG_PATH), configText({ name: newName, display: to.display, identifier: ids ? newName : cfg.identifier, kept }));
    const movedFrom = new Set(plan.moves.map((m) => m.from));
    git(root, ['add', '--', ...new Set(staged.filter((p) => !movedFrom.has(p)))]);
    git(root, ['commit', '-q', '-m', ids ? `Rename the working name and its identifiers to ${newName}` : `Rename the working name to ${newName}`]);
  } catch (e) {
    // The tree was clean when the run began, so HEAD is the state to go back to. A failure of the clean-up never hides the first error.
    try {
      git(root, ['reset', '-q', '--hard', 'HEAD']);
    } catch {
      // the first error is the one to report
    }
    for (const d of created.reverse()) {
      try {
        rmSync(join(root, d), { recursive: true, force: true });
      } catch {
        // as above
      }
    }
    throw e;
  }
  return { ok: true, reasons: [], commit: git(root, ['rev-parse', 'HEAD']).trim(), plan };
}

function parseArgs(args: string[]): { name: string; display?: string; dryRun: boolean; identifiers: boolean } | undefined {
  let name: string | undefined;
  let display: string | undefined;
  let dryRun = false;
  let identifiers = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === '--dry-run') dryRun = true;
    else if (a === '--identifiers') identifiers = true;
    else if (a === '--display') {
      const v = args[++i];
      if (v === undefined || v === '') return undefined;
      display = v;
    } else if (a.startsWith('--') || name !== undefined) return undefined;
    else name = a;
  }
  return name === undefined ? undefined : { name, display, dryRun, identifiers };
}

function summary(plan: Plan): string {
  const counted = Object.entries(plan.counts).filter(([, n]) => (n ?? 0) > 0);
  const lines = counted.filter(([c]) => !plan.identifiers || !isKept(c as ClassName)).map(([c, n]) => `${c}: ${n}`);
  if (plan.identifiers) {
    lines.push('identifier classes (renamed by --identifiers):');
    for (const [c, n] of counted) if (isKept(c as ClassName)) lines.push(`${c}: ${n}`);
  }
  lines.push(`records: ${plan.records}`, `moves: ${plan.moves.length}`, `unsorted: ${plan.unsorted.length}`);
  for (const u of plan.unsorted) lines.push(u.line > 0 ? `${u.path}:${u.line}: ${u.text}` : `${u.path}: ${u.text}`);
  return lines.join('\n') + '\n';
}

export function main(args: string[], cwd: string): number {
  const parsed = parseArgs(args);
  if (parsed === undefined) {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  }
  let root: string;
  try {
    root = git(cwd, ['rev-parse', '--show-toplevel']).trim();
  } catch {
    process.stderr.write('not inside a git repository\n');
    return 1;
  }
  const opts: RenameOpts = { display: parsed.display, dryRun: parsed.dryRun, identifiers: parsed.identifiers };
  const result = rename(root, parsed.name, opts);
  const plan = result.plan;
  if (plan?.alreadyNamed === true) {
    process.stdout.write(`already named ${parsed.name}\n`);
    return 0;
  }
  if (parsed.dryRun && plan !== undefined && validName(parsed.name)) process.stdout.write(summary(plan));
  if (!result.ok) {
    process.stderr.write(result.reasons.join('\n') + '\n');
    return 1;
  }
  if (!parsed.dryRun && plan !== undefined) {
    process.stdout.write(summary(plan));
    process.stdout.write(`committed ${(result.commit ?? '').slice(0, 12)}\n`);
  }
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2), process.cwd()));
