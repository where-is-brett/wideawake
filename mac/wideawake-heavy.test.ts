import { execFileSync } from 'node:child_process';
import { chmodSync,existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { base64urlEncode } from '../format/contract.js';
import { madeUpKey } from '../format/test-p256.ts';
import type { MadeUpKey } from '../format/test-p256.ts';
import { madeUpAssertion, nodeSha256 } from '../heavy/test-assertion.ts';
import { approvalText, textHash } from '../heavy/proof.js';
import { runHeavy } from './wideawake-heavy.ts';

// `wideawake heavy`'s core, run against a made-up adapter, made-up keys and a made-up host, all in a throwaway folder.
const HOST = 'dash.example.test';
const PROJECT = 'example';
const ACTION = 'pick-option';
const FROM = '2026-12-09T10:00:00.000Z';
const NOW = Date.parse(FROM) + 30_000;
const TEXT = ['Which way should the page go?', 'Chosen: the second one'];
const ID_A = '0123456789ABCDEFGHJKMNPQRS';
const ID_B = '1123456789ABCDEFGHJKMNPQRS';
const ID_C = '2123456789ABCDEFGHJKMNPQRS';
const LINE = `approved B1: ${TEXT.join(' / ')} (signed ${FROM})`;
const utf8 = (s: string) => new TextEncoder().encode(s);
const paramsOf = (item = 'B1', option = '2') => ({ item, slot: 'T3', option, rev: 'a1b2c3' });

let key: MadeUpKey;
let other: MadeUpKey;
beforeAll(async () => {
  key = await madeUpKey();
  other = await madeUpKey();
});

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) {
    try {
      chmodSync(join(d, 'spool', 'heavy'), 0o700);
    } catch {
      // not there, or not ours to change: removal below reports nothing either way
    }
    try {
      chmodSync(join(d, 'state', 'heavy-ledger'), 0o600);
    } catch {
      // as above
    }
    rmSync(d, { recursive: true, force: true });
  }
});

function world() {
  const base = mkdtempSync(join(tmpdir(), 'wideawake-heavy-test-'));
  made.push(base);
  const spool = join(base, 'spool');
  mkdirSync(join(spool, 'heavy'), { recursive: true });
  return { base, spool, dir: join(spool, 'heavy'), state: join(base, 'state'), ledger: join(base, 'state', 'heavy-ledger') };
}
type World = ReturnType<typeof world>;

type Over = { id?: string; project?: string; action?: string; params?: Record<string, string>; text?: string[]; from?: string; host?: string; signer?: MadeUpKey };

// An approval signed over the real challenge, with a made-up key. Each option changes one thing.
async function approvalOf(o: Over = {}): Promise<Record<string, unknown>> {
  const f = { id: ID_A, project: PROJECT, action: ACTION, params: paramsOf(), text: TEXT, from: FROM, ...o };
  const hash = await textHash(f.project, f.action, f.params, f.text, nodeSha256);
  const challenge = await nodeSha256(utf8(approvalText(f.id, f.project, f.action, hash, f.from)));
  const assertion = await madeUpAssertion(challenge, o.host ?? HOST, o.signer ?? key);
  return { id: f.id, project: f.project, action: f.action, params: f.params, text: f.text, textHash: hash, from: f.from, ...assertion };
}
const put = (w: World, a: Record<string, unknown>) => writeFileSync(join(w.dir, `${a['id'] as string}.json`), JSON.stringify(a));

type Fake = { on: boolean; answered: Set<string>; retiredAfter: string | null; group: ((a: string, p: Record<string, string>) => string | null) | null; calls: string[] };
const fake = (over: Partial<Fake> = {}): Fake => ({ on: true, answered: new Set(), retiredAfter: null, group: null, calls: [], ...over });

