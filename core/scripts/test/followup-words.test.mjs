// A filter command holding anything outside printable ASCII cannot be judged; a bare
// word is compared to a branch's top names folded; the interpreter allowance and the lists. Made-up data only. Run with
// `node --import ./core/scripts/test/isolated-home.mjs --test <file>`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { LAND_CLI, mkTmp, pieceRepo, refuses, sh, succeeds } from './land-kit.mjs';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';

const PIECE = ['piece', 'order-form'];
const away = () => ({ HOME: mkTmp('fu-home-'), XDG_CONFIG_HOME: mkTmp('fu-xdg-') });
const UNJUDGED = /^land: refused: the repository's filter fake runs a command that cannot be judged$/;
const UNJUDGED_USER = /^land: refused: the user's filter fake runs a command that cannot be judged$/;
const ruleRepo = (files) =>
  pieceRepo({ files, extra: { '.gitattributes': 'big.txt filter=fake\n', 'big.txt': 'big\n' } });

// ---- anything outside printable ASCII cannot be judged ----

const ODD = [
  ['a line break', 'true\nsh'],
  ['a carriage return', 'true\rsh'],
  ['a tab', 'cat\tx'],
  ['U+00A0 (non-breaking space)', 'tools\u00a0/fmt.sh'],
  ['U+2028 (line separator)', 'cat\u2028x'],
  ['U+3000 (ideographic space)', 'cat\u3000x'],
  ['U+0085 (next line)', 'cat\u0085x'],
  ['U+007F (DEL)', 'cat\u007fx'],
  ['one non-ASCII letter', 'caf\u00e9'],
];
for (const [what, cmd] of ODD) {
  test(`smudge: ${what} cannot be judged`, () => {
    const dir = ruleRepo();
    sh(dir, 'config', 'filter.fake.smudge', cmd);
    refuses(dir, PIECE, away(), UNJUDGED);
  });
}

for (const [what, cmd] of [ODD[0], ODD[3]]) {
  test(`clean: ${what} cannot be judged`, () => {
    const dir = ruleRepo();
    sh(dir, 'config', 'filter.fake.clean', cmd);
    refuses(dir, PIECE, away(), UNJUDGED);
  });
}

test("the user's own filter holding a line break cannot be judged", () => {
  const dir = ruleRepo();
  const home = mkTmp('fu-ghome-');
  fs.writeFileSync(path.join(home, '.gitconfig'), '[filter "fake"]\n\tsmudge = "true\\nsh"\n');
  refuses(dir, PIECE, { HOME: home, XDG_CONFIG_HOME: mkTmp('fu-xdg-') }, UNJUDGED_USER);
});

test('process: a line break cannot be judged', () => {
  const dir = ruleRepo();
  sh(dir, 'config', 'filter.fake.process', 'true\ntrue');
  refuses(dir, PIECE, away(), UNJUDGED);
});

// ---- a bare word is compared to a branch's top names folded ----

const FOLDED = /^land: refused: the repository's filter fake runs Style\.toml, a file in the work tree$/;
const FOLDED_UP = /^land: refused: the repository's filter fake runs STYLE\.TOML, a file in the work tree$/;

test('cat Style.toml: the branch alone adds style.toml, the folded name is a file in the work tree', () => {
  const dir = ruleRepo({ 'style.toml': 'x = 1\n' });
  sh(dir, 'config', 'filter.fake.smudge', 'cat Style.toml');
  refuses(dir, PIECE, away(), FOLDED);
});

test('cat STYLE.TOML: the same, the line names the word as written', () => {
  const dir = ruleRepo({ 'style.toml': 'x = 1\n' });
  sh(dir, 'config', 'filter.fake.smudge', 'cat STYLE.TOML');
  refuses(dir, PIECE, away(), FOLDED_UP);
});

