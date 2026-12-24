import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { FIRST, PATIENCE, PREFIXED, SECOND, flush, keychainTool, manualClock, noValueIn } from './net-world.ts';
import { token } from './token.ts';
import type { Token } from './token.ts';

const MINUTE = 60_000;
const NONE = 'the keychain holds no token for the site';
const ID = 'wideawake-mac-id.demo';
const SECRET = 'wideawake-mac-secret.demo';

const tools: ReturnType<typeof keychainTool>[] = [];
let written: unknown[] = [];

beforeEach(() => {
  written = [];
  for (const out of [process.stdout, process.stderr]) {
    vi.spyOn(out, 'write').mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const t of tools.splice(0)) {
    noValueIn([...written, ...t.calls()]);
    t.end();
  }
});

function setUp(o: { project?: string | null; store?: boolean; tool?: string } = {}) {
  const keychain = keychainTool();
  tools.push(keychain);
  const project = o.project === undefined ? 'demo' : o.project;
  if (o.store !== false) keychain.keep(FIRST, project);
  const clock = manualClock();
  const log: string[] = [];
  const t = token({ project, tool: o.tool ?? keychain.tool, home: '/made/up/home', now: clock.now, after: clock.after, log: (l) => (log.push(l), written.push(l)) });
  return { keychain, clock, log, t };
}

/** Until the tool has been called `n` times. */
async function called(keychain: ReturnType<typeof keychainTool>, n: number): Promise<void> {
  await vi.waitFor(() => expect(keychain.pids()).toHaveLength(n), PATIENCE);
}

const gone = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

