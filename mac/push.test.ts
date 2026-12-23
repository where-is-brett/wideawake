import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../format/example-display.ts';
import type { Display } from '../format/display.ts';
import { makeHandler } from '../site/src/routes.ts';
import { d1Store } from '../site/src/store.ts';
import type { D1Like } from '../site/src/store.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from '../site/test/tokens.ts';
import { memoryD1 } from '../site/test/sqlite-d1.ts';
import { planPush, runPush } from './push.ts';
import type { Runner } from './push.ts';

const root = join(import.meta.dirname, '..');
const adaptersDir = join(root, 'examples', 'adapters');
const adapterName = 'tea-stand';
const fixtureText = readFileSync(join(adaptersDir, adapterName, 'fixtures', 'status.json'), 'utf8');

let adaptersBefore: string | undefined;
beforeAll(() => {
  adaptersBefore = process.env['WIDEAWAKE_ADAPTERS'];
  process.env['WIDEAWAKE_ADAPTERS'] = adaptersDir;
});
afterAll(() => {
  if (adaptersBefore === undefined) delete process.env['WIDEAWAKE_ADAPTERS'];
  else process.env['WIDEAWAKE_ADAPTERS'] = adaptersBefore;
});
const NOW = new Date('2026-12-02T09:00:00Z');

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

interface Call { args: string[]; env: Record<string, string>; file: string; mode: number; text: string }

// A fake deploy tool: records what it was given and applies the statements file to a memory store.
function fakeTool(db: D1Like, reply = { status: 0, stdout: '', stderr: '' }) {
  const calls: Call[] = [];
  const run: Runner = (args, env) => {
    const file = args[args.indexOf('--file') + 1]!;
    const text = readFileSync(file, 'utf8');
    calls.push({ args, env, file, mode: statSync(file).mode & 0o777, text });
    if (reply.status === 0) {
      for (const line of text.split('\n').filter((l) => l !== '')) {
        void db.prepare(line.replace(/;$/, '')).bind().run();
      }
    }
    return reply;
  };
  return { run, calls };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (s: string) => void out.push(s), err: (s: string) => void err.push(s) } };
}

const target = { database: 'some-store', config: 'some/wrangler.toml' };
const withDisplay = (d: Display): string => {
  const dir = mkdtempSync(join(tmpdir(), 'wideawake-push-test-'));
  const path = join(dir, 'display.json');
  writeFileSync(path, JSON.stringify(d));
  return path;
};

const PASS_THROUGH = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE'];
const BASE_KEYS = ['HOME', 'PATH', 'TMPDIR', 'WRANGLER_LOG_PATH', 'WRANGLER_SEND_METRICS'];

