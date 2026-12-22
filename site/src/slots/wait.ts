import {
  ANSWER_ID_RE,
  CERT_TIME_RE,
  SWITCH_PENDING_MS,
  WAIT_SECONDS,
  base64urlDecode,
  challengeOfJson,
  verifyPasskeyOver,
  waitJson,
} from '../../../format/contract.js';
import { AUTH_DATA_RE, CLIENT_DATA_RE, DER_SIGNATURE_RE, takeSignatures, waitFresh } from '../answers-store.ts';
import type { WaitSeconds } from '../answers-store.ts';
import { hasKeyMaterial } from '../key-material.ts';
import { webcryptoSha256, webcryptoVerifyDer } from '../passkey.ts';
import type { RouteSlot, SlotContext, SlotRoute } from './types.ts';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const guard = (): Response => json(422, { error: 'guard' });
const notFound = (): Response => json(404, { error: 'Not found' });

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

const isText = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v);

/**
 * A longer or equal wait is one call; a shorter one is begun here and signed afterwards. The body is `{seconds, from}`,
 * `from` being the wait the page shows.
 *
 * The rule: opening the screen never changes the wait. Only a tap on a choice can write, and a shorter choice only after
 * Face ID. A begin whose choice is shorter than its `from` never writes the wait, whatever the current wait is. A
 * request without a valid `from` is refused: "absent means 60" holds for stored rows, never for requests.
 */
async function begin(req: Request, ctx: SlotContext): Promise<Response> {
  const body = await readBody(req);
  if (body === null || hasKeyMaterial(body)) return guard();
  const keys = Object.keys(body).sort();
  const seconds = WAIT_SECONDS.find((v) => v === body.seconds);
  const shown = WAIT_SECONDS.find((v) => v === body.from);
  if (keys.length !== 2 || keys[0] !== 'from' || keys[1] !== 'seconds' || seconds === undefined || shown === undefined) return guard();
  const { project, siteHost } = ctx.settings;
  if (project === null || siteHost === null) return notFound();
  const current: WaitSeconds | null = await ctx.answers.currentWait(project);
  // A wait that cannot be read is never taken for 60: no change is swallowed in silence.
  if (current === null) return guard();
  if (seconds === shown) return current === shown ? new Response(null, { status: 204 }) : json(409, { error: 'stale' });
  const id = ctx.newId();
  if (seconds > shown) {
    const written = await ctx.answers.setLonger(project, id, seconds, shown);
    if (written === 'ok') return new Response(null, { status: 204 });
    if (written === 'busy' || written === 'stale') return json(409, { error: written });
    return guard();
  }
  // A shorter choice never calls setLonger; its pending row is made only while the site's wait is the one shown.
  const from = wholeSeconds(ctx.now());
  const written = await ctx.answers.beginWait({ id, project, seconds, from, shown });
  if (written === 'stale') return json(409, { error: 'stale' });
  if (written !== 'ok') return guard();
  return json(200, { wait: id, from, rpId: siteHost });
}

const USE_KEYS = ['authenticatorData', 'clientDataJSON', 'signature', 'wait'];

/** Uses a pending wait only when the passkey's assertion verifies over the text rebuilt from the kept row alone. */
async function use(req: Request, ctx: SlotContext): Promise<Response> {
  const body = await readBody(req);
  if (body === null || hasKeyMaterial(body)) return guard();
  const keys = Object.keys(body).sort();
  if (keys.length !== USE_KEYS.length || !keys.every((k, i) => k === USE_KEYS[i])) return guard();
  const { authenticatorData, clientDataJSON, signature } = body;
  const id = body.wait;
  if (!isText(id, ANSWER_ID_RE) || !isText(authenticatorData, AUTH_DATA_RE) || !isText(clientDataJSON, CLIENT_DATA_RE) || !isText(signature, DER_SIGNATURE_RE)) return guard();
  const { project, siteHost, answers } = ctx.settings;
  if (project === null || siteHost === null || answers === null) return notFound();
  const at = new Date(ctx.now()).toISOString();
  const row = await ctx.answers.pendingWait(project, id);
  if (row === null) return json(409, { error: 'stale' });
  if (row.usedAt !== null) return json(409, { error: 'used' });
  if (!waitFresh(row.from, at, SWITCH_PENDING_MS)) return json(409, { error: 'stale' });
  if (!isText(row.id, ANSWER_ID_RE) || row.project !== project || !isText(row.from, CERT_TIME_RE)) return guard();
  const text = waitJson({ wait: row.id, project: row.project, seconds: row.seconds, from: row.from });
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
  // The store reads the row again in its own batch, so a wait used since the read above still answers used.
  const written = await ctx.answers.useWait(row.id, assertion, at);
  if (written === 'ok') return new Response(null, { status: 204 });
  if (written === 'used' || written === 'stale' || written === 'busy') return json(409, { error: written });
  return guard();
}

const WAIT_BEGIN: SlotRoute = { method: 'POST', path: /^\/api\/answering\/wait\/begin$/, setting: 'ANSWERS', handle: begin };
const WAIT_USE: SlotRoute = { method: 'POST', path: /^\/api\/answering\/wait$/, setting: 'ANSWERS', handle: use };

const reader: SlotRoute[] = [WAIT_BEGIN, WAIT_USE];
const mac: SlotRoute[] = [];

for (const route of reader) Object.freeze(route);
for (const route of mac) Object.freeze(route);
Object.freeze(reader);
Object.freeze(mac);

export const slot: RouteSlot = { reader, mac };
Object.freeze(slot);
