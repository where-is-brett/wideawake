// For each uncovered env entry, check prints the line to paste
// under hook_scripts_cover:. The line holds the sha256 of the value, never the value. Each row runs check
// in-process on a throwaway repository with made-up data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { run } from '../check.mjs';
import { readProject } from '../lib/project.mjs';
import { shown } from '../lib/check-protected.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { RULE_PAGE } from '../lib/rule-block.mjs';
import { FIXTURE_YAML } from './fixture.mjs';
import { landYaml, makeRepo, write } from './land-kit.mjs';

async function call(argv, opts) {
  const out = [];
  const err = [];
  const o = process.stdout.write;
  const e = process.stderr.write;
  process.stdout.write = (s, ...rest) => (typeof s === 'string' ? (out.push(s), true) : o.call(process.stdout, s, ...rest));
  process.stderr.write = (s, ...rest) => (typeof s === 'string' ? (err.push(s), true) : e.call(process.stderr, s, ...rest));
  let code;
  try {
    code = await run(argv, opts);
  } finally {
    process.stdout.write = o;
    process.stderr.write = e;
  }
  return { code, out: out.join(''), err: err.join('') };
}

const lines = (s) => s.split('\n').filter((l) => l !== '');
const blockPage = (yaml) => placeRuleBlock('intro\n', readProject(landYaml(yaml)).value).value;
const sha = (v) => createHash('sha256').update(v, 'utf8').digest('hex');
const EMPTY_SHA = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function repo({ yaml = {}, extra = {} } = {}) {
  return makeRepo({ yaml, extra: { [RULE_PAGE]: blockPage(yaml), ...extra } });
}

async function checked(dir) {
  const r = await call([], { cwd: dir });
  const all = r.out + r.err;
  for (const p of new Set([dir, fs.realpathSync(dir), os.tmpdir(), fs.realpathSync(os.tmpdir())])) {
    assert.ok(!all.includes(p), `an absolute path in the output: ${all}`);
  }
  assert.ok(!all.includes('Error'), all);
  return { ...r, ls: lines(r.out) };
}

const SET = '.claude/settings.json';
const SETS = (name, value) => `${SET} sets ${name} (value_sha256 ${sha(value)}), which no hook_scripts_cover: line covers`;
const TO_COVER = `information: to cover it, under hook_scripts_cover: file: ${SET} env: `;
const coverYaml = (envText, hex) => ({ extra: `hook_scripts: [${SET}]\nhook_scripts_cover:\n  - file: ${SET}\n    env: ${envText}\n    value_sha256: ${hex}\n` });

// The first run is refused with the sets line and one cover-ready line; the printed pieces are
// pasted under hook_scripts_cover: and the sets line goes. Neither run prints the value.
async function refusedThenPasted(name, value) {
  const dir = repo();
  write(dir, { [SET]: JSON.stringify({ env: { [name]: value } }) });
  const first = await checked(dir);
  assert.equal(first.code, 1, first.out + first.err);
  assert.ok(first.ls.includes(SETS(name, value)), first.out);
  assert.ok(!(first.out + first.err).includes(value), `the value is in the output: ${first.out}${first.err}`);
  const mine = first.ls.filter((l) => l.startsWith('information: to cover it'));
  assert.deepEqual(mine, [`${TO_COVER}"${name}" value_sha256: "${sha(value)}"`], first.out);
  const rest = mine[0].slice(TO_COVER.length);
  const at = rest.indexOf(' value_sha256: ');
  const envText = rest.slice(0, at);
  const hexText = rest.slice(at + ' value_sha256: '.length);
  const yaml = coverYaml(envText, hexText);
  write(dir, { 'wideawake.yaml': landYaml(yaml), [RULE_PAGE]: blockPage(yaml) });
  const second = await checked(dir);
  assert.ok(!second.ls.includes(SETS(name, value)), second.out);
  assert.ok(!second.ls.some((l) => l.includes('which no hook_scripts_cover: line covers')), second.out);
  assert.ok(!(second.out + second.err).includes(value), `the value is in the output: ${second.out}${second.err}`);
  return second;
}

