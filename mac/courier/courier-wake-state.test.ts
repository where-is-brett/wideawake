import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stage1World } from './fake-site.ts';

// The courier reads the wake job's state with two read-only launchctl verbs and logs it. Every run here uses a fake launchctl that logs its arguments.

const LABEL = 'local.wideawake.wake';
const REPLY = '1700000000001-0123abcd-reply.json';
const uid = process.getuid!();
const PRINT_DISABLED = `print-disabled gui/${uid}`;
const PRINT = `print gui/${uid}/${LABEL}`;
const WORDS = ['on', 'off', 'unloaded', 'missing', 'unknown'];

interface Fake {
  /** What `print-disabled` prints. */
  list?: string;
  /** `print-disabled`'s exit status. */
  listExit?: number;
  /** `print`'s exit status. */
  printExit?: number;
  /** Seconds `print-disabled` sleeps before answering. */
  sleep?: number;
  /** Seconds `print` sleeps before answering. */
  printSleep?: number;
}

const listOf = (entries: string[]) => `disabled services = {\n${entries.map((e) => `\t${e}`).join('\n')}\n}\n`;

function launchctl(logs: string, f: Fake): string {
  const list = (f.list ?? listOf([])).replaceAll("'", "'\\''");
  return `#!/bin/sh
printf '%s\\n' "$*" >> '${logs}/launchctl.log'
case "$1" in
  print-disabled)
    ${f.sleep ? `exec sleep ${f.sleep}` : `printf '%s' '${list}'`}
    exit ${f.listExit ?? 0} ;;
  print) ${f.printSleep ? `exec sleep ${f.printSleep}` : `exit ${f.printExit ?? 0}`} ;;
esac
exit 99
`;
}

type World = ReturnType<typeof stage1World>;

function plist(w: World): string {
  const dir = w.agents;
  mkdirSync(dir, { recursive: true });
  return join(dir, `${LABEL}.plist`);
}

function wake(f: Fake, o: { plist?: 'file' | 'none' | 'link' | 'folder' } = {}) {
  const w = stage1World();
  const p = plist(w);
  const kind = o.plist ?? 'file';
  if (kind === 'file') writeFileSync(p, 'x\n');
  if (kind === 'link') {
    writeFileSync(join(w.root, 'real.plist'), 'x\n');
    symlinkSync(join(w.root, 'real.plist'), p);
  }
  if (kind === 'folder') mkdirSync(p);
  const t0 = Date.now();
  const r = w.runAs('real', { launchctl: launchctl(w.logs, f) });
  const seconds = (Date.now() - t0) / 1000;
  return { w, r, seconds, calls: w.logFile('launchctl.log').split('\n').filter((l) => l !== '') };
}

