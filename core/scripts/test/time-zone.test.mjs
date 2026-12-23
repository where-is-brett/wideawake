// The project's time zone: one the runtime does not know never reaches main, one already there can
// be corrected, and with none set a date that is today somewhere on Earth is the landing day. Made-up
// names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';
import * as gate from '../lib/gate.mjs';
import * as landing from '../lib/landing.mjs';
import { overlay } from '../lib/tree.mjs';
import { CARRIED_YAML, RULE_BLOCK } from './words-fixture.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { readProject } from '../lib/project.mjs';
import {
  makeRepo, pieceRepo, prdBranchRepo, write, sh, head, porcelain, lockDir, refuses, succeeds, landYaml, brief, turn, stream, row, mkTmp, BRIEF, PRD,
} from './land-kit.mjs';
import { initAnswers, kitGit, projectRepo, tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { DEV_TOOLS } from './dev-tools.mjs';

const CLOCK = path.join(path.dirname(fileURLToPath(import.meta.url)), 'land-clock.mjs');
const YAML = 'wideawake.yaml';
const BAD = 'Europe/Pariss';
const unknown = (zone) => `time_zone "${zone}" in the project file is not a time zone this runtime knows; one it knows is Europe/Paris`;
const LINE = `land: refused: ${unknown(BAD)}`;
const FIRST = `${LINE}: land its correction with land pages first`;
const out = (r) => (r.stdout + r.stderr).trim();

const zoned = (zone) => (zone === null ? landYaml() : `${landYaml()}time_zone: ${zone}\n`);
// The question that asks to change the project file, open on main and then answered and closed.
const asks = (answer, state = 'open') => brief({ state, turns: [turn(1, { needs: 'Marlo', answer, protectedPaths: [YAML] })] });
const said = (date) => `Marlo, "set it", ${date}`;
const words = (date) => `Set the zone\n\nPrincipal-words: order-form#T1: "set it" (${date})`;
const zoneRepo = (zone) => makeRepo({ yaml: zone === null ? {} : { extra: `time_zone: ${zone}` }, extra: { [BRIEF]: asks('') } });
const change = (dir, zone, date = '2026-11-22') => write(dir, { [YAML]: zoned(zone), [BRIEF]: asks(said(date), 'closed') });

const landAt = (dir, iso, ...args) => spawnSync('node', [CLOCK, iso, ...args], { cwd: dir, encoding: 'utf8', env: cleanEnvCarryingNothing() });
const lands = (r) => assert.equal(r.status, 0, out(r));
const refusedAs = (r, line) => {
  assert.equal(r.status, 1, out(r));
  assert.equal(out(r), line);
};

// ---- a zone the runtime does not know ----

test('zone 1: land pages that puts an unknown zone on main is refused', () => {
  const dir = zoneRepo(null);
  change(dir, BAD);
  assert.equal(out(refuses(dir, ['pages', '-m', words('2026-11-22')], {})), LINE);
});

test('zone 1: land piece whose branch brings an unknown zone is refused and nothing moves', () => {
  const dir = pieceRepo({ files: { [YAML]: zoned(BAD) } });
  assert.equal(out(refuses(dir, ['piece', 'order-form'], {})), LINE);
});

test('zone 1: land install with an unknown zone in the project file is refused', () => {
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, '0.1.0');
  const from = wideawakeRepo([{ version: '0.1.0', hash: copy.hash }]);
  const repo = projectRepo({});
  const env = { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: tmp, ...DEV_TOOLS };
  const init = spawnSync(process.execPath, [path.join(copy.dir, 'core', 'scripts', 'init.mjs'), ...initAnswers({})], { cwd: repo, env, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  const yaml = `${fs.readFileSync(path.join(repo, YAML), 'utf8')}time_zone: ${BAD}\n`;
  const page = placeRuleBlock(fs.readFileSync(path.join(repo, 'CLAUDE.md'), 'utf8'), readProject(yaml, YAML).value).value;
  write(repo, { [YAML]: yaml, 'CLAUDE.md': page });
  kitGit(repo, 'commit', '-q', '-a', '--amend', '--no-edit');
  const file = path.join(tmp, 'message.txt');
  fs.writeFileSync(file, `Install Wideawake 0.1.0\n\n${yaml}\nPrincipal-words: "install it" (2026-12-01)\n`);
  const entry = path.join(copy.dir, 'core', 'scripts', 'test', 'land-at.mjs');
  const r = spawnSync(process.execPath, [entry, '2026-12-01', 'install', '--from', from, '-F', file], { cwd: repo, env, encoding: 'utf8' });
  refusedAs(r, LINE);
});

for (const [name, zone] of [['set to another zone', 'Pacific/Kiritimati'], ['removed', null]]) {
  test(`zone 1: an unknown zone on main is corrected by land pages, the key ${name}`, () => {
    const dir = zoneRepo(BAD);
    change(dir, zone);
    succeeds(dir, ['pages', '-m', words('2026-11-22')], {});
    assert.equal(sh(dir, 'show', `HEAD:${YAML}`), zoned(zone));
  });
}

test('zone 1: the correction\'s answer date is judged in the new zone', () => {
  const at = '2026-12-01T10:30:00Z';
  const there = zoneRepo(BAD);
  change(there, 'Pacific/Kiritimati', '2026-12-02');
  lands(landAt(there, at, 'pages', '-m', words('2026-12-02')));
  const here = zoneRepo(BAD);
  change(here, 'Europe/Paris', '2026-12-02');
  refusedAs(
    landAt(here, at, 'pages', '-m', words('2026-12-02')),
    'land: refused: the Principal-words trailer order-form#T1: "set it" (2026-12-02) is dated after 2026-12-01, the day it lands',
  );
});

test('zone 1: under an unknown zone on main a landing of briefs alone lands, so the question can be put', () => {
  const dir = makeRepo({ yaml: { extra: `time_zone: ${BAD}` } });
  const question = turn(2, { needs: 'Marlo', answer: '', protectedPaths: [YAML] }).replace('2026-11-21', '2026-12-01');
  write(dir, { [BRIEF]: brief({ turns: [turn(1), question] }) });
  succeeds(dir, ['pages', '-m', 'Ask for the zone'], {});
});

test('zone 1: under an unknown zone on main, land pages of anything else is told to correct it first', () => {
  const dir = makeRepo({ yaml: { extra: `time_zone: ${BAD}` } });
  write(dir, { [PRD]: stream({ state: 'Building more. Updated 2026-11-27.' }) });
  assert.equal(out(refuses(dir, ['pages', '-m', 'State'], {})), FIRST);
});

test('zone 1: under an unknown zone on main every other form is told the same', () => {
  const extra = { extra: `time_zone: ${BAD}` };
  const piece = pieceRepo({ repo: { yaml: extra } });
  const prd = prdBranchRepo(null, { yaml: extra });
  for (const [dir, args] of [[piece, ['piece', 'order-form']], [piece, ['design', 'order-form']], [prd, ['prd', 'tea-stand']], [prd, ['outside', 'tidy']], [prd, ['upgrade', '0.2.0', '--from', prd, '-m', 'x']]]) {
    const h = head(dir);
    refusedAs(landAt(dir, '2026-12-01T12:00:00Z', ...args), FIRST);
    assert.equal(head(dir), h);
    assert.equal(porcelain(dir), '');
    assert.equal(fs.existsSync(lockDir(dir)), false);
  }
});

test('zone 1: a correction that names another unknown zone is refused', () => {
  const dir = zoneRepo(BAD);
  change(dir, 'Europe/Londn');
  assert.equal(out(refuses(dir, ['pages', '-m', words('2026-11-22')], {})), `land: refused: ${unknown('Europe/Londn')}`);
});

// ---- any day current on Earth, while no zone is set ----

const NOTHING = { list: () => [], read: () => null };
const tree = (files) => overlay(NOTHING, new Map(Object.entries(files)));
const after = (base, changes) => overlay(base, new Map(Object.entries(changes)));
const datesAt = (iso, zone) => landing.landingDates({ now: new Date(iso) }, zone);
const CLOCKS = [
  // the clock, the dates that land, the dates refused below, the dates refused above
  ['2026-12-01T09:59:00Z', ['2026-11-30', '2026-12-01'], ['2026-11-29'], ['2026-12-02']],
  ['2026-12-01T10:00:00Z', ['2026-11-30', '2026-12-01', '2026-12-02'], ['2026-11-29'], ['2026-12-03']],
  ['2026-12-01T11:59:00Z', ['2026-11-30', '2026-12-01', '2026-12-02'], ['2026-11-29'], ['2026-12-03']],
  ['2026-12-01T12:00:00Z', ['2026-12-01', '2026-12-02'], ['2026-11-30'], ['2026-12-03']],
];
const askedOn = (date, n = 2) => turn(n, { needs: 'Marlo', answer: '' }).replace('2026-11-21', date);
const trail = (date, dates) => {
  const base = tree({ [YAML]: CARRIED_YAML(), [BRIEF]: brief({ turns: [turn(1)] }) });
  return gate.ruleTrail({ before: base, after: after(base, { [BRIEF]: brief({ turns: [turn(1), askedOn(date)] }) }), trailers: [], ...dates });
};
const answered = (date, dates) => {
  const base = tree({ [YAML]: CARRIED_YAML(), [BRIEF]: brief({ turns: [askedOn('2026-11-21', 1)] }) });
  const landed = after(base, { [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: said(date) })] }) });
  const trailers = [{ key: 'Principal-words', value: `order-form#T1: "set it" (${date})` }];
  return gate.ruleWords({ changed: [], modeChanged: [], before: base, after: landed, trailers, ruleBlock: RULE_BLOCK, ...dates });
};
const reDate = (date, side, day) => `refused: ${BRIEF}: T2: Asked ${date} is ${side} ${day}, the day it lands: re-date the question`;
const tooLate = (date, day) => `refused: the Principal-words trailer order-form#T1: "set it" (${date}) is dated after ${day}, the day it lands`;

