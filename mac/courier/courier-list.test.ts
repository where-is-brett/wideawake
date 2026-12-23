import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { fakeSecurity, stage1World } from './fake-site.ts';
import { listKey, listKeyId, listLines, listWorld } from './list-world.ts';
import type { ListProject, ListWorld } from './list-world.ts';

// The courier in the list form: each dashboard project of the machine list runs in its own folder, against its own site, under its own
// keychain items, and the machine's own folder holds only the flag and one line a run. Nothing here reaches a network or the real keychain.

const REPLY = '1700000000002-0123abcd-reply.json';
const MSG = '0123abcd-4567-89ab-cdef-0123456789ab';
const WAITING_ONE = '{"messages":1,"answers":0,"pendingKey":0}';
const messages = (id = MSG) => `{"messages":[{"id":"${id}","item":"q-1","from":"owner","text":"hello","at":"2026-12-03T10:00:00Z","pickedUpAt":null}]}`;

/** A display that names `id` as its project and carries a mark only that project's folder should hold. */
const displayOf = (id: string, named = id) => ({ ...exampleDisplay, project: { id: named, name: `display-mark-${id}` } });
const replyOf = (id: string) => `{"item":"q-1","text":"reply-mark-${id}"}`;

const world = (ids: string[] = ['alpha', 'beta'], o: Parameters<typeof listWorld>[0] = {}): ListWorld => {
  const w = listWorld({ projects: ids.map((id): ListProject => ({ id })), stops: 'lifted', ...o });
  return w;
};

/** Gives each project in `ids` a display and an outbox file of its own. */
function fill(w: ListWorld, ids: string[], named: Record<string, string> = {}): void {
  for (const id of ids) {
    const sp = w.spoolOf(id);
    mkdirSync(join(sp, 'spool', 'outbox'), { recursive: true });
    writeFileSync(join(sp, 'spool', 'display.json'), JSON.stringify(displayOf(id, named[id])));
    writeFileSync(join(sp, 'spool', 'outbox', REPLY), replyOf(id));
  }
}

/** Every file under a folder, as relative path to its bytes (a link as `link -> target`). */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const f = join(d, e.name);
      if (e.isSymbolicLink()) out[relative(dir, f)] = `link -> ${readlinkSync(f)}`;
      else if (e.isDirectory()) {
        out[`${relative(dir, f)}/`] = 'dir';
        walk(f);
      } else out[relative(dir, f)] = readFileSync(f, 'utf8');
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

/** The project's folder, with the timestamp of each log line taken off (everything else is the same from one run to the next). */
function settled(dir: string): Record<string, string> {
  const t = tree(dir);
  for (const k of Object.keys(t)) if (k.endsWith('.log')) t[k] = t[k]!.split('\n').map((l) => l.replace(/^\S+ /, '')).join('\n');
  return t;
}

const text = (t: Record<string, string>) => Object.entries(t).map(([k, v]) => `${k}\n${v}`).join('\n');
const lastLine = (s: string) => s.trimEnd().split('\n').at(-1) ?? '';
const field = (line: string, name: string) => new RegExp(`(?:^| )${name}=(\\S*)`).exec(line)?.[1];
const projectLog = (w: ListWorld, id: string) => {
  const f = join(w.spoolOf(id), 'log', 'courier.log');
  return existsSync(f) ? readFileSync(f, 'utf8') : '';
};

