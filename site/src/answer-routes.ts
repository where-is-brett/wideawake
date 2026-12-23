import {
  ANSWER_ID_RE,
  ANSWER_KINDS,
  CHOICES,
  HEX64_RE,
  RAW_SIGNATURE_RE,
  answerable,
  isChoiceText,
  kindOf,
  rev,
  sessionDaysOk,
} from '../../format/contract.js';
import { ID_RE } from '../../format/display.ts';
import { MAC_ANSWERS_PER_CALL, YOURS_MAX, receiptRowOf } from './answers-store.ts';
import { boundHeldBusy, boundYoursCut } from './bound.ts';
import type { AnswerRow, AnswerStore, ReceiptIn, ReceiptRow, SessionRow, SwitchRow } from './answers-store.ts';
import { hasKeyMaterial } from './key-material.ts';
import { webcryptoSha256 } from './passkey.ts';
import { objectOf, readCapped } from './request-body.ts';
import { modeCurrent } from './session-check.ts';
import { dayZoneRefused } from './settings.ts';
import type { SlotContext } from './slots/types.ts';

/** The largest body, in UTF-8 bytes, each route takes; a larger one is 413 `too-large` before anything is read. */
export const ANSWER_BODY_MAX = 65_536;
export const STOP_BODY_MAX = 4_096;
export const HELD_BODY_MAX = 4_096;
// the page's Undo minute (UNDO_MS, 60 s) plus 60 s for the send
const ANSWER_GRACE_MS = 120_000;
export const RECEIPTS_BODY_MAX = 32_768;

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const refuse = (status: number, error: string): Response => json(status, { error });
const bad = (): Response => json(400, { error: 'Bad request' });
const tooLarge = (): Response => refuse(413, 'too-large');

const ANSWER_KEYS = ['choice', 'id', 'item', 'kind', 'rev', 'session', 'signature', 'text'];
const TEXT_MAX = 8000;
const KINDS_FOR: Readonly<Record<'tap' | 'confirm' | 'session', readonly string[]>> = {
  tap: ['tap', 'tap-off'],
  confirm: ['confirmed', 'confirmed-off'],
  session: [],
};
const MODE_KINDS: Readonly<Record<'on' | 'off', readonly string[]>> = {
  on: ['tap', 'confirmed'],
  off: ['tap-off', 'confirmed-off'],
};

const isStr = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v);

