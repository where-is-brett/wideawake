import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { overlay } from '../lib/tree.mjs';
import { checkRecords } from '../lib/checks.mjs';
import { readProject } from '../lib/project.mjs';
import { renderTemplate, INIT_KEYS, initFiles, settingsDenials, BLOCK_BEGIN, BLOCK_END, BLOCK_WORD_LIMIT, USER_VERSIONS, pagesFolder, ruleBlock, placeRuleBlock, checkRuleBlock, extractRuleBlock } from '../lib/pages.mjs';
import { countWords } from '../lib/records.mjs';
import { FIXTURE, FIXTURE_YAML, withProject } from './fixture.mjs';
import { findNames } from './names.mjs';

const NOTHING = { list: () => [], read: () => null };
const ANSWERS = {
  stream: 'tea-stand',
  stream_summary: 'Tea, poured and paid for',
  what_it_is: 'A stand that sells tea',
  date: '2026-12-13',
};
// U+2028 and U+2029, written as code points so no invisible character sits in this file.
const LS = `a${String.fromCharCode(0x2028)}b`;
const PS = `a${String.fromCharCode(0x2029)}b`;

test('renderTemplate fills every key and refuses a missing one', () => {
  assert.deepEqual(renderTemplate('a {{x}} b', { x: 'y' }, 't'), { value: 'a y b', problems: [] });
  assert.deepEqual(renderTemplate('{{x}}', {}, 't').problems, ['t: no value for {{x}}']);
  assert.equal(renderTemplate('{{x}}', {}, 't').value, null);
  assert.deepEqual(renderTemplate('a{{x}}b', { x: '' }, 't'), { value: 'ab', problems: [] });
  assert.deepEqual(renderTemplate('a', { x: 'y' }, 't'), { value: 'a', problems: [] });
});

test('renderTemplate refuses a value with a newline or braces', () => {
  for (const bad of ['a\nb', '{{y}}', 'a}}b', LS]) {
    const r = renderTemplate('{{x}}', { x: bad }, 't');
    assert.equal(r.value, null);
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /^t: .*x/);
  }
});

test('the skeleton passes the record checks', () => {
  const r = initFiles(FIXTURE, ANSWERS);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(Object.keys(r.value).sort(), [
    'docs/product/briefs/.gitkeep',
    'docs/product/platform.md',
    'docs/product/streams/tea-stand.md',
  ]);
  assert.equal(r.value['docs/product/briefs/.gitkeep'], '');
  assert.deepEqual(checkRecords(overlay(NOTHING, new Map(Object.entries(withProject(r.value))))), []);
});

test("the skeleton follows the project file's paths", () => {
  const yaml = FIXTURE_YAML.replace('records:\n  top_page: platform.md', 'records:\n  root: records\n  top_page: home.md');
  assert.notEqual(yaml, FIXTURE_YAML);
  const p = readProject(yaml);
  assert.deepEqual(p.problems, []);
  const r = initFiles(p.value, ANSWERS);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(Object.keys(r.value).sort(), [
    'records/briefs/.gitkeep',
    'records/home.md',
    'records/streams/tea-stand.md',
  ]);
  const tree = overlay(NOTHING, new Map(Object.entries({ 'wideawake.yaml': yaml, ...r.value })));
  assert.deepEqual(checkRecords(tree), []);
});

test('init answers that would break a record are refused', () => {
  assert.deepEqual(INIT_KEYS, ['stream', 'stream_summary', 'what_it_is', 'date']);
  const cases = [
    ['stream_summary', { stream_summary: 'a | b' }],
    ['stream_summary', { stream_summary: 'a "b"' }],
    ['stream_summary', { stream_summary: 'a `b`' }],
    ['stream_summary', { stream_summary: 'a {{b' }],
    ['stream_summary', { stream_summary: 'a\nb' }],
    ['stream_summary', { stream_summary: 'Marlo, "x", 2026-01-01' }],
    ['stream_summary', { stream_summary: '' }],
    ['what_it_is', { what_it_is: 'a | b' }],
    ['stream', { stream: 'Tea-Stand' }],
    ['stream', { stream: 'a'.repeat(41) }],
    ['date', { date: '2026-02-30' }],
    ['date', { date: undefined }],
    ['owner', { owner: 'x' }],
    ['stream_summary', { stream_summary: '## Features' }],
    ['what_it_is', { what_it_is: '## Streams' }],
    ['stream_summary', { stream_summary: LS }],
    ['what_it_is', { what_it_is: PS }],
    ['stream_summary', { stream_summary: ' lead space' }],
    ['stream_summary', { stream_summary: 'tab\there' }],
    ['stream_summary', { stream_summary: 'x'.repeat(201) }],
    ['stream_summary', { stream_summary: 'a }} b' }],
    ['what_it_is', { what_it_is: 'a "b"' }],
    ['date', { date: '2026-1-1' }],
    ['date', { date: 20261213 }],
  ];
  for (const [key, change] of cases) {
    const answers = { ...ANSWERS, ...change };
    if ('date' in change && change.date === undefined) delete answers.date;
    const r = initFiles(FIXTURE, answers);
    assert.equal(r.value, null, JSON.stringify(change));
    assert.ok(r.problems.some((p) => p.startsWith(`init: ${key}`)), `${JSON.stringify(change)}: ${r.problems}`);
  }
});

