import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect } from 'vitest';

// What half-way.test.ts, half-way-cut.test.ts and half-way-older.test.ts share. A stop is made real: fakes of mv, cp and rm, first on
// the PATH, count their calls once the installer has begun to note what was there, and at call n they signal the
// installer (their parent), kill it, or fail; otherwise they run the real program.
// Rows that need launchd source a copy of the installer and call root_part, with fakes of launchctl, chown and sync.

export const INSTALLER = join(import.meta.dirname, 'wideawake-install');
export const TABLE_LINE = 'readonly ZSH=/bin/zsh ENV=/usr/bin/env SUDO=/usr/bin/sudo MKTEMP=/usr/bin/mktemp SHA=/sbin/sha256 CP=/bin/cp RM=/bin/rm MV=/bin/mv MKDIR=/bin/mkdir CHMOD=/bin/chmod CHOWN=/usr/sbin/chown LAUNCHCTL=/bin/launchctl SAFE_PATH=/usr/bin:/bin:/usr/sbin:/sbin';
export const ADAPTER = 'example-adapter';
export const LIBEXEC = '/usr/local/libexec';
export const DEST = `${LIBEXEC}/wideawake`;
export const AGENTS = '/Library/LaunchAgents';
export const OLDER = 'made-up-name';
export const TABLE = [
  { src: 'mac/courier/courier', dest: `${DEST}/courier` },
  { src: 'mac/courier/wake', dest: `${DEST}/wake` },
  { src: 'mac/courier/empty-mcp.json', dest: `${DEST}/empty-mcp.json` },
  { src: `adapters/${ADAPTER}/deploy/mac/settings`, dest: `${DEST}/settings` },
  { src: `adapters/${ADAPTER}/deploy/mac/courier.plist`, dest: `${AGENTS}/local.wideawake.courier.plist` },
  { src: `adapters/${ADAPTER}/deploy/mac/wake.plist`, dest: `${AGENTS}/local.wideawake.wake.plist` },
];
export const CUT_OFF = 'an earlier install was cut off; what was there before it is back in place';
export const BACK = '; what was there before is back in place';
export const STUCK = 'wideawake-install: could not put the old files back: run this installer again\n';
export const SLOW = 300_000;

export const sha = (b: string) => createHash('sha256').update(b).digest('hex');
export const content = (tag: string): Record<string, string> =>
  Object.fromEntries(TABLE.map((t) => [t.src, t.src.endsWith('/settings') ? `uid=501\n# ${tag}\n` : `${tag} ${t.src}\n`]));
export const overallOf = (tag: string) => sha(TABLE.map((t) => `${sha(content(tag)[t.src]!)}  ${t.dest}\n`).join(''));

export const roots: string[] = [];
afterAll(() => {
  for (const r of roots) {
    spawnSync('/bin/chmod', ['-R', 'u+w', r]);
    rmSync(r, { recursive: true, force: true });
  }
});

export interface World {
  root: string; checkout: string; prefix: string; tmp: string; admin: string; copy: string; path: string;
}

export function put(file: string, text: string, mode?: number) {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
  if (mode !== undefined) chmodSync(file, mode);
}