/** POST /api/answers. */
export async function postAnswer(req: Request, ctx: SlotContext): Promise<Response> {
  const text = await readCapped(req, ANSWER_BODY_MAX);
  if (text === null) return tooLarge();
  const body = objectOf(text);
  if (body === null || hasKeyMaterial(body)) return bad();
  const outer = Object.keys(body);
  if (outer.length !== 1 || outer[0] !== 'answer') return bad();
  const a = body.answer;
  if (typeof a !== 'object' || a === null || Array.isArray(a)) return bad();
  const answer = a as Record<string, unknown>;
  const keys = Object.keys(answer).sort();
  if (keys.length !== ANSWER_KEYS.length || keys.some((k, i) => k !== ANSWER_KEYS[i])) return bad();
  const id = answer.id;
  const item = answer.item;
  const kind = answer.kind;
  const choice = answer.choice;
  const said = answer.text;
  const bodyRev = answer.rev;
  const session = answer.session;
  const signature = answer.signature;
  if (
    !isStr(id, ANSWER_ID_RE) ||
    !isStr(session, ANSWER_ID_RE) ||
    !isStr(item, ID_RE) ||
    typeof kind !== 'string' ||
    !(ANSWER_KINDS as readonly string[]).includes(kind) ||
    typeof choice !== 'string' ||
    !(CHOICES as readonly string[]).includes(choice) ||
    typeof said !== 'string' ||
    said.length < 1 ||
    said.length > TEXT_MAX ||
    !isStr(bodyRev, HEX64_RE) ||
    !isStr(signature, RAW_SIGNATURE_RE)
  ) {
    return bad();
  }

  // No project means no display to check against.
  const project = ctx.settings.project;
  if (project === null) return refuse(422, 'version');

  const issued = await ctx.answers.issued(project, id);
  if (issued === null || issued.item !== item) return refuse(422, 'not-issued');
  if ((issued.withdrawnAt ?? null) !== null) return refuse(409, 'withdrawn');
  if (issued.usedAt !== null) return refuse(409, 'used');

  const shown = await ctx.store.display(project);
  if (shown === null || shown.display.format !== 2) return refuse(422, 'version');
  const found = shown.display.items.find((i) => i.id === item);
  if (found === undefined) return refuse(422, 'rev');
  const fields = found.fields;
  if (!answerable(fields)) return refuse(422, 'barred');
  if (!KINDS_FOR[kindOf(fields)].includes(kind)) return refuse(422, 'kind');
  if (!isChoiceText(fields, choice, said)) return refuse(422, 'text');
  if ((await rev(project, item, fields, webcryptoSha256)) !== bodyRev) return refuse(422, 'rev');

  // Row 10: a session open at the site; on, before its `until`. A time that does not parse is ended.
  const live = await ctx.answers.liveSession(project, session);
  if (live === null) return refuse(409, 'ended');
  if (live.mode === 'on') {
    const until = Date.parse(live.until);
    // After `until` the session still counts for an id issued before it, for the grace; a stop or a switch ended it above.
    const inTime = Number.isFinite(until) && ctx.now() < until;
    const inGrace =
      Number.isFinite(until) &&
      ctx.now() <= until + ANSWER_GRACE_MS &&
      Number.isFinite(Date.parse(issued.issuedAt)) &&
      Date.parse(issued.issuedAt) < until;
    if (!inTime && !inGrace) return refuse(409, 'ended');
  }

  // Row 11: the current mode is the session's, and no later switch. A time that does not parse is mode.
  if (!(await modeCurrent(ctx.answers, ctx.settings, project, live))) return refuse(422, 'mode');

  // Row 12: the kind fits the session's mode.
  if (!MODE_KINDS[live.mode].includes(kind)) return refuse(422, 'kind');

  // Row 13: the issued day is within the session's days.
  const zone = ctx.settings.dayTimeZone;
  if (zone === null) return dayZoneRefused();
  if (!sessionDaysOk(live, issued.day, zone)) return refuse(422, 'session');

  // Row 14: the one verification, under the one key.
  const row: AnswerRow = {
    id,
    project,
    item,
    kind: kind as AnswerRow['kind'],
    choice: choice as AnswerRow['choice'],
    text: said,
    rev: bodyRev,
    builtFrom: issued.builtFrom,
    day: issued.day,
    session,
    signature,
    at: new Date(ctx.now()).toISOString(),
  };
  if (!(await ctx.keys.chain(row))) return refuse(422, 'answer-signature');

  // Row 15.
  const kept = await ctx.answers.keep(row);
  if (kept === 'ok') {
    const wait = await ctx.answers.currentWait(project);
    // An unreadable wait promises no Undo: 0 is sent, and the answer is delivered at the site's real wait.
    return json(201, wait === 60 ? { id } : { id, wait: wait ?? 0 });
  }
  if (kept === 'used' || kept === 'live' || kept === 'withdrawn') return refuse(409, kept);
  return refuse(422, kept);
}

const ONE_ID_BODY_MAX = 4_096;

/** The id of a body that is exactly `{id}`, an answer's id; else the refusal. */
async function oneId(req: Request): Promise<string | Response> {
  const text = await readCapped(req, ONE_ID_BODY_MAX);
  if (text === null) return tooLarge();
  const body = objectOf(text);
  if (body === null || hasKeyMaterial(body)) return bad();
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'id') return bad();
  const id = body.id;
  return isStr(id, ANSWER_ID_RE) ? id : bad();
}

/**
 * POST /api/answers/withdraw. Made when Cancel follows a try whose outcome is unknown. `held` if the answer is stored,
 * `withdrawn` if the id can no longer store one. Anything else is busy: the page keeps cancelling and asks again.
 */
export async function postWithdraw(req: Request, ctx: SlotContext): Promise<Response> {
  const id = await oneId(req);
  if (typeof id !== 'string') return id;
  const project = ctx.settings.project;
  if (project === null) return json(200, { state: 'withdrawn' });
  const result = await ctx.answers.withdraw(project, id, new Date(ctx.now()).toISOString());
  if (result === 'held' || result === 'withdrawn') return json(200, { state: result });
  return refuse(503, 'busy');
}

