import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Pins the layout `plutil -convert json -r` writes, which the courier reads as a table of places.
const PLUTIL = '/usr/bin/plutil';
const dir = mkdtempSync(join(tmpdir(), 'wideawake-json-table-'));
const home = join(dir, 'home');
mkdirSync(home);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const ENV = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, LC_ALL: 'en_US.UTF-8' };

let n = 0;
function convert(text: string) {
  const file = join(dir, `f${n++}.json`);
  writeFileSync(file, text);
  const r = spawnSync(PLUTIL, ['-convert', 'json', '-r', '-o', '-', file], { encoding: 'utf8', env: ENV, timeout: 10_000 });
  return { status: r.status, out: r.stdout };
}
// No newline after the last line.
const gives = (...lines: string[]) => ({ status: 0, out: lines.join('\n') });
const NOTHING = { status: 1, out: '' };

describe('plutil -convert json -r', () => {
  it('one element a line, two spaces a level, "key" : value, keys sorted, a comma after all but the last', () => {
    expect(convert('{"b":[1,"x",{"k":"v","j":[2]}],"a":{"z":"y","m":{"n":3}}}')).toEqual(gives(
      '{',
      '  "a" : {',
      '    "m" : {',
      '      "n" : 3',
      '    },',
      '    "z" : "y"',
      '  },',
      '  "b" : [',
      '    1,',
      '    "x",',
      '    {',
      '      "j" : [',
      '        2',
      '      ],',
      '      "k" : "v"',
      '    }',
      '  ]',
      '}',
    ));
  });

  it('null, true and false are written as those words', () => {
    expect(convert('{"a":null,"b":true,"c":false}')).toEqual(gives('{', '  "a" : null,', '  "b" : true,', '  "c" : false', '}'));
  });

  it.each([
    ['0', '0'],
    ['12', '12'],
    ['-12', '-12'],
    ['-0', '0'],
    ['1.0', '1'],
    ['1e3', '1000'],
    ['41.5', '41.5'],
    ['9007199254740993', '9007199254740993'],
    ['18446744073709551615', '18446744073709551615'],
    ['18446744073709551616', '18446744073709551616'],
    ['0.1', '0.10000000000000001'],
    ['1e-7', '9.9999999999999995e-08'],
    ['1e22', '1e+22'],
    ['1.5e300', '1.5000000000000001e+300'],
  ])('the number %s comes out as %s', (given, written) => {
    expect(convert(`{"a":${given}}`)).toEqual(gives('{', `  "a" : ${written}`, '}'));
  });

  it('an empty dictionary and an empty list are three lines, the middle one empty', () => {
    expect(convert('{"a":{},"b":[],"c":[{},[]]}')).toEqual(gives(
      '{',
      '  "a" : {',
      '',
      '  },',
      '  "b" : [',
      '',
      '  ],',
      '  "c" : [',
      '    {',
      '',
      '    },',
      '    [',
      '',
      '    ]',
      '  ]',
      '}',
    ));
    expect(convert('{}')).toEqual(gives('{', '', '}'));
  });

  it('every character from U+0001 to U+2FFF in a text is one line, with no escapes but these', () => {
    const chars = Array.from({ length: 0x2fff }, (_, i) => String.fromCharCode(i + 1));
    const short: Record<string, string> = { '"': '\\"', '\\': '\\\\', '/': '\\/', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r' };
    const written = (c: string) => short[c] ?? (c < ' ' ? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}` : c);
    expect(convert(JSON.stringify({ a: chars }))).toEqual(gives(
      '{',
      '  "a" : [',
      ...chars.map((c, i) => `    "${written(c)}"${i < chars.length - 1 ? ',' : ''}`),
      '  ]',
      '}',
    ));
  });

  it('a key is written with the same escapes', () => {
    expect(convert('{"a\\nb/\\"\\\\":1}')).toEqual(gives('{', '  "a\\nb\\/\\"\\\\" : 1', '}'));
  });

  it.each([
    ['a lone high surrogate', '{"a":"\\ud800"}'],
    ['a lone low surrogate', '{"a":"\\udc00"}'],
    ['the escape for NUL in a text', '{"a":"a\\u0000b"}'],
    ['the escape for NUL in a key', '{"a\\u0000b":1}'],
    ['a raw NUL in a text', '{"a":"a\u0000b"}'],
    ['a raw line break in a text', '{"a":"a\nb"}'],
    ['a raw tab in a text', '{"a":"a\tb"}'],
    ['two roots', '{}{}'],
    ['NaN', '{"a":NaN}'],
    ['1e400', '{"a":1e400}'],
    ['a number with a leading zero', '{"a":007}'],
    ['600 levels', `{"a":${'['.repeat(599)}${']'.repeat(599)}}`],
  ])('exits 1 with nothing printed for %s', (_what, text) => {
    expect(convert(text)).toEqual(NOTHING);
  });
});
