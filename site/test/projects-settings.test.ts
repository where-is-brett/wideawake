import { PROJECT_ID_RE, readSiteForm, unknownView, viewOf } from '../src/projects.ts';
import type { SiteForm } from '../src/projects.ts';
import { readSettingsChecked } from '../src/settings.ts';
import { webcryptoSha256 } from '../src/passkey.ts';

type ListForm = Extract<SiteForm, { form: 'list' }>;

const AUD = 'a'.repeat(64);
const AUD_MAC = '0123456789abcdef'.repeat(4);
const TOKEN_A = 'f'.repeat(32) + '.access';
const TOKEN_B = 'e'.repeat(32) + '.access';
const SPKI_A =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEAQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyAhIiMkJSYnKCkqKywtLi8wMTIzNDU2Nzg5Ojs8PT4_QA';
const SPKI_Z = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE' + 'A'.repeat(86);
const FP_A = 'cvmlefwxx7jt253vyrk5';
const FP_Z = 'cyj643p4n3uyufhmqg2b';
const keyText = (fingerprint: string, spki: string) =>
  JSON.stringify([{ fingerprint, spki, from: '2026-12-01', until: null }]);
const KEY_A = keyText(FP_A, SPKI_A);
const KEY_Z = keyText(FP_Z, SPKI_Z);
const FP_A_OFF = FP_A.slice(0, -1) + (FP_A.endsWith('a') ? 'b' : 'a');

const site = {
  ACCESS_TEAM_DOMAIN: 'example-one.cloudflareaccess.com',
  ACCESS_AUD_SITE: AUD,
  READERS: 'owner=a@example.test;sam=b@example.test',
  SITE_HOST: 'dash.example.test',
};
const sha = webcryptoSha256;
const entry = (over: Record<string, unknown> = {}) => ({
  id: 'alpha',
  readers: ['owner', 'sam'],
  macKeyId: TOKEN_A,
  answerKey: KEY_A,
  ...over,
});
const listEnv = (rest: Record<string, unknown>, entries: unknown[] = [entry()]) => ({
  ...site,
  ...rest,
  PROJECTS: JSON.stringify(entries),
});
const singleEnv = (rest: Record<string, unknown>) => ({
  ...site,
  ...rest,
  PROJECT: 'alpha',
  MAC_KEY_ID: TOKEN_A,
  ANSWER_KEY: KEY_A,
});
async function listOf(env: Record<string, unknown>): Promise<ListForm> {
  const form = await readSiteForm(env, sha);
  if (form.form !== 'list') throw new Error(`expected the list form, got ${form.form}`);
  return form;
}

const MIXES: [string, Record<string, unknown>][] = [
  ['nothing on', {}],
  ['answers on', { ANSWERS: 'on' }],
  ['answers and check-off on', { ANSWERS: 'on', CHECK_OFF: 'on' }],
  ['check-off on without answers', { CHECK_OFF: 'on' }],
  ['registration on', { REGISTRATION: 'on' }],
  ['registration, answers and check-off on', { REGISTRATION: 'on', ANSWERS: 'on', CHECK_OFF: 'on' }],
  ['heavy on', { HEAVY: 'on', ANSWERS: 'on' }],
  ['chat on', { CHAT: 'on' }],
  ['mac routes off', { MAC_ROUTES: 'off', ACCESS_AUD_MAC: AUD_MAC }],
  ['mac routes on', { MAC_ROUTES: 'on', ACCESS_AUD_MAC: AUD_MAC }],
  ['mac routes on without an audience', { MAC_ROUTES: 'on' }],
  ['answers on, no site host', { ANSWERS: 'on', CHECK_OFF: 'on', SITE_HOST: undefined }],
  ['answers on, misshapen site host', { ANSWERS: 'on', CHECK_OFF: 'on', SITE_HOST: 'Dash.example.test' }],
  ['registration on, no site host', { REGISTRATION: 'on', SITE_HOST: undefined }],
  ['registration on, misshapen site host', { REGISTRATION: 'on', SITE_HOST: 'dash' }],
  ['registration and answers on', { REGISTRATION: 'on', ANSWERS: 'on' }],
];

