// The attribute rules: the leaf refusal module, the repository's eol settings, attributes from outside
// the tree (refused), the paths a filter is set on, and the view (a borrowed git folder that reads
// attributes at one tree and the repository's eol settings). Kit repositories, made-up data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as landing from '../lib/landing.mjs';
import * as leaf from '../lib/refusal.mjs';
import { eolSettings, refuseOutsideAttributes, filteredPaths, withView } from '../lib/attrs.mjs';
import { mkTmp, sh, makeRepo, pieceRepo, refuses, succeeds, KIT_FORMAT } from './land-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const lines = {
  autocrlf: 'core.autocrlf is set to a value Wideawake does not read',
  eol: 'core.eol is set to a value Wideawake does not read',
  attrTree: 'attr.tree is set; Wideawake reads attributes from the tree only',
  info: 'info/attributes holds attribute rules; empty or move it, since Wideawake reads attributes from the tree only',
  infoUnreadable: 'info/attributes cannot be read',
};
const exact = (line) => (e) => e instanceof landing.Refusal && e.message === `refused: ${line}`;
const exactLine = (line) => new RegExp(`^land: refused: ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
const infoAttributes = (dir, text) => {
  fs.mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'info', 'attributes'), text);
};

// Run fn with process.env changed for the row only: HOME is a fake home under a temporary folder
// (returned to fn), XDG_CONFIG_HOME is removed, and `extra` is set. All of it is restored afterwards.
const withEnv = (extra, fn) => {
  const home = mkTmp('attrs-home-');
  const keys = ['HOME', 'XDG_CONFIG_HOME', ...Object.keys(extra)];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    process.env.HOME = home;
    delete process.env.XDG_CONFIG_HOME;
    for (const [k, v] of Object.entries(extra)) process.env[k] = v;
    return fn(home);
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
};
const globalFile = (base, text) => {
  const f = path.join(base, 'git', 'attributes');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
};

// ---- the leaf module ----

test('Refusal and refuse are one class and one function, from landing.mjs and from refusal.mjs', () => {
  assert.equal(landing.Refusal, leaf.Refusal);
  assert.equal(landing.refuse, leaf.refuse);
  assert.throws(() => leaf.refuse('x'), (e) => e instanceof landing.Refusal && e.message === 'refused: x');
});

test('object-format.mjs no longer imports landing.mjs', () => {
  const text = fs.readFileSync(path.join(here, '..', 'lib', 'object-format.mjs'), 'utf8');
  assert.doesNotMatch(text, /from\s+['"][^'"]*landing\.mjs['"]/);
});

// ---- eolSettings ----

test('eolSettings: unset gives nulls', () => {
  const dir = makeRepo();
  assert.deepEqual(eolSettings(dir), { autocrlf: null, eol: null });
});

test('eolSettings: core.autocrlf true, false, input are read', () => {
  for (const v of ['true', 'false', 'input']) {
    const dir = makeRepo();
    sh(dir, 'config', 'core.autocrlf', v);
    assert.deepEqual(eolSettings(dir), { autocrlf: v, eol: null }, v);
  }
});

test('eolSettings: core.eol lf, crlf, native are read', () => {
  for (const v of ['lf', 'crlf', 'native']) {
    const dir = makeRepo();
    sh(dir, 'config', 'core.eol', v);
    assert.deepEqual(eolSettings(dir), { autocrlf: null, eol: v }, v);
  }
});

test('eolSettings: core.autocrlf 1, an empty string and TRUE refuse with the exact line', () => {
  for (const v of ['1', '', 'TRUE']) {
    const dir = makeRepo();
    sh(dir, 'config', 'core.autocrlf', v);
    assert.throws(() => eolSettings(dir), exact(lines.autocrlf), JSON.stringify(v));
  }
});

test('eolSettings: core.eol with a value outside the list refuses with the exact line', () => {
  for (const v of ['1', '', 'CRLF']) {
    const dir = makeRepo();
    sh(dir, 'config', 'core.eol', v);
    assert.throws(() => eolSettings(dir), exact(lines.eol), JSON.stringify(v));
  }
});

// ---- refuseOutsideAttributes ----

// A program that leaves a mark when git runs it as a filter, the rule line that names it, and the config
// text that defines it. `ran()` says whether it was ever run.
const markerFilter = () => {
  const dir = mkTmp('attrs-mark-');
  const log = path.join(dir, 'ran');
  const script = path.join(dir, 'mark');
  fs.writeFileSync(script, `#!/bin/sh\necho "$1" >> '${log}'\ncat\n`, { mode: 0o755 });
  return { rule: '* filter=mk\n', config: `[filter "mk"]\n\tclean = ${script} clean\n\tsmudge = ${script} smudge\n`, script, ran: () => fs.existsSync(log) };
};
const globalConfig = (home, text) => fs.writeFileSync(path.join(home, '.gitconfig'), text);

