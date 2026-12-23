import { formsOf, isRecord, rewriteText, sortText, validName } from './rename.ts';
import type { RenameConfig } from './rename.ts';

// Part 1: the pure functions. Made-up names only: the current name in these tests is `lantern`.
const cfg: RenameConfig = { name: 'lantern', display: 'Lantern', identifier: 'lantern', kept: [] };
const toStand = formsOf('tea-stand');
const toHeron = formsOf('heron');

const classes = (text: string, c: RenameConfig = cfg, path = 'notes/a.md') => sortText(path, text, c).map((o) => o.cls);
const rewrite = (text: string, c: RenameConfig = cfg, to = toStand, path = 'notes/a.md') => rewriteText(path, text, c, to);

describe('formsOf', () => {
  it('derives the five forms of a hyphenated name', () => {
    expect(formsOf('tea-stand')).toEqual({ slug: 'tea-stand', display: 'Tea Stand', pascal: 'TeaStand', camel: 'teaStand', upper: 'TEA_STAND' });
  });
  it('derives them for a one-word name', () => {
    expect(formsOf('heron')).toEqual({ slug: 'heron', display: 'Heron', pascal: 'Heron', camel: 'heron', upper: 'HERON' });
  });
  it('uses the display text when one is given, and changes nothing else', () => {
    expect(formsOf('tea-stand', 'Tea-Stand Co')).toEqual({ slug: 'tea-stand', display: 'Tea-Stand Co', pascal: 'TeaStand', camel: 'teaStand', upper: 'TEA_STAND' });
  });
  it('handles digits inside parts', () => {
    expect(formsOf('b2-kettle')).toEqual({ slug: 'b2-kettle', display: 'B2 Kettle', pascal: 'B2Kettle', camel: 'b2Kettle', upper: 'B2_KETTLE' });
  });
});

describe('validName', () => {
  it.each(['heron', 'copper-kettle', 'ab', 'a1', 'a-b-c', 'x'.repeat(32)])('accepts %s', (n) => {
    expect(validName(n)).toBe(true);
  });
  it.each(['', 'a', 'Heron', '1abc', 'a--b', 'a-', '-a', 'a_b', 'a b', 'ab.c', 'x'.repeat(33), 'ab!'])('refuses %j', (n) => {
    expect(validName(n)).toBe(false);
  });
});

describe('isRecord', () => {
  it('is true for a file whose name starts with a date and a dash', () => {
    expect(isRecord('docs/superpowers/specs/2026-12-17-x.md')).toBe(true);
    expect(isRecord('2026-01-02-notes.md')).toBe(true);
  });
  it('is false for a dated folder, a date not at the start, or a date with no dash after it', () => {
    expect(isRecord('docs/2026-12-17/x.md')).toBe(false);
    expect(isRecord('notes-2026-12-17.md')).toBe(false);
    expect(isRecord('2026-12-17.md')).toBe(false);
    expect(isRecord('docs/x.md')).toBe(false);
  });
});

