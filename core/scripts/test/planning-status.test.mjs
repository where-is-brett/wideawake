// Planning records: the plan block and its warnings in status.json and status.md, and the
// two lines the status command adds. Local helpers only: the fixtures are built here over the landing
// kit's makeRepo({ extra }) and its helpers, and the kit itself stays as it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { overlay, fsTree, cleanEnv } from '../lib/tree.mjs';
import { checkRecords } from '../lib/checks.mjs';
import { buildStatus, statusJsonText, renderStatusMd } from '../lib/report.mjs';
import { CTX } from './fixture.mjs';
import { makeRepo, write, succeeds, show, statusOk, stream, row, turn, DOC, PRD, BRIEF, landYaml } from './land-kit.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'status.mjs');
const NOTHING = { list: () => [], read: () => null };

const TOP = CTX.top;
const streamPath = (s) => `${CTX.root}/streams/${s}.md`;
const briefPath = (b) => `${CTX.root}/briefs/${b}.md`;
const pagePath = (id) => `${CTX.root}/milestones/${id}.md`;

// ---- the made-up project: a tea stand with two areas, shop-front and orders ----

const DEST_LINES = [
  'A regular can order and pay from their phone and collect without queuing.',
  "Marlo sees every order as it arrives and knows the day's takings.",
  'It never stores card details itself.',
];
const DEST_TEXT = DEST_LINES.join('\n');
const FIRST = 'A customer orders one tea and Marlo sees the order';
const PROOF = "One made-up order followed from the form to Marlo's list by a test, built by `orders`.";
const CHECK = '2026-12-21, round 1: eight of eight yes.';
const SHOP_LEG = 'The menu and the order form';
const ORDERS_LEG = 'Storing an order and listing it for Marlo';

const ROADMAP = {
  now: [`first-order: ${FIRST}`],
  next: ['pay-online: Paying online', 'stock-count: Counting the stock'],
  later: ['A loyalty card', 'A second stand'],
};

const topText = ({ dest = true, roadmap = ROADMAP, streams = ['shop-front', 'orders'] } = {}) => {
  const lines = ['# Tea stand', '', '## What it is', 'A website where people order tea from the stand.', ''];
  if (dest) lines.push('## Destination', ...(dest === true ? DEST_LINES : dest), '');
  if (roadmap) {
    lines.push('## Roadmap', '### Now', ...roadmap.now.map((l) => `- ${l}`), '### Next', ...roadmap.next.map((l) => `- ${l}`),
      '### Later', ...roadmap.later.map((l) => `- ${l}`), '');
  }
  lines.push('## Holds for every stream', '- Money is whole pence. (specs/2026-11-26-money.md)', '',
    '## Streams', '| Stream | Summary | PRD |', '|---|---|---|',
    ...streams.map((s) => `| ${s} | A part of the stand | ${streamPath(s)} |`), '', "## What is Marlo's", 'Going live.', '');
  return lines.join('\n');
};

const pageText = ({ id, title, legs, proof = PROOF, check = CHECK, accepted = '', dropped = '' }) => [
  '---', `milestone: ${id}`, `accepted:${accepted ? ' ' + accepted : ''}`, `dropped:${dropped ? ' ' + dropped : ''}`, '---', '',
  `# ${title}`, '',
  '## Path', 'The menu page, the order form, the order list.', '',
  '## Legs', '| Stream | Leg |', '|---|---|', ...legs.map(([s, l]) => `| ${s} | ${l} |`), '',
  '## Joins', '- The shape of an order.', '',
  '## Proof', ...(proof ? [proof] : []), '',
  '## Unknowns', 'None open.', '',
  '## Check', ...(check ? [check] : []), '',
  '## Result', '', '## Review', '',
].join('\n');

const LEGS = [['shop-front', SHOP_LEG], ['orders', ORDERS_LEG]];
const PAGES = () => ({
  'first-order': pageText({ id: 'first-order', title: FIRST, legs: LEGS }),
  'pay-online': pageText({ id: 'pay-online', title: 'Paying online', legs: [['shop-front', 'The pay button']] }),
  'old-idea': pageText({ id: 'old-idea', title: 'Gift cards', legs: [['shop-front', 'The gift card page']], check: '',
    dropped: 'Marlo, "Not now", 2026-12-12' }),
  'ask-first': pageText({ id: 'ask-first', title: 'Ask before the first order', legs: [['shop-front', 'The question']],
    accepted: 'Marlo, "Good", 2026-12-10' }),
  'menu-page': pageText({ id: 'menu-page', title: 'The menu page', legs: [['shop-front', 'The menu']],
    accepted: 'Marlo, "Yes", 2026-12-10' }),
});

