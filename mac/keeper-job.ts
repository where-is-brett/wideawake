// What the job of every account starts: `node mac/keeper-job.ts --list <path>`. In the account `WIDEAWAKE_UID` names it
// runs `mac/keeper.ts`; in any other it ends with 0 at once. Its head brings nothing but Node and the log, so that it
// can say what stops the rest from loading.
import { constants } from 'node:os';
import { isAbsolute } from 'node:path';
import { appendLog } from './log-file.ts';

// The log of `WIDEAWAKE_LOG`; without one, lines go to the output.
let file: string | null = null;

function say(line: string): void {
  try {
    const dated = `${new Date().toISOString()} ${line}`;
    if (file === null) process.stdout.write(`${dated}\n`);
    else appendLog(file, dated);
  } catch {
    // Nothing to tell it to.
  }
}

function refuse(line: string): number {
  process.stderr.write(`${line}\n`);
  if (file !== null) say(line);
  return 2;
}

// An error's name ends in `Error`, and its code is capitals that begin with a letter, or a number of at most four
// digits. Anything else may be a path, a text, a person's name or a telephone number.
const NAME = /^(?=.{1,40}$)[A-Za-z0-9]*Error$/;
const CODE = /^(?:[A-Z][A-Z0-9_]{0,39}|-?[0-9]{1,4})$/;

// The line an error that nobody caught leaves behind, and one that stops the program from loading.
function lastLine(error: unknown): void {
  let name = 'Error';
  let code = '';
  try {
    const said = error as { name?: unknown; code?: unknown };
    if (typeof said.name === 'string' && NAME.test(said.name)) name = said.name;
    if ((typeof said.code === 'number' || typeof said.code === 'string') && CODE.test(String(said.code))) code = ` ${said.code}`;
  } catch {
    // Nothing more can be asked of it.
  }
  say(`ends: ${name}${code}`);
}

async function start(argv: readonly string[]): Promise<number> {
  const uid = process.env['WIDEAWAKE_UID'];
  const numbered = uid !== undefined && /^(?:0|[1-9][0-9]{0,9})$/.test(uid);
  if (numbered && Number(uid) !== process.getuid!()) return 0;

  const log = process.env['WIDEAWAKE_LOG'];
  if (log !== undefined && isAbsolute(log)) file = log;
  // A closed pipe is reported as an event, which would end the program if nobody took it.
  process.stdout.on('error', () => {});
  // Node ends the program after it, as it would without it.
  process.on('uncaughtExceptionMonitor', lastLine);
  if (!numbered) return refuse('keeper: WIDEAWAKE_UID must be the number of an account');
  if (log !== undefined && !isAbsolute(log)) return refuse('keeper: WIDEAWAKE_LOG must be an absolute path');

  // A signal must not end it with 0: the job starts it again only after another end. The program closes what it closes
  // and exits; only the number it exits with is changed. These listen first, so their line is the first.
  let running = false;
  let ended: number | null = null;
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => {
      if (ended !== null) return;
      ended = 128 + constants.signals[signal];
      say(`ends: ${signal}`);
      // Nothing of the program's listens yet.
      if (!running) process.exit(ended);
    });
  }
  process.on('exit', () => {
    if (ended !== null) process.exitCode = ended;
  });

  let keeper: typeof import('./keeper.ts');
  try {
    const { keepLog } = await import('./keep.ts');
    if (file !== null) keepLog((line) => appendLog(log!, line));
    keeper = await import('./keeper.ts');
  } catch (e) {
    lastLine(e);
    return 1;
  }
  running = true;
  return keeper.main(argv);
}

if (import.meta.main) process.exitCode = await start(process.argv.slice(2));
