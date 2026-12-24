// The landing command: the one way onto main. The forms are in lib/land-forms.mjs; the rules are
// pure functions in lib/gate.mjs. When a case is unclear it refuses (exit 1, one line
// "land: refused: ..."), and on every refusal or error the repository is as it was and the lock is
// gone. Exit codes: 0 landed, 1 refused or error, 2 usage, 130 and 143 on a signal. Never pushes,
// never forces. Nothing in the environment changes a landing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv, clearEnvFor, gitTry, narrowProcessPath, narrowToTopLines, refTree, requireEnvSame, useEnvFor } from './lib/tree.mjs';
import { headSha, treeId, untracked } from './lib/land-git.mjs';
import { loadProject } from './lib/project.mjs';
import { recordsContext } from './lib/records.mjs';
import { registryFor } from './lib/kinds.mjs';
import { messageTrailers, wordsContext } from './lib/words.mjs';
import { mainRefusal } from './lib/gate.mjs';
import { FORMS, NAME_PATTERN } from './lib/land-forms.mjs';
import { objectFormat } from './lib/object-format.mjs';
import { refuseHooksPath } from './lib/hooks-path.mjs';
import { SYSTEM } from './lib/install-record.mjs';
import { eolSettings, refuseOutsideAttributes } from './lib/attrs.mjs';
import {
  Refusal, RULE_BLOCK_OF, NO_CHECK_LINE, live, cleanup, acquireLock, requireMain, requireWholeHistory, requireNoAttribution, ruled, PROJECT_FILE, requireZoneCorrected, refSnapshot, hookSnapshot, landingEnv, configList, filterValues, requireDriverNamesReadable,
} from './lib/landing.mjs';

const usageText = () => Object.values(FORMS).map((f, i) => `${i === 0 ? 'usage: ' : '       '}${f.usage}`).join('\n');

export function parseArgs(argv, cwd) {
  const [form, ...rest] = argv;
  if (typeof form !== 'string' || !Object.hasOwn(FORMS, form)) return null;
  const spec = FORMS[form];
  let name = null;
  let args = rest;
  let opts = {};
  if (typeof spec.parse === 'function') {
    // the form reads its own arguments and leaves the rest for the message rules
    const own = spec.parse(rest);
    if (!own) return null;
    name = own.name ?? null;
    if (name !== null && (typeof name !== 'string' || !NAME_PATTERN.test(name))) return null;
    opts = own.opts ?? {};
    args = own.args ?? [];
  } else if (spec.takesName) {
    name = rest[0];
    if (!name || !NAME_PATTERN.test(name)) return null;
    args = rest.slice(1);
  }
  let message = null;
  if (args[0] === '-m' && args.length === 2) message = args[1];
  else if (args[0] === '-F' && args.length === 2) {
    try {
      message = fs.readFileSync(path.resolve(cwd, args[1]), 'utf8');
    } catch {
      return null;
    }
  } else if (!spec.takesName && args.length >= 1 && !args[0].startsWith('-')) message = args.join(' ');
  else if ((spec.takesName || spec.parse) && name !== null && args.length === 0) message = `Land ${form} ${name}`;
  if (message === null) return null;
  message = message.replace(/\r\n/g, '\n').trim();
  if (message === '' || message.includes('\0')) return null;
  return { form, name, message, opts };
}

