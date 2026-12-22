// Nothing in the core's own code or schema names an extra, except the loader lines in kinds.mjs,
// the schema's extras.properties entries, and a top-level schema key that an extra owns. The scan reads core/scripts/lib/*.mjs, core/scripts/*.mjs,
// core/scripts/handover/** and core/schema/**; tests and core/pages/ are not scanned.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const CORE = path.resolve(here, '..', '..');

const TERMS = [
  ['extra word', /\b(?:approved_tests|matter_briefs|go_live|signed_answers)\b/],
  ['consult or guard', /(['"`])(?:consult|guard)\1|\bextras\.(?:consult|guard)\b/],
  ['tap or confirmed', /(['"`])(?:tap|confirmed)\1/],
  ['trailer suffix', /(?<!-)-(?:tap|confirmed|session)(?:-off)?\b/],
  ['turn label', /- By:/],
  ['kind or page of an extra', /(['"`])(?:matter|go-live)\1|go-live-checklist/],
  ['import path into extras', /(['"`])[^'"`\n]*\bextras\/[^'"`\n]*\1/],
  ['optional read of consult', /\bextras\?\.consult\b/],
  ['consult key', /\bconsult\s*:/],
];

// Hits allowed, by file (relative to core/) and exact line text: the loader lines, the schema's
// extras.properties entries, and the top-level schema key an extra owns.
const ALLOWED = [
  // { file: 'scripts/lib/kinds.mjs', text: "  ['zz', zz]," },
  { file: 'scripts/lib/kinds.mjs', text: "import * as approvedTests from '../../extras/approved_tests/index.mjs';" },
  { file: 'scripts/lib/kinds.mjs', text: "  ['approved_tests', approvedTests]," },
  { file: 'schema/wideawake.schema.json', text: '    "approved_tests": { "type": "array", "items": { "type": "string", "x-kind": "path" }, "x-needs-extra": "approved_tests" },' },
  { file: 'schema/wideawake.schema.json', text: '        "approved_tests": { "type": "string", "enum": ["on", "off"] },' },
  { file: 'schema/wideawake.schema.json', text: '        "matter_briefs": { "type": "string", "enum": ["on", "off"] },' },
  { file: 'schema/wideawake.schema.json', text: '        "go_live": { "type": "string", "enum": ["on", "off"] }' },
  { file: 'scripts/lib/kinds.mjs', text: "import * as consult from '../../extras/consult/index.mjs';" },
  { file: 'scripts/lib/kinds.mjs', text: "import * as matterBriefs from '../../extras/matter_briefs/index.mjs';" },
  { file: 'scripts/lib/kinds.mjs', text: "import * as goLive from '../../extras/go_live/index.mjs';" },
  { file: 'scripts/lib/kinds.mjs', text: "  ['matter_briefs', matterBriefs]," },
  { file: 'scripts/lib/kinds.mjs', text: "  ['go_live', goLive]," },
  { file: 'scripts/lib/kinds.mjs', text: "  ['consult', consult]," },
  { file: 'scripts/lib/words.mjs', text: "        needsTurn: { kinds: ['go-live'], stream: f.stream, feature: f.feature }," },
  { file: 'schema/wideawake.schema.json', text: '        "consult": { "type": "object", "x-absent": true, "additionalProperties": false, "required": ["name", "folder", "source", "copy"], "properties": { "name": { "type": "string", "x-kind": "nonempty" }, "folder": { "type": "string", "x-kind": "nonempty" }, "source": { "type": "string", "x-kind": "path" }, "copy": { "type": "string", "x-kind": "path" } } },' },
];

// The files scanned, as paths relative to core/.
function scanned() {
  const out = [];
  const mjs = (dir) => fs.readdirSync(path.join(CORE, dir), { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.mjs')).map((e) => `${dir}/${e.name}`);
  out.push(...mjs('scripts/lib'), ...mjs('scripts'));
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(CORE, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (e.isFile()) out.push(rel);
    }
  };
  for (const dir of ['scripts/handover', 'schema']) if (fs.existsSync(path.join(CORE, dir))) walk(dir);
  return out.sort();
}

// Every hit in one file's text: { file, n, text, term }.
export function scan(file, text) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    for (const [term, re] of TERMS) if (re.test(line)) hits.push({ file, n: i + 1, text: line, term });
  });
  return hits;
}

const allowed = (h) => ALLOWED.some((a) => a.file === h.file && a.text === h.text);
const fmt = (h) => `${h.file}:${h.n} [${h.term}] ${h.text.trim()}`;

test('no file the core scans names an extra, outside the loader lines, the schema extras entries and an owned top-level key', () => {
  const files = scanned();
  assert.ok(files.length > 20, 'the scan found its files');
  const hits = files.flatMap((f) => scan(f, fs.readFileSync(path.join(CORE, f), 'utf8'))).filter((h) => !allowed(h));
  assert.deepEqual(hits.map(fmt), []);
});

test('every allowed entry is hit at least once', () => {
  const hits = scanned().flatMap((f) => scan(f, fs.readFileSync(path.join(CORE, f), 'utf8')));
  const dead = ALLOWED.filter((a) => !hits.some((h) => h.file === a.file && h.text === a.text));
  assert.deepEqual(dead.map((a) => `${a.file}: ${a.text.trim()}`), []);
});

const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

test('the scan catches a planted name in a copy of a scanned file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'names-'));
  made.push(dir);
  const copy = path.join(dir, 'kinds.mjs');
  const original = fs.readFileSync(path.join(CORE, 'scripts/lib/kinds.mjs'), 'utf8');
  fs.writeFileSync(copy, original);
  assert.deepEqual(scan('scripts/lib/kinds.mjs', fs.readFileSync(copy, 'utf8')).filter((h) => !allowed(h)), []);
  for (const planted of ['const a = approved_tests;', "const b = 'consult';", 'const c = extras.guard;', "const d = 'tap';", "const e = 'confirmed';", "const f = 'Zz-tap-off';", 'const g = "x-session";', '- By: Marlo',
    "import * as zz from '../../extras/zz/index.mjs';", "import('./extras/zz.mjs');", 'const h = project.extras?.consult;', 'const i = project.extras.consult;', 'const j = { consult: 1 };']) {
    fs.writeFileSync(copy, `${original}\n${planted}\n`);
    const hits = scan('scripts/lib/kinds.mjs', fs.readFileSync(copy, 'utf8')).filter((h) => !allowed(h));
    assert.equal(hits.length, 1, planted);
    assert.equal(hits[0].text, planted);
  }
});

test('no file under core/ other than kinds.mjs and test files names setExtrasForTest', () => {
  const found = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules' && e.name !== '.git') walk(p);
      } else if (e.isFile() && fs.readFileSync(p, 'utf8').includes('setExtrasForTest')) found.push(path.relative(CORE, p));
    }
  };
  walk(CORE);
  const isTest = (f) => /(^|\/)test\//.test(f) || /\.test\.mjs$/.test(f);
  assert.deepEqual(found.filter((f) => f !== 'scripts/lib/kinds.mjs' && !isTest(f)), []);
});

// A long option such as --session-user is not a trailer suffix;
// a single-dash word still is. The hand-over's line is read from the shipped script.
test('the trailer-suffix term lets a long option through and still catches single-dash words', () => {
  const line = fs.readFileSync(path.join(CORE, 'scripts/handover/check'), 'utf8').split('\n').find((l) => l.includes('--session-user'));
  assert.ok(line, 'the hand-over line with --session-user');
  assert.deepEqual(scan('scripts/handover/check', line), []);
  assert.deepEqual(scan('x', 'run it with --session-user <name>'), []);
  for (const w of ['Turn-session', 'x-confirmed-off', 'y-tap']) assert.deepEqual(scan('x', w).map((h) => h.term), ['trailer suffix'], w);
  const mutant = line.replace('--session-user', '-session-user');
  assert.notEqual(mutant, line);
  assert.deepEqual(scan('scripts/handover/check', mutant).map((h) => h.term), ['trailer suffix']);
  // The earlier pattern, against the same mutant: it caught it too, so the guard keeps its teeth.
  assert.ok(/-(?:tap|confirmed|session)(?:-off)?\b/.test(mutant));
});