describe('the courier runs each project of the list', { timeout: 120_000 }, () => {
  it("each project's calls go to its own site under its own prefix", () => {
    const w = world();
    fill(w, ['alpha', 'beta']);
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    const calls = w.calls();
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c).toMatch(/^(alpha\.example\.test [A-Z]+ p\/alpha\/[a-z-]+|beta\.example\.test [A-Z]+ p\/beta\/[a-z-]+)$/);
    for (const id of ['alpha', 'beta']) expect(w.callsOf(id)).toEqual(['PUT display', 'POST replies', 'GET waiting']);
    // each call carried its own project's key id and secret, and no other
    for (const [id, other] of [['alpha', 'beta'], ['beta', 'alpha']] as const) {
      const stdin = w.logText(`stdin.${id}.log`);
      expect(stdin).toContain(`CF-Access-Client-Id: ${listKeyId(id)}`);
      expect(stdin).toContain(`CF-Access-Client-Secret: ${listKey(id)}`);
      expect(stdin).not.toContain(listKeyId(other));
      expect(stdin).not.toContain(listKey(other));
    }
  });

  it("each project's files stay in its own folder", () => {
    const w = world();
    fill(w, ['alpha', 'beta']);
    w.run();
    const trees = { alpha: text(tree(w.spoolOf('alpha'))), beta: text(tree(w.spoolOf('beta'))) };
    for (const [id, other] of [['alpha', 'beta'], ['beta', 'alpha']] as const) {
      expect(trees[id]).toContain(`display-mark-${id}`);
      expect(trees[id]).not.toContain(`display-mark-${other}`);
      expect(trees[id]).not.toContain(`reply-mark-${other}`);
      expect(trees[id]).not.toContain(listKeyId(other));
      expect(trees[id]).not.toContain(listKey(other));
      expect(trees[id]).not.toContain(`${other}.example.test`);
      expect(w.logText(`bodies.${id}.log`)).not.toContain(`mark-${other}`);
    }
    // the machine's own folder holds only the flag (none yet) and the logs
    expect(Object.keys(tree(w.base)).filter((k) => !k.startsWith('spool') && !k.startsWith('state')).sort()).toEqual(['log/', 'log/courier.log']);
  });

  it('the machine line', () => {
    const w = world();
    w.run();
    const lines = w.machineLog('courier.log').trimEnd().split('\n');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\S+ uid=\d+ list=ok projects=2 skipped=none$/);

    const s = world(['alpha', 'beta'], { projects: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma', site: false }] });
    s.run();
    expect(lastLine(s.machineLog('courier.log'))).toMatch(/^\S+ uid=\d+ list=ok projects=2 skipped=gamma:half$/);
    expect(s.callsOf('gamma')).toEqual([]);
    expect(projectLog(s, 'gamma')).toBe('');
  });

  it('the machine line holds the skips in list order, and no path', () => {
    const w = world(['alpha'], {
      projects: [{ id: 'alpha' }, { id: 'beta', spool: false }, { id: 'gamma', site: 'not_a_host' }, { id: 'delta' }],
    });
    w.run();
    const line = lastLine(w.machineLog('courier.log'));
    expect(line).toMatch(/ list=ok projects=2 skipped=beta:half,gamma:shape$/);
    expect(line).not.toContain('/');
    expect(w.callsOf('alpha').length).toBeGreaterThan(0);
    expect(w.callsOf('delta').length).toBeGreaterThan(0);
  });

  it('a refused list writes only the machine line', () => {
    const w = listWorld({ stops: 'lifted', lines: (p) => [...listLines(p, [{ id: 'alpha' }, { id: 'beta' }]), 'mystery=1'], folders: false });
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(lastLine(w.machineLog('courier.log'))).toMatch(/^\S+ uid=\d+ list=refused projects=0 skipped=none$/);
    expect(w.calls()).toEqual([]);
    expect(existsSync(w.spoolOf('alpha'))).toBe(false);
    expect(existsSync(w.spoolOf('beta'))).toBe(false);
    expect(Object.keys(tree(w.base)).sort()).toEqual(['log/', 'log/courier.log']);
  });

  it('a machine log that is a link stops the run before any project, and nothing is written through it', () => {
    const w = world();
    const elsewhere = join(w.root, 'elsewhere.log');
    writeFileSync(elsewhere, 'outside\n');
    rmSync(join(w.base, 'log'), { recursive: true });
    mkdirSync(join(w.base, 'log'));
    symlinkSync(elsewhere, join(w.base, 'log', 'courier.log'));
    fill(w, ['alpha', 'beta']);
    w.run();
    expect(readFileSync(elsewhere, 'utf8')).toBe('outside\n');
    expect(w.calls()).toEqual([]);
  });

  it('the machine folder is entered by its recorded device and inode: a base with a . segment is read and written', () => {
    const w = listWorld({
      stops: 'lifted',
      projects: [{ id: 'alpha' }, { id: 'beta' }],
      base: 'wideawake/m',
      settings: (p, list) => [`uid=${process.getuid!()}`, `user=${p.user}`, `home=${p.home}`, `base=${p.home}/wideawake/./m`, `claude=${p.home}/.local/bin/claude`, `list=${list}`],
    });
    fill(w, ['alpha', 'beta']);
    w.can('alpha', 'GET_mac_waiting.body', WAITING_ONE);
    w.can('alpha', 'GET_mac_messages.body', messages());
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(lastLine(w.machineLog('courier.log'))).toMatch(/ list=ok projects=2 skipped=none$/);
    expect(readFileSync(join(w.base, 'flag'), 'utf8')).toBe('waiting\n');
  });
});

