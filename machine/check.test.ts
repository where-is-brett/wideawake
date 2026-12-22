import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isMain, runCheck, USAGE } from './check.ts';
import { memoryProbe, type MemoryEntry } from './memory-probe.ts';
import type { JobState, Stat, Who } from './probe.ts';
import { formatReport, leftOutRows } from './report.ts';

type Entries = Record<string, MemoryEntry | 'denied'>;

const readTemplate = (name: string): string =>
  fs.readFileSync(new URL('./templates/' + name, import.meta.url), { encoding: 'utf8' });

const HOME = '/home-of/you';
const LIST = '/etc/example/machine';
const RULES = '/etc/example/rules.md';
const MANAGED = '/etc/example/managed-settings.json';
const VERSIONS = '/opt/example/versions';

const rootFolder: Stat = { kind: 'folder', uid: 0, gid: 0, mode: 0o755 };
const rootFile: Stat = { kind: 'file', uid: 0, gid: 0, mode: 0o644 };

function folders(world: Entries, ...paths: string[]): void {
  world['/'] = { stat: rootFolder };
  for (const p of paths) {
    const parts = p.split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) {
      const at = '/' + parts.slice(0, i).join('/');
      if (world[at] === undefined) world[at] = { stat: rootFolder };
    }
  }
}

function plist(program: string): string {
  return (
    '<?xml version="1.0"?><plist><dict><key>Label</key><string>x</string>' +
    `<key>ProgramArguments</key><array><string>${program}</string></array></dict></plist>`
  );
}

const LIST_TEXT = [
  'format=1',
  'user=you',
  'admin_uid=502',
  `rules_page=${RULES}`,
  `managed_settings=${MANAGED}`,
  `versions=${VERSIONS}`,
  'job.branch_copy=example.branch-copy',
  'job.courier=example.courier',
  'job.wake=example.wake',
  'runner=launchd:example.runner',
  'project.alpha.repo=/work/alpha',
  'project.beta.repo=/work/beta',
  '',
].join('\n');

function cleanWorld(listText: string = LIST_TEXT): Entries {
  const w: Entries = {};
  folders(w, LIST, RULES, MANAGED, VERSIONS, '/Library/LaunchDaemons', '/usr/local/bin/courier', '/work/alpha/.git', '/work/beta/.git');
  folders(w, `${HOME}/Library/LaunchAgents`);
  w[LIST] = { stat: rootFile, text: listText };
  w[RULES] = { stat: rootFile, text: readTemplate('rules-page.md').replace('<your name>', 'you') };
  w[MANAGED] = { stat: rootFile, text: readTemplate('managed-settings.json') };
  w[`${VERSIONS}/1.0`] = { stat: rootFolder, children: [] };
  w[VERSIONS] = { stat: rootFolder, children: ['1.0'] };
  w['/usr/local/bin/tool'] = { stat: { ...rootFile, mode: 0o755 } };
  w['/usr/local/bin/courier'] = { stat: { ...rootFile, mode: 0o755 } };
  for (const label of ['example.branch-copy', 'example.runner']) {
    w[`${HOME}/Library/LaunchAgents/${label}.plist`] = { stat: rootFile, text: plist('/usr/local/bin/tool') };
  }
  for (const label of ['example.courier', 'example.wake']) {
    w[`/Library/LaunchDaemons/${label}.plist`] = { stat: rootFile, text: plist('/usr/local/bin/courier') };
  }
  return w;
}

const JOBS: Record<string, JobState> = {
  'gui/501/example.branch-copy': { state: 'loaded' },
  'gui/501/example.runner': { state: 'loaded' },
  'system/example.courier': { state: 'loaded' },
  'system/example.wake': { state: 'loaded' },
};

const run = (w: Entries, argv: string[] = ['--list', LIST], user?: Who) =>
  runCheck(argv, memoryProbe(w, { jobs: JOBS, ...(user !== undefined ? { user } : {}) }), readTemplate);

function statusOf(out: string, part: string): string | undefined {
  const line = out.split('\n').find((l) => l.slice(12).startsWith(part + '  ') || l.slice(12) === part);
  return line === undefined ? undefined : line.slice(0, 11).trim();
}

const LEFT_OUT = ['Keys', 'Remote control', 'Guard', 'Folder trust'];

describe('isMain', () => {
  const self = fileURLToPath(new URL('./check.ts', import.meta.url));
  const url = new URL('./check.ts', import.meta.url).href;
  it('is true when the runtime says so', () => {
    expect(isMain({ main: true, url }, undefined)).toBe(true);
  });
  it('is true without import.meta.main when the program named is this file', () => {
    expect(isMain({ url }, self)).toBe(true);
    expect(isMain({ main: undefined, url }, self)).toBe(true);
  });
  it('is false when another file is the program', () => {
    expect(isMain({ url }, self.replace(/check\.ts$/, 'other.ts'))).toBe(false);
    expect(isMain({ url }, undefined)).toBe(false);
    expect(isMain({ main: false, url }, '/elsewhere/run.ts')).toBe(false);
  });
});

