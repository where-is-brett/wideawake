import { generateKeyPairSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { answer, answerId, body as answersBody, offSession } from './answers-body.ts';
import { fakeBin, runZsh, testCopy } from './harness.ts';
import { stage1World } from './fake-site.ts';

// The courier takes JSON text only. A body must begin with `{` after JSON whitespace and hold no NUL, in the reader (check_read: the messages, answers
// and pending bodies) and in the file check (check_open: the display and every outbox body). plutil also reads XML and binary property lists and
// UTF-16 JSON; H4 reads none of those, so a 64-hex run written as `&#x64;` or as a UTF-16 string would pass it.
// Each form is made from a good body of the kind, so a refusal is the gate's and not the shape check's.

const script = join(import.meta.dirname, 'courier');
const MSG = '0123abcd-4567-89ab-cdef-0123456789ab';
const SPKI = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// A null cannot be written in an XML property list, so a null in a body is `NULL_MARK`, a string of one character. XML keeps the string; a binary list
// has its one-character string object overwritten with the null object (the offset table still points at it).
const NULL_MARK = '~';
const marked = (v: unknown): unknown => {
  if (v === null) return NULL_MARK;
  if (Array.isArray(v)) return v.map(marked);
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, marked(x)]));
  return v;
};
const countNulls = (v: unknown): number =>
  v === null ? 1 : Array.isArray(v) ? v.reduce((n: number, x) => n + countNulls(x), 0) : typeof v === 'object' ? Object.values(v as object).reduce((n: number, x) => n + countNulls(x), 0) : 0;

const FORMS = ['xml', 'binary', 'utf16', 'utf16-bom'] as const;
type Form = (typeof FORMS)[number];

function convert(to: 'xml1' | 'binary1', json: string): Buffer {
  const r = spawnSync('/usr/bin/plutil', ['-convert', to, '-o', '-', '-'], { input: json });
  if (r.status !== 0) throw new Error(`plutil -convert ${to}: ${r.stderr.toString()}`);
  return r.stdout;
}

/** The same value as a property list (xml or binary) or as UTF-16 JSON (without and with a byte-order mark). */
function formOf(form: Form, value: unknown): Buffer {
  const nulls = countNulls(value);
  switch (form) {
    case 'xml': return convert('xml1', JSON.stringify(marked(value)));
    case 'binary': {
      const b = convert('binary1', JSON.stringify(marked(value)));
      let n = 0;
      for (let i = 0; i + 1 < b.length; i++) {
        if (b[i] === 0x51 && b[i + 1] === NULL_MARK.charCodeAt(0)) {
          b[i] = 0;
          b[i + 1] = 0;
          n++;
        }
      }
      if (n !== nulls) throw new Error(`expected ${nulls} one-character strings to become nulls, found ${n}`);
      return b;
    }
    case 'utf16': return Buffer.from(JSON.stringify(value), 'utf16le');
    case 'utf16-bom': return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(JSON.stringify(value), 'utf16le')]);
  }
}

// A good body of each kind.
const GOOD: Record<string, unknown> = {
  display: exampleDisplay,
  reply: { item: 'q-1', text: 'hello' },
  settle: { item: 'q-1' },
  receipt: { ids: [MSG] },
  outcome: { receipts: [{ id: answerId(0), state: 'landed', commit: 'd'.repeat(40), reason: null }] },
  messages: { messages: [{ id: MSG, item: 'q-1', from: 'owner', text: 'hello', at: '2026-12-03T10:00:00Z', pickedUpAt: null }] },
  answers: answersBody([answer(0, 0, 'tap-off')], [offSession(0)]),
  pending: { spki: SPKI, fingerprint: 'abcdefghij234567abcd', at: '2026-12-03T10:00:00Z' },
  waiting: { messages: 1, answers: 1, pendingKey: 1 },
};

type Edit = [from: string, to: string];

function applyEdits(file: string, edits: Edit[]): void {
  if (edits.length === 0) return;
  let text = readFileSync(file, 'utf8');
  for (const [from, to] of edits) {
    const parts = text.split(from);
    if (parts.length !== 2) throw new Error(`${file}: expected exactly one match of ${JSON.stringify(from)}, found ${parts.length - 1}`);
    text = parts.join(to);
  }
  writeFileSync(file, text);
}

/** One `--check --kind <kind>` run of a copy (with `edits`, if any) on `content`; the verdict is "<exit code> <output>". */
function check(kind: string, content: Buffer | string, edits: Edit[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), 'wideawake-gate-check-'));
  roots.push(dir);
  const home = join(dir, 'home');
  mkdirSync(home);
  const copy = testCopy(script, join(dir, 'bin'));
  applyEdits(copy, edits);
  const file = join(dir, 'body.json');
  writeFileSync(file, content);
  const r = runZsh(copy, ['--check', file, '--kind', kind], { path: fakeBin(dir, {}), home, cwd: dir });
  return `${r.code} ${r.out.trimEnd()}`;
}

describe('a good body of each kind is still taken, as JSON text', { timeout: 120_000 }, () => {
  it.each(Object.keys(GOOD))('%s: ok', (kind) => {
    expect(check(kind, JSON.stringify(GOOD[kind]))).toBe('0 ok');
  });
  it('a good body with JSON whitespace before the brace is still taken', () => {
    expect(check('pending', ` \t\r\n${JSON.stringify(GOOD['pending'])}`)).toBe('0 ok');
  });
});

