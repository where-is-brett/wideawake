// plan-upgrade [<version>] --from <Wideawake clone>: says what the next landing of a move to another
// version of Wideawake changes, and prints the brief that asks the principal for it, the landing's
// message file and its command. It reads main of the project it is run in, wherever the checkout
// stands, writes nothing there but git objects, and takes no lock. The version main pins prints its
// own questions, since its code is what compares them; a project on a version that lands no scripts
// runs the new version's copy. Exit codes: 0 a move can start or nothing is needed, 1 something
// blocks, 2 usage, 130 and 143 on a signal. It is advice: the landing judges everything again.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnv, clearEnvFor, gitTry, narrowProcessPath, narrowToTopLines, refTree, useEnvFor } from './lib/tree.mjs';
import { treeId, treeWith } from './lib/land-git.mjs';
import { loadProject } from './lib/project.mjs';
import { recordsContext } from './lib/records.mjs';
import { mainRefusal } from './lib/gate.mjs';
import { eolSettings, refuseFilteredWrites, refuseOutsideAttributes } from './lib/attrs.mjs';
import { refuseHooksPath } from './lib/hooks-path.mjs';
import { objectFormat } from './lib/object-format.mjs';
import { SYSTEM, systemVersion } from './lib/install-record.mjs';
import { VERSION_RE, compareVersions, hardGit, versionDir } from './lib/version.mjs';
import { OWN_ROOT, readOwnVersion } from './lib/own.mjs';
import { entryTexts, readChangelog } from './lib/changelog.mjs';
import { HANDOVER, moveEdits } from './lib/move.mjs';
import { askedPaths, briefFor, moveBrief } from './lib/move-brief.mjs';
import { endTrial, runTrial, safeLine } from './lib/trial.mjs';
import { blockInput, copyAndBlock, findVersion, installedAndBlock, loggedEntry, requireNoPieceInFlight, requireSameMajor, settleFiles } from './lib/land-upgrade.mjs';
import { quoted } from './lib/fetch-hint.mjs';
import { mainOf } from './lib/main-ref.mjs';
import { Refusal, refuse, ruled, landingDay, landingEnv, mainOrRefuse, requireNoLeftover, requireWholeHistory, requireZoneCorrected, statusEdits } from './lib/landing.mjs';

const USAGE = 'usage: plan-upgrade [<version>] --from <Wideawake clone>';
// The versions whose land upgrade writes the version lines and the rule block, and no script: the
// scripts that differ follow in a settle.
const LANDS_NO_SCRIPTS = ['0.1.0'];
const SCRIPT_PATHS = HANDOVER.map((name) => `scripts/${name}`);

function parseArgs(argv) {
  let version = null;
  let from = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--from') {
      const value = argv[++i];
      if (from !== null || !value || value.startsWith('-')) return null;
      from = value;
    } else {
      if (version !== null || !VERSION_RE.test(argv[i])) return null;
      version = argv[i];
    }
  }
  return from === null ? null : { version, from };
}

// Text from a file or a path, safe to print: line by line, none of them cut.
const safe = (text) => String(text).split('\n').map((line) => safeLine(line.replace(/\r$/, ''))).join('\n');
// One line, as land prints a refusal.
const oneLine = (text) => safe(String(text).replace(/\s+/g, ' '));
// The lines of a change log entry, each behind a mark, so that none can pass for a line of this command.
const marked = (text) => text.split('\n').map((line) => `| ${line.replaceAll('\t', '    ')}`.trimEnd());
const say = (...lines) => console.log(lines.map(safe).join('\n'));
// The lines that each text to save or run stands between.
const BORDER = '----------';
const bordered = (text) => [BORDER, text, BORDER];
const scriptOf = (dir) => path.join(dir, 'core', 'scripts', 'plan-upgrade.mjs');

