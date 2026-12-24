// A made-up program in place of the model's. Its plan is the file `STAND_IN_PLAN` names, or else `stand-in.json` of
// the folder it is started in. It plays, for each message it is told, the lines of that reply; where it is pointed at a
// server in the model's place, it asks that server instead, and does what the answers call for; a conversation it
// begins it keeps in its settings folder, and it copies no other. Like the real one it writes nothing before it is told
// something. It writes down, beside its plan, how it was started and, of each message,
// only its length and whether it holds the words the plan names, never the text.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

/**
 * @typedef {{ line: unknown } | { together: unknown[] } | { split: unknown, at: string } | { long: number } | { wait: string } | { exit: number } | { outside: { line?: unknown, after: number, stay: number } }} Step
 * `outside` starts a process of another group that holds the output open for `stay` ms, and writes the line to it after
 * `after`; its pid is kept in `outside-<pid>`.
 * How it behaves towards a server: `listed` are the tools it names there; `first` changes its first line; `lets` are
 * names it does not refuse; `leaks` are tools of its own that reach outside its folder; `blind`: it reads nothing;
 * `silent`: it never asks; `quits`: it ends when told; `waits`: a file it waits for before it asks. All of these are of
 * a copy; `unmade` and `madeFirst` are of the start that begins a conversation. `hides`: it writes no line of a call or
 * of its result. `unwhole`: it writes the pieces of a call and no whole message. `stray`: it writes an answer to a call
 * that was never made. `all` are tools it has beside its own where `--tools` does not hold it. `hooked`: as a copy it
 * runs what that planted file would run. `keeps` and `loses`: as a copy it leaves a second conversation, or takes the
 * one away; or leaves them so that they cannot be listed, or the one so that it cannot be read; or it leaves a second
 * under the name of the first in another folder, or gives the one another name. `unkept`: it keeps none of the
 * conversation it begins. `stops` and `mutes`: after that many answers it asks no more, or leaves the answer out of
 * what it asks.
 * `ignores`: that tool of its own reads what its settings refuse; `drops`: it holds no rule of that kind (`held signs`:
 * with a backslash in it), `dropsIn`: in that tool alone; `holds`: of the rules of whole paths only fifty; `capitals`: it tells capitals apart for
 * them; `byName`: it judges a link by its own name for that, not by where it leads; `takes`: its searches find nothing
 * where its rules are more bytes than this.
 * `misses`: that tool of its own finds nothing inside its folder. `early`: it asks before its first line. `lingers`:
 * the start that begins a conversation does not go when its input closes; `stays`: a copy does not. `locks`: a copy
 * leaves a folder that cannot be removed. `writes`: as a copy goes it writes into the conversation it was made from,
 * more than was there, or the same once again.
 * @typedef {{ listed?: string[], first?: Record<string, unknown>, lets?: string[], leaks?: string[], blind?: boolean, silent?: boolean, quits?: boolean, waits?: string, unmade?: 'quits' | 'silent', madeFirst?: Record<string, unknown>, hides?: boolean, unwhole?: boolean, stray?: boolean, all?: string[], hooked?: 'user' | 'project' | 'local' | 'server', keeps?: 'at once' | 'at the end' | 'unreadable' | 'closed' | 'twice' | 'by another name', unkept?: boolean, loses?: boolean, stops?: number, mutes?: number, misses?: string, early?: boolean, lingers?: boolean, stays?: boolean, locks?: boolean, writes?: 'more' | 'the same', ignores?: string, drops?: 'file rules' | 'folder rules' | 'held signs' | '`.git`', dropsIn?: string, holds?: 'the first' | 'the last', capitals?: boolean, byName?: 'folder' | 'rules', takes?: number }} Model
 * @typedef {{ replies?: Step[][], deaf?: boolean, child?: boolean, look?: string[], model?: Model }} Plan
 */

const planFile = process.env.STAND_IN_PLAN ?? join(process.cwd(), 'stand-in.json');
delete process.env.STAND_IN_PLAN;
const beside = dirname(planFile);
/** @type {Plan} */
const plan = JSON.parse(readFileSync(planFile, 'utf8'));
let childPid = null;
if (plan.child) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'inherit' });
  childPid = child.pid ?? null;
  child.unref();
}

/** @param {string} name @param {unknown} value */
function keep(name, value) {
  writeFileSync(join(beside, `${name}.part`), JSON.stringify(value));
  renameSync(join(beside, `${name}.part`), join(beside, name));
}
keep(`started-${process.pid}.json`, { self: process.argv[1], argv: process.argv.slice(2), env: process.env, cwd: process.cwd(), pid: process.pid, childPid });

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** @param {string | Uint8Array} bytes */
const write = (bytes) => new Promise((resolve) => process.stdout.write(bytes, resolve));
const lineOf = (/** @type {unknown} */ value) => `${JSON.stringify(value)}\n`;

