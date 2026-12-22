import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Pause and Resume were dropped from the page. The store's pause mechanism stays, dormant:
// nothing in the site's code outside the store itself may set or clear the paused state.

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const STORE = 'heavy-store.ts';

const CALL_RE = /\b(?:pause|issueResume|resume)\s*\(|\[\s*['"`](?:pause|issueResume|resume)['"`]\s*\]|\{[^}]*\b(?:pause|issueResume|resume)\b[^}]*\}\s*=/;
const WRITE_RE = /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["`[]?paused\b/i;

function sources(dir: string, at = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, at), { withFileTypes: true })) {
    const rel = at === '' ? e.name : `${at}/${e.name}`;
    if (e.isDirectory()) out.push(...sources(dir, rel));
    else if (e.isFile() && /\.[cm]?[jt]s$/.test(e.name)) out.push(rel);
  }
  return out.sort();
}

const files = sources(SRC);
const read = (rel: string): string => readFileSync(join(SRC, rel), 'utf8');

test('the scan sees the site code, routes and slots included', () => {
  expect(files).toContain('routes.ts');
  expect(files).toContain('index.ts');
  expect(files).toContain('slots/session.ts');
  expect(files).toContain(STORE);
});

test('the scan would catch the store itself', () => {
  const store = read(STORE);
  expect(CALL_RE.test('store.pause(project)')).toBe(true);
  expect(CALL_RE.test('await heavy.issueResume(p, id)')).toBe(true);
  expect(CALL_RE.test("h['resume'](p, id)")).toBe(true);
  expect(CALL_RE.test('const { pause } = heavy')).toBe(true);
  expect(WRITE_RE.test(store)).toBe(true);
  expect(WRITE_RE.test('update paused set since = 1')).toBe(true);
  expect(WRITE_RE.test('DELETE FROM paused')).toBe(true);
});

test.each(files.filter((f) => f !== STORE))('%s never sets or clears the paused state', (rel) => {
  const text = read(rel);
  expect(text.match(CALL_RE)?.[0] ?? null).toBeNull();
  expect(text.match(WRITE_RE)?.[0] ?? null).toBeNull();
});
