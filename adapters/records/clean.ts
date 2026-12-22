import { BARRED } from '../../format/contract.js';

const LIMIT = 200;

const isBad = (cp: number): boolean => {
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029) return true;
  if (cp >= 0xd800 && cp <= 0xdfff) return true;
  return BARRED.some(([a, b]) => cp >= a && cp <= b);
};

/** A line for the terminal: barred, control and separator characters become `?`; cut to 200 characters. */
export function cleanNote(line: string): string {
  const out: string[] = [];
  for (const ch of line) {
    if (out.length >= LIMIT) break;
    out.push(isBad(ch.codePointAt(0)!) ? '?' : ch);
  }
  return out.join('');
}
