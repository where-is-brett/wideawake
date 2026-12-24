import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { base64urlEncode, fingerprint, parseAnswerKey, siteDay } from '../../format/contract.js';
import { madeUpKey } from '../../format/test-p256.ts';
import { readKeyFile } from '../answer-keys.ts';

// Nothing here runs as root or touches /Library. The installer is run as the file it is, copied byte for byte
// into a prefix made under the system's temporary folder, with --as-is, where the running user stands for root.
const INSTALLER = join(import.meta.dirname, 'answer-keys-install');
const uid = process.getuid!();
const sha256 = async (b: Uint8Array) => createHash('sha256').update(b).digest();
const LIMIT = 30_000;

const Q_CODE = 'The code your phone shows, typed by hand:';
const Q_KEY = 'The public key, the 122 characters after "spki": that "wideawake answer-key" prints:';
const TAKEN_OUT = 'The key put in today is taken out. Nothing signed with it counts.';
const NONE = 'no key is in force';

const MANY_LINES = 'refused: more than one line was pasted\n';
const NOT_THE_KEY = 'refused: this is not the key your phone made\n';
const NOT_A_CODE = 'refused: that is not a code of 20 characters\n';
const NOT_A_KEY = 'refused: that is not a public key\n';
const IN_THE_LIST = 'refused: this key is already in the list\n';
const BEGINS_LATER = 'refused: the last key begins after today\n';
const NOT_A_LIST = 'answer keys refused: not a key list\n';
const BAD_ID = "answer keys refused: the project's id is not one that can have a key file\n";
const BAD_ZONE = 'refused: not a time zone of this Mac\n';
const NO_USER = "refused: the sessions' user is not a user of this Mac\n";
const IS_ROOT = "refused: the sessions' user is root\n";
const IS_RUNNER = "refused: the sessions' user is the one who runs this\n";
const IN_MODULES = "refused: this installer does not run from a project's node_modules\n";
const NEEDS_PREFIX = 'refused: --as-is needs --prefix\n';
const PREFIX_ALONE = 'refused: --prefix is for tests, with --as-is\n';
const HAS_LAST_DAY = 'refused: the present key already has a last day\n';
const OUTSIDE_PREFIX = 'refused: with --as-is this file must lie in the prefix\n';
const NEEDS_SUDO = 'refused: run this with sudo\n';
// By a path, never by the bare name: sudo looks a bare name up in PATH.
const PATH_FORM = 'sudo /<where you unpacked it>/mac/install/answer-keys-install';
const USAGE = `usage: ${PATH_FORM} --project <id> --zone <zone> --sessions-user <name> [--end]\n`;
const isLink = (p: string) => `answer keys refused: ${p} is a link\n`;
const changeable = (p: string) => `answer keys refused: ${p} can be changed by others\n`;
const unreadable = (p: string) => `answer keys refused: ${p} cannot be read\n`;
const selfLink = (p: string) => `refused: ${p} is a link\n`;
const selfChangeable = (p: string) => `refused: ${p} can be changed by others\n`;

type Key = { fingerprint: string; spki: string };
type Entry = Key & { from: string; until: string | null };
async function newKey(): Promise<Key> {
  const k = await madeUpKey();
  return { fingerprint: await fingerprint(k.spki, sha256), spki: base64urlEncode(k.spki) };
}
let A: Key;
let B: Key;
let C: Key;
beforeAll(async () => {
  [A, B, C] = [await newKey(), await newKey(), await newKey()];
});

// A zone where it is day now, so no row runs across a midnight. The day is still taken before and after a run.
const hourIn = (zone: string) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
const ZONE = ['Pacific/Auckland', 'Asia/Tokyo', 'Europe/Paris', 'America/New_York', 'Pacific/Honolulu', 'Asia/Kolkata'].find((z) => hourIn(z) >= 3 && hourIn(z) <= 20)!;
const today = (zone: string = ZONE) => siteDay(Date.now(), zone);

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});
function temp(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'ak-install-')));
  made.push(d);
  chmodSync(d, 0o755);
  return d;
}
/** Makes each folder of `rel` under `root`, closed to others whatever the umask is. */
function folders(root: string, rel: string): string {
  let at = root;
  for (const part of rel.split('/')) {
    at = join(at, part);
    if (!existsSync(at)) {
      mkdirSync(at);
      chmodSync(at, 0o755);
    }
  }
  return at;
}
function copyInstaller(into: string): string {
  const to = join(into, 'answer-keys-install');
  copyFileSync(INSTALLER, to);
  chmodSync(to, 0o755);
  return to;
}

let prefix = '';
let home = '';
let installer = '';
let lib = '';
let project = '';
let file = '';
beforeEach(() => {
  prefix = temp();
  home = temp();
  installer = copyInstaller(folders(prefix, 'dist/mac/install'));
  folders(prefix, 'Library');
  lib = join(prefix, 'Library', 'Wideawake');
  project = join(lib, 'shop');
  file = join(project, 'answer-keys.json');
});

/** The form the installer writes: one entry on a line. */
const form = (list: Entry[]) => `[\n${list.map((e) => JSON.stringify({ fingerprint: e.fingerprint, spki: e.spki, from: e.from, until: e.until })).join(',\n')}\n]\n`;
function putText(text: string): void {
  folders(prefix, 'Library/Wideawake/shop');
  writeFileSync(file, text);
  chmodSync(file, 0o644);
}
const put = (list: Entry[]) => putText(form(list));
const written = () => JSON.parse(readFileSync(file, 'utf8')) as Entry[];
const entry = (k: Key, from: string, until: string | null = null): Entry => ({ ...k, from, until });

function snapshot(dir: string = prefix, rel = '', out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(join(dir, rel)).sort()) {
    const r = rel === '' ? name : `${rel}/${name}`;
    const path = join(dir, r);
    const st = lstatSync(path);
    const mode = (st.mode & 0o7777).toString(8);
    if (st.isSymbolicLink()) out[r] = `link ${readlinkSync(path)}`;
    else if (st.isDirectory()) {
      out[r] = `folder ${mode}`;
      snapshot(dir, r, out);
    } else if (!st.isFile()) out[r] = `other ${mode}`;
    else if ((st.mode & 0o400) === 0) out[r] = `file ${mode} ${st.size} bytes, not readable`;
    else out[r] = `file ${mode} ${readFileSync(path).toString('base64')}`;
  }
  return out;
}

