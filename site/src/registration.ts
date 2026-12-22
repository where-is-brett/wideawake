// The three registration routes: a challenge, the registration, and the pending key for the Mac.
import { base64urlDecode, base64urlEncode, checkRegistration, fingerprint } from '../../format/contract.js';
import { webcryptoSha256 } from './passkey.ts';
import type { SlotContext } from './slots/types.ts';

export const REGISTER_BODY_MAX = 16_384;
export const REGISTER_FIELD_MAX = 8_192;

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const notFound = (): Response => json(404, { error: 'Not found' });
const bad = (): Response => json(400, { error: 'Bad request' });

const KEYS = ['clientDataJSON', 'attestationObject', 'spki'];

/** The three fields of a registration body, or null: exactly those own keys, the first two strings of 1 to the cap, spki such a string or null. */
function shaped(text: string): { clientDataJSON: string; attestationObject: string; spki: string | null } | null {
  if (new TextEncoder().encode(text).length > REGISTER_BODY_MAX) return null;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
  const proto = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) return null;
  const keys = Object.keys(v);
  if (keys.length !== KEYS.length || !KEYS.every((k) => Object.hasOwn(v as object, k))) return null;
  const o = v as Record<string, unknown>;
  const field = (x: unknown): x is string => typeof x === 'string' && x.length >= 1 && x.length <= REGISTER_FIELD_MAX;
  const { clientDataJSON, attestationObject, spki } = o;
  if (!field(clientDataJSON) || !field(attestationObject) || !(spki === null || field(spki))) return null;
  return { clientDataJSON, attestationObject, spki };
}

export async function giveChallenge(_req: Request, ctx: SlotContext): Promise<Response> {
  const { project, siteHost } = ctx.settings;
  if (project === null || siteHost === null) return notFound();
  const challenge = base64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
  await ctx.answers.setChallenge(project, challenge, new Date(ctx.now()).toISOString());
  const userId = base64urlEncode(await webcryptoSha256(new TextEncoder().encode(project)));
  return json(201, { challenge, rpId: siteHost, userId });
}

export async function takeRegistration(req: Request, ctx: SlotContext): Promise<Response> {
  const { project, siteHost } = ctx.settings;
  if (project === null || siteHost === null) return notFound();
  let text: string;
  try {
    text = await req.text();
  } catch {
    return bad();
  }
  const body = shaped(text);
  if (body === null) return bad();
  const at = new Date(ctx.now()).toISOString();
  const given = await ctx.answers.takeChallenge(project, at);
  const challenge = given === null ? null : base64urlDecode(given);
  if (challenge === null) return json(409, { error: 'no challenge' });
  const checked = await checkRegistration(body, { hostname: siteHost, challenge }, webcryptoSha256);
  if (!checked.ok) return json(422, { error: checked.reason });
  const fp = await fingerprint(checked.spki, webcryptoSha256);
  const spki = base64urlEncode(checked.spki);
  await ctx.answers.putPendingKey(project, spki, fp, at);
  const kept = await ctx.answers.pendingKey(project);
  if (kept === null || kept.spki !== spki || kept.fingerprint !== fp || kept.at !== at) return json(422, { error: 'guard' });
  return json(201, { fingerprint: fp });
}

export async function givePendingKey(_req: Request, ctx: SlotContext): Promise<Response> {
  const { project, siteHost } = ctx.settings;
  if (project === null || siteHost === null) return notFound();
  const kept = await ctx.answers.pendingKey(project);
  if (kept === null) return notFound();
  return json(200, { spki: kept.spki, fingerprint: kept.fingerprint, at: kept.at });
}