/** A made-up Mac, with the checkout holding the files tagged `tag`, and the same six in an admin read folder. */
export function world(tag = 'two'): World {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'half-')));
  roots.push(root);
  const w: World = { root, checkout: join(root, 'checkout'), prefix: join(root, 'prefix'), tmp: join(root, 'tmp'), admin: join(root, 'admin'), copy: join(root, 'wideawake-install'), path: '' };
  for (const [rel, text] of Object.entries(content(tag))) put(join(w.checkout, rel), text);
  for (const t of TABLE) {
    const kind = t.dest.startsWith(AGENTS) ? 'agents' : 'prog';
    put(join(w.admin, kind, t.dest.slice(t.dest.lastIndexOf('/') + 1)), content(tag)[t.src]!);
  }
  for (const d of ['usr/local', 'Library/LaunchAgents']) { mkdirSync(join(w.prefix, d), { recursive: true }); chmodSync(join(w.prefix, d), 0o755); }
  mkdirSync(w.tmp);
  for (const d of ['loaded', 'stubborn', 'late', 'going', 'broken', 'mute']) mkdirSync(join(root, d));

  const fakes = join(root, 'fakes');
  w.path = `${fakes}:/usr/bin:/bin:/usr/sbin:/sbin`;
  const work = join(w.prefix, LIBEXEC, '.wideawake.work');
  const ag = join(w.prefix, AGENTS);
  for (const name of ['mv', 'cp', 'rm']) {
    put(join(fakes, name), `#!/bin/sh
both() { if ls '${ag}'/local.${OLDER}.* >/dev/null 2>&1 && ls '${ag}'/local.wideawake.* >/dev/null 2>&1; then echo "$1" >> '${root}/both.log'; fi; }
how=none at=0
[ -f '${root}/trip' ] && read how at < '${root}/trip'
if [ -d '${work}/was' ]; then
  n=$(( $(cat '${root}/count' 2>/dev/null || echo 0) + 1 )); echo $n > '${root}/count'
  hit=0
  [ $n -eq $at ] && hit=1
  [ $how = fail-from ] && [ $n -ge $at ] && hit=1
  if [ $hit = 1 ]; then
    echo "${name} $*" >> '${root}/hit.log'
    case $how in
      # once a change has begun, what the installer starts must not take the signal either
      INT|TERM|HUP|QUIT|PIPE) kill -$how $PPID; [ -e '${work}/ready' ] && kill -$how $$ ;;
      # the installer alone: zsh gives this one back to what it starts. Should it stop, it is noted and let go on.
      TSTP) ( sleep 5; [ "$(cat '${root}/count')" = $n ] && { echo stopped >> '${root}/stopped.log'; kill -CONT $PPID; } ) >/dev/null 2>&1 &
        kill -TSTP $PPID ;;
      group) kill -INT -- "-$(cat '${root}/pgid')" ;;
      kill-before) kill -9 $PPID; exit 1 ;;
      kill-after) /bin/${name} "$@"; kill -9 $PPID; exit 0 ;;
      fail|fail-from) exit 1 ;;
    esac
  fi
fi
/bin/${name} "$@"; rc=$?
both "${name} $*"
exit $rc
`, 0o755);
  }
  put(join(fakes, 'launchctl'), `#!/bin/sh
printf '%s\\n' "$*" >> '${root}/launchctl.log'
case "$1" in
  print) lab="\${2##*/}"
    # a job that ends late: gone after that many more questions
    if [ -f '${root}/going/'"$lab" ]; then
      n=$(/bin/cat '${root}/going/'"$lab")
      if [ $n -le 0 ]; then /bin/rm -f '${root}/loaded/'"$lab" '${root}/going/'"$lab"; else echo $((n-1)) > '${root}/going/'"$lab"; fi
    fi
    [ -f '${root}/broken/'"$lab" ] && { echo 'Operation failed: 5: Input/output error' >&2; exit 5; }
    [ -f '${root}/loaded/'"$lab" ] && exit 0
    echo "Could not find service \\"$lab\\" in domain for user gui: 501" >&2; exit 113 ;;
  bootout) lab="\${2##*/}"
    # a job that launchd says nothing clear of once it was told to stop it
    [ -f '${root}/mute/'"$lab" ] && { : > '${root}/broken/'"$lab"; exit 0; }
    if [ -f '${root}/late/'"$lab" ]; then /bin/cp '${root}/late/'"$lab" '${root}/going/'"$lab"
    elif [ ! -f '${root}/stubborn/'"$lab" ]; then /bin/rm -f '${root}/loaded/'"$lab"; fi
    exit 0 ;;
  bootstrap)
    [ -f '${root}/no-bootstrap' ] && exit 5
    lab="\${3##*/}"; lab="\${lab%.plist}"
    printf '%s with %s\\n' "$lab" "$(ls '${ag}' | tr '\\n' ' ')" >> '${root}/bootstrap.log'
    : > '${root}/loaded/'"$lab"; exit 0 ;;
  *) exit 0 ;;
esac
`, 0o755);
  put(join(fakes, 'sync'), `#!/bin/sh
if [ -e '${work}/ready' ]; then echo ready; else echo not-ready; fi >> '${root}/sync.log'
`, 0o755);
  for (const name of ['sudo', 'chown']) put(join(fakes, name), `#!/bin/sh\nprintf '%s\\n' "${name} $*" >> '${root}/${name}.log'\n`, 0o755);

  const lines = readFileSync(INSTALLER, 'utf8').split('\n');
  const swap = (from: (l: string) => boolean, to: string, must = true) => {
    const at = lines.flatMap((l, i) => (from(l) ? [i] : []));
    if (at.length !== 1) { if (!must && at.length === 0) return; throw new Error(`expected one line for ${to}, found ${at.length}`); }
    lines[at[0]!] = to;
  };
  swap((l) => l === TABLE_LINE, `readonly ZSH=zsh ENV=env SUDO=sudo MKTEMP=mktemp SHA=sha256 CP=cp RM=rm MV=mv MKDIR=mkdir CHMOD=chmod CHOWN=chown LAUNCHCTL=launchctl SAFE_PATH=${w.path}`);
  swap((l) => l === 'path=()', 'path=(${(s.:.)PATH})');
  // without the line, the installer has no sync to replace
  swap((l) => l === 'readonly SYNC=/bin/sync', 'readonly SYNC=sync', false);
  put(w.copy, lines.join('\n'), 0o755);
  return w;
}

