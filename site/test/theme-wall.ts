// Test helper only: the wall round a theme's files. It reads them and never runs them. It guards against mistakes, not
// against hostile code: a name worked out at run time is not caught.
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { API } from 'typescript/unstable/sync';
import { createVirtualFileSystem } from 'typescript/unstable/fs';
import * as ast from 'typescript/unstable/ast';

/** The globals a theme's script may name. Numbers, maths, frames and sizes. */
export const GLOBALS: readonly string[] = [
  'Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'Map', 'Set', 'JSON', 'Infinity', 'NaN', 'undefined',
  'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'ResizeObserver',
];
/** The properties a theme's script may not read by name. */
export const PROPERTIES: readonly string[] = [
  'ownerDocument', 'defaultView', 'constructor', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'dispatchEvent', 'click',
  'getRootNode', 'closest', 'parentNode', 'parentElement',
];
/** The one module outside its own folder that a theme may import. */
const KIT = 'look/theme-kit.js';
const MOST_FILES = 4;

/** The fixed variables of a theme: those the first block of base.css gives a default. */
export function themeVariables(): Set<string> {
  const css = readFileSync(join(__dirname, '..', 'public', 'app', 'look', 'base.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const block = /:root\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
  return new Set([...block.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]!));
}

// ------------------------------------------------------------------------------------------------------------- scripts

type Parsed = { name: string; source: any; checker: any; broken: boolean };

/** Parses each text with TypeScript's own parser, in memory, each as a module of its own, and hands them to `read`. */
function parsed<T>(codes: [string, string][], read: (files: Parsed[]) => T): T {
  if (codes.length === 0) return read([]);
  const paths = codes.map((_, i) => `/wall/${i}.ts`);
  const files: Record<string, string> = {
    '/wall/tsconfig.json': JSON.stringify({
      compilerOptions: { noLib: true, noResolve: true, types: [], moduleDetection: 'force', target: 'esnext', module: 'esnext' },
      files: paths.map((p) => posix.basename(p)),
    }),
  };
  codes.forEach(([, code], i) => (files[paths[i]!] = code));
  const api = new API({ cwd: '/wall', fs: createVirtualFileSystem(files) });
  try {
    const project = api.updateSnapshot({ openProjects: ['/wall/tsconfig.json'] }).getProjects()[0]!;
    return read(
      codes.map(([name], i) => {
        const source = project.program.getSourceFile(paths[i]!);
        if (source === undefined) throw new Error('the parser gave no file for ' + name);
        return { name, source, checker: project.checker, broken: project.program.getSyntacticDiagnostics(paths[i]!).length > 0 };
      }),
    );
  } finally {
    api.close();
  }
}

function walk(node: any, each: (node: any) => void) {
  each(node);
  node.forEachChild((child: any) => {
    walk(child, each);
  });
}

/** The text of a name that is written out: an identifier or a string literal. Null for one worked out at run time. */
const written = (n: any): string | null =>
  n !== undefined && (ast.isIdentifier(n) || ast.isStringLiteral(n) || ast.isNoSubstitutionTemplateLiteral(n)) ? n.text : null;

const isDynamicImport = (n: any) => ast.isCallExpression(n) && n.expression.kind === ast.SyntaxKind.ImportKeyword;

/** Whether an identifier only names a property, a label or the other module's export, and reads nothing by that name. */
function namesOnly(n: any): boolean {
  const p = n.parent;
  return (
    (ast.isPropertyAccessExpression(p) && p.name === n) ||
    (ast.isPropertyAssignment(p) && p.name === n) ||
    (ast.isBindingElement(p) && p.propertyName === n) ||
    (ast.isImportSpecifier(p) && p.propertyName === n) ||
    (ast.isLabeledStatement(p) && p.label === n) ||
    ast.isBreakStatement(p) ||
    ast.isContinueStatement(p) ||
    ast.isMetaProperty(p)
  );
}

// --------------------------------------------------------------------------------------------- the names of the page

const APP = join(__dirname, '..', 'public', 'app');
const DATA_NAME = /(?<![\w-])data-[a-z0-9]+(?:-[a-z0-9]+)*/g;
const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());

