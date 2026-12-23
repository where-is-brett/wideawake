import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { MachineList } from './list.ts';
import { memoryProbe, type MemoryEntry } from './memory-probe.ts';
import type { Stat } from './probe.ts';
import { managedSettingsRow, requiredSettings } from './rows-files.ts';

// The template's git entries, held against a table of commands. The commands are text: none is ever run.
const TEMPLATE = readFileSync(new URL('./templates/managed-settings.json', import.meta.url), 'utf8');
const { deny, ask } = requiredSettings(TEMPLATE);

// The settings page says that `*` matches any text, and that a last ` *` which is the only `*` also matches the bare
// command. It does not say whether `*` may stand for nothing. Strict: at least one character. Loose: nothing will do.
type Reading = 'strict' | 'loose';
function matches(entry: string, command: string, reading: Reading): boolean {
  const rule = /^Bash\((.*)\)$/.exec(entry)?.[1];
  if (rule === undefined) return false;
  const parts = rule.split('*');
  if (parts.length === 2 && rule.endsWith(' *') && command === rule.slice(0, -2)) return true;
  const any = reading === 'strict' ? '[^]+' : '[^]*';
  return new RegExp(`^${parts.map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join(any)}$`).test(command);
}
const caught = (list: string[], command: string, reading: Reading) => list.filter((e) => matches(e, command, reading));

const REFUSED = [
  'git -c user.name=t commit -m a',
  'git -c core.hooksPath=/x push origin piece/a',
  'git -c core.hooksPath= push',
  'git -c alias.p=push p',
  'git -c "user.name=t u" commit -m a',
  'git -C /r -c user.name=t commit -m a',
  'git -C /r -c core.hOOKspath=/x commit -m a',
  'git --config-env=core.hooksPath=V commit -m a',
  'git --config-env core.hooksPath=V commit -m a',
  'git -C /r --config-env=core.hooksPath=V commit -m a',
  'git clone -c core.hooksPath=/x u d',
  'git clone -ccore.hooksPath=/x u d',
  'git clone -q -c core.hooksPath=/x u d',
  'git clone --config core.hooksPath=/x u d',
  'git clone --config=core.hooksPath=/x u d',
  'git clone -q --config core.hooksPath=/x u d',
  'git config core.hooksPath /x',
  'git config core.hooksPath ""',
  'git config core.hookspath /x',
  'git config set core.hooksPath /x',
  'git config --global core.HOOKSPATH /x',
  'git config core.hoOksPath /x',
  'git config core.hoOKspath /x',
  'git config core.hooKsPath /x',
  'git -C /r config core.hooksPath /x',
  'git -C /r config core.HOOKSPATH /x',
  'git -C /r config core.hoOkspath /x',
  'git -C /r config core.hooKspath /x',
];

const ASKED = [
  'git push --force',
  'git push --force origin piece/a',
  'git push origin --force piece/a',
  'git push origin piece/a --force',
  'git push --force-with-lease',
  'git push --force-with-lease origin piece/a',
  'git push --force-with-lease=piece/a origin piece/a',
  'git push origin --force-with-lease piece/a',
  'git push origin piece/a --force-with-lease',
  'git push -f',
  'git push -f origin piece/a',
  'git push origin -f piece/a',
  'git push origin piece/a -f',
  'git push --no-verify',
  'git push origin --no-verify piece/a',
  'git push origin piece/a --no-verify',
  'git commit --no-verify -m a',
  'git commit -m a --no-verify',
  'git -C /r push origin main',
  'git -C /r push -u origin main',
  'git -C /r push origin HEAD:main',
  'git -C /r push --force origin piece/a',
  'git -C /r push origin --force piece/a',
  'git -C /r push --force-with-lease origin piece/a',
  'git -C /r push origin piece/a --force-with-lease',
  'git -C /r push -f origin piece/a',
  'git -C /r push origin -f piece/a',
  'git -C /r push --no-verify origin piece/a',
  'git -C /r push origin piece/a --no-verify',
];

