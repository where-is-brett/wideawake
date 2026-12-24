import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanEnvCarryingNothing } from '../lib/tree.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: here, encoding: 'utf8', env: cleanEnvCarryingNothing() }).trim();

function coreFiles() {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', env: cleanEnvCarryingNothing() })
    .split('\n')
    .filter((p) => p.startsWith('core/') && existsSync(`${root}/${p}`));
}

// Static imports and re-exports come from V8's own parser: it only parses, nothing is linked or run.
const PARSE_SCRIPT = [
  "const vm = process.getBuiltinModule('node:vm');",
  "const files = JSON.parse(process.getBuiltinModule('node:fs').readFileSync(0, 'utf8'));",
  'const out = {};',
  'for (const { path, text } of files) {',
  '  try { out[path] = new vm.SourceTextModule(text).moduleRequests.map((r) => r.specifier); }',
  '  catch { out[path] = null; }',
  '}',
  'process.stdout.write(JSON.stringify(out));',
].join('\n');

// files: [{ path, text }] -> Map(path -> specifiers, or null when the parser rejects the file)
export function staticSpecifiers(files) {
  const json = execFileSync(process.execPath, ['--no-warnings', '--experimental-vm-modules', '-e', PARSE_SCRIPT], {
    input: JSON.stringify(files),
    encoding: 'utf8',
  });
  return new Map(Object.entries(JSON.parse(json)));
}

function specifierOk(path, spec) {
  if (spec.startsWith('node:')) return true;
  if (spec.startsWith('./') || spec.startsWith('../')) {
    return posix.normalize(posix.join(posix.dirname(path), spec)).startsWith('core/');
  }
  return false;
}

export function findBadSpecifiers(path, specs) {
  if (specs === null) return [`${path}: does not parse`];
  return specs.filter((spec) => !specifierOk(path, spec)).map((spec) => `${path}: ${spec}`);
}

export function findBadFiles(paths) {
  return paths
    .filter((p) => /\.(js|cjs)$/.test(p))
    .map((p) => `${p}: only .mjs is allowed in core/`);
}

