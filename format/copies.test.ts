import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// The name is built by concatenation, so no line of this file defines it and no scan for a definition finds one here.
const NAME = 'CHECK_OFF' + '_COUNTS';
const ROOT = resolve(import.meta.dirname, '..');
const SELF = 'format/copies.test.ts';

const DEF_A = new RegExp('\\b' + NAME + '\\s*=(?!=)');
const DEF_B = new RegExp('\\b(const|let|var)\\s+' + NAME + '\\b');
const isDef = (line: string) => DEF_A.test(line) || DEF_B.test(line);
const defLines = (text: string) => text.split('\n').filter(isDef);

test('exactly one definition of the check-off switch', () => {
  const skip = (f: string) => f.startsWith('docs/') || f.startsWith('adapters/') || f === 'heavy/proof.mjs' || f === 'site/public/app/contract.js' || f === SELF;
  const files = execFileSync('/usr/bin/git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((f) => f !== '' && !skip(f) && existsSync(join(ROOT, f)));
  const found: string[] = [];
  for (const f of files) {
    let text: string;
    try {
      text = readFileSync(join(ROOT, f), 'utf8');
    } catch {
      continue;
    }
    for (const line of defLines(text)) found.push(`${f}: ${line}`);
  }
  const contractDefs = defLines(readFileSync(join(ROOT, 'format/contract.js'), 'utf8'));
  expect(contractDefs).toHaveLength(1);
  expect(found).toEqual([`format/contract.js: ${contractDefs[0]}`]);
  expect(defLines(readFileSync(join(ROOT, 'site/public/app/contract.js'), 'utf8'))).toEqual(contractDefs);
  expect(isDef('if (' + NAME + ' === false) {')).toBe(false);
  expect(isDef('export const ' + NAME + ' = true;')).toBe(true);
  expect(isDef('let ' + NAME + ';')).toBe(true);
  expect(isDef(NAME + ' = true;')).toBe(true);
});
