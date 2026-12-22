import type { Display, Field, Group, Item } from '../../../format/display.ts';
import { exampleDisplayV2 } from '../../../format/example-display-v2.ts';

const f = (name: Field['name'], text: string): Field => ({ name, text });

function item(id: string, order: number, group: string, by: string, question: string, extra: Field[] = []): Item {
  return {
    id,
    group,
    order,
    answerAt: "the coordinator's session",
    fields: [
      f('question', question),
      f('proposal', 'Yes'),
      ...extra,
      f('why', ''),
      f('otherwise', ''),
      f('meanwhile', ''),
      f('context', ''),
      f('purpose', ''),
      f('asked', ''),
      f('by', by),
    ],
    waiting: 0,
  };
}

function group(id: string, name: string): Group {
  return {
    id,
    name,
    track: { stages: ['Idea', 'Plan', 'Build', 'Ship'], current: 1 },
    working: '',
    waitsOn: '',
    news: [],
  };
}

/** The made-up display of the harness: the v2 example plus one item of each kind, a barred character, and a decided item. */
export function harnessDisplay(): Display {
  const base = structuredClone(exampleDisplayV2);
  const top = Math.max(...base.items.map((i) => i.order));
  return {
    ...base,
    project: { ...base.project, id: 'example-project' },
    groups: [
      ...base.groups,
      group('h-tap-group', 'Tap group'),
      group('h-confirm-group', 'Confirm group'),
      group('h-session-group', 'Session group'),
      group('h-barred-group', 'Barred group'),
      group('h-decided-group', 'Answered group'),
    ],
    items: [
      ...base.items,
      item('h-tap', top + 1, 'h-tap-group', 'tap', 'Shall the greeting be short?', [f('option', 'Long')]),
      // One fresh item per answering step of the walk: an answered item is not reused.
      ...[2, 3, 4, 5, 6, 7, 8].map((n) =>
        item(`h-tap-${n}`, top + 10 + n, 'h-tap-group', 'tap', `Shall the greeting be short? (${n})`, [f('option', 'Long')]),
      ),
      item('h-confirm-2', top + 20, 'h-confirm-group', 'confirm', 'Is the second sample date right?', [f('option', 'No')]),
      item('h-confirm', top + 2, 'h-confirm-group', 'confirm', 'Is the sample date right?', [f('option', 'No')]),
      item('h-session', top + 3, 'h-session-group', 'session', 'Who reviews the sample text?', [f('option', 'Nobody')]),
      // A zero-width space: the page must not offer a tap answer for this one.
      item('h-barred', top + 4, 'h-barred-group', 'tap', 'Is this\u200b text fine?'),
    ],
    decided: [...base.decided, { id: 'h-decided', group: 'h-decided-group', text: 'The sample title was settled.', day: '2026-12-01' }],
  };
}