test('a non-text answer says it must be text', () => {
  const r = initFiles(FIXTURE, { ...ANSWERS, date: 20261213 });
  assert.equal(r.value, null);
  assert.ok(r.problems.includes('init: date must be text'), r.problems.join('|'));
});

test('the readers never throw on a missing values map or an unreadable project', () => {
  const calls = [
    () => renderTemplate('{{x}}', null, 't'),
    () => initFiles(null, ANSWERS),
    () => initFiles({}, ANSWERS),
    () => initFiles({ ...FIXTURE, principal: null }, ANSWERS),
  ];
  for (const call of calls) {
    let r;
    assert.doesNotThrow(() => { r = call(); });
    assert.equal(r.value, null);
    assert.ok(r.problems.length > 0);
  }
});

test('the denials hold push and the deploy tools', () => {
  assert.deepEqual(settingsDenials(), [
    'Bash(git push *)',
    'Bash(git -C * push *)',
    'Bash(git -C * push)',
    'Bash(git -c * push *)',
    'Bash(git -c * push)',
    'Bash(git --git-dir* push *)',
    'Bash(git --git-dir* push)',
    'Bash(git --work-tree* push *)',
    'Bash(git --work-tree* push)',
    'Bash(wrangler deploy *)',
    'Bash(npx wrangler deploy *)',
    'Bash(wrangler versions deploy *)',
    'Bash(npx wrangler versions deploy *)',
    'Bash(wrangler pages deploy *)',
    'Bash(npx wrangler pages deploy *)',
    'Bash(vercel *)',
    'Bash(npx vercel *)',
    'Bash(npm run deploy*)',
    'Bash(git update-ref refs/heads/main *)',
    'Bash(git update-ref main *)',
    'Bash(git branch -f main *)',
    'Bash(git branch --force main *)',
    'Bash(git branch -m * main)',
    'Bash(git branch -M * main)',
    'Bash(git branch -m main)',
    'Bash(git branch -M main)',
    'Bash(git branch -C * main)',
    'Bash(git checkout -B main *)',
    'Bash(git switch -C main *)',
    'Bash(git switch --force-create main *)',
    'Bash(gh pr merge *)',
    'Read(//**/.env)',
    'Read(//**/.env.local)',
    'Read(//**/.env.*.local)',
    'Read(//**/.env.development)',
    'Read(//**/.env.production)',
    'Read(//**/.env.staging)',
    'Read(//**/.env.test)',
    'Read(//**/.dev.vars)',
    'Read(//**/.dev.vars.production)',
    'Read(//**/.dev.vars.staging)',
    'Read(~/.ssh/**)',
    'Read(~/.aws/**)',
    'Read(~/.config/gcloud/**)',
    'Read(~/.azure/**)',
    'Read(~/.kube/**)',
    'Read(~/**/.wrangler/config/**)',
  ]);
});

function walk(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

test('templates and their output name no principal, project, machine, harness or model', () => {
  const dir = new URL('../../templates', import.meta.url).pathname;
  const files = walk(dir);
  assert.ok(files.length >= 3);
  const WORDS = /marlo|tea-stand|claude|superpowers|opus|sonnet|haiku|fable/i;
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    assert.deepEqual(findNames(f, text), []);
    assert.doesNotMatch(text, WORDS, f);
  }
  const r = initFiles(FIXTURE, ANSWERS);
  assert.deepEqual(r.problems, []);
  for (const [path, text] of Object.entries(r.value)) {
    const blanked = text.replace(/Marlo|tea-stand/g, 'X');
    assert.deepEqual(findNames(path, blanked), []);
    assert.doesNotMatch(blanked, WORDS, path);
  }
});

// ---- The generated block ----
const BLOCK = ruleBlock(FIXTURE).value;
const OLD = ruleBlock({ ...FIXTURE, wideawake: '0.0.9' }).value;
const inside = (b) => b.slice(BLOCK_BEGIN.length + 1, b.length - BLOCK_END.length - 1);
const projectWith = (from, to) => {
  const yaml = FIXTURE_YAML.replace(from, to);
  assert.notEqual(yaml, FIXTURE_YAML);
  const p = readProject(yaml);
  assert.deepEqual(p.problems, []);
  return p.value;
};