// ---- what is on the made-up Mac ----

export const at = (w: World, real: string) => join(w.prefix, real);
export const work = (w: World) => at(w, `${LIBEXEC}/.wideawake.work`);

/** Every name under the prefix with its kind, mode and bytes; the installer's working folder apart. */
export function tree(w: World): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const name of readdirSync(join(w.prefix, rel)).sort()) {
      if (name === '.wideawake.work') continue;
      const r = `${rel}/${name}`;
      const st = lstatSync(join(w.prefix, r));
      const mode = (st.mode & 0o7777).toString(8);
      if (st.isSymbolicLink()) out.push(`${r} -> ${readlinkSync(join(w.prefix, r))}`);
      else if (st.isDirectory()) { out.push(`${r}/ ${mode}`); walk(r); }
      else out.push(`${r} ${mode} ${JSON.stringify(readFileSync(join(w.prefix, r), 'utf8'))}`);
    }
  };
  walk('');
  return out;
}

export const log = (w: World, name: string) => (existsSync(join(w.root, name)) ? readFileSync(join(w.root, name), 'utf8').split('\n').filter((l) => l !== '') : []);
export const loaded = (w: World) => readdirSync(join(w.root, 'loaded')).sort();
export const load = (w: World, ...labels: string[]) => { for (const l of labels) writeFileSync(join(w.root, 'loaded', l), ''); };
export const trip = (w: World, how: string, n: number) => {
  for (const f of ['count', 'hit.log']) rmSync(join(w.root, f), { force: true });
  writeFileSync(join(w.root, 'trip'), `${how} ${n}\n`);
};
export const calls = (w: World) => Number(log(w, 'count')[0] ?? 0);

