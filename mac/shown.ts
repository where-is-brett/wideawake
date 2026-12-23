// Text from elsewhere, made safe to show on a terminal.

// Every control character that could move, erase or reorder what a terminal shows is printed as text.
const UNSAFE = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const LINE_ENDS = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const written = (c: string): string => `\\u{${c.codePointAt(0)!.toString(16)}}`;
export const visible = (s: string): string => s.replace(UNSAFE, written);

/** On one line: what would end the line is written out too. */
export const visibleLine = (s: string): string => visible(s).replace(/[\n\r\v\f\u2028\u2029]/g, written);

/** Each line behind a bar, so that no line of it can pass for one of the command's own. */
export const barred = (s: string): string => s.split(LINE_ENDS).map((line) => `  | ${visible(line)}\n`).join('');

export const MAX_SHOWN = 2_000;

/**
 * An error of a project's own code: its kind, on one line, and what it says, behind bars. What it says may hold anything
 * of the project's records, so it is for the screen of who typed the command, never for a log or for what is pushed.
 */
export function shownError(e: unknown): { kind: string; says: string } {
  if (!(e instanceof Error)) return { kind: 'unknown', says: '' };
  const text = String(e.message).trim();
  return {
    kind: visibleLine(String(e.name)).slice(0, 100),
    says: text === '' ? '' : barred(text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)} …` : text),
  };
}

/** The installed command stops and ends with 2. The message is the line it prints; `says` are whole lines below it. */
export class Refused extends Error {
  readonly says: string;
  constructor(line: string, says = '') {
    super(line);
    this.says = says;
  }
}