type Options = { project?: string; zone?: string; user?: string; end?: boolean; script?: string; args?: string[]; env?: Record<string, string>; cwd?: string };
const argsOf = (o: Options) =>
  o.args ?? ['--as-is', '--prefix', prefix, '--project', o.project ?? 'shop', '--zone', o.zone ?? ZONE, '--sessions-user', o.user ?? 'daemon', ...(o.end ? ['--end'] : [])];

/** One run of the installer as a child with a time limit. */
function start(o: Options = {}, command?: { file: string; args: string[] }) {
  const script = o.script ?? installer;
  const child = spawn(command?.file ?? script, command?.args ?? argsOf(o), { env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, ...o.env }, stdio: ['pipe', 'pipe', 'pipe'], cwd: o.cwd });
  let out = '';
  let err = '';
  let over = false;
  const waiting: (() => void)[] = [];
  const wake = () => waiting.splice(0).forEach((f) => f());
  child.stdout.on('data', (d) => (void (out += d), wake()));
  child.stderr.on('data', (d) => (void (err += d), wake()));
  child.stdin.on('error', () => {});
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    child.kill('SIGKILL');
  }, LIMIT);
  const done = new Promise<{ code: number | null; signal: string | null; out: string; err: string }>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      over = true;
      wake();
      if (late) reject(new Error(`the installer did not finish in ${LIMIT} ms; out: ${JSON.stringify(out)}, err: ${JSON.stringify(err)}`));
      else resolve({ code, signal, out, err });
    });
  });
  done.catch(() => {});
  /** True once the text is on the output; false when the child ended without it. */
  const sees = async (text: string): Promise<boolean> => {
    const end = Date.now() + LIMIT;
    while (!(out + err).includes(text)) {
      if (over) return false;
      if (Date.now() > end) {
        child.kill('SIGKILL');
        throw new Error(`the question never came: ${text}; out: ${JSON.stringify(out)}, err: ${JSON.stringify(err)}`);
      }
      await new Promise<void>((r) => {
        const t = setTimeout(r, 200);
        waiting.push(() => (clearTimeout(t), r()));
      });
    }
    return true;
  };
  return { child, done, sees, output: () => out + err };
}

/** Types the code, waits for the second question, then pastes the key. */
async function install(a: { code: string; key: string }, o: Options = {}) {
  const run = start(o);
  if (await run.sees(Q_CODE)) {
    run.child.stdin.write(`${a.code}\n`);
    if (await run.sees(Q_KEY)) run.child.stdin.write(`${a.key}\n`);
  }
  run.child.stdin.end();
  return run.done;
}
/** Everything at once. */
function typed(text: string, o: Options = {}) {
  const run = start(o);
  run.child.stdin.end(text);
  return run.done;
}
/** Everything at once, but only when the first question is there. */
async function atFirst(text: string, o: Options = {}) {
  const run = start(o);
  expect(await run.sees(Q_CODE)).toBe(true);
  run.child.stdin.end(text);
  return run.done;
}
/** A run that asks for nothing: its input stays open, so a question would hold it until the time limit. */
const bare = (o: Options = {}) => start(o).done;
const end = (o: Options = {}) => bare({ ...o, end: true });
const put_in = (k: Key, o: Options = {}) => install({ key: k.spki, code: k.fingerprint }, o);

/** A run that must succeed, with the day the installer took for today. */
async function ok(run: () => ReturnType<typeof bare>, zone: string = ZONE) {
  const before = today(zone);
  const r = await run();
  const after = today(zone);
  expect({ code: r.code, err: r.err }).toEqual({ code: 0, err: '' });
  // Two days only when the run crossed a midnight; the one the output names is taken.
  const day = before === after || r.out.includes(before) ? before : after;
  return { ...r, day };
}
/** The file holds these entries, and the reader takes them as they are. */
async function holds(list: Entry[]): Promise<void> {
  expect(written()).toEqual(list);
  expect(await readKeyFile(file, { from: prefix, owner: uid })).toEqual({ keys: list });
  for (const e of written()) expect(e.fingerprint).toBe(await fingerprint(Buffer.from(e.spki, 'base64url'), sha256));
}
/** Code 1, the exact line, and the whole prefix as it was. */
async function refused(line: string, run: () => ReturnType<typeof bare>): Promise<void> {
  const before = snapshot();
  const r = await run();
  expect({ code: r.code, err: r.err }).toEqual({ code: 1, err: line });
  expect(snapshot()).toEqual(before);
}

const answerKeyLines = (out: string) => out.split('\n').filter((l) => parseAnswerKey(l) !== null);
const lineWith = (out: string, ...parts: string[]) => out.split('\n').some((l) => parts.every((p) => l.includes(p)));
const modeOf = (p: string) => statSync(p).mode & 0o7777;
const lastLine = (out: string) => out.trimEnd().split('\n').at(-1);
/** The last line of a run that leaves no key. */
const noneFrom = (day: string, zone: string = ZONE) => `${NONE} from ${day} in ${zone}`;

describe('a run that leaves no key says from which day', () => {
  test('when the key put in today is taken out', async () => {
    put([entry(A, today())]);
    const r = await ok(() => end());
    expect(lastLine(r.out)).toBe(noneFrom(r.day));
  });

  test("when the Mac's own day is another, it is said again before that line", async () => {
    const mac = () => spawnSync('/usr/bin/env', ['-i', '/bin/date', '+%F'], { encoding: 'utf8' }).stdout.trim();
    const day = mac();
    // These two are 25 hours apart, so one of them never has the Mac's day.
    const zone = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'].find((z) => today(z) !== day)!;
    put([entry(A, '2026-01-01')]);
    const r = await ok(() => end({ zone }), zone);
    const lines = r.out.trimEnd().split('\n');
    expect(lines.at(-1)).toBe(noneFrom(r.day, zone));
    expect([`on this Mac today is ${day}`, `on this Mac today is ${mac()}`]).toContain(lines.at(-2));
  });
});

describe('the text of the file', () => {
  const text = () => readFileSync(INSTALLER, 'utf8');

  test('sets the terminal with exactly these words', () => {
    expect(text()).toContain('$ENV -i $STTY -icanon -isig -iexten -ixon -echo icrnl -inlcr -igncr min 1 time 0 ');
  });

  test('never reads a key with `read -k`, which with `-u 0` does not set the terminal', () => {
    expect(text().split('\n').filter((l) => /(?<![\w$])read\s+-/.test(l) && /\s-[a-zA-Z]*k/.test(l))).toEqual([]);
  });

  test('names itself by a path where it says how it is run', () => {
    expect(text()).toContain(`#   ${PATH_FORM} --project`);
    expect(text()).not.toMatch(/sudo answer-keys-install/);
  });
});

