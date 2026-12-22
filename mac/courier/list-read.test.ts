import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMachineList } from '../../machine/list.ts';
import { listFixtures, listWorld } from './list-world.ts';
import type { ListFixture } from './list-world.ts';
import { runZsh } from './harness.ts';

// The list-form settings and the machine list, read by the courier and by the wake through `--check-list <settings file>`:
// one line a dashboard project, `run <id>` or `skip <id> <reason>`, or `refused settings` or `refused list`.

const courierText = readFileSync(join(import.meta.dirname, 'courier'), 'utf8');
const wakeText = readFileSync(join(import.meta.dirname, 'wake'), 'utf8');

const worldFor = (fx: ListFixture) => listWorld({ lines: fx.lines, base: fx.base, file: fx.file });

describe('the list-form settings and the machine list', () => {
  it('the single form is refused by --check-list as not a list', () => {
    const w = listWorld({
      settings: (p) => [`uid=${process.getuid!()}`, `user=${p.user}`, `home=${p.home}`, `base=${p.base}`, 'host=dashboard.example.test', `claude=${p.home}/.local/bin/claude`],
    });
    for (const r of [w.check(), w.checkWake()]) expect(r).toMatchObject({ code: 1, out: 'refused list\n', err: '' });
  });

  it.each(listFixtures.filter((f) => f.group === 'accepted'))('reads and runs: $name', (fx) => {
    const w = worldFor(fx);
    for (const r of [w.check(), w.checkWake()]) {
      expect(r.lines).toEqual(fx.scripts);
      expect(r).toMatchObject({ code: 0, err: '' });
    }
  });

  it('two projects run in list order', () => {
    const w = listWorld({ projects: [{ id: 'beta' }, { id: 'alpha' }] });
    for (const r of [w.check(), w.checkWake()]) expect(r).toMatchObject({ code: 0, out: 'run beta\nrun alpha\n', err: '' });
  });

  it('a list form with heavy=on is read as the list form', () => {
    const w = listWorld({ projects: [{ id: 'alpha' }], heavy: true });
    for (const r of [w.check(), w.checkWake()]) expect(r).toMatchObject({ code: 0, out: 'run alpha\n', err: '' });
    expect(runZsh(w.copy, ['--check-settings', w.settingsFile], { path: w.path, home: w.home, cwd: w.root })).toMatchObject({ code: 0, out: 'ok\n', err: '' });
  });

  it.each(listFixtures.filter((f) => f.group === 'whole'))('whole-list refusal: $name', (fx) => {
    const w = worldFor(fx);
    for (const r of [w.check(), w.checkWake()]) expect(r).toMatchObject({ code: 1, out: 'refused list\n', err: '' });
  });

  describe('settings refusals', () => {
    const six = (p: { home: string; base: string; user: string }) => [`uid=${process.getuid!()}`, `user=${p.user}`, `home=${p.home}`, `base=${p.base}`];
    const claude = (p: { home: string }) => `claude=${p.home}/.local/bin/claude`;
    const cases: [string, (p: { home: string; base: string; user: string }, list: string) => string[]][] = [
      ['the single form plus list=', (p, list) => [...six(p), 'host=dashboard.example.test', claude(p), `list=${list}`]],
      ['the list form plus host=', (p, list) => [...six(p), claude(p), `list=${list}`, 'host=dashboard.example.test']],
      ['the list form with no claude line', (p, list) => [...six(p), `list=${list}`]],
      ['the list form with a repeated list line', (p, list) => [...six(p), claude(p), `list=${list}`, `list=${list}`]],
      ['list= relative', (p) => [...six(p), claude(p), 'list=etc/machine']],
      ['list= with a .. segment', (p, list) => [...six(p), claude(p), `list=${list.replace('/etc/', '/etc/../etc/')}`]],
      ['list= with a trailing slash', (p, list) => [...six(p), claude(p), `list=${list}/`]],
      ['list= with a space', (p, list) => [...six(p), claude(p), `list=${list} x`]],
      ['list= empty', (p) => [...six(p), claude(p), 'list=']],
      ['the list form plus an unknown line', (p, list) => [...six(p), claude(p), `list=${list}`, 'extra=1']],
    ];
    it.each(cases)('%s', (_name, lines) => {
      const w = listWorld({ projects: [{ id: 'alpha' }], settings: (p, list) => lines(p, list) });
      for (const r of [w.check(), w.checkWake()]) expect(r).toMatchObject({ code: 1, out: 'refused settings\n', err: '' });
    });

    it('a settings file that is not there is refused as settings', () => {
      const w = listWorld({ projects: [{ id: 'alpha' }] });
      expect(w.check(w.listFile.replace('machine', 'missing'))).toMatchObject({ code: 1, out: 'refused settings\n' });
      expect(w.checkWake(w.listFile.replace('machine', 'missing'))).toMatchObject({ code: 1, out: 'refused settings\n' });
    });
  });

  it.each(listFixtures.filter((f) => f.group === 'skip'))('skips: $name', (fx) => {
    const w = worldFor(fx);
    for (const r of [w.check(), w.checkWake()]) {
      expect(r.lines).toEqual(fx.scripts);
      expect(r).toMatchObject({ code: 0, err: '' });
    }
  });

  it('--check-list takes exactly one settings file', () => {
    const w = listWorld({ projects: [{ id: 'alpha' }] });
    for (const copy of [w.copy, w.wakeCopy]) {
      expect(runZsh(copy, ['--check-list'], { path: w.path, home: w.home, cwd: w.root })).toMatchObject({ code: 2, out: '' });
      expect(runZsh(copy, ['--check-list', w.settingsFile, 'x'], { path: w.path, home: w.home, cwd: w.root })).toMatchObject({ code: 2, out: '' });
    }
  });

  it('the single form is still ok by --check-settings', () => {
    const w = listWorld({
      settings: (p) => [`uid=${process.getuid!()}`, `user=${p.user}`, `home=${p.home}`, `base=${p.base}`, 'host=dashboard.example.test', `claude=${p.home}/.local/bin/claude`],
    });
    expect(runZsh(w.copy, ['--check-settings', w.settingsFile], { path: w.path, home: w.home, cwd: w.root })).toMatchObject({ code: 0, out: 'ok\n', err: '' });
  });

  it('the two scripts read alike: read_settings and read_list are the same text in both', () => {
    const fn = (text: string, name: string) => new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}\\n`, 'm').exec(text)?.[0];
    for (const name of ['read_settings', 'read_list']) {
      const a = fn(courierText, name);
      const b = fn(wakeText, name);
      expect(a, `${name} in the courier`).toBeDefined();
      expect(b, `${name} in the wake`).toBeDefined();
      expect(b).toBe(a);
    }
  });
});

describe('the readers do not depend on the locale', () => {
  it.each(listFixtures)('$name', (fx) => {
    const w = worldFor(fx);
    const runs = [
      w.check(w.settingsFile, { LC_ALL: 'en_US.UTF-8' }),
      w.check(w.settingsFile, { LC_ALL: 'C' }),
      w.checkWake(w.wakeSettingsFile, { LC_ALL: 'en_US.UTF-8' }),
      w.checkWake(w.wakeSettingsFile, { LC_ALL: 'C' }),
    ];
    for (const r of runs) expect(r.lines).toEqual(fx.scripts);
  });
});

describe('the scripts and the home base agree', () => {
  it('the table names each deliberate disagreement with a reason, and every other fixture has none', () => {
    for (const fx of listFixtures) {
      if (fx.strict !== undefined) expect(fx.strict.length, fx.name).toBeGreaterThan(5);
    }
    expect(new Set(listFixtures.map((f) => f.name)).size).toBe(listFixtures.length);
  });

  it.each(listFixtures)('$name', (fx) => {
    const w = worldFor(fx);
    const parsed = parseMachineList(w.listText);
    const homeAccepts = 'list' in parsed && parsed.problems.length === 0;
    expect(homeAccepts ? 'accept' : 'refuse', 'what the home base says').toBe(fx.home);
    const dashboard = homeAccepts && 'list' in parsed ? parsed.list.projects.filter((p) => p.spool !== undefined || p.site !== undefined) : [];

    const courier = w.check();
    const wake = w.checkWake();
    const dumpCourier = w.dump('courier');
    const dumpWake = w.dump('wake');
    // the two scripts always say the same
    expect(wake.lines).toEqual(courier.lines);
    expect(dumpWake.lines).toEqual(dumpCourier.lines);
    expect(courier.lines).toEqual(fx.scripts);

    const agree = homeAccepts ? dashboard.map((p) => `run ${p.id}`) : ['refused list'];
    if (fx.strict === undefined) {
      // no named reason: the scripts say what the home base says, project by project, spool and site included
      expect(courier.lines).toEqual(agree);
      const same = homeAccepts ? dashboard.map((p) => `run ${p.id} ${p.spool} ${p.site}`) : ['refused list'];
      expect(dumpCourier.lines).toEqual(same);
    } else {
      // a named reason is a real disagreement, so a stale reason fails
      expect(courier.lines, `${fx.name}: the reason "${fx.strict}" names a disagreement that is gone`).not.toEqual(agree);
    }
  });
});
