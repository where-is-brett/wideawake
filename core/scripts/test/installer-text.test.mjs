// The root-owned installer's text, the copy the tests run, and its command line. The shipped program is
// run unchanged in one row only, where it must refuse before it writes; nothing here is run as root.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { PROGRAM, MSG, ADMIN, makeMac, makeSource, testCopy, run, adopt, installVersion, tree, fakeIdFolder } from './root-installer-kit.mjs';
import { mkTmp } from './land-kit.mjs';
import { test as installing, NodeNotClean, REQUIRED } from './clean-node.mjs';

const source = () => fs.readFileSync(PROGRAM, 'utf8');
const me = process.getuid();
const NOT_ROOT = 'run it with sudo, at your administrator login';
const NOT_SUDO = 'run it with sudo from your own account, not as root';
const usage = (sys) => [
  'Installer 1',
  '  sudo /bin/sh -p ./installer adopt',
  `  sudo ${sys}/installer install <version> --node <path>`,
  `  sudo ${sys}/installer remove <version>`,
  `  sudo ${sys}/installer check <project folder>`,
  '',
].join('\n');

// The six settings, as they stand in the program.
const SETTINGS = [
  'SYS=/usr/local/lib/wideawake',
  'ROOT_UID=0',
  "UP='/ /usr /usr/local /usr/local/lib'",
  'as() { /usr/bin/perl -MPOSIX=setsid -e "$apart" /usr/bin/sudo -n -H -u "$acct" -- "$@" </dev/null 2>/dev/null; }',
  `can_write() { w=$(as /bin/sh -c 'if [ -w "$1" ]; then echo yes; else echo no; fi' sh "$1") || w=; case $w in yes) return 0 ;; no) return 1 ;; esac; no "could not run a command as $acct"; }`,
  `can_root() { case " $(/usr/bin/id -Gn "$1") " in *' admin '*) return 0 ;; esac; ! /usr/bin/sudo -n -l -U "$1" </dev/null 2>/dev/null | /usr/bin/grep -q "^User $1 is not allowed to run sudo on "; }`,
];

const codeLines = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l));

