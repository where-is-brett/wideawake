import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listWorld } from './list-world.ts';
import type { ListWorld } from './list-world.ts';

// A project's flag that changed while no run was looking: newer than the machine's own flag, it makes the parent write that flag, at the
// start of a run or at its end. The children are stubs here, so nothing but the two comparisons can write it. File times are set.

const world = (): ListWorld => listWorld({ projects: [{ id: 'alpha' }, { id: 'beta' }], stops: 'lifted' });

const now = () => Date.now() / 1000;
const machine = (w: ListWorld) => join(w.base, 'flag');
const project = (w: ListWorld, id = 'alpha') => join(w.spoolOf(id), 'spool', 'flag');
const handled = (w: ListWorld, id = 'alpha') => join(w.spoolOf(id), 'state', 'wake-handled');

/** Writes a flag file with the time `at`, in seconds. */
function flag(file: string, at: number): void {
  writeFileSync(file, 'old\n');
  utimesSync(file, at, at);
}

interface Ran {
  /** How often the parent wrote the machine's flag. */
  writes: number;
  /** How often it had, when each child started. */
  atStart: number[];
}

let runs = 0;
/** One `run_list` of the courier copy with `run_project` stubbed to do nothing but note the writes so far; `extra` lines come before it. */
function run(w: ListWorld, extra: string[] = []): Ran {
  const probe = join(w.root, `writes${runs}`);
  const seen = join(w.root, `seen${runs++}`);
  const code = [
    `source '${w.copy}'`,
    `read_settings '${w.settingsFile}' || exit 3`,
    'eval "machine_flag_real() { ${functions[machine_flag]} }"',
    `machine_flag() { print x >> '${probe}'; machine_flag_real }`,
    `run_project() { local -a l=(); [[ -f '${probe}' ]] && l=("\${(@f)$(<'${probe}')}"); print -r -- \${#l} >> '${seen}'; return 0 }`,
    ...extra,
    'RUN_START=$EPOCHREALTIME',
    'run_list',
  ].join('\n');
  const s = spawnSync('/usr/bin/env', ['-i', `PATH=${w.path}:/usr/bin:/bin`, `HOME=${w.home}`, '/bin/zsh', '-f', '-c', code], { cwd: w.root, encoding: 'utf8', timeout: 60_000 });
  expect(s.stderr).toBe('');
  expect(s.status).toBe(0);
  const lines = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((l) => l !== '') : []);
  return { writes: lines(probe).length, atStart: lines(seen).map(Number) };
}

const expectWritten = (w: ListWorld) => {
  expect(readFileSync(machine(w), 'utf8')).toBe('waiting\n');
  expect(statSync(machine(w)).mtimeMs).toBeGreaterThan(statSync(project(w)).mtimeMs);
};

describe('a project flag that changed between two runs', { timeout: 120_000 }, () => {
  it('is written to the machine flag before the children start, once, and a second run writes nothing', () => {
    const w = world();
    flag(machine(w), now() - 100);
    flag(project(w), now() - 50);
    expect(run(w)).toEqual({ writes: 1, atStart: [1, 1] });
    expectWritten(w);
    expect(run(w)).toEqual({ writes: 0, atStart: [0, 0] });
  });

  it('a whole run of the courier writes it too', () => {
    const w = world();
    flag(machine(w), now() - 100);
    flag(project(w), now() - 50);
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expectWritten(w);
  });

  it('one written after the last poll is written at the end', () => {
    const w = world();
    flag(machine(w), now() - 100);
    // `machine_flag_due` is asked after the last poll: the flag is written there, and its own answer is no.
    expect(run(w, [`machine_flag_due() { print -r -- waiting > '${project(w)}'; return 1 }`])).toEqual({ writes: 1, atStart: [0, 0] });
    expectWritten(w);
  });

  it.each([
    ['newer', 0.2, 0.7, 1],
    ['older', 0.7, 0.2, 0],
  ])('a flag %s than the machine flag within one second', (_name, mine, theirs, writes) => {
    const w = world();
    const second = Math.floor(now()) - 100;
    flag(machine(w), second + mine);
    flag(project(w), second + theirs);
    expect(run(w).writes).toBe(writes);
  });

  it('one of two projects being newer is enough', () => {
    const w = world();
    flag(project(w, 'alpha'), now() - 200);
    flag(machine(w), now() - 100);
    flag(project(w, 'beta'), now() - 50);
    expect(run(w)).toEqual({ writes: 1, atStart: [1, 1] });
  });

  it.each(['link', 'folder'])('a %s as a project flag does not count', (kind) => {
    const w = world();
    flag(machine(w), now() - 100);
    if (kind === 'link') {
      const target = join(w.root, 'target');
      flag(target, now() - 50);
      symlinkSync(target, project(w));
    } else mkdirSync(project(w));
    expect(run(w).writes).toBe(0);
  });

  it.each([
    ['75 seconds', 75],
    ['an hour', 3600],
  ])('a project flag %s ahead of the clock does not count', (_name, ahead) => {
    const w = world();
    flag(machine(w), now() - 100);
    flag(project(w), now() + ahead);
    expect(run(w).writes).toBe(0);
  });

  it('a project flag a little ahead of the clock counts, once in each run', () => {
    const w = world();
    flag(machine(w), now() - 100);
    flag(project(w), now() + 45);
    expect(run(w)).toEqual({ writes: 1, atStart: [1, 1] });
    expect(run(w).writes).toBe(1);
  });
});

