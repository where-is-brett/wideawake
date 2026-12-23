import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { answer, body, onSession } from './answers-body.ts';
import { HOST, stage1World } from './fake-site.ts';
import { smallDisplay } from './small-display.ts';
import { runZsh } from './harness.ts';

// The courier holds its waiting request open (a long poll) while it goes on sending local changes, and keeps today's chain as
// the fallback. Every run here is against the fake site, which can hold an answer (`.holds`) and give a body a call (`.bodies`).

type World = ReturnType<typeof stage1World>;

const MSG = '0123abcd-4567-89ab-cdef-0123456789ab';
const messages = (text = 'hello') =>
  `{"messages":[{"id":"${MSG}","item":"q-1","from":"owner","text":${JSON.stringify(text)},"at":"2026-12-03T10:00:00Z","pickedUpAt":null}]}`;
const reply = (k: number) => `${1700000000000 + k}-0123abcd-reply.json`;
const REPLY_BODY = '{"item":"q-1","text":"hello"}';
const waitingBody = (seq: number, o: { messages?: number; answers?: number; pendingKey?: number } = {}) =>
  JSON.stringify({ messages: o.messages ?? 0, answers: o.answers ?? 0, pendingKey: o.pendingKey ?? 0, seq });
const otherDisplay = { ...smallDisplay, built: { commit: 'def5678', at: smallDisplay.built.at } };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Polls `cond` every 25 ms; resolves with the time it first held, rejects after `ms`. */
async function until(cond: () => boolean, ms: number, what: string): Promise<number> {
  const end = Date.now() + ms;
  for (;;) {
    if (cond()) return Date.now();
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

/** One run, started and not waited for: the test goes on while it holds. */
function start(w: World) {
  const child = spawn('/usr/bin/env', ['-i', `PATH=${w.path}:/usr/bin:/bin`, `HOME=${w.home}`, '/bin/zsh', '-f', w.copy], {
    cwd: w.root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const done = new Promise<{ code: number | null; out: string; err: string }>((res) => child.on('close', (code) => res({ code, out, err })));
  return { done, kill: () => child.kill('SIGKILL') };
}

const count = (w: World, call: string) => w.count(call);
const waiting = (w: World) => w.count('GET waiting');
const POLL = / poll=(\d+)\/(\d+)\/(\S+) local=(\d+)$/;

interface Time { at: number; kind: 'start' | 'end'; call: string }
const times = (w: World): Time[] =>
  w.logFile('times.log').split('\n').filter((l) => l !== '').map((l) => {
    const [at, kind, ...rest] = l.split(' ');
    return { at: Number(at), kind: kind as 'start' | 'end', call: rest.join(' ') };
  });
const startsOf = (w: World, call: string) => times(w).filter((t) => t.kind === 'start' && t.call === call).map((t) => t.at);
const headersOf = (w: World, call: string) => w.headers().filter((h) => h.startsWith(`${call} `)).map((h) => h.slice(call.length + 1));

/** When the first waiting request started, and when the site answered it. */
function heldCall(w: World) {
  const at = (kind: Time['kind']) => times(w).find((t) => t.kind === kind && t.call === 'GET waiting')!.at;
  return { asked: at('start'), answered: at('end') };
}

function holds(w: World, ...lines: string[]) { w.can('GET_mac_waiting.holds', `${lines.join('\n')}\n`); }
function bodies(w: World, ...lines: string[]) { w.can('GET_mac_waiting.bodies', `${lines.join('\n')}\n`); }

describe('a site that ignores the hold: today\'s run', { timeout: 120_000 }, () => {
  it('makes today\'s calls in today\'s order, with the new headers on the waiting call only, and logs poll=1/0/0', () => {
    const w = stage1World();
    w.display(exampleDisplay);
    w.outbox(reply(1), REPLY_BODY);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['PUT display', 'POST replies', 'GET waiting']);
    const heads = headersOf(w, 'GET waiting');
    expect(heads).toContain('Wideawake-Courier: 2');
    expect(heads).toContain('Wideawake-Hold: 45');
    expect(heads).toContain('Wideawake-Wake: missing');
    expect(heads.filter((h) => h.startsWith('Wideawake-Since'))).toEqual([]);
    expect(heads).toHaveLength(3);
    expect(w.headers().filter((h) => h.startsWith('PUT display ') || h.startsWith('POST replies ')).filter((h) => h.includes('Wideawake-'))).toEqual([]);
    const line = w.calls()[2]!;
    expect(line).toContain('--max-filesize 4096');
    // call() sets 20 s first; the held request's limit is the hold plus 10, and curl takes the last
    expect(line).toMatch(/--max-time 20 .*--max-time 55 /);
    expect(w.field('waiting')).toBe('0');
    expect(w.lastLine()).toMatch(POLL);
    expect(w.lastLine()).toMatch(/ pending=\S+ wake=missing poll=1\/0\/0 local=0$/);
  });

  it('with heavy on in the settings, the same run\'s waiting call has the three headers and Wideawake-Heavy: 1', () => {
    const w = stage1World({ extraSettings: ['heavy=on'] });
    w.display();
    w.outbox(reply(1), REPLY_BODY);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['PUT display', 'POST replies', 'GET waiting']);
    const heads = headersOf(w, 'GET waiting');
    expect(heads).toContain('Wideawake-Courier: 2');
    expect(heads).toContain('Wideawake-Hold: 45');
    expect(heads).toContain('Wideawake-Wake: missing');
    expect(heads).toContain('Wideawake-Heavy: 1');
    expect(heads).toHaveLength(4);
  });

  it('delivers the waiting answer as today', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', messages());
    w.run();
    expect(w.sent()).toEqual(['GET waiting', 'GET messages']);
    expect(w.spoolFile('inbox.json')).toBe(messages());
    expect(w.field('waiting')).toBe('1');
    expect(w.field('poll')).toBe('1/0/0');
    expect(w.stateFile('wait-seq')).toBeUndefined();
  });

  it('puts poll= and local= after the whole of today\'s line, ostatus= included', () => {
    const w = stage1World();
    w.outbox(reply(1), REPLY_BODY);
    w.can('POST_mac_replies.code', '403');
    w.run();
    // a 403 on the outbox stops the chain before any waiting request, as today
    expect(w.sent()).toEqual(['POST replies']);
    expect(w.lastLine()).toMatch(/ pending=\S+ wake=\S+ ostatus=403 poll=0\/0\/0 local=0$/);
  });

  it('a site answering 500 at once: exactly one waiting request, logged poll=1/0/500', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.code', '500');
    w.run();
    expect(w.sent()).toEqual(['GET waiting']);
    expect(w.field('waiting')).toBe('error:500');
    expect(w.field('poll')).toBe('1/0/500');
  });

  it('a request that gets no answer (000) is one request and poll=1/0/000', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.code', '000');
    w.run();
    expect(waiting(w)).toBe(1);
    expect(w.field('poll')).toBe('1/0/000');
  });
});

