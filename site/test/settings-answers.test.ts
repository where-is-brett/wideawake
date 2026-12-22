import { HOST_RE, readSettings, readSettingsChecked } from '../src/settings.ts';
import { webcryptoSha256 } from '../src/passkey.ts';

const AUD = 'a'.repeat(64);
const good = {
  ACCESS_TEAM_DOMAIN: 'example-one.cloudflareaccess.com',
  ACCESS_AUD_SITE: AUD,
  READERS: 'owner=a@example.test;sam=b@example.test',
};
const SPKI_A =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA';
const SPKI_Z = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE' + 'A'.repeat(86);
const FP_A = 'cvmlefwxx7jt253vyrk5';
const FP_Z = 'cyj643p4n3uyufhmqg2b';
const entry = (fingerprint: string, spki: string, until: string | null = null) => ({
  fingerprint,
  spki,
  from: '2026-12-01',
  until,
});
const KEY_A = JSON.stringify([entry(FP_A, SPKI_A)]);
const ON = { ...good, PROJECT: 'example-project', SITE_HOST: 'dash.example.test' };
const checked = (env: Record<string, unknown>) => readSettingsChecked(env, webcryptoSha256);
const LIVE = { ...ON, ANSWERS: 'on', ANSWER_KEY: KEY_A };

describe('SITE_HOST', () => {
  it('is a lower-case host name, or nothing', () => {
    expect(HOST_RE).toBeInstanceOf(RegExp);
    expect(readSettings({ ...ON, SITE_HOST: 'dash.example.test' }).siteHost).toBe('dash.example.test');
    expect(readSettings({ ...ON, SITE_HOST: 'build.example.app' }).siteHost).toBe('build.example.app');
    const long = ['a'.repeat(63), 'a'.repeat(63), 'a'.repeat(63), 'a'.repeat(62)].join('.');
    expect(long.length).toBe(254);
    const bad: unknown[] = [
      'Dash.example.test',
      'dash.example.test.',
      'dash',
      'https://dash.example.test',
      'dash.example.test:443',
      ' dash.example.test',
      '-dash.example.test',
      '',
      long,
      5,
      undefined,
    ];
    for (const v of bad) expect([v, readSettings({ ...ON, SITE_HOST: v }).siteHost]).toEqual([v, null]);
  });
});

describe('REGISTRATION', () => {
  it('counts only as exactly on, with ANSWERS not on, a project and a host', () => {
    expect(readSettings({ ...ON, REGISTRATION: 'on' }).registration).toBe(true);
    for (const v of ['On', ' on', 'true', true, undefined, 'off', '']) {
      expect([v, readSettings({ ...ON, REGISTRATION: v }).registration]).toEqual([v, false]);
    }
    expect(readSettings({ ...ON, REGISTRATION: 'on', ANSWERS: 'on' }).registration).toBe(false);
    const noProject: Record<string, unknown> = { ...ON, REGISTRATION: 'on' };
    delete noProject.PROJECT;
    expect(readSettings(noProject).registration).toBe(false);
    const noHost: Record<string, unknown> = { ...ON, REGISTRATION: 'on' };
    delete noHost.SITE_HOST;
    expect(readSettings(noHost).registration).toBe(false);
  });
});