describe('reading', () => {
  test('both values, by the names, the account and the keychain the courier reads', async () => {
    const h = setUp();
    expect(await h.t.get()).toEqual(FIRST);
    const file = join('/made/up/home', 'Library/Keychains/login.keychain-db');
    expect(h.keychain.calls()).toEqual([`find-generic-password -s ${ID} -a mac -w ${file}`, `find-generic-password -s ${SECRET} -a mac -w ${file}`]);
    expect(h.clock.timers()).toBe(0);
  });

  test('a site of one project has items with no project in their name', async () => {
    const h = setUp({ project: null });
    expect(await h.t.get()).toEqual(FIRST);
    expect(h.keychain.calls().map((c) => c.split(' ')[2])).toEqual(['wideawake-mac-id', 'wideawake-mac-secret']);
  });

  test('the other form of a secret', async () => {
    const h = setUp({ store: false });
    h.keychain.keep(PREFIXED);
    expect(await h.t.get()).toEqual(PREFIXED);
  });

  test('once, however often and however many at once ask', async () => {
    const h = setUp();
    expect(await Promise.all([h.t.get(), h.t.get(), h.t.get()])).toEqual([FIRST, FIRST, FIRST]);
    await h.clock.pass(60 * MINUTE);
    expect(await h.t.get()).toEqual(FIRST);
    expect(h.keychain.calls()).toHaveLength(2);
  });

  const BAD: [string, string, string][] = [
    ['an id of another form', ID, FIRST.id.replace('.access', '.other')],
    ['an id with a space before it', ID, ` ${FIRST.id}`],
    ['an id of two lines', ID, `${FIRST.id}\n${FIRST.id}`],
    ['a secret too short', SECRET, FIRST.secret.slice(1)],
    ['a secret in capitals', SECRET, FIRST.secret.toUpperCase()],
    ['a secret with a space after it', SECRET, `${FIRST.secret} `],
    ['a secret longer than 200 bytes', SECRET, FIRST.secret.repeat(4)],
    ['an empty secret', SECRET, ''],
  ];
  for (const [name, service, value] of BAD) {
    test(`${name} is as good as none`, async () => {
      const h = setUp();
      h.keychain.store(service, value);
      expect(await h.t.get()).toBeNull();
      expect(await h.t.get()).toBeNull();
      expect(h.log).toHaveLength(1);
      expect(h.t.own()).toEqual([]);
    });
  }

  for (const service of [ID, SECRET]) {
    test(`with ${service} missing: null, said once, and read again after 5 minutes`, async () => {
      const h = setUp();
      h.keychain.remove(service);
      expect(await h.t.get()).toBeNull();
      const asked = h.keychain.calls().length;
      h.keychain.keep(FIRST);
      await h.clock.pass(5 * MINUTE - 1);
      expect(await h.t.get()).toBeNull();
      expect(h.keychain.calls()).toHaveLength(asked);
      await h.clock.pass(1);
      expect(await h.t.get()).toEqual(FIRST);
      expect(h.log).toHaveLength(1);
    });
  }

  test('a tool that fails has given nothing, whatever it wrote', async () => {
    const h = setUp();
    h.keychain.fail();
    expect(await h.t.get()).toBeNull();
    expect(h.t.own()).toEqual([]);
  });

  test('a tool that writes without end is stopped at once, not at the limit', async () => {
    const h = setUp();
    h.keychain.flood();
    expect(await h.t.get()).toBeNull();
    await vi.waitFor(() => expect(gone(h.keychain.pids()[0]!)).toBe(true), PATIENCE);
    expect(h.clock.timers()).toBe(0);
  });

  test('said once, however many readings find nothing; said again after one that found both', async () => {
    const h = setUp({ store: false });
    for (let i = 0; i < 3; i++) {
      expect(await h.t.get()).toBeNull();
      await h.clock.pass(5 * MINUTE);
    }
    expect([h.keychain.calls().length, h.log.length]).toEqual([3, 1]);
    h.keychain.keep(FIRST);
    expect(await h.t.get()).toEqual(FIRST);
    h.keychain.remove(SECRET);
    h.t.refused();
    await h.clock.pass(5 * MINUTE);
    expect(await h.t.get()).toBeNull();
    expect(h.log).toEqual([h.log[0], h.log[0]]);
  });

  test('closed before it was ever asked: no process is started', async () => {
    const h = setUp();
    h.t.close();
    expect(await h.t.get()).toBeNull();
    expect([h.keychain.pids(), h.clock.timers()]).toEqual([[], 0]);
  });

  test('a tool that is not there', async () => {
    const h = setUp({ tool: '/made/up/nowhere/tool' });
    expect(await h.t.get()).toBeNull();
    expect(h.log).toHaveLength(1);
  });

  test('no answer in 10 seconds: null, and the process is killed', async () => {
    const h = setUp();
    h.keychain.hang();
    let got: unknown = 'not yet';
    void h.t.get().then((v) => (got = v));
    await called(h.keychain, 1);
    await h.clock.pass(9_999);
    expect(got).toBe('not yet');
    await h.clock.pass(1);
    await vi.waitFor(() => expect(got).toBeNull(), PATIENCE);
    await vi.waitFor(() => expect(gone(h.keychain.pids()[0]!)).toBe(true), PATIENCE);
    expect([h.log.length, h.clock.timers()]).toEqual([1, 0]);
  });

  test('closed during a reading: it is given up and nothing is left', async () => {
    const h = setUp();
    h.keychain.hang();
    const got = h.t.get();
    await called(h.keychain, 1);
    h.t.close();
    expect(await got).toBeNull();
    await vi.waitFor(() => expect(gone(h.keychain.pids()[0]!)).toBe(true), PATIENCE);
    expect(h.clock.timers()).toBe(0);
    expect(await h.t.get()).toBeNull();
    await flush();
    expect(h.keychain.pids()).toHaveLength(1);
  });
});

describe('after the site has refused them', () => {
  test('read again, not before 5 minutes have gone by since the last reading', async () => {
    const h = setUp();
    await h.t.get();
    h.keychain.keep(SECOND);
    h.t.refused();
    await h.clock.pass(5 * MINUTE - 1);
    expect(await h.t.get()).toEqual(FIRST);
    await h.clock.pass(1);
    expect(await h.t.get()).toEqual(SECOND);
    expect(h.keychain.calls()).toHaveLength(4);
  });

  test('many refusals are one reading, and the next is 5 minutes later', async () => {
    const h = setUp();
    await h.t.get();
    await h.clock.pass(5 * MINUTE);
    for (let i = 0; i < 20; i++) {
      h.t.refused();
      await h.t.get();
      await h.clock.pass(10_000);
    }
    expect(h.keychain.calls()).toHaveLength(4);
  });

  test('a new reading that finds nothing: no token', async () => {
    const h = setUp();
    await h.t.get();
    h.keychain.remove(SECRET);
    h.t.refused();
    await h.clock.pass(5 * MINUTE);
    expect(await h.t.get()).toBeNull();
  });
});

