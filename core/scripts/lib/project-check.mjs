// Running a project's check: the one implementation the landing and the check command share. It
// imports no landing code; each caller words its own refusal around the reasons given here.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { runEnv } from './tree.mjs';

export function lstatOrNull(p) {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

// The first folder on the way to `p` (not `p` itself) that is a link in the checkout, or null.
export function linkOnTheWay(root, p) {
  const parts = p.split('/');
  for (let i = 1; i < parts.length; i++) {
    const seg = parts.slice(0, i).join('/');
    const st = lstatOrNull(path.join(root, seg));
    if (st && st.isSymbolicLink()) return seg;
  }
  return null;
}

// The reason a check path may not be run because of a link on its way, or null. Each caller adds
// its own closing clause.
export function linkReason(root, check) {
  const seg = linkOnTheWay(root, check);
  return seg ? `${seg} is a link in the checkout` : null;
}

// Stops everything still running in the check's process group, whether or not its leader is alive.
// `live` is the caller's { child, pgid } record.
export function killGroup(live) {
  const pgid = live.pgid;
  live.pgid = null;
  if (pgid === null) return;
  try {
    process.kill(-pgid, 'SIGKILL');
  } catch {}
}

// Makes every folder under `dir` (itself too) writable, following no link: a run that was killed may
// have left read-only folders behind.
function unlockFolders(dir) {
  try {
    fs.chmodSync(dir, 0o700);
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) unlockFolders(path.join(dir, e.name));
  } catch {
    /* the removal says what it can */
  }
}

// Ends a trial (trial.mjs): its run's group first, then its folder, `live.trial`. A process still
// ending may write into the folder for a moment, so the removal retries. Never throws: a folder that
// stays is named on stderr.
export function endTrial(live) {
  killGroup(live);
  live.child = null;
  const dir = live.trial ?? null;
  if (dir === null) return;
  unlockFolders(dir);
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } catch {
    process.stderr.write(`left behind: ${dir}\n`);
  }
  live.trial = null;
}

// Runs an executable file with the checkout as its working directory, in its own process group so
// a cleanup can stop all of it. Resolves to { code } (1 when it was killed) or, when it could not be
// started at all, { error } holding the spawn error's code.
export function runFile(root, file, live) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(file, [], { cwd: root, stdio: ['ignore', process.stderr, process.stderr], env: runEnv(root), detached: true });
    } catch (e) {
      resolve({ error: e.code ?? 'spawn failed' });
      return;
    }
    live.child = child;
    live.pgid = child.pid ?? null;
    child.on('error', (e) => {
      if (live.child === child) live.child = null;
      killGroup(live);
      resolve({ error: e.code ?? 'spawn failed' });
    });
    child.on('exit', (code) => {
      if (live.child === child) live.child = null;
      // anything the check left running in its group stops now, before the caller goes on
      killGroup(live);
      resolve({ code: code === null ? 1 : code });
    });
  });
}

// The first bytes of a file that may be run: a #! line, or a native program (ELF, Mach-O, universal).
const NATIVE_MAGIC = ['7f454c46', 'feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe'];
export function runnableHead(buf) {
  if (!Buffer.isBuffer(buf)) return false;
  if (buf.length >= 2 && buf[0] === 0x23 && buf[1] === 0x21) return true;
  return buf.length >= 4 && NATIVE_MAGIC.includes(buf.toString('hex', 0, 4));
}

// A file with no #! line (and no native header) is not run: a spawn may fall back to a shell and run
// it anyway. Null when it may be run, else the reason.
export function shebangProblem(file, label) {
  let head = Buffer.alloc(0);
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(4);
      const n = fs.readSync(fd, buf, 0, 4, 0);
      head = buf.subarray(0, n);
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    return `${label} could not be run: ${e.code ?? 'it cannot be read'}`;
  }
  return runnableHead(head) ? null : `${label} could not be run: it has no #! line`;
}
