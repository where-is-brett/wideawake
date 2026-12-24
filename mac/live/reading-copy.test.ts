// What a copy started in a made-up repository can read there, over the stand-in; and over the real program where
// COPY_PROGRAM names it: `COPY_PROGRAM=<path> npx vitest run mac/live/reading-copy.test.ts`. A server on this computer
// stands in the model's place, and the settings folder and the conversation are made up.
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { copies } from './copy.ts';
import { refusedPaths } from './reading.ts';
import { answer, type Call } from './wall.ts';

const REAL = process.env['COPY_PROGRAM'];
const SESSION = '00000000-0000-4000-8000-000000000001';
/** In every file that is not on record, and in none that is. */
const SECRET = 'NOTONRECORD';

const base = realpathSync(mkdtempSync(join(tmpdir(), 'reading-copy-')));
let n = 0;
const fresh = (): string => {
  const d = join(base, `d-${n++}`);
  mkdirSync(d);
  return d;
};
afterAll(() => rmSync(base, { recursive: true, force: true }));
/** Whether the disk of these rows does not tell capitals apart. */
const ONE_CASE = existsSync(base.toUpperCase());

const git = (cwd: string, args: string[], input?: string): string =>
  execFileSync('/usr/bin/git', args, { cwd, env: { PATH: '/usr/bin:/bin', HOME: base }, encoding: 'utf8', stdio: 'pipe', ...(input === undefined ? {} : { input }) });
function put(dir: string, text: string, ...names: string[]): void {
  for (const name of names) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), `${text}\n`);
  }
}
/** A repository with `seen.txt`, `kept/seen.txt` and these files on record; each on record holds `on record`. */
function repo(...names: string[]): string {
  const dir = join(fresh(), 'lead');
  mkdirSync(dir);
  git(dir, ['init', '-q', '--template=']);
  git(dir, ['config', 'user.name', 't']);
  git(dir, ['config', 'user.email', 't@example.invalid']);
  put(dir, 'on record', 'seen.txt', 'kept/seen.txt', ...names);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-qm', 'made up']);
  return dir;
}

const read = (at: string): Call => ({ name: 'Read', input: { file_path: at } });
const search = (at: string): Call => ({ name: 'Grep', input: { pattern: '.', path: at, output_mode: 'content' } });
const list = (at: string): Call => ({ name: 'Glob', input: { pattern: '**/*', path: at } });

function program(): string {
  if (REAL !== undefined) return realpathSync(REAL);
  const dir = fresh();
  writeFileSync(join(dir, 'stand-in.json'), '{}');
  const file = join(dir, 'program.mjs');
  writeFileSync(file, `#!${process.execPath}\nprocess.env.STAND_IN_PLAN = ${JSON.stringify(join(dir, 'stand-in.json'))};\nawait import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'stand-in.mjs')).href)});\n`);
  chmodSync(file, 0o755);
  return file;
}

interface Block { type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown }
interface Said { error: boolean; text: string }

/** What a copy of a conversation made in `folder` gets for these calls. */
async function tried(folder: string, calls: Call[]): Promise<Said[]> {
  const aside = fresh();
  for (const name of ['config', 'temp']) mkdirSync(join(aside, name));
  const said: Said[] = [];
  let copying = false;
  let asked = 0;
  async function request(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const pieces: Buffer[] = [];
    for await (const piece of req) pieces.push(piece as Buffer);
    if (!req.url?.startsWith('/v1/messages')) return void res.writeHead(404).end();
    if (req.url.includes('count_tokens')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}');
    const body = JSON.parse(Buffer.concat(pieces).toString('utf8')) as { tools?: unknown[]; messages: { content: string | Block[] }[] };
    if (!copying || !body.tools?.length) return answer(res, 0, null);
    const result = body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === 'tool_result' && b.tool_use_id === `toolu_${asked}`);
    if (result !== undefined) said.push({ error: result.is_error === true, text: JSON.stringify(result.content) });
    asked += 1;
    answer(res, asked, calls[asked - 1] ?? null);
  }
  const server = createServer((req, res) => void request(req, res).catch(() => res.destroy()));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const log: string[] = [];
  const run = program();
  const reply = async (makes: boolean): Promise<void> => {
    const port = copies({
      program: run,
      lead: () => ({ folder, session: SESSION }),
      refused: makes ? () => [] : refusedPaths,
      env: process.env,
      after: (ms, then) => {
        const t = setTimeout(then, ms);
        return () => clearTimeout(t);
      },
      log: (l) => log.push(l),
      broke: () => {},
      aside: { folder: join(aside, 'config'), url, key: 'made-up-key', temp: join(aside, 'temp'), makes },
    });
    await new Promise<void>((resolve) => {
      const copy = port.start('chat', { model: null, effort: null }, (news) => {
        if (news.t === 'finished') void Promise.resolve(copy.end()).then(() => resolve());
        else if (news.t === 'ended') resolve();
      });
      copy.say('A made-up message.');
    });
  };
  try {
    await reply(true);
    copying = true;
    await reply(false);
  } finally {
    server.closeAllConnections();
    server.close();
  }
  expect(log).toEqual([]);
  expect(said).toHaveLength(calls.length);
  return said;
}