function adapterOf(f: Fake) {
  return {
    heavyOn: () => {
      f.calls.push('on');
      return f.on;
    },
    heavyGroup: (action: string, params: Record<string, string>): string | null => {
      f.calls.push('group');
      if (f.group !== null) return f.group(action, params);
      return action === ACTION && typeof params['item'] === 'string' ? params['item'] : null;
    },
    HEAVY_ACTIONS: [{ id: ACTION, kind: 'decision' as const, title: 'Decision', params: ['item', 'slot', 'option', 'rev'], lifetimeMs: 86_400_000, runner: null, target: null }],
    heavyText: async (action: string, params: Record<string, string>, _repo: string): Promise<string[] | null> => {
      f.calls.push('text');
      return action === ACTION && !f.answered.has(params['item'] ?? '') ? TEXT : null;
    },
    heavyPins: async (_repo: string, from: string) => {
      f.calls.push('pins');
      if (f.retiredAfter !== null && from.slice(0, 10) > f.retiredAfter) return null;
      return { hostname: HOST, spki: base64urlEncode(key.spki), project: PROJECT };
    },
  };
}

const run = (w: World, f: Fake = fake(), over: { now?: number; nowGiven?: boolean } = {}) =>
  runHeavy({ ...adapterOf(f), project: PROJECT, repo: '/made/up/repo', spool: w.spool, now: new Date(over.now ?? NOW), nowGiven: over.nowGiven ?? false });

describe('a good approval', () => {
  test('prints its line, writes exactly one ledger line, and moves nothing', async () => {
    const w = world();
    put(w, await approvalOf());
    const before = readdirSync(w.dir);
    expect(await run(w)).toEqual({ lines: [LINE], code: 0 });
    expect(readFileSync(w.ledger, 'utf8')).toBe(`${PROJECT} ${ID_A} B1\n`);
    expect(statSync(w.state).mode & 0o777).toBe(0o700);
    expect(statSync(w.ledger).mode & 0o777).toBe(0o600);
    expect(readdirSync(w.dir)).toEqual(before);
  });

  test('run again, it prints already and the ledger is unchanged', async () => {
    const w = world();
    put(w, await approvalOf());
    await run(w);
    expect(await run(w)).toEqual({ lines: [`already ${ID_A}`], code: 0 });
    expect(readFileSync(w.ledger, 'utf8')).toBe(`${PROJECT} ${ID_A} B1\n`);
  });

  test('a ledger line already there is kept, and the new line follows it', async () => {
    const w = world();
    mkdirSync(w.state, { mode: 0o700 });
    writeFileSync(w.ledger, `${PROJECT} 7ZZZZZZZZZZZZZZZZZZZZZZZZZ C9\n`);
    put(w, await approvalOf());
    expect(await run(w)).toEqual({ lines: [LINE], code: 0 });
    expect(readFileSync(w.ledger, 'utf8')).toBe(`${PROJECT} 7ZZZZZZZZZZZZZZZZZZZZZZZZZ C9\n${PROJECT} ${ID_A} B1\n`);
  });

  test('an already id is ok even when the file would fail every other check', async () => {
    const w = world();
    mkdirSync(w.state, { mode: 0o700 });
    writeFileSync(w.ledger, `${PROJECT} ${ID_A} B1\n`);
    put(w, await approvalOf({ signer: other }));
    expect(await run(w)).toEqual({ lines: [`already ${ID_A}`], code: 0 });
  });

  test('no files, and no spool/heavy folder at all, are code 0 with nothing printed', async () => {
    const w = world();
    expect(await run(w)).toEqual({ lines: [], code: 0 });
    rmSync(w.dir, { recursive: true });
    expect(await run(w)).toEqual({ lines: [], code: 0 });
  });
});

