import { describe, expect, it } from 'vitest';
import type { MachineList } from './list.ts';
import { memoryProbe, type MemoryEntry } from './memory-probe.ts';
import { projectRows, reaches, versionsRow, writePaths } from './rows-projects.ts';

type Entries = Record<string, MemoryEntry | 'denied'>;

const st = (kind: 'file' | 'folder' | 'link', uid: number, mode: number) => ({ kind, uid, gid: 0, mode });
const dir = (uid = 0, mode = 0o755, children?: string[]): MemoryEntry => ({ stat: st('folder', uid, mode), children });
const file = (uid = 0, mode = 0o644, text?: string): MemoryEntry => ({ stat: st('file', uid, mode), text });

const HOME = '/home-of/you';
const VERSIONS = '/opt/example/versions';

function listOf(over: Partial<MachineList> = {}): MachineList {
  return {
    format: 1,
    user: 'you',
    adminUid: 502,
    rulesPage: '/etc/example/rules.md',
    managedSettings: '/etc/example/managed-settings.json',
    versions: VERSIONS,
    jobs: {},
    projects: [],
    ...over,
  };
}

function versionsWorld(over: Entries = {}): Entries {
  return {
    '/': dir(),
    '/opt': dir(),
    '/opt/example': dir(),
    [VERSIONS]: dir(0, 0o755, ['1.0', 'notes']),
    [`${VERSIONS}/1.0`]: dir(0, 0o755, ['tool']),
    [`${VERSIONS}/1.0/tool`]: file(0, 0o755),
    [`${VERSIONS}/notes`]: file(0, 0o644),
    ...over,
  };
}

describe('versionsRow', () => {
  it('is present for a clean folder', () => {
    const row = versionsRow(memoryProbe(versionsWorld()), listOf());
    expect(row.part).toBe('Installed versions');
    expect(row.status).toBe('present');
    expect(row.you).toEqual([]);
  });
  it('is stale when a version folder is writable by the user', () => {
    const w = versionsWorld({ [`${VERSIONS}/1.0`]: dir(501, 0o755, ['tool']) });
    const row = versionsRow(memoryProbe(w), listOf());
    expect(row.status).toBe('stale');
    expect(row.detail.join('\n')).toContain(`${VERSIONS}/1.0`);
    expect(row.you).toEqual([
      `You, at the admin login: sudo chown -R root:wheel '${VERSIONS}' && sudo chmod -R go-w '${VERSIONS}'`,
    ]);
  });
  it('is stale when a file inside is owned by the user', () => {
    const w = versionsWorld({ [`${VERSIONS}/1.0/tool`]: file(501, 0o755) });
    const row = versionsRow(memoryProbe(w), listOf());
    expect(row.status).toBe('stale');
    expect(row.detail.join('\n')).toContain(`${VERSIONS}/1.0/tool`);
  });
  it('is stale for a link inside, and does not follow it', () => {
    const w = versionsWorld({ [`${VERSIONS}/notes`]: { stat: st('link', 0, 0o777) } });
    const row = versionsRow(memoryProbe(w), listOf());
    expect(row.status).toBe('stale');
    expect(row.detail.join('\n')).toContain(`${VERSIONS}/notes is a link`);
  });
  it('is stale for a problem above the folder, with its own line', () => {
    const w = versionsWorld({ '/opt/example': dir(501) });
    const row = versionsRow(memoryProbe(w), listOf());
    expect(row.status).toBe('stale');
    expect(row.you).toEqual([
      "You, at the admin login: make '/opt/example' owned by root and closed to the sessions' user",
    ]);
  });
  it('is stale for an entry inside whose group is not wheel and can write it', () => {
    const w = versionsWorld({ [`${VERSIONS}/1.0`]: { stat: { kind: 'folder', uid: 0, gid: 80, mode: 0o775 }, children: ['tool'] } });
    const row = versionsRow(memoryProbe(w), listOf());
    expect(row.status).toBe('stale');
    expect(row.detail).toEqual([`${VERSIONS}/1.0 can be written by a group other than wheel`]);
    expect(row.you).toEqual([
      `You, at the admin login: sudo chown -R root:wheel '${VERSIONS}' && sudo chmod -R go-w '${VERSIONS}'`,
    ]);
  });
  it('prints a listed name with odd characters escaped, so it cannot fake a report line', () => {
    const odd = 'x\npresent     Managed settings';
    const w = versionsWorld({
      [VERSIONS]: dir(0, 0o755, ['1.0', 'notes', odd]),
      [`${VERSIONS}/${odd}`]: file(501, 0o644),
    });
    const row = versionsRow(memoryProbe(w), listOf());
    expect(row.status).toBe('stale');
    expect(row.detail).toEqual([`${JSON.stringify(`${VERSIONS}/${odd}`)} is not owned by root or the admin login`]);
    expect(row.detail.join('').includes('\n')).toBe(false);
    expect(row.you).toEqual([
      `You, at the admin login: sudo chown -R root:wheel '${VERSIONS}' && sudo chmod -R go-w '${VERSIONS}'`,
    ]);
  });
  it('is missing without a versions line', () => {
    const row = versionsRow(memoryProbe(versionsWorld()), listOf({ versions: undefined }));
    expect(row.status).toBe('missing');
    expect(row.you).toEqual([
      'You, at the admin login: add a line versions=<folder> to the machine list when a project first uses the system form of install',
    ]);
  });
  it('is missing when the folder is absent', () => {
    const row = versionsRow(memoryProbe({ '/': dir() }), listOf());
    expect(row.status).toBe('missing');
    expect(row.you).toEqual([
      `You, at the admin login: sudo mkdir -p '${VERSIONS}' && sudo chown root:wheel '${VERSIONS}' && sudo chmod 755 '${VERSIONS}'`,
    ]);
  });
  it('is cannot tell when a folder cannot be listed', () => {
    const w = versionsWorld({ [`${VERSIONS}/1.0`]: 'denied' });
    const row = versionsRow(memoryProbe(w), listOf());
    expect(row.status).toBe('cannot tell');
    expect(row.detail[0].startsWith('not checked: ')).toBe(true);
  });
  it('is cannot tell past 10000 entries', () => {
    const names = Array.from({ length: 10001 }, (_, i) => `f${i}`);
    const w = versionsWorld({ [VERSIONS]: dir(0, 0o755, names) });
    for (const n of names) w[`${VERSIONS}/${n}`] = file();
    const row = versionsRow(memoryProbe(w), listOf());
    expect(row.status).toBe('cannot tell');
    expect(row.detail[0]).toBe('not checked: more than 10000 entries');
  });
});

