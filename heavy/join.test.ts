import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { joinProof } from './join.ts';

const ROOT = resolve(import.meta.dirname, '..');
const FILE = resolve(ROOT, 'heavy/proof.mjs');

describe('the import-free copy of the proof module', () => {
  test('joinProof(ROOT) equals the bytes of heavy/proof.mjs, so the copy is not stale', () => {
    expect(readFileSync(FILE, 'utf8')).toBe(joinProof(ROOT));
  });

  test('it holds no import statement or import( call, and no require(, process., eval(, Function( or globalThis', () => {
    const text = readFileSync(FILE, 'utf8');
    const forbidden: [string, RegExp][] = [
      ['import', /\bimport\b/],
      ['require(', /\brequire\s*\(/],
      ['process.', /\bprocess\./],
      ['eval(', /\beval\s*\(/],
      ['Function(', /\bFunction\s*\(/],
      ['globalThis', /\bglobalThis\b/],
    ];
    for (const [name, re] of forbidden) expect({ name, found: re.test(text) }).toEqual({ name, found: false });
  });

  test('line 2 says not to edit it, and line 3 names the format', () => {
    const lines = readFileSync(FILE, 'utf8').split('\n');
    expect(lines[1]).toBe('// Do not edit; run heavy/join.ts. Copied byte for byte by projects that check heavy approvals.');
    expect(lines[2]).toBe('// heavy proof format 1');
  });

  describe('the join refuses what it must, on a made-up root under the temp folder', () => {
    let root = '';
    const REAL_PROOF = readFileSync(resolve(ROOT, 'heavy/proof.js'), 'utf8');
    const REAL_CONTRACT = readFileSync(resolve(ROOT, 'format/contract.js'), 'utf8');
    const put = (proof: string) => writeFileSync(join(root, 'heavy/proof.js'), proof);

    beforeAll(() => {
      root = mkdtempSync(join(tmpdir(), 'heavy-join-'));
      mkdirSync(join(root, 'format'));
      mkdirSync(join(root, 'heavy'));
      writeFileSync(join(root, 'format/contract.js'), REAL_CONTRACT);
    });
    afterAll(() => {
      rmSync(root, { recursive: true, force: true });
    });

    test('an unchanged copy joins to the same text as the real root', () => {
      put(REAL_PROOF);
      expect(joinProof(root)).toBe(joinProof(ROOT));
    });
    test('a second import line throws', () => {
      put(`${REAL_PROOF}\nimport { other } from '../format/other.js';\n`);
      expect(() => joinProof(root)).toThrow();
    });
    test('an import( call throws', () => {
      put(`${REAL_PROOF}\nconst later = import('./other.js');\n`);
      expect(() => joinProof(root)).toThrow();
    });
    test('the word eval throws', () => {
      put(`${REAL_PROOF}\nconst run = eval;\n`);
      expect(() => joinProof(root)).toThrow();
    });
  });

  test('it ends with one newline', () => {
    const text = readFileSync(FILE, 'utf8');
    expect(text.endsWith('\n')).toBe(true);
    expect(text.endsWith('\n\n')).toBe(false);
  });
});