describe('with no machine flag yet, the wake\'s record decides', { timeout: 120_000 }, () => {
  const T = () => Math.floor(now()) - 500;

  it.each<[string, (t: number) => string, number]>([
    ['the flag is handled', (t) => `${t} 0 0\n`, 0],
    ['it is handled, in the form of two numbers', (t) => `${t} 0\n`, 0],
    ['a later time is handled', (t) => `${t + 100} 0 0\n`, 0],
    ['an earlier time is handled', (t) => `${t - 1} 0 0\n`, 1],
    ['the record is out of shape', (t) => `${t + 100}\n`, 1],
    ['the record holds words', () => 'handled\n', 1],
    ['the record is far ahead of the clock', (t) => `${t + 4000} 0 0\n`, 1],
    ['the record holds a number of 30 digits', () => `${'9'.repeat(30)} 0 0\n`, 1],
  ])('%s', (_name, record, writes) => {
    const w = world();
    const t = T();
    flag(project(w), t);
    writeFileSync(handled(w), record(t));
    expect(run(w).writes).toBe(writes);
    expect(readFileSync(handled(w), 'utf8')).toBe(record(t));
  });

  it('with no record the flag is due', () => {
    const w = world();
    flag(project(w), T());
    expect(run(w)).toEqual({ writes: 1, atStart: [1, 1] });
    expectWritten(w);
  });

  it('a record that is a link is not read', () => {
    const w = world();
    const t = T();
    flag(project(w), t);
    const target = join(w.root, 'record');
    writeFileSync(target, `${t + 100} 0 0\n`);
    symlinkSync(target, handled(w));
    expect(run(w).writes).toBe(1);
  });
});

describe('a machine flag that is not as it should be', { timeout: 120_000 }, () => {
  it('a link is not written through', () => {
    const w = world();
    const outside = join(w.root, 'outside-flag');
    flag(outside, now() - 100);
    symlinkSync(outside, machine(w));
    flag(project(w), now() - 50);
    expect(run(w).writes).toBe(0);
    expect(readFileSync(outside, 'utf8')).toBe('old\n');
    expect(lstatSync(machine(w)).isSymbolicLink()).toBe(true);
  });

  it('one a little ahead of the clock counts as older than a flag a second old', () => {
    const w = world();
    flag(machine(w), now() + 50);
    flag(project(w), now() - 1);
    expect(run(w)).toEqual({ writes: 1, atStart: [1, 1] });
    expectWritten(w);
    expect(run(w).writes).toBe(0);
  });

  it('one far ahead of the clock is mended by one write', () => {
    const w = world();
    flag(machine(w), now() + 3600);
    flag(project(w), now() - 50);
    expect(run(w)).toEqual({ writes: 1, atStart: [1, 1] });
    expectWritten(w);
    expect(statSync(machine(w)).mtimeMs / 1000).toBeLessThan(now() + 60);
    expect(run(w).writes).toBe(0);
  });
});