test('input without end does not hold the program', async () => {
  const before = snapshot();
  const started = Date.now();
  // Written from here, so that the time limit ends the installer and nothing else is left running.
  const run = start();
  const chunk = 'y\n'.repeat(4096);
  const pump = () => {
    while (run.child.exitCode === null && run.child.stdin.writable && run.child.stdin.write(chunk));
  };
  run.child.stdin.on('drain', pump);
  pump();
  const r = await run.done;
  expect({ code: r.code, err: r.err }).toEqual({ code: 1, err: MANY_LINES });
  expect(Date.now() - started).toBeLessThan(27_000);
  expect(snapshot()).toEqual(before);
}, 40_000);

test('the installer is a file that can be run', () => {
  expect(statSync(INSTALLER).mode & 0o111).not.toBe(0);
});

describe('a key is put in', () => {
  test('a first install: the file, its form and the three modes', async () => {
    const r = await ok(() => put_in(A));
    await holds([entry(A, r.day)]);
    expect(readFileSync(file, 'utf8')).toBe(form([entry(A, r.day)]));
    expect([modeOf(lib), modeOf(project), modeOf(file)]).toEqual([0o755, 0o755, 0o644]);
    expect([statSync(lib).uid, statSync(file).uid]).toEqual([uid, uid]);
    expect(readdirSync(lib)).toEqual(['shop']);
    expect(readdirSync(project)).toEqual(['answer-keys.json']);
  });

  test('it prints the day with its zone, the key, which one is in force and the ANSWER_KEY line', async () => {
    const r = await ok(() => put_in(A));
    expect(lineWith(r.out, r.day, ZONE)).toBe(true);
    expect(lineWith(r.out, A.fingerprint, r.day)).toBe(true);
    expect(r.out).toContain(`in force: ${A.fingerprint}`);
    expect(r.out).toContain('ANSWER_KEY');
    const lines = answerKeyLines(r.out);
    expect(lines).toHaveLength(1);
    expect(parseAnswerKey(lines[0]!)).toEqual(entry(A, r.day));
    expect(r.out).not.toContain(TAKEN_OUT);
  });

  test('the code is asked first, and the key is not asked for before the code is answered', async () => {
    const run = start();
    expect(await run.sees(Q_CODE)).toBe(true);
    await new Promise((r) => setTimeout(r, 1500));
    expect(run.output()).not.toContain(Q_KEY);
    run.child.stdin.end();
    expect((await run.done).code).toBe(1);
  });

  test('a second key ends the first', async () => {
    put([entry(A, '2026-01-01')]);
    const r = await ok(() => put_in(B));
    await holds([entry(A, '2026-01-01', r.day), entry(B, r.day)]);
    expect(lineWith(r.out, A.fingerprint, '2026-01-01', `no longer from ${r.day}`)).toBe(true);
    expect(lineWith(r.out, B.fingerprint, r.day)).toBe(true);
    expect(lineWith(r.out, B.fingerprint, 'no longer')).toBe(false);
    expect(r.out).toContain(`in force: ${B.fingerprint}`);
    expect(parseAnswerKey(answerKeyLines(r.out)[0]!)).toEqual(entry(B, r.day));
  });

  test('a new key does not change the last day of a key that was ended', async () => {
    put([entry(A, '2026-01-01', '2026-01-05')]);
    const r = await ok(() => put_in(B));
    await holds([entry(A, '2026-01-01', '2026-01-05'), entry(B, r.day)]);
  });

  test('a key that began today is taken out when another replaces it', async () => {
    const day = today();
    put([entry(A, '2026-01-01', day), entry(B, day)]);
    const r = await ok(() => put_in(C));
    expect(r.day).toBe(day);
    await holds([entry(A, '2026-01-01', day), entry(C, day)]);
    expect(r.out).toContain(TAKEN_OUT);
  });

  test('two keys on one day: the second stands alone', async () => {
    const first = await ok(() => put_in(A));
    const r = await ok(() => put_in(B));
    expect(r.day).toBe(first.day);
    await holds([entry(B, r.day)]);
    expect(r.out).toContain(TAKEN_OUT);
  });

  test('the new list is moved into place, not written over the old file', async () => {
    put([entry(A, '2026-01-01')]);
    const other = join(prefix, 'other-name');
    linkSync(file, other);
    await ok(() => put_in(B));
    expect(readFileSync(other, 'utf8')).toBe(form([entry(A, '2026-01-01')]));
    expect(readdirSync(project)).toEqual(['answer-keys.json']);
  });

  test.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago'])('the day is the one in the zone given: %s', async (zone) => {
    const r = await ok(() => put_in(A, { zone }), zone);
    await holds([entry(A, r.day)]);
    expect(lineWith(r.out, r.day, zone)).toBe(true);
  });

  test('an id of 20 characters can have a key file', async () => {
    const id = 'a'.repeat(20);
    await ok(() => put_in(A, { project: id }));
    expect(existsSync(join(lib, id, 'answer-keys.json'))).toBe(true);
  });

  test('a deny entry in the access list does not stop it', async () => {
    put([entry(A, '2026-01-01')]);
    expect(spawnSync('/bin/chmod', ['+a', 'everyone deny chown', project]).status).toBe(0);
    await ok(() => put_in(B));
  });

  test("a caller's PATH with false tools is not used", async () => {
    const fakes = temp();
    const log = join(fakes, 'log');
    for (const name of ['awk', 'base64', 'cat', 'chmod', 'chown', 'cp', 'cut', 'date', 'env', 'grep', 'id', 'ls', 'mkdir', 'mktemp', 'mv', 'openssl', 'rm', 'sed', 'sha256', 'shasum', 'sleep', 'stat', 'stty', 'tr', 'wc', 'xxd', 'node', 'zsh']) {
      writeFileSync(join(fakes, name), `#!/bin/sh\necho ${name} >> '${log}'\nexit 0\n`);
      chmodSync(join(fakes, name), 0o755);
    }
    put([entry(A, '2026-01-01')]);
    const r = await ok(() => put_in(B, { env: { PATH: fakes } }));
    expect(existsSync(log), existsSync(log) ? readFileSync(log, 'utf8') : '').toBe(false);
    await holds([entry(A, '2026-01-01', r.day), entry(B, r.day)]);
  });

  test("with --as-is the running user is taken for SUDO_UID, whatever the caller's says", async () => {
    await ok(() => put_in(A, { env: { SUDO_UID: '1' } }));
  });
});

