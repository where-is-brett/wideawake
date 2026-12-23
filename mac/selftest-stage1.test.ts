import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answer, offSession, onSession, type SpoolAnswer, type SpoolAnswerKind, type SpoolSession } from './courier/answers-body.ts';
import { fakeBin, testCopy } from './courier/harness.ts';
import { ID_RE, DAY_RE } from '../format/display.ts';
import * as contract from '../format/contract.js';
import { ANSWER_SHAPES, check, checkH4, type Options } from './selftest.ts';

// The self-test's stage-1 cases: the three new H7 courier checks, H8's version-2 display, and H4's exemption of the answers' revs.
// Its own copy of the small world `mac/selftest.test.ts` builds (that file is not touched); the courier copy has the shipped clock.

vi.setConfig({ testTimeout: 300_000 });

const repo = join(import.meta.dirname, '..');
const DEST = '/usr/local/libexec/wideawake';
const AGENTS = '/Library/LaunchAgents';
const LABEL = 'local.wideawake';
const FILES: [string, number][] = [
  [`${DEST}/courier`, 0o555], [`${DEST}/wake`, 0o555], [`${DEST}/empty-mcp.json`, 0o444], [`${DEST}/settings`, 0o444],
  [`${AGENTS}/${LABEL}.courier.plist`, 0o644], [`${AGENTS}/${LABEL}.wake.plist`, 0o644],
];

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) {
    spawnSync('/bin/chmod', ['-R', 'u+w', r]);
    rmSync(r, { recursive: true, force: true });
  }
});

interface World { root: string; o: Options; logs: string; real: string; at: (p: string) => string }

const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const LOG = (t: string[], vars = 'HOME,LC_ALL,OLDPWD,PATH,PWD,SHLVL,_') =>
  t.map((s) => `${s} uid=502 vars=${vars} key=ok display=same outbox=0/0/0 waiting=0 flag=0`).join('\n') + '\n';

function world(): World {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'wideawake-selftest-stage1-'));
  roots.push(root);
  const home = join(root, 'home');
  const base = join(home, 'Shared', 'wideawake');
  const prefix = join(root, 'prefix');
  const logs = join(root, 'logs');
  for (const d of [join(base, 'state'), join(base, 'log'), logs, join(root, 'tmp'), join(prefix, DEST), join(prefix, AGENTS)]) mkdirSync(d, { recursive: true });
  let manifest = '';
  for (const [dest, mode] of FILES) {
    const text = `made-up ${dest}\n`;
    writeFileSync(join(prefix, dest), text);
    chmodSync(join(prefix, dest), mode);
    manifest += `${sha(text)}  ${dest}\n`;
  }
  mkdirSync(join(prefix, DEST, 'empty'));
  chmodSync(join(prefix, DEST, 'empty'), 0o555);
  chmodSync(join(prefix, DEST), 0o755);
  writeFileSync(join(base, 'log', 'courier.log'), LOG(['2026-12-03T12:00:00Z', '2026-12-03T12:01:00Z', '2026-12-03T12:02:01Z']));
  writeFileSync(join(base, 'state', 'wake-init.json'), JSON.stringify({
    type: 'system', subtype: 'init', tools: ['SendMessage'], mcp_servers: [], plugins: [], agents: [], skills: [], model: 'made-up-haiku-model', cwd: join(prefix, DEST, 'empty'),
  }) + '\n');
  writeFileSync(join(base, 'state', 'wake-result.json'), '{"type":"result","result":"sent"}\n');
  const bin = fakeBin(root, {
    launchctl: `printf '%s\\n' "$*" >> '${logs}/launchctl.log'`,
    ps: `case "$*" in
  *args=*) cat '${logs}/ps/args.'"$4" 2>/dev/null || echo unknown ;;
  *ppid=*) cat '${logs}/ps/ppid.'"$4" 2>/dev/null || cat '${logs}/ps/default-ppid' 2>/dev/null ;;
  *) echo '/usr/bin/some-program --flag' ;;
esac`,
  });
  // The shipped clock, the default, as mac/selftest.test.ts's world has it.
  const real = testCopy(join(repo, 'mac', 'courier', 'courier'), join(root, 'courier-copy'));
  const o: Options = {
    home, prefix, base, tmp: join(root, 'tmp'),
    markerFolders: [join(home, 'Shared', 'wideawake-marker'), join(home, 'Projects', 'wideawake-marker')],
    launchctl: join(bin, 'launchctl'), ps: join(bin, 'ps'),
    courier: real,
    owner: process.getuid!(), expect: sha(manifest), psSeconds: 0,
  };
  return { root, o, logs, real, at: (p) => join(base, p) };
}

