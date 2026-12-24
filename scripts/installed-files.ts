import { spawnSync } from 'node:child_process';
import { existsSync, globSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const INSTALLED_GLOBS = [
  'mac/courier/courier', 'mac/courier/wake', 'mac/courier/empty-mcp.json', 'mac/install/wideawake-install',
  'mac/install/first-run.txt', 'mac/keychain-prompt', 'adapters/*/deploy/mac/*',
  'examples/adapters/*/deploy/mac/*',
];

// Installed files and their test files that are already built; each later task adds its own.
export const MUST_EXIST: string[] = ['mac/courier/courier', 'mac/courier/wake', 'mac/install/wideawake-install', 'mac/keychain-prompt'];

// The installed scripts: each must start with the one shebang line, and each gets `zsh -n`.
export const ZSH_FILES = ['mac/courier/courier', 'mac/courier/wake', 'mac/install/wideawake-install', 'mac/keychain-prompt'];
export const SHEBANG = '#!/bin/zsh -f';

// The names in /usr/bin that share the git shim's inode on the build Mac, taken once, less git, git-* and
// python3 and pip3 (those are matched as patterns below). Each runs whatever tools the environment points at.
export const SHIMS = [
  'DeRez', 'GetFileInfo', 'ResMerger', 'Rez', 'SetFile', 'SplitForks', 'ar', 'as', 'asa', 'bison', 'bm4',
  'c++', 'c++filt', 'c89', 'c99', 'cc', 'clang', 'clang++', 'clangd', 'cmpdylib', 'codesign_allocate', 'cpp',
  'ctags', 'ctf_insert', 'dsymutil', 'dwarfdump', 'dyld_info', 'flex', 'flex++', 'g++', 'gatherheaderdoc',
  'gcc', 'gcov', 'gm4', 'gnumake', 'gperf', 'hdxml2manxml', 'headerdoc2html', 'indent', 'install_name_tool',
  'ld', 'lex', 'libtool', 'lipo', 'lldb', 'llvm-g++', 'llvm-gcc', 'lorder', 'm4', 'make', 'mig', 'nm',
  'nmedit', 'objdump', 'otool', 'pagestuff', 'ranlib', 'resolveLinks', 'rpcgen', 'segedit', 'size',
  'sourcekit-lsp', 'strings', 'strip', 'swift', 'swiftc', 'unifdef', 'unifdefall', 'vtool', 'xml2man', 'yacc',
];

// Programs an installed file may name by absolute path. Later tasks may add to it in their own commits.
export const ALLOWED_PROGRAMS = [
  '/bin/zsh', '/usr/bin/curl', '/usr/bin/security', '/usr/bin/plutil', '/usr/bin/env', '/bin/launchctl',
  '/usr/bin/id', '/usr/bin/stat', '/bin/mv', '/bin/mkdir', '/bin/chmod', '/usr/sbin/chown', '/sbin/sha256',
  '/usr/bin/sudo', '/bin/cp', '/bin/rm', '/bin/ln', '/bin/date', '/usr/bin/osascript', '/usr/bin/mktemp',
  '/bin/test', '/bin/sync',
];
// The folders of the fixed PATH, which may be named as folders.
export const PATH_FOLDERS = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
// Data a file may name: a folder (with its trailing slash, or without) or a file. Later tasks may add to it.
export const DATA_PREFIXES = [
  '/usr/local/libexec/wideawake/', '/Library/LaunchAgents/', '/etc/ssl/cert.pem', '/var/empty', '/dev/fd/', '/dev/null',
  // The system's zone files: the courier checks that a settings zone= line names one.
  '/usr/share/zoneinfo/',
];

const escape = (s: string) => s.replace(/[.+*?^${}()|[\]\\/]/g, '\\$&');
// A whole word, or a path part (/usr/bin/python3, git-): not inside a longer word.
const FORBIDDEN = /(?<![A-Za-z0-9_])(git|python[0-9.]*|pip[0-9.]*|xcrun|xcode-select|xcodebuild|DEVELOPER_DIR|node|npx)(?![A-Za-z_])/gi;
// A shim is refused as the last part of a path, or after env, command or xcrun.
const SHIM_USE = new RegExp(
  '(?:/|\\b(?:env|command|xcrun)\\s+(?:-\\S+\\s+)*)(' + SHIMS.map(escape).join('|') + ')(?![A-Za-z0-9_.+-])', 'g');
const PATH_TOKEN = /(?<![A-Za-z0-9_.\-/~$}])(?<!https?:)((?:~|\$\{?HOME\}?|\/)[A-Za-z0-9_.+\-/~'"\\]*)/g;
// A command-position shim: line start, after $(, exec, if, ;, &&, || or |.
const COMMAND_SHIM = new RegExp('(?:^\\s*|\\$\\(\\s*|\\b(?:exec|if)\\s+|[;&|]\\s*)(' + SHIMS.map(escape).join('|') + ')(?![A-Za-z0-9_.+-])', 'g');

export function normalizePath(p: string): string {
  let n = p.replace(/\.+$/, '').replace(/^~/, '$HOME').replace(/^\$\{HOME\}/, '$HOME');
  n = n.replace(/\/(?:\.\/)+/g, '/').replace(/\/{2,}/g, '/');
  return n;
}

export function findCommandShims(text: string): string[] {
  return [...text.matchAll(COMMAND_SHIM)].map((m) => m[1]);
}

export function findForbidden(text: string): string[] {
  const found = [...text.matchAll(FORBIDDEN)].map((m) => (m[1].toUpperCase() === 'DEVELOPER_DIR' ? 'DEVELOPER_DIR' : m[1].toLowerCase().replace(/[0-9.]+$/, '')));
  for (const m of text.matchAll(SHIM_USE)) found.push(m[1]);
  return found;
}

export function findUnlisted(text: string): string[] {
  const bad: string[] = [];
  for (const m of text.matchAll(PATH_TOKEN)) {
    const raw = m[1];
    if (raw.split('/').includes('..') && raw.startsWith('/')) { bad.push(raw + ' (has ..)'); continue; }
    const p = normalizePath(raw);
    if (/[\x27"\\]/.test(p)) {
      // a quote after a path part is a split name; a quote right after a slash is zsh's ${x//"a"/"b"}
      if (/\/[A-Za-z0-9_.+\-]+[\x27"\\]/.test(p)) bad.push(p + ' (quote or backslash)');
      continue;
    }
    if (p === '/' || p === '$HOME') continue;
    if (p.split('/').includes('..')) { bad.push(p + ' (has ..)'); continue; }
    const ok = ALLOWED_PROGRAMS.includes(p) || PATH_FOLDERS.includes(p)
      || DATA_PREFIXES.some((d) => (d.endsWith('/') ? p.startsWith(d) || p === d.slice(0, -1) : p === d));
    if (!ok) bad.push(p);
  }
  return bad;
}

const under = (p: string, dir: string) => !p.split('/').includes('..') && (p === dir || p.startsWith(dir + '/'));
const LIBEXEC = DATA_PREFIXES[0]!;

/** The settings file's own lines: exactly the six keys, each once, shaped as the plan has them, and at most one `zone=` line (the zone
 *  of the site's day, a zone name by the zone-name pattern; the courier also needs it in the system's zone folder). Returns the values it could read. */
export function checkSettings(f: string, text: string): { problems: string[]; values: Record<string, string> } {
  const problems: string[] = [];
  const values: Record<string, string> = {};
  const KEYS = ['uid', 'user', 'home', 'base', 'host', 'claude'];
  text.split('\n').forEach((line, i) => {
    if (line === '' && i === text.split('\n').length - 1) return;
    const m = /^([a-z]+)=(.*)$/.exec(line);
    if (!m || ![...KEYS, 'zone'].includes(m[1]!)) { problems.push(`${f}:${i + 1}: not one of the six key=value lines, or a zone line`); return; }
    if (m[1]! in values) { problems.push(`${f}:${i + 1}: key ${m[1]} repeated`); return; }
    values[m[1]!] = m[2]!;
  });
  for (const k of KEYS) if (!(k in values)) problems.push(`${f}: key ${k} is missing`);
  const v = values;
  const absolute = (s: string | undefined) => s !== undefined && /^\/[A-Za-z0-9._/-]*$/.test(s) && !s.endsWith('/') && !s.split('/').includes('..');
  if (v.uid !== undefined && (!/^[0-9]+$/.test(v.uid) || Number(v.uid) < 501)) problems.push(`${f}: uid is not digits, or is below 501`);
  if (v.user !== undefined && !/^[a-z_][a-z0-9_-]{0,31}$/.test(v.user)) problems.push(`${f}: user is misshapen`);
  if (v.zone !== undefined && !/^[A-Za-z_]+(\/[A-Za-z_+-]+)*$/.test(v.zone)) problems.push(`${f}: zone is not a time zone`);
  if (v.host !== undefined && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(v.host)) problems.push(`${f}: host is misshapen`);
  for (const k of ['home', 'base']) if (v[k] !== undefined && !absolute(v[k])) problems.push(`${f}: ${k} is not a plain absolute path`);
  if (absolute(v.home) && absolute(v.base) && !under(v.base!, v.home!) ) problems.push(`${f}: base is not under home`);
  else if (absolute(v.base) && v.base === v.home) problems.push(`${f}: base is not under home`);
  if (v.claude !== undefined) {
    if (!absolute(v.claude) || !absolute(v.home) || v.claude !== `${v.home}/.local/bin/claude`) problems.push(`${f}: claude is not a program under home`);
  }
  return { problems, values };
}

/** A plist is converted by plutil and held to the exact shape the install step expects: no other key, no
 *  Program key, and the argument list equal to the fixed one, element by element. */
export function checkPlist(f: string, full: string, base: string | undefined): string[] {
  const dir = LIBEXEC.slice(0, -1);
  const r = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', full], { encoding: 'utf8' });
  if (r.status !== 0) return [`${f}: not a readable plist: ${(r.stderr || '').trim()}`];
  let d: Record<string, unknown>;
  try { d = JSON.parse(r.stdout) as Record<string, unknown>; } catch { return [`${f}: not a plist dictionary`]; }
  if (d === null || typeof d !== 'object' || Array.isArray(d)) return [`${f}: not a plist dictionary`];
  const pa = d.ProgramArguments;
  const job = Array.isArray(pa) && typeof pa[pa.length - 1] === 'string' ? (pa[pa.length - 1] as string).slice(dir.length + 1) : '';
  if (job !== 'courier' && job !== 'wake') return [`${f}: ProgramArguments must end in the courier or the wake script under the program folder`];
  const expected: Record<string, unknown> = {
    Label: `local.wideawake.${job}`,
    ProgramArguments: ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin:/usr/sbin:/sbin', `HOME=${dir}/empty`, '/bin/zsh', '-f', `${dir}/${job}`],
    WorkingDirectory: `${dir}/empty`, StandardOutPath: '/dev/null', StandardErrorPath: '/dev/null',
  };
  if (job === 'courier') Object.assign(expected, { StartInterval: 60, RunAtLoad: true });
  else if (base === undefined) return [`${f}: the settings' base is needed to check WatchPaths`];
  else expected.WatchPaths = [`${base}/spool/flag`];
  const problems: string[] = [];
  for (const k of new Set([...Object.keys(d), ...Object.keys(expected)])) {
    if (!(k in expected)) problems.push(`${f}: key ${k} is not allowed`);
    else if (!(k in d)) problems.push(`${f}: key ${k} is missing`);
    else if (JSON.stringify(d[k]) !== JSON.stringify(expected[k])) problems.push(`${f}: ${k} is ${JSON.stringify(d[k])}, expected ${JSON.stringify(expected[k])}`);
  }
  return problems;
}

// The Mac routes the Worker has: the first six and the stage-1 answering overview's four, `display` named once.
export const COURIER_ROUTES: readonly string[] = [
  'display', 'replies', 'settle', 'receipts', 'waiting', 'messages', 'answers', 'answer-receipts', 'pending-key',
  'heavy', 'heavy-receipts',
];

const CALL_LINE = /^\s*call (GET|PUT|POST) ([a-z-]+|\$route)(?=\s|$)/;
const CALL_DEFINITION = /^\s*call\(\)\s*\{/;
const ROUTE_LOCAL = /^\s*local method=\$1 route=\$2 body=\$3 ofd\s*$/;
const URL_LINE = /\$CURL \$a https:\/\/\$S_HOST\/mac\/\$route(?=\s|$)/;
const POST_LINE = /^\s*call POST \$route \.send\s*$/;
const CASE_LINE = /^\s*case \S+ in\b.*\besac\s*$/;

/** The code lines of a script, as `[line number, text]`. A line is a comment only when its first non-blank character is
 *  `#` and it does not begin inside a quoted string or a here-doc; a `#` line between an opening quote or `<<` and its
 *  close is code. A `#` that begins a word after a code is a trailing comment, and quotes after it are not read. */
export const courierCodeLines = (text: string): [number, string][] => {
  const out: [number, string][] = [];
  let quote: "'" | '"' | "$'" | null = null;
  let doc: { delim: string; tabs: boolean } | null = null;
  let pending: { delim: string; tabs: boolean } | null = null;
  for (const [i, line] of text.split('\n').entries()) {
    if (doc !== null) {
      out.push([i + 1, line]);
      if ((doc.tabs ? line.replace(/^\t+/, '') : line) === doc.delim) doc = null;
      continue;
    }
    if (quote === null && line.trimStart().startsWith('#')) continue;
    out.push([i + 1, line]);
    for (let k = 0; k < line.length; k++) {
      const c = line[k]!;
      if (quote === "'") { if (c === "'") quote = null; continue; }
      if (quote === "$'") { if (c === '\\') k++; else if (c === "'") quote = null; continue; }
      if (quote === '"') { if (c === '\\') k++; else if (c === '"') quote = null; continue; }
      if (c === '\\') { k++; continue; }
      if (c === '$' && line[k + 1] === "'") { quote = "$'"; k++; continue; }
      if (c === "'" || c === '"') { quote = c; continue; }
      if (c === '#' && (k === 0 || /[\s;|&]/.test(line[k - 1]!))) break;
      if (c === '<' && line[k + 1] === '<' && line[k + 2] !== '<' && line[k + 2] !== '(') {
        const d = hereDelimiter(line.slice(k + 2));
        if (d) { pending = d.doc; k += 1 + d.length; }
      }
    }
    if (pending !== null) { doc = pending; pending = null; }
  }
  return out;
};

/** The delimiter after `<<`, read with its quoting removed (`\EOF`, `'E'OF` and `"EOF"` are all `EOF`); `<<-` strips leading tabs. */
function hereDelimiter(rest: string): { doc: { delim: string; tabs: boolean }; length: number } | null {
  let k = 0;
  const tabs = rest[0] === '-';
  if (tabs) k++;
  while (rest[k] === ' ' || rest[k] === '\t') k++;
  let delim = '';
  const start = k;
  while (k < rest.length && !/[\s;|&<>()]/.test(rest[k]!)) {
    const c = rest[k]!;
    if (c === '\\') { delim += rest[k + 1] ?? ''; k += 2; continue; }
    if (c === "'" || c === '"') {
      const end = rest.indexOf(c, k + 1);
      if (end < 0) return null;
      delim += rest.slice(k + 1, end);
      k = end + 1;
      continue;
    }
    delim += c;
    k++;
  }
  return k > start && delim !== '' ? { doc: { delim, tabs }, length: k } : null;
}

/** The courier's route text, read structurally on its code lines. Each finding is `<line>: <what>`.
 *  - Every line naming `call` takes the form `call <GET|PUT|POST> <route>`, the route a bare literal of `a-z` and `-`.
 *  - The word `route` is on a code line only on: the `local method=$1 route=$2 body=$3 ofd` line inside `call()`; the
 *    one line that builds the URL; `route=<bare literal>` in the outbox's one-line `case`; a `local` declaration that
 *    sets nothing; and exactly one `call POST $route .send`.
 *  - `/mac/` and the program that fetches it each appear once, on the URL line (the `readonly CURL=` line also names curl).
 *  - `eval` and `alias` are not named, and no word is built from quoted pieces (`ca''ll`) or `${:-` (`c${:-all}`).
 *  What this cannot close: a call name or route built at run time by some other word-splitting form. Review is the boundary. */
export function courierRouteFindings(text: string): string[] {
  const out: string[] = [];
  let urls = 0;
  let posts = 0;
  let inCall = false;
  for (const [n, line] of courierCodeLines(text)) {
    // The word checks read a copy with every backslash and quote removed, so `c"all"`, `ca'll'`, `c\all` and `rout\e` are the words they spell.
    const w = line.replace(/[\\'"]/g, '');
    if (CALL_DEFINITION.test(line)) inCall = true;
    else if (/^\}/.test(line)) inCall = false;
    if (/\b(eval|alias)\b/.test(w)) out.push(`${n}: eval or alias is named`);
    if (/\bsource\b/.test(w) || /(?:^|[;&|(]\s*)\.\s/.test(w) || /\$\{\([A-Za-z@%#]*e[A-Za-z@%#]*\)/.test(w) || /\bfunctions\[/.test(w)) out.push(`${n}: eval is named in another form (source, a dot command, the (e) flag or functions[)`);
    if (/[A-Za-z0-9_](?:''|"")/.test(line) || /\$\{:-/.test(line)) out.push(`${n}: word is built from quoted pieces or an empty-name default`);
    if (/\bcall\b/.test(w) && !CALL_DEFINITION.test(line) && !CALL_LINE.test(line)) out.push(`${n}: call is not of the form call <GET|PUT|POST> <route>, the route a bare literal`);
    if (/\broute\b/i.test(w)) {
      const sets = [...line.matchAll(/\broute(\+?)=/g)];
      let allowed = false;
      if ((ROUTE_LOCAL.test(line) || URL_LINE.test(line)) && inCall) allowed = true;
      else if (CASE_LINE.test(line) && [...w.matchAll(/\broute\b/gi)].length === sets.length) allowed = true;
      else if (/^\s*local\b/.test(line) && sets.length === 0 && !/-T\b/.test(line)) allowed = true;
      else if (POST_LINE.test(line) && ++posts === 1) allowed = true;
      if (!allowed) out.push(`${n}: route is named outside the places the courier sets and uses it`);
      else if (CASE_LINE.test(line)) {
        for (const m of sets) {
          const rest = line.slice(m.index + m[0].length);
          if (m[1] === '+' || !/^[a-z-]+(?=\s|;|$)/.test(rest)) out.push(`${n}: route is not set to a bare literal`);
        }
      }
    }
    for (const _m of line.matchAll(/\/mac\//g)) {
      urls++;
      if (!URL_LINE.test(line) || urls > 1) out.push(`${n}: /mac/ is named outside the one line that builds the URL`);
    }
    if (/curl/i.test(line) && !URL_LINE.test(line) && !/^readonly CURL=\/usr\/bin\/curl /.test(line)) out.push(`${n}: curl is named outside the call`);
  }
  if (urls === 0) out.push('0: no line builds the URL');
  return out;
}

/** Every route the courier's code names: by `call <GET|PUT|POST> <route>` and by `route=<route>` (the outbox's case),
 *  without repeats, in order of first use. A form that is not a bare literal is a finding, not a route. */
export function courierRoutes(text: string): string[] {
  const hits: string[] = [];
  for (const [, line] of courierCodeLines(text)) {
    const c = CALL_LINE.exec(line);
    if (c && c[2] !== '$route') hits.push(c[2]!);
    for (const m of line.matchAll(/\broute=([a-z-]+)(?=\s|;|$)/g)) hits.push(m[1]!);
  }
  return [...new Set(hits)];
}

export function checkInstalled(root: string, mustExist: string[] = []): string[] {
  const problems: string[] = [];
  for (const p of mustExist) if (!existsSync(join(root, p))) problems.push(`${p}: missing`);
  const files = new Set<string>();
  for (const g of INSTALLED_GLOBS) for (const f of globSync(g, { cwd: root })) files.add(f);
  for (const f of ZSH_FILES) if (existsSync(join(root, f))) files.add(f);
  for (const f of [...files].sort()) {
    const full = join(root, f);
    let st;
    try { st = lstatSync(full); } catch { problems.push(`${f}: unreadable`); continue; }
    if (st.isSymbolicLink()) { problems.push(`${f}: is a link`); continue; }
    if (!st.isFile()) continue;
    const text = readFileSync(full, 'utf8');
    const shell = ZSH_FILES.includes(f) || text.startsWith('#!');
    const adapterData = /^(?:examples\/)?adapters\/[^/]+\/deploy\/mac\/(settings|[^/]+\.plist)$/.test(f) && !shell;
    const isPlist = adapterData && f.endsWith('.plist');
    const isSettings = adapterData && f.endsWith('/settings');
    let base: string | undefined;
    if (isSettings) { const r = checkSettings(f, text); problems.push(...r.problems); }
    if (isPlist) {
      try { base = checkSettings('settings', readFileSync(join(dirname(full), 'settings'), 'utf8')).values.base; } catch { problems.push(`${f}: the adapter's settings file cannot be read`); }
      problems.push(...checkPlist(f, full, base));
    }
    text.split('\n').forEach((line, i) => {
      for (const word of findForbidden(line)) problems.push(`${f}:${i + 1}: names ${word}`);
      for (const p of (shell && line.trimStart().startsWith('#')) || adapterData ? [] : findUnlisted(f.endsWith('first-run.txt') ? line.replace('<checkout>/mac/install/wideawake-install', '').replace(/~\/wideawake-install/g, "") : line)) problems.push(`${f}:${i + 1}: path ${p} is not on the lists`);
      if (shell && !line.trimStart().startsWith('#')) for (const w of findCommandShims(line)) problems.push(`${f}:${i + 1}: names ${w} as a command`);
    });
    if (f === 'mac/courier/courier') {
      for (const r of courierRoutes(text)) if (!COURIER_ROUTES.includes(r)) problems.push(`${f}: names route ${r}`);
      for (const x of courierRouteFindings(text)) problems.push(`${f}:${x}`);
    }
    if (shell) {
      const lines = text.split('\n');
      if (lines[0] !== SHEBANG) problems.push(`${f}: first line must be exactly ${SHEBANG}`);
      const body = lines.slice(1).filter((l) => l.trim() !== '' && !l.trim().startsWith('#'));
      if (body[0] !== 'path=()') problems.push(`${f}: first statement after the shebang must be path=()`);
      body.slice(1).forEach((l) => { if (/^\s*(?:export\s+|typeset\s+(?:-\w+\s+)*)?(?:path|PATH)\+?=/.test(l)) problems.push(`${f}: sets path or PATH after path=()`); });
      const r = spawnSync('/bin/zsh', ['-n', full], { encoding: 'utf8' });
      if (r.status !== 0) problems.push(`${f}: zsh -n failed: ${(r.stderr || r.error?.message || '').trim()}`);
    }
  }
  return problems;
}

if (import.meta.main) {
  const problems = checkInstalled(process.cwd(), MUST_EXIST);
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
}