describe('--end', () => {
  test('ends the present key today, asks for nothing, and a second time finds none', async () => {
    put([entry(A, '2026-01-01')]);
    const r = await ok(() => end());
    await holds([entry(A, '2026-01-01', r.day)]);
    expect(r.out).not.toContain(Q_CODE);
    expect(r.out).not.toContain(Q_KEY);
    expect(lastLine(r.out)).toBe(noneFrom(r.day));
    expect(answerKeyLines(r.out)).toEqual([]);
    await refused(`${NONE}\n`, () => end());
  });

  test('a key that began today, alone: it is taken out and the file is removed', async () => {
    const day = today();
    put([entry(A, day)]);
    const r = await ok(() => end());
    expect(r.out).toContain(TAKEN_OUT);
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(project)).toEqual([]);
    await refused(`${NONE}\n`, () => end());
  });

  test('a key that began today, after an older one: the older one keeps its last day', async () => {
    const day = today();
    put([entry(A, '2026-01-01', day), entry(B, day)]);
    const r = await ok(() => end());
    expect(r.out).toContain(TAKEN_OUT);
    await holds([entry(A, '2026-01-01', day)]);
    await refused(`${NONE}\n`, () => end());
  });

  test('after an older last day there is no key in force', async () => {
    put([entry(A, '2026-01-01', '2026-01-05')]);
    await refused(`${NONE}\n`, () => end());
  });

  test('with no file there is no key in force, and no folder is made', async () => {
    await refused(`${NONE}\n`, () => end());
    expect(existsSync(lib)).toBe(false);
  });

  test('a last key that begins after today is refused', async () => {
    put([entry(A, '2999-01-01')]);
    await refused(BEGINS_LATER, () => end());
  });

  test('a last key whose last day is still to come is not ended', async () => {
    put([entry(A, '2026-01-01', '2999-01-01')]);
    await refused(HAS_LAST_DAY, () => end());
  });
});

describe('what is refused at the questions', () => {
  test("a key that is not the phone's changes nothing", async () => {
    put([entry(C, '2026-01-01')]);
    await refused(NOT_THE_KEY, () => install({ key: B.spki, code: A.fingerprint }));
  });

  test('a code that differs in its last character only is not this key', async () => {
    const code = A.fingerprint.slice(0, 19) + (A.fingerprint[19] === 'a' ? 'b' : 'a');
    await refused(NOT_THE_KEY, () => install({ key: A.spki, code }));
    expect(existsSync(lib)).toBe(false);
  });

  test.each([
    ['ended', () => [entry(A, '2026-01-01', '2026-01-05')]],
    ['present', () => [entry(A, '2026-01-01')]],
    ['put in today', () => [entry(A, today())]],
    ['ended, before another', () => [entry(A, '2026-01-01', '2026-01-05'), entry(B, '2026-01-05')]],
  ])('a key that is in the list already is refused: %s', async (_name, list) => {
    put(list());
    await refused(IN_THE_LIST, () => put_in(A));
  });

  test('a last key that begins after today is refused', async () => {
    put([entry(A, '2999-01-01')]);
    await refused(BEGINS_LATER, () => put_in(B));
  });

  test('a last key whose last day is still to come: no key is added', async () => {
    put([entry(A, '2026-01-01', '2999-01-01')]);
    await refused(HAS_LAST_DAY, () => put_in(B));
  });

  const codes: [string, () => string][] = [
    ['an empty code', () => ''],
    ['19 characters', () => A.fingerprint.slice(0, 19)],
    ['21 characters', () => `${A.fingerprint}a`],
    ['capitals', () => 'A'.repeat(20)],
    ['a digit that base32 has not', () => `1${A.fingerprint.slice(1)}`],
    ...[0, 7, 9, 13, 27, 127, 155].map((n): [string, () => string] => [`control character ${n}`, () => A.fingerprint.slice(0, 10) + String.fromCharCode(n) + A.fingerprint.slice(11)]),
  ];
  test.each(codes)('the code: %s', async (_name, code) => {
    await refused(NOT_A_CODE, () => install({ key: A.spki, code: code() }));
  });

  const keys: [string, () => string][] = [
    ['empty', () => ''],
    ['121 characters', () => A.spki.slice(0, 121)],
    ['123 characters', () => `${A.spki}A`],
    ['another head', () => `N${A.spki.slice(1)}`],
    ['a compressed point', () => {
      const b = Buffer.from(A.spki, 'base64url');
      b[26] = 0x02;
      return b.toString('base64url');
    }],
    // 122 characters carry four bits more than 91 bytes: they must be zero.
    ['a last character with unused bits set', () => {
      const all = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
      return A.spki.slice(0, 121) + all[all.indexOf(A.spki[121]!) + 1];
    }],
    ['a plus in place of a character', () => `${A.spki.slice(0, 60)}+${A.spki.slice(61)}`],
    ['the quotes around it', () => `"${A.spki}"`],
    ...[0, 7, 9, 13, 27, 127, 155].map((n): [string, () => string] => [`control character ${n}`, () => A.spki.slice(0, 60) + String.fromCharCode(n) + A.spki.slice(61)]),
  ];
  test.each(keys)('the key: %s', async (_name, key) => {
    await refused(NOT_A_KEY, () => install({ key: key(), code: A.fingerprint }));
  });

  test('one paste cannot answer both questions', async () => {
    await refused(MANY_LINES, () => typed(`${A.fingerprint}\n${A.spki}\n`));
  });

  test('anything more at the first question, even with no line end, is refused', async () => {
    await refused(MANY_LINES, () => atFirst(`${A.fingerprint}\nx`));
  });

  test('both answers in one paste, after the first question is there', async () => {
    await refused(MANY_LINES, () => atFirst(`${A.fingerprint}\n${A.spki}\n`));
  });

  test('input that waits before the first question is refused, and nothing is asked', async () => {
    let out = '';
    await refused(MANY_LINES, async () => {
      const r = await typed('typed early\n');
      out = r.out;
      return r;
    });
    expect(out).not.toContain(Q_CODE);
    expect(existsSync(lib)).toBe(false);
  });

  test.each(['rm -rf x\n', 'x'])('the key and more pasted at the second question: %j', async (more) => {
    await refused(MANY_LINES, () => install({ code: A.fingerprint, key: `${A.spki}\n${more}` }));
  });

  test.each([
    ['at the first question', () => `${A.fingerprint}\n${A.spki}\necho one\necho two\n`],
    ['with a first line that is no code', () => 'short\necho one\necho two\n'],
  ])('nothing pasted reaches what reads the input next, %s', async (_name, text) => {
    const run = shellRun();
    expect(await run.sees(Q_CODE)).toBe(true);
    run.child.stdin.end(text());
    leftNothing(await run.done);
  });

  test('nothing that waited before the first question reaches what reads the input next', async () => {
    const run = shellRun();
    run.child.stdin.end('typed early\necho one\n');
    leftNothing(await run.done);
  });

  test.each([
    ['SIGHUP', 129],
    ['SIGINT', 130],
    ['SIGQUIT', 131],
    ['SIGTERM', 143],
  ] as const)('a run stopped by %s at the second question gives %i, leaves the old file and no fresh one', async (signal, code) => {
    put([entry(B, '2026-01-01')]);
    const before = snapshot();
    const run = start();
    expect(await run.sees(Q_CODE)).toBe(true);
    run.child.stdin.write(`${A.fingerprint}\n`);
    expect(await run.sees(Q_KEY)).toBe(true);
    run.child.kill(signal);
    // The input ends a little later, for a stop that drains it first.
    setTimeout(() => run.child.stdin.end(), 500);
    const r = await run.done;
    expect(r.code).toBe(code);
    expect(snapshot()).toEqual(before);
  });
});

