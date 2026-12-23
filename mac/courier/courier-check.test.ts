import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import type { Display } from '../../format/display.ts';
import { screenText } from '../../format/screen.ts';
import { fakeBin, passThroughPlutil, runZsh, testCopy } from './harness.ts';

const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-courier-check-'));
const home = join(dir, 'home');
mkdirSync(home);
const copy = testCopy(script, join(dir, 'bin'));
const fakes = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let counter = 0;
function put(content: unknown, raw = false): string {
  const file = join(dir, `f${counter++}.json`);
  writeFileSync(file, raw ? (content as string) : JSON.stringify(content));
  return file;
}
function check(kind: string, file: string, path = fakes, use = copy) {
  return runZsh(use, ['--check', file, '--kind', kind], { path, home, cwd: dir });
}
const verdict = (kind: string, content: unknown, raw = false, use = copy) => {
  const r = check(kind, put(content, raw), fakes, use);
  return `${r.code} ${r.out.trimEnd()}`;
};
const display = (): Display => structuredClone(exampleDisplay);
// A value written with every character as a \uXXXX escape.
const escaped = (s: string) => `"${Array.from({ length: s.length }, (_, i) => `\\u${s.charCodeAt(i).toString(16).padStart(4, '0')}`).join('')}"`;
const MSG = '0123abcd-4567-89ab-cdef-0123456789ab';

const cases = JSON.parse(readFileSync(join(import.meta.dirname, '../../format/screen-cases.json'), 'utf8')) as {
  text: string;
  rule: 'email' | 'phone' | null;
  nfkcOnly?: true;
}[];

describe('the courier screen agrees with screenText on the shared cases', () => {
  it.each(cases.map((c) => [JSON.stringify(c.text), c] as const))('%s', (_name, c) => {
    const ts = screenText(c.text);
    expect(ts).toBe(c.rule);
    for (const body of [`{"item":"q-1","text":${JSON.stringify(c.text)}}`, `{"item":"q-1","text":${escaped(c.text)}}`]) {
      const r = check('reply', put(body, true));
      expect(r.err).toBe('');
      if (c.rule === null) {
        expect(r).toMatchObject({ code: 0, out: 'ok\n' });
      } else if (c.nfkcOnly) {
        // The site screens again, so the courier may let this through.
        expect([`refused text ${c.rule}\n`, 'ok\n']).toContain(r.out);
      } else {
        expect(r).toMatchObject({ code: 1, out: `refused text ${c.rule}\n` });
      }
    }
  });
});

