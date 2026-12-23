import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { fakeBin, runZsh, testCopy } from './harness.ts';
import { smallDisplay } from './small-display.ts';

const script = join(import.meta.dirname, 'courier');
const KEY = 'a'.repeat(64);
const KEY_ID = `${'b'.repeat(32)}.access`;
const HOST = 'dashboard.example.test';
const MSG = '0123abcd-4567-89ab-cdef-0123456789ab';
const MSG2 = '89abcdef-0123-4567-89ab-cdef01234567';
// What `env -i PATH=… HOME=… /bin/zsh -f` exports on this Mac, as measured.
const CLEAN_VARS = 'HOME,LC_ALL,LOGNAME,OLDPWD,PATH,PWD,SHLVL';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const FAKE_CURL = (canned: string, logs: string) => `#!/bin/sh
canned='${canned}'
logs='${logs}'
out=; url=; method=; body=; prev=
for a in "$@"; do
  case $prev in
    -o) out=$a ;;
    -X) method=$a ;;
    --data-binary) body=\${a#@} ;;
  esac
  case $a in https://*) url=$a ;; esac
  prev=$a
done
printf '%s\\n' "$*" >> "$logs/args.log"
cat >> "$logs/stdin.log"
printf '%s\\n' '---' >> "$logs/stdin.log"
if [ -n "$body" ]; then
  cat "$body" >> "$logs/bodies.log"
  printf '\\n%s\\n' '---' >> "$logs/bodies.log"
  [ -n "$method" ] || method=POST
fi
[ -n "$method" ] || method=GET
route=\${url#https://*/mac/}
key=\${method}_mac_$route
code=200
case $key in PUT_mac_display|POST_mac_settle) code=204 ;; POST_mac_replies) code=201 ;; esac
if [ -s "$canned/$key.codes" ]; then
  code=$(head -n 1 "$canned/$key.codes")
  tail -n +2 "$canned/$key.codes" > "$canned/$key.codes.next"
  mv "$canned/$key.codes.next" "$canned/$key.codes"
elif [ -f "$canned/$key.code" ]; then
  code=$(cat "$canned/$key.code")
fi
[ ! -f "$canned/hook_$key.sh" ] || sh "$canned/hook_$key.sh"
if [ -n "$out" ]; then
  src=
  if [ -f "$canned/$key.body" ]; then src="$canned/$key.body"
  elif [ "$key" = GET_mac_waiting ]; then printf %s '{"messages":0}' > "$canned/waiting.default"; src="$canned/waiting.default"; fi
  if [ -n "$src" ]; then
    case $out in
      /dev/fd/*) n=\${out#/dev/fd/}; eval "cat \\"\$src\\" >&\$n" ;;
      *) cat "$src" > "$out" ;;
    esac
  fi
fi
printf '%s' "$code"
`;

const FAKE_SECURITY = (canned: string) => `#!/bin/sh
[ ! -f '${canned}/hook_security.sh' ] || sh '${canned}/hook_security.sh'
if [ -f '${canned}/security.sleep' ]; then exec sleep 30; fi
if [ -f '${canned}/security.fail' ]; then exit 44; fi
svc=
prev=
for a in "$@"; do
  [ "$prev" = -s ] && svc=$a
  prev=$a
done
case $svc in
  wideawake-mac-id) printf '%s\\n' '${KEY_ID}' ;;
  wideawake-mac-secret) printf '%s\\n' '${KEY}' ;;
  *) exit 44 ;;
esac
`;

interface Opts {
  uid?: number;
  settings?: string[];
  mode?: number;
  fakes?: Record<string, string>;
}

function world(o: Opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wideawake-courier-run-'));
  roots.push(root);
  const home = join(root, 'home');
  const base = join(home, 'wideawake');
  const canned = join(root, 'canned');
  const logs = join(root, 'logs');
  mkdirSync(home);
  mkdirSync(canned);
  mkdirSync(logs);
  // No case in this file asserts "late": the clock is lifted so the suite's load cannot make a run late.
  const copy = testCopy(script, join(root, 'bin'), 'lifted');
  const lines = o.settings ?? [
    `uid=${o.uid ?? process.getuid!()}`,
    'user=tester',
    `home=${home}`,
    `base=${base}`,
    `host=${HOST}`,
    `claude=${home}/.local/bin/claude`,
  ];
  const settingsFile = join(root, 'bin', 'settings');
  writeFileSync(settingsFile, `${lines.join('\n')}\n`);
  chmodSync(settingsFile, o.mode ?? 0o644);
  const path = fakeBin(root, {
    curl: FAKE_CURL(canned, logs),
    security: FAKE_SECURITY(canned),
    ...o.fakes,
  });
  const w = {
    root, home, base, canned, logs, copy, path,
    spool: join(base, 'spool'),
    state: join(base, 'state'),
    log: join(base, 'log', 'courier.log'),
    can(name: string, text: string) { writeFileSync(join(canned, name), text); },
    dirs() {
      for (const d of ['spool/outbox', 'state', 'log']) mkdirSync(join(base, d), { recursive: true, mode: 0o700 });
    },
    run(env: Record<string, string> = {}) {
      return runZsh(copy, [], { path, home, cwd: root, env });
    },
    logText() { return existsSync(w.log) ? readFileSync(w.log, 'utf8') : ''; },
    lastLine() {
      const t = w.logText().trimEnd().split('\n');
      return t[t.length - 1] ?? '';
    },
    field(name: string) {
      const m = new RegExp(`(?:^| )${name}=(\\S*)`).exec(w.lastLine());
      return m ? m[1] : undefined;
    },
    logFile(name: string) { return existsSync(join(logs, name)) ? readFileSync(join(logs, name), 'utf8') : ''; },
    calls() { return w.logFile('args.log').split('\n').filter((l) => l !== ''); },
    outbox(name: string, text: string) {
      w.dirs();
      writeFileSync(join(w.spool, 'outbox', name), text);
    },
    display(d: unknown = smallDisplay) {
      w.dirs();
      writeFileSync(join(w.spool, 'display.json'), typeof d === 'string' ? d : JSON.stringify(d));
    },
  };
  w.dirs();
  return w;
}