/** Every `data-` and `aria-` name that stands in the base's own files, the themes' folders left out. */
export function baseNames(): { data: string[]; aria: string[] } {
  const data = new Set<string>();
  const aria = new Set<string>();
  for (const file of readdirSync(APP, { recursive: true }) as string[]) {
    if (file.startsWith('themes') || !/\.(js|css)$/.test(file)) continue;
    const text = readFileSync(join(APP, file), 'utf8');
    for (const [name] of text.matchAll(DATA_NAME)) data.add(name);
    for (const [, name] of text.matchAll(/\bdataset\.(\w+)/g)) data.add('data-' + kebab(name!));
    for (const [name] of text.matchAll(/(?<![\w-])aria-[a-z]+/g)) aria.add(name);
  }
  return { data: [...data].sort(), aria: [...aria].sort() };
}

/** The selectors written out in a call of `closest` or `matches` that go by a `data-` or `aria-` name. */
export function namedSelectors(code: string): string[] {
  const calls = code.matchAll(/\.\s*(?:closest|matches)\s*(?:\?\.)?\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g);
  return [...calls].map((m) => m[2]!).filter((selector) => /\[\s*(data|aria)-/.test(selector));
}

/** What a value may read as, `\0` standing for a part that is worked out at run time. */
function texts(n: any): string[] {
  const join = (a: string[], b: string[]) => a.flatMap((x) => b.map((y) => x + y)).slice(0, 64);
  if (n === undefined) return ['\0'];
  if (ast.isStringLiteral(n) || ast.isNoSubstitutionTemplateLiteral(n)) return [n.text];
  if (ast.isParenthesizedExpression(n)) return texts(n.expression);
  if (ast.isConditionalExpression(n)) return [...texts(n.whenTrue), ...texts(n.whenFalse)];
  if (ast.isTemplateExpression(n)) {
    return (n.templateSpans as any).reduce((all: string[], s: any) => join(join(all, texts(s.expression)), [s.literal.text]), [(n.head as any).text]);
  }
  if (ast.isBinaryExpression(n)) {
    const op = n.operatorToken.kind;
    if (op === ast.SyntaxKind.PlusToken) return join(texts(n.left), texts(n.right));
    if (op === ast.SyntaxKind.BarBarToken || op === ast.SyntaxKind.QuestionQuestionToken) return [...texts(n.left), ...texts(n.right)];
    if (op === ast.SyntaxKind.AmpersandAmpersandToken) return ['\0', ...texts(n.right)];
  }
  return ['\0'];
}

/** The values a node writes into a class: by `h` or `draw`, `className`, `classList` or `setAttribute`. */
function classValues(n: any, builders: Set<string>): any[] {
  const member = (x: any): string | null =>
    x === undefined ? null
      : ast.isPropertyAccessExpression(x) ? (x.name as any).text : ast.isElementAccessExpression(x) ? written(x.argumentExpression) : null;
  if (ast.isBinaryExpression(n)) {
    const op = n.operatorToken.kind;
    const sets = op === ast.SyntaxKind.EqualsToken || op === ast.SyntaxKind.PlusEqualsToken;
    return sets && member(n.left) === 'className' ? [n.right] : [];
  }
  if (!ast.isCallExpression(n)) return [];
  const callee: any = n.expression;
  const args: any[] = [...(n.arguments as any)];
  const called = ast.isIdentifier(callee) ? callee.text : member(callee);
  if (called !== null && builders.has(called)) {
    const attrs = args[1];
    if (attrs === undefined || !ast.isObjectLiteralExpression(attrs)) return [];
    return (attrs.properties as any)
      .filter((p: any) => ast.isPropertyAssignment(p) && written(p.name) === 'class')
      .map((p: any) => p.initializer);
  }
  if (called === 'setAttribute') return written(args[0]) === 'class' ? [args[1]] : [];
  if (ast.isIdentifier(callee) || member(callee.expression) !== 'classList') return [];
  if (called === 'toggle') return args.slice(0, 1);
  return called === 'add' || called === 'replace' ? args : [];
}

// ------------------------------------------------------------------------------------------------------------- findings

function scriptFindings(file: Parsed, id: string): string[] {
  const out = new Set<string>();
  const say = (what: string) => out.add(`${file.name}: ${what}`);
  if (file.broken) say('does not parse');
  const own = `themes/${id}/`;
  const from = (specifier: any) => {
    const to = written(specifier);
    if (to === null) return;
    const at = /^\.\.?\//.test(to) ? posix.join(posix.dirname(own + file.name), to) : to;
    if (!at.startsWith(own) && at !== KIT) say(`import from outside the folder: ${to}`);
  };
  const local = (symbol: any) => symbol !== undefined && symbol.declarations.some((d: any) => d.path === file.source.path);
  const global = (name: string, symbol: any) => {
    if (!local(symbol) && !GLOBALS.includes(name)) say(`global not on the list: ${name}`);
  };
  const property = (name: string | null) => {
    if (name !== null && PROPERTIES.includes(name)) say(`property not allowed: ${name}`);
  };
  /** An object's keys: `Object.assign` would set them on an element, and a pattern on the left of `=` would read them. */
  const keys = (object: any) => {
    for (const { name } of object.properties) {
      if (name !== undefined) property(written(ast.isComputedPropertyName(name) ? name.expression : name));
    }
  };
  /** `setAttribute` with a written first word that puts in a style or a handler. */
  const attribute = (call: any) => {
    const callee: any = call.expression;
    const called = ast.isPropertyAccessExpression(callee)
      ? (callee.name as any).text
      : ast.isElementAccessExpression(callee) ? written(callee.argumentExpression) : null;
    const name = called === 'setAttribute' ? written(call.arguments[0]) : null;
    if (name !== null && /^(style$|on)/i.test(name)) say(`attribute not allowed: ${name}`);
  };
  /** The names under which `h` and `draw` are called here. */
  const builders = new Set(['h', 'draw']);
  walk(file.source, (n) => {
    if (ast.isImportSpecifier(n) && builders.has(written(n.propertyName) ?? '')) builders.add((n.name as any).text);
  });
  const { data } = baseNames();
  const classes = (n: any) => {
    for (const text of classValues(n, builders).flatMap(texts)) {
      for (const word of text.split(/\s+/)) {
        // A word that begins with a part worked out at run time cannot be judged.
        if (word !== '' && !word.startsWith('\0') && !word.startsWith(`${id}-`)) say(`a class without the theme's prefix: ${word.split('\0')[0]}`);
      }
    }
  };
  /** A `data-` name of the base's, in a text, a key or after `dataset`. */
  const named = (n: any) => {
    const text: string | null =
      ast.isStringLiteral(n) || ast.isNoSubstitutionTemplateLiteral(n) || ast.isTemplateHead(n) || ast.isTemplateMiddle(n) || ast.isTemplateTail(n)
        ? n.text
        : ast.isPropertyAccessExpression(n) && ast.isPropertyAccessExpression(n.expression) && (n.expression.name as any).text === 'dataset'
          ? 'data-' + kebab((n.name as any).text)
          : null;
    for (const [name] of text?.matchAll(DATA_NAME) ?? []) if (data.includes(name)) say(`a data- name of the base's: ${name}`);
  };
  walk(file.source, (n) => {
    classes(n);
    named(n);
    if (ast.isObjectLiteralExpression(n)) keys(n);
    if (ast.isCallExpression(n)) attribute(n);
    if (ast.isMetaProperty(n) && n.keywordToken === ast.SyntaxKind.ImportKeyword) say('import.meta');
    if (ast.isImportDeclaration(n) || ast.isExportDeclaration(n)) from(n.moduleSpecifier);
    else if (isDynamicImport(n)) say('dynamic import');
    else if (ast.isPropertyAccessExpression(n)) property(n.name.text);
    else if (ast.isElementAccessExpression(n)) {
      const at: any = n.argumentExpression;
      if (ast.isStringLiteral(at) || ast.isNoSubstitutionTemplateLiteral(at)) property(at.text);
    } else if (ast.isBindingElement(n) && ast.isObjectBindingPattern(n.parent)) {
      property(written(n.propertyName ?? n.name));
    } else if (ast.isExportSpecifier(n)) {
      // `export { name }` with no other module reads the name here.
      const whole: any = n.parent.parent;
      const read: any = n.propertyName ?? n.name;
      if (whole.moduleSpecifier === undefined) global(read.text, file.checker.getExportSpecifierLocalTargetSymbol(n));
    } else if (ast.isShorthandPropertyAssignment(n)) {
      global((n.name as any).text, file.checker.getShorthandAssignmentValueSymbol(n));
    } else if (ast.isIdentifier(n)) {
      const p: any = n.parent;
      if (ast.isExportSpecifier(p) || ast.isShorthandPropertyAssignment(p) || namesOnly(n)) return;
      global(n.text, file.checker.getSymbolAtLocation(n));
    }
  });
  return [...out];
}

/** Each `import(` in the text, with whether its path is written out. */
export function dynamicImports(code: string): { literal: boolean }[] {
  return parsed([['file', code]], ([file]) => {
    const out: { literal: boolean }[] = [];
    walk(file!.source, (n) => {
      if (!isDynamicImport(n)) return;
      const path: any = n.arguments[0];
      out.push({ literal: path !== undefined && (ast.isStringLiteral(path) || ast.isNoSubstitutionTemplateLiteral(path)) });
    });
    return out;
  });
}

// ---------------------------------------------------------------------------------------------------------- stylesheet

const STRINGS = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;

/** Comments out; a string is left as it is, whatever it holds. */
const uncommented = (css: string) => css.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\*[\s\S]*?\*\//g, (_, text) => text ?? ' ');

/** Splits at `sep`, but not inside a string, a bracket or a block. */
function split(text: string, sep: (c: string) => boolean): string[] {
  const out = [''];
  let depth = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote !== '') {
      if (c === '\\') out[out.length - 1] += text[i++]!;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && sep(c)) {
      out.push('');
      continue;
    }
    out[out.length - 1] += text[i] ?? '';
  }
  return out;
}

