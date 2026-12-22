import { notSetUp, parseReaders, readSettings, withHeaders } from '../src/settings.ts';
import * as headersModule from '../src/headers.ts';

const AUD = 'a'.repeat(64);
const AUD2 = '0123456789abcdef'.repeat(4);
const good = {
  ACCESS_TEAM_DOMAIN: 'example-one.cloudflareaccess.com',
  ACCESS_AUD_SITE: AUD,
  READERS: 'owner=a@example.test;sam=b@example.test',
};
const mac = { MAC_ROUTES: 'on', ACCESS_AUD_MAC: AUD2, MAC_KEY_ID: 'f'.repeat(32) + '.access', PROJECT: 'example-project' };

describe('readSettings core', () => {
  it('accepts well shaped values', () => {
    const s = readSettings(good);
    expect(s.core).toEqual({
      teamDomain: 'example-one.cloudflareaccess.com',
      audSite: AUD,
      readers: [
        { label: 'owner', address: 'a@example.test', owner: true },
        { label: 'sam', address: 'b@example.test', owner: false },
      ],
    });
    expect(s.mac).toBeNull();
    expect(s.chat).toBe(false);
  });

  const bad: [string, unknown][] = [
    ['ACCESS_TEAM_DOMAIN', undefined],
    ['ACCESS_TEAM_DOMAIN', ''],
    ['ACCESS_TEAM_DOMAIN', 'team.example.com'],
    ['ACCESS_TEAM_DOMAIN', '-x.cloudflareaccess.com'],
    ['ACCESS_TEAM_DOMAIN', 'example.cloudflareaccess.com.evil.test'],
    ['ACCESS_TEAM_DOMAIN', 'EXAMPLE.cloudflareaccess.com'],
    ['ACCESS_TEAM_DOMAIN', 'a'.repeat(64) + '.cloudflareaccess.com'],
    ['ACCESS_TEAM_DOMAIN', 5],
    ['ACCESS_AUD_SITE', undefined],
    ['ACCESS_AUD_SITE', ''],
    ['ACCESS_AUD_SITE', 'a'.repeat(63)],
    ['ACCESS_AUD_SITE', 'a'.repeat(65)],
    ['ACCESS_AUD_SITE', 'A'.repeat(64)],
    ['ACCESS_AUD_SITE', 'g'.repeat(64)],
    ['READERS', undefined],
    ['READERS', ''],
    ['READERS', 'sam=b@example.test'],
    ['READERS', 'owner=a@example.test;owner=b@example.test'],
    ['READERS', 'owner=a@example.test;sam=A@example.test'],
    ['READERS', 7],
  ];
  it.each(bad)('core is null when %s is %j', (key, value) => {
    expect(readSettings({ ...good, [key]: value }).core).toBeNull();
  });
  it('core is null when the key is absent', () => {
    for (const k of Object.keys(good)) {
      const env: Record<string, unknown> = { ...good };
      delete env[k];
      expect(readSettings(env).core).toBeNull();
    }
  });
});

describe('the label lead', () => {
  it('is refused, because it is the author of the Mac replies', () => {
    expect(parseReaders('owner=a@example.test;lead=b@example.test')).toBeNull();
    expect(readSettings({ ...good, READERS: 'owner=a@example.test;lead=b@example.test' }).core).toBeNull();
  });
});

describe('readSettings mac and chat', () => {
  it('mac is set only when on and both values are well shaped', () => {
    expect(readSettings({ ...good, ...mac }).mac).toEqual({ audMac: AUD2, keyId: mac.MAC_KEY_ID });
  });
  const bad: [string, unknown][] = [
    ['MAC_ROUTES', undefined],
    ['MAC_ROUTES', 'off'],
    ['MAC_ROUTES', 'ON'],
    ['MAC_ROUTES', true],
    ['ACCESS_AUD_MAC', undefined],
    ['ACCESS_AUD_MAC', 'abc'],
    ['MAC_KEY_ID', undefined],
    ['MAC_KEY_ID', 'f'.repeat(32)],
    ['MAC_KEY_ID', 'f'.repeat(31) + '.access'],
    ['MAC_KEY_ID', 'F'.repeat(32) + '.access'],
    ['MAC_KEY_ID', 'f'.repeat(32) + '.access.x'],
  ];
  it.each(bad)('mac is null when %s is %j', (key, value) => {
    expect(readSettings({ ...good, ...mac, [key]: value }).mac).toBeNull();
  });
  it('mac settings do not affect core', () => {
    expect(readSettings({ ...good, ...mac, MAC_KEY_ID: 'x' }).core).not.toBeNull();
  });
  it('chat is on only for the exact value on', () => {
    expect(readSettings({ ...good, CHAT: 'on' }).chat).toBe(true);
    for (const v of [undefined, '', 'off', 'ON', 'true', true, 1]) {
      expect(readSettings({ ...good, CHAT: v }).chat).toBe(false);
    }
  });
});

