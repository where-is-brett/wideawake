// The rows that install with the running Node can run only where the installer takes it: a Node whose
// chain of folders the running user can write is refused, and rightly. `test` and `it` here are
// node:test's, with one difference: a row that met exactly that refusal, of the running Node, is
// skipped with the installer's own reason. Any other refusal or error fails the row as before.
// With WIDEAWAKE_REQUIRE_CLEAN_NODE set (GitHub's check sets it), nothing is skipped: those rows fail.
import nodeTest from 'node:test';

export const REQUIRED = 'WIDEAWAKE_REQUIRE_CLEAN_NODE';

export class NodeNotClean extends Error {}

// Called with every result of the installer. Its last line must be the refusal of a Node's chain, the
// Node must be the running one, and `problems`, the core's own reader of the running Node's chain, must
// find one too.
export function takesRunningNode(args, r, { problems, env = process.env }) {
  if (r.status !== 3 || args[args.indexOf('--node') + 1] !== process.execPath) return;
  const line = r.stderr.trimEnd().split('\n').at(-1);
  const why = /^wideawake-install-version: (the Node chain: .+)$/.exec(line)?.[1];
  if (why === undefined) return;
  if (problems().length === 0) return;
  if (env[REQUIRED]) throw new Error(`${why}; ${REQUIRED} is set, so this row must run`);
  throw new NodeNotClean(`the installer refuses the running Node, so this row cannot run here: ${why}`);
}

const orSkip = (fn) => async (t) => {
  try {
    await fn(t);
  } catch (e) {
    if (!(e instanceof NodeNotClean)) throw e;
    t.skip(e.message);
  }
};
export const test = (name, ...rest) => nodeTest(name, ...rest.slice(0, -1), orSkip(rest.at(-1)));
export const it = test;
