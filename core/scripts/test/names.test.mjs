import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GENERIC_LITERALS, NAME_LITERALS, loadNameLiterals } from './names.mjs';

function withTemp(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'names-test-'));
  try {
    fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('loadNameLiterals reads every adapter list in folder order', () => {
  withTemp((root) => {
    fs.mkdirSync(path.join(root, 'adapters', 'b'), { recursive: true });
    fs.mkdirSync(path.join(root, 'adapters', 'a'), { recursive: true });
    fs.mkdirSync(path.join(root, 'adapters', 'c'), { recursive: true });
    fs.writeFileSync(path.join(root, 'adapters', 'b', 'names.txt'), 'zeta\n\n# note\n  eta \r\n');
    fs.writeFileSync(path.join(root, 'adapters', 'a', 'names.txt'), 'alpha\n');
    assert.deepEqual(loadNameLiterals(root), ['alpha', 'zeta', 'eta']);
  });
});

test('loadNameLiterals with no adapters folder gives nothing', () => {
  withTemp((root) => {
    assert.deepEqual(loadNameLiterals(root), []);
  });
});

test('loadNameLiterals refuses a linked or unreadable list', () => {
  withTemp((root) => {
    const dir = path.join(root, 'adapters', 'a');
    fs.mkdirSync(dir, { recursive: true });
    const real = path.join(root, 'real.txt');
    fs.writeFileSync(real, 'alpha\n');
    fs.symlinkSync(real, path.join(dir, 'names.txt'));
    assert.throws(() => loadNameLiterals(root), /names\.txt/);
  });
  withTemp((root) => {
    fs.mkdirSync(path.join(root, 'adapters', 'a', 'names.txt'), { recursive: true });
    assert.throws(() => loadNameLiterals(root), /names\.txt/);
  });
  withTemp((root) => {
    const dir = path.join(root, 'adapters', 'a');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'names.txt'), Buffer.from([0xff, 0xfe, 0x00]));
    assert.throws(() => loadNameLiterals(root), /names\.txt/);
  });
});

test('loadNameLiterals refuses a linked adapter folder', () => {
  withTemp((root) => {
    fs.mkdirSync(path.join(root, 'adapters'), { recursive: true });
    const real = path.join(root, 'real');
    fs.mkdirSync(real);
    fs.writeFileSync(path.join(real, 'names.txt'), 'alpha\n');
    fs.symlinkSync(real, path.join(root, 'adapters', 'linked'));
    fs.writeFileSync(path.join(root, 'adapters', 'plain.txt'), 'ignored\n');
    assert.throws(() => loadNameLiterals(root), /linked/);
  });
});

test('the generic machine paths stay in core', () => {
  assert.equal(GENERIC_LITERALS.length, 5);
  for (const lit of GENERIC_LITERALS) assert.ok(NAME_LITERALS.includes(lit));
});

// The system form's fixed install root and its parent pass the names scan,
// in exactly these forms; the rest of the ban is unchanged. Built from the exported literals, so a rename moves them.
test('the system form fixed root passes the names scan only in its allowed forms', async () => {
  const { SYSTEM_ROOT_LITERALS, findNames } = await import('./names.mjs');
  const [rootLit, parent] = SYSTEM_ROOT_LITERALS;
  assert.equal(SYSTEM_ROOT_LITERALS.length, 2);
  assert.ok(rootLit.startsWith(`${parent}/`), rootLit);
  const passes = [
    rootLit,
    `SYS=${rootLit}`,
    `x ${rootLit}/0.1.0/core/pages y`,
    `'${rootLit}'`,
    `"${rootLit}/records/0.1.0"`,
    `UP='/ /usr /usr/local ${parent}'`,
    `up: ['/usr/local', '${parent}']`,
    `${parent} and more`,
    `"${parent}"`,
    parent,
  ];
  for (const line of passes) assert.deepEqual(findNames('p', line), [], line);
  const ul = parent.slice(0, parent.length - 'lib'.length);
  const findings = [
    `${parent}/other`,
    `${ul}bin`,
    ul,
    `${parent}x`,
    `${rootLit}x`,
    `${rootLit}-two`,
    `${parent}/wheel`,
    `${rootLit.toUpperCase()}`,
    `${rootLit} and ${parent}/other`,
  ];
  for (const line of findings) assert.deepEqual(findNames('p', line), ['p:1'], line);
});

test('every generic literal is still a finding, next to an allowed root', async () => {
  const { SYSTEM_ROOT_LITERALS, findNames } = await import('./names.mjs');
  for (const lit of GENERIC_LITERALS) {
    assert.deepEqual(findNames('p', `${SYSTEM_ROOT_LITERALS[0]} ${lit}x`), ['p:1'], lit);
  }
});

// The command line tools' fixed place passes as a whole path, or followed by /. Built from pieces, as the
// file is scanned too.
test('the command line tools fixed place passes the names scan only as that path', async () => {
  const { findNames } = await import('./names.mjs');
  const library = '/Lib' + 'rary/';
  const tools = `${library}Developer/CommandLineTools`;
  const passes = [tools, `'${tools}'`, `"${tools}"`, `${tools}/usr/bin/git`, `DEVELOPER_DIR=${tools}`, `x ${tools} y`];
  for (const line of passes) assert.deepEqual(findNames('p', line), [], line);
  const home = '/Us' + 'ers/someone';
  const findings = [
    `${tools}2`,
    `${tools}-beta`,
    tools.toLowerCase(),
    `${library}Developer/commandLineTools`,
    `${library}Developer/`,
    `${home}${tools}`,
    `~${tools}`,
    `\${HOME}${tools}`,
    `/srv/x${tools}`,
    `${tools} and ${library}Other`,
    `${tools}/a${library}b`,
  ];
  for (const line of findings) assert.deepEqual(findNames('p', line), ['p:1'], line);
});

// The installer's line with the published address holds its owner's name. It passes only as that whole line in
// that one file. Built from pieces, and with whatever name an adapter lists standing for the owner.
test('the published address passes the names scan only as the PAGE line of the installer', async (t) => {
  const { NAME_LITERALS, findNames } = await import('./names.mjs');
  const word = NAME_LITERALS.find((l) => /^[A-Za-z0-9-]+$/.test(l));
  if (word === undefined) return t.skip('no adapter lists a name that could stand in an address');
  const file = 'core/install/wideawake-installer';
  const line = `PAGE=${'https'}://github.com/${word}/made-up.repo`;
  assert.deepEqual(findNames(file, `ok\n${line}\nok`), []);
  const found = [['core/install/other', line], [file, `${line} `], [file, `${line} # more`], [file, `x ${line}`], [file, line.replace('https', 'http')]];
  for (const [path, text] of found) assert.deepEqual(findNames(path, text), [`${path}:1`], `${path}: ${text}`);
});