/** The installer with a shell behind it that says its code and then reads whatever is left on the input. */
function shellRun() {
  return start({}, { file: '/bin/sh', args: ['-c', '"$@"; echo "code=$?"; /bin/cat', 'sh', installer, ...argsOf({})] });
}
function leftNothing(r: { out: string }): void {
  expect(r.out).toContain('code=1\n');
  expect(r.out.slice(r.out.indexOf('code=1\n'))).toBe('code=1\n');
}

describe('the list changes while a run waits at its second question', () => {
  const CHANGED = 'refused: the key list changed while this ran\n';

  /** The first run waits, the second does its work, then the first is answered. */
  async function between(second: () => Promise<unknown>): Promise<void> {
    const run = start();
    expect(await run.sees(Q_CODE)).toBe(true);
    run.child.stdin.write(`${A.fingerprint}\n`);
    expect(await run.sees(Q_KEY)).toBe(true);
    await second();
    const after = snapshot();
    run.child.stdin.end(`${A.spki}\n`);
    const r = await run.done;
    expect({ code: r.code, err: r.err }).toEqual({ code: 1, err: CHANGED });
    expect(snapshot()).toEqual(after);
  }

  test('by a new key', async () => {
    put([entry(B, '2026-01-01')]);
    await between(() => ok(() => put_in(C)));
  });

  test('by --end', async () => {
    put([entry(B, '2026-01-01')]);
    await between(() => ok(() => end()));
  });

  test('a file has come', async () => {
    await between(() => ok(() => put_in(C)));
  });

  test('a file has gone', async () => {
    put([entry(B, today())]);
    await between(() => ok(() => end()));
    expect(existsSync(file)).toBe(false);
  });
});

describe('what is said before anything is asked or changed', () => {
  /** The output up to the first question. */
  async function said(o: Options = {}): Promise<string> {
    const before = snapshot();
    const run = start(o);
    expect(await run.sees(Q_CODE)).toBe(true);
    const out = run.output();
    expect(snapshot()).toEqual(before);
    run.child.stdin.end();
    await run.done;
    return out.slice(0, out.indexOf(Q_CODE));
  }

  test('the project, the file, the zone and the day there', async () => {
    const first = today();
    const out = await said();
    expect(out).toContain('shop');
    expect(out).toContain(file);
    expect(out).toContain(ZONE);
    expect(lineWith(out, ZONE, first) || lineWith(out, ZONE, today())).toBe(true);
  });

  test("the Mac's own day, when the zone's is another", async () => {
    // The installer's programs get an empty environment, so this is the day it reads for the Mac.
    const mac = () => spawnSync('/usr/bin/env', ['-i', '/bin/date', '+%F'], { encoding: 'utf8' }).stdout.trim();
    const day = mac();
    // These two are 25 hours apart, so one of them never has the Mac's day.
    const zone = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'].find((z) => today(z) !== day)!;
    const there = today(zone);
    const out = await said({ zone });
    expect(out).toContain(there);
    expect(out).toContain(day);
  });

  test('each key with its first day, and one with a last day with the day it no longer counts from', async () => {
    put([entry(A, '2026-01-01', '2026-01-05'), entry(B, '2026-01-07')]);
    const out = await said();
    expect(lineWith(out, A.fingerprint, 'from 2026-01-01', 'no longer from 2026-01-05')).toBe(true);
    expect(lineWith(out, B.fingerprint, 'from 2026-01-07')).toBe(true);
    expect(lineWith(out, B.fingerprint, 'no longer')).toBe(false);
  });

  test('--end says them too', async () => {
    put([entry(A, '2026-01-01')]);
    const r = await ok(() => end());
    expect(r.out).toContain(file);
    expect(lineWith(r.out, ZONE, r.day)).toBe(true);
    expect(lineWith(r.out, A.fingerprint, 'from 2026-01-01')).toBe(true);
  });
});

describe('a run stopped while it writes', () => {
  // A file flagged unchangeable cannot be moved over, so the run stops with its fresh file made: no race.
  test('leaves no fresh file, and the old one as it was', async () => {
    put([entry(A, '2026-01-01')]);
    expect(spawnSync('/usr/bin/chflags', ['uchg', file]).status).toBe(0);
    try {
      const before = snapshot();
      const r = await put_in(B);
      expect(r.code).not.toBe(0);
      expect(r.out).not.toContain('ANSWER_KEY');
      expect(snapshot()).toEqual(before);
      expect(readdirSync(project)).toEqual(['answer-keys.json']);
    } finally {
      spawnSync('/usr/bin/chflags', ['nouchg', file]);
    }
  });
});