describe('sortText: the classes', () => {
  it('kept snippet: inside one of the kept snippets, whatever else would fit', () => {
    const c = { ...cfg, kept: ['lantern fetch'] };
    expect(classes('run lantern fetch now', c)).toEqual(['kept:snippet']);
    expect(rewrite('run lantern fetch now', c)).toBe('run lantern fetch now');
  });
  it('kept snippet covers only its own occurrences', () => {
    const c = { ...cfg, kept: ['lantern fetch'] };
    expect(classes('lantern fetch and lantern init', c)).toEqual(['kept:snippet', 'command']);
    expect(rewrite('lantern fetch and lantern init', c)).toBe('lantern fetch and tea-stand init');
  });
  it('kept project file: the word then .yaml, .yml, .schema.json, .yaml.bak or -digits.yaml', () => {
    for (const t of ['lantern.yaml', 'Lantern.yml', 'LANTERN.yaml', 'lantern.schema.json', 'lantern.yaml.bak', 'lantern-2.yaml']) {
      expect(classes(`see ${t} here`)).toEqual(['kept:project-file']);
      expect(rewrite(`see ${t} here`)).toBe(`see ${t} here`);
    }
  });
  it('kept project file: the notes page, and the escaped forms inside regexes', () => {
    for (const t of ['see lantern-notes.md here', 'Lantern-notes.md', String.raw`/lantern\.yaml/`, String.raw`lantern\.schema\.json`, String.raw`lantern-0\.2\.yaml`, String.raw`lantern-notes\.md`, String.raw`a|lantern\.yml`]) {
      expect(classes(t), t).toEqual(['kept:project-file']);
      expect(rewrite(t), t).toBe(t);
    }
  });
  it('kept project file: an escaped dot in a regex literal, as in a test assertion line', () => {
    for (const t of [String.raw`    assert.match(r, /lantern\.yaml/);`, String.raw`    assert.match(r, /lantern-notes\.md/);`]) {
      expect(sortText('a.mjs', t, cfg).map((o) => o.cls), t).toEqual(['kept:project-file']);
    }
  });
  it('the notes page of a name that is not the identifier word is an installed name', () => {
    expect(classes('heron-notes.md', { name: 'heron', display: 'Heron', identifier: 'lantern', kept: [] })).toEqual(['installed']);
  });
  it('kept install folder: right after a dot that starts a path part', () => {
    for (const t of ['~/.lantern/state', 'a /.lantern b', ' .lantern', '"/.lantern"', '(.lantern)', 'X=.lantern', '$.lantern', 'a:.lantern', String.raw`\.lantern`, String.raw`new RegExp("\\.lantern")`]) {
      expect(classes(t), t).toEqual(['kept:install-folder']);
      expect(rewrite(t), t).toBe(t);
    }
  });
  it('kept system folder: right after /usr/local/etc/ or /usr/local/lib/', () => {
    expect(classes('/usr/local/etc/lantern/x')).toEqual(['kept:system-folder']);
    expect(classes('cp a /usr/local/lib/lantern')).toEqual(['kept:system-folder']);
    expect(rewrite('/usr/local/etc/lantern/x')).toBe('/usr/local/etc/lantern/x');
    expect(classes('/usr/local/bin/lantern')).not.toEqual(['kept:system-folder']);
  });
  it('kept project key: lowercase then a colon or quote-colon, member access, or after val', () => {
    for (const t of ['lantern: 3', '"lantern": {', '<!-- lantern: note -->', 'lantern:start', 'project.lantern', 'project?.lantern', 'const x = val lantern']) {
      expect(classes(t), t).toEqual(['kept:key']);
      expect(rewrite(t), t).toBe(t);
    }
  });
  it('a capitalised word before a colon is not a key', () => {
    expect(classes('Lantern: yes')).toEqual(['display']);
  });
  it('kept key by its line: lowercase, alone, on a line with core_hash or core_from or a member-access key', () => {
    expect(classes('const core_hash = lantern')).toEqual(['kept:key-line']);
    expect(classes('core_from lantern')).toEqual(['kept:key-line']);
    expect(classes('x.lantern.run(lantern)')).toEqual(['kept:key', 'kept:key-line']);
    expect(rewrite('x.lantern.run(lantern)')).toBe('x.lantern.run(lantern)');
  });
  it('environment: UPPER then an underscore', () => {
    expect(classes('LANTERN_HOME=1')).toEqual(['environment']);
    expect(rewrite('LANTERN_HOME=1')).toBe('TEA_STAND_HOME=1');
    expect(classes('x=$LANTERN_HOME')).toEqual(['environment']);
  });
  it('environment: nothing word-like before it', () => {
    for (const t of ['TOLANTERN_X', 'x_LANTERN_X', 'XLANTERN_HOME']) {
      expect(classes(t), t).toEqual(['unsorted']);
      expect(rewrite(t), t).toBe(t);
    }
  });
  it('Pascal: nothing word-like before, a letter or digit after', () => {
    expect(classes('new LanternClient()')).toEqual(['pascal']);
    expect(rewrite('new LanternClient()')).toBe('new TeaStandClient()');
    expect(classes('Lantern2')).toEqual(['pascal']);
  });
  it('Pascal: before a hyphen and a capital, as in a header, so that a display text with a space never makes one', () => {
    expect(classes('Lantern-Hold: 3')).toEqual(['pascal']);
    expect(rewrite('X-Lantern-Marker')).toBe('X-TeaStand-Marker');
  });
  it('camel: nothing word-like before, a capital or digit after', () => {
    expect(classes('lanternClient()')).toEqual(['camel']);
    expect(rewrite('lanternClient()')).toBe('teaStandClient()');
    expect(classes('lantern2')).toEqual(['camel']);
    expect(rewrite('lantern2')).toBe('teaStand2');
  });
  it('display: the capitalised word alone, also after a backslash escape', () => {
    expect(classes('Welcome to Lantern.')).toEqual(['display']);
    expect(rewrite('Welcome to Lantern.')).toBe('Welcome to Tea Stand.');
    expect(classes('Lantern')).toEqual(['display']);
    expect(classes(String.raw`"\nLantern"`)).toEqual(['display']);
    expect(rewrite(String.raw`"\tLantern"`)).toBe(String.raw`"\tTea Stand"`);
  });
  it('command: lowercase then fetch, init, install, doctor or preview; alone in backticks; after bin/', () => {
    for (const w of ['fetch', 'init', 'install', 'doctor', 'preview']) {
      expect(classes(`run lantern ${w} now`), w).toEqual(['command']);
      expect(rewrite(`run lantern ${w} now`), w).toBe(`run tea-stand ${w} now`);
    }
    expect(classes('use `lantern` here')).toEqual(['command']);
    expect(rewrite('use `lantern` here')).toBe('use `tea-stand` here');
    expect(classes('node bin/lantern')).toEqual(['command']);
    expect(rewrite('node bin/lantern')).toBe('node bin/tea-stand');
  });
  it('command: lowercase then a command of the Mac side', () => {
    for (const w of ['build', 'allowance 40', 'chat reply', 'lead', 'selftest plant', 'push', 'answers landed', 'answer-key', 'heavy']) {
      expect(classes(`run lantern ${w} now`), w).toEqual(['command']);
      expect(rewrite(`run lantern ${w} now`), w).toBe(`run tea-stand ${w} now`);
    }
    expect(classes('  lantern [--list <path>]')).toEqual(['command']);
    expect(classes('the lantern builder')).toEqual(['unsorted']);
  });
  it('environment: UPPER then a hyphen and a capital, as in a marker text', () => {
    expect(classes('put LANTERN-MARKER here')).toEqual(['environment']);
    expect(rewrite('put LANTERN-MARKER here')).toBe('put TEA_STAND-MARKER here');
    expect(classes('LANTERN-marker')).toEqual(['unsorted']);
  });
  it('installed name: a script file of that name', () => {
    for (const t of ["join(top, 'lantern.ts')", '/lantern\\.ts/', "'lantern.test.ts'"]) expect(classes(t), t).toEqual(['installed']);
  });
  it('installed name: with a hyphen or slash either side', () => {
    expect(classes('lantern-mac-id')).toEqual(['installed']);
    expect(rewrite('lantern-mac-id')).toBe('tea-stand-mac-id');
    expect(classes('piece/lantern-x')).toEqual(['installed']);
    expect(rewrite('piece/lantern-x')).toBe('piece/tea-stand-x');
    expect(classes('a/lantern/b')).toEqual(['installed']);
    expect(rewrite('a/lantern/b')).toBe('a/tea-stand/b');
  });
  it('installed name: after <, cd, "name": " or before a temporary-name dot, repository or repo', () => {
    for (const t of ['<lantern repo>', 'cd lantern', '{"name": "lantern",', 'mktemp lantern.XXXXXX', "prefix 'lantern.'", String.raw`/lantern\.[a-z]/`, 'the lantern repository', 'the lantern repo']) {
      expect(classes(t), t).toEqual(['installed']);
      expect(rewrite(t), t).toBe(t.replace('lantern', 'tea-stand'));
    }
  });
  it('installed name: inside a Markdown code span, and on a git clone line', () => {
    expect(classes('a `x lantern y` b')).toEqual(['installed']);
    expect(rewrite('a `x lantern y` b')).toBe('a `x tea-stand y` b');
    expect(classes('git clone lantern now')).toEqual(['installed']);
    expect(rewrite('git clone lantern now')).toBe('git clone tea-stand now');
  });
  it('installed name: a whole quoted string on a line that joins a path, lists a folder or also quotes courier', () => {
    for (const t of [
      "const base = join(home, 'Shared', 'lantern');",
      'const base = join(home, "lantern");',
      "expect(readdirSync(libexec(s))).toEqual(['lantern']);",
      "const NEVER = ['zone', 'lantern', 'courier'];",
      'it.each(["lantern", "courier"])(',
    ]) {
      expect(classes(t), t).toEqual(['installed']);
      expect(rewrite(t), t).toBe(t.replace('lantern', 'tea-stand'));
    }
  });
  it('installed name: before tree', () => {
    expect(classes('the top of a lantern tree')).toEqual(['installed']);
    expect(rewrite('the top of a lantern tree')).toBe('the top of a tea-stand tree');
  });
  it('a quoted word with none of those marks, or not a whole string in one quote mark, is unsorted', () => {
    for (const t of [
      "const x = 'lantern';",
      "const x = ['zone', 'lantern'];",
      "const x = ['lantern', 'couriers', courier];",
      "const x = parts.join('lantern');",
      "const x = rejoin(a, 'lantern');",
      `join(home, 'lantern")`,
      `const x = ["lantern', 'courier'];`,
      "join(home, 'a lantern')",
      "join(home, 'lantern b')",
      'join(home, lantern)',
      'the top of a lantern treehouse',
    ]) {
      expect(classes(t), t).toEqual(['unsorted']);
      expect(rewrite(t), t).toBe(t);
    }
  });
  it('package: its name in a manifest, the word npx is given, and its import paths inside a regex', () => {
    for (const t of [
      "name: 'lantern', version, private: true,",
      'const PACKAGE = { name: "lantern" };',
      "run('npx', ['--no-install', 'lantern', ...args])",
      'run("npx", ["--no-install", "lantern", "build"])',
      String.raw`/\bfrom 'lantern\/([^']+)'/g`,
      String.raw`/(?:package\/testing|lantern\/testing)['"]/`,
    ]) {
      expect(classes(t), t).toEqual(['package']);
      expect(rewrite(t), t).toBe(t.replace('lantern', 'tea-stand'));
    }
  });
  it('a folder of a longer path inside a regex is an installed name, not the package', () => {
    const t = String.raw`/\/libexec\/lantern\/bin/`;
    expect(classes(t)).toEqual(['installed']);
    expect(rewrite(t)).toBe(String.raw`/\/libexec\/tea-stand\/bin/`);
  });
  it('package: not another key, another argument, a part of a string, or a word that only ends in the name', () => {
    for (const t of ["rename: 'lantern'", "title: 'lantern'", "name: 'lantern lit'", `name: 'lantern"`, "['--install', 'lantern']", "['--no-install', 'a lantern']", String.raw`/xlantern\/testing/`]) {
      expect(classes(t), t).toEqual(['unsorted']);
      expect(rewrite(t), t).toBe(t);
    }
  });
  it('command: before a group that catches the command, inside a regex over the usage text', () => {
    for (const t of ['/^ {2}lantern ([a-z][a-z-]*)(?: |$)/', '/^ {2}lantern ([a-z-]+)/gm']) {
      expect(classes(t), t).toEqual(['command']);
      expect(rewrite(t), t).toBe(t.replace('lantern', 'tea-stand'));
    }
    expect(classes('the lantern (a lamp)')).toEqual(['unsorted']);
  });
  it('kept key, weakly, still wins over a quoted string or tree where the line says yaml or lantern:', () => {
    for (const t of [
      "const f = join(dir, 'lantern'); // the yaml key",
      "lantern: join(dir, 'lantern')",
      'the lantern tree in the yaml',
      'a lantern tree in the yaml',
    ]) {
      expect(classes(t), t).toContain('kept:key-weak');
      expect(classes(t), t).not.toContain('installed');
      expect(rewrite(t), t).toBe(t);
    }
  });
  it('installed name: a backtick-quoted whole string on a joined path', () => {
    expect(classes('const base = join(home, `lantern`);')).toEqual(['installed']);
    expect(rewrite('const base = join(home, `lantern`);')).toBe('const base = join(home, `tea-stand`);');
  });
  it('tree counts only after "a "', () => {
    for (const t of ['the lantern tree', 'sofa lantern tree']) {
      expect(classes(t), t).toEqual(['unsorted']);
      expect(rewrite(t), t).toBe(t);
    }
  });
  it('kept key, weakly: lowercase, alone, on a line naming lantern: or .yaml', () => {
    expect(classes('the lantern key in x.yaml')).toEqual(['kept:key-weak']);
    expect(classes('lantern: is set, see lantern here')).toEqual(['kept:key', 'kept:key-weak']);
    expect(rewrite('the lantern key in x.yaml')).toBe('the lantern key in x.yaml');
  });
  it('kept key, weakly: yaml in any case anywhere on the line is enough, no .yaml needed', () => {
    const line = "['lantern with a comment and no space', (h) => yamlFor('0.1.0#x', h), 'lantern']";
    expect(classes(line)).toEqual(['kept:key-weak', 'kept:key-weak']);
    expect(rewrite(line)).toBe(line);
    expect(classes('the lantern key in YAML text')).toEqual(['kept:key-weak']);
  });
  it('installed name: a job label after local. is renamed, not kept as a member-access key', () => {
    expect(classes('local.lantern.courier')).toEqual(['installed']);
    expect(rewrite('local.lantern.courier', cfg, toHeron)).toBe('local.heron.courier');
    expect(classes('com.x.local.lantern')).toEqual(['installed']);
    expect(rewrite('com.x.local.lantern', cfg, toHeron)).toBe('com.x.local.heron');
    expect(classes('project.lantern')).toEqual(['kept:key']);
  });
});

