import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { macRoute } from './mac-side.ts';
import { allowedModules, harnessRoute, stubNodeImports } from './page.ts';
import { makeWorld } from './world.ts';

const get = (path: string) => new Request(`http://127.0.0.1:8787${path}`);

function filesUnder(dir: string, out: string[] = [], depth = 0): string[] {
  if (depth > 6) return out;
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return out;
  }
  for (const n of names) {
    if (n === 'node_modules' || n === '.git' || n === '.claude' || n === '.superpowers') continue;
    const p = join(dir, n);
    try {
      const s = statSync(p);
      if (s.isDirectory()) filesUnder(p, out, depth + 1);
      else if (s.isFile() && s.size < 2_000_000) out.push(p);
    } catch {
      /* skip */
    }
  }
  return out;
}

describe('the harness page', () => {
  it('has both scripts and the made-up authenticator comes first', async () => {
    const world = await makeWorld({ answering: true });
    const res = await harnessRoute(get('/__harness/'), world);
    expect(res?.status).toBe(200);
    expect(res?.headers.get('Content-Type')).toContain('text/html');
    expect(res?.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    const html = await res!.text();
    const a = html.indexOf('src="/__harness/passkey.js"');
    const b = html.indexOf('src="/app/main.js"');
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a);
  });

  it('serves passkey.js as javascript', async () => {
    const world = await makeWorld({ answering: true });
    const res = await harnessRoute(get('/__harness/passkey.js'), world);
    expect(res?.status).toBe(200);
    expect(res?.headers.get('Content-Type')).toContain('text/javascript');
  });

  it('serves the made-up authenticator with types stripped', async () => {
    const world = await makeWorld({ answering: true });
    const res = await harnessRoute(get('/__harness/src/site/test/fake-authenticator.ts'), world);
    expect(res?.status).toBe(200);
    expect(res?.headers.get('Content-Type')).toContain('text/javascript');
    const text = await res!.text();
    expect(text).toContain('fakeCredentials');
    expect(text).not.toContain(': FakeOptions');
  });

  it('serves what the authenticator imports, and nothing node-only reaches the browser', async () => {
    const world = await makeWorld({ answering: true });
    for (const p of ['format/test-p256.ts', 'format/contract.js']) {
      const res = await harnessRoute(get(`/__harness/src/${p}`), world);
      expect(res?.status, p).toBe(200);
      expect(await res!.text()).not.toMatch(/from 'node:/);
    }
  });

  it('every name a served module imports from node: is exported by the stub it is pointed at', async () => {
    const world = await makeWorld({ answering: true });
    let checked = 0;
    for (const rel of allowedModules()) {
      const raw = readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8');
      const wanted = [...raw.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]node:[a-z/_]+['"]/g)].flatMap((m) =>
        m[1]!.split(',').map((x) => x.trim().split(/\s+as\s+/)[0]!).filter(Boolean),
      );
      const served = await (await harnessRoute(get(`/__harness/src/${rel}`), world))!.text();
      expect(served, rel).not.toMatch(/['"]node:/);
      const urls = [...served.matchAll(/'(\/__harness\/node-stub\.js\?names=[^']*)'/g)].map((m) => m[1]!);
      const exported = new Set<string>();
      for (const u of urls) {
        const stub = await (await harnessRoute(get(u), world))!.text();
        for (const m of stub.matchAll(/export const (\w+) = __harnessNo;/g)) exported.add(m[1]!);
      }
      for (const n of wanted) {
        expect(exported.has(n), `${rel}: ${n}`).toBe(true);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('rewrites static, re-export, bare and dynamic node: imports each from its own names', () => {
    const out = stubNodeImports(
      [
        "import { randomBytes, createHash as h } from 'node:crypto';",
        "import 'node:fs';",
        "export { x } from 'node:buffer';",
        "const m = await import('node:os');",
        "import def, * as ns from 'node:path';",
      ].join('\n'),
    );
    expect(out).not.toMatch(/node:/);
    expect(out).toContain("names=randomBytes,createHash'");
    expect(out).toContain("export { x } from '/__harness/node-stub.js?names=x'");
    expect(out.split('\n').filter((l) => l.includes('node-stub.js?names=')).length).toBe(5);
  });

  it('the stub is a valid module for the names default and no, and for reserved words', async () => {
    const world = await makeWorld({ answering: true });
    const res = await harnessRoute(get('/__harness/node-stub.js?names=default,no,class,eval,arguments,x'), world);
    const body = await res!.text();
    const mod = (await import(`data:text/javascript,${encodeURIComponent(body)}`)) as Record<string, unknown>;
    expect(Object.keys(mod).sort()).toEqual(['default', 'no', 'x']);
    expect(() => (mod.no as () => void)()).toThrow(/Not available/);
    expect(() => (mod.default as () => void)()).toThrow(/Not available/);
  });

  it('the stub exports only valid names', async () => {
    const world = await makeWorld({ answering: true });
    const res = await harnessRoute(get('/__harness/node-stub.js?names=ok,bad-name,x;y'), world);
    const body = await res!.text();
    expect(body).toContain('export const ok = __harnessNo;');
    expect(body).not.toContain('bad-name');
    expect(body).not.toContain('x;y');
  });

  it.each([
    '/__harness/src/package.json',
    '/__harness/src/../package.json',
    '/__harness/src/%2e%2e/package.json',
    '/__harness/src/site/test/..%2f..%2fpackage.json',
    '/__harness/src/site%2ftest%2f..%2f..%2fpackage.json',
    '/__harness/src/site/test/../../package.json',
    '/__harness/src//etc/passwd',
    '/__harness/src/%2Fetc/passwd',
    '/__harness/src/site%5Csrc/routes.ts',
    '/__harness/src/site/src/routes.ts',
    '/__harness/src/site/test/harness/world.ts',
    '/__harness/src/',
    '/__harness/nothing',
  ])('404 for %s', async (p) => {
    const world = await makeWorld({ answering: true });
    const res = await harnessRoute(get(p), world);
    expect(res?.status).toBe(404);
  });

  it('returns null for a path that is not the harness', async () => {
    const world = await makeWorld({ answering: true });
    expect(await harnessRoute(get('/'), world)).toBeNull();
    expect(await harnessRoute(get('/app/main.js'), world)).toBeNull();
    expect(await harnessRoute(get('/__harness'), world)).toBeNull();
    expect(await harnessRoute(get('/__harnessx/key'), world)).toBeNull();
  });
});

describe('/__harness/key', () => {
  it('is private, not shared across origins, and different per world', async () => {
    const w1 = await makeWorld({ answering: true });
    const w2 = await makeWorld({ answering: true });
    const r1 = await harnessRoute(get('/__harness/key'), w1);
    const r2 = await harnessRoute(get('/__harness/key'), w2);
    expect(r1?.status).toBe(200);
    expect(r1?.headers.get('Cache-Control')).toMatch(/no-store/);
    expect(r1?.headers.get('Access-Control-Allow-Origin')).toBeNull();
    const k1 = (await r1!.json()) as { jwk: { d: string; x: string }; spki: string; hostname: string; origin: string };
    const k2 = (await r2!.json()) as { jwk: { d: string } };
    expect(k1.hostname).toBe('127.0.0.1');
    expect(k1.origin).toBe('https://127.0.0.1');
    expect(k1.hostname).toBe(new URL('http://127.0.0.1:8787/').hostname);
    expect(k1.spki).toBe(w1.key.spki);
    expect(k1.jwk.d).toBeTruthy();
    expect(k1.jwk.d).not.toBe(k2.jwk.d);
  });

  it('writes nothing to the output and no file holds the key', async () => {
    // Its own temporary folder: what the code under test writes through the temporary folder lands there, and that
    // is scanned, not the machine's shared one, whose size depends on whatever else is running.
    const own = mkdtempSync(join(tmpdir(), 'page-test-'));
    onTestFinished(() => rmSync(own, { recursive: true, force: true }));
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = own;
    const spies = [
      vi.spyOn(process.stdout, 'write'),
      vi.spyOn(process.stderr, 'write'),
      vi.spyOn(console, 'log'),
      vi.spyOn(console, 'error'),
      vi.spyOn(console, 'warn'),
      vi.spyOn(console, 'info'),
      vi.spyOn(console, 'debug'),
    ];
    for (const s of spies) s.mockImplementation(() => true);
    let d = '';
    try {
      const world = await makeWorld({ answering: true });
      d = world.key.privateJwk.d ?? '';
      for (const p of ['/__harness/', '/__harness/passkey.js', '/__harness/key', '/__harness/src/site/test/fake-authenticator.ts']) {
        await (await harnessRoute(get(p), world))!.text();
      }
      for (const p of ['/__harness/control', '/__harness/control.js']) await (await macRoute(get(p), world))!.text();
      const act = new Request('http://127.0.0.1:8787/__harness/mac/retire-key', { method: 'POST', body: '{}' });
      await (await macRoute(act, world))!.text();
      for (const s of spies) expect(s).not.toHaveBeenCalled();
    } finally {
      for (const s of spies) s.mockRestore();
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
    expect(d.length).toBeGreaterThan(20);
    const root = new URL('../../../', import.meta.url).pathname;
    for (const f of [...filesUnder(root), ...filesUnder(own)]) {
      let text = '';
      try {
        text = readFileSync(f, 'utf8');
      } catch {
        continue;
      }
      expect(text.includes(d), f).toBe(false);
    }
  }, 60_000);
});
