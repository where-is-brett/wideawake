// Test helper only: the texts the screen rows of the site are asked with. Made-up data; what reads as a number or an
// address is put together from parts.
import { TEXTS, UUID_FIGURES } from '../../format/screen-reply-texts.ts';

const cp = String.fromCodePoint;

export const UUID = `uuid ${UUID_FIGURES}`;
export const HARMLESS = [...new Set([...TEXTS.filter((t) => t.becomes === 'whole').map((t) => t.text), UUID])];
export const NUMBERS = TEXTS.filter((t) => t.becomes === 'number').map((t) => t.text);

/** A made-up number with `sign` between its three groups. */
const by = (sign: number): string => ['202', '555', '0143'].join(cp(sign));
/** The same number, each digit made another. */
const each = (of: (digit: number) => string): string => [...by(0).replaceAll(cp(0), '')].map((d) => of(Number(d))).join('');
const HOST = ['example', 'invalid'];
const address = (at: string, dot: string): string => ['robin', HOST.join(dot)].join(at);

/** Ways of writing a number or an address so that a screen misses it: those the chat's screen catches. */
export const SPLIT_CAUGHT: [string, string][] = [
  ['full stops', by(0x2e)],
  ['slashes', by(0x2f)],
  ['the minus sign', by(0x2212)],
  ['a zero-width space', by(0x200b)],
  ['a zero-width joiner', by(0x200d)],
  ['a word joiner', by(0x2060)],
  ['a soft hyphen', by(0xad)],
  ['accents between', each((d) => `${d}${cp(0x301)}`)],
  ['Arabic-Indic digits', each((d) => cp(0x660 + d))],
  ['Persian digits', each((d) => cp(0x6f0 + d))],
  ['Devanagari digits', each((d) => cp(0x966 + d))],
  ['mathematical bold digits', each((d) => cp(0x1d7ce + d))],
  ['the ideographic full stop', address('@', cp(0x3002))],
  ['the small at sign', address(cp(0xfe6b), '.')],
];

/** The ones that still pass. */
export const SPLIT_PASSING: [string, string][] = [
  ['the next line sign', by(0x85)],
  ['tag characters', `Fine.${[...address('@', '.')].map((c) => cp(0xe0000 + c.charCodeAt(0))).join('')}`],
];