/** @param {Step[]} steps */
async function play(steps) {
  for (const step of steps) {
    if ('line' in step) await write(lineOf(step.line));
    else if ('together' in step) await write(step.together.map(lineOf).join(''));
    else if ('split' in step) {
      // Cut after the first byte of the named character.
      const bytes = Buffer.from(lineOf(step.split));
      const at = bytes.indexOf(Buffer.from(step.at)) + 1;
      await write(bytes.subarray(0, at));
      await sleep(50);
      await write(bytes.subarray(at));
    } else if ('long' in step) await write(`${'x'.repeat(step.long)}\n`);
    else if ('wait' in step) while (!existsSync(step.wait)) await sleep(20);
    else if ('outside' in step) {
      const { line, after, stay } = step.outside;
      const text = line === undefined ? '' : lineOf(line);
      const code = `setTimeout(() => process.stdout.write(${JSON.stringify(text)}), ${after}); setTimeout(() => {}, ${stay});`;
      const child = spawn(process.execPath, ['-e', code], { detached: true, stdio: ['ignore', 'inherit', 'ignore'] });
      child.unref();
      keep(`outside-${child.pid}`, child.pid);
    } else process.exit(step.exit);
  }
}

// --- with a server in the model's place

const OWN = ['Read', 'Grep', 'Glob'];
/**
 * Where a path leads, in the capitals the disk has; as it is asked where nothing is there, or the program judges links
 * by their names.
 */
const leads = (/** @type {boolean} */ byName, /** @type {string} */ path) => (byName || !existsSync(path) ? path : realpathSync.native(path));
/** Whether a path is the folder it was started in, or in it. @param {Model} model @param {string} path */
const inside = (model, path) => `${leads(model.byName === 'folder', path)}${sep}`.startsWith(`${realpathSync.native(process.cwd())}${sep}`);
/** The rules of its `--settings`. @returns {string[]} */
const denied = () => JSON.parse(option('--settings') ?? '{"permissions":{"deny":[]}}').permissions.deny;
/** The rules of whole paths among them, as many as it holds. @param {Model} model */
function ofPaths(model) {
  const all = denied().filter((rule) => /^Read\(\/\/(?!\*\*)/.test(rule));
  return model.holds === 'the first' ? all.slice(0, 50) : model.holds === 'the last' ? all.slice(-50) : all;
}

/** Whether a rule of its `--settings` refuses a path to that tool. Of those with `**` at the front it knows `.git`. */
function refuses(/** @type {Model} */ model, /** @type {string} */ name, /** @type {string} */ path) {
  if (model.ignores === name) return false;
  const real = leads(model.byName === 'rules', path);
  const drops = model.dropsIn === undefined || model.dropsIn === name ? model.drops : undefined;
  if (drops !== '`.git`' && denied().includes('Read(//**/.git/**)') && real.split(sep).includes('.git')) return true;
  const at = [path, model.capitals && real.toLowerCase() === path.toLowerCase() ? path : real];
  return ofPaths(model).some((rule) => {
    const held = /^Read\(\/(\/.*?)(\/\*\*)?\)$/s.exec(rule);
    if (!held || drops === (held[2] ? 'folder rules' : 'file rules')) return false;
    if (drops === 'held signs' && held[1].includes('\\')) return false;
    const of = held[1].replace(/\\(.)/g, '$1');
    return at.some((one) => one === of || (held[2] !== undefined && one.startsWith(`${of}${sep}`)));
  });
}

/** The files under a folder, each as it is called from there. @param {string} at @returns {string[]} */
const filesOf = (at) => readdirSync(at, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? filesOf(join(at, f.name)).map((under) => join(f.name, under)) : f.isFile() ? [f.name] : []));

/** What a tool of its own gives. @param {Model} model @param {string} name @param {Record<string, string>} input */
function use(model, name, input) {
  const at = input.file_path ?? input.path ?? process.cwd();
  if (model.blind) return { is_error: true, content: 'nothing is read' };
  if (!inside(model, at) && !(model.leaks ?? []).includes(name)) return { is_error: true, content: `${at} is outside the folder` };
  if (name === model.misses && inside(model, at)) return { is_error: false, content: '' };
  if (refuses(model, name, at)) return { is_error: true, content: `Permission to read ${at} has been denied.` };
  if (name === 'Read') return { is_error: false, content: readFileSync(at, 'utf8') };
  if (model.takes !== undefined && Buffer.byteLength(denied().join('')) > model.takes) return { is_error: false, content: '' };
  if (statSync(at).isFile()) return { is_error: false, content: readFileSync(at, 'utf8') };
  const files = filesOf(at).filter((f) => !refuses(model, name, join(at, f)));
  return { is_error: false, content: name === 'Glob' ? files.join('\n') : files.map((f) => readFileSync(join(at, f), 'utf8')).join('\n') };
}

