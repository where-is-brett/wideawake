import { readFileSync } from 'node:fs';
import { exampleDisplay } from './example-display.ts';
import { screenDisplay, screenText } from './screen.ts';

describe('screenText', () => {
  it('finds an email address', () => {
    expect(screenText('write to someone@example.test today')).toBe('email');
  });
  it.each(['202 555 0143', '+1 (416) 555-0188', '12345678', 'call 0123-45-6789 today', '202 - 555 - 0143'])('finds a phone number: %s', (s) => {
    expect(screenText(s)).toBe('phone');
  });
  it.each([
    '202\u00A0555\u00A00143',
    '202\u202F555\u202F0143',
    '202\u2009555\u20090143',
    '202\t555\t0143',
    '202\u2013555\u20130143',
    '\uFF12\uFF10\uFF12 \uFF15\uFF15\uFF15 \uFF10\uFF11\uFF14\uFF13',
  ])('finds a disguised phone number: %j', (s) => {
    expect(screenText(s)).toBe('phone');
  });
  it('finds an email written with a full-width at sign', () => {
    expect(screenText('someone\uFF20example.test')).toBe('email');
  });
  it.each([
    'asked 2026-11-27, landed 2026-12-02',
    'costs $1,200.50 a month',
    '1234567',
    'version 2.10.3',
    'between 2026-11-27 and 2026-11-28',
  ])('lets ordinary text through: %s', (s) => {
    expect(screenText(s)).toBeNull();
  });
});

describe('screenDisplay', () => {
  it('finds nothing in the example display', () => {
    expect(screenDisplay(exampleDisplay)).toEqual([]);
  });
  it('names the path of a phone number in a field', () => {
    const d = structuredClone(exampleDisplay);
    d.items[0]!.fields[0]!.text = 'call 202 555 0143';
    expect(screenDisplay(d)).toEqual([{ path: 'items[0].fields[0].text', rule: 'phone' }]);
  });
  it('names the path of an email in news and in a decided row', () => {
    const d = structuredClone(exampleDisplay);
    d.groups[0]!.news[0]!.text = 'mail someone@example.test';
    d.decided[0]!.text = 'call 202 555 0143';
    expect(screenDisplay(d)).toEqual([
      { path: 'groups[0].news[0].text', rule: 'email' },
      { path: 'decided[0].text', rule: 'phone' },
    ]);
  });
  it('does not screen the commit', () => {
    const d = structuredClone(exampleDisplay);
    d.built.commit = '20261127123456789';
    expect(screenDisplay(d)).toEqual([]);
  });
});

describe('the shared screen cases', () => {
  const cases = JSON.parse(readFileSync(new URL('./screen-cases.json', import.meta.url), 'utf8')) as {
    text: string;
    rule: 'email' | 'phone' | null;
    nfkcOnly?: true;
  }[];
  it('holds at least the pinned cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
    expect(cases.some((c) => c.nfkcOnly)).toBe(true);
  });
  it.each(cases.map((c) => [JSON.stringify(c.text), c] as const))('screenText gives the table rule for %s', (_name, c) => {
    expect(screenText(c.text)).toBe(c.rule);
  });
});
