import { validateDisplay, MAX_DISPLAY_BYTES } from './display.ts';
import { exampleDisplay } from './example-display.ts';

const clone = (): any => structuredClone(exampleDisplay);

function refused(mutate: (d: any) => void, pathPart: string) {
  const d = clone();
  mutate(d);
  const r = validateDisplay(d);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toContain(pathPart);
}

test('the example display is valid and comes back equal but fresh', () => {
  const r = validateDisplay(exampleDisplay);
  expect(r.ok).toBe(true);
  if (r.ok) {
    expect(r.display).toEqual(exampleDisplay);
    expect(r.display).not.toBe(exampleDisplay);
    expect(r.display.items).not.toBe(exampleDisplay.items);
  }
});

test('the example has the agreed shape', () => {
  expect(exampleDisplay.project.id).toBe('example-project');
  expect(exampleDisplay.groups).toHaveLength(3);
  expect(exampleDisplay.items).toHaveLength(8);
  expect(exampleDisplay.decided).toHaveLength(2);
  expect(exampleDisplay.usage?.allowance).toBeNull();
  expect(exampleDisplay.items.some((i) => i.group === null)).toBe(true);
  expect(exampleDisplay.items.some((i) => i.fields.filter((f) => f.name === 'option').length === 4)).toBe(true);
});

test('refuses a wrong format number', () => refused((d) => (d.format = 3), 'format'));
test('refuses a missing vocab', () => refused((d) => delete d.vocab, 'vocab'));
test('refuses an item id with a space', () => refused((d) => (d.items[0].id = 'Has Space'), 'items[0].id'));
test('refuses an item group that is not among the groups', () => refused((d) => (d.items[0].group = 'nope'), 'items[0].group'));
test('refuses an unknown field name', () => refused((d) => (d.items[0].fields[0].name = 'html'), 'items[0].fields[0].name'));
test('refuses a negative usage figure', () => refused((d) => (d.usage.byModel[0].input = -1), 'usage.byModel[0].input'));
test('refuses a bad commit', () => refused((d) => (d.built.commit = 'xyz'), 'built.commit'));
test('refuses a malformed day', () => refused((d) => (d.groups[0].news[0].day = '2026-1-2'), 'groups[0].news[0].day'));
test('refuses duplicate item ids', () => refused((d) => (d.items[1].id = d.items[0].id), 'items[1].id'));
test('refuses an extra top-level key', () => refused((d) => (d.script = 'x'), 'script'));
test('refuses a string over 8000 characters', () => refused((d) => (d.items[0].fields[0].text = 'a'.repeat(8001)), 'items[0].fields[0].text'));
test('refuses an extra key on a nested object', () => refused((d) => (d.items[0].extra = 1), 'items[0]'));
test('refuses track.current out of range', () => refused((d) => (d.groups[0].track.current = 4), 'groups[0].track.current'));
test('refuses a non-finite number', () => refused((d) => (d.items[0].waiting = Infinity), 'items[0].waiting'));
test('refuses non-object input', () => {
  expect(validateDisplay(null).ok).toBe(false);
  expect(validateDisplay([]).ok).toBe(false);
});
test('accepts a null usage', () => {
  const d = clone();
  d.usage = null;
  expect(validateDisplay(d).ok).toBe(true);
});
test('accepts an allowance with a time', () => {
  const d = clone();
  d.usage.allowance = { usedPercent: 42, at: '2026-12-02T09:00:00Z' };
  expect(validateDisplay(d).ok).toBe(true);
});
test('the size limit is one mebibyte', () => expect(MAX_DISPLAY_BYTES).toBe(1_048_576));

test('refuses days that are not on the calendar', () => {
  refused((d) => (d.groups[0].news[0].day = '2026-02-31'), 'groups[0].news[0].day');
  refused((d) => (d.decided[0].day = '2026-13-01'), 'decided[0].day');
  refused((d) => (d.decided[0].day = '2026-00-10'), 'decided[0].day');
});
test('accepts a leap day, refuses a non-leap one', () => {
  const ok = clone();
  ok.decided[0].day = '2028-02-29';
  expect(validateDisplay(ok).ok).toBe(true);
  refused((d) => (d.decided[0].day = '2027-02-29'), 'decided[0].day');
});
test('refuses times that are not real instants', () => {
  refused((d) => (d.built.at = '2026-13-45T99:99Z'), 'built.at');
  refused((d) => (d.built.at = '2026-02-31T10:00:00Z'), 'built.at');
  refused((d) => (d.built.at = '2026-12-02T24:00:00Z'), 'built.at');
  refused((d) => (d.built.at = '2026-12-02T10:60:00Z'), 'built.at');
  refused((d) => (d.built.at = '2026-12-02T10:00:60Z'), 'built.at');
  refused((d) => (d.built.at = '2026-12-02T10:00:00+25:00'), 'built.at');
});

test('an error never carries the text that was sent in', () => {
  const r = (() => {
    const d = clone();
    d.items[0].group = 'someone@example.test';
    return validateDisplay(d);
  })();
  expect(r.ok).toBe(false);
  if (!r.ok) {
    expect(r.error).toContain('items[0].group');
    expect(r.error).not.toContain('@');
  }
  const k = clone();
  k['someone@example.test'] = 1;
  const rk = validateDisplay(k);
  expect(rk.ok).toBe(false);
  if (!rk.ok) expect(rk.error).not.toContain('@');
});