const BRIEF_BODY = (name) => `# ${name}\n\n## Where this sits\nHere.\n\n## What it is for\nSomething.\n\n## Turns\n\n${turn(1)}`;
// milestone undefined leaves the line out.
const pieceBrief = (name, stream, state, milestone) => ['---', `brief: ${name}`, 'kind: piece', `stream: ${stream}`, 'feature: orders',
  `piece: ${name}`, `state: ${state}`, 'updated: 2026-11-21', ...(milestone === undefined ? [] : [`milestone: ${milestone}`]), '---',
  BRIEF_BODY(name)].join('\n');
const AGREED = 'lead, 2026-11-26, abcdef1';

// The files of a project: the base has first-order under Now with its page, two legs, three pieces, one in
// design (orders), pay-online and stock-count under Next, two Later lines, three finished pages.
//   roadmap  null leaves the Roadmap out; dest false leaves the Destination out
//   bm       the milestone line of each piece brief, by piece; undefined leaves the line out
//   pages    page text by id, null removes the page
//   three    puts three areas in design: orders, shop-front and tea-stand
const files = ({ roadmap = ROADMAP, dest = true, bm = {}, pages = {}, three = false } = {}) => {
  const m = { 'menu-form': 'first-order', 'order-form': 'first-order', 'order-store': 'first-order', 'menu-style': 'none', 'tea-menu': 'none', ...bm };
  const names = ['shop-front', 'orders', ...(three ? ['tea-stand'] : [])];
  const shopRows = [row('menu-form', { status: 'landed' }), row('order-form', { status: 'agreed', agreed: AGREED, doc: DOC }),
    ...(three ? [row('menu-style')] : [])];
  const out = {
    [TOP]: topText({ dest, roadmap, streams: names }),
    [streamPath('shop-front')]: stream({ name: 'shop-front', rows: shopRows }),
    [streamPath('orders')]: stream({ name: 'orders', rows: [row('order-store')] }),
    [briefPath('menu-form')]: pieceBrief('menu-form', 'shop-front', 'closed', m['menu-form']),
    [briefPath('order-form')]: pieceBrief('order-form', 'shop-front', 'open', m['order-form']),
    [briefPath('order-store')]: pieceBrief('order-store', 'orders', 'open', m['order-store']),
    [DOC]: '# Design\n',
  };
  if (three) {
    out[streamPath('tea-stand')] = stream({ name: 'tea-stand', rows: [row('tea-menu')] });
    out[briefPath('menu-style')] = pieceBrief('menu-style', 'shop-front', 'open', m['menu-style']);
    out[briefPath('tea-menu')] = pieceBrief('tea-menu', 'tea-stand', 'open', m['tea-menu']);
  }
  const pg = { ...PAGES(), ...pages };
  for (const [id, text] of Object.entries(pg)) if (text !== null) out[pagePath(id)] = text;
  return out;
};

const limitYaml = (n) => `planning:\n  design_limit: "${n}"\n`;
const treeOf = (f, yamlExtra = '') => overlay(NOTHING, new Map(Object.entries({ 'wideawake.yaml': landYaml({ extra: yamlExtra }), ...f })));
// A throwaway repository on main holding the project; the kit's own tea-stand stream and brief are dropped.
const repoOf = (o = {}, yamlExtra = '') => makeRepo({ extra: { [PRD]: null, [BRIEF]: null, ...files(o) }, yaml: { extra: yamlExtra } });

// An unrelated edit (a stream's state line) lands through the kit, with fresh status files after it.
const landsUnrelated = (dir) => {
  write(dir, { [streamPath('shop-front')]: show(dir, 'HEAD', streamPath('shop-front')).replace('Building.', 'Building on.') });
  succeeds(dir, ['pages', 'Tidy the shop-front state line']);
  statusOk(dir);
};

function run(dir, args = []) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8', env: cleanEnv(dir) });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, lines: r.stdout.split('\n').filter((l) => l !== '') };
}