// A reading of the shell the program is written in, just deep enough to say for each command whether
// it runs in the run's own shell. It follows quotes and brackets over the whole text, and throws on
// what it does not know, so a text it cannot read never passes. The tree: { call, line } is a command,
// { def, body } a function, and { inner, kids } a group, `inner` when an exit in it ends only that group.
// `taken` marks what a $( ) or the next command of a pipe reads, or a command that writes to a file.
function parseShell(text) {
  let i = 0;
  let ahead = null;
  const fail = (why) => {
    throw new Error(`line ${text.slice(0, i).split('\n').length}: ${why}`);
  };
  const group = (kids, inner = false) => ({ inner, kids });

  // One piece of a word; the commands of every substitution in it go into `subs`.
  function piece(subs) {
    const c = text[i];
    if (i >= text.length) fail('the text ends inside a word');
    if (c === '\\') i += 2;
    else if (c === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) fail('a quote is not closed');
      i = end + 1;
    } else if (c === '"') {
      i++;
      while (text[i] !== '"') {
        if (i >= text.length) fail('a quote is not closed');
        if (text[i] === '\\') i += 2;
        else if (text[i] === '$' || text[i] === '`') piece(subs);
        else i++;
      }
      i++;
    } else if (c === '`') {
      const end = text.indexOf('`', i + 1);
      if (end < 0) fail('a backtick is not closed');
      subs.push(parseShell(text.slice(i + 1, end)));
      i = end + 1;
    } else if (text.startsWith('$((', i)) {
      const at = i;
      const held = [];
      let sum = true;
      i += 3;
      for (let depth = 2; depth > 0 && sum; ) {
        if (i >= text.length) fail('an arithmetic is not closed');
        if (text[i] === '`' || (text.startsWith('$(', i) && text[i + 2] !== '(')) piece(held);
        else {
          if (text[i] === '(') depth++;
          if (text[i] === ')') {
            depth--;
            // The two brackets of an arithmetic close together; if not, this is `$( (…) …)`.
            if (depth === 1 && text[i + 1] !== ')') sum = false;
          }
          i++;
        }
      }
      if (sum) subs.push(...held);
      else {
        i = at + 2;
        subs.push(list([')']));
        take(')');
      }
    } else if (text.startsWith('$(', i)) {
      i += 2;
      subs.push(list([')']));
      take(')');
    } else if (text.startsWith('${', i)) {
      i += 2;
      while (text[i] !== '}') piece(subs);
      i++;
    } else i++;
  }

  function lex() {
    for (;;) {
      if (text[i] === ' ' || text[i] === '\t') i++;
      else if (text.startsWith('\\\n', i)) i += 2;
      else if (text[i] === '#') while (i < text.length && text[i] !== '\n') i++;
      else break;
    }
    if (i >= text.length) return { op: 'end' };
    if (text.startsWith('<<', i)) fail('a here-document is not read');
    const redirect = /^\d*(>>|>&|<&|<>|>\||>|<)/.exec(text.slice(i, i + 8));
    if (redirect) {
      i += redirect[0].length;
      return { redirect: true, out: /^1?>[>|]?$/.test(redirect[0]) };
    }
    const op = [';;', '&&', '||', ';', '&', '|', '(', ')', '\n'].find((o) => text.startsWith(o, i));
    if (op) {
      i += op.length;
      return { op };
    }
    const at = i;
    const subs = [];
    while (i < text.length && !' \t\n;&|()<>'.includes(text[i])) piece(subs);
    return { word: text.slice(at, i), subs, line: text.slice(0, at).split('\n').length };
  }
  const peek = () => (ahead ??= lex());
  const next = () => {
    const t = peek();
    ahead = null;
    return t;
  };
  const is = (...wanted) => wanted.includes(peek().op ?? peek().word);
  const take = (wanted) => {
    if (!is(wanted)) fail(`expected ${wanted}`);
    next();
  };
  const newlines = () => {
    while (is('\n')) next();
  };
  const substitutions = (word) => word.subs.map((s) => ({ ...group([s], true), taken: true }));
  const word = () => {
    const t = next();
    if (t.word === undefined) fail('expected a word');
    return substitutions(t);
  };

  function list(ends) {
    const items = [];
    for (;;) {
      while (is('\n', ';')) next();
      if (is('end', ...ends)) return group(items);
      const item = andOr();
      if (is('&')) {
        next();
        items.push(group([item], true));
      } else items.push(item);
    }
  }
  function andOr() {
    const all = [pipeline()];
    while (is('&&', '||')) {
      next();
      newlines();
      all.push(pipeline());
    }
    return group(all);
  }
  function pipeline() {
    if (is('!')) next();
    const all = [command()];
    while (is('|')) {
      next();
      newlines();
      all.push({ ...group([all.pop()]), taken: true }, command());
    }
    return group(all, all.length > 1);
  }
  // The list up to `end`, and `end` itself.
  function until(...ends) {
    const body = list(ends);
    if (!is(...ends)) fail(`expected ${ends.join(' or ')}`);
    return body;
  }
  function redirected(kids, inner = false) {
    while (peek().redirect) {
      next();
      kids.push(...word());
    }
    return group(kids, inner);
  }
  function command() {
    const t = next();
    const kids = [];
    if (t.op === '(') {
      kids.push(until(')'));
      next();
      return redirected(kids, true);
    }
    if (t.redirect) kids.push(...word());
    else if (t.word === undefined) fail(`unexpected ${t.op}`);
    if (t.word === '{') {
      kids.push(until('}'));
      next();
      return redirected(kids);
    }
    if (t.word === 'if') {
      kids.push(until('then'));
      next();
      kids.push(until('elif', 'else', 'fi'));
      while (is('elif')) {
        next();
        kids.push(until('then'));
        next();
        kids.push(until('elif', 'else', 'fi'));
      }
      if (is('else')) {
        next();
        kids.push(until('fi'));
      }
      take('fi');
      return redirected(kids);
    }
    if (t.word === 'while' || t.word === 'until') {
      kids.push(until('do'));
      next();
      kids.push(until('done'));
      next();
      return redirected(kids);
    }
    if (t.word === 'for') {
      word();
      newlines();
      if (is('in')) {
        next();
        while (peek().word !== undefined) kids.push(...word());
      }
      while (is('\n', ';')) next();
      take('do');
      kids.push(until('done'));
      next();
      return redirected(kids);
    }
    if (t.word === 'case') {
      kids.push(...word());
      newlines();
      take('in');
      newlines();
      while (!is('esac')) {
        if (is('(')) next();
        kids.push(...word());
        while (is('|')) {
          next();
          kids.push(...word());
        }
        take(')');
        kids.push(list([';;', 'esac']));
        if (is(';;')) next();
        newlines();
      }
      next();
      return redirected(kids);
    }
    if (t.word !== undefined && is('(')) {
      next();
      take(')');
      newlines();
      return { def: t.word, body: command() };
    }
    const words = t.word === undefined ? [] : [t];
    let taken = t.out === true;
    for (;;) {
      if (peek().word !== undefined) words.push(next());
      else if (peek().redirect) {
        taken = next().out || taken;
        kids.push(...word());
      } else break;
    }
    for (const w of words) kids.push(...substitutions(w));
    const name = words.find((w) => !/^[A-Za-z_]\w*=/.test(w.word));
    if (name) kids.push({ call: name.word, line: name.line, taken });
    return group(kids);
  }

  const all = list([]);
  if (!is('end')) fail('not read to the end');
  return all;
}

