import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dirname, 'h2-machine.sh');
const HOST = 'site.example.test';
const TEAM = 'team.example-access.test';
const WD = 'worker.example.test';

// A fake curl. The last argument is the URL; the canned answer is the file
// named after it in $FAKE_DIR (scheme dropped, "/" turned into "_"). The answer
// is what curl's -w prints: status, redirect URL, X-Robots-Tag, one per line.
// A file "<name>.exit" holds "<code> <stderr line>" and makes the fake fail.
// If the script asks for header output (-D, -i, -I) the fake prints a proxy's
// CONNECT reply first, as a sandboxed session would see it.
const FAKE_CURL = `#!/bin/sh
for a; do url="$a"; case "$a" in -D|-i|-I|--include|--dump-header) hdr=1;; esac; done
echo "$@" >> "$FAKE_DIR/args.log"
name=$(printf '%s' "\${url#https://}" | tr '/' '_')
if [ -f "$FAKE_DIR/$name.exit" ]; then
  read code msg < "$FAKE_DIR/$name.exit"; echo "$msg" >&2; exit "$code"
fi
if [ -n "$hdr" ]; then printf 'HTTP/1.1 200 Connection Established\\r\\n\\r\\n'; fi
if [ -f "$FAKE_DIR/$name" ]; then sed "s/^/H2:/" "$FAKE_DIR/$name"; exit 0; fi
echo "curl: (6) Could not resolve host" >&2; exit 6
`;

const gate = `302\nhttps://${TEAM}/cdn-cgi/access/login/x\n\n`;
const dirs: string[] = [];

function setup(answers: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'h2-'));
  dirs.push(dir);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'curl'), FAKE_CURL);
  chmodSync(join(bin, 'curl'), 0o755);
  for (const [name, body] of Object.entries(answers)) writeFileSync(join(dir, name), body);
  return dir;
}
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

function run(dir: string, args: string[]) {
  const r = spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, FAKE_DIR: dir },
    timeout: 60_000,
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

const gated = (extra: Record<string, string> = {}) => ({
  [`${HOST}_`]: gate,
  [`${HOST}_robots.txt`]: gate,
  [`${HOST}_api_state`]: gate,
  [`${HOST}_mac_waiting`]: gate,
  ...extra,
});