for (const [iso, good, early, later] of CLOCKS) {
  test(`zone 2: with no zone set at ${iso}, Asked and an answer's date are any day current on Earth`, () => {
    const dates = datesAt(iso);
    assert.equal(dates.day, '2026-12-01');
    for (const d of good) {
      assert.equal(trail(d, dates), null);
      assert.equal(answered(d, dates), null);
    }
    for (const d of early) assert.equal(trail(d, dates), reDate(d, 'before', dates.day));
    for (const d of later) {
      assert.equal(trail(d, dates), reDate(d, 'after', dates.day));
      assert.equal(answered(d, dates), tooLate(d, dates.day));
    }
  });
}

test('zone 2: a named zone, and a day given by the test entry, are one day', () => {
  const one = (day) => ({ day, first: day, last: day });
  assert.deepEqual(datesAt('2026-12-01T10:00:00Z', 'UTC'), one('2026-12-01'));
  assert.deepEqual(datesAt('2026-12-01T14:00:00Z', 'Pacific/Noumea'), one('2026-12-02'));
  assert.deepEqual(landing.landingDates({ today: '2026-12-01', now: new Date('2027-05-05T11:00:00Z') }, undefined), one('2026-12-01'));
});

const askRepo = (extra) => makeRepo({ turns: [turn(1)], ...(extra ? { yaml: { extra } } : {}) });
const ask = (dir, iso, date) => {
  write(dir, { [BRIEF]: brief({ turns: [turn(1), askedOn(date)] }) });
  return landAt(dir, iso, 'pages', '-m', 'Ask');
};
const asked = (date, side, day) => `land: ${reDate(date, side, day)}`;