async function plan({ root, cwd, env, system, now, asked, live }) {
  refuseOutsideAttributes(root);
  const head = mainOrRefuse(root);
  if (head === null) refuse('the project has no main');
  requireWholeHistory(root);
  const mainTree = treeId(root, head);
  const mainT = refTree(root, mainTree);
  ruled(mainRefusal(mainT));
  const project = loadProject(mainT).value;
  requireZoneCorrected(project);
  refuseHooksPath(root, project.git_hooks ?? []);

  const home = env.HOME;
  if (typeof home !== 'string' || !path.isAbsolute(home)) refuse('HOME is not an absolute path');
  const from = path.resolve(cwd, asked.from);
  if (oneLine(from) !== from) refuse(`the path of the Wideawake clone cannot be printed as it is: ${oneLine(from)}; use a clone at another path`);
  const cur = project.wideawake;
  // 0.1.0 has no plan-upgrade, so a newer copy is run here, and naming the pin asks for nothing it can give
  const own = readOwnVersion(OWN_ROOT);
  if (own.value === null) refuse(own.problems[0]);
  const v = asked.version ?? own.value;
  if (LANDS_NO_SCRIPTS.includes(cur) && v === cur) {
    console.error(`plan-upgrade: the project is on ${cur} already; name the version to move to`);
    return 1;
  }
  const isSystem = project.core_from === 'system';
  if (own.value !== cur && !LANDS_NO_SCRIPTS.includes(cur)) {
    const pinned = isSystem ? systemVersion(cur, { system }).dir : versionDir(home, cur);
    console.error(safe(`plan-upgrade: main pins ${cur}; run its own: node ${quoted(scriptOf(pinned))} ${v} --from ${quoted(from)}`));
    return 1;
  }

  // what land upgrade refuses before it writes, in its order and by its own functions
  requireSameMajor(cur, v);
  const { installed, dir } = findVersion({ v, id: project.project, isSystem, system, home });
  const entry = loggedEntry({ root, v, from, home, installed });
  const log = hardGit(from, ['show', `${mainOf((args) => hardGit(from, args))}:CHANGELOG.md`]);
  if (readChangelog(log).value?.get(v)?.hash !== entry.hash) refuse(`the change log on ${from}'s main changed while it was read; run this again`);
  const { page, yaml } = blockInput({ root, mainTree, v, hash: entry.hash });
  const given = { v, from, want: entry.hash, home, page, yaml };
  const copied = isSystem ? installedAndBlock({ installed, ...given }) : copyAndBlock({ dir, ...given });
  const settle = v === cur;
  const files = settle ? settleFiles({ pinned: project.core_hash, entry, v, from, isSystem, files: copied.files }) : copied.files;
  const move = moveEdits({ root, mainTree, version: v, hash: entry.hash, files, block: () => copied.block });
  if (move.problem !== null) refuse(move.problem);
  const noScripts = !settle && LANDS_NO_SCRIPTS.includes(cur);
  const edits = new Map([...move.edits].filter(([p]) => !noScripts || !SCRIPT_PATHS.includes(p)));
  if (settle && edits.size === 0) {
    say(`the project is on ${v} and holds everything it hands over`);
    return 0;
  }
  requireNoPieceInFlight({ cur, v, entry, mainT });
  // land looks on disk, in a checkout of main; this may be run from another branch
  for (const p of SCRIPT_PATHS) requireNoLeftover({ root, mainTree, onMain: true }, p);
  const afterId = treeWith(root, mainTree, edits);
  const statusPaths = [...statusEdits({ root }, afterId).keys()];
  refuseFilteredWrites({ root, format: objectFormat(root), eol: eolSettings(root) }, afterId, [...edits.keys(), ...statusPaths]);
  const trial = await runTrial({ root, treeId: afterId, version: v, statusPaths, home, live });
  if (trial.problem !== null) refuse(trial.problem);

  const changed = [...edits.keys()].sort();
  const want = { move: settle ? 'settle' : 'version', cur, to: v, hash: entry.hash, protectedPaths: changed };
  const { name, open } = briefFor(mainT, want);
  const file = `${recordsContext(project).briefsDir}${name}.md`;
  const day = landingDay({ project, now });
  const principal = project.principal.name;
  const brief = moveBrief({ ...want, protectedPaths: askedPaths({ protectedPaths: changed, file, project }), name, asked: day, updated: day, principal });

  // the entries from where the project is to the target, the target's own among them
  const up = compareVersions(v, cur) > 0;
  const entries = entryTexts(log, '0.0.0', up ? v : cur)
    .filter((e) => (up ? compareVersions(e.version, cur) > 0 : compareVersions(e.version, v) >= 0));

  say(
    settle
      ? `This landing takes the files Wideawake ${v} hands over, and changes ${changed.join(', ')}.`
      : `This landing moves the project from Wideawake ${cur} to ${v}, and changes ${changed.join(', ')}.`,
    '',
    ...entries.flatMap((e) => [...marked(e.text), '']),
    `${principal}, compare the hash on the brief's Basis line, ${entry.hash}, with the published release's own page, not with this output.`,
    '',
    ...(open
      ? [`1. The question is already asked: ${file} is open on main and waits for ${principal}'s answer.`]
      : [`1. Save the text between the lines as ${file}, and ask it with: scripts/land pages -m 'Ask about Wideawake ${v}'`, ...bordered(brief.replace(/\n$/, ''))]),
    '',
    `2. ${principal} types the answer. Only yes moves the project: with any other answer, do not go on. Give the brief's Answer line this form, with the answer as ${principal} typed it and its date:`,
    `- Answer: ${principal}, "<the answer>", <YYYY-MM-DD>`,
    'Set state: closed and updated, and leave the brief uncommitted. Save the text between the lines, with the same answer and date filled in, as a message file outside the project:',
    ...bordered(`${settle ? `Take the files of Wideawake ${v}` : `Move to Wideawake ${v}`}\n\n${project.principal.words_trailer}: ${name}#T1: "<the answer>" (<YYYY-MM-DD>)`),
    '',
    "3. Then run the command between the lines, with the message file's path in place of <message file>:",
    ...bordered(`scripts/land upgrade ${v} --from ${quoted(from)} -F <message file>`),
    '',
    fs.existsSync(scriptOf(installed?.dir ?? dir))
      ? `When it has landed, run this again: node ${quoted(scriptOf(installed?.dir ?? dir))} --from ${quoted(from)}`
      : `Wideawake ${v} has no plan-upgrade, so there is nothing to run again after the landing.`,
  );
  return 0;
}