const messages = (text = 'hello', id = MSG) =>
  `{"messages":[{"id":"${id}","item":"q-1","from":"owner","text":${JSON.stringify(text)},"at":"2026-12-03T10:00:00Z","pickedUpAt":null}]}`;
const tree = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true, recursive: true }).map((e) => join(e.parentPath, e.name));

describe('the run', () => {
  it('the key goes only on stdin', () => {
    const w = world();
    w.display();
    w.outbox('1700000000001-0123abcd-reply.json', '{"item":"q-1","text":"hello"}');
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', messages());
    w.can('POST_mac_replies.code', '201');
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    const args = w.logFile('args.log');
    expect(args).not.toContain(KEY);
    expect(args).not.toContain(KEY_ID);
    expect(args).not.toContain('aaaa');
    expect(args).not.toContain('bbbb');
    const stdin = w.logFile('stdin.log');
    const calls = stdin.split('---\n').filter((s) => s !== '');
    expect(calls.length).toBe(w.calls().length);
    for (const c of calls) {
      expect(c).toBe(`header = "CF-Access-Client-Id: ${KEY_ID}"\nheader = "CF-Access-Client-Secret: ${KEY}"\n`);
    }
    for (const f of tree(w.base)) {
      if (lstatSync(f).isFile()) {
        const text = readFileSync(f, 'utf8');
        expect(text).not.toContain(KEY);
        expect(text).not.toContain(KEY_ID);
      }
    }
    expect(w.logText()).not.toContain('aaaa');
    expect(w.field('key')).toBe('ok');
  }, 120_000);

  it('no temp file: a full run leaves the temp folder empty, and the script holds no here-doc or here-string', () => {
    const w = world();
    const tmp = join(w.root, 'tmp');
    mkdirSync(tmp);
    w.display();
    w.outbox('1700000000001-0123abcd-reply.json', '{"item":"q-1","text":"hello"}');
    w.outbox('1700000000002-0123abcd-settle.json', '{"item":"q-1"}');
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', messages());
    w.can('POST_mac_replies.code', '201');
    w.can('POST_mac_settle.code', '204');
    const r = w.run({ TMPDIR: tmp, TMPPREFIX: `${tmp}/zsh` });
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('display')).toBe('sent');
    expect(w.field('outbox')).toBe('2/0/0');
    expect(w.field('waiting')).toBe('1');
    expect(readdirSync(tmp)).toEqual([]);
    expect(readFileSync(script, 'utf8')).not.toContain('<<');
  }, 120_000);

  it('starts clean: only the names launchd and zsh give', () => {
    const w = world();
    const a = w.run();
    expect(a.code).toBe(0);
    expect(w.field('vars')).toBe(CLEAN_VARS);
    process.env.FOO = '1';
    const b = w.run();
    delete process.env.FOO;
    expect(b.code).toBe(0);
    expect(w.logText().trimEnd().split('\n').map((l) => /vars=(\S*)/.exec(l)![1])).toEqual([CLEAN_VARS, CLEAN_VARS]);
  });

  it('another account stops at once', () => {
    const w = world({ fakes: { id: 'echo 99999' } });
    w.display();
    const before = tree(w.base).sort();
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(existsSync(w.log)).toBe(false);
    expect(w.calls()).toEqual([]);
    expect(tree(w.base).sort()).toEqual(before);
  });

  it.each([
    ['a seventh line', (b: string[]) => [...b, 'extra=1'], undefined],
    ['a repeated key', (b: string[]) => [...b.slice(0, 5), b[0]!], undefined],
    ['a host with a slash', (b: string[]) => b.map((l) => (l.startsWith('host=') ? 'host=a.example.test/x' : l)), undefined],
    ['mode 0666', (b: string[]) => b, 0o666],
    ['heavy twice', (b: string[]) => [...b, 'heavy=on', 'heavy=on'], undefined],
    ['a seventh line whose key only starts with heavy', (b: string[]) => [...b, 'heavyx=on'], undefined],
    ['heavy plus extra=1 (eight lines)', (b: string[]) => [...b, 'heavy=on', 'extra=1'], undefined],
  ])('misshapen settings stop at once: %s', (_name, change, mode) => {
    const base = world();
    const lines = readFileSync(join(base.root, 'bin', 'settings'), 'utf8').trimEnd().split('\n');
    const w = world({ settings: change(lines).map((l) => l.replaceAll(base.base, '@@')), mode });
    // The second world has its own folders: rebuild its lines from its own values.
    const own = readFileSync(join(w.root, 'bin', 'settings'), 'utf8').trimEnd().split('\n');
    const fixed = change([`uid=${process.getuid!()}`, 'user=tester', `home=${w.home}`, `base=${w.base}`, `host=${HOST}`, `claude=${w.home}/.local/bin/claude`]);
    expect(own.length).toBeGreaterThan(0);
    writeFileSync(join(w.root, 'bin', 'settings'), `${fixed.join('\n')}\n`);
    chmodSync(join(w.root, 'bin', 'settings'), mode ?? 0o644);
    w.display();
    const before = tree(w.base).sort();
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(existsSync(w.log)).toBe(false);
    expect(w.calls()).toEqual([]);
    expect(tree(w.base).sort()).toEqual(before);
  });

  it.each([['heavy=on'], ['heavy=On']])('six lines plus %s run: the run reaches the site', (extra) => {
    const w = world();
    const own = [`uid=${process.getuid!()}`, 'user=tester', `home=${w.home}`, `base=${w.base}`, `host=${HOST}`, `claude=${w.home}/.local/bin/claude`];
    writeFileSync(join(w.root, 'bin', 'settings'), `${[...own, extra].join('\n')}\n`);
    chmodSync(join(w.root, 'bin', 'settings'), 0o644);
    w.display();
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(existsSync(w.log)).toBe(true);
    expect(w.calls().length).toBeGreaterThan(0);
  });

  it('--check-settings prints ok or refused settings', () => {
    const w = world();
    const good = runZsh(w.copy, ['--check-settings', join(w.root, 'bin', 'settings')], { path: w.path, home: w.home, cwd: w.root });
    expect(good).toMatchObject({ code: 0, out: 'ok\n', err: '' });
    writeFileSync(join(w.root, 'bad'), 'uid=1\n');
    const bad = runZsh(w.copy, ['--check-settings', join(w.root, 'bad')], { path: w.path, home: w.home, cwd: w.root });
    expect(bad).toMatchObject({ code: 1, out: 'refused settings\n', err: '' });
  });
});