describe('sortText: the first class that fits wins', () => {
  it('project file before installed name (a hyphen follows)', () => {
    expect(classes('lantern-2.yaml')).toEqual(['kept:project-file']);
  });
  it('install folder before installed name (a slash follows)', () => {
    expect(classes('~/.lantern/x')).toEqual(['kept:install-folder']);
  });
  it('key before camel and installed name', () => {
    expect(classes('lantern:start')).toEqual(['kept:key']);
    expect(classes('a/lantern: x')).toEqual(['kept:key']);
  });
  it('key by its line before installed name', () => {
    expect(classes('core_hash lantern-mac')).toEqual(['kept:key-line']);
  });
  it('command before installed name in a code span', () => {
    expect(classes('a `lantern` b')).toEqual(['command']);
    expect(classes('a/lantern fetch')).toEqual(['command']);
  });
  it('installed name before the weak key', () => {
    expect(classes('lantern-x in y.yaml')).toEqual(['installed']);
  });
  it('Pascal and display are told apart by what follows', () => {
    expect(classes('LanternX Lantern')).toEqual(['pascal', 'display']);
  });
});

describe('sortText: positions, records and unsorted', () => {
  it('reports line and column, both counted from 1', () => {
    expect(sortText('a.md', 'a lantern fetch, Lantern.\nx\n  LANTERN_Y', cfg)).toEqual([
      { line: 1, col: 3, form: 'slug', cls: 'command' },
      { line: 1, col: 18, form: 'display', cls: 'display' },
      { line: 3, col: 3, form: 'upper', cls: 'environment' },
    ]);
  });
  it('marks every occurrence in a record as a record and leaves it unchanged', () => {
    const p = 'docs/specs/2026-12-17-x.md';
    expect(sortText(p, 'the lantern is lit; Lantern fetch', cfg).map((o) => o.cls)).toEqual(['record', 'record']);
    expect(rewriteText(p, 'the lantern is lit', cfg, toStand)).toBe('the lantern is lit');
  });
  it('is unsorted when no class fits, and rewrite leaves it as it was', () => {
    for (const t of ['the lantern is lit', 'LANTERN alone', 'LanTern', 'lanterns', 'xlantern', 'xLanternClient', 'isLantern', 'lanternx']) {
      expect(classes(t), t).toEqual(['unsorted']);
      expect(rewrite(t), t).toBe(t);
    }
  });
  it('gives nothing for text with no occurrence', () => {
    expect(sortText('a.md', 'nothing here\n', cfg)).toEqual([]);
  });
  it('rewrites a path the same way, part by part', () => {
    expect(rewriteText('x', 'docs/lantern/readme.md', cfg, toStand)).toBe('docs/tea-stand/readme.md');
    expect(rewriteText('x', 'docs/lantern-extra.md', cfg, toStand)).toBe('docs/tea-stand-extra.md');
    expect(rewriteText('x', 'docs/lantern-notes.md', cfg, toStand)).toBe('docs/lantern-notes.md');
    expect(rewriteText('x', 'docs/lantern.yaml', cfg, toStand)).toBe('docs/lantern.yaml');
    expect(rewriteText('x', 'a/.lantern/x', cfg, toStand)).toBe('a/.lantern/x');
    expect(classes('docs/lanternfile.md')).toEqual(['unsorted']);
  });
});