describe('each refusal names its check and moves nothing', () => {
  const refused = async (w: World, id: string, check: string, f: Fake = fake()) => {
    const before = readdirSync(w.dir);
    expect(await run(w, f)).toEqual({ lines: [`refused ${id}: ${check}`], code: 1 });
    expect(readdirSync(w.dir)).toEqual(before);
    expect(existsSync(w.ledger)).toBe(false);
  };

  test('another key gives signature', async () => {
    const w = world();
    put(w, await approvalOf({ signer: other }));
    await refused(w, ID_A, 'signature');
  });

  test('another host gives signature', async () => {
    const w = world();
    put(w, await approvalOf({ host: 'other.example.test' }));
    await refused(w, ID_A, 'signature');
  });

  test('a key retired before the approval day gives signature', async () => {
    const w = world();
    put(w, await approvalOf());
    await refused(w, ID_A, 'signature', fake({ retiredAfter: '2026-12-08' }));
  });

  test('an action the adapter does not declare gives action', async () => {
    const w = world();
    put(w, await approvalOf({ action: 'pick-other' }));
    await refused(w, ID_A, 'action');
  });

  test('the item answered since gives text', async () => {
    const w = world();
    put(w, await approvalOf());
    await refused(w, ID_A, 'text', fake({ answered: new Set(['B1']) }));
  });

  test('a text that is not the one the adapter gives is text', async () => {
    const w = world();
    put(w, await approvalOf({ text: ['Which way should the page go?', 'Chosen: the first one'] }));
    await refused(w, ID_A, 'text');
  });

  test('an expired approval gives time', async () => {
    const w = world();
    put(w, await approvalOf());
    expect(await run(w, fake(), { now: Date.parse(FROM) + 86_400_001 })).toEqual({ lines: [`refused ${ID_A}: time`], code: 1 });
    expect(existsSync(w.ledger)).toBe(false);
  });

  test('another decision for a group already in the ledger gives used', async () => {
    const w = world();
    mkdirSync(w.state, { mode: 0o700 });
    writeFileSync(w.ledger, `${PROJECT} 7ZZZZZZZZZZZZZZZZZZZZZZZZZ B1\n`);
    put(w, await approvalOf({ id: ID_B, params: paramsOf('B1', '1') }));
    expect(await run(w)).toEqual({ lines: [`refused ${ID_B}: used`], code: 1 });
    expect(readFileSync(w.ledger, 'utf8')).toBe(`${PROJECT} 7ZZZZZZZZZZZZZZZZZZZZZZZZZ B1\n`);
  });

  test('a group the adapter cannot give gives used', async () => {
    const w = world();
    put(w, await approvalOf());
    await refused(w, ID_A, 'used', fake({ group: () => null }));
  });

  test('two approvals of one group in one run: the first is approved, the second is used', async () => {
    const w = world();
    put(w, await approvalOf({ id: ID_B, params: paramsOf('B1', '1') }));
    put(w, await approvalOf({ id: ID_A }));
    expect(await run(w)).toEqual({ lines: [LINE, `refused ${ID_B}: used`], code: 1 });
    expect(readFileSync(w.ledger, 'utf8')).toBe(`${PROJECT} ${ID_A} B1\n`);
  });

  test('two approvals of two groups in one run are both approved, in name order', async () => {
    const w = world();
    put(w, await approvalOf({ id: ID_B, params: paramsOf('C2', '1') }));
    put(w, await approvalOf({ id: ID_A }));
    expect(await run(w)).toEqual({ lines: [LINE, `approved C2: ${TEXT.join(' / ')} (signed ${FROM})`], code: 0 });
    expect(readFileSync(w.ledger, 'utf8')).toBe(`${PROJECT} ${ID_A} B1\n${PROJECT} ${ID_B} C2\n`);
  });

  test('a refusal does not stop the next file, and the code is 1', async () => {
    const w = world();
    put(w, await approvalOf({ signer: other }));
    put(w, await approvalOf({ id: ID_B, params: paramsOf('C2', '1') }));
    expect(await run(w)).toEqual({ lines: [`refused ${ID_A}: signature`, `approved C2: ${TEXT.join(' / ')} (signed ${FROM})`], code: 1 });
    expect(readFileSync(w.ledger, 'utf8')).toBe(`${PROJECT} ${ID_B} C2\n`);
  });
});

