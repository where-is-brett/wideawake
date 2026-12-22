import { identify, jwksKeySource } from '../src/access.ts';
import type { KeySource } from '../src/access.ts';
import { readSettings } from '../src/settings.ts';
import type { Settings } from '../src/settings.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';

const NOW = 1_800_000_000_000;
const now = () => NOW;
const S = NOW / 1000;
const iss = `https://${TEAM}`;

const env = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  READERS: 'owner=Owner@example.test;sam=sam@example.test',
  MAC_ROUTES: 'on',
  ACCESS_AUD_MAC: AUD_MAC,
  MAC_KEY_ID: KEY_ID,
  PROJECT: 'example-project',
};
const settings: Settings = readSettings(env);
const noMac: Settings = readSettings({ ...env, MAC_ROUTES: 'off' });

const person = { iss, aud: [AUD_SITE], sub: 'user-1', email: 'owner@example.test', exp: S + 600 };
const service = { iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: S + 600 };

function reqWith(token: string | null): Request {
  const headers = new Headers();
  if (token !== null) headers.set('Cf-Access-Jwt-Assertion', token);
  return new Request('https://dash.example.test/', { headers });
}
const source = (jwks: { keys: JsonWebKey[] }): KeySource => ({
  keys: async (_team, kid) => jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null,
});

describe('identify', () => {
  let team: Awaited<ReturnType<typeof makeTeam>>;
  let other: Awaited<ReturnType<typeof makeTeam>>;
  let keys: KeySource;
  beforeAll(async () => {
    team = await makeTeam();
    other = await makeTeam();
    keys = source(team.jwks);
  });

  const why = async (token: string, s: Settings = settings, k: KeySource = keys) => {
    const c = await identify(reqWith(token), s, k, now);
    return c.kind === 'none' ? c.why : c.kind;
  };

  it('accepts a reader, matching the address case-insensitively', async () => {
    const c = await identify(reqWith(await team.sign(person)), settings, keys, now);
    expect(c).toEqual({ kind: 'reader', reader: { label: 'owner', address: 'owner@example.test', owner: true } });
    const c2 = await identify(reqWith(await team.sign({ ...person, email: 'SAM@Example.Test' })), settings, keys, now);
    expect(c2.kind === 'reader' && c2.reader.label).toBe('sam');
  });

  it('accepts aud as a plain string', async () => {
    const c = await identify(reqWith(await team.sign({ ...person, aud: AUD_SITE })), settings, keys, now);
    expect(c.kind).toBe('reader');
  });

  it('accepts the Mac service token', async () => {
    const c = await identify(reqWith(await team.sign(service)), settings, keys, now);
    expect(c).toEqual({ kind: 'mac' });
  });

  it('refuses a missing header and a token only in a cookie', async () => {
    expect((await identify(reqWith(null), settings, keys, now)).kind).toBe('none');
    const token = await team.sign(person);
    const req = new Request('https://dash.example.test/', { headers: { Cookie: `CF_Authorization=${token}` } });
    expect((await identify(req, settings, keys, now)).kind).toBe('none');
  });

  it('refuses when the site is not set up', async () => {
    const c = await identify(reqWith(await team.sign(person)), readSettings({}), keys, now);
    expect(c.kind).toBe('none');
  });

  it('refuses an expired token, and one expiring exactly now', async () => {
    expect(await why(await team.sign({ ...person, exp: S - 1 }))).toBe('expired');
    expect(await why(await team.sign({ ...person, exp: S }))).toBe('expired');
    expect(await why(await team.sign({ ...person, exp: undefined }))).toBe('expired');
  });

  it('checks nbf with 60 seconds of slack', async () => {
    expect((await identify(reqWith(await team.sign({ ...person, nbf: S + 60 })), settings, keys, now)).kind).toBe('reader');
    expect(await why(await team.sign({ ...person, nbf: S + 61 }))).toBe('not yet valid');
  });

  it('refuses a wrong issuer, including a trailing slash', async () => {
    expect(await why(await team.sign({ ...person, iss: 'https://example-other.cloudflareaccess.com' }))).toBe('wrong issuer');
    expect(await why(await team.sign({ ...person, iss: `${iss}/` }))).toBe('wrong issuer');
  });

  it('refuses a wrong audience', async () => {
    expect(await why(await team.sign({ ...person, aud: ['f'.repeat(64)] }))).toBe('wrong audience');
  });

  it('refuses an unknown kid', async () => {
    expect(await why(await team.sign(person, { kid: 'nope.access' }))).toBe('unknown kid');
  });

  it('refuses a signature from another key pair with the same kid', async () => {
    expect(await why(await other.sign(person))).toBe('signature mismatch');
  });

  it('refuses alg none and HS256', async () => {
    expect(await why(await team.sign(person, { alg: 'none' }))).toBe('bad alg');
    expect(await why(await team.sign(person, { alg: 'HS256' }))).toBe('bad alg');
  });

  it('refuses a tampered payload', async () => {
    const [h, , sg] = (await team.sign(person)).split('.');
    const forged = Buffer.from(JSON.stringify({ ...person, email: 'sam@example.test' })).toString('base64url');
    expect(await why(`${h}.${forged}.${sg}`)).toBe('signature mismatch');
  });

  it('refuses malformed tokens', async () => {
    for (const t of ['abc', 'a.b', 'a.b.c.d', '..', '!!!.@@@.###']) expect((await identify(reqWith(t), settings, keys, now)).kind).toBe('none');
  });

  it('refuses an email that is not a reader', async () => {
    expect(await why(await team.sign({ ...person, email: 'stranger@example.test' }))).toBe('not a reader');
  });

  it('refuses a reader with an empty or missing sub, or no email', async () => {
    expect(await why(await team.sign({ ...person, sub: '' }))).toBe('no subject');
    expect(await why(await team.sign({ ...person, sub: undefined }))).toBe('no subject');
    expect(await why(await team.sign({ ...person, email: undefined }))).toBe('no email');
  });

  it('refuses a service token whose common_name differs', async () => {
    expect(await why(await team.sign({ ...service, common_name: 'f'.repeat(32) + '.access' }))).toBe('mac key id');
  });

  it('refuses a service token while mac is null', async () => {
    expect(await why(await team.sign(service), noMac)).toBe('wrong audience');
  });

  it('refuses a service token on the site audience', async () => {
    expect(await why(await team.sign({ ...service, aud: [AUD_SITE] }))).toBe('no subject');
  });

  it('refuses a person carrying the Mac audience', async () => {
    expect(await why(await team.sign({ ...person, aud: [AUD_MAC], common_name: KEY_ID }))).toBe('mac subject');
    expect(await why(await team.sign({ ...service, email: 'owner@example.test' }))).toBe('mac has email');
  });

  it('refuses when the key fetch throws or answers 500', async () => {
    const token = await team.sign(person);
    const throwing: KeySource = { keys: async () => { throw new Error('boom'); } };
    expect(await why(token, settings, throwing)).toBe('keys unavailable');
    const failing = jwksKeySource(async () => new Response('x', { status: 500 }), now);
    expect(await why(token, settings, failing)).toBe('keys unavailable');
  });

  it('works end to end through the JWKS key source', async () => {
    const real = jwksKeySource(async () => Response.json(team.jwks), now);
    const c = await identify(reqWith(await team.sign(person)), settings, real, now);
    expect(c.kind).toBe('reader');
  });
});

