import { exampleDisplay } from '../../format/example-display.ts';
import type { Decided, Display, Field, FieldName, Group, Item } from '../../format/display.ts';

const WORDS = ['river', 'lantern', 'meadow', 'copper', 'harbor', 'orchard', 'violet', 'granite', 'sparrow', 'ribbon', 'timber', 'velvet', 'compass', 'maple', 'pebble', 'saddle'];

/** A made-up sentence of about 80 characters, the same for the same seed. */
function sentence(seed: number): string {
  let s = '';
  for (let i = 0; s.length < 76; i++) s += `${WORDS[(seed * 7 + i * 5 + i * i) % WORDS.length]} `;
  return `${s.trim()}.`;
}

const NAMES: FieldName[] = ['question', 'proposal', 'option', 'option', 'option', 'why', 'otherwise', 'meanwhile', 'context', 'purpose', 'asked'];
const BYS = ['tap', 'confirm', 'session'];

/**
 * A display at version 1 (the default) or 2 with the example's vocab and usage, six groups with three news lines each,
 * `items` items and 30 decided rows. At version 1 a quarter of the fields are empty and so left out, as a
 * version-1 display does; the question is always there. At version 2 every field is kept in its order, `by` last, with an
 * empty text where the version-1 list would leave one out.
 */
export function realisticDisplay(items: number, version: 1 | 2 = 1): Display {
  const groups: Group[] = Array.from({ length: 6 }, (_, g) => ({
    id: `group-${String.fromCharCode(97 + g)}`,
    name: `Group ${String.fromCharCode(65 + g)}`,
    track: { stages: ['Idea', 'Plan', 'Build', 'Ship'], current: g % 4 },
    working: sentence(g),
    waitsOn: sentence(g + 50),
    news: [0, 1, 2].map((k) => ({ day: `2026-12-0${k + 1}`, text: sentence(g * 3 + k + 100) })),
  }));
  const list: Item[] = Array.from({ length: items }, (_, i) => {
    const fields: Field[] = [];
    NAMES.forEach((name, f) => {
      if (name !== 'question' && (i * 11 + f * 3) % 4 === 0) {
        if (version === 2) fields.push({ name, text: name === 'option' ? sentence(i * 13 + f) : '' });
        return;
      }
      fields.push({ name, text: sentence(i * 13 + f) });
    });
    if (version === 2) fields.push({ name: 'by', text: BYS[i % BYS.length]! });
    return { id: `item-${i + 1}`, group: groups[i % 6]!.id, order: i + 1, answerAt: exampleDisplay.vocab.answerPlace, fields, waiting: i % 9 };
  });
  const decided: Decided[] = Array.from({ length: 30 }, (_, d) => ({
    id: `done-${d + 1}`,
    group: groups[d % 6]!.id,
    text: sentence(d + 300),
    day: `2026-11-${String((d % 28) + 1).padStart(2, '0')}`,
  }));
  return {
    format: version,
    project: { ...exampleDisplay.project },
    built: { commit: 'a'.repeat(40), at: exampleDisplay.built.at },
    vocab: { ...exampleDisplay.vocab },
    groups,
    items: list,
    decided,
    usage: structuredClone(exampleDisplay.usage),
  };
}
