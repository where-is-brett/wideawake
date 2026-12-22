// check's line for a file hidden from git: the paste command only when the name is plain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../check.mjs';
import { commit, landYaml, makeRepo, sh, write } from './land-kit.mjs';
import { readProject } from '../lib/project.mjs';
import { placeRuleBlock } from '../lib/pages.mjs';
import { RULE_PAGE } from '../lib/rule-block.mjs';

async function call(argv, opts) {
  const out = [];
  const o = process.stdout.write;
  process.stdout.write = (s, ...rest) => (typeof s === 'string' ? (out.push(s), true) : o.call(process.stdout, s, ...rest));
  let code;
  try {
    code = await run(argv, opts);
  } finally {
    process.stdout.write = o;
  }
  return { code, ls: out.join('').split('\n').filter((l) => l !== '') };
}

const START = (f) => `${f} is hidden from git (skip-worktree or assume-unchanged), so check cannot read it as the next commit; clear it`;
const WITH_COMMAND = (f) => `${START(f)} with: git update-index --no-skip-worktree --no-assume-unchanged -- ${f}`;
const NO_COMMAND = (f) => `${START(f)} with git update-index --no-skip-worktree --no-assume-unchanged on that file`;

function hiddenRepo(name) {
  const blockPage = placeRuleBlock('intro\n', readProject(landYaml({})).value).value;
  const dir = makeRepo({ yaml: {}, extra: { [RULE_PAGE]: blockPage } });
  sh(dir, 'config', 'user.email', '');
  sh(dir, 'checkout', '-q', '-b', 'topic');
  commit(dir, { [name]: 'one\n' }, 'a file');
  sh(dir, 'update-index', '--skip-worktree', '--', name);
  write(dir, { [name]: 'two\n' });
  return dir;
}

test('a plain name prints the command line as before', async () => {
  const r = await call([], { cwd: hiddenRepo('a.txt') });
  assert.ok(r.ls.includes(WITH_COMMAND('a.txt')), r.ls.join('\n'));
});

test('a name of every allowed punctuation prints the command line', async () => {
  const name = 'a@b+c,d:e=f-g.txt';
  const r = await call([], { cwd: hiddenRepo(name) });
  assert.ok(r.ls.includes(WITH_COMMAND(name)), r.ls.join('\n'));
});

for (const name of [`a${String.fromCharCode(0xe9)}.txt`, 'a b.txt', 'a;b', '$(x)', '-x', '=ls', '~a', '#a']) {
  test(`${JSON.stringify(name)} prints the line ending on that file, with no command`, async () => {
    const r = await call([], { cwd: hiddenRepo(name) });
    assert.ok(r.ls.includes(NO_COMMAND(name)), r.ls.join('\n'));
    assert.equal(r.ls.filter((l) => l.includes('update-index --no-skip-worktree --no-assume-unchanged --')).length, 0, r.ls.join('\n'));
  });
}
