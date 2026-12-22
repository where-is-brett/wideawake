import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeAtomic } from '../mac/spool.ts';
import { PROOF_FORMAT } from './proof.js';

const SOURCES = ['format/contract.js', 'heavy/proof.js'];
const HEAD = `// @ts-nocheck\n// Do not edit; run heavy/join.ts. Copied byte for byte by projects that check heavy approvals.\n// heavy proof format ${PROOF_FORMAT}\n`;
const NAMES = String.raw`\{ ?[A-Za-z0-9_]+(, [A-Za-z0-9_]+)* ?\}`;
// The one import the proof module has, from the contract. It is the only line taken out.
const OWN_IMPORTS = [new RegExp(String.raw`^import ${NAMES} from '(\.\.\/)+format\/contract\.js';$`)];
// What no kept source may hold anywhere in its text, after the exact strip: the word import, a from before a
// quote (one that is itself quoted, as in a list of key names, is not one), an export that is not a declaration
// at the start of a line, and the words eval, Function, require, globalThis and process.
const EXPORT_DECLARATION = /^export (const|let|function|async function|class) /gm;
const FORBIDDEN = [/\bimport\b/, /(?<!['"`])\bfrom\s*['"`]/, /\b(eval|Function|require|globalThis|process)\b/];

// The contract then the proof module, each with its own import removed. Any other import form throws.
export function joinProof(root: string): string {
  let out = HEAD;
  for (const path of SOURCES) {
    const text = readFileSync(join(root, path), 'utf8')
      .split('\n')
      .filter((line) => !OWN_IMPORTS.some((re) => re.test(line)))
      .join('\n');
    if (FORBIDDEN.some((re) => re.test(text)) || /\bexport\b/.test(text.replace(EXPORT_DECLARATION, ''))) {
      throw new Error(`${path}: an import, a require or an export the join does not take`);
    }
    out += `\n// ---- ${path} ----\n${text}`;
  }
  return `${out.replace(/\n+$/, '')}\n`;
}

if (import.meta.main) {
  const root = resolve(import.meta.dirname, '..');
  writeAtomic(join(root, 'heavy/proof.mjs'), joinProof(root), 0o644);
}
