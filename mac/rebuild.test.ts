import { LOOK_MS, RETRY_MS, rebuilder, steadyClock, type RebuildDeps, type RebuildProject } from './rebuild.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const MINUTE = 60_000;

type Result = Awaited<ReturnType<RebuildDeps['build']>>;
const ok: Result = { ok: true };
const no = (reason: string): Result => ({ ok: false, reason });

const project = (id: string): RebuildProject => ({ id, repo: `/made-up/${id}`, displayFile: `/made-up/${id}.json` });

// A made-up Mac: where each main is, what each display was built from, and a clock that moves only by hand.
function world(ids: string[] = ['alpha'], options?: { every?: number }, now?: () => number) {
  const w = {
    time: 0,
    main: new Map<string, string>(ids.map((id) => [id, A])),
    shown: new Map<string, string>(),
    built: [] as string[],
    lines: [] as string[],
    // A good build shows what main is at. A test swaps this to make a build do something else.
    onBuild: async (id: string): Promise<Result> => {
      w.shown.set(id, w.main.get(id)!);
      return ok;
    },
  };
  const deps: RebuildDeps = {
    now: now ?? (() => w.time),
    mainCommit: async (repo) => {
      const commit = w.main.get(repo.slice('/made-up/'.length));
      if (commit === undefined) throw new Error('main cannot be read');
      return commit;
    },
    builtCommit: (file) => w.shown.get(file.slice('/made-up/'.length, -'.json'.length)) ?? null,
    build: (id) => {
      w.built.push(id);
      return w.onBuild(id);
    },
    log: (line) => void w.lines.push(line),
  };
  const r = rebuilder(ids.map(project), deps, options);
  // One look, at a time on the made-up clock.
  const lookAt = async (time: number): Promise<number> => {
    w.time = time;
    await r.look();
    return w.built.length;
  };
  return { w, r, lookAt };
}

it('builds when main is not what the display was built from, and not again', async () => {
  const { w, lookAt } = world();
  w.shown.set('alpha', B);
  expect(await lookAt(0)).toBe(1);
  expect(await lookAt(LOOK_MS)).toBe(1);
  expect(await lookAt(60 * MINUTE)).toBe(1);
  expect(w.lines).toEqual([`built alpha ${'a'.repeat(12)}`]);
  w.main.set('alpha', C);
  expect(await lookAt(61 * MINUTE)).toBe(2);
  expect(w.lines).toEqual([`built alpha ${'a'.repeat(12)}`, `built alpha ${'c'.repeat(12)}`]);
});

it('a short built.commit that main starts with is up to date', async () => {
  const { w, lookAt } = world();
  w.shown.set('alpha', A.slice(0, 7));
  expect(await lookAt(0)).toBe(0);
  expect(w.lines).toEqual([]);
});

it('no display yet is a build', async () => {
  const { w, lookAt } = world();
  expect(await lookAt(0)).toBe(1);
  expect(w.built).toEqual(['alpha']);
  expect(w.lines).toEqual([`built alpha ${'a'.repeat(12)}`]);
});

it('two projects: one that cannot be read does not stop the other', async () => {
  const { w, lookAt } = world(['alpha', 'beta']);
  w.main.delete('alpha');
  await lookAt(0);
  expect(w.built).toEqual(['beta']);
  expect(w.lines).toEqual(['not built alpha: main cannot be read', `built beta ${'a'.repeat(12)}`]);
});

it('a main that cannot be read is logged once, and again only after it could be read', async () => {
  const { w, lookAt } = world();
  const line = 'not built alpha: main cannot be read';
  w.main.delete('alpha');
  await lookAt(0);
  await lookAt(LOOK_MS);
  await lookAt(60 * MINUTE);
  expect(w.lines).toEqual([line]);
  // Readable again with the display up to date: nothing is built, and that still counts as read.
  w.main.set('alpha', A);
  w.shown.set('alpha', A);
  await lookAt(61 * MINUTE);
  expect(w.lines).toEqual([line]);
  w.main.delete('alpha');
  await lookAt(62 * MINUTE);
  await lookAt(63 * MINUTE);
  expect(w.lines).toEqual([line, line]);
  expect(w.built).toEqual([]);
});

