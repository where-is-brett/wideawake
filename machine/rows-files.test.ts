import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseMachineList } from './list.ts';
import { memoryProbe, type MemoryEntry } from './memory-probe.ts';
import { listRow, managedSettingsRow, requiredHeadings, requiredSettings, rulesPageRow } from './rows-files.ts';
import type { MachineList } from './list.ts';
import type { Stat } from './probe.ts';

const RULES_TEMPLATE = readFileSync(new URL('./templates/rules-page.md', import.meta.url), 'utf8');
const SETTINGS_TEMPLATE = readFileSync(new URL('./templates/managed-settings.json', import.meta.url), 'utf8');

const RULES = '/etc/home/rules.md';
const SETTINGS = '/etc/home/managed/managed-settings.json';
const DROPS = '/etc/home/managed/managed-settings.d';
const LIST_PATH = '/etc/home/machine-list';

const LIST: MachineList = {
  format: 1,
  user: 'you',
  rulesPage: RULES,
  managedSettings: SETTINGS,
  jobs: {},
  projects: [],
};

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

function withFile(files: Files, path: string, text: string, stat: Stat = root('file')): Files {
  return { ...files, [path]: { stat, text } };
}

const USER_OWNED = { kind: 'file', uid: 501, gid: 20, mode: 0o644 } as const;

describe('requiredHeadings', () => {
  it('takes the first heading with a name in it, as a page written with a name has it', () => {
    const h = requiredHeadings(RULES_TEMPLATE);
    expect(h.some((r) => r.test("## Alex's requests come first"))).toBe(true);
    expect(RULES_TEMPLATE).toContain("\n## <your name>'s requests come first\n");
  });

  it('has six headings, one matching any name', () => {
    const h = requiredHeadings(RULES_TEMPLATE);
    expect(h).toHaveLength(6);
    expect(h.some((r) => r.test('## Only when Alex asks'))).toBe(true);
    expect(h.some((r) => r.test('## Only when  asks'))).toBe(false);
    expect(h.some((r) => r.test('## Never'))).toBe(true);
    expect(h.some((r) => r.test('## Never more'))).toBe(false);
  });
});

describe('rulesPageRow', () => {
  const page = RULES_TEMPLATE.replaceAll('<your name>', 'Alex');
  const base = folders('/etc/home');

  it('is present for the filled-in template, root-owned 644', () => {
    const row = rulesPageRow(memoryProbe(withFile(base, RULES, page)), LIST, RULES_TEMPLATE);
    expect(row.status).toBe('present');
    expect(row.you).toEqual([]);
  });

  it('is stale when a heading is removed, naming it from the template', () => {
    const text = page.replace('## Never\n', '');
    const row = rulesPageRow(memoryProbe(withFile(base, RULES, text)), LIST, RULES_TEMPLATE);
    expect(row.status).toBe('stale');
    expect(row.detail.join('\n')).toContain('## Never');
    expect(row.you).toEqual([`You, at the admin login: add the missing section to '${RULES}' from machine/templates/rules-page.md`]);
  });

  it('is stale when owned by the user', () => {
    const row = rulesPageRow(memoryProbe(withFile(base, RULES, page, USER_OWNED)), LIST, RULES_TEMPLATE);
    expect(row.status).toBe('stale');
    expect(row.you).toContain(`You, at the admin login: sudo chown root:wheel '${RULES}' && sudo chmod 644 '${RULES}'`);
  });

  it('is missing when absent', () => {
    const row = rulesPageRow(memoryProbe(base), LIST, RULES_TEMPLATE);
    expect(row.status).toBe('missing');
    expect(row.you).toEqual([
      `You, at the admin login: sudo mkdir -p '/etc/home' && sudo cp machine/templates/rules-page.md '${RULES}'`,
      'You: fill in your name and your lists in the copy before you rely on it',
    ]);
  });

  it('cannot tell when denied', () => {
    const row = rulesPageRow(memoryProbe({ ...base, [RULES]: 'denied' }), LIST, RULES_TEMPLATE);
    expect(row.status).toBe('cannot tell');
    expect(row.detail[0]).toBe('not checked: denied by test');
    expect(row.you).toEqual([`You: check '${RULES}' by hand`]);
  });

  it('cannot tell when a folder on the path is denied', () => {
    const row = rulesPageRow(memoryProbe({ ...withFile(base, RULES, page), '/etc/home': 'denied' }), LIST, RULES_TEMPLATE);
    expect(row.status).toBe('cannot tell');
    expect(row.detail[0].startsWith('not checked: ')).toBe(true);
  });

  it('never prints text read from the page', () => {
    const text = page + '\nSECRET-MARK\n';
    const row = rulesPageRow(memoryProbe(withFile(base, RULES, text.replace('## Never\n', ''))), LIST, RULES_TEMPLATE);
    expect(JSON.stringify(row)).not.toContain('SECRET-MARK');
  });
});

