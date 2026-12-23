// The workflow that makes the release page of a version, held to one exact text.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkRelease, checkWorkflow, releaseText, workflowText } from './ci-workflow.ts';
import { scratch, sha256, write } from './repo-kit.ts';

const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const UPLOAD = 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2';
const DOWNLOAD = 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2';
const SETUP_NODE = 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0';

const baseline = `# Makes the release page of a version: the git bundle to install from and the dashboard's package, with their SHA-256.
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

// The step of page that checks the two numbers, as it stands in the text.
const NUMBERS = baseline.slice(baseline.indexOf('      - name: Check the numbers'), baseline.indexOf('      - name: Fetch the bundle'));
const without = (part: string): string => edit(part, '');

const changed: [string, () => string][] = [
  ['a second trigger', () => edit("      - 'v*'\n", "      - 'v*'\n  workflow_dispatch:\n")],
  ['a branch as a trigger', () => edit('    tags:\n', '    branches:\n      - main\n    tags:\n')],
  ['a wider permission at the top', () => edit('permissions: {}', 'permissions: write-all')],
  ['a write token in the job that runs the code', () => edit('contents: read', 'contents: write')],
  ['one more permission for the job page', () => edit('contents: write\n', 'contents: write\n      actions: write\n')],
  ['a checkout in page', () => edit('      - name: Fetch', `      - name: Check out\n        uses: ${CHECKOUT}\n      - name: Fetch`)],
  ['a script of the repository in page', () => edit('          version=', '          scripts/release-files "$GITHUB_REF_NAME" .\n          version=')],
  ['an unpinned action', () => edit(DOWNLOAD, 'actions/download-artifact@v8')],
  ['the token in the env of the whole run', () => edit('permissions: {}\n', 'permissions: {}\nenv:\n  GH_TOKEN: ${{ github.token }}\n')],
  ['a run that may be cancelled', () => edit('cancel-in-progress: false', 'cancel-in-progress: true')],
  ['a lost final newline', () => baseline.slice(0, -1)],
  ['the check workflow', () => workflowText()],
  ['a write token in the job package', () => edit('  package:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 10\n    permissions:\n      contents: read', '  package:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 10\n    permissions:\n      contents: write')],
  ['a page that does not wait for the package', () => edit('needs: [files, package]', 'needs: files')],
  ['an install that runs the scripts of packages', () => edit('npm ci --ignore-scripts', 'npm ci')],
  ['the package fetched into the folder of the bundle', () => edit('          path: package\n', '          path: release\n')],
  ['the bundle fetched by its name', () => edit('artifact-ids: ${{ needs.files.outputs.id }}', 'name: release')],
  ['the package fetched by its name', () => edit('artifact-ids: ${{ needs.package.outputs.id }}', 'name: package')],
  ['no number given out by files', () => edit('    outputs:\n      id: ${{ steps.hand.outputs.artifact-id }}\n', '')],
  ['no step that checks the numbers', () => without(NUMBERS)],
  ['the numbers checked after the fetching', () => without(NUMBERS).replace('      - name: Make the release page\n', () => `${NUMBERS}      - name: Make the release page\n`)],
  ['an install step in files', () => edit('      - name: Make the bundle', '      - name: Install\n        run: npm ci --ignore-scripts\n      - name: Make the bundle')],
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

// The shell of a step of the job page, out of its `run: |` block.
function shellOf(step: string): string {
  const lines = releaseText().split('\n');
  let at = lines.indexOf(`      - name: ${step}`);
  if (at < 0) throw new Error(`no step: ${step}`);
  while (at < lines.length && lines[at] !== '        run: |') at += 1;
  if (at === lines.length) throw new Error(`no block of shell in: ${step}`);
  const block: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.startsWith('          ')) break;
    block.push(line.slice(10));
  }
  return `${block.join('\n')}\n`;
}

// Run as the runner runs it, with bash -e.
const shell = (step: string, dir: string, env: Record<string, string>) =>
  spawnSync('/bin/bash', ['-e', '-c', shellOf(step)], { cwd: dir, env });

const NAME = 'wideawake-1.2.3.tgz';
const BUNDLE = 'wideawake-1.2.3.bundle';
const GOOD: Record<string, string> = { 'release/notes.md': 'The notes.\n', [`release/${BUNDLE}`]: 'A bundle.\n', [`package/${NAME}`]: 'A package.\n' };

// The step that makes the page, with a stand-in gh that notes its call, and one for sha256sum where the Mac has none.
function page(files: Record<string, string>, change: (dir: string) => void = () => {}, sha256sum?: string): { code: number | null; calls: string[]; dir: string } {
  const dir = scratch();
  const bin = scratch();
  const calls = path.join(bin, 'calls');
  const stub = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  stub('gh', 'printf \'%s\\n\' "$*" >> "$CALLS"');
  if (sha256sum !== undefined) stub('sha256sum', sha256sum);
  else if (!['/usr/bin/sha256sum', '/bin/sha256sum'].some((p) => fs.existsSync(p))) stub('sha256sum', 'exec /usr/bin/shasum -a 256 "$@"');
  write(dir, files);
  change(dir);
  const got = shell('Make the release page', dir, { PATH: `${bin}:/usr/bin:/bin`, CALLS: calls, GITHUB_REF_NAME: 'v1.2.3', GITHUB_REPOSITORY: 'sample/project' });
  return { code: got.status, calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean) : [], dir };
}

test('the page is made with both files, and its text says what the package is and its hash', () => {
  const got = page(GOOD);
  expect(got.code).toBe(0);
  expect(got.calls).toEqual([
    `release create v1.2.3 release/${BUNDLE} package/${NAME} --repo sample/project --verify-tag --title Wideawake 1.2.3 --notes-file page.md`,
  ]);
  expect(fs.readFileSync(path.join(got.dir, 'page.md'), 'utf8')).toBe(
    'The notes.\n\n' +
      `**The dashboard's package:** \`${NAME}\`, for a dashboard in a project of your own. [The guide](https://github.com/sample/project/blob/v1.2.3/docs/guide/dashboard.md) says how.\n\n` +
      `SHA-256 of \`${NAME}\`, which shows that you have the file made here, not that its contents are safe: \`${sha256('A package.\n')}\`\n`,
  );
});