it('a second look during a build starts no second build', async () => {
  const { w, r } = world(['alpha', 'beta']);
  let finish!: () => void;
  const held = new Promise<void>((resolve) => (finish = resolve));
  w.onBuild = async (id) => {
    if (id === 'alpha') await held;
    w.shown.set(id, w.main.get(id)!);
    return ok;
  };
  const first = r.look();
  await vi.waitFor(() => expect(w.built).toEqual(['alpha']));
  const second = r.look();
  expect(second).toBe(first);
  // One at a time, in the list's order: beta waits for alpha.
  await new Promise((resolve) => setImmediate(resolve));
  expect(w.built).toEqual(['alpha']);
  finish();
  await Promise.all([first, second]);
  expect(w.built).toEqual(['alpha', 'beta']);
  // The look after it is a new one.
  w.main.set('beta', B);
  await r.look();
  expect(w.built).toEqual(['alpha', 'beta', 'beta']);
});

it('a failed build is tried again after 1, 5, 15, 15 minutes, and its reason logged once', async () => {
  expect(LOOK_MS).toBe(10_000);
  expect(RETRY_MS).toEqual([MINUTE, 5 * MINUTE, 15 * MINUTE]);
  const { w, lookAt } = world();
  let reason = 'made-up fault';
  w.onBuild = async () => no(reason);
  expect(await lookAt(0)).toBe(1);
  let time = 0;
  let builds = 1;
  for (const wait of [1, 5, 15, 15]) {
    expect(await lookAt(time + wait * MINUTE - 1)).toBe(builds);
    time += wait * MINUTE;
    builds += 1;
    expect(await lookAt(time)).toBe(builds);
  }
  expect(w.lines).toEqual(['not built alpha: made-up fault']);
  // Another reason for the same commit is news.
  reason = 'another fault';
  await lookAt(time + 15 * MINUTE);
  expect(w.lines).toEqual(['not built alpha: made-up fault', 'not built alpha: another fault']);
});

it('a failed build is tried at once when main moves', async () => {
  const { w, lookAt } = world();
  w.onBuild = async () => no('made-up fault');
  expect(await lookAt(0)).toBe(1);
  expect(await lookAt(LOOK_MS)).toBe(1);
  w.main.set('alpha', B);
  expect(await lookAt(2 * LOOK_MS)).toBe(2);
  expect(await lookAt(3 * LOOK_MS)).toBe(2);
  // Once for each commit.
  expect(w.lines).toEqual(['not built alpha: made-up fault', 'not built alpha: made-up fault']);
});

it('the retry steps start again at 1 minute when main moves', async () => {
  const { w, lookAt } = world();
  w.onBuild = async () => no('made-up fault');
  expect(await lookAt(0)).toBe(1);
  expect(await lookAt(MINUTE)).toBe(2);
  expect(await lookAt(6 * MINUTE)).toBe(3);
  w.main.set('alpha', B);
  expect(await lookAt(7 * MINUTE)).toBe(4);
  expect(await lookAt(8 * MINUTE - 1)).toBe(4);
  expect(await lookAt(8 * MINUTE)).toBe(5);
});

it('a display found up to date starts the retry steps again for the same commit', async () => {
  const { w, lookAt } = world();
  w.onBuild = async () => no('made-up fault');
  expect(await lookAt(0)).toBe(1);
  expect(await lookAt(MINUTE)).toBe(2);
  // Put right by hand, inside the 5 minute wait.
  w.shown.set('alpha', A);
  expect(await lookAt(2 * MINUTE)).toBe(2);
  w.shown.delete('alpha');
  expect(await lookAt(3 * MINUTE)).toBe(3);
  expect(await lookAt(4 * MINUTE - 1)).toBe(3);
  expect(await lookAt(4 * MINUTE)).toBe(4);
});