describe('the path the installer is started by', () => {
  test('its first line', () => {
    expect(readFileSync(INSTALLER, 'utf8').split('\n')[0]).toBe('#!/bin/zsh -f');
  });

  const relative = './dist/mac/install/answer-keys-install';

  test('a relative one', async () => {
    await ok(() => put_in(A, { script: relative, cwd: prefix }));
  });

  test('a relative one: the folders above it are still judged, and named in full', async () => {
    chmodSync(join(prefix, 'dist'), 0o775);
    await refusedBothWays(selfChangeable(join(prefix, 'dist')), { script: relative, cwd: prefix });
  });

  // Written out, not joined: join would take the `..` away.
  test('one with `..` that stays in the prefix', async () => {
    await ok(() => put_in(A, { script: `${prefix}/dist/mac/../mac/install/answer-keys-install` }));
  });

  test('one with `..` behind a link is refused for the link', async () => {
    symlinkSync(join(prefix, 'dist', 'mac'), join(prefix, 'linked'));
    await refusedBothWays(selfLink(join(prefix, 'linked')), { script: `${prefix}/linked/../mac/install/answer-keys-install` });
  });

  test('one with `..` that leads out of the prefix', async () => {
    const outside = temp();
    copyInstaller(outside);
    // Both folders lie in the same temporary folder.
    await refusedBothWays(OUTSIDE_PREFIX, { script: `${prefix}/../${outside.slice(dirname(outside).length + 1)}/answer-keys-install` });
  });
});

/** Both ways in, each refused before anything is asked. */
async function refusedBothWays(line: string, o: Options = {}): Promise<void> {
  await refused(line, () => bare(o));
  await refused(line, () => end(o));
}

describe('a present file or folder that does not pass', () => {
  const list = () => [entry(B, '2026-01-01')];

  test('a link in place of the file', async () => {
    folders(prefix, 'Library/Wideawake/shop');
    writeFileSync(join(prefix, 'real.json'), form(list()));
    symlinkSync(join(prefix, 'real.json'), file);
    await refusedBothWays(isLink(file));
  });

  // The link leads to a good tree, so only the link can be the cause.
  test.each([
    ['Library/Wideawake', 'shop'],
    ['Library/Wideawake/shop', '.'],
  ])('a link in place of %s', async (rel, inside) => {
    const target = folders(prefix, 'elsewhere');
    if (inside !== '.') folders(target, inside);
    writeFileSync(join(target, inside, 'answer-keys.json'), form(list()));
    folders(prefix, dirname(rel));
    symlinkSync(target, join(prefix, rel));
    await refusedBothWays(isLink(join(prefix, rel)));
  });

  test.each([['Library/Wideawake', 0o775], ['Library/Wideawake/shop', 0o757], ['Library/Wideawake/shop/answer-keys.json', 0o664]])('%s that others can write', async (rel, mode) => {
    put(list());
    chmodSync(join(prefix, rel), mode);
    await refusedBothWays(changeable(join(prefix, rel)));
  });

  test.each([['Library/Wideawake', 'add_subdirectory'], ['Library/Wideawake/shop', 'add_file'], ['Library/Wideawake/shop/answer-keys.json', 'write']])('an entry that allows on %s', async (rel, right) => {
    put(list());
    expect(spawnSync('/bin/chmod', ['+a', `everyone allow ${right}`, join(prefix, rel)]).status).toBe(0);
    await refusedBothWays(changeable(join(prefix, rel)));
  });

  test('a FIFO, refused at once', async () => {
    folders(prefix, 'Library/Wideawake/shop');
    expect(spawnSync('/usr/bin/mkfifo', ['-m', '644', file]).status).toBe(0);
    await refusedBothWays(unreadable(file));
  });

  test('a folder in place of the file', async () => {
    folders(prefix, 'Library/Wideawake/shop/answer-keys.json');
    await refusedBothWays(unreadable(file));
  });

  test('a file over 64 KiB', async () => {
    putText(form(list()) + '\n'.repeat(65537));
    await refusedBothWays(unreadable(file));
  });

  test('a file with no rights', async () => {
    put(list());
    chmodSync(file, 0o000);
    await refusedBothWays(unreadable(file));
  });

  // Each in the form the installer writes, so only the fault can be the cause.
  const faults: [string, () => Entry[]][] = [
    ['an empty list', () => []],
    ['a code of another key', () => [{ ...entry(B, '2026-01-01'), fingerprint: C.fingerprint }]],
    ['overlapping days', () => [entry(B, '2026-01-01', '2026-03-01'), entry(C, '2026-02-01')]],
    ['two keys with no last day', () => [entry(B, '2026-01-01'), entry(C, '2026-02-01')]],
    ['a last day before the first', () => [entry(B, '2026-02-01', '2026-01-01')]],
    ['a last day that is the first day', () => [entry(B, '2026-02-01', '2026-02-01')]],
    ['a day that is none', () => [entry(B, '2026-02-30')]],
  ];
  test.each(faults)('a fault in the list: %s', async (_name, l) => {
    put(l());
    await refusedBothWays(NOT_A_LIST);
  });

  test('days that are not in order, in the form the installer writes', async () => {
    put([entry(C, '2026-02-01'), entry(B, '2026-01-01', '2026-02-01')]);
    expect(await readKeyFile(file, { from: prefix, owner: uid })).toHaveProperty('keys');
    await refusedBothWays(NOT_A_LIST);
  });

  // Each of these the reader takes, so only the form can be the cause.
  const forms: [string, () => string][] = [
    ['all on one line', () => `${JSON.stringify(list())}\n`],
    ['indented', () => `${JSON.stringify(list(), null, 2)}\n`],
    ['two entries on one line', () => `[\n${[entry(B, '2026-01-01', '2026-02-01'), entry(C, '2026-02-01')].map((e) => JSON.stringify(e)).join(',')}\n]\n`],
    ['another order of members', () => `[\n${JSON.stringify({ spki: B.spki, fingerprint: B.fingerprint, from: '2026-01-01', until: null })}\n]\n`],
    ['an empty line at the end', () => `${form(list())}\n`],
    ['a space after a line', () => form(list()).replace('}\n', '} \n')],
  ];
  test.each(forms)('a good list in another form: %s', async (_name, text) => {
    putText(text());
    expect(await readKeyFile(file, { from: prefix, owner: uid })).toHaveProperty('keys');
    await refusedBothWays(NOT_A_LIST);
  });
});

