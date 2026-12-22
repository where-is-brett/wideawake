// land outside: it lands the branch outside/<name>, only when every changed path is
// under an outside entry of main's project file, and never the rule page. Each case runs end to end
// in a throwaway repository on main, through the landing's test entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { readProject, keptList } from '../lib/project.mjs';
import { norm } from '../lib/protected.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { ruleOutside } from '../lib/gate.mjs';
import { overlay } from '../lib/tree.mjs';
import { FIXTURE_YAML } from './fixture.mjs';
import {
  mkTmp, sh, write, commit, head, message, refuses, succeeds, show, branch, landYaml, makeRepo, pieceRepo,
} from './land-kit.mjs';

const OUTSIDE_LINE = 'Not reviewed: land outside lands code the method does not gate, and gated code must not depend on it.';
const TRAILER = 'Reviewed-by: Test Lead';
const MESSAGE = `Add the proof of concept\n\n${TRAILER}`;

const OUTSIDE_YAML = { extra: 'outside:\n  - poc/\n' };
const PAGE_YAML = { protectedList: ['scripts/'], extra: 'outside:\n  - poc/\n  - CLAUDE.md\n' };
const keptListOf = (yaml) => {
  const p = readProject(landYaml(yaml)).value;
  return keptList({ protected: p.protected, root: p.records.root, specs: p.records.specs, plans: p.records.plans, check: p.check });
};
const pageFor =(yaml) => placeRuleBlock('intro\n', readProject(landYaml(yaml)).value).value;

// A repository on main whose project file lists poc/ as outside, with the rule page placed.
function outsideRepo({ yaml = OUTSIDE_YAML, check, files, name = 'outside/tweak' } = {}) {
  const dir = makeRepo({ yaml, check, extra: { 'CLAUDE.md': pageFor(yaml) } });
  if (files) branch(dir, name, [{ files, msg: 'outside work' }]);
  return dir;
}

// A branch whose commit is built by plumbing: each entry is added to the index under exactly the
// path given, whatever the disk's case rules.
function plumbed(dir, name, entries) {
  sh(dir, 'checkout', '-q', '-b', name);
  const scratch = mkTmp('blob-');
  entries.forEach(([p, text], i) => {
    const f = path.join(scratch, `b${i}`);
    fs.writeFileSync(f, text);
    const oid = sh(dir, 'hash-object', '-w', f).trim();
    sh(dir, 'update-index', '--add', '--cacheinfo', `100644,${oid},${p}`);
  });
  sh(dir, 'commit', '-q', '-m', 'plumbed');
  sh(dir, 'checkout', '-q', '-f', 'main');
  sh(dir, 'reset', '-q', '--hard');
}

// The rule itself, on trees: no disk, no merge.
test('ruleOutside refuses a kept path in any case spelling, with the plan wording', () => {
  const before = overlay({ list: () => [], read: () => null }, new Map([['wideawake.yaml', `${FIXTURE_YAML}outside:\n  - poc/\n`]]));
  for (const p of ['Scripts/Check', 'scripts/check']) {
    const r = ruleOutside({ form: 'outside', changed: [p], before, after: overlay(before, new Map([[p, 'x']])) });
    assert.equal(r, `refused: ${p} is kept by the method, and land outside lands no such path`);
  }
});