describe('deploy/h2-machine.sh', () => {
  it('passes when every path is gated by the team domain and workers.dev does not resolve', () => {
    const { code, out } = run(setup(gated()), [HOST, TEAM, WD]);
    expect(out).toContain(`ok GET https://${HOST}/ is gated (302)`);
    expect(out).toContain(`ok GET https://${HOST}/mac/waiting is gated (302)`);
    expect(out).toContain('ok workers.dev');
    expect(out).toContain('READERS');
    expect(code).toBe(0);
  });

  it('skips workers.dev with a fixed line when no third argument is given', () => {
    const { code, out } = run(setup(gated()), [HOST, TEAM]);
    expect(out).toContain('skipped workers.dev: no hostname given');
    expect(code).toBe(0);
  });

  it('is not fooled by a proxy CONNECT reply before the answer', () => {
    const { code, out } = run(setup(gated()), [HOST, TEAM]);
    expect(out).not.toMatch(/FAIL/);
    expect(code).toBe(0);
  });

  it.each([
    ['200', '200\n\n\n'],
    ['204', '204\n\n\n'],
    ['401', '401\n\n\n'],
    ['403', '403\n\nnoindex, nofollow\n'],
    ['404', '404\n\n\n'],
    ['503', '503\n\nnoindex, nofollow\n'],
    ['301', `301\nhttps://${TEAM}/\n\n`],
    ['307', `307\nhttps://${TEAM}/\n\n`],
    ['an empty status', '000\n\n\n'],
  ])('fails on %s and prints the status seen', (status, body) => {
    const dir = setup(gated({ [`${HOST}_api_state`]: body }));
    const { code, out } = run(dir, [HOST, TEAM]);
    expect(out).toMatch(/FAIL GET https:\/\/site\.example\.test\/api\/state is gated: /);
    if (/^\d/.test(status)) expect(out).toContain(status);
    expect(out).toMatch(/nothing may be sent/i);
    expect(code).toBe(1);
  });

  it('fails on a 302 to another host', () => {
    const dir = setup(gated({ [`${HOST}_robots.txt`]: '302\nhttps://evil.example.test/login\n\n' }));
    const { code, out } = run(dir, [HOST, TEAM]);
    expect(out).toMatch(/FAIL .*robots\.txt.*evil\.example\.test/);
    expect(code).toBe(1);
  });

  it('fails on a 302 to another team host, even one under the same suffix', () => {
    const dir = setup(gated({ [`${HOST}_`]: '302\nhttps://other.example-access.test/x\n\n' }));
    expect(run(dir, [HOST, TEAM]).code).toBe(1);
    const dir2 = setup(gated({ [`${HOST}_`]: `302\nhttps://${TEAM}.evil.example.test/x\n\n` }));
    expect(run(dir2, [HOST, TEAM]).code).toBe(1);
  });

  it('fails when a site path does not answer, and says why', () => {
    const dir = setup(gated({ [`${HOST}_api_state.exit`]: '28 curl: (28) Operation timed out' }));
    const { code, out } = run(dir, [HOST, TEAM]);
    expect(out).toMatch(/FAIL .*api\/state.*Operation timed out/);
    expect(code).toBe(1);
  });

  it.each([
    ['200', '200\n\n\n'],
    ['403 with the header', '403\n\nnoindex, nofollow\n'],
    ['404 with the header', '404\n\nnoindex, nofollow\n'],
    ['500', '500\n\n\n'],
    ['503', '503\n\n\n'],
    ['403', '403\n\n\n'],
    ['429', '429\n\n\n'],
    ['302', '302\nhttps://elsewhere.example.test/\n\n'],
    ['301', '301\nhttps://elsewhere.example.test/\n\n'],
    ['404 with a Location', '404\nhttps://elsewhere.example.test/\n\n'],
    ['an empty status', '000\n\n\n'],
  ])('fails when workers.dev answers %s', (_name, body) => {
    const dir = setup(gated({ [`${WD}_`]: body }));
    const { code, out } = run(dir, [HOST, TEAM, WD]);
    expect(out).toMatch(/FAIL workers\.dev https:\/\/worker\.example\.test\/ does not answer with the Worker: /);
    expect(code).toBe(1);
  });

  it('accepts a bare 404 from Cloudflare on workers.dev', () => {
    const { code, out } = run(setup(gated({ [`${WD}_`]: '404\n\n\n' })), [HOST, TEAM, WD]);
    expect(out).toContain('ok workers.dev https://worker.example.test/ does not answer with the Worker');
    expect(code).toBe(0);
  });

  it('marks a curl failure other than exit 6 UNCHECKED and exits 3', () => {
    const dir = setup(gated({ [`${WD}_.exit`]: '56 curl: (56) CONNECT tunnel failed, response 403' }));
    const { code, out } = run(dir, [HOST, TEAM, WD]);
    expect(out).toMatch(/UNCHECKED workers\.dev.*CONNECT tunnel failed/);
    expect(code).toBe(3);
  });

  it('exits 1 when a site check fails even though workers.dev is unchecked', () => {
    const dir = setup(gated({ [`${HOST}_api_state`]: '200\n\n\n', [`${WD}_.exit`]: '56 curl: (56) x' }));
    expect(run(dir, [HOST, TEAM, WD]).code).toBe(1);
  });

  it('compares the team domain case-insensitively', () => {
    const dir = setup(gated({ [`${HOST}_`]: `302\nhttps://TEAM.Example-Access.test/x\n\n` }));
    expect(run(dir, [HOST, TEAM]).code).toBe(0);
  });

  it('calls curl with the fixed flags, never follows redirects, sends no credential', () => {
    const dir = setup(gated());
    expect(run(dir, [HOST, TEAM]).code).toBe(0);
    const log = readFileSync(join(dir, 'args.log'), 'utf8');
    expect(log.split('\n')[0].startsWith('-q ')).toBe(true);
    expect(log).toContain('--cacert /etc/ssl/cert.pem');
    expect(log).toContain('--max-time 15');
    expect(log).toContain('--proto =https');
    expect(log).not.toMatch(/ -L|--location|authorization|cookie|token| -H| -b | -u /i);
  });

  it('refuses missing arguments and a hostname with more than a name in it', () => {
    expect(run(setup({}), []).code).toBe(2);
    expect(run(setup({}), [HOST]).code).toBe(2);
    expect(run(setup({}), ['user:pass@site.example.test', TEAM]).code).toBe(2);
    expect(run(setup({}), [HOST, 'https://team.example.test']).code).toBe(2);
  });
});

// The Mac application's gate answers a request with no key with 403 and two headers of its own. The fake prints
// them as curl's header_json would, after the three fixed lines.
const AUD = 'aud-made-up-0123456789';
const denial = (o: { status?: string; domain?: string | string[]; aud?: string | string[]; robots?: string; extra?: string } = {}) => {
  const arr = (v: string | string[]) => `[${(Array.isArray(v) ? v : [v]).map((x) => `"${x}"`).join(',')}]`;
  const rows: string[] = [];
  if (o.domain !== undefined || !('domain' in o)) rows.push(`  "cf-access-domain":${arr(o.domain ?? HOST)}`);
  if (o.aud !== undefined || !('aud' in o)) rows.push(`  "cf-access-aud":${arr(o.aud ?? AUD)}`);
  if (o.extra) rows.push(o.extra);
  return `${o.status ?? '403'}\n\n${o.robots ?? ''}\n{\n${rows.join(',\n')}\n}\n`;
};
const macWaiting = (body: string) => gated({ [`${HOST}_mac_waiting`]: body });
const ARGS = ['--mac-aud', AUD, HOST, TEAM];

