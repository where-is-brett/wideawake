import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkWorkflow } from './ci-workflow.ts';

const CHECKOUT = '3d3c42e5aac5ba805825da76410c181273ba90b1';
const SETUP_NODE = '8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce';

const baseline = `name: check

on:
  pull_request:
  push:
    branches:
      - main

permissions:
  contents: read

concurrency:
  group: \${{ github.workflow }}-\${{ github.ref }}
  cancel-in-progress: true

jobs:
  check:
    runs-on: macos-26
    timeout-minutes: 180
    steps:
      - name: Check out
        uses: actions/checkout@${CHECKOUT} # v7.0.1
        with:
          persist-credentials: false
          fetch-depth: 0
      - name: Set up Node
        uses: actions/setup-node@${SETUP_NODE} # v7.2.0
        with:
          node-version: '26'
          package-manager-cache: false
      - name: Install
        run: npm ci --ignore-scripts
      - name: Check
        run: scripts/check
        env:
          WRANGLER_SEND_METRICS: false
          CHECK_REPORTS: \${{ runner.temp }}/reports
      - name: Count the tests
        run: node scripts/test-count.ts \${{ runner.temp }}/reports
`;

// One edit: the text must be there exactly once, so a typo in a case cannot hide as "no change".
function edit(from: string, to: string, text: string = baseline): string {
  const parts = text.split(from);
  if (parts.length !== 2) throw new Error(`edit target found ${parts.length - 1} times: ${from}`);
  return parts.join(to);
}

const ch = (code: number) => String.fromCharCode(code);

describe('the shipped workflow', () => {
  it('has no finding', () => {
    const text = readFileSync(fileURLToPath(new URL('../.github/workflows/check.yml', import.meta.url)), 'utf8');
    expect(checkWorkflow(text)).toEqual([]);
  });
});

describe('the baseline', () => {
  it('has no finding', () => {
    expect(checkWorkflow(baseline)).toEqual([]);
  });
  it('ignores a whole-line comment that names deploy words', () => {
    const text = edit('permissions:\n  contents: read\n', '# no deploy step: not wrangler, not publish, not git push, not gh pr\npermissions:\n  contents: read\n');
    expect(checkWorkflow(text)).toEqual([]);
  });
  it('refuses secrets named in a comment', () => {
    const text = edit('permissions:\n  contents: read\n', '# uses secrets.X\npermissions:\n  contents: read\n');
    expect(checkWorkflow(text).some((f) => /secret/i.test(f))).toBe(true);
  });
  it('refuses GITHUB_TOKEN named in a comment', () => {
    const text = edit('permissions:\n  contents: read\n', '# uses GITHUB_TOKEN\npermissions:\n  contents: read\n');
    expect(checkWorkflow(text).some((f) => /token/i.test(f))).toBe(true);
  });
  it('accepts a timeout of exactly 360', () => {
    expect(checkWorkflow(edit('timeout-minutes: 180', 'timeout-minutes: 360'))).toEqual([]);
  });
  it('returns plain strings', () => {
    const findings = checkWorkflow(edit('runs-on: macos-26', 'runs-on: macos-latest'));
    expect(findings.length).toBeGreaterThan(0);
    for (const f of findings) expect(typeof f).toBe('string');
  });
});

const installStep = '      - name: Install\n        run: npm ci --ignore-scripts\n';
const checkoutStep = '      - name: Check out\n';

