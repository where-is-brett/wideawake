import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = new URL('../public', import.meta.url).pathname;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}
const text = files(root).filter((p) => /\.(js|css|html|json|webmanifest|svg|txt)$/.test(p));

describe('page storage', () => {
  it('only device-key.js names indexedDB', () => {
    const hits = text.filter((p) => /indexedDB/.test(readFileSync(p, 'utf8'))).map((p) => relative(root, p));
    expect(hits).toEqual(['app/device-key.js']);
  });

  it('device-key.js assigns no on-property', () => {
    const src = readFileSync(join(root, 'app', 'device-key.js'), 'utf8');
    expect(src).not.toMatch(/\bon[a-z]+\s*=\s*["']|\.on[a-z]+\s*=[^=]|setAttribute\(\s*['"]on/i);
  });
});
