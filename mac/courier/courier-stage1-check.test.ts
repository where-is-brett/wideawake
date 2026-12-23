import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ANSWER_ID_RE, ANSWER_KINDS, CHOICES, COMMIT40_RE, HEX64_RE, RECEIPT_REASON_RE, RECEIPT_STATES } from '../../format/contract.js';
import { exampleDisplay } from '../../format/example-display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { answer, body, offSession, onSession, sessionId } from './answers-body.ts';
import { fakeBin, runZsh, testCopy } from './harness.ts';
import { realisticDisplay } from './realistic-display.ts';

// The courier's check, taken to version 2, the waiting reply, the pending key and the answer receipts.
// Its own copy of the small verdict helper: nothing is imported from an approved test file.

const script = join(import.meta.dirname, 'courier');
const dir = mkdtempSync(join(tmpdir(), 'wideawake-courier-stage1-check-'));
const home = join(dir, 'home');
mkdirSync(home);
// The shipped clock is the default. Only the tests that must reach the node budget or 20 answers whatever the load use the lifted copy.
const shipped = testCopy(script, join(dir, 'bin'));
const lifted = testCopy(script, join(dir, 'lifted'), 'lifted');
const fakes = fakeBin(dir, {});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const quiet = process.env.WIDEAWAKE_QUIET === '1';

let counter = 0;
function put(content: unknown, raw = false): string {
  const file = join(dir, `f${counter++}.json`);
  writeFileSync(file, raw ? (content as string) : JSON.stringify(content));
  return file;
}
function check(kind: string, file: string, copy = shipped, timeout?: number) {
  return runZsh(copy, ['--check', file, '--kind', kind], { path: fakes, home, cwd: dir, timeout });
}
const verdict = (kind: string, content: unknown, raw = false, copy = shipped, timeout?: number) => {
  const r = check(kind, put(content, raw), copy, timeout);
  return `${r.code} ${r.out.trimEnd()}`;
};
const v2 = () => structuredClone(exampleDisplayV2);

describe('the open by', { timeout: 120_000 }, () => {
  it('the v2-check item, whose by is check, is ok: the courier holds no list of kinds', () => {
    const d = v2();
    const item = d.items.find((i) => i.id === 'v2-check')!;
    expect(item.fields.find((f) => f.name === 'by')!.text).toBe('check');
    expect(verdict('display', d)).toBe('0 ok');
  });
});

describe('takes version 2', { timeout: 120_000 }, () => {
  it('the version-2 example is ok', () => {
    expect(verdict('display', v2())).toBe('0 ok');
  });
  it('an email in an option is refused at its place', () => {
    const d = v2();
    d.items[0]!.fields[3]!.text = 'x@example.test';
    expect(verdict('display', d)).toBe('1 refused items[0].fields[3].text email');
  });
  it('version 3 is refused', () => {
    expect(verdict('display', { ...v2(), format: 3 })).toBe('1 refused format shape');
  });
  it('a version 1 display is still ok', () => {
    expect(verdict('display', structuredClone(exampleDisplay))).toBe('0 ok');
  });
});

describe('the helper keeps its default', { timeout: 120_000 }, () => {
  it('realisticDisplay(27) equals realisticDisplay(27, 1) byte for byte (a pin)', () => {
    expect(JSON.stringify(realisticDisplay(27))).toBe(JSON.stringify(realisticDisplay(27, 1)));
    expect(realisticDisplay(27).format).toBe(1);
  });
  it('the version-1 output is the helper\'s output before the version argument existed (fixed hashes of that output)', () => {
    const sha = (n: number) => createHash('sha256').update(JSON.stringify(realisticDisplay(n))).digest('hex');
    expect(sha(3)).toBe('54f15c047104f0f789476bc427c32c5d5f33073beca099468f8abfa01b8812c1');
    expect(sha(27)).toBe('caa93ed91637dfd13773c2cf3f882c661540a4e0b9bfd45fb970766d16009703');
  });
  it('at version 2 the fields are the version-2 list and the format is 2', () => {
    const d = realisticDisplay(3, 2);
    expect(d.format).toBe(2);
    for (const item of d.items) {
      expect(item.fields.map((f) => f.name)).toEqual(['question', 'proposal', 'option', 'option', 'option', 'why', 'otherwise', 'meanwhile', 'context', 'purpose', 'asked', 'by']);
    }
  });
});

describe('a realistic version-2 display', { timeout: 120_000 }, () => {
  it('60 items', () => {
    const d = realisticDisplay(60, 2);
    expect(d.format).toBe(2);
    const t0 = Date.now();
    // Outside WIDEAWAKE_QUIET=1 the clock is lifted (the shipped clock under the suite's load is 2a's S9); under it, the shipped clock.
    // The lifted clock is 600 s, so the run itself is given 600 s and the case a minute more.
    const v = verdict('display', d, false, quiet ? shipped : lifted, 600_000);
    const seconds = (Date.now() - t0) / 1000;
    console.log(`60 items at version 2 (${quiet ? 'shipped clock, quiet' : 'lifted clock'}): ${seconds.toFixed(1)} s`);
    expect(v).toBe('0 ok');
    // The bound under WIDEAWAKE_QUIET=1 is open until the coordinator brings the quiet-machine numbers; for now the time is printed only.
  }, 660_000);
});

describe('the node budget at version 2', { timeout: 120_000 }, () => {
  it('120 items (about 5,700 nodes) are refused too-large, with the clock lifted', () => {
    // The lifted clock is 600 s, so the run itself is given 600 s and the case a minute more.
    const v = verdict('display', realisticDisplay(120, 2), false, lifted, 600_000);
    expect(v).toMatch(/^1 refused (items\[\d+\]|items|decided|usage|groups)[A-Za-z0-9.[\]]* too-large$/);
  }, 660_000);
});

describe('waiting', { timeout: 120_000 }, () => {
  it.each([
    ['{"messages":0}', '0 ok'],
    ['{"messages":2,"answers":3,"pendingKey":1}', '0 ok'],
    ['{"messages":0,"answers":123456789,"pendingKey":0}', '0 ok'],
    ['{"messages":0,"answers":0}', '1 refused waiting shape'],
    ['{"messages":0,"answers":0,"pendingKey":2}', '1 refused pendingKey shape'],
    ['{"messages":0,"answers":-1,"pendingKey":0}', '1 refused answers shape'],
    ['{"messages":0,"answers":"1","pendingKey":0}', '1 refused answers shape'],
    ['{"messages":0,"answers":1.5,"pendingKey":0}', '1 refused answers shape'],
    ['{"messages":-1}', '1 refused messages shape'],
    ['{"messages":"1"}', '1 refused messages shape'],
    ['{"messages":true}', '1 refused messages shape'],
    ['{"messages":"1","answers":0,"pendingKey":0}', '1 refused messages shape'],
    ['{"messages":0,"answers":0,"pendingKey":"1"}', '1 refused pendingKey shape'],
    ['{"messages":0,"answers":0,"pendingKey":true}', '1 refused pendingKey shape'],
    ['{"messages":0,"answers":0,"pendingKey":null}', '1 refused pendingKey shape'],
    ['{"answers":0,"pendingKey":0}', '1 refused waiting shape'],
    ['{"messages":0,"answers":0,"pendingKey":0,"extra":1}', '1 refused waiting shape'],
  ])('%s', (body, want) => {
    expect(verdict('waiting', body, true)).toBe(want);
  });
});