// The flag is the command's last word and the entry ends in `*`: asked only if `*` may stand for nothing.
const ASKED_LOOSE = [
  'git -C /r push --force',
  'git -C /r push origin piece/a --force',
  'git -C /r push -f',
  'git -C /r push origin piece/a -f',
];

const PASSES = [
  'git commit -c HEAD',
  'git commit -c HEAD -m a',
  'git switch -c piece/a',
  'git grep -c hooksPath',
  'git log -S hooksPath',
  'git log --cached',
  'git commit -m "say why git -c is refused"',
  'git commit -m "the hook and git config"',
  'git config user.name t',
  'git config user.email t@example.invalid',
  'git config commit.gpgsign false',
  'git config --list',
  'git config --list --show-origin',
  // Two letters that also stand in hooksPath, in ordinary words and names.
  'git config user.name "Brook Example"',
  'git config branch.piece/token-use.remote origin',
  'git config --get-regexp hook .',
  'git -C /r config user.name "Brook Example"',
  'git -C /r commit -m "Fix config lookup in the worker"',
  'git -C /r commit -m "Read the config once, and look again after a failure"',
  'git -C /r commit -m "Config check: a broken config file stops the run\n\nThe token stays out of the log."',
  'git config --get core.hooksPath',
  'git config core.hooksPath',
  'git clone u d',
  'git clone --no-checkout u d',
  'git clone --depth 1 u d',
  'git push origin piece/a',
  'git push -u origin piece/a',
  'git push --follow-tags origin piece/a',
  'git push --dry-run origin piece/a',
  'git push origin piece/force-form',
  'git push origin piece/a-f',
  'git push origin piece/main-page',
  'git -C /r status',
  'git -C /r commit -c HEAD',
  'git -C /r switch -c piece/a',
  'git -C /r switch -c piece/v1.2 main',
  'git -C /r grep -c a',
  'git -C /r clone u d',
  'git -C /r config --list',
  'git -C /r config user.name t',
  'git -C /r config user.email t@example.invalid',
  'git -C /r config --get core.hooksPath',
  'git -C /r push origin piece/a',
  'git -C /r push -u origin piece/a',
  'git -C /r push --follow-tags origin piece/a',
  'git -C /r push origin piece/main-page',
  'git -C /r push origin piece/main',
  'git -C /r push origin piece/force-form',
  'git -C /r push origin piece/a-f',
  'git -C /r push origin main:piece/a',
  'git -C /r stash push -u -m t',
];

const OLD = 'Bash(git -c *)';
const OLD_PATH = 'Bash(git config *hooksPath*)';

describe("the template's git entries", () => {
  it.each(REFUSED)('refuses %s', (c) => {
    expect(caught(deny, c, 'strict')).not.toEqual([]);
  });

  it.each(ASKED)('asks about %s', (c) => {
    expect(caught(ask, c, 'strict')).not.toEqual([]);
    expect(caught(deny, c, 'loose')).toEqual([]);
  });

  it.each(ASKED_LOOSE)('asks about %s, if a star may stand for nothing', (c) => {
    expect(caught(ask, c, 'loose')).not.toEqual([]);
    expect(caught(deny, c, 'loose')).toEqual([]);
  });

  it.each(PASSES)('lets %s pass', (c) => {
    expect(caught([...deny, ...ask], c, 'loose')).toEqual([]);
  });

  it('no longer asks about git -c or the hooks path: deny is judged first', () => {
    expect(ask.filter((e) => e === OLD || e === OLD_PATH)).toEqual([]);
  });

  it('each deny entry for git, and each ask entry for a push after -C, is the only one to catch some command here', () => {
    const alone = (list: string[], rows: string[]) => new Set(rows.map((c) => caught(list, c, 'strict')).filter((h) => h.length === 1).map((h) => h[0]));
    const git = deny.filter((e) => e.startsWith('Bash(git '));
    expect(git).toHaveLength(16);
    expect(git.filter((e) => !alone(deny, REFUSED).has(e))).toEqual([]);
    const pushes = ask.filter((e) => e.startsWith('Bash(git -C '));
    expect(pushes).toHaveLength(6);
    expect(pushes.filter((e) => !alone(ask, ASKED).has(e))).toEqual([]);
  });
});

