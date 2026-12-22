import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { fail, hostAllowed, onePlug } from './serve.ts';

describe('hostAllowed', () => {
  it('accepts only 127.0.0.1 with the harness own port', () => {
    expect(hostAllowed('127.0.0.1:8787', 8787)).toBe(true);
    for (const h of [undefined, '', 'localhost:8787', '127.0.0.1', '127.0.0.1:8788', 'evil.example.test', 'evil.example.test:8787', '127.0.0.1:8787.evil.example.test', '[::1]:8787']) {
      expect(hostAllowed(h, 8787), String(h)).toBe(false);
    }
  });
});

describe('onePlug', () => {
  it('takes exactly one match', () => {
    expect(onePlug(['a/answers-mac.ts'])).toBe('a/answers-mac.ts');
  });
  it('refuses none and several, in one line', () => {
    for (const m of [[], ['a', 'b']]) {
      expect(() => onePlug(m)).toThrow(/exactly one/);
      try {
        onePlug(m);
      } catch (e) {
        expect((e as Error).message).not.toContain('\n');
      }
    }
  });
});

describe('fail', () => {
  const out = (headersSent: boolean) => ({ headersSent, destroy: vi.fn(), writeHead: vi.fn(), end: vi.fn() });
  it('answers 500 when nothing was sent', () => {
    const o = out(false);
    fail(o);
    expect(o.writeHead).toHaveBeenCalledWith(500, expect.any(Object));
    expect(o.end).toHaveBeenCalled();
    expect(o.destroy).not.toHaveBeenCalled();
  });
  it('destroys the response, and writes nothing more, once headers are out', () => {
    const o = out(true);
    fail(o);
    expect(o.destroy).toHaveBeenCalled();
    expect(o.writeHead).not.toHaveBeenCalled();
    expect(o.end).not.toHaveBeenCalled();
  });
});

describe('the launch entries', () => {
  const launch = JSON.parse(readFileSync(new URL('../../../.claude/launch.json', import.meta.url), 'utf8')) as {
    configurations: { name: string; runtimeArgs: string[]; port: number; url: string }[];
  };
  it('has a register entry on its own port, loopback only', () => {
    const c = launch.configurations.find((x) => x.name === 'dashboard-harness-register');
    expect(c?.port).toBe(8789);
    expect(c?.url).toBe('http://127.0.0.1:8789');
    expect(c?.runtimeArgs).toContain('register');
    expect(new Set(launch.configurations.map((x) => x.port)).size).toBe(launch.configurations.length);
  });
});