describe('a display', () => {
  it('H8: an email in an option, a phone in a news line', () => {
    const d = display();
    d.items[0]!.fields[2]!.text = 'mail x@y.z please';
    expect(verdict('display', d)).toBe('1 refused items[0].fields[2].text email');
    const e = display();
    e.groups[0]!.news[1]!.text = 'ring 202 555 0143';
    expect(verdict('display', e)).toBe('1 refused groups[0].news[1].text phone');
    const f = display();
    f.items[0]!.fields[2]!.text = 'x\\u0040y.z'; // a backslash text, not an escape: still fine
    expect(verdict('display', f)).toBe('0 ok');
  });

  it('H8: dates, prices, a 40-character commit, a token figure and its own ids pass', () => {
    const d = display();
    d.built.commit = 'a'.repeat(40);
    d.items[0]!.fields[0]!.text = 'Asked 2026-11-27 about $1,299.00 a year, due 2026-12-02.';
    d.usage!.byModel[0]!.input = 123456789;
    d.usage!.allowance = { usedPercent: 41.5, at: '2026-12-02T09:30:00.250+05:30' };
    d.items[1]!.id = 'q-2.a#b-c';
    expect(verdict('display', d)).toBe('0 ok');
    expect(verdict('display', exampleDisplay)).toBe('0 ok');
  }, 20_000);

  it('decodes before screening: an address written with escapes is caught', () => {
    const text = JSON.stringify(display()).replace('Form layout agreed', 'mail x\\u0040y.z now').replace('Is the footer text final?', 'call \\uff12\\uff10\\uff12 555 0143');
    expect(text).toContain('x\\u0040y.z');
    expect(verdict('display', text, true)).toBe('1 refused groups[0].news[0].text email');
    const text2 = JSON.stringify(display()).replace('Is the footer text final?', 'call \\uff12\\uff10\\uff12 555 0143');
    expect(verdict('display', text2, true)).toMatch(/^1 refused items\[\d+\]\.fields\[0\]\.text phone$/);
  });

  it('refuses the outer shape', () => {
    const extra = { ...display(), more: 1 };
    expect(verdict('display', extra)).toBe('1 refused display shape');
    const { usage: _u, ...lacking } = display();
    expect(verdict('display', lacking)).toBe('1 refused display shape');
    expect(verdict('display', { ...display(), format: 3 })).toBe('1 refused format shape');
    expect(verdict('display', { ...display(), format: '1' })).toBe('1 refused format shape');
    const dotted = { ...display(), project: { id: 'p', name: 'n', 'a.b': 1 } };
    expect(verdict('display', dotted)).toBe('1 refused project shape');
    const spaced = { ...display(), project: { id: 'p', name: 'n', 'a b': 1 } };
    expect(verdict('display', spaced)).toBe('1 refused project shape');
    const long = { ...display(), project: { id: 'p', name: 'n', [`${'a'.repeat(41)}`]: 1 } };
    expect(verdict('display', long)).toBe('1 refused project shape');
    const flag = display();
    (flag.usage!.byModel[0] as unknown as Record<string, unknown>).input = true;
    expect(verdict('display', flag)).toBe('1 refused usage.byModel[0].input shape');
    expect(verdict('display', '[1]', true)).toBe('1 refused display shape');
    expect(verdict('display', '{"format":', true)).toBe('1 refused display shape');
    expect(verdict('display', '', true)).toBe('1 refused display shape');
  });

  it('refuses depth 7 and allows depth 6', () => {
    const six = JSON.stringify(display()).replace('"group":"lane"', '"group":[[[[1]]]]');
    expect(six).toContain('[[[[1]]]]');
    expect(verdict('display', six, true)).toBe('0 ok');
    const seven = JSON.stringify(display()).replace('"group":"lane"', '"group":[[[[[1]]]]]');
    expect(verdict('display', seven, true)).toBe('1 refused vocab.group[0][0][0][0] shape');
  });

  it('refuses 1001 entries and allows 1000', () => {
    const many = (n: number) => ({ ...display(), vocab: { ...display().vocab, group: Array.from({ length: n }, () => 1) } });
    expect(liftedVerdict('display', many(1001))).toBe('1 refused vocab.group shape');
    expect(liftedVerdict('display', many(1000))).toBe('0 ok');
    const groups = { ...display(), groups: Array.from({ length: 1001 }, () => ({})) };
    expect(liftedVerdict('display', groups)).toBe('1 refused groups shape');
  }, 120_000);

  it('refuses a file over 1,048,576 bytes and a link', () => {
    const base = JSON.stringify(display());
    expect(verdict('display', base + ' '.repeat(1_048_577 - Buffer.byteLength(base)), true)).toBe('1 refused display size');
    expect(verdict('display', base + ' '.repeat(1_048_576 - Buffer.byteLength(base)), true)).toBe('0 ok');
    const real = put(display());
    const link = join(dir, `link${counter++}.json`);
    symlinkSync(real, link);
    expect(check('display', link)).toMatchObject({ code: 1, out: 'refused display link\n' });
    expect(check('display', join(dir, 'no-such-file'))).toMatchObject({ code: 1, out: 'refused display shape\n' });
    expect(check('display', dir)).toMatchObject({ code: 1, out: 'refused display shape\n' });
  });

  it('holds the id and figure places by shape, never screened', () => {
    const at = (edit: (d: Display) => void) => {
      const d = display();
      edit(d);
      return verdict('display', d);
    };
    expect(at((d) => (d.project.id = 'Upper'))).toBe('1 refused project.id shape');
    expect(at((d) => (d.items[1]!.id = 'x@y.example'))).toBe('1 refused items[1].id shape');
    expect(at((d) => (d.groups[2]!.id = 'éa'))).toBe('1 refused groups[2].id shape');
    expect(at((d) => (d.groups[0]!.id = 'a'.repeat(97)))).toBe('1 refused groups[0].id shape');
    expect(at((d) => (d.groups[0]!.id = 'a'.repeat(96)))).toBe('0 ok');
    expect(at((d) => (d.items[0]!.group = 'bad id'))).toBe('1 refused items[0].group shape');
    expect(at((d) => (d.decided[1]!.group = 'ok.id'))).toBe('0 ok');
    expect(at((d) => (d.decided[0]!.id = '2025550143'))).toBe('0 ok'); // an id shape holding digits is an id
    expect(at((d) => (d.built.commit = 'abc123'))).toBe('1 refused built.commit shape');
    expect(at((d) => (d.built.commit = 'ABC1234'))).toBe('1 refused built.commit shape');
    expect(at((d) => (d.built.commit = 'a'.repeat(41)))).toBe('1 refused built.commit shape');
    expect(at((d) => (d.built.at = '2026-12-02 09:30'))).toBe('1 refused built.at shape');
    expect(at((d) => (d.built.at = '2026-12-02T09:30Z'))).toBe('0 ok');
    expect(at((d) => (d.usage!.allowance = { usedPercent: 1, at: 'x@y.example' }))).toBe('1 refused usage.allowance.at shape');
    expect(at((d) => (d.groups[0]!.news[0]!.day = '2026-12-0'))).toBe('1 refused groups[0].news[0].day shape');
    expect(at((d) => (d.decided[0]!.day = '2026-12-02\n'))).toBe('1 refused decided[0].day shape');
    expect(at((d) => (d.usage!.weekStart = '20261202'))).toBe('1 refused usage.weekStart shape');
    expect(at((d) => (d.usage!.outputByDay[1]!.day = 'soon'))).toBe('1 refused usage.outputByDay[1].day shape');
    expect(at((d) => ((d.built as unknown as Record<string, unknown>).commit = null))).toBe('1 refused built.commit shape');
    expect(at((d) => ((d.built as unknown as Record<string, unknown>).commit = 1234567))).toBe('1 refused built.commit shape');
    expect(at((d) => (d.usage = null))).toBe('0 ok');
  }, 120_000);

  it('does not check field names, but screens them as any other string', () => {
    const d = display();
    (d.items[0]!.fields[0] as unknown as Record<string, unknown>).name = 'notOneOfTheNine';
    expect(verdict('display', d)).toBe('0 ok');
    (d.items[0]!.fields[0] as unknown as Record<string, unknown>).name = 'x@y.z';
    expect(verdict('display', d)).toBe('1 refused items[0].fields[0].name email');
  });

  it('is not fooled by an empty key, a key with a newline, or a duplicate', () => {
    const base = JSON.stringify(display());
    const emptyKey = base.replace('"vocab":{', '"vocab":{"":"x@y.example",');
    expect(verdict('display', emptyKey, true)).toBe('1 refused vocab shape');
    const onlyEmpty = base.replace(/"project":\{[^}]*\}/, '"project":{"":"x@y.example"}');
    expect(verdict('display', onlyEmpty, true)).toBe('1 refused project shape');
    const emptyDict = base.replace(/"project":\{[^}]*\}/, '"project":{}');
    expect(verdict('display', emptyDict, true)).toBe('0 ok');
    const newline = base.replace('"vocab":{', '"vocab":{"a\\nvocab":"x@y.example","a":1,"vocab":2,');
    expect(verdict('display', newline, true)).toMatch(/^1 refused vocab shape$/);
    const rootNewline = base.replace(/^\{/, '{"a\\nb":"x@y.example",');
    expect(verdict('display', rootNewline, true)).toBe('1 refused display shape');
  });

  it('carries text as data, not code', () => {
    const marker = join(dir, 'MARKER-display');
    const nasty = `$(touch MARKER-display) \`touch MARKER-display\` %s %d\n"q" \\n $MARKER \${HOME}`; // no temp path here: its digits could read as a phone number
    const d = display();
    d.items[0]!.fields[0]!.text = nasty;
    expect(verdict('display', d)).toBe('0 ok');
    expect(existsSync(marker)).toBe(false);
    const r = put({ item: 'q-1', text: nasty });
    expect(check('reply', r)).toMatchObject({ code: 0, out: 'ok\n' });
    const m = put({ messages: [{ id: MSG, item: 'q-1', from: 'owner', text: nasty, at: '2026-12-02T09:30:00Z', pickedUpAt: null }] });
    expect(check('messages', m)).toMatchObject({ code: 0, out: 'ok\n' });
    expect(existsSync(marker)).toBe(false);
    // a text of trailing newlines is kept whole
    const t = put({ item: 'q-1', text: 'a\n\n' });
    expect(check('reply', t).out).toBe('ok\n');
  });

  it('a reader that fails refuses the display, and the check reads with plutil only', () => {
    const broken = fakeBin(join(dir, 'broken'), { plutil: 'exit 1' });
    const file = put(display());
    expect(check('display', file, broken)).toMatchObject({ code: 1, out: 'refused display shape\n' });
    const log = join(dir, 'plutil.log');
    const logged = fakeBin(join(dir, 'logged'), { plutil: passThroughPlutil(log) });
    expect(check('display', file, logged)).toMatchObject({ code: 0, out: 'ok\n' });
    const calls = readFileSync(log, 'utf8').trim().split('\n');
    expect(calls.length).toBeGreaterThan(100);
    expect(calls.some((c) => c.startsWith('-remove '))).toBe(true);
    expect(calls.every((c) => /^-(type|extract|remove|convert) /.test(c))).toBe(true);
  });
});

