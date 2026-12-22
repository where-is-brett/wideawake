import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { ruleBlock, pagesFolder, BLOCK_BEGIN, BLOCK_END } from '../lib/pages.mjs';
import { countWords } from '../lib/records.mjs';
import { FIXTURE } from './fixture.mjs';
import { findNames } from './names.mjs';

const PAGES = new URL('../../pages/', import.meta.url);
const read = (name) => readFileSync(new URL(name, PAGES), 'utf8');

const OUTLINE = {
  'method.md': {
    title: '# The method',
    sections: [
      "The principal's word",
      'Levels and roles',
      'The loop',
      'Briefs and turns',
      'The gates',
      "Deciding in the principal's place",
      "What is always the principal's",
      'The protected set and landings',
      'Code outside the method',
      'Tokens',
      'Notes for Wideawake',
    ],
  },
  'owner.md': {
    title: '# An owner',
    sections: ['The job', "The loop's fixed answers", "Turns of the principal's", 'Reports and clearing'],
  },
  'lead.md': {
    title: '# The lead',
    sections: [
      'The job',
      'On waking',
      'When the principal drops in',
      "The principal's words",
      'Landings',
      'Closing a piece',
      'Versions',
      'Clearing',
    ],
  },
};

const headings = (text) => text.split('\n').filter((l) => /^## /.test(l)).map((l) => l.slice(3).trim());

function blockInner() {
  const v = ruleBlock(FIXTURE).value;
  const a = v.indexOf(BLOCK_BEGIN) + BLOCK_BEGIN.length;
  return v.slice(a, v.indexOf(BLOCK_END));
}

test('each page has its sections, in order', () => {
  for (const [name, want] of Object.entries(OUTLINE)) {
    const text = read(name);
    assert.equal(text.split('\n')[0], want.title, `${name}: title`);
    assert.deepEqual(headings(text), want.sections, `${name}: sections`);
  }
});

test("the principal's word is the first rule", () => {
  const text = read('method.md');
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^## /.test(l));
  assert.equal(lines[at], "## The principal's word");
  assert.ok(countWords(lines.slice(0, at).join('\n')) < 250, 'the section starts within the first 250 words');
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => /^## /.test(l));
  const section = (end < 0 ? rest : rest.slice(0, end)).join('\n');
  assert.match(section, /\brecord\b/i);
  assert.match(section, /\bnever\b/i);
});

test('the pages keep to their budgets', () => {
  const method = countWords(read('method.md'));
  const owner = countWords(read('owner.md'));
  const lead = countWords(read('lead.md'));
  assert.ok(method <= 700, `method.md ${method}`);
  assert.ok(owner <= 350, `owner.md ${owner}`);
  assert.ok(lead <= 1000, `lead.md ${lead}`);
  const total = countWords(blockInner()) + method + owner;
  assert.ok(total <= 1445, `block + method + owner ${total}`);
});

test('the pages name no project, person, machine, harness or model', () => {
  for (const name of Object.keys(OUTLINE)) {
    const text = read(name);
    assert.deepEqual(findNames(name, text), [], name);
    assert.doesNotMatch(text, /marlo|tea-stand|claude|superpowers|opus|sonnet|haiku|fable/i, name);
  }
});

test('the block names every page that exists', () => {
  const folder = pagesFolder(FIXTURE).value;
  const prefix = `${folder}/`;
  const named = [...blockInner().matchAll(/`([^`\s]+)`/g)].map((m) => m[1]).filter((p) => p.startsWith(prefix)).map((p) => p.slice(prefix.length));
  for (const n of named) assert.ok(existsSync(new URL(n, PAGES)), n);
  assert.deepEqual([...new Set(named)].sort(), ['lead.md', 'method.md', 'owner.md']);
});
