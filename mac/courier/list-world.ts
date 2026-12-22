import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeBin, runZsh, testCopy } from './harness.ts';
import type { Stops } from './harness.ts';

// The list-form world: a settings file with a `list=` line, a machine list, and a folder for each dashboard project, all under one
// temp root. Made-up projects only. Nothing here talks to a network or the real keychain.

const courierScript = join(import.meta.dirname, 'courier');
const wakeScript = join(import.meta.dirname, 'wake');

export const LIST_USER = 'tester';

export interface Paths {
  home: string;
  /** The machine's own folder (the settings' `base`). */
  base: string;
  user: string;
}

export interface ListProject {
  id: string;
  /** Absolute, or false to leave the line out. Default `<home>/<id>-spool`. */
  spool?: string | false;
  /** A host name, or false to leave the line out. Default `<id>.example.test`. */
  site?: string | false;
  /** false leaves the `repo` line out. Default `/repos/<id>`. */
  repo?: string | false;
}

/** The first lines of a machine list, with the machine's own keys. */
export const listHead = (p: Paths): string[] => [
  '# a made-up machine list',
  'format=1',
  `user=${p.user}`,
  'rules_page=/etc/example/rules',
  'managed_settings=/etc/example/managed',
  'runner=app',
];

/** The lines of one project. */
export function projectLines(p: Paths, o: ListProject): string[] {
  const repo = o.repo === undefined ? `/repos/${o.id}` : o.repo;
  const spool = o.spool === undefined ? `${p.home}/${o.id}-spool` : o.spool;
  const site = o.site === undefined ? `${o.id}.example.test` : o.site;
  return [
    ...(repo === false ? [] : [`project.${o.id}.repo=${repo}`]),
    ...(spool === false ? [] : [`project.${o.id}.spool=${spool}`]),
    ...(site === false ? [] : [`project.${o.id}.site=${site}`]),
  ];
}

export const listLines = (p: Paths, projects: ListProject[]): string[] => [...listHead(p), ...projects.flatMap((o) => projectLines(p, o))];

export interface FileShape {
  /** The list file's mode (default 0o644). */
  mode?: number;
  /** The list path is a link to the real file. */
  link?: boolean;
  /** Comment lines are added until the file is over 65536 bytes. */
  oversize?: boolean;
}

export interface ListWorldOpts {
  projects?: ListProject[];
  /** The machine's own folder, relative to home. Default `wideawake`. */
  base?: string;
  /** The whole list, line by line (replaces `projects`). */
  lines?: (p: Paths) => string[];
  /** The whole settings file, line by line (replaces the list form). */
  settings?: (p: Paths, listFile: string) => string[];
  heavy?: boolean;
  file?: FileShape;
  /** Make the folders a run needs: for the machine and for each project that has a spool under home. Default true. */
  folders?: boolean;
  /** The courier copy's clock: 'real' (as shipped, the default), 'lifted', or stops of the test's own. */
  stops?: Stops;
  /** The ids whose keychain items exist. Default: every project the list gives a spool or a site line. */
  keys?: string[];
}

const roots: string[] = [];
let worlds = 0;
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const KEY_FILLER = 'cafe';
/** A made-up key and key id for a project, so a call that used the wrong project's keychain item shows. */
export const listKeyId = (id: string): string => `${Buffer.from(id).toString('hex').padEnd(32, 'b').slice(0, 32)}.access`;
export const listKey = (id: string): string => Buffer.from(id).toString('hex').padEnd(64, KEY_FILLER).slice(0, 64);

