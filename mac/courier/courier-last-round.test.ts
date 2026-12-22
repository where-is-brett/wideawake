import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { answer, answerId, body as answersBody, offSession } from './answers-body.ts';
import { fakeBin, runZsh, testCopy } from './harness.ts';
import { stage1World } from './fake-site.ts';

// The last review's four cases: R1, R2, M1 and M2.

const script = join(import.meta.dirname, 'courier');
const MSG = '0123abcd-4567-89ab-cdef-0123456789ab';
const REPLY = '1700000000002-0123abcd-reply.json';
const RECEIPT = '1700000000003-0123abcd-receipt.json';
const VICTIM = 'victim text\n';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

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
  const dir = mkdtempSync(join(tmpdir(), 'wideawake-last-check-'));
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

// ---- R1: a plant at .send during an outbox file's check keeps that file --------------------------------------------------

type Plant = 'a FIFO' | 'a link' | 'a folder';
const PLANTS: Plant[] = ['a FIFO', 'a link', 'a folder'];

// A plutil stand-in that puts the plant at .send on its first call that names .send (after check_open has read the file and put_file has written it).
const standIn = (root: string, plant: Plant): string => {
  const make = plant === 'a FIFO' ? 'mkfifo .send' : plant === 'a link' ? `ln -s '${join(root, 'victim')}' .send` : 'mkdir .send';
  return `#!/bin/sh
for a in "$@"; do
  if [ "$a" = .send ] && [ ! -e '${join(root, 'planted')}' ]; then
    : > '${join(root, 'planted')}'
    rm -rf .send
    ${make}
  fi
done
exec /usr/bin/plutil "$@"
`;
};

describe('R1: a plant at .send while an outbox file is checked keeps that file and stops the outbox', { timeout: 300_000 }, () => {
  it.each(PLANTS)('%s: both outbox files are kept, nothing is sent and the log says 0/2/0', (plant) => {
    const w = stage1World();
    writeFileSync(join(w.root, 'victim'), VICTIM);
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    w.outbox(RECEIPT, JSON.stringify({ ids: [MSG] }));
    try {
      const r = w.runAs('real', { plutil: standIn(w.root, plant) });
      expect(r).toMatchObject({ code: 0, out: '', err: '' });
      expect(existsSync(join(w.root, 'planted'))).toBe(true);
      expect(w.outboxNames()).toEqual([REPLY, RECEIPT]);
      expect(w.field('outbox')).toBe('0/2/0');
      expect(w.sent()).toEqual([]);
      expect(readFileSync(join(w.root, 'victim'), 'utf8')).toBe(VICTIM);
      const st = lstatSync(join(w.state, '.send'));
      expect(plant === 'a link' ? st.isSymbolicLink() : plant === 'a folder' ? st.isDirectory() : st.isFIFO()).toBe(true);
    } finally {
      rmSync(join(w.state, '.send'), { recursive: true, force: true });
    }
  });

  it('a file that is itself bad is still dropped, with a plain .send, and the next one is sent', () => {
    const w = stage1World();
    w.outbox(REPLY, '{"item":"q-1"}');
    w.outbox(RECEIPT, JSON.stringify({ ids: [MSG] }));
    w.run();
    expect(w.outboxNames()).toEqual([]);
    expect(w.field('outbox')).toBe('1/0/1');
    expect(w.sent()).toEqual(['POST receipts', 'GET waiting']);
  });
});

// ---- R2: check_keys keeps an empty element --------------------------------------------------------------------------------

const messages = (extra: Record<string, unknown>) => ({
  messages: [{ id: MSG, item: 'q-1', from: 'owner', text: 'hello', at: '2026-12-03T10:00:00Z', pickedUpAt: null, ...extra }],
});
const answers = (extra: Record<string, unknown>) => {
  const b = answersBody([answer(0, 0, 'tap-off')], [offSession(0)]) as { answers: Record<string, unknown>[]; sessions: Record<string, unknown>[] };
  return { ...b, answers: [{ ...b.answers[0], ...extra }, ...b.answers.slice(1)] };
};
const sessions = (extra: Record<string, unknown>) => {
  const b = answersBody([answer(0, 0, 'tap-off')], [offSession(0)]) as { answers: Record<string, unknown>[]; sessions: Record<string, unknown>[] };
  return { ...b, sessions: [{ ...b.sessions[0], ...extra }, ...b.sessions.slice(1)] };
};
const outcome = (extra: Record<string, unknown>) => ({
  receipts: [{ id: answerId(0), state: 'landed', commit: 'd'.repeat(40), reason: null, ...extra }],
});