describe('the files in spool/heavy', () => {
  test('a symlinked file is skipped with shape, and its target is not read', async () => {
    const w = world();
    const target = join(w.base, 'elsewhere.json');
    writeFileSync(target, JSON.stringify(await approvalOf()));
    symlinkSync(target, join(w.dir, `${ID_A}.json`));
    expect(await run(w)).toEqual({ lines: [`refused ${ID_A}.json: shape`], code: 1 });
    expect(existsSync(w.ledger)).toBe(false);
  });

  test('a folder, a file over 65 536 bytes, and a file that is not JSON are shape', async () => {
    const w = world();
    mkdirSync(join(w.dir, `${ID_A}.json`));
    writeFileSync(join(w.dir, `${ID_B}.json`), 'x'.repeat(65_537));
    writeFileSync(join(w.dir, `${ID_C}.json`), '{ not json');
    expect(await run(w)).toEqual({ lines: [`refused ${ID_A}.json: shape`, `refused ${ID_B}.json: shape`, `refused ${ID_C}.json: shape`], code: 1 });
  });

  test('a good approval padded with trailing whitespace to exactly 65 536 bytes is read and approved', async () => {
    const w = world();
    const body = JSON.stringify(await approvalOf());
    const text = body + ' '.repeat(65_536 - Buffer.byteLength(body));
    expect(Buffer.byteLength(text)).toBe(65_536);
    writeFileSync(join(w.dir, `${ID_A}.json`), text);
    expect(await run(w)).toEqual({ lines: [LINE], code: 0 });
  });

  test('the same good approval padded to 65 537 bytes is shape', async () => {
    const w = world();
    const body = JSON.stringify(await approvalOf());
    writeFileSync(join(w.dir, `${ID_A}.json`), body + ' '.repeat(65_537 - Buffer.byteLength(body)));
    expect(await run(w)).toEqual({ lines: [`refused ${ID_A}.json: shape`], code: 1 });
  });

  test('JSON that is not an approval is shape, named by its file', async () => {
    const w = world();
    writeFileSync(join(w.dir, `${ID_A}.json`), JSON.stringify({ ...(await approvalOf()), extra: 'x' }));
    expect(await run(w)).toEqual({ lines: [`refused ${ID_A}.json: shape`], code: 1 });
  });

  test('names that do not match are ignored', async () => {
    const w = world();
    put(w, await approvalOf());
    for (const name of ['lower0123456789abcdefghjkmnpq.json', `${ID_B}.json.tmp`, `${ID_B}.JSON`, 'notes.txt', `${ID_B}x.json`, '.hidden.json']) writeFileSync(join(w.dir, name), 'x');
    expect(await run(w)).toEqual({ lines: [LINE], code: 0 });
  });
});

describe('the ledger', () => {
  const stuck = async (w: World, f: Fake = fake(), over: { nowGiven?: boolean } = {}) => {
    put(w, await approvalOf());
    return run(w, f, over);
  };

  test('absent is empty, and the state folder is made only when a line is written', async () => {
    const w = world();
    expect(await run(w)).toEqual({ lines: [], code: 0 });
    expect(existsSync(w.state)).toBe(false);
  });

  test('a folder in its place gives refused all: ledger, and nothing is proven', async () => {
    const w = world();
    mkdirSync(w.ledger, { recursive: true });
    const f = fake();
    expect(await stuck(w, f)).toEqual({ lines: ['refused all: ledger'], code: 1 });
    expect(f.calls).toEqual(['on']);
  });

  test('a link in its place gives refused all: ledger', async () => {
    const w = world();
    mkdirSync(w.state);
    const real = join(w.base, 'real-ledger');
    writeFileSync(real, '');
    symlinkSync(real, w.ledger);
    expect(await stuck(w)).toEqual({ lines: ['refused all: ledger'], code: 1 });
    expect(readFileSync(real, 'utf8')).toBe('');
  });

  test.skipIf(process.getuid?.() === 0)('an unreadable one gives refused all: ledger', async () => {
    const w = world();
    mkdirSync(w.state);
    writeFileSync(w.ledger, `${PROJECT} ${ID_B} C2\n`);
    chmodSync(w.ledger, 0o000);
    expect(await stuck(w)).toEqual({ lines: ['refused all: ledger'], code: 1 });
  });

  for (const [what, text] of [
    ['two fields', `${PROJECT} ${ID_B}\n`],
    ['four fields', `${PROJECT} ${ID_B} C2 extra\n`],
    ['an empty field', `${PROJECT}  C2\n`],
    ['a leading space', ` ${PROJECT} ${ID_B} C2\n`],
    ['a trailing space', `${PROJECT} ${ID_B} C2 \n`],
    ['a blank line between two good ones', `${PROJECT} ${ID_B} C2\n\n${PROJECT} ${ID_C} D3\n`],
    ['a tab in place of a space', `${PROJECT}\t${ID_B} C2\n`],
  ] as const) {
    test(`a line with ${what} gives refused all: ledger, and the file is untouched`, async () => {
      const w = world();
      mkdirSync(w.state);
      writeFileSync(w.ledger, text);
      expect(await stuck(w)).toEqual({ lines: ['refused all: ledger'], code: 1 });
      expect(readFileSync(w.ledger, 'utf8')).toBe(text);
    });
  }

  test('an empty ledger file is empty', async () => {
    const w = world();
    mkdirSync(w.state);
    writeFileSync(w.ledger, '');
    expect(await stuck(w)).toEqual({ lines: [LINE], code: 0 });
  });
});

