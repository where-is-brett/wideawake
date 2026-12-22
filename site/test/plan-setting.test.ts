import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { makeHandler } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import { readSiteForm, viewOf } from '../src/projects.ts';
import type { SiteForm } from '../src/projects.ts';
import { readSettings, readSettingsChecked } from '../src/settings.ts';
import { webcryptoSha256 } from '../src/passkey.ts';
import type { KeySource } from '../src/access.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';
import { memoryD1 } from './sqlite-d1.ts';

const PLAN = {
  now: { id: 'first-cup', title: 'A customer orders one cup', done: 3, total: 5 },
  next: [
    { id: 'card-payments', title: 'Paying by card' },
    { id: 'pre-orders', title: 'Orders the day before' },
  ],
  later: ['A loyalty card', 'A second stand'],
};

const NOW = 1_800_000_000_000;
const S = NOW / 1000;
const ORIGIN = 'https://dash.example.test';
const P = 'example-project';

const ON = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  READERS: 'owner=owner@example.test',
  PROJECT: P,
  SITE_HOST: 'dash.example.test',
};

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

describe('PLAN reads only as exactly on', () => {
  it('on gives plan true', () => {
    expect(readSettings({ ...ON, PLAN: 'on' }).plan).toBe(true);
  });

  it.each([['missing', undefined], ['off', 'off'], ['ON', 'ON'], ['on with a space', 'on '], ['true', true], ['1', 1]])(
    'PLAN %s leaves no plan key',
    (_name, v) => {
      const env: Record<string, unknown> = { ...ON };
      if (v !== undefined) env.PLAN = v;
      const s = readSettings(env);
      expect('plan' in s).toBe(false);
    },
  );

  it('an env whose PLAN getter throws gives the all-off result from both readers', async () => {
    const env: Record<string, unknown> = { ...ON, PLAN: 'on' };
    Object.defineProperty(env, 'PLAN', {
      enumerable: true,
      get() {
        throw new Error('no');
      },
    });
    const sync = readSettings(env);
    expect(sync).toEqual(OFF);
    expect('plan' in sync).toBe(false);
    const checked = await readSettingsChecked(env, webcryptoSha256);
    expect(checked).toEqual(OFF);
    expect('plan' in checked).toBe(false);
  });
});

async function run(planSetting: unknown, pushed: unknown) {
  const team = await makeTeam();
  const keys: KeySource = { keys: async (_t, kid) => team.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const handler = makeHandler({
    store: d1Store(memoryD1()),
    keys,
    now: () => NOW,
    newId: () => 'id-1',
    assets: { fetch: async () => new Response('page') },
    unlockedForTests: true,
  });
  const env: Record<string, unknown> = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD_SITE: AUD_SITE,
    READERS: 'owner=owner@example.test',
    MAC_ROUTES: 'on',
    ACCESS_AUD_MAC: AUD_MAC,
    MAC_KEY_ID: KEY_ID,
    PROJECT: P,
  };
  if (planSetting !== undefined) env.PLAN = planSetting;
  const iss = `https://${TEAM}`;
  const mac = await team.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: S + 600 });
  const owner = await team.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: S + 600 });
  const put = await handler(
    new Request(`${ORIGIN}/mac/display`, {
      method: 'PUT',
      headers: { 'Cf-Access-Jwt-Assertion': mac, Origin: ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify(pushed),
    }),
    env,
  );
  const res = await handler(new Request(`${ORIGIN}/api/state`, { headers: { 'Cf-Access-Jwt-Assertion': owner } }), env);
  const state = (await res.json()) as { display: Record<string, unknown> };
  return { put: put.status, display: state.display };
}

describe('the state carries the plan only while PLAN is on', () => {
  const pushed = { ...structuredClone(exampleDisplayV2), plan: PLAN };

  it('on: the PUT answers 204 and the state has the plan whole', async () => {
    const r = await run('on', pushed);
    expect(r.put).toBe(204);
    expect(r.display.plan).toEqual(PLAN);
  });

  it.each([['missing', undefined], ['off', 'off']])(
    'PLAN %s: the PUT is still accepted and the state has no plan, the rest unchanged',
    async (_name, v) => {
      const on = await run('on', pushed);
      const r = await run(v, pushed);
      expect(r.put).toBe(204);
      expect('plan' in r.display).toBe(false);
      const { plan: _p, ...rest } = on.display;
      expect(r.display).toEqual(rest);
    },
  );

  it('on, with a pushed display that has no plan: the state has no plan key', async () => {
    const r = await run('on', structuredClone(exampleDisplayV2));
    expect(r.put).toBe(204);
    expect('plan' in r.display).toBe(false);
  });
});

describe('the list form carries PLAN to each project', () => {
  const AUD = 'a'.repeat(64);
  const TOKEN_A = 'f'.repeat(32) + '.access';
  const TOKEN_B = 'e'.repeat(32) + '.access';
  const site = {
    ACCESS_TEAM_DOMAIN: 'example-one.cloudflareaccess.com',
    ACCESS_AUD_SITE: AUD,
    READERS: 'owner=a@example.test;sam=b@example.test',
    SITE_HOST: 'dash.example.test',
  };
  const projects = JSON.stringify([
    { id: 'alpha', readers: ['owner', 'sam'], macKeyId: TOKEN_A },
    { id: 'beta', readers: ['owner'], macKeyId: TOKEN_B },
  ]);
  async function listOf(env: Record<string, unknown>): Promise<Extract<SiteForm, { form: 'list' }>> {
    const form = await readSiteForm(env, webcryptoSha256);
    if (form.form !== 'list') throw new Error(`expected the list form, got ${form.form}`);
    return form;
  }

  it('with PLAN on, plan is true for both', async () => {
    const form = await listOf({ ...site, PROJECTS: projects, PLAN: 'on' });
    expect(viewOf(form, 'alpha')!.plan).toBe(true);
    expect(viewOf(form, 'beta')!.plan).toBe(true);
  });

  it('without PLAN, plan is absent for both', async () => {
    const form = await listOf({ ...site, PROJECTS: projects });
    expect('plan' in viewOf(form, 'alpha')!).toBe(false);
    expect('plan' in viewOf(form, 'beta')!).toBe(false);
  });
});