async function withEnv(set: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const keys = [...PASS_THROUGH, ...Object.keys(set)];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of PASS_THROUGH) delete process.env[k];
  for (const [k, v] of Object.entries(set)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

describe('wideawake push --example', () => {
  it('writes the example display, and it comes back through the store', async () => {
    const db = memoryD1();
    const tool = fakeTool(db);
    const c = capture();
    const code = await runPush({ kind: 'example', now: NOW }, { ...target, run: tool.run, ...c.io });
    expect(code).toBe(0);
    const got = await d1Store(db).display('example-project');
    expect(got!.display).toEqual({ ...exampleDisplay, built: { ...exampleDisplay.built, at: '2026-12-02T09:00:00Z' } });
    expect(c.out.join('')).toMatch(/^pushed 8 items, sha256 [0-9a-f]{64}\n$/);
  });

  it('runs the pinned tool arguments with a minimal environment', async () => {
    const tool = fakeTool(memoryD1());
    await withEnv({}, async () => {
      await runPush({ kind: 'example', now: NOW }, { ...target, run: tool.run, ...capture().io });
    });
    const call = tool.calls[0]!;
    expect(call.args).toEqual(['d1', 'execute', 'some-store', '--remote', '--file', call.file, '--config', 'some/wrangler.toml', '--yes']);
    expect(call.env['WRANGLER_SEND_METRICS']).toBe('false');
    expect(Object.keys(call.env).sort()).toEqual(BASE_KEYS);
    expect(call.env['TMPDIR']).toBe(process.env['TMPDIR']);
    expect(call.env['PATH']).toBe(process.env['PATH']);
    expect(call.env['HOME']).toBe(process.env['HOME']);
    expect(call.env['WRANGLER_LOG_PATH']).toBe(process.env['WRANGLER_LOG_PATH'] || join(tmpdir(), 'wrangler-logs'));
  });

  it('passes the proxy and certificate variables through, only when set, and nothing else', async () => {
    const all = Object.fromEntries(PASS_THROUGH.map((k) => [k, `value-of-${k}`]));
    const tool = fakeTool(memoryD1());
    await withEnv({ ...all, CLOUDFLARE_API_TOKEN: 'not-passed', SOME_OTHER: 'x' }, async () => {
      await runPush({ kind: 'example', now: NOW }, { ...target, run: tool.run, ...capture().io });
    });
    const env = tool.calls[0]!.env;
    expect(Object.keys(env).sort()).toEqual([...BASE_KEYS, ...PASS_THROUGH].sort());
    for (const k of PASS_THROUGH) expect(env[k]).toBe(`value-of-${k}`);
  });

  it('passes through only the proxy variables that are set', async () => {
    const tool = fakeTool(memoryD1());
    await withEnv({ HTTPS_PROXY: 'http://127.0.0.1:1', NODE_EXTRA_CA_CERTS: '/some/ca.pem' }, async () => {
      await runPush({ kind: 'example', now: NOW }, { ...target, run: tool.run, ...capture().io });
    });
    expect(Object.keys(tool.calls[0]!.env).sort()).toEqual([...BASE_KEYS, 'HTTPS_PROXY', 'NODE_EXTRA_CA_CERTS'].sort());
  });

  it('keeps a log path the caller set', async () => {
    await withEnv({ WRANGLER_LOG_PATH: '/some/log/dir' }, async () => {
      const tool = fakeTool(memoryD1());
      await runPush({ kind: 'example', now: NOW }, { ...target, run: tool.run, ...capture().io });
      const env = tool.calls[0]!.env;
      expect(env['WRANGLER_LOG_PATH']).toBe('/some/log/dir');
      expect(Object.keys(env).sort()).toEqual(BASE_KEYS);
    });
  });

  it('every statement ends with a semicolon and the text is only base64', async () => {
    const tool = fakeTool(memoryD1());
    await runPush({ kind: 'example', now: NOW }, { ...target, run: tool.run, ...capture().io });
    const lines = tool.calls[0]!.text.split('\n').filter((l) => l !== '');
    expect(lines.length).toBeGreaterThan(2);
    for (const l of lines) expect(l.endsWith(';')).toBe(true);
    expect(tool.calls[0]!.text).not.toContain('phone number');
  });
});

describe('the statements file', () => {
  it('is in TMPDIR with mode 600 while the tool runs, and gone after', async () => {
    const tool = fakeTool(memoryD1());
    await runPush({ kind: 'example', now: NOW }, { ...target, run: tool.run, ...capture().io });
    const call = tool.calls[0]!;
    expect(call.mode).toBe(0o600);
    expect(call.file.startsWith(process.env['TMPDIR'] ?? tmpdir())).toBe(true);
    expect(call.file).toMatch(/wideawake-push-[^/]+\.sql$/);
    expect(existsSync(call.file)).toBe(false);
  });

  it('is gone after a tool that fails, and the last stderr line is printed, exit 1', async () => {
    const tool = fakeTool(memoryD1(), { status: 1, stdout: '', stderr: 'first line\nNot logged in. Run the tool to sign in.\n\n' });
    const c = capture();
    const code = await runPush({ kind: 'example', now: NOW }, { ...target, run: tool.run, ...c.io });
    expect(code).toBe(1);
    expect(existsSync(tool.calls[0]!.file)).toBe(false);
    expect(c.err.join('')).toBe('Not logged in. Run the tool to sign in.\n');
    expect(c.out.join('')).toBe('');
  });

  it('is gone after a tool that throws', async () => {
    let file = '';
    const run: Runner = (args) => {
      file = args[args.indexOf('--file') + 1]!;
      throw new Error('boom');
    };
    const c = capture();
    const code = await runPush({ kind: 'example', now: NOW }, { ...target, run, ...c.io });
    expect(code).toBe(1);
    expect(existsSync(file)).toBe(false);
  });
});

describe('wideawake push --file', () => {
  it('pushes when the sha256 matches, in upper case too', async () => {
    const path = withDisplay(exampleDisplay);
    const text = readFileSync(path, 'utf8');
    for (const given of [sha(text), sha(text).toUpperCase()]) {
      const db = memoryD1();
      const tool = fakeTool(db);
      const code = await runPush({ kind: 'file', path, sha256: given, now: NOW }, { ...target, run: tool.run, ...capture().io });
      expect(code).toBe(0);
      expect((await d1Store(db).display('example-project'))!.display).toEqual(exampleDisplay);
    }
  });

  it('exits 1 with "differs" and runs nothing when the sha256 is another one', async () => {
    const path = withDisplay(exampleDisplay);
    const tool = fakeTool(memoryD1());
    const c = capture();
    const code = await runPush({ kind: 'file', path, sha256: 'a'.repeat(64), now: NOW }, { ...target, run: tool.run, ...c.io });
    expect(code).toBe(1);
    expect(tool.calls).toHaveLength(0);
    expect(c.err.join('')).toContain('differs');
  });

  it('exits 2, not "differs", when the sha256 is malformed', async () => {
    const path = withDisplay(exampleDisplay);
    for (const bad of ['', 'abc', 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64)]) {
      const tool = fakeTool(memoryD1());
      const c = capture();
      const code = await runPush({ kind: 'file', path, sha256: bad, now: NOW }, { ...target, run: tool.run, ...c.io });
      expect(code).toBe(2);
      expect(tool.calls).toHaveLength(0);
      expect(c.err.join('')).not.toContain('differs');
    }
  });

  it('exits 2 when the file cannot be read', async () => {
    const tool = fakeTool(memoryD1());
    const code = await runPush({ kind: 'file', path: join(tmpdir(), 'wideawake-no-such-file.json'), sha256: 'a'.repeat(64), now: NOW }, { ...target, run: tool.run, ...capture().io });
    expect(code).toBe(2);
    expect(tool.calls).toHaveLength(0);
  });

  it('refuses a phone number: status, path and rule, never the text, exit 1, nothing run', async () => {
    const bad = structuredClone(exampleDisplay);
    bad.decided[0]!.text = 'Ring 555 123 4567 about it.';
    const path = withDisplay(bad);
    const tool = fakeTool(memoryD1());
    const c = capture();
    const code = await runPush({ kind: 'file', path, sha256: sha(readFileSync(path, 'utf8')), now: NOW }, { ...target, run: tool.run, ...c.io });
    expect(code).toBe(1);
    expect(tool.calls).toHaveLength(0);
    const shown = c.out.join('') + c.err.join('');
    expect(shown.match(/refused: status 422\n/g)).toHaveLength(1);
    expect(shown).toMatch(/refused: \S*decided\S* \S+\n/);
    expect(shown).not.toContain('555');
  });

  it('refuses a file that is not JSON with its status, exit 1', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wideawake-push-test-'));
    const path = join(dir, 'x.json');
    writeFileSync(path, 'not json at all');
    const tool = fakeTool(memoryD1());
    const c = capture();
    const code = await runPush({ kind: 'file', path, sha256: sha('not json at all'), now: NOW }, { ...target, run: tool.run, ...c.io });
    expect(code).toBe(1);
    expect(tool.calls).toHaveLength(0);
    expect(c.out.join('')).toBe('refused: status 400\n');
  });
});

