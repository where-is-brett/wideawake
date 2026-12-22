export type MachineList = {
  format: 1;
  user: string;
  adminUid?: number;
  rulesPage: string;
  managedSettings: string;
  versions?: string;
  jobs: { branchCopy?: string; courier?: string; wake?: string };
  runner?: { kind: 'launchd'; label: string } | { kind: 'app' };
  projects: { id: string; repo: string; spool?: string; site?: string }[];
};

export type ParsedMachineList =
  | { list: MachineList; problems: string[] }
  | { unknownFormat: string };

const ID = /^[a-z0-9-]{1,20}$/;
const PROJECT_KEY = /^project\.([^.]*)\.(repo|spool|site)$/;
// The same shape the courier's host setting must have.
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const SIMPLE_KEYS = new Set([
  'format',
  'user',
  'admin_uid',
  'rules_page',
  'managed_settings',
  'versions',
  'job.branch_copy',
  'job.courier',
  'job.wake',
  'runner',
]);

function trimEnd(s: string): string {
  return s.replace(/[\r \t]+$/, '');
}

const LABEL = /^[A-Za-z0-9._-]+$/;
// Paths go into printed lines inside single quotes, so a quote or a control character is never stored.
const UNSAFE_IN_PATH = /['\p{Cc}]/u;

function pathProblem(value: string): string | undefined {
  if (UNSAFE_IN_PATH.test(value)) return 'path holds a quote or control character';
  if (!value.startsWith('/')) return 'path is not absolute';
  if (value.split('/').includes('..')) return 'path holds ..';
  return undefined;
}

type Entry = { line: number; key: string; value: string };

function readEntries(text: string): { entries: Entry[]; problems: string[] } {
  const entries: Entry[] = [];
  const problems: string[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = trimEnd(lines[i]);
    if (line === '' || line.startsWith('#')) continue;
    const at = line.indexOf('=');
    if (at < 0) {
      problems.push(`line ${i + 1}: not a key=value line`);
      continue;
    }
    entries.push({ line: i + 1, key: line.slice(0, at), value: trimEnd(line.slice(at + 1)) });
  }
  return { entries, problems };
}

export function parseMachineList(text: string): ParsedMachineList {
  const { entries, problems } = readEntries(text);

  const formatEntry = entries.find((e) => e.key === 'format');
  if (formatEntry !== undefined && formatEntry.value !== '1') {
    return { unknownFormat: formatEntry.value };
  }

  const seen = new Set<string>();
  const values = new Map<string, string>();
  const projects = new Map<string, { repo?: string; spool?: string; site?: string }>();
  const projectOrder: string[] = [];

  for (const { line, key, value } of entries) {
    const pm = PROJECT_KEY.exec(key);
    if (!SIMPLE_KEYS.has(key) && pm === null) {
      problems.push(`line ${line}: unknown key ${key}`);
      continue;
    }
    if (pm !== null && !ID.test(pm[1])) {
      problems.push(`line ${line}: bad project id in ${key}`);
      continue;
    }
    if (seen.has(key)) {
      problems.push(`line ${line}: repeated key ${key}`);
      continue;
    }
    seen.add(key);
    if (value === '') {
      problems.push(`line ${line}: empty value for ${key}`);
      continue;
    }

    if (pm !== null && pm[2] === 'site' && !HOST.test(value)) {
      problems.push(`line ${line}: bad host name for ${key}`);
      continue;
    }
    const isPath =
      key === 'rules_page' || key === 'managed_settings' || key === 'versions' || (pm !== null && pm[2] !== 'site');
    if (isPath) {
      const bad = pathProblem(value);
      if (bad !== undefined) {
        problems.push(`line ${line}: ${bad} for ${key}`);
        continue;
      }
    }
    if (key === 'admin_uid' && !/^\d+$/.test(value)) {
      problems.push(`line ${line}: admin_uid is not a number`);
      continue;
    }
    if (key === 'runner' && value !== 'app' && !/^launchd:\S.*$/.test(value)) {
      problems.push(`line ${line}: runner must be app or launchd:<label>`);
      continue;
    }
    const label = key.startsWith('job.') ? value : key === 'runner' && value !== 'app' ? value.slice('launchd:'.length) : undefined;
    if (label !== undefined && !LABEL.test(label)) {
      problems.push(`line ${line}: bad label for ${key}`);
      continue;
    }

    if (pm !== null) {
      const id = pm[1];
      let p = projects.get(id);
      if (p === undefined) {
        p = {};
        projects.set(id, p);
        projectOrder.push(id);
      }
      p[pm[2] as 'repo' | 'spool' | 'site'] = value;
    } else {
      values.set(key, value);
    }
  }

  for (const key of ['format', 'user', 'rules_page', 'managed_settings']) {
    if (!values.has(key) && key !== 'format') {
      problems.push(`missing required key ${key}`);
    } else if (key === 'format' && formatEntry === undefined) {
      problems.push('missing required key format');
    }
  }

  const projectList: MachineList['projects'] = [];
  for (const id of projectOrder) {
    const p = projects.get(id)!;
    if (p.repo === undefined) {
      problems.push(`missing required key project.${id}.repo`);
      continue;
    }
    const entry: MachineList['projects'][number] = { id, repo: p.repo };
    if (p.spool !== undefined) entry.spool = p.spool;
    if (p.site !== undefined) entry.site = p.site;
    projectList.push(entry);
  }

  const list: MachineList = {
    format: 1,
    user: values.get('user') ?? '',
    rulesPage: values.get('rules_page') ?? '',
    managedSettings: values.get('managed_settings') ?? '',
    jobs: {},
    projects: projectList,
  };
  const adminUid = values.get('admin_uid');
  if (adminUid !== undefined) list.adminUid = Number(adminUid);
  const versions = values.get('versions');
  if (versions !== undefined) list.versions = versions;
  const branchCopy = values.get('job.branch_copy');
  if (branchCopy !== undefined) list.jobs.branchCopy = branchCopy;
  const courier = values.get('job.courier');
  if (courier !== undefined) list.jobs.courier = courier;
  const wake = values.get('job.wake');
  if (wake !== undefined) list.jobs.wake = wake;
  const runner = values.get('runner');
  if (runner === 'app') list.runner = { kind: 'app' };
  else if (runner !== undefined) list.runner = { kind: 'launchd', label: runner.slice('launchd:'.length) };

  return { list, problems };
}