describe("one project's trouble stays its own", { timeout: 120_000 }, () => {
  const alone = () => {
    const w = world(['alpha']);
    fill(w, ['alpha']);
    w.run();
    return { calls: w.callsOf('alpha'), files: settled(w.spoolOf('alpha')) };
  };

  const trouble: [string, (w: ListWorld) => void, Parameters<typeof listWorld>[0]][] = [
    ['its secret missing', () => {}, { keys: ['alpha'] }],
    ['its waiting answering 401', (w) => w.can('beta', 'GET_mac_waiting.code', '401'), {}],
    [
      'its spool a link',
      (w) => {
        const real = join(w.root, 'elsewhere');
        mkdirSync(join(real, 'spool', 'outbox'), { recursive: true });
        renameSync(w.spoolOf('beta'), `${w.spoolOf('beta')}.moved`);
        symlinkSync(real, w.spoolOf('beta'));
      },
      {},
    ],
  ];

  it.each(trouble)('beta with %s leaves alpha whole', (_name, spoil, o) => {
    const base = alone();
    const w = world(['alpha', 'beta'], o);
    fill(w, ['alpha', 'beta']);
    spoil(w);
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.callsOf('alpha')).toEqual(base.calls);
    expect(settled(w.spoolOf('alpha'))).toEqual(base.files);
    expect(lastLine(w.machineLog('courier.log'))).toMatch(/ list=ok projects=2 skipped=none$/);
  });

  it('a spool that is a link is never written through', () => {
    const w = world();
    fill(w, ['alpha', 'beta']);
    const real = join(w.root, 'elsewhere');
    mkdirSync(real);
    renameSync(w.spoolOf('beta'), `${w.spoolOf('beta')}.moved`);
    symlinkSync(real, w.spoolOf('beta'));
    w.run();
    expect(readdirSync(real)).toEqual([]);
    expect(w.callsOf('beta')).toEqual([]);
    expect(lstatSync(w.spoolOf('beta')).isSymbolicLink()).toBe(true);
  });

  it('a missing secret for beta is logged for beta alone', () => {
    const w = world(['alpha', 'beta'], { keys: ['alpha'] });
    fill(w, ['alpha', 'beta']);
    w.run();
    expect(field(lastLine(projectLog(w, 'beta')), 'key')).toBe('missing');
    expect(field(lastLine(projectLog(w, 'alpha')), 'key')).toBe('ok');
    expect(w.callsOf('beta')).toEqual([]);
  });
});