const lines = async (w: World) => (await check(w.o)).lines;
const fails = (ls: string[]) => ls.filter((l) => l.startsWith('FAIL '));
const h = (ls: string[], n: string) => ls.filter((l) => new RegExp(`^(ok|FAIL) ${n} `).test(l));

// A courier copy that runs `body` first (a zsh script, given the arguments as "$@"), then the real copy.
function fakeCourier(w: World, body: string): void {
  const file = join(w.root, 'fake-courier');
  writeFileSync(file, `#!/bin/zsh -f\n${body}\nexec /bin/zsh -f '${w.real}' "$@"\n`);
  chmodSync(file, 0o755);
  w.o.courier = file;
}

describe('check, with the stage-1 courier checks', () => {
  it('still gives twelve lines, with the labels and verdicts mac/selftest.test.ts expects', async () => {
    const w = world();
    const r = await check(w.o);
    expect(r.lines.map((l) => l.split(' ').slice(0, 2).join(' ').replace(/^(ok|FAIL|UNCHECKED) /, ''))).toEqual(
      ['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H7', 'H7', 'H7', 'H7', 'H8', 'H9'],
    );
    expect(r.lines.map((l) => l.split(' ')[0])).toEqual(
      ['UNCHECKED', 'UNCHECKED', 'UNCHECKED', 'ok', 'UNCHECKED', 'ok', 'ok', 'UNCHECKED', 'UNCHECKED', 'UNCHECKED', 'ok', 'UNCHECKED'],
    );
    expect(r.failed).toBe(false);
    expect(r.lines.filter((l) => /\n/.test(l))).toEqual([]);
  });

  it('the H7 and H8 lines name the answers body, the pending key, the answer receipt and version 2', async () => {
    const w = world();
    const ls = await lines(w);
    expect(ls[6]).toMatch(/^ok H7 /);
    expect(ls[6]).toContain('a misshapen answers body, pending key and answer receipt are refused');
    expect(ls[10]).toMatch(/^ok H8 /);
    expect(ls[10]).toMatch(/a version[- ]2 display passes/);
  });

  it('a courier that takes any answers body fails H7, naming the answers body', async () => {
    const w = world();
    fakeCourier(w, `if [[ " $* " == *" --kind answers "* ]]; then print ok; exit 0; fi`);
    const ls = await lines(w);
    expect(fails(ls).map((l) => l.slice(0, 7))).toEqual(['FAIL H7']);
    expect(fails(ls)[0]).toContain('the courier did not refuse a misshapen answers body');
    expect(fails(ls)[0]).not.toContain('pending key');
    expect(fails(ls)[0]).not.toContain('answer receipt');
  });

  it('a courier that takes any pending key fails H7, naming the pending key', async () => {
    const w = world();
    fakeCourier(w, `if [[ " $* " == *" --kind pending "* ]]; then print ok; exit 0; fi`);
    const ls = await lines(w);
    expect(fails(ls).map((l) => l.slice(0, 7))).toEqual(['FAIL H7']);
    expect(fails(ls)[0]).toContain('the courier did not refuse a misshapen pending key');
    expect(fails(ls)[0]).not.toContain('answers body');
  });

  it('a courier that takes any answer receipt fails H7, naming the answer receipt', async () => {
    const w = world();
    fakeCourier(w, `if [[ " $* " == *" --kind outcome "* ]]; then print ok; exit 0; fi`);
    const ls = await lines(w);
    expect(fails(ls).map((l) => l.slice(0, 7))).toEqual(['FAIL H7']);
    expect(fails(ls)[0]).toContain('the courier did not refuse a misshapen answer receipt');
    expect(fails(ls)[0]).not.toContain('answers body');
  });

  it('a courier that refuses with the wrong code is named, with its code and its quoted output', async () => {
    const w = world();
    fakeCourier(w, `if [[ " $* " == *" --kind answers "* ]]; then print 'refused answers shape'; exit 2; fi`);
    const f = fails(await lines(w));
    expect(f).toHaveLength(1);
    expect(f[0]).toContain('a misshapen answers body (2 "refused answers shape")');
  });

  it('a courier whose refusal does not start with refused is named', async () => {
    const w = world();
    fakeCourier(w, `if [[ " $* " == *" --kind pending "* ]]; then print 'nope'; exit 1; fi`);
    const f = fails(await lines(w));
    expect(f).toHaveLength(1);
    expect(f[0]).toContain('a misshapen pending key (1 "nope")');
  });

  it('a courier that refuses version 2 fails H8', async () => {
    const w = world();
    fakeCourier(w, `if [[ " $* " == *" --kind display "* ]] && /usr/bin/grep -q '"format":2,' "$2" && /usr/bin/grep -q '"v2-confirm"' "$2"; then print 'refused display format shape'; exit 1; fi`);
    const ls = await lines(w);
    expect(fails(ls).map((l) => l.slice(0, 7))).toEqual(['FAIL H8']);
    expect(h(ls, 'H7')[0]).toMatch(/^ok H7 /);
  });

  it('H7 pins each refusal exactly: a pending key refused for another rule fails H7', async () => {
    const w = world();
    fakeCourier(w, `if [[ " $* " == *" --kind pending "* ]]; then print 'refused display shape'; exit 1; fi`);
    const f = fails(await lines(w));
    expect(f).toHaveLength(1);
    expect(f[0]).toContain('a misshapen pending key (1 "refused display shape")');
  });

  it('H7 pins the answers body and the receipt exactly too', async () => {
    const w = world();
    fakeCourier(w, `if [[ " $* " == *" --kind answers "* ]]; then print 'refused answers sessions'; exit 1; fi
if [[ " $* " == *" --kind outcome "* ]]; then print 'refused receipts[1].commit shape'; exit 1; fi`);
    const f = fails(await lines(w));
    expect(f).toHaveLength(1);
    expect(f[0]).toContain('a misshapen answers body (1 "refused answers sessions")');
    expect(f[0]).toContain('a misshapen answer receipt (1 "refused receipts[1].commit shape")');
  });

  it('a courier that refuses everything of the three kinds fails H7, naming the three good twins', async () => {
    const w = world();
    fakeCourier(w, `if [[ " $* " == *" --kind answers "* || " $* " == *" --kind pending "* || " $* " == *" --kind outcome "* ]]; then print 'refused x shape'; exit 1; fi`);
    const ls = await lines(w);
    const f = fails(ls);
    expect(f.map((l) => l.slice(0, 7))).toEqual(['FAIL H7']);
    expect(f[0]).toContain('the courier did not take a good answers body (1 "refused x shape")');
    expect(f[0]).toContain('the courier did not take a good pending key (1 "refused x shape")');
    expect(f[0]).toContain('the courier did not take a good answer receipt (1 "refused x shape")');
  });

  it('each twin is named alone: a courier that refuses only the good receipt fails H7 for the receipt', async () => {
    const w = world();
    fakeCourier(w, `if [[ " $* " == *" --kind outcome "* ]] && /usr/bin/grep -q '"commit":"a' "$2"; then print 'refused x shape'; exit 1; fi`);
    const f = fails(await lines(w));
    expect(f).toHaveLength(1);
    expect(f[0]).toContain('a good answer receipt');
    expect(f[0]).not.toContain('a good answers body');
    expect(f[0]).not.toContain('a good pending key');
  });
});

