import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { SLOW_TABLE_PLUTIL, stage1World } from './fake-site.ts';
import { fakeBin, passThroughPlutil, runZsh, testCopy, writeStandIn } from './harness.ts';
import { listWorld } from './list-world.ts';
import type { ListWorld } from './list-world.ts';
import { smallDisplay } from './small-display.ts';

// A list the clock stopped is tried again: three runs in a row, then after longer and longer pauses. It is never remembered as
// refused for the clock alone. A pause is counted from the time of `late-display.count`; the rows move that time, they never wait.

type World = ReturnType<typeof stage1World>;

const script = join(import.meta.dirname, 'courier');

const BYTES = JSON.stringify(smallDisplay);
/** The same list built a minute later: nothing else differs. */
const REBUILT = JSON.stringify({ ...smallDisplay, built: { ...smallDisplay.built, at: '2026-12-02T09:01:00Z' } });
/** A list the courier refuses for what it holds. */
const WRONG = JSON.stringify({ ...smallDisplay, colour: 'blue' });

/** Sets the count file's time to `seconds` before now; a negative number is in the future. */
function aged(w: World, seconds: number): void {
  const t = Date.now() / 1000 - seconds;
  utimesSync(join(w.state, 'late-display.count'), t, t);
}

/** The state folder as late runs leave it: the bytes, their count, and the count's age in seconds. */
function plant(w: World, count: number, age: number, bytes = BYTES): void {
  w.display(bytes);
  writeFileSync(join(w.state, 'late-display.json'), bytes);
  writeFileSync(join(w.state, 'late-display.count'), String(count));
  aged(w, age);
}

/** One run whose clock stops the list. */
const lateRun = (w: World) => w.runAs({ display: 2, body: 2 }, { plutil: SLOW_TABLE_PLUTIL });
const countTime = (w: World) => statSync(join(w.state, 'late-display.count')).mtimeMs;

function expectSent(w: World, bytes = BYTES): void {
  expect(w.field('display')).toBe('sent');
  expect(w.count('PUT display')).toBe(1);
  expect(w.stateFile('sent-display.json')).toBe(bytes);
  expect(w.stateFile('late-display.json')).toBeUndefined();
  expect(w.stateFile('late-display.count')).toBeUndefined();
}

function expectSentAfter(w: World, puts: number): void {
  expect(w.field('display')).toBe('sent');
  expect(w.count('PUT display')).toBe(puts);
  expect(w.stateFile('sent-display.json')).toBe(BYTES);
}

/** The count, the pause in minutes that follows it, and a margin in seconds wide enough for a run on a busy machine. */
const PAUSES: [number, number][] = [[3, 2], [4, 4], [5, 8], [6, 16], [7, 30], [8, 30], [999, 30]];
const MARGIN = 45;

describe('the pause after three late runs', { timeout: 120_000 }, () => {
  it.each(PAUSES)('a count of %i: nothing is tried or sent until %i minutes have passed', (count, minutes) => {
    const w = stage1World();
    plant(w, count, minutes * 60 - MARGIN);
    const at = countTime(w);
    w.run();
    expect(w.field('display')).toBe(`late:${count}`);
    expect(w.count('PUT display')).toBe(0);
    expect(w.stateFile('.send')).toBeUndefined();
    expect(w.stateFile('refused-display.json')).toBeUndefined();
    expect(w.stateFile('late-display.count')).toBe(String(count));
    expect(countTime(w)).toBe(at);
    aged(w, minutes * 60 + 1);
    w.run();
    expectSent(w);
  });

  it('under three late runs there is no pause', () => {
    const w = stage1World();
    plant(w, 2, 0);
    w.run();
    expectSent(w);
  });

  it('a try after a pause that the clock stops counts one more and starts the next pause', () => {
    const w = stage1World();
    plant(w, 3, 121);
    lateRun(w);
    expect(w.field('display')).toMatch(/^refused:\S+:late$/);
    expect(w.stateFile('late-display.count')).toBe('4');
    expect(w.stateFile('refused-display.json')).toBeUndefined();
    w.run();
    expect(w.field('display')).toBe('late:4');
    expect(w.count('PUT display')).toBe(0);
  });

  it('a count time in the future counts as due', () => {
    const w = stage1World();
    plant(w, 7, -3600);
    w.run();
    expectSent(w);
  });
});