describe('sortText: a name different from the identifier word', () => {
  const after: RenameConfig = { name: 'heron', display: 'Heron', identifier: 'lantern', kept: [] };
  const toKettle = formsOf('copper-kettle');
  it('the identifier word keeps only in the kept classes', () => {
    expect(classes('lantern.yaml', after)).toEqual(['kept:project-file']);
    expect(classes('~/.lantern', after)).toEqual(['kept:install-folder']);
    expect(classes('/usr/local/etc/lantern', after)).toEqual(['kept:system-folder']);
    expect(classes('lantern: 1', after)).toEqual(['kept:key']);
    expect(classes('core_hash lantern', after)).toEqual(['kept:key-line']);
  });
  it('the identifier word anywhere else is unsorted', () => {
    for (const t of ['lantern fetch', 'LANTERN_HOME', 'LanternClient', 'lantern-x', 'Lantern', '`lantern`']) {
      expect(classes(t, after), t).toEqual(['unsorted']);
    }
  });
  it('the name takes the rename classes and not the kept ones', () => {
    expect(classes('heron fetch', after)).toEqual(['command']);
    expect(classes('HERON_HOME', after)).toEqual(['environment']);
    expect(classes('HeronClient', after)).toEqual(['pascal']);
    expect(classes('Heron', after)).toEqual(['display']);
    expect(classes('heron-x', after)).toEqual(['installed']);
    expect(rewrite('heron fetch, lantern.yaml, ~/.lantern', after, toKettle)).toBe('copper-kettle fetch, lantern.yaml, ~/.lantern');
    expect(classes('heron.yaml', after)).toEqual(['unsorted']);
    expect(classes('heron: 1', after)).toEqual(['unsorted']);
  });
  it('a kept snippet covers the name too', () => {
    expect(classes('a heron b', { ...after, kept: ['a heron b'] })).toEqual(['kept:snippet']);
  });
});

