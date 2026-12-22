import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// R19: the header check the page-slots `it.each` made before it was emptied, over the folder as it is on disk.
const SLOTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '../public/app/slots');
// `/** @type {import('./types.js').PageSlot} */` on the line before the export, or `/** @satisfies … */` beside it.
const TYPED_AS_PAGE_SLOT =
  /\/\*\* @type \{import\('\.\/types\.js'\)\.PageSlot\} \*\/\nexport const slot\b|export const slot = \/\*\* @satisfies \{import\('\.\/types\.js'\)\.PageSlot\} \*\//;

describe('the page slot files', () => {
  it('every page slot .js file starts with // @ts-check and types its slot as PageSlot', () => {
    // types.js holds the type and exports no slot; every other .js file in the folder is a slot.
    const files = readdirSync(SLOTS_DIR).filter((f) => f.endsWith('.js') && f !== 'types.js');
    expect(files.length).toBeGreaterThan(0);
    const bad = files.filter((f) => {
      const source = readFileSync(join(SLOTS_DIR, f), 'utf8');
      return !source.startsWith('// @ts-check\n') || !TYPED_AS_PAGE_SLOT.test(source);
    });
    expect(bad).toEqual([]);
  });
});