/**
 * POST /api/answers/now. Ends one answer's Undo wait: `released` if the answer is stored, `withdrawn` if the id can no
 * longer store one, `not-stored` if it still may. Anything else is busy.
 */
export async function postNow(req: Request, ctx: SlotContext): Promise<Response> {
  const id = await oneId(req);
  if (typeof id !== 'string') return id;
  const project = ctx.settings.project;
  if (project === null) return json(200, { state: 'withdrawn' });
  const result = await ctx.answers.release(project, id);
  if (result === 'released' || result === 'withdrawn' || result === 'not-stored') return json(200, { state: result });
  return refuse(503, 'busy');
}

/**
 * POST /api/answering/stop. Unsigned (R7): it can only end a session. 204 whether or not the id named one, so no
 * answer tells a caller which ids exist.
 */
export async function postStop(req: Request, ctx: SlotContext): Promise<Response> {
  const text = await readCapped(req, STOP_BODY_MAX);
  if (text === null) return tooLarge();
  const body = objectOf(text);
  if (body === null || hasKeyMaterial(body)) return bad();
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'session') return bad();
  const session = body.session;
  if (!isStr(session, ANSWER_ID_RE)) return bad();
  const project = ctx.settings.project;
  if (project !== null) await ctx.answers.endSession(project, session, new Date(ctx.now()).toISOString());
  return new Response(null, { status: 204 });
}

const HELD_IDS_MAX = 50;

/** POST /api/answers/held. The ids asked that the store holds, each re-verified, in the order asked. */
export async function postHeld(req: Request, ctx: SlotContext): Promise<Response> {
  const text = await readCapped(req, HELD_BODY_MAX);
  if (text === null) return tooLarge();
  const body = objectOf(text);
  if (body === null || hasKeyMaterial(body)) return bad();
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'ids') return bad();
  const ids: unknown = body.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > HELD_IDS_MAX) return bad();
  const asked: string[] = [];
  for (const id of ids as unknown[]) {
    if (!isStr(id, ANSWER_ID_RE)) return bad();
    asked.push(id);
  }
  const project = ctx.settings.project;
  if (project === null) return json(200, { held: [] });
  const held = await ctx.answers.held(project, asked);
  // A failed batch read leaves the answer unknown: 503 busy, never "not held"; the page asks again later.
  if (boundHeldBusy(ctx.answers)) return refuse(503, 'busy');
  return json(200, { held });
}

/**
 * A session as the Mac is given it. An off session carries its switch's assertion and signed `from`, and is null
 * without its switch.
 */
export function sessionWire(s: SessionRow, sw: SwitchRow | null): Record<string, unknown> | null {
  if (s.mode === 'off' && sw === null) return null;
  return {
    id: s.id,
    mode: s.mode,
    key: s.key,
    publicKey: s.publicKey,
    from: s.from,
    until: s.until,
    authenticatorData: sw === null ? s.authenticatorData : sw.authenticatorData,
    clientDataJSON: sw === null ? s.clientDataJSON : sw.clientDataJSON,
    signature: sw === null ? s.signature : sw.signature,
    deviceKey: sw === null ? null : s.deviceKey,
    deviceSignature: sw === null ? null : s.deviceSignature,
    switch: sw === null ? null : s.switch,
    switchFrom: sw === null ? null : sw.from,
  };
}

/**
 * GET /mac/answers. The kept answers not yet picked up, each re-verified by the store, and the sessions they name. An off
 * session carries its switch's assertion and signed `from`; one whose switch does not verify is left out with its answers.
 */
