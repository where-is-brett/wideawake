// Test-only entry: runs init or land install with a readAfterHash that rewrites one file of the
// running version after the version's hash is taken, so a row can see which bytes were handed over.
// argv: <init|land> <day> <file under the version folder, or "" for no change> <the bytes to write>
// then the command line. Nothing in the commands themselves reads an environment variable, a file or
// a flag to turn the seam on: it is a plain argument of run, given here and nowhere else.
import fs from 'node:fs';
import path from 'node:path';
import { OWN_ROOT } from '../lib/own.mjs';
import { run as runInit } from '../init.mjs';
import { run as runLand } from '../land.mjs';

const [, , which, day, file, bytes, ...rest] = process.argv;
const readAfterHash =
  file === ''
    ? undefined
    : () => {
        fs.writeFileSync(path.join(OWN_ROOT, file), bytes);
      };
const go = which === 'init' ? runInit : runLand;
process.exitCode = await go(rest, { today: day, readAfterHash });
