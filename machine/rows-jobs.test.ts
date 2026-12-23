import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MachineList } from './list.ts';
import { memoryProbe, type MemoryEntry } from './memory-probe.ts';
import type { JobState, Stat } from './probe.ts';
import { jobFile, jobRow, jobRows, programPaths } from './rows-jobs.ts';

const HOME = '/home-of/you';
const AGENT = `${HOME}/Library/LaunchAgents/example.branch-copy.plist`;
const COURIER = '/Library/LaunchDaemons/example.courier.plist';
const MISSING_LINE = 'You, at the admin login: add a line job.branch_copy=<label> to the machine list';

type Files = Record<string, MemoryEntry | 'denied'>;

function root(kind: 'file' | 'folder', mode = kind === 'file' ? 0o644 : 0o755): Stat {
  return { kind, uid: 0, gid: 0, mode };
}

function folders(...paths: string[]): Files {
  const out: Files = { '/': { stat: root('folder') } };
  for (const p of paths) {
    const parts = p.split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) out['/' + parts.slice(0, i).join('/')] = { stat: root('folder') };
  }
  return out;
}

function plist(...args: string[]): string {
  return (
    '<?xml version="1.0"?><plist><dict><key>Label</key><string>x</string>' +
    '<key>ProgramArguments</key><array>' +
    args.map((a) => `<string>${a}</string>`).join('') +
    '</array></dict></plist>'
  );
}

function withFile(files: Files, path: string, text: string, stat: Stat = root('file')): Files {
  return { ...files, [path]: { stat, text } };
}

const USER_FILE: Stat = { kind: 'file', uid: 501, gid: 20, mode: 0o644 };
const OPTS = { adminOwned: false, missingLine: MISSING_LINE };
const COURIER_OPTS = { adminOwned: true, missingLine: MISSING_LINE };

function agentFiles(...args: string[]): Files {
  return withFile(folders(`${HOME}/Library/LaunchAgents`, '/usr/local/bin'), AGENT, plist(...args));
}

describe('programPaths', () => {
  it('keeps absolute paths without an equals sign, decoding entities', () => {
    const xml = plist('/usr/local/bin/tool', '--flag', 'A=B', '/opt/a&amp;b/run', 'relative/x', '/x/y=z');
    expect(programPaths(xml)).toEqual(['/usr/local/bin/tool', '/opt/a&b/run']);
  });
  it('ignores strings outside ProgramArguments', () => {
    const xml = '<plist><dict><key>Other</key><array><string>/no</string></array></dict></plist>';
    expect(programPaths(xml)).toEqual([]);
  });
  it('says binary for a bplist', () => {
    expect(programPaths('bplist00\u0001\u0002')).toBe('binary');
  });
  it('reads the Program key too', () => {
    const xml = '<plist><dict><key>Program</key><string>/home-of/you/x</string></dict></plist>';
    expect(programPaths(xml)).toEqual(['/home-of/you/x']);
    expect(programPaths(xml.replace('</dict>', '<key>ProgramArguments</key><array><string>/usr/local/bin/tool</string></array></dict>'))).toEqual([
      '/home-of/you/x',
      '/usr/local/bin/tool',
    ]);
  });
  it('says command line when an argument is -c', () => {
    expect(programPaths(plist('/bin/sh', '-c', '/home-of/you/run.sh; more'))).toBe('command line');
  });
  it('says command line for a flag group holding c', () => {
    for (const flag of ['-lc', '-ic', '-cl', '-xec']) {
      expect(programPaths(plist('/bin/bash', flag, 'run')), flag).toBe('command line');
    }
    for (const flag of ['-l', '--c', '-c1', 'c', '-', '-C']) {
      expect(programPaths(plist('/usr/local/bin/tool', flag)), flag).toEqual(['/usr/local/bin/tool']);
    }
  });
});

describe('jobFile', () => {
  it('looks in the three folders in order', () => {
    const files = withFile(folders('/Library/LaunchAgents', '/Library/LaunchDaemons'), '/Library/LaunchDaemons/a.plist', '');
    const p = memoryProbe(files);
    expect(jobFile(p, 'a')).toEqual({ path: '/Library/LaunchDaemons/a.plist', domain: 'system' });
    const both = withFile(files, '/Library/LaunchAgents/a.plist', '');
    expect(jobFile(memoryProbe(both), 'a')).toEqual({ path: '/Library/LaunchAgents/a.plist', domain: 'gui/501' });
    const home = withFile(both, `${HOME}/Library/LaunchAgents/a.plist`, '');
    expect(jobFile(memoryProbe(home), 'a')).toEqual({ path: `${HOME}/Library/LaunchAgents/a.plist`, domain: 'gui/501' });
  });
  it('finds nothing when absent', () => {
    expect(jobFile(memoryProbe({}), 'a')).toBeUndefined();
  });
});

