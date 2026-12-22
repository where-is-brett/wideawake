import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { COURIER_ROUTES, checkInstalled, courierCodeLines, courierRouteFindings, courierRoutes } from './installed-files.ts';

// The routes guard: the shipped courier names only the routes the Worker has. Its own file: the approved stub trees
// of installed-files.test.ts (which have no route in them) stay as they are.

const repo = join(import.meta.dirname, '..');
const COURIER = readFileSync(join(repo, 'mac', 'courier', 'courier'), 'utf8');
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function tree(files: Record<string, string>): string {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'inst-routes-'));
  dirs.push(dir);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  return dir;
}

test('COURIER_ROUTES is the eleven routes, as written', () => {
  expect([...COURIER_ROUTES].sort()).toEqual(['answer-receipts', 'answers', 'display', 'heavy', 'heavy-receipts', 'messages', 'pending-key', 'receipts', 'replies', 'settle', 'waiting']);
});

test('courierRoutes of the shipped courier equals COURIER_ROUTES as a set', () => {
  const found = courierRoutes(COURIER);
  expect([...found].sort()).toEqual([...COURIER_ROUTES].sort());
  expect(new Set(found).size).toBe(found.length);
});

test('courierRoutes reads both forms, without repeats, in order of first use', () => {
  expect(courierRoutes("call GET b ''\nx\ncall PUT a .send\nroute=c\ncall POST b\n  case $k in r) route=a ;; s) route=d ;; esac\n")).toEqual(['b', 'a', 'c', 'd']);
  expect(courierRoutes('route=z\ncall GET y')).toEqual(['z', 'y']);
  expect(courierRoutes('call POST $route .send\nroute=$x\ncall get lower')).toEqual([]);
  expect(courierRoutes('call DELETE gone')).toEqual([]);
});

test('the shipped courier passes the guard (a pin: it names no route outside the list)', () => {
  expect(checkInstalled(tree({ 'mac/courier/courier': COURIER }))).toEqual([]);
});

test('a copy with call GET verifier-report added is reported, once', () => {
  const root = tree({ 'mac/courier/courier': `${COURIER}\ncall GET verifier-report ''\ncall PUT verifier-report .send\n` });
  expect(checkInstalled(root)).toEqual(['mac/courier/courier: names route verifier-report']);
});

test('a route named in the outbox case is held too', () => {
  const root = tree({ 'mac/courier/courier': `${COURIER}\ncase $kind in other) route=sneak-out ;; esac\n` });
  expect(checkInstalled(root)).toEqual(['mac/courier/courier: names route sneak-out']);
});

test('each unlisted route is its own finding, in order of first use', () => {
  const root = tree({ 'mac/courier/courier': `${COURIER}\ncall GET beta ''\ncall GET alpha ''\n` });
  expect(checkInstalled(root)).toEqual(['mac/courier/courier: names route beta', 'mac/courier/courier: names route alpha']);
});

test('only the courier is held to the list: another installed script naming a route is not reported', () => {
  const root = tree({ 'mac/courier/wake': '#!/bin/zsh -f\npath=()\ncall GET verifier-report\n' });
  expect(checkInstalled(root)).toEqual([]);
});

test('a call POST with a route not on the list is reported on its own', () => {
  const root = tree({ 'mac/courier/courier': `${COURIER}\ncall POST verifier-report .send\n` });
  expect(checkInstalled(root)).toEqual(['mac/courier/courier: names route verifier-report']);
  expect(courierRoutes('call POST verifier-report .send')).toEqual(['verifier-report']);
});

