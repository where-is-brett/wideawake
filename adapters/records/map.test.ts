import { describe, expect, it } from 'vitest';
import { BARRED } from '../../format/contract.js';
import { validateDisplay } from '../../format/display.ts';
import type { Display } from '../../format/display.ts';
import { screenDisplay } from '../../format/screen.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { cleanNote } from './clean.ts';
import { loadRecords } from './core.ts';
import { VOCAB, mapRecords } from './map.ts';
import { planFromStatus } from './plan.ts';
import { CROWDED_NOTE, crowdedProject, fixtureFiles, memoryTree, projectFile } from './test-kit.ts';

const BUILT = { commit: '0123456789abcdef0123456789abcdef01234567', at: '2026-12-21T09:00:00Z' };

type Mapped = Extract<ReturnType<typeof mapRecords>, { display: Display }>;

function shown(files: Map<string, string>): Mapped {
  const r = mapRecords(memoryTree(files), BUILT);
  if ('refusal' in r) throw new Error(`refused: ${r.refusal}`);
  return r;
}

// A character is barred here when the format bars it (its whole set), or is a control, a separator or a lone surrogate.
function hasControl(s: string): boolean {
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029 || (cp >= 0xd800 && cp <= 0xdfff)) return true;
    if (BARRED.some(([a, b]) => cp >= a && cp <= b)) return true;
  }
  return false;
}

const field = (name: string, text: string) => ({ name, text });

// The ten parts of an item's fields, in the format's order, from the words the records hold.
function fieldsOf(w: {
  question: string; proposal: string; options: string[]; why: string; otherwise: string;
  meanwhile: string; context: string; purpose: string; asked: string;
}, by: string) {
  return [
    field('question', w.question),
    field('proposal', w.proposal),
    ...w.options.map((o) => field('option', o)),
    field('why', w.why),
    field('otherwise', w.otherwise),
    field('meanwhile', w.meanwhile),
    field('context', w.context),
    field('purpose', w.purpose),
    field('asked', w.asked),
    field('by', by),
  ];
}

const NO_STAGES = { stages: [] as string[], current: -1 };