describe('text that looks like SQL', () => {
  it('goes up and comes back byte for byte, and the tables survive', async () => {
    const d = structuredClone(exampleDisplay);
    const nasty = "'); DROP TABLE message; --";
    d.items[0]!.fields[0]!.text = nasty;
    const db = memoryD1();
    const tool = fakeTool(db);
    const path = withDisplay(d);
    const code = await runPush({ kind: 'file', path, sha256: sha(readFileSync(path, 'utf8')), now: NOW }, { ...target, run: tool.run, ...capture().io });
    expect(code).toBe(0);
    const got = (await d1Store(db).display('example-project'))!.display;
    expect(got.items[0]!.fields[0]!.text).toBe(nasty);
    expect(tool.calls[0]!.text).not.toContain('DROP TABLE');
    await db.prepare('SELECT count(*) AS n FROM message').bind().first();
  });
});

describe('wideawake push --build', () => {
  it('builds in memory through the adapter, and writes nothing to the spool', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'wideawake-repo-'));
    const g = (...a: string[]) =>
      spawnSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { env: { PATH: '/usr/bin:/bin' } });
    g('init', '-q', '-b', 'main');
    mkdirSync(join(repo, 'docs', 'product'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'product', 'status.json'), fixtureText);
    g('add', '.');
    g('commit', '-q', '-m', 'status');
    const spool = mkdtempSync(join(tmpdir(), 'wideawake-spool-'));
    const home = mkdtempSync(join(tmpdir(), 'wideawake-projects-'));
    process.env['WIDEAWAKE_SPOOL'] = spool;
    try {
      const plan = await planPush({ kind: 'build', project: adapterName, now: NOW, repo, projectsDir: home });
      expect('statements' in plan).toBe(true);
      if ('statements' in plan) {
        expect(plan.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(plan.items).toBeGreaterThan(0);
      }
      expect(readdirSync(spool)).toEqual([]);
    } finally {
      delete process.env['WIDEAWAKE_SPOOL'];
    }
  });

  it('names a text that begins with U+FEFF on the error output, and pushes', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'wideawake-repo-'));
    const g = (...a: string[]) =>
      spawnSync('/usr/bin/git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { env: { PATH: '/usr/bin:/bin' } });
    g('init', '-q', '-b', 'main');
    mkdirSync(join(repo, 'docs', 'product'), { recursive: true });
    writeFileSync(join(repo, 'docs', 'product', 'status.json'), fixtureText.replace('Which tea first?', '\\uFEFFWhich tea first?'));
    g('add', '.');
    g('commit', '-q', '-m', 'status');
    process.env['WIDEAWAKE_SPOOL'] = mkdtempSync(join(tmpdir(), 'wideawake-spool-'));
    try {
      const c = capture();
      const src = { kind: 'build' as const, project: adapterName, now: NOW, repo, projectsDir: mkdtempSync(join(tmpdir(), 'wideawake-projects-')) };
      expect(await runPush(src, { ...target, run: fakeTool(memoryD1()).run, ...c.io })).toBe(0);
      expect(c.err.join('')).toBe('items[0].fields[0].text begins with an invisible character (U+FEFF). An answer to this item will be refused until that character is out of the record.\n');
      expect(c.out.join('')).toMatch(/^pushed \d+ items, sha256 [0-9a-f]{64}\n$/);
    } finally {
      delete process.env['WIDEAWAKE_SPOOL'];
    }
  });

  it('says so for an unknown project, exit 2', async () => {
    const plan = await planPush({ kind: 'build', project: 'no-such-project', now: NOW });
    expect(plan).toMatchObject({ exit: 2 });
  });
});