it('a failure is told again after a good state', async () => {
  const { w, lookAt } = world();
  const line = 'not built alpha: made-up fault';
  const good = w.onBuild;
  const broken = async (): Promise<Result> => no('made-up fault');
  w.onBuild = broken;
  await lookAt(0);
  expect(w.lines).toEqual([line]);
  // Good because the display is found up to date.
  w.shown.set('alpha', A);
  await lookAt(LOOK_MS);
  w.shown.delete('alpha');
  await lookAt(2 * LOOK_MS);
  expect(w.lines).toEqual([line, line]);
  // Good because a build was good.
  w.onBuild = good;
  await lookAt(2 * LOOK_MS + MINUTE);
  expect(w.lines).toEqual([line, line, `built alpha ${'a'.repeat(12)}`]);
  w.shown.delete('alpha');
  w.onBuild = broken;
  // No look in between: the good build alone must have forgotten it.
  await lookAt(3 * LOOK_MS + MINUTE);
  expect(w.lines).toEqual([line, line, `built alpha ${'a'.repeat(12)}`, line]);
});

it.each([
  [
    'throws',
    (): Promise<Result> => {
      throw new Error('made-up fault');
    },
  ],
  ['rejects', (): Promise<Result> => Promise.reject(new Error('made-up fault'))],
])('a build that %s is a failed build, and the next project is still built', async (_how, broken) => {
  const { w, lookAt } = world(['alpha', 'beta']);
  const good = w.onBuild;
  w.onBuild = (id) => (id === 'alpha' ? broken() : good(id));
  await expect(lookAt(0)).resolves.toBe(2);
  expect(w.built).toEqual(['alpha', 'beta']);
  expect(w.lines).toEqual(['not built alpha: the build could not be started', `built beta ${'a'.repeat(12)}`]);
  // It waits for its retry like any failed build.
  expect(await lookAt(MINUTE - 1)).toBe(2);
  expect(await lookAt(MINUTE)).toBe(3);
});

it('a build that says ok but leaves another commit is not tried again after 10 seconds', async () => {
  const { w, lookAt } = world();
  w.shown.set('alpha', C);
  w.onBuild = async () => ok;
  expect(await lookAt(0)).toBe(1);
  expect(await lookAt(LOOK_MS)).toBe(1);
  expect(await lookAt(MINUTE - 1)).toBe(1);
  expect(await lookAt(MINUTE)).toBe(2);
  expect(w.lines).toEqual(['not built alpha: built, but not from main']);
});

it('a main that cannot be read after the build stops neither the look nor the next project', async () => {
  const { w, lookAt } = world(['alpha', 'beta']);
  const good = w.onBuild;
  w.onBuild = async (id) => {
    if (id !== 'alpha') return good(id);
    w.main.delete(id);
    w.shown.set(id, C);
    return ok;
  };
  await expect(lookAt(0)).resolves.toBe(2);
  expect(w.built).toEqual(['alpha', 'beta']);
  expect(w.lines).toEqual(['not built alpha: built, but not from main', `built beta ${'a'.repeat(12)}`]);
});

it('main moves while the build runs, and the build is good', async () => {
  // The display names the commit main has by the end.
  const later = world();
  later.w.onBuild = async (id) => {
    later.w.main.set(id, B);
    later.w.shown.set(id, B);
    return ok;
  };
  expect(await later.lookAt(0)).toBe(1);
  expect(later.w.lines).toEqual([`built alpha ${'b'.repeat(12)}`]);
  expect(await later.lookAt(LOOK_MS)).toBe(1);

  // The display names the commit seen before the build, in the short form. The new main is the next build.
  const seen = world();
  seen.w.onBuild = async (id) => {
    seen.w.main.set(id, B);
    seen.w.shown.set(id, A.slice(0, 7));
    return ok;
  };
  expect(await seen.lookAt(0)).toBe(1);
  expect(seen.w.lines).toEqual([`built alpha ${'a'.repeat(7)}`]);
  expect(await seen.lookAt(LOOK_MS)).toBe(2);
});

const HOUR = 60 * MINUTE;
const hourly = (ids?: string[]) => world(ids, { every: HOUR });

