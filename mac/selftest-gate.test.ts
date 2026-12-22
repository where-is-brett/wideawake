import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeBin, testCopy } from './courier/harness.ts';
import { check, type Options } from './selftest.ts';
import { answer, body as answersBody, offSession } from './courier/answers-body.ts';
import { stage1World } from './courier/fake-site.ts';
import { pickUp, writeLead, writeReply, writeSettle } from './chat.ts';
import { runAllowance } from './allowance.ts';
import { exampleDisplay } from '../format/example-display.ts';

// H4 and the courier's JSON-text gate: a body the courier would refuse (a property list, UTF-16, a NUL) fails H4 by name, so a 64-hex run written as
// `&#x64;` or as a UTF-16 string cannot hide in it. Its own copy of the small world mac/selftest-stage1.test.ts builds (that file is not touched).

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

const RUN = 'deadbeef'.repeat(8);
const put = (w: World, rel: string, v: Buffer | string) => {
  mkdirSync(join(w.at(rel), '..'), { recursive: true });
  writeFileSync(w.at(rel), v);
};
const h4 = async (w: World) => h(await lines(w), 'H4')[0]!;
const plist = (to: 'xml1' | 'binary1', json: string): Buffer => {
  const r = spawnSync('/usr/bin/plutil', ['-convert', to, '-o', '-', '-'], { input: json });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return r.stdout;
};
// The same made-up run, written three ways that H4's text scan does not read as a run.
const FORMS: [string, () => Buffer][] = [
  ['XML character references', () => Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>k</key><string>${[...RUN].map((c) => `&#x${c.charCodeAt(0).toString(16)};`).join('')}</string></dict></plist>`)],
  ['a binary list\'s UTF-16 string', () => plist('binary1', JSON.stringify({ k: `\u00e9 ${RUN}` }))],
  ['a UTF-16 body', () => Buffer.from(JSON.stringify({ k: RUN }), 'utf16le')],
];
// The files whose writer settles the root. picked.json is an array (mac/chat.ts); the rest are objects.
const OBJECT_PLACES = ['spool/pending-key.json', 'spool/inbox.json', 'spool/display.json', 'spool/answers.json', 'spool/allowance.json', 'spool/outbox/1700000000000-0123abcd-reply.json', 'spool/outbox/1700000000001-0123abcd-settle.json', 'spool/outbox/1700000000002-0123abcd-receipt.json', 'state/sent-display.json'];
const PLACES = [...OBJECT_PLACES, 'spool/picked.json'];
const esc = (s: string) => s.replace(/[.\\/-]/g, '\\$&');

describe('H4 fails a body that is not JSON text, by name', () => {
  it.each(FORMS)('%s: the run is not seen by the text scan, and the file still fails H4', async (_n, make) => {
    const w = world();
    for (const rel of PLACES) {
      put(w, rel, make());
      expect(await h4(w)).toMatch(new RegExp(`^FAIL H4 .*"${esc(rel)}" is not JSON text`));
      rmSync(w.at(rel));
    }
    expect(await h4(w)).toMatch(/^ok H4 /);
  });

  it('a JSON body of the same made-up run still fails H4 as a run, as before', async () => {
    const w = world();
    put(w, 'spool/pending-key.json', JSON.stringify({ k: RUN }));
    expect(await h4(w)).toMatch(/^FAIL H4 a 64-hex run is in "spool\/pending-key\.json"/);
  });

  it('each file takes its own root: an array is JSON text for picked.json and not for the others, and an object is the reverse', async () => {
    const w = world();
    put(w, 'spool/picked.json', ' \t\r\n["a"]');
    put(w, 'spool/pending-key.json', ' \t\r\n{"k":"v"}');
    expect(await h4(w)).toMatch(/^ok H4 /);
    put(w, 'spool/picked.json', '{"k":"v"}');
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/picked\.json" is not JSON text/);
    put(w, 'spool/picked.json', '["a"]');
    put(w, 'spool/pending-key.json', '["k"]');
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/pending-key\.json" is not JSON text/);
  });

  it('a NUL in a body that begins with the right character fails H4', async () => {
    const w = world();
    put(w, 'spool/pending-key.json', '{"k":"v"}\0');
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/pending-key\.json" is not JSON text/);
    put(w, 'spool/pending-key.json', '{"k":"v"}');
    put(w, 'spool/picked.json', '["a"]\0');
    expect(await h4(w)).toMatch(/^FAIL H4 .*"spool\/picked\.json" is not JSON text/);
  });

  it('files whose root no writer here settles keep today\'s plain-text scan: no run is ok, a run is a run', async () => {
    const w = world();
    const plain = ['spool/x', 'spool/news.json', 'spool/answers-picked.json', 'spool/outbox/1700000000003-0123abcd-outcome.json', 'state/refused-display.json', 'state/late-display.json', 'state/notes', 'spool/lead'];
    for (const rel of plain) put(w, rel, FORMS[0]![1]());
    expect(await h4(w)).toMatch(/^ok H4 /);
    put(w, 'spool/news.json', `a ${RUN} b`);
    expect(await h4(w)).toMatch(/^FAIL H4 a 64-hex run is in "spool\/news\.json"/);
  });
});

// ---- a full set of files made by the Mac side's own writers -------------------------------------------------------------
// Real writers: the courier (run on a copy with a canned site, as courier-stage1.test.ts does) delivers inbox.json, answers.json, pending-key.json and
// state/sent-display.json; mac/chat.ts writes the reply, the settle, the receipt, picked.json and lead; mac/allowance.ts writes allowance.json.
// Hand-made fixtures, where no writer is run here: spool/display.json (the bytes of the example display, as `runBuild` writes JSON; runBuild needs a git repo and an
// adapter), spool/news.json (adapter output) and state/wake-init.json and wake-result.json (written by the Claude run), which the world already holds.
const KEY = `BA${'Zz'.repeat(42)}Z`;
const SIG = 'Zz'.repeat(43);
const realOff = () => ({ ...offSession(0), publicKey: KEY, deviceKey: KEY, deviceSignature: SIG });
const realAnswer = () => ({ ...answer(0, 0, 'tap-off'), signature: SIG });
const spki = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
const MSG = '0123abcd-4567-89ab-cdef-0123456789ab';

describe('H4 on a healthy Mac', () => {
  it('says ok on every file the Mac side\'s own writers make, and the set holds each gated file', async () => {
    const cw = stage1World();
    cw.display(exampleDisplay);
    cw.can('GET_mac_waiting.body', '{"messages":1,"answers":1,"pendingKey":1}');
    cw.can('GET_mac_messages.body', JSON.stringify({ messages: [{ id: MSG, item: 'q-1', from: 'owner', text: 'hello', at: '2026-12-03T10:00:00Z', pickedUpAt: null }] }));
    cw.can('GET_mac_answers.body', JSON.stringify(answersBody([realAnswer()], [realOff()])));
    cw.can('GET_mac_pending-key.body', JSON.stringify({ spki, fingerprint: 'abcdefghij234567abcd', at: '2026-12-03T10:00:00Z' }));
    expect(cw.run()).toMatchObject({ code: 0, err: '' });
    expect(cw.field('answers')).toBe('1');
    expect(cw.field('pending')).toBe('1');
    expect(cw.field('waiting')).toBe('1');
    const w = world();
    for (const d of ['spool', 'state']) cpSync(join(cw.base, d), w.at(d), { recursive: true });
    const spool = w.at('spool');
    const now = new Date('2026-12-03T10:05:00Z');
    expect('refused' in writeReply(spool, 'q-1', 'a reply', now)).toBe(false);
    expect('error' in writeSettle(spool, 'q-1', new Date(now.getTime() + 1))).toBe(false);
    expect(pickUp(spool, new Date(now.getTime() + 2)).shown).toHaveLength(1);
    expect('error' in writeLead(spool, MSG)).toBe(false);
    runAllowance(12, now, spool);
    writeFileSync(join(spool, 'news.json'), JSON.stringify({ snapshot: null, lines: [] }));
    const all = (d: string): string[] => readdirSync(join(w.at(d)), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(w.at('').length));
    const have = [...all('spool'), ...all('state')].map((r) => r.replace(/^\//, ''));
    for (const rel of ['spool/display.json', 'spool/inbox.json', 'spool/answers.json', 'spool/pending-key.json', 'spool/picked.json', 'spool/allowance.json', 'state/sent-display.json']) expect(have).toContain(rel);
    expect(have.filter((r) => /^spool\/outbox\/.*-(reply|settle|receipt)\.json$/.test(r))).toHaveLength(3);
    expect(existsSync(join(spool, 'lead'))).toBe(true);
    expect(readFileSync(join(spool, 'picked.json'), 'utf8').startsWith('[')).toBe(true);
    expect(await h4(w)).toMatch(/^ok H4 /);
  });
});
