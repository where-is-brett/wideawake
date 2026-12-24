// land install --from <wideawake repo>: lands the install branch init made, the first piece of a
// project's history. It is a bare form: the landing command takes no checkout state for it, so it
// reads its own (the checkout is clean and on main, or on the branch when main does not exist yet),
// and keeps its own hook snapshot. It lands only the method's own files, each checked against the
// running installed version, runs no project check, and moves main by compare and swap.
import fs from 'node:fs';
import path from 'node:path';
import { git, gitTry, refTree } from './tree.mjs';
import { gitIn, treeId, diffNames, modeIn, treeWith } from './land-git.mjs';
import { readProject } from './project.mjs';
import { recordsContext } from './records.mjs';
import { readVersion, versionDir } from './version.mjs';
import { fetchLine, refetchLine } from './fetch-hint.mjs';
import { OWN_ROOT, installedHere, readOwnVersion } from './own.mjs';
import { reachesKept } from './targets.mjs';
import { entryOn } from './changelog.mjs';
import { placeRuleBlock, initFiles } from './pages.mjs';
import { RULE_PAGE } from './rule-block.mjs';
import { NOT_UTF8, isUtf8, blobBytes } from './rule-place.mjs';
import { ruleSound } from './gate.mjs';
import { refuseFilteredWrites } from './attrs.mjs';
import { messageTrailers, readWordsTrailer } from './words.mjs';
import { norm } from './protected.mjs';
import { refuseHooksPath } from './hooks-path.mjs';
import { HANDOVER } from './move.mjs';
import {
  PROJECT_FILE, refuse, ruled, live, lstatOrNull, linkOnTheWay, requireMain, mainOrRefuse, requireWholeHistory, requireNothingHidden, requireNoAttribution,
  composeMessage, statusEdits, steps, safe, refSnapshot, hookSnapshot, requireRefs, requireHooks, requireConfigSame, requireZone,
} from './landing.mjs';

export const INSTALL_BRANCH = 'piece/wideawake-install';
export const INSTALL_NOTE = "land install ran no project check: it lands only the method's own files.";
export const SYSTEM_LINE = "core_from: system is installed by the principal; land install lands only the user form";

export function parseInstall(rest) {
  const i = rest.indexOf('--from');
  if (i < 0 || i + 1 >= rest.length || rest.indexOf('--from', i + 1) >= 0) return null;
  const from = rest[i + 1];
  if (typeof from !== 'string' || from === '' || from.startsWith('-')) return null;
  return { name: null, opts: { from }, args: [...rest.slice(0, i), ...rest.slice(i + 2)] };
}

// Whether `text` holds `part` on line boundaries: preceded by the start or "\n", followed by "\n"
// or the end.
function onLines(text, part) {
  if (part === '') return false;
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1)) {
    const end = i + part.length;
    if ((i === 0 || text[i - 1] === '\n') && (end === text.length || text[end] === '\n')) return true;
  }
  return false;
}

// The page among the top page and the stream page that is not what init's templates write for the
// answers read back from the pages themselves, or null. A field that cannot be read names its page;
// the read only proposes answers, the byte comparison decides. Never throws.
function skeletonMismatch(project, ctx, { top, streamPath, stream }, source) {
  const topText = top.toString('utf8');
  const streamText = stream.toString('utf8');
  const lines = topText.split('\n');
  const at = lines.indexOf('## What it is');
  const whatItIs = at >= 0 && at + 1 < lines.length ? lines[at + 1] : null;
  if (whatItIs === null) return ctx.top;
  const field = (re) => re.exec(streamText)?.[1] ?? null;
  const summary = field(/^summary: (.*)$/m);
  const date = field(/^Proposed at install, (\d{4}-\d{2}-\d{2})\. /m);
  if (summary === null || date === null) return streamPath;
  const answers = { stream: streamPath.slice(ctx.streamsDir.length, -'.md'.length), stream_summary: summary, what_it_is: whatItIs, date };
  const made = initFiles(project, answers, source);
  if (made.value === null) {
    // Only the top page's field at fault: the stream page's fields render.
    return initFiles(project, { ...answers, what_it_is: 'x' }, source).value === null ? streamPath : ctx.top;
  }
  for (const [p, bytes] of [[ctx.top, top], [streamPath, stream]]) {
    if (typeof made.value[p] !== 'string' || !Buffer.from(made.value[p], 'utf8').equals(bytes)) return p;
  }
  return null;
}