/** Writes a settings file (list form unless `settings` is given), a machine list, and folders under a temp home; returns the handles. */
export function listWorld(o: ListWorldOpts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wideawake-list-world-'));
  roots.push(root);
  const home = join(root, 'home');
  const base = join(home, o.base ?? 'wideawake');
  const p: Paths = { home, base, user: LIST_USER };
  const canned = join(root, 'canned');
  const logs = join(root, 'logs');
  const etc = join(root, 'etc');
  for (const d of [home, canned, logs, etc]) mkdirSync(d, { recursive: true });
  const listFile = join(etc, 'machine');
  const realFile = o.file?.link ? join(etc, 'machine.real') : listFile;
  const lines = o.lines ? o.lines(p) : listLines(p, o.projects ?? []);
  let text = `${lines.join('\n')}\n`;
  if (o.file?.oversize) {
    const pad = `# ${'x'.repeat(76)}\n`;
    while (Buffer.byteLength(text) <= 65536) text += pad;
  }
  writeFileSync(realFile, text);
  chmodSync(realFile, o.file?.mode ?? 0o644);
  if (o.file?.link) symlinkSync(realFile, listFile);

  const settingsLines = o.settings
    ? o.settings(p, listFile)
    : [`uid=${process.getuid!()}`, `user=${p.user}`, `home=${home}`, `base=${base}`, `claude=${home}/.local/bin/claude`, `list=${listFile}`, ...(o.heavy ? ['heavy=on'] : [])];
  const n = worlds++;
  const courierDir = join(root, `bin-courier${n}`);
  const wakeDir = join(root, `bin-wake${n}`);
  const copy = testCopy(courierScript, courierDir, o.stops ?? 'real');
  mkdirSync(wakeDir, { recursive: true });
  const wakeCopy = join(wakeDir, 'wake');
  copyFileSync(wakeScript, wakeCopy);
  chmodSync(wakeCopy, 0o755);
  const settingsFile = join(courierDir, 'settings');
  const wakeSettingsFile = join(wakeDir, 'settings');
  for (const f of [settingsFile, wakeSettingsFile]) {
    writeFileSync(f, `${settingsLines.join('\n')}\n`);
    chmodSync(f, 0o644);
  }

  if (o.folders !== false) {
    const make = (b: string) => {
      for (const d of ['spool/outbox', 'state', 'log']) mkdirSync(join(b, d), { recursive: true, mode: 0o700 });
    };
    make(base);
    for (const line of lines) {
      const m = /^project\.[a-z0-9-]{1,20}\.spool=(.*)$/.exec(line);
      const sp = m?.[1];
      if (sp !== undefined && sp.startsWith(`${home}/`) && !sp.includes(' ') && !sp.split('/').includes('..') && sp !== base && !sp.startsWith(`${base}/`) && !base.startsWith(`${sp}/`)) make(sp);
    }
  }

  const dashboardIds = [...new Set(lines.flatMap((l) => /^project\.([a-z0-9-]{1,20})\.(?:spool|site)=/.exec(l)?.[1] ?? []))];
  const path = fakeBin(root, { curl: listCurl(canned, logs), security: listSecurity(canned, o.keys ?? dashboardIds) });
  const logText = (name: string) => (existsSync(join(logs, name)) ? readFileSync(join(logs, name), 'utf8') : '');
  const logLines = (name: string) => logText(name).split('\n').filter((l) => l !== '');
  const outLines = (r: { out: string }) => r.out.split('\n').filter((l) => l !== '');
  const w = {
    root, home, base, canned, logs, paths: p, listFile, listText: text, copy, wakeCopy, settingsFile, wakeSettingsFile, path,
    spoolOf: (id: string) => `${home}/${id}-spool`,
    /** One run of the courier copy, as launchd does it. */
    run(env: Record<string, string> = {}) {
      return runZsh(copy, [], { path, home, cwd: root, env });
    },
    /** Puts a canned answer for one project: `<METHOD>_mac_<route>.body|code|codes`. */
    can(id: string, name: string, text: string) {
      mkdirSync(join(canned, id), { recursive: true });
      writeFileSync(join(canned, id, name), text);
    },
    /** A file of the curl fake's logs, whole, or its lines. */
    logText,
    logLines,
    /** Every call as "<host> <METHOD> p/<id>/<route>", in the order the fake logged them. */
    calls: () => logLines('calls.log'),
    /** The calls of one project, as "<METHOD> <route>", in order. */
    callsOf: (id: string) => logLines('calls.log').flatMap((l) => (l.split(' ')[2]?.startsWith(`p/${id}/`) ? [`${l.split(' ')[1]} ${l.split(' ')[2]!.slice(`p/${id}/`.length)}`] : [])),
    /** The machine's log, or the empty string. */
    machineLog: (name: 'courier.log' | 'wake.log') => (existsSync(join(base, 'log', name)) ? readFileSync(join(base, 'log', name), 'utf8') : ''),
    /** `--check-list` on the courier copy: its result and its output lines. */
    check(settings: string = settingsFile, env: Record<string, string> = {}) {
      const r = runZsh(copy, ['--check-list', settings], { path, home, cwd: root, env });
      return { ...r, lines: outLines(r) };
    },
    /** `--check-list` on the wake copy. */
    checkWake(settings: string = wakeSettingsFile, env: Record<string, string> = {}) {
      const r = runZsh(wakeCopy, ['--check-list', settings], { path, home, cwd: root, env });
      return { ...r, lines: outLines(r) };
    },
    /** Sources a script copy and prints what its readers set: `run <id> <spool> <site>` and `skip <id>:<reason>`, or the refusal. */
    dump(which: 'courier' | 'wake') {
      const script = which === 'courier' ? copy : wakeCopy;
      const settings = which === 'courier' ? settingsFile : wakeSettingsFile;
      const code = [
        `source '${script}'`,
        `read_settings '${settings}' || { print 'refused settings'; exit 1 }`,
        `[[ -n $S_LIST ]] || { print 'refused list'; exit 1 }`,
        `read_list $S_LIST || { print 'refused list'; exit 1 }`,
        `for id in "\${L_IDS[@]}"; do print -r -- "run $id $L_SPOOL[$id] $L_SITE[$id]"; done`,
        `for s in "\${L_SKIP[@]}"; do print -r -- "skip $s"; done`,
      ].join('\n');
      const s = spawnSync('/usr/bin/env', ['-i', `PATH=${path}:/usr/bin:/bin`, `HOME=${home}`, '/bin/zsh', '-f', '-c', code], { cwd: root, encoding: 'utf8', timeout: 60_000 });
      const r = { code: s.status ?? -1, out: s.stdout, err: s.stderr };
      return { ...r, lines: outLines(r) };
    },
  };
  return w;
}

