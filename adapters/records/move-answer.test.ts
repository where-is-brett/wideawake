// A move's question on the dashboard: the choices it shows are texts the core takes as the brief's answer.
import { describe, expect, it } from 'vitest';
import { isChoiceText } from '../../format/contract.js';
import { mapRecords } from './map.ts';
import { PRINCIPAL, fixtureFiles, memoryTree } from './test-kit.ts';

type MoveBrief = {
  moveBrief(o: {
    move: 'version' | 'settle'; cur: string; to?: string; hash: string; protectedPaths: string[];
    name: string; asked: string; updated: string; principal: string;
  }): string;
  isYes(quote: string): boolean;
};

// The core is plain JavaScript: loaded by a computed specifier, as core.ts loads it.
const { moveBrief, isYes } = (await import(new URL('../../core/scripts/lib/move-brief.mjs', import.meta.url).href)) as MoveBrief;

const BUILT = { commit: '0123456789abcdef0123456789abcdef01234567', at: '2026-12-21T09:00:00Z' };

// The fields of the one decision shown for a project whose main holds the brief.
function shownFields(hash: string) {
  const text = moveBrief({
    move: 'version', cur: '0.1.0', to: '0.2.0', hash, protectedPaths: ['CLAUDE.md', 'wideawake.yaml'],
    name: 'upgrade-0-2-0', asked: '2026-12-01', updated: '2026-12-01', principal: PRINCIPAL,
  });
  const files = fixtureFiles('quiet').set('docs/product/briefs/upgrade-0-2-0.md', text);
  const r = mapRecords(memoryTree(files), BUILT);
  if ('refusal' in r) throw new Error(`refused: ${r.refusal}`);
  expect(r.notes).toEqual([]);
  expect(r.display.items.map((i) => i.id)).toEqual(['upgrade-0-2-0.t1']);
  return r.display.items[0]!.fields;
}

describe('the answer to a move from the dashboard', () => {
  it('the shown choices are yes and no, yes proposed, and each yes counts as shown', () => {
    const fields = shownFields('sha256:' + 'ab'.repeat(32));
    const proposal = fields.find((f) => f.name === 'proposal')!.text;
    const options = fields.filter((f) => f.name === 'option').map((f) => f.text);
    expect(proposal).toBe('yes');
    expect(options).toEqual(['yes', 'no']);
    expect(isChoiceText(fields, 'proposed', proposal)).toBe(true);
    expect(isChoiceText(fields, 'option', options[0]!)).toBe(true);
    expect(isYes(proposal)).toBe(true);
    expect(isYes(options[0]!)).toBe(true);
    expect(isYes(options[1]!)).toBe(false);
  });

  // The published 0.1.0's own hash, which holds eleven digits in a row.
  it('the question is shown when the hash holds a long run of digits', () => {
    const fields = shownFields('sha256:b2808f828fe9429eb4354e635a05350418660ecd300e9612fa1ab77de3485c6a');
    expect(fields.find((f) => f.name === 'proposal')!.text).toBe('yes');
  });
});
