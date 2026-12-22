// Checks the CI workflow file against a strict subset of YAML and refuses everything outside it.
// No YAML library: any line this reader does not understand is itself a finding.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ACTIONS = ['actions/checkout', 'actions/setup-node'];
const RUN_LINES = ['npm ci --ignore-scripts', 'scripts/check', 'node scripts/test-count.ts ${{ runner.temp }}/reports'];
const EXPRESSIONS = ['runner.temp', 'github.workflow', 'github.ref'];
const TOP_KEYS = ['name', 'on', 'permissions', 'concurrency', 'jobs'];
const JOB_KEYS = ['runs-on', 'timeout-minutes', 'steps'];
const STEP_KEYS = ['name', 'uses', 'with', 'run', 'env'];
const WITH_KEYS = ['persist-credentials', 'fetch-depth', 'node-version', 'package-manager-cache'];
const ENV_KEYS = ['WRANGLER_SEND_METRICS', 'CHECK_REPORTS'];
const MAX_MINUTES = 360;
const NODE_VERSION_LINE = "          node-version: '26'";

interface Step {
  keys: Record<string, string>;
  with: Record<string, string>;
  env: Record<string, string>;
}

// The fixed step list, without the step names (a name is free text, but is still scanned).
const PLAN_STEPS: Step[] = [
  { keys: { uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', with: '' }, with: { 'persist-credentials': 'false', 'fetch-depth': '0' }, env: {} },
  { keys: { uses: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce', with: '' }, with: { 'node-version': "'26'", 'package-manager-cache': 'false' }, env: {} },
  { keys: { run: 'npm ci --ignore-scripts' }, with: {}, env: {} },
  { keys: { run: 'scripts/check', env: '' }, with: {}, env: { WRANGLER_SEND_METRICS: 'false', CHECK_REPORTS: '${{ runner.temp }}/reports' } },
  { keys: { run: 'node scripts/test-count.ts ${{ runner.temp }}/reports' }, with: {}, env: {} },
];

function canon(s: Step): string {
  const sorted = (o: Record<string, string>) => Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const { name: _name, ...keys } = s.keys;
  return JSON.stringify([sorted(keys), sorted(s.with), sorted(s.env)]);
}

interface Frame {
  keyIndent: number;
  key: string;
}

export function checkWorkflow(text: string): string[] {
  const findings: string[] = [];
  const found = (n: number, msg: string) => findings.push(n > 0 ? `line ${n}: ${msg}` : msg);

  const seenTop = new Set<string>();
  let sawPullRequest = false;
  let sawPush = false;
  const pushBranches: string[] = [];
  let permissionsContents: string | undefined;
  let jobCount = 0;
  let sawRunsOn = false;
  let timeout: number | undefined;
  const stack: Frame[] = [];
  const steps: Step[] = [];
  const seenKeys = new Set<string>();
  const scalarTops = new Set<string>();

  const lines = text.split('\n');
  lines.forEach((raw, i) => {
    const n = i + 1;
    if (raw.includes('\t')) { found(n, 'a tab'); return; }
    // Only plain printable ASCII: no carriage return, no unusual line break, no NUL, no look-alike letter.
    if ([...raw].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) > 0x7e)) { found(n, 'a character outside plain ASCII text'); return; }
    if ((raw.includes("'") || raw.includes('"')) && raw !== NODE_VERSION_LINE) found(n, 'a quote');
    // Secrets and the token are refused anywhere, comments included.
    if (/secrets|GITHUB_TOKEN/i.test(raw)) found(n, 'secrets or a token');
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed.startsWith('#')) return;
    if (trimmed === '---' || trimmed === '...' || trimmed.startsWith('--- ')) { found(n, 'a document marker'); return; }

    // Split off a trailing comment; only a `uses:` line may rely on it.
    let body = raw.replace(/\s+$/, '');
    let comment = '';
    const hash = body.search(/\s#/);
    if (hash >= 0) {
      comment = body.slice(hash).trim();
      body = body.slice(0, hash).replace(/\s+$/, '');
    }

    if (/self-hosted/i.test(body)) found(n, 'self-hosted');
    // The one allowed use of the tool's name: the line that switches its metrics off.
    if (body.trim() !== 'WRANGLER_SEND_METRICS: false' && /wrangler|deploy|publish|git push|\bgh\b/i.test(body)) found(n, 'a deploy or publish word');
    const matches = [...body.matchAll(/\$\{\{(.*?)\}\}/g)];
    for (const m of matches) {
      if (!EXPRESSIONS.includes(m[1].trim())) found(n, `the expression ${m[0]} is not allowed`);
    }
    if (body.split('${{').length - 1 !== matches.length) found(n, 'an unclosed expression');

    const indent = body.length - body.trimStart().length;
    const key = /^( *)(- +)?([A-Za-z0-9_.-]+):(?: +(.*))?$/.exec(body);
    const item = /^( *)- +(.+)$/.exec(body);

    if (!key) {
      if (!item) { found(n, 'a line outside the subset'); return; }
      while (stack.length > 0 && stack[stack.length - 1].keyIndent >= indent) stack.pop();
      const path = stack.map((f) => f.key);
      if (path.join('.') === 'on.push.branches') pushBranches.push(item[2].trim());
      else found(n, 'a list item outside the push branches');
      return;
    }

    const dash = key[2] ?? '';
    const k = key[3];
    const value = (key[4] ?? '').trim();
    const keyIndent = indent + dash.length;
    while (stack.length > 0 && stack[stack.length - 1].keyIndent >= keyIndent) stack.pop();
    const path = [...stack.map((f) => f.key), k];
    stack.push({ keyIndent, key: k });
    const p = path.join('.');

    if (path[0] === 'jobs' && path[2] === 'steps' && path.length === 4 && dash !== '') steps.push({ keys: {}, with: {}, env: {} });
    const cur = steps[steps.length - 1];
    const id = path[2] === 'steps' ? `${p}#${steps.length}` : p;
    if (seenKeys.has(id)) found(n, `a duplicate key ${p}`);
    seenKeys.add(id);
    if (cur && path[0] === 'jobs' && path[2] === 'steps') {
      if (path.length === 4) cur.keys[k] = value;
      else if (path.length === 5 && (path[3] === 'with' || path[3] === 'env')) cur[path[3]][k] = value;
    }

    if (/^[|>][-+]?\d*$/.test(value)) found(n, 'a block scalar');
    if (/^[&*!]/.test(value) || /\s[&*]\w/.test(` ${value}`)) found(n, 'an anchor, alias or tag');
    if (/^[{[]/.test(value)) found(n, 'a flow collection');
    if (/^[|>]/.test(value) && !/^[|>][-+]?\d*$/.test(value)) found(n, 'a block scalar');
    if (k === 'permissions' && path.length !== 1) found(n, 'permissions outside the top level');

    if (path.length === 1) {
      if (!TOP_KEYS.includes(k)) found(n, `the top-level key ${k} is not allowed`);
      seenTop.add(k);
      if (value !== '') scalarTops.add(k);
      if (k === 'permissions' && value !== '') found(n, 'permissions must be a block with contents: read');
      if (k === 'on' && value !== '') found(n, 'on must be a block');
      return;
    }

    if (scalarTops.has(path[0])) found(n, `a nested line under the scalar key ${path[0]}`);

    switch (path[0]) {
      case 'on':
        if (path.length === 2) {
          if (k === 'pull_request') { sawPullRequest = true; if (value !== '') found(n, 'pull_request takes no value'); }
          else if (k === 'push') { sawPush = true; if (value !== '') found(n, 'push takes no value'); }
          else found(n, `the trigger ${k} is not allowed`);
        } else if (path[1] === 'push' && path.length === 3 && k === 'branches') {
          if (value !== '') found(n, 'branches must be a block list');
        } else {
          found(n, `${p} is not allowed`);
        }
        break;
      case 'permissions':
        if (path.length === 2 && k === 'contents') permissionsContents = value;
        else found(n, `${p} is not allowed`);
        break;
      case 'concurrency':
        if (!(path.length === 2 && (k === 'group' || k === 'cancel-in-progress'))) found(n, `${p} is not allowed`);
        break;
      case 'jobs':
        if (path.length === 2) {
          jobCount += 1;
          if (value !== '') found(n, 'a job must be a block');
        } else if (path.length === 3) {
          if (!JOB_KEYS.includes(k)) found(n, `the job key ${k} is not allowed`);
          if (k === 'runs-on') {
            sawRunsOn = true;
            if (!/^macos-\d+$/.test(value)) found(n, 'runs-on must be a pinned macos-NN label');
          }
          if (k === 'timeout-minutes') {
            if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > MAX_MINUTES) found(n, `timeout-minutes must be 1 to ${MAX_MINUTES}`);
            else timeout = Number(value);
          }
          if (k === 'steps' && value !== '') found(n, 'steps must be a block list');
        } else if (path[2] === 'steps' && path.length === 4) {
          if (!STEP_KEYS.includes(k)) found(n, `the step key ${k} is not allowed`);
          if (k === 'run' && !RUN_LINES.includes(value)) found(n, 'a run line that is not one of the three allowed');
          if (k === 'uses') checkUses(n, value, comment, found);
        } else if (path[2] === 'steps' && path.length === 5 && path[3] === 'with') {
          if (!WITH_KEYS.includes(k)) found(n, `the with key ${k} is not allowed`);
        } else if (path[2] === 'steps' && path.length === 5 && path[3] === 'env') {
          if (!ENV_KEYS.includes(k)) found(n, `the env key ${k} is not allowed`);
        } else {
          found(n, `${p} is not allowed`);
        }
        break;
      default:
        break;
    }
  });

  if (steps.length !== PLAN_STEPS.length) found(0, `there must be exactly the ${PLAN_STEPS.length} steps of PLAN_STEPS`);
  steps.forEach((s, i) => {
    if (i < PLAN_STEPS.length && canon(s) !== canon(PLAN_STEPS[i])) found(0, `step ${i + 1} differs from PLAN_STEPS`);
  });
  if (!seenTop.has('on')) found(0, 'no on block');
  if (!sawPullRequest) found(0, 'no pull_request trigger');
  if (!sawPush) found(0, 'no push trigger');
  else if (pushBranches.length !== 1 || pushBranches[0] !== 'main') found(0, 'push must list the branch main and no other');
  if (!seenTop.has('permissions')) found(0, 'no top-level permissions');
  else if (permissionsContents !== 'read') found(0, 'permissions must be exactly contents: read');
  if (!seenTop.has('jobs') || jobCount !== 1) found(0, 'there must be exactly one job');
  if (!sawRunsOn) found(0, 'the job has no runs-on');
  if (timeout === undefined) found(0, 'the job has no valid timeout-minutes');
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