describe('parseReaders', () => {
  it('ignores spaces and a trailing separator', () => {
    expect(parseReaders(' owner = a@example.test ; sam=b@example.test; ')).toEqual([
      { label: 'owner', address: 'a@example.test', owner: true },
      { label: 'sam', address: 'b@example.test', owner: false },
    ]);
  });
  it('lower-cases addresses', () => {
    expect(parseReaders('owner=A@Example.Test')?.[0]?.address).toBe('a@example.test');
  });
  it('refuses two owners, no owner, duplicate addresses or labels', () => {
    expect(parseReaders('owner=a@example.test;owner=b@example.test')).toBeNull();
    expect(parseReaders('sam=a@example.test')).toBeNull();
    expect(parseReaders('owner=a@example.test;sam=A@EXAMPLE.test')).toBeNull();
    expect(parseReaders('owner=a@example.test;sam=b@example.test;sam=c@example.test')).toBeNull();
  });
  it('refuses empty, non-string and misshapen entries', () => {
    expect(parseReaders('')).toBeNull();
    expect(parseReaders(' ; ')).toBeNull();
    expect(parseReaders(undefined)).toBeNull();
    expect(parseReaders(3)).toBeNull();
    expect(parseReaders('owner')).toBeNull();
    expect(parseReaders('owner=a@example')).toBeNull();
    expect(parseReaders('owner=a b@example.test')).toBeNull();
    expect(parseReaders('owner=a@@example.test')).toBeNull();
    expect(parseReaders('owner=a=b@example.test')).toBeNull();
    expect(parseReaders('Owner=a@example.test')).toBeNull();
    expect(parseReaders('1x=a@example.test;owner=b@example.test')).toBeNull();
    expect(parseReaders('owner=a@example.test;' + 'x'.repeat(25) + '=b@example.test')).toBeNull();
  });
  it('accepts a 24 character label', () => {
    const l = 'x' + 'y'.repeat(23);
    expect(parseReaders(`owner=a@example.test;${l}=b@example.test`)).toHaveLength(2);
  });
});

describe('headers', () => {
  it('withHeaders sets the standard headers with exact values', () => {
    const res = withHeaders(new Response('x', { status: 201, headers: { 'X-Keep': '1' } }));
    expect(res.status).toBe(201);
    expect(res.headers.get('x-keep')).toBe('1');
    expect(res.headers.get('cache-control')).toBe('no-store, private');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('content-security-policy')).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });
  it('overrides a header already present', () => {
    const res = withHeaders(new Response('x', { headers: { 'Cache-Control': 'public' } }));
    expect(res.headers.get('cache-control')).toBe('no-store, private');
  });
  it('works on a response with immutable headers', async () => {
    const res = withHeaders(Response.redirect('https://example.test/', 302));
    expect(res.status).toBe(302);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });
  it('notSetUp is 503 with the body and headers', async () => {
    const res = notSetUp();
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('Not set up.');
    expect(res.headers.get('cache-control')).toBe('no-store, private');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });
  it('headers module exports the same functions', () => {
    expect(headersModule.withHeaders).toBe(withHeaders);
    expect(headersModule.notSetUp).toBe(notSetUp);
  });
});

describe('readSettings project', () => {
  const withMac = { ...good, ...mac };
  it('reads a well shaped PROJECT, and mac needs it', () => {
    const s = readSettings({ ...withMac, PROJECT: 'other-project' });
    expect(s.project).toBe('other-project');
    expect(s.mac).toEqual({ audMac: AUD2, keyId: mac.MAC_KEY_ID });
  });
  it.each([undefined, '', 'Upper', 'a b', '-x', 'x'.repeat(97), 5, null])('PROJECT %j gives no project and no mac, core unaffected', (value) => {
    const s = readSettings({ ...withMac, PROJECT: value });
    expect(s.project).toBeNull();
    expect(s.mac).toBeNull();
    expect(s.core).not.toBeNull();
  });
});
