import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { answerKeyCommand } from './answer-key.ts';

// The key file entry's `from` is the day in the adapter's time zone, which the command is given.

const SPKI_A =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA';
const FP_A = 'cvmlefwxx7jt253vyrk5';
// 20:30 UTC on the 3rd is already the 4th in Auckland.
const LATE = new Date('2026-12-03T20:30:00Z');

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

async function fromOf(zone: string, now: Date): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'answer-key-zone-'));
  made.push(dir);
  writeFileSync(join(dir, 'pending-key.json'), JSON.stringify({ spki: SPKI_A, fingerprint: FP_A, at: '2026-12-03T10:00:00Z' }));
  let out = '';
  let err = '';
  const code = await answerKeyCommand([], { spool: dir, now, zone, out: (s) => void (out += s), err: (s) => void (err += s) });
  expect({ code, err }).toEqual({ code: 0, err: '' });
  return (JSON.parse(out.split('\n')[4]!) as { from: string }).from;
}

describe('the day the key file entry starts', () => {
  it('is the UTC day when the adapter is on UTC', async () => {
    expect(await fromOf('UTC', LATE)).toBe('2026-12-03');
  });

  it("is the adapter's day when it is on Pacific/Auckland", async () => {
    // 11:30 UTC is the next day in Auckland and still the same day in a zone two hours behind it.
    expect(await fromOf('Pacific/Auckland', new Date('2026-12-03T11:30:00Z'))).toBe('2026-12-04');
  });

  it('follows midnight in the adapter\'s zone', async () => {
    expect(await fromOf('Pacific/Auckland', new Date('2026-12-03T10:59:59Z'))).toBe('2026-12-03');
    expect(await fromOf('Pacific/Auckland', new Date('2026-12-03T11:00:00Z'))).toBe('2026-12-04');
  });
});