export type ListWorld = ReturnType<typeof listWorld>;

/**
 * A curl stand-in for the list form. It answers from `canned/<id>/<METHOD>_mac_<route>.body|code|codes`, and logs "<host> <METHOD> p/<id>/<route>"
 * to calls.log, every call's arguments, as "<id> <arguments>", to args.log, every sent body to bodies.<id>.log, the standard input to
 * stdin.<id>.log, a hook `canned/<id>/hook_<METHOD>_mac_<route>.sh` that runs when that call is made, and every -H value, as "<id> <METHOD> <route> <value>", to headers.log. The default codes are today's: 204 for PUT display and POST settle, 201 for POST replies, 200 otherwise.
 */
export function listCurl(canned: string, logs: string): string {
  return `#!/bin/sh
canned='${canned}'
logs='${logs}'
out=; url=; method=; body=; prev=; heads=
for a in "$@"; do
  case $prev in
    -o) out=$a ;;
    -X) method=$a ;;
    --data-binary) body=\${a#@} ;;
    -H) heads="$heads$a
" ;;
  esac
  case $a in https://*) url=$a ;; esac
  prev=$a
done
host=\${url#https://}
host=\${host%%/*}
rest=\${url#https://*/mac/p/}
id=\${rest%%/*}
route=\${rest#*/}
printf '%s %s\\n' "$id" "$*" >> "$logs/args.log"
# the projects run side by side: what is logged in more than one line goes to a file of the project's own
cat >> "$logs/stdin.$id.log"
if [ -n "$body" ]; then
  cat "$body" >> "$logs/bodies.$id.log"
  printf '\\n%s\\n' '---' >> "$logs/bodies.$id.log"
  [ -n "$method" ] || method=POST
fi
[ -n "$method" ] || method=GET
printf '%s %s p/%s/%s\\n' "$host" "$method" "$id" "$route" >> "$logs/calls.log"
printf '%s' "$heads" | while IFS= read -r h; do
  [ -z "$h" ] || printf '%s %s %s %s\\n' "$id" "$method" "$route" "$h" >> "$logs/headers.log"
done
dir="$canned/$id"
key=\${method}_mac_$route
code=200
case $key in PUT_mac_display|POST_mac_settle) code=204 ;; POST_mac_replies) code=201 ;; esac
if [ -s "$dir/$key.codes" ]; then
  code=$(head -n 1 "$dir/$key.codes")
  tail -n +2 "$dir/$key.codes" > "$dir/$key.codes.next"
  mv "$dir/$key.codes.next" "$dir/$key.codes"
elif [ -f "$dir/$key.code" ]; then
  code=$(cat "$dir/$key.code")
fi
[ ! -f "$dir/hook_$key.sh" ] || sh "$dir/hook_$key.sh"
if [ -n "$out" ]; then
  src=
  if [ -f "$dir/$key.body" ]; then src="$dir/$key.body"
  elif [ "$key" = GET_mac_waiting ]; then mkdir -p "$dir"; printf %s '{"messages":0}' > "$dir/waiting.default"; src="$dir/waiting.default"; fi
  if [ -n "$src" ]; then
    case $out in
      /dev/fd/*) n=\${out#/dev/fd/}; eval "cat \\"\\$src\\" >&\\$n" ;;
      *) cat "$src" > "$out" ;;
    esac
  fi
fi
printf '%s' "$code"
`;
}