test('refuseOutsideAttributes: core.attributesFile set has no effect', () => {
  const dir = makeRepo();
  const m = markerFilter();
  const file = path.join(mkTmp('attrs-file-'), 'attrs');
  fs.writeFileSync(file, m.rule);
  sh(dir, 'config', 'core.attributesFile', file);
  sh(dir, 'config', 'filter.mk.clean', `${m.script} clean`);
  assert.doesNotThrow(() => refuseOutsideAttributes(dir));
  assert.equal(m.ran(), false);
});

test('refuseOutsideAttributes: attr.tree set refuses with the exact line', () => {
  const dir = makeRepo();
  sh(dir, 'config', 'attr.tree', 'HEAD');
  assert.throws(() => refuseOutsideAttributes(dir), exact(lines.attrTree));
});

test('refuseOutsideAttributes: info/attributes with `* eol=crlf` refuses', () => {
  const dir = makeRepo();
  infoAttributes(dir, '* eol=crlf\n');
  assert.throws(() => refuseOutsideAttributes(dir), exact(lines.info));
});

test('refuseOutsideAttributes: info/attributes with `*.bin binary` and `* binary` refuse', () => {
  for (const text of ['*.bin binary\n', '* binary\n']) {
    const dir = makeRepo();
    infoAttributes(dir, text);
    assert.throws(() => refuseOutsideAttributes(dir), exact(lines.info), text);
  }
});

test('refuseOutsideAttributes: info/attributes with `x filter=fake` refuses', () => {
  const dir = makeRepo();
  infoAttributes(dir, 'x filter=fake\n');
  assert.throws(() => refuseOutsideAttributes(dir), exact(lines.info));
});

test('refuseOutsideAttributes: info/attributes with `*.md diff=markdown` refuses now (any rule line does)', () => {
  const dir = makeRepo();
  infoAttributes(dir, '*.md diff=markdown\n');
  assert.throws(() => refuseOutsideAttributes(dir), exact(lines.info));
});

test('refuseOutsideAttributes: info/attributes of only comments and blanks passes, and so does none', () => {
  withEnv({}, () => {
    const dir = makeRepo();
    assert.doesNotThrow(() => refuseOutsideAttributes(dir));
    infoAttributes(dir, '# a comment\n\n   \n\t# another\n');
    assert.doesNotThrow(() => refuseOutsideAttributes(dir));
  });
});

test('refuseOutsideAttributes: a folder at info/attributes refuses with the cannot-be-read line', () => {
  const dir = makeRepo();
  fs.mkdirSync(path.join(dir, '.git', 'info', 'attributes'), { recursive: true });
  assert.throws(() => refuseOutsideAttributes(dir), exact(lines.infoUnreadable));
});

test('refuseOutsideAttributes: the global attributes file with a rule has no effect', () => {
  withEnv({}, (home) => {
    const dir = makeRepo();
    const m = markerFilter();
    globalConfig(home, m.config);
    globalFile(path.join(home, '.config'), m.rule);
    assert.doesNotThrow(() => refuseOutsideAttributes(dir));
    globalFile(path.join(home, '.config'), '* eol=crlf\n');
    assert.doesNotThrow(() => refuseOutsideAttributes(dir));
    assert.equal(m.ran(), false);
  });
});

