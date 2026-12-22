import {
  ANSWER_ID_RE,
  CERT_TIME_RE,
  OFF_MAX_MS,
  PUBLIC_KEY_RE,
  SWITCH_ON_NEEDS_CHECK,
  SWITCH_PENDING_MS,
  base64urlDecode,
  challengeOfJson,
  rawP256ToSpki,
  switchJson,
  verifyPasskeyOver,
} from '../../../format/contract.js';
import { AUTH_DATA_RE, BEGUN_MAX, BEGUN_WINDOW_MS, CLIENT_DATA_RE, DER_SIGNATURE_RE, takeSignatures, waitFresh } from '../answers-store.ts';
import { hasKeyMaterial } from '../key-material.ts';
import { webcryptoSha256, webcryptoVerifyDer } from '../passkey.ts';
import type { RouteSlot, SlotContext, SlotRoute } from './types.ts';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const bad = (): Response => json(400, { error: 'Bad request' });
const notFound = (): Response => json(404, { error: 'Not found' });

/** Fail closed on a flipped working value: no switch path exists while either holds, and nothing is read. */
const closed = (): boolean => OFF_MAX_MS !== null || SWITCH_ON_NEEDS_CHECK !== true;

/** The parsed body when it is a plain object, else null. */
async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  let value: unknown;
  try {
    value = JSON.parse(await req.text());
  } catch {
    return null;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** A real time in the form `YYYY-MM-DDTHH:MM:SSZ`, whole seconds. */
const wholeSeconds = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Begins a pending switch from the Worker's own time; the page signs it afterwards. */
async function begin(req: Request, ctx: SlotContext): Promise<Response> {
  if (closed()) return notFound();
  const body = await readBody(req);
  if (body === null || hasKeyMaterial(body)) return bad();
  const keys = Object.keys(body);
  let to: 'on' | 'off';
  let deviceKey: string | null = null;
  if (keys.length === 1 && body.to === 'on') {
    to = 'on';
  } else if (keys.length === 2 && body.to === 'off' && typeof body.deviceKey === 'string' && keys.includes('deviceKey')) {
    const text = body.deviceKey;
    if (!PUBLIC_KEY_RE.test(text)) return bad();
    const raw = base64urlDecode(text);
    if (raw === null || rawP256ToSpki(raw) === null) return bad();
    // The key rule checks shape only; the curve is checked by importing the key.
    try {
      await crypto.subtle.importKey('raw', new Uint8Array(raw), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    } catch {
      return bad();
    }
    to = 'off';
    deviceKey = text;
  } else {
    return bad();
  }
  const { project, siteHost } = ctx.settings;
  if (project === null || siteHost === null) return notFound();
  const at = ctx.now();
  // Too many begun and not used: refused before an id is made or anything is verified.
  if ((await ctx.answers.pendingSince('switch', project, wholeSeconds(at - BEGUN_WINDOW_MS))) >= BEGUN_MAX) return json(429, { error: 'too-many' });
  const id = ctx.newId();
  const from = wholeSeconds(at);
  const written = await ctx.answers.beginSwitch({ id, project, to, deviceKey, from });
  if (written !== 'ok') return json(422, { error: 'guard' });
  return json(201, { switch: id, from, rpId: siteHost });
}

const USE_KEYS = ['authenticatorData', 'clientDataJSON', 'signature', 'switch'];
const isText = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v);

/** Uses a pending switch only when the passkey's assertion verifies over the text rebuilt from the kept row alone. */
async function use(req: Request, ctx: SlotContext): Promise<Response> {
  if (closed()) return notFound();
  const body = await readBody(req);
  if (body === null || hasKeyMaterial(body)) return bad();
  const keys = Object.keys(body).sort();
  if (keys.length !== USE_KEYS.length || !keys.every((k, i) => k === USE_KEYS[i])) return bad();
  const { authenticatorData, clientDataJSON, signature } = body;
  const id = body.switch;
  if (!isText(id, ANSWER_ID_RE) || !isText(authenticatorData, AUTH_DATA_RE) || !isText(clientDataJSON, CLIENT_DATA_RE) || !isText(signature, DER_SIGNATURE_RE)) return bad();
  const { project, siteHost, answers } = ctx.settings;
  if (project === null || siteHost === null || answers === null) return notFound();
  const at = new Date(ctx.now()).toISOString();
  // A row this route did not issue, one used, or one gone stale is refused before any verifying.
  const row = await ctx.answers.pendingSwitch(project, id);
  if (row === null) return json(409, { error: 'stale' });
  if (row.usedAt !== null) return json(409, { error: 'used' });
  if (!waitFresh(row.from, at, SWITCH_PENDING_MS)) return json(409, { error: 'stale' });
  // The challenge is rebuilt from the kept row alone, each value after its shape.
  if (!isText(row.id, ANSWER_ID_RE) || row.project !== project || !isText(row.from, CERT_TIME_RE)) return json(422, { error: 'guard' });
  let text: string;
  if (row.to === 'off') {
    if (!isText(row.deviceKey, PUBLIC_KEY_RE)) return json(422, { error: 'guard' });
    text = switchJson({ switch: row.id, project: row.project, to: 'off', deviceKey: row.deviceKey, from: row.from });
  } else if (row.to === 'on' && row.deviceKey === null) {
    text = switchJson({ switch: row.id, project: row.project, to: 'on', from: row.from });
  } else {
    return json(422, { error: 'guard' });
  }
  const spki = base64urlDecode(answers.key.spki);
  if (spki === null) return json(422, { error: 'key' });
  const assertion = { authenticatorData, clientDataJSON, signature };
  // The fresh passkey check is one signature of the request's budget; one that does not fit is busy, and nothing is used.
  if (!takeSignatures(ctx.keys, 1)) return json(503, { error: 'busy' });
  const verdict = await verifyPasskeyOver(
    assertion,
    { hostname: siteHost, challenge: await challengeOfJson(text, webcryptoSha256), spki },
    { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer },
  );
  if (!verdict.ok) return json(422, { error: verdict.reason });
  // The store reads the row again in its own batch, so a switch used since the read above still answers used.
  const written = await ctx.answers.useSwitch(row.id, assertion, at);
  if (written === 'ok') return new Response(null, { status: 204 });
  if (written === 'used' || written === 'stale') return json(409, { error: written });
  return json(422, { error: 'guard' });
}

const SWITCH_BEGIN: SlotRoute = { method: 'POST', path: /^\/api\/answering\/switch\/begin$/, setting: 'CHECK_OFF', handle: begin };
const SWITCH_USE: SlotRoute = { method: 'POST', path: /^\/api\/answering\/switch$/, setting: 'CHECK_OFF', handle: use, bumps: 'page' };

const reader: SlotRoute[] = [SWITCH_BEGIN, SWITCH_USE];
const mac: SlotRoute[] = [];

for (const route of reader) Object.freeze(route);
for (const route of mac) Object.freeze(route);
Object.freeze(reader);
Object.freeze(mac);

export const slot: RouteSlot = { reader, mac };
Object.freeze(slot);