describe('the display', () => {
  it('is sent once, sent again when changed, and a 422 is not retried until the file changes', () => {
    const w = world();
    w.display(exampleDisplay);
    w.run();
    expect(w.field('display')).toBe('sent');
    expect(w.calls().filter((c) => c.includes('-X PUT')).length).toBe(1);
    expect(readFileSync(join(w.state, 'sent-display.json'), 'utf8')).toBe(JSON.stringify(exampleDisplay));
    expect(JSON.parse(w.logFile('bodies.log').split('\n---\n')[0]!)).toEqual(exampleDisplay);
    w.run();
    expect(w.field('display')).toBe('same');
    expect(w.calls().filter((c) => c.includes('-X PUT')).length).toBe(1);
    const changed = structuredClone(exampleDisplay);
    changed.project.name = 'Another Name';
    w.display(changed);
    w.run();
    expect(w.field('display')).toBe('sent');
    expect(w.calls().filter((c) => c.includes('-X PUT')).length).toBe(2);
    const refused = structuredClone(exampleDisplay);
    refused.project.name = 'Third Name';
    w.display(refused);
    w.can('PUT_mac_display.code', '422');
    w.run();
    expect(w.field('display')).toBe('status:422');
    expect(readFileSync(join(w.state, 'refused-display.json'), 'utf8')).toBe(JSON.stringify(refused));
    w.run();
    expect(w.field('display')).toBe('same');
    expect(w.calls().filter((c) => c.includes('-X PUT')).length).toBe(3);
  }, 240_000);

  it('a 503 keeps nothing, and the display is tried again', () => {
    const w = world();
    w.display();
    w.can('PUT_mac_display.codes', '503\n000\n204\n');
    w.run();
    expect(w.field('display')).toBe('status:503');
    w.run();
    expect(w.field('display')).toBe('status:000');
    expect(existsSync(join(w.state, 'sent-display.json'))).toBe(false);
    expect(existsSync(join(w.state, 'refused-display.json'))).toBe(false);
    w.run();
    expect(w.field('display')).toBe('sent');
  }, 240_000);

  it('a display that fails the local check is refused and never sent', () => {
    const w = world();
    const bad = structuredClone(exampleDisplay);
    bad.groups[0]!.news[0]!.text = 'mail x@y.z please';
    w.display(bad);
    w.run();
    expect(w.field('display')).toBe('refused:groups[0].news[0].text:email');
    expect(w.calls().filter((c) => c.includes('-X PUT'))).toEqual([]);
    expect(readFileSync(join(w.state, 'refused-display.json'), 'utf8')).toBe(JSON.stringify(bad));
    w.run();
    expect(w.field('display')).toBe('same');
  }, 240_000);

  it('non-ASCII text survives the copy byte for byte, and arrives character for character', () => {
    const w = world();
    const d = structuredClone(exampleDisplay);
    d.project.name = 'Café 日本 \u{1F600}';
    w.display(d);
    w.run();
    expect(w.field('display')).toBe('sent');
    expect(readFileSync(join(w.state, 'sent-display.json'), 'utf8')).toBe(JSON.stringify(d));
    const arrived = JSON.parse(w.logFile('bodies.log').split('\n---\n')[0]!);
    expect(arrived).toEqual(d);
    expect(arrived.project.name).toBe('Café 日本 \u{1F600}');
  }, 240_000);
});

