import {
  ANSWER_ID_RE,
  OFF_MAX_MS,
  PUBLIC_KEY_RE,
  RAW_SIGNATURE_RE,
  SESSION_MAX_MS,
  SWITCH_ON_NEEDS_CHECK,
  answerable,
  base64urlDecode,
  certJson,
  certTimesOk,
  challengeOfJson,
  kindOf,
  rawP256ToSpki,
  verifyPasskeyOver,
} from '../../../format/contract.js';
import { ID_RE } from '../../../format/display.ts';
import { AUTH_DATA_RE, BEGUN_MAX, BEGUN_WINDOW_MS, CLIENT_DATA_RE, DER_SIGNATURE_RE, SESSION_PENDING_MS, takeSignatures, today, waitFresh } from '../answers-store.ts';
import { hasKeyMaterial } from '../key-material.ts';
import { dayZoneRefused } from '../settings.ts';
import { webcryptoSha256, webcryptoVerifyDer } from '../passkey.ts';
import type { RouteSlot, SlotContext, SlotRoute } from './types.ts';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const bad = (): Response => json(400, { error: 'Bad request' });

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

/** A fresh answer id for one answerable item, kept before it is given. */
async function giveId(req: Request, ctx: SlotContext): Promise<Response> {
  const body = await readBody(req);
  if (body === null || hasKeyMaterial(body)) return bad();
  const keys = Object.keys(body);
  const item = body.item;
  if (keys.length !== 1 || keys[0] !== 'item' || typeof item !== 'string' || !ID_RE.test(item)) return bad();
  const { project, siteHost } = ctx.settings;
  if (project === null || siteHost === null) return json(404, { error: 'Not found' });
  const shown = await ctx.store.display(project);
  if (shown === null || shown.display.format !== 2) return json(404, { error: 'Not found' });
  const found = shown.display.items.find((i) => i.id === item);
  if (found === undefined) return json(404, { error: 'Not found' });
  if (!answerable(found.fields)) return json(422, { error: 'barred' });
  if (kindOf(found.fields) === 'session') return json(422, { error: 'session' });
  if ((await ctx.answers.liveAnswer(project, item)) !== null) return json(409, { error: 'live' });
  const zone = ctx.settings.dayTimeZone;
  if (zone === null) return dayZoneRefused();
  const at = ctx.now();
  const day = today(at, zone);
  if (day === null) throw new Error('the site day is out of range');
  const answer = ctx.newId();
  const builtFrom = shown.display.built.commit;
  const issuedAt = new Date(at).toISOString();
  await ctx.answers.issue({ answer, project, item, day, builtFrom, issuedAt });
  const kept = await ctx.answers.issued(project, answer);
  if (
    kept === null ||
    kept.answer !== answer ||
    kept.project !== project ||
    kept.item !== item ||
    kept.day !== day ||
    kept.builtFrom !== builtFrom ||
    kept.issuedAt !== issuedAt ||
    kept.usedAt !== null
  ) {
    return json(422, { error: 'guard' });
  }
  return json(201, { answer, day, builtFrom, rpId: siteHost });
}

/** A real time in the form `YYYY-MM-DDTHH:MM:SSZ`, whole seconds. */
const wholeSeconds = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** Begins an on session from the Worker's own time, twelve hours long, before anything is signed. */
async function beginOn(req: Request, ctx: SlotContext): Promise<Response> {
  const body = await readBody(req);
  if (body === null || hasKeyMaterial(body) || Object.keys(body).length !== 0) return bad();
  const { project, siteHost } = ctx.settings;
  if (project === null || siteHost === null) return json(404, { error: 'Not found' });
  const mode = ctx.settings.checkOff ? (await ctx.answers.currentMode(project)).mode : 'on';
  const at = ctx.now();
  const from = wholeSeconds(at);
  const until = mode === 'off' ? '-' : wholeSeconds(Date.parse(from) + SESSION_MAX_MS);
  if (!certTimesOk({ mode, from, until })) return json(422, { error: 'guard' });
  // Too many begun and not started: refused before an id is made or anything is verified.
  const since = new Date(at - BEGUN_WINDOW_MS).toISOString();
  if ((await ctx.answers.pendingSince('session', project, since)) >= BEGUN_MAX) return json(429, { error: 'too-many' });
  const session = ctx.newId();
  const begunAt = new Date(at).toISOString();
  const written = await ctx.answers.beginSession({ id: session, project, mode, from, until, begunAt });
  if (written !== 'ok') return json(422, { error: 'guard' });
  return json(201, { session, from, until, mode, rpId: siteHost });
}

const START_KEYS = ['authenticatorData', 'clientDataJSON', 'publicKey', 'session', 'signature'];
const OFF_START_KEYS = ['deviceKey', 'deviceSignature', 'publicKey', 'session'];
const sameKeys = (keys: string[], want: string[]): boolean => {
  const sorted = [...keys].sort();
  return sorted.length === want.length && sorted.every((k, i) => k === want[i]);
};
const isText = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v);

