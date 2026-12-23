// The workflow that makes the release page of a version, held to one exact text.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { checkRelease, checkWorkflow, releaseText, workflowText } from './ci-workflow.ts';

const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const UPLOAD = 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2';
const DOWNLOAD = 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2';

const baseline = `# Makes the release page of a version: the git bundle to install from, its SHA-256 and the change log's section.
# Only a pushed tag v* starts it, and a rule on GitHub lets only the owner create tags.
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
    steps:
      - name: Check out
        uses: ${CHECKOUT}
        with:
          persist-credentials: false
          fetch-depth: 0
      - name: Make the bundle and the notes
        run: scripts/release-files "$GITHUB_REF_NAME" out
      - name: Hand them to the next job
        uses: ${UPLOAD}
        with:
          name: release
          path: out
          if-no-files-found: error
          retention-days: 1
  page:
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    needs: files
    permissions:
      contents: write
    steps:
      - name: Fetch the bundle and the notes
        uses: ${DOWNLOAD}
        with:
          name: release
      - name: Make the release page
        run: gh release create "$GITHUB_REF_NAME" "wideawake-\${GITHUB_REF_NAME#v}.bundle" --repo "$GITHUB_REPOSITORY" --verify-tag --title "Wideawake \${GITHUB_REF_NAME#v}" --notes-file notes.md
        env:
          GH_TOKEN: \${{ github.token }}
`;

// One edit, at the first place the text is. The text must be there.
function edit(from: string, to: string): string {
  const at = baseline.indexOf(from);
  if (at < 0) throw new Error(`edit target not found: ${from}`);
  return baseline.slice(0, at) + to + baseline.slice(at + from.length);
}

test('the tracked release.yml is the text releaseText builds', () => {
  const tracked = fs.readFileSync(fileURLToPath(new URL('../.github/workflows/release.yml', import.meta.url)), 'utf8');
  expect(releaseText()).toBe(baseline);
  expect(tracked).toBe(releaseText());
  expect(checkRelease(tracked)).toEqual([]);
});

const changed: [string, () => string][] = [
  ['a second trigger', () => edit("      - 'v*'\n", "      - 'v*'\n  workflow_dispatch:\n")],
  ['a branch as a trigger', () => edit('    tags:\n', '    branches:\n      - main\n    tags:\n')],
  ['a wider permission at the top', () => edit('permissions: {}', 'permissions: write-all')],
  ['a write token in the job that runs the code', () => edit('contents: read', 'contents: write')],
  ['one more permission for the job page', () => edit('contents: write\n', 'contents: write\n      actions: write\n')],
  ['a checkout in page', () => edit('      - name: Fetch', `      - name: Check out\n        uses: ${CHECKOUT}\n      - name: Fetch`)],
  ['a script of the repository in page', () => edit('run: gh release', 'run: scripts/release-files "$GITHUB_REF_NAME" . && gh release')],
  ['an unpinned action', () => edit(DOWNLOAD, 'actions/download-artifact@v8')],
  ['the token in the env of the whole run', () => edit('permissions: {}\n', 'permissions: {}\nenv:\n  GH_TOKEN: ${{ github.token }}\n')],
  ['a run that may be cancelled', () => edit('cancel-in-progress: false', 'cancel-in-progress: true')],
  ['a lost final newline', () => baseline.slice(0, -1)],
  ['the check workflow', () => workflowText()],
];

test.each(changed)('%s is refused, naming the first line that differs', (_, make) => {
  const text = make();
  const got = text.split('\n');
  const want = baseline.split('\n');
  let i = 0;
  while (i < got.length && i < want.length && got[i] === want[i]) i += 1;
  expect(checkRelease(text)).toEqual([`line ${i + 1}: differs from the expected workflow`]);
});

test('checkWorkflow does not accept the release workflow', () => {
  const findings = checkWorkflow(releaseText()).join('\n');
  expect(findings).toMatch(/secrets or a token/);
  expect(findings).toMatch(/permissions/);
});

test('no run line holds an expression', () => {
  for (const line of releaseText().split('\n').filter((l) => l.trimStart().startsWith('run:'))) {
    expect(line).not.toContain('${{');
  }
});