describe('the wake state the courier reads', { timeout: 120_000 }, () => {
  it.each([
    ['=> disabled', `"${LABEL}" => disabled`],
    ['=> true', `"${LABEL}" => true`],
  ])('a label listed %s is off', (_name, entry) => {
    const { w, r } = wake({ list: listOf(['"other.job" => enabled', entry]) });
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('wake')).toBe('off');
  });

  it.each([
    ['tab before, spaces after', `\t"${LABEL}" => disabled   `],
    ['spaces before, tab after, the old spelling', `    "${LABEL}" => true\t`],
    ['no space before', `"${LABEL}" => disabled`],
  ])('an entry the installer counts as disabled (%s) is off', (_name, line) => {
    // the installer's pattern: [[:space:]]#'"'(#b)([^\"]##)'"'' => '(disabled|true)[[:space:]]#, matched on the whole line
    const { w } = wake({ list: `disabled services = {\n${line}\n}\n` });
    expect(w.field('wake')).toBe('off');
  });

  it.each([
    ['text after the word', `\t"${LABEL}" => disabled; x`],
    ['another word', `\t"${LABEL}" => disabledd`],
    ['text before the quote', `\tx "${LABEL}" => disabled`],
    ['one space missing', `\t"${LABEL}"=> disabled`],
  ])('an entry the installer does not count (%s) is not off', (_name, line) => {
    const { w } = wake({ list: `disabled services = {\n${line}\n}\n` });
    expect(w.field('wake')).toBe('on');
  });

  it('a label listed as enabled, or another label listed as disabled, is not off', () => {
    const { w } = wake({ list: listOf([`"${LABEL}" => enabled`, `"${LABEL}.other" => disabled`, '"x" => disabled']) });
    expect(w.field('wake')).toBe('on');
  });

  it('absent from the list, with print exiting 0 and the plist present, is on', () => {
    const { w, r, calls } = wake({ list: listOf(['"other.job" => disabled']), printExit: 0 });
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('wake')).toBe('on');
    expect(calls).toEqual([PRINT_DISABLED, PRINT]);
  });

  it('print exiting 113 is unloaded', () => {
    const { w, calls } = wake({ printExit: 113 });
    expect(w.field('wake')).toBe('unloaded');
    expect(calls).toEqual([PRINT_DISABLED, PRINT]);
  });

  it.each([1, 2, 64, 127])('print exiting %i (launchctl failed, not a booted-out job) is unknown', (code) => {
    const { w, calls } = wake({ printExit: code });
    expect(w.field('wake')).toBe('unknown');
    expect(calls).toEqual([PRINT_DISABLED, PRINT]);
  });

  it('print that takes 9 seconds is unknown, within 6 seconds', () => {
    const { w, r, seconds } = wake({ printSleep: 9 });
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('wake')).toBe('unknown');
    expect(seconds).toBeLessThan(6);
  });

  it('a label listed as disabled with no plist is off, and the job is not asked about', () => {
    const { w, calls } = wake({ list: listOf([`"${LABEL}" => disabled`]) }, { plist: 'none' });
    expect(w.field('wake')).toBe('off');
    expect(calls).toEqual([PRINT_DISABLED]);
  });

  it('no plist is missing, and the job is not asked about', () => {
    const { w, calls } = wake({}, { plist: 'none' });
    expect(w.field('wake')).toBe('missing');
    expect(calls).toEqual([PRINT_DISABLED]);
  });

  it.each(['link', 'folder'] as const)('a plist that is a %s is missing', (kind) => {
    const { w } = wake({}, { plist: kind });
    expect(w.field('wake')).toBe('missing');
  });

  it('a list that takes 9 seconds is unknown, within 6 seconds', () => {
    const { w, r, seconds } = wake({ sleep: 9 });
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('wake')).toBe('unknown');
    expect(seconds).toBeLessThan(6);
  });

  it.each([
    ['text that is not a list', { list: 'not a list at all\n' }],
    ['no output', { list: '' }],
    ['an exit status of 1', { list: listOf([]), listExit: 1 }],
    ['a list with the label disabled and an exit status of 1', { list: listOf([`"${LABEL}" => disabled`]), listExit: 1 }],
  ] as [string, Fake][])('%s is unknown', (_name, f) => {
    const { w } = wake(f);
    expect(w.field('wake')).toBe('unknown');
  });

  it('runs only the two read-only verbs, in the run once', () => {
    for (const f of [{}, { printExit: 113 }, { list: listOf([`"${LABEL}" => disabled`]) }, { sleep: 9 }] as Fake[]) {
      const { calls } = wake(f);
      expect(calls.length).toBeGreaterThanOrEqual(1);
      for (const c of calls) expect([PRINT_DISABLED, PRINT]).toContain(c);
      expect(calls.filter((c) => c === PRINT_DISABLED)).toHaveLength(1);
      expect(calls.filter((c) => c === PRINT).length).toBeLessThanOrEqual(1);
    }
  });
});

describe('the log line', { timeout: 120_000 }, () => {
  it.each(WORDS)('carries wake=%s after pending= and with no ostatus', (word) => {
    const cases: Record<string, [Fake, { plist?: 'file' | 'none' }]> = {
      on: [{}, {}],
      off: [{ list: listOf([`"${LABEL}" => disabled`]) }, {}],
      unloaded: [{ printExit: 113 }, {}],
      missing: [{}, { plist: 'none' }],
      unknown: [{ list: 'garbage\n' }, {}],
    };
    const [f, o] = cases[word]!;
    const { w } = wake(f, o);
    expect(w.lastLine()).toMatch(new RegExp(` pending=\\S+ wake=${word}(?: poll=\\S+ local=\\S+)?$`));
  });

  it('puts wake= before ostatus=', () => {
    const w = stage1World();
    writeFileSync(plist(w), 'x\n');
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    w.can('POST_mac_replies.code', '403');
    w.runAs('real', { launchctl: launchctl(w.logs, {}) });
    expect(w.lastLine()).toMatch(/ pending=\S+ wake=on ostatus=403(?: poll=\S+ local=\S+)?$/);
  });

  it('keeps every earlier field in its place', () => {
    const { w } = wake({});
    expect(w.lastLine()).toMatch(/^\S+ uid=\d+ vars=\S* key=\S+ display=\S+ outbox=\S+ waiting=\S+ flag=\S+ answers=\S+ held=\S+ pending=\S+ wake=on(?: poll=\S+ local=\S+)?$/);
  });

  it('a run with the default fake launchctl reads an empty list and a present plist as on', () => {
    const w = stage1World();
    writeFileSync(plist(w), 'x\n');
    w.run();
    expect(w.field('wake')).toBe('on');
    rmSync(plist(w));
  });
});

