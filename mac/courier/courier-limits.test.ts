import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { SLOW_TABLE_PLUTIL } from './fake-site.ts';
import { fakeBin, runZsh, testCopy } from './harness.ts';
import type { Stops } from './harness.ts';

const script = join(import.meta.dirname, 'courier');
const KEY = 'a'.repeat(64);
const KEY_ID = `${'b'.repeat(32)}.access`;
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// A curl stand-in: logs "<METHOD> <route>" a call, answers by route.
const FAKE_CURL = (logs: string) => `#!/bin/sh
logs='${logs}'
out=; url=; method=; body=; prev=
for a in "$@"; do
  case $prev in
    -o) out=$a ;;
    -X) method=$a ;;
    --data-binary) body=$a ;;
  esac
  case $a in https://*) url=$a ;; esac
  prev=$a
done
cat > /dev/null
[ -z "$body" ] || [ -n "$method" ] || method=POST
[ -n "$method" ] || method=GET
route=\${url#https://*/mac/}
printf '%s %s\\n' "$method" "$route" >> "$logs/calls.log"
code=200
case "$method $route" in 'PUT display'|'POST settle') code=204 ;; 'POST replies'|'POST receipts') code=201 ;; esac
if [ "$method $route" = 'GET waiting' ] && [ -n "$out" ]; then
  n=\${out#/dev/fd/}
  printf %s '{"messages":0}' >&\$n
fi
printf '%s' "$code"
`;

const FAKE_SECURITY = `#!/bin/sh
svc=; prev=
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

const SLEEPING_PLUTIL = `#!/bin/sh
sleep 0.2
exec /usr/bin/plutil "$@"
`;

let copies = 0;
function world() {
  const root = mkdtempSync(join(tmpdir(), 'wideawake-courier-limits-'));
  roots.push(root);
  const home = join(root, 'home');
  const base = join(home, 'wideawake');
  const logs = join(root, 'logs');
  mkdirSync(home);
  mkdirSync(logs);
  for (const d of ['spool/outbox', 'state', 'log']) mkdirSync(join(base, d), { recursive: true, mode: 0o700 });
  const fast = fakeBin(join(root, 'fast'), { curl: FAKE_CURL(logs), security: FAKE_SECURITY });
  // A body's check never makes the table's start, so for an outbox file every start sleeps 0.2 s.
  const slow = fakeBin(join(root, 'slow'), { curl: FAKE_CURL(logs), security: FAKE_SECURITY, plutil: SLOW_TABLE_PLUTIL });
  const w = {
    root, home, base, logs,
    spool: join(base, 'spool'),
    state: join(base, 'state'),
    /** One run: `stops` as the copy takes them, `slow` for the sleeping plutil stand-in. */
    run(stops: Stops, slowPlutil: boolean) {
      const copy = testCopy(script, join(root, `bin${copies++}`), stops);
      const settings = join(root, `bin${copies - 1}`, 'settings');
      writeFileSync(settings, [`uid=${process.getuid!()}`, 'user=tester', `home=${home}`, `base=${base}`, 'host=dashboard.example.test', `claude=${home}/.local/bin/claude`].join('\n') + '\n');
      chmodSync(settings, 0o644);
      return runZsh(copy, [], { path: slowPlutil ? slow : fast, home, cwd: root });
    },
    short: { display: 2, body: 2 } as Stops,
    late() { return w.run(w.short, true); },
    lifted() { return w.run('lifted', false); },
    field(name: string) {
      const lines = existsSync(join(base, 'log', 'courier.log')) ? readFileSync(join(base, 'log', 'courier.log'), 'utf8').trimEnd().split('\n') : [];
      const m = new RegExp(`(?:^| )${name}=(\\S*)`).exec(lines[lines.length - 1] ?? '');
      return m ? m[1] : undefined;
    },
    calls() { return existsSync(join(logs, 'calls.log')) ? readFileSync(join(logs, 'calls.log'), 'utf8').split('\n').filter((l) => l !== '') : []; },
    count(call: string) { return w.calls().filter((c) => c === call).length; },
    display(d: unknown = exampleDisplay) { writeFileSync(join(w.spool, 'display.json'), typeof d === 'string' ? d : JSON.stringify(d)); },
    outbox(name: string, text: string) { writeFileSync(join(w.spool, 'outbox', name), text); },
    st(name: string) { const f = join(w.state, name); return existsSync(f) ? readFileSync(f, 'utf8') : undefined; },
  };
  return w;
}

const msgId = (i: number) => `${i.toString(16).padStart(8, '0')}-4567-89ab-cdef-0123456789ab`;
const receipt = (n = 200) => JSON.stringify({ ids: Array.from({ length: n }, (_, i) => msgId(i)) });
const RECEIPT = '1700000000001-0123abcd-receipt.json';
const REPLY = '1700000000002-0123abcd-reply.json';
const keyOf = (n: number) => [0, 1, 2, 3].map((p) => String.fromCharCode(97 + (Math.floor(n / 26 ** p) % 26))).join('');

describe('the clock says late, in every check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wideawake-courier-late-'));
  roots.push(dir);
  const home = join(dir, 'home');
  mkdirSync(home);
  const slow = fakeBin(join(dir, 'slow'), { plutil: SLEEPING_PLUTIL });
  const file = (name: string, text: string) => {
    const f = join(dir, name);
    writeFileSync(f, text);
    return f;
  };
  const check = (stops: Stops, kind: string, f: string, path = slow) => runZsh(testCopy(script, join(dir, `c${copies++}`), stops), ['--check', f, '--kind', kind], { path, home, cwd: dir });

  it('the clock says late in a display', () => {
    const t0 = Date.now();
    const table = fakeBin(join(dir, 'slow-table'), { plutil: SLOW_TABLE_PLUTIL });
    const r = check({ display: 2, body: 2 }, 'display', file('d.json', JSON.stringify(exampleDisplay)), table);
    expect(Date.now() - t0).toBeLessThan(7_000);
    expect(r.out).toMatch(/^refused \S+ late\n$/);
    expect(r.code).toBe(1);
  }, 60_000);

  it('the stops are used for a body too: a receipt with stops of 1 second', () => {
    const t0 = Date.now();
    const r = check({ display: 1, body: 1 }, 'receipt', file('r1.json', receipt()));
    expect(Date.now() - t0).toBeLessThan(6_000);
    expect(r.out).toMatch(/^refused \S+ late\n$/);
    expect(r.code).toBe(1);
  }, 60_000);

  it('the clock in the receipt loop', () => {
    const t0 = Date.now();
    const r = check({ display: 2, body: 2 }, 'receipt', file('r2.json', receipt()));
    expect(Date.now() - t0).toBeLessThan(7_000);
    const m = /^refused ids\[(\d+)\] late\n$/.exec(r.out);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeLessThan(200);
  }, 60_000);

  it('the clock in body_string', () => {
    const marker = join(dir, 'first-call');
    const first = fakeBin(join(dir, 'first'), { plutil: `#!/bin/sh\nif [ ! -e '${marker}' ]; then : > '${marker}'; sleep 1.2; fi\nexec /usr/bin/plutil "$@"\n` });
    const r = check({ display: 2, body: 1 }, 'settle', file('s.json', '{"item":"q-1"}'), first);
    expect(r.out).toBe('refused item late\n');
  }, 60_000);

  it('the clock in check_messages', () => {
    const body = JSON.stringify({
      messages: Array.from({ length: 200 }, (_, i) => ({ id: msgId(i), item: 'q-1', from: 'owner', text: 'hello', at: '2026-12-03T10:00:00Z', pickedUpAt: null })),
    });
    const t0 = Date.now();
    const r = check({ display: 2, body: 2 }, 'messages', file('m.json', body));
    expect(Date.now() - t0).toBeLessThan(7_000);
    const m = /^refused messages\[(\d+)\](\.[A-Za-z]+)? late\n$/.exec(r.out);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeLessThan(200);
  }, 60_000);
});

