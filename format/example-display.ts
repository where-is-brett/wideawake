import type { Display } from './display.ts';

export const exampleDisplay: Display = {
  format: 1,
  project: { id: 'example-project', name: 'Example Project' },
  built: { commit: 'abc1234', at: '2026-12-02T09:30:00Z' },
  vocab: {
    group: 'lane',
    groups: 'lanes',
    coordinator: 'the coordinator',
    answerPlace: "the coordinator's session",
    looseGroup: 'Not in a lane',
  },
  groups: [
    {
      id: 'alpha',
      name: 'Alpha',
      track: { stages: ['Idea', 'Plan', 'Build', 'Ship'], current: 2 },
      working: 'Building the intake form',
      waitsOn: 'Nothing',
      news: [
        { day: '2026-12-01', text: 'Form layout agreed' },
        { day: '2026-11-30', text: 'First draft of the copy' },
      ],
    },
    {
      id: 'beta',
      name: 'Beta',
      track: { stages: ['Idea', 'Plan', 'Build', 'Ship'], current: 0 },
      working: 'Sketching the options',
      waitsOn: 'An answer on the first question',
      news: [{ day: '2026-12-01', text: 'Started' }],
    },
    {
      id: 'gamma',
      name: 'Gamma',
      track: { stages: ['Idea', 'Plan', 'Build', 'Ship'], current: -1 },
      working: '',
      waitsOn: '',
      news: [],
    },
  ],
  items: [
    {
      id: 'q-1',
      group: 'alpha',
      order: 1,
      answerAt: "the coordinator's session",
      fields: [
        { name: 'question', text: 'Should the form ask for a phone number?' },
        { name: 'proposal', text: 'No, email only.' },
        { name: 'why', text: 'Fewer fields, more completed forms.' },
      ],
      waiting: 2,
    },
    {
      id: 'q-2',
      group: 'alpha',
      order: 2,
      answerAt: "the coordinator's session",
      fields: [
        { name: 'question', text: 'Which colour for the submit button?' },
        { name: 'option', text: 'Green' },
        { name: 'option', text: 'Blue' },
        { name: 'option', text: 'Black' },
        { name: 'option', text: 'Orange' },
        { name: 'otherwise', text: 'Keep the current grey.' },
      ],
      waiting: 0,
    },
    {
      id: 'q-3',
      group: 'beta',
      order: 3,
      answerAt: 'the coordinator',
      fields: [
        { name: 'question', text: 'Is "quotes" handling right, with <b>markup</b> and é kept as typed?' },
        { name: 'context', text: 'Edge case for the page: "double", <i>tags</i>, café.' },
      ],
      waiting: 5,
    },
    {
      id: 'q-4',
      group: 'beta',
      order: 4,
      answerAt: "the coordinator's session",
      fields: [
        { name: 'question', text: 'Do we need a second reviewer?' },
        { name: 'meanwhile', text: 'Work continues on the first reviewer.' },
      ],
      waiting: 1,
    },
    {
      id: 'q-5',
      group: 'gamma',
      order: 5,
      answerAt: "the coordinator's session",
      fields: [
        { name: 'question', text: 'What is the purpose of this lane?' },
        { name: 'purpose', text: 'To hold future ideas.' },
      ],
      waiting: 9,
    },
    {
      id: 'q-6',
      group: 'gamma',
      order: 6,
      answerAt: "the coordinator's session",
      fields: [
        { name: 'asked', text: 'Asked on 2026-11-28' },
        { name: 'question', text: 'Can this wait until next week?' },
      ],
      waiting: 4,
    },
    {
      id: 'q-7',
      group: 'alpha',
      order: 7,
      answerAt: 'the coordinator',
      fields: [{ name: 'question', text: 'Is the footer text final?' }],
      waiting: 0,
    },
    {
      id: 'q-8',
      group: null,
      order: 8,
      answerAt: "the coordinator's session",
      fields: [
        { name: 'question', text: 'Who owns the shared checklist?' },
        { name: 'proposal', text: 'The coordinator keeps it.' },
      ],
      waiting: 3,
    },
  ],
  decided: [
    { id: 'd-1', group: 'alpha', text: 'The form is a single page.', day: '2026-11-29' },
    { id: 'd-2', group: null, text: 'Weekly check-in on Mondays.', day: '2026-11-27' },
  ],
  usage: {
    weekStart: '2026-11-30',
    allowance: null,
    byModel: [
      { label: 'model-a', input: 1000, cachedRead: 5000, cacheWrite: 800, output: 400 },
      { label: 'model-b', input: 200, cachedRead: 900, cacheWrite: 100, output: 80 },
    ],
    byPlace: [{ label: 'place-one', input: 1200, cachedRead: 5900, cacheWrite: 900, output: 480 }],
    outputByDay: [
      { day: '2026-11-30', output: 300 },
      { day: '2026-12-01', output: 180 },
    ],
  },
};
