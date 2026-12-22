// Test helper only: a Worker over an in-memory answers store, the version-2 example display, one started session of a mode, and signed answer bodies.
import { kindOf, rev } from '../../format/contract.js';
import type { Display, Field } from '../../format/display.ts';
import { exampleDisplayV2 } from '../../format/example-display-v2.ts';
import { madeUpKey } from '../../format/test-p256.ts';
import type { MadeUpKey } from '../../format/test-p256.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { makeHandler } from '../src/routes.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../src/passkey.ts';
import { newReverifyCache } from '../src/answers-store.ts';
import type { AnswerRow, SessionRow, SwitchRow } from '../src/answers-store.ts';
import { d1Store } from '../src/store.ts';
import type { KeySource } from '../src/access.ts';
import { AUD_MAC, AUD_SITE, KEY_ID, makeTeam, TEAM } from './tokens.ts';
import { NEW_TABLES_RE, answersD1 } from './answers-d1.ts';
import { BUILT, DAY, HOST, P, idOf, makeChains, put } from './answer-chains.ts';

type Mode = 'on' | 'off';
/** The two modes every route test runs in. */
export const MODES: Mode[] = ['on', 'off'];
type Who = 'owner' | 'sam' | 'mac';
const ORIGIN = `https://${HOST}`;
/** The Worker's clock: inside the session's `FROM` to `UNTIL`. */
const NOW = '2026-12-03T10:05:00Z';
/** The off switch's signed `from`, before the session's. */
const SWITCH_FROM = '2026-12-03T09:00:00Z';

const iss = `https://${TEAM}`;
const EXP_S = 60_000_000_000;

let teamOnce: ReturnType<typeof makeTeam> | null = null;
const team = () => (teamOnce ??= makeTeam());

const baseEnv: Record<string, unknown> = {
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD_SITE: AUD_SITE,
  READERS: 'owner=owner@example.test;sam=sam@example.test',
  MAC_ROUTES: 'on',
  ACCESS_AUD_MAC: AUD_MAC,
  MAC_KEY_ID: KEY_ID,
  CHAT: 'on',
  PROJECT: P,
};

type Body = { answer: Record<string, unknown> };

