// @vitest-environment happy-dom
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { fieldRows } from '../public/app/model.js';
import { renderConfirm, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { answeringState, fakeDeps } from './fake-answering.ts';

const confirm = (): any => structuredClone(exampleDisplayV2.items.find((i) => i.id === 'v2-confirm')!);

const before = [
  { label: 'Why', text: 'Green reads as go.' },
  { label: 'If otherwise', text: 'Keep the current grey.' },
  { label: 'Meanwhile', text: 'Work continues on the form.' },
  { label: 'Where this sits', text: 'The button is on the last step.' },
  { label: 'What it is for', text: 'To finish the form.' },
  { label: 'Asked', text: 'Asked on 2026-11-28' },
];

// A tap signs the whole item, so every line it covers is in the item's rows. On a narrow tap card those rows stand under
// "More about this", closed, and not beside the buttons.
it('fieldRows gives one row per line, labelled This settles, after the others', () => {
  const item = confirm();
  item.fields.push({ name: 'settles', text: 'The button is green.' }, { name: 'settles', text: 'The grey one goes.' });
  expect(fieldRows(item)).toEqual([...before, { label: 'This settles', text: 'The button is green.' }, { label: 'This settles', text: 'The grey one goes.' }]);
});

/** The paths whose text fills the field. */
const fillers = (files: { path: string; text: string }[]): string[] => files.filter((f) => /\bname\s*:\s*(['"])settles\1/.test(f.text)).map((f) => f.path);

// On a phone these lines are not in sight beside the buttons, and no person must be asked to sign what they cannot see.
it('no adapter fills what an answer will settle yet', () => {
  const root = join(import.meta.dirname, '../..');
  const files = ['adapters', 'examples/adapters']
    .flatMap((dir) => readdirSync(join(root, dir), { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile() && !/\.test\.[a-z]+$/.test(e.name))
    .map((e) => ({ path: join(e.parentPath, e.name), text: readFileSync(join(e.parentPath, e.name), 'utf8') }));
  expect(files.length).toBeGreaterThanOrEqual(10);
  expect(fillers(files)).toEqual([]);
  const given = ["{ name: 'settles', text }", '{ name:"settles" }', "{ name  :\n  'settles' }"].map((text, i) => ({ path: `made-up-${i}`, text }));
  expect(fillers(given)).toEqual(['made-up-0', 'made-up-1', 'made-up-2']);
});

it('an item without settles has the rows it had', () => {
  expect(fieldRows(confirm())).toEqual(before);
});

it('the confirm screen draws every This settles line', async () => {
  const display = structuredClone(exampleDisplayV2) as any;
  display.items.find((i: any) => i.id === 'v2-confirm').fields.push({ name: 'settles', text: 'The button is green.' }, { name: 'settles', text: 'The grey one goes.' });
  resetCardState();
  useAnswering((await fakeDeps()).deps);
  const node = renderConfirm(answeringState({ display }), 'v2-confirm', 'proposed', {}) as HTMLElement;
  const drawn = [...node.querySelectorAll('.screen-row')].map((r) => [...r.children].map((c) => c.textContent));
  expect(drawn.slice(-2)).toEqual([['This settles', 'The button is green.'], ['This settles', 'The grey one goes.']]);
  resetCardState();
});