describe('jobRow', () => {
  it('is missing when the list has no label', () => {
    const r = jobRow(memoryProbe({}), 'Branch copy', undefined, OPTS);
    expect(r.status).toBe('missing');
    expect(r.detail[0]).toBe('no line in the machine list');
    expect(r.you).toEqual([MISSING_LINE]);
  });

  it('is missing when the file is in none of the folders', () => {
    const r = jobRow(memoryProbe({}), 'Branch copy', 'example.branch-copy', OPTS);
    expect(r.status).toBe('missing');
    expect(r.detail[0]).toBe('example.branch-copy');
    expect(r.you).toEqual([
      `You: install the job, then launchctl bootstrap gui/501 '${AGENT}'`,
    ]);
  });

  it('is present when the file is there and launchd has it loaded', () => {
    const p = memoryProbe(agentFiles('/usr/local/bin'), {
      jobs: { 'gui/501/example.branch-copy': { state: 'loaded' } },
    });
    const r = jobRow(p, 'Branch copy', 'example.branch-copy', OPTS);
    expect(r.status).toBe('present');
    expect(r.detail[0]).toContain('example.branch-copy');
    expect(r.detail[0]).toContain(AGENT);
    expect(r.you).toEqual([]);
  });

  it('is stale with the bootstrap line when not loaded', () => {
    const r = jobRow(memoryProbe(agentFiles('/usr/local/bin')), 'Branch copy', 'example.branch-copy', OPTS);
    expect(r.status).toBe('stale');
    expect(r.you).toEqual([`You: launchctl bootstrap gui/501 '${AGENT}'`]);
  });

  it('cannot tell when launchd will not answer', () => {
    const jobs: Record<string, JobState> = {
      'gui/501/example.branch-copy': { state: 'cannot tell', reason: 'no session' },
    };
    const r = jobRow(memoryProbe(agentFiles('/usr/local/bin'), { jobs }), 'Branch copy', 'example.branch-copy', OPTS);
    expect(r.status).toBe('cannot tell');
    expect(r.detail).toContain('not checked: launchd did not answer: no session');
    expect(r.you).toEqual(['You: launchctl print gui/501/example.branch-copy']);
  });

  it('is stale naming a program path that does not exist', () => {
    const r = jobRow(memoryProbe(agentFiles('/usr/local/bin/gone')), 'Branch copy', 'example.branch-copy', OPTS);
    expect(r.status).toBe('stale');
    expect(r.detail.join('\n')).toContain('/usr/local/bin/gone');
    expect(r.you).toEqual(["You: reinstall the job; '/usr/local/bin/gone' does not exist"]);
  });

  it('cannot tell for a binary plist', () => {
    const files = withFile(folders(`${HOME}/Library/LaunchAgents`), AGENT, 'bplist00xx');
    const r = jobRow(memoryProbe(files), 'Branch copy', 'example.branch-copy', OPTS);
    expect(r.status).toBe('cannot tell');
    expect(r.detail).toContain('not checked: the job file is a binary plist');
    expect(r.you).toEqual([`You: plutil -convert xml1 -o - '${AGENT}'`]);
  });

  it('cannot tell when the job file is denied', () => {
    const files: Files = { ...folders(`${HOME}/Library/LaunchAgents`), [AGENT]: 'denied' };
    const r = jobRow(memoryProbe(files), 'Branch copy', 'example.branch-copy', OPTS);
    expect(r.status).toBe('cannot tell');
    expect(r.detail[1]).toMatch(/^not checked: /);
  });

  it('prints a Program path holding a line break escaped, never as a fake report line', () => {
    const prog = '/nope\npresent     Courier  example.courier';
    const files = withFile(
      folders(`${HOME}/Library/LaunchAgents`),
      AGENT,
      `<plist><dict><key>Program</key><string>${prog}</string></dict></plist>`,
    );
    const r = jobRow(memoryProbe(files), 'Branch copy', 'example.branch-copy', OPTS);
    expect(r.status).toBe('stale');
    expect(r.detail).toContain(`${JSON.stringify(prog)} does not exist`);
    expect(r.you).toEqual([`You: reinstall the job; '${JSON.stringify(prog)}' does not exist`]);
    expect([...r.detail, ...r.you].some((l) => l.includes('\n'))).toBe(false);
  });

  it('prints the ownership lines of a program path escaped', () => {
    const odd = '/usr/local/bin\npresent     Wake';
    let files = folders('/Library/LaunchDaemons', '/usr/local');
    files = withFile(files, COURIER, plist(`${odd}/tool`));
    files[odd] = { stat: { ...root('folder'), uid: 501, gid: 20 } };
    files[`${odd}/tool`] = { stat: root('file') };
    const r = jobRow(memoryProbe(files), 'Courier', 'example.courier', COURIER_OPTS);
    expect(r.status).toBe('stale');
    expect(r.detail).toContain(`${JSON.stringify(odd)} is not owned by root or the admin login`);
    expect([...r.detail, ...r.you].some((l) => l.includes('\n'))).toBe(false);
  });

  it('is cannot tell for a branch copy that runs a command line', () => {
    const r = jobRow(memoryProbe(agentFiles('/bin/sh', '-c', 'echo SECRET-TEXT')), 'Branch copy', 'example.branch-copy', OPTS);
    expect(r.status).toBe('cannot tell');
    expect(r.detail).toContain('not checked: the job runs a command line, which this checker does not read');
    expect(JSON.stringify(r)).not.toContain('SECRET-TEXT');
  });

  it('never prints text read from the plist other than paths', () => {
    const r = jobRow(
      memoryProbe(agentFiles('/usr/local/bin/gone', 'SECRET-TEXT')),
      'Branch copy',
      'example.branch-copy',
      OPTS,
    );
    expect(JSON.stringify(r)).not.toContain('SECRET-TEXT');
  });

  describe('admin-owned', () => {
    const tool = '/usr/local/bin/courier';
    function good(): Files {
      let f = folders('/Library/LaunchDaemons', '/usr/local/bin');
      f = withFile(f, COURIER, plist(tool));
      return withFile(f, tool, '');
    }
    const loaded = { 'system/example.courier': { state: 'loaded' } } as Record<string, JobState>;

    it('is present when root owns the chain and launchd has it', () => {
      const r = jobRow(memoryProbe(good(), { jobs: loaded }), 'Courier', 'example.courier', COURIER_OPTS);
      expect(r.status).toBe('present');
    });

    it('is stale naming a user-writable folder under the program', () => {
      const files = { ...good(), '/usr/local/bin': { stat: { ...root('folder'), uid: 501, gid: 20 } } };
      const r = jobRow(memoryProbe(files, { jobs: loaded }), 'Courier', 'example.courier', COURIER_OPTS);
      expect(r.status).toBe('stale');
      expect(r.detail.join('\n')).toContain('/usr/local/bin');
      expect(r.you[0]).toBe(
        `You, at the admin login: reinstall the job with its installer so that '${tool}' and its folders are owned by root and closed to the sessions' user`,
      );
    });

    it('is stale when the plist is owned by the user', () => {
      const files = withFile(good(), COURIER, plist(tool), USER_FILE);
      const r = jobRow(memoryProbe(files, { jobs: loaded }), 'Courier', 'example.courier', COURIER_OPTS);
      expect(r.status).toBe('stale');
      expect(r.detail.join('\n')).toContain(COURIER);
    });

    it('is stale when the Program key names a file the user owns', () => {
      let files = good();
      files = withFile(files, COURIER, `<plist><dict><key>Program</key><string>${HOME}/x</string></dict></plist>`);
      files = { ...files, ...folders(HOME), [`${HOME}/x`]: { stat: USER_FILE, text: '' } };
      files[HOME] = { stat: { ...root('folder'), uid: 501, gid: 20 } };
      const r = jobRow(memoryProbe(files, { jobs: loaded }), 'Courier', 'example.courier', COURIER_OPTS);
      expect(r.status).toBe('stale');
      expect(r.detail.join('\n')).toContain(`${HOME}/x`);
    });

    it('is cannot tell for a job that runs a command line', () => {
      const files = withFile(good(), COURIER, plist('/bin/sh', '-c', `${HOME}/run.sh`));
      const r = jobRow(memoryProbe(files, { jobs: loaded }), 'Courier', 'example.courier', COURIER_OPTS);
      expect(r.status).toBe('cannot tell');
      expect(r.detail).toEqual([
        `example.courier at ${COURIER}`,
        'not checked: the job runs a command line, which this checker does not read',
      ]);
      expect(r.you).toEqual([`You: check '${COURIER}' by hand`]);
    });

    it('gives the admin-login sudo line to load a job in the system domain', () => {
      const r = jobRow(memoryProbe(good()), 'Courier', 'example.courier', COURIER_OPTS);
      expect(r.status).toBe('stale');
      expect(r.you).toEqual([`You, at the admin login: sudo launchctl bootstrap system '${COURIER}'`]);
    });

    it('does not check ownership when not admin-owned', () => {
      const files = withFile(good(), COURIER, plist(tool), USER_FILE);
      const r = jobRow(memoryProbe(files, { jobs: loaded }), 'Branch copy', 'example.courier', OPTS);
      expect(r.status).toBe('present');
    });
  });
});

