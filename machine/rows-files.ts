import * as path from 'node:path';
import type { MachineList, ParsedMachineList } from './list.ts';
import { chainProblems } from './owners.ts';
import type { Probe } from './probe.ts';
import { shown, shownIn, type Row } from './row.ts';

const ADMIN = 'You, at the admin login: ';

function chownLine(p: string): string {
  return `${ADMIN}sudo chown root:wheel '${p}' && sudo chmod 644 '${p}'`;
}

function cannotTell(part: string, reason: string, p: string): Row {
  return { part, status: 'cannot tell', detail: [`not checked: ${reason}`], you: [`You: check '${p}' by hand`] };
}

type Gate =
  | { kind: 'row'; row: Row }
  | { kind: 'ok'; problems: string[] };

// Existence, then the ownership chain. Shared by the three file rows.
function gate(p: Probe, part: string, file: string, adminUid: number | undefined, missing: Row): Gate {
  const s = p.stat(file);
  if (!s.ok) {
    if (s.why === 'absent') return { kind: 'row', row: missing };
    return { kind: 'row', row: cannotTell(part, s.reason, file) };
  }
  const chain = chainProblems(p, file, adminUid);
  if (chain.cannotTell !== undefined) return { kind: 'row', row: cannotTell(part, chain.cannotTell, file) };
  const problems = [...chain.problems];
  if (s.value.kind !== 'file' && s.value.kind !== 'link') problems.push(`${file} is not a file`);
  return { kind: 'ok', problems };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function headingLines(template: string): string[] {
  return template
    .split('\n')
    .map((l) => l.replace(/[\r \t]+$/, ''))
    .filter((l) => l.startsWith('## '));
}

export function requiredHeadings(template: string): RegExp[] {
  return headingLines(template).map((l) => new RegExp('^' + escapeRegExp(l).replace('<your name>', '.+') + '$'));
}

export function rulesPageRow(p: Probe, list: MachineList, template: string): Row {
  const part = 'Rules page';
  const file = list.rulesPage;
  const missing: Row = {
    part,
    status: 'missing',
    detail: [`no file at ${file}`],
    you: [
      `${ADMIN}sudo mkdir -p '${path.dirname(file)}' && sudo cp machine/templates/rules-page.md '${file}'`,
      'You: fill in your name and your lists in the copy before you rely on it',
    ],
  };
  const g = gate(p, part, file, list.adminUid, missing);
  if (g.kind === 'row') return g.row;

  const read = p.readText(file);
  if (!read.ok) {
    if (read.why === 'absent') return missing;
    return cannotTell(part, read.reason, file);
  }
  const lines = read.value.split('\n').map((l) => l.replace(/[\r \t]+$/, ''));
  const detail = [...g.problems];
  const you: string[] = [];
  if (g.problems.length > 0) you.push(chownLine(file));
  const wanted = headingLines(template);
  const patterns = requiredHeadings(template);
  const lacking = wanted.filter((_, i) => !lines.some((l) => patterns[i].test(l)));
  for (const h of lacking) detail.push(`missing section: ${h}`);
  if (lacking.length > 0) you.push(`${ADMIN}add the missing section to '${file}' from machine/templates/rules-page.md`);

  if (detail.length === 0) return { part, status: 'present', detail: [`${file} holds every required section`], you: [] };
  return { part, status: 'stale', detail, you };
}

type Flag = [string, unknown];

function dig(obj: unknown, dotted: string): unknown {
  let cur: unknown = obj;
  for (const k of dotted.split('.')) {
    if (typeof cur !== 'object' || cur === null || Array.isArray(cur)) return undefined;
    if (!Object.hasOwn(cur, k)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

export function requiredSettings(template: string): { deny: string[]; ask: string[]; flags: Flag[] } {
  const t: unknown = JSON.parse(template);
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const flags: Flag[] = [
    'sandbox.enabled',
    'sandbox.failIfUnavailable',
    'permissions.disableBypassPermissionsMode',
  ].map((k): Flag => [k, dig(t, k)]);
  return { deny: strings(dig(t, 'permissions.deny')), ask: strings(dig(t, 'permissions.ask')), flags };
}

// Ask entries that the template's deny list has replaced. Adding the new entries alone would leave them standing.
const REPLACED_ASKS = ['Bash(git -c *)', 'Bash(git config *hooksPath*)'];

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function merge(a: unknown, b: unknown): unknown {
  if (isPlain(a) && isPlain(b)) {
    const out: Record<string, unknown> = { ...a };
    for (const k of Object.keys(b)) {
      if (k === '__proto__') continue;
      out[k] = Object.hasOwn(out, k) ? merge(out[k], b[k]) : b[k];
    }
    return out;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const out = [...a];
    for (const x of b) if (!out.some((y) => JSON.stringify(y) === JSON.stringify(x))) out.push(x);
    return out;
  }
  return b;
}

// The base managed file, then each *.json in managed-settings.d beside it, in name order.
function dropInFolder(file: string): string {
  return path.join(path.dirname(file), 'managed-settings.d');
}

export function managedFiles(p: Probe, file: string): { files: string[] } | { reason: string; at: string } {
  const files: string[] = [file];
  const dir = dropInFolder(file);
  const dirStat = p.stat(dir);
  if (!dirStat.ok && dirStat.why !== 'absent') return { reason: `${dir}: ${dirStat.reason}`, at: dir };
  if (dirStat.ok) {
    const names = p.list(dir);
    if (!names.ok) {
      if (names.why !== 'absent') return { reason: `${dir}: ${names.reason}`, at: dir };
    } else {
      for (const n of names.value.filter((x) => x.endsWith('.json')).sort()) files.push(path.join(dir, n));
    }
  }
  return { files };
}

export function managedSettingsRow(p: Probe, list: MachineList, template: string): Row {
  const part = 'Managed settings';
  const file = list.managedSettings;
  const missing: Row = {
    part,
    status: 'missing',
    detail: [`no file at ${file}`],
    you: [`${ADMIN}sudo mkdir -p '${path.dirname(file)}' && sudo cp machine/templates/managed-settings.json '${file}'`],
  };
  const g = gate(p, part, file, list.adminUid, missing);
  if (g.kind === 'row') return g.row;

  const listed = managedFiles(p, file);
  if ('reason' in listed) return cannotTell(part, listed.reason, listed.at);
  const files = listed.files;

  const detail: string[] = [];
  const you: string[] = [];
  const ownership = new Set<string>(g.problems);
  let merged: unknown = {};
  let badJson = false;
  const replaced: [entry: string, at: string][] = [];

  // The drop-in folder itself, even when empty: a session that can write it can add a file later.
  const dir = dropInFolder(file);
  let dirProblems: string[] = [];
  if (p.stat(dir).ok) {
    const chain = chainProblems(p, dir, list.adminUid);
    if (chain.cannotTell !== undefined) return cannotTell(part, chain.cannotTell, dir);
    dirProblems = chain.problems;
  }

  for (const f of files) {
    // A drop-in's name comes from a folder listing, so it is printed escaped.
    const show = (t: string) => (f === file ? t : shownIn(t, f));
    if (f !== file) {
      const gg = gate(p, part, f, list.adminUid, missing);
      if (gg.kind === 'row') {
        if (gg.row.status === 'cannot tell') return cannotTell(part, show(gg.row.detail[0].slice('not checked: '.length)), shown(f));
        continue; // vanished between listing and reading
      }
      for (const m of gg.problems) ownership.add(show(m));
    }
    const read = p.readText(f);
    if (!read.ok) {
      if (read.why === 'absent') continue;
      return cannotTell(part, show(read.reason), show(f));
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(read.value);
    } catch {
      parsed = undefined;
    }
    if (!isPlain(parsed)) {
      detail.push(`${show(f)} is not valid JSON`);
      badJson = true;
      continue;
    }
    merged = merge(merged, parsed);
    const asks = dig(parsed, 'permissions.ask');
    if (Array.isArray(asks)) for (const e of REPLACED_ASKS) if (asks.includes(e)) replaced.push([e, show(f)]);
  }

  for (const m of ownership) detail.push(m);
  for (const m of dirProblems) if (!ownership.has(m)) detail.push(m);
  if (ownership.size > 0) you.push(chownLine(file));
  if (dirProblems.some((m) => m.startsWith(dir + ' '))) you.push(`${ADMIN}sudo chown root:wheel '${dir}' && sudo chmod 755 '${dir}'`);
  if (badJson) you.push(`${ADMIN}correct the files named above so they are valid JSON, with no comments`);

  const need = requiredSettings(template);
  const entryProblems: string[] = [];
  for (const [kind, wanted] of [['deny', need.deny], ['ask', need.ask]] as const) {
    const have = dig(merged, `permissions.${kind}`);
    const haveList = Array.isArray(have) ? have : [];
    for (const e of wanted) if (!haveList.includes(e)) entryProblems.push(`missing ${kind} entry: ${e}`);
  }
  for (const [k, v] of need.flags) {
    if (dig(merged, k) !== v) entryProblems.push(`setting ${k} must be ${JSON.stringify(v)}`);
  }
  if (!Array.isArray(dig(merged, 'sandbox.network.allowedDomains'))) {
    entryProblems.push('setting sandbox.network.allowedDomains must be a list');
  }
  if (!badJson) {
    detail.push(...entryProblems);
    if (entryProblems.length > 0) {
      you.push(`${ADMIN}add the missing entries to '${file}' from machine/templates/managed-settings.json`);
    }
    for (const [entry, at] of replaced) {
      detail.push(`replaced ask entry still there: ${entry}`);
      you.push(`${ADMIN}take ${entry} out of the ask list in '${at}'; the deny list covers it now`);
    }
  }

  if (detail.length === 0) {
    return { part, status: 'present', detail: [`${file} holds every required entry`], you: [] };
  }
  return { part, status: 'stale', detail, you };
}

function problemKind(msg: string): string {
  const m = /^line (\d+): (.*)$/.exec(msg);
  if (m !== null) {
    const rest = m[2]
      .replace(/^(unknown key|repeated key) .*$/, '$1')
      .replace(
        /^(empty value|bad project id|path is not absolute|path holds \.\.|path holds a quote or control character|bad label|bad host name) (for|in) .*$/,
        '$1',
      );
    const known = [
      'not a key=value line',
      'unknown key',
      'repeated key',
      'empty value',
      'bad project id',
      'path is not absolute',
      'path holds ..',
      'path holds a quote or control character',
      'bad label',
      'bad host name',
      'admin_uid is not a number',
      'runner must be app or launchd:<label>',
    ];
    return `line ${m[1]}: ${known.includes(rest) ? rest : 'a bad line'}`;
  }
  if (/^missing required key (format|user|rules_page|managed_settings)$/.test(msg)) return msg;
  if (/^missing required key project\./.test(msg)) return 'a project is missing its repo line';
  return 'a problem in the list';
}

export function listRow(p: Probe, listPath: string, parsed: ParsedMachineList | undefined): Row {
  const part = 'Machine list';
  const folder = path.dirname(listPath);
  const missing: Row = {
    part,
    status: 'missing',
    detail: [`no file at ${listPath}`],
    you: [
      `${ADMIN}sudo mkdir -p '${folder}' && sudo cp machine/templates/machine-list '${listPath}'`,
      "You: fill in the copy's placeholders at the admin login",
    ],
  };
  const s = p.stat(listPath);
  if (!s.ok) return s.why === 'absent' ? missing : cannotTell(part, s.reason, listPath);
  const chain = chainProblems(p, listPath, parsed !== undefined && 'list' in parsed ? parsed.list.adminUid : undefined);
  if (chain.cannotTell !== undefined) return cannotTell(part, chain.cannotTell, listPath);
  if (parsed === undefined) return cannotTell(part, `${listPath} could not be read`, listPath);

  const detail = [...chain.problems];
  const you: string[] = [];
  if (chain.problems.length > 0) you.push(chownLine(listPath));
  if ('unknownFormat' in parsed) {
    detail.push('the format line is not 1');
  } else {
    for (const m of parsed.problems) detail.push(problemKind(m));
  }
  if (detail.length > chain.problems.length) you.push(`${ADMIN}correct the lines named above in '${listPath}'`);

  if (detail.length === 0) return { part, status: 'present', detail: [`${listPath} reads cleanly`], you: [] };
  return { part, status: 'stale', detail, you };
}
