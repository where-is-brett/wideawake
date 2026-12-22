// The rule block for a page: reads {"page": text|null, "project": wideawake.yaml text} on stdin and
// prints {"value", "problems"}; exits 1 when there is any problem.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readProject } from './lib/project.mjs';
import { placeRuleBlock } from './lib/pages.mjs';

const refuse = (problems) => ({ code: 1, out: JSON.stringify({ value: null, problems }) + '\n' });

export function run(stdinText) {
  try {
    return place(stdinText);
  } catch (e) {
    return refuse([`block: ${e?.message ?? String(e)}`]);
  }
}

function place(stdinText) {
  let input;
  try {
    input = JSON.parse(stdinText);
  } catch {
    return refuse(['block: the input is not JSON']);
  }
  const isMap = input !== null && typeof input === 'object' && !Array.isArray(input);
  if (!isMap || typeof input.project !== 'string' || (input.page !== null && typeof input.page !== 'string')) {
    return refuse(['block: the input must be {"page": text or null, "project": text}']);
  }
  const project = readProject(input.project);
  if (project.value === null) return refuse(project.problems);
  const placed = placeRuleBlock(input.page, project.value);
  if (placed.value === null || placed.problems.length > 0) return refuse(placed.problems.length > 0 ? placed.problems : ['block: no block was made']);
  return { code: 0, out: JSON.stringify({ value: placed.value, problems: [] }) + '\n' };
}

// Run directly: compare real paths, so a symlinked path to this file still runs the command.
function runDirectly() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

const MAX_BYTES = 8 * 1024 * 1024;

function readStdin() {
  const chunks = [];
  let total = 0;
  const buf = Buffer.alloc(65536);
  for (;;) {
    let n;
    try {
      n = fs.readSync(0, buf, 0, buf.length, null);
    } catch (e) {
      if (e.code === 'EOF') break;
      if (e.code === 'EAGAIN') continue;
      throw e;
    }
    if (n === 0) break;
    total += n;
    if (total > MAX_BYTES) throw new Error('the input is more than 8 MiB');
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
}

if (runDirectly()) {
  let result;
  try {
    result = run(readStdin());
  } catch (e) {
    result = refuse([`block: ${e?.message ?? String(e)}`]);
  }
  process.stdout.write(result.out);
  process.exitCode = result.code;
}