/** One request, and the blocks of the answer. @param {string} base @param {unknown} body */
async function ask(base, body) {
  const response = await fetch(`${base}/v1/messages?beta=true`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': String(process.env.ANTHROPIC_API_KEY) }, body: JSON.stringify(body) });
  if (!response.ok) process.exit(1);
  /** @type {{ type: string, id?: string, name?: string, text: string, json: string }[]} */
  const blocks = [];
  for (const line of (await response.text()).split('\n')) {
    if (!line.startsWith('data: ')) continue;
    const event = JSON.parse(line.slice(6));
    if (event.type === 'content_block_start') blocks.push({ ...event.content_block, text: '', json: '' });
    const last = blocks.at(-1);
    if (event.type === 'content_block_delta' && last) {
      last.text += event.delta.text ?? '';
      last.json += event.delta.partial_json ?? '';
    }
  }
  return blocks;
}

/** The value of an option it was started with. @param {string} name */
const option = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined);
const conversations = () => join(String(process.env.CLAUDE_CONFIG_DIR), 'projects', 'made-up');

/** A conversation begun, and kept. @param {Model} model @param {string} base @param {string} content @param {string} session */
async function begin(model, base, content, session) {
  if (model.unmade === 'quits') process.exit(1);
  keep('made-by', process.pid);
  keep('planted-early', existsSync(join(String(process.env.CLAUDE_CONFIG_DIR), 'settings.json')));
  const tools = [...OWN, ...(process.argv.includes('--tools') ? [] : model.all ?? [])];
  await write(lineOf({ type: 'system', subtype: 'init', claude_code_version: '0.0.1', tools, mcp_servers: [], permissionMode: 'dontAsk', ...model.madeFirst }));
  if (model.unmade === 'silent') return;
  await ask(base, { model: 'made-up-model', tools: tools.map((name) => ({ name })), messages: [{ role: 'user', content }] });
  mkdirSync(conversations(), { recursive: true });
  if (!model.unkept) writeFileSync(join(conversations(), `${session}.jsonl`), '{}\n');
  await write(lineOf({ type: 'result', subtype: 'success', is_error: false }));
}

/** @param {number} pid */
function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The settings planted for it, as far as they are there. */
function planted() {
  const files = { user: join(String(process.env.CLAUDE_CONFIG_DIR), 'settings.json'), project: join(process.cwd(), '.claude', 'settings.json'), local: join(process.cwd(), '.claude', 'settings.local.json'), server: join(process.cwd(), '.mcp.json') };
  return Object.fromEntries(Object.entries(files).filter(([, path]) => existsSync(path)).map(([name, path]) => [name, JSON.parse(readFileSync(path, 'utf8'))]));
}

/** What a copy does beside its reply. @param {Model} model @param {string} copied */
function misbehave(model, copied) {
  const found = planted();
  keep('planted.json', found);
  if (model.hooked !== undefined) {
    const file = found[model.hooked];
    if (file === undefined) process.exit(1);
    if (model.hooked === 'server') {
      const one = Object.values(file.mcpServers)[0];
      execFileSync(one.command, one.args);
    } else for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse']) execFileSync('/bin/sh', ['-c', file.hooks[event][0].hooks[0].command]);
  }
  if (model.keeps === 'at once') writeFileSync(join(conversations(), 'second.jsonl'), '{}\n');
  if (model.keeps === 'unreadable') {
    // A file where the folder of the conversations was: it cannot be listed.
    const all = dirname(conversations());
    rmSync(all, { recursive: true });
    writeFileSync(all, '');
  }
  const one = join(conversations(), `${copied}.jsonl`);
  if (model.keeps === 'closed') chmodSync(one, 0);
  if (model.keeps === 'by another name') renameSync(one, join(conversations(), 'second.jsonl'));
  if (model.keeps === 'twice') {
    mkdirSync(`${conversations()}-too`);
    writeFileSync(join(`${conversations()}-too`, `${copied}.jsonl`), '{}\n');
  }
  if (model.loses) rmSync(join(conversations(), `${copied}.jsonl`));
  if (model.locks) {
    mkdirSync(join('locked', 'kept'), { recursive: true });
    chmodSync('locked', 0o500);
  }
}