describe('other bytes during a pause', { timeout: 120_000 }, () => {
  it('a new list goes at once', () => {
    const w = stage1World();
    plant(w, 7, 0);
    const next = JSON.stringify({ ...smallDisplay, project: { ...smallDisplay.project, name: 'Another made-up name' } });
    w.display(next);
    w.run();
    expectSent(w, next);
  });

  it('a new list that the clock stops counts from 1', () => {
    const w = stage1World();
    plant(w, 7, 0);
    w.display(REBUILT);
    lateRun(w);
    expect(w.field('display')).toMatch(/^refused:\S+:late$/);
    expect(w.stateFile('late-display.count')).toBe('1');
    expect(w.stateFile('late-display.json')).toBe(REBUILT);
  });

  it('a list whose only difference is built.at ends the pause', () => {
    const w = stage1World();
    plant(w, 7, 0);
    w.display(REBUILT);
    w.run();
    expectSent(w, REBUILT);
  });
});

describe('what is remembered as refused', { timeout: 120_000 }, () => {
  it('a content refusal after a pause is remembered at once, with its place', () => {
    const w = stage1World();
    plant(w, 5, 8 * 60 + 1, WRONG);
    w.run();
    expect(w.field('display')).toMatch(/^refused:[\w.[\]]+:(?!late$)[A-Za-z-]+$/);
    expect(w.stateFile('refused-display.json')).toBe(WRONG);
    expect(w.stateFile('late-display.json')).toBeUndefined();
    expect(w.stateFile('late-display.count')).toBeUndefined();
    w.run();
    expect(w.field('display')).toBe('same');
    expect(w.count('PUT display')).toBe(0);
  });

  /** The state files as an earlier courier left them after three late runs: the bytes in both files and a count of 3. */
  const leftover = (w: World, age: number) => {
    plant(w, 3, age);
    writeFileSync(join(w.state, 'refused-display.json'), BYTES);
  };

  it('bytes an earlier courier remembered for the clock alone go out at the first run', () => {
    const w = stage1World();
    leftover(w, 3600);
    w.run();
    expectSent(w);
  });

  it('the same bytes inside their pause are late, not refused', () => {
    const w = stage1World();
    leftover(w, 0);
    w.run();
    expect(w.field('display')).toBe('late:3');
    expect(w.count('PUT display')).toBe(0);
  });

  it('a late try finds the earlier courier\'s refused file already gone', () => {
    const w = stage1World();
    leftover(w, 3600);
    lateRun(w);
    expect(w.stateFile('late-display.count')).toBe('4');
    expect(w.stateFile('refused-display.json')).toBeUndefined();
  });

  it('a newer list in the spool at the first run: it is sent, and so are the earlier bytes when they come back', () => {
    const w = stage1World();
    leftover(w, 3600);
    w.display(REBUILT);
    w.run();
    expect(w.field('display')).toBe('sent');
    w.display(BYTES);
    w.run();
    expectSentAfter(w, 2);
  });

  it('with no list in the spool the earlier courier\'s refused file is removed too', () => {
    const w = stage1World();
    leftover(w, 3600);
    rmSync(join(w.spool, 'display.json'));
    w.run();
    expect(w.field('display')).toBe('none');
    expect(w.stateFile('refused-display.json')).toBeUndefined();
  });

  it('a real refusal, in refused-display.json alone, stays the same', () => {
    const w = stage1World();
    w.display(BYTES);
    writeFileSync(join(w.state, 'refused-display.json'), BYTES);
    w.run();
    expect(w.field('display')).toBe('same');
    expect(w.count('PUT display')).toBe(0);
  });

  it('a real refusal stays the same beside late files that hold other bytes', () => {
    const w = stage1World();
    plant(w, 3, 3600, REBUILT);
    w.display(BYTES);
    writeFileSync(join(w.state, 'refused-display.json'), BYTES);
    w.run();
    expect(w.field('display')).toBe('same');
    expect(w.count('PUT display')).toBe(0);
  });
});