describe('the bodies', () => {
  it('reply: keys exactly item and text, an id, text of 1 to 4000 characters, screened', () => {
    const v = (b: unknown) => verdict('reply', b);
    expect(v({ item: 'q-1', text: 'Yes, go ahead.' })).toBe('0 ok');
    expect(v({ item: 'q-1', text: 'x'.repeat(4000) })).toBe('0 ok');
    expect(v({ item: 'q-1', text: 'x'.repeat(4001) })).toBe('1 refused text shape');
    expect(v({ item: 'q-1', text: 'é'.repeat(4000) })).toBe('0 ok');
    expect(v({ item: 'q-1', text: '' })).toBe('1 refused text shape');
    expect(v({ item: 'q-1', text: 3 })).toBe('1 refused text shape');
    expect(v({ item: 'Q 1', text: 'a' })).toBe('1 refused item shape');
    expect(v({ item: null, text: 'a' })).toBe('1 refused item shape');
    expect(v({ item: 'q-1' })).toBe('1 refused reply shape');
    expect(v({ item: 'q-1', text: 'a', extra: 1 })).toBe('1 refused reply shape');
    expect(v({ item: 'q-1', text: 'mail x@y.z' })).toBe('1 refused text email');
    expect(v({ item: 'q-1', text: 'ring 202 555 0143' })).toBe('1 refused text phone');
    expect(verdict('reply', '"text"', true)).toBe('1 refused reply shape');
    expect(verdict('reply', ' '.repeat(16_385), true)).toBe('1 refused reply size');
    expect(verdict('reply', JSON.stringify({ item: 'q-1', text: 'x'.repeat(16_300) }) + ' '.repeat(100), true)).toBe('1 refused reply size');
  });

  it('settle: the key item only', () => {
    expect(verdict('settle', { item: 'q-1' })).toBe('0 ok');
    expect(verdict('settle', { item: 'q-1', text: 'a' })).toBe('1 refused settle shape');
    expect(verdict('settle', {})).toBe('1 refused settle shape');
    expect(verdict('settle', { item: 7 })).toBe('1 refused item shape');
    expect(verdict('settle', { item: 'x@y.example' })).toBe('1 refused item shape');
  });

  it('receipt: the key ids only, 1 to 200 message ids', () => {
    const id = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-0000-0000-000000000000`;
    expect(liftedVerdict('receipt', { ids: [MSG] })).toBe('0 ok');
    expect(liftedVerdict('receipt', { ids: Array.from({ length: 200 }, (_, i) => id(i)) })).toBe('0 ok');
    expect(liftedVerdict('receipt', { ids: Array.from({ length: 201 }, (_, i) => id(i)) })).toBe('1 refused ids shape');
    expect(liftedVerdict('receipt', { ids: [] })).toBe('1 refused ids shape');
    expect(liftedVerdict('receipt', { ids: [MSG, 'not-an-id'] })).toBe('1 refused ids[1] shape');
    expect(liftedVerdict('receipt', { ids: [MSG.toUpperCase()] })).toBe('1 refused ids[0] shape');
    expect(liftedVerdict('receipt', { ids: 'x' })).toBe('1 refused ids shape');
    expect(liftedVerdict('receipt', { ids: [MSG], more: 1 })).toBe('1 refused receipt shape');
  });

  it('messages: up to 200 entries of exactly the six keys, text not screened', () => {
    const one = { id: MSG, item: 'q-1', from: 'owner', text: 'ring 202 555 0143 or x@y.z', at: '2026-12-02T09:30:00Z', pickedUpAt: null };
    const v = (m: unknown[]) => liftedVerdict('messages', { messages: m });
    expect(v([])).toBe('0 ok');
    expect(v([one])).toBe('0 ok');
    expect(v(Array.from({ length: 200 }, () => one))).toBe('0 ok');
    expect(v(Array.from({ length: 201 }, () => one))).toBe('1 refused messages shape');
    expect(v([{ ...one, text: 'x'.repeat(2000) }])).toBe('0 ok');
    expect(v([{ ...one, text: 'x'.repeat(2001) }])).toBe('1 refused messages[0].text shape');
    expect(v([one, { ...one, from: 'lead' }])).toBe('1 refused messages[1].from shape');
    expect(v([{ ...one, pickedUpAt: '2026-12-02T09:30:00Z' }])).toBe('1 refused messages[0].pickedUpAt shape');
    expect(v([{ ...one, at: 'yesterday' }])).toBe('1 refused messages[0].at shape');
    expect(v([{ ...one, id: 'abc' }])).toBe('1 refused messages[0].id shape');
    expect(v([{ ...one, item: 'Bad Id' }])).toBe('1 refused messages[0].item shape');
    expect(v([{ ...one, extra: 1 }])).toBe('1 refused messages[0] shape');
    const { text: _t, ...lacking } = one;
    expect(v([lacking])).toBe('1 refused messages[0] shape');
    expect(liftedVerdict('messages', { messages: [], more: 1 })).toBe('1 refused messages shape');
    expect(liftedVerdict('messages', { messages: {} })).toBe('1 refused messages shape');
    const big = JSON.stringify({ messages: [] });
    expect(liftedVerdict('messages', big + ' '.repeat(1_048_577 - big.length), true)).toBe('1 refused messages size');
  }, 120_000);

  it('an unknown kind or a bad argument list prints nothing and exits 2', () => {
    const file = put({ item: 'q-1' });
    expect(check('other', file)).toMatchObject({ code: 2, out: '' });
    expect(runZsh(copy, ['--check', file], { path: fakes, home, cwd: dir })).toMatchObject({ code: 2, out: '' });
  });
});

describe('the functions the courier uses', () => {
  const wrapper = join(dir, 'wrapper.zsh');
  writeFileSync(wrapper, `source '${copy}'\n"$@"\n`);
  const call = (...args: string[]) => runZsh(wrapper, args, { path: fakes, home, cwd: dir });
  it('screen_text prints the rule or nothing', () => {
    expect(call('screen_text', 'mail x@y.z')).toMatchObject({ code: 0, out: 'email\n' });
    expect(call('screen_text', 'ring 202 555 0143')).toMatchObject({ code: 0, out: 'phone\n' });
    expect(call('screen_text', 'nothing here, 2026-12-02')).toMatchObject({ code: 0, out: '' });
    expect(call('screen_text', '')).toMatchObject({ code: 0, out: '' });
  });
  it('check_display and check_messages return 0 or 1 and print nothing', () => {
    expect(call('check_display', put(display()))).toMatchObject({ code: 0, out: '' });
    const bad = display();
    bad.items[0]!.fields[0]!.text = 'x@y.z';
    expect(call('check_display', put(bad))).toMatchObject({ code: 1, out: '' });
    expect(call('check_messages', put({ messages: [] }))).toMatchObject({ code: 0, out: '' });
    expect(call('check_body', put({ item: 'q-1' }), 'settle')).toMatchObject({ code: 0, out: '' });
    expect(call('check_body', put({ item: 'q-1' }), 'reply')).toMatchObject({ code: 1, out: '' });
  });
});

describe('the settings reading', () => {
  const wrapper = join(dir, 'settings-wrapper.zsh');
  writeFileSync(wrapper, `source '${copy}'\nread_settings "$1" && print "$S_UID $S_USER $S_HOME $S_BASE $S_HOST $S_CLAUDE"\n`);
  const good = [
    'uid=501',
    'user=owner',
    'home=/Users/owner',
    'base=/Users/owner/Notes/wideawake',
    'host=example.test',
    'claude=/Users/owner/.local/bin/claude',
  ];
  const read = (lines: string[] | string, mode = 0o644) => {
    const file = join(dir, `settings${counter++}`);
    writeFileSync(file, typeof lines === 'string' ? lines : `${lines.join('\n')}\n`);
    chmodSync(file, mode);
    return runZsh(wrapper, [file], { path: fakes, home, cwd: dir });
  };
  it('reads six good lines in any order', () => {
    expect(read(good)).toMatchObject({ code: 0, out: '501 owner /Users/owner /Users/owner/Notes/wideawake example.test /Users/owner/.local/bin/claude\n' });
    expect(read([...good].reverse()).code).toBe(0);
  });
  it.each([
    ['a seventh line', [...good, 'extra=1']],
    ['a missing line', good.slice(1)],
    ['a repeated key', [...good.slice(0, 5), 'uid=502']],
    ['a host with a slash', [...good.slice(0, 4), 'host=example.test/x', good[5]!]],
    ['a host without a dot', [...good.slice(0, 4), 'host=localhost', good[5]!]],
    ['a user in capitals', ['uid=501', 'user=Owner', ...good.slice(2)]],
    ['a uid with letters', ['uid=5a', ...good.slice(1)]],
    ['a home with ..', [good[0]!, good[1]!, 'home=/Users/../owner', ...good.slice(3)]],
    ['a home with a trailing slash', [good[0]!, good[1]!, 'home=/Users/owner/', ...good.slice(3)]],
    ['a relative home', [good[0]!, good[1]!, 'home=Users/owner', ...good.slice(3)]],
    ['a base outside home', [...good.slice(0, 3), 'base=/tmp/wideawake', ...good.slice(4)]],
    ['a claude elsewhere', [...good.slice(0, 5), 'claude=/usr/bin/claude']],
    ['a blank line', [...good, '']],
  ])('refuses %s', (_n, lines) => {
    expect(read(lines).code).toBe(1);
  });
  it('refuses a file writable by group or other, and a link', () => {
    expect(read(good, 0o666).code).toBe(1);
    expect(read(good, 0o664).code).toBe(1);
    expect(read(good, 0o600).code).toBe(0);
    const real = join(dir, `settings${counter++}`);
    writeFileSync(real, `${good.join('\n')}\n`);
    chmodSync(real, 0o644);
    const link = join(dir, `settings-link${counter++}`);
    symlinkSync(real, link);
    expect(runZsh(wrapper, [link], { path: fakes, home, cwd: dir }).code).toBe(1);
  });
});

describe('the source', () => {
  const text = readFileSync(script, 'utf8');
  const lines = text.split('\n');
  it('has one program-table line, and calls programs only through it', () => {
    expect(lines.filter((l) => l.startsWith('readonly CURL=/usr/bin/curl SECURITY='))).toHaveLength(1);
    const code = lines.filter((l) => !l.startsWith('readonly CURL=') && !/^\s*#/.test(l)).join('\n').replaceAll('/.local/bin/claude', '');
    expect(code).not.toMatch(/\/(usr\/)?(s?bin)\/[a-z]/);
    expect(code).not.toMatch(/(^|[;&|(`]|\$\()\s*(\/\S*\/)?(curl|security|plutil|osascript|id|claude)\b/m);
    for (const v of ['PLUTIL']) expect(code).toContain(`$${v}`);
  });
  it('starts as launchd runs it, and has no here-doc or here-string', () => {
    expect(lines[0]).toBe('#!/bin/zsh -f');
    expect(lines[1]).toBe('path=()');
    expect(lines[2]).toBe('emulate -LR zsh');
    expect(lines[3]).toMatch(/^setopt err_return no_unset pipe_fail/);
    expect(lines.filter((l) => l.startsWith('zmodload '))).toEqual(['zmodload zsh/datetime zsh/files zsh/stat zsh/system zsh/zselect']);
    expect(text).not.toContain('<<');
  });
});