export async function getMacAnswers(_req: Request, ctx: SlotContext): Promise<Response> {
  const project = ctx.settings.project;
  if (project === null) return json(200, { answers: [], sessions: [] });
  const ready = await ctx.answers.ready(project, MAC_ANSWERS_PER_CALL);
  const sessions: Record<string, unknown>[] = [];
  const served = new Set<string>();
  for (const s of ready.sessions) {
    const sw = s.mode === 'off' && s.switch !== null ? await ctx.answers.switchOf(project, s.switch) : null;
    const wire = sessionWire(s, sw);
    if (wire === null) continue;
    sessions.push(wire);
    served.add(s.id);
  }
  const answers = ready.answers
    .filter((a) => served.has(a.session))
    .map((a) => ({ id: a.id, session: a.session, item: a.item, kind: a.kind, choice: a.choice, text: a.text, day: a.day, rev: a.rev, builtFrom: a.builtFrom, signature: a.signature }));
  // Every session served is named by an answer served.
  const named = new Set(answers.map((a) => a.session));
  return json(200, { answers, sessions: sessions.filter((s) => named.has(s.id as string)) });
}

const RECEIPT_KEYS = ['commit', 'id', 'reason', 'state'];
const RECEIPTS_MAX = 200;

/** POST /mac/answer-receipts. Exactly `{receipts}`, 1 to 200 of exactly `{id, state, commit, reason}`, each one of the three forms. */
export async function postMacReceipts(req: Request, ctx: SlotContext): Promise<Response> {
  const text = await readCapped(req, RECEIPTS_BODY_MAX);
  if (text === null) return tooLarge();
  const body = objectOf(text);
  if (body === null || hasKeyMaterial(body)) return bad();
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'receipts') return bad();
  const list: unknown = body.receipts;
  if (!Array.isArray(list) || list.length < 1 || list.length > RECEIPTS_MAX) return bad();
  const now = new Date(ctx.now()).toISOString();
  const receipts: ReceiptIn[] = [];
  for (const r of list as unknown[]) {
    if (typeof r !== 'object' || r === null || Array.isArray(r)) return bad();
    const o = r as Record<string, unknown>;
    const rk = Object.keys(o).sort();
    if (rk.length !== RECEIPT_KEYS.length || rk.some((k, i) => k !== RECEIPT_KEYS[i])) return bad();
    const row = receiptRowOf({ answer: o.id, state: o.state, commit: o.commit, reason: o.reason, at: now });
    if (row === null) return bad();
    receipts.push({ id: row.answer, state: row.state, commit: row.commit, reason: row.reason });
  }
  const project = ctx.settings.project;
  if (project === null) return json(200, { marked: 0 });
  return json(200, { marked: await ctx.answers.putReceipts(project, receipts, now) });
}

/** One of the owner's answers as `/api/state` gives it: no signature, certificate or assertion (R10). */
export type YourAnswer = {
  id: string;
  item: string;
  kind: AnswerRow['kind'];
  choice: AnswerRow['choice'];
  text: string;
  day: string;
  at: string;
  sessionFrom: string | null;
  receipt: { state: ReceiptRow['state']; commit: string | null; reason: string | null; at: string } | null;
};

/**
 * True when `yourAnswersOf` for the same store and project leaves out a row only because the re-verification budget
 * was spent this request, so the list is cut. False when `store` or `project` is null; never throws.
 */
export async function yourAnswersCutOf(store: AnswerStore | null, project: string | null): Promise<boolean> {
  if (store === null || project === null) return false;
  return boundYoursCut(store, project, YOURS_MAX);
}

/** The owner's answers, each re-verified by the store, newest first. Never throws; `[]` reads nothing when `store` or `project` is null. */
export async function yourAnswersOf(store: AnswerStore | null, project: string | null): Promise<YourAnswer[]> {
  if (store === null || project === null) return [];
  try {
    const rows = await store.yours(project, YOURS_MAX);
    // One session read per distinct session, never one per answer.
    const froms = new Map<string, string | null>();
    const out: YourAnswer[] = [];
    for (const r of rows) {
      if (!froms.has(r.session)) {
        const s = await store.sessionOf(project, r.session);
        froms.set(r.session, s === null ? null : s.from);
      }
      const c = r.receipt;
      out.push({
        id: r.id,
        item: r.item,
        kind: r.kind,
        choice: r.choice,
        text: r.text,
        day: r.day,
        at: r.at,
        sessionFrom: froms.get(r.session) ?? null,
        receipt: c === null ? null : { state: c.state, commit: c.commit, reason: c.reason, at: c.at },
      });
    }
    return out;
  } catch {
    return [];
  }
}