/** An older install under another name: its folder, and its two job files. */
export function older(w: World, o: { uid?: string; name?: string } = {}) {
  const name = o.name ?? OLDER;
  const dir = at(w, `${LIBEXEC}/${name}`);
  put(join(dir, 'courier'), 'older courier\n', 0o555);
  put(join(dir, 'wake'), 'older wake\n', 0o555);
  put(join(dir, 'settings'), o.uid === undefined ? 'uid=501\n' : o.uid, 0o444);
  chmodSync(dir, 0o755);
  chmodSync(at(w, LIBEXEC), 0o755);
  for (const job of ['courier', 'wake']) put(at(w, `${AGENTS}/local.${name}.${job}.plist`), plist(name, job), 0o644);
}
export const plist = (name: string, job: string) => `<array>\n <string>/bin/zsh</string>\n <string>${LIBEXEC}/${name}/${job}</string>\n</array>\n`;
export const OLDER_JOBS = [`local.${OLDER}.courier`, `local.${OLDER}.wake`];
export const NEW_JOBS = ['local.wideawake.courier', 'local.wideawake.wake'];
/** What a login does: launchd then has the jobs whose files lie in LaunchAgents, and no other. */
export function login(w: World) {
  for (const l of loaded(w)) rmSync(join(w.root, 'loaded', l));
  load(w, ...readdirSync(at(w, AGENTS)).map((f) => f.replace(/\.plist$/, '')));
}

// ---- running it ----

export const env = (w: World) => ['-i', `PATH=${w.path}`, `TMPDIR=${w.tmp}`, `HOME=${w.root}`, '/bin/zsh', '-f'];
export function asIs(w: World, hash = overallOf('two')) {
  const r = spawnSync('/usr/bin/env', [...env(w), w.copy, '--as-is', '--prefix', w.prefix, w.checkout, ADAPTER, hash], { encoding: 'utf8', timeout: 60_000 });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}
/** root_part with launchd, sync and chown, all three fakes. */
export function real(w: World, hash = overallOf('two')) {
  const script = 'source "$1"; AS_IS=1 PFX=$2; WAIT_S=1; root_part "$3" "$4"';
  const r = spawnSync('/usr/bin/env', [...env(w), '-c', script, '_', w.copy, w.prefix, w.admin, hash], { encoding: 'utf8', timeout: 60_000 });
  return { code: r.status ?? -1, out: r.stdout, err: r.stderr };
}
export const WRONG = sha('wrong');

/** An install of `tag`, done whole, to start from: made once, then copied. */
export const done = new Map<string, World>();
export function installed(w: World, tag: string) {
  let from = done.get(tag);
  if (!from) {
    from = world(tag);
    expect(asIs(from, overallOf(tag)).code).toBe(0);
    done.set(tag, from);
  }
  for (const d of ['usr/local/libexec', 'Library/LaunchAgents']) {
    mkdirSync(join(w.prefix, d, '..'), { recursive: true });
    expect(spawnSync('/bin/cp', ['-Rp', join(from.prefix, d), join(w.prefix, d, '..')]).status).toBe(0);
  }
}

export type Start = 'first' | 'upgrade' | 'older' | 'both';
export function start(kind: Start): World {
  const w = world();
  if (kind === 'upgrade' || kind === 'both') installed(w, 'one');
  if (kind === 'older' || kind === 'both') older(w);
  return w;
}
/** The tree of a whole install from this start, and how many calls its change makes. */
export const wholes = new Map<Start, { after: string[]; calls: number }>();
export function whole(kind: Start) {
  const known = wholes.get(kind);
  if (known) return known;
  const w = start(kind);
  trip(w, 'none', 0);
  const r = asIs(w);
  expect(r).toMatchObject({ code: 0, err: '' });
  const result = { after: tree(w), calls: calls(w) };
  wholes.set(kind, result);
  return result;
}
/** `tree` of a first install that was put back: the folder for the programs stays, empty. */
export function beforeTree(kind: Start) {
  const w = start(kind);
  if (!existsSync(at(w, LIBEXEC))) mkdirSync(at(w, LIBEXEC), { mode: 0o755 });
  chmodSync(at(w, LIBEXEC), 0o755);
  return tree(w);
}
export function fresh(kind: Start) {
  const w = start(kind);
  mkdirSync(at(w, LIBEXEC), { recursive: true });
  chmodSync(at(w, LIBEXEC), 0o755);
  return w;
}