test('an uncovered env entry FLAG is refused with its sets line and the line to paste, the value nowhere', async () => {
  const value = 'zq-flag-value-1';
  const dir = repo();
  write(dir, { [SET]: JSON.stringify({ env: { FLAG: value } }) });
  const r = await checked(dir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(r.ls.includes(SETS('FLAG', value)), r.out);
  assert.ok(r.ls.includes(`${TO_COVER}"FLAG" value_sha256: "${sha(value)}"`), r.out);
  assert.ok(!(r.out + r.err).includes('zq-flag'), r.out + r.err);
});

test('paste-back: the printed env cover line for FLAG covers it, and the whole output holds no value', async () => {
  await refusedThenPasted('FLAG', 'zq-flag-value-1');
});

test('HTTPS_PROXY: the sets line, the line to paste, and the paste covers it; no value in any output', async () => {
  await refusedThenPasted('HTTPS_PROXY', 'zq-proxy.example:8080');
});

test('a hook env: line from a pasted cover shows the hash and not the value', async () => {
  const value = 'zq-flag-value-1';
  const second = await refusedThenPasted('FLAG', value);
  const envLines = second.ls.filter((l) => l.startsWith('hook env: '));
  assert.deepEqual(envLines, [`hook env: FLAG value_sha256 ${sha(value)} (from ${SET})`], second.out);
  assert.ok(!(second.out + second.err).includes(value), second.out + second.err);
});

test('a cover with the right name but the hash of another value does not cover', async () => {
  const dir = repo();
  write(dir, { [SET]: JSON.stringify({ env: { FLAG: 'zq-flag-value-1' } }) });
  const yaml = coverYaml('"FLAG"', `"${sha('zq-flag-value-2')}"`);
  write(dir, { 'wideawake.yaml': landYaml(yaml), [RULE_PAGE]: blockPage(yaml) });
  const r = await checked(dir);
  assert.equal(r.code, 1, r.out + r.err);
  assert.ok(r.ls.includes(SETS('FLAG', 'zq-flag-value-1')), r.out);
  assert.ok(!(r.out + r.err).includes('zq-flag-value'), r.out + r.err);
});

test('an empty-string value is refused with the hash of the empty string and covered by it', async () => {
  const dir = repo();
  write(dir, { [SET]: JSON.stringify({ env: { FLAG: '' } }) });
  const first = await checked(dir);
  assert.equal(first.code, 1, first.out + first.err);
  assert.ok(first.ls.includes(`${SET} sets FLAG (value_sha256 ${EMPTY_SHA}), which no hook_scripts_cover: line covers`), first.out);
  assert.ok(first.ls.includes(`${TO_COVER}"FLAG" value_sha256: "${EMPTY_SHA}"`), first.out);
  const yaml = coverYaml('"FLAG"', `"${EMPTY_SHA}"`);
  write(dir, { 'wideawake.yaml': landYaml(yaml), [RULE_PAGE]: blockPage(yaml) });
  const second = await checked(dir);
  assert.ok(!second.ls.some((l) => l.includes('which no hook_scripts_cover: line covers')), second.out);
});

test('an env name no cover line can carry gets the cannot-carry line, no line to paste, and no value', async () => {
  const name = 'A\u0086B';
  const dir = repo();
  write(dir, { [SET]: JSON.stringify({ env: { [name]: 'zq-carry-value' } }) });
  const r = await call([], { cwd: dir });
  const all = r.out + r.err;
  const ls = lines(r.out);
  assert.equal(r.code, 1, all);
  assert.ok(ls.includes(`information: ${SET} sets ${shown(name)}, and the name or the file holds a character no cover line can carry`), r.out);
  assert.ok(!ls.some((l) => l.startsWith('information: to cover it')), r.out);
  assert.ok(!all.includes('zq-carry'), all);
});

// ---- the project reader's lines for an env cover item ----

const FILE = 'wideawake.yaml';
const NEEDS = 'needs file: with command:, or file: with env: and value_sha256:';
const NOT_HEX = 'value_sha256 is not 64 lowercase hex digits';
const readCover = (items) => readProject(`${FIXTURE_YAML}hook_scripts_cover:\n${items}`, FILE);
const HEX = sha('1');

test('project reader: an env cover item with file, env and a 64-digit lowercase hash is well formed', () => {
  assert.deepEqual(readCover(`  - file: a.json\n    env: K\n    value_sha256: "${HEX}"\n`).problems, []);
});

test('project reader: an uppercase hash and a 63-digit hash are refused, never normalised', () => {
  const line = [`${FILE}: hook_scripts_cover[0]: ${NOT_HEX}`];
  assert.deepEqual(readCover(`  - file: a.json\n    env: K\n    value_sha256: "${HEX.toUpperCase()}"\n`).problems, line);
  assert.deepEqual(readCover(`  - file: a.json\n    env: K\n    value_sha256: "${HEX.slice(1)}"\n`).problems, line);
  assert.deepEqual(readCover(`  - file: a.json\n    env: K\n    value_sha256: "${HEX.slice(0, 63)}g"\n`).problems, line);
});

test('project reader: an env cover item with value: is refused with the NEEDS line', () => {
  const line = [`${FILE}: hook_scripts_cover[0]: ${NEEDS}`];
  assert.deepEqual(readCover('  - file: a.json\n    env: K\n    value: v\n').problems, line);
  assert.deepEqual(readCover(`  - file: a.json\n    env: K\n    value: v\n    value_sha256: "${HEX}"\n`).problems, line);
});

test('project reader: an env item without value_sha256, and a command item with one, are refused', () => {
  const line = [`${FILE}: hook_scripts_cover[0]: ${NEEDS}`];
  assert.deepEqual(readCover('  - file: a.json\n    env: K\n').problems, line);
  assert.deepEqual(readCover(`  - file: a.json\n    command: x\n    value_sha256: "${HEX}"\n`).problems, line);
});

test('project reader: the hash of the empty string is well formed', () => {
  assert.deepEqual(readCover(`  - file: a.json\n    env: K\n    value_sha256: "${EMPTY_SHA}"\n`).problems, []);
});