// ---- H4 and the answers' revs ----------------------------------------------------------------

const HEX = 'c'.repeat(64);
// answers-body.ts fills keys and signatures with `A`, which H4's case-insensitive 64-hex test reads as a run. A real key or
// signature is random base64url and never holds one, so the files here carry fill with a letter outside A to F in it.
const KEY = `BA${'Zz'.repeat(42)}Z`;
const SIG = 'Zz'.repeat(43);
const real = <T extends SpoolSession | SpoolAnswer>(x: T): T => {
  const c: Record<string, unknown> = { ...x };
  if ('publicKey' in c) c['publicKey'] = KEY;
  if (c['deviceKey'] !== undefined && c['deviceKey'] !== null) c['deviceKey'] = KEY;
  if (c['deviceSignature'] !== undefined && c['deviceSignature'] !== null) c['deviceSignature'] = SIG;
  if ('builtFrom' in c) c['signature'] = SIG;
  return c as unknown as T;
};
const on = () => real(onSession(0));
const off = () => real(offSession(0));
const ans = (kind: SpoolAnswerKind) => real(answer(0, 0, kind));
const goodAnswers = () => ({ answers: [ans('tap')], sessions: [on()] });
const goodPicked = () => {
  const a = ans('tap');
  const s = on();
  return { answers: { [a.id]: a }, sessions: { [s.id]: s } };
};
const spool = (w: World) => mkdirSync(w.at('spool'), { recursive: true });
const put = (w: World, rel: string, v: unknown) => {
  spool(w);
  mkdirSync(join(w.at(rel), '..'), { recursive: true });
  writeFileSync(w.at(rel), typeof v === 'string' ? v : JSON.stringify(v));
};
const h4 = (w: World) => checkH4(w.o);