describe('Wideawake-Since and the seq left by the last run', { timeout: 120_000 }, () => {
  it('a plain file of digits is sent as Wideawake-Since, and is removed at the start of the run', () => {
    const w = stage1World();
    writeFileSync(join(w.state, 'wait-seq'), '5');
    w.can('GET_mac_waiting.code', '500');
    w.run();
    expect(headersOf(w, 'GET waiting')).toContain('Wideawake-Since: 5');
    expect(w.stateFile('wait-seq')).toBeUndefined();
  });

  it.each([['letters', 'abc'], ['13 digits', '1234567890123'], ['empty', ''], ['a sign', '-3'], ['two lines', '5\n6']])(
    'a wait-seq of %s is not sent, and is removed',
    (_name, text) => {
      const w = stage1World();
      writeFileSync(join(w.state, 'wait-seq'), text);
      w.can('GET_mac_waiting.code', '500');
      w.run();
      expect(headersOf(w, 'GET waiting').filter((h) => h.startsWith('Wideawake-Since'))).toEqual([]);
      expect(w.stateFile('wait-seq')).toBeUndefined();
    },
  );

  it('12 digits are sent', () => {
    const w = stage1World();
    writeFileSync(join(w.state, 'wait-seq'), '123456789012');
    w.can('GET_mac_waiting.code', '500');
    w.run();
    expect(headersOf(w, 'GET waiting')).toContain('Wideawake-Since: 123456789012');
  });

  it('a link at wait-seq stops the run before any call, as the other state files do', () => {
    const w = stage1World();
    const target = join(w.root, 'target');
    writeFileSync(target, '5');
    symlinkSync(target, join(w.state, 'wait-seq'));
    w.display();
    w.run();
    expect(w.field('waiting')).toBe('error:link');
    expect(w.sent()).toEqual([]);
  });

  it('.wait and .wait-code are plain files or nothing: a link at either stops the run', () => {
    for (const name of ['.wait', '.wait-code']) {
      const w = stage1World();
      const target = join(w.root, 'target');
      writeFileSync(target, 'keep');
      symlinkSync(target, join(w.state, name));
      w.run();
      expect(w.field('waiting')).toBe('error:link');
      expect(w.sent()).toEqual([]);
    }
  });
});

