// Planning records, the upgrade row: a project made on the version before planning records lands the
// upgrade to a version copy of this tree, and then reads as having no roadmap yet. The upgrade rig
// is a local copy of the one in upgrade.test.mjs, over the install kit; nothing here reads or
// writes the real home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { cleanEnv } from '../lib/tree.mjs';
import { mkTmp, sh, write, succeeds, row, BRIEF, turn, brief, PRINCIPAL_ANSWER, makeRepo, landYaml } from './land-kit.mjs';
import { tmpHome, versionCopy, wideawakeRepo } from './install-kit.mjs';
import { PROJECT_CHECK, holdScripts } from './handover-kit.mjs';

const STATUS_CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'status.mjs');

const OLD_HASH = `sha256:${'a'.repeat(64)}`;
const PAGE = '# Rules\n\nPlain text of the project.\n';
const WORDS = 'Principal-words: order-form#T1: "ship it" (2026-11-22)';

const yamlOn = (version, hash = OLD_HASH) => landYaml({ check: PROJECT_CHECK })
  .replace(/^wideawake: .*$/m, `wideawake: ${version}   # pinned here`)
  .replace(/^core_hash: .*$/m, `core_hash: ${hash}  # of that version`);
const pageFor = (yaml) => placeRuleBlock(PAGE, readProject(yaml).value).value;

// A project on 0.1.0 in today's record shape, with the principal's turn T1 answered, a stand-in home
// holding 0.1.1 (a copy of this tree), and a wideawake repository whose change log has its entry.
function scenario() {
  const from = '0.1.0';
  const to = '0.1.1';
  const home = tmpHome();
  const tmp = mkTmp('tmp-');
  const copy = versionCopy(home, to);
  const upstream = wideawakeRepo([{ version: to, hash: copy.hash }]);
  const yaml = yamlOn(from);
  const protectedPaths = ['CLAUDE.md', 'wideawake.yaml'];
  // a second piece with an open brief whose one turn waits on the principal, so principal_list has an item
  const dir = makeRepo({
    rows: [row('order-form'), row('pay-online')],
    turns: [turn(1, { needs: 'Marlo', answer: '', protectedPaths })],
    extra: {
      'wideawake.yaml': yaml,
      'CLAUDE.md': pageFor(yaml),
      'docs/product/briefs/pay-online.md': brief({ name: 'pay-online', turns: [turn(1, { needs: 'Marlo', answer: '' })] }),
    },
  });
  holdScripts(dir);
  write(dir, { [BRIEF]: brief({ turns: [turn(1, { needs: 'Marlo', answer: PRINCIPAL_ANSWER, protectedPaths })], state: 'closed' }) });
  return { home, tmp, copy, upstream, dir, from, to, yaml, env: { HOME: home, TMPDIR: tmp }, msgs: mkTmp('msg-') };
}

function argvOf(s) {
  const file = path.join(s.msgs, 'message.txt');
  fs.writeFileSync(file, `Move to a new version\n\n${WORDS}\n`);
  return ['upgrade', s.to, '--from', s.upstream, '-F', file];
}

// The status command on the project's checkout, as a person runs it.
const status = (dir, ...args) => spawnSync(process.execPath, [STATUS_CLI, ...args], { cwd: dir, encoding: 'utf8', env: cleanEnv(dir) });