test('refuseOutsideAttributes: the global attributes file of only comments and blanks passes, and so does none', () => {
  withEnv({}, (home) => {
    const dir = makeRepo();
    assert.doesNotThrow(() => refuseOutsideAttributes(dir));
    globalFile(path.join(home, '.config'), '# nothing\n\n  \n');
    assert.doesNotThrow(() => refuseOutsideAttributes(dir));
  });
});

test('refuseOutsideAttributes: an attributes file under XDG_CONFIG_HOME or HOME/.config has no effect', () => {
  withEnv({}, (home) => {
    const dir = makeRepo();
    const m = markerFilter();
    globalConfig(home, m.config);
    const xdg = mkTmp('attrs-xdg-');
    process.env.XDG_CONFIG_HOME = xdg;
    globalFile(xdg, m.rule);
    assert.doesNotThrow(() => refuseOutsideAttributes(dir), 'a rule under XDG_CONFIG_HOME is not read');
    fs.rmSync(path.join(xdg, 'git'), { recursive: true });
    globalFile(path.join(home, '.config'), m.rule);
    assert.doesNotThrow(() => refuseOutsideAttributes(dir), 'a rule only under HOME is not read');
    assert.equal(m.ran(), false);
  });
});

test('refuseOutsideAttributes: a global attributes path that is a folder has no effect', () => {
  withEnv({}, (home) => {
    const dir = makeRepo();
    fs.mkdirSync(path.join(home, '.config', 'git', 'attributes'), { recursive: true });
    assert.doesNotThrow(() => refuseOutsideAttributes(dir));
  });
});

