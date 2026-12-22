import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

// The folder of this file, found from its own address, not the working directory.
const MACHINE = new URL('.', import.meta.url).pathname;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const FILES = walk(MACHINE).map((f) => ({ file: f, rel: path.relative(MACHINE, f), text: fs.readFileSync(f, 'utf8') }));
const TS = FILES.filter((f) => f.rel.endsWith('.ts'));
const SOURCE = TS.filter((f) => !f.rel.endsWith('.test.ts'));

// Forbidden strings are built from pieces, so this file does not hold them itself.
const USERS = '/' + 'Users' + '/';
const VOLUMES = '/' + 'Volumes' + '/';
// A host name ending in local; the settings file name with local in it is not one.
const LOCAL_HOST = /\b[a-z0-9-]+\.local\b(?!\.json)/;
const LABEL = /\b(?:local|com|org|io|net|dev)\.[a-z0-9-]+\.[a-z0-9.-]+\b/;
const ALLOWED_IMPORTS = new Set(['node:fs', 'node:path', 'node:os', 'node:child_process', 'node:url']);

function importsOf(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^\s*(?:import|export)\b[^;'"]*?\bfrom\s+(['"])([^'"]+)\1/gm)) out.push(m[2]);
  for (const m of text.matchAll(/^\s*import\s+(['"])([^'"]+)\1/gm)) out.push(m[2]);
  for (const m of text.matchAll(/\bimport\s*\(\s*['"`]([^'"`]+)/g)) out.push(m[1]);
  for (const m of text.matchAll(/\brequire\s*\(\s*['"`]([^'"`]+)/g)) out.push(m[1]);
  return out;
}

// Each returns the first banned call it finds, or undefined.
function networkCall(text: string): string | undefined {
  return /\bfetch\s*\(|\bWebSocket\b|\bgetBuiltinModule\b/.exec(text)?.[0];
}

function programCall(text: string): string | undefined {
  const bans = [
    /(?<![\w.])exec\s*\(/,
    /\b(?:cp|child_process)\.exec\w*\s*\(/,
    /\bexecSync\b|\bexecFile/,
    /(?<![\w])spawn\s*\(/,
    /\bcp\.spawn\s*\(/,
    /(?<![\w])fork\s*\(/,
  ];
  for (const b of bans) {
    const hit = b.exec(text);
    if (hit !== null) return hit[0];
  }
  return undefined;
}

// Built from pieces: the workspace name scan bans one word inside this call's name.
const WS_CALL = 'createWriteS' + 'tream';
const WRITE_NAMES = ['writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rm', 'rmdir', 'chmod', 'chown', 'lchown', 'rename', 'unlink', 'copyFile', 'cp', 'symlink', 'link', 'truncate', 'utimes', 'open', WS_CALL];
const WRITE_CALL = new RegExp(`(?<![\\w])(?:${WRITE_NAMES.join('|')})(?:Sync)?\\s*\\(`);

function writeCall(text: string): string | undefined {
  return WRITE_CALL.exec(text)?.[0];
}

describe('the rule scanners themselves', () => {
  it('read imports in either quote kind', () => {
    expect(importsOf('import * as http from "node:http";')).toEqual(['node:http']);
    expect(importsOf("import * as net from 'node:net';")).toEqual(['node:net']);
    expect(importsOf('import "node:dgram";')).toEqual(['node:dgram']);
  });
  it('catch the network and module-loading calls', () => {
    // The fetch sample is built from pieces, so this file passes its own fetch rule.
    for (const t of ["process.getBuiltinModule('node:net')", 'new WebSocket(address)', 'await ' + 'fe' + 'tch(x)']) {
      expect(networkCall(t), t).toBeDefined();
    }
  });
  it('catch another program being run', () => {
    for (const t of ['cp.fork(x)', 'fork(x)', 'cp.exec(x)', 'spawn(x)']) expect(programCall(t), t).toBeDefined();
  });
  it('catch every write call', () => {
    for (const t of [
      `fs.${WS_CALL}(p)`,
      'fs.appendFileSync(p, x)',
      'fs.copyFile(a, b)',
      'fs.cpSync(a, b)',
      'fs.symlinkSync(a, b)',
      'fs.linkSync(a, b)',
      'fs.truncateSync(p)',
    ]) {
      expect(writeCall(t), t).toBeDefined();
    }
  });
});

describe('ground rules', () => {
  it('finds the files', () => {
    expect(FILES.length).toBeGreaterThan(10);
    expect(SOURCE.map((f) => f.rel)).toContain('probe.ts');
    expect(SOURCE.map((f) => f.rel)).toContain('check.ts');
  });

  it('names no machine, volume, local host or launch job label', () => {
    for (const { rel, text } of FILES) {
      expect(text.includes(USERS), `${rel} holds a home path`).toBe(false);
      expect(text.includes(VOLUMES), `${rel} holds a volume path`).toBe(false);
      expect(LOCAL_HOST.test(text), `${rel} holds a local host`).toBe(false);
      expect(LABEL.test(text), `${rel} holds a job label`).toBe(false);
    }
  });

  it('imports only the five node modules, vitest in tests, and its own files', () => {
    for (const { rel, text } of TS) {
      const isTest = rel.endsWith('.test.ts');
      for (const spec of importsOf(text)) {
        const ok =
          ALLOWED_IMPORTS.has(spec) ||
          (isTest && spec === 'vitest') ||
          (spec.startsWith('./') && !spec.includes('..'));
        expect(ok, `${rel} imports ${spec}`).toBe(true);
      }
    }
  });

  it('never calls the network', () => {
    for (const { rel, text } of SOURCE) {
      expect(networkCall(text), `${rel} calls the network`).toBeUndefined();
    }
    for (const { rel, text } of TS) {
      expect(/\bfetch\s*\(/.test(text), `${rel} calls fetch`).toBe(false);
    }
  });

  it('calls spawnSync once, in probe.ts, with /bin/launchctl as the program', () => {
    const calls: { rel: string; first: string; text: string }[] = [];
    for (const { rel, text } of SOURCE) {
      for (const m of text.matchAll(/(?<![\w])spawnSync\s*\(\s*([^,)]+)/g)) calls.push({ rel, first: m[1].trim(), text });
    }
    expect(calls).toHaveLength(1);
    expect(calls[0].rel).toBe('probe.ts');
    const first = calls[0].first;
    if (first.startsWith("'") || first.startsWith('"')) {
      expect(first.slice(1, -1)).toBe('/bin/launchctl');
    } else {
      const holder = new RegExp(`const\\s+${first}\\s*=\\s*'([^']+)'`).exec(calls[0].text);
      expect(holder?.[1]).toBe('/bin/launchctl');
    }
  });

  it('runs no other program and imports child_process nowhere but probe.ts', () => {
    for (const { rel, text } of SOURCE) {
      expect(programCall(text), `${rel} runs a program`).toBeUndefined();
      if (rel !== 'probe.ts') expect(importsOf(text), `${rel} imports child_process`).not.toContain('node:child_process');
    }
  });

  it('writes nothing: no write call of any kind in a source file', () => {
    for (const { rel, text } of SOURCE) {
      expect(writeCall(text), `${rel} holds a write call`).toBeUndefined();
    }
  });
});
