// Skipped unless COPY_PROGRAM names the real program: `COPY_PROGRAM=<path> npx vitest run mac/live/wall.real.test.ts`.
// It runs the check itself: a made-up settings folder, a made-up conversation, and a server on this computer in the
// model's place, so nothing is asked of a model and no sign-in is used.
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkProgram } from './wall.ts';

const program = process.env['COPY_PROGRAM'];

it.skipIf(program === undefined)('finds the real program good, and leaves no conversation but the made-up one', async () => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'wall-real-')));
  const log: string[] = [];
  try {
    const check = checkProgram(
      {
        program: program!,
        temp,
        ticks: () => performance.now(),
        lead: () => null,
        refused: () => [],
        env: process.env,
        after: (ms, run) => {
          const t = setTimeout(run, ms);
          return () => clearTimeout(t);
        },
        log: (l) => log.push(l),
        broke: () => {},
      },
      realpathSync(program!),
    );
    const outcome = await check.done;
    console.log([`result ${outcome.result} ${outcome.tool ?? ''}`, `more tools listed than a copy has: ${check.more()}`, ...outcome.called.map((c) => `${c.name}: ${c.refused ? 'no such tool' : 'ran or was let through'}`), `saved: ${outcome.saved.join(', ')}`, ...log].join('\n'));
    expect([outcome.result, outcome.tool]).toEqual(['good', null]);
    expect(outcome.saved).toHaveLength(1);
    expect(readdirSync(temp)).toEqual([]);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 180_000);
