import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const guide = resolve(root, 'docs/guide');

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

// A heading's anchor: lower case, every character but letters, digits, spaces and hyphens dropped, spaces to hyphens.
export function slug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N} -]/gu, '')
    .replace(/ /g, '-');
}

// The relative Markdown links of a guide page (not http).
export function links(file: string): { target: string; anchor: string | null }[] {
  const found: { target: string; anchor: string | null }[] = [];
  for (const match of read(file).matchAll(/\]\(([^)\s]+)\)/g)) {
    const href = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) continue;
    const hash = href.indexOf('#');
    found.push(
      hash === -1
        ? { target: href, anchor: null }
        : { target: href.slice(0, hash), anchor: href.slice(hash + 1) },
    );
  }
  return found;
}

function headings(text: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    else if (!fenced && /^#+ /.test(line)) out.push(line.replace(/^#+ /, '').trim());
  }
  return out;
}

// The text of a `##` section, from its heading to the next `##` heading (fences respected).
function section(text: string, heading: string): string | null {
  const lines = text.split('\n');
  let fenced = false;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) fenced = !fenced;
    if (fenced) continue;
    if (start === -1) {
      if (lines[i] === heading) start = i;
    } else if (/^## /.test(lines[i])) {
      return lines.slice(start, i).join('\n');
    }
  }
  return start === -1 ? null : lines.slice(start).join('\n');
}

const concepts = resolve(guide, 'concepts.md');
const firstPiece = resolve(guide, 'first-piece.md');

const planHeading = '## The plan: destination, roadmap, milestones';
const firstHeading = '## Before the first piece: the plan';

test('every relative link in concepts.md and first-piece.md resolves', () => {
  for (const file of [concepts, firstPiece]) {
    for (const { target, anchor } of links(file)) {
      const path = target === '' ? file : resolve(guide, target);
      expect(existsSync(path), `${file} -> ${target}`).toBe(true);
      if (anchor !== null) {
        const anchors = headings(read(path)).map(slug);
        expect(anchors, `${file} -> ${target}#${anchor}`).toContain(anchor);
      }
    }
  }
});

test('slug follows the heading rule', () => {
  expect(slug("1. Agree the area's scope")).toBe('1-agree-the-areas-scope');
  expect(slug('The plan: destination, roadmap, milestones')).toBe(
    'the-plan-destination-roadmap-milestones',
  );
});

test('concepts.md explains the plan', () => {
  const text = read(concepts);
  expect(text).toContain(planHeading);
  const plan = section(text, planHeading) ?? '';
  for (const part of [
    'Settles:',
    '`plan`',
    'just start',
    'docs/product/milestones/',
    'core/pages/planning.md',
  ]) {
    expect(plan, part).toContain(part);
  }
});

test('concepts.md: pages lands milestone pages', () => {
  const row = read(concepts)
    .split('\n')
    .find((line) => line.startsWith('|') && line.includes('`pages`'));
  expect(row).toBeDefined();
  expect(row).toContain('milestone pages');
});

test('first-piece.md places the plan first', () => {
  const text = read(firstPiece);
  const at = text.indexOf(firstHeading);
  expect(at).toBeGreaterThan(-1);
  expect(at).toBeLessThan(text.search(/^## 1\. Agree the \w+'s scope$/m));
  const plan = section(text, firstHeading) ?? '';
  for (const part of [
    '- Settles: destination, roadmap, scope prices',
    'was not run',
    '](concepts.md#the-plan-destination-roadmap-milestones)',
    '- Asked: 2026-12-17',
  ]) {
    expect(plan, part).toContain(part);
  }
  // The not-run sentence stands before the fenced example.
  expect(plan.indexOf('was not run')).toBeLessThan(plan.indexOf('```'));
});

test('each page of the guide that says which version it is for names the present one', () => {
  const version = read(resolve(root, 'VERSION')).trim();
  const pages = readdirSync(guide).filter((f) => f.endsWith('.md')).map((f) => resolve(guide, f));
  const said = pages.filter((file) => /^For Wideawake \d/m.test(read(file)));
  expect(said).toEqual(expect.arrayContaining([concepts, firstPiece]));
  for (const file of said) {
    const lines = read(file).split('\n').filter((line) => /^For Wideawake \d/.test(line));
    for (const line of lines) expect(/^For Wideawake (\d+\.\d+\.\d+)[.,]/.exec(line)?.[1], file).toBe(version);
  }
});

test('first-piece.md says which parts were run', () => {
  const second = read(firstPiece).split('\n\n')[2];
  expect(second).toContain('from section 1 on');
  expect(second).not.toContain('Every file and command below was run');
});

test('concepts.md convention list names the plan check and running ahead', () => {
  const line = read(concepts)
    .split('\n')
    .find((l) => l.startsWith('What is convention')) ?? '';
  expect(line).toContain("the plan's check by a fresh reader");
  expect(line).toContain("how far work on the next milestone runs ahead of your word");
});

test('concepts.md plan section explains the check and finishing', () => {
  const plan = section(read(concepts), planHeading) ?? '';
  for (const part of ['did not write', 'accepted', 'proof passes', '`Now`', 'one or more areas build', 'when it stood under']) {
    expect(plan, part).toContain(part);
  }
});