describe('the checker, while the ask list still holds the old entry', () => {
  const FILE = '/etc/home/managed/managed-settings.json';
  const DROPS = '/etc/home/managed/managed-settings.d';
  const LIST: MachineList = { format: 1, user: 'you', rulesPage: '/etc/home/rules.md', managedSettings: FILE, jobs: {}, projects: [] };
  const folder = (children?: string[]): MemoryEntry => ({ stat: { kind: 'folder', uid: 0, gid: 0, mode: 0o755 } satisfies Stat, ...(children && { children }) });
  const file = (value: unknown): MemoryEntry => ({ stat: { kind: 'file', uid: 0, gid: 0, mode: 0o644 } satisfies Stat, text: JSON.stringify(value) });
  const withAsk = (extra: string[]) => {
    const s = JSON.parse(TEMPLATE);
    s.permissions.ask.push(...extra);
    return s;
  };
  const row = (files: Record<string, MemoryEntry>) =>
    managedSettingsRow(memoryProbe({ '/': folder(), '/etc': folder(), '/etc/home': folder(), '/etc/home/managed': folder(), ...files }), LIST, TEMPLATE);
  const DETAIL = `replaced ask entry still there: ${OLD}`;
  const you = (entry: string, at: string) => `You, at the admin login: take ${entry} out of the ask list in '${at}'; the deny list covers it now`;

  it('is present with the template alone', () => {
    expect(row({ [FILE]: file(withAsk([])) }).status).toBe('present');
  });

  it('is stale, and says what to take out', () => {
    expect(row({ [FILE]: file(withAsk([OLD])) })).toEqual({ part: 'Managed settings', status: 'stale', detail: [DETAIL], you: [you(OLD, FILE)] });
  });

  // Left alone it would go on asking about a mere reading of the hooks path, which no deny entry stops.
  it('is stale for the old hooks path entry too', () => {
    const r = row({ [FILE]: file(withAsk([OLD, OLD_PATH])) });
    expect(r.detail).toEqual([DETAIL, `replaced ask entry still there: ${OLD_PATH}`]);
    expect(r.you).toEqual([you(OLD, FILE), you(OLD_PATH, FILE)]);
  });

  it('names the drop-in file that holds it', () => {
    const r = row({ [FILE]: file(withAsk([])), [DROPS]: folder(['20-x.json']), [`${DROPS}/20-x.json`]: file({ permissions: { ask: [OLD] } }) });
    expect(r).toEqual({ part: 'Managed settings', status: 'stale', detail: [DETAIL], you: [you(OLD, `${DROPS}/20-x.json`)] });
  });

  it('asks for the missing entries first, so nothing is ever let through between the two steps', () => {
    const s = withAsk([OLD]);
    s.permissions.deny = s.permissions.deny.filter((e: string) => e !== OLD);
    const r = row({ [FILE]: file(s) });
    expect(r.detail).toEqual([`missing deny entry: ${OLD}`, DETAIL]);
    expect(r.you).toEqual([`You, at the admin login: add the missing entries to '${FILE}' from machine/templates/managed-settings.json`, you(OLD, FILE)]);
  });
});

describe('the rules page', () => {
  // A deny entry carries no reason of its own, so the page must give the way out.
  it('says under Never what to do instead', () => {
    const page = readFileSync(new URL('./templates/rules-page.md', import.meta.url), 'utf8');
    const never = /\n## Never\n([^]*?)\n## /.exec(page)?.[1] ?? '';
    expect(never).toContain('- Write `git -c` or `--config-env`, or change the hooks path. The managed settings refuse it. In a scratch repository, set what you need once with `git config`, then use plain commands. If something truly needs `git -c`, the session says so to you or to its lead and waits; it never goes round it.');
  });
});