// ---- the plan block ----

test('the plan block: the exact plan object, legs with their pieces, next with has_page, done newest first', () => {
  const tree = treeOf(files());
  assert.deepEqual(checkRecords(tree), []);
  const status = buildStatus(tree);
  assert.deepEqual(Object.keys(status), ['streams', 'features', 'pieces', 'index', 'principal_list', 'feed', 'warnings', 'plan']);
  assert.deepEqual(Object.keys(status.plan), ['has_roadmap', 'destination', 'now', 'next', 'later', 'done', 'in_design', 'warnings']);
  assert.deepEqual(status.plan, {
    has_roadmap: true,
    destination: DEST_TEXT,
    now: {
      id: 'first-order',
      title: FIRST,
      has_page: true,
      legs: [
        { stream: 'shop-front', leg: SHOP_LEG, pieces: [{ piece: 'menu-form', status: 'landed' }, { piece: 'order-form', status: 'agreed' }] },
        { stream: 'orders', leg: ORDERS_LEG, pieces: [{ piece: 'order-store', status: 'next' }] },
      ],
      proof: PROOF,
    },
    next: [{ id: 'pay-online', title: 'Paying online', has_page: true }, { id: 'stock-count', title: 'Counting the stock', has_page: false }],
    later: ['A loyalty card', 'A second stand'],
    done: [
      { id: 'old-idea', title: 'Gift cards', date: '2026-12-12', dropped: true },
      { id: 'ask-first', title: 'Ask before the first order', date: '2026-12-10', dropped: false },
      { id: 'menu-page', title: 'The menu page', date: '2026-12-10', dropped: false },
    ],
    in_design: ['orders'],
    warnings: [],
  });
});

test('the plan block: status.md gets a ## Plan section after ## Warnings', () => {
  const md = renderStatusMd(buildStatus(treeOf(files())));
  const section = [
    '## Plan',
    '',
    `Destination: ${DEST_LINES.join(' ')}`,
    '',
    `Now: first-order: ${FIRST}`,
    `- shop-front: ${SHOP_LEG} (menu-form landed, order-form agreed)`,
    `- orders: ${ORDERS_LEG} (order-store next)`,
    'Next: pay-online: Paying online; stock-count: Counting the stock',
    'Later: A loyalty card; A second stand',
    'Done: old-idea (dropped 2026-12-12); ask-first (accepted 2026-12-10); menu-page (accepted 2026-12-10)',
    'In design: orders',
    '',
    '### Plan warnings',
    '',
    'None.',
  ].join('\n');
  assert.ok(md.includes(section), md);
  assert.ok(md.indexOf('## Plan') > md.indexOf('## Warnings'));
});

test('the plan block: the same project twice gives the same status.json', () => {
  const a = statusJsonText(treeOf(files()));
  assert.equal(a, statusJsonText(treeOf(files())));
  assert.ok(JSON.parse(a).plan, a);
});

// ---- each warning once ----

const warnRow = (name, o, line, yamlExtra = '') => test(`each warning once: ${name}`, () => {
  const dir = repoOf(o, yamlExtra);
  const tree = fsTree(dir);
  assert.deepEqual(checkRecords(tree), []);
  const plan = buildStatus(tree).plan;
  assert.ok(plan, 'the status has a plan block');
  assert.deepEqual(plan.warnings, [line]);
  landsUnrelated(dir);
});

warnRow('an open piece brief names no milestone', { bm: { 'order-form': undefined } }, 'piece brief order-form names no milestone');
warnRow('more areas in design than the limit', { three: true }, '3 areas in design, more than the limit of 2: orders, shop-front, tea-stand', limitYaml(2));
warnRow('the milestone under Now has no page', { pages: { 'first-order': null }, bm: { 'menu-form': 'none', 'order-form': 'none', 'order-store': 'none' } },
  'milestone first-order is under Now and has no page');
warnRow('the milestone under Now names no proof', { pages: { 'first-order': pageText({ id: 'first-order', title: FIRST, legs: LEGS, proof: '' }) } },
  'milestone first-order names no proof');
warnRow('a leg names a stream that is not on the top page',
  { pages: { 'first-order': pageText({ id: 'first-order', title: FIRST, legs: [['shop-front', SHOP_LEG], ['refunds', 'Refunding an order']] }) } },
  'milestone first-order: leg "refunds" is not a stream on the top page');