describe('the values the screen of replies leaves out', () => {
  test('none before a reading, then both, and the old ones stay', async () => {
    const h = setUp();
    expect(h.t.own()).toEqual([]);
    await h.t.get();
    expect([...h.t.own()].sort()).toEqual([FIRST.id, FIRST.secret].sort());
    h.keychain.keep(SECOND);
    h.t.refused();
    await h.clock.pass(5 * MINUTE);
    await h.t.get();
    expect([...h.t.own()].sort()).toEqual([FIRST.id, FIRST.secret, SECOND.id, SECOND.secret].sort());
    h.keychain.remove(SECRET);
    h.t.refused();
    await h.clock.pass(5 * MINUTE);
    await h.t.get();
    expect(h.t.own()).toHaveLength(4);
    h.t.close();
    expect(h.t.own()).toHaveLength(4);
  });

  test('a value read twice stands once', async () => {
    const h = setUp();
    await h.t.get();
    h.t.refused();
    await h.clock.pass(5 * MINUTE);
    await h.t.get();
    expect(h.t.own()).toHaveLength(2);
  });
});

describe('at its edges', () => {
  test('a tool that cannot be started for want of descriptors: none, and no uncaught error', async () => {
    const h = setUp();
    // In a process of its own, with few descriptors, every one of them taken before the reading.
    const script = join(h.keychain.dir, 'full.mjs');
    writeFileSync(
      script,
      `import { closeSync, openSync } from 'node:fs';
import { token } from ${JSON.stringify(new URL('./token.ts', import.meta.url).href)};
const log = [];
const t = token({ project: null, tool: ${JSON.stringify(h.keychain.tool)}, home: '/made/up/home', now: () => 0, after: () => () => {}, log: (l) => log.push(l) });
const held = [];
try { for (;;) held.push(openSync('/dev/null', 'r')); } catch {}
const got = await t.get();
await new Promise((r) => setTimeout(r, 200));
for (const f of held) closeSync(f);
console.log(JSON.stringify({ got, log, full: held.length > 0 }));
`,
    );
    const { stdout } = await promisify(execFile)('/bin/sh', ['-c', 'ulimit -n 64; exec "$0" "$1"', process.execPath, script], PATIENCE);
    expect(JSON.parse(stdout)).toEqual({ got: null, log: [NONE], full: true });
    expect(h.keychain.pids()).toEqual([]);
  });

  test('which of the two words is said: none, or no answer', async () => {
    const none = setUp({ store: false });
    await none.t.get();
    expect(none.log).toEqual([NONE]);
    const silent = setUp();
    silent.keychain.hang();
    const got = silent.t.get();
    await called(silent.keychain, 1);
    await silent.clock.pass(10_000);
    expect(await got).toBeNull();
    expect(silent.log).toEqual(['the keychain gave no answer']);
  });

  test('after a reading that finds nothing the old values are not given', async () => {
    const h = setUp();
    await h.t.get();
    h.keychain.remove(SECRET);
    h.t.refused();
    await h.clock.pass(5 * MINUTE);
    expect([await h.t.get(), await h.t.get()]).toEqual([null, null]);
  });

  test('closed during a reading: nothing is said', async () => {
    const h = setUp();
    h.keychain.hang();
    const got = h.t.get();
    await called(h.keychain, 1);
    h.t.close();
    expect(await got).toBeNull();
    expect(h.log).toEqual([]);
  });

  test('closed as the first value comes: the second is not asked for', async () => {
    const keychain = keychainTool();
    tools.push(keychain);
    keychain.keep(FIRST);
    const clock = manualClock();
    // The limit of a reading is called off as its answer comes: the close falls between the two values.
    const t: Token = token({
      project: 'demo', tool: keychain.tool, home: '/made/up/home', now: clock.now, log: (l) => void written.push(l),
      after: (ms, run) => {
        const off = clock.after(ms, run);
        return () => (off(), t.close());
      },
    });
    expect(await t.get()).toBeNull();
    await flush();
    expect(keychain.calls()).toHaveLength(1);
  });
});