// This macOS prints the list with one empty line, then the header after one tab.
const macList = (entries: string[]) => `\n\tdisabled services = {\n${entries.map((e) => `\t\t${e}\n`).join('')}\t}\n`;

describe('the wake state read from this macOS list', { timeout: 120_000 }, () => {
  it.each([
    ['=> disabled', `"${LABEL}" => disabled`],
    ['=> true', `"${LABEL}" => true`],
  ])('a label listed %s is off', (_name, entry) => {
    const { w, r } = wake({ list: macList(['"other.job" => enabled', entry]) });
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('wake')).toBe('off');
  });

  it('a label listed as enabled, with another job disabled, is on and print is asked', () => {
    const { w, calls } = wake({ list: macList([`"${LABEL}" => enabled`, '"other.job" => disabled']) });
    expect(w.field('wake')).toBe('on');
    expect(calls).toEqual([PRINT_DISABLED, PRINT]);
  });

  it('a label absent from the list is on', () => {
    const { w } = wake({ list: macList(['"other.job" => disabled']) });
    expect(w.field('wake')).toBe('on');
  });

  it('an empty list is on', () => {
    const { w } = wake({ list: macList([]) });
    expect(w.field('wake')).toBe('on');
  });

  const entry = `\t\t"${LABEL}" => disabled\n\t}\n`;
  it.each([
    ['two empty lines before the tab header', `\n\n\tdisabled services = {\n${entry}`],
    ['one empty line, then the header with no tab', `\ndisabled services = {\n${entry}`],
    ['one empty line, then two tabs, then the header', `\n\t\tdisabled services = {\n${entry}`],
    ['one empty line, then a space, then the header', `\n disabled services = {\n${entry}`],
    ['a tab header with no empty line before it', `\tdisabled services = {\n${entry}`],
    ['a carriage return and line feed before the tab header', `\r\n\tdisabled services = {\n${entry}`],
    ['text after the brace on the tab header', `\n\tdisabled services = { x\n${entry}`],
    ['a first line of only a tab, then the tab header', `\t\n\tdisabled services = {\n${entry}`],
  ])('%s is unknown', (_name, list) => {
    const { w } = wake({ list });
    expect(w.field('wake')).toBe('unknown');
  });
});

describe('the folder the wake job is looked for in', { timeout: 120_000 }, () => {
  /** The job's file in the home folder's own Library/LaunchAgents, where the installer puts nothing. */
  function homePlist(w: World): void {
    const dir = join(w.home, 'Library', 'LaunchAgents');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${LABEL}.plist`), 'x\n');
  }

  it('the file in the installer\'s folder, and none in the home folder, is on', () => {
    const w = stage1World();
    writeFileSync(plist(w), 'x\n');
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('wake')).toBe('on');
  });

  it('the file in the home folder alone is missing', () => {
    const w = stage1World();
    homePlist(w);
    w.run();
    expect(w.field('wake')).toBe('missing');
  });

  it('is the path the installer writes the wake job to', () => {
    const courier = readFileSync(join(import.meta.dirname, 'courier'), 'utf8');
    const installer = readFileSync(join(import.meta.dirname, '..', 'install', 'wideawake-install'), 'utf8');
    const one = (text: string, re: RegExp): string => {
      const found = [...text.matchAll(re)];
      expect(found, String(re)).toHaveLength(1);
      return found[0]![1]!;
    };
    const looked = `${one(courier, /^readonly WAKE_AGENTS=(\S+)$/gm)}/${one(courier, /^readonly WAKE_LABEL=(\S+) /gm)}.plist`;
    const agents = one(installer, /^readonly AGENTS=(\S+)$/gm);
    const label = one(installer, /^readonly LABEL=(\S+)$/gm);
    const written = one(installer, /^readonly -a DESTS=\(.* \$AGENTS\/(\$LABEL\.wake\.plist)\)$/gm).replace('$LABEL', label);
    expect(looked).toBe(`${agents}/${written}`);
  });

  it('a folder named in the environment changes nothing', () => {
    const w = stage1World();
    const other = join(w.root, 'other-agents');
    mkdirSync(other);
    writeFileSync(join(other, `${LABEL}.plist`), 'x\n');
    w.run({ WAKE_AGENTS: other });
    expect(w.field('wake')).toBe('missing');
  });
});
