import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readExample } from './files.ts';
import { findRelease, findTrunk, noTrunkSentence } from './release.ts';
import type { Release } from './release.ts';

const VERSION = '0.1.0';
const GIT = '/usr/bin/git';
const STAND_IN_LINE = "Approved: demo stand-in, not the principal's (scripts/demo)";

export interface DemoOptions {
  from: string;
  tmp?: string;
  today?: string;
  write: (s: string) => void;
  onChild?: (cmd: string, out: string) => void;
}

export interface DemoResult {
  ok: boolean;
  folder: string;
  step: number;
}

export interface StandIn {
  tag: boolean;
  line: boolean;
  notice: string[];
  reminder: string | null;
}

// What the demo makes in its own copy, and what it says about it. Pure.
export function standIn(release: Release): StandIn {
  if (release.kind !== 'stand-in') return { tag: false, line: false, notice: [], reminder: null };
  const tag = !/ entry has no Approved line$/.test(release.why);
  const line = !release.approved;
  const head = / entry has no Approved line$/.test(release.why)
    ? `The ${VERSION} entry has no Approved line`
    : release.why.startsWith('the tag ')
      ? `The tag v${VERSION} does not hold the change log's core`
      : 'No release is tagged yet';
  const tagText = `a tag v${VERSION} at ${release.commit.slice(0, 7)} (its core is the change log's ${VERSION}, ${release.hash})`;
  const lineText = `the line "${STAND_IN_LINE}" in that copy's change log`;
  const body =
    tag && line ? [`  ${tagText},`, `  and ${lineText}.`] : tag ? [`  ${tagText}.`] : [`  ${lineText}.`];
  const reminder =
    tag && line
      ? "Reminder: the Approved line and the v0.1.0 tag in this demo's copy are demo stand-ins, not the principal's; no release is tagged yet."
      : tag
        ? "Reminder: the v0.1.0 tag in this demo's copy is a demo stand-in, not a release."
        : "Reminder: the Approved line in this demo's copy is a demo stand-in, not the principal's.";
  return {
    tag,
    line,
    notice: [
      `${head}, so this demo makes a stand-in in its own copy only:`,
      ...body,
      `Every land line below is the ${VERSION} core's own output.`,
    ],
    reminder,
  };
}

function localDate(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Puts the stand-in line right after the Hash/Safe lines of the entry for `version`.
function withStandIn(text: string, version: string): string | null {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.startsWith(`## ${version} (`));
  if (at < 0) return null;
  let end = at + 1;
  while (end < lines.length && /^(Hash|Safe[^:]*):/.test(lines[end])) end++;
  lines.splice(end, 0, STAND_IN_LINE);
  return lines.join('\n');
}

