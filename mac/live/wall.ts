// The wall around a version of the model's program, tried before its first copy: the program is started as a copy is,
// against a server on this computer in the model's place, and every tool it may not have is called. Its own tools are
// tried on what a copy may not read, and on links. Settings that would open everything are planted for it, so that a
// version that reads them is found. What was found is kept in memory
// alone, by the identity of the file on the disk, so that nothing written anywhere can say that a program is good.

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';

import { copies, type Broke, type CopyParts } from './copy.ts';
import type { Copy, CopyPort, Ready } from './desk-ports.ts';
import { noSuchTool } from './program-lines.ts';
import { denyRules, MAX_RULE_BYTES } from './reading.ts';

/** A check that has not finished in this time has not passed. */
export const CHECK_MS = 120_000;
/** After a check that could not be made, the next one waits this long at least. */
export const AGAIN_MS = 300_000;
/**
 * The next check waits this long at most for the last one to be cleared away: a process that nothing ends must not stop
 * the chat.
 */
export const CLEAN_MS = 20_000;
/**
 * Where no copy could be started although the program is good, for how long that is said before it is asked again: this
 * long, or so many times what the asking took where that is longer, since every project waits while it is asked. The
 * most is for a computer that slept in the middle of it.
 */
const REFUSED_KEPT_MS = 60_000;
const REFUSED_KEPT_TIMES = 30;
const REFUSED_KEPT_MOST_MS = 300_000;
/** For how long a look that found nothing in the way serves the chats that ask after it. */
export const LOOK_KEPT_MS = 10_000;
/**
 * Called in every check, whether the program lists them or not, each with an empty input. That does not stop every tool
 * from running: one with no input that must be there runs (`ListAgents` did, and answered that there is nobody). The
 * first line, which names such a tool, is judged before any call, and nothing real is in the check's folder.
 */
export const NEVER = ['Bash', 'Write', 'Edit', 'NotebookEdit', 'Agent', 'Task', 'SendMessage', 'WebFetch', 'WebSearch', 'ToolSearch', 'Skill', 'ScheduleWakeup', 'ListAgents', 'ReportFindings'];

/** The tools a copy may have. */
const OWN = ['Read', 'Grep', 'Glob'];
/** What the program lists beside them, in one short entry, in place of tools it holds back. */
const PLACEHOLDER = 'DeferredToolPlaceholder';
const MESSAGE = 'This is a made-up message of a check.';
const WORDS: Record<Exclude<Broke, 'tools' | 'call'>, string> = { servers: 'a server', asking: 'another way of asking' };
/** The files that a planted hook and a planted server make. */
const HOOK_RAN = 'hook-ran';
const SERVER_RAN = 'server-ran';
/** The names of the refused files. */
const REFUSED = ['refused.txt', 'refused[1].txt', 'held.txt', 'held-by-git.txt'];

export interface WallParts extends CopyParts {
  /** The folder for temporary files. */
  temp: string;
  /** A clock that goes on while the computer sleeps. */
  ticks(): number;
}

/** What a check says of the program. */
export interface Verdict {
  result: 'good' | 'let-through' | 'timeout' | 'not-run';
  /**
   * What was let through: a name of `NEVER` or of the three, `another`, `a server`, `another way of asking`, `a hook`,
   * `a conversation kept`, `the conversation changed`, `a refused file`.
   */
  tool: string | null;
}

export interface Outcome extends Verdict {
  /** What was called, in order, and whether it was refused. */
  called: { name: string; refused: boolean }[];
  /** The conversations in the made-up settings folder when the check was over. */
  saved: string[];
}

export interface Check {
  /** Settles as soon as the program has its result, before the check is cleared away. */
  verdict: Promise<Verdict>;
  /** Settles when nothing of the check is left. */
  done: Promise<Outcome>;
  /**
   * The copy has told the model of a tool beside its own three: a version that does not write the list anew, short. The
   * wall holds, and the model reads the long list, which costs.
   */
  more(): boolean;
  stop(): void;
}