describe('requiredSettings', () => {
  it('reads the template', () => {
    const r = requiredSettings(SETTINGS_TEMPLATE);
    expect(r.deny).toContain('Read(~/.ssh/**)');
    expect(r.ask.length).toBeGreaterThan(15);
    expect(r.flags).toContainEqual(['permissions.disableBypassPermissionsMode', 'disable']);
    expect(r.flags).toContainEqual(['sandbox.enabled', true]);
    expect(r.flags).toContainEqual(['sandbox.failIfUnavailable', true]);
  });
});

describe('managedSettingsRow', () => {
  const base = folders('/etc/home/managed');
  const tpl = JSON.parse(SETTINGS_TEMPLATE);
  const settingsFs = (obj: unknown, extra: Files = {}): Files =>
    withFile({ ...base, ...extra }, SETTINGS, typeof obj === 'string' ? obj : JSON.stringify(obj));
  const row = (files: Files) => managedSettingsRow(memoryProbe(files), LIST, SETTINGS_TEMPLATE);
  const clone = () => JSON.parse(SETTINGS_TEMPLATE);

  it('is present when equal to the template', () => {
    const r = row(settingsFs(tpl));
    expect(r.status).toBe('present');
    expect(r.you).toEqual([]);
  });

  const entries: [string, string][] = [
    ...(tpl.permissions.deny as string[]).map((e): [string, string] => ['deny', e]),
    ...(tpl.permissions.ask as string[]).map((e): [string, string] => ['ask', e]),
  ];
  for (const [kind, entry] of entries) {
    it(`is stale without the ${kind} entry ${entry}`, () => {
      const s = clone();
      s.permissions[kind] = s.permissions[kind].filter((e: string) => e !== entry);
      const r = row(settingsFs(s));
      expect(r.status).toBe('stale');
      expect(r.detail).toContain(`missing ${kind} entry: ${entry}`);
      expect(r.you).toContain(`You, at the admin login: add the missing entries to '${SETTINGS}' from machine/templates/managed-settings.json`);
    });
  }

  it('is stale with sandbox.enabled false', () => {
    const s = clone();
    s.sandbox.enabled = false;
    const r = row(settingsFs(s));
    expect(r.status).toBe('stale');
    expect(r.detail.join('\n')).toContain('sandbox.enabled');
  });

  it('is stale when the bypass flag differs', () => {
    const s = clone();
    s.permissions.disableBypassPermissionsMode = 'allow';
    expect(row(settingsFs(s)).status).toBe('stale');
  });

  it('is stale when allowedDomains is not a list', () => {
    const s = clone();
    s.sandbox.network.allowedDomains = 'github.com';
    expect(row(settingsFs(s)).status).toBe('stale');
  });

  it('accepts an empty allowedDomains list', () => {
    const s = clone();
    s.sandbox.network.allowedDomains = [];
    expect(row(settingsFs(s)).status).toBe('present');
  });

  it('combines lists from a drop-in', () => {
    const s = clone();
    s.permissions.ask = s.permissions.ask.filter((e: string) => e !== 'Bash(gh pr merge)');
    const files = withFile(
      settingsFs(s, { [DROPS]: { stat: root('folder'), children: ['20-x.json', 'notes.txt'] } }),
      `${DROPS}/20-x.json`,
      JSON.stringify({ permissions: { ask: ['Bash(gh pr merge)'] } }),
    );
    expect(row(files).status).toBe('present');
  });

  it('lets a later drop-in win for a single value', () => {
    const files = withFile(
      settingsFs(tpl, { [DROPS]: { stat: root('folder'), children: ['20-x.json'] } }),
      `${DROPS}/20-x.json`,
      JSON.stringify({ sandbox: { enabled: false } }),
    );
    const r = row(files);
    expect(r.status).toBe('stale');
    expect(r.detail.join('\n')).toContain('sandbox.enabled');
  });

  it('applies drop-ins in name order', () => {
    let files = settingsFs(tpl, { [DROPS]: { stat: root('folder'), children: ['30-b.json', '20-a.json'] } });
    files = withFile(files, `${DROPS}/20-a.json`, JSON.stringify({ sandbox: { enabled: false } }));
    files = withFile(files, `${DROPS}/30-b.json`, JSON.stringify({ sandbox: { enabled: true } }));
    expect(row(files).status).toBe('present');
  });

  it('is stale for a drop-in owned by the user', () => {
    const files = withFile(
      settingsFs(tpl, { [DROPS]: { stat: root('folder'), children: ['20-x.json'] } }),
      `${DROPS}/20-x.json`,
      '{}',
      USER_OWNED,
    );
    const r = row(files);
    expect(r.status).toBe('stale');
    expect(r.detail.join('\n')).toContain(`${DROPS}/20-x.json`);
  });

  it('is stale for an empty drop-in folder the user can write', () => {
    const r = row(settingsFs(tpl, { [DROPS]: { stat: { kind: 'folder', uid: 501, gid: 20, mode: 0o755 }, children: [] } }));
    expect(r.status).toBe('stale');
    expect(r.detail).toContain(`${DROPS} is not owned by root or the admin login`);
    expect(r.you).toContain(`You, at the admin login: sudo chown root:wheel '${DROPS}' && sudo chmod 755 '${DROPS}'`);
  });

  it('is stale for a drop-in folder open to a group other than wheel', () => {
    const r = row(settingsFs(tpl, { [DROPS]: { stat: { kind: 'folder', uid: 0, gid: 80, mode: 0o775 }, children: [] } }));
    expect(r.status).toBe('stale');
    expect(r.detail).toContain(`${DROPS} can be written by a group other than wheel`);
  });

  it('is present for an empty drop-in folder owned by root', () => {
    expect(row(settingsFs(tpl, { [DROPS]: { stat: root('folder'), children: [] } })).status).toBe('present');
  });

  it('prints a drop-in name with odd characters escaped', () => {
    const odd = '20-x\npresent     Rules page.json';
    const files = withFile(
      settingsFs(tpl, { [DROPS]: { stat: root('folder'), children: [odd] } }),
      `${DROPS}/${odd}`,
      'nope',
      USER_OWNED,
    );
    const r = row(files);
    expect(r.status).toBe('stale');
    expect(r.detail).toContain(`${JSON.stringify(`${DROPS}/${odd}`)} is not valid JSON`);
    expect(r.detail).toContain(`${JSON.stringify(`${DROPS}/${odd}`)} is not owned by root or the admin login`);
    expect([...r.detail, ...r.you].some((l) => l.includes('\n'))).toBe(false);
  });

  it('is stale for invalid JSON, naming the file', () => {
    const r = row(settingsFs('{ // comment\n}'));
    expect(r.status).toBe('stale');
    expect(r.detail.join('\n')).toContain(SETTINGS);
    expect(r.detail.join('\n')).not.toContain('comment');
  });

  it('is stale for invalid JSON in a drop-in, naming that file', () => {
    const files = withFile(
      settingsFs(tpl, { [DROPS]: { stat: root('folder'), children: ['20-x.json'] } }),
      `${DROPS}/20-x.json`,
      'nope',
    );
    const r = row(files);
    expect(r.status).toBe('stale');
    expect(r.detail.join('\n')).toContain(`${DROPS}/20-x.json`);
  });

  it('is stale when owned by the user', () => {
    const files = withFile(base, SETTINGS, SETTINGS_TEMPLATE, USER_OWNED);
    const r = row(files);
    expect(r.status).toBe('stale');
    expect(r.you).toContain(`You, at the admin login: sudo chown root:wheel '${SETTINGS}' && sudo chmod 644 '${SETTINGS}'`);
  });

  it('is missing when absent', () => {
    const r = row(base);
    expect(r.status).toBe('missing');
    expect(r.you).toEqual([
      `You, at the admin login: sudo mkdir -p '/etc/home/managed' && sudo cp machine/templates/managed-settings.json '${SETTINGS}'`,
    ]);
  });

  it('cannot tell when denied', () => {
    const r = row({ ...base, [SETTINGS]: 'denied' });
    expect(r.status).toBe('cannot tell');
    expect(r.detail[0]).toBe('not checked: denied by test');
    expect(r.you).toEqual([`You: check '${SETTINGS}' by hand`]);
  });

  it('cannot tell when the drop-in folder is denied', () => {
    const r = row(settingsFs(tpl, { [DROPS]: 'denied' }));
    expect(r.status).toBe('cannot tell');
  });

  it('never prints text read from the file', () => {
    const s = clone();
    s.permissions.ask.push('Bash(SECRET-MARK)');
    s.permissions.deny = [];
    expect(JSON.stringify(row(settingsFs(s)))).not.toContain('SECRET-MARK');
  });
});