// One argument as a stranger would type it.
function quote(a: string): string {
  const m = /^(--[\w-]+=)(.*)$/.exec(a);
  if (m) return m[1] + quote(m[2]);
  if (a !== '' && /^[\w@%+=:,./~^{}-]*$/.test(a)) return a;
  return /[$"`\\%(]/.test(a) ? `'${a.replace(/'/g, `'\\''`)}'` : `"${a}"`;
}

export function runDemo(opts: DemoOptions): DemoResult {
  const today = opts.today ?? localDate();
  const folder = mkdtempSync(join(opts.tmp ?? tmpdir(), 'tea-stand-demo-'));
  const home = join(folder, 'home');
  mkdirSync(home);
  mkdirSync(join(folder, 'tmp'));
  // The clone is named as the README's transcript names it, a path under the folder, so a rename changes both.
  const clone = `${folder}/wideawake`;
  const tea = join(folder, 'tea-stand');
  const installed = join(home, '.wideawake', 'versions', VERSION);
  const landScript = join(tea, 'scripts', 'land');
  const env = {
    PATH: `/usr/bin:/bin:${dirname(process.execPath)}`,
    HOME: home,
    TMPDIR: join(folder, 'tmp'),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Sam',
    GIT_COMMITTER_NAME: 'Sam',
    GIT_AUTHOR_EMAIL: '',
    GIT_COMMITTER_EMAIL: '',
    GIT_EDITOR: 'true',
    GIT_MERGE_AUTOEDIT: 'no',
  };

  let step = 0;
  let lastStdout = '';
  let lastStatus: number | null = null;
  // The one line saying what failed, printed before the stop line unless the demo already said it.
  let failure: string | null = null;
  let buffer: string[] | null = null;
  const emit = (s: string) => (buffer ? buffer.push(s) : opts.write(s));
  const flush = () => {
    const held = buffer ?? [];
    buffer = null;
    for (const s of held) opts.write(s);
  };
  const stop = (reason?: string | false): DemoResult => {
    flush();
    const why = reason === undefined ? failure : reason === false ? null : `demo: ${reason}`;
    if (why !== null) opts.write(`${why}\n`);
    opts.write(`demo stopped at step ${step}; the folder is kept: ${folder}\n`);
    return { ok: false, folder, step };
  };

  // Runs one command: shows the command line exactly as its argv, then its output as it printed.
  const sh = (cwd: string, name: string, file: string, args: string[], okCodes: number[] = [0]): string | null => {
    const shown = [name, ...args.map(quote)].join(' ');
    emit(`$ ${shown}\n`);
    failure = null;
    const r = spawnSync(file, args, {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 1 << 26,
      timeout: 60_000,
    });
    lastStdout = r.stdout ?? '';
    lastStatus = r.status;
    const out = (r.stdout ?? '') + (r.stderr ?? '');
    if (out !== '') emit(out.endsWith('\n') ? out : out + '\n');
    opts.onChild?.(shown, out);
    if (r.error) {
      const code = (r.error as NodeJS.ErrnoException).code;
      failure =
        code === 'ETIMEDOUT'
          ? `demo: ${shown} did not finish in 60 seconds`
          : `demo: could not start ${shown}: ${r.error.message}`;
      emit(failure + '\n');
      failure = null;
      return null;
    }
    if (r.status === null || !okCodes.includes(r.status)) {
      failure = `demo: ${shown} failed (${r.status === null ? `signal ${r.signal}` : `exit ${r.status}`})`;
      return null;
    }
    return out;
  };
  const git = (cwd: string, args: string[], okCodes?: number[]) => sh(cwd, 'git', GIT, args, okCodes);
  const node = (cwd: string, args: string[]) => sh(cwd, 'node', process.execPath, args);
  const land = (args: string[], okCodes?: number[]) => sh(tea, 'scripts/land', landScript, args, okCodes);
  const put = (rel: string, abs: string, text: string, append = false) => {
    emit(`$ # ${append ? 'add to' : 'write'} ${rel}\n`);
    if (append) writeFileSync(abs, readFileSync(abs, 'utf8') + text);
    else {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, text);
    }
  };
  // The command ran; it must also have printed what the walk expects.
  const printed = (out: string | null, needle: string): boolean => {
    if (out === null) return false;
    if (out.includes(needle)) return true;
    failure = `demo: the last command did not print "${needle}"`;
    return false;
  };

  opts.write(`Working in ${folder}\n`);
  opts.write(`\n== Setting up (all inside ${folder}) ==\n`);

  // Step 0: the clone, the release and, only when needed, the stand-in.
  buffer = [];
  // Stays: it proves the source is a repository (it fails, and the demo stops, when it is not).
  if (git(opts.from, ['branch', '--show-current']) === null) return stop();
  const trunk = findTrunk(opts.from, home);
  if (trunk === null) {
    buffer = [];
    opts.write(`${noTrunkSentence(opts.from)}\n`);
    return stop(false);
  }
  buffer = [];
  if (git(folder, ['clone', '-q', '--no-local', opts.from, clone]) === null) return stop();
  const cloneHasMain =
    spawnSync(GIT, ['-C', clone, 'show-ref', '--verify', '--quiet', 'refs/heads/main'], { env, timeout: 60_000 }).status === 0;
  if (!cloneHasMain) {
    const haveOrigin =
      spawnSync(GIT, ['-C', clone, 'show-ref', '--verify', '--quiet', 'refs/remotes/origin/main'], { env, timeout: 60_000 }).status === 0;
    const ok =
      haveOrigin && trunk === 'refs/heads/main'
        ? git(clone, ['branch', '-f', 'main', 'refs/remotes/origin/main'])
        : git(clone, ['fetch', '-q', 'origin', `+${trunk}:refs/heads/main`]);
    if (ok === null) return stop();
  }
  const release = findRelease(clone, VERSION, home);
  if (release.kind === 'none') {
    flush();
    opts.write(`${release.problem}\n`);
    return stop(false);
  }
  const made = standIn(release);
  if (made.notice.length > 0) opts.write(made.notice.join('\n') + '\n');
  flush();
  if (made.tag && git(clone, ['tag', '-f', `v${VERSION}`, release.commit]) === null) return stop();
  if (made.line) {
    if (git(clone, ['switch', 'main']) === null) return stop();
    const logFile = join(clone, 'CHANGELOG.md');
    const edited = withStandIn(readFileSync(logFile, 'utf8'), VERSION);
    if (edited === null) return stop(`the change log has no "## ${VERSION} (" heading to put the stand-in line under`);
    put('CHANGELOG.md', logFile, edited);
    if (git(clone, ['add', 'CHANGELOG.md']) === null) return stop();
    if (git(clone, ['commit', '-q', '-m', `demo: stand-in approval for ${VERSION}`]) === null) return stop();
  }

  // Step 1: the released core, into the throwaway home.
  step = 1;
  if (node(folder, [join(clone, 'core', 'scripts', 'fetch.mjs'), VERSION]) === null) return stop();

  // Step 2: a new project and the install.
  step = 2;
  mkdirSync(tea);
  if (git(tea, ['init', '-q', '-b', 'main']) === null) return stop();
  mkdirSync(join(tea, '.claude'));
  const settingsTemplate = join(installed, 'core', 'templates', 'claude', 'settings-deny.json');
  if (sh(tea, 'cp', '/bin/cp', [settingsTemplate, join(tea, '.claude', 'settings.json')]) === null) return stop();
  if (git(tea, ['add', '.claude/settings.json']) === null) return stop();
  if (git(tea, ['commit', '-q', '-m', 'Deny push and deploy to sessions']) === null) return stop();
  if (git(tea, ['switch', '-q', '-c', 'piece/wideawake-install']) === null) return stop();
  const initArgs = [
    join(installed, 'core', 'scripts', 'init.mjs'),
    '--project',
    'tea-stand',
    '--principal',
    'Sam',
    '--stream',
    'prices',
    '--stream-summary',
    "The stand's price list",
    '--what-it-is',
    "A tea stand's website",
  ];
  if (node(tea, initArgs) === null) return stop();
  if (git(tea, ['show', 'piece/wideawake-install:wideawake.yaml']) === null) return stop();
  const yamlText = lastStdout;
  const installMessage = join(folder, 'tmp', 'install-message.txt');
  put(
    'install-message.txt',
    installMessage,
    `Install Wideawake ${VERSION}\n\n${yamlText}\nPrincipal-words: "Install it as read." (${today})\n`,
  );
  if (git(tea, ['switch', '-q', 'main']) === null) return stop();
  const installed1 = node(tea, [join(installed, 'core', 'scripts', 'land.mjs'), 'install', '--from', clone, '-F', installMessage]);
  if (!printed(installed1, 'landed install')) return stop();

  // Step 3: the scope, answered by Sam.
  step = 3;
  const prd = join(tea, 'docs', 'product', 'streams', 'prices.md');
  put('docs/product/briefs/scope-prices.md', join(tea, 'docs', 'product', 'briefs', 'scope-prices.md'), readExample('scope-prices.md', today));
  const prdText = readFileSync(prd, 'utf8');
  const scoped = prdText
    .replace(/^state: proposed$/m, 'state: active')
    .replace(/^scope_agreed:$/m, `scope_agreed: Sam, "The price list and nothing else.", ${today}`);
  if (scoped === prdText) return stop('docs/product/streams/prices.md has no "state: proposed" or empty "scope_agreed:" line to change');
  put('docs/product/streams/prices.md (state, scope_agreed)', prd, scoped);
  const scopeMessage = join(folder, 'tmp', 'scope-message.txt');
  put('scope-message.txt', scopeMessage, `Agree the scope of prices\n\nPrincipal-words: scope-prices#T1: "The price list and nothing else." (${today})\n`);
  if (!printed(land(['pages', '-F', scopeMessage]), 'landed pages')) return stop();

  // Step 4: the feature, its row and the piece's brief.
  step = 4;
  put('docs/product/streams/prices.md', prd, '\n' + readExample('price-list-feature.md', today), true);
  put('docs/product/briefs/price-list.md', join(tea, 'docs', 'product', 'briefs', 'price-list.md'), readExample('price-list-brief.md', today));
  if (!printed(land(['pages', '-m', 'Open the price-list piece']), 'landed pages')) return stop();

  // Step 5: the piece's branch, with the design, the test and the page.
  step = 5;
  if (git(tea, ['switch', '-q', '-c', 'piece/price-list']) === null) return stop();
  const designRel = `docs/superpowers/specs/${today}-price-list-design.md`;
  put(designRel, join(tea, designRel), readExample('price-list-design.md', today));
  const rowBefore = readFileSync(prd, 'utf8');
  const withRow = rowBefore.replace('| price-list | next | Sam | | | | | |', `| price-list | next | Sam | | | \`${designRel}\` | | |`);
  if (withRow === rowBefore) return stop('docs/product/streams/prices.md has no price-list row with an empty design doc cell to fill');
  put('docs/product/streams/prices.md (the design doc cell)', prd, withRow);
  if (git(tea, ['add', designRel, 'docs/product/streams/prices.md']) === null) return stop();
  if (git(tea, ['commit', '-q', '-m', 'Price list: the design']) === null) return stop();
  put('test/prices.test.mjs', join(tea, 'test', 'prices.test.mjs'), readExample('prices.test.mjs', today));
  if (git(tea, ['add', 'test/prices.test.mjs']) === null) return stop();
  if (git(tea, ['commit', '-q', '-m', 'Price list: the failing test']) === null) return stop();
  put('site/prices.json', join(tea, 'site', 'prices.json'), readExample('prices.json', today));
  put('site/prices.html', join(tea, 'site', 'prices.html'), readExample('prices.html', today));
  if (git(tea, ['add', 'site/prices.json', 'site/prices.html']) === null) return stop();
  if (git(tea, ['commit', '-q', '-m', 'Price list: the page']) === null) return stop();
  if (git(tea, ['commit', '-q', '--allow-empty', '-m', 'Rulings: price-list']) === null) return stop();
  if (git(tea, ['switch', '-q', 'main']) === null) return stop();

  // Step 6: the landing refused.
  step = 6;
  opts.write('\n== 1. A landing refused: the design was never agreed ==\n');
  const refused = land(['piece', 'price-list', '-m', 'Land the price list'], [1]);
  if (refused === null) return stop();
  if (refused.trim() !== 'land: refused: land piece price-list: the row is "next", not agreed') {
    return stop('the landing was refused, but not for the reason the walk expects');
  }

  // Step 7: Sam's answer, as a dated, numbered turn.
  step = 7;
  opts.write("\n== 2. Sam's answer, recorded as a dated, numbered turn ==\n");
  const brief = join(tea, 'docs', 'product', 'briefs', 'price-list.md');
  put('docs/product/briefs/price-list.md', brief, readExample('price-list-turn.md', today), true);
  if (sh(tea, 'tail', '/usr/bin/tail', ['-n', '9', brief]) === null) return stop();
  const answerMessage = join(folder, 'tmp', 'answer-message.txt');
  put('answer-message.txt', answerMessage, `Record Sam's answer on the price-list design\n\nPrincipal-words: price-list#T1: "Agreed: one page, prices in pence." (${today})\n`);
  if (!printed(land(['pages', '-F', answerMessage]), 'landed pages')) return stop();

  // Step 8: the landing goes through.
  step = 8;
  opts.write('\n== 3. The landing goes through ==\n');
  if (!printed(land(['design', 'price-list']), 'landed design price-list')) return stop();
  if (git(tea, ['switch', '-q', 'piece/price-list']) === null) return stop();
  const prdPath = 'docs/product/streams/prices.md';
  const merged = git(tea, ['merge', 'main'], [0, 1]);
  if (merged === null) return stop();
  if (/CONFLICT/.test(merged)) {
    if (git(tea, ['checkout', '--theirs', prdPath]) === null) return stop();
    if (git(tea, ['add', prdPath]) === null) return stop();
    if (git(tea, ['commit', '-q', '--no-edit']) === null) return stop();
  } else if (lastStatus !== 0) {
    return stop('git merge main stopped without the conflict the walk expects');
  }
  if (git(tea, ['commit', '-q', '--allow-empty', '-m', 'Rulings: price-list']) === null) return stop();
  if (git(tea, ['switch', '-q', 'main']) === null) return stop();
  if (!printed(land(['piece', 'price-list', '-m', 'Land the price list']), 'landed piece price-list')) return stop();

  // Step 9: the dated trailer in git log.
  step = 9;
  opts.write('\n== 4. The dated trailer in git log ==\n');
  const log = git(tea, ['log', '--first-parent', '--format=%h %ad %s%n%(trailers)', '--date=short', 'main']);
  if (!printed(log, `Principal-words: price-list#T1: "Agreed: one page, prices in pence." (${today})`)) return stop();

  opts.write('\n== Done ==\n');
  if (made.reminder !== null) opts.write(`${made.reminder}\n`);
  opts.write(`Everything above ran in ${folder}. Look around, then remove it: rm -rf ${folder}\n`);
  return { ok: true, folder, step: 9 };
}

const here = dirname(fileURLToPath(import.meta.url));
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv.length > 2) {
    process.stderr.write('usage: scripts/demo\n');
    process.exit(2);
  }
  const result = runDemo({ from: realpathSync(join(here, '..', '..')), write: (s) => process.stdout.write(s) });
  process.exit(result.ok ? 0 : 1);
}