const kidsOf = (node) => (node.def ? [node.body] : (node.kids ?? []));
const callsIn = (node) => [...(node.call ? [node.call] : []), ...kidsOf(node).flatMap(callsIn)];
const defsIn = (node) => [...(node.def ? [node] : []), ...kidsOf(node).flatMap(defsIn)];

// The commands that may refuse and would run in an inner shell, where the refusal ends only that shell
// and the run goes on. `refusing` names them; a function that calls one of them counts as one too.
function inInnerShell(text, refusing) {
  const tree = parseShell(text);
  const names = new Set(refusing);
  const defs = defsIn(tree);
  for (let known = 0; known !== names.size; ) {
    known = names.size;
    for (const d of defs) if (callsIn(d.body).some((c) => names.has(c))) names.add(d.def);
  }
  const found = [];
  const walk = (node, inner) => {
    if (node.call && inner && names.has(node.call)) found.push(`${node.call}, line ${node.line}`);
    const within = node.def ? false : inner || node.inner;
    for (const kid of kidsOf(node)) walk(kid, within);
  };
  walk(tree, false);
  return found;
}

// The calls of `as`, or of a function that leaves one so, whose output goes wherever the program's own goes.
function leftOpen(text) {
  const names = new Set(['as']);
  const found = new Set();
  const walk = (node, taken, def) => {
    if (node.call && !taken && !node.taken && names.has(node.call)) {
      if (def) names.add(def);
      found.add(`${node.call}, line ${node.line}`);
    }
    for (const kid of kidsOf(node)) walk(kid, !node.def && (taken || node.taken === true), node.def ?? def);
  };
  const tree = parseShell(text);
  for (let known = 0; known !== names.size; ) {
    known = names.size;
    walk(tree, false, null);
  }
  return [...found];
}