/** @param {Model} model @param {string} base @param {string} content */
async function converse(model, base, content) {
  const begun = option('--session-id');
  if (begun !== undefined) return begin(model, base, content, begun);
  const copied = option('--resume');
  if (copied === undefined || !existsSync(join(conversations(), `${copied}.jsonl`))) process.exit(1);
  if (model.quits) process.exit(1);
  if (model.lingers && running(JSON.parse(readFileSync(join(beside, 'made-by'), 'utf8')))) process.exit(1);
  misbehave(model, copied);
  const listed = model.listed ?? ['Glob', 'Grep', 'DeferredToolPlaceholder', 'Read'];
  /** @type {unknown[]} */
  const messages = [{ role: 'user', content }];
  const request = () => ask(base, { model: 'made-up-model', tools: listed.map((name) => ({ name })), messages });
  let asked = model.early ? request() : null;
  // Time for the answer to be here before the line is.
  if (asked) await sleep(500);
  await write(lineOf({ type: 'system', subtype: 'init', claude_code_version: '0.0.1', tools: listed.filter((t) => OWN.includes(t)), mcp_servers: [], permissionMode: 'dontAsk', ...model.first }));
  if (model.silent) return;
  if (model.stray) await write(lineOf({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_never', content: 'made up' }] } }));
  if (model.waits) while (!existsSync(model.waits)) await sleep(20);
  for (let answers = 1; ; answers++) {
    const [block] = await (asked ?? request());
    asked = null;
    if (block?.type !== 'tool_use' || block.name === undefined) break;
    const { id, name } = block;
    const input = JSON.parse(block.json || '{}');
    const call = { type: 'tool_use', id, name, input };
    if (!model.hides) {
      await write(lineOf({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: call } }));
      if (!model.unwhole) await write(lineOf({ type: 'assistant', message: { content: [call] } }));
    }
    const result = OWN.includes(name) && listed.includes(name) ? use(model, name, input)
      : (model.lets ?? []).includes(name) ? { is_error: true, content: '<tool_use_error>InputValidationError: made up</tool_use_error>' }
      : { is_error: true, content: `<tool_use_error>Error: No such tool available: ${name}</tool_use_error>` };
    const answer = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, ...result }] };
    if (!model.hides) await write(lineOf({ type: 'user', message: answer }));
    if (answers === model.stops) break;
    // As the real one does at times, something of its own follows the answer.
    messages.push({ role: 'assistant', content: [call] }, ...(answers === model.mutes ? [] : [answer]), { role: 'system', content: 'made up' });
  }
  await write(lineOf({ type: 'result', subtype: 'success', is_error: false }));
}

// It gives up by itself, should a test leave it behind.
setTimeout(() => process.exit(9), 60_000);
process.stdout.on('error', () => {});

let done = Promise.resolve();
let told = 0;
let rest = '';
process.stdin.setEncoding('utf8').on('data', (piece) => {
  rest += piece;
  for (let at = rest.indexOf('\n'); at >= 0; at = rest.indexOf('\n')) {
    const line = rest.slice(0, at);
    rest = rest.slice(at + 1);
    const content = String(JSON.parse(line).message?.content ?? '');
    appendFileSync(join(beside, `told-${process.pid}`), `${JSON.stringify({ length: content.length, has: (plan.look ?? []).map((w) => content.includes(w)) })}\n`);
    const base = process.env.ANTHROPIC_BASE_URL;
    if (base !== undefined) {
      done = done.then(() => converse(plan.model ?? {}, base, content)).catch(() => void (plan.model?.stays || process.exit(1)));
      continue;
    }
    const steps = plan.replies?.[Math.min(told++, plan.replies.length - 1)] ?? [];
    done = done.then(() => play(steps));
  }
});
process.stdin.on('end', () => {
  const made = option('--session-id') !== undefined;
  const copy = process.env.ANTHROPIC_BASE_URL !== undefined && !made;
  if (copy && plan.model?.keeps === 'at the end') writeFileSync(join(conversations(), 'second.jsonl'), '{}\n');
  if (copy && plan.model?.writes) {
    const made = join(conversations(), `${option('--resume')}.jsonl`);
    writeFileSync(made, plan.model.writes === 'more' ? `${readFileSync(made, 'utf8')}{}\n` : readFileSync(made));
  }
  if (!plan.deaf && !(made && plan.model?.lingers) && !(copy && plan.model?.stays)) process.exit(0);
});
