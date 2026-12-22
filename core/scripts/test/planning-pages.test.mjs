import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { countWords, readTopPage, readMilestone, readBrief, planSections } from '../lib/records.mjs';
import { DESTINATION_LIMIT, ROADMAP_LIMIT } from '../lib/checks.mjs';
import { findNames } from './names.mjs';
import { CTX } from './fixture.mjs';

const PAGES = new URL('../../pages/', import.meta.url);
const read = (name) => readFileSync(new URL(name, PAGES), 'utf8');

// For each line, whether it is a real heading line: lines inside a fenced block
// (a line starting with ``` or ~~~ opens or closes a fence) never are.
function outsideFence(lines) {
  let open = false;
  return lines.map((l) => {
    if (/^(```|~~~)/.test(l)) {
      open = !open;
      return false;
    }
    return !open;
  });
}

const headings = (text) => {
  const lines = text.split('\n');
  const out = outsideFence(lines);
  return lines.filter((l, i) => out[i] && /^## /.test(l)).map((l) => l.slice(3).trim());
};

// The lines after `## <heading>` up to the next `## ` outside a fence, joined.
function section(text, heading) {
  const lines = text.split('\n');
  const out = outsideFence(lines);
  const at = lines.findIndex((l, i) => out[i] && l.trim() === `## ${heading}`);
  assert.ok(at >= 0, `no section "${heading}"`);
  const rest = lines.slice(at + 1);
  const restOut = out.slice(at + 1);
  const end = rest.findIndex((l, i) => restOut[i] && /^## /.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n');
}

// The fenced blocks (``` fences) of a section, in order, as strings without their fence lines.
function fenced(text, heading) {
  const blocks = [];
  let cur = null;
  for (const l of section(text, heading).split('\n')) {
    if (/^```/.test(l)) {
      if (cur === null) cur = [];
      else {
        blocks.push(cur.join('\n'));
        cur = null;
      }
    } else if (cur !== null) cur.push(l);
  }
  return blocks;
}

test('plan-check.md has its sections, in order', () => {
  const text = read('plan-check.md');
  assert.equal(text.split('\n')[0], '# The plan check');
  assert.deepEqual(headings(text), ['The questions', 'Your reply', 'For the lead']);
});

test('plan-check.md keeps to its budget', () => {
  const words = countWords(read('plan-check.md'));
  assert.ok(words <= 350, `plan-check.md ${words}`);
});

test('plan-check.md names no project, person, machine, harness or model', () => {
  const text = read('plan-check.md');
  assert.deepEqual(findNames('plan-check.md', text), []);
  assert.doesNotMatch(text, /marlo|tea-stand|claude|superpowers|opus|sonnet|haiku|fable/i);
});

test('the questions are the eight of the check', () => {
  const lines = section(read('plan-check.md'), 'The questions')
    .split('\n')
    .filter((l) => /^\d+\. /.test(l));
  assert.equal(lines.length, 8);
  lines.forEach((l, i) => assert.ok(l.startsWith(`${i + 1}. `), `question ${i + 1}: ${l}`));
  assert.ok(lines[2].includes('riskiest unknown'), 'question 3 keeps the riskiest unknown');
  assert.match(section(read('plan-check.md'), 'Your reply'), /nothing can be removed/);
  assert.ok(lines[7].includes('outside'), 'question 8 says "outside"');
});

test('the reply has one fixed form', () => {
  const reply = section(read('plan-check.md'), 'Your reply');
  assert.ok(reply.includes('`<n>. yes: <one line>`'));
  assert.ok(reply.includes('`<n>. no: <one line>`'));
  assert.match(reply, /Yes means the plan passes/);
  assert.match(reply, /eight lines/);
  assert.match(reply, /nothing else/);
});

test('the helpers skip fenced blocks', () => {
  const text = '# T\n## A\n```\n## Not\n```\n## B\n';
  assert.deepEqual(headings(text), ['A', 'B']);
  assert.ok(section(text, 'A').includes('## Not'));
});

test("the lead's part: two rounds and the Check line", () => {
  const lead = section(read('plan-check.md'), 'For the lead');
  assert.match(lead, /two rounds/);
  assert.ok(lead.includes('`Check`'));
  assert.ok(lead.includes('round <n>: <k> of eight yes.'));
});

// ---- planning.md ----

const PLANNING_HEADINGS = [
  'Find what moves', 'Cut milestones', 'Answer the unknowns', 'Cut areas', 'What the plan cannot tell',
  'The check', 'Putting it to the principal', 'The records', 'A milestone', 'Changing the plan',
  'Warnings and refusals',
];

test('planning.md has its sections, in order', () => {
  const text = read('planning.md');
  assert.equal(text.split('\n')[0], '# Planning');
  assert.deepEqual(headings(text), PLANNING_HEADINGS);
});

test('planning.md keeps to its budget', () => {
  const text = read('planning.md');
  const words = countWords(text);
  assert.ok(words <= 1560, `planning.md ${words}`);
  assert.deepEqual(findNames('planning.md', text), []);
  assert.doesNotMatch(text, /marlo|tea-stand|claude|superpowers|opus|sonnet|haiku|fable/i);
});

test('planning.md points to the checklist', () => {
  const check = section(read('planning.md'), 'The check');
  assert.ok(check.includes('`plan-check.md`'));
  assert.ok(check.includes('two rounds'));
  assert.ok(existsSync(new URL('plan-check.md', PAGES)));
});

test('the five Settles names, as built', () => {
  const records = section(read('planning.md'), 'The records');
  for (const n of ['destination', 'roadmap', 'scope <stream>', 'accept <milestone>', 'drop <milestone>']) {
    assert.ok(records.includes('`' + n + '`'), n);
  }
});

test('the roadmap and page shapes, as built', () => {
  const records = section(read('planning.md'), 'The records');
  for (const s of ['### Now', '### Next', '### Later', 'At most 100 words', 'At most 200 words', '800 words', 'milestones/', '`milestone: none`']) {
    assert.ok(records.includes(s), s);
  }
  let last = -1;
  for (const s of ['Path', 'Legs', 'Joins', 'Proof', 'Unknowns', 'Check', 'Result', 'Review']) {
    const at = records.indexOf(s, last + 1);
    assert.ok(at > last, `section name ${s} out of order or missing`);
    last = at;
  }
  const page = fenced(read('planning.md'), 'The records')[1];
  assert.deepEqual(
    page.split('\n').filter((l) => /^## /.test(l)).map((l) => l.slice(3)),
    ['Path', 'Legs', 'Joins', 'Proof', 'Unknowns', 'Check', 'Result', 'Review'],
  );
});

test('the warning and refusal lines, as built', () => {
  const warn = section(read('planning.md'), 'Warnings and refusals');
  const blocks = fenced(read('planning.md'), 'Warnings and refusals');
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0].split('\n').filter((l) => l !== ''), [
    'piece brief <brief> names no milestone',
    '<n> areas in design, more than the limit of <limit>: <s>, <s>, ...',
    'milestone <id> is under Now and has no page',
    'milestone <id> names no proof',
    'milestone <id>: leg "<s>" is not a stream on the top page',
    'pieces are in flight and Now is empty: <p>, <p>, ...',
    'brief <brief> names milestone <id>, which has no page',
    'milestone <id> is neither on the roadmap nor finished',
    'milestone <id> has no check recorded',
    'piece <p> has landed for milestone <id>, which is not under Now and not finished',
  ]);
  assert.ok(warn.includes('is changed or removed (only its Answer may change)'));
  assert.ok(warn.includes('is finished in the landing that moves the records: finish it and move the records in two landings'));
});

test('the example top page reads with no problem', () => {
  const blocks = fenced(read('planning.md'), 'The records');
  assert.equal(blocks.length, 3);
  const text = blocks[0].replaceAll('<principal>', CTX.principal);
  const { value, problems } = readTopPage(text, CTX);
  assert.deepEqual(problems, []);
  const plan = planSections(text);
  assert.ok(countWords(plan.destination.split('\n').slice(1).join('\n')) <= DESTINATION_LIMIT);
  assert.ok(countWords(plan.roadmap.split('\n').slice(1).join('\n')) <= ROADMAP_LIMIT);
  assert.equal(value.roadmap.now.length, 1);
});

test('the example milestone page reads with no problem', () => {
  const text = fenced(read('planning.md'), 'The records')[1].replaceAll('<principal>', CTX.principal);
  const id = /^milestone: (.+)$/m.exec(text)[1];
  assert.deepEqual(readMilestone(text, `${CTX.milestonesDir}${id}.md`, CTX).problems, []);
});

test('the example plan brief reads with no problem', () => {
  const brief = fenced(read('planning.md'), 'The records')[2].replaceAll('<principal>', CTX.principal);
  const { value, problems } = readBrief(brief, 'docs/product/briefs/booking-plan.md', CTX);
  assert.deepEqual(problems, []);
  assert.equal(value.turns.length, 1);
  assert.deepEqual(value.turns[0].settles, ['destination', 'roadmap', 'scope bookings', 'scope calendar']);
});

test('the plan brief quotes the destination and the roadmap word for word', () => {
  const blocks = fenced(read('planning.md'), 'The records');
  const top = section(blocks[0], 'Destination').split('\n').filter((l) => l !== '');
  const road = section(blocks[0], 'Roadmap').split('\n').filter((l) => /^- /.test(l));
  assert.ok(top.length > 0 && road.length === 3);
  assert.ok(top[0].startsWith('For '), 'the destination starts with who it is for');
  assert.ok(road[1].includes('first real'), 'the Next line puts the product before an outside user');
  const lines = section(blocks[2], 'What it is for').split('\n').filter(Boolean);
  assert.equal(lines.length, 3, 'destination, roadmap, scopes');
  assert.equal(lines[0], top.join(' '));
  for (const l of road.slice(0, 2)) assert.ok(lines[1].includes(l.slice(2)), l);
  assert.ok(road[2].startsWith('- ') && lines[1].includes(road[2].slice(2)));
  for (const w of ['Now -', 'Next -', 'Later -']) assert.ok(lines[1].includes(w), w);
  const cells = section(blocks[0], 'Streams').split('\n').filter((l) => /^\| (bookings|calendar) /.test(l)).map((l) => l.split('|')[2].trim());
  assert.equal(cells.length, 2);
  for (const c of cells) assert.ok(lines[2].includes(c.replaceAll('`', '')), c);
  assert.deepEqual(headings(blocks[2]), ['Where this sits', 'What it is for', 'Turns']);
});

test('planning.md says what the exercise found missing', () => {
  const text = read('planning.md');
  for (const s of ['`scope_agreed`', 'after the joins', 'also the base stream', 'may wait', 'At set-up, `What it is for`', 'on three lines', '`<brief>.md`', 'never the screens', '`accepted` taking the answer\'s words']) {
    assert.ok(text.includes(s), s);
  }
  assert.ok(!text.includes("the turn's words"));
  assert.ok(text.includes('The cost comes first. While a milestone is in flight'));
});

test('planning.md, round 3: the agreed scope, the answer landing, the unknowns', () => {
  const text = read('planning.md');
  assert.ok(section(text, 'Putting it to the principal').includes("The answer's landing carries"));
  assert.ok(section(text, 'The records').includes('`Scopes:` line'));
  const unknowns = section(text, 'Answer the unknowns');
  assert.ok(unknowns.includes('propose inside the destination, roadmap or a scope'));
  assert.ok(unknowns.includes('that building can answer'));
  const page = fenced(text, 'The records')[1];
  assert.match(/^## Path\n(.*)$/m.exec(page)[1], /shows in a plain list\.$/);
});

test('planning.md, final review', () => {
  const text = read('planning.md');
  assert.ok(text.includes("the scope agreed is that stream's text on the `Scopes:` line"));
  assert.ok(text.includes('with its `scope_agreed`'));
  assert.ok(!text.includes('card per helper'));
  assert.ok(!text.includes('what shall we build first'));
  assert.ok(text.includes('Finishing one milestone is one `pages` landing'));
  assert.ok(text.includes('an open plan brief'));
  const moves = section(text, 'Find what moves');
  assert.ok(moves.includes("the user's"));
  assert.ok(moves.includes('never the screens'));
});

test('lead.md: the research has its second reader', () => {
  assert.ok(section(read('lead.md'), 'The job').includes('with its second reader'));
});

test('plan-check.md, round 3: the proposal', () => {
  assert.ok(section(read('plan-check.md'), 'The questions').split('\n').find((l) => l.startsWith('7. ')).includes('put in the proposal'));
});

test('plan-check.md answers what the exercise found missing', () => {
  const text = read('plan-check.md');
  const lines = section(text, 'The questions').split('\n').filter((l) => /^\d+\. /.test(l));
  assert.ok(lines[5].includes('says they can do'));
  assert.ok(lines[4].includes('With one leg'));
  assert.ok(lines[7].includes('outside user'));
  assert.ok(section(text, 'For the lead').includes('as a word'));
  assert.ok(section(text, 'For the lead').includes('Once per round'));
  assert.ok(lines[2].includes('keeps the riskiest unknown'));
  assert.ok(!text.includes('passes only when'));
  assert.ok(lines[1].includes('the destination describes'));
  assert.ok(lines[6].includes('put in the proposal, or named'));
});

test('the check asks for named folders and for each unknown to have an answer or a piece', () => {
  const text = read('plan-check.md');
  const lines = section(text, 'The questions').split('\n').filter((l) => /^\d+\. /.test(l));
  assert.ok(lines[3].includes('named on its line'));
  assert.ok(lines[6].includes('answered by reading before the plan is shown'));
  assert.ok(section(read('planning.md'), 'Cut areas').includes('names its folders'));
});

test('the example top page names each stream\'s folders in its Summary cell', () => {
  const top = fenced(read('planning.md'), 'The records')[0];
  assert.ok(top.includes("| bookings | The request's shape and the proof; `src/bookings/` |"));
  assert.ok(top.includes('| calendar | Checking a request against the calendar and holding it; `src/calendar/` |'));
  assert.deepEqual(readTopPage(top.replaceAll('<principal>', CTX.principal), CTX).problems, []);
});

test('no standing consent', () => {
  const milestone = section(read('planning.md'), 'A milestone');
  assert.match(milestone, /no standing consent/);
  assert.ok(milestone.includes('`ahead_of_principal`'));
});

test('small projects and just start', () => {
  const put = section(read('planning.md'), 'Putting it to the principal');
  assert.match(put, /one area/i);
  assert.match(put, /just start/i);
});

test('two landings', () => {
  const text = read('planning.md');
  assert.match(section(text, 'The records'), /two landings/);
  const warn = section(text, 'Warnings and refusals');
  assert.ok(warn.includes('move the records in two landings'));
  assert.ok(warn.includes('no roadmap yet'));
});

test('lead.md points to the planning pages', () => {
  const job = section(read('lead.md'), 'The job');
  assert.ok(job.includes('`planning.md`'));
  assert.ok(job.includes('`plan-check.md`'));
  assert.ok(existsSync(new URL('planning.md', PAGES)));
  assert.ok(existsSync(new URL('plan-check.md', PAGES)));
  assert.ok(job.includes("the plan's fresh reader"));
  assert.ok(job.includes('a reader that did not write it'));
});

test('lead.md reads the warnings on waking', () => {
  const waking = section(read('lead.md'), 'On waking');
  assert.ok(waking.includes('`warning:`'));
  assert.ok(waking.includes('A warning never stops a landing'));
});

test('lead.md: plan decisions take two landings', () => {
  const landings = section(read('lead.md'), 'Landings');
  assert.ok(landings.includes('two landings'));
  assert.ok(landings.includes('`plan` brief'));
  assert.ok(landings.includes('`Settles:`'));
  assert.ok(landings.includes('never one landing'));
});

test('method.md: the milestone is a grouping, not a level', () => {
  const levels = section(read('method.md'), 'Levels and roles');
  assert.match(levels, /milestone groups pieces across streams/);
  assert.match(levels, /not a level/);
});

test('method.md: plan briefs carry turns', () => {
  assert.ok(section(read('method.md'), 'Briefs and turns').includes('`plan` briefs'));
});

test('owner.md: a leg starts from the top page and the milestone page', () => {
  const job = section(read('owner.md'), 'The job');
  assert.ok(job.includes("the top page and that milestone's page"));
  assert.ok(job.includes('Only the lead writes milestone pages'));
});