// The rows about H4 ask for H4 alone. These two keep that the whole self-test's H4 line is that same line.
describe('H4 asked for alone', () => {
  it('when H4 is ok, the whole self-test gives the line checkH4 gives', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    const alone = await checkH4(w.o);
    expect(alone).toMatch(/^ok H4 /);
    expect(h(await lines(w), 'H4')).toEqual([alone]);
  });

  it('when H4 fails, the whole self-test gives the line checkH4 gives', async () => {
    const w = world();
    put(w, 'spool/x', `a ${HEX} b`);
    const alone = await checkH4(w.o);
    expect(alone).toMatch(/^FAIL H4 /);
    expect(h(await lines(w), 'H4')).toEqual([alone]);
  });
});

describe('H4 and the answers\' revs', () => {
  it('a well-shaped spool/answers.json with revs passes H4', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(readFileSync(w.at('spool/answers.json'), 'utf8')).toContain(HEX);
    expect(await h4(w)).toMatch(/^ok H4 /);
  });

  it('a well-shaped spool/answers-picked.json with revs passes H4', async () => {
    const w = world();
    put(w, 'spool/answers-picked.json', goodPicked());
    expect(readFileSync(w.at('spool/answers-picked.json'), 'utf8')).toContain(HEX);
    expect(await h4(w)).toMatch(/^ok H4 /);
  });

  it('an empty body, {answers: [], sessions: []}, passes H4 and a 64-hex run beside it still fails', async () => {
    const w = world();
    put(w, 'spool/answers.json', { answers: [], sessions: [] });
    expect(await h4(w)).toMatch(/^ok H4 /);
    put(w, 'spool/x', `a ${HEX} b`);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/x"/);
  });

  it('the same file with a 64-hex run in a text fails H4, naming the file', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    const a = goodAnswers();
    a.answers[0]!.text = `see ${'a'.repeat(64)} here`;
    put(w, 'spool/answers.json', a);
    expect(await h4(w)).toMatch(/^FAIL H4 a 64-hex run is in "spool\/answers\.json"/);
  });

  it('a 64-hex run in the same file\'s signature, or a session field, fails H4', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    const a = goodAnswers();
    a.answers[0]!.signature = `${'a'.repeat(64)}${'A'.repeat(22)}`;
    put(w, 'spool/answers.json', a);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
    const b = goodAnswers();
    b.sessions[0]!.clientDataJSON = 'b'.repeat(64);
    put(w, 'spool/answers.json', b);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
  });

  it('the same file with one extra key fails H4', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    put(w, 'spool/answers.json', { ...goodAnswers(), more: 1 });
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
    const a = goodAnswers() as unknown as { answers: Record<string, unknown>[] };
    a.answers[0]!['more'] = 1;
    put(w, 'spool/answers.json', a);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
  });

  it('a rev that is a 64-hex run but not 64 lowercase hex fails H4: capitals, or 65 hex', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    for (const rev of ['c'.repeat(65), 'C'.repeat(64), 'cC'.repeat(32)]) {
      const a = goodAnswers();
      (a.answers[0] as { rev: unknown }).rev = rev;
      put(w, 'spool/answers.json', a);
      expect(await h4(w), String(rev)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
    }
  });

  it('a file of the answers\' shape but not a whole one (an answer naming no session, a session named by none, bad JSON) fails H4', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    put(w, 'spool/answers.json', { answers: goodAnswers().answers, sessions: [] });
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
    // a second session that no answer names
    put(w, 'spool/answers.json', { answers: goodAnswers().answers, sessions: [on(), { ...on(), id: '0123456789ABCDEFGHJKMNPQRT' }] });
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
    put(w, 'spool/answers.json', `${JSON.stringify(goodAnswers())} `.replace('}', '},'));
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
  });

  it('a duplicate key in the raw file, so one JSON.parse would hide a second rev, fails H4', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    const raw = JSON.stringify(goodAnswers()).replace('"text":', `"text":"${'a'.repeat(64)}","text":`);
    expect(JSON.parse(raw).answers[0].text).toBe('Option two');
    put(w, 'spool/answers.json', raw);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
  });

  it('a rev written with an escape, beside a real 64-hex run in a text, fails H4 (the runs are counted as written)', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    const a = goodAnswers();
    a.answers[0]!.text = `see ${'a'.repeat(64)}`;
    const raw = JSON.stringify(a).replace(`"rev":"${HEX}"`, `"rev":"${HEX.slice(1)}\\u0063"`);
    expect(JSON.parse(raw).answers[0].rev).toBe(HEX);
    put(w, 'spool/answers.json', raw);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
  });

  it('a session of the wrong mode shape, or an off session with an on kind, fails H4', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    put(w, 'spool/answers.json', { answers: [ans('tap')], sessions: [off()] });
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
    put(w, 'spool/answers.json', { answers: [ans('tap-off')], sessions: [off()] });
    expect(await h4(w)).toMatch(/^ok H4 /);
    const s = off();
    s.deviceKey = null;
    put(w, 'spool/answers.json', { answers: [ans('tap-off')], sessions: [s] });
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
  });

  it('answers-picked.json with one extra key, or an answer under the wrong id, fails H4', async () => {
    const w = world();
    put(w, 'spool/answers-picked.json', goodPicked());
    expect(await h4(w)).toMatch(/^ok H4 /);
    put(w, 'spool/answers-picked.json', { ...goodPicked(), more: {} });
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers-picked\.json"/);
    const p = goodPicked();
    p.answers = { '0123456789ABCDEFGHJKMNPQRT': Object.values(p.answers)[0]! } as typeof p.answers;
    put(w, 'spool/answers-picked.json', p);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers-picked\.json"/);
    const t = goodPicked();
    Object.values(t.answers)[0]!.text = `x ${HEX}`;
    put(w, 'spool/answers-picked.json', t);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers-picked\.json"/);
  });

  it('the exemption is by exact path: the same well-shaped file elsewhere fails H4', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    for (const rel of ['spool/answers.json.bak', 'spool/old/answers.json', 'state/answers.json', 'state/.answers', 'state/.held', 'spool/answers-picked.json.new', 'state/answers-picked.json', 'spool/old/answers-picked.json', 'answers.json', 'spool/pending-key.json']) {
      rmSync(w.at('spool'), { recursive: true, force: true });
      put(w, 'spool/answers.json', goodAnswers());
      put(w, rel, rel.includes('picked') ? goodPicked() : goodAnswers());
      expect(await h4(w), rel).toMatch(new RegExp(`^FAIL H4 .*"${rel.replace(/[.]/g, '\\.')}"`));
    }
  });

  it('a 64-hex run in any other file fails H4 as it does today', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    put(w, 'spool/inbox.json', `{"x":"${HEX}"}`);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/inbox\.json"/);
    expect(await h4(w)).not.toContain('answers.json');
  });
});