describe('reaches', () => {
  it('is true for equal, child and parent', () => {
    expect(reaches('/a/b', '/a/b')).toBe(true);
    expect(reaches('/a/b/c', '/a/b')).toBe(true);
    expect(reaches('/a', '/a/b')).toBe(true);
    expect(reaches('/', '/a/b')).toBe(true);
  });
  it('is false for a sibling with a shared prefix', () => {
    expect(reaches('/a/b', '/a/bc')).toBe(false);
    expect(reaches('/a/bc', '/a/b')).toBe(false);
  });
});

describe('reaches, ignoring case', () => {
  it('is true when only the case differs', () => {
    expect(reaches('/a/BETA', '/a/beta')).toBe(true);
    expect(reaches('/A', '/a/beta')).toBe(true);
    expect(reaches('/a/beta/X', '/A/Beta')).toBe(true);
    expect(reaches('/a/BETAx', '/a/beta')).toBe(false);
  });
});

describe('writePaths', () => {
  const allow = (...xs: string[]) => ({ sandbox: { filesystem: { allowWrite: xs } } });
  const extra = (...xs: string[]) => ({ permissions: { additionalDirectories: xs } });

  it('resolves absolute, double-slash and home forms', () => {
    expect(writePaths(allow('/x/y', '//x/z', '~/w', '/x/t/'), 'project', '/r', HOME)).toEqual({
      paths: ['/x/y', '/x/z', `${HOME}/w`, '/x/t'],
      unresolved: [],
    });
  });
  it('resolves relative forms against the project root in project settings', () => {
    expect(writePaths(allow('./out', 'tmp'), 'project', '/r', HOME).paths).toEqual(['/r/out', '/r/tmp']);
  });
  it('resolves relative forms against ~/.claude in user settings', () => {
    expect(writePaths(allow('./out', 'tmp'), 'user', '/r', HOME).paths).toEqual([
      `${HOME}/.claude/out`,
      `${HOME}/.claude/tmp`,
    ]);
  });
  it('leaves relative forms unresolved in managed settings', () => {
    const r = writePaths(allow('./out', 'tmp', '/ok'), 'managed', '/r', HOME);
    expect(r.paths).toEqual(['/ok']);
    expect(r.unresolved).toEqual(['./out', 'tmp']);
  });
  it('leaves globs unresolved', () => {
    const r = writePaths(allow('/x/*', '/y/a?', '/z/[ab]'), 'project', '/r', HOME);
    expect(r.paths).toEqual([]);
    expect(r.unresolved).toHaveLength(3);
  });
  it('resolves only absolute and home additionalDirectories', () => {
    const r = writePaths(extra('/x', '~/y', 'rel', './rel'), 'project', '/r', HOME);
    expect(r.paths).toEqual(['/x', `${HOME}/y`]);
    expect(r.unresolved).toEqual(['rel', './rel']);
  });
  it('reads nothing from other shapes', () => {
    expect(writePaths(undefined, 'project', '/r', HOME)).toEqual({ paths: [], unresolved: [] });
    expect(writePaths({ sandbox: 3, permissions: { additionalDirectories: 'x' } }, 'user', '/r', HOME)).toEqual({
      paths: [],
      unresolved: [],
    });
  });
});

