// Holds each of the two workflow files to one exact text: check.yml, built here from the parts of scripts/check,
// and release.yml. Any other text is refused: the first line that differs is named, and for check.yml what is
// dangerous in it is named as well.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { PARTS } from './check-parts.ts';

const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const SETUP_NODE = 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0';
const UPLOAD = 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2';
const DOWNLOAD = 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2';
const ACTIONS = ['actions/checkout', 'actions/setup-node'];
// The core's installer tests need a Node that the account running them cannot write. This is the one use of sudo.
const ROOT_NODE = 'sudo install -d -o root -g wheel -m 755 /Library/wideawake-node && sudo install -o root -g wheel -m 555 $(which node) /Library/wideawake-node/node && ls -lde / /Library /Library/wideawake-node /Library/wideawake-node/node';

const HEADER = `# Runs scripts/check on hosted runners for every pull request and every push to main or to a piece branch:
# seven macOS jobs side by side, one for each part in scripts/check-parts.ts, each with its test totals.
# The job named check is the one result: it is green only if all seven succeeded.
# It has no secret and no deploy step, and its token is read-only.
# scripts/ci-workflow.ts builds this file and refuses any other text.
name: check

on:
  pull_request:
  push:
    branches:
      - main
      - piece/**

permissions:
  contents: read

concurrency:
  group: \${{ github.workflow }}-\${{ github.ref }}
  cancel-in-progress: \${{ github.ref != 'refs/heads/main' }}

jobs:
`;

const partJob = (part: string): string => `  ${part}:
    runs-on: macos-26
    timeout-minutes: 90
    steps:
      - name: Check out
        uses: ${CHECKOUT}
        with:
          persist-credentials: false
          fetch-depth: 0
      - name: Set up Node
        uses: ${SETUP_NODE}
        with:
          node-version: '26'
          package-manager-cache: false
      - name: Install
        run: npm ci --ignore-scripts
      # Node on the runner belongs to the account that runs the tests, and the installer in core/ rightly refuses
      # such a Node. So a copy goes where only root can write. This is the one use of sudo. The variable below
      # makes the tests that install fail, not skip, if the copy did not come out that way.
      - name: Copy Node to a folder of root
        run: ${ROOT_NODE}
      - name: Check
        run: PATH=/Library/wideawake-node:$PATH scripts/check --part ${part}
        env:
          WRANGLER_SEND_METRICS: false
          CHECK_REPORTS: \${{ runner.temp }}/reports
          WIDEAWAKE_REQUIRE_CLEAN_NODE: 1
      - name: Count the tests
        run: node scripts/test-count.ts \${{ runner.temp }}/reports --part ${part}
`;

// GitHub counts a skipped job as passed, so this one runs always and looks at each result itself.
const resultJob = (parts: string[]): string => `  check:
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    needs:
${parts.map((p) => `      - ${p}\n`).join('')}    if: \${{ always() }}
    steps:
      - name: Every part succeeded
        run: test "\${{ join(needs.*.result, ' ') }}" = "${parts.map(() => 'success').join(' ')}"
`;

export function workflowText(): string {
  const parts = PARTS.map((p) => p.name);
  return HEADER + parts.map(partJob).join('') + resultJob(parts);
}

// The job page holds the one token that can write, so it has no checkout and no code of this repository.
// The compiler of the package comes from npm, so the package has a job of its own: not in files, where it could
// change the bundle, and not in page. The jobs of a run share one store of artifacts, where such a job could delete
// an artifact and make another under its name. So page takes each by the number that the job which made it gives
// out, into a folder of its own, and takes one file from the package, by its name. It writes the lines about the
// package itself, so that nothing from that job is text on the page.
const RELEASE = `# Makes the release page of a version: the git bundle to install from and the dashboard's package, with their SHA-256.
# Only a pushed tag v* starts it, and a rule on GitHub keeps every tag closed until the owner opens one.
# The token that can write is in the job page alone, which checks nothing out and runs no code from this repository.
name: release

on:
  push:
    tags:
      - 'v*'

permissions: {}

concurrency:
  group: \${{ github.workflow }}-\${{ github.ref }}
  cancel-in-progress: false

jobs:
  files:
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    permissions:
      contents: read
    outputs:
      id: \${{ steps.hand.outputs.artifact-id }}
    steps:
      - name: Check out
        uses: ${CHECKOUT}
        with:
          persist-credentials: false
          fetch-depth: 0
      - name: Make the bundle and the notes
        run: scripts/release-files "$GITHUB_REF_NAME" out
      - name: Hand them to the next job
        id: hand
        uses: ${UPLOAD}
        with:
          name: release
          path: out
          if-no-files-found: error
          retention-days: 1
  package:
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    permissions:
      contents: read
    outputs:
      id: \${{ steps.hand.outputs.artifact-id }}
    steps:
      - name: Check out
        uses: ${CHECKOUT}
        with:
          persist-credentials: false
          fetch-depth: 0
      - name: Set up Node
        uses: ${SETUP_NODE}
        with:
          node-version: '26'
          package-manager-cache: false
      - name: Install
        run: npm ci --ignore-scripts
      - name: Make the package
        run: scripts/release-package "$GITHUB_REF_NAME" out
      - name: Hand them to the next job
        id: hand
        uses: ${UPLOAD}
        with:
          name: package
          path: out
          if-no-files-found: error
          retention-days: 1
  page:
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    needs: [files, package]
    permissions:
      contents: write
    steps:
      - name: Check the numbers of the two artifacts
        env:
          FILES_ID: \${{ needs.files.outputs.id }}
          PACKAGE_ID: \${{ needs.package.outputs.id }}
        run: |
          [[ $FILES_ID =~ ^[0-9]+$ ]] || { echo 'the job files gave no artifact number' >&2; exit 1; }
          [[ $PACKAGE_ID =~ ^[0-9]+$ ]] || { echo 'the job package gave no artifact number' >&2; exit 1; }
      - name: Fetch the bundle and the notes
        uses: ${DOWNLOAD}
        with:
          artifact-ids: \${{ needs.files.outputs.id }}
          path: release
      - name: Fetch the package
        uses: ${DOWNLOAD}
        with:
          artifact-ids: \${{ needs.package.outputs.id }}
          path: package
      - name: Make the release page
        run: |
          version=\${GITHUB_REF_NAME#v}
          bundle=wideawake-$version.bundle
          file=wideawake-$version.tgz
          test -s release/notes.md
          test -s "release/$bundle"
          test "$(ls -A package)" = "$file"
          test -f "package/$file"
          test ! -L "package/$file"
          test -s "package/$file"
          sum=$(sha256sum "package/$file")
          cat release/notes.md > page.md
          echo >> page.md
          echo "**The dashboard's package:** \\\`$file\\\`, for a dashboard in a project of your own. [The guide](https://github.com/$GITHUB_REPOSITORY/blob/$GITHUB_REF_NAME/docs/guide/dashboard.md) says how." >> page.md
          echo >> page.md
          echo "SHA-256 of \\\`$file\\\`, which shows that you have the file made here, not that its contents are safe: \\\`\${sum%% *}\\\`" >> page.md
          gh release create "$GITHUB_REF_NAME" "release/$bundle" "package/$file" --repo "$GITHUB_REPOSITORY" --verify-tag --title "Wideawake $version" --notes-file page.md
        env:
          GH_TOKEN: \${{ github.token }}
`;

