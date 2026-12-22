import { expect, test } from 'vitest';
import type { LedgerLine } from './ledger.ts';
import { GENESIS_PREV } from './ledger.ts';
import type { MainReading } from './main-reader.ts';
import { signBytes, testKeyPair } from './sign.ts';
import { initialWatch, judge, statusFields, type WatchState } from './watch.ts';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const OLD = sha(1);
const HEAD = sha(2);
const OLDER = sha(0);
const line = (seq: number, o: string, n: string, kind: LedgerLine['kind'] = 'landing'): LedgerLine => ({
  seq, prev: GENESIS_PREV, project: 'acme-shop', kind, old: o, new: n, ids: [], time: seq === 1 ? 1_000_000 : 1000 * seq,
});
const lines = [line(0, '', OLD, 'install'), line(1, OLD, HEAD)];
const read = (seen: string, signs: MainReading['signs'] = []): MainReading => ({ seen, signs });
const SIGNED = 1_000_000;
const step = (s: WatchState, r: MainReading, at: number) => judge(s, r, lines, at);

test('seen equal to the head with no signs is ok', () => {
  const r = step(initialWatch(), read(HEAD), SIGNED + 5);
  expect(r.status).toBe('ok');
  expect(r.state.excursions).toBe(0);
  expect(r.state.inAlarm).toBe(false);
});

test('the previous head within 60 s is behind, and 60000 ms is still behind', () => {
  expect(step(initialWatch(), read(OLD), SIGNED + 1000).status).toBe('behind');
  const r = step(initialWatch(), read(OLD), SIGNED + 60000);
  expect(r.status).toBe('behind');
  expect(r.state.excursions).toBe(0);
  expect(r.state.behindUsed.has(1)).toBe(true);
});

test('the same previous head at 61 s is an alarm', () => {
  const r = step(initialWatch(), read(OLD), SIGNED + 60001);
  expect(r.status).toBe('alarm');
  expect(r.state.excursions).toBe(1);
});

test('an older head at any time is an alarm', () => {
  expect(step(initialWatch(), read(OLDER), SIGNED + 1).status).toBe('alarm');
  expect(step(initialWatch(), read(sha(9)), SIGNED + 100000).status).toBe('alarm');
});

test('a second behind window for the same seq is an alarm', () => {
  let r = step(initialWatch(), read(OLD), SIGNED + 1000);
  expect(r.status).toBe('behind');
  r = step(r.state, read(OLD), SIGNED + 2000);
  expect(r.status).toBe('behind');
  r = step(r.state, read(HEAD), SIGNED + 3000);
  expect(r.status).toBe('ok');
  r = step(r.state, read(OLD), SIGNED + 4000);
  expect(r.status).toBe('alarm');
  expect(r.state.excursions).toBe(1);
});

test('a new head gets a new behind window', () => {
  let r = step(initialWatch(), read(OLD), SIGNED + 1000);
  r = step(r.state, read(HEAD), SIGNED + 2000);
  const next = [...lines, line(2, HEAD, sha(3))]; // its time is 2000 ms
  r = judge(r.state, read(HEAD), next, 3000);
  expect(r.status).toBe('behind');
  expect(r.state.excursions).toBe(0);
});

test('the cycle old, head, old raises excursions each time (I2)', () => {
  let s = initialWatch();
  let t = SIGNED + 70000;
  for (let i = 1; i <= 3; i++) {
    const a = step(s, read(OLD), t++);
    expect(a.status).toBe('alarm');
    expect(a.state.excursions).toBe(i);
    const b = step(a.state, read(HEAD), t++);
    expect(b.status).toBe('ok');
    s = b.state;
  }
});

test('the allowed behind window, then repeated moves back, count each move', () => {
  let r = step(initialWatch(), read(OLD), SIGNED + 1000);
  r = step(r.state, read(HEAD), SIGNED + 2000);
  for (let i = 1; i <= 2; i++) {
    r = step(r.state, read(OLD), SIGNED + 3000 + i * 10);
    expect(r.status).toBe('alarm');
    r = step(r.state, read(HEAD), SIGNED + 4000 + i * 10);
  }
  expect(r.state.excursions).toBe(2);
});

test('any sign is an alarm even when seen is the head', () => {
  const r = step(initialWatch(), read(HEAD, ['config']), SIGNED + 1);
  expect(r.status).toBe('alarm');
  expect(r.state.excursions).toBe(1);
});