describe("a one-entry list's view equals the single form's settings", () => {
  for (const [name, rest] of MIXES) {
    it(name, async () => {
      const list = await listOf(listEnv(rest));
      const single = await readSettingsChecked(singleEnv(rest), sha);
      expect(viewOf(list, 'alpha')).toEqual(single);
    });
  }

  it('an entry without a token or a key equals the single form without them', async () => {
    const rest = { ANSWERS: 'on', CHECK_OFF: 'on', MAC_ROUTES: 'on', ACCESS_AUD_MAC: AUD_MAC };
    const list = await listOf(listEnv(rest, [entry({ macKeyId: undefined, answerKey: undefined })]));
    const bare: Record<string, unknown> = { ...site, ...rest, PROJECT: 'alpha' };
    expect(viewOf(list, 'alpha')).toEqual(await readSettingsChecked(bare, sha));
    expect(viewOf(list, 'alpha')?.mac).toBeNull();
    expect(viewOf(list, 'alpha')?.answers).toBeNull();
  });

  it('each project gets its own token and key', async () => {
    const rest = { ANSWERS: 'on', MAC_ROUTES: 'on', ACCESS_AUD_MAC: AUD_MAC };
    const list = await listOf(
      listEnv(rest, [entry(), entry({ id: 'beta', macKeyId: TOKEN_B, answerKey: KEY_Z })]),
    );
    const beta = viewOf(list, 'beta');
    expect(beta?.project).toBe('beta');
    expect(beta?.mac).toEqual({ audMac: AUD_MAC, keyId: TOKEN_B });
    expect(beta?.answers?.key.fingerprint).toBe(FP_Z);
    expect(viewOf(list, 'alpha')?.answers?.key.fingerprint).toBe(FP_A);
  });
});

describe('PROJECTS absent is the single form, byte for byte', () => {
  for (const [name, rest] of MIXES) {
    it(name, async () => {
      const env = singleEnv(rest);
      const form = await readSiteForm(env, sha);
      expect(form).toEqual({ form: 'single', settings: await readSettingsChecked(env, sha) });
    });
  }

  it('a site with no project at all is still the single form', async () => {
    const form = await readSiteForm({ ...site }, sha);
    expect(form).toEqual({ form: 'single', settings: await readSettingsChecked({ ...site }, sha) });
  });
});

describe('misshapen PROJECTS is off', () => {
  const one = [entry()];
  const cases: [string, Record<string, unknown>][] = [
    ['an empty value', { PROJECTS: '' }],
    ['an empty list', { PROJECTS: '[]' }],
    ['not JSON', { PROJECTS: '[{"id":' }],
    ['not a list', { PROJECTS: JSON.stringify({ id: 'alpha' }) }],
    ['not a string', { PROJECTS: [entry()] }],
    ['an entry that is not an object', { PROJECTS: JSON.stringify(['alpha']) }],
    [
      '9 entries',
      {
        PROJECTS: JSON.stringify(
          Array.from({ length: 9 }, (_, i) =>
            entry({ id: `p${i}`, macKeyId: String(i).repeat(32) + '.access', answerKey: undefined }),
          ),
        ),
      },
    ],
    ['an unknown key', { PROJECTS: JSON.stringify([entry({ extra: 1 })]) }],
    ['a repeated id', { PROJECTS: JSON.stringify([entry(), entry({ macKeyId: TOKEN_B })]) }],
    ['a repeated macKeyId', { PROJECTS: JSON.stringify([entry(), entry({ id: 'beta' })]) }],
    ['the id Alpha', { PROJECTS: JSON.stringify([entry({ id: 'Alpha' })]) }],
    ['the id a.b', { PROJECTS: JSON.stringify([entry({ id: 'a.b' })]) }],
    ['the id a#b', { PROJECTS: JSON.stringify([entry({ id: 'a#b' })]) }],
    ['an id of 21 characters', { PROJECTS: JSON.stringify([entry({ id: 'a'.repeat(21) })]) }],
    ['an empty id', { PROJECTS: JSON.stringify([entry({ id: '' })]) }],
    ['a missing id', { PROJECTS: JSON.stringify([entry({ id: undefined })]) }],
    ['a label not in READERS', { PROJECTS: JSON.stringify([entry({ readers: ['owner', 'kim'] })]) }],
    ['an entry without owner', { PROJECTS: JSON.stringify([entry({ readers: ['sam'] })]) }],
    ['an empty readers list', { PROJECTS: JSON.stringify([entry({ readers: [] })]) }],
    ['readers that is not a list', { PROJECTS: JSON.stringify([entry({ readers: 'owner' })]) }],
    ['a repeated reader label', { PROJECTS: JSON.stringify([entry({ readers: ['owner', 'owner'] })]) }],
    ['a null macKeyId', { PROJECTS: JSON.stringify([entry({ macKeyId: null })]) }],
    ['a null answerKey', { PROJECTS: JSON.stringify([entry({ answerKey: null })]) }],
    ['a bad macKeyId',{ PROJECTS: JSON.stringify([entry({ macKeyId: 'f'.repeat(32) })]) }],
    ['a bad answerKey (fingerprint off by one character)', { PROJECTS: JSON.stringify([entry({ answerKey: keyText(FP_A_OFF, SPKI_A) })]) }],
    ['an answerKey that is not JSON', { PROJECTS: JSON.stringify([entry({ answerKey: 'nope' })]) }],
    ['PROJECTS beside PROJECT', { PROJECTS: JSON.stringify(one), PROJECT: 'alpha' }],
    ['PROJECTS beside MAC_KEY_ID', { PROJECTS: JSON.stringify(one), MAC_KEY_ID: TOKEN_A }],
    ['PROJECTS beside ANSWER_KEY', { PROJECTS: JSON.stringify(one), ANSWER_KEY: KEY_A }],
  ];
  for (const [name, extra] of cases) {
    it(name, async () => {
      expect(await readSiteForm({ ...site, ANSWERS: 'on', ...extra }, sha)).toEqual({ form: 'off' });
    });
  }

  it('a bad READERS is off too, as nothing can be checked against it', async () => {
    expect(await readSiteForm({ ...site, READERS: 'sam=b@example.test', PROJECTS: JSON.stringify(one) }, sha)).toEqual({
      form: 'off',
    });
  });

  it('the well-shaped list beside them is the list form', async () => {
    expect((await readSiteForm({ ...site, PROJECTS: JSON.stringify(one) }, sha)).form).toBe('list');
  });
});

