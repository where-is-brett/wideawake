import { ancestorsOf, isKeyPath, KEY_REFUSAL, type JobState, type Probe, type Seen, type Stat, type Who } from './probe.ts';

export type MemoryEntry = { stat: Stat; text?: string; children?: string[] };

const DEFAULT_USER: Who = { uid: 501, gids: [20], home: '/home-of/you', login: 'you' };

export function memoryProbe(
  entries: Record<string, MemoryEntry | 'denied'>,
  opts: { user?: Who; jobs?: Record<string, JobState>; links?: Record<string, string> } = {},
): Probe {
  const who = opts.user ?? DEFAULT_USER;
  const jobs = opts.jobs ?? {};
  const links = opts.links ?? {};

  // Follows the links named in opts.links, through every folder above; the last part too when asked.
  function resolve(p: string, last: boolean): string {
    let parts = p.split('/').filter((x) => x !== '');
    for (let guard = 0; guard < 40; guard++) {
      const upTo = last ? parts.length : parts.length - 1;
      let changed = false;
      for (let i = 1; i <= upTo; i++) {
        const at = '/' + parts.slice(0, i).join('/');
        const target = links[at];
        if (target !== undefined) {
          parts = [...target.split('/').filter((x) => x !== ''), ...parts.slice(i)];
          changed = true;
          break;
        }
      }
      if (!changed) break;
    }
    return '/' + parts.join('/');
  }

  // As lstat: the folders above are followed, the last part is not.
  function entryOf(p: string): MemoryEntry | 'denied' | undefined {
    return entries[p] ?? entries[resolve(p, false)];
  }

  function look<T>(p: string, pick: (e: MemoryEntry) => T | undefined): Seen<T> {
    if (isKeyPath(p, who.home)) return { ...KEY_REFUSAL };
    const e = entryOf(p);
    if (e === undefined) return { ok: false, why: 'absent' };
    if (e === 'denied') return { ok: false, why: 'denied', reason: 'denied by test' };
    const value = pick(e);
    if (value === undefined) return { ok: false, why: 'absent' };
    return { ok: true, value };
  }

  // The same order of looks as the real probe's reads.
  function looked<T>(p: string, pick: (e: MemoryEntry) => T | undefined): Seen<T> {
    if (isKeyPath(p, who.home)) return { ...KEY_REFUSAL };
    for (const above of ancestorsOf(p)) {
      const e = entryOf(above);
      if (e === 'denied') return { ok: false, why: 'denied', reason: 'denied by test' };
      if (e !== undefined && e.stat.kind === 'link' && e.stat.uid !== 0) {
        return { ok: false, why: 'denied', reason: 'a link, not followed' };
      }
    }
    if (isKeyPath(resolve(p, true), who.home)) return { ...KEY_REFUSAL };
    return look(p, pick);
  }

  return {
    stat: (p) => look(p, (e) => e.stat),
    list: (p) => looked(p, (e) => e.children),
    readText: (p) => looked(p, (e) => e.text),
    realpath: (p) => {
      if (isKeyPath(p, who.home)) return { ...KEY_REFUSAL };
      const real = resolve(p, true);
      const e = entries[real];
      if (e === undefined) return { ok: false, why: 'absent' };
      if (e === 'denied') return { ok: false, why: 'denied', reason: 'denied by test' };
      return { ok: true, value: real };
    },
    launchJob: (domain, label) => jobs[`${domain}/${label}`] ?? { state: 'not loaded' },
    user: () => who,
  };
}
