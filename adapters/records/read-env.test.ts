import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

// The calls the read makes into the core, in order, with what useEnvFor was given.
const calls: { name: string; env?: NodeJS.ProcessEnv; root?: string }[] = [];
let failConfig = false;

vi.mock('./core.ts', async (orig) => {
  const real = await orig<typeof import('./core.ts')>();
  return {
    ...real,
    useEnvFor: (root: string, env: NodeJS.ProcessEnv) => {
      calls.push({ name: 'useEnvFor', env, root });
      real.useEnvFor(root, env);
    },
    gitTry: (root: string, ...args: string[]) => {
      calls.push({ name: 'gitTry', root });
      if (failConfig && args.join(' ') === 'config --list -z') return null;
      return real.gitTry(root, ...args);
    },
    clearEnvFor: (root: string) => {
      calls.push({ name: 'clearEnvFor', root });
      real.clearEnvFor(root);
    },
  };
});

const { readFolder } = await import('./read.ts');
const { commitProject, fixtureFiles } = await import('./test-kit.ts');

const repo = commitProject(fixtureFiles('busy'));
afterAll(() => rmSync(dirname(repo), { recursive: true, force: true }));

describe('the read never lets git fetch', () => {
  it('sets GIT_NO_LAZY_FETCH to 1 before the first git call and clears the environment after', () => {
    calls.length = 0;
    const r = readFolder(repo, new Date('2026-12-21T09:00:00.123Z'));
    expect('display' in r).toBe(true);
    const names = calls.map((c) => c.name);
    const use = names.indexOf('useEnvFor');
    const firstGit = names.indexOf('gitTry');
    expect(use).toBe(0);
    expect(firstGit).toBeGreaterThan(use);
    expect(calls[use]!.env?.GIT_NO_LAZY_FETCH).toBe('1');
    expect(calls[use]!.root).toBe(repo);
    // the same folder string goes to every call that sets, uses or clears the environment
    const rooted = calls.filter((c) => c.name !== 'useEnvFor');
    expect(rooted.length).toBeGreaterThan(2);
    for (const c of rooted) expect(c.root).toBe(repo);
    expect(names.lastIndexOf('clearEnvFor')).toBe(names.length - 1);
    expect(names.filter((n) => n === 'clearEnvFor')).toHaveLength(1);
  });

  it('a configuration that cannot be listed is refused as main cannot be read', () => {
    failConfig = true;
    try {
      const r = readFolder(repo, new Date('2026-12-21T09:00:00.123Z'));
      expect(r).toEqual({ refusal: `${repo}: main cannot be read` });
    } finally {
      failConfig = false;
    }
  });
});
