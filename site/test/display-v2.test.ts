import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { planPush } from '../../mac/push.ts';
import { makeHandler } from '../src/routes.ts';
import { d1Store } from '../src/store.ts';
import type { KeySource } from '../src/access.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';
import { memoryD1 } from './sqlite-d1.ts';

const NOW = 1_800_000_000_000;
const S = NOW / 1000;
const ORIGIN = 'https://dash.example.test';
const P = 'example-project';

const env: Record<string, unknown> = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  READERS: 'owner=owner@example.test',
  MAC_ROUTES: 'on',
  ACCESS_AUD_MAC: AUD_MAC,
  MAC_KEY_ID: KEY_ID,
  PROJECT: P,
};

describe("the Mac's route takes version 2", () => {
  it('answers 204 and the owner reads the fields whole, empty texts included', async () => {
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
    const iss = `https://${TEAM}`;
    const mac = await team.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: S + 600 });
    const owner = await team.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: S + 600 });
    const put = await handler(
      new Request(`${ORIGIN}/mac/display`, {
        method: 'PUT',
        headers: { 'Cf-Access-Jwt-Assertion': mac, Origin: ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify(exampleDisplayV2),
      }),
      env,
    );
    expect(put.status).toBe(204);
    const res = await handler(new Request(`${ORIGIN}/api/state`, { headers: { 'Cf-Access-Jwt-Assertion': owner } }), env);
    const state = (await res.json()) as { display: { format: number; items: { id: string; fields: unknown[] }[] } };
    expect(state.display.format).toBe(2);
    const bare = state.display.items.find((i) => i.id === 'v2-bare')!;
    expect(bare.fields).toEqual(exampleDisplayV2.items.find((i) => i.id === 'v2-bare')!.fields);
    expect(bare.fields).toContainEqual({ name: 'proposal', text: '' });
  });
});

describe('the store returns what it was given', () => {
  it('gives back version 2 whole', async () => {
    const store = d1Store(memoryD1());
    const at = new Date(NOW).toISOString();
    const prepared = await prepareDisplayWrite(JSON.stringify(exampleDisplayV2), at);
    if (!prepared.ok) throw new Error(prepared.error);
    await store.replaceDisplay(prepared, at);
    const got = await store.display(P);
    expect(got!.display).toEqual(exampleDisplayV2);
  });
});

describe('wideawake push takes a version-2 file', () => {
  it('plans statements for five items', async () => {
    const text = JSON.stringify(exampleDisplayV2);
    const dir = mkdtempSync(join(tmpdir(), 'wideawake-v2-'));
    const path = join(dir, 'display.json');
    writeFileSync(path, text);
    const plan = await planPush({ kind: 'file', path, sha256: createHash('sha256').update(text).digest('hex') });
    expect('statements' in plan).toBe(true);
    if ('statements' in plan) {
      expect(plan.statements.length).toBeGreaterThan(0);
      expect(plan.items).toBe(5);
    }
  });
});