// The status files of this project after the landing, as written by the code of the version before
// planning records, run on the same records. They are pasted here, not computed, so a
// change in what this tree writes for a project without the new sections shows as a difference.
const GOLDEN_JSON = "{\n  \"streams\": [\n    {\n      \"stream\": \"tea-stand\",\n      \"summary\": \"A small stand\",\n      \"state\": \"active\",\n      \"scope_agreed\": true,\n      \"state_text\": \"Building. Updated 2026-11-25.\",\n      \"state_date\": \"2026-11-25\"\n    }\n  ],\n  \"features\": [\n    {\n      \"stream\": \"tea-stand\",\n      \"feature\": \"Orders\",\n      \"key\": \"orders\",\n      \"why\": \"Orders at the till.\",\n      \"state_line\": \"Started, 2026-11-24\",\n      \"state_date\": \"2026-11-24\",\n      \"live\": null\n    }\n  ],\n  \"pieces\": [\n    {\n      \"piece\": \"order-form\",\n      \"stream\": \"tea-stand\",\n      \"feature\": \"orders\",\n      \"status\": \"next\",\n      \"decides\": \"lead\",\n      \"after\": [],\n      \"agreed\": \"\",\n      \"design_doc\": \"\",\n      \"plan\": \"\",\n      \"replaces\": \"\"\n    },\n    {\n      \"piece\": \"pay-online\",\n      \"stream\": \"tea-stand\",\n      \"feature\": \"orders\",\n      \"status\": \"next\",\n      \"decides\": \"lead\",\n      \"after\": [],\n      \"agreed\": \"\",\n      \"design_doc\": \"\",\n      \"plan\": \"\",\n      \"replaces\": \"\"\n    }\n  ],\n  \"index\": [],\n  \"principal_list\": [\n    {\n      \"brief\": \"pay-online\",\n      \"turn\": \"T1\",\n      \"question\": \"Question 1?\",\n      \"options\": \"a; b\",\n      \"proposed\": \"a\",\n      \"basis\": \"guess\",\n      \"if_otherwise\": \"change it\",\n      \"meanwhile\": \"use a\",\n      \"asked\": \"2026-11-21\",\n      \"where_this_sits\": \"Here.\",\n      \"what_it_is_for\": \"Something.\",\n      \"holds_up\": 1\n    }\n  ],\n  \"feed\": {\n    \"open\": [\n      {\n        \"brief\": \"pay-online\",\n        \"kind\": \"piece\",\n        \"stream\": \"tea-stand\",\n        \"feature\": \"orders\",\n        \"piece\": \"pay-online\",\n        \"updated\": \"2026-11-21\",\n        \"turns\": [\n          {\n            \"n\": 1,\n            \"question\": \"Question 1?\",\n            \"needs\": \"Marlo\",\n            \"asked\": \"2026-11-21\",\n            \"answer\": {\n              \"kind\": \"none\"\n            }\n          }\n        ]\n      }\n    ],\n    \"closed\": [\n      {\n        \"brief\": \"order-form\",\n        \"closed\": \"2026-11-21\",\n        \"turns\": 1,\n        \"principal\": 1,\n        \"lead\": 0,\n        \"void\": 0\n      }\n    ]\n  },\n  \"warnings\": []\n}\n";
const GOLDEN_MD = "# Status\n\nGenerated by `scripts/status` from the records. Do not edit.\n\n## Warnings\n\nNone.\n\n## Streams\n\n- tea-stand (active): A small stand Building. Updated 2026-11-25.\n\n### tea-stand\n\n- Orders: Started, 2026-11-24\n\n| Piece | Feature | Status | Decides | After | Design doc |\n|---|---|---|---|---|---|\n| order-form | orders | next | lead |  |  |\n| pay-online | orders | next | lead |  |  |\n\n## Index of design docs\n\nNone.\n";

// The keys status.json has today, on a project whose top page has neither new section.
const TODAY = ['streams', 'features', 'pieces', 'index', 'principal_list', 'feed', 'warnings'];

test('a project made on the version before lands the upgrade and reads as no roadmap yet', () => {
  const s = scenario();
  // the upgrade lands, in one commit, to the version copy of this tree
  succeeds(s.dir, argvOf(s), s.env);
  assert.match(sh(s.dir, 'show', 'HEAD:wideawake.yaml'), /^wideawake: 0\.1\.1 {3}# pinned here$/m);
  assert.equal(sh(s.dir, 'status', '--porcelain', '-uall'), '');
  // the status files the landing committed equal the golden, byte for byte
  assert.equal(sh(s.dir, 'show', 'HEAD:docs/product/status.json'), GOLDEN_JSON);
  assert.equal(sh(s.dir, 'show', 'HEAD:docs/product/status.md'), GOLDEN_MD);
  // status prints that there is no roadmap yet, and no problem or warning line
  const r = status(s.dir);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.equal(r.stderr, '');
  assert.equal(r.stdout, 'wrote docs/product/status.json and docs/product/status.md\nno roadmap yet\n');
  // status --check exits 0 with no output
  const c = status(s.dir, '--check');
  assert.equal(c.status, 0, `${c.stdout}${c.stderr}`);
  assert.equal(c.stdout, '');
  assert.equal(c.stderr, '');
  // status.json has today's seven keys and no plan
  const json = JSON.parse(fs.readFileSync(path.join(s.dir, 'docs/product/status.json'), 'utf8'));
  assert.deepEqual(Object.keys(json), TODAY);
  assert.equal('plan' in json, false);
  // status.md has no Plan section
  const md = fs.readFileSync(path.join(s.dir, 'docs/product/status.md'), 'utf8');
  assert.equal(/^## Plan$/m.test(md), false);
  // status write mode left both files as the golden, and the tree clean
  assert.equal(fs.readFileSync(path.join(s.dir, 'docs/product/status.json'), 'utf8'), GOLDEN_JSON);
  assert.equal(md, GOLDEN_MD);
  assert.equal(sh(s.dir, 'status', '--porcelain', '-uall'), '');
});