describe('the outbox', () => {
  it('a 201 removes the reply, a 404 removes the settle and counts it', () => {
    const w = world();
    w.outbox('1700000000001-0123abcd-reply.json', '{"item":"q-1","text":"hello"}');
    w.can('POST_mac_replies.code', '201');
    w.run();
    expect(w.field('outbox')).toBe('1/0/0');
    expect(readdirSync(join(w.spool, 'outbox'))).toEqual([]);
    w.outbox('1700000000002-0123abcd-settle.json', '{"item":"q-1"}');
    w.can('POST_mac_settle.code', '404');
    w.run();
    expect(w.field('outbox')).toBe('0/0/1');
    expect(readdirSync(join(w.spool, 'outbox'))).toEqual([]);
    expect(w.calls().filter((c) => c.includes('/mac/settle')).length).toBe(1);
  });

  it('a 503 on the second of three keeps the second and third', () => {
    const w = world();
    for (const [i, t] of ['one', 'two', 'three'].entries()) w.outbox(`170000000000${i + 1}-0123abcd-reply.json`, `{"item":"q-1","text":"${t}"}`);
    w.can('POST_mac_replies.codes', '201\n503\n201\n');
    w.run();
    expect(w.field('outbox')).toBe('1/2/0');
    expect(readdirSync(join(w.spool, 'outbox')).sort()).toEqual(['1700000000002-0123abcd-reply.json', '1700000000003-0123abcd-reply.json']);
    expect(w.calls().filter((c) => c.includes('/mac/replies')).length).toBe(2);
    w.run();
    expect(w.field('outbox')).toBe('2/0/0');
    expect(readdirSync(join(w.spool, 'outbox'))).toEqual([]);
  });

  it('a reply holding a phone number is dropped and never posted', () => {
    const w = world();
    w.outbox('1700000000001-0123abcd-reply.json', '{"item":"q-1","text":"ring 416 555 0187"}');
    w.run();
    expect(w.field('outbox')).toBe('0/0/1');
    expect(readdirSync(join(w.spool, 'outbox'))).toEqual([]);
    expect(w.calls().filter((c) => c.includes('/mac/replies'))).toEqual([]);
    expect(w.logFile('bodies.log')).not.toMatch(/416 555|0187/);
  });

  it('a receipt is posted to receipts', () => {
    const w = world();
    w.outbox('1700000000001-0123abcd-receipt.json', `{"ids":["${MSG}"]}`);
    w.can('POST_mac_receipts.body', '{"marked":1}');
    w.run();
    expect(w.field('outbox')).toBe('1/0/0');
    expect(w.logFile('bodies.log')).toContain(`{"ids":["${MSG}"]}`);
  });

  it('a link in the outbox is not read through', () => {
    const w = world();
    const victim = join(w.root, 'victim.json');
    writeFileSync(victim, '{"item":"q-1","text":"secret words"}');
    symlinkSync(victim, join(w.spool, 'outbox', '1700000000001-0123abcd-reply.json'));
    w.run();
    expect(w.calls().filter((c) => c.includes('/mac/replies'))).toEqual([]);
    expect(w.logFile('bodies.log')).not.toContain('secret words');
    expect(readFileSync(victim, 'utf8')).toBe('{"item":"q-1","text":"secret words"}');
  });
});