describe('sortText: a hyphenated current name', () => {
  const kettle: RenameConfig = { name: 'copper-kettle', display: 'Copper Kettle', identifier: 'lantern', kept: [] };
  it('finds each of the five forms', () => {
    expect(sortText('a.md', 'copper-kettle fetch; Copper Kettle; CopperKettleX; copperKettle2; COPPER_KETTLE_HOME', kettle).map((o) => o.form)).toEqual(['slug', 'display', 'pascal', 'camel', 'upper']);
  });
  it('sorts and rewrites each form', () => {
    expect(classes('copper-kettle fetch', kettle)).toEqual(['command']);
    expect(rewrite('copper-kettle fetch', kettle, toHeron)).toBe('heron fetch');
    expect(classes('Copper Kettle is ready', kettle)).toEqual(['display']);
    expect(rewrite('Copper Kettle is ready', kettle, toHeron)).toBe('Heron is ready');
    expect(classes('CopperKettleClient', kettle)).toEqual(['pascal']);
    expect(rewrite('CopperKettleClient', kettle, toHeron)).toBe('HeronClient');
    expect(classes('copperKettleClient()', kettle)).toEqual(['camel']);
    expect(rewrite('copperKettleClient()', kettle, toHeron)).toBe('heronClient()');
    expect(classes('COPPER_KETTLE_HOME', kettle)).toEqual(['environment']);
    expect(rewrite('COPPER_KETTLE_HOME', kettle, toHeron)).toBe('HERON_HOME');
    expect(rewrite('piece/copper-kettle-x', kettle, toStand)).toBe('piece/tea-stand-x');
  });
  it('a Pascal, camel or upper form stands alone too, since it differs from the slug', () => {
    expect(rewrite('CopperKettle', kettle, toHeron)).toBe('Heron');
    expect(rewrite('copperKettle', kettle, toHeron)).toBe('heron');
    expect(rewrite('COPPER_KETTLE', kettle, toHeron)).toBe('HERON');
  });
  it('judges alone and before/after around the whole form', () => {
    expect(classes('a copper-kettle b', kettle)).toEqual(['unsorted']);
    expect(classes('xcopper-kettle b', kettle)).toEqual(['unsorted']);
    expect(classes('copper-kettlesome', kettle)).toEqual(['unsorted']);
    expect(classes('my-copper-kettle', kettle)).toEqual(['installed']);
    const first = { ...kettle, identifier: 'copper-kettle' };
    expect(classes('copper-kettle: 1', first)).toEqual(['kept:key']);
    expect(classes('~/.copper-kettle', first)).toEqual(['kept:install-folder']);
  });
  it('a spaced lowercase or run-together spelling is not a form, so it is unsorted', () => {
    expect(classes('copper kettle', kettle)).toEqual(['unsorted']);
    expect(classes('copperkettle', kettle)).toEqual(['unsorted']);
    expect(classes('Copper-Kettle', kettle)).toEqual(['unsorted']);
  });
  it('the identifier word still keeps only in the kept classes beside a hyphenated name', () => {
    expect(classes('lantern.yaml and copper-kettle fetch', kettle)).toEqual(['kept:project-file', 'command']);
    expect(classes('lantern fetch', kettle)).toEqual(['unsorted']);
  });
  it('uses a custom display text', () => {
    const c = { ...kettle, display: 'Copper-Kettle Co' };
    expect(classes('Welcome to Copper-Kettle Co.', c)).toEqual(['display']);
    expect(rewrite('Welcome to Copper-Kettle Co.', c, formsOf('heron', 'Heron Ltd'))).toBe('Welcome to Heron Ltd.');
  });
});