/** The statements of a sheet or of a block: a rule with its body, or a line that ends with a semicolon (body null). */
function statements(css: string): { head: string; body: string | null }[] {
  const out: { head: string; body: string | null }[] = [];
  let head = '';
  let depth = 0;
  let body = '';
  let quote = '';
  for (let i = 0; i < css.length; i++) {
    const c = css[i]!;
    let take = c;
    if (quote !== '') {
      if (c === '\\') take += css[++i] ?? '';
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '{') {
      if (depth++ === 0) continue;
    } else if (c === '}') {
      if (--depth === 0) {
        out.push({ head: head.trim(), body });
        head = body = '';
        continue;
      }
    } else if (c === ';' && depth === 0) {
      out.push({ head: head.trim(), body: null });
      head = '';
      continue;
    }
    if (depth === 0) head += take;
    else body += take;
  }
  if (head.trim() !== '') out.push({ head: head.trim(), body: depth > 0 ? body : null });
  return out;
}

function sheetFindings(name: string, text: string, id: string): string[] {
  const out: string[] = [];
  const say = (what: string) => out.push(`${name}: ${what}`);
  const css = uncommented(text);
  const variables = themeVariables();
  const scope = new RegExp(`^:root\\[data-theme=(["']?)${id}\\1\\]`);

  /** `rootBlock`: the rule's selectors name the root alone, which may hold variables only. */
  const declarations = (body: string, rootBlock: boolean) => {
    if (statements(body).some((s) => s.body !== null)) say('a rule inside a rule');
    for (const line of split(body, (c) => c === ';')) {
      const at = line.indexOf(':');
      if (at < 0 || line.includes('{')) continue;
      const property = line.slice(0, at).trim();
      const value = line.slice(at + 1).replace(/!\s*important\s*$/i, '').trim();
      if (property.startsWith('--')) {
        if (!variables.has(property)) say(`variable not in the list: ${property}`);
      } else if (rootBlock) say(`the root may set variables only, not ${property}`);
      for (const [, used] of value.replace(STRINGS, '""').matchAll(/var\(\s*(--[^\s,)]+)/gi)) {
        if (!variables.has(used!)) say(`variable not in the list: ${used}`);
      }
      if (/^list-style(-type)?$/i.test(property) && value.match(STRINGS)?.some((s) => /[\p{L}\\]/u.test(s))) {
        say(`a list marker with words: ${value}`);
      }
      // Empty, or marks with no letter and no escape that could spell one.
      if (property.toLowerCase() === 'content' && !/^(none|normal|(["'])[^\p{L}\\]*\2)$/u.test(value)) say(`content with words: ${value}`);
    }
  };

  /** Each part of a selector, between the combinators, carries a class of the theme's own, and no other class or id. */
  const prefixed = (selector: string) => {
    const rest = selector.replace(scope, '').trim();
    const compounds = split(rest, (c) => /[\s>+~]/.test(c)).filter((c) => c !== '');
    return (
      compounds.length > 0 &&
      compounds.every((compound) => {
        const bare = compound.replace(STRINGS, '""');
        const classes = [...bare.matchAll(/\.([\w-]+)/g)].map((m) => m[1]!);
        return classes.length > 0 && classes.every((c) => c.startsWith(`${id}-`)) && !/#[\w-]/.test(bare);
      })
    );
  };

  const sheet = (rules: string) => {
    for (const { head, body } of statements(rules)) {
      if (/^@import\b/i.test(head)) say('@import');
      else if (/^@media\b/i.test(head) && body !== null) sheet(body);
      else if (/^@keyframes\b/i.test(head) && body !== null) {
        if (!head.replace(/^@keyframes\s+/i, '').startsWith(`${id}-`)) say(`selector without the theme's prefix: ${head}`);
        for (const step of statements(body)) declarations(step.body ?? '', false);
      } else if (head.startsWith('@')) say(`at-rule not allowed: ${head}`);
      else if (body === null) say(`not a rule: ${head}`);
      else {
        const selectors = split(head, (c) => c === ',').map((s) => s.trim());
        const isRoot = (s: string) => s.replace(scope, '') === '' && s !== '';
        for (const s of selectors) {
          // What stands inside one of these names elements too, so no prefix round it says what it reaches.
          if (/:(not|is|where|has)\(/i.test(s.replace(STRINGS, '""'))) say(`a pseudo-class that takes a selector: ${s}`);
          else if (!isRoot(s) && !prefixed(s)) say(`selector without the theme's prefix: ${s}`);
        }
        declarations(body, selectors.some(isRoot));
      }
    }
  };

  sheet(css);
  if (/url\(/i.test(css)) say('url(');
  if (/image-set\(/i.test(css)) say('image-set(');
  return out;
}

// --------------------------------------------------------------------------------------------------------------- whole

/**
 * What the wall finds in a theme's folder, each as one line with the file and what is wrong; none for a clean theme.
 * `files` are the folder's files by their path inside it, `id` the folder's name, which is also the theme's class prefix.
 */
export function wallFindings(files: Record<string, string>, id: string): string[] {
  const names = Object.keys(files);
  const out: string[] = [];
  if (names.length > MOST_FILES) out.push(`${id}: a fifth file: ${names.join(', ')}`);
  for (const name of names) {
    if (name.endsWith('.css') && name !== 'theme.css') out.push(`${name}: a stylesheet besides theme.css`);
    else if (!name.endsWith('.js') && !name.endsWith('.css')) out.push(`${name}: neither a script nor theme.css`);
  }
  const scripts = names.filter((n) => n.endsWith('.js')).map((n): [string, string] => [n, files[n]!]);
  out.push(...parsed(scripts, (all) => all.flatMap((file) => scriptFindings(file, id))));
  for (const name of names.filter((n) => n.endsWith('.css'))) out.push(...sheetFindings(name, files[name]!, id));
  return out;
}