/**
 * A security stand-in for the list form: the item "wideawake-mac-id.<id>" and "wideawake-mac-secret.<id>" exist for each id in
 * `ids`, with that id's own made-up values; anything else (the bare names, another id) exits 44, as an item that is not there does.
 * A hook `canned/hook_security.sh` runs first when it exists.
 */
export const listSecurity = (canned: string, ids: readonly string[]): string => `#!/bin/sh
[ ! -f '${canned}/hook_security.sh' ] || sh '${canned}/hook_security.sh'
svc=
prev=
for a in "$@"; do
  [ "$prev" = -s ] && svc=$a
  prev=$a
done
case $svc in
${ids.map((id) => `  wideawake-mac-id.${id}) printf '%s\\n' '${listKeyId(id)}' ;;\n  wideawake-mac-secret.${id}) printf '%s\\n' '${listKey(id)}' ;;`).join('\n')}
  *) exit 44 ;;
esac
`;

/* ---- the fixtures ------------------------------------------------------------------------------------------------------------------ */

export interface ListFixture {
  name: string;
  /** accepted: the list reads; whole: the whole list is refused; skip: it reads and a project is skipped. */
  group: 'accepted' | 'whole' | 'skip';
  lines: (p: Paths) => string[];
  /** The machine's own folder under home; default `wideawake`. */
  base?: string;
  file?: FileShape;
  /** What the home base's parser says: no problems, or a problem (or an unknown format). */
  home: 'accept' | 'refuse';
  /** What `--check-list` prints, line by line, in the courier and in the wake. */
  scripts: string[];
  /** Set where the scripts are deliberately stricter than the home base (or, for a bad host, skip one project where it refuses the list), with the reason. */
  strict?: string;
}

const two = (p: Paths): string[] => listLines(p, [{ id: 'alpha' }, { id: 'beta' }]);
const withExtra = (extra: string[]) => (p: Paths): string[] => [...two(p), ...extra];
const REFUSED = ['refused list'];
const ALPHA_BETA = ['run alpha', 'run beta'];
const sub = (p: Paths, rel: string): string => `${p.home}/${rel}`;
const nine = Array.from({ length: 9 }, (_, i) => ({ id: `p${i + 1}` }));
const eight = Array.from({ length: 8 }, (_, i) => ({ id: `p${i + 1}` }));
const FILE_MODE = 'ownership and mode: the scripts refuse a link, and a list that group or other can write, which the home base checks in its own row';