describe('ANSWERS', () => {
  it('counts only with one key whose fingerprint is its own', async () => {
    const s = await checked(LIVE);
    expect(s.answers).toEqual({ key: { fingerprint: FP_A, spki: SPKI_A, from: '2026-12-01', until: null } });
  });

  it('R11: a stored fingerprint that differs from its key counts as no key', async () => {
    const env = { ...LIVE, CHECK_OFF: 'on', ANSWER_KEY: JSON.stringify([entry(FP_Z, SPKI_A)]) };
    const s = await checked(env);
    expect(s.answers).toBeNull();
    expect(s.checkOff).toBe(false);
  });

  it("the key's own from day comes through", async () => {
    const env = { ...LIVE, ANSWER_KEY: JSON.stringify([{ ...entry(FP_A, SPKI_A), from: '2026-11-30' }]) };
    expect((await checked(env)).answers?.key.from).toBe('2026-11-30');
  });

  it('R11: duplicate fingerprint keys take the last, and only a match counts', async () => {
    const tail = `"spki":"${SPKI_A}","from":"2026-12-01","until":null}]`;
    const lastMatches = `[{"fingerprint":"${FP_Z}","fingerprint":"${FP_A}",${tail}`;
    const lastDiffers = `[{"fingerprint":"${FP_A}","fingerprint":"${FP_Z}",${tail}`;
    expect((await checked({ ...LIVE, ANSWER_KEY: lastMatches })).answers?.key.fingerprint).toBe(FP_A);
    expect((await checked({ ...LIVE, ANSWER_KEY: lastDiffers })).answers).toBeNull();
  });

  it('a second key whose fingerprint is its own is taken', async () => {
    const s = await checked({ ...LIVE, ANSWER_KEY: JSON.stringify([entry(FP_Z, SPKI_Z)]) });
    expect(s.answers?.key.fingerprint).toBe(FP_Z);
    expect(s.answers?.key.spki).toBe(SPKI_Z);
  });

  it('no key, no answering', async () => {
    const noKey: Record<string, unknown> = { ...LIVE };
    delete noKey.ANSWER_KEY;
    const cases: Record<string, unknown>[] = [
      noKey,
      { ...LIVE, ANSWER_KEY: '[]' },
      { ...LIVE, ANSWER_KEY: JSON.stringify([entry(FP_A, SPKI_A), entry(FP_Z, SPKI_Z)]) },
      { ...LIVE, ANSWER_KEY: JSON.stringify([entry(FP_A, SPKI_A, '2026-12-02')]) },
      { ...LIVE, ANSWER_KEY: 'not json' },
      { ...LIVE, ANSWER_KEY: { fingerprint: FP_A } },
      { ...LIVE, ANSWERS: 'On' },
    ];
    for (const env of cases) expect((await checked(env)).answers).toBeNull();
  });

  it('needs a project and a host', async () => {
    const noProject: Record<string, unknown> = { ...LIVE };
    delete noProject.PROJECT;
    const noHost: Record<string, unknown> = { ...LIVE };
    delete noHost.SITE_HOST;
    expect((await checked(noProject)).answers).toBeNull();
    expect((await checked(noHost)).answers).toBeNull();
  });

  it('both on counts as both off', async () => {
    const s = await checked({ ...LIVE, REGISTRATION: 'on', CHECK_OFF: 'on' });
    expect(s.registration).toBe(false);
    expect(s.answers).toBeNull();
    expect(s.checkOff).toBe(false);
  });
});

describe('CHECK_OFF', () => {
  it('counts only while ANSWERS is live', async () => {
    expect((await checked({ ...LIVE, CHECK_OFF: 'on' })).checkOff).toBe(true);
    expect((await checked({ ...ON, ANSWER_KEY: KEY_A, CHECK_OFF: 'on' })).checkOff).toBe(false);
    expect((await checked({ ...LIVE, CHECK_OFF: 'On' })).checkOff).toBe(false);
    expect((await checked({ ...LIVE })).checkOff).toBe(false);
    expect((await checked({ ...LIVE, CHECK_OFF: true })).checkOff).toBe(false);
  });
});

describe('readSettings alone', () => {
  it('never sets answering on', () => {
    const s = readSettings({ ...LIVE, CHECK_OFF: 'on' });
    expect(s.answers).toBeNull();
    expect(s.checkOff).toBe(false);
  });
});

describe('readSettingsChecked is hardened', () => {
  it('a hasher that fails counts as no key, and nothing throws', async () => {
    const hashers = [
      async () => {
        throw new Error('no');
      },
      async () => new Uint8Array(31),
      async () => 'abc' as unknown as Uint8Array,
    ];
    for (const h of hashers) {
      const s = await readSettingsChecked({ ...LIVE, CHECK_OFF: 'on' }, h);
      expect(s.answers).toBeNull();
      expect(s.checkOff).toBe(false);
    }
  });

  it('each setting is read once', async () => {
    const names = ['ANSWERS', 'REGISTRATION', 'CHECK_OFF', 'ANSWER_KEY', 'SITE_HOST', 'PROJECT'];
    const counts: Record<string, number> = {};
    const env: Record<string, unknown> = {};
    const values: Record<string, unknown> = { ...LIVE, REGISTRATION: 'off', CHECK_OFF: 'on' };
    for (const n of names) {
      counts[n] = 0;
      Object.defineProperty(env, n, {
        enumerable: true,
        get() {
          counts[n] = (counts[n] ?? 0) + 1;
          return values[n];
        },
      });
    }
    const s = await checked(env);
    expect(s.checkOff).toBe(true);
    expect(counts).toEqual({ ANSWERS: 1, REGISTRATION: 1, CHECK_OFF: 1, ANSWER_KEY: 1, SITE_HOST: 1, PROJECT: 1 });
  });

  it('each setting is read once with REGISTRATION on, and through readSettings', async () => {
    const names = ['ANSWERS', 'REGISTRATION', 'CHECK_OFF', 'ANSWER_KEY', 'SITE_HOST', 'PROJECT'];
    const values: Record<string, unknown> = { ...LIVE, ANSWERS: 'off', REGISTRATION: 'on', CHECK_OFF: 'on' };
    const make = (counts: Record<string, number>) => {
      const env: Record<string, unknown> = {};
      for (const n of names) {
        counts[n] = 0;
        Object.defineProperty(env, n, {
          enumerable: true,
          get() {
            counts[n] = (counts[n] ?? 0) + 1;
            return values[n];
          },
        });
      }
      return env;
    };
    const once = { ANSWERS: 1, REGISTRATION: 1, CHECK_OFF: 1, ANSWER_KEY: 1, SITE_HOST: 1, PROJECT: 1 };
    const c1: Record<string, number> = {};
    expect((await checked(make(c1))).registration).toBe(true);
    expect(c1).toEqual(once);
    const c2: Record<string, number> = {};
    expect(readSettings(make(c2)).registration).toBe(true);
    expect(c2).toEqual({ ...once, CHECK_OFF: 1, ANSWER_KEY: 1 });
  });

  it("Part A's settings are unchanged", async () => {
    const before = readSettings(good);
    const s = await checked(LIVE);
    expect(s.core).toEqual(before.core);
    expect(s.mac).toEqual(before.mac);
    expect(s.chat).toEqual(before.chat);
    expect(s.project).toBe('example-project');
    expect(readSettings(LIVE).core).toEqual(before.core);
  });
});