describe('what it is given, and what it trusts', () => {
  test.each(['Shop', 'shop_2', 'a'.repeat(21), '-shop', '../shop', ''])('the id %j cannot have a key file', async (id) => {
    await refusedBothWays(BAD_ID, { project: id });
  });

  test.each(['No/Such_Place', '../zoneinfo/UTC', '/etc/hosts', 'Pacific', 'zone.tab', 'Etc/GMT+5', ''])('the zone %j is refused', async (zone) => {
    await refusedBothWays(BAD_ZONE, { zone });
  });

  test("the sessions' user does not exist", async () => {
    await refusedBothWays(NO_USER, { user: 'no-such-user-9x' });
  });

  test("the sessions' user is root", async () => {
    await refusedBothWays(IS_ROOT, { user: 'root' });
  });

  test("the sessions' user is the one who runs it", async () => {
    await refusedBothWays(IS_RUNNER, { user: userInfo().username });
  });

  test('its own file is a link', async () => {
    const link = join(prefix, 'dist', 'linked-install');
    symlinkSync(installer, link);
    await refusedBothWays(selfLink(link), { script: link });
  });

  test('a folder above its own file is a link', async () => {
    const link = join(prefix, 'linked-dist');
    symlinkSync(join(prefix, 'dist'), link);
    await refusedBothWays(selfLink(link), { script: join(link, 'mac', 'install', 'answer-keys-install') });
  });

  test.each(['dist/mac/install/answer-keys-install', 'dist/mac/install', 'dist'])('%s can be written by others', async (rel) => {
    chmodSync(join(prefix, rel), 0o775);
    await refusedBothWays(selfChangeable(join(prefix, rel)));
  });

  test("out of a project's node_modules it does not run", async () => {
    const script = copyInstaller(folders(prefix, 'shop-project/node_modules/wideawake/mac/install'));
    await refusedBothWays(IN_MODULES, { script });
  });

  test('--as-is without --prefix', async () => {
    await refused(NEEDS_PREFIX, () => bare({ args: ['--as-is', '--project', 'shop', '--zone', ZONE, '--sessions-user', 'daemon'] }));
  });

  test('--prefix without --as-is', async () => {
    await refused(PREFIX_ALONE, () => bare({ args: ['--prefix', prefix, '--project', 'shop', '--zone', ZONE, '--sessions-user', 'daemon'] }));
  });

  test('with --as-is, its own file outside the prefix', async () => {
    const script = copyInstaller(temp());
    await refusedBothWays(OUTSIDE_PREFIX, { script });
  });

  test('an entry that allows on Library', async () => {
    expect(spawnSync('/bin/chmod', ['+a', 'everyone allow add_file', join(prefix, 'Library')]).status).toBe(0);
    await refusedBothWays(changeable(join(prefix, 'Library')));
  });

  test('a folder above Wideawake, inside the prefix, can be written by others', async () => {
    chmodSync(join(prefix, 'Library'), 0o775);
    await refusedBothWays(changeable(join(prefix, 'Library')));
  });

  // The prefix is above its own file too, and that check comes first.
  test('the prefix itself can be written by others', async () => {
    chmodSync(prefix, 0o775);
    await refusedBothWays(selfChangeable(prefix));
  });

  test.each([
    ['dist/mac/install/answer-keys-install', 'write'],
    ['dist/mac/install', 'add_file'],
  ])('an entry that allows on its own %s', async (rel, right) => {
    expect(spawnSync('/bin/chmod', ['+a', `everyone allow ${right}`, join(prefix, rel)]).status).toBe(0);
    await refusedBothWays(selfChangeable(join(prefix, rel)));
  });

  test('a deny entry on its own file and folder does not stop it', async () => {
    for (const rel of ['dist/mac/install/answer-keys-install', 'dist/mac/install']) expect(spawnSync('/bin/chmod', ['+a', 'everyone deny chown', join(prefix, rel)]).status).toBe(0);
    await ok(() => put_in(A));
  });

  // Run by root this row would be a real run, so it is left out there.
  test.skipIf(uid === 0)('without --as-is and --prefix, an ordinary user is told to use sudo and is asked nothing', async () => {
    const args = ['--project', 'shop', '--zone', ZONE, '--sessions-user', 'daemon'];
    const envs: Record<string, string>[] = [{}, { SUDO_UID: '501' }];
    for (const env of envs) {
      for (const more of [[], ['--end']]) {
        const before = snapshot();
        const r = await bare({ args: [...args, ...more], env });
        expect({ code: r.code, out: r.out, err: r.err }).toEqual({ code: 1, out: '', err: NEEDS_SUDO });
        expect(snapshot()).toEqual(before);
      }
    }
  });
});

describe('arguments that are not the usage', () => {
  const testForm = () => ['--as-is', '--prefix', prefix];
  const id = ['--project', 'shop'];
  const zone = ['--zone', ZONE];
  const user = ['--sessions-user', 'daemon'];
  const cases: [string, () => string[]][] = [
    ['no --project', () => [...testForm(), ...zone, ...user]],
    ['no --zone', () => [...testForm(), ...id, ...user]],
    ['no --sessions-user', () => [...testForm(), ...id, ...zone]],
    ['nothing but the test form', () => testForm()],
    ['an unknown option', () => [...testForm(), ...id, ...zone, ...user, '--force']],
    ['a word that belongs to no option', () => [...testForm(), ...id, ...zone, ...user, 'shop']],
    ['no value after --project', () => [...testForm(), ...zone, ...user, '--project']],
    ['no value after --zone', () => [...testForm(), ...id, ...user, '--zone']],
    ['no value after --sessions-user', () => [...testForm(), ...id, ...zone, '--sessions-user']],
    ['no value after --prefix', () => ['--as-is', ...id, ...zone, ...user, '--prefix']],
    ['--project twice', () => [...testForm(), ...id, ...zone, ...user, ...id]],
    ['--zone twice', () => [...testForm(), ...id, ...zone, ...user, ...zone]],
    ['--sessions-user twice', () => [...testForm(), ...id, ...zone, ...user, ...user]],
    ['--prefix twice', () => [...testForm(), '--prefix', prefix, ...id, ...zone, ...user]],
    ['--as-is twice', () => [...testForm(), '--as-is', ...id, ...zone, ...user]],
    ['--end twice', () => [...testForm(), ...id, ...zone, ...user, '--end', '--end']],
  ];
  test.each(cases)('%s gives the usage and code 2', async (_name, args) => {
    put([entry(A, '2026-01-01')]);
    const before = snapshot();
    const r = await bare({ args: args() });
    expect({ code: r.code, out: r.out, err: r.err }).toEqual({ code: 2, out: '', err: USAGE });
    expect(snapshot()).toEqual(before);
  });
});

describe('an input that ends at a question', () => {
  test('at the first: the line of an empty code', async () => {
    await refused(NOT_A_CODE, async () => {
      const run = start();
      expect(await run.sees(Q_CODE)).toBe(true);
      run.child.stdin.end();
      return run.done;
    });
    expect(existsSync(lib)).toBe(false);
  });

  test('at the second: the line of an empty key', async () => {
    put([entry(B, '2026-01-01')]);
    await refused(NOT_A_KEY, async () => {
      const run = start();
      expect(await run.sees(Q_CODE)).toBe(true);
      run.child.stdin.write(`${A.fingerprint}\n`);
      expect(await run.sees(Q_KEY)).toBe(true);
      run.child.stdin.end();
      return run.done;
    });
  });
});