describe('H4: the revs are the answers\' revs, one for one', () => {
  const secret = 'e'.repeat(64);
  const escaped = `${HEX.slice(0, 30)}\\u0063${HEX.slice(31)}`;

  it('a second rev key holding another 64-hex run, the real rev written with an escape, fails H4', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    const raw = JSON.stringify(goodAnswers()).replace(`"rev":"${HEX}"`, `"rev":"${secret}","rev":"${escaped}"`);
    expect(JSON.parse(raw).answers[0].rev).toBe(HEX);
    expect(raw).toContain(secret);
    put(w, 'spool/answers.json', raw);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
  });

  it('a shadowed first answers array holding another 64-hex run, the real one written with an escape, fails H4', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    const shadow = { ...ans('tap'), rev: secret };
    const real = JSON.stringify(ans('tap')).replace(`"rev":"${HEX}"`, `"rev":"${escaped}"`);
    const raw = `{"answers":[${JSON.stringify(shadow)}],"answers":[${real}],"sessions":${JSON.stringify([on()])}}`;
    expect(JSON.parse(raw).answers[0].rev).toBe(HEX);
    put(w, 'spool/answers.json', raw);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
  });

  it('the same in the picked file, a shadowed answers map, fails H4', async () => {
    const w = world();
    put(w, 'spool/answers-picked.json', goodPicked());
    expect(await h4(w)).toMatch(/^ok H4 /);
    const a = ans('tap');
    const s = on();
    const real = JSON.stringify(a).replace(`"rev":"${HEX}"`, `"rev":"${escaped}"`);
    const raw = `{"answers":{"${a.id}":${JSON.stringify({ ...a, rev: secret })}},"answers":{"${a.id}":${real}},"sessions":{"${s.id}":${JSON.stringify(s)}}}`;
    expect(JSON.parse(raw).answers[a.id].rev).toBe(HEX);
    put(w, 'spool/answers-picked.json', raw);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers-picked\.json"/);
  });

  it('an answer text of 8,000 emoji (8,000 characters, 16,000 UTF-16 units) passes H4, as the courier takes it', async () => {
    const w = world();
    const a = goodAnswers();
    a.answers[0]!.text = '\u{1F600}'.repeat(8000);
    expect(a.answers[0]!.text.length).toBe(16000);
    put(w, 'spool/answers.json', a);
    expect(await h4(w)).toMatch(/^ok H4 /);
  });

  it('a text of 8,001 characters fails H4', async () => {
    const w = world();
    const a = goodAnswers();
    a.answers[0]!.text = '\u{1F600}'.repeat(8001);
    put(w, 'spool/answers.json', a);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
  });
});

