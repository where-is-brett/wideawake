// Holds docs/guide/answering.md to the code: what the page names is there, and the files it writes out are taken by
// the programs that read them.
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fingerprint, RECEIPT_REASONS } from '../format/contract.js';
import { settingsHost } from '../mac/answers.ts';
import { readSettingsChecked } from '../site/src/settings.ts';
import { packFrom } from './package.ts';

const ROOT = resolve(import.meta.dirname, '..');
const PAGE = join(ROOT, 'docs/guide/answering.md');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const page = existsSync(PAGE) ? readFileSync(PAGE, 'utf8') : '';
// The page with every run of spaces and line ends as one space, for sentences that are wrapped.
const flat = page.replace(/\s+/g, ' ');

// The files the page gives: a line that is only a name in bold code, then a fenced block.
const files = new Map([...page.matchAll(/^\*\*`([^`\n]+)`\*\*\n+```[a-z]*\n([\s\S]*?)^```$/gm)].map((m) => [m[1]!, m[2]!]));
const fences = [...page.matchAll(/^```([a-z]*)\n([\s\S]*?)^```$/gm)].map((m) => ({ lang: m[1]!, text: m[2]!, at: m.index }));
const commandLines = fences.filter((f) => f.lang === 'bash' || f.lang === 'sh').flatMap((f) => f.text.split('\n').filter(Boolean));
const inline = [...page.replace(/^```[\s\S]*?^```$/gm, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!);
const code = [...commandLines, ...inline];
// A part under a heading of the second level, by its number.
const parts = page.split(/^(?=## )/m);
const step = (n: number): string => parts.find((p) => p.startsWith(`## ${n}. `)) ?? '';

let root = '';
let pkg = '';
let packed = '';
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'answering-guide-')));
  for (const d of ['home', 'pack', 'unpacked']) mkdirSync(join(root, d));
  const { file } = packFrom(ROOT, join(root, 'pack'));
  const out = spawnSync('/usr/bin/tar', ['-xzf', file, '-C', join(root, 'unpacked')], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(out.stderr);
  pkg = join(root, 'unpacked/package');
  packed = file;
}, 180_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