// As when the window is closed, or the program that shows the output has ended. The list is then the old one or the new one, whole.
describe('an output that closes', () => {
  const WAS = 'made-up:settings=1:before=2';
  const SET = '-icanon -isig -iexten -ixon -echo icrnl -inlcr -igncr min 1 time 0';
  type Way = 'a pipe' | 'a terminal';

  // Each run has a group of its own, and what is left of it is ended after the row, also when the row failed.
  const groups = new Set<number>();
  afterEach(() => {
    for (const pid of groups) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // Nothing of it is left.
      }
    }
    groups.clear();
  });

  /** Changes one place in the copy of the installer under the prefix. */
  function change(from: string, to: string): void {
    const parts = readFileSync(installer, 'utf8').split(from);
    expect(parts, from).toHaveLength(2);
    writeFileSync(installer, parts.join(to));
  }
  /** The copy takes its input for a terminal, with a stand-in for stty that notes how it is called. What a terminal does is shown in answer-keys-terminal.test.ts. */
  function standIn(): () => string[] {
    const [tool, log] = [join(home, 'stty'), join(home, 'stty-calls')];
    writeFileSync(tool, `#!/bin/sh\necho "$*" >> '${log}'\n[ "$1" != -g ] || echo '${WAS}'\n`, { mode: 0o755 });
    change('STTY=/bin/stty\n', `STTY=${tool}\n`);
    change('  [[ -t 0 ]] || return 0\n', '');
    return () => (existsSync(log) ? readFileSync(log, 'utf8').trimEnd().split('\n') : []);
  }

  /** Answers what is asked before `word`; when that is out, closes the standard output, or every end, and then types `then`. */
  async function closing(answers: [string, string][], word: string, all: boolean, then = '') {
    const child = spawn(installer, argsOf({}), { env: { PATH: '/usr/bin:/bin', HOME: home }, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    groups.add(child.pid!);
    const todo = [...answers];
    let [out, err, closed] = ['', '', 0];
    const ended = new Promise<{ code: number | null; at: number }>((res) => child.on('exit', (code) => res({ code, at: Date.now() })));
    child.stdin.on('error', () => undefined);
    child.stderr.on('data', (d) => (err = (err + d).slice(0, 2000)));
    child.stdout.on('data', (d) => {
      out += d;
      while (todo.length > 0 && out.includes(todo[0]![0])) child.stdin.write(todo.shift()![1]);
      if (closed > 0 || todo.length > 0 || !out.includes(word)) return;
      closed = Date.now();
      child.stdout.destroy();
      if (all) for (const end of [child.stdin, child.stderr]) end.destroy();
      else if (then !== '') child.stdin.write(then);
    });
    const r = await Promise.race([ended, new Promise<null>((res) => setTimeout(() => res(null), 25_000))]);
    expect(closed, out).toBeGreaterThan(0);
    expect(r, `still running; ${err}`).not.toBeNull();
    // It ends in a second or two; the ten are for a busy machine.
    expect(r!.at - closed).toBeLessThan(10_000);
    return { code: r!.code, err };
  }

  /** The list is whole, is this one, and nothing lies beside it. */
  async function stands(list: Entry[]): Promise<void> {
    await holds(list);
    expect(readFileSync(file, 'utf8')).toBe(form(list));
    expect(readdirSync(project)).toEqual(['answer-keys.json']);
  }

  const old = () => [entry(A, '2026-01-01')];
  const replaced = (day: string) => [entry(A, '2026-01-01', day), entry(B, day)];
  const answers = (n: number): [string, string][] => ([[Q_CODE, `${B.fingerprint}\n`], [Q_KEY, `${B.spki}\n`]] as [string, string][]).slice(0, n);

  test.each([['a pipe'], ['a terminal']] as [Way][])('from %s, at the first question: 141 after the answer, nothing said, and the old list', async (way) => {
    const calls = way === 'a terminal' ? standIn() : undefined;
    put(old());
    expect(await closing(answers(0), Q_CODE, false, `${B.fingerprint}\n`)).toEqual({ code: 141, err: '' });
    await stands(old());
    if (calls) expect(calls()).toEqual(['-g', SET, WAS]);
  });

  // From a pipe nothing is printed between the key and the last lines, so the closed output is met only there.
  test('from a pipe, at the second question: 141 after the answer, nothing said, and the new list', async () => {
    put(old());
    const day = today();
    expect(await closing(answers(1), Q_KEY, false, `${B.spki}\n`)).toEqual({ code: 141, err: '' });
    await stands(replaced(day));
  });

  test('from a terminal, at the second question: 141 at the first character, nothing said, and the old list', async () => {
    const calls = standIn();
    put(old());
    expect(await closing(answers(1), Q_KEY, false, `${B.spki}\n`)).toEqual({ code: 141, err: '' });
    await stands(old());
    expect(calls()).toEqual(['-g', SET, WAS]);
  });

  test.each([['a pipe'], ['a terminal']] as [Way][])('from %s, while the last lines are printed: 141, nothing said, and the new list', async (way) => {
    const calls = way === 'a terminal' ? standIn() : undefined;
    // The copy waits after its first line, so that the output is closed before the others.
    change('print -r -- "today: $TODAY ($ZONE)"\n', 'print -r -- "today: $TODAY ($ZONE)"\n/bin/sleep 1\n');
    put(old());
    const day = today();
    expect(await closing(answers(2), 'today: ', false)).toEqual({ code: 141, err: '' });
    await stands(replaced(day));
    if (calls) expect(calls()).toEqual(['-g', SET, WAS]);
  });

  test.each([['a pipe', 'first', 0], ['a pipe', 'second', 1], ['a terminal', 'first', 0], ['a terminal', 'second', 1]] as [Way, string, number][])('from %s, the input and both outputs close at the %s question: it ends by itself, and the old list stands', async (way, _which, n) => {
    const calls = way === 'a terminal' ? standIn() : undefined;
    put(old());
    expect((await closing(answers(n), n === 0 ? Q_CODE : Q_KEY, true)).code).toBe(141);
    await stands(old());
    if (calls) expect(calls()).toEqual(['-g', SET, WAS]);
  });
});