describe('an idle run holds to age 55', { timeout: 120_000 }, () => {
  it('two held requests of 45 s and the rest to 55, Wideawake-Since on the second, wait-seq written, no hold started after age 50', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', waitingBody(7));
    holds(w, 'hdr', 'hdr');
    const t0 = Date.now();
    const r = w.run();
    const seconds = (Date.now() - t0) / 1000;
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['GET waiting', 'GET waiting']);
    const hold = headersOf(w, 'GET waiting').filter((h) => h.startsWith('Wideawake-Hold: ')).map((h) => Number(h.slice('Wideawake-Hold: '.length)));
    expect(hold[0]).toBe(45);
    expect(hold[1]).toBeGreaterThanOrEqual(8);
    expect(hold[1]).toBeLessThanOrEqual(10);
    const since = headersOf(w, 'GET waiting').filter((h) => h.startsWith('Wideawake-Since'));
    expect(since).toEqual(['Wideawake-Since: 7']);
    // the run ends at age 55 +- 1 (its own start-up and log take a little)
    expect(seconds).toBeGreaterThanOrEqual(54);
    expect(seconds).toBeLessThanOrEqual(57);
    // the answers ended their holds by running out: nothing woke them
    expect(w.field('poll')).toBe('2/0/0');
    expect(w.field('local')).toBe('0');
    expect(w.stateFile('wait-seq')).toBe('7');
    const [first, second] = startsOf(w, 'GET waiting');
    expect(second! - first!).toBeGreaterThanOrEqual(5000);
  }, 120_000);
});

describe('an answer during the hold reaches the spool at once', { timeout: 120_000 }, () => {
  it('an answer at T + 3 s is in spool/inbox.json by T + 4 s, woken, and logged', async () => {
    // One run with the held answer, in a fresh world of its own: how long after the site's answer it is in the spool, in ms.
    const once = async () => {
      const w = stage1World();
      writeFileSync(join(w.state, 'wait-seq'), '5');
      holds(w, '3');
      bodies(w, waitingBody(6, { messages: 1 }));
      w.can('GET_mac_messages.body', messages());
      // the next waiting request (if any) gets a plain 500, so the run ends
      w.can('GET_mac_waiting.codes', '200\n500\n');
      const run = start(w);
      await until(() => waiting(w) === 1, 20_000, 'the waiting request');
      const at = await until(() => w.spoolFile('inbox.json') !== undefined, 8_000, 'inbox.json');
      expect(w.spoolFile('inbox.json')).toBe(messages());
      expect(headersOf(w, 'GET waiting')[0]).toBeDefined();
      expect(headersOf(w, 'GET waiting')).toContain('Wideawake-Since: 5');
      const r = await run.done;
      expect(r).toMatchObject({ code: 0, err: '' });
      expect(w.field('waiting')).toBeDefined();
      expect(w.lastLine()).toMatch(/ poll=\d+\/1\/\S+ local=0$/);
      // Nothing is asked of the site between its answer and the fetch.
      expect(w.sent().slice(0, 2)).toEqual(['GET waiting', 'GET messages']);
      const { asked, answered } = heldCall(w);
      expect(answered - asked).toBeGreaterThanOrEqual(3_000);
      return at - answered;
    };
    // The second runs from the site's answer, since the made-up site stretches its 3 s on a busy Mac. A busy Mac makes a run
    // slower and never faster, so one run of five within the second shows what the courier needs.
    // A courier that waits in every run passes only while its wait and its own work stay under the second together.
    const took: number[] = [];
    while (took.length < 5 && !took.some((ms) => ms < 1_000)) took.push(await once());
    expect(Math.min(...took), `ms after the site's answer: ${took.join(', ')}; load ${loadavg().map((l) => l.toFixed(1)).join(' ')}`).toBeLessThan(1_000);
  });

  it('display and outbox run before the first waiting request in a run that holds', async () => {
    const w = stage1World();
    w.display();
    w.outbox(reply(1), REPLY_BODY);
    holds(w, '1');
    bodies(w, waitingBody(3));
    w.can('GET_mac_waiting.codes', '200\n500\n');
    const r = await start(w).done;
    expect(r).toMatchObject({ code: 0 });
    expect(w.sent().slice(0, 3)).toEqual(['PUT display', 'POST replies', 'GET waiting']);
  });
});

