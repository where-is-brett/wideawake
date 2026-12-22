import { validateDisplay } from './display.ts';
import { screenDisplay } from './screen.ts';
import { exampleDisplay } from './example-display.ts';
import { exampleDisplayV2 } from './example-display-v2.ts';

const v1 = (): any => structuredClone(exampleDisplay);
const v2 = (): any => structuredClone(exampleDisplayV2);

const entry = (n = 0): any => ({
  key: n.toString(16).padStart(64, 'a'),
  project: exampleDisplayV2.project.id,
  action: 'pick-option',
  group: 'alpha',
  params: { choice: 'blue', step: String(n) },
  title: 'Pick an option',
  text: ['Choose one of the options.', 'It can be changed later.'],
});

const withHeavy = (list: unknown): any => ({ ...v2(), heavy: list });

function refused(d: any, ...parts: string[]) {
  const r = validateDisplay(d);
  expect(r.ok).toBe(false);
  if (!r.ok) for (const p of parts) expect(r.error).toContain(p);
}

test('a version-2 display with no heavy comes back as today, with no heavy property', () => {
  const r = validateDisplay(v2());
  expect(r.ok).toBe(true);
  if (r.ok) {
    expect(r.display).toEqual(exampleDisplayV2);
    expect(Object.keys(r.display)).toEqual(Object.keys(exampleDisplayV2));
    expect('heavy' in r.display).toBe(false);
  }
});

test('a display with one good entry validates, and the entry is a fresh copy', () => {
  const e = entry();
  const r = validateDisplay(withHeavy([e]));
  expect(r.ok).toBe(true);
  if (r.ok) {
    expect(r.version).toBe(2);
    expect(r.display.heavy).toEqual([e]);
    const got = r.display.heavy![0]!;
    expect(Object.keys(got).sort()).toEqual(['action', 'group', 'key', 'params', 'project', 'text', 'title']);
    expect(got).not.toBe(e);
    expect(got.params).not.toBe(e.params);
    expect(got.text).not.toBe(e.text);
  }
});

test('an empty heavy list validates', () => {
  const r = validateDisplay(withHeavy([]));
  expect(r.ok).toBe(true);
  if (r.ok) expect(r.display.heavy).toEqual([]);
});

test('fifty entries validate', () => {
  const r = validateDisplay(withHeavy(Array.from({ length: 50 }, (_, i) => entry(i))));
  expect(r.ok).toBe(true);
});

const errorOf = (d: any): string => {
  const r = validateDisplay(d);
  expect(r.ok).toBe(false);
  return r.ok ? '' : r.error;
};

test('heavy on format 1 is refused, as an unexpected key', () => {
  expect(errorOf({ ...v1(), heavy: [entry()] })).toBe('heavy: unexpected key');
});

test('heavy that is not an array is refused', () => {
  for (const bad of [{}, 'x']) {
    const error = errorOf(withHeavy(bad));
    expect(error).toBe('heavy: must be an array');
    expect(error).not.toContain('unexpected key');
  }
});

test('51 entries are refused', () => {
  const error = errorOf(withHeavy(Array.from({ length: 51 }, (_, i) => entry(i))));
  expect(error).toBe('heavy: more than 50 entries');
  expect(error).not.toContain('unexpected key');
});

test('a repeated key is refused, naming the second entry', () => {
  refused(withHeavy([entry(1), entry(2), entry(1)]), 'heavy[2].key');
});

test('an entry for another project is refused', () => {
  expect(errorOf(withHeavy([{ ...entry(), project: 'another-project' }]))).toBe("heavy[0].project: is not this display's project");
});

const reasons: [string, (e: any) => any][] = [
  ['keys', (e) => ({ ...e, extra: 'x' })],
  ['key', (e) => ({ ...e, key: 'ABC' })],
  ['project', (e) => ({ ...e, project: 'Not A Project' })],
  ['action', (e) => ({ ...e, action: 'X' })],
  ['group', (e) => ({ ...e, group: 'has space' })],
  ['params', (e) => ({ ...e, params: {} })],
  ['title', (e) => ({ ...e, title: '' })],
  ['lines', (e) => ({ ...e, text: [] })],
  ['line-length', (e) => ({ ...e, text: ['x'.repeat(8001)] })],
  ['text-size', (e) => ({ ...e, text: Array.from({ length: 3 }, () => 'x'.repeat(7000)) })],
  ['barred', (e) => ({ ...e, text: ['one\ntwo'] })],
];

test.each(reasons)('an entry failing checkHeavyEntry for %s is refused, naming heavy and the reason', (reason, make) => {
  expect(errorOf(withHeavy([make(entry())]))).toBe(`heavy[0]: ${reason}`);
});

test('an entry with a getter anywhere is refused as keys, and its values are read once', () => {
  let reads = 0;
  const e = entry();
  Object.defineProperty(e, 'title', {
    enumerable: true,
    get() {
      reads += 1;
      return reads === 1 ? 'Pick an option' : '';
    },
  });
  expect(errorOf(withHeavy([e]))).toBe('heavy[0]: keys');
  const f = entry();
  Object.defineProperty(f.params, 'choice', { enumerable: true, get: () => 'blue' });
  expect(errorOf(withHeavy([f]))).toBe('heavy[0]: keys');
  const g = entry();
  Object.defineProperty(g.text, '0', { enumerable: true, get: () => 'a line' });
  expect(errorOf(withHeavy([g]))).toBe('heavy[0]: keys');
});

test('screenDisplay finds a phone number in a heavy line', () => {
  const d: any = { ...v2(), heavy: [{ ...entry(), text: ['fine', 'Ring 202 555 0143 now'] }] };
  expect(screenDisplay(d)).toContainEqual({ path: 'heavy[0].text[1]', rule: 'phone' });
});

test('screenDisplay finds a phone number in a heavy title', () => {
  const d: any = { ...v2(), heavy: [{ ...entry(), title: 'Ring 202 555 0143' }] };
  expect(screenDisplay(d)).toContainEqual({ path: 'heavy[0].title', rule: 'phone' });
});

test('screenDisplay does not screen params, and finds nothing in a clean entry', () => {
  const d: any = { ...v2(), heavy: [{ ...entry(), params: { phone: '2025550143' } }] };
  expect(screenDisplay(d)).toEqual([]);
});
