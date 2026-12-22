// The hook rule in a landing: what the landed tree makes Claude Code run
// needs a cover line, what a hook runs from is protected, links may not lead into protected paths,
// every gitlink must be listed, and an attribute change to a protected path counts as a change to it.
// Reads the git trees of the landing; the pure reading of declarations is hook-decls.mjs.
import fs from 'node:fs';
import { posix } from 'node:path';
import { gitIn } from './land-git.mjs';
import { refuse } from './gate.mjs';
import { loadProject } from './project.mjs';
import { hookProblems, hookProblemItems, kindOf, marketplaceCandidates, readAll } from './hook-decls.mjs';
import { relByIdentity } from './tree.mjs';
import { norm, normSegments, protectedEntries, protectedMatcher } from './protected.mjs';

const MAX_STEPS = 40;
const ATTRS = ['text', 'eol', 'crlf', 'ident', 'filter', 'working-tree-encoding'];
const byCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const stripSlash = (p) => String(p).replace(/\/+$/, '');

// Every path of a tree with its mode and object id, from ls-tree under a clean environment.
function treeEntries(g, treeId) {
  const out = new Map();
  const text = g(['ls-tree', '-r', '-z', '--full-tree', treeId]);
  for (const entry of text.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    const [mode, , oid] = entry.slice(0, tab).split(' ');
    out.set(entry.slice(tab + 1), { mode, oid });
  }
  return out;
}

// The real path of an absolute path that may not exist yet: its deepest existing folder, resolved
// (the native call, which gives the disk's own case).
function realOf(abs) {
  let rest = '';
  let cur = abs;
  for (;;) {
    try {
      return stripSlash(`${fs.realpathSync.native(cur)}${rest}`) || '/';
    } catch {
      const up = posix.dirname(cur);
      if (up === cur) return abs;
      rest = `/${posix.basename(cur)}${rest}`;
      cur = up;
    }
  }
}

// An absolute path as a path relative to the checkout root, or null when it is not inside.
function relInside(x, roots) {
  for (const r of roots) {
    if (x === r) return '';
    if (x.startsWith(`${r}/`)) return x.slice(r.length + 1);
  }
  // another spelling of a place in the checkout (other case, NFD, /System/Volumes/Data), or a path that
  // cannot be read to decide: judged by identity, the same test the PATH narrowing makes
  return x.startsWith('/') && roots.length > 0 ? relByIdentity(roots[0], x) : null;
}

// The links of a tree by their normed path, as the protected set compares.
const linkIndex = new WeakMap();
function linksOf(entries) {
  if (!linkIndex.has(entries)) {
    const m = new Map();
    for (const [p, e] of entries) if (e.mode === '120000') m.set(norm(p), p);
    linkIndex.set(entries, m);
  }
  return linkIndex.get(entries);
}

// Where a link leads, read on the tree: { kind: 'path', path } (the root-relative path, links on the
// way followed), 'outside' (above the root, or an absolute path elsewhere), 'absolute' (an absolute
// path inside the checkout) or 'loop'.
function resolveLink(linkPath, entries, targetOf, roots) {
  let p = linkPath;
  const via = []; // the links passed on the way, the first being the link itself
  let back = false; // an absolute or climbing target led back into the checkout on the way
  const links = linksOf(entries);
  for (let step = 0; step <= MAX_STEPS; step++) {
    const segs = p.split('/');
    let hit = -1;
    let at = '';
    for (let i = 1; i <= segs.length; i++) {
      const found = links.get(norm(segs.slice(0, i).join('/')));
      if (found !== undefined) {
        hit = i;
        at = found;
        break;
      }
    }
    if (hit < 0) return { kind: back ? 'absolute' : 'path', path: p, via };
    via.push(at);
    const rest = segs.slice(hit);
    const target = targetOf(at);
    if (target.startsWith('/')) {
      const t = stripSlash(posix.normalize(target)) || '/';
      const real = realOf(t);
      const rel = relInside(t, roots) ?? relInside(real, roots);
      if (rel === null) return { kind: 'outside' };
      // Back in the checkout: the path goes on, through the links on the tree, with the rest kept.
      back = true;
      p = [rel, ...rest].filter((s) => s !== '').join('/');
      continue;
    }
    const joined = stripSlash(posix.normalize(posix.join(posix.dirname(at), target)));
    if (joined === '..' || joined.startsWith('../')) {
      // Above the root: outside, unless it comes back into the checkout, by its lexical or its real path.
      let rel = null;
      for (const r of roots) {
        const t = stripSlash(posix.normalize(posix.join(r, posix.dirname(at), target))) || '/';
        rel = relInside(t, roots) ?? relInside(realOf(t), roots);
        if (rel !== null) break;
      }
      if (rel === null) return { kind: 'outside' };
      back = true;
      p = [rel, ...rest].filter((s) => s !== '').join('/');
      continue;
    }
    p = [joined === '.' ? '' : joined, ...rest].filter((s) => s !== '').join('/');
  }
  return { kind: 'loop' };
}