// The spellings a route could take without being a bare literal on a call line, or a way round the call.
const SPELLINGS: [string, string][] = [
  ['a double-quoted route', `call GET "verifier-report" ''`],
  ['a single-quoted route', `call GET 'verifier-report' ''`],
  ['a route in a variable', `call GET $r ''`],
  ['a route in a braced variable', 'call GET ${r} \'\''],
  ['two spaces', `call  GET verifier-report ''`],
  ['a tab', `call\tGET verifier-report ''`],
  ['an upper-case route', `call GET Verifier-Report ''`],
  ['DELETE', `call DELETE verifier-report ''`],
  ['the method in a variable', `call $m verifier-report ''`],
  ['call held in a variable', `c=call; $c GET verifier-report ''`],
  ['a direct curl at a route', `$CURL -q https://$S_HOST/mac/verifier-report`],
  ['a second URL for a route', `x=https://$S_HOST/mac/verifier-report`],
  ['a double-quoted route assignment', `route="verifier-report"`],
  ['a single-quoted route assignment', `route='verifier-report'`],
  ['an appended route assignment', `route+=-verifier-report`],
  ['a route assignment from a variable', `route=a$b`],
  ['a route cut short by an underscore', `call GET answers_x ''`],
  ['a route cut short by a dot', `call GET answers.json ''`],
  ['a route cut short by a path', `call GET answers/../verifier-report ''`],
  ['a route cut short by a semicolon', `call GET waiting;rm ''`],
  ['curl named by its path', `/usr/bin/curl -q https://x`],
];

test('the shipped courier has none of those spellings (the guard\'s pin)', () => {
  expect(courierRouteFindings(COURIER)).toEqual([]);
});

test.each(SPELLINGS)('%s is reported', (_name, line) => {
  const root = tree({ 'mac/courier/courier': `${COURIER}\n${line}\n` });
  const found = checkInstalled(root);
  expect(found.length).toBeGreaterThan(0);
  expect(found.every((m) => m.startsWith('mac/courier/courier'))).toBe(true);
  expect(found.some((m) => /^mac\/courier\/courier(:\d+)?: (names|call|route|\/mac\/|curl|eval|word)/.test(m))).toBe(true);
});

test('a comment may name a call, a route or /mac/ (only code lines are read)', () => {
  const root = tree({ 'mac/courier/courier': `${COURIER}\n# call GET verifier-report; route=x; https://h/mac/y; curl\n` });
  expect(checkInstalled(root)).toEqual([]);
});

test('the call line, its URL and the route assignment the shipped courier has are each accepted', () => {
  const url = '  CODE=$(print -r -- $CFG | $CURL $a https://$S_HOST/mac/$route 2>&-)';
  const local = '  local method=$1 route=$2 body=$3 ofd';
  expect(courierRouteFindings(`readonly CURL=/usr/bin/curl SECURITY=/usr/bin/security\ncall() {\n${local}\n${url}\n}\ncall GET waiting ''\ncall POST $route .send\n  case $k in a) route=replies ;; b) route=settle ;; esac`)).toEqual([]);
});

// Second round: spellings that name `route` or `call` in some other way. The word `route` may appear on a code line only on
// the `local` line inside call(), the URL line, `route=<literal>` in the outbox's case, and one `call POST $route .send`.
const WAYS: [string, string][] = [
  ['a wrapper that reuses the local line', `g() {\n  local method=$1 route=$2 body=$3 ofd\n  call POST $route $body\n}\ng POST verifier-report .send`],
  ['a multi-line for route in', `for route in verifier-report\ndo\n  call GET $route ''\ndone`],
  ['read route', `read route <<< verifier-report\ncall GET $route ''`],
  ['print -v route', `print -v route verifier-report\ncall GET $route ''`],
  ['a route subscript assignment', `route[1,-1]=verifier-report\ncall GET $route ''`],
  ['a ::= expansion', `: \${route::=verifier-report}\ncall GET $route ''`],
  ['alias -g', `alias -g waiting=verifier-report\ncall GET waiting ''`],
  ['eval of a call split by quotes', `eval "ca""ll GET verifier-report ''"`],
  ['a # line in a quoted string fed to eval', `cmd='\n#call GET verifier-report x\n'\neval \${cmd//\\#/}`],
  ['a # line in a here-doc', `cat <<EOF\n#call GET verifier-report x\nEOF`],
  ['a call split by empty quotes', `ca''ll GET verifier-report ''`],
  ['a call built with an empty-name default', `c\${:-all} GET verifier-report ''`],
];