function realDay(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function done(parsed, c) {
  console.log(`landed ${parsed.form}${parsed.name ? ` ${parsed.name}` : ''}`);
  for (const l of c.lines) console.log(l);
  if (c.noCheck) console.log(NO_CHECK_LINE);
  console.log('Next: each owner brings main into its branch at its next task boundary.');
  return 0;
}

export async function run(argv, { cwd = process.cwd(), today = null, now = null, readAfterHash = undefined, system = SYSTEM } = {}) {
  const parsed = parseArgs(argv, cwd);
  if (!parsed) {
    console.error(usageText());
    return 2;
  }
  if (today !== null && !realDay(today)) {
    console.error('land: the day given is not a date YYYY-MM-DD');
    return 2;
  }
  let root = null;
  try {
    const { started } = narrowProcessPath(cwd);
    const top = gitTry(cwd, 'rev-parse', '--show-toplevel');
    if (top !== null) {
      root = top.replace(/\n$/, '');
      for (const line of narrowToTopLines('land', root, started)) console.error(line);
    }
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    console.error(`land: ${String(e.message).replace(/\s+/g, ' ')}`);
    return 1;
  }
  if (root === null) {
    console.error('land: not in a git repository');
    return 2;
  }
  cleanEnv(root); // the carried config values are read now, before any merge can change a file they come from
  const onSignal = (sig) => () => {
    cleanup();
    process.exit(sig === 'SIGINT' ? 130 : 143);
  };
  const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((s) => [s, onSignal(s)]);
  live.root = root;
  live.lock = null;
  live.undo = null;
  live.child = null;
  live.pgid = null;
  live.trial = null;
  live.hooks = null;
  live.putBack = [];
  try {
    live.lock = acquireLock(root);
    for (const [s, h] of handlers) process.on(s, h);
    // one environment for every git call of this landing, and the configuration as it is now
    requireDriverNamesReadable(root);
    const startEnv = landingEnv(root);
    useEnvFor(root, startEnv);
    const config = configList(root);
    // a key that came into the config between building the environment and reading it is refused
    requireEnvSame(startEnv, landingEnv(root));
    const filters = filterValues(root); // the undo puts these back by value
    const format = objectFormat(root);
    const eol = eolSettings(root);
    refuseOutsideAttributes(root);
    let c;
    if (FORMS[parsed.form].bare === true) {
      requireNoAttribution(parsed.message);
      c = {
        root,
        config,
        filters,
        format,
        eol,
        form: parsed.form,
        name: parsed.name,
        message: parsed.message,
        trailers: messageTrailers(parsed.message),
        opts: parsed.opts ?? {},
        today,
        now,
        readAfterHash,
        lines: [],
        noCheck: false,
      };
      live.hooks = null;
      await FORMS[parsed.form].land(c);
      return done(parsed, c);
    }
    requireMain(root);
    requireWholeHistory(root);
    const head = headSha(root);
    const mainTree = treeId(root, head);
    const mainT = refTree(root, mainTree);
    ruled(mainRefusal(mainT));
    requireNoAttribution(parsed.message);
    const project = loadProject(mainT).value;
    // pages is the form that corrects an unknown zone; runRules judges what it may change
    if (parsed.form !== 'pages') requireZoneCorrected(project);
    refuseHooksPath(root, project?.git_hooks ?? []);
    c = {
      root,
      config,
      filters,
      format,
      eol,
      head,
      mainTree,
      form: parsed.form,
      name: parsed.name,
      message: parsed.message,
      trailers: messageTrailers(parsed.message),
      opts: parsed.opts ?? {},
      lines: [],
      today,
      now,
      project,
      ctx: recordsContext(project),
      wctx: wordsContext(mainT.read(PROJECT_FILE)),
      registry: registryFor(project),
      ruleBlock: RULE_BLOCK_OF,
      written: new Set(),
      created: new Set(),
      mergeAdded: new Set(),
      madeDirs: [],
      untracked: untracked(root),
      system,
      noCheck: false,
      refs: refSnapshot(root),
      hooks: hookSnapshot(root),
    };
    live.hooks = c;
    await FORMS[parsed.form].land(c);
    return done(parsed, c);
  } catch (e) {
    cleanup();
    const putBack = () => {
      if (live.putBack.length) console.error(`put back: ${live.putBack.join(', ')}`);
    };
    if (e instanceof Refusal) {
      console.error(`land: ${String(e.message).replace(/\s+/g, ' ')}`);
      putBack();
      return 1;
    }
    console.error(`land: error: ${String(e.message).split('\n')[0]}`);
    putBack();
    return 1;
  } finally {
    for (const [s, h] of handlers) process.off(s, h);
    cleanup();
    clearEnvFor(root);
  }
}

// Run directly: compare real paths, so a symlinked path to this file still runs the command.
function runDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (runDirectly()) {
  process.exitCode = await run(process.argv.slice(2));
}