describe('jobRows', () => {
  const base: MachineList = {
    format: 1,
    user: 'you',
    rulesPage: '/r',
    managedSettings: '/m',
    jobs: { branchCopy: 'example.branch-copy' },
    projects: [],
  };

  it('has Branch copy and Runner only when courier and wake are absent', () => {
    const rows = jobRows(memoryProbe({}), base);
    expect(rows.map((r) => r.part)).toEqual(['Branch copy', 'Runner']);
    expect(rows[1].status).toBe('missing');
    expect(rows[1].you[0]).toContain('runner=launchd:<label>');
  });

  it('has Courier and Wake when listed', () => {
    const list = { ...base, jobs: { ...base.jobs, courier: 'example.courier', wake: 'example.wake' } };
    const rows = jobRows(memoryProbe({}), list);
    expect(rows.map((r) => r.part)).toEqual(['Branch copy', 'Runner', 'Courier', 'Wake']);
  });

  // The folder the installer writes the courier's and the wake job's files to, read from the installer's own text.
  const installerText = readFileSync(join(import.meta.dirname, '..', 'mac', 'install', 'wideawake-install'), 'utf8');
  const installedIn = /^readonly AGENTS=(\S+)$/m.exec(installerText)![1]!;
  const all: MachineList = {
    ...base,
    runner: { kind: 'launchd', label: 'example.runner' },
    jobs: { ...base.jobs, courier: 'example.courier', wake: 'example.wake' },
  };

  it.each([
    ['Courier', 'example.courier'],
    ['Wake', 'example.wake'],
  ])('sends a missing %s job to the installer, which alone puts its file there', (part, label) => {
    const row = jobRows(memoryProbe({}), all).find((r) => r.part === part);
    expect(row).toMatchObject({ status: 'missing', detail: [label] });
    expect(row!.you).toEqual([
      `You: run the installer again at the admin login, and only then, at this login: launchctl bootstrap gui/501 '${installedIn}/${label}.plist'`,
    ]);
  });

  it('keeps the advice for a missing branch copy and runner', () => {
    const rows = jobRows(memoryProbe({}), all);
    for (const [part, label] of [['Branch copy', 'example.branch-copy'], ['Runner', 'example.runner']]) {
      expect(rows.find((r) => r.part === part)!.you).toEqual([
        `You: install the job, then launchctl bootstrap gui/501 '${HOME}/Library/LaunchAgents/${label}.plist'`,
      ]);
    }
  });

  it('marks an app runner cannot tell', () => {
    const rows = jobRows(memoryProbe({}), { ...base, runner: { kind: 'app' } });
    expect(rows[1]).toMatchObject({
      part: 'Runner',
      status: 'cannot tell',
      detail: ['not checked: the app keeps its own schedules'],
      you: ["You: open the app's scheduled tasks and check the runner's schedule"],
    });
  });

  it('checks a launchd runner like the branch copy', () => {
    const rows = jobRows(memoryProbe({}), { ...base, runner: { kind: 'launchd', label: 'example.runner' } });
    expect(rows[1].status).toBe('missing');
    expect(rows[1].detail[0]).toBe('example.runner');
  });
});