test('cat style.toml: the branch alone adds the fullwidth spelling, the folded name is a file in the work tree', () => {
  const dir = ruleRepo({ '\uff53tyle.toml': 'x = 1\n' });
  sh(dir, 'config', 'filter.fake.smudge', 'cat style.toml');
  refuses(dir, PIECE, away(), /^land: refused: the repository's filter fake runs style\.toml, a file in the work tree$/);
});

// ---- controls ----

test('control: a ~/ word outside the tree still lands', () => {
  const dir = ruleRepo();
  sh(dir, 'config', 'filter.fake.smudge', 'cat ~/tool');
  succeeds(dir, PIECE, away());
});

test('control: two plain spaces between words still land', () => {
  const dir = ruleRepo();
  sh(dir, 'config', 'filter.fake.smudge', 'cat  x');
  succeeds(dir, PIECE, away());
});

test('control: another name than the branch adds still lands', () => {
  const dir = ruleRepo({ 'style.toml': 'x = 1\n' });
  sh(dir, 'config', 'filter.fake.smudge', 'cat other.toml');
  succeeds(dir, PIECE, away());
});

// ---- the interpreter allowance and the lists ----

const LISTED = /^land: refused: the repository's filter fake starts a shell, an interpreter or a program that only starts another; put the command in an executable file outside the project and name that file$/;

// Files made under a fresh folder outside the repository; a filter naming them is only judged, never run.
function outside() {
  const dir = fs.realpathSync(mkTmp('fu-out-'));
  const regular = path.join(dir, 'tool.js');
  fs.writeFileSync(regular, 'x\n');
  const linkToDev = path.join(dir, 'link-to-stdin');
  fs.symlinkSync('/dev/stdin', linkToDev);
  const linkToRegular = path.join(dir, 'link-to-tool');
  fs.symlinkSync(regular, linkToRegular);
  const folder = path.join(dir, 'a-folder');
  fs.mkdirSync(folder);
  const missing = path.join(dir, 'missing.js');
  const pipe = path.join(dir, 'a-pipe');
  assert.equal(spawnSync('mkfifo', [pipe]).status, 0);
  assert.equal(fs.statSync(pipe).isFIFO(), true);
  return { regular, linkToDev, linkToRegular, folder, missing, pipe };
}

const smudgeRefused = (cmd) => {
  const dir = ruleRepo();
  sh(dir, 'config', 'filter.fake.smudge', cmd);
  refuses(dir, PIECE, away(), LISTED);
};
const smudgeLands = (cmd) => {
  const dir = ruleRepo();
  sh(dir, 'config', 'filter.fake.smudge', cmd);
  succeeds(dir, PIECE, away());
};

for (const cmd of ['sh /dev/stdin', 'bash /dev/fd/0', 'python3 /dev/stdin', 'sh /DEV/stdin']) {
  test(`second word: ${cmd} is refused`, () => smudgeRefused(cmd));
}

test('second word: node and a link outside the tree that points at /dev/stdin is refused', () => {
  smudgeRefused(`node ${outside().linkToDev}`);
});
test('second word: node and an outside folder is refused', () => {
  smudgeRefused(`node ${outside().folder}`);
});
test('second word: node and an outside missing file is refused', () => {
  smudgeRefused(`node ${outside().missing}`);
});
test('second word: node and an outside named pipe is refused', () => {
  smudgeRefused(`node ${outside().pipe}`);
});

for (const cmd of ['perl5.34', 'tclsh8.5', '/usr/bin/perl5.34 -e 1', 'RUBY3.2', 'lua5.4 -']) {
  test(`versioned name: ${cmd} is refused`, () => smudgeRefused(cmd));
}

for (const cmd of ['xcrun python3', '/usr/bin/xcrun cat', 'XCRUN cat', 'arch cat', '/usr/bin/arch -arm64 cat', 'ARCH cat']) {
  test(`launcher: ${cmd} is refused`, () => smudgeRefused(cmd));
}

// /dev/fd/0 stats as whatever the judge's own standard input is: a regular file here, so only the real-path
// test on /dev keeps it out.
test('second word: bash /dev/fd/0 with the landing reading a regular file as standard input is refused', () => {
  const dir = ruleRepo();
  sh(dir, 'config', 'filter.fake.smudge', 'bash /dev/fd/0');
  const input = path.join(fs.realpathSync(mkTmp('fu-in-')), 'stdin.txt');
  fs.writeFileSync(input, 'x\n');
  const fd = fs.openSync(input, 'r');
  let r;
  try {
    r = spawnSync('node', [LAND_CLI, '2026-12-01', ...PIECE], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...cleanEnvCarryingNothing(), ...away() },
      stdio: [fd, 'pipe', 'pipe'],
    });
  } finally {
    fs.closeSync(fd);
  }
  assert.equal(r.status, 1, `expected refusal, got ${r.status}: ${r.stdout}${r.stderr}`);
  assert.match((r.stdout + r.stderr).trim(), LISTED);
});

for (const name of ['Rscript', 'bun', 'bun1.1']) {
  test(`no allowance: ${name} and an outside regular file is refused`, () => {
    smudgeRefused(`${name} ${outside().regular}`);
  });
}

for (const cmd of ['env cat', 'ENV cat', '/usr/bin/env cat', '../env cat']) {
  test(`env with no assignment: ${cmd} is refused`, () => smudgeRefused(cmd));
}

test('control: node and an outside regular file lands', () => {
  smudgeLands(`node ${outside().regular}`);
});
test('control: node and an outside link to an outside regular file lands', () => {
  smudgeLands(`node ${outside().linkToRegular}`);
});
test('control: perl5.34 and an outside regular file lands', () => {
  smudgeLands(`perl5.34 ${outside().regular}`);
});
test('control: python3.12 and an outside regular file lands', () => {
  smudgeLands(`python3.12 ${outside().regular}`);
});

for (const cmd of [
  'caffeinate sh', 'taskpolicy sh', 'timeout 9 sh', 'stdbuf -o0 sh', 'sandbox-exec -n no-network sh',
  'script -q /dev/null sh', 'ssh-agent sh', 'nohup sh', 'genv sh', 'gnice sh', 'gtimeout 9 sh', 'gstdbuf -o0 sh',
  'gnohup sh', '/usr/bin/timeout 9 sh',
]) {
  test(`stock starter: ${cmd} is refused`, () => smudgeRefused(cmd));
}

for (const name of ['lua', 'deno', 'lua5.4', 'deno2']) {
  test(`no allowance: ${name} and an outside regular file is refused`, () => {
    smudgeRefused(`${name} ${outside().regular}`);
  });
}

test('the file holds no raw character outside printable ASCII', () => {
  const text = fs.readFileSync(new URL(import.meta.url), 'utf8');
  assert.equal(/[^\x09\x0a\x20-\x7e]/.test(text), false);
});