describe('heavy off', () => {
  test('gives only refused all: heavy-off, code 1, and reads nothing', async () => {
    const w = world();
    put(w, await approvalOf());
    mkdirSync(w.ledger, { recursive: true }); // a ledger that would be refused
    const f = fake({ on: false });
    expect(await run(w, f)).toEqual({ lines: ['refused all: heavy-off'], code: 1 });
    expect(f.calls).toEqual(['on']);
    expect(statSync(w.ledger).isDirectory()).toBe(true);
  });

  test.skipIf(process.getuid?.() === 0)('an unreadable spool still gives only heavy-off', async () => {
    const w = world();
    put(w, await approvalOf());
    chmodSync(w.dir, 0o000);
    expect(await run(w, fake({ on: false }))).toEqual({ lines: ['refused all: heavy-off'], code: 1 });
  });

  test('a good approval is not approved and the ledger is not made', async () => {
    const w = world();
    put(w, await approvalOf());
    expect(await run(w, fake({ on: false }))).toEqual({ lines: ['refused all: heavy-off'], code: 1 });
    expect(existsSync(w.state)).toBe(false);
  });
});

describe('--now', () => {
  const CLOCK = `clock ${new Date(NOW).toISOString()} from --now`;

  test('marks every line, approves nothing for real, and leaves the ledger as it was', async () => {
    const w = world();
    put(w, await approvalOf());
    expect(await run(w, fake(), { nowGiven: true })).toEqual({ lines: [CLOCK, `test-clock: ${LINE}`], code: 0 });
    expect(existsSync(w.state)).toBe(false);
  });

  test('a ledger already there is byte-identical after a run that would have added to it', async () => {
    const w = world();
    mkdirSync(w.state);
    const text = `${PROJECT} 7ZZZZZZZZZZZZZZZZZZZZZZZZZ C9\n`;
    writeFileSync(w.ledger, text);
    put(w, await approvalOf());
    await run(w, fake(), { nowGiven: true });
    expect(readFileSync(w.ledger, 'utf8')).toBe(text);
  });

  test('it still checks used against the ledger, and against the run', async () => {
    const w = world();
    mkdirSync(w.state);
    writeFileSync(w.ledger, `${PROJECT} 7ZZZZZZZZZZZZZZZZZZZZZZZZZ C2\n`);
    put(w, await approvalOf({ id: ID_A, params: paramsOf('C2', '1') }));
    put(w, await approvalOf({ id: ID_B }));
    put(w, await approvalOf({ id: ID_C, params: paramsOf('B1', '1') }));
    expect(await run(w, fake(), { nowGiven: true })).toEqual({
      lines: [CLOCK, `test-clock: refused ${ID_A}: used`, `test-clock: ${LINE}`, `test-clock: refused ${ID_C}: used`],
      code: 1,
    });
  });

  test('already, refusals, heavy-off and ledger lines are marked too', async () => {
    const w = world();
    mkdirSync(w.state);
    writeFileSync(w.ledger, `${PROJECT} ${ID_A} B1\n`);
    put(w, await approvalOf());
    put(w, await approvalOf({ id: ID_B, signer: other, params: paramsOf('C2', '1') }));
    expect(await run(w, fake(), { nowGiven: true })).toEqual({ lines: [CLOCK, `test-clock: already ${ID_A}`, `test-clock: refused ${ID_B}: signature`], code: 1 });
    expect(await run(w, fake({ on: false }), { nowGiven: true })).toEqual({ lines: [CLOCK, 'test-clock: refused all: heavy-off'], code: 1 });
    writeFileSync(w.ledger, 'broken\n');
    expect(await run(w, fake(), { nowGiven: true })).toEqual({ lines: [CLOCK, 'test-clock: refused all: ledger'], code: 1 });
  });

  test('a chosen time that is past the lifetime is time, as for real', async () => {
    const w = world();
    put(w, await approvalOf());
    expect(await run(w, fake(), { now: Date.parse(FROM) + 86_400_001, nowGiven: true })).toEqual({
      lines: [`clock ${new Date(Date.parse(FROM) + 86_400_001).toISOString()} from --now`, `test-clock: refused ${ID_A}: time`],
      code: 1,
    });
  });
});