describe('R2: an extra key named "" or made only of newlines is refused, in every nested dictionary', { timeout: 300_000 }, () => {
  it('controls: the same bodies with no extra key are taken, and an extra key with a name is refused', () => {
    expect(check('messages', JSON.stringify(messages({})))).toBe('0 ok');
    expect(check('answers', JSON.stringify(answers({})))).toBe('0 ok');
    expect(check('outcome', JSON.stringify(outcome({})))).toBe('0 ok');
    expect(check('messages', JSON.stringify(messages({ zz: 'x' })))).toBe('1 refused messages[0] shape');
  });
  it('messages[0] with "" and with a key of one newline is refused', () => {
    expect(check('messages', JSON.stringify(messages({ '': 'x', '\n': 'y' })))).toBe('1 refused messages[0] shape');
    expect(check('messages', JSON.stringify(messages({ '': 'x' })))).toBe('1 refused messages[0] shape');
  });
  it('answers[0] with "" holding another text is refused', () => {
    expect(check('answers', JSON.stringify(answers({ '': 'another text' })))).toBe('1 refused answers[0] shape');
  });
  it('sessions[0] with a key of one newline is refused', () => {
    expect(check('answers', JSON.stringify(sessions({ '\n': 'x' })))).toBe('1 refused sessions[0] shape');
  });
  it('an outcome receipt with an email address under "" or under newlines is refused', () => {
    expect(check('outcome', JSON.stringify(outcome({ '': 'someone@example.com' })))).toBe('1 refused receipts[0] shape');
    expect(check('outcome', JSON.stringify(outcome({ '\n\n': { a: 'someone@example.com' } })))).toBe('1 refused receipts[0] shape');
  });
  it('through a run: an outcome file with an email address under "" is dropped and not sent', () => {
    const w = stage1World();
    w.outbox('1700000000004-0123abcd-outcome.json', JSON.stringify(outcome({ '': 'someone@example.com' })));
    w.run();
    expect(w.outboxNames()).toEqual([]);
    expect(w.field('outbox')).toBe('0/0/1');
    expect(w.sent()).toEqual(['GET waiting']);
  });
});

// ---- M1 and M2: the file gate reads the whole file -----------------------------------------------------------------------

// The size test on the descriptor's fstat, removed: only the read loop is left to hold the limit (a file that grows after the fstat).
const FSTAT_LINE = '  if (( ${st[size]} > max )); then exec {fd}<&-; refuse $kind size; return 1; fi\n';

describe('M1: check_open refuses size when the read goes past the limit', { timeout: 120_000 }, () => {
  it('a reply of 16385 bytes is refused size with the fstat test in place', () => {
    const big = `{"item":"q-1","text":"x"}${' '.repeat(16385 - 25)}`;
    expect(big.length).toBe(16385);
    expect(check('reply', big)).toBe('1 refused reply size');
  });
  it('with the fstat test removed (a file grown after it), the read still refuses size, for a reply and for a display', () => {
    const reply = `{"item":"q-1","text":"x"}${' '.repeat(20000)}`;
    expect(check('reply', reply, [[FSTAT_LINE, '']])).toBe('1 refused reply size');
    const display = `${JSON.stringify(exampleDisplay)}${' '.repeat(1048577)}`;
    expect(check('display', display, [[FSTAT_LINE, '']])).toBe('1 refused display size');
  });
  it('a reply of exactly 16384 bytes is taken, with the fstat test removed', () => {
    const exact = `{"item":"q-1","text":"x"}${' '.repeat(16384 - 25)}`;
    expect(exact.length).toBe(16384);
    expect(check('reply', exact, [[FSTAT_LINE, '']])).toBe('0 ok');
  });
});

describe('M2: a NUL past the first read chunk, and a form feed before the brace', { timeout: 300_000 }, () => {
  const PAD = ' '.repeat(9000);
  it('a NUL after byte 8192 of a display body and of an outbox body is refused shape', () => {
    expect(check('display', `${JSON.stringify(exampleDisplay)}${PAD}\0`)).toBe('1 refused display shape');
    expect(check('reply', `{"item":"q-1","text":"x"}${PAD}\0`)).toBe('1 refused reply shape');
    expect(check('receipt', `{"ids":["${MSG}"]}${PAD}\0`)).toBe('1 refused receipt shape');
  });
  it('a NUL after byte 8192 of a fetched body is refused shape (check_read)', () => {
    expect(check('messages', `${JSON.stringify(messages({}))}${PAD}\0`)).toBe('1 refused messages shape');
  });
  it('a form feed before the brace is refused shape, in check_open and in check_read', () => {
    expect(check('reply', '\f{"item":"q-1","text":"x"}')).toBe('1 refused reply shape');
    expect(check('display', `\f${JSON.stringify(exampleDisplay)}`)).toBe('1 refused display shape');
    expect(check('pending', '\f{"spki":"x","fingerprint":"y","at":"z"}')).toBe('1 refused pending shape');
    expect(check('messages', `\f${JSON.stringify(messages({}))}`)).toBe('1 refused messages shape');
  });
});