export function releaseText(): string {
  return RELEASE;
}

// The finding for a text that is not the expected one: its first line that differs.
function difference(text: string, expected: string): string[] {
  if (text === expected) return [];
  const got = text.split('\n');
  const want = expected.split('\n');
  let first = 0;
  while (first < got.length && first < want.length && got[first] === want[first]) first += 1;
  return [`line ${first + 1}: differs from the expected workflow`];
}

export function checkWorkflow(text: string): string[] {
  const found = difference(text, workflowText());
  return found.length === 0 ? [] : [...found, ...dangers(text)];
}

export function checkRelease(text: string): string[] {
  return difference(text, releaseText());
}

// Names what is dangerous in a text that is already refused. It is not a YAML reader: it follows keys by indent.
function dangers(text: string): string[] {
  const findings: string[] = [];
  const found = (n: number, msg: string) => findings.push(n > 0 ? `line ${n}: ${msg}` : msg);
  const stack: Array<{ indent: number; key: string }> = [];
  let contentsRead = false;

  text.split('\n').forEach((raw, i) => {
    const n = i + 1;
    // Secrets and the token are refused anywhere, comments included.
    if (/secrets|GITHUB_TOKEN|github\.token/i.test(raw)) found(n, 'secrets or a token');
    let body = raw.trimEnd();
    if (body.trimStart().startsWith('#')) return;
    // Looked for before a comment is cut: a hash inside quotes starts none. The one allowed use of the tool's
    // name is the line that switches its metrics off.
    if (body.trim() !== 'WRANGLER_SEND_METRICS: false' && /wrangler|deploy|publish|git push|\bgh\b/i.test(body)) found(n, 'a deploy or publish word');
    let comment = '';
    const hash = body.search(/\s#/);
    if (hash >= 0) {
      comment = body.slice(hash).trim();
      body = body.slice(0, hash).trimEnd();
    }
    if (/self-hosted/i.test(body)) found(n, 'self-hosted');

    // A key may stand in quotes.
    const key = /^( *)(- +)?(["']?)([A-Za-z0-9_.-]+)\3:(?: +(.*))?$/.exec(body);
    if (!key) return;
    const indent = key[1].length + (key[2] ?? '').length;
    const k = key[4];
    const value = (key[5] ?? '').trim();
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) stack.pop();
    const parents = stack.map((f) => f.key).join('.');
    stack.push({ indent, key: k });

    if (k === 'uses') checkUses(n, value, comment, found);
    if (k === 'permissions') {
      if (parents !== '') found(n, 'permissions outside the top level');
      else if (value !== '') found(n, 'permissions must be a block with contents: read');
    }
    if (parents === 'permissions') {
      if (k === 'contents' && value === 'read') contentsRead = true;
      else found(n, 'permissions must be exactly contents: read');
    }
    if (parents === '' && k === 'on' && value !== '') found(n, 'on must be a block of triggers');
    if (parents === 'on' && k !== 'pull_request' && k !== 'push') found(n, `the trigger ${k} is not allowed`);
  });

  if (!contentsRead) found(0, 'permissions must be exactly contents: read');
  return findings;
}

function checkUses(n: number, value: string, comment: string, found: (n: number, msg: string) => void): void {
  const m = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([0-9a-f]{40})$/.exec(value);
  if (!m) { found(n, 'uses must be owner/name@ then a 40-hex commit'); return; }
  if (!ACTIONS.includes(m[1])) found(n, `the action ${m[1]} is not allowed`);
  if (!/^# v\d+(\.\d+)*$/.test(comment)) found(n, 'uses needs a "# v1.2.3" version comment');
}

if (import.meta.main) {
  const file = process.argv[2] ?? fileURLToPath(new URL('../.github/workflows/check.yml', import.meta.url));
  const findings = checkWorkflow(readFileSync(file, 'utf8'));
  for (const f of findings) console.error(f);
  process.exit(findings.length === 0 ? 0 : 1);
}
