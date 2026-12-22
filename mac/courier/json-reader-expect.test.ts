import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Pins what the courier's walk relies on from `plutil -extract <kp> raw -expect <type>`.
const PLUTIL = '/usr/bin/plutil';
const dir = mkdtempSync(join(tmpdir(), 'wideawake-json-expect-'));
const home = join(dir, 'home');
mkdirSync(home);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const ENV = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, LC_ALL: 'en_US.UTF-8' };

let n = 0;
function expectRaw(text: string, kp: string, type: string) {
  const file = join(dir, `f${n++}.json`);
  writeFileSync(file, text);
  const r = spawnSync(PLUTIL, ['-extract', kp, 'raw', '-expect', type, '-o', '-', file], { encoding: 'utf8', env: ENV, timeout: 10_000 });
  return { status: r.status, out: r.stdout };
}

describe('plutil -extract raw -expect', () => {
  it('string: the decoded string with exactly one added newline', () => {
    expect(expectRaw('{"a":"x\\u0040y\\nz \\u00e9 \\u3042"}', 'a', 'string')).toEqual({ status: 0, out: 'x@y\nz é あ\n' });
    expect(expectRaw('{"a":"end\\n"}', 'a', 'string')).toEqual({ status: 0, out: 'end\n\n' });
  });

  it('exits 1 with nothing printed for another type, null included', () => {
    for (const v of ['1', '{"k":1}', '[1]', 'true', 'null']) {
      expect(expectRaw(`{"a":${v}}`, 'a', 'string')).toEqual({ status: 1, out: '' });
    }
  });

  it('dictionary: the keys, one a line; only a newline for {} and for a lone key ""', () => {
    expect(expectRaw('{"a":{"k":1,"m":"x"}}', 'a', 'dictionary')).toEqual({ status: 0, out: 'k\nm\n' });
    expect(expectRaw('{"a":{}}', 'a', 'dictionary')).toEqual({ status: 0, out: '\n' });
    expect(expectRaw('{"a":{"":1}}', 'a', 'dictionary')).toEqual({ status: 0, out: '\n' });
  });

  it('array: the count; exits 1 on a dictionary', () => {
    expect(expectRaw('{"a":[1,2,3]}', 'a', 'array')).toEqual({ status: 0, out: '3\n' });
    expect(expectRaw('{"a":{"k":1}}', 'a', 'array')).toEqual({ status: 1, out: '' });
  });

  it('a missing key path exits 1', () => {
    expect(expectRaw('{"a":"x"}', 'b', 'string')).toEqual({ status: 1, out: '' });
    expect(expectRaw('{"a":[1]}', 'a.5', 'string')).toEqual({ status: 1, out: '' });
  });
});
