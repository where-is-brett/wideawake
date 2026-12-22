export type Status = 'present' | 'missing' | 'stale' | 'cannot tell';

export type Row = { part: string; status: Status; detail: string[]; you: string[] };

// A path holding a name from a folder listing is printed quoted and escaped when it has
// any character outside the plain set, so it can never break or fake a report line.
export function shown(p: string): string {
  return /[^A-Za-z0-9._/ -]/.test(p) ? JSON.stringify(p) : p;
}

// The same, for a line of text that names such a path.
export function shownIn(text: string, p: string): string {
  return text.split(p).join(shown(p));
}
