// The records guide (docs/guide/records.md) against the core's own readers: every example on the page
// is one small project, checked whole.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Tree = { read(path: string): string | null; list(prefix: string): string[] };
type Files = Map<string, string>;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const guide = join(root, 'docs/guide');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');

// The core is plain JavaScript: loaded by a computed specifier and typed here, so tsc does not follow it.
const lib = (file: string): string => new URL(`../../core/scripts/lib/${file}.mjs`, import.meta.url).href;
const { checkRecords } = (await import(lib('checks'))) as { checkRecords(tree: Tree): string[] };
const { loadRecords } = (await import(lib('records'))) as {
  loadRecords(tree: Tree): { ctx: unknown; streams: { file: string; features: { rows: { piece: string }[] }[] }[]; briefs: { file: string; kind: string; piece: string }[]; milestones: { file: string }[]; top: { sections: string[] } };
};
type Sides = { before: Tree; after: Tree; trailers: { key: string; value: string }[]; day: string; ruleBlock: unknown };
type Gate = {
  ruleTrail(sides: Sides): string | null;
  ruleWords(sides: Sides): string | null;
  ruleShown?(sides: Sides): string | null;
  ruleOneWriter(sides: { form: 'pages'; before: Tree; after: Tree }): string | null;
  ruleAhead(at: Record<string, unknown>): string | null;
  ruleSound(sides: Sides): string | null;
  ruleProtected(sides: Sides & { changed: string[] }): string | null;
};
const { ruleTrail, ruleWords, ruleShown, ruleOneWriter, ruleAhead, ruleSound, ruleProtected } = (await import(lib('gate'))) as Gate;
const { landingDates, requireZone } = (await import(lib('landing'))) as {
  landingDates(c: { now: Date }, zone: string | undefined): { day: string; first: string; last: string };
  requireZone(project: { time_zone: string }): void;
};
const { RULE_BLOCK_OF } = (await import(lib('rule-block'))) as { RULE_BLOCK_OF: unknown };
const { BLOCK_BEGIN, BLOCK_END } = (await import(lib('pages'))) as { BLOCK_BEGIN: string; BLOCK_END: string };
const { buildStatus } = (await import(lib('report'))) as { buildStatus(tree: Tree): { warnings: string[]; plan?: { warnings: string[] } } };

const PROJECT_FILE = 'wideawake.yaml';
const PROJECT = `wideawake: 0.1.0
core_hash: sha256:${'a'.repeat(64)}
project: tea-stand
principal:
  name: Sam
`;