describe('the list form', () => {
  it('has the entries in order, with the key worked out', async () => {
    const list = await listOf(
      listEnv({}, [entry(), entry({ id: 'beta', readers: ['owner'], macKeyId: undefined, answerKey: undefined })]),
    );
    expect(list.entries.map((e) => e.id)).toEqual(['alpha', 'beta']);
    expect(list.entries[0]).toEqual({
      id: 'alpha',
      readers: ['owner', 'sam'],
      macKeyId: TOKEN_A,
      answerKey: { fingerprint: FP_A, spki: SPKI_A, from: '2026-12-01', until: null },
    });
    expect(list.entries[1]).toEqual({ id: 'beta', readers: ['owner'], macKeyId: null, answerKey: null });
  });

  it('takes 8 entries', async () => {
    const eight = Array.from({ length: 8 }, (_, i) => entry({ id: `p${i}`, macKeyId: String(i).repeat(32) + '.access', answerKey: undefined }));
    expect((await listOf(listEnv({}, eight))).entries).toHaveLength(8);
  });

  it('has a base with no project, mac or answers', async () => {
    const { base } = await listOf(listEnv({ ANSWERS: 'on', MAC_ROUTES: 'on', ACCESS_AUD_MAC: AUD_MAC }));
    expect(base.project).toBeNull();
    expect(base.mac).toBeNull();
    expect(base.answers).toBeNull();
    expect(base.core?.readers.map((r) => r.label)).toEqual(['owner', 'sam']);
  });

  it('id shape', () => {
    expect(PROJECT_ID_RE.test('alpha-1')).toBe(true);
    for (const bad of ['', 'Alpha', 'a.b', 'a#b', 'a'.repeat(21)]) expect(PROJECT_ID_RE.test(bad)).toBe(false);
  });
});

describe('views', () => {
  it('viewOf of an unknown id is null', async () => {
    const list = await listOf(listEnv({}));
    for (const id of ['beta', '', 'Alpha', 'alpha ', '__proto__', 'constructor']) {
      expect([id, viewOf(list, id)]).toEqual([id, null]);
    }
  });

  it('unknownView has no project, mac or answers', async () => {
    const list = await listOf(listEnv({ ANSWERS: 'on', CHECK_OFF: 'on', MAC_ROUTES: 'on', ACCESS_AUD_MAC: AUD_MAC, HEAVY: 'on' }));
    const view = unknownView(list);
    expect(view.project).toBeNull();
    expect(view.mac).toBeNull();
    expect(view.answers).toBeNull();
    expect(view.core).toEqual(list.base.core);
    expect(view.heavy).toBe(true);
  });
});

describe('an id the display refuses closes the site', () => {
  // PROJECT_ID_RE admits a leading '-', which the display's own id shape refuses: the one shape that differs ('.', '#' and '_' are not in the list's set).
  const rest = { ANSWERS: 'on', MAC_ROUTES: 'on', ACCESS_AUD_MAC: AUD_MAC };
  for (const id of ['-a', '-', '--', '-alpha-']) {
    for (const [name, over] of [
      ['bare', { macKeyId: undefined, answerKey: undefined }],
      ['with a token', { macKeyId: TOKEN_A, answerKey: undefined }],
      ['with a key', { macKeyId: undefined }],
      ['with both', {}],
    ] as const) {
      it(`${JSON.stringify(id)} ${name} is off`, async () => {
        expect(PROJECT_ID_RE.test(id)).toBe(true);
        expect((await readSiteForm(listEnv(rest, [entry({ id, ...over })]), sha)).form).toBe('off');
      });
    }
  }

  it('one such entry beside a good one closes the whole list', async () => {
    const form = await readSiteForm(listEnv(rest, [entry(), entry({ id: '-b', macKeyId: undefined, answerKey: undefined })]), sha);
    expect(form.form).toBe('off');
  });

  it('a trailing hyphen is an id the display takes', async () => {
    expect((await listOf(listEnv(rest, [entry({ id: 'a-' })]))).entries.map((e) => e.id)).toEqual(['a-']);
  });
});