describe('a display the clock stops', () => {
  it('a display stopped by the clock is tried again and sent', () => {
    const w = world();
    w.display();
    w.late();
    expect(w.field('display')).toMatch(/^refused:[\w.[\]]+:late$/);
    expect(w.count('PUT display')).toBe(0);
    expect(w.st('refused-display.json')).toBeUndefined();
    expect(w.st('late-display.count')).toBe('1');
    w.lifted();
    expect(w.field('display')).toBe('sent');
    expect(w.count('PUT display')).toBe(1);
    expect(w.st('late-display.json')).toBeUndefined();
    expect(w.st('late-display.count')).toBeUndefined();
  }, 120_000);

  it('a display late three times running is not remembered, and is sent when its pause is over', () => {
    const w = world();
    w.display();
    for (const n of [1, 2, 3]) {
      w.late();
      expect(w.field('display')).toMatch(/^refused:[\w.[\]]+:late$/);
      expect(w.st('refused-display.json')).toBeUndefined();
      expect(w.st('late-display.count')).toBe(String(n));
    }
    w.lifted();
    expect(w.field('display')).toBe('late:3');
    expect(w.count('PUT display')).toBe(0);
    const before = Date.now() / 1000 - 121;
    utimesSync(join(w.state, 'late-display.count'), before, before);
    w.lifted();
    expect(w.field('display')).toBe('sent');
    expect(w.count('PUT display')).toBe(1);
    expect(w.st('late-display.json')).toBeUndefined();
    expect(w.st('late-display.count')).toBeUndefined();
  }, 180_000);

  it('a changed display starts the count again', () => {
    const w = world();
    w.display();
    w.late();
    w.late();
    expect(w.st('late-display.count')).toBe('2');
    const changed = structuredClone(exampleDisplay);
    changed.groups[0]!.working = 'Building the intake form, again';
    w.display(changed);
    w.late();
    expect(w.st('late-display.count')).toBe('1');
    expect(w.st('refused-display.json')).toBeUndefined();
    expect(w.st('late-display.json')).toBe(JSON.stringify(changed));
  }, 180_000);

  it('a count that cannot be written leaves the late display as it was', () => {
    const w = world();
    w.display();
    w.late();
    w.late();
    expect(w.st('late-display.count')).toBe('2');
    const first = w.st('late-display.json');
    const changed = structuredClone(exampleDisplay);
    changed.groups[0]!.working = 'Building the intake form, again';
    w.display(changed);
    chmodSync(join(w.state, 'late-display.count'), 0o400);
    w.late();
    expect(w.st('late-display.json')).toBe(first);
    expect(w.st('refused-display.json')).toBeUndefined();
    chmodSync(join(w.state, 'late-display.count'), 0o600);
    w.late();
    expect(w.st('late-display.count')).toBe('1');
    expect(w.st('late-display.json')).toBe(JSON.stringify(changed));
    expect(w.st('refused-display.json')).toBeUndefined();
  }, 180_000);

  it('a display file that cannot be written after the count leaves a count that restarts', () => {
    const w = world();
    w.display();
    w.late();
    w.late();
    const first = w.st('late-display.json');
    const changed = structuredClone(exampleDisplay);
    changed.groups[0]!.working = 'Building the intake form, again';
    w.display(changed);
    chmodSync(join(w.state, 'late-display.json'), 0o400);
    w.late();
    expect(w.st('late-display.count')).toBe('1');
    expect(w.st('late-display.json')).toBe(first);
    chmodSync(join(w.state, 'late-display.json'), 0o600);
    w.late();
    expect(w.st('late-display.count')).toBe('1');
    expect(w.st('late-display.json')).toBe(JSON.stringify(changed));
    expect(w.st('refused-display.json')).toBeUndefined();
  }, 180_000);

  it('a display over the budget is remembered and skipped', () => {
    const w = world();
    const d = structuredClone(exampleDisplay) as unknown as Record<string, unknown>;
    d.vocab = Object.fromEntries(Array.from({ length: 5_001 }, (_, i) => [keyOf(i), 'x']));
    w.display(d);
    w.run('real', false);
    expect(w.field('display')).toMatch(/^refused:vocab\.[a-z]{4}:too-large$/);
    expect(w.st('refused-display.json')).toBe(JSON.stringify(d));
    expect(w.st('late-display.count')).toBeUndefined();
    w.run('real', false);
    expect(w.field('display')).toBe('same');
    expect(w.count('PUT display')).toBe(0);
  }, 60_000);
});