// A git that answers `var GIT_ATTR_SYSTEM` with the path of a system attributes file holding a marker
// filter rule (or fails when `fail`), logging each such question; every other call goes to the real git.
function fakeGitNamingSystemFile(fail) {
  const real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  const bin = mkTmp('attrs-fakegit-');
  const m = markerFilter();
  const sysFile = path.join(bin, 'system-attributes');
  fs.writeFileSync(sysFile, m.rule);
  const asked = path.join(bin, 'asked');
  const answer = fail ? 'exit 1' : `echo '${sysFile}'; exit 0`;
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ "$1" = var ]; then echo "$2" >> '${asked}'; ${answer}; fi\nexec '${real}' "$@"\n`, { mode: 0o755 });
  return { bin, m, asked: () => fs.existsSync(asked) };
}

test('refuseOutsideAttributes: a system attributes file named by `git var`, with GIT_ATTR_NOSYSTEM in the caller\'s environment, has no effect: it is never read', () => {
  for (const fail of [false, true]) {
    const f = fakeGitNamingSystemFile(fail);
    withEnv({ PATH: `${f.bin}:${process.env.PATH}`, GIT_ATTR_NOSYSTEM: '1' }, (home) => {
      globalConfig(home, f.m.config);
      const dir = makeRepo();
      assert.doesNotThrow(() => refuseOutsideAttributes(dir), fail ? 'a failing git var' : 'a rule in the named file');
      assert.equal(f.asked(), false, 'git var is not asked');
      assert.equal(f.m.ran(), false);
    });
  }
});

test('refuseOutsideAttributes: a system attributes file with a rule has no effect', () => {
  const f = fakeGitNamingSystemFile(false);
  withEnv({ PATH: `${f.bin}:${process.env.PATH}` }, (home) => {
    globalConfig(home, f.m.config);
    assert.doesNotThrow(() => refuseOutsideAttributes(makeRepo()));
    assert.equal(f.asked(), false, 'the system file is not looked up');
    assert.equal(f.m.ran(), false);
  });
});

// ---- through the landing ----

test('a piece landing with info/attributes `* eol=crlf` is refused with the exact line, nothing changed', () => {
  const dir = pieceRepo();
  infoAttributes(dir, '* eol=crlf\n');
  refuses(dir, ['piece', 'order-form'], {}, exactLine(lines.info));
});

test('a piece landing with core.attributesFile set has no effect: it lands, and no filter it names runs', () => {
  const dir = pieceRepo();
  const m = markerFilter();
  const file = path.join(mkTmp('attrs-file-'), 'attrs');
  fs.writeFileSync(file, m.rule);
  sh(dir, 'config', 'core.attributesFile', file);
  sh(dir, 'config', 'filter.mk.clean', `${m.script} clean`);
  sh(dir, 'config', 'filter.mk.smudge', `${m.script} smudge`);
  succeeds(dir, ['piece', 'order-form'], {});
  assert.equal(m.ran(), false);
  // the same outcome and tree as the same kit without the setting
  const plain = pieceRepo();
  succeeds(plain, ['piece', 'order-form'], {});
  assert.equal(sh(dir, 'rev-parse', 'HEAD^{tree}').trim(), sh(plain, 'rev-parse', 'HEAD^{tree}').trim());
});

test('a piece landing with attr.tree set is refused with the exact line, nothing changed', () => {
  const dir = pieceRepo();
  sh(dir, 'config', 'attr.tree', 'HEAD');
  refuses(dir, ['piece', 'order-form'], {}, exactLine(lines.attrTree));
});

test('a piece landing with a rule in the global attributes file has no effect: it lands, and no filter it names runs', () => {
  const dir = pieceRepo();
  const home = mkTmp('attrs-home-');
  const m = markerFilter();
  globalConfig(home, m.config);
  globalFile(path.join(home, '.config'), m.rule);
  succeeds(dir, ['piece', 'order-form'], { HOME: home, XDG_CONFIG_HOME: '' });
  assert.equal(m.ran(), false);
  // the same outcome and tree as the same kit under a home without the setting
  const plain = pieceRepo();
  succeeds(plain, ['piece', 'order-form'], { HOME: mkTmp('attrs-home-'), XDG_CONFIG_HOME: '' });
  assert.equal(sh(dir, 'rev-parse', 'HEAD^{tree}').trim(), sh(plain, 'rev-parse', 'HEAD^{tree}').trim());
});

// ---- filteredPaths ----

test('filteredPaths: the paths whose filter is set at the tree; -filter and unspecified are not', () => {
  const dir = makeRepo({
    extra: {
      '.gitattributes': 'big.bin filter=fake\nother.bin -filter\n',
      'big.bin': 'big\n',
      'other.bin': 'other\n',
      'plain.bin': 'plain\n',
    },
  });
  const tree = sh(dir, 'rev-parse', 'HEAD^{tree}').trim();
  assert.deepEqual(filteredPaths(dir, KIT_FORMAT, tree), new Set(['big.bin']));
});

// ---- withView ----

test('withView: on an eol=crlf repository the view is clean after a checkout, and 0.1\'s empty attribute source is not', () => {
  const dir = makeRepo({ extra: { '.gitattributes': '*.txt text eol=crlf\n', 'src/a.txt': 'a\n' } });
  fs.rmSync(path.join(dir, 'src', 'a.txt'));
  sh(dir, 'checkout', '--', 'src/a.txt');
  assert.equal(fs.readFileSync(path.join(dir, 'src', 'a.txt'), 'utf8'), 'a\r\n', 'the checkout wrote CRLF');
  const tree = sh(dir, 'rev-parse', 'HEAD^{tree}').trim();
  const c = { root: dir, format: KIT_FORMAT, eol: eolSettings(dir) };

  const inView = withView(c, tree, (run) => {
    assert.equal(run('read-tree', tree).status, 0);
    run('update-index', '--really-refresh');
    return run('diff-files', '--quiet').status;
  });
  assert.equal(inView, 0, 'clean under the tree\'s attributes');

  const emptyTree = sh(dir, 'hash-object', '-t', 'tree', '--stdin').trim();
  const oldWay = withView(c, emptyTree, (run) => {
    assert.equal(run('read-tree', tree).status, 0);
    run('update-index', '--really-refresh');
    return run('diff-files', '--quiet').status;
  });
  assert.notEqual(oldWay, 0, 'the empty attribute source sees the CRLF file as changed');
});

test('withView without c.eol throws a plain Error', () => {
  const dir = makeRepo();
  const tree = sh(dir, 'rev-parse', 'HEAD^{tree}').trim();
  assert.throws(
    () => withView({ root: dir, format: KIT_FORMAT }, tree, () => 0),
    (e) => e instanceof Error && !(e instanceof landing.Refusal) && e.message === 'withView needs c.eol',
  );
});