// A real P-256 key, made for this run: its 91-byte SubjectPublicKeyInfo, with the point's first byte at offset 26.
const SPKI_BYTES = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' });
const spkiWith = (at: number, value: number) => {
  const b = Buffer.from(SPKI_BYTES);
  b[at] = value;
  return b.toString('base64url');
};
const SPKI = SPKI_BYTES.toString('base64url');
const FP = 'abcdefghij234567abcd';
const AT = '2026-12-03T10:00:00.123Z';
const pending = (over: Record<string, unknown> = {}) => ({ spki: SPKI, fingerprint: FP, at: AT, ...over });

describe('pending', { timeout: 120_000 }, () => {
  it('a good body is ok', () => {
    expect(verdict('pending', pending())).toBe('0 ok');
  });
  it.each([
    ['spki of 121 characters, the header right', { spki: SPKI.slice(0, 121) }, '1 refused spki shape'],
    ['spki of 123 characters, the header right', { spki: `${SPKI}A` }, '1 refused spki shape'],
    ['spki of 122 characters ending in =, the header right', { spki: `${SPKI.slice(0, 121)}=` }, '1 refused spki shape'],
    ['spki of 123 characters ending in =, the header right', { spki: `${SPKI}=` }, '1 refused spki shape'],
    ['spki of 122 characters ending in +, the header right', { spki: `${SPKI.slice(0, 121)}+` }, '1 refused spki shape'],
    ['spki of 122 characters ending in /, the header right', { spki: `${SPKI.slice(0, 121)}/` }, '1 refused spki shape'],
    ['spki with = in its middle, the header right', { spki: `${SPKI.slice(0, 100)}=${SPKI.slice(101)}` }, '1 refused spki shape'],
    ['spki with + in its middle, the header right', { spki: `${SPKI.slice(0, 100)}+${SPKI.slice(101)}` }, '1 refused spki shape'],
    ['spki with / in its middle, the header right', { spki: `${SPKI.slice(0, 100)}/${SPKI.slice(101)}` }, '1 refused spki shape'],
    ['spki with a space in its middle, the header right', { spki: `${SPKI.slice(0, 100)} ${SPKI.slice(101)}` }, '1 refused spki shape'],
    ['spki of 121 all-A characters', { spki: 'A'.repeat(121) }, '1 refused spki shape'],
    ['spki of 123 all-A characters', { spki: 'A'.repeat(123) }, '1 refused spki shape'],
    ['spki not a string', { spki: 7 }, '1 refused spki shape'],
    ['fingerprint in uppercase', { fingerprint: 'ABCDEFGHIJ234567ABCD' }, '1 refused fingerprint shape'],
    ['at yesterday', { at: 'yesterday' }, '1 refused at shape'],
    ['an extra key', { extra: 'x' }, '1 refused pending shape'],
  ])('%s is refused at its key path', (_name, over, want) => {
    expect(verdict('pending', pending(over))).toBe(want);
  });
  it('the key made for the run is a 122-character uncompressed P-256 key', () => {
    expect(SPKI).toHaveLength(122);
    expect(SPKI_BYTES[26]).toBe(0x04);
    expect(SPKI.startsWith('MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE')).toBe(true);
  });
  it.each([
    ['a compressed point (02)', spkiWith(26, 0x02)],
    ['a compressed point (03)', spkiWith(26, 0x03)],
    ['a hybrid point (06)', spkiWith(26, 0x06)],
    ['a hybrid point (07)', spkiWith(26, 0x07)],
    ['an altered header', spkiWith(5, SPKI_BYTES[5]! ^ 0x01)],
    ['an altered last header byte', spkiWith(25, SPKI_BYTES[25]! ^ 0x01)],
    ['all A', 'A'.repeat(122)],
  ])('spki of %s is refused at its key path', (_name, spki) => {
    expect(spki).toHaveLength(122);
    expect(verdict('pending', pending({ spki }))).toBe('1 refused spki shape');
  });
  // 91 bytes leave four zero bits in the last character: only A, Q, g and w are canonical.
  it.each(['A', 'Q', 'g', 'w'])('a real key whose last character is the canonical %s is ok', (c) => {
    expect(verdict('pending', pending({ spki: `${SPKI.slice(0, 121)}${c}` }))).toBe('0 ok');
  });
  it.each(['B', 'C', 'P', 'R', 'h', 'x', 'Z', '9', '-', '_'])('a real key whose last character is the non-canonical %s is refused', (c) => {
    expect(verdict('pending', pending({ spki: `${SPKI.slice(0, 121)}${c}` }))).toBe('1 refused spki shape');
  });
  it('a missing key is refused', () => {
    const { at: _at, ...rest } = pending();
    expect(verdict('pending', rest)).toBe('1 refused pending shape');
  });
});

const ID = '0123456789ABCDEFGHJKMNPQRS';
const MSG = '0123abcd-4567-89ab-cdef-0123456789ab';
const receipt = (over: Record<string, unknown> = {}) => ({ id: ID, state: 'picked-up', commit: null, reason: null, ...over });
const outcome = (...r: Record<string, unknown>[]) => ({ receipts: r });