describe('a local change during the hold', { timeout: 120_000 }, () => {
  it('an outbox file is sent within 2 s while the held call goes on, at most 3 rounds a run', async () => {
    const w = stage1World();
    holds(w, '12');
    const run = start(w);
    await until(() => waiting(w) === 1, 20_000, 'the waiting request');
    for (let k = 1; k <= 3; k++) {
      await sleep(1_000);
      w.outbox(reply(k), REPLY_BODY);
      const wrote = Date.now();
      const got = await until(() => count(w, 'POST replies') >= k, 4_000, `send ${k}`);
      expect(got - wrote).toBeLessThan(2_000);
    }
    // two more: they wait for the next run
    w.outbox(reply(4), REPLY_BODY);
    w.outbox(reply(5), REPLY_BODY);
    await sleep(2_500);
    expect(count(w, 'POST replies')).toBe(3);
    expect(w.outboxNames()).toEqual([reply(4), reply(5)]);
    const r = await run.done;
    expect(r).toMatchObject({ code: 0, err: '' });
    // the held call was not broken or killed: its answer came when the site gave it
    const ts = times(w).filter((t) => t.call === 'GET waiting');
    expect(ts[1]!.at - ts[0]!.at).toBeGreaterThanOrEqual(11_000);
    expect(w.sent()[0]).toBe('GET waiting');
    expect(waiting(w)).toBe(1);
    expect(w.lastLine()).toMatch(/ poll=1\/0\/0 local=3$/);
  });

  it('a changed display is sent too, and the same display is not sent again', async () => {
    const w = stage1World();
    w.display();
    const release = join(w.root, 'release');
    holds(w, `60 ${release}`);
    const run = start(w);
    try {
      await until(() => waiting(w) === 1, 60_000, 'the waiting request');
      await sleep(500);
      w.display(otherDisplay);
      await until(() => count(w, 'PUT display') === 2, 60_000, 'the second display');
      expect(times(w).filter((t) => t.kind === 'end' && t.call === 'GET waiting')).toHaveLength(0);
      await sleep(2_000);
      expect(count(w, 'PUT display')).toBe(2);
    } finally {
      writeFileSync(release, 'x');
    }
    await run.done;
    expect(w.lastLine()).toMatch(/ local=1$/);
  });

  it('an outbox send answered with a distinct body leaves the held answer alone', async () => {
    const w = stage1World();
    const held = waitingBody(9, { messages: 1 });
    const other = waitingBody(99);
    const release = join(w.root, 'release');
    holds(w, `60 ${release}`);
    bodies(w, held);
    w.can('POST_mac_replies.body', other);
    w.can('GET_mac_messages.body', messages('held answer'));
    w.can('GET_mac_waiting.codes', '200\n500\n');
    const run = start(w);
    try {
      await until(() => waiting(w) === 1, 60_000, 'the waiting request');
      await sleep(500);
      w.outbox(reply(1), REPLY_BODY);
      await until(() => count(w, 'POST replies') === 1, 60_000, 'the outbox send');
      // the send landed mid-hold: the held request has not been answered
      expect(times(w).filter((t) => t.kind === 'end' && t.call === 'GET waiting')).toHaveLength(0);
      await sleep(300);
      expect(w.stateFile('.resp')).toBe(other);
    } finally {
      writeFileSync(release, 'x');
    }
    const r = await run.done;
    expect(r).toMatchObject({ code: 0, err: '' });
    // the held answer, not the outbox answer, was read
    expect(count(w, 'GET messages')).toBe(1);
    expect(w.spoolFile('inbox.json')).toBe(messages('held answer'));
    expect(w.stateFile('.resp')).toBe(other);
  });

  it('a hold started after a local round still writes .wait in state, and none in spool or spool/outbox', async () => {
    const w = stage1World();
    const release = join(w.root, 'release');
    holds(w, `60 ${release}`, '2');
    bodies(w, waitingBody(5));
    w.can('GET_mac_waiting.codes', '200\n200\n');
    const run = start(w);
    try {
      await until(() => waiting(w) === 1, 60_000, 'the first waiting request');
      await sleep(500);
      w.outbox(reply(1), REPLY_BODY);
      await until(() => count(w, 'POST replies') === 1, 60_000, 'the outbox send');
      expect(times(w).filter((t) => t.kind === 'end' && t.call === 'GET waiting')).toHaveLength(0);
    } finally {
      writeFileSync(release, 'x');
    }
    // the second hold starts once the release ends the first: after a local round the run does not wait for the floor
    await until(() => waiting(w) === 2, 60_000, 'the second waiting request');
    const r = await run.done;
    expect(r).toMatchObject({ code: 0, err: '' });
    for (const dir of [w.spool, join(w.spool, 'outbox')]) {
      expect(readdirSync(dir).filter((n) => n.startsWith('.wait'))).toEqual([]);
    }
    expect(existsSync(join(w.state, '.wait'))).toBe(true);
    expect(w.stateFile('.wait-code')!.trim()).toBe('200');
  });

  it('held_call, called with the foreground sitting in spool/outbox, writes .wait and .wait-code in state only', () => {
    // wait_request enters state before the fork, so a run cannot show whether held_call enters it itself: here it is called direct
    const w = stage1World();
    const wrapper = join(w.root, 'held.zsh');
    writeFileSync(
      wrapper,
      [
        `source '${w.copy}'`,
        'setopt no_bg_nice no_notify no_monitor',
        `S_UID=${process.getuid!()} S_HOST=${HOST} S_BASE='${w.base}'`,
        'dir_ok $S_BASE . && dir_ok $S_BASE/spool spool && dir_ok $S_BASE/spool/outbox spool/outbox && dir_ok $S_BASE/state state || exit 3',
        'cd -P -- $S_BASE || exit 3',
        'BASE_P=$PWD',
        'CFG=\'header = "X-Test: 1"\'',
        'WAKE=on',
        'enter spool/outbox || exit 4',
        'held_call 0 &',
        'wait $!',
        'print -r -- "rc=$? pwd=${PWD:t}"',
        '',
      ].join('\n'),
    );
    const r = runZsh(wrapper, [], { path: w.path, home: w.home, cwd: w.root });
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).toBe('rc=0 pwd=outbox\n');
    expect(w.stateFile('.wait-code')!.trim()).toBe('200');
    expect(existsSync(join(w.state, '.wait'))).toBe(true);
    for (const dir of [w.spool, join(w.spool, 'outbox')]) {
      expect(readdirSync(dir).filter((n) => n.startsWith('.wait'))).toEqual([]);
    }
  });

  it('a 403 on the display during a hold: no more local rounds, the held answer still handled, wait-seq absent', async () => {
    const w = stage1World();
    w.display();
    w.can('PUT_mac_display.codes', '204\n403\n');
    const release = join(w.root, 'release');
    holds(w, `60 ${release}`);
    bodies(w, waitingBody(6));
    const run = start(w);
    try {
      await until(() => waiting(w) === 1, 60_000, 'the waiting request');
      await sleep(500);
      w.display(otherDisplay);
      await until(() => count(w, 'PUT display') === 2, 60_000, 'the second display');
      expect(times(w).filter((t) => t.kind === 'end' && t.call === 'GET waiting')).toHaveLength(0);
      await sleep(500);
      // no more local rounds: an outbox file is left alone
      w.outbox(reply(1), REPLY_BODY);
      w.display(smallDisplay);
      await sleep(2_500);
      expect(count(w, 'POST replies')).toBe(0);
      expect(count(w, 'PUT display')).toBe(2);
    } finally {
      writeFileSync(release, 'x');
    }
    const r = await run.done;
    expect(r).toMatchObject({ code: 0, err: '' });
    // the held answer was handled (a zero count delivers an empty inbox) and no hold followed
    expect(waiting(w)).toBe(1);
    expect(w.spoolFile('inbox.json')).toBe('{"messages":[]}');
    expect(w.field('display')).toBe('status:403');
    expect(w.field('waiting')).toBe('0');
    expect(w.stateFile('wait-seq')).toBeUndefined();
  });

});

