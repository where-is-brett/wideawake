import type { MachineList } from './list.ts';
import { chainProblems } from './owners.ts';
import type { Probe } from './probe.ts';
import { shown, type Row } from './row.ts';

const ADMIN = 'You, at the admin login: ';

export function jobFile(p: Probe, label: string): { path: string; domain: string } | undefined {
  const who = p.user();
  const gui = `gui/${who.uid}`;
  const candidates = [
    { path: `${who.home}/Library/LaunchAgents/${label}.plist`, domain: gui },
    { path: `/Library/LaunchAgents/${label}.plist`, domain: gui },
    { path: `/Library/LaunchDaemons/${label}.plist`, domain: 'system' },
  ];
  for (const c of candidates) {
    const s = p.stat(c.path);
    if (s.ok || s.why !== 'absent') return c;
  }
  return undefined;
}

function decode(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function programPaths(plistXml: string): string[] | 'binary' | 'command line' {
  if (plistXml.startsWith('bplist00')) return 'binary';
  const out: string[] = [];
  const program = /<key>Program<\/key>\s*<string>([\s\S]*?)<\/string>/.exec(plistXml);
  if (program !== null) {
    const s = decode(program[1]);
    if (s.startsWith('/')) out.push(s);
  }
  const block = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(plistXml);
  if (block === null) return out;
  for (const m of block[1].matchAll(/<string>([\s\S]*?)<\/string>/g)) {
    const s = decode(m[1]);
    // An interpreter's command line names its programs in text this checker does not read.
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(s)) return 'command line';
    if (s.startsWith('/') && !s.includes('=')) out.push(s);
  }
  return out;
}

function cannotTell(part: string, head: string, reason: string, you: string): Row {
  return { part, status: 'cannot tell', detail: [head, `not checked: ${reason}`], you: [you] };
}

export function jobRow(
  p: Probe,
  part: string,
  label: string | undefined,
  // byInstaller: only the installer can put this job's file in place, in /Library/LaunchAgents.
  opts: { adminOwned: boolean; adminUid?: number; missingLine: string; byInstaller?: boolean },
): Row {
  if (label === undefined) {
    return { part, status: 'missing', detail: ['no line in the machine list'], you: [opts.missingLine] };
  }
  const found = jobFile(p, label);
  if (found === undefined) {
    const { uid, home } = p.user();
    const [first, folder] = opts.byInstaller
      ? ['run the installer again at the admin login, and only then, at this login:', '/Library/LaunchAgents']
      : ['install the job, then', `${home}/Library/LaunchAgents`];
    return {
      part,
      status: 'missing',
      detail: [label],
      you: [`You: ${first} launchctl bootstrap gui/${uid} '${folder}/${label}.plist'`],
    };
  }
  const { path, domain } = found;
  const head = `${label} at ${path}`;
  const bootstrap =
    domain === 'system'
      ? `${ADMIN}sudo launchctl bootstrap system '${path}'`
      : `You: launchctl bootstrap ${domain} '${path}'`;

  const read = p.readText(path);
  if (!read.ok) {
    if (read.why === 'absent') {
      return { part, status: 'missing', detail: [label], you: [bootstrap] };
    }
    return cannotTell(part, head, read.reason, `You: check '${path}' by hand`);
  }
  const programs = programPaths(read.value);
  if (programs === 'binary') {
    return cannotTell(part, head, 'the job file is a binary plist', `You: plutil -convert xml1 -o - '${path}'`);
  }
  if (programs === 'command line') {
    return cannotTell(
      part,
      head,
      'the job runs a command line, which this checker does not read',
      `You: check '${path}' by hand`,
    );
  }

  const detail: string[] = [head];
  const you: string[] = [];

  if (opts.adminOwned) {
    for (const target of [path, ...programs]) {
      // Program paths are text read from the job file, so every part of them is printed escaped.
      const chain = chainProblems(p, target, opts.adminUid, shown);
      if (chain.cannotTell !== undefined) {
        return cannotTell(part, head, chain.cannotTell, `You: check '${shown(target)}' by hand`);
      }
      if (chain.problems.length > 0) {
        detail.push(...chain.problems);
        you.push(
          `${ADMIN}reinstall the job with its installer so that '${shown(target)}' and its folders are owned by root and closed to the sessions' user`,
        );
      }
    }
  }
  for (const prog of programs) {
    const s = p.stat(prog);
    if (!s.ok && s.why === 'absent') {
      detail.push(`${shown(prog)} does not exist`);
      you.push(`You: reinstall the job; '${shown(prog)}' does not exist`);
    }
  }
  if (you.length > 0) return { part, status: 'stale', detail, you };

  const state = p.launchJob(domain, label);
  if (state.state === 'loaded') {
    return { part, status: 'present', detail: [head, 'launchd has it loaded'], you: [] };
  }
  if (state.state === 'not loaded') {
    return { part, status: 'stale', detail: [head, 'launchd does not have it loaded'], you: [bootstrap] };
  }
  return cannotTell(part, head, `launchd did not answer: ${state.reason}`, `You: launchctl print ${domain}/${label}`);
}

export function jobRows(p: Probe, list: MachineList): Row[] {
  const rows: Row[] = [];
  const missing = (key: string) => `${ADMIN}add a line job.${key}=<label> to the machine list`;
  rows.push(
    jobRow(p, 'Branch copy', list.jobs.branchCopy, { adminOwned: false, missingLine: missing('branch_copy') }),
  );
  if (list.runner?.kind === 'app') {
    rows.push({
      part: 'Runner',
      status: 'cannot tell',
      detail: ['not checked: the app keeps its own schedules'],
      you: ["You: open the app's scheduled tasks and check the runner's schedule"],
    });
  } else {
    rows.push(
      jobRow(p, 'Runner', list.runner?.label, {
        adminOwned: false,
        missingLine: `${ADMIN}add a line runner=launchd:<label> or runner=app to the machine list`,
      }),
    );
  }
  if (list.jobs.courier !== undefined) {
    rows.push(
      jobRow(p, 'Courier', list.jobs.courier, {
        adminOwned: true,
        adminUid: list.adminUid,
        missingLine: missing('courier'),
        byInstaller: true,
      }),
    );
  }
  if (list.jobs.wake !== undefined) {
    rows.push(
      jobRow(p, 'Wake', list.jobs.wake, {
        adminOwned: true,
        adminUid: list.adminUid,
        missingLine: missing('wake'),
        byInstaller: true,
      }),
    );
  }
  return rows;
}