describe('F1: a property list or UTF-16 body is refused, for every kind', { timeout: 300_000 }, () => {
  const KINDS: [string, string][] = [
    ['display', 'display'], ['reply', 'reply'], ['settle', 'settle'], ['receipt', 'receipt'], ['outcome', 'outcome'],
    ['messages', 'messages'], ['answers', 'answers'], ['pending', 'pending'], ['waiting', 'waiting'],
  ];
  describe.each(KINDS)('%s', (kind, refused) => {
    it.each(FORMS)(`as %s: refused ${refused} shape`, (form) => {
      expect(check(kind, formOf(form, GOOD[kind]))).toBe(`1 refused ${refused} shape`);
    });
  });
  it('leading whitespace and then a bracket, a string or a number is refused', () => {
    for (const lead of ['[', '"', '1', 'n']) expect(check('pending', `${lead}${JSON.stringify(GOOD['pending'])}`)).toBe('1 refused pending shape');
  });
  it('a body with a NUL in it is refused, as is one that is empty', () => {
    expect(check('pending', `${JSON.stringify(GOOD['pending'])}\0`)).toBe('1 refused pending shape');
    expect(check('pending', '')).toBe('1 refused pending shape');
  });
});

describe('F1: a run delivers and sends nothing from a body of those forms', { timeout: 300_000 }, () => {
  it.each(FORMS)('as %s: nothing is delivered, sent or put in the spool, and every file is refused', (form) => {
    const w = stage1World();
    const put = (file: string, kind: string) => writeFileSync(file, formOf(form, GOOD[kind]));
    put(join(w.spool, 'display.json'), 'display');
    for (const [name, kind] of [['reply', 'reply'], ['settle', 'settle'], ['receipt', 'receipt'], ['outcome', 'outcome']] as const) {
      put(join(w.spool, 'outbox', `1700000000000-0123abcd-${name}.json`), kind);
    }
    w.can('GET_mac_waiting.body', '{"messages":1,"answers":1,"pendingKey":1}');
    writeFileSync(join(w.canned, 'GET_mac_messages.body'), formOf(form, GOOD['messages']));
    writeFileSync(join(w.canned, 'GET_mac_answers.body'), formOf(form, GOOD['answers']));
    writeFileSync(join(w.canned, 'GET_mac_pending-key.body'), formOf(form, GOOD['pending']));
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['GET waiting', 'GET messages', 'GET answers', 'GET pending-key']);
    expect(w.field('display')).toBe('refused:display:shape');
    expect(w.field('outbox')).toBe('0/0/4');
    expect(w.field('waiting')).toBe('error:shape');
    expect(w.field('answers')).toBe('refused:answers:shape');
    expect(w.field('pending')).toBe('refused:pending:shape');
    expect(w.spoolFile('inbox.json')).toBeUndefined();
    expect(w.spoolFile('answers.json')).toBeUndefined();
    expect(w.spoolFile('pending-key.json')).toBeUndefined();
    expect(w.outboxNames()).toEqual([]);
  });
});

// Each half of each gate has a control: a copy of the courier with that half removed (asserted to match once), and against it the body is taken.
const READ_LINE = String.raw`  if [[ $JB != [$' \t\n\r']#'{'* || $JB == *$'\0'* ]]; then refuse $kind shape; return 1; fi` + '\n';
const OPEN_LINE = String.raw`  if [[ $acc != [$' \t\n\r']#'{'* || $acc == *$'\0'* ]]; then refuse $kind shape; return 1; fi` + '\n';
const BRACE = (v: string): Edit => [`$${v} != [$' \\t\\n\\r']#'{'* || `.replace('$$', '$'), ''];
const NUL = (v: string): Edit => [` || $${v} == *$'\\0'*`.replace('$$', '$'), ''];

describe('F1 controls: with a half of the gate removed, the form it alone refuses is taken', { timeout: 300_000 }, () => {
  const j = (kind: string, form: Form) => formOf(form, GOOD[kind]);
  it('check_read, whole gate removed: an XML pending key and a UTF-16 one are taken', () => {
    expect(check('pending', j('pending', 'xml'), [[READ_LINE, '']])).toBe('0 ok');
    expect(check('pending', j('pending', 'utf16'), [[READ_LINE, '']])).toBe('0 ok');
  });
  it('check_read, without the brace test: an XML pending key is taken (a binary list still holds NULs)', () => {
    expect(check('pending', j('pending', 'xml'), [BRACE('JB')])).toBe('0 ok');
    expect(check('pending', j('pending', 'binary'), [BRACE('JB')])).toBe('1 refused pending shape');
  });
  it('check_read, without the NUL test: a UTF-16 pending key with no byte-order mark is taken, and one with a mark is not', () => {
    expect(check('pending', j('pending', 'utf16'), [NUL('JB')])).toBe('0 ok');
    expect(check('pending', j('pending', 'utf16-bom'), [NUL('JB')])).toBe('1 refused pending shape');
  });
  it('check_open, whole gate removed: an XML reply and a UTF-16 one are taken', () => {
    expect(check('reply', j('reply', 'xml'), [[OPEN_LINE, '']])).toBe('0 ok');
    expect(check('reply', j('reply', 'utf16'), [[OPEN_LINE, '']])).toBe('0 ok');
  });
  it('check_open, without the brace test: an XML reply is taken', () => {
    expect(check('reply', j('reply', 'xml'), [BRACE('acc')])).toBe('0 ok');
    expect(check('reply', j('reply', 'binary'), [BRACE('acc')])).toBe('1 refused reply shape');
  });
  it('check_open, without the NUL test: a UTF-16 reply with no byte-order mark is taken, and one with a mark is not', () => {
    expect(check('reply', j('reply', 'utf16'), [NUL('acc')])).toBe('0 ok');
    expect(check('reply', j('reply', 'utf16-bom'), [NUL('acc')])).toBe('1 refused reply shape');
  });
});