/** Starts a begun session only when the passkey's assertion verifies over the certificate rebuilt from the begun row. */
async function startOn(req: Request, ctx: SlotContext): Promise<Response> {
  const body = await readBody(req);
  if (body === null || hasKeyMaterial(body)) return bad();
  const keys = Object.keys(body);
  // The form is told by its keys alone, before any value is looked at.
  if (sameKeys(keys, OFF_START_KEYS)) {
    if (OFF_MAX_MS !== null || SWITCH_ON_NEEDS_CHECK !== true) return json(404, { error: 'Not found' });
    if (!ctx.settings.checkOff) return json(422, { error: 'mode' });
    const { session, publicKey, deviceKey, deviceSignature } = body;
    if (!isText(session, ANSWER_ID_RE) || !isText(publicKey, PUBLIC_KEY_RE) || !isText(deviceKey, PUBLIC_KEY_RE) || !isText(deviceSignature, RAW_SIGNATURE_RE)) return bad();
    const rawKey = base64urlDecode(publicKey);
    if (rawKey === null || rawP256ToSpki(rawKey) === null) return bad();
    // The key rule checks shape only; the curve is checked by importing the key.
    try {
      await crypto.subtle.importKey('raw', new Uint8Array(rawKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    } catch {
      return bad();
    }
    const { project, siteHost, answers } = ctx.settings;
    if (project === null || siteHost === null || answers === null) return json(404, { error: 'Not found' });
    const nowIso = new Date(ctx.now()).toISOString();
    const begun = await ctx.answers.begunSession(project, session);
    if (begun === null) return json(409, { error: 'used' });
    if (!waitFresh(begun.begunAt, nowIso, SESSION_PENDING_MS)) return json(409, { error: 'stale' });
    if (begun.mode !== 'off') return json(422, { error: 'mode' });
    // The device key must be the one the latest switch-off certified, and that switch must not come after the session.
    const current = await ctx.answers.currentMode(project);
    const sw = current.switch;
    if (current.mode !== 'off' || sw === null || sw.to !== 'off' || sw.deviceKey !== deviceKey || !(sw.from <= begun.from)) return json(403, { error: 'device-key' });
    const candidate = {
      id: session, project, mode: 'off' as const, key: answers.key.fingerprint, publicKey, from: begun.from, until: '-',
      authenticatorData: null, clientDataJSON: null, signature: null, deviceKey, deviceSignature, switch: sw.id,
      begunAt: begun.begunAt, startedAt: nowIso, endedAt: null,
    };
    if (!(await ctx.keys.chain(candidate))) return json(403, { error: 'device-key' });
    const stored = await ctx.answers.startSession(session, { key: answers.key.fingerprint, publicKey, deviceKey, deviceSignature, switch: sw.id }, nowIso);
    if (stored === 'ok') return new Response(null, { status: 204 });
    if (stored === 'used' || stored === 'stale') return json(409, { error: stored });
    return json(422, { error: 'guard' });
  }
  if (!sameKeys(keys, START_KEYS)) return bad();
  const { session, publicKey, authenticatorData, clientDataJSON, signature } = body;
  if (!isText(session, ANSWER_ID_RE) || !isText(publicKey, PUBLIC_KEY_RE)) return bad();
  const rawKey = base64urlDecode(publicKey);
  if (rawKey === null || rawP256ToSpki(rawKey) === null) return bad();
  if (!isText(authenticatorData, AUTH_DATA_RE) || !isText(clientDataJSON, CLIENT_DATA_RE) || !isText(signature, DER_SIGNATURE_RE)) return bad();
  // The key rule checks shape only; the curve is checked by importing the key.
  try {
    await crypto.subtle.importKey('raw', new Uint8Array(rawKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  } catch {
    return bad();
  }
  const { project, siteHost, answers } = ctx.settings;
  if (project === null || siteHost === null || answers === null) return json(404, { error: 'Not found' });
  const at = new Date(ctx.now()).toISOString();
  const row = await ctx.answers.begunSession(project, session);
  if (row === null) return json(409, { error: 'used' });
  if (!waitFresh(row.begunAt, at, SESSION_PENDING_MS)) return json(409, { error: 'stale' });
  if (row.mode !== 'on') return json(422, { error: 'mode' });
  if (!certTimesOk(row)) return json(422, { error: 'times' });
  const challenge = await challengeOfJson(certJson({ session, project, mode: 'on', publicKey, from: row.from, until: row.until }), webcryptoSha256);
  const spki = base64urlDecode(answers.key.spki);
  if (spki === null) return json(422, { error: 'key' });
  // The fresh passkey check is one signature of the request's budget; one that does not fit is busy, and nothing is started.
  if (!takeSignatures(ctx.keys, 1)) return json(503, { error: 'busy' });
  const verdict = await verifyPasskeyOver(
    { authenticatorData, clientDataJSON, signature },
    { hostname: siteHost, challenge, spki },
    { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer },
  );
  if (!verdict.ok) return json(422, { error: verdict.reason });
  const written = await ctx.answers.startSession(session, { key: answers.key.fingerprint, publicKey, authenticatorData, clientDataJSON, signature }, at);
  if (written === 'ok') return new Response(null, { status: 204 });
  if (written === 'used' || written === 'stale') return json(409, { error: written });
  return json(422, { error: 'guard' });
}

const reader: SlotRoute[] = [
  { method: 'POST', path: /^\/api\/answers\/ids$/, setting: 'ANSWERS', handle: giveId },
  { method: 'POST', path: /^\/api\/answering\/begin$/, setting: 'ANSWERS', handle: beginOn, bumps: 'page' },
  { method: 'POST', path: /^\/api\/answering\/start$/, setting: 'ANSWERS', handle: startOn, bumps: 'page' },
];
const mac: SlotRoute[] = [];

for (const route of reader) Object.freeze(route);
for (const route of mac) Object.freeze(route);
Object.freeze(reader);
Object.freeze(mac);

export const slot: RouteSlot = { reader, mac };
Object.freeze(slot);