describe('after a list was accepted by the check', { timeout: 120_000 }, () => {
  it('bytes an earlier courier remembered for the clock alone, sent, then another list, are sent again when they come back', () => {
    const w = stage1World();
    plant(w, 3, 3600);
    writeFileSync(join(w.state, 'refused-display.json'), BYTES);
    w.run();
    expect(w.field('display')).toBe('sent');
    w.display(REBUILT);
    w.run();
    expect(w.field('display')).toBe('sent');
    w.display(BYTES);
    w.run();
    expect(w.field('display')).toBe('sent');
    expect(w.count('PUT display')).toBe(3);
  });

  it('the late files are gone before the send, whatever the site answers, and the next run tries again', () => {
    const w = stage1World();
    plant(w, 7, 30 * 60 + 1);
    w.can('PUT_mac_display.code', '500');
    w.run();
    expect(w.field('display')).toBe('status:500');
    expect(w.stateFile('late-display.json')).toBeUndefined();
    expect(w.stateFile('late-display.count')).toBeUndefined();
    w.run();
    expect(w.field('display')).toBe('status:500');
    expect(w.count('PUT display')).toBe(2);
  });

  it('a leftover the site answers 500 for is not read as refused afterwards', () => {
    const w = stage1World();
    plant(w, 3, 3600);
    writeFileSync(join(w.state, 'refused-display.json'), BYTES);
    w.can('PUT_mac_display.codes', '500\n');
    w.run();
    expect(w.field('display')).toBe('status:500');
    expect(w.stateFile('refused-display.json')).toBeUndefined();
    w.run();
    expectSentAfter(w, 2);
  });
});

/** A `plutil` that fails once, at the first start whose arguments begin with `start`, and notes that it did. */
const failsOnce = (start: string, mark: string, then = 'exec /usr/bin/plutil "$@"') => `#!/bin/sh
if [ ! -e '${mark}' ]; then
  case "$*" in
    '${start}'*) : > '${mark}'; cat > /dev/null; exit 1 ;;
  esac
fi
${then}
`;