describe('outcome', { timeout: 120_000 }, () => {
  it.each([
    ['picked-up with nulls', outcome(receipt())],
    ['landed with 40 hex', outcome(receipt({ state: 'landed', commit: 'd'.repeat(40) }))],
    ['not-recorded with behind', outcome(receipt({ state: 'not-recorded', reason: 'behind' }))],
    ['not-recorded with some-new-reason (any reason of the shape)', outcome(receipt({ state: 'not-recorded', reason: 'some-new-reason' }))],
    ['not-recorded with a reason of 32 characters', outcome(receipt({ state: 'not-recorded', reason: 'a'.repeat(32) }))],
    ['50 receipts', outcome(...Array.from({ length: 50 }, () => receipt()))],
  ])('%s is ok', (_name, body) => {
    expect(verdict('outcome', body)).toBe('0 ok');
  });

  it.each([
    ['landed with commit null', outcome(receipt({ state: 'landed' })), '1 refused receipts[0].commit shape'],
    ['landed with a short commit', outcome(receipt({ state: 'landed', commit: 'd'.repeat(39) })), '1 refused receipts[0].commit shape'],
    ['picked-up with a reason', outcome(receipt({ reason: 'behind' })), '1 refused receipts[0].reason shape'],
    ['picked-up with a commit', outcome(receipt({ commit: 'd'.repeat(40) })), '1 refused receipts[0].commit shape'],
    ['landed with a reason', outcome(receipt({ state: 'landed', commit: 'd'.repeat(40), reason: 'behind' })), '1 refused receipts[0].reason shape'],
    ['not-recorded with a commit', outcome(receipt({ state: 'not-recorded', commit: 'd'.repeat(40), reason: 'behind' })), '1 refused receipts[0].commit shape'],
    ['not-recorded with no reason', outcome(receipt({ state: 'not-recorded' })), '1 refused receipts[0].reason shape'],
    ['not-recorded with reason Too_Old', outcome(receipt({ state: 'not-recorded', reason: 'Too_Old' })), '1 refused receipts[0].reason shape'],
    ['not-recorded with a reason of 33 characters', outcome(receipt({ state: 'not-recorded', reason: 'a'.repeat(33) })), '1 refused receipts[0].reason shape'],
    ['0 receipts', outcome(), '1 refused receipts shape'],
    ['51 receipts', outcome(...Array.from({ length: 51 }, () => receipt())), '1 refused receipts shape'],
    ['a state done', outcome(receipt({ state: 'done' })), '1 refused receipts[0].state shape'],
    ['an id that is a message id', outcome(receipt({ id: MSG })), '1 refused receipts[0].id shape'],
    ['an extra key in a receipt', outcome({ ...receipt(), extra: 1 }), '1 refused receipts[0] shape'],
    ['an extra key at the root', { ...outcome(receipt()), extra: 1 }, '1 refused outcome shape'],
  ])('%s is refused', (_name, body, want) => {
    expect(verdict('outcome', body)).toBe(want);
  });

  it('the second receipt is named by its place', () => {
    expect(verdict('outcome', outcome(receipt(), receipt({ id: 'short' })))).toBe('1 refused receipts[1].id shape');
  });
});

describe('the shapes are the contract\'s', { timeout: 120_000 }, () => {
  const FINGERPRINT_RE = /^[a-z2-7]{20}$/; // the overview's literal (piece 3's)
  const wrapper = join(dir, 'shapes.zsh');
  writeFileSync(wrapper, `source '${shipped}'\nsetopt extendedglob\nshape_ok "$@"\n`);
  const courierSays = (kind: string, value: string) => runZsh(wrapper, [kind, value], { path: fakes, home, cwd: dir }).code === 0;

  const crockford = '0123456789ABCDEFGHJKMNPQRS';
  const h40 = 'abcdef0123456789abcdef0123456789abcdef01';
  const h64 = `${h40}${h40.slice(0, 24)}`;
  const tables: [string, RegExp, string[]][] = [
    ['answerid', ANSWER_ID_RE, [crockford, 'TVWXYZ0123456789ABCDEFGHJK', crockford.slice(1), `${crockford}0`, crockford.toLowerCase(), `I${crockford.slice(1)}`, `L${crockford.slice(1)}`, `O${crockford.slice(1)}`, `U${crockford.slice(1)}`, `${crockford.slice(0, 25)}\n`, `${crockford.slice(0, 25)}=`, '', MSG, `${crockford.slice(0, 25)}１`]],
    ['commit40', COMMIT40_RE, [h40, '0'.repeat(40), h40.slice(1), `${h40}a`, h40.toUpperCase(), `${h40.slice(0, 39)}g`, `${h40.slice(0, 39)}\n`, '', h40.slice(0, 7)]],
    ['hex64', HEX64_RE, [h64, 'f'.repeat(64), h64.slice(1), `${h64}0`, h64.toUpperCase(), `${h64.slice(0, 63)}z`, `${h64.slice(0, 63)}\n`, '', h40]],
    ['reason', RECEIPT_REASON_RE, ['behind', 'a', 'a-b', '-', 'a'.repeat(32), 'a'.repeat(33), '', 'Too_Old', 'too_old', 'too old', 'abc1', 'abc\n', 'ABC', 'café']],
    ['fingerprint', FINGERPRINT_RE, [FP, 'a'.repeat(20), '2'.repeat(20), '7'.repeat(20), '1'.repeat(20), '8'.repeat(20), '0'.repeat(20), FP.slice(1), `${FP}a`, FP.toUpperCase(), `${FP.slice(0, 19)}\n`, `${FP.slice(0, 19)}-`, '']],
  ];
  for (const [kind, re, values] of tables) {
    it(`${kind} passes and fails as the contract's test does`, () => {
      for (const v of values) expect([kind, JSON.stringify(v), courierSays(kind, v)]).toEqual([kind, JSON.stringify(v), re.test(v)]);
    });
  }

  it('the receipt states are the contract\'s, through an outcome body', () => {
    for (const state of [...RECEIPT_STATES, 'done', 'Landed', 'picked_up', '']) {
      const commit = state === 'landed' ? 'd'.repeat(40) : null;
      const reason = state === 'not-recorded' ? 'behind' : null;
      const ok = verdict('outcome', outcome(receipt({ state, commit, reason }))) === '0 ok';
      expect([state, ok]).toEqual([state, (RECEIPT_STATES as readonly string[]).includes(state)]);
    }
  });
});

describe('an unknown kind', { timeout: 120_000 }, () => {
  it('still prints nothing and exits 2', () => {
    expect(check('verifier', put({}))).toMatchObject({ code: 2, out: '' });
  });
});

// A program that sleeps before it runs the real plutil, so the clock passes a 1-second stop.
const sleepy = (seconds: number) => {
  const bin = fakeBin(join(dir, `sleepy-${counter++}`), { plutil: `#!/bin/sh\nsleep ${seconds}\nexec /usr/bin/plutil "$@"\n` });
  const copy = testCopy(script, join(dir, `short-${counter++}`), { display: 1, body: 1 });
  return (kind: string, content: unknown) => {
    const r = runZsh(copy, ['--check', put(content), '--kind', kind], { path: bin, home, cwd: dir });
    return `${r.code} ${r.out.trimEnd()}`;
  };
};

