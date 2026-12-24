// The trial: a made-up project in an empty folder outside this repository installs the package file and uses it.
// The rows with a broken package hold that each step can fail.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { packFrom } from './package.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const LONG = 240_000;
const MAC = process.platform === 'darwin';
const STEPS = ['install', 'command', 'tools', 'types', 'tests', 'build', 'answers', 'inner', 'deploy', 'installer'];
const INDEX = 'adapters/shop/index.ts';

const made: string[] = [];
function scratch(tag: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `trial-test-${tag}-`)));
  made.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

// Node may keep its own compile cache in the temporary folder; that is not ours.
const left = (tmp: string) => fs.readdirSync(tmp).filter((n) => n !== 'node-compile-cache');

// Loaded in each row, so that a missing script fails the rows one by one.
const load = () => import('./package-trial.ts');

let tgz = '';
beforeAll(() => {
  tgz = packFrom(ROOT, scratch('packed')).file;
}, LONG);

// The settings are set for one call and put back.
function withEnv<T>(set: Record<string, string>, f: () => T): T {
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  Object.assign(process.env, set);
  try {
    return f();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// What trial threw, or '' when it passed, with what it left in its temporary folder.
async function tried(files: (own: Record<string, string>) => Record<string, string>, file = tgz, set: Record<string, string> = {}, tmp = scratch('tmp')) {
  const { trial, shop } = await load();
  let message = '';
  withEnv({ ...set, TMPDIR: tmp }, () => {
    try {
      trial({ name: shop.name, files: files(shop.files) }, file);
    } catch (e) {
      message = (e as Error).message;
    }
  });
  return { message, left: left(tmp) };
}

const asItIs = (own: Record<string, string>) => own;
const also = (f: string, text: string) => (own: Record<string, string>) => ({ ...own, [f]: `${own[f] ?? ''}${text}` });

// The package file with one thing changed in it.
function broken(change: (pkg: string) => void): string {
  const dir = scratch('broken');
  execFileSync('tar', ['-xpzf', tgz, '-C', dir]);
  change(path.join(dir, 'package'));
  const file = path.join(scratch('broken-out'), path.basename(tgz));
  execFileSync('tar', ['-czf', file, '-C', dir, 'package'], { env: { PATH: process.env.PATH, COPYFILE_DISABLE: '1' } });
  return file;
}
const remove = (f: string) => (pkg: string) => fs.rmSync(path.join(pkg, f));
const manifest = (change: (json: Record<string, unknown>) => void) => (pkg: string) => {
  const file = path.join(pkg, 'package.json');
  const json = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  change(json);
  fs.writeFileSync(file, JSON.stringify(json));
};

describe('the made-up project', () => {
  it('is named shop and has these files', async () => {
    const { shop } = await load();
    expect(shop.name).toBe('shop');
    for (const f of [
      INDEX, 'adapters/shop/answers/wideawake-answers.ts', 'adapters/shop/index.test.ts', 'deploy/wrangler.toml',
      'deploy/mac/settings', 'deploy/mac/courier.plist', 'deploy/mac/wake.plist', 'tsconfig.json',
    ]) expect(Object.keys(shop.files), f).toContain(f);
  });

  it('imports every name the package offers, and no other path of it', async () => {
    // The shop holds six of the eight entries; a project on the records and one with its own command hold the others.
    const { shop, onRecords, ownCommand } = await load();
    const all = [shop, onRecords, ownCommand].flatMap((p) => Object.values(p.files)).join('\n');
    const imported = [...all.matchAll(/\bfrom 'wideawake\/([^']+)'/g)].map((m) => m[1]!);
    expect([...new Set(imported)].sort()).toEqual(['adapter', 'answers', 'certificate', 'contract', 'guard-client', 'proof', 'records', 'testing']);
    expect(all).not.toContain(ROOT);
  });

  it('its adapter gives timeZone and build only, and its compiler checks the package\'s declarations', async () => {
    const { shop } = await load();
    const index = shop.files[INDEX]!;
    expect([...index.matchAll(/^export (?:const|function|async function) (\w+)/gm)].map((m) => m[1])).toEqual(['timeZone', 'build']);
    expect(index).toMatch(/^import type \{[^}]*\bAdapter\b[^}]*\} from 'wideawake\/adapter';$/m);
    expect(JSON.parse(shop.files['tsconfig.json']!).compilerOptions.skipLibCheck).toBe(false);
    const wrangler = shop.files['deploy/wrangler.toml']!;
    expect(wrangler).toContain('main = "../node_modules/wideawake/site/index.js"');
    expect(wrangler).toContain('"../node_modules/wideawake/site/public"');
  });

  it('the script starts wrangler for a dry run only, and never pushes', () => {
    const script = fs.readFileSync(path.join(ROOT, 'scripts/package-trial.ts'), 'utf8');
    expect(script.match(/wrangler\/bin\/wrangler\.js/g)).toHaveLength(1);
    expect(script).toContain("'--dry-run'");
    expect(script).toContain('WRANGLER_SEND_METRICS');
    expect(script).not.toMatch(/['"]push['"]/);
  });
});

describe('the command', () => {
  it('a project outside this repository installs, checks, builds and dry-runs, and leaves nothing behind', () => {
    const tmp = scratch('tmp-command');
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/package-trial.ts')], { cwd: scratch('cwd'), encoding: 'utf8', env: { ...process.env, TMPDIR: tmp } });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    const lines = r.stdout.trimEnd().split('\n');
    expect(lines.map((l) => l.split(' ')[0])).toEqual(['pack', ...STEPS, 'total']);
    for (const l of lines) {
      if (!MAC && l.startsWith('installer ')) expect(l).toMatch(/^installer skipped/);
      else expect(l).toMatch(/^\S+ \d+\.\d s$/);
    }
    expect(left(tmp)).toEqual([]);
  }, LONG);

  // A copy of this tree whose package is broken, with a link for each package it needs.
  function brokenTree(): string {
    const copy = scratch('tree');
    const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
    for (const f of listed) {
      const from = path.join(ROOT, f);
      if (!fs.existsSync(from) || !fs.statSync(from).isFile()) continue;
      fs.mkdirSync(path.dirname(path.join(copy, f)), { recursive: true });
      fs.copyFileSync(from, path.join(copy, f));
      fs.chmodSync(path.join(copy, f), fs.statSync(from).mode & 0o777);
    }
    const modules = path.join(ROOT, 'node_modules');
    const names = fs.readdirSync(modules).filter((n) => !n.startsWith('.'))
      .flatMap((n) => (n.startsWith('@') ? fs.readdirSync(path.join(modules, n)).map((m) => `${n}/${m}`) : [n]));
    for (const n of names) {
      fs.mkdirSync(path.dirname(path.join(copy, 'node_modules', n)), { recursive: true });
      fs.symlinkSync(path.join(modules, n), path.join(copy, 'node_modules', n));
    }
    return copy;
  }

  it('a step that fails ends it with code 1, its name and its output on stderr', () => {
    const copy = brokenTree();
    const source = path.join(copy, 'mac/wideawake.ts');
    const text = fs.readFileSync(source, 'utf8');
    expect(text).toContain("'wideawake-answers.ts'");
    fs.writeFileSync(source, text.replace("'wideawake-answers.ts'", "'another-name.ts'"));
    const tmp = scratch('tmp-command-fails');
    const r = spawnSync(process.execPath, [path.join(copy, 'scripts/package-trial.ts')], { cwd: copy, encoding: 'utf8', env: { ...process.env, TMPDIR: tmp } });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/^answers\b/);
    expect(r.stderr).toContain('no answers command for this project');
    expect(left(tmp)).toEqual([]);
  }, LONG);
});

describe('where the project is and what it sees', () => {
  it('is outside this repository, sees nothing of the caller\'s settings, and has a link for each tool only', async () => {
    const tmp = scratch('tmp-where');
    // A test of the made-up project itself: what it finds from inside.
    const where = [
      "import { existsSync, lstatSync } from 'node:fs';",
      "import { dirname, join, sep } from 'node:path';",
      "import { fileURLToPath } from 'node:url';",
      "import { expect, it } from 'vitest';",
      "it('where this is', () => {",
      '  const here = process.cwd();',
      `  const outer = ${JSON.stringify(tmp)} + sep;`,
      `  expect((here + sep).startsWith(${JSON.stringify(ROOT)} + sep)).toBe(false);`,
      '  expect(here.startsWith(outer)).toBe(true);',
      "  for (const name of ['HOME', 'TMPDIR', 'npm_config_cache']) expect(process.env[name]?.startsWith(outer), name).toBe(true);",
      "  for (const name of ['CANARY_SETTING', 'npm_config_canary', 'NODE_PATH', 'WIDEAWAKE_SPOOL', 'CLOUDFLARE_ACCOUNT_ID']) expect(process.env[name], name).toBeUndefined();",
      '  // No folder above the project holds packages an import could fall back to.',
      "  for (let up = dirname(here); up !== dirname(up); up = dirname(up)) expect(existsSync(join(up, 'node_modules')), up).toBe(false);",
      "  expect(fileURLToPath(import.meta.resolve('wideawake/adapter')).startsWith(join(here, 'node_modules', 'wideawake') + sep)).toBe(true);",
      "  for (const real of ['node_modules', 'node_modules/@types', 'node_modules/@typescript', 'node_modules/wideawake']) expect(lstatSync(join(here, real)).isDirectory(), real).toBe(true);",
      "  for (const link of ['typescript', 'vitest', 'wrangler', '@types/node']) expect(lstatSync(join(here, 'node_modules', link)).isSymbolicLink(), link).toBe(true);",
      // Failing at the end, so that this one trial also holds that a failing test of the project stops it at `tests`.
      // The words are put together here, so that a printed piece of this source cannot stand in for the error.
      "  throw new Error(['made', 'up', 'failure'].join('-'));",
      '});',
      '',
    ].join('\n');
    const set = {
      CANARY_SETTING: '1', npm_config_canary: '1', NODE_PATH: path.join(ROOT, 'node_modules'),
      WIDEAWAKE_SPOOL: path.join(scratch('spool'), 'never'), CLOUDFLARE_ACCOUNT_ID: '0'.repeat(32),
    };
    const r = await tried(also('adapters/shop/where.test.ts', where), tgz, set, tmp);
    expect(r.message.split(':')[0], r.message).toBe('tests');
    // Vitest colours what it prints; the words are looked for without the colour codes.
    expect(stripVTControlCharacters(r.message)).toContain('Error: made-up-failure');
    expect(r.left).toEqual([]);
    expect(fs.existsSync(set.WIDEAWAKE_SPOOL)).toBe(false);
  }, LONG);
});

// Each row breaks one thing and expects the trial to stop at one step.
async function stopsAt(step: string, says: string, files: (own: Record<string, string>) => Record<string, string>, file = tgz) {
  const r = await tried(files, file);
  expect(r.message.split(/[\s:]/)[0], r.message).toBe(step);
  expect(r.message).toContain(says);
  expect(r.left).toEqual([]);
}

describe('a project that is wrong is stopped at the step, with its output, and nothing is left', () => {
  it('a type error in the adapter: types', async () => {
    await stopsAt('types', INDEX, also(INDEX, "export const wrong: number = 'not a number';\n"));
  }, LONG);

  it('an adapter that imports an inner file: types', async () => {
    await stopsAt('types', 'wideawake/mac/build.js', also(INDEX, "export { runBuild } from 'wideawake/mac/build.js';\n"));
  }, LONG);
});

// The two other made-up projects. Each ends at its answers command, with the one line `ends`, which it also has to say.
const NO_KEYS = 'no answer keys on this Mac: /Library/Wideawake/harbor-lamps/answer-keys.json';

async function other(name: 'onRecords' | 'ownCommand') {
  const project = (await load())[name];
  expect(project, `package-trial.ts exports ${name}`).toBeDefined();
  return project;
}

// As `tried`, for a project given whole.
async function triedWhole(project: Awaited<ReturnType<typeof other>>, file = tgz) {
  const { trial } = await load();
  const tmp = scratch('tmp-other');
  let message = '';
  withEnv({ TMPDIR: tmp }, () => {
    try {
      trial(project, file);
    } catch (e) {
      message = (e as Error).message;
    }
  });
  return { message, left: left(tmp) };
}

async function otherStopsAt(project: Awaited<ReturnType<typeof other>>, step: string, says: string, file = tgz) {
  const r = await triedWhole(project, file);
  expect(r.message.split(/[\s:]/)[0], r.message).toBe(step);
  expect(r.message).toContain(says);
  expect(r.left).toEqual([]);
}

const fromPackage = (files: Record<string, string>) => [...Object.values(files).join('\n').matchAll(/\bfrom 'wideawake\/([^']+)'/g)].map((m) => m[1]!);

describe('a made-up project on the core\'s records', () => {
  it('has the records entry for its whole adapter, the core\'s records, and no answers file', async () => {
    const project = await other('onRecords');
    expect(project.name).toBe('harbor-lamps');
    expect(fromPackage(project.files)).toEqual(['records']);
    expect(Object.keys(project.files).filter((f) => f.startsWith('adapters/'))).toEqual(['adapters/harbor-lamps/index.ts']);
    expect(project.files['wideawake.yaml']).toContain('project: harbor-lamps');
    expect(project.files['deploy/mac/settings']).toContain('host=');
    expect(Object.values(project.files).join('\n')).not.toContain(ROOT);
    expect(project.ends).toBe(NO_KEYS);
  });

  it('installs, builds its page from the package, and its answers command ends with no keys', async () => {
    expect(await triedWhole(await other('onRecords'))).toEqual({ message: '', left: [] });
  }, LONG);

  it('an answers command that says another thing: answers', async () => {
    const project = await other('onRecords');
    const { 'deploy/mac/settings': _, ...files } = project.files;
    await otherStopsAt({ ...project, files }, 'answers', 'no host setting');
  }, LONG);

  it.each(['core/scripts/lib/words.mjs', 'core/schema/wideawake.schema.json'])('without %s: build', async (f) => {
    await otherStopsAt(await other('onRecords'), 'build', path.basename(f), broken(remove(f)));
  }, LONG);
});

describe('a made-up project with an answers file of its own', () => {
  it('takes each name of wideawake/answers from it', async () => {
    const project = await other('ownCommand');
    const file = project.files[`adapters/${project.name}/answers/wideawake-answers.ts`]!;
    const taken = (type: string) =>
      new RegExp(`^import ${type}\\{([^}]*)\\} from 'wideawake/answers';$`, 'm').exec(file)?.[1]!.split(',').map((n) => n.trim()).filter(Boolean).sort();
    expect(taken('')).toEqual('FINALITY GIT_GLOBALS answersFor blobAt commandFor fileAt git gitEnv isFinal mainOf messageSets settingsHost writeOutcomes'.split(' ').sort());
    expect(taken('type ')).toEqual(['AnswersCase', 'Facts', 'Io', 'ReceiptIn']);
    // Its case is written so that the type check holds it: nothing is cast, and nothing is left open.
    expect(file).not.toMatch(/ as |\bany\b/);
  });

  it('installs, type checks against the declarations, and runs its own command', async () => {
    expect(await triedWhole(await other('ownCommand'))).toEqual({ message: '', left: [] });
  }, LONG);

  it('a declaration missing: types', async () => {
    await otherStopsAt(await other('ownCommand'), 'types', 'answers', broken(remove('mac/answers.d.ts')));
  }, LONG);
});

// The example of this repository, as it would stand in a project of its own.
describe('the tea stand, taken out of this repository', () => {
  const teaStand = async () => {
    const project = (await load()).teaStand;
    expect(project, 'package-trial.ts exports teaStand').toBeDefined();
    return project;
  };

  it('is the example as it is here, with only its paths to this repository changed', async () => {
    const { name, files } = await teaStand();
    expect(name).toBe('tea-stand');
    const from = path.join(ROOT, 'examples/adapters/tea-stand');
    const here = (f: string) => fs.readFileSync(path.join(from, f), 'utf8');
    // With every path to this repository cut out on both sides, nothing else may differ.
    const bare = (text: string) => text.replaceAll(" from 'wideawake/adapter';", ' from HERE;')
      .replace(/ from '(?:\.\.\/){3}[\w./-]+';/g, ' from HERE;')
      .replace(/"(?:\.\.\/){4}site\/(?:src\/index\.ts|public)"|"\.\.\/node_modules\/wideawake\/site\/(?:index\.js|public)"/g, '"HERE"');
    for (const f of ['index.ts', 'map.ts', 'heavy.ts', 'fixtures/status.json']) expect(bare(files[`adapters/tea-stand/${f}`]!), f).toBe(bare(here(f)));
    expect(bare(files['adapters/tea-stand/plan.test.ts']!)).toBe(`import { expect, it } from 'vitest';\n${bare(here('plan.test.ts'))}`);
    for (const f of ['wrangler.toml', 'mac/settings', 'mac/courier.plist', 'mac/wake.plist']) expect(bare(files[`deploy/${f}`]!), f).toBe(bare(here(`deploy/${f}`)));
    expect(files['docs/product/status.json']).toBe(here('fixtures/status.json'));
    // The trial leaves out the step of the answers command, so the example may have none.
    expect(fs.existsSync(path.join(from, 'answers'))).toBe(false);
    expect(await import('../examples/adapters/tea-stand/index.ts')).not.toHaveProperty('answers');
    expect(files['deploy/wrangler.toml']).toContain('main = "../node_modules/wideawake/site/index.js"');
    expect(files['deploy/wrangler.toml']).toContain('directory = "../node_modules/wideawake/site/public"');
    // Three folders up is where this repository was.
    expect(Object.entries(files).filter(([, text]) => /\.\.\/\.\.\/\.\./.test(text)).map(([f]) => f)).toEqual([]);
    expect(Object.values(files).join('\n')).not.toContain(ROOT);
  });

  it('installs, checks its types, runs its test, builds its page and dry-runs its deploy', async () => {
    const tmp = scratch('tmp-tea');
    const said: string[] = [];
    const project = await teaStand();
    const { trial } = await load();
    withEnv({ TMPDIR: tmp }, () => trial(project, tgz, (line) => void said.push(line)));
    expect(said.map((l) => l.split(' ')[0])).toEqual(['install', 'command', 'tools', 'types', 'tests', 'build', 'inner', 'deploy', 'installer']);
    expect(left(tmp)).toEqual([]);
  }, LONG);

  it('a name it needs that is not offered: types', async () => {
    const without = broken((pkg) => {
      const file = path.join(pkg, 'package/adapter.d.ts');
      const text = fs.readFileSync(file, 'utf8');
      expect(text).toMatch(/\bMAX_PLACE, /);
      fs.writeFileSync(file, text.replace(/\bMAX_PLACE, /, ''));
    });
    await otherStopsAt(await teaStand(), 'types', 'MAX_PLACE', without);
  }, LONG);
});

describe('a package that is broken does not pass', () => {
  it('not marked private: install', async () => {
    await stopsAt('install', 'private', asItIs, broken(manifest((json) => delete json.private)));
  }, LONG);

  it('without its command: command', async () => {
    await stopsAt('command', 'node_modules/.bin/wideawake is not there', asItIs, broken(manifest((json) => delete json.bin)));
  }, LONG);

  it('a declaration missing: types', async () => {
    await stopsAt('types', 'display', asItIs, broken(remove('format/display.d.ts')));
  }, LONG);

  it('a script missing behind a declaration: tests', async () => {
    await stopsAt('tests', 'screen', asItIs, broken(remove('format/screen.js')));
  }, LONG);

  // Lines added to the command's build: it still builds, and does one thing more.
  const added = (text: string) => (pkg: string) => fs.appendFileSync(path.join(pkg, 'mac/build.js'), text);

  it('a command that connects, and swallows that it could not: build', async () => {
    // fetch refuses some ports itself, before any connection; this one it tries.
    await stopsAt('build', 'it tried to connect to', asItIs, broken(added("\nawait fetch('http://127.0.0.1:65000/').catch(() => {});\n")));
  }, LONG);

  it('a command that writes a file outside the spool: build', async () => {
    await stopsAt('build', 'it wrote where it may not', asItIs, broken(added("\nimport { writeFileSync } from 'node:fs';\nwriteFileSync('stray', 'made up');\n")));
  }, LONG);

  it('an inner file offered: inner', async () => {
    const offered = manifest((json) => {
      (json.exports as Record<string, string>)['./mac/build.js'] = './mac/build.js';
    });
    await stopsAt('inner', 'wideawake/mac/build.js', asItIs, broken(offered));
  }, LONG);

  it('the site entry missing: deploy', async () => {
    await stopsAt('deploy', 'site/index.js', asItIs, broken(remove('site/index.js')));
  }, LONG);

  it.runIf(MAC)('a file the installer reads missing: installer', async () => {
    await stopsAt('installer', 'mac/courier/wake', asItIs, broken(remove('mac/courier/wake')));
  }, LONG);
});
