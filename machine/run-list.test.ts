import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const HERE = import.meta.dirname;
const ROOT = join(HERE, '..');
const TEXT = readFileSync(join(HERE, 'run-list.md'), 'utf8');

const STEPS = [
  '0. This repository',
  '1. Two logins',
  '2. The app',
  '3. The rules page',
  '4. The managed settings',
  '5. The machine list',
  '6. Each project folder',
  '7. The branch copy',
  '8. The runner',
  '9. Remote control',
  '10. Installed versions',
  '11. Courier and wake (dashboard only)',
  '12. Check',
];

function sections(): { title: string; lines: string[] }[] {
  const out: { title: string; lines: string[] }[] = [];
  let inFence = false;
  for (const line of TEXT.split('\n')) {
    if (line.startsWith('```')) inFence = !inFence;
    if (!inFence && line.startsWith('## ')) out.push({ title: line.slice(3).trim(), lines: [] });
    else if (out.length > 0) out[out.length - 1].lines.push(line);
  }
  return out;
}

describe('the run list', () => {
  const secs = sections();

  it('has the thirteen steps in order', () => {
    expect(secs.map((s) => s.title).slice(0, 13)).toEqual(STEPS);
  });

  it('marks steps 0 to 11 as yours, with what you will see and what it changes before the first code block', () => {
    for (const s of secs.slice(0, 12)) {
      expect(s.lines.some((l) => l.startsWith('**Yours**')), `${s.title}: Yours`).toBe(true);
      const fence = s.lines.findIndex((l) => l.startsWith('```'));
      const head = fence === -1 ? s.lines : s.lines.slice(0, fence);
      expect(head.some((l) => l.startsWith('You will see:')), `${s.title}: You will see`).toBe(true);
      expect(head.some((l) => l.startsWith('It changes:')), `${s.title}: It changes`).toBe(true);
    }
  });

  const step = (n: string) => secs.find((s) => s.title.startsWith(n + '. '))!.lines.join('\n');

  it('step 0 puts this repository on the machine as the sessions login', () => {
    expect(step('0')).toContain('git clone');
    expect(step('0')).toMatch(/sessions' login/);
  });

  it('step 2 names the Node version the checker needs and how to see it', () => {
    expect(step('2')).toContain('Node 24 or later');
    expect(step('2')).toContain('node --version');
  });

  it('steps 3, 4 and 5 give the command that edits the copy', () => {
    for (const n of ['3', '4', '5']) expect(step(n), n).toMatch(/sudo nano '/);
  });

  it("step 3 names the first section as the page has it, with your name", () => {
    expect(step('3')).toContain(`"<your name>'s requests come first"`);
  });

  it('step 6 shows the line it asks for and says which row goes stale', () => {
    const t = step('6');
    expect(t).not.toContain('two lines');
    expect(t).not.toContain('makes both rows stale');
    expect(t).toContain('only the row of the project whose settings hold');
  });

  it('step 11 says the spool line names the base folder and its three folders, and gives the site line', () => {
    const t = step('11');
    for (const w of ['`spool/`', '`state/`', '`log/`', 'project.<id>.site=<host name>']) expect(t, w).toContain(w);
  });

  it('names only commands from machine/ that exist', () => {
    const tokens = [...TEXT.matchAll(/machine\/[A-Za-z0-9/._-]+/g)].map((m) => m[0].replace(/[.]+$/, ''));
    expect(tokens.length).toBeGreaterThan(0);
    for (const t of tokens) expect(existsSync(join(ROOT, t)), t).toBe(true);
  });

  it('speaks to you, never of the principal', () => {
    expect(TEXT).toMatch(/\byou\b/i);
    expect(TEXT).not.toMatch(/principal/i);
  });

  it('names the limits the checker leaves out', () => {
    const tail = secs[secs.length - 1];
    expect(tail.title.toLowerCase()).toContain('what the checker does not look at');
    const t = tail.lines.join('\n').toLowerCase();
    for (const w of ['keychain', 'remote control', 'guard', 'acl', 'folder trust']) expect(t).toContain(w);
  });
});