describe('a build by time', () => {
  it('builds once at the start though the display is from main, again at 60 minutes and not at 59, and says nothing', async () => {
    const { w, lookAt } = hourly();
    w.shown.set('alpha', A);
    expect(await lookAt(0)).toBe(1);
    expect(await lookAt(LOOK_MS)).toBe(1);
    expect(await lookAt(59 * MINUTE)).toBe(1);
    expect(await lookAt(HOUR)).toBe(2);
    expect(await lookAt(HOUR + 59 * MINUTE)).toBe(2);
    expect(await lookAt(2 * HOUR)).toBe(3);
    expect(w.lines).toEqual([]);
  });

  it('a landing in between starts the hour again', async () => {
    const { w, lookAt } = hourly();
    w.shown.set('alpha', A);
    expect(await lookAt(0)).toBe(1);
    w.main.set('alpha', B);
    expect(await lookAt(30 * MINUTE)).toBe(2);
    expect(await lookAt(89 * MINUTE)).toBe(2);
    expect(await lookAt(90 * MINUTE)).toBe(3);
    expect(w.lines).toEqual([`built alpha ${'b'.repeat(12)}`]);
  });

  it('one that fails is tried again after 1, 5, 15, 15 minutes, its reason logged once, and the good one says it is built', async () => {
    const { w, lookAt } = hourly();
    const good = w.onBuild;
    w.shown.set('alpha', A);
    await lookAt(0);
    w.onBuild = async () => no('made-up fault');
    expect(await lookAt(HOUR)).toBe(2);
    let time = HOUR;
    let builds = 2;
    for (const wait of [1, 5, 15, 15]) {
      expect(await lookAt(time + LOOK_MS)).toBe(builds);
      expect(await lookAt(time + wait * MINUTE - 1)).toBe(builds);
      time += wait * MINUTE;
      builds += 1;
      expect(await lookAt(time)).toBe(builds);
    }
    expect(w.lines).toEqual(['not built alpha: made-up fault']);
    w.onBuild = good;
    time += 15 * MINUTE;
    expect(await lookAt(time)).toBe(builds + 1);
    // The hour runs from the good one.
    expect(await lookAt(time + HOUR - 1)).toBe(builds + 1);
    expect(await lookAt(time + HOUR)).toBe(builds + 2);
    const told = ['not built alpha: made-up fault', `built alpha ${'a'.repeat(12)}`];
    expect(w.lines).toEqual(told);
    // After a good state the same failure is news.
    w.onBuild = async () => no('made-up fault');
    await lookAt(time + 2 * HOUR);
    expect(w.lines).toEqual([...told, 'not built alpha: made-up fault']);
  });

  it.each([
    [
      'a display put right by hand',
      async ({ w, lookAt }: ReturnType<typeof world>): Promise<void> => {
        w.onBuild = async () => no('made-up fault');
        await lookAt(0);
        w.shown.set('alpha', A);
        await lookAt(LOOK_MS);
      },
    ],
    [
      'a main that could not be read',
      async ({ w, lookAt }: ReturnType<typeof world>): Promise<void> => {
        w.shown.set('alpha', A);
        await lookAt(0);
        w.main.delete('alpha');
        await lookAt(LOOK_MS);
        w.main.set('alpha', A);
      },
    ],
  ])('the first good build by time after %s writes the one built line', async (_what, failure) => {
    const seen = hourly();
    const good = seen.w.onBuild;
    await failure(seen);
    expect(seen.w.lines).toHaveLength(1);
    seen.w.onBuild = good;
    await seen.lookAt(2 * HOUR);
    await seen.lookAt(3 * HOUR);
    expect(seen.w.lines).toEqual([expect.stringMatching(/^not built alpha: /), `built alpha ${'a'.repeat(12)}`]);
  });

  it('one that says ok and leaves another commit is told and waits', async () => {
    const { w, lookAt } = hourly();
    w.shown.set('alpha', A);
    w.onBuild = async (id) => {
      w.shown.set(id, C);
      return ok;
    };
    expect(await lookAt(0)).toBe(1);
    expect(w.lines).toEqual(['not built alpha: built, but not from main']);
    expect(await lookAt(MINUTE - 1)).toBe(1);
    expect(await lookAt(MINUTE)).toBe(2);
  });

  it('a failed one does not hold back a landing', async () => {
    const { w, lookAt } = hourly();
    const good = w.onBuild;
    w.shown.set('alpha', A);
    w.onBuild = async () => no('made-up fault');
    expect(await lookAt(0)).toBe(1);
    w.onBuild = good;
    w.main.set('alpha', B);
    expect(await lookAt(LOOK_MS)).toBe(2);
    expect(w.lines).toEqual(['not built alpha: made-up fault', `built alpha ${'b'.repeat(12)}`]);
  });

  it('a display put right by hand after a failed landing starts the hour, and is not built over at once', async () => {
    const { w, lookAt } = hourly();
    w.onBuild = async () => no('made-up fault');
    expect(await lookAt(0)).toBe(1);
    w.shown.set('alpha', A);
    expect(await lookAt(LOOK_MS)).toBe(1);
    expect(await lookAt(LOOK_MS + HOUR - 1)).toBe(1);
    expect(await lookAt(LOOK_MS + HOUR)).toBe(2);
  });

  it('two projects do not wait for each other\'s hour', async () => {
    const { w, lookAt } = hourly(['alpha', 'beta']);
    w.shown.set('alpha', A);
    w.shown.set('beta', A);
    expect(await lookAt(0)).toBe(2);
    w.main.set('beta', B);
    expect(await lookAt(30 * MINUTE)).toBe(3);
    expect(await lookAt(HOUR)).toBe(4);
    expect(await lookAt(90 * MINUTE)).toBe(5);
    expect(w.built).toEqual(['alpha', 'beta', 'beta', 'alpha', 'beta']);
  });
});