describe('formatReport', () => {
  it('pads the status, indents detail and You lines, and counts', () => {
    const out = formatReport([
      { part: 'Alpha', status: 'present', detail: ['/a'], you: [] },
      { part: 'Beta', status: 'missing', detail: ['no file at /b', 'second'], you: ['You: do it'] },
      { part: 'Gamma', status: 'cannot tell', detail: ['not checked: why'], you: [] },
      { part: 'Delta', status: 'stale', detail: [], you: [] },
    ]);
    const lines = out.split('\n');
    expect(lines[0]).toBe('Wideawake machine check');
    expect(lines[1]).toBe('');
    expect(lines).toContain('present     Alpha  /a');
    expect(lines).toContain('missing     Beta  no file at /b');
    expect(lines).toContain(' '.repeat(13) + 'second');
    expect(lines).toContain(' '.repeat(13) + 'You: do it');
    expect(lines).toContain('cannot tell Gamma  not checked: why');
    expect(lines).toContain('stale       Delta');
    expect(out.trimEnd().split('\n').at(-1)).toBe('1 present, 1 missing, 1 stale, 1 cannot tell');
  });
});

describe('leftOutRows', () => {
  it('names the four parts with their own steps', () => {
    const rows = leftOutRows();
    expect(rows.map((r) => r.part)).toEqual(LEFT_OUT);
    for (const r of rows) {
      expect(r.status).toBe('cannot tell');
      expect(r.detail).toEqual(['not checked: left out of the first version']);
      expect(r.you).toHaveLength(1);
    }
    expect(rows[0].you).toEqual(['You: open Keychain Access and look for each item your jobs name']);
    expect(rows[1].you).toEqual(["You: open the app's settings and check remote control"]);
    expect(rows[2].you).toEqual(['You: if you use the guard, check it with its own installer\'s check']);
    expect(rows[3].you).toEqual(['You: open each project folder once in the app and answer its trust question yourself']);
  });
});