const A = `${HOME}/proj/alpha`;
const B = `${HOME}/proj/beta`;
const SPOOL = `${HOME}/spool/beta`;
const MANAGED = '/etc/example/managed-settings.json';

function projectList(over: Partial<MachineList> = {}): MachineList {
  return listOf({
    projects: [
      { id: 'alpha', repo: A },
      { id: 'beta', repo: B, spool: SPOOL },
    ],
    ...over,
  });
}

function world(over: Entries = {}): Entries {
  return {
    [A]: dir(501),
    [`${A}/.git`]: dir(501),
    [B]: dir(501),
    [`${B}/.git`]: dir(501),
    [SPOOL]: dir(501),
    ...over,
  };
}

const json = (v: unknown) => file(501, 0o644, JSON.stringify(v));
const allow = (...xs: string[]) => json({ sandbox: { filesystem: { allowWrite: xs } } });
const byId = (rows: ReturnType<typeof projectRows>, id: string) => rows.find((r) => r.part === `Project ${id}`)!;

describe('projectRows', () => {
  it('is present for two projects with separate write paths', () => {
    const w = world({
      [`${A}/.claude/settings.json`]: allow('./out'),
      [`${B}/.claude/settings.local.json`]: allow(`${B}/tmp`),
    });
    const rows = projectRows(memoryProbe(w), projectList());
    expect(rows.map((r) => r.part)).toEqual(['Project alpha', 'Project beta']);
    for (const r of rows) {
      expect(r.status).toBe('present');
      expect(r.you).toEqual([]);
    }
    expect(rows[0].detail[0]).toBe(A);
  });

  it('marks alpha stale when its settings reach beta', () => {
    const w = world({ [`${A}/.claude/settings.json`]: allow(B) });
    const rows = projectRows(memoryProbe(w), projectList());
    expect(byId(rows, 'alpha').status).toBe('stale');
    expect(byId(rows, 'alpha').detail).toEqual([
      `'${A}/.claude/settings.json' holds a write path that reaches beta, its repository`,
    ]);
    expect(byId(rows, 'alpha').you).toEqual([
      `You: remove the write path from '${A}/.claude/settings.json' that reaches beta, or move one project's folder so they do not nest`,
    ]);
    expect(byId(rows, 'beta').status).toBe('present');
  });

  it('marks both stale for a user-level write path that is their parent', () => {
    const w = world({ [`${HOME}/.claude/settings.json`]: allow(`${HOME}/proj`) });
    const rows = projectRows(memoryProbe(w), projectList());
    expect(byId(rows, 'alpha').status).toBe('stale');
    expect(byId(rows, 'beta').status).toBe('stale');
    expect(byId(rows, 'alpha').you).toEqual([
      `You: narrow the write path in '${HOME}/.claude/settings.json' so it names one project's folder`,
    ]);
  });

  it('marks alpha stale when a write path reaches beta spool', () => {
    const w = world({ [`${A}/.claude/settings.local.json`]: allow(SPOOL) });
    const rows = projectRows(memoryProbe(w), projectList());
    expect(byId(rows, 'alpha').status).toBe('stale');
    expect(byId(rows, 'alpha').detail.join('\n')).toContain('reaches beta, its spool');
    expect(byId(rows, 'beta').status).toBe('present');
  });

  it('marks both stale for a managed drop-in that is their parent', () => {
    const w = world({
      '/etc/example': dir(0, 0o755),
      '/etc/example/managed-settings.d': dir(0, 0o755, ['10-extra.json', 'readme.txt']),
      '/etc/example/managed-settings.d/10-extra.json': file(0, 0o644, JSON.stringify({
        sandbox: { filesystem: { allowWrite: [`${HOME}/proj`] } },
      })),
    });
    const rows = projectRows(memoryProbe(w), projectList());
    expect(byId(rows, 'alpha').status).toBe('stale');
    expect(byId(rows, 'beta').status).toBe('stale');
    expect(byId(rows, 'alpha').detail.join('\n')).toContain('/etc/example/managed-settings.d/10-extra.json');
    expect(byId(rows, 'alpha').you).toEqual([
      "You, at the admin login: narrow the write path in '/etc/example/managed-settings.d/10-extra.json' so it names one project's folder",
    ]);
  });

  it('marks both stale when one project folder sits inside another, with no settings at all', () => {
    const inner = `${A}/beta`;
    const w: Entries = { [A]: dir(501), [`${A}/.git`]: dir(501), [inner]: dir(501), [`${inner}/.git`]: dir(501) };
    const list = listOf({ projects: [{ id: 'alpha', repo: A }, { id: 'beta', repo: inner }] });
    const rows = projectRows(memoryProbe(w), list);
    expect(byId(rows, 'alpha').status).toBe('stale');
    expect(byId(rows, 'alpha').detail).toEqual([`'${A}', this project's own folder, reaches beta, its repository`]);
    expect(byId(rows, 'alpha').you).toEqual(["You: move one project's folder so they do not nest"]);
    expect(byId(rows, 'beta').status).toBe('stale');
    expect(byId(rows, 'beta').detail).toEqual([`'${inner}', this project's own folder, reaches alpha, its repository`]);
  });

  it('marks a project stale when another project folder sits inside its spool', () => {
    const list = listOf({ projects: [{ id: 'alpha', repo: A, spool: `${HOME}/proj` }, { id: 'beta', repo: B }] });
    const w = world({ [`${HOME}/proj`]: dir(501) });
    const a = byId(projectRows(memoryProbe(w), list), 'alpha');
    expect(a.status).toBe('stale');
    expect(a.detail).toContain(`'${HOME}/proj', this project's own spool, reaches beta, its repository`);
  });

  it('marks alpha stale when its write path names beta in another case', () => {
    const w = world({ [`${A}/.claude/settings.json`]: allow(`${HOME}/PROJ/Beta`) });
    const rows = projectRows(memoryProbe(w), projectList());
    expect(byId(rows, 'alpha').status).toBe('stale');
    expect(byId(rows, 'alpha').detail).toEqual([
      `'${A}/.claude/settings.json' holds a write path that reaches beta, its repository`,
    ]);
  });

  it('is cannot tell when a write path passes through a link', () => {
    const w = world({
      [`${HOME}/elsewhere`]: { stat: st('link', 501, 0o755) },
      [`${A}/.claude/settings.json`]: allow(`${HOME}/elsewhere/out`),
    });
    const rows = projectRows(memoryProbe(w), projectList());
    const a = byId(rows, 'alpha');
    expect(a.status).toBe('cannot tell');
    expect(a.detail).toEqual([`not checked: a write path in '${A}/.claude/settings.json' passes through a link`]);
    expect(a.you).toEqual([`You: check '${A}/.claude/settings.json' by hand`]);
    expect(byId(rows, 'beta').status).toBe('present');
  });

  it('passes over a link owned by root on a write path, as the system folders are', () => {
    const w = world({
      '/tmp': { stat: st('link', 0, 0o755) },
      [`${A}/.claude/settings.json`]: allow('/tmp/out'),
    });
    expect(byId(projectRows(memoryProbe(w), projectList()), 'alpha').status).toBe('present');
  });

  it('compares real paths too: a write path through a root-owned link reaches what lies behind it', () => {
    const inner = '/private/tmp/x/beta';
    const w: Entries = {
      ...world(),
      '/tmp': { stat: st('link', 0, 0o755) },
      '/private/tmp': dir(0, 0o1777),
      '/private/tmp/x': dir(501),
      [inner]: dir(501),
      [`${inner}/.git`]: dir(501),
      [`${A}/.claude/settings.json`]: allow('/tmp/x'),
    };
    const list = listOf({ projects: [{ id: 'alpha', repo: A }, { id: 'beta', repo: inner }] });
    const a = byId(projectRows(memoryProbe(w, { links: { '/tmp': '/private/tmp' } }), list), 'alpha');
    expect(a.status).toBe('stale');
    expect(a.detail).toEqual([`'${A}/.claude/settings.json' holds a write path that reaches beta, its repository`]);
  });

  it('compares real project folders too: a repository behind a root-owned link nests', () => {
    const w: Entries = {
      '/tmp': { stat: st('link', 0, 0o755) },
      '/private/tmp': dir(0, 0o1777),
      '/private/tmp/alpha': dir(501),
      '/private/tmp/alpha/.git': dir(501),
      '/private/tmp/alpha/beta': dir(501),
      '/private/tmp/alpha/beta/.git': dir(501),
    };
    const list = listOf({ projects: [{ id: 'alpha', repo: '/tmp/alpha' }, { id: 'beta', repo: '/private/tmp/alpha/beta' }] });
    const rows = projectRows(memoryProbe(w, { links: { '/tmp': '/private/tmp' } }), list);
    expect(byId(rows, 'alpha').status).toBe('stale');
    expect(byId(rows, 'beta').status).toBe('stale');
  });

  it('is cannot tell when a folder on a write path cannot be looked at', () => {
    const w = world({
      [`${HOME}/closed`]: 'denied',
      [`${A}/.claude/settings.json`]: allow(`${HOME}/closed/out`),
    });
    const a = byId(projectRows(memoryProbe(w), projectList()), 'alpha');
    expect(a.status).toBe('cannot tell');
    expect(a.detail).toEqual([`not checked: a write path in '${A}/.claude/settings.json' could not be followed`]);
    expect(a.you).toEqual([`You: check '${A}/.claude/settings.json' by hand`]);
  });

  it('is cannot tell when a write path is itself a link', () => {
    const w = world({
      [`${HOME}/out`]: { stat: st('link', 501, 0o755) },
      [`${HOME}/.claude/settings.json`]: allow(`${HOME}/out`),
    });
    for (const r of projectRows(memoryProbe(w), projectList())) {
      expect(r.status).toBe('cannot tell');
      expect(r.detail).toEqual([`not checked: a write path in '${HOME}/.claude/settings.json' passes through a link`]);
    }
  });

  it('prints a managed drop-in name with odd characters escaped', () => {
    const odd = '10-x\npresent     Project beta.json';
    const w = world({
      '/etc/example': dir(0, 0o755),
      '/etc/example/managed-settings.d': dir(0, 0o755, [odd]),
      [`/etc/example/managed-settings.d/${odd}`]: file(0, 0o644, JSON.stringify({
        sandbox: { filesystem: { allowWrite: [`${HOME}/proj`] } },
      })),
    });
    const a = byId(projectRows(memoryProbe(w), projectList()), 'alpha');
    expect(a.status).toBe('stale');
    const shown = JSON.stringify(`/etc/example/managed-settings.d/${odd}`);
    expect(a.detail.join(' ')).toContain(shown);
    expect([...a.detail, ...a.you].some((l) => l.includes('\n'))).toBe(false);
  });

  it('is cannot tell for a relative additionalDirectories entry, never printing the entry', () => {
    const w = world({ [`${A}/.claude/settings.json`]: json({ permissions: { additionalDirectories: ['elsewhere-dir'] } }) });
    const rows = projectRows(memoryProbe(w), projectList());
    const a = byId(rows, 'alpha');
    expect(a.status).toBe('cannot tell');
    expect(a.detail).toEqual([
      `not checked: an entry in '${A}/.claude/settings.json' that this checker cannot resolve (a relative or patterned path)`,
    ]);
    expect(a.you).toEqual([`You: check '${A}/.claude/settings.json' by hand`]);
    expect(byId(rows, 'beta').status).toBe('present');
  });

  it('is cannot tell for a glob', () => {
    const w = world({ [`${B}/.claude/settings.json`]: allow('/x/*') });
    expect(byId(projectRows(memoryProbe(w), projectList()), 'beta').status).toBe('cannot tell');
  });

  it('is missing when a named spool folder is absent', () => {
    const w = world();
    delete w[SPOOL];
    const b = byId(projectRows(memoryProbe(w), projectList()), 'beta');
    expect(b.status).toBe('missing');
    expect(b.you).toEqual([
      `You: the dashboard's installer makes '${SPOOL}'; rerun it, or remove the spool line from the machine list`,
    ]);
  });

  it('counts .git as a file as a repository', () => {
    const w = world({ [`${A}/.git`]: file(501) });
    expect(byId(projectRows(memoryProbe(w), projectList()), 'alpha').status).toBe('present');
  });

  it('is missing when the repository folder is absent', () => {
    const w = world();
    delete w[A];
    delete w[`${A}/.git`];
    const a = byId(projectRows(memoryProbe(w), projectList()), 'alpha');
    expect(a.status).toBe('missing');
    expect(a.you).toEqual([
      `You: clone or make the repository at '${A}', then open the folder once in the app and answer its trust question yourself`,
    ]);
  });

  it('is stale when there is no .git inside', () => {
    const w = world();
    delete w[`${A}/.git`];
    const a = byId(projectRows(memoryProbe(w), projectList()), 'alpha');
    expect(a.status).toBe('stale');
    expect(a.you).toEqual([`You: '${A}' is not a git repository; clone or make it there`]);
  });

  it('is cannot tell for invalid JSON, naming the file', () => {
    const w = world({ [`${A}/.claude/settings.json`]: file(501, 0o644, '{ // comment\n}') });
    const a = byId(projectRows(memoryProbe(w), projectList()), 'alpha');
    expect(a.status).toBe('cannot tell');
    expect(a.detail.join('\n')).toContain(`${A}/.claude/settings.json`);
    expect(a.detail[0].startsWith('not checked: ')).toBe(true);
    expect(a.you).toEqual([`You: check '${A}/.claude/settings.json' by hand`]);
  });

  it('is cannot tell for a settings file that is denied', () => {
    const w = world({ [`${A}/.claude/settings.local.json`]: 'denied' });
    const rows = projectRows(memoryProbe(w), projectList());
    expect(byId(rows, 'alpha').status).toBe('cannot tell');
    expect(byId(rows, 'beta').status).toBe('present');
  });

  it('is cannot tell for every project when the managed settings are unreadable', () => {
    const w = world({ [MANAGED]: 'denied' });
    const rows = projectRows(memoryProbe(w), projectList());
    for (const r of rows) {
      expect(r.status).toBe('cannot tell');
      expect(r.detail.join('\n')).toContain(MANAGED);
    }
  });

  it('is cannot tell for every project when the user settings are invalid JSON', () => {
    const w = world({ [`${HOME}/.claude/settings.json`]: file(501, 0o644, 'nope') });
    for (const r of projectRows(memoryProbe(w), projectList())) expect(r.status).toBe('cannot tell');
  });

  it('never prints a settings entry', () => {
    const w = world({
      [`${A}/.claude/settings.json`]: allow(`${B}/SECRET-MARKER`),
      [`${B}/.claude/settings.json`]: allow('SECRET-MARKER/rel'),
      [`${HOME}/.claude/settings.json`]: json({ permissions: { additionalDirectories: ['SECRET-MARKER'] } }),
    });
    const rows = projectRows(memoryProbe(w), projectList());
    const text = JSON.stringify(rows);
    expect(text).not.toContain('SECRET-MARKER');
    const w2 = world({ [`${A}/.claude/settings.json`]: allow(`${B}/SECRET-MARKER`) });
    const rows2 = projectRows(memoryProbe(w2), projectList());
    expect(byId(rows2, 'alpha').status).toBe('stale');
    expect(JSON.stringify(rows2)).not.toContain('SECRET-MARKER');
  });
});
