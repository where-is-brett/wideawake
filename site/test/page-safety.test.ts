import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

const root = new URL('../public', import.meta.url).pathname;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}
const text = files(root).filter((p) => extname(p) !== '.png');

const FORBIDDEN: [string, RegExp][] = [
  ['innerHTML', /innerHTML/],
  ['outerHTML', /outerHTML/],
  ['insertAdjacentHTML', /insertAdjacentHTML/],
  ['document.write', /document\.write/],
  ['eval', /\beval\s*\(/],
  ['new Function', /new\s+Function\b/],
  ['inline handler', /\bon[a-z]+\s*=\s*["']|\.on[a-z]+\s*=[^=]|setAttribute\(\s*['"]on/i],
  ['localStorage', /localStorage/],
  ['sessionStorage', /sessionStorage/],
  ['indexedDB', /indexedDB/],
  ['caches', /\bcaches\b/],
  ['serviceWorker', /serviceWorker/],
];

describe('page safety', () => {
  it('finds the page files', () => {
    expect(text.length).toBeGreaterThan(3);
  });
  for (const [name, re] of FORBIDDEN) {
    it('uses no ' + name, () => {
      const hits = text.filter((p) => re.test(readFileSync(p, 'utf8')) && !(name === 'indexedDB' && p === join(root, 'app', 'device-key.js')) && !(name === 'localStorage' && p === join(root, 'app', 'look', 'choice.js')));
      expect(hits).toEqual([]);
    });
  }
  it('index.html has no inline script and no style attribute', () => {
    const html = readFileSync(join(root, 'index.html'), 'utf8');
    for (const m of html.matchAll(/<script\b([^>]*)>/gi)) expect(m[1]).toMatch(/\bsrc=/);
    expect(html).not.toMatch(/<script\b(?![^>]*\bsrc=)/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(html).not.toMatch(/<style\b/i);
  });
});