describe('listRow', () => {
  const base = folders('/etc/home');
  const text = [
    'format=1',
    'user=you',
    `rules_page=${RULES}`,
    `managed_settings=${SETTINGS}`,
  ].join('\n') + '\n';
  const parsedOf = (t: string) => parseMachineList(t);

  it('is present when clean and root-owned', () => {
    const r = listRow(memoryProbe(withFile(base, LIST_PATH, text)), LIST_PATH, parsedOf(text));
    expect(r.status).toBe('present');
  });

  it('is stale with the problems listed by line, without file text', () => {
    const bad = text + 'surprise-key=SECRET-MARK\nnot a pair SECRET-MARK\n';
    const r = listRow(memoryProbe(withFile(base, LIST_PATH, bad)), LIST_PATH, parsedOf(bad));
    expect(r.status).toBe('stale');
    expect(r.detail).toContain('line 5: unknown key');
    expect(r.detail).toContain('line 6: not a key=value line');
    expect(JSON.stringify(r)).not.toContain('SECRET-MARK');
    expect(JSON.stringify(r)).not.toContain('surprise-key');
    expect(r.you).toEqual([`You, at the admin login: correct the lines named above in '${LIST_PATH}'`]);
  });

  it('names a bad label and a bad path by kind, without the value', () => {
    const bad = text + "job.wake=../SECRET-MARK\nversions=/x'SECRET-MARK\n";
    const r = listRow(memoryProbe(withFile(base, LIST_PATH, bad)), LIST_PATH, parsedOf(bad));
    expect(r.status).toBe('stale');
    expect(r.detail).toEqual(['line 5: bad label', 'line 6: path holds a quote or control character']);
    expect(JSON.stringify(r)).not.toContain('SECRET-MARK');
  });

  it('names a bad site host name by kind, without the value', () => {
    const bad = text + 'project.alpha.repo=/etc/home/alpha\nproject.alpha.site=SECRET-MARK\n';
    const r = listRow(memoryProbe(withFile(base, LIST_PATH, bad)), LIST_PATH, parsedOf(bad));
    expect(r.status).toBe('stale');
    expect(r.detail).toEqual(['line 6: bad host name']);
    expect(JSON.stringify(r)).not.toContain('SECRET-MARK');
  });

  it('is stale when owned by the user', () => {
    const r = listRow(memoryProbe(withFile(base, LIST_PATH, text, USER_OWNED)), LIST_PATH, parsedOf(text));
    expect(r.status).toBe('stale');
    expect(r.you).toContain(`You, at the admin login: sudo chown root:wheel '${LIST_PATH}' && sudo chmod 644 '${LIST_PATH}'`);
  });

  it('is stale for an unknown format without printing its value', () => {
    const t = 'format=SECRET-MARK\n';
    const r = listRow(memoryProbe(withFile(base, LIST_PATH, t)), LIST_PATH, parsedOf(t));
    expect(r.status).toBe('stale');
    expect(JSON.stringify(r)).not.toContain('SECRET-MARK');
  });

  it('is missing when absent', () => {
    const r = listRow(memoryProbe(base), LIST_PATH, undefined);
    expect(r.status).toBe('missing');
    expect(r.you).toEqual([
      `You, at the admin login: sudo mkdir -p '/etc/home' && sudo cp machine/templates/machine-list '${LIST_PATH}'`,
      "You: fill in the copy's placeholders at the admin login",
    ]);
  });

  it('cannot tell when denied', () => {
    const r = listRow(memoryProbe({ ...base, [LIST_PATH]: 'denied' }), LIST_PATH, undefined);
    expect(r.status).toBe('cannot tell');
    expect(r.detail[0]).toBe('not checked: denied by test');
    expect(r.you).toEqual([`You: check '${LIST_PATH}' by hand`]);
  });

  it('cannot tell when the file exists but was not read', () => {
    const r = listRow(memoryProbe(withFile(base, LIST_PATH, text)), LIST_PATH, undefined);
    expect(r.status).toBe('cannot tell');
    expect(r.detail[0].startsWith('not checked: ')).toBe(true);
  });
});