describe('an outbox file the clock stops', () => {
  it('an outbox file stopped by the clock is kept', () => {
    const w = world();
    w.outbox(RECEIPT, receipt());
    w.late();
    expect(existsSync(join(w.spool, 'outbox', RECEIPT))).toBe(true);
    expect(w.field('outbox')).toBe('0/1/0');
    expect(w.count('POST receipts')).toBe(0);
    expect(w.st('late-outbox')).toBe(`${RECEIPT} 1`);
    w.lifted();
    expect(w.count('POST receipts')).toBe(1);
    expect(w.field('outbox')).toBe('1/0/0');
    expect(w.st('late-outbox')).toBeUndefined();
    expect(existsSync(join(w.spool, 'outbox', RECEIPT))).toBe(false);
  }, 120_000);

  it('an outbox file late three times running is dropped', () => {
    const w = world();
    w.outbox(RECEIPT, receipt());
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    for (const n of [1, 2]) {
      w.late();
      expect(w.st('late-outbox')).toBe(`${RECEIPT} ${n}`);
      expect(w.field('outbox')).toBe('0/2/0');
      expect(w.count('POST replies')).toBe(0);
    }
    w.late();
    expect(existsSync(join(w.spool, 'outbox', RECEIPT))).toBe(false);
    expect(w.field('ostatus')).toBe('late');
    expect(w.field('outbox')).toBe('1/0/1');
    expect(w.count('POST replies')).toBe(1);
    expect(w.st('late-outbox')).toBeUndefined();
  }, 240_000);
});

describe('the late files', () => {
  it.each(['late-display.json', 'late-display.count', 'late-outbox'])('a link at %s stops the run', (name) => {
    const w = world();
    w.display();
    const target = join(w.root, 'target');
    writeFileSync(target, 'keep');
    symlinkSync(target, join(w.state, name));
    w.run('real', false);
    expect(w.field('waiting')).toBe('error:link');
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(w.calls()).toEqual([]);
  }, 60_000);

  it('the approved limits still pass as written', () => {
    const lines = readFileSync(join(import.meta.dirname, 'courier-check.test.ts'), 'utf8').split('\n');
    expect(lines[392]).toContain('too-large\\n');
    expect(lines[403]).toContain('too-large\\n');
  });
});