describe('the first error of the run stays on the log line', { timeout: 120_000 }, () => {
  it('a local round\'s display error is kept when a later round and the held chain succeed', async () => {
    const w = stage1World();
    w.display();
    // the first send is fine, the first local round gets a 500, the next local round (a newer display) gets a 204
    w.can('PUT_mac_display.codes', '204\n500\n204\n');
    // the hold lasts until the test has seen both rounds and touches the file, so no wait here depends on the clock
    const release = join(w.root, 'release');
    holds(w, `60 ${release}`);
    bodies(w, waitingBody(6));
    const run = start(w);
    try {
      await until(() => waiting(w) === 1, 60_000, 'the waiting request');
      await sleep(500);
      w.display(otherDisplay);
      await until(() => count(w, 'PUT display') === 2, 60_000, 'the second display send');
      w.display({ ...smallDisplay, built: { commit: '1234abc', at: smallDisplay.built.at } });
      await until(() => count(w, 'PUT display') === 3, 60_000, 'the third display send');
    } finally {
      writeFileSync(release, 'x');
    }
    const r = await run.done;
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(w.field('display')).toBe('status:500');
    expect(w.field('waiting')).toBe('0');
    expect(w.lastLine()).toMatch(/ local=2$/);
  });
});

describe('the key reaches curl as today, once a request', { timeout: 120_000 }, () => {
  it('stdin.log holds the two config lines for each request and nothing else', async () => {
    const w = stage1World();
    w.display();
    const release = join(w.root, 'release');
    holds(w, `60 ${release}`);
    bodies(w, waitingBody(5, { messages: 1 }));
    w.can('GET_mac_messages.body', messages());
    w.can('GET_mac_waiting.codes', '200\n500\n');
    const run = start(w);
    try {
      await until(() => waiting(w) === 1, 60_000, 'the waiting request');
      await sleep(500);
      w.outbox(reply(1), REPLY_BODY);
      await until(() => count(w, 'POST replies') === 1, 60_000, 'the outbox send');
      expect(times(w).filter((t) => t.kind === 'end' && t.call === 'GET waiting')).toHaveLength(0);
    } finally {
      writeFileSync(release, 'x');
    }
    await run.done;
    const blocks = w.logFile('stdin.log').split('---\n').filter((b) => b !== '');
    expect(blocks).toHaveLength(w.sent().length);
    for (const b of blocks) {
      const lines = b.split('\n').filter((l) => l !== '');
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatch(/^header = "CF-Access-Client-Id: [0-9a-f]{32}\.access"$/);
      expect(lines[1]).toMatch(/^header = "CF-Access-Client-Secret: [0-9a-f]{64}"$/);
    }
    // and neither key appears in any argument
    for (const c of w.calls()) expect(c).not.toMatch(/CF-Access/);
  });
});