warnRow('pieces are in flight and Now is empty',
  { roadmap: { ...ROADMAP, now: [], next: [`first-order: ${FIRST}`, ...ROADMAP.next] }, bm: { 'menu-form': 'none' } },
  'pieces are in flight and Now is empty: order-form, order-store');
warnRow('a brief names a milestone that has no page', { pages: { 'pay-online': null }, bm: { 'order-store': 'pay-online' } },
  'brief order-store names milestone pay-online, which has no page');
warnRow('a page is neither on the roadmap nor finished',
  { pages: { 'loyalty-draft': pageText({ id: 'loyalty-draft', title: 'A loyalty card', legs: [['shop-front', 'The card']] }) } },
  'milestone loyalty-draft is neither on the roadmap nor finished');
warnRow('the first milestone under Next has no check recorded',
  { pages: { 'pay-online': pageText({ id: 'pay-online', title: 'Paying online', legs: [['shop-front', 'The pay button']], check: '' }) } },
  'milestone pay-online has no check recorded');
warnRow('a piece landed for a milestone that is not under Now and not finished', { bm: { 'menu-form': 'pay-online' } },
  'piece menu-form has landed for milestone pay-online, which is not under Now and not finished');

// A project with several lines: the exact list, in the warnings' fixed order, then by name.
const warnListRow = (name, o, lines, yamlExtra = '') => test(`warning order: ${name}`, () => {
  const tree = treeOf(files(o), yamlExtra);
  assert.deepEqual(checkRecords(tree), []);
  assert.deepEqual(buildStatus(tree).plan.warnings, lines);
});

const noCheck = (id, title, legs) => pageText({ id, title, legs, check: '' });

warnListRow('no check on the Now page and on the first Next page, with ids that sort opposite to Now and Next',
  {
    roadmap: { ...ROADMAP, next: ['buy-online: Paying online', 'stock-count: Counting the stock'] },
    pages: { 'pay-online': null, 'first-order': noCheck('first-order', FIRST, LEGS), 'buy-online': noCheck('buy-online', 'Paying online', [['shop-front', 'The pay button']]) },
  },
  ['milestone buy-online has no check recorded', 'milestone first-order has no check recorded']);
warnListRow('two legs out of name order on one page',
  { pages: { 'first-order': pageText({ id: 'first-order', title: FIRST, legs: [['shop-front', SHOP_LEG], ['refunds', 'Refunding an order'], ['billing', 'Billing']] }) } },
  ['milestone first-order: leg "billing" is not a stream on the top page', 'milestone first-order: leg "refunds" is not a stream on the top page']);
warnListRow('the Now milestone alone has no check recorded',
  { pages: { 'first-order': noCheck('first-order', FIRST, LEGS) } },
  ['milestone first-order has no check recorded']);
warnListRow('an open piece brief with no milestone line is silent when Now is empty',
  { roadmap: { ...ROADMAP, now: [], next: [`first-order: ${FIRST}`, ...ROADMAP.next] }, bm: { 'order-form': undefined, 'menu-form': 'none' } },
  ['pieces are in flight and Now is empty: order-form, order-store']);
warnListRow('a closed piece brief with no milestone line is silent', { bm: { 'menu-form': undefined } }, []);
warnListRow('one project holding six kinds, in call 19 order',
  {
    bm: { 'order-form': undefined, 'menu-form': 'pay-online' },
    pages: {
      'first-order': pageText({ id: 'first-order', title: FIRST, legs: [['shop-front', SHOP_LEG], ['refunds', 'Refunding an order']], proof: '' }),
      'pay-online': noCheck('pay-online', 'Paying online', [['shop-front', 'The pay button']]),
      'loyalty-draft': pageText({ id: 'loyalty-draft', title: 'A loyalty card', legs: [['shop-front', 'The card']] }),
    },
  },
  [
    'piece brief order-form names no milestone',
    'milestone first-order names no proof',
    'milestone first-order: leg "refunds" is not a stream on the top page',
    'milestone loyalty-draft is neither on the roadmap nor finished',
    'milestone pay-online has no check recorded',
    'piece menu-form has landed for milestone pay-online, which is not under Now and not finished',
  ]);