describe('waiting and the flag', () => {
  it('two waiting: inbox.json is the canned body and the flag is written; the same ids again leave both', () => {
    const w = world();
    const body = `{"messages":[{"id":"${MSG}","item":"q-1","from":"owner","text":"one","at":"2026-12-03T10:00:00Z","pickedUpAt":null},{"id":"${MSG2}","item":"q-1","from":"owner","text":"two","at":"2026-12-03T10:01:00Z","pickedUpAt":null}]}`;
    w.can('GET_mac_waiting.body', '{"messages":2}');
    w.can('GET_mac_messages.body', body);
    w.run();
    expect(w.field('waiting')).toBe('2');
    expect(w.field('flag')).toBe('1');
    expect(readFileSync(join(w.spool, 'inbox.json'), 'utf8')).toBe(body);
    expect(readFileSync(join(w.spool, 'flag'), 'utf8')).toBe('waiting\n');
    expect(readFileSync(join(w.state, 'flagged'), 'utf8')).toBe(`${MSG}\n${MSG2}\n`);
    expect(w.calls().find((c) => c.includes('/mac/messages'))).toContain('--max-filesize 1048576');
    rmSync(join(w.spool, 'flag'));
    w.run();
    expect(w.field('waiting')).toBe('2');
    expect(w.field('flag')).toBe('0');
    expect(existsSync(join(w.spool, 'flag'))).toBe(false);
    expect(readFileSync(join(w.spool, 'inbox.json'), 'utf8')).toBe(body);
  });

  it('waiting 0 writes the empty inbox', () => {
    const w = world();
    w.can('GET_mac_waiting.body', '{"messages":0}');
    w.run();
    expect(w.field('waiting')).toBe('0');
    expect(w.field('flag')).toBe('0');
    expect(readFileSync(join(w.spool, 'inbox.json'), 'utf8')).toBe('{"messages":[]}');
    expect(w.calls().filter((c) => c.includes('/mac/messages'))).toEqual([]);
  });

  it('a site error is logged and writes nothing', () => {
    const w = world();
    w.can('GET_mac_waiting.code', '503');
    w.run();
    expect(w.field('waiting')).toBe('error:503');
    expect(existsSync(join(w.spool, 'inbox.json'))).toBe(false);
  });

  it('a misshapen messages answer is refused and leaves the inbox alone', () => {
    const w = world();
    writeFileSync(join(w.spool, 'inbox.json'), '{"messages":[]}');
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', messages('hi').replace('"owner"', '"someone"'));
    w.run();
    expect(w.field('waiting')).toBe('error:shape');
    expect(readFileSync(join(w.spool, 'inbox.json'), 'utf8')).toBe('{"messages":[]}');
    expect(existsSync(join(w.spool, 'flag'))).toBe(false);
  });
});

describe('links and carried text', () => {
  const VICTIM = 'victim text\n';
  const targets: [string, (w: ReturnType<typeof world>) => string][] = [
    ['spool/display.json', (w) => join(w.spool, 'display.json')],
    ['spool/inbox.json', (w) => join(w.spool, 'inbox.json')],
    ['spool/flag', (w) => join(w.spool, 'flag')],
    ['log/courier.log', (w) => w.log],
    ['state/.resp', (w) => join(w.state, '.resp')],
    ['state/.inbox', (w) => join(w.state, '.inbox')],
    ['state/sent-display.json', (w) => join(w.state, 'sent-display.json')],
  ];
  it.each(targets)('refuses a link at %s', (_name, at) => {
    const w = world();
    w.display();
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', messages());
    const victim = join(w.root, 'victim');
    writeFileSync(victim, VICTIM);
    const place = at(w);
    if (_name !== 'spool/display.json') w.display();
    if (_name === 'spool/display.json') rmSync(place);
    symlinkSync(victim, place);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(readFileSync(victim, 'utf8')).toBe(VICTIM);
    expect(lstatSync(place).isSymbolicLink()).toBe(true);
    for (const c of w.logFile('bodies.log').split('---\n')) expect(c).not.toContain(VICTIM.trim());
    if (_name === 'log/courier.log') expect(w.calls()).toEqual([]);
  }, 120_000);

  it('a link at the log folder or a spool folder stops the run', () => {
    const w = world();
    const other = join(w.root, 'elsewhere');
    mkdirSync(other);
    rmSync(join(w.base, 'log'), { recursive: true });
    symlinkSync(other, join(w.base, 'log'));
    w.run();
    expect(readdirSync(other)).toEqual([]);
    expect(w.calls()).toEqual([]);
  });

  it('a locked keychain: security sleeps, the run ends within 15 seconds, key=unavailable, no curl', () => {
    const w = world();
    w.display();
    w.can('security.sleep', '');
    const t0 = Date.now();
    const r = w.run();
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('key')).toBe('unavailable');
    expect(w.calls()).toEqual([]);
  }, 60_000);

  it('a missing key item logs key=missing and sends nothing', () => {
    const w = world();
    w.can('security.fail', '');
    w.run();
    expect(w.field('key')).toBe('missing');
    expect(w.calls()).toEqual([]);
  });

  it('shell text in a message is carried as data and the log stays one line a run', () => {
    const w = world();
    const marker = join(w.root, 'marker');
    const text = `$(touch ${marker})\n\`touch ${marker}\` % " \\n done`;
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', messages(text));
    w.run();
    expect(existsSync(marker)).toBe(false);
    expect(w.field('waiting')).toBe('1');
    expect(readFileSync(join(w.spool, 'inbox.json'), 'utf8')).toBe(messages(text));
    w.run();
    expect(w.logText().trimEnd().split('\n').length).toBe(2);
    expect(existsSync(marker)).toBe(false);
  });
});