describe('limits, and nothing left behind', () => {
  it('a 25,000-key display is refused as too large, within the deadline', () => {
    const key = (n: number) => [0, 1, 2, 3].map((p) => String.fromCharCode(97 + (Math.floor(n / 26 ** p) % 26))).join('');
    const d = display();
    d.vocab = Object.fromEntries(Array.from({ length: 25_000 }, (_, i) => [key(i), 'x'])) as unknown as Display['vocab'];
    const more = JSON.stringify(d);
    const t0 = Date.now();
    const r = check('display', put(more, true));
    expect(r.out).toMatch(/^refused vocab\.[A-Za-z]+ too-large\n$/);
    expect(r.code).toBe(1);
    expect(Date.now() - t0).toBeLessThan(30_000);
  }, 60_000);

  it('a 6,000-node display is refused on the budget or the deadline', () => {
    const key = (n: number) => [0, 1, 2].map((p) => String.fromCharCode(97 + (Math.floor(n / 26 ** p) % 26))).join('');
    const d = display();
    d.vocab = Object.fromEntries(Array.from({ length: 6_000 }, (_, i) => [key(i), 1])) as unknown as Display['vocab'];
    const t0 = Date.now();
    const r = check('display', put(d));
    expect(r.out).toMatch(/^refused vocab\.[A-Za-z]+ too-large\n$/);
    expect(Date.now() - t0).toBeLessThan(30_000);
  }, 60_000);

  it('a string over 8,000 characters is refused before screening', () => {
    const d = display();
    d.groups[0]!.news[0]!.text = 'x'.repeat(9_000);
    expect(liftedVerdict('display', d)).toBe('1 refused groups[0].news[0].text too-long');
    d.groups[0]!.news[0]!.text = 'x'.repeat(8_000);
    expect(liftedVerdict('display', d)).toBe('0 ok');
  }, 120_000);

  it('an 8,000-character string packed with dates is screened in under 5 seconds', () => {
    const d = display();
    d.groups[0]!.news[0]!.text = Array.from({ length: 727 }, (_, i) => `2026-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`).join(' ');
    const t0 = Date.now();
    expect(d.groups[0]!.news[0]!.text.length).toBeLessThanOrEqual(8_000);
    expect(verdict('display', d)).toBe('0 ok');
    expect(Date.now() - t0).toBeLessThan(5_000 + 12_000); // the rest of the example display is walked too
    const body = { item: 'q-1', text: Array.from({ length: 360 }, () => '2026-11-27').join(' ') };
    const t1 = Date.now();
    expect(verdict('reply', body)).toBe('0 ok');
    expect(Date.now() - t1).toBeLessThan(5_000);
  }, 120_000);

  it('after a refusal REPLY, reply and JF hold nothing of the file', async () => {
    const { spawnSync } = await import('node:child_process');
    const f = put({ item: 'q-1', text: 'x@y.z secretword' });
    const probe = join(dir, `probe${counter++}`);
    writeFileSync(probe, `#!/bin/zsh -f\nsource ${copy}\nif check_body ${f} reply; then rc=0; else rc=1; fi\nprint -r -- "[$rc][\${REPLY-}][\${JF-}][\${reply[*]-}]"\n`);
    chmodSync(probe, 0o755);
    const r = spawnSync('/usr/bin/env', ['-i', `PATH=${fakes}:/usr/bin:/bin`, `HOME=${home}`, '/bin/zsh', '-f', probe], { encoding: 'utf8', timeout: 60_000 });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('[1][][][]\n');
  });
});