// Fail-closed text scan on the raw text, comments and prose included, for what the parser cannot list:
// dynamic loads (also with a comment before the parenthesis), CommonJS-style calls, loader factories, and the
// two ways to run code from a string, each flagged as a bare word.
// The keyword patterns use a bracketed first letter so this file does not match its own scan.
const DYNAMIC_FORM = /\b[i]mport\s*\(\s*([^)]*?)\s*(?:\)|$)/g;
const PLAIN_LITERAL = /^([\x27\x22])([^\x27\x22]*)\1$/;
const OTHER_FORMS = [/\b[i]mport\s*\/[\/*]/g, /\b[c]reateRequire\b/g, /\b[r]equire\s*\(/g, /\b[e]val\b/g, /\b[F]unction\b/g];

export function findBadImports(path, text) {
  const bad = [];
  const lineAt = (index) => text.slice(0, index).split('\n').length;
  for (const m of text.matchAll(DYNAMIC_FORM)) {
    const lit = PLAIN_LITERAL.exec(m[1]);
    if (lit && specifierOk(path, lit[2])) continue;
    bad.push([m.index, `${path}:${lineAt(m.index)}: ${lit ? lit[2] : m[0].replace(/\s+/g, ' ')}`]);
  }
  for (const re of OTHER_FORMS) {
    for (const m of text.matchAll(re)) bad.push([m.index, `${path}:${lineAt(m.index)}: ${m[0].replace(/\s+/g, ' ')}`]);
  }
  return bad.sort((x, y) => x[0] - y[0]).map((e) => e[1]);
}

import { NAME_LITERALS, findNames } from './names.mjs';
export { findNames } from './names.mjs';

// Fixture keywords, assembled so the fixtures are not module syntax themselves.
const IMP = 'imp' + 'ort';
const EXP = 'exp' + 'ort';
const CR = 'create' + 'Require';
const REQ = 'requ' + 'ire';
const EV = 'ev' + 'al';
const FN = 'Fun' + 'ction';
const P = 'core/scripts/lib/x.mjs';

const staticBad = (path, text) => findBadSpecifiers(path, staticSpecifiers([{ path, text }]).get(path));

test('the scan finds the core folder', () => {
  assert.ok(coreFiles().includes('core/README.md'));
});

const STATIC_BAD = [
  ['a multi-line static load of a package', `${IMP} {\n a,\n} from 'yaml';`, [`${P}: yaml`]],
  ['a package load with a line comment holding an apostrophe inside the braces', `${IMP} {\n  a, // the reader's helper\n} from 'yaml';`, [`${P}: yaml`]],
  ['a package load with a bracketed line comment inside the braces', `${IMP} {\n  a, // (old)\n} from 'yaml';`, [`${P}: yaml`]],
  ['a multi-line re-export from a package', `${EXP} {\n x\n} from 'pkg';`, [`${P}: pkg`]],
  ['a star re-export from a package', `${EXP} * from 'pkg';`, [`${P}: pkg`]],
  ['a ../ that escapes core/', `${IMP} x from '../../../outside.mjs';`, [`${P}: ../../../outside.mjs`]],
  ['a bare fs module', `${IMP} fs from 'fs';`, [`${P}: fs`]],
  ['a side-effect load of a package', `${IMP} 'side-effect';`, [`${P}: side-effect`]],
  ['text the parser rejects', `${IMP} {`, [`${P}: does not parse`]],
];
for (const [name, text, expected] of STATIC_BAD) {
  test(`static scan flags ${name}`, () => {
    assert.deepEqual(staticBad(P, text), expected);
  });
}

test('static scan accepts node: modules, files inside core/ and prose', () => {
  const text = [
    `${IMP} { readFileSync } from 'node:fs';`,
    `${IMP} { a } from './a.mjs';`,
    `${IMP} b from '../lib/b.mjs';`,
    `${EXP} { c } from './c.mjs';`,
    `// see ${IMP} (below)`,
    `const s = 'failed to ${IMP}';`,
    `// fields ${REQ} (at most) two`,
  ].join('\n');
  assert.deepEqual(staticBad(P, text), []);
});

const DYNAMIC_BAD = [
  ['a dynamic load with a template literal', `const m = await ${IMP}(\`lodash\`);`, [`${P}:1: ${IMP}(\`lodash\`)`]],
  ['a dynamic load with a variable', `const n = 'x';\nconst m = await ${IMP}(n);`, [`${P}:2: ${IMP}(n)`]],
  ['a dynamic load of a package', `await ${IMP}('left-pad');`, [`${P}:1: left-pad`]],
  ['a loader-factory call', `${CR}(${IMP}.meta.url)('left-pad');`, [`${P}:1: ${CR}`]],
  ['a CommonJS-style call', `const r = ${REQ}('left-pad');`, [`${P}:1: ${REQ}(`]],
];
for (const [name, text, expected] of DYNAMIC_BAD) {
  test(`text scan flags ${name}`, () => {
    assert.deepEqual(findBadImports(P, text), expected);
  });
}

test('text scan accepts a dynamic load inside core/, a string without a call, and import.meta', () => {
  const text = [
    `const m = await ${IMP}('./live.mjs');`,
    `const n = await ${IMP}("node:path");`,
    `const s = 'failed to ${IMP}';`,
    `${IMP}.meta.url;`,
  ].join('\n');
  assert.deepEqual(findBadImports(P, text), []);
});

const FAIL_CLOSED = [
  ['a call-like phrase in a line comment', `// see ${IMP} (below)`, [`${P}:1: ${IMP} (below)`]],
  ['a call-like phrase about requiring in a line comment', `// fields ${REQ} (at most) two`, [`${P}:1: ${REQ} (`]],
  ['a loader factory named in a block comment', `/* ${CR} is not used here */`, [`${P}:1: ${CR}`]],
  ['a load hidden between regex character classes', `/[/*]/;${IMP}('left-pad');/[*/]/`, [`${P}:1: left-pad`]],
  ['a dynamic-code call', `${EV}('1 + 1');`, [`${P}:1: ${EV}`]],
  ['an optional dynamic-code call', `${EV}?.('1 + 1');`, [`${P}:1: ${EV}`]],
  ['a constructor-style call with the new keyword', `const f = new ${FN}('return 1');`, [`${P}:1: ${FN}`]],
  ['a constructor-style call without the new keyword', `${FN}('return 1')();`, [`${P}:1: ${FN}`]],
  ['a block comment between the load keyword and the parenthesis', `${IMP}/**/('left-pad');`, [`${P}:1: ${IMP}/*`]],
  ['a line comment between the load keyword and the parenthesis', `${IMP} //x\n('left-pad');`, [`${P}:1: ${IMP} //`]],
];
for (const [name, text, expected] of FAIL_CLOSED) {
  test(`text scan flags ${name}`, () => {
    assert.deepEqual(findBadImports(P, text), expected);
  });
}

test('a regex literal with a double quote and a line comment scans clean', () => {
  const text = `const r = /^Name, "(.+)", (\\d{4})$/; // note\nconst n = 1;`;
  assert.deepEqual(findBadImports(P, text), []);
});

const UNSAFE_REGEX_FORMS = [
  ['a quoted regex then a comment then a dynamic load', `const r = /"/; // x\nawait ${IMP}(spec);`],
  ['a quoted regex then a string holding slashes then a dynamic load on the same line', `const r = /"/; const u = "a//b"; await ${IMP}(spec);`],
];
for (const [name, text] of UNSAFE_REGEX_FORMS) {
  test(`text scan never reports ${name} as clean`, () => {
    assert.notDeepEqual(findBadImports(P, text), []);
  });
}

test('only .mjs files are allowed in core/', () => {
  assert.deepEqual(findBadFiles(['core/a.js', 'core/b.cjs', 'core/c.mjs', 'core/README.md']), [
    'core/a.js: only .mjs is allowed in core/',
    'core/b.cjs: only .mjs is allowed in core/',
  ]);
});

test('name scan flags every banned piece and passes a clean line', () => {
  for (const literal of NAME_LITERALS) {
    assert.deepEqual(findNames(P, `ok\nsome ${literal} here`), [`${P}:2`], literal);
  }
  assert.deepEqual(findNames(P, 'Marlo runs a tea stand\nsecond line'), []);
});

test('core has only .mjs files', () => {
  assert.deepEqual(findBadFiles(coreFiles()), []);
});

test('core imports only node: modules and its own files', () => {
  const files = coreFiles().filter((p) => p.endsWith('.mjs')).map((path) => ({ path, text: readFileSync(`${root}/${path}`, 'utf8') }));
  const statics = staticSpecifiers(files);
  const bad = [];
  for (const { path, text } of files) bad.push(...findBadSpecifiers(path, statics.get(path)), ...findBadImports(path, text));
  assert.deepEqual(bad, []);
});

// A version's tests are not part of what runs, so nothing that runs may need them.
test('no shipped core file loads from core/scripts/test/', () => {
  const loadsFromTests = (files) => {
    const statics = staticSpecifiers(files);
    return files.flatMap(({ path, text }) => {
      const dynamic = [...text.matchAll(DYNAMIC_FORM)].flatMap((m) => PLAIN_LITERAL.exec(m[1])?.[2] ?? []);
      return [...(statics.get(path) ?? []), ...dynamic]
        .filter((spec) => spec.startsWith('.') && posix.join(posix.dirname(path), spec).startsWith('core/scripts/test/'))
        .map((spec) => `${path}: ${spec}`);
    });
  };
  const made = 'core/scripts/main.mjs';
  for (const text of [`${IMP} { t } from './test/a.test.mjs';`, `await ${IMP}('./test/a.test.mjs');`]) {
    assert.deepEqual(loadsFromTests([{ path: made, text }]), [`${made}: ./test/a.test.mjs`]);
  }
  const shipped = coreFiles().filter((p) => p.endsWith('.mjs') && !p.startsWith('core/scripts/test/'));
  assert.deepEqual(loadsFromTests(shipped.map((path) => ({ path, text: readFileSync(`${root}/${path}`, 'utf8') }))), []);
});

test('core names no project, person or machine', () => {
  const bad = [];
  for (const path of coreFiles()) bad.push(...findNames(path, readFileSync(`${root}/${path}`, 'utf8')));
  assert.deepEqual(bad, []);
});
