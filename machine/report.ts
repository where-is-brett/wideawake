import type { Row } from './row.ts';

const INDENT = ' '.repeat(13);

export function formatReport(rows: Row[]): string {
  const lines: string[] = ['Wideawake machine check', ''];
  const count = { present: 0, missing: 0, stale: 0, 'cannot tell': 0 };
  for (const row of rows) {
    count[row.status] += 1;
    const [first, ...rest] = row.detail;
    lines.push(`${row.status.padEnd(11)} ${row.part}${first === undefined ? '' : '  ' + first}`);
    for (const d of rest) lines.push(INDENT + d);
    for (const y of row.you) lines.push(INDENT + y);
  }
  lines.push('');
  lines.push(
    `${count.present} present, ${count.missing} missing, ${count.stale} stale, ${count['cannot tell']} cannot tell`,
  );
  return lines.join('\n') + '\n';
}

const LEFT_OUT: [string, string][] = [
  ['Keys', 'You: open Keychain Access and look for each item your jobs name'],
  ['Remote control', "You: open the app's settings and check remote control"],
  ['Guard', "You: if you use the guard, check it with its own installer's check"],
  ['Folder trust', 'You: open each project folder once in the app and answer its trust question yourself'],
];

export function leftOutRows(): Row[] {
  return LEFT_OUT.map(([part, you]) => ({
    part,
    status: 'cannot tell',
    detail: ['not checked: left out of the first version'],
    you: [you],
  }));
}