describe('a clock that sleep does not stop', () => {
  // Two clocks moved by hand: one that may stand still, one that may be set back.
  function clocks() {
    const c = { mono: 5_000, wall: 1_000_000_000 };
    const now = steadyClock(() => c.mono, () => c.wall);
    const pass = (mono: number, wall = mono): number => {
      const before = now();
      c.mono += mono;
      c.wall += wall;
      return now() - before;
    };
    return { c, now, pass };
  }

  it('goes on by the larger of the two steps, never by their sum, and never back', () => {
    const { now, pass } = clocks();
    expect(pass(LOOK_MS)).toBe(LOOK_MS);
    expect(pass(0, 3 * HOUR)).toBe(3 * HOUR);
    expect(pass(LOOK_MS, -HOUR)).toBe(LOOK_MS);
    expect(pass(0, -HOUR)).toBe(0);
    expect(pass(LOOK_MS)).toBe(LOOK_MS);
    const at = now();
    expect(now()).toBe(at);
  });

  it('the first look after three hours of sleep builds, though the one clock stood still', async () => {
    const c = { mono: 0, wall: 0 };
    const { w, lookAt } = world(['alpha'], { every: HOUR }, steadyClock(() => c.mono, () => c.wall));
    w.shown.set('alpha', A);
    expect(await lookAt(0)).toBe(1);
    c.wall += 3 * HOUR;
    expect(await lookAt(0)).toBe(2);
    c.mono += LOOK_MS;
    c.wall += LOOK_MS;
    expect(await lookAt(0)).toBe(2);
  });

  it('a wall clock set back an hour stretches no wait', async () => {
    const c = { mono: 0, wall: 10 * HOUR };
    const { w, lookAt } = world(['alpha'], { every: HOUR }, steadyClock(() => c.mono, () => c.wall));
    w.shown.set('alpha', A);
    w.onBuild = async () => no('made-up fault');
    expect(await lookAt(0)).toBe(1);
    c.wall -= HOUR;
    c.mono += MINUTE;
    expect(await lookAt(0)).toBe(2);
    expect(w.lines).toEqual(['not built alpha: made-up fault']);
  });
});