test('zone 2, landing: the edges of Asked with no zone set', () => {
  lands(ask(askRepo(), '2026-12-01T09:59:00Z', '2026-11-30'));
  refusedAs(ask(askRepo(), '2026-12-01T09:59:00Z', '2026-12-02'), asked('2026-12-02', 'after', '2026-12-01'));
  lands(ask(askRepo(), '2026-12-01T10:00:00Z', '2026-12-02'));
  lands(ask(askRepo(), '2026-12-01T11:59:00Z', '2026-11-30'));
  refusedAs(ask(askRepo(), '2026-12-01T12:00:00Z', '2026-11-30'), asked('2026-11-30', 'before', '2026-12-01'));
});

test('zone 2, landing: with a zone set, UTC included, the day is exact', () => {
  const at = '2026-12-01T10:00:00Z';
  refusedAs(ask(askRepo('time_zone: UTC'), at, '2026-12-02'), asked('2026-12-02', 'after', '2026-12-01'));
  refusedAs(ask(askRepo('time_zone: UTC'), at, '2026-11-30'), asked('2026-11-30', 'before', '2026-12-01'));
  const eastern = '2026-12-01T14:00:00Z';
  refusedAs(ask(askRepo('time_zone: Pacific/Noumea'), eastern, '2026-12-01'), asked('2026-12-01', 'before', '2026-12-02'));
  lands(ask(askRepo('time_zone: Pacific/Noumea'), eastern, '2026-12-02'));
});

