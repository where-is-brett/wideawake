// @vitest-environment happy-dom
// An option is left out only where it says the same as the proposal: a choice the person does not see is one they cannot make.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { itemModel, offers, otherOptions } from '../public/app/model.js';
import { renderConfirm, resetCardState, useAnswering } from '../public/app/view-confirm.js';
import { renderItem, resetPageMemory } from '../public/app/view-item.js';
import { dayView } from '../public/app/look/day.js';
import { panel } from '../public/app/look/panel.js';
import { answeringState, fakeDeps } from './fake-answering.ts';

describe('an option that differs from the proposal in anything that can matter is kept', () => {
  it.each([
    ['Pay $100', 'Pay €100'],
    ['Raise to 5%', 'Raise to -5%'],
    ['Raise to 5%', 'Raise to +5%'],
    ['Raise to -5%', 'Raise to +5%'],
    ['A+', 'A'],
    ['Use C++', 'Use C'],
    ['1.5', '15'],
    ['1.5', '1 5'],
    ['1 00', '100'],
    ['Go on', 'Go on?'],
    ['Yes, do it.', 'yes do it'],
    ['re-send it', 'resend it'],
    ['re-send it', 're send it'],
    ['"now"', 'now'],
    ['Wait...', 'Wait'],
    ['Wait!!', 'Wait!.'],
    ['10²', '102'],
    ['Café', 'Cafe'],
    // The Greek question mark, which NFC writes as a semicolon.
    ['Go on', 'Go on\u037E'],
    // An invisible character is no space.
    ['1 00', '1\uFEFF00'],
    ['(a)', 'a'],
    ['!', '.'],
    ['.', ' '],
  ])('%j and %j, either way round', (one, other) => {
    expect(otherOptions(one, [other])).toEqual([other]);
    expect(otherOptions(other, [one])).toEqual([one]);
  });
});

describe('an option that says the same as the proposal is left out', () => {
  it.each([
    ['Keep it', 'KEEP IT'],
    ['Keep it', '  keep   it '],
    ['Keep it', 'Keep\nit'],
    ['Keep it', 'Keep it.'],
    ['Keep it', 'keep it,'],
    ['Keep it', 'Keep it;'],
    ['Keep it', 'Keep it:'],
    ['Keep it!', 'keep it. '],
    ['Café', 'Cafe\u0301'],
    ['Keep it 👍', 'keep it 👍.'],
  ])('%j and %j, either way round', (one, other) => {
    expect(otherOptions(one, [other])).toEqual([]);
    expect(otherOptions(other, [one])).toEqual([]);
  });
});

it('two options that say the same as each other, and not as the proposal, both stay', () => {
  expect(otherOptions('Keep it', ['Drop it', 'drop it.'])).toEqual(['Drop it', 'drop it.']);
});

// Safari before 16.4 cannot read such a pattern, and then loads no page at all.
it('no script of the page has a pattern that looks behind', () => {
  const root = join(import.meta.dirname, '../public');
  const scripts = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js'));
  expect(scripts).toContain('app/model.js');
  for (const f of scripts) expect(readFileSync(join(root, f), 'utf8'), f).not.toMatch(/\(\?<[=!]/);
});

// ---- on the page ----

const ID = 'made-up';
const PROPOSAL = 'Raise to 5%';
const OTHERS = ['Raise to -5%', 'Raise to +5%', 'Raise to €5'];

function itemOf(by: string): any {
  const [first] = exampleDisplayV2.items;
  const fields = [
    ...first!.fields.filter((f) => f.name === 'question'),
    { name: 'proposal', text: PROPOSAL },
    ...['raise to 5%.', ...OTHERS].map((text) => ({ name: 'option', text })),
    ...first!.fields.filter((f) => !['question', 'proposal', 'option', 'by', 'settles'].includes(f.name)),
    { name: 'by', text: by },
  ];
  return { id: ID, group: 'alpha', order: 1, answerAt: "the coordinator's session", fields, waiting: 0 };
}
const stateOf = (by: string) => answeringState({ display: { ...exampleDisplayV2, items: [itemOf(by)] } });
const shows = (node: Element, what: string) => {
  for (const text of [PROPOSAL, ...OTHERS]) expect(node.textContent, `${what}: ${text}`).toContain(text);
  expect(node.textContent, what).not.toContain('raise to 5%.');
};

let made: ReturnType<typeof panel> | null = null;
const reset = () => {
  made?.leave();
  made = null;
  document.body.replaceChildren();
  resetCardState();
  resetPageMemory();
};
beforeEach(async () => {
  reset();
  useAnswering((await fakeDeps()).deps);
});
afterEach(reset);

it('the model of the item and the answers offered hold each of them', () => {
  const state = stateOf('tap');
  expect(itemModel(state.display!, ID)!.others).toEqual(OTHERS);
  expect(offers(itemOf('tap')).map((o) => [o.key, o.text])).toEqual([['proposed', PROPOSAL], ...OTHERS.map((text, i) => [`option-${i + 2}`, text])]);
});

describe.each(['tap', 'confirm', 'session'])('a card answered by %s', (by) => {
  it("shows each of them on today's page", () => {
    shows(renderItem(stateOf(by), ID) as Element, 'card');
  });

  it("shows each of them in the look's panel", () => {
    const state = stateOf(by);
    made = panel({ measure: () => 10, redraw: () => {}, say: () => {} });
    document.body.append(made.node);
    made.show(state, dayView(state, new Date()), {} as never);
    shows(made.node, 'panel');
    // Hidden text is text too, so the buttons are read as well.
    const buttons = [...made.node.querySelectorAll('.plain-answers button[data-key] .option-text')].map((n) => n.textContent);
    if (by !== 'session') expect(buttons).toEqual([PROPOSAL, ...OTHERS]);
  });
});

it('each of them has a screen of its own to confirm', () => {
  OTHERS.forEach((text, i) => {
    expect((renderConfirm(stateOf('confirm'), ID, `option-${i + 2}`, {}) as Element).textContent, text).toContain(text);
  });
});