test.each(WAYS)('%s is reported', (_name, text) => {
  const root = tree({ 'mac/courier/courier': `${COURIER}\n${text}\n` });
  const found = checkInstalled(root);
  expect(found.some((m) => /^mac\/courier\/courier(:\d+)?: (names|call|route|\/mac\/|curl|eval|word)/.test(m)), found.join('\n')).toBe(true);
});

test('a second call POST $route .send is reported', () => {
  const root = tree({ 'mac/courier/courier': `${COURIER}\ncall POST $route .send\n` });
  expect(checkInstalled(root).some((m) => /^mac\/courier\/courier:\d+: route /.test(m))).toBe(true);
});

test('the local line outside call() is reported, and the one inside is not', () => {
  const found = courierRouteFindings(`${COURIER}\n  local method=$1 route=$2 body=$3 ofd\n`);
  expect(found).toHaveLength(1);
});

test('the shipped courier: the comment lines are exactly the lines that begin with #', () => {
  const codeAt = new Set(courierCodeLines(COURIER).map(([n]) => n));
  const lines = COURIER.split('\n');
  for (const [i, l] of lines.entries()) expect(codeAt.has(i + 1), `${i + 1}: ${l.slice(0, 40)}`).toBe(!l.trimStart().startsWith('#'));
});

test('a # line inside an open quote or a here-doc is code', () => {
  const at = (t: string) => courierCodeLines(t).map(([n]) => n);
  expect(at("a='\n#x\n'\n#y\nb")).toEqual([1, 2, 3, 5]);
  expect(at('cat <<EOF\n#x\nEOF\n#y')).toEqual([1, 2, 3]);
  expect(at('x="a\n#x"\n#y')).toEqual([1, 2]);
  expect(at("echo 'a' # it's\n#y")).toEqual([1]);
  expect(at("echo it's # no\n#y")).toEqual([1, 2]);
  expect(at('echo $#\nx=${#a}\ny=a(#c13)\n#z')).toEqual([1, 2, 3]);
});

test.each([
  ['a variable in the case', 'case $kind in a) route=$x ;; esac'],
  ['a quoted literal in the case', 'case $kind in a) route="x" ;; esac'],
  ['an appended literal in the case', 'case $kind in a) route+=x ;; esac'],
  ['a route used in the case head', 'case $route in a) route=settle ;; esac'],
])('%s is reported', (_name, line) => {
  const found = courierRouteFindings(`${COURIER}\n${line}\n`);
  expect(found.some((m) => /^\d+: route /.test(m)), found.join('\n')).toBe(true);
});

test('eval alone is reported', () => {
  const found = courierRouteFindings(`${COURIER}\neval "$x"\n`);
  expect(found).toHaveLength(1);
  expect(found[0]).toMatch(/^\d+: eval or alias is named$/);
});

// Third round: the forms the re-review found past the second round.
const THIRD: [string, string][] = [
  ['D1: a # call line in a $\'…\' string whose \\\' does not close it', `x=$'\\'\n#$(call GET verifier-report x)\n' # '\n: \${(e)x}`],
  ['H1: a here-doc whose delimiter is backslash-quoted', `read -r -d '' x <<\\EOF\n#$(call GET verifier-report x)\nEOF\n: \${(e)x}`],
  ['H2: a here-doc whose delimiter is quoted in pieces', `read -r -d '' x <<'E'OF\n#$(call GET verifier-report x)\nE\nEOF\n: \${(e)x}`],
  ['H3: a here-doc closed early by an indented delimiter line', `read -r -d '' x <<'EOF'\n#$(call GET verifier-report x)\n  EOF\nEOF\n: \${(e)x}`],
  ['T3: route tied to an upper-case name', `local -T ROUTE route\nROUTE=verifier-report\ncall POST $route .send`],
  ['T4: print -v with a backslash in the name', `print -v rout\\e verifier-report`],
  ['T5: typeset with quotes in the name', `typeset r'oute'=verifier-report`],
  ['T6: read with a backslash in the name', `read rout\\e <<< verifier-report`],
  ['E2: the (e) parameter flag', `x='$(c'"all GET verifier-report x)"\n: \${(e)x}`],
  ['functions[ holding a call written in pieces', `functions[g]='c'"all GET verifier-report x"; g`],
  ['a dot command reading a process substitution', `. <(print -r -- 'c'"all GET verifier-report x")`],
  ['source of a process substitution', `source <(print -r -- 'c'"all GET verifier-report x")`],
  ['eval with a backslash in its name', `e\\val "c"'all GET verifier-report x'`],
  ['call with a quoted piece, double', `c"all" GET verifier-report ''`],
  ['call with a quoted piece, single', `ca'll' GET verifier-report ''`],
  ['call with a backslash', `c\\all GET verifier-report ''`],
];