const COERCING = (text: string): unknown[] => [
  [text],
  new String(text),
  { toString: () => text },
  { valueOf: () => text, toString: () => text },
];

describe('values that coerce to on count as off', () => {
  it('ANSWERS, REGISTRATION and CHECK_OFF take only the text on', async () => {
    for (const v of [...COERCING('on'), 1, 'ON']) {
      const a = await checked({ ...LIVE, ANSWERS: v });
      expect(a.answers).toBeNull();
      expect(readSettings({ ...ON, REGISTRATION: v }).registration).toBe(false);
      const c = await checked({ ...LIVE, CHECK_OFF: v });
      expect(c.answers).not.toBeNull();
      expect(c.checkOff).toBe(false);
    }
  });

  it('SITE_HOST takes only a text', () => {
    for (const v of COERCING('dash.example.test')) {
      expect(readSettings({ ...ON, SITE_HOST: v }).siteHost).toBeNull();
    }
  });
});

describe('an env that throws counts as all off', () => {
  const OFF = {
    core: null,
    mac: null,
    project: null,
    chat: false,
    siteHost: null,
    registration: false,
    answers: null,
    checkOff: false,
    heavy: false,
    dayTimeZone: 'UTC',
  };
  const names = ['ANSWERS', 'REGISTRATION', 'CHECK_OFF', 'ANSWER_KEY', 'SITE_HOST', 'PROJECT', 'READERS', 'CHAT', 'HEAVY'];
  const envs: [string, Record<string, unknown>][] = [];
  for (const n of names) {
    const env: Record<string, unknown> = { ...LIVE, REGISTRATION: 'off', CHECK_OFF: 'on' };
    Object.defineProperty(env, n, {
      enumerable: true,
      get() {
        throw new Error('no');
      },
    });
    envs.push([`getter ${n}`, env]);
  }
  const proxy = new Proxy(
    {},
    {
      get() {
        throw new Error('no');
      },
      has() {
        throw new Error('no');
      },
    },
  );
  envs.push(['proxy', proxy as Record<string, unknown>]);
  envs.push(['null', null as unknown as Record<string, unknown>]);

  it('both readers give all off, and nothing throws out', async () => {
    for (const [name, env] of envs) {
      const sync = readSettings(env);
      expect([name, sync]).toEqual([name, OFF]);
      const async_ = await checked(env);
      expect([name, async_]).toEqual([name, OFF]);
    }
  });

  it('a result that is changed does not change the next one', async () => {
    const env = proxy as Record<string, unknown>;
    const first = readSettings(env) as unknown as Record<string, unknown>;
    try {
      first.chat = true;
      first.project = 'example-project';
    } catch {
      // a frozen result refuses the change; the next read must still be all off
    }
    expect(readSettings(env)).toEqual(OFF);
    const firstAsync = (await checked(env)) as unknown as Record<string, unknown>;
    try {
      firstAsync.chat = true;
      firstAsync.project = 'example-project';
    } catch {
      // as above
    }
    expect(await checked(env)).toEqual(OFF);
    expect(readSettings(env)).toEqual(OFF);
  });
});