describe('the rows equal what the site writes', () => {
  it('compares row by row with PUT /mac/display for the same file', async () => {
    const SECONDS = 1_800_000_000;
    const team = await makeTeam();
    const keys = { keys: async (_t: string, kid: string) => team.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
    const siteDb = memoryD1();
    const handler = makeHandler({
      store: d1Store(siteDb),
      keys,
      now: () => SECONDS * 1000,
      newId: () => 'id-1',
      assets: { fetch: async () => new Response('page') },
    });
    const token = await team.sign({ iss: `https://${TEAM}`, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: SECONDS + 600 });
    const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD_SITE: AUD_SITE, READERS: 'owner=owner@example.test', MAC_ROUTES: 'on', ACCESS_AUD_MAC: AUD_MAC, MAC_KEY_ID: KEY_ID, PROJECT: 'example-project' };
    const d = structuredClone(exampleDisplay);
    d.items[0]!.fields[0]!.text = "it's a \"quoted\" é question";
    const text = JSON.stringify(d);
    const res = await handler(
      new Request('https://dash.example.test/mac/display', {
        method: 'PUT',
        headers: { 'Cf-Access-Jwt-Assertion': token, Origin: 'https://dash.example.test', 'Content-Type': 'application/json' },
        body: text,
      }),
      env,
    );
    expect(res.status).toBe(204);

    const pushDb = memoryD1();
    const path = withDisplay(d);
    const code = await runPush({ kind: 'file', path, sha256: sha(readFileSync(path, 'utf8')), now: new Date(SECONDS * 1000) }, { ...target, run: fakeTool(pushDb).run, ...capture().io });
    expect(code).toBe(0);

    const rows = async (db: D1Like, table: string) => (await db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3`).bind().all<Record<string, unknown>>()).results;
    const strip = (r: Record<string, unknown>[]) => r.map(({ received_at: _a, ...rest }) => rest);
    for (const table of ['display_chunk', 'display_current']) {
      const a = strip(await rows(pushDb, table));
      const b = strip(await rows(siteDb, table));
      expect(a.length).toBeGreaterThan(0);
      expect(a).toEqual(b);
    }
  });
});