test('a Destination with blank lines between paragraphs renders on one line with single spaces', () => {
  const tree = treeOf(files({ dest: [DEST_LINES[0], '', DEST_LINES[1], '', DEST_LINES[2]] }));
  assert.deepEqual(checkRecords(tree), []);
  const md = renderStatusMd(buildStatus(tree));
  assert.ok(md.split('\n').includes(`Destination: ${DEST_LINES.join(' ')}`), md);
});

// ---- no plan, destination only, none ----

test('no plan section, no plan: the seven keys of today and no ## Plan', () => {
  const tree = treeOf(files({ roadmap: null, dest: false, bm: { 'order-form': undefined } }));
  assert.deepEqual(checkRecords(tree), []);
  const status = buildStatus(tree);
  assert.deepEqual(Object.keys(status), ['streams', 'features', 'pieces', 'index', 'principal_list', 'feed', 'warnings']);
  assert.deepEqual(Object.keys(JSON.parse(statusJsonText(tree))), Object.keys(status));
  assert.equal(renderStatusMd(status).includes('## Plan'), false);
});

test('destination only: has_roadmap false, now null, no warnings, and status.md says No roadmap yet.', () => {
  // The briefs leave the milestone line out, a page is on no roadmap, and three areas are in design.
  const tree = treeOf(files({ roadmap: null, three: true, bm: { 'order-form': undefined, 'order-store': undefined } }), limitYaml(2));
  assert.deepEqual(checkRecords(tree), []);
  const status = buildStatus(tree);
  assert.equal(status.plan.has_roadmap, false);
  assert.equal(status.plan.destination, DEST_TEXT);
  assert.equal(status.plan.now, null);
  assert.deepEqual(status.plan.warnings, []);
  const md = renderStatusMd(status);
  assert.ok(md.split('\n').includes('Now: No roadmap yet.'), md);
  assert.ok(md.includes(`Destination: ${DEST_LINES.join(' ')}`), md);
});

test('milestone none and no ## Roadmap give no plan warning, with briefs lacking the line', () => {
  const none = buildStatus(treeOf(files({ bm: { 'menu-form': 'none', 'order-form': 'none', 'order-store': 'none' } })));
  assert.deepEqual(none.plan.warnings, []);
  const bare = treeOf(files({ roadmap: null, dest: false, bm: { 'order-form': undefined } }));
  assert.equal(buildStatus(bare).plan, undefined);
  const destOnly = buildStatus(treeOf(files({ roadmap: null, bm: { 'menu-form': undefined, 'order-form': undefined, 'order-store': undefined } })));
  assert.deepEqual(destOnly.plan.warnings, []);
});

test('design_limit at 2 with three streams in design warns; at 3 it does not', () => {
  const two = buildStatus(treeOf(files({ three: true }), limitYaml(2))).plan;
  assert.deepEqual(two.in_design, ['orders', 'shop-front', 'tea-stand']);
  assert.deepEqual(two.warnings, ['3 areas in design, more than the limit of 2: orders, shop-front, tea-stand']);
  const three = buildStatus(treeOf(files({ three: true }), limitYaml(3))).plan;
  assert.deepEqual(three.in_design, ['orders', 'shop-front', 'tea-stand']);
  assert.deepEqual(three.warnings, []);
});

// ---- the command ----

test('the command: with no Roadmap, status prints no roadmap yet, and --check prints nothing', () => {
  const dir = makeRepo();
  const check = run(dir, ['--check']);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.equal(check.stdout, '');
  const r = run(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.lines[0], /^wrote /);
  assert.deepEqual(r.lines.slice(1), ['no roadmap yet']);
});

test('the command: with one warning, status prints warning: <line> and exits 0, and --check prints nothing', () => {
  const dir = repoOf({ bm: { 'order-form': undefined } });
  const check = run(dir, ['--check']);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.equal(check.stdout, '');
  const r = run(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.lines[0], /^wrote /);
  assert.deepEqual(r.lines.slice(1), ['warning: piece brief order-form names no milestone']);
  const after = run(dir, ['--check']);
  assert.equal(after.status, 0, after.stdout + after.stderr);
  assert.equal(after.stdout, '');
});

test('the command: a roadmap with no warning prints nothing more than it does today', () => {
  const dir = repoOf();
  const r = run(dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.lines.length, 1, r.stdout);
  assert.match(r.lines[0], /^wrote /);
});