describe('deploy/h2-machine.sh, the Mac application answering 403', () => {
  it('accepts a 403 on /mac/waiting with --mac-aud, both headers right, and says what it saw', () => {
    const { code, out } = run(setup(macWaiting(denial())), ARGS);
    expect(out).toMatch(new RegExp(`ok GET https://${HOST}/mac/waiting is gated \\(403.*cf-access-domain ${HOST}.*cf-access-aud`));
    expect(out).not.toMatch(/FAIL/);
    expect(code).toBe(0);
  });

  it('compares the domain header case-insensitively, as the audience exactly', () => {
    const { code } = run(setup(macWaiting(denial({ domain: 'SITE.Example.TEST' }))), ARGS);
    expect(code).toBe(0);
    expect(run(setup(macWaiting(denial({ aud: AUD.toUpperCase() }))), ARGS).code).toBe(1);
  });

  it('still accepts the 302 to the team domain on every path, with or without --mac-aud', () => {
    const { code, out } = run(setup(gated()), ARGS);
    expect(out).toContain(`ok GET https://${HOST}/mac/waiting is gated (302)`);
    expect(code).toBe(0);
    expect(run(setup(gated()), [HOST, TEAM]).code).toBe(0);
  });

  it.each([
    ['a wrong audience', ARGS, denial({ aud: 'aud-other' })],
    ['an audience with a suffix', ARGS, denial({ aud: `${AUD}x` })],
    ['an audience with a space', ARGS, denial({ aud: `${AUD} ` })],
    ['a wrong domain', ARGS, denial({ domain: 'other.example.test' })],
    ['a domain with a suffix', ARGS, denial({ domain: `${HOST}.evil.example.test` })],
    ['no domain header', ARGS, denial({ domain: undefined })],
    ['no audience header', ARGS, denial({ aud: undefined })],
    ['no headers', ARGS, '403\n\n\n{\n}\n'],
    ['no header listing at all', ARGS, '403\n\n\n'],
    ['a doubled audience', ARGS, denial({ aud: [AUD, AUD] })],
    ['a doubled domain', ARGS, denial({ domain: [HOST, HOST] })],
    ['a second audience of another value', ARGS, denial({ aud: [AUD, 'aud-other'] })],
    ['the audience header twice as two keys', ARGS, denial({ extra: `  "CF-Access-Aud":["${AUD}"]` })],
    ['the header values empty', ARGS, denial({ domain: '', aud: '' })],
    ['no --mac-aud', [HOST, TEAM], denial()],
    ['a 401 with both headers right', ARGS, denial({ status: '401' })],
    ['a 404 with both headers right', ARGS, denial({ status: '404' })],
    ['a 200 with both headers right', ARGS, denial({ status: '200' })],
  ])('fails the /mac/waiting line on %s', (_n, args, body) => {
    const { code, out } = run(setup(macWaiting(body)), args);
    expect(out).toMatch(new RegExp(`FAIL GET https://${HOST}/mac/waiting is gated: `));
    expect(out).not.toContain(`ok GET https://${HOST}/mac/waiting`);
    expect(code).toBe(1);
  });

  it.each(['/', '/robots.txt', '/api/state'])('fails a 403 with both headers right on %s', (path) => {
    const name = `${HOST}_${path.slice(1).replace('/', '_')}`;
    const { code, out } = run(setup(gated({ [name]: denial() })), ARGS);
    expect(out).toMatch(new RegExp(`FAIL GET https://${HOST}${path.replace('.', '\\.')} is gated: `));
    expect(code).toBe(1);
  });

  it('sends the header_json field in its curl line, and nothing that carries a credential', () => {
    const dir = setup(macWaiting(denial()));
    expect(run(dir, ARGS).code).toBe(0);
    const log = readFileSync(join(dir, 'args.log'), 'utf8');
    expect(log).toContain('%{header_json}');
    expect(log).not.toMatch(/ -L|--location|authorization|cookie|token| -H| -b | -u /i);
  });

  it.each([
    ['--mac-aud with nothing after it', ['--mac-aud']],
    ['--mac-aud with only the hostnames after it', ['--mac-aud', HOST, TEAM]],
    ['an audience with a space in it', ['--mac-aud', 'a b', HOST, TEAM]],
    ['an audience with a quote in it', ['--mac-aud', 'a"b', HOST, TEAM]],
    ['an empty audience', ['--mac-aud', '', HOST, TEAM]],
    ['the flag given after the names', [HOST, TEAM, '--mac-aud', AUD]],
    ['an unknown flag', ['--other', AUD, HOST, TEAM]],
  ])('refuses %s with exit 2', (_n, args) => {
    expect(run(setup(gated()), args).code).toBe(2);
  });
});
