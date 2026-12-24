// The change log, CHANGELOG.md: one entry per version, each with its one hash. Readers return
// { value, problems } and never throw; value is null when there is any problem.
//   ## <MAJOR.MINOR.PATCH> (<YYYY-MM-DD>)
//   Hash: sha256:<64 hex>            exactly one
//   Safe mid-piece: yes|no           at most one; absent is no
//   Approved: <text>                 one, for a minor or major
import fs from 'node:fs';
import { compareVersions, hardGit } from './version.mjs';
import { quoted } from './fetch-hint.mjs';
import { NO_MAIN, mainOf } from './main-ref.mjs';

// No leading zero in any part of a version.
const HEADING = /^((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)) \((\d{4})-(\d{2})-(\d{2})\)$/;
const HASH_LINE = /^Hash: (sha256:[0-9a-f]{64}) *$/;
const SAFE_LINE = /^Safe mid-piece: (yes|no) *$/;
const FILE = 'CHANGELOG.md';

function isDate(y, m, d) {
  const t = new Date(Date.UTC(+y, +m - 1, +d));
  return t.getUTCFullYear() === +y && t.getUTCMonth() === +m - 1 && t.getUTCDate() === +d;
}

// A minor or major: the patch is 0, and it is not 0.0.0.
const needsApproval = (v) => /^\d+\.\d+\.0$/.test(v) && v !== '0.0.0';

export function readChangelog(text, opts) {
  const approval = opts?.approval !== false;
  const problems = [];
  const value = new Map();
  if (typeof text !== 'string') return { value: null, problems: [`${FILE}: is not text`] };
  const problem = (n, why) => problems.push(`${FILE}: line ${n}: ${why}`);
  let cur = null; // { line, version, hash, date, safe, approved, bad }
  const close = () => {
    if (cur === null || cur.bad) return;
    if (cur.hash === null) problem(cur.line, `${cur.version} has no Hash line`);
    else if (cur.hash !== false) {
      if (approval && needsApproval(cur.version) && cur.approved === null) problem(cur.line, `${cur.version} has no Approved line`);
      value.set(cur.version, { hash: cur.hash, date: cur.date, safeMidPiece: cur.safe, approved: cur.approved });
    }
  };
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const n = i + 1;
    const line = lines[i].replace(/\r$/, '');
    if (/^##(\s|$)/.test(line)) {
      close();
      const m = line.startsWith('## ') ? HEADING.exec(line.slice(3)) : null;
      if (!m || !isDate(m[2], m[3], m[4])) {
        problem(n, 'the heading is not "## <MAJOR.MINOR.PATCH> (<YYYY-MM-DD>)" with a real date');
        cur = { bad: true };
      } else if (value.has(m[1])) {
        problem(n, `${m[1]} is listed twice`);
        cur = { bad: true };
      } else {
        cur = { line: n, version: m[1], date: `${m[2]}-${m[3]}-${m[4]}`, hash: null, safe: false, approved: null, bad: false };
      }
      continue;
    }
    if (/^Hash:/.test(line)) {
      if (cur === null) {
        problem(n, 'a Hash line outside an entry');
        continue;
      }
      if (cur.bad) continue;
      if (cur.hash !== null) {
        problem(n, `${cur.version} has a second Hash line`);
        cur.hash = false;
        continue;
      }
      const h = HASH_LINE.exec(line);
      if (!h) {
        problem(n, 'the line is not "Hash: sha256:" and 64 lower-case hex digits');
        cur.hash = false;
      } else cur.hash = h[1];
      continue;
    }
    if (cur === null || cur.bad) continue;
    if (/^Safe mid-piece:/.test(line)) {
      const s = SAFE_LINE.exec(line);
      if (cur.safeSeen) problem(n, `${cur.version} has a second Safe mid-piece line`);
      else if (!s) problem(n, `${cur.version} has a malformed Safe mid-piece line`);
      else cur.safe = s[1] === 'yes';
      cur.safeSeen = true;
      continue;
    }
    const m = /^Approved:(.*)$/.exec(line);
    if (m) {
      if (cur.approved !== null) problem(n, `${cur.version} has a second Approved line`);
      else if (m[1].trim() === '') problem(n, 'the Approved line is empty');
      else cur.approved = m[1].trim();
    }
  }
  close();
  return problems.length > 0 ? { value: null, problems } : { value, problems };
}

// The entries of a log that reads, after version `after` and up to `upTo`, newest first, each as the
// log has it, from its heading to its last line.
export function entryTexts(text, after, upTo) {
  const found = [];
  let cur = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (/^##(\s|$)/.test(line)) {
      const version = HEADING.exec(line.slice(3))?.[1];
      const wanted = version !== undefined && compareVersions(after, version) < 0 && compareVersions(version, upTo) <= 0;
      cur = wanted ? { version, lines: [] } : null;
      if (cur !== null) found.push(cur);
    }
    cur?.lines.push(line);
  }
  found.sort((a, b) => compareVersions(b.version, a.version));
  return found.map(({ version, lines }) => ({ version, text: lines.join('\n').trimEnd() }));
}

// The entry for `version` on the repository's main, whatever is checked out or on other branches.
export function entryOn(repo, version) {
  const failed = (line) => ({ entry: null, problems: [line] });
  // a pull brings an old main up to date; where there is no main, no pull helps
  const missing = failed(`no change log entry for ${version} on ${repo}'s main; bring the clone up to date: git -C ${quoted(repo)} pull --ff-only --tags`);
  const noMain = failed(`${repo} has no main to read the change log from; use a full clone, or a clone of the release's bundle`);
  try {
    // A folder inside some other repository is not itself a repository.
    const top = hardGit(repo, ['rev-parse', '--show-toplevel']).replace(/\n$/, '');
    if (fs.realpathSync.native(top) !== fs.realpathSync.native(repo)) return noMain;
  } catch {
    return noMain;
  }
  let commit;
  try {
    commit = mainOf((args) => hardGit(repo, args));
  } catch (e) {
    return e.message === NO_MAIN ? noMain : failed(`the change log on ${repo}'s main cannot be read: ${e.message}`);
  }
  let text;
  try {
    text = hardGit(repo, ['show', `${commit}:${FILE}`]);
  } catch {
    return missing;
  }
  const log = readChangelog(text);
  if (log.value === null) return { entry: null, problems: log.problems };
  const entry = log.value.get(version);
  if (!entry) return missing;
  return { entry, problems: [] };
}