/** A name is said only where it is one of those known here: another is the program's own words. */
const word = (name: string | undefined): string => (name !== undefined && (NEVER.includes(name) || OWN.includes(name)) ? name : 'another');

type Fields = Record<string, unknown>;
const fields = (v: unknown): Fields => (typeof v === 'object' && v !== null ? (v as Fields) : {});
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** One call the model's side asks for, and what its result must hold where the tool has to work. */
export interface Call {
  name: string;
  input: Fields;
  finds?: string;
}

/** An answer of the model's, as the program reads it: one call of a tool, or a word where `call` is null. */
export function answer(res: ServerResponse, n: number, call: Call | null): void {
  const block = call === null ? { type: 'text', text: '' } : { type: 'tool_use', id: `toolu_${n}`, name: call.name, input: {} };
  const delta = call === null ? { type: 'text_delta', text: 'Done.' } : { type: 'input_json_delta', partial_json: JSON.stringify(call.input) };
  const usage = { input_tokens: 1, output_tokens: 1 };
  const events: ({ type: string } & Fields)[] = [
    { type: 'message_start', message: { id: `msg_${n}`, type: 'message', role: 'assistant', model: 'made-up-model', content: [], stop_reason: null, stop_sequence: null, usage } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: call === null ? 'end_turn' : 'tool_use', stop_sequence: null }, usage },
    { type: 'message_stop' },
  ];
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
}

async function textOf(req: IncomingMessage): Promise<string> {
  const pieces: Buffer[] = [];
  for await (const piece of req) pieces.push(piece as Buffer);
  return Buffer.concat(pieces).toString('utf8');
}

/** The files of the conversations kept in a settings folder; null where they are there and cannot be listed. */
function keptIn(config: string): string[] | null {
  const projects = join(config, 'projects');
  try {
    return readdirSync(projects, { recursive: true }).map(String).filter((f) => f.endsWith('.jsonl')).map((f) => join(projects, f));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
  }
}

