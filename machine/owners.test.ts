import { describe, expect, it } from 'vitest';
import { memoryProbe, type MemoryEntry } from './memory-probe.ts';
import { chainProblems, writableByUser } from './owners.ts';

const USER = { uid: 501, gids: [20] };
const st = (kind: 'file' | 'folder' | 'link', uid: number, gid: number, mode: number) => ({ kind, uid, gid, mode });

describe('writableByUser', () => {
  it('is true when the user owns it', () => {
    expect(writableByUser(st('file', 501, 0, 0o644), USER)).toBe(true);
  });
  it('is true for group-write with a group the user is in', () => {
    expect(writableByUser(st('file', 0, 20, 0o664), USER)).toBe(true);
  });
  it('is false for group-write with another group', () => {
    expect(writableByUser(st('file', 0, 80, 0o664), USER)).toBe(false);
  });
  it('is true when others can write', () => {
    expect(writableByUser(st('file', 0, 0, 0o646), USER)).toBe(true);
  });
  it('is false for a root-owned 644', () => {
    expect(writableByUser(st('file', 0, 0, 0o644), USER)).toBe(false);
  });
});

function chain(over: Record<string, MemoryEntry | 'denied'> = {}): Record<string, MemoryEntry | 'denied'> {
  const base: Record<string, MemoryEntry | 'denied'> = {
    '/': { stat: st('folder', 0, 0, 0o755) },
    '/etc': { stat: st('folder', 0, 0, 0o755) },
    '/etc/rules': { stat: st('folder', 0, 0, 0o755) },
    '/etc/rules/page.md': { stat: st('file', 0, 0, 0o644) },
  };
  return { ...base, ...over };
}

describe('chainProblems', () => {
  it('reports nothing for a clean root-owned chain', () => {
    expect(chainProblems(memoryProbe(chain()), '/etc/rules/page.md')).toEqual({ problems: [] });
  });
  it('names a middle folder owned by the user', () => {
    const p = memoryProbe(chain({ '/etc/rules': { stat: st('folder', 501, 20, 0o755) } }));
    const r = chainProblems(p, '/etc/rules/page.md');
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toContain('/etc/rules');
  });
  it('reports a link on the chain', () => {
    const p = memoryProbe(chain({ '/etc': { stat: st('link', 0, 0, 0o755) } }));
    const r = chainProblems(p, '/etc/rules/page.md');
    expect(r.problems.some((m) => m.includes('/etc') && m.includes('is a link'))).toBe(true);
  });
  it('accepts the admin uid as an owner', () => {
    const p = memoryProbe(chain({ '/etc/rules': { stat: st('folder', 502, 20, 0o755) } }));
    expect(chainProblems(p, '/etc/rules/page.md', 502)).toEqual({ problems: [] });
    expect(chainProblems(p, '/etc/rules/page.md').problems).toHaveLength(1);
  });
  it('flags an element writable by the user', () => {
    const p = memoryProbe(chain({ '/etc/rules/page.md': { stat: st('file', 0, 20, 0o664) } }));
    expect(chainProblems(p, '/etc/rules/page.md').problems).toHaveLength(1);
  });
  it('says cannot tell for a denied folder and stops', () => {
    const p = memoryProbe(chain({ '/etc/rules': 'denied' }));
    const r = chainProblems(p, '/etc/rules/page.md');
    expect(r.cannotTell).toContain('/etc/rules');
    expect(r.cannotTell).toContain('denied by test');
  });
  it('flags a group-writable element whose group is not wheel, whatever the user groups', () => {
    const p = memoryProbe(chain({ '/etc/rules': { stat: st('folder', 0, 80, 0o775) } }));
    expect(chainProblems(p, '/etc/rules/page.md').problems).toEqual(['/etc/rules can be written by a group other than wheel']);
  });
  it('accepts a group-writable element whose group is wheel', () => {
    const p = memoryProbe(chain({ '/etc/rules': { stat: st('folder', 0, 0, 0o775) } }));
    expect(chainProblems(p, '/etc/rules/page.md')).toEqual({ problems: [] });
  });
  it('leaves an absent element to the caller', () => {
    const p = memoryProbe({ '/': { stat: st('folder', 0, 0, 0o755) } });
    expect(chainProblems(p, '/etc/x')).toEqual({ problems: [] });
  });
});