export async function run(argv, { cwd = process.cwd(), env = process.env, system = SYSTEM, now = null } = {}) {
  const asked = parseArgs(argv);
  if (asked === null) {
    console.error(USAGE);
    return 2;
  }
  let root = null;
  try {
    const { started } = narrowProcessPath(cwd);
    const top = gitTry(cwd, 'rev-parse', '--show-toplevel');
    if (top !== null) {
      root = top.replace(/\n$/, '');
      for (const line of narrowToTopLines('plan-upgrade', root, started)) console.error(line);
    }
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    console.error(oneLine(`plan-upgrade: ${e.message}`));
    return 1;
  }
  if (root === null) {
    console.error('plan-upgrade: not in a git repository');
    return 2;
  }
  cleanEnv(root);
  const live = { trial: null, child: null, pgid: null };
  const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP'].map((sig) => [sig, () => {
    endTrial(live);
    process.exit(sig === 'SIGINT' ? 130 : 143);
  }]);
  for (const [sig, handler] of handlers) process.on(sig, handler);
  try {
    useEnvFor(root, landingEnv(root));
    return await plan({ root, cwd, env, system, now, asked, live });
  } catch (e) {
    console.error(oneLine(`plan-upgrade: ${e instanceof Refusal ? e.message : `error: ${e.message}`}`));
    return 1;
  } finally {
    for (const [sig, handler] of handlers) process.off(sig, handler);
    endTrial(live);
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

// scripts/land cleans both before it hands over; a command run by its path does it here.
if (runDirectly()) {
  process.env.PATH = '/usr/bin:/bin';
  if (!path.isAbsolute(process.env.TMPDIR ?? '')) {
    console.error('plan-upgrade: TMPDIR is not set to an absolute path; set it and run this again');
    process.exitCode = 1;
  } else process.exitCode = await run(process.argv.slice(2));
}