// The attribute values of the paths at a tree: Map "path\0attr" -> value.
function attributesAt(g, treeId, paths) {
  const out = new Map();
  if (paths.length === 0) return out;
  const text = g(['check-attr', '-z', '--stdin', '--source', treeId, ...ATTRS], { input: `${paths.join('\0')}\0` });
  const parts = text.split('\0');
  for (let i = 0; i + 2 < parts.length; i += 3) out.set(`${parts[i]}\0${parts[i + 1]}`, parts[i + 2]);
  return out;
}

// A link at a declaring path (a settings file, a definition, an .mcp.json) or at a folder above one
// (.claude itself, and the skills, agents and commands folders under it) cannot be read.
const DECL_DIRS = ['skills', 'agents', 'commands'];
function declaringLinks(entries) {
  const out = [];
  for (const [p, e] of entries) {
    if (e.mode !== '120000') continue;
    const segs = normSegments(p);
    if (kindOf(p) !== null || segs[segs.length - 1] === '.claude' || segs.some((s, i) => s === '.claude' && DECL_DIRS.includes(segs[i + 1]))) out.push(p);
  }
  return out.sort(byCode);
}

// A gitlink at a declaring path, at a folder above one, or at or above a listed hook script: what it runs
// is in another repository, which Wideawake cannot read.
function declaringGitlinks(entries, scripts) {
  const out = [];
  for (const [p, e] of entries) {
    if (e.mode !== '160000') continue;
    const segs = normSegments(p);
    const n = stripSlash(norm(p));
    if (
      kindOf(p) !== null || segs[segs.length - 1] === '.claude' || segs.some((s, i) => s === '.claude' && DECL_DIRS.includes(segs[i + 1])) ||
      scripts.some((s) => s === n || s.startsWith(`${n}/`))
    ) out.push(p);
  }
  return out.sort(byCode);
}

const listed = (names) => (names ?? []).map((n) => stripSlash(norm(n)));