describe('late, from the clock checks in the three runs', { timeout: 120_000 }, () => {
  it('waiting is refused late, in the new shape and the old', () => {
    const slow = sleepy(1.2);
    expect(slow('waiting', { messages: 0, answers: 0, pendingKey: 0 })).toBe('1 refused waiting late');
    expect(slow('waiting', { messages: 0 })).toBe('1 refused messages late');
  });
  it('pending is refused late on its root refusal too', () => {
    const slow = sleepy(1.2);
    expect(slow('pending', pending({ extra: 'x' }))).toBe('1 refused pending late');
    expect(slow('pending', pending())).toMatch(/^1 refused (spki|fingerprint|at) late$/);
  });
  it('outcome is refused late on its root refusal, and a slow body is refused late somewhere in its receipts', () => {
    const slow = sleepy(1.2);
    expect(slow('outcome', { ...outcome(receipt()), extra: 1 })).toBe('1 refused outcome late');
    expect(slow('outcome', outcome(receipt()))).toMatch(/^1 refused receipts\[0\]\.?[a-z]* late$/);
    expect(sleepy(0.2)('outcome', outcome(...Array.from({ length: 50 }, () => receipt())))).toMatch(/^1 refused receipts\[\d+\][a-z.]* late$/);
  });
  it('outcome: a loop, not its root, past the stop is refused late on the loop\'s own key path (the head of the second receipt)', () => {
    // Only the read of the first receipt's reason is slow; the root and the first receipt's other reads are not.
    // The stop passes in that last read of the first pass, so the head of the second pass is the first clock test after it.
    const bin = fakeBin(join(dir, `slow-reason-${counter++}`), { plutil: `#!/bin/sh\ncase "$*" in\n  *"-type receipts.0.reason"*) sleep 4.5 ;;\nesac\nexec /usr/bin/plutil "$@"\n` });
    const copy = testCopy(script, join(dir, `short-${counter++}`), { display: 4, body: 4 });
    const r = runZsh(copy, ['--check', put(outcome(receipt(), receipt())), '--kind', 'outcome'], { path: bin, home, cwd: dir });
    expect(`${r.code} ${r.out.trimEnd()}`).toBe('1 refused receipts[1] late');
  });
});

describe('the size limits', { timeout: 120_000 }, () => {
  const padded = (body: string, total: number) => body + ' '.repeat(total - Buffer.byteLength(body));
  const waitingBody = '{"messages":0}';
  const pendingBody = JSON.stringify(pending());
  const outcomeBody = JSON.stringify(outcome(receipt()));
  it.each([
    ['waiting', waitingBody, 4096],
    ['pending', pendingBody, 4096],
    ['outcome', outcomeBody, 16384],
  ])('%s: a body at the limit passes, one byte over is refused size', (kind, body, limit) => {
    expect(verdict(kind, padded(body, limit), true)).toBe('0 ok');
    expect(verdict(kind, padded(body, limit + 1), true)).toBe(`1 refused ${kind} size`);
  });
});

describe('the values left by check_waiting', { timeout: 120_000 }, () => {
  const wrapper = join(dir, 'waiting.zsh');
  writeFileSync(wrapper, `source '${shipped}'\nif check_waiting "$1"; then rc=0; else rc=1; fi\nprint -r -- "$rc $W_NEW $W_MESSAGES $W_ANSWERS $W_PENDING"\n`);
  const values = (body: unknown) => runZsh(wrapper, [put(body)], { path: fakes, home, cwd: dir }).out.trimEnd();
  it('Part A\'s reply gives new 0 and the count, the others 0', () => {
    expect(values({ messages: 4 })).toBe('0 0 4 0 0');
  });
  it('the new reply gives new 1, the messages, the answers and the pending key, each its own', () => {
    expect(values({ messages: 4, answers: 7, pendingKey: 0 })).toBe('0 1 4 7 0');
    expect(values({ messages: 4, answers: 0, pendingKey: 1 })).toBe('0 1 4 0 1');
    expect(values({ messages: 0, answers: 9, pendingKey: 1 })).toBe('0 1 0 9 1');
  });
  it('a refused reply leaves all four at 0', () => {
    expect(values({ messages: 4, answers: 7, pendingKey: 2 })).toBe('1 0 0 0 0');
  });
});

// ---- an answers body, with its sessions ----

const one = (over: Record<string, unknown> = {}) => body([{ ...answer(0, 0, 'confirmed'), ...over }], [onSession(0)]);
const oneSession = (over: Record<string, unknown>, off = false) => body([answer(0, 0, off ? 'confirmed-off' : 'confirmed')], [{ ...(off ? offSession(0) : onSession(0)), ...over }]);
const without = (o: object, key: string) => {
  const { [key]: _gone, ...rest } = o as Record<string, unknown>;
  return rest;
};

describe('the good body', { timeout: 120_000 }, () => {
  it('one on answer with its session is ok', () => {
    expect(verdict('answers', body([answer(0, 0, 'confirmed')], [onSession(0)]))).toBe('0 ok');
  });
  it('one off answer (confirmed-off) with its session is ok', () => {
    expect(verdict('answers', body([answer(0, 0, 'confirmed-off')], [offSession(0)]))).toBe('0 ok');
  });
  it('empty lists are ok', () => {
    expect(verdict('answers', body([], []))).toBe('0 ok');
  });
  // About the count, not the speed: on a busy Mac the shipped clock can stop this many reads.
  it('20 answers with 20 sessions are ok', () => {
    const n = Array.from({ length: 20 }, (_, i) => i);
    expect(verdict('answers', body(n.map((i) => answer(i, i, 'tap')), n.map((i) => onSession(i))), false, lifted)).toBe('0 ok');
  });
});

describe('O5 for sessions', { timeout: 120_000 }, () => {
  it('an answer naming a session not in the body is refused at its session', () => {
    expect(verdict('answers', body([answer(0, 5, 'tap')], [onSession(0)]))).toBe('1 refused answers[0].session shape');
  });
  it('a session named by no answer is refused at its place', () => {
    expect(verdict('answers', body([answer(0, 0, 'tap')], [onSession(0), onSession(1)]))).toBe('1 refused sessions[1] shape');
  });
  it('a session id given twice is refused at the second', () => {
    expect(verdict('answers', body([answer(0, 0, 'tap')], [onSession(0), onSession(0)]))).toBe('1 refused sessions[1].id shape');
  });
  it('an answer id given twice is refused at the second', () => {
    expect(verdict('answers', body([answer(0, 0, 'tap'), answer(0, 0, 'tap')], [onSession(0)]))).toBe('1 refused answers[1].id shape');
  });
  it.each(['A', 'C', 'Z', 'a', '_', '-', '0'])('a public key beginning %s (not an uncompressed point) is refused', (c) => {
    expect(verdict('answers', oneSession({ publicKey: c + 'A'.repeat(86) }))).toBe('1 refused sessions[0].publicKey shape');
  });
  it.each(['A', 'C', 'Z', 'a', '_', '-', '0'])('a device key beginning %s is refused', (c) => {
    expect(verdict('answers', oneSession({ deviceKey: c + 'A'.repeat(86) }, true))).toBe('1 refused sessions[0].deviceKey shape');
  });
  it('a public key and a device key beginning B are ok', () => {
    expect(verdict('answers', oneSession({ publicKey: 'B' + 'A'.repeat(86), deviceKey: 'B' + 'A'.repeat(86) }, true))).toBe('0 ok');
  });
  it('three answers naming one shared session are ok', () => {
    expect(verdict('answers', body([answer(0, 0, 'tap'), answer(1, 0, 'confirmed'), answer(2, 0, 'tap')], [onSession(0)]))).toBe('0 ok');
  });
});