test('unreadable is an alarm', () => {
  expect(step(initialWatch(), read('unreadable'), SIGNED + 1).status).toBe('alarm');
});

test('an excursion counted once, with alarm readings repeated and then ok, stays at 1', () => {
  let r = step(initialWatch(), read(sha(9)), SIGNED + 1);
  r = step(r.state, read(sha(9)), SIGNED + 2);
  r = step(r.state, read(sha(8)), SIGNED + 3);
  expect(r.state.excursions).toBe(1);
  expect(r.state.inAlarm).toBe(true);
  r = step(r.state, read(HEAD), SIGNED + 4);
  expect(r.status).toBe('ok');
  expect(r.state.inAlarm).toBe(false);
  expect(r.state.excursions).toBe(1);
});

test('judge does not change the state it is given, and carries githubBehind', () => {
  const s: WatchState = { ...initialWatch(), githubBehind: 3 };
  const r = step(s, read(OLD), SIGNED + 1);
  expect(s.behindUsed.size).toBe(0);
  expect(r.state.githubBehind).toBe(3);
});

test('an empty ledger is refused', () => {
  expect(() => judge(initialWatch(), read(HEAD), [], 1)).toThrow();
});

test('statusFields gives the status line, signs sorted, and signBytes accepts it', () => {
  const s: WatchState = { ...initialWatch(), excursions: 2, githubBehind: 1 };
  const f = statusFields('acme-shop', 5000, 'alarm', lines, read(sha(9), ['replace', 'config']), s);
  expect(f).toEqual(['guard-status', 'acme-shop', 5000, 'alarm', HEAD, 1, sha(9), ['config', 'replace'], 2, 1]);
  expect(() => signBytes(testKeyPair().privateKey, f)).not.toThrow();
});

test('a key line last leaves the head and the window as under the line before it', () => {
  const key: LedgerLine = { ...line(2, sha(7), sha(8).padEnd(64, '0'), 'key'), time: 1_000_500 };
  const withKey = [...lines, key];
  expect(judge(initialWatch(), read(HEAD), withKey, SIGNED + 5).status).toBe('ok');
  expect(judge(initialWatch(), read(OLD), withKey, SIGNED + 60000).status).toBe('behind');
  expect(judge(initialWatch(), read(OLD), withKey, SIGNED + 60001).status).toBe('alarm');
  expect(statusFields('acme-shop', 1, 'ok', withKey, read(HEAD), initialWatch())[4]).toBe(HEAD);
});

test('an alarm closes the window: X then OLD within 60 s is alarm, alarm', () => {
  let r = step(initialWatch(), read(sha(9)), SIGNED + 1000);
  expect(r.status).toBe('alarm');
  r = step(r.state, read(OLD), SIGNED + 2000);
  expect(r.status).toBe('alarm');
  expect(r.state.excursions).toBe(1);
});

test('OLD, X, OLD is behind, alarm, alarm with one excursion, then head is ok', () => {
  const seen: string[] = [];
  let r = step(initialWatch(), read(OLD), SIGNED + 1000);
  seen.push(r.status);
  for (const [x, t] of [[sha(9), 2000], [OLD, 3000]] as const) {
    r = step(r.state, read(x), SIGNED + t);
    seen.push(r.status);
    expect(r.state.inAlarm).toBe(true);
  }
  expect(seen).toEqual(['behind', 'alarm', 'alarm']);
  expect(r.state.excursions).toBe(1);
  r = step(r.state, read(HEAD), SIGNED + 4000);
  expect(r.status).toBe('ok');
  expect(r.state.inAlarm).toBe(false);
  expect(r.state.excursions).toBe(1);
});

test('behindUsed holds only the current head, never more than 2 entries', () => {
  let r = step(initialWatch(), read(OLD), SIGNED + 1000);
  r = step(r.state, read(HEAD), SIGNED + 2000);
  let ls = lines;
  for (let seq = 2; seq < 8; seq++) {
    ls = [...ls, line(seq, sha(seq), sha(seq + 1))];
    r = judge(r.state, read(sha(seq)), ls, 1000 * seq + 10);
    r = judge(r.state, read(sha(99)), ls, 1000 * seq + 20);
    expect(r.state.behindUsed.size).toBeLessThanOrEqual(2);
    expect([...r.state.behindUsed].every((e) => e === seq || e === -(seq + 1))).toBe(true);
  }
});

test('a clock before the head line time allows no behind window', () => {
  expect(step(initialWatch(), read(OLD), SIGNED - 1).status).toBe('alarm');
});
