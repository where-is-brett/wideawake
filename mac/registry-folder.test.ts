import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adapterFile, adaptersRoot, checkHeavyActions, loadAdapter, projects, type HeavyAction } from './registry.ts';

const repoRoot = join(import.meta.dirname, '..');
const REFUSAL = 'WIDEAWAKE_ADAPTERS must be an absolute folder';

// A made-up adapter module: every member the registry's type asks for, with the time zone and the build optional.
function moduleText(o: { timeZone?: string; build?: boolean } = {}): string {
  return [
    "export const SPOOL = '/made-up/spool';",
    "export const defaultRepo = '/made-up/repo';",
    'export const MARKER_FOLDERS: string[] = [];',
    ...(o.timeZone === undefined ? [] : [`export const timeZone = ${JSON.stringify(o.timeZone)};`]),
    ...(o.build === false ? [] : ['export const build = () => ({ display: {}, news: {} });']),
    'export const HEAVY_ACTIONS: unknown[] = [];',
    'export const heavy = async () => ({ entries: [], leaveOut: new Set<string>() });',
    'export const heavyOn = () => false;',
    'export const heavyGroup = () => null;',
    'export const heavyText = async () => null;',
    'export const heavyPins = async () => null;',
    '',
  ].join('\n');
}

function adapter(root: string, name: string, text = moduleText({ timeZone: 'UTC' })): void {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, 'index.ts'), text);
}

const decision: HeavyAction = { id: 'some-decision', kind: 'decision', title: 'Decision', params: ['a'], lifetimeMs: 3_600_000, runner: null, target: null };
const run = (target: string): HeavyAction => ({ id: 'some-run', kind: 'run', title: 'Run', params: ['a'], lifetimeMs: 3_600_000, runner: 'make-thing', target });

const base = mkdtempSync(join(tmpdir(), 'registry-folder-'));
const saved = process.env['WIDEAWAKE_ADAPTERS'];
let n = 0;
const freshRoot = (): string => {
  const r = join(base, `root-${n++}`);
  mkdirSync(r, { recursive: true });
  return r;
};

beforeAll(() => {
  // Set after the import: the root is read on every call, not once at load.
  process.env['WIDEAWAKE_ADAPTERS'] = base;
});
afterAll(() => {
  if (saved === undefined) delete process.env['WIDEAWAKE_ADAPTERS'];
  else process.env['WIDEAWAKE_ADAPTERS'] = saved;
});

describe('adaptersRoot', () => {
  it('is the folder in WIDEAWAKE_ADAPTERS, read on every call', () => {
    const a = freshRoot();
    const b = freshRoot();
    process.env['WIDEAWAKE_ADAPTERS'] = a;
    expect(adaptersRoot()).toBe(a);
    process.env['WIDEAWAKE_ADAPTERS'] = b;
    expect(adaptersRoot()).toBe(b);
  });

  it('is this repository\'s adapters folder when the variable is not set', () => {
    delete process.env['WIDEAWAKE_ADAPTERS'];
    expect(adaptersRoot()).toBe(join(repoRoot, 'adapters'));
  });

  it.each(['relative', './relative', '../up', ''])('refuses %j with one line', (value) => {
    process.env['WIDEAWAKE_ADAPTERS'] = value;
    expect(() => adaptersRoot()).toThrow(REFUSAL);
    expect(() => projects()).toThrow(REFUSAL);
  });
});

describe('projects', () => {
  it('lists the folders that hold a plain index.ts, sorted', () => {
    const root = freshRoot();
    process.env['WIDEAWAKE_ADAPTERS'] = root;
    adapter(root, 'beta');
    adapter(root, 'alpha');
    expect(projects()).toEqual(['alpha', 'beta']);
  });

  it('leaves out a link, a bad name, a folder without index.ts and a plain file', () => {
    const root = freshRoot();
    process.env['WIDEAWAKE_ADAPTERS'] = root;
    adapter(root, 'alpha');
    adapter(root, 'beta');
    // a link to a real adapter folder
    const elsewhere = freshRoot();
    adapter(elsewhere, 'linked');
    symlinkSync(join(elsewhere, 'linked'), join(root, 'linked'));
    // a folder with a bad name
    adapter(root, 'Bad_Name');
    adapter(root, 'UPPER');
    // a folder without index.ts
    mkdirSync(join(root, 'empty'));
    // a plain file
    writeFileSync(join(root, 'notes'), 'text');
    // a folder whose index.ts is itself a link
    mkdirSync(join(root, 'linked-index'));
    symlinkSync(join(elsewhere, 'linked', 'index.ts'), join(root, 'linked-index', 'index.ts'));
    expect(projects()).toEqual(['alpha', 'beta']);
  });

  it('is empty for an empty folder and for a folder that does not exist', () => {
    const root = freshRoot();
    process.env['WIDEAWAKE_ADAPTERS'] = root;
    expect(projects()).toEqual([]);
    process.env['WIDEAWAKE_ADAPTERS'] = join(root, 'missing');
    expect(projects()).toEqual([]);
  });

  it('follows a change of the folder between two calls', () => {
    const root = freshRoot();
    process.env['WIDEAWAKE_ADAPTERS'] = root;
    expect(projects()).toEqual([]);
    adapter(root, 'alpha');
    expect(projects()).toEqual(['alpha']);
  });

  it('with no variable, lists the adapters of this repository and not the example', () => {
    delete process.env['WIDEAWAKE_ADAPTERS'];
    const folder = join(repoRoot, 'adapters');
    const here = existsSync(folder)
      ? readdirSync(folder).filter((d) => /^[a-z0-9-]+$/.test(d) && existsSync(join(folder, d, 'index.ts'))).sort()
      : [];
    expect(projects()).toEqual(here);
    expect(projects()).not.toContain('tea-stand');
  });
});

