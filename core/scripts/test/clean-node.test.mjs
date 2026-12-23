// When an installing row may be skipped for the running Node, and when it may not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { mkTmp } from './land-kit.mjs';
import { MSG } from './installer-kit.mjs';
import { NodeNotClean, REQUIRED, takesRunningNode } from './clean-node.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ARGS = ['0.2.0', 'x', '--node', process.execPath, '--test-root', '/made/up'];
const refusal = (line) => ({ status: 3, stderr: `project ids, separated by spaces: \n${MSG(line)}\n` });
const CHAIN = refusal('the Node chain: /made/up is writable by the user running the install');
const unclean = { problems: () => ['/made/up: writable by the running user'], env: {} };

test('the refusal of the running Node, whose chain is not clean, leaves the row, naming the folder', () => {
  assert.throws(() => takesRunningNode(ARGS, CHAIN, unclean), (e) => e instanceof NodeNotClean && e.message.endsWith(': the Node chain: /made/up is writable by the user running the install'));
});

test('with the variable set, the same refusal is an ordinary error', () => {
  assert.throws(() => takesRunningNode(ARGS, CHAIN, { ...unclean, env: { [REQUIRED]: '1' } }), (e) => !(e instanceof NodeNotClean) && e.message.includes(REQUIRED) && e.message.includes('/made/up'));
});

test('nothing else leaves the row: another refusal, another status, another Node, a chain refusal that is not the last line', () => {
  const other = [...ARGS];
  other[3] = '/made/up/node';
  for (const [args, r] of [
    [ARGS, refusal('the source holds no core/')],
    [ARGS, refusal('the install root: /made/up is writable by its group or others')],
    [ARGS, { ...CHAIN, status: 0 }],
    [ARGS, { ...CHAIN, status: 1 }],
    [ARGS, { ...CHAIN, status: null }],
    [ARGS, { status: 3, stderr: `${CHAIN.stderr}${MSG('the source holds no core/')}\n` }],
    [ARGS, { status: 3, stderr: '' }],
    [other, CHAIN],
    [ARGS.filter((a) => a !== '--node' && a !== process.execPath), CHAIN],
  ]) takesRunningNode(args, r, unclean);
});

test('an installer that refuses a clean running Node does not leave the row', () => {
  takesRunningNode(ARGS, CHAIN, { problems: () => [], env: {} });
});

// A file of made-up rows, run by a child: what the wrapped `test` reports for each.
test('a row is skipped with the reason only for NodeNotClean; any other error fails it, and options are kept', () => {
  const file = path.join(mkTmp('cleannode-'), 'rows.test.mjs');
  fs.writeFileSync(file, `import { describe } from 'node:test';
import { it, test, NodeNotClean } from ${JSON.stringify(path.join(HERE, 'clean-node.mjs'))};
test('passes', () => {});
test('leaves', () => { throw new NodeNotClean('a made-up reason'); });
test('leaves later', async () => { await null; throw new NodeNotClean('a made-up reason'); });
test('fails', () => { throw new Error('another cause'); });
test('fails later', async () => { await null; throw new Error('another cause'); });
test('never runs', { skip: 'its own reason' }, () => { throw new Error('ran'); });
describe('a suite', () => { it('its row leaves', (t) => { if (t.name) throw new NodeNotClean('a made-up reason'); }); });
`);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { encoding: 'utf8', env, timeout: 60_000 });
  assert.equal(r.status, 1, r.stderr);
  const rows = r.stdout.split('\n').map((l) => l.trim()).filter((l) => /^(not )?ok \d+ - /.test(l)).map((l) => l.replace(/ \d+ - /, ' '));
  assert.deepEqual(rows, [
    'ok passes',
    'ok leaves # SKIP a made-up reason',
    'ok leaves later # SKIP a made-up reason',
    'not ok fails',
    'not ok fails later',
    'ok never runs # SKIP its own reason',
    'ok its row leaves # SKIP a made-up reason',
    'ok a suite',
  ]);
});