const run = (command: string, args: string[]) => {
  const env = { PATH: process.env.PATH ?? '', HOME: join(root, 'home'), LC_ALL: 'C', WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' };
  const r = spawnSync(command, args, { cwd: ROOT, env, encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, out: r.stdout ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
};

// ---- what is real ----

// What a program said when asked for its forms or its help, kept so that it is started once. Only an answer that came is
// kept: a start that failed is tried again.
const kept = <T>(of: Map<string, T>, words: string, ask: () => { came: boolean; got: T }): T => {
  const had = of.get(words);
  if (had !== undefined) return had;
  const { came, got } = ask();
  if (came) of.set(words, got);
  return got;
};

// The command's own usage: one line a form.
const usage = new Map<string, string[]>();
const usageLines = (): string[] => kept(usage, '', () => {
  const got = run(process.execPath, ['mac/wideawake.ts', 'no-such-command']).all.split('\n').filter((l) => /^ {2}wideawake ([a-z]|\[)/.test(l));
  // The usage comes with exit 2, so it came when it has its lines.
  return { came: got.length > 0, got };
});

const helps = new Map<string, Set<string>>();
const helpOf = (words: string[]): Set<string> => kept(helps, words.join(' '), () => {
  const r = run(process.execPath, [join(ROOT, 'node_modules/wrangler/bin/wrangler.js'), ...words, '--help']);
  const got = new Set(r.all.match(/(?<![\w-])--[a-z][a-z0-9-]*/g) ?? []);
  return { came: r.status === 0 && got.size > 0, got };
});
const formOf = (words: string[], usage: string[]): string | undefined => {
  const [verb, sub] = words;
  const of = usage.filter((l) => l.includes(` wideawake ${verb} `) || l.endsWith(` wideawake ${verb}`));
  const subs = of.map((l) => l.trim().split(' ')[2]).filter((s): s is string => /^[a-z]/.test(s ?? ''));
  if (sub !== undefined && subs.includes(sub)) return of.find((l) => l.trim().split(' ')[2] === sub);
  return of.find((l) => !/^[a-z]/.test(l.trim().split(' ')[2] ?? '')) ?? (verb === 'selftest' ? of[0] : undefined);
};

// The options each program takes, by the line that calls it; null when the line calls no program known here.
const optionsOf = (line: string): Set<string> | null => {
  const flags = (text: string): Set<string> => new Set(text.match(/(?<![\w-])--[a-z][a-z0-9-]*/g) ?? []);
  const own = /(?<!\w)wideawake ([a-z-]+)(?: ([a-z-]+))?/.exec(line);
  if (/answer-keys-install/.test(line)) return flags([...read('mac/install/answer-keys-install').matchAll(/^ {4}(--[a-z-]+)\)/gm)].map((m) => m[1]!).join(' '));
  if (/wideawake-install/.test(line)) return flags(/^usage\(\) \{[\s\S]*?^\}/m.exec(read('mac/install/wideawake-install'))![0]);
  if (/h2-machine\.sh/.test(line)) return flags(read('deploy/h2-machine.sh'));
  if (/mac\/keychain-prompt/.test(line)) return flags(read('mac/keychain-prompt'));
  const tool = /\bwrangler ((?:[a-z0-9]+ )?[a-z]+)/.exec(line);
  if (tool) {
    const words = /^(deploy|login|logout) /.test(`${tool[1]} `) ? [tool[1]!.split(' ')[0]!] : tool[1]!.split(' ');
    return new Set([...helpOf(words), '--no-install', '--config']);
  }
  if (own) return new Set([...flags(formOf([own[1]!, own[2] ?? ''].filter(Boolean), usageLines()) ?? ''), '--no-install']);
  return null;
};

const SETTINGS = new Set([...read('site/src/settings.ts').matchAll(/\benv\.([A-Z][A-Z_]+)/g)].map((m) => m[1]!));

// The files whose words the page may quote.
const SAYING = [
  'mac/answers.ts', 'mac/answers-part.ts', 'mac/answer-keys.ts', 'mac/answer-key.ts', 'mac/wideawake.ts', 'mac/registry.ts',
  'mac/install/answer-keys-install', 'mac/install/wideawake-install', 'mac/keychain-prompt', 'mac/courier/courier',
  'adapters/records/project.ts', 'adapters/records/map.ts', 'site/public/app/view-register.js',
];
const REASONS = [...(RECEIPT_REASONS as readonly string[]), 'words missing', 'not as signed'];
const sourceLines = SAYING.flatMap((f) => read(f).split('\n').filter((l) => !/^\s*(\/\/|#)/.test(l)).map((l) => l.replace(/\\(['"`])/g, '$1')));

// What may stand before the first character of a text in the code: a quote, a backtick, a line end written as a
// backslash and n, or a place the program fills in.
const TEXT_STARTS = /(['"`]|\\n|\}|\$[A-Za-z_0-9]+(\[[^\]]*\])?)$/;

// A quoted message is found when its fixed pieces stand in order on one line of code, the first of them at the start
// of a text there. `<…>` and `…` on the page are the places the program fills in; a reason at the end of a line is one
// of the program's own.
function said(message: string, among: string[] = sourceLines): boolean {
  let m = message;
  const reason = REASONS.find((r) => m.endsWith(` ${r}`) && /^(refused|not-recorded) /.test(m));
  if (reason !== undefined) m = `${m.slice(0, -reason.length)}<reason>`;
  const fixed = m.split(/<[^<>]*>|…/).filter((p) => p !== '');
  if (fixed.join('').trim().length < 6) return false;
  const [first, ...rest] = fixed as [string, ...string[]];
  return among.some((line) => {
    let at = line.indexOf(first);
    while (at >= 0 && !TEXT_STARTS.test(line.slice(0, at))) at = line.indexOf(first, at + 1);
    if (at < 0) return false;
    let from = at + first.length;
    return rest.every((piece) => {
      const next = line.indexOf(piece, from);
      from = next + piece.length;
      return next >= 0;
    });
  });
}

// What the page quotes: the first cell of each table headed "It says", each line of a `text` block, and any code that
// begins as a refusal does.
const tableMessages = [...page.matchAll(/^\| It says \|[^\n]*\n\|[-|]+\|\n((?:\|[^\n]*\n)+)/gm)]
  .flatMap((m) => m[1]!.trim().split('\n'))
  .flatMap((row) => [...row.split('|')[1]!.matchAll(/`([^`]+)`/g)].map((m) => m[1]!));
const blockMessages = fences.filter((f) => f.lang === 'text').flatMap((f) => f.text.split('\n').filter((l) => l.trim() !== ''));
const looseMessages = inline.filter((c) => /^(refused|answer keys|no answer keys|not confirmed|not-recorded|no key|no pending key|not stored)\b/.test(c));
const messages = [...new Set([...tableMessages, ...blockMessages, ...looseMessages])];

// Which files say what is quoted under a heading of the page, by the heading's first words.
const WHO_SAYS: [string, string[]][] = [
  ['## 3.', ['mac/keychain-prompt']],
  ['## 4.', ['mac/install/wideawake-install']],
  ['## 6.', ['mac/answer-key.ts', 'mac/install/answer-keys-install']],
  ['## 8.', ['adapters/records/project.ts']],
  ['### On Wideawake', ['adapters/records/project.ts', 'adapters/records/map.ts']],
  ['### With records of your own', ['mac/wideawake.ts']],
  ['## 9.', ['adapters/records/project.ts']],
  ['### When `wideawake answers`', ['mac/answers.ts', 'mac/answers-part.ts', 'mac/answer-keys.ts', 'mac/wideawake.ts']],
  ['### When `answers landed`', ['mac/answers.ts']],
  ['## 12.', ['mac/install/answer-keys-install']],
];
const quotedIn = (text: string): string[] => {
  const tables = [...text.matchAll(/^\| It says \|[^\n]*\n\|[-|]+\|\n((?:\|[^\n]*\n)+)/gm)]
    .flatMap((m) => m[1]!.trim().split('\n'))
    .flatMap((row) => [...row.split('|')[1]!.matchAll(/`([^`]+)`/g)].map((m) => m[1]!));
  const blocks = [...text.matchAll(/^```text\n([\s\S]*?)^```$/gm)].flatMap((m) => m[1]!.split('\n').filter((l) => l.trim() !== ''));
  const loose = [...text.replace(/^```[\s\S]*?^```$/gm, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!)
    .filter((c) => /^(refused|answer keys|no answer keys|not confirmed|not-recorded|no key|no pending key|not stored)\b/.test(c));
  return [...tables, ...blocks, ...loose];
};

// Sentences of the guides, READMEs and change log that hold "proof" near a phone, and were read: each denies it or
// speaks of something else. Word for word.
const READ_AND_FINE: string[] = [];

// ---- the rows ----

describe('the checks of this file tell a made-up name from a real one', () => {
  it('a message of the code is found, and a made-up one is not', () => {
    expect(said('refused: this is not the key your phone made')).toBe(true);
    expect(said('answer keys refused: <path> is a link')).toBe(true);
    expect(said('refused <id> not as signed')).toBe(true);
    expect(said('refused: this key was not made by your phone')).toBe(false);
    expect(said('<path> <id>')).toBe(false);
    // A piece from the middle of a line of the code is not a message.
    expect(said('this is not the key your phone made')).toBe(false);
  });

  it('a form of the command and its options are found, and made-up ones are not', () => {
    expect(formOf(['answers', 'landed'], usageLines())).toContain('wideawake answers landed <commit>');
    expect(formOf(['no-such'], usageLines())).toBeUndefined();
    expect([...optionsOf('sudo /x/mac/install/answer-keys-install --end')!].sort()).toEqual(['--as-is', '--end', '--prefix', '--project', '--sessions-user', '--zone']);
    expect(optionsOf('npx --no-install wideawake answers landed x y')!.has('--repo')).toBe(false);
    expect(optionsOf('some-program --yes')).toBeNull();
  });
});

describe('what the page says first, and what no page says', () => {
  it('says near its top that the signature is safe, and the program and the landing are not yet', () => {
    const top = (parts[0] ?? '').replace(/\s+/g, ' ');
    expect(top).toContain('The signature is safe.');
    expect(top).toContain('The program that reads it and the landing that uses it are not yet.');
  });

  it('no page, README or change log calls a phone answer proof', () => {
    expect(page).not.toBe('');
    const read_ = [...readdirSync(join(ROOT, 'docs/guide')).filter((f) => f.endsWith('.md')).map((f) => `docs/guide/${f}`), 'README.md', 'package/README.md', 'CHANGELOG.md'];
    // Every sentence with one of these words beside a phone, a tap or a signature, unless it was read and stands below.
    const calls = read_.flatMap((f) =>
      read(f).replace(/\s+/g, ' ').split(/(?<=[.!?])\s|\|/)
        .filter((s) => /\b(proof|proves?|proven)\b/i.test(s) && /\b(phone|taps?|tapped|signatures?|signed answers?)\b/i.test(s))
        .map((s) => s.trim())
        .filter((s) => !READ_AND_FINE.includes(s)));
    expect(calls).toEqual([]);
  });

  it('says that nobody has walked steps 2 to 7 for real', () => {
    expect(flat).toContain('Nobody has walked steps 2 to 7 for real.');
  });
});

describe('the steps and their marks', () => {
  it('has twelve steps in order', () => {
    expect([...page.matchAll(/^## (\d+)\. /gm)].map((m) => Number(m[1]))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('marks each step on the account or in the admin login', () => {
    for (const n of [2, 3, 5, 7]) expect(step(n).split('\n')[0], `step ${n}`).toContain('**[account]**');
    for (const n of [4, 6]) expect(step(n).split('\n')[0], `step ${n}`).toContain('**[admin]**');
  });

  it('no line that acts on the account or runs as the administrator stands unmarked', () => {
    const account = /wrangler (?:login|logout|d1|secret|deploy(?! --dry-run))|wideawake push|Zero Trust|and deploy\b/;
    const admin = /\bsudo\b|answer-keys-install|~\/wideawake-install/;
    const bare: string[] = [];
    let head = '';
    for (const line of page.split('\n')) {
      if (line.startsWith('## ')) head = line;
      for (const [acts, mark] of [[account, '**[account]**'], [admin, '**[admin]**']] as const) {
        if (acts.test(line) && !head.includes(mark) && !line.includes(mark)) bare.push(line);
      }
    }
    expect(page).not.toBe('');
    expect(bare).toEqual([]);
  });
});

describe('the installer', () => {
  // A command in a sentence counts as one in a block does.
  const sudo = [...commandLines.filter((l) => /\bsudo\b/.test(l)), ...inline.filter((c) => c.startsWith('sudo '))];
  // The one other thing done as root: the folder for a copy when a home folder is on another disk.
  const makesTheFolder = /^sudo \/usr\/bin\/install -d -o <[^<>]+> -m 755 \/Library\/wideawake-release$/;

  it('is run with sudo by its own path, never from node_modules, with all it needs', () => {
    expect(sudo.length).toBeGreaterThan(1);
    for (const line of sudo.filter((l) => !makesTheFolder.test(l))) {
      expect(line).toMatch(/^sudo (\/bin\/zsh -f )?(\/|~\/|<)\S*mac\/install\/answer-keys-install /);
      expect(line).not.toContain('node_modules');
      for (const option of ['--project', '--zone', '--sessions-user']) expect(line).toContain(` ${option} `);
    }
    expect(sudo.some((l) => l.endsWith(' --end'))).toBe(true);
  });

  it('says at the step where it must never be run from, and that the code is typed from the phone', () => {
    const at = step(6).replace(/\s+/g, ' ');
    expect(at).toContain('the unpacked release file or a clean checkout');
    expect(at).toContain('Never from a folder that a session works in, and never from `node_modules`.');
    expect(at).toContain('Type the code from the phone.');
    expect(at).toContain("Never read it off the Mac's screen.");
  });

  it('the questions the page shows are the ones it asks', () => {
    const source = read('mac/install/answer-keys-install');
    for (const name of ['Q_CODE', 'Q_KEY']) {
      const question = new RegExp(`^readonly ${name}='(.*)'$`, 'm').exec(source)![1]!;
      expect(page).toContain(question);
    }
  });
});

describe('what the page names', () => {
  it('every command is one the command has', () => {
    const named = code.flatMap((c) => [...c.matchAll(/(?<![\w./~-])wideawake ([a-z][a-z-]*)(?: ([a-z][a-z-]*))?/g)].map((m) => [m[1]!, m[2] ?? ''].filter(Boolean)));
    const usage = usageLines();
    expect(named.length).toBeGreaterThan(5);
    expect(named.filter((words) => formOf(words, usage) === undefined)).toEqual([]);
    for (const sub of ['answer-key', 'answers landed', 'answers refuse']) expect(named.map((w) => w.join(' '))).toContain(sub);
  });

  it('every option is one its program takes', () => {
    const wrong = commandLines.flatMap((line) => {
      const flags = line.match(/(?<![\w-])--[a-z][a-z0-9-]*/g) ?? [];
      if (flags.length === 0) return [];
      const real = optionsOf(line);
      return flags.filter((f) => real === null || !real.has(f)).map((f) => `${f} in: ${line}`);
    });
    expect(commandLines.length).toBeGreaterThan(5);
    expect(wrong).toEqual([]);
    const any = new Set([...commandLines.flatMap((l) => [...(optionsOf(l) ?? [])]), ...usageLines().join(' ').match(/--[a-z-]+/g)!]);
    expect(inline.filter((c) => /^--[a-z]/.test(c)).filter((c) => !any.has(c.split(' ')[0]!))).toEqual([]);
  }, 120_000);

  it('no command lets npx fetch a package by name', () => {
    const calls = [...page.matchAll(/\bnpx (\S+)/g)].map((m) => m[1]!);
    expect(calls.length).toBeGreaterThan(3);
    expect(calls.filter((c) => c !== '--no-install')).toEqual([]);
  });

  it('every setting is one the site reads, and the ones answering needs are all there', () => {
    const named = new Set(code.flatMap((c) => [...c.matchAll(/(?<![\w$<-])([A-Z]{3,}(?:_[A-Z0-9]+)*)(?![\w>-])/g)].map((m) => m[1]!)));
    // Names that look like a setting and are none.
    for (const other of ['TMPDIR', 'HOME', 'AUD', 'TEAM_DOMAIN']) named.delete(other);
    expect([...named].filter((n) => !SETTINGS.has(n))).toEqual([]);
    for (const name of ['MAC_ROUTES', 'MAC_KEY_ID', 'ACCESS_AUD_MAC', 'SITE_HOST', 'REGISTRATION', 'ANSWERS', 'ANSWER_KEY']) expect([...named]).toContain(name);
  });

  it('the settings of the deploy file, with the two secrets, switch on what each step says', async () => {
    // The lines of a step's `toml` blocks, each NAME = "value".
    const vars = (n: number): Record<string, string> => Object.fromEntries(
      [...step(n).matchAll(/^```toml\n([\s\S]*?)^```$/gm)]
        .flatMap((b) => [...b[1]!.matchAll(/^([A-Z][A-Z_]+) = "([^"]*)"$/gm)])
        .map((m) => [m[1]!, m[2] === '' ? 'f'.repeat(64) : m[2]!]));
    const registering = vars(5);
    const answering = vars(7);
    expect(registering).toMatchObject({ MAC_ROUTES: 'on', REGISTRATION: 'on' });
    expect(answering).toMatchObject({ MAC_ROUTES: 'on', ANSWERS: 'on' });
    // No setting is given by a deploy line, which a later plain deploy would drop.
    expect(commandLines.filter((l) => /--var\b/.test(l))).toEqual([]);
    expect(flat).toContain('With `REGISTRATION` and `ANSWERS` both `on`, the site does neither.');
    const spki = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' });
    const sha = async (b: Uint8Array) => createHash('sha256').update(b).digest();
    const key = JSON.stringify([{ fingerprint: await fingerprint(spki, sha), spki: spki.toString('base64url'), from: '2026-01-01', until: null }]);
    const base = { PROJECT: 'shop', MAC_KEY_ID: `${'0'.repeat(32)}.access`, ANSWER_KEY: key };
    const first = await readSettingsChecked({ ...base, ...registering }, sha);
    expect(first).toMatchObject({ registration: true, answers: null });
    expect(first.mac).not.toBeNull();
    const second = await readSettingsChecked({ ...base, ...answering }, sha);
    expect(second.registration).toBe(false);
    expect(second.answers).not.toBeNull();
    expect(second.mac).not.toBeNull();
    const both = await readSettingsChecked({ ...base, ...answering, REGISTRATION: 'on' }, sha);
    expect(both).toMatchObject({ registration: false, answers: null });
  });

  it('the line of step 7 takes the last key of the list, in a form the site reads', async () => {
    const line = step(7).split('\n').find((l) => l.startsWith("printf '[%s]'"))!;
    const [before, after] = line.split(' | npx ');
    expect(after).toContain('secret put ANSWER_KEY ');
    const list = '/Library/Wideawake/shop/answer-keys.json';
    expect(before).toContain(list);
    // The form write_list gives the list: a bracket, one entry a line, a bracket.
    const writer = /^write_list\(\) \{[\s\S]*?^\}/m.exec(read('mac/install/answer-keys-install'))![0];
    for (const part of ["text=$'[\\n'", "text+=$',\\n'", "text+=$'\\n]\\n'"]) expect(writer).toContain(part);
    const sha = async (b: Uint8Array) => createHash('sha256').update(b).digest();
    const made = async (from: string, until: string | null) => {
      const spki = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' });
      return JSON.stringify({ fingerprint: await fingerprint(spki, sha), spki: spki.toString('base64url'), from, until });
    };
    const old = await made('2026-01-01', '2026-02-01');
    const now = await made('2026-02-01', null);
    for (const entries of [[now], [old, now]]) {
      const at = join(root, 'answer-keys.json');
      writeFileSync(at, `[\n${entries.join(',\n')}\n]\n`);
      const got = run('/bin/zsh', ['-f', '-c', before!.replace(list, at)]);
      expect(got).toMatchObject({ status: 0, out: `[${now}]` });
      const settings = await readSettingsChecked({ PROJECT: 'shop', SITE_HOST: 'dash.shop.example', ANSWERS: 'on', ANSWER_KEY: got.out }, sha);
      expect(settings.answers).not.toBeNull();
    }
  });

  it("the three files of deploy/mac/ are taken by the programs that read them", () => {
    expect([...files.keys()].filter((f) => f.startsWith('deploy/mac/')).sort()).toEqual(['deploy/mac/courier.plist', 'deploy/mac/settings', 'deploy/mac/wake.plist']);
    const settings = files.get('deploy/mac/settings')!;
    const at = join(root, 'settings');
    writeFileSync(at, settings, { mode: 0o644 });
    expect(run('/bin/zsh', ['-f', 'mac/courier/courier', '--check-settings', at])).toMatchObject({ status: 0, all: 'ok\n' });
    expect(settingsHost(settings)).toBe('dash.shop.example');
    const base = /^base=(.+)$/m.exec(settings)![1]!;
    expect(base.endsWith('/wideawake/shop')).toBe(true);
    for (const job of ['courier', 'wake']) {
      const text = files.get(`deploy/mac/${job}.plist`)!;
      const plist = join(root, `${job}.plist`);
      writeFileSync(plist, text);
      expect(run('/usr/bin/plutil', ['-lint', plist]).status).toBe(0);
      expect(text).toContain(`<string>local.wideawake.${job}</string>`);
      expect(text).toContain(`<string>/usr/local/libexec/wideawake/${job}</string>`);
    }
    expect(files.get('deploy/mac/wake.plist')).toContain(`<string>${base}/spool/flag</string>`);
  });

  it('every entry of the package it names is one the package offers', () => {
    const { exports } = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')) as { exports: Record<string, string> };
    const cut = page.split('wideawake/');
    const entry = (after: string): string | undefined => /^(records|answers|adapter|contract|certificate|proof|guard-client|testing)\b(?!\/)/.exec(after)?.[1];
    const named = [...new Set(cut.slice(1).flatMap((after, i) => (/[\w/.]$/.test(cut[i]!) ? [] : (entry(after) ?? []))))];
    expect(named).toContain('records');
    expect(named.filter((n) => !(`./${n}` in exports))).toEqual([]);
  });

  it('the records adapter and the part of your own have the names the page gives', () => {
    expect(read('adapters/records/project.ts')).toMatch(/^export function recordsAdapter\(of: \{ id: string; timeZone: string; defaultRepo\?: string \}\)/m);
    expect(page).toContain("import { recordsAdapter } from 'wideawake/records';");
    expect(page).toContain('export const { timeZone, build, answers, defaultRepo } = recordsAdapter(');
    // The keeper does not start without it, and `answers` does not know where to read.
    expect(page).toMatch(/^  defaultRepo: join\(import\.meta\.dirname, '\.\.', '\.\.'\),$/m);
    const type = /^export interface AnswersPart \{\n([\s\S]*?)^\}/m.exec(read('mac/registry.ts'))![1]!;
    for (const name of [...type.matchAll(/^ {2}(\w+)\??\(/gm)].map((m) => m[1]!)) expect(page).toContain(`\`${name}\``);
  });

  it('every file it names is there, and every one under node_modules is in the package', () => {
    const inPackage = [...page.matchAll(/node_modules\/wideawake\/([\w./-]*\w)/g)].map((m) => m[1]!);
    const ours = code.flatMap((c) => [...c.matchAll(/(?<![\w-]|deploy\/)(?:mac|site)\/[\w./-]*\w/g)].map((m) => m[0]));
    expect(inPackage.length).toBeGreaterThan(0);
    expect(ours.length).toBeGreaterThan(2);
    expect([...inPackage, ...ours].filter((f) => !existsSync(join(pkg, f)))).toEqual([]);
  });

  it('every message it quotes is one the code says', () => {
    expect(tableMessages.length).toBeGreaterThan(10);
    expect(messages.filter((m) => !said(m))).toEqual([]);
  });

  it('each quoted message is said by the command under whose heading it stands', () => {
    const wrong = page.split(/^(?=###? )/m).flatMap((section) => {
      const quoted = quotedIn(section);
      if (quoted.length === 0) return [];
      const head = section.split('\n')[0]!;
      const files = WHO_SAYS.find(([start]) => head.startsWith(start))?.[1] ?? [];
      const among = files.flatMap((f) => read(f).split('\n').filter((l) => !/^\s*(\/\/|#)/.test(l)).map((l) => l.replace(/\\(['"`])/g, '$1')));
      return quoted.filter((m) => !said(m, among)).map((m) => `${m} under ${head}`);
    });
    expect(page).not.toBe('');
    expect(wrong).toEqual([]);
  });

  it('the values of the logs it names are ones the courier and the wake write', () => {
    const variable: Record<string, string> = { key: 'KEY_LOG', display: 'DISPLAY_LOG', waiting: 'WAITING_LOG', pending: 'PENDING_LOG', wake: 'WAKE', lead: 'LEAD_LOG', sent: 'SENT_LOG' };
    const jobs = `${read('mac/courier/courier')}\n${read('mac/courier/wake')}`;
    const named = inline.flatMap((c) => [...c.matchAll(/^(uid|key|display|waiting|pending|wake|lead|sent)=(\S*)$/g)].map((m) => [m[1]!, m[2]!] as const));
    const written = ([name, value]: readonly [string, string]): boolean => {
      if (!new RegExp(` ${name}=\\$`).test(jobs)) return false;
      if (value === '') return true;
      const status = /^(\w+):\d{3}$/.exec(value);
      return jobs.includes(status ? `${variable[name]}=${status[1]}:$CODE` : `${variable[name]}=${value}`);
    };
    expect(named.map((n) => n.join('='))).toEqual(expect.arrayContaining(['display=sent', 'display=status:403', 'sent=delivered']));
    expect(named.filter((n) => !written(n))).toEqual([]);
  });

  it('gives one time zone, in every place that takes one', () => {
    const zones = [
      /timeZone: '([^']+)'/.exec(page)?.[1],
      /^export const timeZone = '([^']+)';$/m.exec(page)?.[1],
      /^DAY_TIME_ZONE = "([^"]+)"$/m.exec(step(3))?.[1],
      /^zone=(.+)$/m.exec(files.get('deploy/mac/settings') ?? '')?.[1],
      ...[step(6), step(12)].map((s) => /^sudo .*answer-keys-install .*--zone (\S+)/m.exec(s)?.[1]),
      ...commandLines.flatMap((l) => [...l.matchAll(/--zone (\S+)/g)].map((m) => m[1]!)),
      // For an adapter of your own, changed where the site's zone is.
      /`timeZone = '([^'`]+)'`/.exec(step(3))?.[1],
    ];
    expect(zones).not.toContain(undefined);
    expect(new Set(zones).size).toBe(1);
  });

  it('has the three files of your own copied, read and compared between the hashes and the install', () => {
    const lines = step(4).split('\n');
    const at = (test: RegExp) => lines.findIndex((l) => test.test(l));
    const order = [
      at(/wideawake-install --hash-only /),
      at(/^cp .*deploy\/mac\/settings .*deploy\/mac\/courier\.plist .*deploy\/mac\/wake\.plist ~\/wideawake-three$/),
      at(/^cat -v ~\/wideawake-three\//),
      at(/^\/usr\/bin\/shasum -a 256 ~\/wideawake-three\//),
      at(/wideawake-install \/Users\/owner\/dashboard <hash>$/),
    ];
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(commandLines.filter((l) => l.includes('--hash-only'))).toHaveLength(1);
  });

  it('compares the three copies in the order the installer prints lines 4 to 6', () => {
    const names = /^readonly -a NAMES=\((.*)\)$/m.exec(read('mac/install/wideawake-install'))![1]!.split(' ').map((n) => n.replace('$LABEL.', ''));
    const line = step(4).split('\n').find((l) => l.startsWith('/usr/bin/shasum -a 256 ~/wideawake-three/'))!;
    expect([...line.matchAll(/~\/wideawake-three\/(\S+)/g)].map((m) => m[1]!)).toEqual(names.slice(3));
  });

  it('says, where the settings lines are given, that every other line stays', () => {
    for (const n of [5, 7]) {
      const text = step(n).replace(/\s+/g, ' ');
      expect(text).toContain('Add or change these five lines.');
      expect(text).toContain('Leave every other line under `[vars]` as it is.');
    }
  });

  it('looks for the key list in a command of its own before the line that gives it to the site', () => {
    const lines = step(7).split('\n');
    const look = lines.indexOf('ls -l /Library/Wideawake/shop/answer-keys.json');
    expect(look).toBeGreaterThanOrEqual(0);
    expect(lines.findIndex((l) => l.startsWith("printf '[%s]'"))).toBeGreaterThan(look);
    // A block of its own: the line that stops stands alone.
    expect(step(7)).toContain('```bash\nls -l /Library/Wideawake/shop/answer-keys.json\n```');
  });

  it('commits the three files of deploy/mac/ where they are written', () => {
    const lines = step(4).split('\n');
    const add = lines.indexOf('git add deploy/mac/settings deploy/mac/courier.plist deploy/mac/wake.plist');
    expect(add).toBeGreaterThanOrEqual(0);
    expect(lines.findIndex((l) => l.startsWith('git commit '))).toBeGreaterThan(add);
  });

  it('says the look in full at the first step that runs the deploy tool, with the packages put back first', () => {
    expect(page.split('**The look before a deploy.**')).toHaveLength(2);
    const at = step(2);
    expect(at).toContain('**The look before a deploy.**');
    expect(at).toMatch(/^npm ci$/m);
    expect(at.search(/^npm ci$/m)).toBeLessThan(at.search(/^npx --no-install wrangler /m));
  });

  it('says the smaller things a reviewer asked for', () => {
    expect(flat).toContain('Give `by` the text `session` for a question whose answer lets something larger go ahead');
    expect(step(7).replace(/\s+/g, ' ')).toContain('run step 7 right after step 6');
    const nine = step(9).split('With records of your own there is no')[1] ?? '';
    expect(nine).toContain('`git branch --show-current`');
    expect(nine.indexOf('`git diff work.json`')).toBeGreaterThan(-1);
    expect(nine.indexOf('`git diff work.json`')).toBeLessThan(nine.indexOf('git commit -F'));
    expect((parts[0] ?? '').replace(/\s+/g, ' ')).toContain('with your own, after it');
  });

  it('gives every table row as many cells as its head', () => {
    const tables = [...page.matchAll(/(?:^\|.*\n)+/gm)].map((m) => m[0].trimEnd().split('\n'));
    const cells = (row: string) => row.split(/(?<!\\)\|/).length;
    expect(tables.length).toBeGreaterThan(5);
    expect(tables.flatMap(([head, ...rows]) => rows.filter((r) => cells(r) !== cells(head!)))).toEqual([]);
  });

  it('signs the deploy tool out straight after a deploy, and after every sign-in within its step', () => {
    commandLines.forEach((line, i) => {
      if (/ wrangler deploy(?! --dry-run)/.test(line)) expect(commandLines[i + 1]).toBe('npx --no-install wrangler logout');
    });
    const left = parts.filter((p) => p.lastIndexOf('wrangler login') > p.lastIndexOf('wrangler logout')).map((p) => p.split('\n')[0]);
    expect(page).toContain('wrangler login');
    expect(left).toEqual([]);
  });

  it('has the look before every deploy, and signs the deploy tool out after it', () => {
    const deploy = /^npx --no-install wrangler deploy(?! --dry-run)/m;
    const withDeploy = [3, 5, 7].map(step);
    expect(parts.filter((p) => deploy.test(p))).toEqual(withDeploy);
    for (const s of withDeploy) {
      expect(s.slice(0, s.search(deploy))).toMatch(/look before a deploy/i);
      const tool = s.split('\n').filter((l) => /^npx --no-install wrangler /.test(l));
      expect(tool.at(-1)).toBe('npx --no-install wrangler logout');
    }
    // Step 12 deploys by step 7's line: the same two things are said there.
    expect(step(12)).toMatch(/look before a deploy/i);
    expect(step(12)).toContain('wrangler logout');
  });

  it('every link leads to a file', () => {
    const targets = [...page.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!).filter((t) => !/^[a-z]+:/.test(t) && !t.startsWith('#'));
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.filter((t) => !existsSync(resolve(dirname(PAGE), t.split('#')[0]!)))).toEqual([]);
  });
});

// The page's adapter for records of your own, put into the project that the dashboard guide writes out.
describe('the worked part of step 8', () => {
  const own = fences.find((f) => f.lang === 'ts' && f.text.includes("export const answers: Adapter['answers'] = {"))?.text ?? '';
  let dir = '';
  let base = '';
  const BUILT = '2026-12-22T12:00:00Z';
  const env = (date: string) => ({
    PATH: process.env.PATH ?? '', HOME: join(root, 'home'), LC_ALL: 'C', GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date,
    npm_config_cache: join(root, 'npm-cache'), npm_config_userconfig: join(root, 'no-npmrc'), npm_config_globalconfig: join(root, 'no-global-npmrc'),
    npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false',
  });
  const at = (command: string, args: string[], date = BUILT) => {
    const r = spawnSync(command, args, { cwd: dir, env: env(date), encoding: 'utf8', timeout: 120_000 });
    return { status: r.status, out: r.stdout ?? '', all: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  const commit = (): string => {
    const tracked = ['.gitignore', 'package.json', 'package-lock.json', 'tsconfig.json', 'work.json', 'adapters/shop/index.ts', 'deploy/wrangler.toml'];
    at('git', ['add', '--', ...tracked.filter((f) => existsSync(join(dir, f)))]);
    at('git', ['commit', '-q', '-m', 'records']);
    return at('git', ['rev-parse', 'refs/heads/main']).out.trim();
  };
  const fresh = () => expect(at('git', ['reset', '-q', '--hard', base]).status).toBe(0);
  type Work = { areas: { waitsOn: string }[]; questions: { id: string; area: string; question: string; answer?: string }[] };
  const edit = (change: (work: Work) => void): string => {
    const path = join(dir, 'work.json');
    const work = JSON.parse(readFileSync(path, 'utf8')) as Work;
    change(work);
    writeFileSync(path, `${JSON.stringify(work, null, 2)}\n`);
    return commit();
  };
  type Entry = { item: string; fields: { name: string; text: string }[]; place: string };
  const entryAt = (sha: string) => ask<Entry | null>(`answers.entryAt({ repo, commit: '${sha}', item: 'q-1' })`);
  const recorded = (sha: string, text: string, entry: Entry | null) =>
    ask<boolean>(`answers.recorded({ repo, commit: '${sha}', answer: { item: 'q-1', text: '${text}', day: '2026-12-23' }, entry: ${JSON.stringify(entry)} })`);
  type Built = { items: { id: string; fields: { name: string; text: string }[] }[] };
  const build = (): Built => {
    expect(at('npx', ['--no-install', 'wideawake', 'build'])).toMatchObject({ status: 0 });
    return JSON.parse(readFileSync(join(root, 'home/wideawake/shop/spool/display.json'), 'utf8')) as Built;
  };
  // What a script of ours gets from the adapter, run in the project as the Mac runs it.
  const ask = <T>(body: string): T => {
    const script = `import { answers } from './adapters/shop/index.ts';\nconst repo = process.cwd();\nconsole.log(JSON.stringify(${body}));`;
    const r = at(process.execPath, ['--input-type=module', '-e', script]);
    expect(r.status, r.all).toBe(0);
    return JSON.parse(r.out) as T;
  };

  beforeAll(() => {
    dir = join(root, 'shop');
    mkdirSync(dir);
    const given = [...read('docs/guide/dashboard.md').matchAll(/^\*\*`([^`\n]+)`\*\*\n+```[a-z]*\n([\s\S]*?)^```$/gm)];
    for (const [, name, text] of given) {
      mkdirSync(dirname(join(dir, name!)), { recursive: true });
      writeFileSync(join(dir, name!), name === 'adapters/shop/index.ts' ? own : text!);
    }
    at('git', ['init', '-q', '-b', 'main']);
    at('git', ['config', 'user.name', 't']);
    at('git', ['config', 'user.email', 't@example.invalid']);
    commit();
    const installed = at('npm', ['install', '--offline', '--ignore-scripts', packed]);
    if (installed.status !== 0) throw new Error(installed.all);
    for (const name of ['typescript', '@types/node', 'undici-types']) {
      if (!existsSync(join(ROOT, 'node_modules', name))) continue;
      mkdirSync(dirname(join(dir, 'node_modules', name)), { recursive: true });
      symlinkSync(join(ROOT, 'node_modules', name), join(dir, 'node_modules', name));
    }
    base = commit();
  }, 180_000);

  it('passes the type check, offers the question for a tap, and reads it back as the page says', () => {
    fresh();
    expect(own).not.toBe('');
    expect(at(process.execPath, [join(ROOT, 'node_modules/typescript/bin/tsc')])).toMatchObject({ status: 0, all: '' });
    const item = build().items.find((i) => i.id === 'q-1')!;
    expect(item.fields.find((f) => f.name === 'by')!.text).toBe('tap');
    const entry = entryAt(base);
    expect(entry).toEqual({ item: 'q-1', fields: item.fields, place: 'counter' });

    // The lead writes the words of wordsFor into the question, and commits.
    const given = `{ item: 'q-1', text: 'Green', day: '2026-12-23' }`;
    const words = ask<{ answer: string; before: string[] }>(`answers.wordsFor({ repo, commit: '${base}', answer: ${given} })`);
    const landed = edit((w) => { w.questions[0]!.answer = words.answer; });
    expect(landed).not.toBe(base);

    expect(entryAt(landed)).toBeNull();
    expect(build().items.map((i) => i.id)).not.toContain('q-1');
    expect(recorded(landed, 'Green', entry)).toBe(true);
    expect(recorded(landed, 'Blue', entry)).toBe(false);
  }, 180_000);

  it('takes an id that stands twice for none, the answered one counted, and the build says which', () => {
    fresh();
    const entry = entryAt(base);
    const twice = edit((w) => { w.questions.push({ ...w.questions[0]!, answer: '2026-12-20: Green' }); });
    expect(entryAt(twice)).toBeNull();
    const r = at('npx', ['--no-install', 'wideawake', 'build']);
    expect(r.status).not.toBe(0);
    expect(r.all).toContain('more than one question in work.json has the id q-1');
    // Nor is an answer that stands in such a file recorded.
    fresh();
    const doubled = edit((w) => { w.questions[0]!.answer = '2026-12-23: Green'; w.questions.push({ ...w.questions[0]! }); });
    expect(recorded(doubled, 'Green', entry)).toBe(false);
  }, 180_000);

  it('notices a question changed in the landing, and any other change in work.json', () => {
    fresh();
    const entry = entryAt(base);
    const reworded = edit((w) => { w.questions[0]!.question = 'Which colour for the shed?'; w.questions[0]!.answer = '2026-12-23: Green'; });
    expect(recorded(reworded, 'Green', entry)).toBe(false);
    const rests = (sha: string) => ask<string[]>(`answers.restsOn({ repo, parent: '${base}', commit: '${sha}', items: ['q-1'] })`);
    fresh();
    expect(rests(edit((w) => { w.questions[0]!.answer = '2026-12-23: Green'; }))).toEqual([]);
    fresh();
    expect(rests(edit((w) => { w.questions[0]!.answer = '2026-12-23: Green'; w.areas[0]!.waitsOn = 'Nothing'; }))).toEqual(['another change in work.json']);
    // The landed question itself, moved to another area in the same commit.
    fresh();
    expect(rests(edit((w) => { w.questions[0]!.answer = '2026-12-23: Green'; w.questions[0]!.area = 'yard'; }))).toEqual(['another change in work.json']);
  }, 180_000);

  const ours = (path: string) => pathToFileURL(join(ROOT, path)).href;
  const script = <T>(text: string): T => {
    const r = at(process.execPath, ['--input-type=module', '-e', text]);
    expect(r.status, r.all).toBe(0);
    return JSON.parse(r.out) as T;
  };
  // Made-up signed answers to these questions as they stood at a commit, with the made-up key that signed them, in a
  // spool of their own. The answers' ids, in the questions' order.
  const signed = (spool: string, items: string[], sha: string): string[] => {
    mkdirSync(spool);
    const asked = items.map((item) => ({ item, fields: ask<Entry>(`answers.entryAt({ repo, commit: '${sha}', item: '${item}' })`).fields }));
    return script<string[]>(`
      import { writeFileSync } from 'node:fs';
      import { madeUpAnswers } from '${ours('package/made-up-answers.ts')}';
      import { base64urlEncode, fingerprint } from '${ours('format/contract.js')}';
      import { nodeSha256 } from '${ours('heavy/test-assertion.ts')}';
      const answers = [], sessions = [];
      let passkey;
      for (const { item, fields } of ${JSON.stringify(asked)}) {
        const got = await madeUpAnswers({ project: 'shop', item, fields, passkey, builtFrom: '${sha}', text: 'Green', day: '2026-12-23', from: '2026-12-23T10:00:00Z' });
        passkey = got.passkey;
        answers.push(...got.answers);
        sessions.push(...got.sessions);
      }
      const key = { fingerprint: await fingerprint(passkey.spki, nodeSha256), spki: base64urlEncode(passkey.spki), from: '2026-01-01', until: null };
      writeFileSync(${JSON.stringify(join(spool, 'answers.json'))}, JSON.stringify({ answers, sessions }));
      writeFileSync(${JSON.stringify(join(spool, 'key.json'))}, JSON.stringify([key]));
      console.log(JSON.stringify(answers.map((a) => a.id)));`);
  };
  const command = (spool: string, args: string[]) => script<{ code: number; out: string; err: string }>(`
    import { readFileSync } from 'node:fs';
    import { answers } from './adapters/shop/index.ts';
    import { partCommand } from '${ours('mac/answers-part.ts')}';
    const keys = JSON.parse(readFileSync(${JSON.stringify(join(spool, 'key.json'))}, 'utf8'));
    const run = partCommand(answers, { project: 'shop', timeZone: 'Europe/Paris', defaultRepo: process.cwd(), host: () => 'dash.example.test' }, async () => ({ keys }));
    let out = '', err = '';
    const code = await run(${JSON.stringify(args)}, { spool: ${JSON.stringify(spool)}, out: (s) => { out += s; }, err: (s) => { err += s; } });
    console.log(JSON.stringify({ code, out, err }));`);
  // The command's run, without the first line, which only says that the day was given.
  const printedBy = (spool: string): string[] => {
    const ran = command(spool, ['--now', '2026-12-23T12:00:00Z']);
    expect(ran).toMatchObject({ code: 0, err: '' });
    return ran.out.trimEnd().split('\n').slice(1);
  };
  // As the page has it: the words into work.json, and one commit on main with the printed lines.
  const landedWith = (spool: string, printed: string[]): string => {
    const path = join(dir, 'work.json');
    const work = JSON.parse(readFileSync(path, 'utf8')) as Work;
    for (const [i, line] of printed.entries()) {
      const item = /^pass \S+ (\S+)$/.exec(line)?.[1];
      if (item !== undefined) work.questions.find((q) => q.id === item)!.answer = printed[i + 1]!.replace('  Answer: ', '');
    }
    writeFileSync(path, `${JSON.stringify(work, null, 2)}\n`);
    const message = join(spool, 'message');
    writeFileSync(message, `The colours\n\n${printed.slice(printed.indexOf('lines:') + 1).join('\n')}\n`);
    expect(at('git', ['commit', '-q', '-F', message, '--', 'work.json'], '2026-12-23T12:00:00Z').status).toBe(0);
    return at('git', ['rev-parse', 'refs/heads/main']).out.trim();
  };

  it('runs the printed lines through git commit -F, and answers landed takes them, printed as the page shows', () => {
    fresh();
    const spool = join(root, 'spool');
    const [id] = signed(spool, ['q-1'], base);
    const printed = printedBy(spool);
    expect(printed[0]).toBe(`pass ${id} q-1`);

    // The page's printout is this one, with other ids and days, and the long ends left out.
    const shown = (fences.find((f) => f.lang === '' && /^pass /m.test(f.text))?.text ?? '').trimEnd().split('\n');
    const plain = (line: string) => line.replace(/\b[0-9A-HJKMNP-TV-Z]{26}\b/g, 'ID').replace(/\d{4}-\d{2}-\d{2}/g, 'DAY');
    expect(shown.length).toBe(printed.length);
    for (const [i, line] of shown.entries()) {
      if (line.endsWith(' …')) expect(plain(printed[i]!).startsWith(plain(line.slice(0, -1))), line).toBe(true);
      else expect(plain(printed[i]!)).toBe(plain(line));
    }
    const shownId = shown[0]!.split(' ')[1]!;
    expect(shownId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(shown.at(-1)).toContain(` ${shownId} `);

    const sha = landedWith(spool, printed);
    expect(command(spool, ['landed', sha, id!])).toEqual({ code: 0, out: '', err: '' });
  }, 180_000);

  it('takes two answers landed in one commit', () => {
    fresh();
    const two = edit((w) => { w.questions.push({ ...w.questions[0]!, id: 'q-2', question: 'Which colour for the door?' }); });
    const spool = join(root, 'spool-two');
    const ids = signed(spool, ['q-1', 'q-2'], two);
    const printed = printedBy(spool);
    expect(printed.filter((l) => l.startsWith('pass ')).length).toBe(2);
    const sha = landedWith(spool, printed);
    expect(command(spool, ['landed', sha, ...ids])).toEqual({ code: 0, out: '', err: '' });
  }, 180_000);

  // The names `ls -A . deploy` shows in the project, one list for each of the two folders.
  const listed = (): string[][] => {
    const line = commandLines.find((l) => l === 'ls -A . deploy') ?? 'false';
    const r = at('/bin/sh', ['-c', line]);
    expect(r.status, r.all).toBe(0);
    return r.out.trim().split('\n\n').map((part) => part.split('\n').slice(1));
  };
  const look = () => step(2).replace(/\s+/g, ' ');

  it('names, as what may be there, what the project of the two guides holds', () => {
    fresh();
    for (const [name, text] of files) {
      if (!name.startsWith('deploy/mac/')) continue;
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), text);
    }
    build();
    // The deploy tool itself, with the dashboard guide's dry run: it leaves a folder beside its configuration file.
    const line = 'npx --no-install wrangler deploy --dry-run --config deploy/wrangler.toml';
    expect(read('docs/guide/dashboard.md')).toContain(`\n${line}\n`);
    const tool = spawnSync(process.execPath, [join(ROOT, 'node_modules/wrangler/bin/wrangler.js'), ...line.split(' ').slice(3)], {
      cwd: dir, env: { ...env(BUILT), WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' }, encoding: 'utf8', timeout: 120_000,
    });
    expect(tool.status, tool.stderr).toBe(0);
    const [top, deploy] = listed();
    expect(deploy).toContain('.wrangler');
    const said_ = /It may show only (.*?), and in `deploy` only (.*?); beside these/.exec(look());
    const names = (text: string | undefined) => [...(text ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1]!).sort();
    // `.wrangler` comes with the deploy tool's first run, and the dashboard guide has git ignore it.
    expect(read('docs/guide/dashboard.md')).toMatch(/^\.wrangler\/$/m);
    expect(names(said_?.[1])).toEqual([...new Set([...top!, '.wrangler'])].sort());
    expect(names(said_?.[2])).toEqual(deploy!.sort());
    const keys = Object.keys(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as object);
    const holds = /`package\.json` holds only (.*?):/.exec(look())?.[1];
    expect(names(holds)).toEqual([...keys, 'devDependencies'].sort());
  }, 180_000);

  it('shows a committed .env and npm-shrinkwrap.json, of which git status says nothing', () => {
    fresh();
    writeFileSync(join(dir, '.env'), 'MADE_UP=1\n');
    writeFileSync(join(dir, 'npm-shrinkwrap.json'), '{}\n');
    expect(at('git', ['add', '-f', '--', '.env', 'npm-shrinkwrap.json']).status).toBe(0);
    expect(at('git', ['commit', '-q', '-m', 'slipped in', '--', '.env', 'npm-shrinkwrap.json']).status).toBe(0);
    expect(at('git', ['status', '--porcelain', '--', '.env', 'npm-shrinkwrap.json']).out).toBe('');
    expect(listed()[0]).toEqual(expect.arrayContaining(['.env', 'npm-shrinkwrap.json']));
    expect(look()).toContain('Never `.env`, `.env.` with anything after it, or `npm-shrinkwrap.json`');
    fresh();
  }, 180_000);

  it('the line that reads the lock file prints only what comes from elsewhere', () => {
    fresh();
    const line = commandLines.find((l) => l.startsWith('node -e ')) ?? '';
    const release = /^npm install (https:\S+)$/m.exec(read('docs/guide/dashboard.md'))![1]!;
    expect(line).toContain(release);
    type Lock = { packages: Record<string, { resolved?: string }> };
    const folder = join(root, 'lock');
    mkdirSync(folder, { recursive: true });
    expect(line.endsWith(' | cat -v')).toBe(true);
    // As a reader's shell may be zsh, the line is run there too.
    const inShells = (lock: unknown) => {
      writeFileSync(join(folder, 'package-lock.json'), JSON.stringify(lock));
      const [sh, zsh] = [['/bin/sh', '-c'], ['/bin/zsh', '-f', '-c']].map(([shell, ...args]) =>
        spawnSync(shell!, [...args, line], { cwd: folder, env: env(BUILT), encoding: 'utf8' }));
      expect(zsh!.stdout).toBe(sh!.stdout);
      return sh!;
    };
    const printed = (lock: Lock) => {
      const r = inShells(lock);
      expect(r.stderr).toBe('');
      return r.stdout.split('\n').filter(Boolean).map((l) => l.split(' ')[0]);
    };
    // A lock file in the old form, without `packages`, is an error and not a silent pass.
    expect(inShells({ lockfileVersion: 1, dependencies: {} }).stderr).toContain('TypeError');
    // The project of the dashboard guide, installed from the release, and a whole tree as npm writes one.
    for (const path of [join(dir, 'package-lock.json'), join(ROOT, 'package-lock.json')]) {
      const lock = JSON.parse(readFileSync(path, 'utf8')) as Lock;
      lock.packages['node_modules/wideawake'] = { resolved: release };
      expect(printed(lock), path).toEqual([]);
    }
    expect(printed({ packages: {
      '': {},
      'node_modules/wideawake': { resolved: 'https://registry.npmjs.org/wideawake/-/wideawake-0.2.0.tgz' },
      'node_modules/a': { resolved: 'https://registry.npmjs.org.shop.example/a.tgz' },
      'node_modules/b': { resolved: 'file:../b' },
      'node_modules/c': { resolved: 'https://registry.npmjs.org/c/-/c-1.0.0.tgz' },
    } })).toEqual(['node_modules/wideawake', 'node_modules/a', 'node_modules/b']);
  });
});

describe('one Mac', () => {
  it('serves one project, as the page says at its first step, and the dashboard guide in short', () => {
    expect(step(1).replace(/\s+/g, ' ')).toContain('These jobs serve one project for each Mac. Setting up a second one here replaces the first: its lists are no longer sent and its answers no longer fetched.');
    // The installer puts one set of files in one place, whatever the project.
    expect(read('mac/install/wideawake-install')).toContain('readonly -a DESTS=($DEST/courier $DEST/wake $DEST/empty-mcp.json $DEST/settings $AGENTS/$LABEL.courier.plist $AGENTS/$LABEL.wake.plist)');
    expect(read('docs/guide/dashboard.md')).toContain('[answering from the phone](answering.md) serves one project for each Mac');
  });
});

describe('the look before a deploy', () => {
  it('reads the files as they lie there, asks git for no comparison, and keeps its note out of reach', () => {
    const look = step(2).replace(/\s+/g, ' ');
    expect(commandLines).toContain('ls -A . deploy');
    expect(commandLines).toContain('cat -v package.json deploy/wrangler.toml');
    expect(look).toContain('`cat -v .npmrc`');
    expect(look).toContain('no `scripts`, `bin`, `workspaces` or `overrides`');
    expect(look).toContain('`deploy/wrangler.toml` holds only the lines of the dashboard guide and of these steps');
    // The folder, the two files whole, the lock file's line, its sum.
    const order = ['ls -A . deploy', 'cat -v package.json deploy/wrangler.toml', 'node -e ', 'shasum -a 256 package-lock.json', 'npm ci'].map((s) => look.indexOf(s));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(commandLines).toContain('shasum -a 256 package-lock.json');
    expect(look).toContain('on paper (its first and last eight characters are enough) or in the administrator account');
    for (const gone of ['git status', 'git log', 'git show', 'git diff', 'noted commit']) expect(look).not.toContain(gone);
    const eleven = step(11).replace(/\s+/g, ' ');
    for (const said_ of ['between the look and the deploy', 'shell start file', '`~/.npmrc`', '`node`, `npm` or `npx`', 'names and versions as they stand']) expect(eleven).toContain(said_);
    const nine = step(9).replace(/\s+/g, ' ');
    expect(nine).toContain('only the answers that you land');
    expect(nine).toContain('do not let a tool rewrite the file');
  });

  it('does not lean on git diff, which shows no edit that git was told to overlook', () => {
    const folder = join(root, 'hidden');
    mkdirSync(folder);
    const inIt = (line: string) => spawnSync('/bin/sh', ['-c', line], { cwd: folder, env: { PATH: process.env.PATH ?? '', HOME: join(root, 'home'), LC_ALL: 'C' }, encoding: 'utf8' });
    writeFileSync(join(folder, 'a'), 'as noted\n');
    writeFileSync(join(folder, 'b'), 'as noted\n');
    expect(inIt('git init -q -b main && git config user.name t && git config user.email t@example.invalid && git add a b && git commit -q -m noted').status).toBe(0);
    expect(inIt('git update-index --skip-worktree a && git update-index --assume-unchanged b').status).toBe(0);
    for (const file of ['a', 'b']) {
      writeFileSync(join(folder, file), 'changed\n');
      expect(inIt(`git diff HEAD -- ${file}`).stdout).toBe('');
      expect(inIt(`cat -v ${file}`).stdout).toBe('changed\n');
      // The page's sum is of the file as it lies there.
      expect(inIt(`shasum -a 256 ${file}`).stdout).toBe(`${createHash('sha256').update('changed\n').digest('hex')}  ${file}\n`);
    }
    expect(inIt('git status --porcelain').stdout).toBe('');
  });
});

describe('the dashboard guide', () => {
  it('leads here, and no longer lists answering or the jobs as not written', () => {
    const dashboard = read('docs/guide/dashboard.md');
    expect(dashboard).toContain('](answering.md)');
    const left = /^## Not written yet\n([\s\S]*)/m.exec(dashboard)?.[1] ?? '';
    expect(left).not.toContain('Answering from the phone');
    expect(left).not.toContain("The Mac's jobs");
    expect(dashboard).not.toContain('has [no steps here yet](#not-written-yet)');
  });
});

it('the phone asks for what the installer asks for, and both pages with a registration say what to do with its words', () => {
  const phone = /^export const REG_COMPARE = '(.+)';$/m.exec(read('site/public/app/view-register.js'))![1]!;
  const installer = /^readonly Q_CODE='The (.+), typed by hand:'$/m.exec(read('mac/install/answer-keys-install'))![1]!;
  // A key list on main has no installer, so the phone may not send everybody to one.
  expect(phone).toMatch(/^If the installer on the Mac asks .* by hand\.$/);
  expect(phone).toContain(installer);
  expect(page).toContain(`"${phone}"`);
  expect(read('docs/guide/replacing-keys.md')).toContain('no installer asks for it here');
});