/** Every list this piece's tests use. The home base's parser, the courier and the wake read each; the scripts say what is listed here. */
export const listFixtures: ListFixture[] = [
  // ---- read, and run
  { name: 'two projects run in list order', group: 'accepted', lines: two, home: 'accept', scripts: ALPHA_BETA },
  { name: 'eight dashboard projects run', group: 'accepted', lines: (p) => listLines(p, eight), home: 'accept', scripts: eight.map((e) => `run ${e.id}`) },
  { name: 'a repo-only project is passed over', group: 'accepted', lines: (p) => listLines(p, [{ id: 'alpha' }, { id: 'gamma', spool: false, site: false }, { id: 'beta' }]), home: 'accept', scripts: ALPHA_BETA },
  {
    name: '/a/b beside /a/bc is not overlap',
    group: 'accepted',
    lines: (p) => listLines(p, [{ id: 'alpha', spool: sub(p, 'a/b') }, { id: 'beta', spool: sub(p, 'a/bc') }]),
    home: 'accept',
    scripts: ALPHA_BETA,
  },
  { name: 'comments, blank lines and trailing blanks are skipped', group: 'accepted', lines: (p) => ['', ...two(p).map((l) => `${l}  `), '# a comment', ''], home: 'accept', scripts: ALPHA_BETA },
  { name: 'a line ending in a carriage return', group: 'accepted', lines: (p) => two(p).map((l) => `${l}\r`), home: 'accept', scripts: ALPHA_BETA },
  { name: 'an admin_uid, jobs and versions are read', group: 'accepted', lines: withExtra(['admin_uid=501', 'versions=/opt/example/versions', 'job.courier=local.example.courier', 'job.wake=local.example.wake', 'job.branch_copy=local.example.copy']), home: 'accept', scripts: ALPHA_BETA },
  { name: 'a path with A grave (U+00C0) is read', group: 'accepted', lines: withExtra(['versions=/opt/ex\u{c0}mple']), home: 'accept', scripts: ALPHA_BETA },
  { name: 'a path with a check mark (U+2713) is read', group: 'accepted', lines: withExtra(['versions=/opt/ex\u{2713}mple']), home: 'accept', scripts: ALPHA_BETA },
  { name: 'a path with a CJK character (U+4E2D) is read', group: 'accepted', lines: withExtra(['versions=/opt/ex\u{4e2d}mple']), home: 'accept', scripts: ALPHA_BETA },
  { name: 'a launchd runner is read', group: 'accepted', lines: (p) => [...two(p).filter((l) => l !== 'runner=app'), 'runner=launchd:local.example.runner'], home: 'accept', scripts: ALPHA_BETA },

  // ---- the whole list refused
  { name: 'format=2', group: 'whole', lines: (p) => two(p).map((l) => (l === 'format=1' ? 'format=2' : l)), home: 'refuse', scripts: REFUSED },
  { name: 'no format line', group: 'whole', lines: (p) => two(p).filter((l) => l !== 'format=1'), home: 'refuse', scripts: REFUSED },
  { name: 'an unknown key', group: 'whole', lines: withExtra(['mystery=1']), home: 'refuse', scripts: REFUSED },
  { name: 'an unknown project key', group: 'whole', lines: withExtra(['project.alpha.colour=blue']), home: 'refuse', scripts: REFUSED },
  { name: 'a repeated key', group: 'whole', lines: withExtra(['rules_page=/etc/example/other']), home: 'refuse', scripts: REFUSED },
  { name: 'a repeated project key', group: 'whole', lines: withExtra(['project.alpha.site=again.example.test']), home: 'refuse', scripts: REFUSED },
  { name: 'a bad id', group: 'whole', lines: withExtra(['project.Bad_Id.repo=/repos/bad']), home: 'refuse', scripts: REFUSED },
  { name: 'an id of 21 characters', group: 'whole', lines: withExtra([`project.${'a'.repeat(21)}.repo=/repos/long`]), home: 'refuse', scripts: REFUSED },
  { name: 'a project with no repo line', group: 'whole', lines: (p) => listLines(p, [{ id: 'alpha', repo: false }, { id: 'beta' }]), home: 'refuse', scripts: REFUSED },
  { name: 'no user line', group: 'whole', lines: (p) => two(p).filter((l) => !l.startsWith('user=')), home: 'refuse', scripts: REFUSED },
  { name: 'an empty value', group: 'whole', lines: (p) => [...two(p), 'versions='], home: 'refuse', scripts: REFUSED },
  { name: 'a line with no =', group: 'whole', lines: withExtra(['just some words']), home: 'refuse', scripts: REFUSED },
  { name: 'a key with a blank before the =', group: 'whole', lines: withExtra(['versions =/opt/example/versions']), home: 'refuse', scripts: REFUSED },
  { name: 'an admin_uid that is not a number', group: 'whole', lines: withExtra(['admin_uid=root']), home: 'refuse', scripts: REFUSED },
  { name: 'a path with ..', group: 'whole', lines: withExtra(['versions=/opt/../example']), home: 'refuse', scripts: REFUSED },
  { name: 'a path that is not absolute', group: 'whole', lines: withExtra(['versions=opt/example']), home: 'refuse', scripts: REFUSED },
  { name: 'a path with a quote', group: 'whole', lines: withExtra(["versions=/opt/ex'ample"]), home: 'refuse', scripts: REFUSED },
  { name: 'a path with a NUL', group: 'whole', lines: withExtra(['versions=/opt/ex\u{0}ample']), home: 'refuse', scripts: REFUSED },
  { name: 'a path with the control character U+0085', group: 'whole', lines: withExtra(['versions=/opt/ex\u{85}ample']), home: 'refuse', scripts: REFUSED },
  { name: 'a path with the control character U+009B', group: 'whole', lines: withExtra(['versions=/opt/ex\u{9b}ample']), home: 'refuse', scripts: REFUSED },
  { name: 'a repo path with ..', group: 'whole', lines: (p) => [...two(p), 'project.gamma.repo=/repos/../gamma'], home: 'refuse', scripts: REFUSED },
  { name: 'a bad job label', group: 'whole', lines: withExtra(['job.courier=not a label']), home: 'refuse', scripts: REFUSED },
  { name: 'a bad runner', group: 'whole', lines: (p) => [...two(p).filter((l) => l !== 'runner=app'), 'runner=cron'], home: 'refuse', scripts: REFUSED },
  { name: 'the list names another user', group: 'whole', lines: (p) => two(p).map((l) => (l.startsWith('user=') ? 'user=someone' : l)), home: 'accept', scripts: REFUSED, strict: 'the user mismatch: only the scripts know the settings user' },
  { name: 'nine dashboard projects', group: 'whole', lines: (p) => listLines(p, nine), home: 'accept', scripts: REFUSED, strict: 'more than 8 dashboard projects' },
  { name: 'the list file is a link', group: 'whole', lines: two, file: { link: true }, home: 'accept', scripts: REFUSED, strict: FILE_MODE },
  { name: 'the list file is writable by group', group: 'whole', lines: two, file: { mode: 0o664 }, home: 'accept', scripts: REFUSED, strict: FILE_MODE },
  { name: 'the list file is writable by others', group: 'whole', lines: two, file: { mode: 0o646 }, home: 'accept', scripts: REFUSED, strict: FILE_MODE },
  { name: 'the list file is over 65536 bytes', group: 'whole', lines: two, file: { oversize: true }, home: 'accept', scripts: REFUSED, strict: 'size: the scripts read at most 65536 bytes' },

  // ---- one project skipped
  { name: 'a skipped project between two that run keeps its place', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha' }, { id: 'beta', site: false }, { id: 'gamma' }]), home: 'accept', scripts: ['run alpha', 'skip beta half', 'run gamma'], strict: 'the half skip: a project with only one of spool and site' },
  { name: 'a spool with no site is half', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', site: false }, { id: 'beta' }]), home: 'accept', scripts: ['skip alpha half', 'run beta'], strict: 'the half skip: a project with only one of spool and site' },
  { name: 'a site with no spool is half', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', spool: false }, { id: 'beta' }]), home: 'accept', scripts: ['skip alpha half', 'run beta'], strict: 'the half skip: a project with only one of spool and site' },
  { name: 'a bad site is shape', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', site: 'not_a_host' }, { id: 'beta' }]), home: 'refuse', scripts: ['skip alpha shape', 'run beta'], strict: 'the shape skip: the home base reports a problem for the whole list, the scripts skip only the project' },
  { name: 'a site with no dot is shape', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', site: 'localhost' }, { id: 'beta' }]), home: 'refuse', scripts: ['skip alpha shape', 'run beta'], strict: 'the shape skip: the home base reports a problem for the whole list, the scripts skip only the project' },
  { name: 'a spool outside home is shape', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', spool: '/elsewhere/alpha' }, { id: 'beta' }]), home: 'accept', scripts: ['skip alpha shape', 'run beta'], strict: 'the shape skip: a spool must be under home' },
  { name: 'a spool that is home itself is shape', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', spool: p.home }, { id: 'beta' }]), home: 'accept', scripts: ['skip alpha shape', 'run beta'], strict: 'the shape skip: a spool must be under home' },
  { name: 'a spool with a space is shape', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', spool: sub(p, 'my spool') }, { id: 'beta' }]), home: 'accept', scripts: ['skip alpha shape', 'run beta'], strict: 'the shape skip: no space in a spool' },
  { name: 'a spool with .. is shape', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', spool: sub(p, 'x/../alpha') }, { id: 'beta' }]), home: 'refuse', scripts: ['skip alpha shape', 'run beta'], strict: 'the shape skip: the home base reports a problem for the whole list, the scripts skip only the project' },
  { name: 'a spool with a . segment is shape', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', spool: sub(p, './alpha') }, { id: 'beta' }]), home: 'accept', scripts: ['skip alpha shape', 'run beta'], strict: 'the shape skip: a . or empty segment would hide an overlap' },
  { name: 'a spool with a trailing slash is shape', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', spool: `${sub(p, 'alpha')}/` }, { id: 'beta' }]), home: 'accept', scripts: ['skip alpha shape', 'run beta'], strict: 'the shape skip: no trailing slash' },
  { name: 'a spool that is not absolute is shape', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', spool: 'alpha-spool' }, { id: 'beta' }]), home: 'refuse', scripts: ['skip alpha shape', 'run beta'], strict: 'the shape skip: the home base reports a problem for the whole list, the scripts skip only the project' },
  {
    name: 'a spool inside another is overlap, and both are skipped',
    group: 'skip',
    lines: (p) => listLines(p, [{ id: 'alpha', spool: sub(p, 'a') }, { id: 'beta', spool: sub(p, 'a/inner') }, { id: 'gamma' }]),
    home: 'accept',
    scripts: ['skip alpha overlap', 'skip beta overlap', 'run gamma'],
    strict: 'the overlap skip: a spool that is, contains or sits inside another',
  },
  {
    name: 'two projects with one spool overlap',
    group: 'skip',
    lines: (p) => listLines(p, [{ id: 'alpha', spool: sub(p, 'same') }, { id: 'beta', spool: sub(p, 'same') }, { id: 'gamma' }]),
    home: 'accept',
    scripts: ['skip alpha overlap', 'skip beta overlap', 'run gamma'],
    strict: 'the overlap skip: a spool that is, contains or sits inside another',
  },
  { name: 'a spool equal to the machine base is overlap', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', spool: p.base }, { id: 'beta' }]), home: 'accept', scripts: ['skip alpha overlap', 'run beta'], strict: 'the overlap skip: a spool that is, contains or sits inside the machine base' },
  { name: 'a spool inside the machine base is overlap', group: 'skip', lines: (p) => listLines(p, [{ id: 'alpha', spool: `${p.base}/inner` }, { id: 'beta' }]), home: 'accept', scripts: ['skip alpha overlap', 'run beta'], strict: 'the overlap skip: a spool that is, contains or sits inside the machine base' },
  { name: 'a spool containing the machine base is overlap', group: 'skip', base: 'm/base', lines: (p) => listLines(p, [{ id: 'alpha', spool: sub(p, 'm') }, { id: 'beta' }]), home: 'accept', scripts: ['skip alpha overlap', 'run beta'], strict: 'the overlap skip: a spool that is, contains or sits inside the machine base' },
  {
    name: 'a half project does not make overlap',
    group: 'skip',
    lines: (p) => listLines(p, [{ id: 'alpha', site: false, spool: sub(p, 'a') }, { id: 'beta', spool: sub(p, 'a/inner') }]),
    home: 'accept',
    scripts: ['skip alpha half', 'run beta'],
    strict: 'the half skip: a project with only one of spool and site',
  },
];