// The --identifiers switch: the kept classes that hold the identifier word are renamed; nothing else changes.
describe('the identifiers switch: the seven classes', () => {
  const toCurlew = formsOf('curlew');
  const ids = (text: string, c: RenameConfig = cfg, path = 'notes/a.md') => rewriteText(path, text, c, toCurlew, true);
  const idClasses = (text: string, c: RenameConfig = cfg, path = 'notes/a.md') => sortText(path, text, c, true).map((o) => o.cls);

  it.each([
    ['kept:project-file', 'See lantern.yaml here.\n', 'See curlew.yaml here.\n'],
    ['kept:project-file', 'See lantern.schema.json and lantern-2.yaml.\n', 'See curlew.schema.json and curlew-2.yaml.\n'],
    ['kept:project-file', 'the notes page lantern-notes.md\n', 'the notes page curlew-notes.md\n'],
    ['kept:install-folder', 'state in ~/.lantern/state\n', 'state in ~/.curlew/state\n'],
    ['kept:system-folder', 'at /usr/local/etc/lantern here\n', 'at /usr/local/etc/curlew here\n'],
    ['kept:key', 'lantern: 1\n', 'curlew: 1\n'],
    ['kept:key-line', 'core_hash lantern here\n', 'core_hash curlew here\n'],
    ['kept:key-weak', 'see lantern in the yaml test\n', 'see curlew in the yaml test\n'],
  ] as const)('%s: kept without the switch, renamed with it (%j)', (cls, text, want) => {
    expect(classes(text)).toContain(cls);
    expect(rewrite(text, cfg, toCurlew)).toBe(text);
    expect(idClasses(text)).toContain(cls);
    expect(ids(text)).toBe(want);
  });

  it('kept: snippet is renamed with the switch and kept without it', () => {
    const c: RenameConfig = { ...cfg, kept: ['/lantern/.test(s)'] };
    const text = 'if (/lantern/.test(s)) {}\n';
    expect(classes(text, c)).toEqual(['kept:snippet']);
    expect(rewrite(text, c, toCurlew)).toBe(text);
    expect(ids(text, c)).toBe('if (/curlew/.test(s)) {}\n');
  });

  it('the member key after a dot is renamed with the switch', () => {
    expect(ids('const v = project.lantern;\n')).toBe('const v = project.curlew;\n');
  });

  it('the non-identifier classes are rewritten exactly as without the switch', () => {
    const text = 'Run lantern fetch in Lantern with LANTERN_HOME and LanternClient\n';
    expect(ids(text)).toBe(rewrite(text, cfg, toCurlew));
  });

  it('records are untouched', () => {
    const text = 'lantern.yaml and ~/.lantern\n';
    expect(ids(text, cfg, 'docs/2026-12-17-x.md')).toBe(text);
    expect(idClasses(text, cfg, 'docs/2026-12-17-x.md')).toEqual(['record', 'record']);
  });
});