describe('what is printed and what is written', () => {
  // The escaping of printed lines is a second guard: every character it would escape is already barred from an
  // approval's text, and the group has the proof's form, so no printed line can hold one.
  test('a text line holding a control or bidi character is shape, and nothing is written', async () => {
    const w = world();
    for (const [id, bad] of [
      [ID_A, 'Chosen: the \u001b[2Jsecond one'],
      [ID_B, `Chosen: the ${String.fromCharCode(0x202e)}second one`],
    ] as const) {
      put(w, await approvalOf({ id, text: [TEXT[0]!, bad] }));
    }
    expect(await run(w)).toEqual({ lines: [`refused ${ID_A}.json: shape`, `refused ${ID_B}.json: shape`], code: 1 });
    expect(existsSync(w.ledger)).toBe(false);
  });

  for (const [what, group] of [
    ['an empty group', ''],
    ['a group with a control character', 'g\u001b[2Jxy'],
    ['a group with a bidi character', `g${String.fromCharCode(0x202e)}y`],
    ['a group with a space', 'g h'],
    ['a group with a line break', 'g\nh'],
    ['a group of 129 characters', 'g'.repeat(129)],
  ] as const) {
    test(`${what} is used, and the ledger is unchanged`, async () => {
      const w = world();
      mkdirSync(w.state);
      const text = `${PROJECT} 7ZZZZZZZZZZZZZZZZZZZZZZZZZ C9\n`;
      writeFileSync(w.ledger, text);
      put(w, await approvalOf());
      expect(await run(w, fake({ group: () => group }))).toEqual({ lines: [`refused ${ID_A}: used`], code: 1 });
      expect(readFileSync(w.ledger, 'utf8')).toBe(text);
    });
  }

  test('a group of 128 allowed characters is written', async () => {
    const w = world();
    put(w, await approvalOf());
    const group = 'a.B_#-'.repeat(21) + 'ab';
    expect(group.length).toBe(128);
    expect(await run(w, fake({ group: () => group }))).toEqual({ lines: [`approved ${group}: ${TEXT.join(' / ')} (signed ${FROM})`], code: 0 });
    expect(readFileSync(w.ledger, 'utf8')).toBe(`${PROJECT} ${ID_A} ${group}\n`);
  });
});