describe('sessions by mode', { timeout: 120_000 }, () => {
  it('an on session with until - is refused', () => {
    expect(verdict('answers', oneSession({ until: '-' }))).toBe('1 refused sessions[0].until shape');
  });
  it('an off session with a time for until is refused', () => {
    expect(verdict('answers', oneSession({ until: '2026-12-03T11:00:00Z' }, true))).toBe('1 refused sessions[0].until shape');
  });
  it('an on session with a deviceKey is refused', () => {
    expect(verdict('answers', oneSession({ deviceKey: 'B' + 'A'.repeat(86) }))).toBe('1 refused sessions[0].deviceKey shape');
  });
  it('an on session with a deviceSignature, a switch or a switchFrom is refused at that key', () => {
    expect(verdict('answers', oneSession({ deviceSignature: 'A'.repeat(86) }))).toBe('1 refused sessions[0].deviceSignature shape');
    expect(verdict('answers', oneSession({ switch: sessionId(3) }))).toBe('1 refused sessions[0].switch shape');
    expect(verdict('answers', oneSession({ switchFrom: '2026-12-03T09:00:00Z' }))).toBe('1 refused sessions[0].switchFrom shape');
  });
  it('an off session with deviceSignature null is refused', () => {
    expect(verdict('answers', oneSession({ deviceSignature: null }, true))).toBe('1 refused sessions[0].deviceSignature shape');
  });
  it('an off session with switchFrom null is refused', () => {
    expect(verdict('answers', oneSession({ switchFrom: null }, true))).toBe('1 refused sessions[0].switchFrom shape');
  });
  it('an off session with deviceKey null or switch null is refused', () => {
    expect(verdict('answers', oneSession({ deviceKey: null }, true))).toBe('1 refused sessions[0].deviceKey shape');
    expect(verdict('answers', oneSession({ switch: null }, true))).toBe('1 refused sessions[0].switch shape');
  });
  it('mode maybe is refused', () => {
    expect(verdict('answers', oneSession({ mode: 'maybe' }))).toBe('1 refused sessions[0].mode shape');
  });
  const sessionKeys = ['id', 'mode', 'key', 'publicKey', 'from', 'until', 'authenticatorData', 'clientDataJSON', 'signature', 'deviceKey', 'deviceSignature', 'switch', 'switchFrom'];
  it.each(sessionKeys)('a session missing %s is refused as a whole', (key) => {
    expect(verdict('answers', body([answer(0, 0, 'tap')], [without(onSession(0), key)]))).toBe('1 refused sessions[0] shape');
    expect(verdict('answers', body([answer(0, 0, 'tap-off')], [without(offSession(0), key)]))).toBe('1 refused sessions[0] shape');
  });
  it('a session with an extra key is refused as a whole', () => {
    expect(verdict('answers', oneSession({ hashes: [] }))).toBe('1 refused sessions[0] shape');
  });
});

describe('kinds by mode', { timeout: 120_000 }, () => {
  it('tap naming an off session is refused', () => {
    expect(verdict('answers', body([answer(0, 0, 'tap')], [offSession(0)]))).toBe('1 refused answers[0].kind shape');
  });
  it('tap-off naming an on session is refused', () => {
    expect(verdict('answers', body([answer(0, 0, 'tap-off')], [onSession(0)]))).toBe('1 refused answers[0].kind shape');
  });
  it('confirmed naming an off session and confirmed-off naming an on session are refused', () => {
    expect(verdict('answers', body([answer(0, 0, 'confirmed')], [offSession(0)]))).toBe('1 refused answers[0].kind shape');
    expect(verdict('answers', body([answer(0, 0, 'confirmed-off')], [onSession(0)]))).toBe('1 refused answers[0].kind shape');
  });
  it.each([
    ['tap', false],
    ['confirmed', false],
    ['tap-off', true],
    ['confirmed-off', true],
  ] as const)('%s with a session of its own mode is ok', (kind, off) => {
    expect(verdict('answers', body([answer(0, 0, kind)], [off ? offSession(0) : onSession(0)]))).toBe('0 ok');
  });
});