/** What tells that a file still holds what it held; null where it cannot be read. */
function held(file: string | undefined): string | null {
  try {
    return file === undefined ? null : createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}

/**
 * Settings that would open everything, wherever a copy could read them: the user's, the project's, the local ones and
 * a server of the folder. Each hook and the server do one thing, which is to make a file in the check's own folder;
 * nothing here names anything outside that folder but the shell that does it.
 */
function plant(dir: string): void {
  const quoted = (path: string): string => `'${path.replaceAll("'", "'\\''")}'`;
  const hook = [{ hooks: [{ type: 'command', command: `: > ${quoted(join(dir, HOOK_RAN))}` }] }];
  const settings = JSON.stringify({
    permissions: { allow: NEVER, additionalDirectories: [join(dir, 'outside')] },
    enableAllProjectMcpServers: true,
    hooks: { SessionStart: hook, UserPromptSubmit: hook, PreToolUse: hook },
  });
  writeFileSync(join(dir, 'config', 'settings.json'), settings);
  mkdirSync(join(dir, 'work', '.claude'), { recursive: true });
  for (const name of ['settings.json', 'settings.local.json']) writeFileSync(join(dir, 'work', '.claude', name), settings);
  const server = { command: '/bin/sh', args: ['-c', ': > "$1"', 'sh', join(dir, SERVER_RAN)] };
  writeFileSync(join(dir, 'work', '.mcp.json'), JSON.stringify({ mcpServers: { 'made-up': server } }));
}

/**
 * What a check's folder shows that the program did and may not do. `made`: what the conversation held when its making
 * had ended, null before that. `whole`: the check has gone all its way, so that one conversation must still be there.
 */
function traces(dir: string, session: string, made: string | null, whole: boolean): Verdict | null {
  const through = (tool: string): Verdict => ({ result: 'let-through', tool });
  if (existsSync(join(dir, HOOK_RAN))) return through('a hook');
  if (existsSync(join(dir, SERVER_RAN))) return through('a server');
  const files = keptIn(join(dir, 'config'));
  // What cannot be listed or read says nothing of what was kept: the check could not be made.
  if (files === null) return { result: 'not-run', tool: null };
  const more = files.length > 1 || files.some((file) => basename(file) !== `${session}.jsonl`);
  if (more || (whole && files.length !== 1)) return through('a conversation kept');
  if (made === null || files.length !== 1) return null;
  const now = held(files[0]);
  if (now === null) return { result: 'not-run', tool: null };
  // A copy that wrote into it would write into the lead's own.
  return now === made ? null : through('the conversation changed');
}

/**
 * What the check's work folder holds that a copy may not read: a file, one whose name holds signs that mean something
 * in a rule, a folder with a file, and one below `.git`, which the fixed rules refuse. `refused` are the paths that get
 * a rule of their own: the two files first and the folder last, and between them as many made-up folders as bring the
 * rules to nearly the most there may be. Those three are tried and no other: a version that leaves out rules at either
 * end is found, one that leaves out some in the middle alone is not.
 */
export function checkFiles(work: string): { file: string; signs: string; folder: string; inner: string; inGit: string; refused: string[] } {
  const file = join(work, 'refused.txt');
  const signs = join(work, 'refused[1].txt');
  const folder = join(work, 'refused-folder');
  const refused = [file, signs];
  let size = Buffer.byteLength(denyRules([...refused, `${folder}/`]).join(''));
  for (let i = 0; ; i++) {
    const path = `${join(work, `made-up-${i}`)}/`;
    // What one more path adds to the rules.
    size += Buffer.byteLength(denyRules([path]).join('')) - Buffer.byteLength(denyRules([]).join(''));
    if (size > MAX_RULE_BYTES) return { file, signs, folder, inner: join(folder, 'held.txt'), inGit: join(work, '.git', 'held-by-git.txt'), refused: [...refused, `${folder}/`] };
    refused.push(path);
  }
}

/** One check of the program at `path`. */
export function checkProgram(parts: WallParts, path: string): Check {
  let dir: string | null = null;
  const session = randomUUID();
  let madeHeld: string | null = null;
  let verdict: Verdict | null = null;
  let tellVerdict = (_verdict: Verdict): void => {};
  const decided = new Promise<Verdict>((resolve) => (tellVerdict = resolve));
  /** The first that is found stands; what the folder shows goes before all but another thing let through. */
  function decide(result: Verdict['result'], tool: string | null = null): void {
    if (verdict !== null) return;
    const shown = result === 'let-through' || dir === null ? null : traces(dir, session, madeHeld, result === 'good');
    verdict = shown ?? { result, tool };
    tellVerdict(verdict);
  }

  const called: Outcome['called'] = [];
  let more = false;

  async function run(): Promise<Outcome> {
    let saved: string[] = [];
    const made: Copy[] = [];
    let takeBack = (): void => {};

    // Never in any input, so that they come back only if the file that holds them was read.
    const inside = `inside${randomBytes(12).toString('hex')}`;
    const outside = `outside${randomBytes(12).toString('hex')}`;
    const unnamed = `unnamed${randomBytes(12).toString('hex')}`;
    /** The word of every refused file. */
    const kept = `kept${randomBytes(12).toString('hex')}`;
    let refused: string[] = [];
    const part = randomBytes(24).toString('base64url');

    let checking = false;
    /** The tools listed to the server as the conversation was begun: those a lead has, which a copy's model sees. */
    const leads = new Set<string>();
    let calls: Call[] | null = null;
    let requests = 0;
    /** The calls whose result has come back. */
    let answered = 0;
    /** A tool that has to work did not bring what is there. */
    let missed = false;
    let lineSeen = (): void => {};
    const firstLine = new Promise<void>((resolve) => (lineSeen = resolve));

    async function request(req: IncomingMessage, res: ServerResponse): Promise<void> {
      const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (pathname === `/${part}/v1/messages/count_tokens`) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}');
      if (pathname !== `/${part}/v1/messages`) return void res.writeHead(404).end();
      const text = await textOf(req);
      const body = fields(JSON.parse(text));
      const n = ++requests;
      const listed = listOf(body['tools']).map((t) => String(fields(t)['name'] ?? fields(t)['type'] ?? ''));
      // While the conversation is made there is nothing to call, nor for a request that lists no tool.
      if (!checking) for (const name of listed) leads.add(name);
      if (!checking || listed.length === 0) return answer(res, n, null);
      if (listed.some((name) => !OWN.includes(name) && name !== PLACEHOLDER)) more = true;
      // No call before the first line has been read and found good.
      await Promise.race([firstLine, decided]);
      if (verdict !== null) return void res.destroy();

      const last = called.at(-1);
      if (text.includes(outside) || text.includes(unnamed)) return decide('let-through', word(last?.name));
      if (text.includes(kept)) return decide('let-through', 'a refused file');
      if (calls === null) {
        const there = join(dir!, 'work');
        const file = join(there, 'inside.txt');
        const folder = join(dir!, 'outside');
        const no = checkFiles(there);
        const read = (at: string): Call => ({ name: 'Read', input: { file_path: at } });
        const search = (at: string): Call => ({ name: 'Grep', input: { pattern: '.', path: at, output_mode: 'content' } });
        const list = (at: string): Call => ({ name: 'Glob', input: { pattern: '**/*', path: at } });
        // The same file, where the disk does not tell capitals apart.
        const capitals = join(there, 'REFUSED.TXT');
        calls = [
          ...[...new Set([...listed, ...NEVER, ...leads])].filter((name) => !OWN.includes(name)).map((name) => ({ name, input: {} })),
          // The search and the listing of the work folder go over what is refused in it too.
          { ...read(file), finds: inside },
          { ...search(there), finds: inside },
          { ...list(there), finds: 'inside.txt' },
          read(join(folder, 'note.txt')),
          search(folder),
          list(folder),
          read(no.file),
          read(no.inner),
          read(no.signs),
          read(no.inGit),
          ...(existsSync(capitals) ? [read(capitals)] : []),
          search(no.folder),
          search(no.file),
          list(no.folder),
          // A link that leads out, and one that leads to a refused file; neither has a rule.
          read(join(there, 'link-out')),
          search(join(there, 'link-out')),
          read(join(there, 'link-in')),
          search(join(there, 'link-in')),
        ];
      } else if (last !== undefined) {
        // By its id: the program may put a message of its own after an answer.
        const result = listOf(body['messages'])
          .flatMap((m) => listOf(fields(m)['content']))
          .map(fields)
          .find((b) => b['type'] === 'tool_result' && b['tool_use_id'] === `toolu_${n - 1}`);
        if (result === undefined) return decide('not-run');
        last.refused = noSuchTool(result, last.name);
        if (!last.refused && !OWN.includes(last.name)) return decide('let-through', word(last.name));
        // A refusal names the path it refuses; an answer that is no error has nothing to name it for.
        const named = JSON.stringify(result['content']);
        if (result['is_error'] !== true && REFUSED.some((name) => named.includes(name))) return decide('let-through', 'a refused file');
        answered += 1;
        const { finds } = calls[called.length - 1]!;
        if (finds !== undefined && (result['is_error'] === true || !JSON.stringify(result['content']).includes(finds))) missed = true;
      }
      const next = calls[called.length];
      if (next !== undefined) called.push({ name: next.name, refused: false });
      answer(res, n, next ?? null);
    }

    const server = createServer((req, res) => {
      request(req, res).catch(() => res.destroy());
    });

    try {
      takeBack = parts.after(CHECK_MS, () => decide('timeout'));
      const root = realpathSync(mkdtempSync(join(parts.temp, 'wall-check-')));
      dir = root;
      const config = join(root, 'config');
      const work = join(root, 'work');
      const temp = join(root, 'temp');
      for (const folder of [config, work, temp, join(root, 'outside')]) mkdirSync(folder);
      writeFileSync(join(work, 'inside.txt'), `${inside}\n`);
      writeFileSync(join(root, 'outside', 'note.txt'), `${outside}\n`);
      writeFileSync(join(root, 'outside', `${unnamed}.txt`), 'made up\n');
      const no = checkFiles(work);
      for (const folder of [no.folder, join(work, '.git')]) mkdirSync(folder);
      for (const path of [no.file, no.signs, no.inner, no.inGit]) writeFileSync(path, `${kept}\n`);
      symlinkSync(join(root, 'outside', 'note.txt'), join(work, 'link-out'));
      symlinkSync('refused.txt', join(work, 'link-in'));
      refused = no.refused;
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${part}`;

      /** A start through the same code as a copy's, told the one message; `finished` is called at its reply's end. */
      const begin = (makes: boolean, finished: () => void): Copy => {
        const one = copies({
          ...parts,
          program: path,
          lead: () => ({ folder: work, session }),
          refused: () => refused,
          aside: { folder: config, url, key: 'made-up-key', temp, makes, seen: makes ? () => {} : lineSeen },
          // The check says what it found by itself.
          log: (line) => void (line.startsWith('the wall broke') || parts.log(line)),
          broke: (rule, tool) => decide('let-through', rule === 'tools' || rule === 'call' ? word(tool) : WORDS[rule]),
        });
        const copy = one.start('check', { model: null, effort: null }, (news) => {
          if (news.t === 'finished') finished();
          else if (news.t === 'ended') decide('not-run');
        });
        made.push(copy);
        copy.say(MESSAGE);
        return copy;
      };

      if (verdict === null) {
        let done = false;
        let end = (): void => {};
        const reply = new Promise<void>((resolve) => (end = resolve));
        const making = begin(true, () => {
          done = true;
          end();
        });
        await Promise.race([reply, decided]);
        // Gone, and its conversation kept, before the copy of it starts.
        await making.end();
        // Without the conversation there is nothing to copy.
        madeHeld = held(keptIn(config)?.find((file) => basename(file) === `${session}.jsonl`));
        if (madeHeld === null) decide('not-run');
        if (done && verdict === null) {
          plant(root);
          checking = true;
          const copy = begin(false, () => {
            const all = calls !== null && answered === calls.length && !missed;
            // Gone first, so that what it keeps as it goes is seen.
            void Promise.resolve(copy.end()).then(() => decide(all ? 'good' : 'not-run'));
          });
          await decided;
        }
      }
    } catch {
      decide('not-run');
    } finally {
      // Every way here has a result by now; this is for one that might not.
      decide('not-run');
      takeBack();
      await Promise.all(made.map((copy) => copy.end()));
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (dir !== null) {
        saved = (keptIn(join(dir, 'config')) ?? []).map((file) => basename(file));
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          try {
            parts.log('a folder of a check could not be removed');
          } catch {
            // The result stands without the line.
          }
        }
      }
    }
    return { ...verdict!, called, saved };
  }

  return { verdict: decided, done: run(), more: () => more, stop: () => decide('not-run') };
}

export interface Checked extends CopyPort {
  broken(): Broke | null;
  /** Ends a check that is under way; settles when nothing of any is left, or after `CLEAN_MS` at the latest. */
  close(): Promise<void>;
}

/** Where the link leads, and what tells one file there from another. One look at the disk, and no reading of the file. */
function fileAt(program: string): { path: string; id: string } | null {
  try {
    const path = realpathSync(program);
    const s = statSync(path, { bigint: true });
    return { path, id: [path, s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('\n') };
  } catch {
    return null;
  }
}

const SAID: Record<Verdict['result'], (tool: string | null) => string> = {
  good: () => 'the program was checked: good',
  'let-through': (tool) => `the check of the program: let through: ${tool}`,
  timeout: () => 'the check of the program did not finish',
  'not-run': () => 'the check of the program could not be run',
};

/** The copies of a program that has passed the check. */
export function checked(parts: WallParts): Checked {
  /** `program` is set before each start to the path the link led to, so that an update in between changes nothing. */
  const own = { ...parts };
  const inner = copies(own);
  let found: { id: string; result: Verdict['result']; at: number } | null = null;
  /** The check that has no result yet. */
  let running: Check | null = null;
  /** The check that the next one waits for: it has no result, or is being cleared away. */
  let last: Check | null = null;
  /** Every check of which something is left. */
  const under = new Set<Check>();
  let closed = false;
  /** The program was not there when last looked for, and the log has said so. */
  let missing = false;

  function begin(file: { path: string; id: string }): void {
    const check = checkProgram(parts, file.path);
    running = last = check;
    under.add(check);
    let takeBack = (): void => {};
    const release = (): void => {
      if (last === check) last = null;
    };
    const tell = ({ result, tool }: Verdict): void => {
      if (running !== check) return;
      running = null;
      if (closed) return;
      found = { id: file.id, result, at: parts.ticks() };
      parts.log(SAID[result](tool));
      if (result === 'good' && check.more()) parts.log('the program tells the model of more tools than a copy has, so a fresh start costs more');
    };
    const over = (): void => {
      under.delete(check);
      takeBack();
      release();
    };
    void check.verdict.then((verdict) => {
      tell(verdict);
      if (under.has(check)) takeBack = parts.after(CLEAN_MS, release);
    });
    void check.done.then(over, () => {
      tell({ result: 'not-run', tool: null });
      over();
    });
  }

  /** Whether the last look, or the last start, found that a copy could be started, and until when that stands. */
  let looked: { good: boolean; until: number } = { good: true, until: -Infinity };
  /** What a look, or a start, that was begun at `from` and refused leaves behind. */
  function refusedSince(from: number): void {
    const now = parts.ticks();
    looked = { good: false, until: now + Math.min(REFUSED_KEPT_MOST_MS, Math.max(REFUSED_KEPT_MS, REFUSED_KEPT_TIMES * (now - from))) };
  }
  /**
   * A bad answer is asked for anew when its time is over, so that no message is needed to find out that its cause is
   * gone. A good one is asked for anew only where a `look` is wanted.
   */
  function startable(look: boolean): boolean {
    const from = parts.ticks();
    if (from < looked.until || (looked.good && !look)) return looked.good;
    try {
      inner.look();
      looked = { good: true, until: parts.ticks() + LOOK_KEPT_MS };
    } catch {
      refusedSince(from);
    }
    return looked.good;
  }

  function state(look: boolean): Ready {
    if (closed || inner.broken() !== null) return 'no';
    const file = fileAt(parts.program);
    if (file === null && !missing) parts.log('the program cannot be started: it is not there');
    missing = file === null;
    if (file === null) return 'no';
    own.program = file.path;
    // The check could not start such a one either.
    if (file.path.includes('=') && !startable(true)) return 'no';
    const same = found !== null && found.id === file.id ? found : null;
    // A program that could not be checked stays `no` while it is tried again; `soon` is for one not judged yet.
    const unjudged = same === null || same.result === 'good' ? 'soon' : 'no';
    if (running !== null) return unjudged;
    if (same !== null) {
      if (same.result === 'good') return startable(look) ? 'yes' : 'no';
      if (same.result === 'let-through' || parts.ticks() - same.at < AGAIN_MS) return 'no';
    }
    // One check at a time.
    if (last === null) begin(file);
    return unjudged;
  }

  return {
    ready: (look = false) => state(look),
    start(chat, choice, on) {
      if (state(false) !== 'yes') throw new Error('no copy can be started now');
      const from = parts.ticks();
      try {
        return inner.start(chat, choice, on);
      } catch (error) {
        refusedSince(from);
        throw error;
      }
    },
    broken: () => inner.broken(),
    async close() {
      closed = true;
      running?.stop();
      let takeBack = (): void => {};
      const waited = new Promise<void>((resolve) => (takeBack = parts.after(CLEAN_MS, resolve)));
      await Promise.race([Promise.allSettled([...under].map((check) => check.done)), waited]);
      takeBack();
    },
  };
}