// -> { refusal: string | null, derived: string[], market: string[], attrChanged: string[], lines: string[] }
// `market` is the plugin and marketplace folders a settings file names; `derived` holds them too.
// `lines` is every line of the first step when it refuses (sorted, raw), otherwise [].
// c.git(args, { input }) -> text carries the tree reads; it defaults to git in c.root.
export function readHookTree(c, { beforeId, afterId, before, after }) {
  const none = { refusal: null, derived: [], market: [], attrChanged: [], lines: [] };
  const g = c.git ?? ((args, o) => gitIn(c.root, args, o));
  const mainProject = loadProject(before).value;
  const landedLoad = loadProject(after);
  const landed = landedLoad.value;
  // main's own file that does not load is the gate's line to give
  if (mainProject === null) return none;
  if (landed === null) return { ...none, refusal: refuse(landedLoad.problems[0] ?? 'the landed project file does not load') };

  // 1. Declarations and their cover lines.
  const entriesBefore = treeEntries(g, beforeId);
  const entriesAfter = treeEntries(g, afterId);
  const declLine = (p) => `${p} is a link, and Wideawake cannot read what it runs`;
  // What only main's tree gives counts while the landed tree holds that file unchanged.
  const heldUnchanged = (p) => {
    const a = entriesBefore.get(p);
    const b = entriesAfter.get(p);
    return a !== undefined && b !== undefined && a.oid === b.oid && a.mode === b.mode;
  };
  const mainLines = [
    ...declaringLinks(entriesBefore).filter(heldUnchanged).map(declLine),
    // A read problem is about a file, and counts while the landed tree holds that file unchanged.
    ...hookProblemItems(before, mainProject, landed).filter((i) => i.file === null || heldUnchanged(i.file)).map((i) => i.line),
  ];
  const scripts = listed([...(mainProject.hook_scripts ?? []), ...(landed.hook_scripts ?? [])]);
  const gitlinkLine = (p) => `${p} is a submodule, and Wideawake cannot read what it runs`;
  // Main's gitlinks count whatever the landing does to them: it removing one is no way out.
  const gitlinkLines = [...declaringGitlinks(entriesAfter, scripts), ...declaringGitlinks(entriesBefore, scripts)].map(gitlinkLine);
  const afterLinks = declaringLinks(entriesAfter).map(declLine);
  const problems = hookProblems(after, landed);
  const first = afterLinks[0] ?? gitlinkLines[0] ?? problems[0] ?? mainLines[0];
  if (first !== undefined) {
    const lines = [...new Set([...afterLinks, ...gitlinkLines, ...problems, ...mainLines])].sort(byCode);
    return { ...none, refusal: refuse(first), lines };
  }

  const method = [...(landed.hook_scripts ?? []), ...(landed.submodules ?? []), ...((landed.submodules ?? []).length > 0 ? ['.gitmodules'] : [])];
  // The records root, specs and plans of both project files.
  const records = [mainProject, landed]
    .flatMap((project) => [project.records?.root, project.records?.specs, project.records?.plans])
    .filter((f) => typeof f === 'string' && f !== '');
  const underRecords = (p) => {
    const n = stripSlash(norm(p));
    if (n === '') return records[0];
    return records.find((f) => {
      const k = stripSlash(norm(f));
      return n === k || n.startsWith(`${k}/`) || k.startsWith(`${n}/`);
    });
  };
  // A marketplace path is tracked when the tree holds it or a path under it, compared as the protected
  // set compares (normed, no trailing slash).
  const tracked = (p) => {
    const n = stripSlash(norm(p));
    const dir = `${n}/`;
    return [entriesBefore, entriesAfter].some((m) => [...m.keys()].some((k) => {
      const kn = norm(k);
      return kn === n || kn.startsWith(dir);
    }));
  };

  const realRoot = (() => {
    try {
      return stripSlash(fs.realpathSync.native(c.root));
    } catch {
      return stripSlash(c.root);
    }
  })();
  const roots = [...new Set([stripSlash(c.root), realRoot])];

  // 2. Derived paths: marketplace folders, then links on main into protected paths.
  // A string that names a file protects the marketplace root whole: the folder that holds
  // .claude-plugin/ when the file is in it, and otherwise the file's folder.
  const namesFile = (p) => {
    const n = norm(p);
    return [entriesBefore, entriesAfter].some((m) => [...m.entries()].some(([k, e]) => e.mode !== '160000' && norm(k) === n));
  };
  const marketRoot = (p) => {
    if (!namesFile(p)) return p;
    const dir = posix.dirname(p);
    const folder = norm(posix.basename(dir)) === '.claude-plugin' ? posix.dirname(dir) : dir;
    return folder === '.' ? '' : folder;
  };
  const blobCache = new Map();
  const targetOf = (entries) => (p) => {
    const { oid } = entries.get(p);
    if (!blobCache.has(oid)) blobCache.set(oid, g(['cat-file', 'blob', oid]));
    return blobCache.get(oid);
  };
  // Marketplace strings Wideawake cannot protect refuse every landing.
  // A remote address as host and path: scheme and user dropped, the ssh host:path form read as host/path,
  // a trailing .git and slash dropped, lower case.
  const urlKey = (u) => {
    let x = String(u).trim();
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(x)) x = x.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    else {
      const m = /^(?:[^@/:]+@)?([^:/@]+):(?!\/)(.*)$/.exec(x);
      if (m) x = `${m[1]}/${m[2]}`;
    }
    x = x.replace(/^[^/@]*@/, '');
    return x.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase();
  };
  let remotes = null;
  const remoteUrls = () => {
    if (remotes === null) {
      remotes = new Set();
      try {
        for (const line of gitIn(c.root, ['config', '--local', '--get-regexp', '^remote\\..*\\.(push)?url$']).split('\n')) {
          const i = line.indexOf(' ');
          if (i > 0) remotes.add(urlKey(line.slice(i + 1)));
        }
      } catch {
        // no remote is set
      }
    }
    return remotes;
  };
  const home = process.env.HOME;
  const homeOk = typeof home === 'string' && home.startsWith('/');
  // a .git at any depth is a git directory
  const isGit = (x) => normSegments(x).includes('.git');
  for (const [tree, treeEntries] of [[before, entriesBefore], [after, entriesAfter]]) {
    for (const { file, s, isPath, github } of readAll(tree).marketStrings) {
      // What only main's tree gives counts while the landed tree holds that file unchanged.
      if (tree === before && !heldUnchanged(file)) continue;
      const cannot = { ...none, refusal: refuse(`${file} names a marketplace at ${s}, which Wideawake cannot protect`) };
      if (s.includes('$')) return cannot;
      if (s.startsWith('~') && !s.startsWith('~/')) return cannot;
      if (s.startsWith('~/') && !homeOk) return cannot;
      if (s.trim() !== '') {
        // the raw file host of a repository is the repository's own host and path
        const mirrored = (k) => k.replace(/^raw\.githubusercontent\.com\//, 'github.com/');
        const keys = [urlKey(s), ...(github ? [urlKey(`github.com/${s}`)] : [])].map(mirrored);
        // a remote's host and path, or a path below it, segment-wise
        if (keys.some((k) => [...remoteUrls()].some((rk) => k === rk || k.startsWith(`${rk}/`)))) return cannot;
      }
      // A file: string, with or without //, is read as the path it holds.
      let eff = s;
      let local = false;
      const fileUrl = /^file:(?:\/\/(?:localhost)?)?(.*)$/i.exec(s);
      if (fileUrl) {
        local = true;
        try {
          eff = decodeURIComponent(fileUrl[1]);
        } catch {
          return cannot;
        }
      }
      const { rel, outside, root } = marketplaceCandidates(file, eff);
      if (local && root) return cannot;
      const absolute = [];
      for (const o of outside) {
        if (o.startsWith('/')) absolute.push(o);
        else if (o.startsWith('~/')) {
          if (homeOk) absolute.push(posix.join(home, o.slice(2)));
        } else for (const r of roots) absolute.push(posix.join(r, o));
      }
      const inside = [...rel];
      for (const t of absolute) {
        const where = relInside(stripSlash(t), roots) ?? relInside(realOf(t), roots);
        if (where === '' && local) return cannot;
        if (where !== null && where !== '' && !inside.includes(where)) inside.push(where);
      }
      // Only a candidate that is not a git directory is judged by the untracked rule.
      let considered = 0;
      let anyTracked = false;
      for (const p of inside) {
        const r = resolveLink(stripSlash(p), treeEntries, targetOf(treeEntries), roots);
        const final = r.kind === 'path' || r.kind === 'absolute' ? r.path : p;
        if (isGit(p) || isGit(final)) return cannot;
        considered++;
        if (tracked(p) || tracked(final)) anyTracked = true;
      }
      if ((isPath || local) && !root && considered > 0 && !anyTracked) return cannot;
    }
  }

  const market = [];
  for (const [tree, treeEntries] of [[before, entriesBefore], [after, entriesAfter]]) {
    const read = readAll(tree);
    // A string that is absolute, or climbs above the root, counts when it leads back into the checkout.
    // A ~/ string is read against the HOME the landing runs under. The root itself counts, as a root file source does.
    const back = [];
    let rootHit = read.marketplaceRoot.length > 0;
    for (const m of read.marketplaceOutside) {
      const home = process.env.HOME;
      let candidates;
      if (m.path.startsWith('/')) candidates = [m.path];
      else if (m.path.startsWith('~/')) candidates = typeof home === 'string' && home.startsWith('/') ? [posix.join(home, m.path.slice(2))] : [];
      else candidates = roots.map((r) => posix.join(r, m.path));
      for (const t of candidates) {
        const rel = relInside(stripSlash(t), roots) ?? relInside(realOf(t), roots);
        if (rel === '') {
          rootHit = true;
          break;
        }
        if (rel !== null) {
          back.push({ path: rel });
          break;
        }
      }
    }
    if (rootHit && !market.includes('')) market.push('');
    // A string through a link on the tree leads where the link leads.
    const through = [];
    for (const m of [...read.marketplacePaths, ...back]) {
      const r = resolveLink(stripSlash(m.path), treeEntries, targetOf(treeEntries), roots);
      if ((r.kind === 'path' || r.kind === 'absolute') && r.path !== stripSlash(m.path)) {
        if (r.path === '') rootHit = true;
        else through.push({ path: r.path });
      }
    }
    if (rootHit && !market.includes('')) market.push('');
    for (const m of [...read.marketplacePaths, ...back, ...through]) {
      const mp = stripSlash(m.path);
      if (mp === '') {
        if (!market.includes('')) market.push('');
        continue;
      }
      if (!tracked(mp)) continue;
      const root = marketRoot(mp);
      if (!market.includes(root)) market.push(root);
    }
  }
  for (const p of market) {
    const folder = underRecords(p);
    if (folder !== undefined) return { ...none, refusal: refuse(`${p || '.'} is run by a hook and lies under ${folder}, which every piece writes`) };
  }
  const base = [...method, ...market];
  const matcher = protectedMatcher(mainProject, base);
  // The rule page is protected for the link rule too.
  const page = norm(c.ruleBlock.page);
  const isProt = (p) => matcher(p) || norm(p) === page;
  const entryNames = [
    ...protectedEntries(mainProject), ...(mainProject.git_hooks ?? []), ...(mainProject.hook_scripts ?? []), ...(mainProject.submodules ?? []), ...base, c.ruleBlock.page,
  ].map((e) => stripSlash(norm(e))).filter((e) => e !== '');
  // Whether a folder holds a protected path: the root always does; a folder holds one when an entry
  // lies under it or a tracked path under it is protected.
  const holdsProtected = (r, lists) => {
    const n = stripSlash(norm(r));
    if (n === '') return true;
    const dir = `${n}/`;
    if (entryNames.some((e) => e.startsWith(dir))) return true;
    for (const entries of lists) for (const k of entries.keys()) if (norm(k).startsWith(dir) && isProt(k)) return true;
    return false;
  };
  const protectedTarget = (r, entries) => isProt(r) || holdsProtected(r, [entries]);
  const linkDerived = [];
  for (const [p, e] of [...entriesBefore].sort((a, b) => byCode(a[0], b[0]))) {
    if (e.mode !== '120000') continue;
    const r = resolveLink(p, entriesBefore, targetOf(entriesBefore), roots);
    if (r.kind !== 'path' && r.kind !== 'absolute') continue;
    if (protectedTarget(r.path, entriesBefore)) linkDerived.push(p);
    // A link already on main at a protected path, or at a folder on the way to one, protects its target
    // whole: the root, too, which puts every path under protection.
    // Every link it passes through is derived too: retargeting one changes what the hook runs.
    if (isProt(p) || holdsProtected(p, [entriesBefore])) {
      for (const d of [...r.via, r.path]) if (!linkDerived.includes(d)) linkDerived.push(d);
    }
  }
  for (const p of linkDerived) {
    if (p === '') continue;
    const folder = underRecords(p);
    if (folder !== undefined) return { ...none, refusal: refuse(`${p} is run by a hook and lies under ${folder}, which every piece writes`) };
  }
  const derived = [...base, ...linkDerived];
  const full = protectedMatcher(mainProject, derived);

  // 3. Gitlinks the landed project does not list, and a .gitmodules with nothing listed.
  const submodules = new Set(listed(landed.submodules));
  for (const [p, e] of [...entriesAfter].sort((a, b) => byCode(a[0], b[0]))) {
    if (e.mode === '160000' && !submodules.has(stripSlash(norm(p)))) {
      return { ...none, refusal: refuse(`${p} is a submodule that submodules: does not list`) };
    }
  }
  if (submodules.size === 0 && [...entriesAfter.keys()].some((p) => norm(p) === '.gitmodules')) {
    return { ...none, refusal: refuse('.gitmodules is in the tree and submodules: lists nothing') };
  }

  // 4. Links the landing adds or changes. A link's own path counts as protected by the matcher
  // without the links derived from main, so changing a link already on main is a protected change
  // that words cover, not a refusal.
  const linkLine = (p) => refuse(`${p} is a link at or into a protected path, which no landing may add or change`);
  for (const [p, e] of [...entriesAfter].sort((a, b) => byCode(a[0], b[0]))) {
    if (e.mode !== '120000') continue;
    const was = entriesBefore.get(p);
    if (was !== undefined && was.oid === e.oid && was.mode === e.mode) continue;
    // A link already on main there is a change that words cover; a new link at a path a link on main
    // derived (the target of a hook link) is refused whatever the words.
    if (was?.mode === '120000' ? isProt(p) : isProt(p) || full(p)) return { ...none, refusal: linkLine(p) };
    if (holdsProtected(p, [entriesBefore, entriesAfter])) return { ...none, refusal: linkLine(p) };
    const r = resolveLink(p, entriesAfter, targetOf(entriesAfter), roots);
    if (r.kind === 'absolute') {
      return { ...none, refusal: refuse(`${p} is a link to an absolute path inside the repository, which no landing may add or change`) };
    }
    if (r.kind === 'loop' || (r.kind === 'path' && (protectedTarget(r.path, entriesAfter) || full(r.path)))) return { ...none, refusal: linkLine(p) };
  }

  // 5. Attributes that differ at a protected path.
  const paths = [...new Set([...entriesBefore.keys(), ...entriesAfter.keys()])].filter((p) => full(p) || norm(p) === page).sort(byCode);
  const attrChanged = [];
  if (paths.length > 0) {
    const a = attributesAt(g, beforeId, paths);
    const b = attributesAt(g, afterId, paths);
    for (const p of paths) {
      if (ATTRS.some((k) => a.get(`${p}\0${k}`) !== b.get(`${p}\0${k}`))) attrChanged.push(p);
    }
  }
  return { refusal: null, derived, market, attrChanged, lines: [] };
}