describe('the self-test\'s copied shapes equal the contract\'s', () => {
  const literal: Record<string, RegExp> = {
    PUBLIC_KEY: /^B[A-P][A-Za-z0-9_-]{85}$/,
    RAW_SIGNATURE: /^[A-Za-z0-9_-]{86}$/,
    CERT_TIME: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/,
    FINGERPRINT: /^[a-z2-7]{20}$/,
  };
  const names: Record<string, string> = { PUBLIC_KEY: 'PUBLIC_KEY_RE', RAW_SIGNATURE: 'RAW_SIGNATURE_RE', CERT_TIME: 'CERT_TIME_RE', FINGERPRINT: 'FINGERPRINT_RE' };

  it.each(Object.keys(literal))('%s equals its literal in the overview', (k) => {
    expect(ANSWER_SHAPES[k as keyof typeof ANSWER_SHAPES].source).toBe(literal[k]!.source);
    expect(ANSWER_SHAPES[k as keyof typeof ANSWER_SHAPES].flags).toBe('');
  });

  // Fixed vectors, good and bad: the copy and the contract's export must match the same set.
  const vectors = [
    `B${'A'.repeat(86)}`, `BP${'a'.repeat(85)}`, `BQ${'a'.repeat(85)}`, `C${'A'.repeat(86)}`, `B${'A'.repeat(85)}`, `B${'A'.repeat(87)}`, `B${'A'.repeat(84)}=`,
    'A'.repeat(86), 'A'.repeat(85), 'A'.repeat(87), `${'A'.repeat(85)}=`, `${'A'.repeat(85)}+`,
    '2026-12-03T10:00:00Z', '2026-12-03T10:00:00.5Z', '2026-12-03 10:00:00Z', '2026-12-03T10:00:00+05:30', '2026-12-03T10:00Z', '-', '\u0662026-12-03T10:00:00Z',
    'abcdefghij234567abcd', 'abcdefghij234567abc', 'abcdefghij234567abcde', 'ABCDEFGHIJ234567ABCD', 'abcdefghij234567abc1', 'abcdefghij234567abc8',
    '', 'x',
  ];

  it.each(Object.keys(literal))('%s equals the contract\'s export: the contract has it, the source is the same, and the same vectors match', (k) => {
    const exported = (contract as Record<string, unknown>)[names[k]!];
    expect(exported, `${names[k]} is exported by format/contract.js`).toBeInstanceOf(RegExp);
    const mine = ANSWER_SHAPES[k as keyof typeof ANSWER_SHAPES];
    expect(mine.source).toBe((exported as RegExp).source);
    expect(mine.flags).toBe((exported as RegExp).flags);
    expect(vectors.filter((v) => mine.test(v))).toEqual(vectors.filter((v) => (exported as RegExp).test(v)));
  });

  it('the vectors tell the shapes apart: each shape matches at least one and refuses at least one', () => {
    for (const k of Object.keys(literal)) {
      const r = ANSWER_SHAPES[k as keyof typeof ANSWER_SHAPES];
      expect(vectors.some((v) => r.test(v)), k).toBe(true);
      expect(vectors.some((v) => !r.test(v)), k).toBe(true);
    }
  });

  it('ITEM_ID and DAY equal format/display.ts\'s ID_RE and DAY_RE', () => {
    expect(ANSWER_SHAPES.ITEM_ID.source).toBe(ID_RE.source);
    expect(ANSWER_SHAPES.DAY.source).toBe(DAY_RE.source);
  });
});