test('the block for the fixture', () => {
  assert.equal(typeof BLOCK, 'string');
  assert.equal(BLOCK_WORD_LIMIT, 400);
  assert.equal(USER_VERSIONS, '~/.wideawake/versions');
  assert.ok(BLOCK.startsWith(`${BLOCK_BEGIN}\n## Wideawake 0.1.0\n`));
  assert.ok(BLOCK.endsWith(`${BLOCK_END}\n`));
  for (const s of [
    '`~/.wideawake/versions/0.1.0/core/pages/method.md`',
    '`docs/product/platform.md`',
    '`Principal-words: "<quote>" (<YYYY-MM-DD>)`',
    '`WAITING ON MARLO`',
    'lead top, owner high, builder mid, search low',
  ]) assert.ok(BLOCK.includes(s), s);
  assert.ok(!BLOCK.includes('{{'));
});

test('the block follows a project far from the defaults', () => {
  const name = 'Q' + 'x'.repeat(29);
  const trailer = 'T' + 'y'.repeat(39);
  assert.equal(name.length, 30);
  assert.equal(trailer.length, 40);
  let yaml = FIXTURE_YAML.replace('principal:\n  name: Marlo', `principal:\n  name: ${name}\n  words_trailer: ${trailer}`)
    .replace('records:\n  top_page: platform.md', 'records:\n  root: records\n  top_page: home.md')
    .replaceAll('Marlo', name);
  assert.notEqual(yaml, FIXTURE_YAML);
  const withCheck = readProject(`${yaml}check: scripts/project-check\n`);
  assert.deepEqual(withCheck.problems, []);
  const b = ruleBlock(withCheck.value);
  assert.deepEqual(b.problems, []);
  for (const s of ['`records/home.md`', '`records/streams/<stream>.md`', '`scripts/project-check`, this block', trailer]) {
    assert.ok(b.value.includes(s), s);
  }
  assert.ok(countWords(inside(b.value)) <= BLOCK_WORD_LIMIT, String(countWords(inside(b.value))));
  const noCheck = readProject(yaml);
  assert.deepEqual(noCheck.problems, []);
  assert.ok(ruleBlock(noCheck.value).value.includes('`scripts/status`, this block'));
});

test('the system form\'s pages are in the installed root', () => {
  const sys = projectWith('project: tea-stand\n', 'project: tea-stand\ncore_from: system\n');
  assert.equal(sys.core_from, 'system');
  const folder = '/usr/local/lib/wideawake/0.1.0/core/pages';
  assert.deepEqual(pagesFolder(sys), { value: folder, problems: [] });
  assert.deepEqual(ruleBlock(sys).problems, []);
  assert.equal(typeof ruleBlock(sys).value, 'string');
  assert.deepEqual(pagesFolder(FIXTURE), { value: '~/.wideawake/versions/0.1.0/core/pages', problems: [] });
});

test('placing the block', () => {
  assert.deepEqual(placeRuleBlock(null, FIXTURE), { value: `# tea-stand\n\n${BLOCK}`, problems: [] });
  const placed = placeRuleBlock('# Tea\n\nOur own rules.', FIXTURE);
  assert.deepEqual(placed, { value: `# Tea\n\nOur own rules.\n\n${BLOCK}`, problems: [] });
  assert.deepEqual(placeRuleBlock(placed.value, FIXTURE), placed);
  const old = `# Tea\n\nBefore.\n\n${OLD}\nAfter.\n`;
  assert.deepEqual(placeRuleBlock(old, FIXTURE), { value: `# Tea\n\nBefore.\n\n${BLOCK}\nAfter.\n`, problems: [] });
});

test('a CRLF page keeps CRLF', () => {
  const r = placeRuleBlock('# Tea\r\n\r\nRules.\r\n', FIXTURE);
  assert.deepEqual(r.problems, []);
  assert.ok(r.value.includes('\r\n'));
  assert.doesNotMatch(r.value, /(^|[^\r])\n/);
  assert.deepEqual(checkRuleBlock(r.value, FIXTURE, 'CLAUDE.md'), []);
});

const BROKEN = {
  'only begin': `# T\n${BLOCK_BEGIN}\ntext\n`,
  'only end': `# T\ntext\n${BLOCK_END}\n`,
  'two pairs': `${BLOCK}\n${BLOCK}`,
  'end before begin': `${BLOCK_END}\nx\n${BLOCK_BEGIN}\n`,
  'marker with other text': `x ${BLOCK_BEGIN}\ny\n${BLOCK_END}\n`,
  'quoted in a fence plus a real pair': `\`\`\`\n${BLOCK_BEGIN}\n${BLOCK_END}\n\`\`\`\n\n${BLOCK}`,
};

