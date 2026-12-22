// @vitest-environment happy-dom
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import { answerKeyCommand } from '../../mac/answer-key.ts';
import { makePost } from '../public/app/register.js';
import { h } from '../public/app/h.js';
import { renderRegister, resetRegisterState, useRegisterDeps } from '../public/app/view-register.js';
import { newReverifyCache } from '../src/answers-store.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { makeHandler } from '../src/routes.ts';
import { readSettingsChecked } from '../src/settings.ts';
import { d1Store } from '../src/store.ts';
import type { KeySource } from '../src/access.ts';
import { P } from './answer-chains.ts';
import { answersD1 } from './answers-d1.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';

const NOW = 1_800_000_000_000;
const S = NOW / 1000;
const iss = `https://${TEAM}`;
const HOST = 'dash.example.test';
const ORIGIN = `https://${HOST}`;
const ENV: Record<string, unknown> = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  READERS: 'owner=owner@example.test;sam=sam@example.test',
  MAC_ROUTES: 'on',
  ACCESS_AUD_MAC: AUD_MAC,
  MAC_KEY_ID: KEY_ID,
  CHAT: 'on',
  PROJECT: P,
  SITE_HOST: HOST,
  REGISTRATION: 'on',
};

/** Waits until the condition holds, with no cap of its own (the test's timeout bounds it). */
const until = async (cond: () => boolean) => {
  while (!cond()) await new Promise<void>((r) => setImmediate(r));
};

const spools: string[] = [];
afterEach(() => {
  resetRegisterState();
  document.body.replaceChildren();
});
afterAll(() => {
  for (const d of spools) rmSync(d, { recursive: true, force: true });
});

/** One sitting: the page registers, the Mac's route carries the key, the command prints F, the settings trust it. */
async function sitting(withholdPublicKey: boolean): Promise<void> {
  const team = await makeTeam();
  const owner = await team.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: S + 7200 });
  const mac = await team.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: S + 7200 });
  const keys: KeySource = { keys: async (_t, kid) => team.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const t = answersD1();
  const store = d1Store(t.db);
  const at = new Date(NOW).toISOString();
  const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplay), at);
  if (!prepared.ok) throw new Error(prepared.error);
  await store.replaceDisplay(prepared, at);
  const handler = makeHandler({
    store,
    keys,
    now: () => NOW,
    newId: () => 'id-1',
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    answering: { db: t.db, cache: newReverifyCache(), sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer, verifyRaw: webcryptoVerifyRaw, newId: () => 'id-2' },
  });

  // The page's own post, its fetch answered by the real handler as the owner, from the site's origin.
  const post = makePost(async (path: string, init: any) => {
    const headers = new Headers(init.headers);
    headers.set('Cf-Access-Jwt-Assertion', owner);
    const req = new Request(ORIGIN + path, { method: init.method, headers, body: init.body });
    // happy-dom's Request drops the forbidden Origin header; the browser sets it itself, so the bridge does that part here.
    Object.defineProperty(req, 'headers', { value: new Headers({ ...Object.fromEntries(headers.entries()), origin: ORIGIN }) });
    return handler(req, ENV);
  });
  const credentials = fakeCredentials({ hostname: HOST, origin: ORIGIN, key: await madeUpKey(), withholdPublicKey });

  // 1. The screen registers and shows F.
  useRegisterDeps({ post, credentials });
  const state = { me: { label: 'Me', owner: true }, registration: true, rpId: HOST } as any;
  const node = renderRegister(state, {});
  const root = h('main', null);
  root.appendChild(node);
  document.body.appendChild(root);
  await until(() => {
    const b = root.querySelector<HTMLButtonElement>('button.button');
    return !!b && !b.disabled;
  });
  const button = root.querySelector<HTMLButtonElement>('button.button')!;
  expect(button.disabled, 'a challenge is in hand before the tap').toBe(false);
  click(button, () => {});
  await until(
    () => credentials.calls.length === 1 && [...root.querySelectorAll('p')].some((p) => /^[a-z2-7]{20}$/.test(p.textContent ?? '')),
  );
  expect(credentials.calls.map((c) => c.method)).toEqual(['create']);
  const shown = [...root.querySelectorAll('p')].map((p) => p.textContent ?? '').find((x) => /^[a-z2-7]{20}$/.test(x));
  expect(shown, 'the screen shows a fingerprint').toBeDefined();
  const F = shown as string;

  // 2. The Mac's waiting reply says a pending key is there.
  const macGet = (path: string, extra: Record<string, string> = {}) =>
    handler(new Request(ORIGIN + path, { headers: { 'Cf-Access-Jwt-Assertion': mac, ...extra } }), ENV);
  const waiting = await macGet('/mac/waiting', { 'Wideawake-Courier': '2' });
  expect(waiting.status).toBe(200);
  expect((await waiting.json()) as unknown).toMatchObject({ pendingKey: 1 });

  // 3. The route's bytes become spool/pending-key.json, as the courier delivers them.
  const route = await macGet('/mac/pending-key');
  expect(route.status).toBe(200);
  const bytes = new Uint8Array(await route.arrayBuffer());
  const dir = mkdtempSync(join(tmpdir(), 'registration-whole-'));
  spools.push(dir);
  const spool = join(dir, 'spool');
  mkdirSync(spool);
  writeFileSync(join(spool, 'pending-key.json'), bytes);

  // 4. answerKeyCommand prints F.
  let out = '';
  let err = '';
  const code = await answerKeyCommand([], { spool, now: new Date(NOW), zone: 'Pacific/Auckland', out: (s) => (out += s), err: (s) => (err += s) });
  expect(err).toBe('');
  expect(code).toBe(0);
  expect(out.split('\n')[0]).toBe(`fingerprint: ${F}`);

  // 5. Its ANSWER_KEY line, read by the settings with ANSWERS on and REGISTRATION off, gives the answering key F.
  const lines = out.split('\n');
  const line = lines[lines.indexOf('ANSWER_KEY, to put as a secret (one line):') + 1];
  const { REGISTRATION: _off, ...rest } = ENV;
  const settings = await readSettingsChecked({ ...rest, ANSWERS: 'on', ANSWER_KEY: line }, webcryptoSha256);
  expect(settings.registration).toBe(false);
  expect(settings.answers?.key.fingerprint).toBe(F);
}

describe("the sitting's order, end to end", () => {
  it('with the key read by getPublicKey', async () => {
    await sitting(false);
  });
  it('with getPublicKey withheld', async () => {
    await sitting(true);
  });
});