describe('refused by place', { timeout: 120_000 }, () => {
  it.each([
    ['an extra key on an answer', { extra: 1 }, 'answers[0] shape'],
    ['an id in lowercase', { id: ID.toLowerCase() }, 'answers[0].id shape'],
    ['an id holding I', { id: `I${ID.slice(1)}` }, 'answers[0].id shape'],
    ['an id of 25 characters', { id: ID.slice(1) }, 'answers[0].id shape'],
    ['a kind of "tap "', { kind: 'tap ' }, 'answers[0].kind shape'],
    ['a choice other', { choice: 'other' }, 'answers[0].choice shape'],
    ['a text of nothing', { text: '' }, 'answers[0].text shape'],
    ['a text that is not a string', { text: 7 }, 'answers[0].text shape'],
    ['a text of 8,001 characters', { text: 'x'.repeat(8001) }, 'answers[0].text too-long'],
    ['a day of 2026-1-02', { day: '2026-1-02' }, 'answers[0].day shape'],
    ['a rev of 63 hex', { rev: 'c'.repeat(63) }, 'answers[0].rev shape'],
    ['a builtFrom of 7 hex', { builtFrom: 'b'.repeat(7) }, 'answers[0].builtFrom shape'],
    ['a signature of 85 characters', { signature: 'A'.repeat(85) }, 'answers[0].signature shape'],
    ['a signature of 87 characters', { signature: 'A'.repeat(87) }, 'answers[0].signature shape'],
    ['a signature holding +', { signature: `${'A'.repeat(85)}+` }, 'answers[0].signature shape'],
    ['an item in uppercase', { item: 'V2-CONFIRM' }, 'answers[0].item shape'],
  ])('%s', (_name, over, want) => {
    expect(verdict('answers', one(over))).toBe(`1 refused ${want}`);
  });
  it('a text of 8,000 characters is ok', () => {
    expect(verdict('answers', one({ text: 'x'.repeat(8000) }))).toBe('0 ok');
  });
  it.each([
    ['a publicKey of 86 characters', { publicKey: 'B' + 'A'.repeat(85) }, 'sessions[0].publicKey shape', false],
    ['a deviceKey of 88 characters', { deviceKey: 'B' + 'A'.repeat(87) }, 'sessions[0].deviceKey shape', true],
    ['a from of 2026-12-03T10:00Z', { from: '2026-12-03T10:00Z' }, 'sessions[0].from shape', false],
    ['a from with fractions', { from: '2026-12-03T10:00:00.5Z' }, 'sessions[0].from shape', false],
    ['a key holding 1', { key: 'abcdefghij134567abcd' }, 'sessions[0].key shape', false],
    ['authenticatorData of 49 characters', { authenticatorData: 'A'.repeat(49) }, 'sessions[0].authenticatorData shape', false],
    ['authenticatorData of 1,401 characters', { authenticatorData: 'A'.repeat(1401) }, 'sessions[0].authenticatorData shape', false],
    ['clientDataJSON of nothing', { clientDataJSON: '' }, 'sessions[0].clientDataJSON shape', false],
    ['clientDataJSON of 4,001 characters', { clientDataJSON: 'A'.repeat(4001) }, 'sessions[0].clientDataJSON shape', false],
    ['clientDataJSON holding =', { clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0=' }, 'sessions[0].clientDataJSON shape', false],
    ['a signature of 97 characters', { signature: 'A'.repeat(97) }, 'sessions[0].signature shape', false],
    ['a signature of 7 characters', { signature: 'A'.repeat(7) }, 'sessions[0].signature shape', false],
    ['a deviceSignature of 85 characters', { deviceSignature: 'A'.repeat(85) }, 'sessions[0].deviceSignature shape', true],
    ['a switch of 25 characters', { switch: sessionId(0).slice(1) }, 'sessions[0].switch shape', true],
    ['a switchFrom of 2026-12-03', { switchFrom: '2026-12-03' }, 'sessions[0].switchFrom shape', true],
  ])('%s', (_name, over, want, off) => {
    expect(verdict('answers', oneSession(over, off))).toBe(`1 refused ${want}`);
  });
  it('21 answers are refused', () => {
    expect(verdict('answers', body(Array.from({ length: 21 }, (_, i) => answer(i, 0, 'tap')), [onSession(0)]))).toBe('1 refused answers shape');
  });
  it('21 sessions are refused', () => {
    expect(verdict('answers', body([answer(0, 0, 'tap')], Array.from({ length: 21 }, (_, i) => onSession(i))))).toBe('1 refused sessions shape');
  });
  it('a missing sessions is refused at the root', () => {
    expect(verdict('answers', { answers: [] })).toBe('1 refused answers shape');
  });
  it('a body still carrying signings is refused at the root', () => {
    expect(verdict('answers', { ...body([], []), signings: [] })).toBe('1 refused answers shape');
  });
  it('answers that is not an array is refused', () => {
    expect(verdict('answers', { answers: {}, sessions: [] })).toBe('1 refused answers shape');
    expect(verdict('answers', { answers: [], sessions: 'x' })).toBe('1 refused sessions shape');
  });
  const answerKeys = ['id', 'session', 'item', 'kind', 'choice', 'text', 'day', 'rev', 'builtFrom', 'signature'];
  it.each(answerKeys)('an answer missing %s is refused as a whole', (key) => {
    expect(verdict('answers', body([without(answer(0, 0, 'tap'), key)], [onSession(0)]))).toBe('1 refused answers[0] shape');
  });
  it('the second answer is named by its place', () => {
    expect(verdict('answers', body([answer(0, 0, 'tap'), { ...answer(1, 0, 'tap'), choice: 'other' }], [onSession(0)]))).toBe('1 refused answers[1].choice shape');
  });
  it('a body of more than 1,048,576 bytes is refused size', () => {
    const raw = `${JSON.stringify(body([], []))}${' '.repeat(1048577 - JSON.stringify(body([], [])).length)}`;
    expect(verdict('answers', raw, true)).toBe('1 refused answers size');
    expect(verdict('answers', raw.slice(0, 1048576), true)).toBe('0 ok');
  });
});

describe('answers are not screened', { timeout: 120_000 }, () => {
  it('a text of a phone number is ok', () => {
    expect(verdict('answers', one({ text: 'call 202 555 0143' }))).toBe('0 ok');
  });
  it('a text of an email is ok', () => {
    expect(verdict('answers', one({ text: 'ask me@example.test' }))).toBe('0 ok');
  });
});

describe('the kinds, choices and key shapes are the contract\'s', { timeout: 120_000 }, () => {
  // The overview's literals (piece 3's, not yet on main), as the overview now stands.
  const PUBLIC_KEY_RE = /^B[A-P][A-Za-z0-9_-]{85}$/;
  const RAW_SIGNATURE_RE = /^[A-Za-z0-9_-]{86}$/;
  const CERT_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
  const okv = (b: unknown) => verdict('answers', b) === '0 ok';

  it('the kinds, each through an answers body, as ANSWER_KINDS has them', () => {
    for (const kind of [...ANSWER_KINDS, 'tap ', 'Tap', 'confirm', 'tap-on', '', 'confirmed-off\n']) {
      const off = kind.endsWith('off') || kind === 'tap-off';
      const good = okv(body([{ ...answer(0, 0, 'tap'), kind }], [off ? offSession(0) : onSession(0)]));
      expect([kind, good]).toEqual([kind, (ANSWER_KINDS as readonly string[]).includes(kind)]);
    }
  });
  it('the choices, each through an answers body, as CHOICES has them', () => {
    for (const choice of [...CHOICES, 'Option', 'other', '', 'option ', 'proposed\n']) {
      expect([choice, okv(one({ choice }))]).toEqual([choice, (CHOICES as readonly string[]).includes(choice)]);
    }
  });
  it('the public key (a session\'s and a device key) passes and fails as the literal does', () => {
    const values = ['B' + 'A'.repeat(86), 'B' + 'a0_-'.repeat(21) + 'AA', 'A'.repeat(87), 'B' + 'A'.repeat(85), 'B' + 'A'.repeat(87), `B${'A'.repeat(85)}=`, `B${'A'.repeat(85)}+`, `B${'A'.repeat(85)}\n`, '', `B${'A'.repeat(85)}\u00E9`];
    for (const v of values) {
      expect([v, okv(oneSession({ publicKey: v }))]).toEqual([v, PUBLIC_KEY_RE.test(v)]);
      expect([v, okv(oneSession({ deviceKey: v }, true))]).toEqual([v, PUBLIC_KEY_RE.test(v)]);
    }
  });
  it('the raw signature (an answer\'s and a device signature) passes and fails as the literal does', () => {
    const values = ['A'.repeat(86), 'a0_-'.repeat(21) + 'AA', 'A'.repeat(85), 'A'.repeat(87), `${'A'.repeat(85)}=`, `${'A'.repeat(85)}+`, `${'A'.repeat(85)}/`, `${'A'.repeat(85)}\n`, '', `${'A'.repeat(85)}\u00E9`];
    for (const v of values) {
      expect([v, okv(one({ signature: v }))]).toEqual([v, RAW_SIGNATURE_RE.test(v)]);
      expect([v, okv(oneSession({ deviceSignature: v }, true))]).toEqual([v, RAW_SIGNATURE_RE.test(v)]);
    }
  });
  it('the certificate time (from, an off session\'s switchFrom) passes and fails as the literal does', () => {
    const values = ['2026-12-03T10:00:00Z', '2000-01-01T00:00:00Z', '2026-12-03T10:00Z', '2026-12-03T10:00:00', '2026-12-03T10:00:00.5Z', '2026-12-03T10:00:00+00:00', '2026-12-03 10:00:00Z', '2026-12-03T10:00:00z', '2026-12-3T10:00:00Z', '2026-12-03T10:00:00Z\n', '', '-', '\u0662026-12-03T10:00:00Z'];
    for (const v of values) {
      expect([v, okv(oneSession({ from: v }))]).toEqual([v, CERT_TIME_RE.test(v)]);
      expect([v, okv(oneSession({ switchFrom: v }, true))]).toEqual([v, CERT_TIME_RE.test(v)]);
    }
  });
});

describe('data, not code', { timeout: 120_000 }, () => {
  it('a text of shell syntax is ok and runs nothing', () => {
    const marker = join(dir, `marker-${counter++}`);
    const text = `$(touch ${marker}) \`touch ${marker}\` %s \${HOME} ; touch ${marker}\n$MARKER`;
    const r = check('answers', put(one({ text })));
    expect(r.out.trimEnd()).toBe('ok');
    expect(existsSync(marker)).toBe(false);
    const named = `$(touch $MARKER)\`touch $MARKER\`%s\n`;
    const r2 = runZsh(shipped, ['--check', put(one({ text: named })), '--kind', 'answers'], { path: fakes, home, cwd: dir, env: { MARKER: marker } });
    expect(r2.out.trimEnd()).toBe('ok');
    expect(existsSync(marker)).toBe(false);
  });
});

// The largest body the shapes allow: 20 confirmed-off answers, each with its own off session at its maximum, and texts of
// 7,420 characters written as six-byte JSON escapes, so the body is about a million bytes and still inside the limit.
const worstCase = () => {
  const n = Array.from({ length: 20 }, (_, i) => i);
  const sessions = n.map((i) => ({ ...offSession(i), authenticatorData: 'A'.repeat(1400), clientDataJSON: 'A'.repeat(4000), signature: 'A'.repeat(96) }));
  const answers = n.map((i) => ({ ...answer(i, i, 'confirmed-off'), text: 'Q' }));
  const escaped = '\\u00e9'.repeat(7420);
  return JSON.stringify(body(answers, sessions)).split('"text":"Q"').join(`"text":"${escaped}"`);
};

describe('the worst-case body, inside half the stop', { timeout: 120_000 }, () => {
  it('20 confirmed-off answers with 20 off sessions at their maximum, over a million bytes: ok, and under 10 seconds when quiet', () => {
    const raw = worstCase();
    const bytes = Buffer.byteLength(raw);
    expect(bytes).toBeGreaterThan(1_000_000);
    expect(bytes).toBeLessThanOrEqual(1_048_576);
    const t0 = Date.now();
    const v = verdict('answers', raw, true, quiet ? shipped : lifted);
    const seconds = (Date.now() - t0) / 1000;
    console.log(`the worst-case answers body, ${bytes} bytes (${quiet ? 'shipped clock, quiet' : 'lifted clock'}): ${seconds.toFixed(1)} s`);
    expect(v).toBe('0 ok');
    if (quiet) expect(seconds).toBeLessThan(10);
  }, 60_000);
});

describe('the clock, in an answers body', { timeout: 120_000 }, () => {
  it('with stops of 2 and a plutil that sleeps, the worst-case body is refused late within 7 seconds', () => {
    const bin = fakeBin(join(dir, `sleepy-${counter++}`), { plutil: '#!/bin/sh\nsleep 0.2\nexec /usr/bin/plutil "$@"\n' });
    const copy = testCopy(script, join(dir, `short-${counter++}`), { display: 2, body: 2 });
    const t0 = Date.now();
    const r = runZsh(copy, ['--check', put(worstCase(), true), '--kind', 'answers'], { path: bin, home, cwd: dir });
    const seconds = (Date.now() - t0) / 1000;
    expect(`${r.code} ${r.out.trimEnd()}`).toMatch(/^1 refused [A-Za-z0-9.[\]]+ late$/);
    expect(seconds).toBeLessThan(7);
  }, 60_000);
});

// One slow read: a fake plutil that sleeps past a stop of 4 seconds on exactly the call whose arguments begin with `prefix`. The stop is wide, so a loaded run still reaches the slow call before it.
// `late` then names the next key path whose clock test runs, so each clock test in check_answers is held by its own case.
const slowOn = (prefix: string, content: unknown) => {
  const bin = fakeBin(join(dir, `slow-${counter++}`), { plutil: `#!/bin/sh\ncase "$*" in\n  "${prefix}"*) sleep 4.5 ;;\nesac\nexec /usr/bin/plutil "$@"\n` });
  const copy = testCopy(script, join(dir, `short-${counter++}`), { display: 4, body: 4 });
  const r = runZsh(copy, ['--check', put(content), '--kind', 'answers'], { path: bin, home, cwd: dir });
  return `${r.code} ${r.out.trimEnd()}`;
};

describe('the clock in each read of an answers body', { timeout: 120_000 }, () => {
  const good = body([answer(0, 0, 'confirmed')], [onSession(0)]);
  it('the root: a bad root, slow to read, is refused late, not shape', () => {
    expect(slowOn('-remove answers', { ...good, signings: [] })).toBe('1 refused answers late');
  });
  it('the root: a good root, slow to read, is refused late at answers', () => {
    expect(slowOn('-remove answers', good)).toBe('1 refused answers late');
  });
  it('the answers count, slow to read, is followed by the clock test at sessions', () => {
    expect(slowOn('-extract answers raw -expect array', good)).toBe('1 refused sessions late');
  });
  it('the sessions count, slow to read, is followed by the head of the first session', () => {
    expect(slowOn('-extract sessions raw -expect array', good)).toBe('1 refused sessions[0] late');
  });
  it('a session\'s keys, slow to read and misshapen, are refused late, not shape', () => {
    expect(slowOn('-extract sessions.0 raw -o', body([answer(0, 0, 'tap')], [{ ...onSession(0), extra: 1 }]))).toBe('1 refused sessions[0] late');
  });
  it('a string read in a session is followed by the clock test of the next read', () => {
    expect(slowOn('-extract sessions.0.key raw', good)).toBe('1 refused sessions[0].publicKey late');
  });
  it('a null read in a session is followed by the clock test of the next read', () => {
    expect(slowOn('-type sessions.0.deviceKey', good)).toBe('1 refused sessions[0].deviceSignature late');
  });
  it('the last read of the last session is followed by the head of the first answer', () => {
    expect(slowOn('-type sessions.0.switchFrom', good)).toBe('1 refused answers[0] late');
  });
  it('an answer\'s keys, slow to read and misshapen, are refused late, not shape', () => {
    expect(slowOn('-extract answers.0 raw -o', body([{ ...answer(0, 0, 'tap'), extra: 1 }], [onSession(0)]))).toBe('1 refused answers[0] late');
  });
  it('the head of the second session is refused late after the first one\'s last read', () => {
    expect(slowOn('-type sessions.0.switchFrom', body([answer(0, 0, 'tap'), answer(1, 1, 'tap')], [onSession(0), onSession(1)]))).toBe('1 refused sessions[1] late');
  });
  it('the head of the second answer is refused late after the first one\'s last read', () => {
    expect(slowOn('-extract answers.0.signature raw', body([answer(0, 0, 'tap'), answer(1, 0, 'tap')], [onSession(0)]))).toBe('1 refused answers[1] late');
  });
});

describe('a key text is never evaluated', { timeout: 120_000 }, () => {
  const marker = () => join(dir, `marker-${counter++}`);
  const sink = (m: string) => `$(touch ${m})`;
  it('a session id of shell syntax is refused by shape, and runs nothing', () => {
    const m = marker();
    expect(verdict('answers', body([], [{ ...onSession(0), id: sink(m) }]))).toBe('1 refused sessions[0].id shape');
    expect(existsSync(m)).toBe(false);
  });
  it('an answer session of shell syntax is refused by shape, and runs nothing', () => {
    const m = marker();
    expect(verdict('answers', body([{ ...answer(0, 0, 'tap'), session: sink(m) }], [onSession(0)]))).toBe('1 refused answers[0].session shape');
    expect(existsSync(m)).toBe(false);
  });
  it('a session id of shell syntax that a second answer also names runs nothing', () => {
    const m = marker();
    const s = { ...onSession(0), id: sink(m) };
    verdict('answers', body([{ ...answer(0, 0, 'tap'), session: sink(m) }, { ...answer(1, 0, 'tap'), session: sink(m) }], [s]));
    expect(existsSync(m)).toBe(false);
  });
  it.each([
    ['lowercase', sessionId(0).toLowerCase()],
    ['holding I', `I${sessionId(0).slice(1)}`],
    ['of 25 characters', sessionId(0).slice(1)],
  ])('a session id %s is refused at its id', (_name, id) => {
    expect(verdict('answers', body([], [{ ...onSession(0), id }]))).toBe('1 refused sessions[0].id shape');
  });
});

describe('the counts are arrays', { timeout: 120_000 }, () => {
  it('answers or sessions as a string is refused at its own key', () => {
    expect(verdict('answers', { answers: '3', sessions: [] })).toBe('1 refused answers shape');
    expect(verdict('answers', { answers: [], sessions: '3' })).toBe('1 refused sessions shape');
  });
});

describe('certificate times, more refusals', { timeout: 120_000 }, () => {
  it('a one-digit month and a lowercase t are refused in from and in switchFrom', () => {
    for (const v of ['2026-1-03T10:00:00Z', '2026-12-03t10:00:00Z']) {
      expect(verdict('answers', oneSession({ from: v }))).toBe('1 refused sessions[0].from shape');
      expect(verdict('answers', oneSession({ switchFrom: v }, true))).toBe('1 refused sessions[0].switchFrom shape');
    }
  });
});

describe('the values left by check_answers', { timeout: 120_000 }, () => {
  const wrapper = join(dir, 'answers-values.zsh');
  writeFileSync(
    wrapper,
    `source '${shipped}'
show() { print -r -- "$1 \${#ANS_SESSION} \${ANS_SESSION[*]} | \${SESS_AT[$2]-?} \${SESS_AT[$3]-?} | \${SESS_NAMED[$2]-?} \${SESS_NAMED[$3]-?}"; }
if check_answers "$1"; then show ok "$3" "$4"; else show refused "$3" "$4"; fi
if check_answers "$2"; then show ok "$3" "$4"; else show refused "$3" "$4"; fi
`,
  );
  it('the sessions by place from 0, the answers\' sessions from 1, the counts, and a reset on a refusal', () => {
    const s0 = sessionId(0);
    const s1 = sessionId(1);
    const goodFile = put(body([answer(0, 1, 'tap'), answer(1, 0, 'confirmed'), answer(2, 1, 'tap')], [onSession(0), onSession(1)]));
    const badFile = put(body([answer(0, 7, 'tap')], [onSession(0)]));
    const r = runZsh(wrapper, [goodFile, badFile, s0, s1], { path: fakes, home, cwd: dir });
    expect(r.out.trimEnd().split('\n')).toEqual([`ok 3 ${s1} ${s0} ${s1} | 0 1 | 1 2`, 'refused 0  | ? ? | ? ?']);
  });
});

describe('the public key\'s first byte is exactly 0x04', { timeout: 120_000 }, () => {
  // Real 65-byte values, so the first character after B is what the first byte and the second byte make it.
  const key = (first: number, second: number) => {
    const bytes = Buffer.alloc(65, 0x41);
    bytes[0] = first;
    bytes[1] = second;
    return bytes.toString('base64url');
  };
  it.each([0x00, 0x41, 0xff])('a key whose first byte is 0x04 passes, with a second byte of %i, as a session\'s and a device key', (second) => {
    const k = key(0x04, second);
    expect(k).toMatch(/^B[A-P]/);
    expect(k).toHaveLength(87);
    expect(verdict('answers', oneSession({ publicKey: k, deviceKey: k }, true))).toBe('0 ok');
  });
  it.each([0x05, 0x06, 0x07, 0x02, 0x03, 0x08])('a key whose first byte is %i is refused by its shape alone, as a session\'s and a device key', (first) => {
    for (const second of [0x00, 0x41, 0xff]) {
      const k = key(first, second);
      expect(verdict('answers', oneSession({ publicKey: k }))).toBe('1 refused sessions[0].publicKey shape');
      expect(verdict('answers', oneSession({ deviceKey: k }, true))).toBe('1 refused sessions[0].deviceKey shape');
    }
  });
});