describe('the curl line', () => {
  it('has -q first, https only, the cacert, and no -L', () => {
    const w = world();
    w.display();
    w.outbox('1700000000001-0123abcd-reply.json', '{"item":"q-1","text":"hello"}');
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', messages());
    w.can('POST_mac_replies.code', '201');
    w.run();
    const calls = w.calls();
    expect(calls.length).toBe(4);
    for (const c of calls) {
      const words = c.split(' ');
      expect(words[0]).toBe('-q');
      expect(c).toContain('--proto =https');
      expect(c).toContain('--cacert /etc/ssl/cert.pem');
      expect(c).toContain('--noproxy *');
      expect(c).toContain('--max-redirs 0');
      expect(c).toContain('--max-time 20');
      expect(c).toContain('-K -');
      expect(c).toContain(`https://${HOST}/mac/`);
      expect(words).not.toContain('-L');
      expect(c).toMatch(/-o \/dev\/fd\/\d+ /);
      expect(c).toContain('-w %{http_code}');
    }
    expect(calls.filter((c) => c.includes('--data-binary @')).every((c) => c.includes('Content-Type: application/json'))).toBe(true);
  }, 120_000);
});

describe('the courier writes only inside its folders', () => {
  const VICTIM = 'victim text\n';
  const victimFile = (w: ReturnType<typeof world>) => {
    const v = join(w.root, 'victim');
    writeFileSync(v, VICTIM);
    return v;
  };
  const victimDir = (w: ReturnType<typeof world>) => {
    const v = join(w.root, 'victim-dir');
    mkdirSync(v);
    return v;
  };

  it('curl is given a descriptor, so a link planted at state/.resp while it runs is not written through', () => {
    const w = world();
    const v = victimFile(w);
    w.can('hook_GET_mac_waiting.sh', `ln -sf '${v}' '${w.state}/.resp'`);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(readFileSync(v, 'utf8')).toBe(VICTIM);
    expect(lstatSync(join(w.state, '.resp')).isSymbolicLink()).toBe(true);
  });

  it('curl is given a descriptor for the messages too: a link planted at state/.inbox is not written through', () => {
    const w = world();
    const v = victimFile(w);
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', messages());
    w.can('hook_GET_mac_messages.sh', `ln -sf '${v}' '${w.state}/.inbox'`);
    w.run();
    expect(readFileSync(v, 'utf8')).toBe(VICTIM);
  });

  it('a link at courier.log.1 is never moved onto, whether it names a file or a folder', () => {
    for (const kind of ['file', 'folder']) {
      const w = world();
      const v = kind === 'file' ? victimFile(w) : victimDir(w);
      writeFileSync(w.log, 'x'.repeat(300_000));
      symlinkSync(v, join(w.base, 'log', 'courier.log.1'));
      const r = w.run();
      expect(r).toMatchObject({ code: 0, out: '', err: '' });
      if (kind === 'file') expect(readFileSync(v, 'utf8')).toBe(VICTIM);
      else expect(readdirSync(v)).toEqual([]);
      expect(lstatSync(join(w.base, 'log', 'courier.log.1')).isSymbolicLink()).toBe(true);
      expect(readFileSync(w.log, 'utf8').length).toBeGreaterThan(300_000);
    }
  });

  it('a link to a folder at spool/inbox.json is refused, and nothing is moved into the folder', () => {
    const w = world();
    const v = victimDir(w);
    symlinkSync(v, join(w.spool, 'inbox.json'));
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', messages());
    w.run();
    expect(readdirSync(v)).toEqual([]);
    expect(w.field('waiting')).toBe('error:link');
    expect(w.field('flag')).toBe('0');
  });

  it('inbox.json swapped for a link to a folder while the messages download is refused too', () => {
    const w = world();
    const v = victimDir(w);
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', messages());
    w.can('hook_GET_mac_messages.sh', `ln -s '${v}' '${w.spool}/inbox.json'`);
    w.run();
    expect(readdirSync(v)).toEqual([]);
    expect(w.field('waiting')).toBe('error:link');
  });

  it.each(['spool', 'state', 'log', 'spool/outbox'])('a folder that is a link (%s) stops the run', (name) => {
    const w = world();
    const v = victimDir(w);
    w.display();
    const place = join(w.base, name);
    rmSync(place, { recursive: true });
    symlinkSync(v, place);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(readdirSync(v)).toEqual([]);
    expect(w.calls().filter((c) => c.includes('-X PUT') || c.includes('--data-binary'))).toEqual([]);
  });

  it.each([
    ['state', 'PUT_mac_display'],
    ['spool', 'GET_mac_waiting'],
  ])('%s swapped for a link while curl runs: nothing is written through it', (name, key) => {
    const w = world();
    const v = victimDir(w);
    w.display();
    w.can('GET_mac_waiting.body', '{"messages":1}');
    w.can('GET_mac_messages.body', messages());
    w.can(`hook_${key}.sh`, `mv '${join(w.base, name)}' '${join(w.base, name)}.real'; ln -s '${v}' '${join(w.base, name)}'`);
    const r = w.run();
    expect(r.code).toBe(0);
    expect(readdirSync(v)).toEqual([]);
    expect(existsSync(join(w.base, `${name}.real`))).toBe(true);
  }, 120_000);
});

