import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CoreTree } from './map.ts';
import { DEV_TOOLS } from '../../core/scripts/test/dev-tools.mjs';

const FIXTURES = join(import.meta.dirname, 'fixtures');

// The made-up principal of every fixture, as the project file names it.
export const PRINCIPAL = 'Odile';
export const PROJECT_ID = 'harbor-lamps';

// A project file with a made-up id and principal. The core's hash is zeros.
export function projectFile(id: string = PROJECT_ID): string {
  return [
    'wideawake: 0.1.0',
    `core_hash: ${'sha256:' + '0'.repeat(64)}`,
    `project: ${id}`,
    'principal:',
    `  name: ${PRINCIPAL}`,
    '',
  ].join('\n');
}

// Some record texts hold a character a file should not carry raw: the file holds a marker and the
// kit writes the character from its code here.
const AT = String.fromCharCode(0x40);
const BEL = String.fromCharCode(0x07);
const MARKERS: [string, string][] = [
  ['{{AT}}', AT],
  ['{{CTL}}', BEL],
];

function walk(dir: string, rel: string, out: Map<string, string>): void {
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const path = rel === '' ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) walk(dir, path, out);
    else {
      let text = readFileSync(join(dir, path), 'utf8');
      for (const [marker, ch] of MARKERS) text = text.split(marker).join(ch);
      out.set(path, text);
    }
  }
}

// Every file under fixtures/<name>/ by its path inside it, plus the project file.
export function fixtureFiles(name: 'quiet' | 'busy' | 'broken' | 'planned'): Map<string, string> {
  const files = new Map<string, string>();
  walk(join(FIXTURES, name), '', files);
  files.set('wideawake.yaml', projectFile());
  return files;
}

// The quiet project plus enough waiting turns with long questions that its display passes 1 MiB:
// 12 briefs of 20 turns, each question about 7,000 characters, none answered.
export function largeProject(): Map<string, string> {
  const files = fixtureFiles('quiet');
  const question = (n: number): string => `Lamp ${n}: ${'Is this lamp lit at dusk? '.repeat(270)}`.slice(0, 7000);
  for (let b = 1; b <= 12; b++) {
    const name = `big-lamp-${b}`;
    const lines = [
      '---',
      `brief: ${name}`,
      'kind: piece',
      'stream: lamps',
      'feature: wick-care',
      `piece: ${name}`,
      'state: open',
      'updated: 2026-12-12',
      '---',
      '',
      `# Big lamp ${b}`,
      '',
      '## Where this sits',
      'Lamps, wick care.',
      '',
      '## What it is for',
      'Many long waiting questions.',
      '',
      '## Turns',
      '',
    ];
    for (let t = 1; t <= 20; t++) {
      lines.push(
        `### T${t}: ${question(b * 100 + t)}`,
        '- Needs: Odile',
        '- Options: yes; no',
        '- Proposed: yes',
        '- Basis: guess',
        '- If otherwise: leave it',
        '- Meanwhile: wait',
        '- Asked: 2026-12-09',
        '- Answer:',
        '',
      );
    }
    files.set(`docs/product/briefs/${name}.md`, lines.join('\n'));
  }
  return files;
}

// The note for the crowded project's one waiting question, which is left out.
export const CROWDED_NOTE = 'docs/product/briefs/mail-lamp.md T1: left out: a text holds an email address or phone number';

// The quiet project with more core problem lines than the terminal prints (25 briefs that cannot be read),
// one waiting question holding a made-up email address and one stream that is not shown as a group.
export function crowdedProject(): Map<string, string> {
  const files = fixtureFiles('quiet');
  const lamps = files.get('docs/product/streams/lamps.md')!;
  files.set('docs/product/streams/calls-20261221.md', lamps.replace('stream: lamps', 'stream: calls-20261221'));
  for (let i = 10; i < 35; i++) files.set(`docs/product/briefs/bad-${i}.md`, '# Nothing to read here\n');
  files.set(
    'docs/product/briefs/mail-lamp.md',
    [
      '---',
      'brief: mail-lamp',
      'kind: piece',
      'stream: lamps',
      'feature: wick-care',
      'piece: mail-lamp',
      'state: open',
      'updated: 2026-12-12',
      '---',
      '',
      '# Mail lamp',
      '',
      '## Where this sits',
      'Lamps, wick care.',
      '',
      '## What it is for',
      'A question that cannot be shown.',
      '',
      '## Turns',
      '',
      `### T1: Should we write to sam${AT}harbor.invalid?`,
      `- Needs: ${PRINCIPAL}`,
      '- Options: yes; no',
      '- Proposed: yes',
      '- Basis: guess',
      '- If otherwise: leave it',
      '- Meanwhile: wait',
      '- Asked: 2026-12-09',
      '- Answer:',
      '',
    ].join('\n'),
  );
  return files;
}

// A tree held in memory, listed as the core lists one: paths in code order, a prefix filter.
export function memoryTree(files: Map<string, string>): CoreTree {
  const paths = [...files.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    list: (prefix = '') => paths.filter((p) => p.startsWith(prefix)),
    read: (path) => files.get(path) ?? null,
  };
}

// Git for the tests: no user or system configuration, a made-up identity by -c; run in cwd; its output, trimmed.
export function kitGit(cwd: string, ...args: string[]): string {
  return execFileSync('/usr/bin/git', ['-c', 'user.name=Test Maker', '-c', 'user.email=maker.invalid', '-c', 'commit.gpgsign=false', '-C', cwd, ...args], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: cwd, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...DEV_TOOLS },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

// A fresh repository under $TMPDIR with the files committed on branch main in one commit; returns its
// path. Git runs with no user or system configuration and a made-up identity given by -c.
export function commitProject(files: Map<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'records-'));
  const repo = join(root, 'project');
  mkdirSync(repo);
  const git = (...args: string[]): void => {
    kitGit(repo, ...args);
  };
  git('init', '-q', '-b', 'main');
  git('config', 'gc.auto', '0');
  git('config', 'maintenance.auto', 'false');
  for (const [path, text] of files) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git('add', '--', ...files.keys());
  git('commit', '-q', '-m', 'made-up records');
  return repo;
}

// Every path under a folder, the folder itself as '.', by what lstat says; .git included.
export function snapshot(folder: string): Record<string, { type: string; size: number; mode: number; mtimeMs: number }> {
  const out: Record<string, { type: string; size: number; mode: number; mtimeMs: number }> = {};
  const visit = (rel: string): void => {
    const s = lstatSync(join(folder, rel));
    out[rel === '' ? '.' : rel] = {
      type: s.isDirectory() ? 'dir' : s.isSymbolicLink() ? 'symlink' : s.isFile() ? 'file' : 'other',
      size: s.size,
      mode: s.mode,
      mtimeMs: s.mtimeMs,
    };
    if (s.isDirectory()) for (const name of readdirSync(join(folder, rel)).sort()) visit(rel === '' ? name : `${rel}/${name}`);
  };
  visit('');
  return out;
}