// Kept below the limits cases: another test reads this file's lines by index.
// The cases that only test a size limit, and assert no "late", run on a copy with the clock lifted, so the suite's load cannot make them late.
const lifted = testCopy(script, join(dir, 'lifted'), 'lifted');
const liftedVerdict = (kind: string, content: unknown, raw = false) => verdict(kind, content, raw, lifted);

// Under WIDEAWAKE_QUIET=1 only: the same sizes on the shipped clock, as the courier runs them.
const quiet = process.env.WIDEAWAKE_QUIET === '1';
describe('the size limits on the shipped clock, under WIDEAWAKE_QUIET=1 only', () => {
  it.skipIf(!quiet)('messages: 200 entries are ok on the shipped clock', () => {
    const one = { id: MSG, item: 'q-1', from: 'owner', text: 'ring 202 555 0143 or x@y.z', at: '2026-12-02T09:30:00Z', pickedUpAt: null };
    expect(verdict('messages', { messages: Array.from({ length: 200 }, () => one) }, false, copy)).toBe('0 ok');
  }, 120_000);

  it.skipIf(!quiet)('1000 entries are ok and 1001 refused on the shipped clock', () => {
    const many = (n: number) => ({ ...display(), vocab: { ...display().vocab, group: Array.from({ length: n }, () => 1) } });
    expect(verdict('display', many(1001), false, copy)).toBe('1 refused vocab.group shape');
    expect(verdict('display', many(1000), false, copy)).toBe('0 ok');
  }, 120_000);

  it.skipIf(!quiet)('receipt: 200 ids are ok on the shipped clock', () => {
    const id = (n: number) => `${n.toString(16).padStart(8, '0')}-0000-0000-0000-000000000000`;
    expect(verdict('receipt', { ids: Array.from({ length: 200 }, (_, i) => id(i)) }, false, copy)).toBe('0 ok');
  }, 120_000);
});