const tipOf = (root, ref) => (gitTry(root, 'rev-parse', '--verify', '-q', `${ref}^{commit}`) || '').trim() || null;

export async function landInstall(c) {
  const root = c.root;
  c.refs = refSnapshot(root);
  c.hooks = hookSnapshot(root);
  c.branchRef = `refs/heads/${INSTALL_BRANCH}`;
  c.written = new Set();
  c.created = new Set();
  c.mergeAdded = new Set();
  c.madeDirs = [];
  live.hooks = c;

  // 1. the branch and its project file
  const sha = tipOf(root, c.branchRef);
  if (sha === null) refuse(`no branch ${INSTALL_BRANCH}`);
  const branchId = treeId(root, sha);
  const branchT = refTree(root, branchId);
  const yamlText = branchT.read(PROJECT_FILE);
  if (yamlText === null) refuse(`${INSTALL_BRANCH} has no ${PROJECT_FILE}`);
  const read = readProject(yamlText, PROJECT_FILE);
  if (read.value === null) refuse(read.problems[0]);
  const project = read.value;
  requireZone(project);
  refuseHooksPath(root, project.git_hooks ?? []);
  if (project.core_from === 'system') refuse(SYSTEM_LINE);

  // 2. this code is the installed version the branch pins
  const home = process.env.HOME;
  if (typeof home !== 'string' || !path.isAbsolute(home)) refuse('HOME is not an absolute path');
  const ownVersion = readOwnVersion(OWN_ROOT);
  if (ownVersion.value === null) refuse(ownVersion.problems[0]);
  const why = installedHere(OWN_ROOT, home, project.wideawake);
  if (why !== null) {
    const missing = fs.existsSync(versionDir(home, project.wideawake)) ? '' : `; ${fetchLine(project.wideawake)}`;
    refuse(`${OWN_ROOT} is not the installed Wideawake ${project.wideawake} (${why})${missing}`);
  }

  // 3. the three hashes
  const own = readVersion(OWN_ROOT);
  if (own.hash === null) refuse(`${OWN_ROOT} does not hash: ${own.problems[0]}; ${refetchLine(project.wideawake)}`);
  // From here every byte compared or placed comes from what was hashed, never from the disk again.
  const source = (rel) => own.files.get(`core/${rel}`)?.bytes ?? null;
  if (c.readAfterHash) c.readAfterHash();
  if (own.hash !== project.core_hash) refuse(`the installed copy's hash is ${own.hash}, and the branch's core_hash is ${project.core_hash}`);
  const from = path.resolve(process.cwd(), c.opts.from);
  const logged = entryOn(from, project.wideawake);
  if (logged.entry === null) refuse(logged.problems[0]);
  if (logged.entry.hash !== own.hash) refuse(`the installed copy's hash is ${own.hash}, and the change log's hash for ${project.wideawake} is ${logged.entry.hash}`);

  // 4. main, the branch's ancestry, the checkout
  // with or without a main, and before any answer that history gives
  requireWholeHistory(root);
  const mainSha = mainOrRefuse(root);
  let mainId = null;
  let mainT = null;
  if (mainSha !== null) {
    mainId = treeId(root, mainSha);
    mainT = refTree(root, mainId);
    if (modeIn(root, mainId, PROJECT_FILE) !== null) refuse('Wideawake is already installed here; a version moves only by land upgrade');
    if (gitTry(root, 'merge-base', '--is-ancestor', mainSha, sha) === null) refuse(`${INSTALL_BRANCH} is not a descendant of main`);
    requireMain(root);
  } else {
    const cur = (gitTry(root, 'symbolic-ref', '--short', '-q', 'HEAD') || '').trim();
    if (cur !== INSTALL_BRANCH) refuse(`with no main, run from the checkout of ${INSTALL_BRANCH} (this is ${cur || 'a detached head'})`);
  }
  // the branch is init's one commit: on main's head, or with no parent when there is no main
  const parentsOf = git(root, 'rev-list', '--parents', '-n', '1', sha).trim().split(' ').slice(1);
  if (mainSha !== null && (parentsOf.length !== 1 || parentsOf[0] !== mainSha)) refuse(`${INSTALL_BRANCH} must be one commit on main: its tip's only parent is main's head`);
  if (mainSha === null && parentsOf.length !== 0) refuse(`${INSTALL_BRANCH} must be one commit with no parent, as init makes it with no main`);
  requireNothingHidden(root);
  if (git(root, 'status', '--ignore-submodules=dirty', '--porcelain', '-uall').trim() !== '') refuse('the working tree is not clean');

  // 5. the shape: only what init writes
  const ctx = recordsContext(project);
  const check = typeof project.check === 'string' ? project.check : null;
  if (check !== null) {
    if (mainSha === null) refuse(`the project file names the check ${check}, and with no main there is no ${check} to be checked; set check later by land pages`);
    const info = modeIn(root, mainId, check);
    if (info === null || info.type !== 'blob' || !['100644', '100755'].includes(info.mode)) refuse(`the check ${check} is not a regular file on main`);
  }
  // The status files are this landing's to write: main holds neither.
  const statusPaths = [`${ctx.root}/status.json`, `${ctx.root}/status.md`];
  if (mainId !== null) {
    for (const p of statusPaths) {
      if (modeIn(root, mainId, p) !== null) refuse(`${p} is on main already; land install writes the status files`);
    }
  }
  // With no main, every path against the empty tree, gitlinks included.
  const emptyTree = gitIn(root, ['hash-object', '-t', 'tree', '--stdin'], { input: '' }).trim();
  const names = diffNames(root, mainSha === null ? emptyTree : mainId, branchId);
  // Nothing under .claude/ or .git/, and no .mcp.json, whatever the project file says.
  for (const p of [...names, ...statusPaths]) {
    const n = norm(p);
    for (const d of ['.claude', '.git']) {
      if (n === d || n.startsWith(`${d}/`)) refuse(`${p} is under ${d}/, which land install never lands`);
    }
    if (n === '.mcp.json') refuse(`${p} is .mcp.json, which land install never lands`);
  }
  // The paths the records root decides, as init checks the paths the principal chose.
  const streamNames = names.filter((p) => p.startsWith(ctx.streamsDir));
  for (const p of [ctx.top, ...streamNames, `${ctx.briefsDir}.gitkeep`, ...statusPaths]) {
    const kept = reachesKept(p);
    if (kept !== null) refuse(`${p} ${kept}`);
  }
  if (check !== null && names.includes(check)) refuse(`${check} is the project's check file, and an install branch may not add or change it`);
  const handover = new Map(HANDOVER.map((e) => [`scripts/${e}`, `core/scripts/handover/${e}`]));
  if (mainT !== null) {
    const page = modeIn(root, mainId, RULE_PAGE);
    if (page !== null && (page.type !== 'blob' || !['100644', '100755'].includes(page.mode))) refuse(`${RULE_PAGE} is not a regular file on main`);
    if (page !== null && !isUtf8(blobBytes(root, mainT.oid(RULE_PAGE)))) refuse(NOT_UTF8);
  }
  const expectedPage = placeRuleBlock(mainT === null ? null : mainT.read(RULE_PAGE), project, source);
  if (expectedPage.value === null) refuse(`${RULE_PAGE}: ${expectedPage.problems[0]}`);
  let streamPage = null;
  for (const p of names) {
    const here = modeIn(root, branchId, p);
    if (here === null) refuse(`${p} is removed by ${INSTALL_BRANCH}, which land install never lands`);
    if (here.type !== 'blob') refuse(`${p} is not a plain file on ${INSTALL_BRANCH}`);
    const text = () => branchT.read(p);
    const bytes = () => gitIn(root, ['cat-file', 'blob', `${sha}:${p}`], { buffer: true });
    const mode = (want) => {
      if (here.mode !== want) refuse(`${p} has mode ${here.mode} on ${INSTALL_BRANCH}, not ${want}`);
    };
    if (p === PROJECT_FILE) {
      mode('100644');
    } else if (handover.has(p)) {
      mode('100755');
      const want = own.files.get(handover.get(p))?.bytes;
      if (want === undefined) refuse(`${path.join(OWN_ROOT, handover.get(p))} cannot be read`);
      if (!bytes().equals(want)) refuse(`${p} is not the file Wideawake ${project.wideawake} hands over`);
    } else if (p === RULE_PAGE) {
      const was = mainT === null ? null : modeIn(root, mainId, RULE_PAGE);
      mode(was === null ? '100644' : was.mode);
      if (!isUtf8(bytes())) refuse(NOT_UTF8);
      if (text() !== expectedPage.value) refuse(`${p} is not main's page with the Wideawake ${project.wideawake} block placed`);
    } else if (p === ctx.top) {
      mode('100644');
    } else if (p === `${ctx.briefsDir}.gitkeep`) {
      mode('100644');
      if (bytes().length !== 0) refuse(`${p} is not empty`);
    } else if (p.startsWith(ctx.streamsDir) && /^[a-z0-9]+(-[a-z0-9]+)*\.md$/.test(p.slice(ctx.streamsDir.length))) {
      if (streamPage !== null) refuse(`${p} is a second stream page; land install lands one`);
      streamPage = p;
      mode('100644');
    } else {
      refuse(`${p} is not a file land install lands`);
    }
  }
  // Every path init writes is on the branch as init writes it.
  for (const p of [PROJECT_FILE, ...handover.keys(), ctx.top, `${ctx.briefsDir}.gitkeep`, RULE_PAGE]) {
    if (!names.includes(p)) refuse(`${p} is not on ${INSTALL_BRANCH} as init writes it`);
  }
  if (streamPage === null) refuse(`${INSTALL_BRANCH} has no stream page under ${ctx.streamsDir}; init writes one`);
  // The records are the skeleton init writes: rendered again by init's templates from the landed
  // pages' own fields, each page comes back byte for byte, so no other state, scope or bullet lands.
  const blobOf = (p) => gitIn(root, ['cat-file', 'blob', `${sha}:${p}`], { buffer: true });
  const unlike = skeletonMismatch(project, ctx, { top: blobOf(ctx.top), streamPath: streamPage, stream: blobOf(streamPage) }, source);
  if (unlike !== null) refuse(`${unlike} is not the page init writes`);
  const status = statusEdits(c, branchId);
  if (status.size !== statusPaths.length || !statusPaths.every((p) => status.has(p))) throw new Error('the status files are not where the records root puts them');
  // The paths the landing will write that are not there now: an undo may remove only these.
  const fresh = [];
  for (const p of [...status.keys(), ...names]) {
    if (mainT !== null && mainT.oid(p) !== null) continue;
    const seg = linkOnTheWay(root, p);
    if (seg) refuse(`${p}: ${seg} is a link in the checkout`);
    if (mainSha !== null || status.has(p)) {
      if (lstatOrNull(path.join(root, p)) !== null) refuse(`${p} exists in the checkout and is not tracked, so the landing would write over it`);
      fresh.push(p);
    }
  }

  // 6. the records read
  ruled(ruleSound({ after: branchT }));

  // 7. the principal's words and the file they were read
  const key = project.principal.words_trailer;
  const words = c.trailers.filter((t) => t.key === key);
  const parsed = words.length === 1 ? readWordsTrailer(words[0].value) : null;
  if (parsed === null || parsed.brief !== undefined) refuse(`the message needs one plain dated ${key} trailer: ${key}: "<their words>" (<YYYY-MM-DD>)`);
  if (!onLines(c.message, yamlText.replace(/\r\n/g, '\n'))) refuse(`the message does not hold ${PROJECT_FILE} as the principal was read it`);
  const message = composeMessage(c.message, { note: INSTALL_NOTE });
  requireNoAttribution(message);
  if (messageTrailers(message).filter((t) => t.key === key).length !== 1) refuse(`the ${key} trailer would not stay the one trailer of the message`);

  // 8. the commit: nothing runs between the checks above and the move
  const finalId = treeWith(root, branchId, status);
  const parents = mainSha === null ? [sha] : [mainSha, sha];
  const made = gitIn(root, ['commit-tree', finalId, ...parents.flatMap((p) => ['-p', p]), '-F', '-'], { input: `${message}\n`, what: 'commit-tree' }).trim();
  let moved = false;
  let checkedOut = false;
  // Steps that only move a ref run no config program, so they are `safe` and always run; the steps that
  // write the checkout (read-tree -u, reset --hard) are skipped when the undo environment cannot be built.
  live.undo = steps(
    safe(() => {
      if (moved && mainSha === null) gitTry(root, 'symbolic-ref', 'HEAD', c.branchRef);
    }),
    () => {
      if (!moved) return;
      if (mainSha === null) gitTry(root, 'reset', '-q', '--hard', sha);
      else if (checkedOut) gitTry(root, 'read-tree', '-m', '-u', finalId, mainId);
    },
    safe(() => {
      if (!moved) return;
      if (mainSha === null) gitTry(root, 'update-ref', '-d', 'refs/heads/main', made);
      else gitTry(root, 'update-ref', 'refs/heads/main', mainSha, made);
      // A forward read-tree or checkout that failed partway may have written some of the new paths
      // and left the index without them, so the steps above would not take them away. Remove what
      // this run would have written that was not there before (checked above), and nothing else.
      // No test forces that partial failure: it cannot be made to happen reliably from outside.
      for (const p of fresh) {
        const abs = path.join(root, p);
        if (linkOnTheWay(root, p)) continue;
        const st = lstatOrNull(abs);
        if (st !== null && !st.isDirectory()) {
          try {
            fs.unlinkSync(abs);
          } catch {
            // left in place; the undo goes on
          }
        }
      }
    }),
  );
  // read-tree and checkout write the landed paths: none may carry a filter attribute at the tree they read
  refuseFilteredWrites(c, finalId, [...status.keys(), ...names]);
  requireConfigSame(c);
  moved = true;
  if (mainSha === null) {
    gitIn(root, ['update-ref', 'refs/heads/main', made, ''], { what: 'update-ref' });
    gitIn(root, ['checkout', '-q', 'main'], { what: 'checkout' });
  } else {
    gitIn(root, ['update-ref', 'refs/heads/main', made, mainSha], { what: 'update-ref' });
    checkedOut = true;
    gitIn(root, ['read-tree', '-m', '-u', mainId, finalId], { what: 'read-tree' });
  }
  if ((gitTry(root, 'symbolic-ref', 'HEAD') || '').trim() !== 'refs/heads/main') throw new Error('HEAD no longer points at main');
  if (treeId(root, 'HEAD') !== finalId) throw new Error('the commit holds a different tree from the tree the checks read');
  if (git(root, 'status', '--ignore-submodules=dirty', '--porcelain', '-uall').trim() !== '') throw new Error('the checkout is not clean after the landing');
  requireRefs(c);
  requireHooks(c);
  requireConfigSame(c);
  live.undo = null;
  c.lines.push(INSTALL_NOTE);
}