describe('one start of plutil that fails', { timeout: 120_000 }, () => {
  it.each([
    ['taking a root key away', '-remove items '],
    ['writing the list again', '-convert json -o '],
    ['asking the format\'s type', '-type format '],
  ])('%s: the list is checked once more and sent in the same run', (_what, start) => {
    const w = stage1World();
    w.display(BYTES);
    const mark = join(w.root, 'failed');
    w.runAs('lifted', { plutil: failsOnce(start, mark) });
    expect(existsSync(mark)).toBe(true);
    expectSentAfter(w, 1);
    expect(w.stateFile('refused-display.json')).toBeUndefined();
  });

  it('a second check that the clock stops is a late run', () => {
    const w = stage1World();
    w.display(BYTES);
    const slow = SLOW_TABLE_PLUTIL.replace(/^#!\/bin\/sh\n/, '');
    w.runAs({ display: 2, body: 2 }, { plutil: failsOnce('-type format ', join(w.root, 'failed'), slow) });
    expect(w.field('display')).toMatch(/^refused:\S+:late$/);
    expect(w.stateFile('late-display.count')).toBe('1');
    expect(w.stateFile('refused-display.json')).toBeUndefined();
  });

  /** One run through a `plutil` that logs its starts; returns how often the list was checked. */
  function checks(w: World): number {
    const log = join(w.root, 'starts');
    w.runAs('lifted', { plutil: passThroughPlutil(log) });
    return readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('-type format ')).length;
  }

  it('a list with a wrong root is checked twice and remembered at once', () => {
    const w = stage1World();
    w.display(WRONG);
    expect(checks(w)).toBe(2);
    expect(w.field('display')).toBe('refused:display:shape');
    expect(w.stateFile('refused-display.json')).toBe(WRONG);
    expect(w.stateFile('late-display.count')).toBeUndefined();
  });

  it('a refusal for an address is not checked twice', () => {
    const w = stage1World();
    w.display(JSON.stringify({ ...smallDisplay, project: { ...smallDisplay.project, name: 'write to x@y.z' } }));
    expect(checks(w)).toBe(1);
    expect(w.field('display')).toBe('refused:project.name:email');
  });

  it('a long text with a backslash, asked for on its own: sent in the same run', () => {
    const w = stage1World();
    const d = structuredClone(exampleDisplay);
    d.items[0]!.fields[0]!.text = `\\${'a'.repeat(2000)}`;
    const bytes = JSON.stringify(d);
    w.display(bytes);
    const mark = join(w.root, 'failed');
    w.runAs('lifted', { plutil: failsOnce('-extract items.0.fields.0.text ', mark) });
    expect(existsSync(mark)).toBe(true);
    expect(w.field('display')).toBe('sent');
    expect(w.stateFile('refused-display.json')).toBeUndefined();
  });

  /** A list-form world of one project, alpha, with this list in its spool, and one run of it. */
  function listRun(list: unknown, plutil?: (w: ListWorld) => string) {
    const w = listWorld({ projects: [{ id: 'alpha' }], stops: 'lifted' });
    const bytes = JSON.stringify(list);
    writeFileSync(join(w.spoolOf('alpha'), 'spool', 'display.json'), bytes);
    if (plutil) writeStandIn(join(w.path, 'plutil'), plutil(w));
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    const log = readFileSync(join(w.spoolOf('alpha'), 'log', 'courier.log'), 'utf8');
    const refused = join(w.spoolOf('alpha'), 'state', 'refused-display.json');
    return { w, bytes, display: / display=(\S*)/.exec(log)?.[1], refused: existsSync(refused) ? readFileSync(refused, 'utf8') : undefined };
  }
  const of = (id: string) => ({ ...smallDisplay, project: { ...smallDisplay.project, id } });

  it('the list form, a failed start where the project is asked for: sent in the same run', () => {
    const r = listRun(of('alpha'), (w) => failsOnce('-extract project.id ', join(w.root, 'failed')));
    expect(existsSync(join(r.w.root, 'failed'))).toBe(true);
    expect(r.display).toBe('sent');
    expect(r.w.callsOf('alpha')).toContain('PUT display');
    expect(r.refused).toBeUndefined();
  });

  it('a list that is another project\'s is refused at once and remembered, and nothing is sent', () => {
    const r = listRun(of('beta'));
    expect(r.display).toBe('refused:project.id:shape');
    expect(r.refused).toBe(r.bytes);
    expect(r.w.callsOf('alpha')).not.toContain('PUT display');
  });

  /** Each look sleeps 15 s where the format is asked for, before the root is looked at. Inside a stop of 26 s the first has 11 s for all
   * the rest, for a busy machine, and the second cannot end: the two sleeps alone take 30 s. */
  const sleepsAtFormat = (log: string) => `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$*" in '-type format '*) sleep 15 ;; esac
exec /usr/bin/plutil "$@"
`;
  const STOPS = { display: 26, body: 26 };

  it('a second look that is late keeps the first one\'s place in the log', () => {
    const w = stage1World();
    const entry = { key: 'b'.repeat(64), project: smallDisplay.project.id, action: 'Ab', group: 'counter', params: { option: 'one' }, title: 'Pick one', text: ['Pick option one.'] };
    w.display(JSON.stringify({ ...smallDisplay, format: 2, heavy: [entry] }));
    w.runAs(STOPS, { plutil: sleepsAtFormat(join(w.root, 'starts')) });
    expect(w.field('display')).toBe('refused:heavy[0].action:late');
    expect(w.stateFile('refused-display.json')).toBeUndefined();
    expect(w.stateFile('late-display.count')).toBe('1');
  });

  // The first look fails at the format. The second sleeps longer than the whole stop in the one start that asks for the long
  // text, and then finds the address in it. It has the whole stop, 12 s, to come that far.
  it('an address found by a second look past the end of the time is remembered at once', () => {
    const w = stage1World();
    const d = structuredClone(exampleDisplay);
    d.items[0]!.fields[0]!.text = `\\${'a'.repeat(2000)} write to x@y.z`;
    const bytes = JSON.stringify(d);
    w.display(bytes);
    const slow = `case "$*" in '-extract items.0.fields.0.text '*) sleep 13 ;; esac
exec /usr/bin/plutil "$@"`;
    w.runAs({ display: 12, body: 12 }, { plutil: failsOnce('-type format ', join(w.root, 'failed'), slow) });
    expect(w.field('display')).toBe('refused:items[0].fields[0].text:email');
    expect(w.stateFile('refused-display.json')).toBe(bytes);
    expect(w.stateFile('late-display.count')).toBeUndefined();
    expect(w.count('PUT display')).toBe(0);
  });

  it('the second look has no time of its own: past the first one\'s stop it is a late run and goes no further', () => {
    const w = stage1World();
    w.display(WRONG);
    const log = join(w.root, 'starts');
    w.runAs(STOPS, { plutil: sleepsAtFormat(log) });
    const starts = readFileSync(log, 'utf8').split('\n');
    const looks = starts.flatMap((l, i) => (l.startsWith('-type format ') ? [i] : []));
    expect(looks).toHaveLength(2);
    // A list's root is looked at by taking `format` away first; other checks of the run take other keys away.
    expect(starts.slice(looks[1]).filter((l) => l.startsWith('-remove format '))).toEqual([]);
    expect(w.field('display')).toBe('refused:display:late');
    expect(w.stateFile('refused-display.json')).toBeUndefined();
    expect(w.stateFile('late-display.count')).toBe('1');
  });

  it('--check is one check', () => {
    const w = stage1World();
    const file = join(w.root, 'list.json');
    writeFileSync(file, BYTES);
    const mark = join(w.root, 'failed');
    const bin = fakeBin(join(w.root, 'once'), { plutil: failsOnce('-type format ', mark) });
    const r = runZsh(testCopy(script, join(w.root, 'once-bin'), 'lifted'), ['--check', file, '--kind', 'display'], { path: bin, home: w.home, cwd: w.root });
    expect(r.out).toBe('refused format shape\n');
    expect(r.code).toBe(1);
  });
});

