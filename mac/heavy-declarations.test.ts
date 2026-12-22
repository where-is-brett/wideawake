import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ACTION_ID_RE, MAX_LIFETIME_MS } from '../heavy/proof.js';
import { checkHeavyActions, loadAdapter, projects, type AdapterModule, type HeavyAction } from './registry.ts';

const decision = (over: Partial<HeavyAction> = {}): HeavyAction => ({
  id: 'some-decision', kind: 'decision', title: 'Decision', params: ['a'], lifetimeMs: 3_600_000, runner: null, target: null, ...over,
});
const run = (over: Partial<HeavyAction> = {}): HeavyAction => ({
  id: 'some-run', kind: 'run', title: 'Run', params: ['a'], lifetimeMs: 3_600_000, runner: 'make-thing', target: 'build-docs', ...over,
});

const exampleAdapter = join(import.meta.dirname, '..', 'examples', 'adapters', 'tea-stand', 'index.ts');
const rows: [string, () => Promise<AdapterModule>][] = [
  ...projects().map((project): [string, () => Promise<AdapterModule>] => [project, () => loadAdapter(project)!]),
  ['tea-stand', () => import(/* @vite-ignore */ pathToFileURL(exampleAdapter).href) as Promise<AdapterModule>],
];

describe('every registered adapter declares only allowed heavy actions', () => {
  it.each(rows)('%s', async (_name, load) => {
    const adapter = await load();
    expect(Array.isArray(adapter.HEAVY_ACTIONS)).toBe(true);
    expect(checkHeavyActions(adapter.HEAVY_ACTIONS, adapter.BARRED_TARGETS ?? [])).toEqual([]);
    for (const a of adapter.HEAVY_ACTIONS) {
      expect(ACTION_ID_RE.test(a.id)).toBe(true);
      expect(a.lifetimeMs).toBeLessThanOrEqual(MAX_LIFETIME_MS);
      if (a.kind === 'decision') {
        expect(a.runner).toBeNull();
        expect(a.target).toBeNull();
      }
    }
  });
});

describe('checkHeavyActions refuses what the rules forbid', () => {
  it('accepts a fine decision and a fine run', () => {
    expect(checkHeavyActions([decision(), run()])).toEqual([]);
    expect(checkHeavyActions([])).toEqual([]);
  });

  it('refuses a bad id', () => {
    expect(checkHeavyActions([decision({ id: 'Bad_Id' })]).length).toBeGreaterThan(0);
    expect(checkHeavyActions([decision({ id: 'x' })]).length).toBeGreaterThan(0);
  });

  it('refuses a lifetime over the limit', () => {
    expect(checkHeavyActions([decision({ lifetimeMs: MAX_LIFETIME_MS + 1 })]).length).toBeGreaterThan(0);
  });

  it('refuses a decision that names a runner or a target', () => {
    expect(checkHeavyActions([decision({ runner: 'make-thing' })]).length).toBeGreaterThan(0);
    expect(checkHeavyActions([decision({ target: 'build-docs' })]).length).toBeGreaterThan(0);
  });

  it.each(['access', 'dns', 'zone', 'dashboard', 'wideawake', 'courier', 'wake', 'launchd', 'keychain'])(
    'refuses a run whose target holds the word %s',
    (word) => {
      expect(checkHeavyActions([run({ target: `open-${word}-thing` })]).length).toBeGreaterThan(0);
      expect(checkHeavyActions([run({ target: word.toUpperCase() })]).length).toBeGreaterThan(0);
    },
  );

  it('a made-up module with a run action aimed at a barred target is refused', async () => {
    const madeUp = { HEAVY_ACTIONS: [run({ id: 'edit-dns', target: 'dns-records' })] };
    const problems = checkHeavyActions(madeUp.HEAVY_ACTIONS);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.join('\n')).toContain('edit-dns');
  });

  it('refuses a run with no target', () => {
    expect(checkHeavyActions([run({ target: null })]).length).toBeGreaterThan(0);
  });

  it('names every problem across several actions', () => {
    const problems = checkHeavyActions([decision({ id: 'Bad_Id' }), run({ id: 'edit-dns', target: 'dns' })]);
    expect(problems.length).toBeGreaterThanOrEqual(2);
  });
});
