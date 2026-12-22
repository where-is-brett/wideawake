import { ANSWER_ID_RE, HEX64_RE, base64urlDecode, challengeOfJson, verifyPasskeyOver } from '../../../format/contract.js';
import { HEAVY_HOLD_MS, approvalText, textHash } from '../../../heavy/proof.js';
import { AUTH_DATA_RE, CLIENT_DATA_RE, DER_SIGNATURE_RE, takeSignatures } from '../answers-store.ts';
import type { HeavyAssertion, HeavyItemRow, HeavyStore } from '../heavy-store.ts';
import { hasKeyMaterial } from '../key-material.ts';
import { webcryptoSha256, webcryptoVerifyDer } from '../passkey.ts';
import type { RouteSlot, SlotContext as BaseContext, SlotRoute } from './types.ts';

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const bad = (): Response => json(400, { error: 'Bad request' });
const notFound = (): Response => json(404, { error: 'Not found' });
const refused = (error: string): Response => json(422, { error });

/** The slot context with the heavy store the router passes as the handler's third argument. */
type SlotContext = BaseContext & { heavy: HeavyStore | null };
const withHeavy = (handle: (req: Request, ctx: SlotContext) => Promise<Response>): SlotRoute['handle'] => (req, ctx, heavy) =>
  handle(req, { ...ctx, heavy: heavy ?? null });

// One /mac/heavy request makes 2 queries for the ready rows and 2 for each handed item: 2 + 18 x 2 = 38, inside the route's 40.
const HAND_MAX = 18;
const RECEIPT_MAX = 20;
const RECEIPT_ID_MAX = 100;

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

const sameKeys = (body: Record<string, unknown>, want: string[]): boolean => {
  const keys = Object.keys(body).sort();
  return keys.length === want.length && keys.every((k, i) => k === want[i]);
};
const isText = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v);
const sameLines = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** The live item of a key, or null for an unknown or gone one. */
async function liveItem(ctx: SlotContext, project: string, key: string): Promise<HeavyItemRow | null> {
  const item = await ctx.heavy!.item(project, key);
  return item === null || item.goneAt !== null ? null : item;
}

/** A fresh approval id for one live item, kept before it is given. The pause is not read. */
async function giveId(req: Request, ctx: SlotContext): Promise<Response> {
  if (!ctx.settings.heavy) return notFound();
  const body = await readBody(req);
  if (body === null || hasKeyMaterial(body) || !sameKeys(body, ['key']) || !isText(body.key, HEX64_RE)) return bad();
  const { project, siteHost } = ctx.settings;
  if (project === null || siteHost === null || ctx.heavy === null) return notFound();
  if (ctx.settings.checkOff && (await ctx.answers.currentMode(project)).mode === 'off') return json(409, { error: 'check-off' });
  if ((await liveItem(ctx, project, body.key)) === null) return notFound();
  const id = ctx.newId();
  const given = await ctx.heavy.issue(project, body.key, id);
  if (given === 'guard') return refused('guard');
  return json(201, { id, from: given.from, rpId: siteHost });
}

const APPROVE_KEYS = ['authenticatorData', 'clientDataJSON', 'id', 'key', 'signature', 'text', 'textHash'];

/** Approves an issued id only when the passkey's assertion verifies over the text rebuilt from the stored row and item alone. */
async function approve(req: Request, ctx: SlotContext): Promise<Response> {
  if (!ctx.settings.heavy) return notFound();
  const body = await readBody(req);
  if (body === null || hasKeyMaterial(body) || !sameKeys(body, APPROVE_KEYS)) return bad();
  const { id, key, text, textHash: sentHash, authenticatorData, clientDataJSON, signature } = body;
  if (!isText(id, ANSWER_ID_RE) || !isText(key, HEX64_RE) || !isText(sentHash, HEX64_RE)) return bad();
  if (!Array.isArray(text) || !text.every((l) => typeof l === 'string')) return bad();
  if (!isText(authenticatorData, AUTH_DATA_RE) || !isText(clientDataJSON, CLIENT_DATA_RE) || !isText(signature, DER_SIGNATURE_RE)) return bad();
  const { project, siteHost, answers } = ctx.settings;
  if (project === null || siteHost === null || answers === null || ctx.heavy === null) return notFound();
  // Heavy cards are read-only while the mode is off, as an id is refused: before the passkey's signature (the mode read may re-verify a switch's).
  if (ctx.settings.checkOff && (await ctx.answers.currentMode(project)).mode === 'off') return json(409, { error: 'check-off' });
  const row = await ctx.heavy.issuedRow(project, id);
  if (row === null || row.key !== key) return refused('changed');
  const item = await liveItem(ctx, project, key);
  if (item === null || !sameLines(text as string[], item.text)) return refused('changed');
  if (row.approvedAt !== null || row.withdrawnAt !== null) return refused('used');
  const siteHash = await textHash(project, item.action, item.params, item.text, webcryptoSha256);
  if (sentHash !== siteHash) return refused('hash');
  const spki = base64urlDecode(answers.key.spki);
  if (spki === null) return refused('key');
  // The fresh passkey check is one signature of the request's budget; one that does not fit is busy, and nothing is approved.
  if (!takeSignatures(ctx.keys, 1)) return json(503, { error: 'busy' });
  // The text is rebuilt from the stored `from` and item, never from the body.
  const signed = approvalText(id, project, item.action, siteHash, row.from);
  const assertion: HeavyAssertion = { authenticatorData, clientDataJSON, signature };
  const verdict = await verifyPasskeyOver(
    assertion,
    { hostname: siteHost, challenge: await challengeOfJson(signed, webcryptoSha256), spki },
    { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer },
  );
  if (!verdict.ok) return refused(verdict.reason);
  const written = await ctx.heavy.approve(project, id, siteHash, assertion);
  if (written !== 'ok') return refused(written);
  const kept = await ctx.heavy.issuedRow(project, id);
  if (kept === null || kept.approvedAt === null) return refused('guard');
  return json(201, { id, holdUntil: new Date(Date.parse(kept.approvedAt) + HEAVY_HOLD_MS).toISOString() });
}