/** `now` is the Worker's clock as time text; missing, it is `NOW`. Without `locked: true` the handler is built with the lock's test seam on. */
export async function answersWorld(mode: Mode, opts: { display?: object; env?: Record<string, unknown>; now?: string; clock?: () => number; locked?: true } = {}) {
  const tm = await team();
  const chains = await makeChains();
  const t = answersD1();
  const clock = opts.now ?? NOW;
  // `opts.clock`, when given, is the route clock and moves with the caller; without it the clock stays fixed.
  const now = opts.clock ?? ((): number => Date.parse(clock));
  const tokens: Record<Who, string> = {
    owner: await tm.sign({ iss, aud: [AUD_SITE], sub: 'u1', email: 'owner@example.test', exp: EXP_S }),
    sam: await tm.sign({ iss, aud: [AUD_SITE], sub: 'u2', email: 'sam@example.test', exp: EXP_S }),
    mac: await tm.sign({ iss, aud: [AUD_MAC], sub: '', common_name: KEY_ID, exp: EXP_S }),
  };
  const keys: KeySource = { keys: async (_t, kid) => tm.jwks.keys.find((k) => (k as { kid?: string }).kid === kid) ?? null };
  const base = d1Store(t.db);
  const display = (opts.display ?? exampleDisplayV2) as Display;
  const at = new Date(now()).toISOString();
  const prepared = await prepareDisplayWrite(JSON.stringify(display), at);
  if (!prepared.ok) throw new Error(prepared.error);
  await base.replaceDisplay(prepared, at);

  let n = 1000;
  const handler = makeHandler({
    store: base,
    keys,
    now,
    newId: () => idOf(++n),
    assets: { fetch: async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }) },
    answering: {
      db: t.db,
      cache: newReverifyCache(),
      sha256: webcryptoSha256,
      verifyDer: webcryptoVerifyDer,
      verifyRaw: webcryptoVerifyRaw,
      newId: () => idOf(++n),
    },
    ...(opts.locked === true ? {} : { unlockedForTests: true as const }),
  });
  const env: Record<string, unknown> = {
    ...baseEnv,
    ANSWERS: 'on',
    ANSWER_KEY: chains.answerKeyText(),
    SITE_HOST: HOST,
    ...(mode === 'off' ? { CHECK_OFF: 'on' } : {}),
    ...opts.env,
  };

  let session: SessionRow;
  let sessionKey: MadeUpKey;
  /** The off session's switch and device key; null when on. */
  let sw: SwitchRow | null = null;
  let device: MadeUpKey | null = null;
  if (mode === 'on') {
    ({ row: session, sessionKey } = await chains.onSession(idOf(1)));
  } else {
    device = await madeUpKey();
    sw = await chains.offSwitch(idOf(5), device, { from: SWITCH_FROM });
    put(t.raw, 'switches', sw);
    ({ row: session, sessionKey } = await chains.offSession(idOf(1), sw, device));
  }
  put(t.raw, 'sessions', session);

  /** `e` is laid over the world's settings; a key given as `undefined` is left out. */
  const call = (who: Who, method: string, path: string, body?: unknown, e: Record<string, unknown> = {}): Promise<Response> => {
    const merged: Record<string, unknown> = { ...env, ...e };
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    const h = new Headers();
    h.set('Cf-Access-Jwt-Assertion', tokens[who]);
    const init: RequestInit = { method, headers: h };
    if (method !== 'GET') {
      h.set('Origin', ORIGIN);
      h.set('Content-Type', 'application/json');
      init.body = body === undefined ? '{}' : typeof body === 'string' ? body : JSON.stringify(body);
    }
    t.log.length = 0;
    return handler(new Request(ORIGIN + path, init), merged);
  };

  /**
   * A request made from `init` as given (method, headers, body), with the caller's sign-in added, and for a request
   * that is not a GET the page's Origin and, unless `init` gives one, a JSON Content-Type. `e` is laid over the settings as in `call`.
   */
  const send = (who: Who, path: string, init: RequestInit = {}, e: Record<string, unknown> = {}): Promise<Response> => {
    const merged: Record<string, unknown> = { ...env, ...e };
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    const h = new Headers(init.headers);
    h.set('Cf-Access-Jwt-Assertion', tokens[who]);
    const method = init.method ?? 'GET';
    if (method !== 'GET') {
      h.set('Origin', ORIGIN);
      if (!h.has('Content-Type')) h.set('Content-Type', 'application/json');
    }
    const r: RequestInit & { duplex?: 'half' } = { ...init, method, headers: h };
    if (init.body instanceof ReadableStream) r.duplex = 'half';
    t.log.length = 0;
    return handler(new Request(ORIGIN + path, r), merged);
  };

  const newTables = (): string[] => t.log.filter((sql) => NEW_TABLES_RE.test(sql));

  /** Issues an answer id for an item, unused, built from `BUILT`. */
  const issue = (id: string, item: string, day: string = DAY): void => {
    put(t.raw, 'issued', { answer: id, project: P, item, day, builtFrom: BUILT, issuedAt: '2026-12-03T10:04:00.000Z', usedAt: null });
  };

  /** The fields of an item: the world's display first, else the version-2 example's. */
  const fieldsOf = (item: string): Field[] => {
    const found = (display.items ?? []).find((i) => i.id === item) ?? exampleDisplayV2.items.find((i) => i.id === item);
    if (found === undefined) throw new Error(`no item ${item}`);
    return found.fields;
  };

  /** A genuine answer body signed under the session key, with the item's real rev; `over` changes body fields after signing. */
  const signed = async (id: string, item: string, choice: AnswerRow['choice'], text: string, over: Record<string, unknown> = {}): Promise<Body> => {
    const fields = fieldsOf(item);
    const k = kindOf(fields);
    const kind = (k === 'confirm' ? (mode === 'on' ? 'confirmed' : 'confirmed-off') : mode === 'on' ? 'tap' : 'tap-off') as AnswerRow['kind'];
    const r = await rev(P, item, fields, webcryptoSha256);
    const a = await chains.answer(id, session, sessionKey, { item, kind, choice, text, rev: r, builtFrom: BUILT, day: DAY });
    return { answer: { id: a.id, item: a.item, kind: a.kind, choice: a.choice, text: a.text, rev: a.rev, session: a.session, signature: a.signature, ...over } };
  };

  return { call, send, db: t.db, raw: t.raw, log: t.log, newTables, session, sessionKey, issue, signed, chains, sw, device };
}