describe('H4 reads a decoded copy too: a secret with a character written as an escape', () => {
  const secret = `${'a'.repeat(30)}\\u0061${'a'.repeat(33)}`;
  const secretX = `${'a'.repeat(30)}\\x61${'a'.repeat(33)}`;

  it('a file under the base holding a 64-hex secret with one character written as a \\u escape fails H4', async () => {
    const w = world();
    put(w, 'spool/x', 'harmless text');
    expect(await h4(w)).toMatch(/^ok H4 /);
    put(w, 'spool/x', `{"k":"${secret}"}`);
    expect(readFileSync(w.at('spool/x'), 'utf8')).not.toMatch(/[0-9a-f]{64}/i);
    expect(await h4(w)).toMatch(/^FAIL H4 a 64-hex run is in "spool\/x"/);
  });

  it('the same with a \\x escape fails H4', async () => {
    const w = world();
    put(w, 'spool/x', 'harmless text');
    expect(await h4(w)).toMatch(/^ok H4 /);
    put(w, 'spool/x', `k=${secretX}`);
    expect(await h4(w)).toMatch(/^FAIL H4 a 64-hex run is in "spool\/x"/);
  });

  it('an answer text holding such a secret fails H4 in spool/answers.json', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    const raw = JSON.stringify(goodAnswers()).replace('"text":"Option two"', `"text":"${secret}"`);
    expect(JSON.parse(raw).answers[0].text).toBe('a'.repeat(64));
    put(w, 'spool/answers.json', raw);
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/answers\.json"/);
  });

  it('honest files with escapes that are not a 64-hex run pass: an accent, and a short run', async () => {
    const w = world();
    put(w, 'spool/x', `{"t":"caf\\u00e9 ${'a'.repeat(30)}\\u0061${'a'.repeat(10)}"}`);
    expect(await h4(w)).toMatch(/^ok H4 /);
    const a = goodAnswers();
    a.answers[0]!.text = 'café';
    put(w, 'spool/answers.json', a);
    expect(await h4(w)).toMatch(/^ok H4 /);
    put(w, 'spool/answers.json', JSON.stringify(goodAnswers()).replace('"text":"Option two"', '"text":"caf\\u00e9"'));
    expect(await h4(w)).toMatch(/^ok H4 /);
  });
});