describe('holding again', { timeout: 120_000 }, () => {
  it('a site answering a fresh seq at once each time: 6 requests, 5 s apart at least, then the run ends', () => {
    const w = stage1World();
    w.display();
    bodies(w, ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => waitingBody(n)));
    const t0 = Date.now();
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(25_000);
    expect(waiting(w)).toBe(6);
    expect(w.sent().slice(0, 2)).toEqual(['PUT display', 'GET waiting']);
    const at = startsOf(w, 'GET waiting');
    for (let i = 1; i < at.length; i++) expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(5_000);
    // each later request carries the seq before it (the chain was clean)
    const sinces = w.headers().filter((h) => h.startsWith('GET waiting Wideawake-Since: ')).map((h) => h.slice('GET waiting Wideawake-Since: '.length));
    expect(sinces).toEqual(['1', '2', '3', '4', '5']);
    expect(w.field('poll')).toMatch(/^6\/\d+\/0$/);
    expect(w.stateFile('wait-seq')).toBe('6');
  }, 120_000);

  it('a seq that is not well-shaped ends the holds', () => {
    for (const seq of ['"7"', '-1', '1.5', '1234567890123', 'null', '[7]']) {
      const w = stage1World();
      w.can('GET_mac_waiting.body', `{"messages":0,"answers":0,"pendingKey":0,"seq":${seq}}`);
      w.run();
      expect(waiting(w)).toBe(1);
    }
  });

  it('a waiting answer of a shape the courier refuses ends the holds and is logged as today', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":0,"pendingKey":0,"seq":3,"extra":1}');
    w.run();
    expect(waiting(w)).toBe(1);
    expect(w.field('waiting')).toBe('error:shape');
    expect(w.stateFile('wait-seq')).toBeUndefined();
  });
});