test('broken markers are refused, never guessed', () => {
  const expected = {
    'only begin': "the Wideawake block's markers are broken: one begin and one end expected; found 1 and 0",
    'only end': "the Wideawake block's markers are broken: one begin and one end expected; found 0 and 1",
    'two pairs': "the Wideawake block's markers are broken: one begin and one end expected; found 2 and 2",
    'end before begin': "the Wideawake block's markers are broken: the end comes before the begin",
    'marker with other text': 'line 1 holds a Wideawake marker with other text',
    'quoted in a fence plus a real pair': "the Wideawake block's markers are broken: one begin and one end expected; found 2 and 2",
  };
  for (const [k, page] of Object.entries(BROKEN)) {
    const r = placeRuleBlock(page, FIXTURE);
    assert.equal(r.value, null, k);
    assert.ok(r.problems.includes(expected[k]), `${k}: ${r.problems}`);
  }
});

test('checkRuleBlock names the page and the fault', () => {
  assert.deepEqual(checkRuleBlock(null, FIXTURE, 'CLAUDE.md'), ['CLAUDE.md: is missing']);
  assert.deepEqual(checkRuleBlock('# Tea\n', FIXTURE, 'CLAUDE.md'), ['CLAUDE.md: has no Wideawake block']);
  const changed = `# Tea\n\n${BLOCK.replace('Every report', 'Each report')}`;
  assert.notEqual(changed, `# Tea\n\n${BLOCK}`);
  assert.deepEqual(checkRuleBlock(changed, FIXTURE, 'CLAUDE.md'), ['CLAUDE.md: the Wideawake block is not what Wideawake 0.1.0 generates']);
  assert.deepEqual(checkRuleBlock(`# Tea\n\n${BLOCK}`, FIXTURE, 'CLAUDE.md'), []);
  assert.deepEqual(checkRuleBlock(BROKEN['only begin'], FIXTURE, 'CLAUDE.md'), [
    "CLAUDE.md: the Wideawake block's markers are broken: one begin and one end expected; found 1 and 0",
  ]);
  const sys = projectWith('project: tea-stand\n', 'project: tea-stand\ncore_from: system\n');
  const r = checkRuleBlock(`# Tea\n\n${BLOCK}`, sys, 'CLAUDE.md');
  assert.equal(r.length, 1);
  assert.ok(r[0].startsWith('CLAUDE.md: '));
});

test('extractRuleBlock gives the one well-formed block or null', () => {
  const placed = placeRuleBlock('# Tea\n\nRules.\n', FIXTURE).value;
  assert.equal(extractRuleBlock(placed), BLOCK);
  assert.equal(extractRuleBlock(placeRuleBlock('# Tea\r\n\r\nRules.\r\n', FIXTURE).value), BLOCK);
  assert.equal(extractRuleBlock(null), null);
  assert.equal(extractRuleBlock('# Tea\n'), null);
  for (const [k, page] of Object.entries(BROKEN)) assert.equal(extractRuleBlock(page), null, k);
  const changed = BLOCK.replace('Every report', 'Each report');
  assert.equal(extractRuleBlock(`# Tea\n\n${changed}`), changed);
  assert.notEqual(extractRuleBlock(`# Tea\n\n${changed}`), BLOCK);
  for (const odd of [undefined, 42, {}, []]) assert.doesNotThrow(() => extractRuleBlock(odd));
  assert.equal(extractRuleBlock(42), null);
});

test('the block names no machine, harness or model', () => {
  assert.deepEqual(findNames('block', BLOCK), []);
  assert.equal(BLOCK.split('`.claude/`').length - 1, 1);
  const blanked = BLOCK.replaceAll('`.claude/`', 'X').replace(/Marlo|MARLO|tea-stand/g, 'X');
  assert.doesNotMatch(blanked, /marlo|tea-stand|claude|superpowers|opus|sonnet|haiku|fable/i);
});

test('a marker pair quoted only inside a fenced code block is refused, never taken for the block', () => {
  const quoted = '# T\n\n```\n' + BLOCK_BEGIN + '\n' + BLOCK_END + '\n```\n';
  const why = "the Wideawake block's markers sit inside a fenced code block";
  const r = placeRuleBlock(quoted, FIXTURE);
  assert.equal(r.value, null);
  assert.deepEqual(r.problems, [why]);
  assert.deepEqual(checkRuleBlock(quoted, FIXTURE, 'CLAUDE.md'), [`CLAUDE.md: ${why}`]);
  assert.equal(extractRuleBlock(quoted), null);
});

test('a fenced code block before the block does not stop it being placed and checked', () => {
  const page = '# T\n\n```\nexample\n```\n';
  const placed = placeRuleBlock(page, FIXTURE);
  assert.deepEqual(placed.problems, []);
  assert.ok(placed.value.startsWith(page));
  assert.deepEqual(checkRuleBlock(placed.value, FIXTURE, 'CLAUDE.md'), []);
  assert.equal(extractRuleBlock(placed.value), BLOCK);
});