test.each(THIRD)('%s is reported', (_name, text) => {
  const found = courierRouteFindings(`${COURIER}\n${text}\n`);
  expect(found.length, text).toBeGreaterThan(0);
  expect(found.some((m) => /^\d+: (call|route|eval|word|\/mac\/|curl)/.test(m)), found.join('\n')).toBe(true);
});

test('the lexer: $\'…\' keeps \\\' inside the string', () => {
  const at = (t: string) => courierCodeLines(t).map(([n]) => n);
  expect(at("x=$'\\'\n#c\n' # '\n#d")).toEqual([1, 2, 3]);
});

test('the lexer: a here-doc delimiter is read with its quoting removed', () => {
  const at = (t: string) => courierCodeLines(t).map(([n]) => n);
  expect(at('cat <<\\EOF\n#x\nEOF\n#y')).toEqual([1, 2, 3]);
  expect(at("cat <<'E'OF\n#x\nE\n#y\nEOF\n#z")).toEqual([1, 2, 3, 4, 5]);
  expect(at('cat <<"EOF"\n#x\nEOF\n#y')).toEqual([1, 2, 3]);
});

test('the lexer: a here-doc ends only on its exact delimiter line; <<- strips leading tabs only', () => {
  const at = (t: string) => courierCodeLines(t).map(([n]) => n);
  expect(at("cat <<'EOF'\n#x\n  EOF\n#y\nEOF\n#z")).toEqual([1, 2, 3, 4, 5]);
  expect(at('cat <<EOF\n#x\nEOF \n#y\nEOF\n#z')).toEqual([1, 2, 3, 4, 5]);
  expect(at('cat <<-EOF\n#x\n\tEOF\n#y')).toEqual([1, 2, 3]);
  expect(at('cat <<-EOF\n#x\n  EOF\n#y\nEOF\n#z')).toEqual([1, 2, 3, 4, 5]);
});

test('a comment still may name a call, a route or an eval word (only code lines are read)', () => {
  const root = tree({ 'mac/courier/courier': `${COURIER}\n# eval alias source functions[x] \${(e)y} call GET verifier-report; route=x\n` });
  expect(checkInstalled(root)).toEqual([]);
});

test.each([
  ['an upper-case ROUTE assignment alone', 'ROUTE=verifier-report'],
  ['a tied local declaration alone', 'local -T ROUTE route'],
  ['a mixed-case Route word', 'read Route <<< verifier-report'],
])('%s is reported', (_name, text) => {
  const found = courierRouteFindings(`${COURIER}\n${text}\n`);
  expect(found.some((m) => /^\d+: route /.test(m)), found.join('\n')).toBe(true);
});

test.each([
  ['source', 'source $f'],
  ['a dot command', '. $f'],
  ['a dot command after a semicolon', 'true; . $f'],
  ['the (e) flag', 'y=${(e)x}'],
  ['the (e) flag among others', 'y=${(@Oe)x}'],
  ['functions[', 'functions[g]=$x'],
])('%s alone is reported as eval', (_name, text) => {
  const found = courierRouteFindings(`${COURIER}\n${text}\n`);
  expect(found).toHaveLength(1);
  expect(found[0]).toMatch(/^\d+: eval is named in another form/);
});

test('the lexer: a plain << here-doc is not closed by a tab-indented delimiter', () => {
  const at = (t: string) => courierCodeLines(t).map(([n]) => n);
  expect(at('cat <<EOF\n#x\n\tEOF\n#y\nEOF\n#z')).toEqual([1, 2, 3, 4, 5]);
});