describe('after a chain that is not clean the run is today\'s run: no more waiting requests', { timeout: 120_000 }, () => {
  const fresh = (from: number, o: { messages?: number; answers?: number } = {}) => [from, from + 1, from + 2, from + 3, from + 4, from + 5].map((n) => waitingBody(n, o));

  it('a messages fetch that fails (500) on the first chain ends the waiting requests at one', () => {
    const w = stage1World();
    bodies(w, ...fresh(1, { messages: 1 }));
    w.can('GET_mac_messages.code', '500');
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(waiting(w)).toBe(1);
    expect(w.field('waiting')).toBe('error:500');
    expect(w.stateFile('wait-seq')).toBeUndefined();
  });

  it('a refused answers body ends the waiting requests at one, with one GET answers', () => {
    const w = stage1World();
    bodies(w, ...fresh(1, { answers: 1 }));
    w.can('GET_mac_answers.body', '{"nope":1}');
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(waiting(w)).toBe(1);
    expect(count(w, 'GET answers')).toBe(1);
    expect(w.field('answers')).toMatch(/^refused:/);
    expect(w.stateFile('wait-seq')).toBeUndefined();
  });

  it('a clean first chain and a failing second chain stop at two requests', () => {
    const w = stage1World();
    bodies(w, waitingBody(1), waitingBody(2, { answers: 1 }), ...fresh(3));
    w.can('GET_mac_answers.code', '500');
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(waiting(w)).toBe(2);
    expect(count(w, 'GET answers')).toBe(1);
    expect(w.field('answers')).toBe('error:500');
    expect(w.stateFile('wait-seq')).toBeUndefined();
  });
});