describe('local rounds and a list in its pause', { timeout: 120_000 }, () => {
  /** Sources the world's copy, records the folders as a run does, and runs `lines`; returns what they printed. */
  function sourced(w: World, lines: string[]): string {
    const code = [
      `source '${w.copy}'`,
      `read_settings '${join(dirname(w.copy), 'settings')}' || exit 3`,
      'dir_ok $S_BASE . && dir_ok $S_BASE/spool spool && dir_ok $S_BASE/spool/outbox spool/outbox && dir_ok $S_BASE/state state || exit 4',
      'cd -P -- $S_BASE && BASE_P=$PWD',
      ...lines,
    ].join('\n');
    const s = spawnSync('/usr/bin/env', ['-i', `PATH=${w.path}:/usr/bin:/bin`, `HOME=${w.home}`, '/bin/zsh', '-f', '-c', code], { cwd: w.root, encoding: 'utf8', timeout: 60_000 });
    expect(s.stderr).toBe('');
    expect(s.status).toBe(0);
    return s.stdout.trim();
  }
  const ask = ['local_due && print due || print not'];

  it('starts no round for a list in its pause', () => {
    const w = stage1World();
    plant(w, 4, 0);
    expect(sourced(w, ask)).toBe('not');
  });

  it('starts a round once the pause is over', () => {
    const w = stage1World();
    plant(w, 4, 4 * 60 + 1);
    expect(sourced(w, ask)).toBe('due');
  });

  it('a round that finds the list in its pause keeps the run\'s earlier word', () => {
    const w = stage1World();
    plant(w, 4, 0);
    expect(sourced(w, ['do_outbox() { return 0 }', 'DISPLAY_LOG=sent', 'local_round', 'print -r -- $DISPLAY_LOG'])).toBe('sent');
  });
});