describe('the identifiers switch: the case mapping', () => {
  const toCurlew = formsOf('curlew');
  const ids = (text: string, c: RenameConfig = cfg) => rewriteText('notes/a.md', text, c, toCurlew, true);

  it('lowercase becomes the slug, UPPER the upper form, Pascal the Pascal form', () => {
    expect(ids('lantern.yaml\n')).toBe('curlew.yaml\n');
    expect(ids('LANTERN.yaml\n')).toBe('CURLEW.yaml\n');
    expect(ids('Lantern.yaml\n')).toBe('Curlew.yaml\n');
    expect(ids('~/.Lantern\n')).toBe('~/.Curlew\n');
  });

  it('an odd case in a kept class is unsorted with the switch, and kept without it', () => {
    expect(sortText('notes/a.md', 'LanTern.yaml\n', cfg, true).map((o) => o.cls)).toEqual(['unsorted']);
    expect(sortText('notes/a.md', 'LanTern.yaml\n', cfg).map((o) => o.cls)).toEqual(['kept:project-file']);
    expect(sortText('notes/a.md', '~/.lanTERN\n', cfg, true).map((o) => o.cls)).toEqual(['unsorted']);
  });

  it('a hyphenated identifier word is mapped by its own forms', () => {
    const c: RenameConfig = { name: 'copper-kettle', display: 'Copper Kettle', identifier: 'copper-kettle', kept: [] };
    expect(rewriteText('notes/a.md', 'copper-kettle.yaml COPPER_KETTLE.yaml\n', c, toCurlew, true)).toBe('curlew.yaml CURLEW.yaml\n');
  });

  it('a name that is a different word from the identifier leaves the name classes to the name', () => {
    const c: RenameConfig = { name: 'copper-kettle', display: 'Copper Kettle', identifier: 'lantern', kept: [] };
    const text = 'copper-kettle fetch and lantern.yaml\n';
    expect(rewriteText('notes/a.md', text, c, toCurlew, true)).toBe('curlew fetch and curlew.yaml\n');
    expect(rewriteText('notes/a.md', text, c, toCurlew)).toBe('curlew fetch and lantern.yaml\n');
  });
});