const all = (name: string, content: string | null): Record<string, string> => {
  const files = { ...GOOD };
  if (content === null) delete files[name];
  else files[name] = content;
  return files;
};
const instead = (make: (at: string) => void) => (dir: string) => {
  const at = path.join(dir, 'package', NAME);
  fs.rmSync(at);
  make(at);
};

const spoilt: [string, Record<string, string>, ((dir: string) => void)?][] = [
  ['no notes', all('release/notes.md', null)],
  ['empty notes', all('release/notes.md', '')],
  ['no bundle', all(`release/${BUNDLE}`, null)],
  ['an empty bundle', all(`release/${BUNDLE}`, '')],
  ['no folder of the package', all(`package/${NAME}`, null)],
  ['an empty folder of the package', all(`package/${NAME}`, null), (dir) => fs.mkdirSync(path.join(dir, 'package'))],
  ['an empty package', all(`package/${NAME}`, '')],
  ['a second file beside the package', all('package/notes.md', 'Other notes.\n')],
  ['another bundle beside the package', all(`package/${BUNDLE}`, 'Another.\n')],
  ['a hidden file beside the package', all('package/.hidden', 'Here.\n')],
  ['a package of another name', { ...all(`package/${NAME}`, null), 'package/wideawake-1.2.4.tgz': 'A package.\n' }],
  ['a link in the place of the package', GOOD, instead((at) => fs.symlinkSync('../release/notes.md', at))],
  ['a folder of the name of the package', GOOD, instead((at) => write(at, { inside: 'Here.\n' }))],
];

test.each(spoilt)('no page is made with %s', (_, files, change) => {
  const got = page(files, change);
  expect(got.code).not.toBe(0);
  expect(got.calls).toEqual([]);
});

test('no page is made when the hash cannot be taken', () => {
  const got = page(GOOD, undefined, 'exit 1');
  expect(got.code).not.toBe(0);
  expect(got.calls).toEqual([]);
});

const numbers = (env: Record<string, string>) => shell('Check the numbers of the two artifacts', scratch(), { PATH: '/usr/bin:/bin', ...env }).status;

test('two artifact numbers pass the first step of page', () => {
  expect(numbers({ FILES_ID: '12', PACKAGE_ID: '3456789012' })).toBe(0);
});

test.each(['FILES_ID', 'PACKAGE_ID'])('the first step of page ends for a %s that is not one number', (name) => {
  for (const value of ['', 'abc', '12a', ' 12', '1 2', '1\n2', '12\n', '1,2']) {
    expect(numbers({ FILES_ID: '12', PACKAGE_ID: '34', [name]: value })).not.toBe(0);
  }
});

test('the shell of page holds no expression', () => {
  for (const step of ['Check the numbers of the two artifacts', 'Make the release page']) {
    expect(shellOf(step)).not.toContain('${{');
  }
});

test('no run line holds an expression', () => {
  for (const line of releaseText().split('\n').filter((l) => l.trimStart().startsWith('run:'))) {
    expect(line).not.toContain('${{');
  }
});