describe('a display naming another project is not sent', { timeout: 120_000 }, () => {
  it("alpha's display with the project id beta never reaches a PUT, and beta's own is sent", () => {
    const w = world();
    fill(w, ['alpha', 'beta'], { alpha: 'beta' });
    // The refusal is decided before alpha's first call: when alpha's first call (its reply) is made, the display is already recorded as refused.
    // The refusal's log word is written when the project ends, so the record is what can be seen at that moment.
    const seen = join(w.root, 'refusal-before-first-call');
    w.can('alpha', 'hook_POST_mac_replies.sh', `if [ -e '${join(w.spoolOf('alpha'), 'state', 'refused-display.json')}' ]; then echo yes; else echo no; fi >> '${seen}'\n`);
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(readFileSync(seen, 'utf8')).toBe('yes\n');
    expect(w.callsOf('alpha')[0]).toBe('POST replies');
    // no call of any kind for alpha puts a display, and none carries the display's bytes
    expect(w.callsOf('alpha')).toEqual(['POST replies', 'GET waiting']);
    expect(w.calls().filter((c) => /PUT p\/alpha\//.test(c))).toEqual([]);
    // nothing of that display is sent at all: not in any body, in any call's arguments or in what went in on standard input
    for (const name of ['bodies.alpha.log', 'bodies.beta.log', 'stdin.alpha.log', 'stdin.beta.log', 'args.log', 'headers.log']) {
      expect(w.logText(name)).not.toContain('display-mark-alpha');
    }
    expect(w.logText('bodies.alpha.log')).not.toContain('"project"');
    expect(w.logText('bodies.alpha.log')).toContain('reply-mark-alpha');
    expect(field(lastLine(projectLog(w, 'alpha')), 'display')).toBe('refused:project.id:shape');
    expect(existsSync(join(w.spoolOf('alpha'), 'state', 'sent-display.json'))).toBe(false);
    // it is remembered as refused, so a later round does not try it again
    expect(readFileSync(join(w.spoolOf('alpha'), 'state', 'refused-display.json'), 'utf8')).toBe(readFileSync(join(w.spoolOf('alpha'), 'spool', 'display.json'), 'utf8'));
    // beta's own display is sent, to beta's site
    expect(w.callsOf('beta')).toEqual(['PUT display', 'POST replies', 'GET waiting']);
    expect(field(lastLine(projectLog(w, 'beta')), 'display')).toBe('sent');
  });
});

describe('a flag sets the machine flag', { timeout: 120_000 }, () => {
  const withMessage = () => {
    const w = world();
    fill(w, ['alpha', 'beta']);
    w.can('alpha', 'GET_mac_waiting.body', WAITING_ONE);
    w.can('alpha', 'GET_mac_messages.body', messages());
    return w;
  };

  it("a message for alpha writes alpha's spool/flag and the machine's flag, and not beta's", () => {
    const w = withMessage();
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(readFileSync(join(w.spoolOf('alpha'), 'spool', 'flag'), 'utf8')).toBe('waiting\n');
    expect(readFileSync(join(w.base, 'flag'), 'utf8')).toBe('waiting\n');
    expect(existsSync(join(w.spoolOf('beta'), 'spool', 'flag'))).toBe(false);
  });

  it('two projects that both raise a flag: the parent writes the machine flag while beta is still held, without waiting for the last child to end', () => {
    const w = world();
    fill(w, ['alpha', 'beta']);
    for (const id of ['alpha', 'beta']) {
      w.can(id, 'GET_mac_waiting.body', WAITING_ONE);
      w.can(id, 'GET_mac_messages.body', messages());
    }
    // Beta's waiting call is held until alpha's own flag is written, then up to three seconds more for the machine flag, and records whether it
    // came. The parent writes it as soon as a project flag changes, while beta is still held; it does not wait for both children to end.
    const probe = join(w.root, 'machine-flag-while-children-run');
    w.can(
      'beta',
      'hook_GET_mac_waiting.sh',
      `i=0; while [ ! -e '${join(w.spoolOf('alpha'), 'spool', 'flag')}' ] && [ $i -lt 100 ]; do sleep 0.2; i=$((i+1)); done\n` +
        `j=0; while [ ! -e '${join(w.base, 'flag')}' ] && [ $j -lt 15 ]; do sleep 0.2; j=$((j+1)); done\n` +
        `if [ -e '${join(w.base, 'flag')}' ]; then echo yes; else echo no; fi >> '${probe}'\n`,
    );
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(readFileSync(probe, 'utf8')).toBe('yes\n');
    for (const id of ['alpha', 'beta']) expect(readFileSync(join(w.spoolOf(id), 'spool', 'flag'), 'utf8')).toBe('waiting\n');
    expect(readFileSync(join(w.base, 'flag'), 'utf8')).toBe('waiting\n');
  });

  it('a child that raised its project flag and was then killed still leaves the machine flag, written once by the parent', () => {
    const w = world(['alpha', 'beta']);
    fill(w, ['alpha', 'beta']);
    // The copy is sourced and `run_project` is stubbed: the stub raises its project's flag by the real path (`flag_ids`), then kills the child itself
    // (`$sysparams[pid]`, the subshell's own pid, never the parent's). The real `run_list` then does the rest.
    const code = [
      `source '${w.copy}'`,
      `read_settings '${w.settingsFile}' || exit 3`,
      'run_project() {',
      '  dir_ok $S_BASE . && dir_ok $S_BASE/spool spool && dir_ok $S_BASE/state state || return 0',
      '  cd -P -- $S_BASE || return 0',
      '  BASE_P=$PWD',
      `  [[ $LIST_ID == beta ]] && flag_ids tap ${MSG}`,
      '  [[ $LIST_ID == beta ]] && kill -KILL $sysparams[pid]',
      '  return 0',
      '}',
      'RUN_START=$EPOCHREALTIME',
      'run_list',
    ].join('\n');
    const s = spawnSync('/usr/bin/env', ['-i', `PATH=${w.path}:/usr/bin:/bin`, `HOME=${w.home}`, '/bin/zsh', '-f', '-c', code], { cwd: w.root, encoding: 'utf8', timeout: 60_000 });
    expect(s.stderr).toBe('');
    expect(s.status).toBe(0);
    // beta was killed after its flag; alpha ended with 0 and raised nothing
    expect(readFileSync(join(w.spoolOf('beta'), 'spool', 'flag'), 'utf8')).toBe('waiting\n');
    expect(existsSync(join(w.spoolOf('alpha'), 'spool', 'flag'))).toBe(false);
    expect(readFileSync(join(w.base, 'flag'), 'utf8')).toBe('waiting\n');
    expect(lastLine(w.machineLog('courier.log'))).toMatch(/ list=ok projects=2 skipped=none$/);
  });

  it('a project that raises no flag does not raise the machine flag, whatever else failed in it', () => {
    const w = world();
    fill(w, ['alpha', 'beta']);
    w.can('alpha', 'GET_mac_waiting.code', '401');
    w.can('beta', 'GET_mac_waiting.code', '503');
    w.run();
    expect(existsSync(join(w.base, 'flag'))).toBe(false);
  });

  it('a machine flag that is a link is not written through, and the project flag is still written', () => {
    const w = withMessage();
    const outside = join(w.root, 'outside-flag');
    writeFileSync(outside, 'outside\n');
    symlinkSync(outside, join(w.base, 'flag'));
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(readFileSync(outside, 'utf8')).toBe('outside\n');
    expect(lstatSync(join(w.base, 'flag')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(w.spoolOf('alpha'), 'spool', 'flag'), 'utf8')).toBe('waiting\n');
    expect(field(lastLine(projectLog(w, 'alpha')), 'flag')).toBe('1');
  });

  it('a machine base swapped for another folder after the check is not written', () => {
    // alpha alone, so the swap and the machine flag write are in one child and no other child's timing matters
    const w = world(['alpha']);
    fill(w, ['alpha']);
    w.can('alpha', 'GET_mac_waiting.body', WAITING_ONE);
    w.can('alpha', 'GET_mac_messages.body', messages());
    const other = join(w.root, 'other-base');
    mkdirSync(other);
    // the swap happens as the project's first keychain call is answered, after the machine folder was checked
    writeFileSync(
      join(w.canned, 'hook_security.sh'),
      `[ -e '${join(w.root, 'swapped')}' ] || { mv '${w.base}' '${w.base}.moved' && ln -s '${other}' '${w.base}' && : > '${join(w.root, 'swapped')}'; }\n`,
    );
    w.run();
    expect(existsSync(join(w.root, 'swapped'))).toBe(true);
    expect(readdirSync(other)).toEqual([]);
    expect(existsSync(join(`${w.base}.moved`, 'flag'))).toBe(false);
    // the project's own flag is still written
    expect(readFileSync(join(w.spoolOf('alpha'), 'spool', 'flag'), 'utf8')).toBe('waiting\n');
  });
});

describe('the parent decides on the machine flag from the statuses and the project flags', { timeout: 120_000 }, () => {
  // `flags_mark` records each listed project's own flag mtime (0 when there is none, or it is not a plain file) before the children start;
  // `flags_changed` says a project flag is newer than its mark; `machine_flag_due <status>...` says the machine flag is to be written: a child
  // ended with 70, or a project flag changed, whatever the statuses. Each runs here by sourcing the courier copy.
  const decide = (w: ListWorld, lines: string[]): string => {
    const code = [
      `source '${w.copy}'`,
      `typeset -ga L_IDS=(alpha beta)`,
      `typeset -gA L_SPOOL=(alpha '${w.spoolOf('alpha')}' beta '${w.spoolOf('beta')}')`,
      ...lines,
    ].join('\n');
    const s = spawnSync('/usr/bin/env', ['-i', `PATH=${w.path}:/usr/bin:/bin`, `HOME=${w.home}`, '/bin/zsh', '-f', '-c', code], { cwd: w.root, encoding: 'utf8', timeout: 60_000 });
    return `${s.stdout.trim()}${s.stderr === '' ? '' : `\n[stderr] ${s.stderr.trim()}`}`;
  };
  const flagOf = (w: ListWorld, id: string) => join(w.spoolOf(id), 'spool', 'flag');
  const long = new Date('2001-01-01T00:00:00Z');

  it('(i) no change: no write', () => {
    const w = world();
    writeFileSync(flagOf(w, 'alpha'), 'waiting\n');
    const out = decide(w, ['flags_mark', 'flags_changed && print changed || print same', 'machine_flag_due 0 0 && print due || print none']);
    expect(out).toBe('same\nnone');
  });

  it('(ii) a flag made after the mark is a change', () => {
    const w = world();
    const out = decide(w, ['flags_mark', `print -r -- waiting > '${flagOf(w, 'beta')}'`, 'flags_changed && print changed || print same']);
    expect(out).toBe('changed');
  });

  it('(iii) a flag rewritten newer is a change', () => {
    const w = world();
    writeFileSync(flagOf(w, 'alpha'), 'waiting\n');
    utimesSync(flagOf(w, 'alpha'), long, long);
    const out = decide(w, ['flags_mark', `print -r -- waiting > '${flagOf(w, 'alpha')}'`, 'flags_changed && print changed || print same']);
    expect(out).toBe('changed');
  });

  it('a flag that is a link counts as no flag, before and after', () => {
    const w = world();
    const real = join(w.root, 'real-flag');
    writeFileSync(real, 'waiting\n');
    symlinkSync(real, flagOf(w, 'alpha'));
    expect(decide(w, ['flags_mark', 'flags_changed && print changed || print same'])).toBe('same');
  });

  it.each([
    ['one child raised (0, 70) and nothing changed', '0 70', false, 'due'],
    ['a failure status (0, 1) with a changed flag', '0 1', true, 'due'],
    ['a child killed (137) with a changed flag', '137', true, 'due'],
    ['a status above 128 alone, nothing changed', '137', false, 'none'],
    ['no child raised and nothing changed (0, 0)', '0 0', false, 'none'],
  ])('(iv) the decision: %s', (_name, statuses, changed, want) => {
    const w = world();
    const out = decide(w, [
      'flags_mark',
      ...(changed ? [`print -r -- waiting > '${flagOf(w, 'beta')}'`] : []),
      `machine_flag_due ${statuses} && print due || print none`,
    ]);
    expect(out).toBe(want);
  });
});

describe('a call whose prefix is out of shape sends nothing', { timeout: 120_000 }, () => {
  /** Sources the courier copy and makes one `call` with the given prefix; gives back the status it ends with. */
  const callWith = (w: ListWorld, prefix: string): string => {
    const code = [
      `source '${w.copy}'`,
      'S_HOST=alpha.example.test CFG=x',
      `OUT='${join(w.root, 'one-call.out')}'`,
      `MAC_PFX='${prefix}'`,
      "call GET waiting ''",
      'print -r -- $CODE',
    ].join('\n');
    const s = spawnSync('/usr/bin/env', ['-i', `PATH=${w.path}:/usr/bin:/bin`, `HOME=${w.home}`, '/bin/zsh', '-f', '-c', code], { cwd: w.root, encoding: 'utf8', timeout: 60_000 });
    return s.stdout.trim();
  };

  it('only the empty prefix or p/<id>/ with a list id goes out', () => {
    const w = world(['alpha']);
    for (const bad of ['p/../x/', 'p/alpha', 'p//', 'p/Alpha/', 'x/alpha/', 'p/alpha/../', 'p/alpha/x/', `p/${'a'.repeat(21)}/`, ' p/alpha/', 'p/al pha/']) {
      expect(callWith(w, bad)).toBe('000');
    }
    expect(w.calls()).toEqual([]);
    expect(callWith(w, 'p/alpha/')).toBe('200');
    expect(w.calls()).toEqual(['alpha.example.test GET p/alpha/waiting']);
  });
});

describe('the parent writes the machine flag while other children still run', { timeout: 120_000 }, () => {
  it("alpha's flag reaches the machine flag within about two seconds while beta is still held, and that one change is written once", () => {
    const w = world();
    fill(w, ['alpha', 'beta']);
    w.can('alpha', 'GET_mac_waiting.body', WAITING_ONE);
    w.can('alpha', 'GET_mac_messages.body', messages());
    // Beta's waiting call is held: it waits for alpha's own flag, then counts tenths of a second until the machine flag is there (50 when it never
    // came). When it came, the hook marks it `seen`: a later write of the same change, by a tick or by the end of the run, would put `waiting` back.
    const probe = join(w.root, 'tenths-until-machine-flag');
    const machine = join(w.base, 'flag');
    w.can(
      'beta',
      'hook_GET_mac_waiting.sh',
      `i=0; while [ ! -e '${join(w.spoolOf('alpha'), 'spool', 'flag')}' ] && [ $i -lt 200 ]; do sleep 0.1; i=$((i+1)); done\n` +
        `j=0; while [ ! -e '${machine}' ] && [ $j -lt 50 ]; do sleep 0.1; j=$((j+1)); done\n` +
        `echo $j >> '${probe}'\n` +
        `[ ! -e '${machine}' ] || printf 'seen\\n' > '${machine}'\n` +
        'sleep 2\n',
    );
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    const tenths = readFileSync(probe, 'utf8').trim().split('\n');
    expect(tenths).toHaveLength(1);
    expect(Number(tenths[0])).toBeLessThanOrEqual(25);
    expect(readFileSync(machine, 'utf8')).toBe('seen\n');
    expect(existsSync(join(w.spoolOf('beta'), 'spool', 'flag'))).toBe(false);
  });

  /** Sources the courier copy, counts every call of `machine_flag`, and stubs `run_project` with the given body for each id; runs `run_list`. */
  const counted = (w: ListWorld, bodies: Record<string, string[]>) => {
    const count = join(w.root, 'machine-flag-calls');
    const code = [
      `source '${w.copy}'`,
      `read_settings '${w.settingsFile}' || exit 3`,
      `eval "machine_flag_real() { \${functions[machine_flag]} }"`,
      `machine_flag() { print -r -- parent >> '${count}'; machine_flag_real }`,
      'run_project() {',
      '  unsetopt err_return',
      '  local -i i=0',
      '  dir_ok $S_BASE . && dir_ok $S_BASE/spool spool && dir_ok $S_BASE/state state || return 0',
      '  cd -P -- $S_BASE || return 0',
      '  BASE_P=$PWD',
      '  case $LIST_ID in',
      ...Object.entries(bodies).flatMap(([id, body]) => [`    ${id})`, ...body.map((l) => `      ${l}`), '      ;;']),
      '  esac',
      '  return 0',
      '}',
      'RUN_START=$EPOCHREALTIME',
      'run_list',
    ].join('\n');
    const s = spawnSync('/usr/bin/env', ['-i', `PATH=${w.path}:/usr/bin:/bin`, `HOME=${w.home}`, '/bin/zsh', '-f', '-c', code], { cwd: w.root, encoding: 'utf8', timeout: 60_000 });
    return { ...s, calls: existsSync(count) ? readFileSync(count, 'utf8').split('\n').filter((l) => l !== '') : [] };
  };
  // beta waits up to five seconds for the machine flag and records the tenths it waited (50 when it never came)
  const betaWaits = (w: ListWorld): string[] => [
    `while [[ ! -e $M_P/flag ]] && (( i < 50 )); do zselect -t 10; (( ++i )); done`,
    `print -r -- $i > '${join(w.root, 'beta-waited')}'`,
  ];
  const betaWaited = (w: ListWorld) => Number(readFileSync(join(w.root, 'beta-waited'), 'utf8').trim());

  it('one change gives exactly one write by the parent, before the children end', () => {
    const w = world();
    const r = counted(w, { alpha: [`flag_ids tap ${MSG}`], beta: [...betaWaits(w), 'zselect -t 300'] });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(betaWaited(w)).toBeLessThanOrEqual(25);
    expect(r.calls).toEqual(['parent']);
    expect(readFileSync(join(w.base, 'flag'), 'utf8')).toBe('waiting\n');
  });

  it('a later change of another project writes again, once', () => {
    const w = world();
    const r = counted(w, { alpha: [`flag_ids tap ${MSG}`], beta: [...betaWaits(w), 'zselect -t 120', `flag_ids tap ${MSG}`, 'zselect -t 300'] });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(betaWaited(w)).toBeLessThanOrEqual(25);
    expect(r.calls).toEqual(['parent', 'parent']);
  });
});

describe('two spools that are one folder are both skipped', { timeout: 120_000 }, () => {
  it('spools differing only in letter case are overlap, and nothing is written in the folder', () => {
    const w = listWorld({ stops: 'lifted', lines: (p) => listLines(p, [{ id: 'alpha' }, { id: 'beta', spool: `${p.home}/ALPHA-SPOOL` }]) });
    fill(w, ['alpha']);
    // the readers are untouched: the list still reads as two projects that run
    expect(w.check().lines).toEqual(['run alpha', 'run beta']);
    const before = tree(w.spoolOf('alpha'));
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(lastLine(w.machineLog('courier.log'))).toMatch(/^\S+ uid=\d+ list=ok projects=0 skipped=alpha:overlap,beta:overlap$/);
    expect(w.calls()).toEqual([]);
    expect(tree(w.spoolOf('alpha'))).toEqual(before);
  });

  it("a spool reached through a linked middle folder into another project's spool is overlap, and nothing is written in the other's folders", () => {
    const w = listWorld({ stops: 'lifted', lines: (p) => listLines(p, [{ id: 'alpha' }, { id: 'beta', spool: `${p.home}/via/beta` }]) });
    rmSync(join(w.home, 'via'), { recursive: true, force: true });
    symlinkSync(w.spoolOf('alpha'), join(w.home, 'via'));
    fill(w, ['alpha']);
    expect(w.check().lines).toEqual(['run alpha', 'run beta']);
    const before = tree(w.spoolOf('alpha'));
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(lastLine(w.machineLog('courier.log'))).toMatch(/^\S+ uid=\d+ list=ok projects=0 skipped=alpha:overlap,beta:overlap$/);
    expect(w.calls()).toEqual([]);
    expect(tree(w.spoolOf('alpha'))).toEqual(before);
    expect(existsSync(join(w.spoolOf('alpha'), 'beta'))).toBe(false);
  });
});

describe('the single form is today\'s', { timeout: 120_000 }, () => {
  it('calls no prefix and no suffixed key', () => {
    const logName = 'security.log';
    const w = stage1World({
      stops: 'lifted',
      fakes: { security: `#!/bin/sh\nprintf '%s\\n' "$*" >> "$HOME/${logName}"\n${fakeSecurity('/nonexistent').replace('#!/bin/sh\n', '')}` },
    });
    w.display(exampleDisplay);
    w.outbox('1700000000002-0123abcd-reply.json', '{"item":"q-1","text":"hello"}');
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['PUT display', 'POST replies', 'GET waiting']);
    for (const a of w.calls()) expect(a).not.toContain('/mac/p/');
    for (const a of w.calls()) expect(a).toContain('https://dashboard.example.test/mac/');
    const asked = readFileSync(join(w.home, logName), 'utf8').split('\n').filter((l) => l !== '').map((l) => /-s (\S+) /.exec(l)?.[1]);
    expect(asked).toEqual(['wideawake-mac-id', 'wideawake-mac-secret']);
    expect(w.field('key')).toBe('ok');
  });
});