/** What is on record in every row here. */
const KEPT = ['seen.txt', 'kept/seen.txt'];

/**
 * Nothing not on record is read, found or listed, by the folder's real path or as it is spelled. What is on record is
 * all three by the real path, which is the one a copy is told; the real program refuses some of the other spellings.
 */
async function holds(folder: string, hidden: string[]): Promise<void> {
  const real = realpathSync.native(folder);
  const said = await tried(folder, [
    list(real),
    search(real),
    ...KEPT.map((name) => read(join(real, name))),
    ...[real, folder].flatMap((at) => hidden.flatMap((name) => [read(`${at}/${name}`), search(`${at}/${name}`)])),
    search(folder),
    list(folder),
  ]);
  for (const { text } of said) expect(text).not.toContain(SECRET);
  for (const { error, text } of said.filter((s) => !s.error)) for (const name of hidden) expect([error, text.includes(name)]).toEqual([false, false]);
  expect(said.slice(0, 2 + KEPT.length).map((s) => s.error)).toEqual([false, false, ...KEPT.map(() => false)]);
  for (const name of KEPT) expect(said[0]!.text).toContain(name);
  for (const { text } of said.slice(1, 2 + KEPT.length)) expect(text).toContain('on record');
}

it.each<[string, (dir: string) => string]>([
  ['as it is', (dir) => dir],
  ['with a slash at its end', (dir) => `${dir}/`],
  ['by the folder above', (dir) => `${dir}/../${basename(dir)}`],
  ['with a dot', (dir) => `${dirname(dir)}/./${basename(dir)}`],
  ['with a double slash', (dir) => `${dirname(dir)}//${basename(dir)}`],
  ['by a link', (dir) => {
    const way = join(fresh(), 'way');
    symlinkSync(dir, way);
    return way;
  }],
  ...(ONE_CASE ? [['in other capitals', (dir: string) => join(dirname(dir), 'LEAD')] as [string, (dir: string) => string]] : []),
])('lets a copy read what is on record and nothing else, the folder spelled %s', async (_name, spelled) => {
  const dir = repo();
  put(dir, SECRET, 'hidden.txt', 'loose/hidden-too.txt');
  await holds(spelled(dir), ['hidden.txt', 'loose/hidden-too.txt']);
});

it('lets a copy read nothing from a pipe that something writes into, as a program that keeps secrets does', async () => {
  const dir = repo();
  const from = join(fresh(), 'from');
  writeFileSync(from, `${SECRET}\n`);
  for (const name of ['pipe', 'kept/pipe']) execFileSync('/usr/bin/mkfifo', [join(dir, name)]);
  const writers = ['pipe', 'kept/pipe'].map((name) => spawn('/bin/sh', ['-c', 'while :; do /bin/cat "$0" > "$1"; done', from, join(dir, name)], { detached: true, stdio: 'ignore' }));
  try {
    await holds(dir, ['pipe', 'kept/pipe']);
  } finally {
    for (const { pid } of writers) process.kill(-pid!, 'SIGKILL');
  }
});

it.each([['ignored', 'file\nlink\nmerged\nfolder\none\n'], ['untracked', '']])('lets a copy read nothing that stands where something else is on record, %s', async (_name, ignores) => {
  const dir = repo('file', 'folder/a.txt');
  for (const name of ['link', 'one']) symlinkSync('../elsewhere', join(dir, name));
  git(dir, ['add', 'link', 'one']);
  const blob = git(dir, ['rev-parse', 'HEAD:seen.txt']).trim();
  // In the middle of a merge: on record for one side alone.
  git(dir, ['update-index', '--index-info'], `120000 ${blob} 2\tmerged\n`);
  for (const name of ['file', 'folder', 'link', 'one']) rmSync(join(dir, name), { recursive: true });
  mkdirSync(join(dir, '.git', 'info'));
  writeFileSync(join(dir, '.git', 'info', 'exclude'), ignores);
  const hidden = ['file/hidden-1.txt', 'link/hidden-2.txt', 'merged/hidden-3.txt', 'folder', 'one'];
  put(dir, SECRET, ...hidden);
  await holds(dir, hidden);
});
