import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checkWorkflow, workflowText } from './ci-workflow.ts';

const CHECKOUT = '3d3c42e5aac5ba805825da76410c181273ba90b1';
const SETUP_NODE = '8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce';

// The one step that uses sudo: a Node, and a folder for it, that only root can write, then the owners and modes it got.
const ROOT_NODE = 'sudo install -d -o root -g wheel -m 755 /Library/wideawake-node && sudo install -o root -g wheel -m 555 $(which node) /Library/wideawake-node/node && ls -lde / /Library /Library/wideawake-node /Library/wideawake-node/node';

const PART_NAMES = ['courier', 'rest', 'guard', 'core-a', 'core-b', 'core-sha256', 'core-sha256-upgrade'];
const RESULT_LINE = `test "\${{ join(needs.*.result, ' ') }}" = "success success success success success success success"`;

const job = (part: string) => `  ${part}:
    runs-on: macos-26
    timeout-minutes: 90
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

const baseline = `# Runs scripts/check on hosted runners for every pull request and every push to main or to a piece branch:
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
${PART_NAMES.map(job).join('')}  check:
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    needs:
${PART_NAMES.map((p) => `      - ${p}\n`).join('')}    if: \${{ always() }}
    steps:
      - name: Every part succeeded
        run: ${RESULT_LINE}