describe('the fixtures', () => {
  it('quiet: no items, one group whose news holds the landing, no notes', () => {
    const r = shown(fixtureFiles('quiet'));
    expect(r.notes).toEqual([]);
    expect(r.display.items).toEqual([]);
    expect(r.display.decided).toEqual([]);
    expect(r.display.groups).toEqual([
      {
        id: 'lamps',
        name: 'lamps',
        track: NO_STAGES,
        working: '',
        waitsOn: '',
        news: [
          { day: '2026-12-12', text: 'Wicks are trimmed nightly. Updated 2026-12-12.' },
          { day: '2026-12-12', text: 'Landed: wick-trim' },
        ],
      },
    ]);
  });

  it('busy: the whole display is the one written here by hand', () => {
    const r = shown(fixtureFiles('busy'));
    expect(r.notes).toEqual([]);
    const expected = {
      format: 2,
      project: { id: 'harbor-lamps', name: 'harbor-lamps' },
      built: { commit: '0123456789abcdef0123456789abcdef01234567', at: '2026-12-21T09:00:00Z' },
      vocab: {
        group: 'stream',
        groups: 'streams',
        coordinator: 'the lead',
        answerPlace: 'the turn in its brief',
        looseGroup: 'Not in a stream',
      },
      groups: [
        {
          id: 'charts',
          name: 'charts',
          track: { stages: [], current: -1 },
          working: '',
          waitsOn: 'the lead',
          news: [{ day: '2026-12-01', text: 'Not started 2026-12-01.' }],
        },
        {
          id: 'lamps',
          name: 'lamps',
          track: { stages: [], current: -1 },
          working: 'Under way: lamp-mount',
          waitsOn: 'you',
          news: [
            { day: '2026-12-03', text: 'Landed: lamp-timer' },
            { day: '2026-12-05', text: 'Fitting lamps along the pier. Updated 2026-12-05.' },
          ],
        },
        {
          id: 'ropes',
          name: 'ropes',
          track: { stages: [], current: -1 },
          working: '',
          waitsOn: 'you',
          news: [
            { day: '2026-12-03', text: 'Ropes are on order. Updated 2026-12-03.' },
            { day: '2026-12-03', text: 'Closed: scope-ropes' },
          ],
        },
      ],
      items: [
        {
          id: 'rope-order.t1',
          group: 'ropes',
          order: 0,
          answerAt: 'rope-order T1',
          waiting: 14,
          fields: fieldsOf({
            question: 'Hemp or nylon rope?',
            proposal: 'nylon',
            options: ['hemp', 'nylon'],
            why: 'sourced: the supplier list',
            otherwise: 'buy hemp',
            meanwhile: 'hold the order',
            context: 'Ropes, rope supply.',
            purpose: 'Ordering the first coil.',
            asked: '2026-12-07',
          }, 'tap'),
        },
        {
          id: 'lamp-mount.t2',
          group: 'lamps',
          order: 1,
          answerAt: 'lamp-mount T2',
          waiting: 13,
          fields: fieldsOf({
            question: 'Which metal for the mounts?',
            proposal: 'brass',
            options: ['brass', 'steel'],
            why: 'sourced: the pier survey',
            otherwise: 'use steel',
            meanwhile: 'order nothing',
            context: 'Lamps, pier lamps.',
            purpose: 'Mounting each lamp on the pier.',
            asked: '2026-12-08',
          }, 'tap'),
        },
        {
          id: 'lamp-mount.t3',
          group: 'lamps',
          order: 2,
          answerAt: 'lamp-mount T3',
          waiting: 12,
          fields: fieldsOf({
            question: 'Which colour for the lamp housing?',
            proposal: 'white',
            options: ['white', 'amber'],
            why: 'guess',
            otherwise: 'paint it amber',
            meanwhile: 'leave it bare',
            context: 'Lamps, pier lamps.',
            purpose: 'Mounting each lamp on the pier.',
            asked: '2026-12-09',
          }, 'tap'),
        },
        {
          id: 'buoy-light.t1',
          group: null,
          order: 3,
          answerAt: 'buoy-light T1',
          waiting: 15,
          fields: fieldsOf({
            question: 'Which light colour for the marker buoys?',
            proposal: 'red',
            options: ['red', 'green'],
            why: 'sourced: the harbour chart',
            otherwise: 'use green',
            meanwhile: 'keep the old lights',
            context: 'Buoys, marker lights.',
            purpose: 'Lighting each marker buoy.',
            asked: '2026-12-06',
          }, 'tap'),
        },
        {
          id: 'rope-test.t1',
          group: 'ropes',
          order: 4,
          answerAt: 'rope-test T1',
          waiting: 15,
          fields: fieldsOf({
            question: 'Test the rope under load?',
            proposal: 'yes',
            options: ['yes'],
            why: 'guess',
            otherwise: 'test a short length only',
            meanwhile: 'leave the rope on the reel',
            context: 'Ropes, rope supply.',
            purpose: 'Proving the rope holds.',
            asked: '2026-12-06',
          }, 'tap'),
        },
      ],
      decided: [
        {
          id: 'buoy-light.t2',
          group: null,
          text: 'Fit the buoys before winter? (answered: "Yes, before the first frost")',
          day: '2026-12-07',
        },
        {
          id: 'lamp-mount.t1',
          group: 'lamps',
          text: 'Wired or solar? (answered: "Solar, please")',
          day: '2026-12-04',
        },
      ],
      usage: null,
    };
    expect(r.display).toEqual(expected);
  });

  it('the vocabulary is the core\'s own words', () => {
    expect(VOCAB).toEqual({
      group: 'stream',
      groups: 'streams',
      coordinator: 'the lead',
      answerPlace: 'the turn in its brief',
      looseGroup: 'Not in a stream',
    });
  });

  it('broken: every whole part is shown, every left-out part is absent and named', () => {
    const files = fixtureFiles('broken');
    const r = shown(files);
    const d = r.display;
    const groupIds = d.groups.map((g) => g.id);
    const itemIds = d.items.map((i) => i.id);

    // whole parts present
    expect(groupIds.filter((id) => id === 'docks')).toHaveLength(1);
    expect(groupIds).toContain('shoals');
    expect(itemIds).toContain('fog-horn.t1');
    expect(itemIds).toContain('dock-rail.t1');
    expect(itemIds).toContain('calls-brief.t1');
    expect(d.items.find((i) => i.id === 'calls-brief.t1')!.group).toBeNull();
    expect(d.items.find((i) => i.id === 'fog-horn.t1')!.group).toBe('docks');
    expect(d.items.find((i) => i.id === 'fog-horn.t1')!.fields.find((f) => f.name === 'meanwhile')!.text).toBe('');
    expect(d.items.find((i) => i.id === 'dock-rail.t1')!.fields[0]).toEqual({ name: 'question', text: 'How high should the rail be?' });
    expect(d.decided.map((x) => x.id)).toContain('calls-brief.t2');
    expect(d.decided.find((x) => x.id === 'calls-brief.t2')!.group).toBeNull();
    expect(d.groups.find((g) => g.id === 'docks')!.news).toEqual([
      { day: '2026-12-10', text: 'Landed: dock-lamp' },
      { day: '2026-12-11', text: 'Docks are open. Updated 2026-12-11.' },
    ]);
    expect(d.groups.find((g) => g.id === 'shoals')!.news).toEqual([]);
    expect(new Set(itemIds).size).toBe(itemIds.length);

    // left-out parts absent
    expect(groupIds).not.toContain('calls-20261221');
    expect(itemIds.filter((id) => id.toLowerCase().startsWith('fog-signal'))).toEqual([]);
    expect(itemIds.filter((id) => id.startsWith('ferry-'))).toEqual([]);
    expect(itemIds.filter((id) => id.startsWith('mail-note'))).toEqual([]);
    expect(itemIds.filter((id) => id === 'dock-rail.t1')).toHaveLength(1);

    // each named, with the record file and a fixed reason
    for (const note of [
      'docs/product/briefs/Fog-Signal.md T1: left out: the name cannot be an id',
      'docs/product/briefs/dock-rail.md T1: left out: the id is used twice',
      "docs/product/briefs/ferry-a.md T1: left out: the brief's name is not unique",
      "docs/product/briefs/ferry-b.md T1: left out: the brief's name is not unique",
      'docs/product/briefs/mail-note.md T1: left out: a text holds an email address or phone number',
      'docs/product/streams/calls-20261221.md: not shown as a group: a text holds an email address or phone number',
      'docs/product/streams/dockyard.md: not shown as a group: the id is used twice',
      'docs/product/streams/shoals.md: a news line left out: the day is not on the calendar',
    ]) {
      expect(r.notes).toContain(note);
    }
  });

  it('broken: the core\'s problems are among the notes, cleaned', () => {
    const files = fixtureFiles('broken');
    const r = shown(files);
    const problems = loadRecords(memoryTree(files)).problems as string[];
    expect(problems.length).toBeGreaterThan(0);
    for (const p of problems) expect(r.notes).toContain(cleanNote(p));
    // the malformed heading's control character is a question mark in the note
    expect(r.notes.some((n) => n.includes('Moor lines? unnumbered'))).toBe(true);
  });

  it('broken: no note holds a control character, none is over 200 characters, none holds record text', () => {
    const files = fixtureFiles('broken');
    const r = shown(files);
    for (const n of r.notes) {
      expect(hasControl(n)).toBe(false);
      expect([...n].length).toBeLessThanOrEqual(200);
    }
    const texts: string[] = [];
    for (const [path, text] of files) {
      if (path.includes('/briefs/')) {
        for (const m of text.matchAll(/^### T\d+: (.+)$/gm)) texts.push(m[1]);
        for (const m of text.matchAll(/^- Answer: Odile, "(.+)", \d{4}-\d{2}-\d{2}$/gm)) texts.push(m[1]);
      }
      if (path.includes('/streams/')) for (const m of text.matchAll(/^(.*Updated \d{4}-\d{2}-\d{2}\.)$/gm)) texts.push(m[1]);
    }
    expect(texts.length).toBeGreaterThan(8);
    // The core's own problem lines may quote record text (spec section 3: a malformed heading is
    // quoted in its problem line; notes go only to the terminal, cleaned). So the check is on the
    // adapter's own notes: every note that is not one of the core's cleaned problem lines.
    const core = new Set((loadRecords(memoryTree(files)).problems as string[]).map(cleanNote));
    const own = r.notes.filter((n) => !core.has(n));
    expect(own.length).toBeGreaterThan(5);
    const heading = 'Moor lines? unnumbered';
    for (const t of [...texts, heading]) for (const n of own) expect(n).not.toContain(t);
    // and the quoted heading is found only in the core's lines
    expect(r.notes.filter((n) => n.includes(heading)).every((n) => core.has(n))).toBe(true);
  });
});

describe.each(['quiet', 'busy', 'broken'] as const)('the %s display', (name) => {
  it('is valid, screens clean and goes through the one write path', async () => {
    const { display } = shown(fixtureFiles(name));
    const checked = validateDisplay(JSON.parse(JSON.stringify(display)));
    expect(checked.ok).toBe(true);
    expect(screenDisplay(display)).toEqual([]);
    const written = await prepareDisplayWrite(JSON.stringify(display), '2026-12-21T09:00:05Z');
    expect(written.ok).toBe(true);
  });

  it('has no plan key', () => {
    expect('plan' in shown(fixtureFiles(name)).display).toBe(false);
  });
});

describe('the plan seam', () => {
  it('gives null for anything', () => {
    expect(planFromStatus({})).toBeNull();
    expect(planFromStatus(null)).toBeNull();
    expect(planFromStatus({ plan: { now: 'x' } })).toBeNull();
  });
});

// A brief file as the core reads it, for the cases below.
function briefText(name: string, state: 'open' | 'closed', updated: string, turns: string): string {
  return [
    '---',
    `brief: ${name}`,
    'kind: piece',
    'stream: lamps',
    'feature: wick-care',
    `piece: ${name}`,
    `state: ${state}`,
    `updated: ${updated}`,
    '---',
    '',
    `# ${name}`,
    '',
    '## Where this sits',
    'Lamps, wick care.',
    '',
    '## What it is for',
    'Trimming each wick before dusk.',
    '',
    '## Turns',
    '',
    turns,
    '',
  ].join('\n');
}

function turnText(n: number, question: string, answer: string, needs = 'Odile'): string {
  return [
    `### T${n}: ${question}`,
    `- Needs: ${needs}`,
    '- Options: yes; no',
    '- Proposed: yes',
    '- Basis: guess',
    '- If otherwise: no',
    '- Meanwhile: wait',
    '- Asked: 2026-11-30',
    `- Answer: ${answer}`,
    '',
  ].join('\n');
}

const day = (n: number): string => `2026-12-${String(n).padStart(2, '0')}`;
const BRIEFS = 'docs/product/briefs/';

describe('single cases', () => {
  it('a top page and one brief with a waiting turn but no stream file give one item under null', () => {
    const busy = fixtureFiles('busy');
    const files = new Map<string, string>([
      ['wideawake.yaml', busy.get('wideawake.yaml')!],
      ['docs/product/product.md', busy.get('docs/product/product.md')!],
      [`${BRIEFS}buoy-light.md`, busy.get(`${BRIEFS}buoy-light.md`)!],
    ]);
    const { display, notes } = shown(files);
    expect(notes).toEqual([]);
    expect(display.groups).toEqual([]);
    expect(display.items).toHaveLength(1);
    expect(display.items[0].id).toBe('buoy-light.t1');
    expect(display.items[0].group).toBeNull();
    expect(validateDisplay(JSON.parse(JSON.stringify(display))).ok).toBe(true);
  });

  it('a tag in a question arrives as those characters', () => {
    const files = fixtureFiles('busy');
    const path = `${BRIEFS}buoy-light.md`;
    const q = 'Which <b>x</b> light colour for the marker buoys?';
    files.set(path, files.get(path)!.replace('Which light colour for the marker buoys?', q));
    const item = shown(files).display.items.find((i) => i.id === 'buoy-light.t1')!;
    expect(item.fields[0]).toEqual({ name: 'question', text: q });
  });

  it('a zero-width space in a question is kept', () => {
    const files = fixtureFiles('busy');
    const path = `${BRIEFS}buoy-light.md`;
    const zw = String.fromCharCode(0x200b);
    const q = `Which light${zw} colour for the marker buoys?`;
    files.set(path, files.get(path)!.replace('Which light colour for the marker buoys?', q));
    const item = shown(files).display.items.find((i) => i.id === 'buoy-light.t1')!;
    expect(item.fields[0]).toEqual({ name: 'question', text: q });
    expect(item.fields[0].text).toContain(zw);
  });

  it('31 answered turns give 30 decided lines, the newest', () => {
    const files = fixtureFiles('quiet');
    const turns = Array.from({ length: 31 }, (_, i) => turnText(i + 1, `Question ${i + 1}?`, `Odile, "quote ${i + 1}", ${day(i + 1)}`)).join('\n');
    files.set(`${BRIEFS}many-answers.md`, briefText('many-answers', 'open', '2026-12-31', turns));
    const { display } = shown(files);
    expect(display.items).toEqual([]);
    expect(display.decided).toHaveLength(30);
    expect(display.decided[0].id).toBe('many-answers.t31');
    expect(display.decided[0].day).toBe('2026-12-31');
    expect(display.decided[29].id).toBe('many-answers.t2');
    expect(display.decided[29].day).toBe('2026-12-02');
    expect(display.decided[0].text).toBe('Question 31? (answered: "quote 31")');
    expect(display.decided.map((x) => x.id)).not.toContain('many-answers.t1');
  });

  it('11 closed briefs in one stream give 10 news lines, the latest', () => {
    const files = fixtureFiles('quiet');
    files.delete(`${BRIEFS}wick-trim.md`);
    const lamps = 'docs/product/streams/lamps.md';
    files.set(lamps, files.get(lamps)!.replace('Updated 2026-12-12.', 'Updated 2026-11-01.'));
    for (let i = 1; i <= 11; i++) {
      const name = `closed-${String(i).padStart(2, '0')}`;
      files.set(`${BRIEFS}${name}.md`, briefText(name, 'closed', day(i), turnText(1, 'Done?', `lead, ${day(i)}`, 'lead')));
    }
    const lampsGroup = shown(files).display.groups.find((g) => g.id === 'lamps')!;
    expect(lampsGroup.news).toHaveLength(10);
    expect(lampsGroup.news[0]).toEqual({ day: '2026-12-02', text: 'Landed: closed-02' });
    expect(lampsGroup.news[9]).toEqual({ day: '2026-12-11', text: 'Landed: closed-11' });
  });

  it('a tree without the project file is refused, with the core\'s first problem, cleaned', () => {
    const files = fixtureFiles('busy');
    files.delete('wideawake.yaml');
    const tree = memoryTree(files);
    const problems = loadRecords(tree).problems as string[];
    expect(problems.length).toBeGreaterThan(0);
    const r = mapRecords(tree, BUILT);
    expect(r).toEqual({ refusal: `not a project on the core at main: ${cleanNote(problems[0])}` });
    expect('refusal' in r && r.refusal.includes('\n')).toBe(false);
  });

  it('a project id the screen finds a phone number in is refused', () => {
    // The id is put together here from pieces, so no line of this folder holds it whole.
    const id = ['5550', '1234', '567'].join('');
    const files = fixtureFiles('busy');
    files.set('wideawake.yaml', projectFile(id));
    expect(mapRecords(memoryTree(files), BUILT)).toEqual({ refusal: "the project's id cannot be shown" });
  });
});

describe('later cases 1', () => {
  const PHONE = ['5550', '1234', '567'].join('');
  const lampsPath = 'docs/product/streams/lamps.md';

  it('a closed brief with a malformed updated day loses one news line and the display stays valid', () => {
    const files = fixtureFiles('quiet');
    const path = `${BRIEFS}wick-trim.md`;
    files.set(path, files.get(path)!.replace('updated: 2026-12-12', 'updated: 2026-12-1'));
    const { display, notes } = shown(files);
    expect(notes).toContain(`${path}: a news line left out: the day is not on the calendar`);
    expect(display.groups[0].news).toEqual([{ day: '2026-12-12', text: 'Wicks are trimmed nightly. Updated 2026-12-12.' }]);
    expect(validateDisplay(JSON.parse(JSON.stringify(display))).ok).toBe(true);
  });

  it('a decided line whose answer day is not on the calendar is left out and named', () => {
    // The core reads an answer only in the shape YYYY-MM-DD, so a day of another shape cannot arrive here.
    const files = fixtureFiles('busy');
    const path = `${BRIEFS}lamp-mount.md`;
    files.set(path, files.get(path)!.replace('"Solar, please", 2026-12-04', '"Solar, please", 2026-02-30'));
    const { display, notes } = shown(files);
    expect(notes).toContain(`${path} T1: left out: the day is not on the calendar`);
    expect(display.decided.map((x) => x.id)).toEqual(['buoy-light.t2']);
    expect(validateDisplay(JSON.parse(JSON.stringify(display))).ok).toBe(true);
  });

  it('the kept one of two turns with one id keeps its own place in the order', () => {
    const files = fixtureFiles('busy');
    const path = `${BRIEFS}rope-test.md`;
    const dup = turnText(1, 'Test it twice?', '').replace('Asked: 2026-11-30', 'Asked: 2026-11-01');
    files.set(path, files.get(path)!.trimEnd() + '\n\n' + dup);
    const { display, notes } = shown(files);
    const kept = display.items.find((i) => i.id === 'rope-test.t1')!;
    expect(kept.order).toBe(4);
    expect(kept.fields[0].text).toBe('Test the rope under load?');
    expect(display.items.map((i) => i.id)).toEqual(['rope-order.t1', 'lamp-mount.t2', 'lamp-mount.t3', 'buoy-light.t1', 'rope-test.t1']);
    expect(notes).toContain(`${path} T1: left out: the id is used twice`);
  });

  it('waiting counts UTC days', () => {
    const tree = memoryTree(fixtureFiles('busy'));
    const waitingAt = (at: string) => {
      const r = mapRecords(tree, { commit: BUILT.commit, at });
      if ('refusal' in r) throw new Error(r.refusal);
      return r.display.items.map((i) => i.waiting);
    };
    expect(waitingAt('2026-12-21T01:00:00+13:00')).toEqual(waitingAt('2026-12-20T12:00:00Z'));
    expect(waitingAt('2026-12-21T01:00:00+13:00')).toEqual([13, 12, 11, 14, 14]);
    expect(waitingAt('2026-12-21T09:00:00Z')).toEqual([14, 13, 12, 15, 15]);
  });

  it('a decided line whose brief name the screen finds a phone number in is left out', () => {
    const files = fixtureFiles('quiet');
    const name = `call-${PHONE}`;
    const path = `${BRIEFS}${name}.md`;
    files.set(path, briefText(name, 'open', '2026-12-10', turnText(1, 'Ring back?', 'Odile, "yes", 2026-12-10')));
    const { display, notes } = shown(files);
    expect(notes).toContain(`${path} T1: left out: a text holds an email address or phone number`);
    expect(display.decided).toEqual([]);
    expect(screenDisplay(display)).toEqual([]);
  });

  it('a decided line whose brief name cannot be an id is left out', () => {
    const files = fixtureFiles('quiet');
    const path = `${BRIEFS}Big-Name.md`;
    files.set(path, briefText('Big-Name', 'open', '2026-12-10', turnText(1, 'Big?', 'Odile, "yes", 2026-12-10')));
    const { display, notes } = shown(files);
    expect(notes).toContain(`${path} T1: left out: the name cannot be an id`);
    expect(display.decided).toEqual([]);
  });

  it('a text over the format\'s limit leaves its item out', () => {
    const files = fixtureFiles('busy');
    const path = `${BRIEFS}rope-test.md`;
    files.set(path, files.get(path)!.replace('Test the rope under load?', 'a'.repeat(8001)));
    const { display, notes } = shown(files);
    expect(notes).toContain(`${path} T1: left out: a text is too long`);
    expect(display.items.map((i) => i.id)).not.toContain('rope-test.t1');
    expect(validateDisplay(JSON.parse(JSON.stringify(display))).ok).toBe(true);
  });

  it('pieces under way that the screen refuses leave the working line empty, named', () => {
    const files = fixtureFiles('quiet');
    const row = `| call-${PHONE} | agreed | lead | | lead, 2026-12-10, 1a2b3c4 | | | |\n`;
    files.set(lampsPath, files.get(lampsPath)! + row);
    const { display, notes } = shown(files);
    expect(notes).toContain(`${lampsPath}: its pieces under way are not shown: a text holds an email address or phone number`);
    expect(display.groups[0].working).toBe('');
    expect(screenDisplay(display)).toEqual([]);
  });

  it('a project id that fails the format\'s rule but screens clean is refused', () => {
    const files = fixtureFiles('busy');
    files.set('wideawake.yaml', projectFile('-lamps'));
    expect(mapRecords(memoryTree(files), BUILT)).toEqual({ refusal: "the project's id cannot be shown" });
  });

  it('a brief with an empty name (the core keeps one) has its waiting turns left out', () => {
    const files = fixtureFiles('quiet');
    const path = `${BRIEFS}blank.md`;
    files.set(path, briefText('blank', 'open', '2026-12-10', turnText(1, 'Who?', '')).replace('brief: blank', 'brief:'));
    const { display, notes } = shown(files);
    expect(notes).toContain(`${path} T1: left out: the brief's name is not unique`);
    expect(display.items).toEqual([]);
    expect(validateDisplay(JSON.parse(JSON.stringify(display))).ok).toBe(true);
  });
});

describe('fix wave: the spec rows that had no test', () => {
  const lampsPath = 'docs/product/streams/lamps.md';

  // A stream file for a made-up stream, from the quiet fixture's own.
  function streamText(name: string): string {
    return fixtureFiles('quiet').get(lampsPath)!.replace('stream: lamps', `stream: ${name}`).replace('# Lamps', `# ${name}`);
  }

  // The quiet project without its stream, with these streams, and these briefs of them.
  function withStreams(streams: string[], briefs: [string, string, string][]): Map<string, string> {
    const files = fixtureFiles('quiet');
    files.delete(lampsPath);
    files.delete(`${BRIEFS}wick-trim.md`);
    for (const s of streams) files.set(`docs/product/streams/${s}.md`, streamText(s));
    for (const [name, stream, text] of briefs) files.set(`${BRIEFS}${name}.md`, text.replace('stream: lamps', `stream: ${stream}`));
    return files;
  }
  const waitsOf = (files: Map<string, string>): Record<string, string> =>
    Object.fromEntries(shown(files).display.groups.map((g) => [g.id, g.waitsOn]));

  describe('waitsOn', () => {
    it('an open brief with a lead turn no one answered gives the lead', () => {
      const files = withStreams(['delta'], [['delta-one', 'delta', briefText('delta-one', 'open', '2026-12-10', turnText(1, 'Which lamp?', '', 'lead'))]]);
      expect(waitsOf(files)).toEqual({ delta: 'the lead' });
    });

    it('a lead turn whose brief is closed gives nothing', () => {
      const files = withStreams(['beta'], [['beta-one', 'beta', briefText('beta-one', 'closed', '2026-12-10', turnText(1, 'Which lamp?', '', 'lead'))]]);
      expect(waitsOf(files)).toEqual({ beta: '' });
    });

    it('a lead turn already answered, in an open brief, gives nothing', () => {
      const files = withStreams(['gamma'], [['gamma-one', 'gamma', briefText('gamma-one', 'open', '2026-12-10', turnText(1, 'Which lamp?', 'lead, 2026-12-10', 'lead'))]]);
      expect(waitsOf(files)).toEqual({ gamma: '' });
    });

    it('a stream with an item shown and an open lead turn gives you, not the lead', () => {
      const turns = [turnText(1, 'Which lamp?', '', 'lead'), turnText(2, 'Which colour?', '')].join('\n');
      const files = withStreams(['alpha'], [['alpha-one', 'alpha', briefText('alpha-one', 'open', '2026-12-10', turns)]]);
      const { display } = shown(files);
      expect(display.items.map((i) => i.id)).toEqual(['alpha-one.t2']);
      expect(waitsOf(files)).toEqual({ alpha: 'you' });
    });
  });

  it('several agreed pieces are listed in table order, joined by a comma and a space', () => {
    const files = fixtureFiles('quiet');
    const row = (p: string): string => `| ${p} | agreed | lead | | lead, 2026-12-10, 1a2b3c4 | | | |\n`;
    files.set(lampsPath, files.get(lampsPath)! + row('zeta-lamp') + row('alpha-lamp') + row('mid-lamp'));
    expect(shown(files).display.groups[0].working).toBe('Under way: zeta-lamp, alpha-lamp, mid-lamp');
  });

  describe('waiting', () => {
    const waitingFor = (asked: string): number[] => {
      const files = fixtureFiles('quiet');
      files.set(`${BRIEFS}ask-one.md`, briefText('ask-one', 'open', '2026-12-10', turnText(1, 'Which lamp?', '').replace('Asked: 2026-11-30', `Asked: ${asked}`)));
      return shown(files).display.items.map((i) => i.waiting);
    };

    it('is 0 when Asked is not a real day', () => {
      expect(waitingFor('2026-02-30')).toEqual([0]);
      expect(waitingFor('soon')).toEqual([0]);
    });

    it('is 0, never below, when Asked is after the day of built.at', () => {
      expect(waitingFor('2026-12-22')).toEqual([0]);
      expect(waitingFor('2027-06-01')).toEqual([0]);
    });

    it('is whole days for a real day in the past (control)', () => {
      expect(waitingFor('2026-12-11')).toEqual([10]);
    });
  });

  it('decided lines of one date are ordered by brief name, then by turn number', () => {
    const files = fixtureFiles('quiet');
    const answer = (n: number): string => `Odile, "yes ${n}", 2026-12-15`;
    const turns = (ns: number[]): string => ns.map((n) => turnText(n, `Question ${n}?`, answer(n))).join('\n');
    // put in the map in the opposite order from the one expected
    files.set(`${BRIEFS}b-two.md`, briefText('b-two', 'open', '2026-12-15', turns([10, 2])));
    files.set(`${BRIEFS}a-one.md`, briefText('a-one', 'open', '2026-12-15', turns([1])));
    expect(shown(files).display.decided.map((d) => d.id)).toEqual(['a-one.t1', 'b-two.t2', 'b-two.t10']);
  });

  it('on one date the brief name decides before the turn number, so the earlier name holds the higher turn first', () => {
    const files = fixtureFiles('quiet');
    const answer = (n: number): string => `Odile, "yes ${n}", 2026-12-15`;
    files.set(`${BRIEFS}b-two.md`, briefText('b-two', 'open', '2026-12-15', turnText(2, 'Question 2?', answer(2))));
    files.set(`${BRIEFS}a-one.md`, briefText('a-one', 'open', '2026-12-15', turnText(5, 'Question 5?', answer(5))));
    expect(shown(files).display.decided.map((d) => d.id)).toEqual(['a-one.t5', 'b-two.t2']);
  });

  it('an empty part of an Options line is dropped', () => {
    const files = fixtureFiles('quiet');
    files.set(`${BRIEFS}opts-one.md`, briefText('opts-one', 'open', '2026-12-10', turnText(1, 'Which lamp?', '').replace('- Options: yes; no', '- Options: yes; ; no')));
    const options = shown(files).display.items[0].fields.filter((f) => f.name === 'option');
    expect(options).toEqual([field('option', 'yes'), field('option', 'no')]);
  });

  it('a State with text but no date is left out of the news, named', () => {
    const files = fixtureFiles('quiet');
    files.set(lampsPath, files.get(lampsPath)!.replace('Wicks are trimmed nightly. Updated 2026-12-12.', 'Wicks are trimmed nightly.'));
    const { display, notes } = shown(files);
    expect(notes).toContain(`${lampsPath}: a news line left out: the day is not on the calendar`);
    expect(display.groups[0].news).toEqual([{ day: '2026-12-12', text: 'Landed: wick-trim' }]);
    expect(validateDisplay(JSON.parse(JSON.stringify(display))).ok).toBe(true);
  });
});

describe('the order of the notes', () => {
  it('a left-out waiting decision first, then the other notes, then the core problems in their order', () => {
    const files = crowdedProject();
    const problems = loadRecords(memoryTree(files)).problems.map(cleanNote);
    expect(problems.length).toBeGreaterThan(20);
    const { notes } = shown(files);
    expect(notes[0]).toBe(CROWDED_NOTE);
    expect(notes[1]).toBe('docs/product/streams/calls-20261221.md: not shown as a group: a text holds an email address or phone number');
    expect(notes.slice(2)).toEqual(problems);
  });

  it('two left-out waiting decisions come in the order of what waits on the principal, not of the files', () => {
    const files = fixtureFiles('quiet');
    const question = `Write to sam${String.fromCharCode(0x40)}harbor.invalid?`;
    files.set(`${BRIEFS}a-later.md`, briefText('a-later', 'open', '2026-12-10', turnText(1, question, '')));
    files.set(
      `${BRIEFS}z-earlier.md`,
      briefText('z-earlier', 'open', '2026-12-10', turnText(1, question, '').replace('- Asked: 2026-11-30', '- Asked: 2026-11-01')),
    );
    const reason = 'T1: left out: a text holds an email address or phone number';
    expect(shown(files).notes).toEqual([`${BRIEFS}z-earlier.md ${reason}`, `${BRIEFS}a-later.md ${reason}`]);
  });
});
