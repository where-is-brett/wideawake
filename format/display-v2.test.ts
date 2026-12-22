import { readFileSync } from 'node:fs';
import { expectTypeOf } from 'vitest';
import { validateDisplay } from './display.ts';
import type { FieldName } from './display.ts';
import { FIELD_ORDER } from './contract.js';
import { exampleDisplay } from './example-display.ts';
import { exampleDisplayV2 } from './example-display-v2.ts';
import { decodeChunks, prepareDisplayWrite } from './store-sql.ts';

const v1 = (): any => structuredClone(exampleDisplay);
const v2 = (): any => structuredClone(exampleDisplayV2);

function refused(d: any, pathPart: string) {
  const r = validateDisplay(d);
  expect(r.ok).toBe(false);
  if (!r.ok) {
    expect(r.error).toContain(pathPart);
    expect(r.error).not.toContain('Which colour');
    expect(r.error).not.toContain('Blue');
  }
}

test('reads both versions', () => {
  const a = validateDisplay(exampleDisplay);
  expect(a.ok && a.version).toBe(1);
  const b = validateDisplay(exampleDisplayV2);
  expect(b.ok).toBe(true);
  if (b.ok) {
    expect(b.version).toBe(2);
    expect(b.display).toEqual(exampleDisplayV2);
    expect(b.display.format).toBe(2);
    expect(b.display).not.toBe(exampleDisplayV2);
  }
});

describe('version 1 as Part A writes it', () => {
  test('fields in any order pass', () => {
    const d = v1();
    const fs = d.items[0].fields;
    const q = fs.shift();
    fs.splice(1, 0, q);
    expect(fs[0].name).toBe('proposal');
    expect(validateDisplay(d).ok).toBe(true);
    const e = v1();
    e.items[0].fields.reverse();
    expect(validateDisplay(e).ok).toBe(true);
  });
  test('a by field is refused', () => {
    const d = v1();
    const n = d.items[0].fields.length;
    d.items[0].fields.push({ name: 'by', text: 'session' });
    refused(d, `items[0].fields[${n}].name`);
  });
  test('a 7-character commit passes', () => {
    const d = v1();
    expect(d.built.commit).toHaveLength(7);
    expect(validateDisplay(d).ok).toBe(true);
  });
});

describe("version 2's fixed list", () => {
  test('the example is valid, v2-check included', () => {
    expect(validateDisplay(v2()).ok).toBe(true);
    expect(v2().items[4].fields.at(-1)).toEqual({ name: 'by', text: 'check' });
  });
  test('asked removed', () => {
    const d = v2();
    d.items[0].fields = d.items[0].fields.filter((x: any) => x.name !== 'asked');
    refused(d, 'items[0].fields');
  });
  test('by moved before asked', () => {
    const d = v2();
    const fs = d.items[0].fields;
    const n = fs.length;
    [fs[n - 2], fs[n - 1]] = [fs[n - 1], fs[n - 2]];
    refused(d, 'items[0].fields');
  });
  test('an option moved after why', () => {
    const d = v2();
    const fs = d.items[0].fields;
    const [o] = fs.splice(2, 1);
    fs.splice(5, 0, o);
    refused(d, 'items[0].fields');
  });
  test('an option with text empty', () => {
    const d = v2();
    d.items[0].fields[2].text = '';
    refused(d, 'items[0].fields');
  });
  test('an option of only spaces', () => {
    const d = v2();
    d.items[0].fields[2].text = '   ';
    refused(d, 'items[0].fields');
  });
  test('by removed', () => {
    const d = v2();
    d.items[0].fields.pop();
    refused(d, 'items[0].fields');
  });
  test('by twice', () => {
    const d = v2();
    d.items[0].fields.push({ name: 'by', text: 'confirm' });
    refused(d, 'items[0].fields');
  });
  test('by text TAP', () => {
    const d = v2();
    d.items[1].fields.at(-1).text = 'TAP';
    refused(d, 'items[1].fields');
  });
  test('a 7-character commit', () => {
    const d = v2();
    d.built.commit = 'abc1234';
    refused(d, 'built.commit');
  });
});

test('the version-1 example called version 2', () => {
  const d = v1();
  d.format = 2;
  refused(d, 'built.commit');
});

test('version 2 with nothing to say', () => {
  const d = v2();
  const bare = d.items.find((i: any) => i.id === 'v2-bare');
  expect(bare.fields.some((x: any) => x.name === 'option')).toBe(false);
  expect(validateDisplay(d).ok).toBe(true);
});

test('an unknown version', () => {
  const a = v2();
  a.format = 3;
  refused(a, 'format');
  const b = v2();
  b.format = '2';
  refused(b, 'format');
});

describe('the one write path', () => {
  const now = '2026-12-02T09:00:01.000Z';
  test('takes version 2', async () => {
    const r = await prepareDisplayWrite(JSON.stringify(exampleDisplayV2), now);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const data = r.statements
      .filter((s) => s.startsWith('INSERT OR REPLACE INTO display_chunk'))
      .map((s) => /, (\d+), '([^']*)'\)$/.exec(s)![2]!);
    expect(JSON.parse(decodeChunks(data))).toEqual(exampleDisplayV2);
  });
  test('screens version 2 text', async () => {
    const d = v2();
    d.items[0].fields[3].text = 'x@example.test';
    const r = await prepareDisplayWrite(JSON.stringify(d), now);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.findings).toContainEqual(expect.objectContaining({ path: 'items[0].fields[3].text', rule: 'email' }));
    }
  });
});

test('the field names come from the contract', () => {
  const text = readFileSync(new URL('./display.ts', import.meta.url), 'utf8');
  expect(text).toContain("from './contract.js'");
  for (const n of ['question', 'proposal', 'option', 'why']) expect(text).not.toContain(`'${n}'`);
});

test('FieldName is not plain string', () => {
  expectTypeOf<FieldName>().toEqualTypeOf<(typeof FIELD_ORDER)[number]>();
  expectTypeOf<FieldName>().not.toEqualTypeOf<string>();
});
