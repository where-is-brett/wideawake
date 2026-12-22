import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const filesDir = join(dirname(fileURLToPath(import.meta.url)), 'files');

export const EXAMPLE_FILES: readonly string[] = [
  'scope-prices.md',
  'price-list-feature.md',
  'price-list-brief.md',
  'price-list-turn.md',
  'price-list-design.md',
  'prices.json',
  'prices.html',
  'prices.test.mjs',
];

export function readExample(name: string, date: string): string {
  if (!EXAMPLE_FILES.includes(name)) throw new Error(`unknown example file: ${name}`);
  return readFileSync(join(filesDir, name), 'utf8').split('{{DATE}}').join(date);
}
