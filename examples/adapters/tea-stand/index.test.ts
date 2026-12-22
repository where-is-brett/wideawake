import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateDisplay } from '../../../format/display.ts';
import type { Usage } from '../../../format/display.ts';
import { checkHeavyActions } from '../../../mac/registry.ts';
import type { AdapterModule } from '../../../mac/registry.ts';
import * as adapter from './index.ts';
import { mapStatus } from './map.ts';

const fixtureText = readFileSync(join(import.meta.dirname, 'fixtures', 'status.json'), 'utf8');
const NOW = new Date('2026-12-02T09:00:00Z');
const COMMIT = 'a'.repeat(40);

// The module, assigned to the shape the registry loads: a missing or wrongly typed export fails to compile.
const typed: AdapterModule = adapter;

const questionsOf = (text: string): string[] => [...text.matchAll(/"question": "([^"]*)"/g)].map((m) => m[1]!);

const git = (repo: string, ...args: string[]) =>
  execFileSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...args], {
    env: { PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
  });

function makeRepo(committed: string, working?: string): string {
  const repo = mkdtempSync(join(tmpdir(), 'tea-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  mkdirSync(join(repo, 'docs', 'product'), { recursive: true });
  writeFileSync(join(repo, 'docs', 'product', 'status.json'), committed);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'status');
  if (working !== undefined) writeFileSync(join(repo, 'docs', 'product', 'status.json'), working);
  return repo;
}

const emptyNews = { snapshot: null, lines: [] as { group: string; day: string; text: string }[] };
const projectsDir = () => mkdtempSync(join(tmpdir(), 'tea-projects-'));
const run = (repo: string, over: { news?: typeof emptyNews; allowance?: Usage['allowance']; projectsDir?: string } = {}) =>
  typed.build({ repo, now: NOW, news: (over.news ?? emptyNews) as never, allowance: over.allowance ?? null, projectsDir: over.projectsDir ?? projectsDir() });

describe('the example adapter: the fixture', () => {
  it('holds at least two questions, and the neutral keys', () => {
    expect(questionsOf(fixtureText).length).toBeGreaterThanOrEqual(2);
    const keys = [...fixtureText.matchAll(/"([^"]+)":/g)].map((m) => m[1]!);
    for (const k of ['areas', 'items', 'questions', 'asked', 'answer']) expect(keys).toContain(k);
  });
});

describe('the example adapter: build', () => {
  it('gives a format 2 display that passes validateDisplay, with the fixture questions as items', () => {
    const { display } = run(makeRepo(fixtureText));
    expect(display.format).toBe(2);
    const checked = validateDisplay(JSON.parse(JSON.stringify(display)));
    expect(checked.ok).toBe(true);
    const asked = display.items.map((i) => i.fields.find((f) => f.name === 'question')!.text);
    expect(asked).toEqual(questionsOf(fixtureText));
    expect(display.project.id).toBe('tea-stand');
    expect(display.built.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it('says "the lead" for the coordinator, and answerAt is a record then a question id Q1, Q2, ...', () => {
    const { display } = run(makeRepo(fixtureText));
    expect(display.vocab.coordinator).toBe('the lead');
    display.items.forEach((item, i) => {
      expect(item.answerAt).toMatch(/^\S+ Q\d+$/);
      expect(item.answerAt.endsWith(` Q${i + 1}`)).toBe(true);
    });
  });

  it('reads the main branch, not the working tree', () => {
    const other = fixtureText.replace(/"question": "[^"]*"/, '"question": "Working tree only"');
    const { display } = run(makeRepo(fixtureText, other));
    expect(JSON.stringify(display)).not.toContain('Working tree only');
    expect(JSON.stringify(display)).toContain(questionsOf(fixtureText)[0]!);
  });

  it('puts news for an unknown group in the loose group', () => {
    const news = { snapshot: null, lines: [{ group: 'no-such-group', day: '2026-12-01', text: 'Odd line.' }] };
    const { display } = run(makeRepo(fixtureText), { news });
    const loose = display.groups.find((g) => g.id === 'loose');
    expect(loose).toBeDefined();
    expect(loose!.news.map((n) => n.text)).toContain('Odd line.');
    expect(validateDisplay(JSON.parse(JSON.stringify(display))).ok).toBe(true);
  });

  it('gives usage null when the projects folder cannot be read', () => {
    const notADir = join(projectsDir(), 'file');
    writeFileSync(notADir, 'x');
    expect(run(makeRepo(fixtureText), { projectsDir: notADir }).display.usage).toBeNull();
  });

  it('carries the allowance in usage, with its own time', () => {
    const allowance = { usedPercent: 42, at: '2026-12-02T08:00:00.000Z' };
    const { display } = run(makeRepo(fixtureText), { allowance });
    expect(display.usage).not.toBeNull();
    expect(display.usage!.allowance).toEqual(allowance);
  });

  it('is the same twice for the same input', () => {
    const repo = makeRepo(fixtureText);
    const dir = projectsDir();
    expect(run(repo, { projectsDir: dir })).toEqual(run(repo, { projectsDir: dir }));
  });
});

describe('the example adapter: mapStatus', () => {
  const record = JSON.parse(fixtureText);

  it('maps in format 2 with a 40-character commit, and in format 1 with a short one', () => {
    const v2 = mapStatus(record, { commit: COMMIT, at: '2026-12-02T09:30:00Z' }, 2);
    expect(v2.format).toBe(2);
    expect(validateDisplay(JSON.parse(JSON.stringify(v2))).ok).toBe(true);
    const v1 = mapStatus(record, { commit: 'abc1234', at: '2026-12-02T09:30:00Z' }, 1);
    expect(v1.format).toBe(1);
    expect(validateDisplay(JSON.parse(JSON.stringify(v1))).ok).toBe(true);
  });

  it('gives answerAt as "<record> Q<n>" and the coordinator as "the lead"', () => {
    const d = mapStatus(record, { commit: COMMIT, at: '2026-12-02T09:30:00Z' }, 2);
    expect(d.items[0]!.answerAt).toMatch(/^\S+ Q1$/);
    expect(d.vocab.coordinator).toBe('the lead');
  });
});

describe('the example adapter: its constants', () => {
  it('declares no heavy actions, and they pass the check', () => {
    expect(typed.HEAVY_ACTIONS).toEqual([]);
    expect(checkHeavyActions(typed.HEAVY_ACTIONS)).toEqual([]);
    expect(typed.heavyOn()).toBe(false);
    expect(typed.MARKER_FOLDERS).toEqual([]);
  });

  it('has the made-up spool, repository and zone', () => {
    expect(typed.SPOOL).toBe(join(homedir(), 'wideawake-example', 'spool'));
    expect(typed.defaultRepo).toBe('/Users/someone/tea-stand');
    expect(typed.timeZone).toBe('UTC');
  });

  it('has made-up heavy functions that approve nothing', async () => {
    const repo = makeRepo(fixtureText);
    expect(await typed.heavy({ repo, now: NOW })).toEqual({ entries: [], leaveOut: new Set() });
    expect(typed.heavyGroup('x', {})).toBeNull();
    expect(await typed.heavyText('x', {}, repo)).toBeNull();
    expect(await typed.heavyPins(repo, 'x')).toBeNull();
  });
});