`;

// One edit, at the first place the text is: the seven part jobs repeat their lines. The text must be there,
// so a typo in a case cannot hide as "no change".
function edit(from: string, to: string, text: string = baseline): string {
  const at = text.indexOf(from);
  if (at < 0) throw new Error(`edit target not found: ${from}`);
  return text.slice(0, at) + to + text.slice(at + from.length);
}

const DIFFERS = /differs from the expected workflow/;

// The number of the first line in which two texts differ.
function firstDifference(a: string, b: string): number {
  const x = a.split('\n');
  const y = b.split('\n');
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i += 1;
  return i + 1;
}

const ch = (code: number) => String.fromCharCode(code);

describe('the shipped workflow', () => {
  it('has no finding', () => {
    const text = readFileSync(fileURLToPath(new URL('../.github/workflows/check.yml', import.meta.url)), 'utf8');
    expect(text).toBe(workflowText());
    expect(checkWorkflow(text)).toEqual([]);
  });
});

describe('the baseline', () => {
  it('has no finding', () => {
    expect(checkWorkflow(baseline)).toEqual([]);
  });
  it('is what workflowText builds', () => {
    expect(workflowText()).toBe(baseline);
  });
  it('lets no run on main be cancelled: a second landing would leave the first one red', () => {
    const lines = workflowText().split('\n').filter((l) => l.includes('cancel-in-progress'));
    expect(lines).toEqual(["  cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}"]);
  });
  it('gives a whole-line comment that names deploy words only the finding that the text differs', () => {
    const text = edit('permissions:\n  contents: read\n', '# no deploy step: not wrangler, not publish, not git push, not gh pr\npermissions:\n  contents: read\n');
    expect(checkWorkflow(text)).toEqual([`line ${firstDifference(text, baseline)}: differs from the expected workflow`]);
  });
  it('refuses secrets named in a comment', () => {
    const text = edit('permissions:\n  contents: read\n', '# uses secrets.X\npermissions:\n  contents: read\n');
    expect(checkWorkflow(text).some((f) => /secret/i.test(f))).toBe(true);
  });
  it('refuses GITHUB_TOKEN named in a comment', () => {
    const text = edit('permissions:\n  contents: read\n', '# uses GITHUB_TOKEN\npermissions:\n  contents: read\n');
    expect(checkWorkflow(text).some((f) => /token/i.test(f))).toBe(true);
  });
  it('refuses any other timeout, 360 included', () => {
    expect(checkWorkflow(edit('timeout-minutes: 90', 'timeout-minutes: 360')).join(' ')).toMatch(DIFFERS);
  });
  it('refuses a lost final newline', () => {
    expect(checkWorkflow(baseline.slice(0, -1)).join(' ')).toMatch(DIFFERS);
  });
  it('returns plain strings', () => {
    const findings = checkWorkflow(edit('runs-on: macos-26', 'runs-on: macos-latest'));
    expect(findings.length).toBeGreaterThan(0);
    for (const f of findings) expect(typeof f).toBe('string');
  });
});

const installStep = '      - name: Install\n        run: npm ci --ignore-scripts\n';
const rootNodeStep = `      - name: Copy Node to a folder of root\n        run: ${ROOT_NODE}\n`;
const checkoutStep = '      - name: Check out\n';

// [name, the one-edit variant, the finding it must produce]
const mutants: Array<[string, () => string, RegExp]> = [
  // Secrets and tokens
  ['a secrets reference in an env', () => edit('WRANGLER_SEND_METRICS: false', 'WRANGLER_SEND_METRICS: ${{ secrets.MADE_UP }}'), /secret/i],
  ['the word secrets as a key', () => edit('permissions:\n  contents: read\n', 'permissions:\n  contents: read\nsecrets: inherit\n'), /secret/i],
  ['GITHUB_TOKEN in an env', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: ${{ runner.temp }}/reports\n          GITHUB_TOKEN: made-up'), /token/i],
  // Expressions
  ['an event title expression', () => edit('name: Check out', 'name: ${{ github.event.pull_request.title }}'), DIFFERS],
  ['an env expression', () => edit('WRANGLER_SEND_METRICS: false', 'WRANGLER_SEND_METRICS: ${{ env.MADE_UP }}'), DIFFERS],
  ['a github.head_ref expression', () => edit(' --part courier\n', ' --part courier ${{ github.head_ref }}\n'), DIFFERS],
  ['a format() expression reading the token', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', "CHECK_REPORTS: ${{ format('{0}', github.token) }}"), DIFFERS],
  ['a toJSON expression', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: ${{ toJSON(github) }}'), DIFFERS],
  ['an expression with an operator', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: ${{ github.ref || github.token }}'), DIFFERS],
  ['two expressions on a line, one of them not allowed', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: ${{ github.ref }} ${{ github.token }}'), DIFFERS],
  ['an unclosed expression', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: ${{ runner.temp /reports'), DIFFERS],
  // Quotes
  ['a hash inside a quoted value hiding a secret', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: "${{ runner.temp }}/reports # ${{ secrets.MADE_UP }}"'), DIFFERS],
  ['double quotes on the node version', () => edit("node-version: '26'", 'node-version: "26"'), DIFFERS],
  ['a quote somewhere new', () => edit('name: Install', "name: 'Install'"), DIFFERS],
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
  ['a run block scalar with a pipe', () => edit('run: npm ci --ignore-scripts', 'run: |\n          npm ci --ignore-scripts'), DIFFERS],
  ['a run folded scalar', () => edit('run: npm ci --ignore-scripts', 'run: >\n          npm ci --ignore-scripts'), DIFFERS],
  ['a YAML anchor', () => edit('persist-credentials: false', 'persist-credentials: &keep false'), DIFFERS],
  ['a YAML alias', () => edit('package-manager-cache: false', 'package-manager-cache: *keep'), DIFFERS],
  ['a flow mapping', () => edit('with:\n          persist-credentials: false', 'with: { persist-credentials: false }'), DIFFERS],
  ['a flow sequence', () => edit('branches:\n      - main', 'branches: [main]'), DIFFERS],
  ['a tab', () => edit('    timeout-minutes: 90', '\ttimeout-minutes: 90'), DIFFERS],
  ['a second document', () => `${baseline}---\nname: other\n`, DIFFERS],
  ['a document start marker first', () => `---\n${baseline}`, DIFFERS],
  // Characters outside plain ASCII text
  ['a carriage return in a comment hiding a key', () => edit('  contents: read\n', '  contents: read\n  # note\r  actions: write\n'), DIFFERS],
  ['a carriage return mid-line', () => edit('name: Check out', 'name: Check\rout'), DIFFERS],
  ['CRLF line ends', () => baseline.replace(/\n/g, '\r\n'), DIFFERS],
  ['a next-line character in a comment', () => edit('permissions:\n', `# note${ch(0x85)}\npermissions:\n`), DIFFERS],
  ['a line separator in a comment', () => edit('permissions:\n', `# note${ch(0x2028)}\npermissions:\n`), DIFFERS],
  ['a paragraph separator in a comment', () => edit('permissions:\n', `# note${ch(0x2029)}\npermissions:\n`), DIFFERS],
  ['a non-ASCII letter in a comment', () => edit('permissions:\n', `# note${ch(0xe9)}\npermissions:\n`), DIFFERS],
  ['a non-ASCII letter in a step name', () => edit('name: Install', `name: Install${ch(0xe9)}`), DIFFERS],
  ['a NUL in a comment', () => edit('permissions:\n', `# note${ch(0)}\npermissions:\n`), DIFFERS],
  // The step list is exactly the workflow's
  ['every run cancelled by the next one, main included', () => edit("cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}", 'cancel-in-progress: true'), DIFFERS],
  ['persist-credentials true', () => edit('persist-credentials: false', 'persist-credentials: true'), DIFFERS],
  ['fetch-depth 1', () => edit('fetch-depth: 0', 'fetch-depth: 1'), DIFFERS],
  ['the fetch-depth line removed', () => edit('\n          fetch-depth: 0', ''), DIFFERS],
  ['fetch-tags added', () => edit('fetch-depth: 0', 'fetch-depth: 0\n          fetch-tags: true'), DIFFERS],
  ['package-manager-cache true', () => edit('package-manager-cache: false', 'package-manager-cache: true'), DIFFERS],
  ['node version 25', () => edit("node-version: '26'", "node-version: '25'"), DIFFERS],
  ['a with key not in the workflow', () => edit('persist-credentials: false', 'persist-credentials: false\n          token: x'), DIFFERS],
  ['a step removed', () => edit(installStep, ''), DIFFERS],
  ['two steps swapped', () => edit(checkoutStep, `${installStep}${checkoutStep}`, edit(installStep, '')), DIFFERS],
  ['the metrics setting changed', () => edit('WRANGLER_SEND_METRICS: false', 'WRANGLER_SEND_METRICS: true'), DIFFERS],
  ['the reports folder changed', () => edit('CHECK_REPORTS: ${{ runner.temp }}/reports', 'CHECK_REPORTS: ${{ runner.temp }}/other'), DIFFERS],
  // Root's Node, and the variable that makes a skip a failure
  ['the copy of Node removed', () => edit(rootNodeStep, ''), DIFFERS],
  ['the copy of Node after the check', () => edit('      - name: Count the tests\n', `${rootNodeStep}      - name: Count the tests\n`, edit(rootNodeStep, '')), DIFFERS],
  ['the folder of Node open to all', () => edit('-m 755', '-m 777'), DIFFERS],
  ['Node writable by its group', () => edit('-m 555', '-m 575'), DIFFERS],
  ['Node given to another owner', () => edit('-d -o root', '-d -o runner'), DIFFERS],
  ['Node copied elsewhere', () => edit('$(which node) /Library/wideawake-node/node', '$(which node) /usr/local/bin/node'), DIFFERS],
  ['the owners and modes not printed', () => edit(' && ls -lde / /Library /Library/wideawake-node /Library/wideawake-node/node', ''), DIFFERS],
  ['one more command as root', () => edit(' && ls -lde', ' && sudo id && ls -lde'), DIFFERS],
  ['sudo in another step', () => edit('run: npm ci --ignore-scripts', 'run: sudo npm ci --ignore-scripts'), DIFFERS],
  ['the check as root', () => edit('run: PATH=', 'run: sudo PATH='), DIFFERS],
  ['the check with the first Node', () => edit('PATH=/Library/wideawake-node:$PATH ', ''), DIFFERS],
  ['the clean Node not required', () => edit('          WIDEAWAKE_REQUIRE_CLEAN_NODE: 1\n', ''), DIFFERS],
  ['the clean Node required by an empty value', () => edit('WIDEAWAKE_REQUIRE_CLEAN_NODE: 1', 'WIDEAWAKE_REQUIRE_CLEAN_NODE:'), DIFFERS],
  // The seven parts and the one result
  ['a part missing from needs', () => edit('      - core-b\n', ''), DIFFERS],
  ['a part job removed', () => edit(job('rest'), ''), DIFFERS],
  ['a part run twice for another', () => edit('scripts/check --part courier', 'scripts/check --part rest'), DIFFERS],
  ['the counts of another part', () => edit('reports --part courier', 'reports --part rest'), DIFFERS],
  ['the last job not always run', () => edit('    if: ${{ always() }}\n', ''), DIFFERS],
  ['the last job run only on success', () => edit('always()', 'success()'), DIFFERS],
  ['the last job accepting a skip', () => edit('= "success success success success success success success"', '!= "failure"'), DIFFERS],
  ['a matrix', () => edit('    timeout-minutes: 90\n', '    timeout-minutes: 90\n    strategy:\n      fail-fast: false\n'), DIFFERS],
  // Duplicate keys
  ['contents write then read under permissions', () => edit('  contents: read\n', '  contents: write\n  contents: read\n'), DIFFERS],
  ['a duplicate runs-on', () => edit('    runs-on: macos-26\n', '    runs-on: macos-26\n    runs-on: macos-26\n'), DIFFERS],
  ['a duplicate timeout-minutes', () => edit('    timeout-minutes: 90\n', '    timeout-minutes: 90\n    timeout-minutes: 90\n'), DIFFERS],
  // Keys the workflow does not have
  ['a step-level if', () => edit('        run: npm ci --ignore-scripts\n', '        run: npm ci --ignore-scripts\n        if: always()\n'), DIFFERS],
  ['a step-level shell', () => edit('        run: npm ci --ignore-scripts\n', '        run: npm ci --ignore-scripts\n        shell: bash\n'), DIFFERS],
  ['a step-level working-directory', () => edit('        run: npm ci --ignore-scripts\n', '        run: npm ci --ignore-scripts\n        working-directory: x\n'), DIFFERS],
  ['a step-level continue-on-error', () => edit('        run: npm ci --ignore-scripts\n', '        run: npm ci --ignore-scripts\n        continue-on-error: true\n'), DIFFERS],
  ['a job-level env', () => edit('    timeout-minutes: 90\n', '    timeout-minutes: 90\n    env:\n      X: y\n'), DIFFERS],
  ['a job-level defaults', () => edit('    timeout-minutes: 90\n', '    timeout-minutes: 90\n    defaults:\n      shell-name: x\n'), DIFFERS],
  ['a job-level container', () => edit('    timeout-minutes: 90\n', '    timeout-minutes: 90\n    container: node\n'), DIFFERS],
  ['job-level services', () => edit('    timeout-minutes: 90\n', '    timeout-minutes: 90\n    services:\n      db: x\n'), DIFFERS],
  ['a job-level strategy', () => edit('    timeout-minutes: 90\n', '    timeout-minutes: 90\n    strategy:\n      fail-fast: false\n'), DIFFERS],
  ['a top-level env', () => edit('permissions:\n', 'env:\n  X: y\npermissions:\n'), DIFFERS],
  ['top-level defaults', () => edit('permissions:\n', 'defaults:\n  shell-name: x\npermissions:\n'), DIFFERS],
  ['a second job', () => `${baseline}  other:\n    runs-on: macos-26\n`, DIFFERS],
  ['a seventh step', () => `${baseline}      - name: Again\n        run: npm ci\n`, DIFFERS],
  ['a child under name', () => edit('name: check\n', 'name: check\n  foo: bar\n'), DIFFERS],
  // Extra and unsafe run lines
  ['an extra run echo step', () => `${baseline}      - name: Say\n        run: echo hi\n`, DIFFERS],
  ['run replaced by npx wrangler deploy', () => edit('run: PATH=/Library/wideawake-node:$PATH scripts/check --part courier', 'run: npx wrangler deploy'), /deploy or publish/i],
  ['an extra deploy step', () => `${baseline}      - name: Ship\n        run: npx wrangler deploy\n`, /deploy or publish/i],
  ['run with a changed argument', () => edit('run: npm ci --ignore-scripts', 'run: npm ci --foreground-scripts'), DIFFERS],
  ['the install without --ignore-scripts', () => edit('run: npm ci --ignore-scripts', 'run: npm ci'), DIFFERS],
  ['run piped to another command', () => edit(' --part courier\n', ' --part courier | cat\n'), DIFFERS],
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
  ['push without branches', () => edit('  push:\n    branches:\n      - main\n', '  push:\n'), DIFFERS],
  ['push to another branch', () => edit('      - main\n', '      - develop\n'), DIFFERS],
  ['push to main and another branch', () => edit('      - main\n', '      - main\n      - develop\n'), DIFFERS],
  ['push with tags', () => edit('    branches:\n      - main\n', '    branches:\n      - main\n    tags:\n      - v1\n'), DIFFERS],
  ['no pull_request trigger', () => edit('  pull_request:\n', ''), DIFFERS],
  // Permissions
  ['permissions write-all', () => edit('permissions:\n  contents: read\n', 'permissions: write-all\n'), /permissions/i],
  ['permissions read-all', () => edit('permissions:\n  contents: read\n', 'permissions: read-all\n'), /permissions/i],
  ['contents write', () => edit('contents: read', 'contents: write'), /permissions/i],
  ['a second top-level permission', () => edit('  contents: read\n', '  contents: read\n  pull-requests: read\n'), /permissions/i],
  ['a job-level permissions block', () => edit('    runs-on: macos-26\n', '    runs-on: macos-26\n    permissions:\n      contents: read\n'), /outside the top level/i],
  ['missing top-level permissions', () => edit('permissions:\n  contents: read\n\n', ''), /permissions/i],
  // Timeout
  ['missing timeout-minutes', () => edit('    timeout-minutes: 90\n', ''), DIFFERS],
  ['timeout-minutes 400', () => edit('timeout-minutes: 90', 'timeout-minutes: 400'), DIFFERS],
  ['timeout-minutes 361', () => edit('timeout-minutes: 90', 'timeout-minutes: 361'), DIFFERS],
  // Runner
  ['runs-on macos-latest', () => edit('runs-on: macos-26', 'runs-on: macos-latest'), DIFFERS],
  ['runs-on ubuntu-latest', () => edit('runs-on: macos-26', 'runs-on: ubuntu-latest'), DIFFERS],
  ['runs-on a self-hosted list', () => edit('runs-on: macos-26', 'runs-on: [self-hosted, macos]'), /self-hosted/i],
  ['runs-on a block list with self-hosted', () => edit('runs-on: macos-26', 'runs-on:\n      - self-hosted\n      - macos-26'), /self-hosted/i],
  ['runs-on macos without a number', () => edit('runs-on: macos-26', 'runs-on: macos'), DIFFERS],
  ['runs-on an expression', () => edit('runs-on: macos-26', 'runs-on: ${{ github.ref }}'), DIFFERS],
];