describe('a folder is held by its identity', () => {
  it.each(['state', 'spool', 'log', 'spool/outbox'])('%s swapped for another real folder between the check and the cd: nothing is written', (name) => {
    const w = world();
    w.display();
    const place = join(w.base, name);
    const real = `${place}.real`;
    w.can('hook_security.sh', `[ -e '${real}' ] || { mv '${place}' '${real}' && mkdir '${place}'; }`);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(readdirSync(place)).toEqual([]);
    if (name === 'state' || name === 'spool') expect(w.calls()).toEqual([]);
  });
});

describe('what the courier does with each refusal status', () => {
  const REPLY = '1700000000001-0123abcd-reply.json';
  const outboxFiles = (w: ReturnType<typeof world>) => readdirSync(join(w.spool, 'outbox'));

  it.each([401, 403, 429])('a %i on a reply keeps it, stops the run and logs the status', (code) => {
    const w = world();
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    w.outbox('1700000000002-0123abcd-reply.json', '{"item":"q-1","text":"again"}');
    w.can('POST_mac_replies.code', String(code));
    w.can('GET_mac_waiting.body', '{"messages":0}');
    w.run();
    expect(outboxFiles(w).sort()).toEqual([REPLY, '1700000000002-0123abcd-reply.json']);
    expect(w.field('outbox')).toBe('0/2/0');
    expect(w.field('ostatus')).toBe(String(code));
    expect(w.calls().filter((c) => c.includes('/mac/replies')).length).toBe(1);
    expect(w.calls().filter((c) => c.includes('/mac/waiting'))).toEqual([]);
  });

  it.each([400, 404, 409, 413, 422])('a %i on a reply drops it, counts it and logs the status', (code) => {
    const w = world();
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    w.can('POST_mac_replies.code', String(code));
    w.run();
    expect(outboxFiles(w)).toEqual([]);
    expect(w.field('outbox')).toBe('0/0/1');
    expect(w.field('ostatus')).toBe(String(code));
  });

  it.each([408, 418, 500, 503, 0])('a %i on a reply keeps it and the run goes on to the waiting count', (code) => {
    const w = world();
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    w.can('POST_mac_replies.code', String(code).padStart(3, '0'));
    w.run();
    expect(outboxFiles(w)).toEqual([REPLY]);
    expect(w.field('outbox')).toBe('0/1/0');
    expect(w.calls().filter((c) => c.includes('/mac/waiting')).length).toBe(1);
  });

  it.each([401, 403, 429])('a %i on the display is not remembered as refused and stops the run', (code) => {
    const w = world();
    w.display();
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    w.can('PUT_mac_display.code', String(code));
    w.run();
    expect(w.field('display')).toBe(`status:${code}`);
    expect(existsSync(join(w.state, 'refused-display.json'))).toBe(false);
    expect(existsSync(join(w.state, 'sent-display.json'))).toBe(false);
    expect(outboxFiles(w)).toEqual([REPLY]);
    expect(w.calls().filter((c) => c.includes('/mac/replies') || c.includes('/mac/waiting'))).toEqual([]);
  });

  it.each([400, 404, 409, 413, 422])('a %i on the display is remembered as refused and the run goes on', (code) => {
    const w = world();
    w.display();
    w.can('PUT_mac_display.code', String(code));
    w.run();
    expect(w.field('display')).toBe(`status:${code}`);
    expect(existsSync(join(w.state, 'refused-display.json'))).toBe(true);
    expect(w.calls().filter((c) => c.includes('/mac/waiting')).length).toBe(1);
  });

  it.each([408, 418])('a %i on the display is not remembered and the run goes on', (code) => {
    const w = world();
    w.display();
    w.can('PUT_mac_display.code', String(code));
    w.run();
    expect(w.field('display')).toBe(`status:${code}`);
    expect(existsSync(join(w.state, 'refused-display.json'))).toBe(false);
    expect(w.calls().filter((c) => c.includes('/mac/waiting')).length).toBe(1);
  });

  it('the log has no ostatus field when the outbox saw no refusal', () => {
    const w = world();
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    w.can('POST_mac_replies.code', '201');
    w.run();
    expect(w.field('ostatus')).toBeUndefined();
  });
});

// Cloudflare's new secret form, built at run time from parts so no source line holds a whole one.
const NEW_FORM = 'cfast_' + 'A'.repeat(20) + 'z9'.repeat(10) + '0123abcd';