test('land outside lands only outside paths', () => {
  // a branch adding poc/a.js lands, runs main's check, and keeps the lead's trailers last
  const marker = path.join(mkTmp('marker-'), 'ran');
  const ok = outsideRepo({ check: `echo ran > '${marker}'`, files: { 'poc/a.js': 'a\n' } });
  const r = succeeds(ok, ['outside', 'tweak', '-m', MESSAGE]);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines[0], 'landed outside tweak');
  assert.equal(lines[1], OUTSIDE_LINE);
  assert.match(lines[lines.length - 1], /^Next: /);
  assert.equal(show(ok, 'HEAD', 'poc/a.js'), 'a\n');
  const paragraphs = message(ok).trim().split(/\n\s*\n/);
  assert.ok(paragraphs.includes(OUTSIDE_LINE), paragraphs.join(' | '));
  assert.equal(paragraphs[paragraphs.length - 1], TRAILER);
  assert.ok(fs.existsSync(marker), "main's scripts/check ran");

  // the same with main's check exiting 1
  const failMarker = path.join(mkTmp('marker-'), 'ran');
  const bad = outsideRepo({ check: `echo ran > '${failMarker}'\nexit 1`, files: { 'poc/a.js': 'a\n' } });
  const before = head(bad);
  refuses(bad, ['outside', 'tweak', '-m', MESSAGE], {}, /the check failed/);
  assert.equal(head(bad), before);

  // a path that is not under outside
  const stray = outsideRepo({ files: { 'poc/a.js': 'a\n', 'src/b.txt': 'b\n' } });
  refuses(stray, ['outside', 'tweak'], {}, /src\/b\.txt is not under outside/);

  // a record the method keeps
  const kept = outsideRepo({ files: { 'poc/a.js': 'a\n', 'docs/product/lead.md': 'lead\n' } });
  refuses(kept, ['outside', 'tweak'], {}, /kept by the method/);

  // the check script
  const check = outsideRepo({ files: { 'scripts/check': '#!/bin/sh\nexit 0\n# edited\n' } });
  refuses(check, ['outside', 'tweak'], {}, /kept by the method|is protected/);

  // a new file in a protected folder, spelled in another case: no such folder is in the tree, so
  // the rule is what refuses it
  const vendorYaml = { protectedList: ['scripts/', 'CLAUDE.md', 'vendor/'], extra: 'outside:\n  - poc/\n' };
  const vendorKept = keptListOf(vendorYaml).find((k) => norm(k.path) === 'vendor');
  assert.ok(vendorKept && vendorKept.protected, 'vendor/ is kept and protected here');
  const vendor = outsideRepo({ yaml: vendorYaml });
  plumbed(vendor, 'outside/tweak', [['poc/a.js', 'a\n'], ['Vendor/x.js', 'x\n']]);
  const vendorHead = head(vendor);
  refuses(vendor, ['outside', 'tweak'], {}, /kept by the method|is protected/);
  assert.equal(head(vendor), vendorHead);

  // a new file under the records folder spelled in another case meets the case-collision refusal
  assert.ok(keptListOf(OUTSIDE_YAML).some((k) => norm(k.path) === 'docs/product'), 'docs/product is a path the method keeps here');
  const folded = outsideRepo();
  plumbed(folded, 'outside/tweak', [['poc/a.js', 'a\n'], ['Docs/Product/new.md', 'x\n']]);
  const foldedHead = head(folded);
  refuses(folded, ['outside', 'tweak'], {}, /^land: refused: paths that differ only in case: Docs\/Product\/new\.md docs\/product\/briefs\/order-form\.md$/);
  assert.equal(head(folded), foldedHead);

  // the rule page, whatever outside lists: edited outside the block, and added in another spelling
  const edited = outsideRepo({ yaml: PAGE_YAML, files: { 'CLAUDE.md': pageFor(PAGE_YAML).replace('intro\n', 'other\n') } });
  refuses(edited, ['outside', 'tweak'], {}, /is the rule page/);
  const spelled = outsideRepo({ yaml: PAGE_YAML });
  plumbed(spelled, 'outside/tweak', [['claude.MD', 'page\n']]);
  refuses(spelled, ['outside', 'tweak'], {}, /is the rule page/);

  // the page deleted, moved under an outside folder, and added in a fullwidth spelling
  const page = pageFor(OUTSIDE_YAML);
  const deleted = outsideRepo({ files: { 'CLAUDE.md': null } });
  refuses(deleted, ['outside', 'tweak'], {}, /is the rule page/);
  const moved = outsideRepo({ files: { 'CLAUDE.md': null, 'poc/c.md': page } });
  refuses(moved, ['outside', 'tweak'], {}, /is the rule page/);
  const wide = outsideRepo({ yaml: PAGE_YAML });
  plumbed(wide, 'outside/tweak', [['ＣＬＡＵＤＥ.md', 'page\n']]);
  refuses(wide, ['outside', 'tweak'], {}, /is the rule page/);

  // a page of that name in a folder under outside is a rule page too, and never lands
  const nested = outsideRepo({ files: { 'poc/x/CLAUDE.md': 'notes\n' } });
  const nestedMain = sh(nested, 'rev-parse', 'refs/heads/main').trim();
  refuses(nested, ['outside', 'tweak'], {}, /^land: refused: poc\/x\/CLAUDE\.md is the rule page, which land outside never lands$/);
  assert.equal(sh(nested, 'rev-parse', 'refs/heads/main').trim(), nestedMain);

  // nothing changed from the merge base
  const same = outsideRepo({ files: { 'poc/a.js': 'a\n' } });
  sh(same, 'branch', '-f', 'outside/empty', 'main');
  refuses(same, ['outside', 'empty'], {}, /changes nothing/);

  // a dirty checkout, a conflict with main, and no branch
  const dirty = outsideRepo({ files: { 'poc/a.js': 'a\n' } });
  write(dirty, { 'stray.txt': 'x\n' });
  const dirtyHead = head(dirty);
  const dirtyStatus = sh(dirty, 'status', '--porcelain');
  refuses(dirty, ['outside', 'tweak'], {}, /not clean/);
  assert.equal(head(dirty), dirtyHead);
  assert.equal(sh(dirty, 'status', '--porcelain'), dirtyStatus);
  const conflict = outsideRepo({ files: { 'poc/a.js': 'branch\n' } });
  commit(conflict, { 'poc/a.js': 'main\n' }, 'main changes poc/a.js');
  const conflictHead = head(conflict);
  refuses(conflict, ['outside', 'tweak'], {}, /conflicts/);
  assert.equal(head(conflict), conflictHead);
  assert.equal(sh(conflict, 'status', '--porcelain'), '');
  const none = outsideRepo();
  refuses(none, ['outside', 'tweak'], {}, /no branch outside\/tweak/);

  // end to end: a piece landing refuses a path under outside
  const piece = pieceRepo({ repo: { yaml: OUTSIDE_YAML }, extra: { 'CLAUDE.md': pageFor(OUTSIDE_YAML) }, files: { 'poc/a.js': 'a\n' } });
  refuses(piece, ['piece', 'order-form'], {}, /is under outside/);
});