describe('loadAdapter', () => {
  it('imports a listed adapter by its file', async () => {
    const root = freshRoot();
    process.env['WIDEAWAKE_ADAPTERS'] = root;
    adapter(root, 'alpha');
    const mod = await loadAdapter('alpha')!;
    expect(mod.timeZone).toBe('UTC');
    expect(typeof mod.build).toBe('function');
    expect(mod.defaultRepo).toBe('/made-up/repo');
  });

  it('is undefined for a name that is not listed', () => {
    const root = freshRoot();
    process.env['WIDEAWAKE_ADAPTERS'] = root;
    adapter(root, 'alpha');
    expect(loadAdapter('gamma')).toBeUndefined();
    expect(loadAdapter('../alpha')).toBeUndefined();
    expect(loadAdapter('')).toBeUndefined();
  });

  it('does not import a folder that is not listed', () => {
    const root = freshRoot();
    process.env['WIDEAWAKE_ADAPTERS'] = root;
    adapter(root, 'Bad_Name', `throw new Error('imported');\n${moduleText({ timeZone: 'UTC' })}`);
    expect(loadAdapter('Bad_Name')).toBeUndefined();
  });

  it('refuses a module without a time zone', async () => {
    const root = freshRoot();
    process.env['WIDEAWAKE_ADAPTERS'] = root;
    adapter(root, 'zoneless', moduleText());
    await expect(loadAdapter('zoneless')!).rejects.toThrow();
  });

  it('refuses a module whose time zone is not a string', async () => {
    const root = freshRoot();
    process.env['WIDEAWAKE_ADAPTERS'] = root;
    adapter(root, 'numbered', moduleText().replace('export const build', 'export const timeZone = 5;\nexport const build'));
    await expect(loadAdapter('numbered')!).rejects.toThrow();
  });

  it('refuses a module without build', async () => {
    const root = freshRoot();
    process.env['WIDEAWAKE_ADAPTERS'] = root;
    adapter(root, 'buildless', moduleText({ timeZone: 'UTC', build: false }));
    await expect(loadAdapter('buildless')!).rejects.toThrow();
  });
});

describe('adapterFile', () => {
  it('is a file under the adapter\'s own folder in the current root', () => {
    const root = freshRoot();
    process.env['WIDEAWAKE_ADAPTERS'] = root;
    adapter(root, 'alpha');
    expect(adapterFile('alpha', join('answers', 'wideawake-answers.ts'))).toBe(join(root, 'alpha', 'answers', 'wideawake-answers.ts'));
  });
});

describe('checkHeavyActions with extra barred words', () => {
  it('refuses a run whose target holds an extra word', () => {
    expect(checkHeavyActions([run('build-docs')], ['docs'])).toEqual([expect.stringContaining('barred word docs')]);
    expect(checkHeavyActions([run('build-docs')], ['DOCS'].map((w) => w.toLowerCase()))).toHaveLength(1);
  });

  it('accepts the same run with no extra word, and keeps the built-in words', () => {
    expect(checkHeavyActions([run('build-docs')])).toEqual([]);
    expect(checkHeavyActions([run('build-docs')], [])).toEqual([]);
    expect(checkHeavyActions([run('open-dns-page')], ['docs'])).toHaveLength(1);
  });

  it('does not bar a decision for an extra word', () => {
    expect(checkHeavyActions([decision], ['docs'])).toEqual([]);
  });
});