describe('jwksKeySource', () => {
  const jwks = (kids: string[]) => ({ keys: kids.map((kid) => ({ kty: 'RSA', kid, n: 'AQAB', e: 'AQAB' })) });

  it('fetches the team certs url and caches for 10 minutes', async () => {
    let t = NOW;
    const urls: string[] = [];
    const src = jwksKeySource(async (u) => { urls.push(String(u)); return Response.json(jwks(['a'])); }, () => t);
    expect(await src.keys(TEAM, 'a')).not.toBeNull();
    t += 9 * 60 * 1000;
    expect(await src.keys(TEAM, 'a')).not.toBeNull();
    expect(urls).toEqual([`https://${TEAM}/cdn-cgi/access/certs`]);
    t += 2 * 60 * 1000;
    await src.keys(TEAM, 'a');
    expect(urls.length).toBe(2);
  });

  it('refetches once on an unknown kid, and once only', async () => {
    let n = 0;
    const src = jwksKeySource(async () => { n++; return Response.json(jwks(n === 1 ? ['a'] : ['a', 'b'])); }, now);
    await src.keys(TEAM, 'a');
    expect(await src.keys(TEAM, 'b')).not.toBeNull();
    expect(n).toBe(2);
    expect(await src.keys(TEAM, 'zzz')).toBeNull();
    expect(n).toBe(3);
  });

  it('does not refetch twice for a first-time unknown kid', async () => {
    let n = 0;
    const src = jwksKeySource(async () => { n++; return Response.json(jwks(['a'])); }, now);
    expect(await src.keys(TEAM, 'zzz')).toBeNull();
    expect(n).toBe(1);
  });

  it('throws on a bad answer', async () => {
    await expect(jwksKeySource(async () => new Response('{}'), now).keys(TEAM, 'a')).rejects.toThrow();
  });
});