test('zone 2, landing: an answer dated at the edge of the day', () => {
  const at = (iso) => {
    const dir = zoneRepo(null);
    write(dir, { [BRIEF]: asks(said('2026-12-02'), 'closed'), [YAML]: `${zoned(null)}# noted\n` });
    return landAt(dir, iso, 'pages', '-m', words('2026-12-02'));
  };
  lands(at('2026-12-01T10:00:00Z'));
  refusedAs(at('2026-12-01T09:59:00Z'), `land: ${tooLate('2026-12-02', '2026-12-01')}`);
});

test('zone 2, landing: a landing that adds the key itself has the range', () => {
  const dir = makeRepo({ rows: [row('order-form'), row('cup-note')], extra: { [BRIEF]: asks('') } });
  change(dir, 'UTC');
  write(dir, { 'docs/product/briefs/cup-note.md': brief({ name: 'cup-note', turns: [askedOn('2026-12-02', 1)] }) });
  lands(landAt(dir, '2026-12-01T10:00:00Z', 'pages', '-m', words('2026-11-22')));
});

// ---- whose zone judges ----

test('zone 2, landing: under an unknown zone on main, a question has the range', () => {
  lands(ask(askRepo(`time_zone: ${BAD}`), '2026-12-01T10:00:00Z', '2026-12-02'));
  refusedAs(ask(askRepo(`time_zone: ${BAD}`), '2026-12-01T12:00:00Z', '2026-11-30'), asked('2026-11-30', 'before', '2026-12-01'));
});

test('zone 2, landing: a correction that removes the key has the range', () => {
  const dir = zoneRepo(BAD);
  change(dir, null, '2026-12-02');
  lands(landAt(dir, '2026-12-01T10:00:00Z', 'pages', '-m', words('2026-12-02')));
  assert.equal(sh(dir, 'show', `HEAD:${YAML}`), zoned(null));
});

for (const [name, to] of [['another', 'Pacific/Kiritimati'], ['none', null]]) {
  test(`zone 2, landing: a change from a known zone to ${name} is judged in the zone on main`, () => {
    const dir = zoneRepo('UTC');
    change(dir, to, '2026-12-02');
    const h = head(dir);
    refusedAs(landAt(dir, '2026-12-01T10:30:00Z', 'pages', '-m', words('2026-12-02')), `land: ${tooLate('2026-12-02', '2026-12-01')}`);
    assert.equal(head(dir), h);
  });
}

test('zone 1: under an unknown zone on main, a brief together with another page is told to correct it first', () => {
  const dir = makeRepo({ yaml: { extra: `time_zone: ${BAD}` } });
  const question = turn(2, { needs: 'Marlo', answer: '', protectedPaths: [YAML] }).replace('2026-11-21', '2026-12-01');
  write(dir, { [BRIEF]: brief({ turns: [turn(1), question] }), [PRD]: stream({ state: 'Building more. Updated 2026-11-27.' }) });
  assert.equal(out(refuses(dir, ['pages', '-m', 'Ask and state'], {})), FIRST);
});