describe('one file that throws does not lose the others', () => {
  test('a shallow repository: one line for the whole run says what to do, and nothing is recorded', async () => {
    const w = world();
    put(w, await approvalOf());
    put(w, await approvalOf({ id: ID_B, params: paramsOf('B2') }));
    const f = fake();
    const heavyPins = async (): Promise<never> => {
      f.calls.push('pins');
      throw Object.assign(new Error('made up'), { name: 'ShallowRepository' });
    };
    const out = await runHeavy({ ...adapterOf(f), heavyPins, project: PROJECT, repo: '/made/up/repo', spool: w.spool, now: new Date(NOW), nowGiven: false });
    expect(out).toEqual({ lines: ['refused all: the repository is shallow, run git fetch --unshallow'], code: 1 });
    expect(f.calls.filter((c) => c === 'pins')).toHaveLength(1);
    expect(existsSync(w.ledger)).toBe(false);
    expect(existsSync(join(w.spool, 'heavy.lock'))).toBe(false);
  });
  test('a throw while handling the second file: the first line stays, the second is failed, code 1', async () => {
    const w = world();
    put(w, await approvalOf({ id: ID_A }));
    put(w, await approvalOf({ id: ID_B, params: paramsOf('C2', '1') }));
    const f = fake();
    const a = adapterOf(f);
    let n = 0;
    const heavyPins = async (repo: string, from: string) => {
      if (++n === 2) throw new Error('boom');
      return a.heavyPins(repo, from);
    };
    const out = await runHeavy({ ...a, heavyPins, project: PROJECT, repo: '/made/up/repo', spool: w.spool, now: new Date(NOW), nowGiven: false });
    expect(out).toEqual({ lines: [LINE, `refused ${ID_B}: failed`], code: 1 });
    expect(readFileSync(w.ledger, 'utf8')).toBe(`${PROJECT} ${ID_A} B1\n`);
  });
});

describe('a signature that is valid but not strict DER', () => {
  test('an extra leading zero on r gives signature', async () => {
    const w = world();
    const a = await approvalOf();
    const der = Buffer.from(a['signature'] as string, 'base64url');
    // 30 len 02 rlen r 02 slen s  ->  the same r with one more leading zero byte
    expect(der[0]).toBe(0x30);
    expect(der[2]).toBe(0x02);
    const rlen = der[3]!;
    const rest = der.subarray(4 + rlen);
    const padded = Buffer.concat([Buffer.from([0x30, der[1]! + 1, 0x02, rlen + 1, 0x00]), der.subarray(4, 4 + rlen), rest]);
    put(w, { ...a, signature: padded.toString('base64url') });
    expect(await run(w)).toEqual({ lines: [`refused ${ID_A}: signature`], code: 1 });
    expect(existsSync(w.ledger)).toBe(false);
  });
});

describe('a ledger over 1 MiB', () => {
  test('gives refused all: ledger even when every line is good', async () => {
    const w = world();
    mkdirSync(w.state);
    const line = `${PROJECT} 7ZZZZZZZZZZZZZZZZZZZZZZZZZ C9\n`;
    writeFileSync(w.ledger, line.repeat(Math.ceil((1_048_576 + 1) / line.length)));
    expect(statSync(w.ledger).size).toBeGreaterThan(1_048_576);
    put(w, await approvalOf());
    expect(await run(w)).toEqual({ lines: ['refused all: ledger'], code: 1 });
  });
});