// The page's files: each ```markdown fence with the "`<path>`:" line before it. Throws on a fence with
// no such line, a path given twice and a fence left open, so that no example is passed over.
export function examplesOf(page: string): Files {
  const files: Files = new Map();
  const lines = page.split(/\r?\n/);
  let before = '';
  for (let i = 0; i < lines.length; i++) {
    const open = /^(\s*)(```+|~~~+)\s*(\S*)/.exec(lines[i]);
    if (!open) {
      if (lines[i].trim() !== '') before = lines[i];
      continue;
    }
    const end = lines.findIndex((l, k) => k > i && l.trim() === open[2]);
    if (end < 0) throw new Error(`line ${i + 1}: the fence is not closed`);
    if (/^(markdown|md)$/i.test(open[3])) {
      const named = /^`([^`]+)`:$/.exec(before);
      if (!named) throw new Error(`line ${i + 1}: no path line before the example`);
      if (files.has(named[1])) throw new Error(`line ${i + 1}: ${named[1]} is given twice`);
      files.set(named[1], `${lines.slice(i + 1, end).join('\n')}\n`);
    }
    before = '';
    i = end;
  }
  return files;
}

export function treeOf(files: Files): Tree {
  const all = new Map([[PROJECT_FILE, PROJECT], ...files]);
  return { read: (p) => all.get(p) ?? null, list: (prefix) => [...all.keys()].filter((p) => p.startsWith(prefix)).sort() };
}

// The headings outside fences, as { text, line }.
function headingsOf(text: string): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = [];
  let fenced = false;
  text.split('\n').forEach((line, i) => {
    if (/^\s*```/.test(line)) fenced = !fenced;
    else if (!fenced && /^#+ /.test(line)) out.push({ text: line, line: i });
  });
  return out;
}
const anchorsOf = (text: string): string[] =>
  headingsOf(text).map((h) => h.text.replace(/^#+ /, '').trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-'));

// The text of a `## ` section of the page.
function section(text: string, heading: string): string {
  const heads = headingsOf(text).filter((h) => h.text.startsWith('## '));
  const at = heads.findIndex((h) => h.text === heading);
  if (at < 0) throw new Error(`the page has no ${heading}`);
  return text.split('\n').slice(heads[at].line, heads[at + 1]?.line).join('\n');
}

const page = (): string => readFileSync(join(guide, 'records.md'), 'utf8');
const examples = (): Files => examplesOf(page());
const isRecord = (path: string): boolean => path.startsWith('docs/product/');

const PAGES = {
  top: 'docs/product/product.md',
  area: 'docs/product/streams/prices.md',
  milestone: 'docs/product/milestones/prices-shown.md',
  piece: 'docs/product/briefs/opening-hours.md',
  scope: 'docs/product/briefs/scope-prices.md',
  plan: 'docs/product/briefs/tea-stand-plan.md',
  design: 'docs/superpowers/specs/2026-12-17-price-list-design.md',
  steps: 'docs/superpowers/plans/2026-12-17-price-list.md',
};

test('the page has one example of each record, and no other', () => {
  expect([...examples().keys()].sort()).toEqual(Object.values(PAGES).sort());
});

test('the examples together pass the check a landing runs', () => {
  expect(checkRecords(treeOf(examples()))).toEqual([]);
});

test('every example is read: none is left out for its place or its name', () => {
  const rec = loadRecords(treeOf(examples()));
  expect(rec.top.sections).toHaveLength(6);
  expect(rec.streams.map((s) => s.file)).toEqual([PAGES.area]);
  expect(rec.milestones.map((m) => m.file)).toEqual([PAGES.milestone]);
  expect(rec.briefs.map((b) => [b.kind, b.file]).sort()).toEqual([['piece', PAGES.piece], ['plan', PAGES.plan], ['scope', PAGES.scope]]);
  const area = examples().get(PAGES.area) ?? '';
  expect(area).toContain(PAGES.design);
  expect(area).toContain(PAGES.steps);
});

test('the examples pass with Windows line ends', () => {
  const files = new Map([...examples()].map(([p, t]) => [p, t.replaceAll('\n', '\r\n')]));
  expect(checkRecords(treeOf(files))).toEqual([]);
});

// Not after a `---` line, nor on a Settles line, whose last name is read to the end of the line.
test('the examples pass with trailing spaces', () => {
  const spaced = (t: string) => t.replace(/^(?!---$|- Settles:)(.+)$/gm, '$1  ');
  const files = new Map([...examples()].map(([p, t]) => [p, spaced(t)]));
  expect(files.get(PAGES.top)).not.toBe(examples().get(PAGES.top));
  expect(checkRecords(treeOf(files))).toEqual([]);
});

test('the status report has no warning for the examples', () => {
  const status = buildStatus(treeOf(examples()));
  expect(status.warnings).toEqual([]);
  expect(status.plan?.warnings).toEqual([]);
});

test('no example holds an HTML comment', () => {
  for (const [path, text] of examples()) expect(text, path).not.toContain('<!--');
});

test('a broken example is seen: a heading or a front matter key taken out names its file', () => {
  const files = examples();
  const records = [...files].filter(([p]) => isRecord(p));
  expect(records).toHaveLength(6);
  for (const [path, text] of records) {
    const headings = [...text.matchAll(/^## .+$/gm)].map((m) => m[0]);
    const keys = text.startsWith('---\n') ? (text.split('---\n')[1].match(/^.+$/gm) ?? []) : [];
    const cuts = [...headings.filter((h) => !/^## (Destination|Roadmap)$/.test(h)), ...keys.filter((k) => !k.startsWith('milestone: ') || path === PAGES.milestone)];
    expect(cuts.length, path).toBeGreaterThan(2);
    for (const cut of cuts) {
      const broken = new Map([...files, [path, text.replace(`${cut}\n`, '')]]);
      expect(checkRecords(treeOf(broken)).some((p) => p.startsWith(`${path}: `)), `${path} without "${cut}"`).toBe(true);
    }
  }
});

const TEMPLATES = {
  'piece-brief.md': 'docs/product/briefs/opening-hours.md',
  'scope-brief.md': 'docs/product/briefs/scope-prices.md',
  'plan-brief.md': 'docs/product/briefs/tea-stand-plan.md',
  'feature.md': null, // goes under a stream page's "## Features"
  'design-doc.md': 'docs/superpowers/specs/2026-12-18-opening-hours-design.md',
  'plan.md': 'docs/superpowers/plans/2026-12-18-opening-hours.md',
};
const CORE_TEMPLATES = {
  'top-page.md': 'docs/product/product.md',
  'stream.md': 'docs/product/streams/prices.md',
  'milestone.md': 'docs/product/milestones/prices-shown.md',
};
const TEMPLATE_DIR = 'docs/guide/templates';
const CORE_TEMPLATE_DIR = 'core/templates/records';

// A value for every blank, by its name.
const FILL: Record<string, string> = {
  basis: 'guess',
  brief: 'tea-stand-plan',
  build: 'Write the hours on the page. Run the test; it passes.',
  date: '2026-12-18',
  destination: 'For people who pass the stand. A visitor sees what is sold and when.',
  failing_test: 'Write the test for the hours. Run it; it fails.',
  feature: 'Front page',
  feature_key: 'front-page',
  how_it_is_checked: 'A test reads the page and finds the hours.',
  if_otherwise: 'the piece waits',
  meanwhile: 'nothing starts',
  milestone: 'prices-shown',
  not_here: 'Orders.',
  options: 'yes; not yet',
  piece: 'opening-hours',
  principal: 'Sam',
  project: 'tea-stand',
  proposed: 'yes',
  question: 'Are these the hours?',
  roadmap: 'Now - prices-shown: A visitor reads the prices; Next - first-order: A visitor orders one cup; Later - Loyalty cards.',
  settles: 'destination, roadmap, scope prices',
  scopes: 'prices - The price list and the hours; site/.',
  stream: 'prices',
  stream_summary: 'The price list and the hours',
  streams_dir: 'docs/product/streams/',
  title: 'Opening hours',
  what_is_built: 'A line on the front page says when the stand is open.',
  what_it_is: "A tea stand's website",
  what_it_is_for: 'The front page says when the stand is open.',
  where_this_sits: 'Prices, the front page.',
  why: 'Customers want to know when to come.',
};
const BLANK = /\{\{([^{}]*)\}\}/g;
const blanksOf = (text: string): string[] => [...new Set([...text.matchAll(BLANK)].map((m) => m[1]))].sort();
const fill = (text: string): string =>
  text.replace(BLANK, (_, name: string) => {
    if (!Object.hasOwn(FILL, name)) throw new Error(`no value for the blank ${name}`);
    return FILL[name];
  });

function filledTemplates(): Files {
  const files: Files = new Map();
  for (const [name, path] of Object.entries(CORE_TEMPLATES)) files.set(path, fill(read(`${CORE_TEMPLATE_DIR}/${name}`)));
  for (const [name, path] of Object.entries(TEMPLATES)) {
    const text = fill(read(`${TEMPLATE_DIR}/${name}`));
    if (path !== null) files.set(path, text);
    else files.set(CORE_TEMPLATES['stream.md'], `${files.get(CORE_TEMPLATES['stream.md'])}\n${text}`);
  }
  return files;
}

test('the templates, filled in, together pass the check a landing runs', () => {
  const files = filledTemplates();
  expect(files.get(CORE_TEMPLATES['stream.md'])).toMatch(/## Features\n\n### Front page\n/);
  expect(checkRecords(treeOf(files))).toEqual([]);
  const rec = loadRecords(treeOf(files));
  expect(rec.briefs.map((b) => b.kind).sort()).toEqual(['piece', 'plan', 'scope']);
});

test('the folder holds these templates and no other, and none repeats one of the core', () => {
  const have = readdirSync(join(root, TEMPLATE_DIR)).sort();
  expect(have).toEqual(Object.keys(TEMPLATES).sort());
  const core = readdirSync(join(root, CORE_TEMPLATE_DIR)).sort();
  expect(core).toEqual(Object.keys(CORE_TEMPLATES).sort());
  expect(have.filter((n) => core.includes(n))).toEqual([]);
});

test('the page links to each template and names every blank', () => {
  const lines = page().split('\n');
  const rowOf = (href: string): string => lines.find((l) => l.startsWith('|') && l.includes(`](${href})`)) ?? '';
  const rows = [
    ...Object.keys(TEMPLATES).map((n) => [rowOf(`templates/${n}`), read(`${TEMPLATE_DIR}/${n}`)]),
    ...Object.keys(CORE_TEMPLATES).map((n) => [rowOf(`../../${CORE_TEMPLATE_DIR}/${n}`), read(`${CORE_TEMPLATE_DIR}/${n}`)]),
  ];
  const meanings = section(page(), '## Templates');
  for (const [row, text] of rows) {
    expect(row).not.toBe('');
    for (const blank of blanksOf(text)) expect(meanings, blank).toContain(`\`${blank}\``);
  }
});

test('a template left with a blank in its front matter is refused', () => {
  for (const name of ['piece-brief.md', 'scope-brief.md', 'plan-brief.md']) {
    const path = 'docs/product/briefs/left.md';
    expect(checkRecords(treeOf(new Map([...filledTemplates(), [path, read(`${TEMPLATE_DIR}/${name}`)]]))).some((p) => p.startsWith(`${path}: `)), name).toBe(true);
  }
});

test('no template holds an HTML comment', () => {
  for (const name of Object.keys(TEMPLATES)) expect(read(`${TEMPLATE_DIR}/${name}`), name).not.toContain('<!--');
});

test('every relative link of the page resolves', () => {
  const links = [...page().matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]).filter((h) => !/^[a-z][a-z0-9+.-]*:/i.test(h));
  expect(links.length).toBeGreaterThan(9);
  for (const href of links) {
    const [target, anchor] = href.split('#');
    const file = target === '' ? join(guide, 'records.md') : resolve(guide, target);
    expect(existsSync(file), href).toBe(true);
    if (anchor !== undefined) expect(anchorsOf(readFileSync(file, 'utf8')), href).toContain(anchor);
  }
});

// ---- the refusals the page lists ----

// The examples with one text of one file changed; the text must be there.
function edited(path: string, from: string, to: string, base: Files = examples()): Files {
  const text = base.get(path);
  if (text === undefined || !text.includes(from)) throw new Error(`${path} does not hold ${JSON.stringify(from)}`);
  return new Map([...base, [path, text.replace(from, () => to)]]);
}
const without = (path: string): Files => new Map([...examples()].filter(([p]) => p !== path));
const DAY = '2026-12-18';
const sides = (after: Files, before: Files = examples(), trailers: Sides['trailers'] = []): Sides => ({ before: treeOf(before), after: treeOf(after), trailers, day: DAY, ruleBlock: RULE_BLOCK_OF });

const checked = (files: Files): string[] => checkRecords(treeOf(files));
const trail = (after: Files, before?: Files): string[] => [ruleTrail(sides(after, before)) ?? ''];
const ahead = (form: 'design' | 'piece', piece: string, over: Record<string, unknown> = {}, files: Files = examples()): string[] => {
  const rec = loadRecords(treeOf(files));
  const stream = rec.streams[0];
  const row = stream.features[0].rows.find((r) => r.piece === piece);
  const brief = { turns: [], ...rec.briefs.find((b) => b.piece === piece) };
  return [ruleAhead({ form, piece, row, brief, stream, designOnMain: true, branchTipSubject: `Rulings: ${piece}`, ctx: rec.ctx, ...over }) ?? ''];
};
const ANSWER_LINE = `- Asked: ${DAY}\n- Answer:`;
const answeredHours = () => edited(PAGES.piece, ANSWER_LINE, `${ANSWER_LINE} Sam, "The hours only.", ${DAY}`);
const samDecides = (base: Files = examples()) => edited(PAGES.area, 'opening-hours | next | lead', 'opening-hours | next | Sam', base);
const noTurns = () => new Map([...examples(), [PAGES.piece, (examples().get(PAGES.piece) ?? '').split('### T1')[0]]]);
// The one refusal in a core file that holds `words`, for a rule that is not a function of its own:
// each value in it stands as an x.
const written = (file: string, words: string): string[] => {
  const all = [...read(`core/scripts/lib/${file}.mjs`).matchAll(/refuse\(`([^`]*)`\)/g)].map((m) => m[1].replace(/\$\{[^}]*\}/g, 'x'));
  return all.filter((t) => t.includes(words));
};
const closedScope = () => edited(PAGES.scope, 'state: open', 'state: closed');

// Each row's words as the page gives them, and what makes the code say them.
const REFUSALS: [string, () => string[]][] = [
  ['front matter key "<key>" is missing', () => checked(edited(PAGES.scope, 'feature:\n', ''))],
  ['front matter key "<key>" is unknown', () => checked(edited(PAGES.scope, 'feature:\n', 'feature:\nowner: Sam\n'))],
  ['front matter "brief" is "<value>", not the file name "<name>"', () => checked(edited(PAGES.scope, 'brief: scope-prices', 'brief: prices'))],
  ['section "<heading>" is missing', () => checked(edited(PAGES.area, '## Needs from other streams\n', ''))],

  ['Holds for every stream: line <n> has no source at its end', () => checked(edited(PAGES.top, ' (specs/2026-12-17-price-list-design.md)', ''))],
  ['stream "<stream>" has no file <path>', () => checked(without(PAGES.area))],
  ['has <n> words; the limit is 800', () => checked(edited(PAGES.top, "A tea stand's website.", 'word '.repeat(800)))],

  ['is not in the Streams table of <page>', () => checked(new Map([...examples(), ['docs/product/streams/orders.md', (examples().get(PAGES.area) ?? '').replace('stream: prices', 'stream: orders')]]))],
  ['feature "<feature>": "State:" must end with a date', () => checked(edited(PAGES.area, 'State: The price list has landed, 2026-12-17', 'State: The price list has landed'))],
  ['feature "<feature>": row on line <n> has <m> cells, expected 8', () => checked(edited(PAGES.area, '| price-list | | | | |', '| price-list | | | |'))],
  ['feature "<feature>": piece "<piece>": design doc "<path>" does not exist', () => checked(without(PAGES.design))],
  ['In force: line <n> has no source at its end', () => checked(edited(PAGES.area, 'its price. (specs/2026-12-17-price-list-design.md)', 'its price.'))],
  ['line <n> has a Sam value outside Holds or In force sources, scope_agreed and Live', () => checked(edited(PAGES.area, 'What a visitor reads before they queue.', 'Sam, "The price list.", 2026-12-17'))],
  ['In force: "<line>" cites <path>, whose piece "<piece>" is <status>', () => checked(edited(PAGES.area, 'price-list | landed', 'price-list | replaced'))],
  ['<page> belongs to <branch>, which has work that is not on main', () => written('land-forms', 'belongs to')],
  ['the row of <piece> is set to <status>, which only scripts/land writes', () => [ruleOneWriter({ form: 'pages', before: treeOf(examples()), after: treeOf(edited(PAGES.area, 'opening-hours | next', 'opening-hours | agreed')) }) ?? '']],

  ['piece "<piece>" has no row in stream "<stream>"', () => checked(edited(PAGES.area, '| opening-hours | next | lead | price-list | | | | |\n', ''))],
  ['piece "<piece>" is not under feature "<key>" in stream "<stream>"', () => checked(edited(PAGES.piece, 'feature: front-page', 'feature: Front page'))],
  ['turn T<n>: the line "- <line>:" is missing', () => checked(edited(PAGES.scope, '- Basis: guess\n', ''))],
  ['turn T<n>: line <m> is not one of its lines', () => checked(edited(PAGES.scope, '- Options: the price list only; ', '- Options: the price list only;\n  '))],
  ['turn T<n>: Basis must be "sourced: <where>" or "guess"', () => checked(edited(PAGES.scope, '- Basis: guess', '- Basis: a guess'))],
  ['turn T<n>: Answer is not empty, a Sam value, "lead, <date>" or "void, <date>"', () => checked(edited(PAGES.plan, '- Answer: Sam, "Yes, that is the plan.", 2026-12-17', '- Answer: yes'))],
  ['turn T<n> is changed or removed (only its Answer may change)', () => trail(edited(PAGES.piece, '- Proposed: the opening hours only', '- Proposed: the closed days too'))],
  ['line <n> is text before the first turn', () => trail(edited(PAGES.piece, '## Turns\n', '## Turns\nRead this first.\n'))],
  ['<brief> is a closed brief and is changed, renamed or deleted', () => trail(edited(PAGES.scope, 'updated: 2026-12-17', 'updated: 2026-12-18', closedScope()), closedScope())],

  ['Legs: there is no table', () => checked(edited(PAGES.milestone, '| Stream | Leg |\n|---|---|\n| prices | The price list, the hours and the proof |\n', ''))],
  ['<key> is neither empty nor a Sam value', () => checked(edited(PAGES.milestone, 'accepted:', 'accepted: yes'))],
  ['Roadmap: milestone "<milestone>" is under <heading> and its page <path> is finished', () => checked(edited(PAGES.milestone, 'accepted:', 'accepted: Sam, "It works, go on.", 2026-12-18'))],

  ["land design <piece>: the stream's scope_agreed is empty", () => ahead('design', 'opening-hours', {}, edited(PAGES.area, 'scope_agreed: Sam, "The price list and the hours, nothing else.", 2026-12-17', 'scope_agreed:', answeredHours()))],
  ['land design <piece>: turn T<n> of its brief waits on Sam', () => ahead('design', 'opening-hours')],
  ['land design <piece>: the row says Decides: Sam and its brief has no turn answered by Sam', () => ahead('design', 'opening-hours', {}, samDecides(noTurns()))],
  ['land piece <piece>: the row is "next", not agreed', () => ahead('piece', 'opening-hours', {}, answeredHours())],
  ['land piece <piece>: the branch does not end in a "Rulings: <piece>" commit', () => ahead('piece', 'opening-hours', { branchTipSubject: 'Opening hours: the page' }, edited(PAGES.area, 'opening-hours | next', 'opening-hours | agreed', answeredHours()))],
  ['<path> is a spec on main and is changed, renamed or deleted', () => trail(edited(PAGES.design, '**Why.**', '**The reason.**'))],
];

// The first cells of the page's `| You see | Do |` tables, each one code span.
function refusalsOnPage(): string[] {
  const out: string[] = [];
  const lines = page().split('\n');
  lines.forEach((line, i) => {
    if (line !== '| You see | Do |') return;
    for (let k = i + 2; lines[k]?.startsWith('|'); k++) {
      const cell = /^\| `([^`]+)` \| \S.* \|$/.exec(lines[k]);
      if (!cell) throw new Error(`line ${k + 1} is not a refusal and what to do`);
      out.push(cell[1]);
    }
  });
  return out;
}

// A refusal without what the page leaves out: "refused: ", the file's path, and the count of others.
const shortened = (line: string): string => line.replace(/^refused: /, '').replace(/^[\w./-]+\.md: /, '').replace(/ \(and \d+ more\)$/, '');
const patternOf = (row: string): RegExp => new RegExp(`^${row.split(/<[a-z]+>/).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+')}$`);

test('the refusals on the page are these, in this order', () => {
  expect(refusalsOnPage()).toEqual(REFUSALS.map(([row]) => row));
});

test.each(REFUSALS)('the code says: %s', (row, run) => {
  const said = run().map(shortened);
  expect(said.filter((line) => patternOf(row).test(line)), said.join('\n')).not.toEqual([]);
});

// ---- what the page says may change, and when ----

const quote = (words: string, date = DAY): string => `Sam, "${words}", ${date}`;
const said = (at: string, words: string, date = DAY) => [{ key: 'Principal-words', value: `${at}: "${words}" (${date})` }];
// The rules a `land pages` of these files runs, but for the protected set.
const landed = (s: Sides): string | null =>
  ruleTrail(s) ?? ruleWords(s) ?? (ruleShown ? ruleShown(s) : null) ?? ruleOneWriter({ form: 'pages', before: s.before, after: s.after }) ?? ruleSound(s);

test('a question for the principal carries the day it lands', () => {
  const asked = (date: string) => edited(PAGES.piece, '- Asked: 2026-12-18', `- Asked: ${date}`);
  expect(landed(sides(asked(DAY), without(PAGES.piece)))).toBeNull();
  // more than a day off, so that no time zone makes it the landing day
  for (const off of ['2026-12-10', '2026-12-26']) expect(landed(sides(asked(off), without(PAGES.piece))), off).toContain('the day it lands');
});

test('with no time_zone a question carries any date that is today somewhere on Earth; with one, that day alone', () => {
  const now = new Date(`${DAY}T11:00:00Z`); // the 17th in the last zone, the 19th in the first
  const passing = (zone?: string): string[] =>
    ['2026-12-16', '2026-12-17', DAY, '2026-12-19', '2026-12-20'].filter((date) => {
      const line = landed({ ...sides(edited(PAGES.piece, `- Asked: ${DAY}`, `- Asked: ${date}`), without(PAGES.piece)), ...landingDates({ now }, zone) });
      if (line !== null) expect(line, date).toContain('the day it lands');
      return line === null;
    });
  expect(passing()).toEqual(['2026-12-17', DAY, '2026-12-19']);
  expect(passing('Europe/Paris')).toEqual([DAY]);
  expect(() => requireZone({ time_zone: 'Europe/Pariss' })).toThrow('is not a time zone this runtime knows');
});

test('the text above the turns is held in a plan and a scope brief, and free in a piece brief', () => {
  expect(landed(sides(edited(PAGES.plan, 'It never takes a payment.', 'It takes payments.')))).toContain('the text above the turns is changed');
  expect(landed(sides(edited(PAGES.scope, '# Scope of prices', '# Scope of all')))).toContain('the text above the turns is changed');
  expect(landed(sides(edited(PAGES.piece, 'The front page says when', 'The page says when')))).toBeNull();
});

test('no record takes an HTML comment', () => {
  for (const [path, text] of examples()) {
    if (isRecord(path)) expect(ruleShown?.(sides(new Map([...examples(), [path, `${text}<!-- a note -->\n`]]))), path).toContain('HTML comment');
  }
});

test('a question for the principal takes void only beside a new answer to an earlier one', () => {
  const T2 = ['', '### T2: Orders too?', '- Needs: Sam', '- Options: yes; no', '- Proposed: no', '- Basis: guess', '- If otherwise: ask again', '- Meanwhile: nothing', '- Asked: 2026-12-18', '- Answer:', ''].join('\n');
  const before = new Map([...examples(), [PAGES.piece, `${examples().get(PAGES.piece)}${T2}`]]);
  const end = (files: Files, answer: string): Files => new Map([...files, [PAGES.piece, (files.get(PAGES.piece) ?? '').replace(/- Answer:\n$/, `- Answer: ${answer}\n`)]]);
  const first = edited(PAGES.piece, ANSWER_LINE, `${ANSWER_LINE} ${quote('The hours only.')}`, before);
  expect(landed(sides(end(before, `void, ${DAY}`), before))).toContain('void-or-lead');
  expect(landed(sides(end(first, `void, ${DAY}`), before, said('opening-hours#T1', 'The hours only.')))).toBeNull();
  expect(landed(sides(end(first, `lead, ${DAY}`), before, said('opening-hours#T1', 'The hours only.')))).toContain('void-or-lead');
});

// A question added at the end of a brief, and the last empty Answer of a file filled in.
const asking = (path: string, n: number, settles = '', base: Files = examples()): Files =>
  new Map([...base, [path, `${base.get(path)}${['', `### T${n}: Change it?`, '- Needs: Sam', '- Options: yes; no', '- Proposed: yes', '- Basis: guess', '- If otherwise: leave it', '- Meanwhile: nothing', `- Asked: ${DAY}`, ...(settles ? [`- Settles: ${settles}`] : []), '- Answer:', ''].join('\n')}`]]);
const answering = (path: string, words: string, files: Files): Files => new Map([...files, [path, (files.get(path) ?? '').replace(/- Answer:\n$/, `- Answer: ${quote(words)}\n`)]]);

test('the top page, the destination and a Holds line change as the page says', () => {
  const ask = (settles: string) => asking(PAGES.plan, 3, settles);
  const answer = (files: Files): Files => answering(PAGES.plan, 'Yes, change it.', files);
  const words = said('tea-stand-plan#T3', 'Yes, change it.');
  const rest = (b: Files) => edited(PAGES.top, "A tea stand's website.", 'A website.', b);
  const lead = (b: Files) => edited(PAGES.top, '- Prices are in whole pence.', '- Prices are in pence.', b);
  const gone = (b: Files) => edited(PAGES.top, '- The site never stores a card number. (Sam, "Never keep a card number.", 2026-12-17)\n', '', b);
  const destination = (b: Files) => edited(PAGES.top, 'It never takes a payment.', 'It takes no payment.', b);
  const plain = ask('');
  for (const change of [rest, lead, gone]) {
    expect(landed(sides(change(examples())))).toContain('has no Principal-words trailer that covers it');
    expect(landed(sides(change(answer(plain)), plain, words))).toBeNull();
  }
  expect(landed(sides(destination(answer(plain)), plain, words))).toContain('destination change');
  expect(landed(sides(destination(answer(ask('destination'))), ask('destination'), words))).toBeNull();
  const added = edited(PAGES.top, '\n## Streams', '- No cookies. (Sam, "No cookies at all.", 2026-12-18)\n\n## Streams');
  expect(landed(sides(added))).toContain('line change');
  expect(landed(sides(added, examples(), [{ key: 'Principal-words', value: '"No cookies at all." (2026-12-18)' }]))).toBeNull();
});

test('a stream page: the first scope may be asked and answered in one landing, a later one may not', () => {
  const agreed = 'scope_agreed: Sam, "The price list and the hours, nothing else.", 2026-12-17';
  const none = new Map([...edited(PAGES.area, agreed, 'scope_agreed:')].filter(([p]) => p !== PAGES.scope));
  expect(landed(sides(examples(), none, said('scope-prices#T1', 'The price list and the hours, nothing else.', '2026-12-17')))).toBeNull();
  const T2 = ['', '### T2: Orders too?', '- Needs: Sam', '- Options: yes; no', '- Proposed: yes', '- Basis: guess', '- If otherwise: no orders', '- Meanwhile: nothing', '- Asked: 2026-12-18', '- Answer:', ''].join('\n');
  const asked = new Map([...examples(), [PAGES.scope, `${examples().get(PAGES.scope)}${T2}`]]);
  const wider = (b: Files): Files => {
    const now = edited(PAGES.area, agreed, `scope_agreed: ${quote('Orders as well.')}`, b);
    return new Map([...now, [PAGES.scope, (asked.get(PAGES.scope) ?? '').replace(/- Answer:\n$/, `- Answer: ${quote('Orders as well.')}\n`)]]);
  };
  expect(landed(sides(wider(examples()), examples(), said('scope-prices#T2', 'Orders as well.')))).toContain('scope change');
  expect(landed(sides(wider(asked), asked, said('scope-prices#T2', 'Orders as well.')))).toBeNull();
});

const HOLDS = '- The site never stores a card number. (Sam, "Never keep a card number.", 2026-12-17)';

test('a line ending in the principal\'s words is reworded with a new answer, and ends in it', () => {
  const asked = asking(PAGES.plan, 3);
  const words = said('tea-stand-plan#T3', 'Keep no card data.');
  const reworded = (end: string) => edited(PAGES.top, HOLDS, `- The site keeps no card data. (${end})`, answering(PAGES.plan, 'Keep no card data.', asked));
  expect(landed(sides(reworded('Sam, "Never keep a card number.", 2026-12-17'), asked, words))).toContain('line change');
  expect(landed(sides(reworded(quote('Keep no card data.')), asked, words))).toBeNull();
  // the same under In force, with an answer in the piece's brief and not in a plan brief
  const held = (words: string, date: string) => `- The hours show. (Sam, "${words}", ${date})\n\n## Features`;
  const base = edited(PAGES.area, '\n## Features', held('Show the hours.', '2026-12-17'));
  const change = (b: Files) => edited(PAGES.area, held('Show the hours.', '2026-12-17'), held('The hours only.', DAY), b);
  const hours = edited(PAGES.piece, ANSWER_LINE, `${ANSWER_LINE} ${quote('The hours only.')}`, base);
  expect(landed(sides(change(hours), base, said('opening-hours#T1', 'The hours only.')))).toBeNull();
  const plan = asking(PAGES.plan, 3, '', base);
  expect(landed(sides(change(answering(PAGES.plan, 'The hours only.', plan)), plan, said('tea-stand-plan#T3', 'The hours only.')))).toContain('line-removed change');
});

test('a finished milestone leaves the roadmap, and the first Next line moves up to Now', () => {
  const now = "- prices-shown: A visitor reads today's prices and hours on the site\n";
  const next = '- first-order: A visitor orders one cup and the stand sees it\n';
  const asked = asking(PAGES.plan, 3, 'accept prices-shown');
  const finish = (from: string, to: string) => edited(PAGES.top, from, to, edited(PAGES.milestone, 'accepted:', `accepted: ${quote('It works, go on.')}`, answering(PAGES.plan, 'It works, go on.', asked)));
  const words = said('tea-stand-plan#T3', 'It works, go on.');
  expect(landed(sides(finish(now, ''), asked, words))).toContain('roadmap change');
  expect(landed(sides(finish(`${now}### Next\n${next}`, `${next}### Next\n`), asked, words))).toBeNull();
  expect(landed(sides(finish(`${now}### Next\n${next}`, `${next.replace('one cup', 'a cup')}### Next\n`), asked, words))).toContain('roadmap change');
  const dropping = asking(PAGES.plan, 3, 'drop first-order');
  const page = 'docs/product/milestones/first-order.md';
  const other = (dropped: string) => (examples().get(PAGES.milestone) ?? '').replace('milestone: prices-shown', 'milestone: first-order').replace('dropped:', `dropped:${dropped}`);
  const before = new Map([...dropping, [page, other('')]]);
  const after = edited(PAGES.top, next, '', new Map([...answering(PAGES.plan, 'Leave orders out.', before), [page, other(` ${quote('Leave orders out.')}`)]]));
  expect(landed(sides(after, before, said('tea-stand-plan#T3', 'Leave orders out.')))).toBeNull();
});

test('once a piece has a brief, its feature, its row and the brief stay', () => {
  expect(landed(sides(edited(PAGES.area, '### Front page', '### Home page')))).toContain('is not under feature');
  expect(landed(sides(edited(PAGES.area, '| opening-hours | next | lead | price-list | | | | |\n', '')))).toContain('has no row');
  expect(landed(sides(without(PAGES.piece)))).toContain('is an open brief and is deleted or renamed');
  expect(landed(sides(edited(PAGES.area, 'opening-hours | next', 'opening-hours | stopped')))).toBeNull();
});

test('Decides moves from the principal to the lead with an answer in the piece brief', () => {
  const back = (b: Files) => edited(PAGES.area, 'opening-hours | next | Sam', 'opening-hours | next | lead', b);
  expect(landed(sides(back(samDecides()), samDecides()))).toContain('decides change');
  expect(landed(sides(back(samDecides(answeredHours())), samDecides(), said('opening-hours#T1', 'The hours only.')))).toBeNull();
  expect(ahead('design', 'opening-hours', {}, samDecides(answeredHours()))).toEqual(['']);
});

test('the limits: 100 words for Destination, 200 for Roadmap, and Later lines are bullets', () => {
  expect(checked(edited(PAGES.top, 'It never takes a payment.', 'word '.repeat(100))).join()).toContain('the limit is 100');
  expect(checked(edited(PAGES.top, '- Loyalty cards', `- ${'word '.repeat(200)}`)).join()).toContain('the limit is 200');
  expect(checked(edited(PAGES.top, '- Loyalty cards', 'Loyalty cards')).join()).toContain('is not a "- " bullet');
});

test('the example question with a Protected line can be answered: its landing closes the brief and changes every path named', () => {
  const [path] = [...examples()].find(([, t]) => /^- Protected: /m.test(t)) ?? [];
  expect(path).toBe(PAGES.plan);
  const block = (words: string) => `# The rules\n\n${BLOCK_BEGIN}\n${words}\n${BLOCK_END}\n`;
  const before = new Map([...examples(), ['CLAUDE.md', block('Old.')]]);
  const now = (state: string, rules: string) =>
    new Map([...edited(PAGES.plan, 'state: open', `state: ${state}`, answering(PAGES.plan, 'Yes, run them.', before)), [PROJECT_FILE, `${PROJECT}check: scripts/test.mjs\n`], ['CLAUDE.md', block(rules)]]);
  const run = (after: Files, changed: string[]) => {
    const s = { ...sides(after, before, said('tea-stand-plan#T2', 'Yes, run them.')), changed };
    return ruleProtected(s) ?? ruleTrail(s) ?? ruleWords(s);
  };
  const both = [PROJECT_FILE, 'CLAUDE.md'];
  expect(run(now('closed', 'New.'), both)).toBeNull();
  expect(run(now('open', 'New.'), both)).toContain('is protected');
  expect(run(now('closed', 'Old.'), [PROJECT_FILE])).toContain('the landing does not change it');
});

test('a row: the moves by hand the page allows, and no other', () => {
  const move = (piece: string, from: string, to: string) => {
    const row = `| ${piece} | `;
    const start = piece === 'price-list' ? examples() : edited(PAGES.area, `${row}next`, `${row}${from}`);
    const base = piece === 'price-list' ? edited(PAGES.area, `${row}landed`, `${row}${from}`) : start;
    return ruleOneWriter({ form: 'pages', before: treeOf(base), after: treeOf(edited(PAGES.area, `${row}${from}`, `${row}${to}`, base)) });
  };
  const statuses = ['next', 'agreed', 'landed', 'stopped', 'replaced'];
  const allowed = statuses.flatMap((a) => statuses.filter((b) => a !== b && move('price-list', a, b) === null).map((b) => `${a} to ${b}`));
  expect(allowed).toEqual(['next to stopped', 'next to replaced', 'agreed to stopped', 'agreed to replaced', 'landed to replaced']);
  const row = '| opening-hours | next | lead | price-list | | | | |\n';
  const noBrief = without(PAGES.piece);
  expect(ruleOneWriter({ form: 'pages', before: treeOf(noBrief), after: treeOf(edited(PAGES.area, row, '', noBrief)) })).toBeNull();
  expect(checked(edited(PAGES.area, row, '', noBrief))).toEqual([]);
  expect(ruleOneWriter({ form: 'pages', before: treeOf(examples()), after: treeOf(edited(PAGES.area, /\| price-list \|.*\n/.exec(examples().get(PAGES.area) ?? '')?.[0] ?? '-', '')) })).toContain('is deleted');
});

test.each(['set-up.md', 'first-piece.md', 'concepts.md'])('%s links to this page', (name) => {
  expect(readFileSync(join(guide, name), 'utf8')).toContain('](records.md');
});

test('examplesOf refuses a fence it cannot place', () => {
  expect(() => examplesOf('Text.\n\n```markdown\n# A\n```\n')).toThrow('no path line');
  expect(() => examplesOf('`a.md`:\n\n```markdown\n# A\n```\n\n`a.md`:\n\n```markdown\n# A\n```\n')).toThrow('given twice');
  expect(() => examplesOf('`a.md`:\n\n```markdown\n# A\n')).toThrow('not closed');
  expect([...examplesOf('`a.md`:\n\n```markdown\n# A\n```\n\n```text\nb\n```\n')]).toEqual([['a.md', '# A\n']]);
});