describe('runCheck', () => {
  it('passes a whole clean machine', () => {
    const r = run(cleanWorld());
    for (const part of ['Machine list', 'Rules page', 'Managed settings', 'Installed versions', 'Branch copy', 'Runner', 'Courier', 'Wake', 'Project alpha', 'Project beta']) {
      expect(statusOf(r.out, part), `${part}\n${r.out}`).toBe('present');
    }
    for (const part of LEFT_OUT) expect(statusOf(r.out, part)).toBe('cannot tell');
    expect(r.code).toBe(0);
    expect(r.out).toContain('10 present, 0 missing, 0 stale, 4 cannot tell');
  });

  it('orders the rows as written down', () => {
    const r = run(cleanWorld());
    const order = ['Machine list', 'Rules page', 'Managed settings', 'Installed versions', 'Branch copy', 'Runner', 'Courier', 'Wake', 'Project alpha', 'Project beta', ...LEFT_OUT];
    const at = order.map((part) => r.out.split('\n').findIndex((l) => l.slice(12).startsWith(part + '  ') || l.slice(12) === part));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('exits 0 when the only rows that are not present are cannot tell', () => {
    const w = cleanWorld(LIST_TEXT.replace('runner=launchd:example.runner', 'runner=app'));
    const r = run(w);
    expect(statusOf(r.out, 'Runner')).toBe('cannot tell');
    expect(r.code).toBe(0);
  });

  it('exits 1 when one part is broken', () => {
    const w = cleanWorld();
    delete w[RULES];
    const r = run(w);
    expect(statusOf(r.out, 'Rules page')).toBe('missing');
    expect(r.code).toBe(1);
  });

  it('exits 2 with the usage line for an unknown argument', () => {
    const r = run(cleanWorld(), ['--bogus']);
    expect(r.code).toBe(2);
    expect(r.out).toContain(USAGE);
    expect(USAGE).toContain('--list');
  });

  it('exits 2 for --list without a path', () => {
    expect(run(cleanWorld(), ['--list']).code).toBe(2);
  });

  it('uses the default list path when none is given', () => {
    const w = cleanWorld();
    w['/usr/local/etc/wideawake/machine'] = w[LIST];
    delete w[LIST];
    const r = run(w, []);
    expect(r.out).toContain('/usr/local/etc/wideawake/machine');
  });

  it('exits 2 for an unknown format', () => {
    const r = run(cleanWorld('format=2\nuser=you\n'));
    expect(r.code).toBe(2);
    expect(r.out).toContain('This checker reads machine list format 1; the list names another.');
  });

  it('never prints the format value it read', () => {
    const r = run(cleanWorld('format=SECRET-MARKER\nuser=you\n'));
    expect(r.code).toBe(2);
    expect(r.out).toBe('This checker reads machine list format 1; the list names another.\n');
  });

  it('names the list user only when it looks like a login', () => {
    const admin: Who = { uid: 502, gids: [20], home: '/home-of/admin-you', login: 'admin-you' };
    for (const user of ['SECRET-MARKER', "a'b", 'a b', '9you', 'You']) {
      const r = run(cleanWorld(LIST_TEXT.replace('user=you', `user=${user}`)), ['--list', LIST], admin);
      expect(r.code, user).toBe(2);
      expect(r.out, user).toBe("Run this as the sessions' user named in the machine list.\n");
    }
    const ok = run(cleanWorld(LIST_TEXT.replace('user=you', 'user=_you-2')), ['--list', LIST], admin);
    expect(ok.out).toBe("Run this as _you-2, the sessions' user named in the machine list.\n");
  });

  it('exits 2 when run as another login than the list user', () => {
    const r = run(cleanWorld(), ['--list', LIST], { uid: 502, gids: [20], home: '/home-of/admin-you', login: 'admin-you' });
    expect(r.code).toBe(2);
    expect(r.out.trim()).toBe("Run this as you, the sessions' user named in the machine list.");
  });

  it('exits 2 when run as root, before reading anything', () => {
    const r = run({}, ['--list', LIST], { uid: 0, gids: [0], home: '/var/root', login: 'root' });
    expect(r.code).toBe(2);
    expect(r.out.trim()).toBe("Run this as the sessions' user, not as root.");
  });

  it('says cannot tell for every other part when the list is absent', () => {
    const w = cleanWorld();
    delete w[LIST];
    const r = run(w);
    expect(r.code).toBe(1);
    expect(statusOf(r.out, 'Machine list')).toBe('missing');
    for (const part of ['Rules page', 'Managed settings', 'Installed versions', 'Branch copy', 'Runner']) {
      expect(statusOf(r.out, part), part).toBe('cannot tell');
    }
    expect(r.out.split('not checked: no machine list').length - 1).toBe(5);
    expect(r.out).not.toContain('Project ');
    for (const part of LEFT_OUT) expect(statusOf(r.out, part)).toBe('cannot tell');
  });

  it('handles a list that is denied', () => {
    const w = cleanWorld();
    w[LIST] = 'denied';
    const r = run(w);
    expect(statusOf(r.out, 'Machine list')).toBe('cannot tell');
    expect(r.code).toBe(0);
  });

  it('never prints the text of a file it read', () => {
    const M = 'SECRET-MARKER';
    const w = cleanWorld();
    const managed = JSON.parse(readTemplate('managed-settings.json'));
    managed[M] = M;
    managed.permissions.allow = [M];
    w[MANAGED] = { stat: rootFile, text: JSON.stringify(managed) };
    w[RULES] = { stat: rootFile, text: readTemplate('rules-page.md').replace('<your name>', M) + `\n${M}\n` };
    const proj = (extra: unknown) => JSON.stringify({ [M]: M, ...(extra as object) });
    w['/work/alpha/.claude/settings.json'] = {
      stat: rootFile,
      text: proj({ sandbox: { filesystem: { allowWrite: [`/work/beta/${M}`] } } }),
    };
    w['/work/beta/.claude/settings.local.json'] = { stat: rootFile, text: proj({}) };
    w[`${HOME}/.claude/settings.json`] = { stat: rootFile, text: proj({ permissions: { additionalDirectories: [`/elsewhere/${M}`] } }) };
    w['/work/alpha/.claude'] = { stat: rootFolder, children: ['settings.json'] };
    const r = run(w);
    expect(r.out).not.toContain(M);
    expect(statusOf(r.out, 'Project alpha'), r.out).toBe('stale');
    expect(r.out).toContain('/work/alpha/.claude/settings.json');
    expect(r.out).toContain('reaches beta');
    expect(r.code).toBe(1);
  });

  it('never prints the text of an unreadable settings file either', () => {
    const M = 'SECRET-MARKER';
    const w = cleanWorld();
    w['/work/alpha/.claude/settings.json'] = { stat: rootFile, text: `// ${M}\n{ ${M} }` };
    const r = run(w);
    expect(r.out).not.toContain(M);
    expect(statusOf(r.out, 'Project alpha')).toBe('cannot tell');
  });
});