describe('the run lock', () => {
  const LOCK_LINE = 'another wideawake heavy run holds the lock; a lock left by a crash is removed by hand by the lead';

  test('a lock already there gives only that line, code 1, and reads and writes nothing', async () => {
    const w = world();
    mkdirSync(join(w.spool, 'heavy.lock'));
    put(w, await approvalOf());
    const f = fake();
    expect(await run(w, f)).toEqual({ lines: [LOCK_LINE], code: 1 });
    expect(f.calls).toEqual(['on']);
    expect(existsSync(w.state)).toBe(false);
    expect(statSync(join(w.spool, 'heavy.lock')).isDirectory()).toBe(true);
  });

  test('the lock line is marked under --now like every line', async () => {
    const w = world();
    mkdirSync(join(w.spool, 'heavy.lock'));
    expect(await run(w, fake(), { nowGiven: true })).toEqual({ lines: [`clock ${new Date(NOW).toISOString()} from --now`, `test-clock: ${LOCK_LINE}`], code: 1 });
  });

  test('a ledger that would be refused is not read while the lock is held by another', async () => {
    const w = world();
    mkdirSync(join(w.spool, 'heavy.lock'));
    mkdirSync(w.ledger, { recursive: true });
    expect(await run(w)).toEqual({ lines: [LOCK_LINE], code: 1 });
  });

  test('after a normal run the lock is gone, and a second run takes it again', async () => {
    const w = world();
    put(w, await approvalOf());
    await run(w);
    expect(existsSync(join(w.spool, 'heavy.lock'))).toBe(false);
    expect(await run(w)).toEqual({ lines: [`already ${ID_A}`], code: 0 });
    expect(existsSync(join(w.spool, 'heavy.lock'))).toBe(false);
  });

  test('after a --now run the lock is gone', async () => {
    const w = world();
    put(w, await approvalOf());
    await run(w, fake(), { nowGiven: true });
    expect(existsSync(join(w.spool, 'heavy.lock'))).toBe(false);
  });

  test('after a run where a file throws, and after one that throws out, the lock is gone', async () => {
    const w = world();
    put(w, await approvalOf());
    const a = adapterOf(fake());
    const heavyPins = async (): Promise<never> => {
      throw new Error('boom');
    };
    expect(await runHeavy({ ...a, heavyPins, project: PROJECT, repo: '/made/up/repo', spool: w.spool, now: new Date(NOW), nowGiven: false })).toEqual({ lines: [`refused ${ID_A}: failed`], code: 1 });
    expect(existsSync(join(w.spool, 'heavy.lock'))).toBe(false);
    rmSync(w.dir, { recursive: true });
    writeFileSync(w.dir, 'not a folder');
    await expect(run(w)).rejects.toThrow();
    expect(existsSync(join(w.spool, 'heavy.lock'))).toBe(false);
  });

  test('heavy off makes no lock', async () => {
    const w = world();
    expect(await run(w, fake({ on: false }))).toEqual({ lines: ['refused all: heavy-off'], code: 1 });
    expect(existsSync(join(w.spool, 'heavy.lock'))).toBe(false);
  });
});

describe('the state folder and what is opened', () => {
  test('a link in place of the state folder gives refused all: ledger, even with a good ledger behind it', async () => {
    const w = world();
    const real = join(w.base, 'elsewhere');
    mkdirSync(real);
    writeFileSync(join(real, 'heavy-ledger'), `${PROJECT} 7ZZZZZZZZZZZZZZZZZZZZZZZZZ C9\n`);
    symlinkSync(real, w.state);
    put(w, await approvalOf());
    expect(await run(w)).toEqual({ lines: ['refused all: ledger'], code: 1 });
    expect(readFileSync(join(real, 'heavy-ledger'), 'utf8')).toBe(`${PROJECT} 7ZZZZZZZZZZZZZZZZZZZZZZZZZ C9\n`);
  });

  test('a file in place of the state folder gives refused all: ledger', async () => {
    const w = world();
    writeFileSync(w.state, 'x');
    put(w, await approvalOf());
    expect(await run(w)).toEqual({ lines: ['refused all: ledger'], code: 1 });
  });

  test('a fifo at the ledger path ends at once with refused all: ledger', async () => {
    const w = world();
    mkdirSync(w.state);
    execFileSync('/usr/bin/mkfifo', [w.ledger]);
    put(w, await approvalOf());
    expect(await run(w)).toEqual({ lines: ['refused all: ledger'], code: 1 });
  });

  test('a fifo as a spool file ends at once with shape, and the next file is still handled', async () => {
    const w = world();
    execFileSync('/usr/bin/mkfifo', [join(w.dir, `${ID_A}.json`)]);
    put(w, await approvalOf({ id: ID_B }));
    expect(await run(w)).toEqual({ lines: [`refused ${ID_A}.json: shape`, `approved B1: ${TEXT.join(' / ')} (signed ${FROM})`], code: 1 });
  });
});