// The world with the keychain answering the given bytes for the secret and the id.
function keyWorld(secret: Buffer | string, id: Buffer | string = KEY_ID) {
  const w = world();
  writeFileSync(join(w.canned, 'secret.bin'), Buffer.concat([Buffer.from(secret), Buffer.from('\n')]));
  writeFileSync(join(w.canned, 'id.bin'), Buffer.concat([Buffer.from(id), Buffer.from('\n')]));
  writeFileSync(join(w.path, 'security'), `#!/bin/sh
svc=
prev=
for a in "$@"; do
  [ "$prev" = -s ] && svc=$a
  prev=$a
done
case $svc in
  wideawake-mac-id) cat '${w.canned}/id.bin' ;;
  wideawake-mac-secret) cat '${w.canned}/secret.bin' ;;
  *) exit 44 ;;
esac
`);
  chmodSync(join(w.path, 'security'), 0o755);
  w.display();
  w.can('GET_mac_waiting.body', '{"messages":0}');
  return w;
}

describe('the key shape', () => {
  it('a new-form secret is read back and sent', () => {
    const w = keyWorld(NEW_FORM);
    w.outbox('1700000000001-0123abcd-reply.json', '{"item":"q-1","text":"hello"}');
    w.can('POST_mac_replies.code', '201');
    w.run();
    expect(w.field('key')).toBe('ok');
    const calls = w.logFile('stdin.log').split('---\n').filter((s) => s !== '');
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.length).toBe(w.calls().length);
    for (const c of calls) {
      expect(c).toBe(`header = "CF-Access-Client-Id: ${KEY_ID}"\nheader = "CF-Access-Client-Secret: ${NEW_FORM}"\n`);
    }
    expect(w.calls().join('\n')).not.toContain(NEW_FORM);
    expect(w.logText()).not.toContain(NEW_FORM);
  }, 60_000);

  const head = 'cfast_' + 'A'.repeat(20);
  const mid = 'z9'.repeat(10);
  const evil = 'url = "https://evil.example.test/"';
  const nul = '\u0000';
  it.each([
    ['the new form with a NUL and a curl line after it', NEW_FORM + nul + '\n' + evil],
    ['the new form with a NUL then x', NEW_FORM + nul + 'x'],
    ['the new form with a space', head + ' ' + mid.slice(1) + '0123abcd'],
    ['the new form with a quote', head + '"' + mid.slice(1) + '0123abcd'],
    ['the new form with 39 characters', 'cfast_' + 'A'.repeat(19) + mid + '0123abcd'],
    ['the new form with 41 characters', 'cfast_' + 'A'.repeat(21) + mid + '0123abcd'],
    ['the new form with an accented letter', head + 'é' + mid.slice(2) + '0123abcd'],
    ['the new form with a capital in the checksum', head + mid + '0123abcD'],
    ['the legacy form with a NUL and a curl line after it', KEY + nul + '\n' + evil],
    ['the legacy form with a NUL then x', KEY + nul + 'x'],
  ])('a secret that is %s is key=missing and nothing is sent', (_n, secret) => {
    const w = keyWorld(secret);
    w.outbox('1700000000001-0123abcd-reply.json', '{"item":"q-1","text":"hello"}');
    w.run();
    expect(w.field('key')).toBe('missing');
    expect(w.calls()).toEqual([]);
  }, 60_000);

  it.each([
    ['an id with a NUL then x', `${KEY_ID}${nul}x`],
    ['an id with a NUL and a curl line after it', `${KEY_ID}${nul}\n${evil}`],
  ])('%s is key=missing and nothing is sent', (_n, id) => {
    const w = keyWorld(KEY, id);
    w.outbox('1700000000001-0123abcd-reply.json', '{"item":"q-1","text":"hello"}');
    w.run();
    expect(w.field('key')).toBe('missing');
    expect(w.calls()).toEqual([]);
  }, 60_000);
});

describe('the key shape: a character replaced in place keeps the length, so only the class refuses it', () => {
  const pad = (s: string, n: number) => s + 'a'.repeat(n - s.length);
  const inject = 'url = "https://evil.example.test/x';
  const at = (n: number, c: string) => 'a'.repeat(n) + c + 'a'.repeat(63 - n);
  it.each([
    ['a quote', at(8, '"')],
    ['a newline', at(8, '\n')],
    ['a space', at(8, ' ')],
    ['a quote, a newline and a url line', pad('a'.repeat(8) + '"\n' + inject, 64)],
  ])('a legacy secret of 64 bytes with %s is key=missing and nothing is sent', (_n, secret) => {
    expect(Buffer.byteLength(secret)).toBe(64);
    const w = keyWorld(secret);
    w.outbox('1700000000001-0123abcd-reply.json', '{"item":"q-1","text":"hello"}');
    w.run();
    expect(w.field('key')).toBe('missing');
    expect(w.calls()).toEqual([]);
  }, 60_000);

  it('an id of 32 bytes and .access carrying a quote, a newline and a url line is key=missing and nothing is sent', () => {
    const id = ('"\n' + inject).slice(0, 32) + '.access';
    expect(Buffer.byteLength(id)).toBe(39);
    const w = keyWorld(KEY, id);
    w.outbox('1700000000001-0123abcd-reply.json', '{"item":"q-1","text":"hello"}');
    w.run();
    expect(w.field('key')).toBe('missing');
    expect(w.calls()).toEqual([]);
  }, 60_000);
});