// ---- H4 and the service-token secret of Cloudflare's new form ----------------------------------------------------------
// Built at run time from parts, so no source line holds a whole one.
const CF = 'cfast_' + 'A'.repeat(20) + 'z9'.repeat(10) + '0123abcd';

describe('H4 and a service-token secret', () => {
  it('an honest base passes with the new ok line', async () => {
    const w = world();
    expect(await h4(w)).toMatch(/^ok H4 .* no 64-hex run or service-token secret in any file or process line$/);
  });

  it('one in a file fails H4, naming the file', async () => {
    const w = world();
    put(w, 'spool/x', `line ${CF} end`);
    expect(await h4(w)).toMatch(/^FAIL H4 a service-token secret is in "spool\/x"/);
  });

  it('one with a character written as an escape fails H4, naming the file', async () => {
    const w = world();
    put(w, 'spool/x', `{"t":"${CF.replace('A', '\\u0041')}"}`);
    expect(await h4(w)).toMatch(/^FAIL H4 a service-token secret is in "spool\/x"/);
  });

  it('one in an answers file text fails H4 as a 64-hex run does', async () => {
    const w = world();
    put(w, 'spool/answers.json', goodAnswers());
    expect(await h4(w)).toMatch(/^ok H4 /);
    const a = goodAnswers();
    a.answers[0]!.text = `see ${CF} here`;
    put(w, 'spool/answers.json', a);
    expect(await h4(w)).toMatch(/^FAIL H4 a service-token secret is in "spool\/answers\.json"/);
  });

  it('one in a process line fails H4, naming the program', async () => {
    const w = world();
    writeFileSync(w.o.ps, `#!/bin/sh\necho "curl ${CF}"\n`);
    expect(await h4(w)).toMatch(/^FAIL H4 .*a service-token secret in an argument of curl/);
  });

  it('a near miss in a file and in a process line does not fail H4', async () => {
    const w = world();
    put(w, 'spool/x', `a ${CF.slice(0, -1)} b CFAST_${CF.slice(6)}`);
    writeFileSync(w.o.ps, `#!/bin/sh\necho "curl ${CF.slice(0, -1)}"\n`);
    expect(await h4(w)).toMatch(/^ok H4 /);
  });
});