describe('the log line\'s counts hold across the chains of a run', { timeout: 120_000 }, () => {
  const pendingBody = JSON.stringify({
    spki: generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    fingerprint: 'abcdefghij234567abcd',
    at: '2026-12-03T10:00:00Z',
  });
  const answersOf = (i: number) => JSON.stringify(body([answer(i, i, 'tap')], [onSession(i)]));

  it('two chains that deliver two different answers log answers=2', () => {
    const w = stage1World();
    bodies(w, waitingBody(1, { answers: 1 }), waitingBody(2, { answers: 1 }));
    w.can('GET_mac_answers.bodies', `${answersOf(0)}\n${answersOf(1)}\n`);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(count(w, 'GET answers')).toBe(2);
    expect(w.field('answers')).toBe('2');
    expect(w.field('poll')).toMatch(/^3\//);
  });

  it('the same answer delivered by two chains counts once', () => {
    const w = stage1World();
    bodies(w, waitingBody(1, { answers: 1 }), waitingBody(2, { answers: 1 }));
    w.can('GET_mac_answers.body', answersOf(0));
    w.run();
    expect(count(w, 'GET answers')).toBe(2);
    expect(w.field('answers')).toBe('1');
  });

  it('the same waiting message seen in two chains logs waiting=1, not 2', () => {
    const w = stage1World();
    bodies(w, waitingBody(1, { messages: 1 }), waitingBody(2, { messages: 1 }));
    w.can('GET_mac_messages.body', messages());
    w.run();
    expect(count(w, 'GET messages')).toBe(2);
    expect(w.field('waiting')).toBe('1');
  });

  it('waiting= is the most any one answer showed', () => {
    const w = stage1World();
    bodies(w, waitingBody(1, { messages: 1 }), waitingBody(2, { messages: 0 }));
    w.can('GET_mac_messages.body', messages());
    w.run();
    expect(w.field('waiting')).toBe('1');
  });

  it('pending=1 when only the first chain had a pending key', () => {
    const w = stage1World();
    bodies(w, waitingBody(1, { pendingKey: 1 }), waitingBody(2, { pendingKey: 0 }));
    w.can('GET_mac_pending-key.body', pendingBody);
    w.run();
    expect(count(w, 'GET pending-key')).toBe(1);
    expect(w.field('pending')).toBe('1');
  });

  it('a run of one request logs what today\'s run does', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":1,"answers":1,"pendingKey":1}');
    w.can('GET_mac_messages.body', messages());
    w.can('GET_mac_answers.body', answersOf(0));
    w.can('GET_mac_pending-key.body', pendingBody);
    w.run();
    expect(w.field('waiting')).toBe('1');
    expect(w.field('answers')).toBe('1');
    expect(w.field('pending')).toBe('1');
    expect(w.field('poll')).toBe('1/0/0');
  });
});

describe('wait-seq is written after a clean chain only', { timeout: 120_000 }, () => {
  // Each case makes the first chain end with one non-clean value, one case for each. The run makes no second waiting request after a
  // chain that is not clean (the second answer is a 500 in case it did); the value stays in the log, and nothing is written.
  const cases: [string, (w: World) => void, RegExp][] = [
    ['waiting=error:500 (the messages fetch fails)', (w) => {
      bodies(w, waitingBody(9, { messages: 1 }));
      w.can('GET_mac_messages.code', '500');
    }, /waiting=error:500 /],
    ['waiting=error:shape (the messages body is refused)', (w) => {
      bodies(w, waitingBody(9, { messages: 1 }));
      w.can('GET_mac_messages.body', '{"nope":1}');
    }, /waiting=error:shape /],
    ['answers=error:500', (w) => {
      bodies(w, waitingBody(9, { answers: 1 }));
      w.can('GET_mac_answers.code', '500');
    }, / answers=error:500 /],
    ['answers=refused:*', (w) => {
      bodies(w, waitingBody(9, { answers: 1 }));
      w.can('GET_mac_answers.body', '{"nope":1}');
    }, / answers=refused:\S+ /],
    ['pending=error:500', (w) => {
      bodies(w, waitingBody(9, { pendingKey: 1 }));
      w.can('GET_mac_pending-key.code', '500');
    }, / pending=error:500 /],
    ['pending=refused:*', (w) => {
      bodies(w, waitingBody(9, { pendingKey: 1 }));
      w.can('GET_mac_pending-key.body', '{"nope":1}');
    }, / pending=refused:\S+ /],
  ];

  it.each(cases)('not written with %s', (_name, setup, logged) => {
    const w = stage1World();
    setup(w);
    w.can('GET_mac_waiting.codes', '200\n500\n');
    w.run();
    expect(w.lastLine()).toMatch(logged);
    expect(w.stateFile('wait-seq')).toBeUndefined();
  });
});