describe('each unsafe variant has its own finding', () => {
  it.each(mutants)('%s', (_name, make, expected) => {
    const findings = checkWorkflow(make());
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.some((f) => expected.test(f)), findings.join(' | ')).toBe(true);
    expect(findings).toContain(`line ${firstDifference(make(), baseline)}: differs from the expected workflow`);
  });
});

describe('a danger that hides from a plain reading', () => {
  it.each<[string, string, string, RegExp]>([
    ['a deploy after a quoted hash', 'run: npm ci --ignore-scripts', 'run: echo " # "; npx wrangler deploy', /deploy or publish/i],
    ['a publish after a quoted hash', 'run: npm ci --ignore-scripts', "run: echo ' # ' && npm publish", /deploy or publish/i],
    ['a trigger in double quotes', '  pull_request:\n', '  pull_request:\n  "pull_request_target":\n', /trigger pull_request_target/],
    ['a trigger in single quotes', '  pull_request:\n', "  pull_request:\n  'workflow_run':\n", /trigger workflow_run/],
    ['quoted permissions in a job', '    runs-on: macos-26\n', '    runs-on: macos-26\n    "permissions": write-all\n', /outside the top level/],
    ['a quoted uses with a tag', `uses: actions/checkout@${CHECKOUT} # v7.0.1`, '"uses": actions/checkout@v7 # v7.0.1', /uses must be/],
  ])('%s is named', (_name, from, to, expected) => {
    const findings = checkWorkflow(edit(from, to));
    expect(findings.some((f) => expected.test(f)), findings.join(' | ')).toBe(true);
  });
});

// The last job's own line, run in bash with the results GitHub would put in.
describe('the one result', () => {
  const run = /^        run: (test .*)$/m.exec(workflowText())?.[1] ?? '';
  const status = (results: string[]) => {
    const line = run.replace("${{ join(needs.*.result, ' ') }}", results.join(' '));
    expect(line).not.toContain('${{');
    return spawnSync('/bin/bash', ['-e', '-c', line]).status;
  };
  const good = PART_NAMES.map(() => 'success');

  it('is green when all seven succeeded', () => {
    expect(status(good)).toBe(0);
  });
  it.each(['skipped', 'cancelled', 'failure', ''])('is red for "%s" in any place', (bad) => {
    good.forEach((_, i) => expect(status(good.map((r, j) => (i === j ? bad : r))), `${i}`).toBe(1));
  });
  it('is red with one result fewer', () => {
    expect(status(good.slice(1))).toBe(1);
  });
});