/** Undo: only inside the hold, while undelivered. */
async function withdraw(req: Request, ctx: SlotContext): Promise<Response> {
  if (!ctx.settings.heavy) return notFound();
  const body = await readBody(req);
  if (body === null || hasKeyMaterial(body) || !sameKeys(body, ['id']) || !isText(body.id, ANSWER_ID_RE)) return bad();
  const { project } = ctx.settings;
  if (project === null || ctx.heavy === null) return notFound();
  const done = await ctx.heavy.withdraw(project, body.id, 'undo');
  if (done === 'ok') return new Response(null, { status: 204 });
  return done === 'late' ? json(409, { error: 'late' }) : notFound();
}

/** What the Mac takes: the approvals past their hold, at most 20, each the exact key set. It marks none delivered. */
async function macHeavy(_req: Request, ctx: SlotContext): Promise<Response> {
  if (!ctx.settings.heavy) return notFound();
  const { project } = ctx.settings;
  if (project === null || ctx.heavy === null) return notFound();
  const rows = await ctx.heavy.ready(project, HAND_MAX);
  const items = new Map<string, HeavyItemRow | null>();
  const approvals: Record<string, unknown>[] = [];
  for (const r of rows) {
    if (!items.has(r.key)) items.set(r.key, await ctx.heavy.item(project, r.key));
    const item = items.get(r.key) ?? null;
    if (item === null || r.authenticatorData === null || r.clientDataJSON === null || r.signature === null) continue;
    approvals.push({
      id: r.id,
      project: r.project,
      action: item.action,
      params: item.params,
      text: item.text,
      textHash: r.textHash,
      from: r.from,
      authenticatorData: r.authenticatorData,
      clientDataJSON: r.clientDataJSON,
      signature: r.signature,
    });
  }
  return json(200, { approvals });
}

/** The Mac's receipts: only these set Delivered. */
async function macReceipts(req: Request, ctx: SlotContext): Promise<Response> {
  if (!ctx.settings.heavy) return notFound();
  const body = await readBody(req);
  if (body === null || !sameKeys(body, ['ids'])) return bad();
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.length > RECEIPT_MAX) return bad();
  if (!ids.every((i) => typeof i === 'string' && i.length >= 1 && i.length <= RECEIPT_ID_MAX)) return bad();
  const { project } = ctx.settings;
  if (project === null || ctx.heavy === null) return notFound();
  await ctx.heavy.receipts(project, ids as string[]);
  return new Response(null, { status: 204 });
}

const reader: SlotRoute[] = [
  { method: 'POST', path: /^\/api\/heavy\/ids$/, setting: 'ANSWERS', handle: withHeavy(giveId) },
  { method: 'POST', path: /^\/api\/heavy\/approve$/, setting: 'ANSWERS', handle: withHeavy(approve), bumps: 'both' },
  { method: 'POST', path: /^\/api\/heavy\/withdraw$/, setting: 'ANSWERS', handle: withHeavy(withdraw), bumps: 'page' },
];
const mac: SlotRoute[] = [
  { method: 'GET', path: /^\/mac\/heavy$/, setting: 'ANSWERS', handle: withHeavy(macHeavy) },
  { method: 'POST', path: /^\/mac\/heavy-receipts$/, setting: 'ANSWERS', handle: withHeavy(macReceipts), bumps: 'page' },
];

for (const route of reader) Object.freeze(route);
for (const route of mac) Object.freeze(route);
Object.freeze(reader);
Object.freeze(mac);

export const slot: RouteSlot = { reader, mac };
Object.freeze(slot);
