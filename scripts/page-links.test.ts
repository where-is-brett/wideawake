// Every link from a page to another file of this repository leads there.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { deadLinks } from './page-links.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const FOLDERS = ['core/', 'docs/design/', 'docs/guide/', 'examples/', 'machine/', 'package/'];

test('every relative link of a page leads to a file that is here', () => {
  const all = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
  const pages = all
    .filter((f) => f.endsWith('.md') && (!f.includes('/') || FOLDERS.some((folder) => f.startsWith(folder))))
    .filter((f) => lstatSync(join(root, f)).isFile())
    .map((f) => ({ path: f, text: readFileSync(join(root, f), 'utf8') }));
  expect(pages.length).toBeGreaterThan(30);
  expect(deadLinks(pages, all).map((d) => `${d.path}:${d.line}`)).toEqual([]);
});

test('a link is read as a page shows it', () => {
  const all = ['README.md', 'docs/a.md', 'docs/two words.md', 'src/x.ts'];
  const dead = (text: string): number[] => deadLinks([{ path: 'docs/a.md', text }], all).map((d) => d.line);
  const leads = [
    '[a](a.md)', '[a](../README.md#part)', '[a](../src)', '[a](../src/)', '[a](..)', '[a](two%20words.md)', '[a](<two words.md>)',
    '![a](../src/x.ts "A title")', '[a]: ../src/x.ts', '[a](#part)', '[a](https://example.com/b.md)', '[a](mailto:someone@example.com)',
    '`[a](b.md)`', '``a ` [a](b.md)``', '```\n[a](b.md)\n```', '~~~md\n[a](b.md)\n~~~',
  ];
  for (const text of leads) expect(dead(text), text).toEqual([]);
  const nowhere = [
    '[a](b.md)', '[a](README.md)', '[a](/README.md)', '[a](../../README.md)', '![a](b.png)', '[a]: b.md', '[a](<b c.md>)',
    '[a](b.md "A title")', '`code` and [a](b.md)', '[`a`](b.md)', '[a](A.md)',
  ];
  for (const text of nowhere) expect(dead(text), text).toEqual([1]);
  expect(dead('One.\n\n```\nx\n```\n[a](a.md) and [b](b.md)\n[c](c.md)\n')).toEqual([6, 7]);
});