// [name, the one-edit variant, the finding it must produce]
const mutants: Array<[string, () => string, RegExp]> = [
  // Secrets and tokens
  ['a secrets reference in an env', () => edit('WRANGLER_SEND_METRICS: false', 'WRANGLER_SEND_METRICS: ${{ secrets.MADE_UP }}'), /secret/i],
  ['the word secrets as a key', () => edit('permissions:\n  contents: read\n', 'permissions:\n  contents: read\nsecrets: inherit\n'), /secret/i],
  ['GITHUB_TOKEN in an env', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: ${{ runner.temp }}/reports\n          GITHUB_TOKEN: made-up'), /token/i],
  // Expressions
  ['an event title expression', () => edit('name: Check out', 'name: ${{ github.event.pull_request.title }}'), /expression/i],
  ['an env expression', () => edit('WRANGLER_SEND_METRICS: false', 'WRANGLER_SEND_METRICS: ${{ env.MADE_UP }}'), /expression/i],
  ['a github.head_ref expression', () => edit('run: scripts/check', 'run: scripts/check ${{ github.head_ref }}'), /expression/i],
  ['a format() expression reading the token', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', "CHECK_REPORTS: ${{ format('{0}', github.token) }}"), /expression/i],
  ['a toJSON expression', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: ${{ toJSON(github) }}'), /expression/i],
  ['an expression with an operator', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: ${{ github.ref || github.token }}'), /expression/i],
  ['two expressions on a line, one of them not allowed', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: ${{ github.ref }} ${{ github.token }}'), /expression/i],
  ['an unclosed expression', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: ${{ runner.temp /reports'), /expression/i],
  // Quotes
  ['a hash inside a quoted value hiding a secret', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: "${{ runner.temp }}/reports # ${{ secrets.MADE_UP }}"'), /quote/i],
  ['double quotes on the node version', () => edit("node-version: '26'", 'node-version: "26"'), /quote/i],
  ['a quote somewhere new', () => edit('name: Install', "name: 'Install'"), /quote/i],
  // uses
  ['an action pinned to a tag', () => edit(`actions/checkout@${CHECKOUT} # v7.0.1`, 'actions/checkout@v7 # v7.0.1'), /uses/i],
  ['an action pinned to a branch', () => edit(`actions/checkout@${CHECKOUT} # v7.0.1`, 'actions/checkout@main # v7.0.1'), /uses/i],
  ['a 39-hex commit', () => edit(CHECKOUT, CHECKOUT.slice(0, 39)), /uses/i],
  ['a 41-hex commit', () => edit(CHECKOUT, `${CHECKOUT}0`), /uses/i],
  ['an upper-case commit', () => edit(CHECKOUT, CHECKOUT.toUpperCase()), /uses/i],
  ['a missing version comment', () => edit(`${CHECKOUT} # v7.0.1`, CHECKOUT), /version comment/i],
  ['a version comment that is not a version', () => edit('# v7.2.0', '# latest'), /version comment/i],
  ['a third-party action pinned by commit', () => edit(`actions/setup-node@${SETUP_NODE} # v7.2.0`, 'made-up-org/setup-thing@0123456789abcdef0123456789abcdef01234567 # v1.0.0'), /action/i],
  ['another action from the same owner', () => edit(`actions/setup-node@${SETUP_NODE} # v7.2.0`, 'actions/cache@0123456789abcdef0123456789abcdef01234567 # v4.0.0'), /action/i],
  ['a local action', () => edit(`actions/setup-node@${SETUP_NODE} # v7.2.0`, './.github/actions/made-up'), /uses/i],
  ['a docker action', () => edit(`actions/setup-node@${SETUP_NODE} # v7.2.0`, 'docker://alpine:3'), /uses/i],
  // YAML outside the subset
  ['a run block scalar with a pipe', () => edit('run: npm ci --ignore-scripts', 'run: |\n          npm ci --ignore-scripts'), /block scalar/i],
  ['a run folded scalar', () => edit('run: npm ci --ignore-scripts', 'run: >\n          npm ci --ignore-scripts'), /block scalar/i],
  ['a YAML anchor', () => edit('persist-credentials: false', 'persist-credentials: &keep false'), /anchor/i],
  ['a YAML alias', () => edit('package-manager-cache: false', 'package-manager-cache: *keep'), /anchor|alias/i],
  ['a flow mapping', () => edit('with:\n          persist-credentials: false', 'with: { persist-credentials: false }'), /flow/i],
  ['a flow sequence', () => edit('branches:\n      - main', 'branches: [main]'), /flow/i],
  ['a tab', () => edit('    timeout-minutes: 180', '\ttimeout-minutes: 180'), /tab/i],
  ['a second document', () => `${baseline}---\nname: other\n`, /document marker/i],
  ['a document start marker first', () => `---\n${baseline}`, /document marker/i],
  // Characters outside plain ASCII text
  ['a carriage return in a comment hiding a key', () => edit('  contents: read\n', '  contents: read\n  # note\r  actions: write\n'), /character/i],
  ['a carriage return mid-line', () => edit('name: Check out', 'name: Check\rout'), /character/i],
  ['CRLF line ends', () => baseline.replace(/\n/g, '\r\n'), /character/i],
  ['a next-line character in a comment', () => edit('permissions:\n', `# note${ch(0x85)}\npermissions:\n`), /character/i],
  ['a line separator in a comment', () => edit('permissions:\n', `# note${ch(0x2028)}\npermissions:\n`), /character/i],
  ['a paragraph separator in a comment', () => edit('permissions:\n', `# note${ch(0x2029)}\npermissions:\n`), /character/i],
  ['a non-ASCII letter in a comment', () => edit('permissions:\n', `# note${ch(0xe9)}\npermissions:\n`), /character/i],
  ['a non-ASCII letter in a step name', () => edit('name: Install', `name: Install${ch(0xe9)}`), /character/i],
  ['a NUL in a comment', () => edit('permissions:\n', `# note${ch(0)}\npermissions:\n`), /character/i],
  // The step list is exactly the plan's
  ['persist-credentials true', () => edit('persist-credentials: false', 'persist-credentials: true'), /step/i],
  ['fetch-depth 1', () => edit('fetch-depth: 0', 'fetch-depth: 1'), /step/i],
  ['the fetch-depth line removed', () => edit('\n          fetch-depth: 0', ''), /step/i],
  ['fetch-tags added', () => edit('fetch-depth: 0', 'fetch-depth: 0\n          fetch-tags: true'), /step|with key/i],
  ['package-manager-cache true', () => edit('package-manager-cache: false', 'package-manager-cache: true'), /step/i],
  ['node version 25', () => edit("node-version: '26'", "node-version: '25'"), /step/i],
  ['a with key not in the plan', () => edit('persist-credentials: false', 'persist-credentials: false\n          token: x'), /step|with key/i],
  ['a step removed', () => edit(installStep, ''), /step/i],
  ['two steps swapped', () => edit(checkoutStep, `${installStep}${checkoutStep}`, edit(installStep, '')), /step/i],
  ['the metrics setting changed', () => edit('WRANGLER_SEND_METRICS: false', 'WRANGLER_SEND_METRICS: true'), /step/i],
  ['the reports folder changed', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: ${{ runner.temp }}/other'), /step/i],
  // Duplicate keys
  ['contents write then read under permissions', () => edit('  contents: read\n', '  contents: write\n  contents: read\n'), /duplicate/i],
  ['a duplicate runs-on', () => edit('    runs-on: macos-26\n', '    runs-on: macos-26\n    runs-on: macos-26\n'), /duplicate/i],
  ['a duplicate timeout-minutes', () => edit('    timeout-minutes: 180\n', '    timeout-minutes: 180\n    timeout-minutes: 90\n'), /duplicate/i],
  // Keys outside the plan's lists
  ['a step-level if', () => edit('        run: npm ci --ignore-scripts\n', '        run: npm ci --ignore-scripts\n        if: always()\n'), /step key/i],
  ['a step-level shell', () => edit('        run: npm ci --ignore-scripts\n', '        run: npm ci --ignore-scripts\n        shell: bash\n'), /step key/i],
  ['a step-level working-directory', () => edit('        run: npm ci --ignore-scripts\n', '        run: npm ci --ignore-scripts\n        working-directory: x\n'), /step key/i],
  ['a step-level continue-on-error', () => edit('        run: npm ci --ignore-scripts\n', '        run: npm ci --ignore-scripts\n        continue-on-error: true\n'), /step key/i],
  ['a job-level env', () => edit('    timeout-minutes: 180\n', '    timeout-minutes: 180\n    env:\n      X: y\n'), /job key/i],
  ['a job-level defaults', () => edit('    timeout-minutes: 180\n', '    timeout-minutes: 180\n    defaults:\n      shell-name: x\n'), /job key/i],
  ['a job-level container', () => edit('    timeout-minutes: 180\n', '    timeout-minutes: 180\n    container: node\n'), /job key/i],
  ['job-level services', () => edit('    timeout-minutes: 180\n', '    timeout-minutes: 180\n    services:\n      db: x\n'), /job key/i],
  ['a job-level strategy', () => edit('    timeout-minutes: 180\n', '    timeout-minutes: 180\n    strategy:\n      fail-fast: false\n'), /job key/i],
  ['a top-level env', () => edit('permissions:\n', 'env:\n  X: y\npermissions:\n'), /top-level key/i],
  ['top-level defaults', () => edit('permissions:\n', 'defaults:\n  shell-name: x\npermissions:\n'), /top-level key/i],
  ['a second job', () => `${baseline}  other:\n    runs-on: macos-26\n`, /one job/i],
  ['a sixth step', () => `${baseline}      - name: Again\n        run: npm ci\n`, /5 steps/i],
  ['a child under name', () => edit('name: check\n', 'name: check\n  foo: bar\n'), /nested/i],
  // Extra and unsafe run lines
  ['an extra run echo step', () => `${baseline}      - name: Say\n        run: echo hi\n`, /run line/i],
  ['run replaced by npx wrangler deploy', () => edit('run: scripts/check', 'run: npx wrangler deploy'), /deploy or publish/i],
  ['an extra deploy step', () => `${baseline}      - name: Ship\n        run: npx wrangler deploy\n`, /deploy or publish/i],
  ['run with a changed argument', () => edit('run: npm ci --ignore-scripts', 'run: npm ci --foreground-scripts'), /run line/i],
  ['the install without --ignore-scripts', () => edit('run: npm ci --ignore-scripts', 'run: npm ci'), /run line/i],
  ['run piped to another command', () => edit('run: scripts/check', 'run: scripts/check | cat'), /run line/i],
  // Deploy and publish words anywhere outside a comment
  ['deploy in a step name', () => edit('name: Check out', 'name: deploy the thing'), /deploy or publish/i],
  ['publish in a step name', () => edit('name: Install', 'name: publish it'), /deploy or publish/i],
  ['wrangler in a step name', () => edit('name: Check\n', 'name: wrangler check\n'), /deploy or publish/i],
  ['git push in a step name', () => edit('name: Set up Node', 'name: git push it'), /deploy or publish/i],
  ['gh in a step name', () => edit('name: Count the tests', 'name: gh count the tests'), /deploy or publish/i],
  // Triggers
  ['pull_request_target', () => edit('  pull_request:\n', '  pull_request_target:\n'), /trigger/i],
  ['pull_request_target added', () => edit('  pull_request:\n', '  pull_request:\n  pull_request_target:\n'), /trigger/i],
  ['workflow_run', () => edit('on:\n  pull_request:\n', 'on:\n  workflow_run:\n  pull_request:\n'), /trigger/i],
  ['workflow_dispatch', () => edit('on:\n  pull_request:\n', 'on:\n  workflow_dispatch:\n  pull_request:\n'), /trigger/i],
  ['schedule', () => edit('on:\n  pull_request:\n', 'on:\n  schedule:\n  pull_request:\n'), /trigger/i],
  ['push without branches', () => edit('  push:\n    branches:\n      - main\n', '  push:\n'), /push/i],
  ['push to another branch', () => edit('      - main\n', '      - develop\n'), /push/i],
  ['push to main and another branch', () => edit('      - main\n', '      - main\n      - develop\n'), /push/i],
  ['push with tags', () => edit('    branches:\n      - main\n', '    branches:\n      - main\n    tags:\n      - v1\n'), /push|tags/i],
  ['no pull_request trigger', () => edit('  pull_request:\n', ''), /pull_request/i],
  // Permissions
  ['permissions write-all', () => edit('permissions:\n  contents: read\n', 'permissions: write-all\n'), /permissions/i],
  ['permissions read-all', () => edit('permissions:\n  contents: read\n', 'permissions: read-all\n'), /permissions/i],
  ['contents write', () => edit('contents: read', 'contents: write'), /permissions/i],
  ['a second top-level permission', () => edit('  contents: read\n', '  contents: read\n  pull-requests: read\n'), /permissions/i],
  ['a job-level permissions block', () => edit('    runs-on: macos-26\n', '    runs-on: macos-26\n    permissions:\n      contents: read\n'), /outside the top level/i],
  ['missing top-level permissions', () => edit('permissions:\n  contents: read\n\n', ''), /permissions/i],
  // Timeout
  ['missing timeout-minutes', () => edit('    timeout-minutes: 180\n', ''), /timeout/i],
  ['timeout-minutes 400', () => edit('timeout-minutes: 180', 'timeout-minutes: 400'), /timeout/i],
  ['timeout-minutes 361', () => edit('timeout-minutes: 180', 'timeout-minutes: 361'), /timeout/i],
  // Runner
  ['runs-on macos-latest', () => edit('runs-on: macos-26', 'runs-on: macos-latest'), /runs-on/i],
  ['runs-on ubuntu-latest', () => edit('runs-on: macos-26', 'runs-on: ubuntu-latest'), /runs-on/i],
  ['runs-on a self-hosted list', () => edit('runs-on: macos-26', 'runs-on: [self-hosted, macos]'), /self-hosted/i],
  ['runs-on a block list with self-hosted', () => edit('runs-on: macos-26', 'runs-on:\n      - self-hosted\n      - macos-26'), /self-hosted/i],
  ['runs-on macos without a number', () => edit('runs-on: macos-26', 'runs-on: macos'), /runs-on/i],
  ['runs-on an expression', () => edit('runs-on: macos-26', 'runs-on: ${{ github.ref }}'), /runs-on/i],
];

describe('each unsafe variant has its own finding', () => {
  it.each(mutants)('%s', (_name, make, expected) => {
    const findings = checkWorkflow(make());
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.some((f) => expected.test(f)), findings.join(' | ')).toBe(true);
  });
});