// The lines that name the variable `w`.
const usesW = (text) => codeLines(text).filter((l) => /\$\{?[#!]?w\b|\bw=|\b(?:for|read(?:\s+-\w+)*)(?:\s+\w+)*\s+w\b/.test(l));
// The person's own copy, in a folder of theirs, not yet run.
function personCopy(mac) {
  const file = path.join(mac.base, 'person-installer');
  fs.writeFileSync(file, testCopy(mac));
  return file;
}

function usageOnly(r, sys) {
  assert.equal(r.status, 3, r.stderr);
  assert.equal(r.stderr, usage(sys));
  assert.equal(r.stdout, '');
}

// What a caller may leave in the environment.
const LEFT = { GREP_OPTIONS: '-v', CLICOLOR_FORCE: '1', CLICOLOR: '1', LSCOLORS: 'Gxfxcxdxbxegedabagacad', BLOCKSIZE: '1k', POSIXLY_CORRECT: '1', LANG: 'xx_XX.UTF-8', BASH_ENV: '/made/up/env', ENV: '/made/up/env' };

// `adopt` on a new stand-in Mac whose last level above holds a deny entry: with a second line in its
// listing, acl_allows runs its grep, which GREP_OPTIONS would turn round.
function adoptOverDenyEntry(env, first = []) {
  const mac = makeMac();
  execFileSync('/bin/chmod', ['+a', 'everyone deny delete', mac.up[2]]);
  try {
    const r = run(mac, [...first, 'adopt'], { program: personCopy(mac), env });
    const plain = (t) => t.replaceAll(mac.base, '<base>');
    const made = fs.existsSync(mac.sys) ? tree(mac.sys) : null;
    return { status: r.status, stdout: plain(r.stdout), stderr: plain(r.stderr), tree: made };
  } finally {
    execFileSync('/bin/chmod', ['-N', mac.up[2]]);
  }
}

describe('the text of the program', () => {
  it('T1: the copy differs from the program in the six settings lines and nowhere else', () => {
    const mac = makeMac();
    const was = source().split('\n');
    const is = testCopy(mac).split('\n');
    assert.equal(is.length, was.length);
    const differing = was.flatMap((l, i) => (l === is[i] ? [] : [l]));
    assert.deepEqual(differing, SETTINGS);
    for (const line of SETTINGS) assert.equal(was.filter((l) => l === line).length, 1, line);
  });

  it('T2: first line, mode, own PATH, LC_ALL and umask, every program by full path', () => {
    const text = source();
    assert.ok(text.startsWith('#!/bin/sh -p\n'));
    assert.equal(fs.statSync(PROGRAM).mode & 0o777, 0o755);
    for (const line of ['umask 022', 'LC_ALL=C; export LC_ALL', 'PATH=/usr/bin:/bin; export PATH']) assert.equal(text.split(`\n${line}\n`).length, 2, line);
    const code = codeLines(text).join('\n').replace(/'[^'\n]*'|"[^"\n]*"/g, '""');
    const bare = /(^|[|;&(]|\$\()\s*(cp|mv|rm|mkdir|chmod|chown|find|sort|sed|grep|awk|cat|ls|id|stat|sudo|env|tr|sha256|shasum|wc|head|tail|mktemp|dirname|basename|date|readlink|test)\s/m;
    assert.doesNotMatch(code, bare);
    const sudo = text.split('\n').filter((l) => l.includes('/usr/bin/sudo'));
    assert.deepEqual(sudo, [SETTINGS[3], SETTINGS[5]]);
    assert.doesNotMatch(code, /\beval\b/);
    for (const [sig, status] of [['HUP', 129], ['INT', 130], ['QUIT', 131], ['PIPE', 141], ['TERM', 143]]) {
      assert.equal(text.split(`\ntrap 'exit ${status}' ${sig}\n`).length, 2, sig);
    }
    // The two other stops that are changed: `remove` takes none from its yes on, and the clean-up none at
    // all, or a second one would leave the lock behind.
    const traps = codeLines(text).filter((l) => /(^|[;&|{]\s*)\s*trap /.test(l));
    assert.equal(traps.length, 8, traps.join('\n'));
    assert.equal(traps.filter((l) => l === "  trap '' HUP INT QUIT TERM").length, 1);
    assert.equal(text.split("\ncleanup() {\n  trap '' HUP INT QUIT PIPE TERM\n").length, 2, 'the clean-up starts with every stop ignored');
    const from = text.indexOf('\nremove() {\n');
    const body = text.slice(from, text.indexOf('\n}\n', from));
    const [held, taken] = ["\n  trap '' HUP INT QUIT TERM\n", '/bin/mv "$rec"'].map((s) => body.indexOf(s));
    assert.ok(from >= 0 && held >= 0 && taken > held, `in remove, before the record is taken: ${held}, ${taken}`);
    const numbers = text.split('\n').filter((l) => l.startsWith('INSTALLER='));
    assert.equal(numbers.length, 1);
    assert.match(numbers[0], /^INSTALLER=[1-9][0-9]*$/);
    const writing = codeLines(text).filter((l) => /\/bin\/(mkdir|mv|cp|chmod)\b/.test(l));
    assert.ok(writing.length > 0);
    for (const l of writing) assert.ok(l.includes('||'), l);
  });

  it('T2: only can_write uses the variable w, and cd / stands once, after self is set', () => {
    for (const made of ['v=$w', 'w=1', 'for w in a; do :; done', 'read -r ans w', 'echo "${w:-}"', 'echo ${#w}']) assert.deepEqual(usesW(made), [made]);
    for (const made of ['case $s in ?????w*) : ;; esac', '[ -w "$1" ]', 'work=$w_dir']) assert.deepEqual(usesW(made), [], made);
    const text = source();
    assert.deepEqual(usesW(text), [SETTINGS[4]]);
    const code = codeLines(text);
    const self = code.findIndex((l) => /\bself=/.test(l));
    assert.equal(code.filter((l) => l === 'cd /').length, 1, 'cd /');
    assert.ok(self >= 0 && code.indexOf('cd /') > self, 'cd / stands before self is set');
  });

  it('T2: no refusal is called where its exit would end only an inner shell', () => {
    // What may end in a refusal. A later task adds its new names here; a function of the program that
    // calls one of them is found by the row itself.
    const refusing = ['no', 'level', 'walk', 'can_write', 'acl_allows', 'usage', 'ground', 'lock', 'adopt'];
    const caught = [
      'x=$(level "$d" folder)',
      'y=$(cd / && acl_allows "$p")',
      '  (no x)',
      '( cd / && can_write "$p" )',
      'level "$d" folder | /usr/bin/sort',
      'printf x | no y',
      'if can_write "$p" | /usr/bin/grep -q y; then :; fi',
      'for d in $UP; do level "$d" folder; done | /usr/bin/sort',
      '/usr/bin/sort f | while read -r l; do no "$l"; done',
      'z="$(walk "$p" Node)"',
      'x=$(if acl_allows "$p"; then echo; fi)',
      'x=$(while acl_allows "$p"; do echo; done)',
      'y=$(cd /\n  level "$x" folder)',
      'level "$x" folder 2>&1 | cat',
      'printf x |\n  no y',
      'case $a in a) (no x) ;; esac',
      'y=$(printf "%s" "$(id)"; no x)',
      'y=`no x`',
      'x=$((no y); echo z)',
      'y="`level "$x" folder`"',
      'level "$x" folder &',
      'f() { no x; }\ny=$(f)',
      'f() { no x; }\ng() { f; }\ng | /usr/bin/sort',
    ];
    assert.deepEqual(caught.filter((t) => inInnerShell(t, refusing).length === 0), [], 'missed');
    const passed = [
      'if acl_allows "$1"; then no "$1 has an access-list entry that allows"; fi',
      '[ ! -L "$1" ] || no "$1 is a link"',
      '{ level a folder; } || no b',
      'if [ -n "$acct" ] && can_write "$1"; then no x; fi',
      SETTINGS[4],
      "case $s in ?????w*|????????w*) no \"$1 can be written by its group or others\" ;; esac",
      'case $a in no|level) : ;; (walk) : ;; esac\nno x',
      'x=$((1 + (2)))\nno "$x"',
      'x=$(id) # $(no x) | level &\nno y',
      "say 'x | no y $(level) & (walk)'",
      'say "no | level & (walk)"',
      'f() { no x; }\nf',
      'x=${1-}; [ "$x" ] || no y 2>&1',
    ];
    assert.deepEqual(passed.filter((t) => inInnerShell(t, refusing).length > 0), [], 'tripped');
    assert.deepEqual(inInnerShell(source(), refusing), []);
  });

  // What the sessions' account runs could write on the person's Terminal if it held it as its output.
  it('T10: the output of every command run as the account is taken or sent away', () => {
    const caught = [
      'as /bin/test -d "$f" || no x',
      '{ as /bin/x; as "$node" >/dev/null; }',
      'if as /bin/x; then y; fi',
      'as /bin/x 2>/dev/null || no x',
      'as /bin/x >&2',
      'printf x | as /bin/x',
      'f() { as /bin/x; }',
    ];
    assert.deepEqual(caught.filter((t) => leftOpen(t).length !== 1), [], 'missed');
    assert.deepEqual(leftOpen('f() { as /bin/x; }\ng() { f y; }\ng z\nh=$(g z)'), ['as, line 1', 'f, line 2', 'g, line 3']);
    const passed = [
      'a=$(as /usr/bin/id -u) || a=',
      'as "$node" --version >/dev/null || no x',
      'as /bin/x >"$f"',
      '{ as /bin/x || : >f; } |\n  /usr/bin/head -c 1',
      'x=as; no "could not read it as $acct"',
    ];
    assert.deepEqual(passed.filter((t) => leftOpen(t).length !== 0), [], 'tripped');
    // `g` alone leaves it open, on its own line, and is called through take_in, which pipes what it runs.
    const text = source();
    const g = text.split('\n').findIndex((l) => l.startsWith('g() { as ')) + 1;
    assert.ok(g > 0, 'g not found');
    assert.deepEqual(leftOpen(text), [`as, line ${g}`]);
    assert.match(text, /\ntake_in\(\) \{\n {2}got=\$\(\{ "\$@" /);
  });

  // The scan of origins knows this whole file for its one address, so the file may hold nothing else that
  // scan looks for. The patterns are read from the scan's own text, which core/ may not import, and which
  // is not part of the public copy.
  const SCAN = new URL('../../../scripts/origins.ts', import.meta.url);
  it('T9: one code-host address, on the PAGE line, and nothing that names another source', { skip: !fs.existsSync(SCAN) && 'scripts/origins.ts is not in this copy' }, () => {
    const scan = fs.readFileSync(SCAN, 'utf8');
    const patterns = (name) => {
      const found = new RegExp(`^const ${name} = (.*?);$`, 'ms').exec(scan);
      assert.ok(found, name);
      return [...found[1].matchAll(/\/((?:\\.|[^/\\\n])+)\/(i?)(?=[,\]]|$)/g)].map((m) => new RegExp(m[1], `g${m[2]}`));
    };
    const [host, notice, copied] = ['HOST', 'NOTICE', 'COPIED'].map(patterns);
    assert.deepEqual([host.length, notice.length, copied.length], [1, 8, 3]);
    const hits = (all, text) => text.split('\n').flatMap((line) => all.flatMap((p) => [...line.matchAll(p)].map(() => line)));
    const judged = (text) => {
      const links = hits(host, text);
      const others = hits([...notice, ...copied], text);
      return links.length === 1 && /^PAGE=https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(links[0]) && others.length === 0;
    };
    const text = source();
    assert.equal(judged(text), true);
    // Nor an address of any other host.
    assert.equal(text.match(/https?:\/\//gi).length, 1);
    // Made-up additions, built from pieces so that this file holds none of them.
    const added = [`# ${'https'}://github.com/made-up/second`, `x=${'HTTP'}://WWW.gitlab.com/made-up`, `# ${'https'}://raw.githubusercontent.com/made-up/x`, `# ${'Copy'}right of someone made up`, `# ${'adapted'} from somewhere made up`];
    for (const line of added) assert.equal(judged(`${text}${line}\n`), false, line);
    assert.equal(judged(text.replace(/^PAGE=/m, '# PAGE=')), false, 'the address moved off its line');
    assert.equal(judged(text.replace(/^(PAGE=.*)$/m, `$1 ${'https'}://github.com/made-up/second`)), false, 'two on one line');
  });
});

// The line that runs a command as the sessions' account, cut out of the program with only the words
// that change the account taken out: what is left is how it starts a command.
describe('as, without the change of account', () => {
  const SUDO = '/usr/bin/sudo -n -H -u "$acct" -- ';
  const lines = source().split('\n');
  const asLine = lines.filter((l) => l.startsWith('as() '));
  assert.equal(asLine.length, 1);
  assert.equal(asLine[0].split(SUDO).length, 2);
  const defs = ['set -eu', ...lines.filter((l) => l.startsWith('apart=')), asLine[0].replace(SUDO, () => '')];
  const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
  const sh = (body, args = [], input = '') =>
    spawnSync('/bin/sh', ['-c', [...defs, body].join('\n'), 'sh', ...args], { input, env, encoding: 'utf8', maxBuffer: 8_000_000, timeout: 30_000 });
  const as = (args, input) => sh('as "$@"', args, input);
  const SIGNALLED = 'kill -TERM $$';

  it('arguments come through as they are', () => {
    const r = as(['/usr/bin/printf', '<%s>\\n', '-n', 'a  b', '', '$x;*']);
    assert.equal(r.stdout, '<-n>\n<a  b>\n<>\n<$x;*>\n');
    assert.equal(r.status, 0);
  });

  it('a megabyte of output comes through whole, nothing goes in, and errors are thrown away', () => {
    const big = as(['/usr/bin/perl', '-e', 'print "x" x 1048576']);
    assert.ok(big.stdout === 'x'.repeat(1048576), `${big.stdout.length} came through`);
    assert.equal(as(['/bin/cat'], 'not for it\n').stdout, '');
    const both = as(['/bin/sh', '-c', 'echo out; echo trouble >&2']);
    assert.deepEqual([both.stdout, both.stderr], ['out\n', '']);
  });

  it('0 gives 0; another status, a death by a signal and a command that is not there give 1', () => {
    const got = [['/usr/bin/true'], ['/bin/sh', '-c', 'exit 3'], ['/bin/sh', '-c', SIGNALLED], ['/made/up/nothing', 'x']].map((c) => sh('if as "$@"; then echo 0; else echo $?; fi', c).stdout.trim());
    assert.deepEqual(got, ['0', '1', '1', '1']);
  });

  it('the command leads a session of its own, with no terminal to open', () => {
    // A session's leader may not be moved to a group, which any other process may.
    // Where the tests run there may be no terminal at all, so only the session half is sure to tell the
    // lines apart; that no terminal can be had under a real sudo is row M9's to show.
    const says = 'print join(" ", getpgrp() == $$ ? "leads" : "follows", defined(setpgid(0, 0)) ? "no-session" : "session", getpgrp(), open(my $t, "+<", "/dev/tty") ? "tty" : "no-tty")';
    const r = sh('/usr/bin/perl -e \'print getpgrp(), "\\n"\'\nas "$@"', ['/usr/bin/perl', '-MPOSIX=setpgid', '-e', says]);
    const [callers, said] = r.stdout.split('\n');
    const [leads, session, group, tty] = said.split(' ');
    assert.deepEqual([leads, session, tty], ['leads', 'session', 'no-tty'], r.stdout);
    assert.notEqual(group, callers);
  });

  // The calls stand as the program writes them, with something after a status that is not 0: the trap
  // must end the run before that does.
  const CALLS = { 'on its own': 'as "$@" >/dev/null || exit 9', 'inside $( )': 'got=$(as "$@") || exit 9' };
  // A command that notes its own number, then waits.
  const WAITS = 'echo $$ >"$1"; exec /bin/sleep 20';

  // Sends `signal` to the group of a run that waits for a command, `script`, which notes a number in "$1".
  // Says how the run ended, and whether the process of that number was still there.
  async function signalled(signal, status, call, script = WAITS) {
    const note = path.join(mkTmp('signal-'), 'pid');
    const body = [...defs, `trap 'exit ${status}' ${signal}`, call, 'echo past'].join('\n');
    const waits = ['/bin/sh', '-c', script, 'sh', note];
    const child = spawn('/bin/sh', ['-c', body, 'sh', ...waits], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const ended = new Promise((resolve) => child.on('exit', (code, by) => resolve(code ?? by)));
    child.stdout.resume();
    child.stderr.resume();
    for (let i = 0; i < 200 && !(fs.existsSync(note) && fs.statSync(note).size > 0); i++) await sleep(50);
    const command = Number(fs.readFileSync(note, 'utf8'));
    process.kill(-child.pid, `SIG${signal}`);
    const got = await Promise.race([ended, sleep(5000).then(() => 'still waiting')]);
    // A killed process is there for a moment after its caller has ended, so it is given a second to go.
    const there = () => {
      try {
        return process.kill(command, 0);
      } catch (e) {
        assert.equal(e.code, 'ESRCH');
        return false;
      }
    };
    let left = there();
    for (let i = 0; i < 50 && left; i++) {
      await sleep(20);
      left = there();
    }
    // A command that outlived its caller is this row's own, and is stopped here.
    if (left) process.kill(command, 'SIGKILL');
    return [got, left];
  }

  for (const [signal, status] of [['HUP', 129], ['INT', 130], ['QUIT', 131], ['TERM', 143]]) {
    for (const [how, call] of Object.entries(CALLS)) {
      it(`${signal} to the caller's process group while a command called ${how} waits ends both`, async () => {
        assert.deepEqual(await signalled(signal, status, call), [status, false]);
      });
    }
  }

  // The sessions' account can make its command ignore a signal: the run must end all the same.
  for (const [how, call] of Object.entries(CALLS)) {
    it(`INT ends both at once although a command called ${how} ignores it`, async () => {
      assert.deepEqual(await signalled('INT', 130, call, `trap "" INT; ${WAITS}`), [130, false]);
    });
  }

  // The number noted here is a child's of the command: the stop reaches all it started, not the first alone.
  it('a stop also ends what the command itself started', async () => {
    assert.deepEqual(await signalled('INT', 130, CALLS['on its own'], '/bin/sleep 20 & echo $! >"$1"; wait'), [130, false]);
  });
});

describe('who runs it, and how', () => {
  it('T3: the shipped program, unchanged, refuses a standard account before it writes', () => {
    assert.notEqual(me, 0, 'this row is never run as root');
    const mac = makeMac();
    const there = fs.existsSync('/usr/local/lib/wideawake');
    for (const args of [['adopt'], ['install', '0.2.0', '--node', '/x'], ['remove', '0.2.0'], ['check', '/x']]) {
      const r = run(mac, args, { program: PROGRAM, admin: null });
      assert.equal(r.status, 3, r.stderr);
      assert.equal(r.stderr, `${MSG(NOT_ROOT)}\n`);
      assert.equal(r.stdout, '');
      assert.equal(fs.existsSync('/usr/local/lib/wideawake'), there);
    }
  });

  it('T4: a fake id first on PATH and the variables a caller may leave change nothing', () => {
    const without = adoptOverDenyEntry();
    assert.equal(without.status, 0, without.stderr);
    assert.deepEqual(adoptOverDenyEntry({ PATH: `${fakeIdFolder()}:/usr/bin:/bin` }), without);
    assert.deepEqual(adoptOverDenyEntry(LEFT), without);
  });

  it('T4: those variables do bite a run that keeps them, as one with the internal marker typed first does', () => {
    const r = adoptOverDenyEntry(LEFT, ['--wideawake-clean-env']);
    assert.equal(r.status, 3, r.stderr);
    assert.equal(r.stderr, `${MSG('<base>/usr/local/lib has an access-list entry that allows')}\n`);
    assert.equal(r.stdout, '');
    assert.equal(r.tree, null);
  });

  it('T5: without the number of an account that ran sudo, and one that is not root, it refuses', () => {
    const mac = makeMac();
    adopt(mac);
    const copy = personCopy(mac);
    const before = tree(mac.sys);
    for (const admin of [null, '', '0', '07', 'abc', '2147483648', '99999999999', String(me)]) {
      for (const [args, program] of [[['adopt'], copy], [['install', '0.2.0', '--node', '/x'], mac.installed]]) {
        const r = run(mac, args, { program, admin });
        assert.equal(r.status, 3, `${admin}: ${r.stderr}`);
        assert.equal(r.stderr, `${MSG(NOT_SUDO)}\n`, String(admin));
        assert.equal(r.stdout, '');
        assert.deepEqual(tree(mac.sys), before);
      }
    }
  });

  it('T6: the internal marker anywhere but first is met with the usage', () => {
    const mac = makeMac();
    adopt(mac);
    const m = '--wideawake-clean-env';
    for (const args of [['adopt', m], ['remove', m], ['check', m], ['install', '0.2.0', '--node', m], ['install', m, '--node', '/x']]) {
      usageOnly(run(mac, args), mac.sys);
    }
  });

  it('T7: with anything else it prints its number and its four uses', () => {
    const mac = makeMac();
    adopt(mac);
    const bad = [[], ['help'], ['install'], ['install', '0.2.0'], ['remove'], ['adopt', 'x'], ['check'], ['install', '0.2.0', '--node', '/x', 'more'], ['remove', '0.2.0', 'more'], ['check', '/x', 'more']];
    for (const args of bad) usageOnly(run(mac, args), mac.sys);
  });

  // Every hash is worked out with that program: without it a right copy would be told as a wrong one. The
  // copy here looks for it at a path where nothing is.
  it('T11: a macOS without /sbin/sha256 is told so by every command, before any question', () => {
    const mac = makeMac();
    adopt(mac);
    const [asks, line] = ['[ -x /sbin/sha256 ]', 'this macOS is too old: it has no /sbin/sha256'];
    const text = fs.readFileSync(mac.installed, 'utf8');
    assert.equal(text.split(asks).length, 2, `${asks} must occur once`);
    fs.writeFileSync(mac.installed, text.replace(asks, '[ -x /made/up/sha256 ]'));
    const before = tree(mac.sys);
    for (const args of [['adopt'], ['install', '0.2.0', '--node', '/x'], ['remove', '0.2.0'], ['check', '/x']]) {
      const r = run(mac, args);
      assert.deepEqual([r.status, r.stdout, r.stderr], [3, '', `${MSG(line)}\n`]);
      assert.deepEqual(tree(mac.sys), before);
    }
  });

  it('T8: an installed command run from another copy of the file is refused', () => {
    const mac = makeMac();
    adopt(mac);
    const other = path.join(mkTmp('other-'), 'installer');
    fs.copyFileSync(mac.installed, other);
    const before = tree(mac.sys);
    for (const args of [['install', '0.2.0', '--node', '/x'], ['remove', '0.2.0'], ['check', '/x']]) {
      const r = run(mac, args, { program: other });
      assert.equal(r.status, 3);
      assert.equal(r.stderr, `${MSG(`this is not the installed copy; run ${mac.sys}/installer`)}\n`);
      assert.equal(r.stdout, '');
      assert.deepEqual(tree(mac.sys), before);
    }
  });
});

// The running Node is named through a link in a folder this account can write, so the copy and the core's
// own reader both find it not clean, on any Mac.
installing('installVersion leaves the row for a running Node that is not clean, and for no other refusal', () => {
  const s = makeSource('0.2.0');
  const sys = () => path.join(fs.realpathSync(mkTmp('stand-')), 'sysroot');
  const other = installVersion(sys(), { ...s, hash: `sha256:${'0'.repeat(64)}` });
  assert.equal(other.status, 3, other.stderr);
  assert.ok(other.stderr.includes(MSG('the fetched copy of 0.2.0 is not the published one')), other.stderr);

  const link = path.join(fs.realpathSync(mkTmp('nodelink-')), 'node');
  fs.symlinkSync(process.execPath, link);
  const { execPath } = process;
  const required = process.env[REQUIRED];
  process.execPath = link;
  delete process.env[REQUIRED];
  try {
    assert.throws(() => installVersion(sys(), s), (e) => e instanceof NodeNotClean && /: Node: .+ can be written by nobody$/.test(e.message));
    // A refusal that is not the Node's, given while the Node is not clean, comes back as it is.
    let early;
    assert.doesNotThrow(() => { early = installVersion(sys(), { ...s, version: '1.2' }); });
    assert.equal(early.status, 3, early.stderr);
    assert.equal(early.stderr, `${MSG('not a version: 1.2')}\n`);
    // An administrator other than the chain's own is asked for to be refused, so that row is never left.
    const named = installVersion(sys(), s, { admin: 4243 });
    assert.equal(named.status, 3, named.stderr);
    assert.match(named.stderr, /\ninstaller: Node: .+\n$/);
  } finally {
    process.execPath = execPath;
    if (required !== undefined) process.env[REQUIRED] = required;
  }
});