// No rule page and no .claude folder at any depth under outside, in any
// spelling, and .mcp.json is never an outside entry.
const exactly = (line) => new RegExp(`^${`land: refused: ${line}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const mainTip = (dir) => sh(dir, 'rev-parse', 'refs/heads/main').trim();

test('land outside never lands a rule page or a .claude folder under an outside folder', async (t) => {
  const cases = [
    ['poc/CLAUDE.md', 'poc/CLAUDE.md is the rule page, which land outside never lands'],
    ['poc/.claude/x', 'poc/.claude/x is under .claude/, which land outside never lands'],
    ['poc/ＣＬＡＵＤＥ.md', 'poc/ＣＬＡＵＤＥ.md is the rule page, which land outside never lands'],
    ['poc/.CLAUDE/x', 'poc/.CLAUDE/x is under .claude/, which land outside never lands'],
  ];
  for (const [p, line] of cases) {
    await t.test(p, () => {
      const dir = outsideRepo();
      plumbed(dir, 'outside/tweak', [['poc/a.js', 'a\n'], [p, 'x\n']]);
      const main = mainTip(dir);
      refuses(dir, ['outside', 'tweak'], {}, exactly(line));
      assert.equal(mainTip(dir), main, p);
    });
  }
});

// CLAUDE.local.md is a rule page too, at the top under a matching entry, or
// under an outside folder.
test('land outside never lands CLAUDE.local.md', async (t) => {
  const LOCAL_YAML = { extra: 'outside:\n  - poc/\n  - CLAUDE.local.md\n' };
  assert.deepEqual(readProject(landYaml(LOCAL_YAML)).problems, []);
  const cases = [
    ['CLAUDE.local.md', LOCAL_YAML],
    ['poc/CLAUDE.local.md', OUTSIDE_YAML],
  ];
  for (const [p, yaml] of cases) {
    await t.test(p, () => {
      const dir = outsideRepo({ yaml });
      plumbed(dir, 'outside/tweak', [['poc/a.js', 'a\n'], [p, 'x\n']]);
      const main = mainTip(dir);
      refuses(dir, ['outside', 'tweak'], {}, exactly(`${p} is a rule page, which land outside never lands`));
      assert.equal(mainTip(dir), main, p);
    });
  }
});

test('an outside entry .mcp.json does not load, so land outside refuses it', () => {
  const yaml = { extra: 'outside:\n  - poc/\n  - .mcp.json\n' };
  assert.deepEqual(readProject(landYaml(yaml)).problems, ['wideawake.yaml: outside: ".mcp.json" overlaps ".mcp.json", kept by the method']);
  const dir = makeRepo({ yaml, extra: { 'CLAUDE.md': pageFor(OUTSIDE_YAML) } });
  branch(dir, 'outside/tweak', [{ files: { '.mcp.json': '{}\n' }, msg: 'outside work' }]);
  const main = mainTip(dir);
  refuses(dir, ['outside', 'tweak'], {}, /overlaps "\.mcp\.json", kept by the method/);
  assert.equal(mainTip(dir), main);
});
