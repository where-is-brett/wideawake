import { ID_RE, MAX_DISPLAY_BYTES } from '../../format/display.ts';
import { screenText } from '../../format/screen.ts';
import { prepareDisplayWrite } from '../../format/store-sql.ts';
import { accessExp, identify } from './access.ts';
import type { Caller, KeySource } from './access.ts';
import { notSetUp, withHeaders } from './headers.ts';
import { webcryptoSha256 } from './passkey.ts';
import { holdUntil, wakeOf } from './pulse.ts';
import type { Which } from './pulse.ts';
import { YOURS_MAX, signatureBudget } from './answers-store.ts';
import type { AnswerStore, Reverify, SignatureBudget, Trust } from './answers-store.ts';
import { slot as registerSlot } from './slots/register.ts';
import { slot as cardSlot } from './slots/card.ts';
import { slot as sessionSlot } from './slots/session.ts';
import { slot as holdSlot } from './slots/hold.ts';
import { slot as answersSlot } from './slots/answers.ts';
import { slot as switchSlot } from './slots/switch.ts';
import { slot as waitSlot } from './slots/wait.ts';
import { slot as heavySlot } from './slots/heavy.ts';
import { slot as liveSlot } from './slots/live.ts';
import { chatItemsOf } from './chat-items.ts';
import type { HeavyStore } from './heavy-store.ts';
import type { LiveStore } from './live-store.ts';
import { boundYoursPast, storeFor, unboundStores } from './bound.ts';
import { readSiteForm, unknownView, viewOf } from './projects.ts';
import type { SiteForm } from './projects.ts';
import type { Stores } from './bound.ts';
import { heavyKey } from '../../heavy/proof.js';
import { yourAnswersCutOf, yourAnswersOf } from './answer-routes.ts';
import type { RouteSlot, SlotContext, SlotRoute } from './slots/types.ts';
import { LOCK_HEADER, LOCK_HEADER_RE, base64urlDecode } from '../../format/contract.js';
import { logFailure } from './room-port.ts';
import type { RoomPort } from './room-port.ts';
import { lockGate, lockState } from './lock.ts';
import { sessionVerdict } from './session-check.ts';
import type { Settings } from './settings.ts';
import { LEAD_AUTHOR } from './store.ts';
import type { D1Like, Store } from './store.ts';
import type { ReverifyCache } from './answers-store.ts';
import type { Sha256, VerifyDer, VerifyRaw } from '../../format/contract.js';

function withoutPlan<T extends object>(display: T): T {
  const { plan: _plan, ...rest } = display as T & { plan?: unknown };
  return rest as T;
}

export interface Deps {
  store: Store;
  keys: KeySource;
  now: () => number;
  newId: () => string;
  assets: { fetch(req: Request): Promise<Response> };
  answering?: AnswerDeps;
  /** The heavy store, over the same database; without it HEAVY counts as off. */
  heavy?: HeavyStore;
  /** The live chat's store, over the same database. */
  live?: LiveStore;
  /** The room of a project's open lines; without it there are none. */
  rooms?: (project: string) => RoomPort;
  /** The same database the handler's stores use; the pulse counters are bumped through it. */
  db?: D1Like;
  slots?: readonly RouteSlot[];
  unlockedForTests?: true;
  /** Waits `ms`; the held `/mac/waiting` sleeps through it. Defaults to a timer. */
  sleep?(ms: number): Promise<void>;
  /** How many database queries this request has made so far. Defaults to none counted. */
  queries?(): number;
}

const HOLD_MAX_S = 45;
const CHECK_MS = 2000;
const MAC_QUERY_CAP = 40;
const PULSE_CHECKS_MAX = 23;
const PULSE_QUERY_CAP = 25;
// The lock's end-of-hold check at its dearest (an off session: schema guard, row, mode guard, switch, its switch); the hold keeps it back.
const END_CHECK_QUERIES = 5;
const READY_SLACK_MS = 1000;
// What the final step needs in hand: the seq re-read and today's waiting body.
const FINAL_STEP_QUERIES = 8;
const HOLD_HEADER_RE = /^\d+$/;
const SINCE_RE = /^\d{1,12}$/;

// Whole seconds a hold asks for, at most HOLD_MAX_S; null when the text is missing, not digits, or under 1.
function holdSecondsOf(text: string | null): number | null {
  if (text === null || !HOLD_HEADER_RE.test(text) || Number(text) < 1) return null;
  return Math.min(Number(text), HOLD_MAX_S);
}

export type AnswerDeps = { db: D1Like; cache: ReverifyCache; sha256: Sha256; verifyDer: VerifyDer; verifyRaw: VerifyRaw; newId: () => string };

const SLOTS: readonly RouteSlot[] = [registerSlot, cardSlot, sessionSlot, holdSlot, answersSlot, switchSlot, waitSlot, heavySlot, liveSlot];
Object.freeze(SLOTS);

export function slotRoutes(): readonly RouteSlot[] {
  return SLOTS;
}

// The routes whose 204 ended a session, or every session. The room does not know which session opened a phone's line.
const ENDS_SESSIONS = ['/api/answering/stop', '/api/answering/switch'];

/** A route answered here rather than by a slot. `name` keys the handler inside makeHandler; dispatch looks a request up in this table. */
export interface InlineRoute { list: 'reader' | 'mac'; method: string; path: RegExp; name: string }

// In the order the checks run. A pattern never carries `g` or `y`.
export const INLINE_ROUTES: readonly InlineRoute[] = Object.freeze([
  { list: 'reader', method: 'GET', path: /^\/robots\.txt$/, name: 'robots' },
  { list: 'reader', method: 'GET', path: /^\/api\/pulse$/, name: 'pulse' },
  { list: 'reader', method: 'GET', path: /^\/api\/lock$/, name: 'lock' },
  { list: 'reader', method: 'GET', path: /^\/api\/state$/, name: 'state' },
  { list: 'reader', method: 'POST', path: /^\/api\/visit$/, name: 'visit' },
  { list: 'reader', method: 'PUT', path: /^\/api\/holds\/([^/]+)$/, name: 'holdPut' },
  { list: 'reader', method: 'DELETE', path: /^\/api\/holds\/([^/]+)$/, name: 'holdDelete' },
  { list: 'reader', method: 'POST', path: /^\/api\/chat\/([^/]+)$/, name: 'chat' },
  { list: 'mac', method: 'GET', path: /^\/mac\/waiting$/, name: 'macWaiting' },
  { list: 'mac', method: 'GET', path: /^\/mac\/messages$/, name: 'macMessages' },
  { list: 'mac', method: 'POST', path: /^\/mac\/receipts$/, name: 'macReceipts' },
  { list: 'mac', method: 'PUT', path: /^\/mac\/display$/, name: 'macDisplay' },
  { list: 'mac', method: 'POST', path: /^\/mac\/replies$/, name: 'macReplies' },
  { list: 'mac', method: 'POST', path: /^\/mac\/settle$/, name: 'macSettle' },
]);

function inlineRouteOf(list: 'reader' | 'mac', method: string, path: string): { name: string; match: RegExpExecArray } | null {
  for (const row of INLINE_ROUTES) {
    if (row.list !== list || row.method !== method) continue;
    const match = row.path.exec(path);
    if (match !== null) return { name: row.name, match };
  }
  return null;
}

// Against the raw path, never decoded. A percent sign in the project id is no match; in the rest it passes byte for byte,
// as the single form passes it, and the routes decode what they decode.
const PAGE_RE = /^\/p\/([a-z0-9-]{1,20})\/$/;
const PREFIXED_RE = /^\/(api|mac)\/p\/([a-z0-9-]{1,20})(\/[^?#]*)$/;

const robotsText = (): Response => new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

// Whether a path is the list page's own, however it is spelled: as written first, then decoded. A decode that throws is
// not decoded to anything, so a path that matched as written stays blocked.
function isListPath(path: string): boolean {
  if (path === '/list' || path.startsWith('/list/')) return true;
  let p: string;
  try {
    p = decodeURIComponent(path);
  } catch {
    return false;
  }
  return p === '/list' || p.startsWith('/list/');
}

// The checks of a request that is not a GET: it comes from the site's own origin, and a body is JSON. Null when it passes.
function originAndType(req: Request, url: URL): Response | null {
  if (req.headers.get('Origin') !== url.origin) return json(403, { refused: 'origin' });
  const type = req.headers.get('Content-Type');
  if (req.body !== null && !(type !== null && /^application\/json\s*(;|$)/i.test(type))) return json(403, { refused: 'type' });
  return null;
}

const CHAT_MAX = 2000;
const REPLY_MAX = 4000;
const RECEIPTS_MAX = 200;
const RECEIPT_ID_MAX = 100;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
const empty = (status: number): Response => new Response(null, { status });
const bad = (message = 'Bad request'): Response => json(400, { error: message });
const notFound = (): Response => json(404, { error: 'Not found' });
const forbidden = (): Response =>
  new Response('Forbidden', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

type Body = Record<string, unknown>;

async function readBody(req: Request): Promise<Body | null> {
  let value: unknown;
  try {
    value = JSON.parse(await req.text());
  } catch {
    return null;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Body) : null;
}

// Trimmed text of 1 to max characters, or null.
function textOf(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  return t.length >= 1 && t.length <= max ? t : null;
}

function itemOf(raw: string): string | null {
  let id: string;
  try {
    id = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return ID_RE.test(id) ? id : null;
}

const OFF_MODE: { mode: 'on' | 'off'; switchFrom: string | null; switchAt: string | null } = Object.freeze({ mode: 'on', switchFrom: null, switchAt: null });
const wholeCount = (n: unknown): number => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0);

export function makeHandler(deps: Deps): (req: Request, env: Record<string, unknown>) => Promise<Response> {
  const { keys, now, newId, assets } = deps;
  const slots = deps.slots ?? SLOTS;
  const iso = (): string => new Date(now()).toISOString();
  // One bump after a write that succeeded; never throws. Skipped when the stores carry no database.
  const bumpOf = (stores: Stores, project: string, which: Which): Promise<void> => stores.pulse.bump(project, which);

  async function project(
    s: Settings,
    stores: Stores,
  ): Promise<{ id: string; liveItems: Set<string>; decided: Set<string>; chatItems: Set<string>; reworked: Set<string>; replacing: Set<string> } | null> {
    if (s.project === null) return null;
    const cur = await stores.store.display(s.project);
    if (cur === null) return null;
    const liveItems = new Set(cur.display.items.map((i) => i.id));
    const decided = new Set(cur.display.decided.map((d) => d.id));
    const reworkedAll = cur.display.reworked ?? [];
    return {
      id: cur.display.project.id,
      liveItems,
      decided,
      chatItems: chatItemsOf(cur.display),
      reworked: new Set(reworkedAll.map((r) => r.id)),
      replacing: new Set(cur.display.items.filter((i) => i.replaces !== undefined).map((i) => i.id)),
    };
  }

  // The answering helpers of one request, only while registration or answers is on. The trust is the settings' own key, and only while answers is on.
  // The same objects the stores hand out; the narrower project types are widened once here, for the slots and helpers typed on the whole store.
  type Ans = { store: AnswerStore; keys: Reverify; modeStore: () => AnswerStore } | null;
  function answeringOf(s: Settings, stores: Stores, budget: SignatureBudget): Ans {
    if (deps.answering === undefined || (!s.registration && s.answers === null)) return null;
    let trust: Trust | null = null;
    if (s.answers !== null && s.siteHost !== null && s.project !== null) {
      const spki = base64urlDecode(s.answers.key.spki);
      // A day zone that is refused leaves no trust, so no chain verifies; the routes that need a day say why (500).
      if (spki !== null && s.dayTimeZone !== null) trust = { spki, fingerprint: s.answers.key.fingerprint, hostname: s.siteHost, project: s.project, zone: s.dayTimeZone };
    }
    return stores.answering(trust, budget) as Ans;
  }

  // The heavy store while HEAVY is on and answering is on; null otherwise.
  const heavyOf = (s: Settings, stores: Stores): HeavyStore | null => (s.heavy && s.answers !== null ? (stores.heavy as HeavyStore | null) : null);
  // Whether this request asks for the heavy count: heavy on, and both of the courier's headers.
  const heavyAsked = (req: Request, s: Settings, stores: Stores): boolean =>
    req.headers.get('Wideawake-Courier') === '2' && req.headers.get('Wideawake-Heavy') === '1' && heavyOf(s, stores) !== null;

  // The first route of the slots' list for this method and path, in slot order and list order. A pattern with `g` or `y` never matches.
  function slotRouteOf(list: 'reader' | 'mac', req: Request, path: string): SlotRoute | null {
    const method = req.method;
    for (const slot of slots) {
      for (const route of slot[list]) {
        const rx = route.path;
        if (!(rx instanceof RegExp) || rx.flags.includes('g') || rx.flags.includes('y')) continue;
        if (route.method === method && rx.test(path)) return route;
      }
    }
    return null;
  }

  // Null where the site has no room or cannot reach it: the lines then answer `no-room`, and nothing else changes.
  function roomFor(stores: Stores, project: string | null): RoomPort | null {
    if (project === null) return null;
    try {
      return stores.room(project);
    } catch (error) {
      logFailure(error);
      return null;
    }
  }

  // The gates of a slot route, all before its `handle`: the caller (403), then the route's setting (404); only then is the context built.
  async function runSlot(route: SlotRoute, req: Request, s: Settings, ans: Ans, stores: Stores, callerOk: boolean): Promise<Response> {
    if (!callerOk) return forbidden();
    const setting = route.setting;
    const on =
      setting === 'ANSWERS' ? s.answers !== null
      : setting === 'REGISTRATION' ? s.registration
      : setting === 'CHECK_OFF' ? s.checkOff && s.answers !== null
      : false;
    const a = deps.answering;
    if (!on || a === undefined || ans === null) return notFound();
    if (route.sendNow === true && s.sendNow !== true) return notFound();
    const live = route.live === true && s.live === true ? stores.live : null;
    if (route.live === true && live === null) return notFound();
    const projectId = s.project;
    const ctx: SlotContext = { settings: s, store: stores.store as Store, answers: ans.store, now, newId: a.newId, keys: ans.keys };
    const res = await route.handle(req, ctx, heavyOf(s, stores), live === null ? null : { store: live, room: roomFor(stores, projectId) });
    if (s.live === true && res.status === 204 && ENDS_SESSIONS.some((ends) => route.path.test(ends))) await roomFor(stores, projectId)?.endPhones();
    const bumps = route.bumps;
    if (bumps !== undefined && projectId !== null) {
      let which: Which | null = null;
      if (typeof bumps === 'function') {
        try {
          which = await bumps(res);
        } catch {
          which = null;
        }
      } else if (res.status === 201 || res.status === 204) {
        which = bumps;
      }
      if (which !== null) await bumpOf(stores, projectId, which);
    }
    return res;
  }

  // Today's waiting body.
  async function waitingBody(req: Request, s: Settings, ans: Ans, stores: Stores): Promise<Record<string, number>> {
    const p = await project(s, stores);
    const messages = p === null ? 0 : (await stores.store.waitingMessages(p.id)).length;
    if (req.headers.get('Wideawake-Courier') !== '2') return { messages };
    const id = s.project;
    const answers = ans !== null && s.answers !== null && id !== null ? wholeCount(await ans.store.countReady(id)) : 0;
    const pending = ans !== null && s.registration && id !== null ? await ans.store.pendingKey(id) : null;
    const body: Record<string, number> = { messages, answers, pendingKey: pending !== null ? 1 : 0 };
    const heavy = heavyOf(s, stores);
    if (heavy !== null && id !== null && heavyAsked(req, s, stores)) body.heavy = wholeCount(await heavy.heavyCount(id));
    return body;
  }

  const sleep = deps.sleep ?? ((ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)));
  const queries = deps.queries ?? ((): number => 0);

  // GET /mac/waiting: today's answer, held while the Mac's counter is unchanged when `Wideawake-Hold` asks for it.
  async function waiting(req: Request, s: Settings, ans: Ans, stores: Stores): Promise<Response> {
    const id = s.project;
    if (deps.db === undefined || id === null) return json(200, await waitingBody(req, s, ans, stores));
    const wake = req.headers.get('Wideawake-Wake');
    if (wake !== null) await stores.pulse.markSeen(id, iso(), wakeOf(wake));
    const holdS = holdSecondsOf(req.headers.get('Wideawake-Hold'));
    if (holdS === null) return json(200, await waitingBody(req, s, ans, stores));
    const sinceText = req.headers.get('Wideawake-Since');
    const since = sinceText !== null && SINCE_RE.test(sinceText) ? Number(sinceText) : null;

    const first = await stores.pulse.readSeq(id, 'mac');
    if (!first.ok) return json(200, await waitingBody(req, s, ans, stores));
    const ready = ans !== null && s.answers !== null ? await ans.store.readyState(id) : { n: 0, nextAt: null };
    const heavy = heavyOf(s, stores);
    const heavyEdge = heavy !== null && heavyAsked(req, s, stores) ? await heavy.nextHeavyEdge(id) : null;
    if (since === null || since !== first.seq) return json(200, { ...(await waitingBody(req, s, ans, stores)), seq: first.seq });

    let deadlineMs = holdS * 1000;
    // The earlier of the answers' next edge and, when heavy is asked, the next heavy hold's end wins.
    for (const edge of [ready.nextAt, heavyEdge]) {
      if (edge === null) continue;
      const at = Date.parse(edge);
      if (Number.isFinite(at)) deadlineMs = Math.min(deadlineMs, Math.max(0, at + READY_SLACK_MS - now()));
    }
    const outcome = await holdUntil({
      deadlineMs,
      checkMs: CHECK_MS,
      maxChecks: PULSE_CHECKS_MAX,
      now,
      sleep,
      check: async () => {
        const r = await stores.pulse.readSeq(id, 'mac');
        if (!r.ok) return 'error';
        return r.seq !== first.seq ? 'changed' : 'same';
      },
      budget: () => queries() < MAC_QUERY_CAP - FINAL_STEP_QUERIES,
    });
    if (outcome === 'error') return json(200, await waitingBody(req, s, ans, stores));
    const last = await stores.pulse.readSeq(id, 'mac');
    const body = await waitingBody(req, s, ans, stores);
    return json(200, last.ok ? { ...body, seq: last.seq } : body);
  }

  type MacCall = { req: Request; path: string; s: Settings; ans: Ans; stores: Stores; match: RegExpExecArray };
  const MAC_HANDLERS: Record<string, (c: MacCall) => Promise<Response>> = {
    macWaiting: ({ req, s, ans, stores }) => waiting(req, s, ans, stores),
    macMessages: async ({ s, stores }) => {
      const p = await project(s, stores);
      return json(200, { messages: p === null ? [] : await stores.store.waitingMessages(p.id) });
    },
    macReceipts: async ({ req, s, stores }) => {
        const body = await readBody(req);
        const ids = body?.ids;
        if (!Array.isArray(ids) || ids.length > RECEIPTS_MAX) return bad();
        if (!ids.every((i) => typeof i === 'string' && i.length >= 1 && i.length <= RECEIPT_ID_MAX)) return bad();
        const p = await project(s, stores);
        const marked = p === null ? 0 : await stores.store.markPickedUp(p.id, ids as string[], iso());
        if (p !== null && wholeCount(marked) >= 1) await bumpOf(stores, p.id, 'page');
        return json(200, { marked });
    },
    macDisplay: async ({ req, s, stores }) => {
        const length = Number(req.headers.get('Content-Length'));
        if (Number.isFinite(length) && length > MAX_DISPLAY_BYTES) return json(413, { error: 'display is too large' });
        const at = iso();
        const prepared = await prepareDisplayWrite(await req.text(), at);
        if (!prepared.ok) {
          return json(prepared.status, prepared.findings === undefined
            ? { error: prepared.error }
            : { error: prepared.error, findings: prepared.findings });
        }
        if (prepared.display.project.id !== s.project) return json(409, { error: 'display is for another project' });
        // Heavy entries: kept only while HEAVY is on, each key as the site computes it. A display the site cannot take is refused whole.
        const sent = prepared.display.heavy ?? [];
        const heavy = heavyOf(s, stores);
        if (sent.length > 0 && heavy === null) return json(422, { error: 'heavy-off' });
        for (const e of sent) {
          if (e.key !== (await heavyKey(e.project, e.action, e.params, webcryptoSha256))) return json(422, { error: 'heavy-key' });
        }
        if (heavy !== null && (sent.length > 0 || (await stores.pulse.heavyHolds()))) {
          if ((await heavy.putItems(prepared.display.project.id, sent, at)) !== 'ok') return json(422, { error: 'guard' });
        }
        await stores.store.replaceDisplay(prepared, at);
        await bumpOf(stores, prepared.display.project.id, 'page');
        return empty(204);
    },
    macReplies: async ({ req, s, stores }) => {
        const body = await readBody(req);
        if (body === null || typeof body.item !== 'string') return bad();
        const text = textOf(body.text, REPLY_MAX);
        if (text === null) return bad();
        const item = itemOf(body.item);
        if (item === null) return bad();
        const p = await project(s, stores);
        if (p === null || !p.chatItems.has(item)) return notFound();
        if (screenText(text) !== null) return json(422, { error: 'text holds an email address or phone number' });
        const id = newId();
        await stores.store.addMessage({ project: p.id, item, from: LEAD_AUTHOR, text }, id, iso());
        await bumpOf(stores, p.id, 'page');
        return json(201, { id });
    },
    macSettle: async ({ req, s, stores }) => {
        const body = await readBody(req);
        if (body === null || typeof body.item !== 'string') return bad();
        const item = itemOf(body.item);
        if (item === null) return bad();
        const p = await project(s, stores);
        if (p !== null && (p.reworked.has(item) || p.replacing.has(item))) return json(409, { error: 'kept' });
        if (p === null || !(p.liveItems.has(item) || p.decided.has(item))) return notFound();
        await stores.store.settle(p.id, item, iso());
        await bumpOf(stores, p.id, 'page');
        return empty(204);
    },
  };

  async function macRoute(req: Request, path: string, s: Settings, ans: Ans, stores: Stores): Promise<Response> {
    const row = inlineRouteOf('mac', req.method, path);
    const handler = row === null ? undefined : MAC_HANDLERS[row.name];
    if (row !== null && handler !== undefined) return handler({ req, path, s, ans, stores, match: row.match });
    if (!path.startsWith('/mac/')) return notFound();
    const route = slotRouteOf('mac', req, path);
    return route === null ? notFound() : runSlot(route, req, s, ans, stores, true);
  }

  // The one place that asks whether the reader's session is still open at the end of a hold. The token was verified at the
  // start of the request, so only its expiry is read again: no key fetch, no database.
  function accessTokenStillValid(req: Request): boolean {
    const ends = accessExp(req);
    return ends !== null && ends > now();
  }

  // GET /api/pulse?since=<digits>&hold=<1..>: the page's counter, held while it is unchanged.
  // With the lock on, the session the request was signed under must still be open: the verdict is the gate's own, and its
  // refusal the one the gate gives at the start of a request. The header was verified at the start; only the row is read again.
  // `gated` is whether the lock gate ran on this request.
  async function lockRefusalAtEnd(req: Request, s: Settings, ans: Ans, gated: boolean): Promise<Response | null> {
    if (!gated) return null;
    const refuse = (reason: 'none' | 'ended' | 'expired'): Response => json(401, { refused: 'locked', reason });
    const m = LOCK_HEADER_RE.exec(req.headers.get(LOCK_HEADER) ?? '');
    if (m === null || ans === null || s.answers === null || s.project === null) return refuse('none');
    const verdict = await sessionVerdict(ans.modeStore(), s, s.project, m[1] as string, now());
    return verdict.ok ? null : refuse(verdict.reason);
  }

  async function pulseRoute(req: Request, s: Settings, ans: Ans, stores: Stores, gated: boolean): Promise<Response> {
    const q = new URL(req.url).searchParams;
    const holdS = holdSecondsOf(q.get('hold'));
    const sinceText = q.get('since');
    if (holdS === null) return bad();
    if (sinceText !== null && !SINCE_RE.test(sinceText)) return bad();
    const id = s.project;
    if (deps.db === undefined || id === null) return json(200, { seq: 0 });
    const unavailable = (): Response => json(503, { error: 'Unavailable' });

    const first = await stores.pulse.readSeq(id, 'page');
    if (!first.ok) return first.missing ? json(200, { seq: 0 }) : unavailable();
    if (sinceText === null || Number(sinceText) !== first.seq) return json(200, { seq: first.seq });

    let failure: 'missing' | 'other' | null = null;
    const outcome = await holdUntil({
      deadlineMs: holdS * 1000,
      checkMs: CHECK_MS,
      maxChecks: PULSE_CHECKS_MAX,
      now,
      sleep,
      check: async () => {
        const r = await stores.pulse.readSeq(id, 'page');
        if (!r.ok) {
          failure = r.missing ? 'missing' : 'other';
          return 'error';
        }
        return r.seq !== first.seq ? 'changed' : 'same';
      },
      budget: () => queries() < PULSE_QUERY_CAP - 1 - (gated ? END_CHECK_QUERIES : 0),
    });
    if (outcome === 'error') return failure === 'missing' ? json(200, { seq: 0 }) : unavailable();
    if (!accessTokenStillValid(req)) return forbidden();
    const refused = await lockRefusalAtEnd(req, s, ans, gated);
    if (refused !== null) return refused;
    const last = await stores.pulse.readSeq(id, 'page');
    if (!last.ok) return last.missing ? json(200, { seq: 0 }) : unavailable();
    return json(200, { seq: last.seq });
  }

  type ReaderCall = { req: Request; path: string; reader: Extract<Caller, { kind: 'reader' }>['reader']; s: Settings; ans: Ans; stores: Stores; gated: boolean; match: RegExpExecArray };
  const READER_HANDLERS: Record<string, (c: ReaderCall) => Promise<Response>> = {
    robots: async () => robotsText(),
    pulse: ({ req, s, ans, stores, gated }) => pulseRoute(req, s, ans, stores, gated),
    lock: async ({ s, ans }) => json(200, await lockState(s, ans)),
    state: async ({ reader, s, ans, stores }) => {
        const store = stores.store;
        // Answering's mode comes first, through a reverifier of its own, so nothing else this request re-verifies can spend its budget.
        const mode = reader.owner ? await modeOf(s, ans) : OFF_MODE;
        const cur = s.project === null ? null : await store.display(s.project);
        const p = cur === null ? null : cur.display.project.id;
        const live = reader.owner ? await liveOf(s, ans) : [];
        // The principal's Undo wait is its own read; 60 is the default and is left out of the state.
        const wait = reader.owner && s.answers !== null && ans !== null && s.project !== null ? ((await ans.store.currentWait(s.project)) ?? 60) : 60;
        return json(200, {
          me: { label: reader.label, owner: reader.owner },
          chat: s.chat,
          // While PLAN is off the state's display carries no plan block, whatever was pushed.
          display: cur === null ? null : s.plan === true ? cur.display : withoutPlan(cur.display),
          receivedAt: cur === null ? null : cur.receivedAt,
          holds: p === null ? [] : await store.holds(p),
          previousVisit: p === null ? null : await store.lastVisit(reader.label, p),
          chats: s.chat && p !== null ? await store.chats(p) : {},
          registration: reader.owner && s.registration,
          rpId: reader.owner && (s.registration || s.answers !== null) ? s.siteHost : null,
          mac: deps.db === undefined || s.project === null ? null : await stores.pulse.macSeen(s.project),
          liveAnswers: live,
          answering:
            reader.owner && s.answers !== null
              ? { mode: mode.mode, switchFrom: mode.switchFrom, switchAt: mode.switchAt, offOffered: s.checkOff, trustedKey: { fingerprint: s.answers.key.fingerprint, from: s.answers.key.from }, ...(wait === 60 ? {} : { undoWait: wait }) }
              : null,
          // Display-only (held-at-site): liveAnswers reads the unfiltered rows.
          yourAnswers: reader.owner && s.answers !== null ? await shownAnswers(s, ans, wait) : [],
          yourAnswersCut: reader.owner && s.answers !== null ? await yourAnswersCutOf(ans?.store ?? null, s.project) : false,
          // Present only while LIVE is on.
          ...(reader.owner && s.live === true ? { live: true } : {}),
          // Present only while SEND_NOW is on and the store can let an answer go.
          ...(reader.owner && s.sendNow === true && ans !== null && s.project !== null && (await ans.store.canRelease(s.project)) ? { sendNow: true } : {}),
          // Present only while HEAVY is on. The pause is dormant: its time is the constant null, never read.
          ...(reader.owner && s.project !== null && heavyOf(s, stores) !== null
            ? { heavy: { items: await heavyOf(s, stores)!.liveItems(s.project), records: await heavyOf(s, stores)!.records(s.project), pausedSince: null } }
            : {}),
        });
    },
    visit: async ({ reader, s, stores }) => {
      const p = await project(s, stores);
      if (p !== null) await stores.store.visit(reader.label, p.id, iso());
      return empty(204);
    },
    holdPut: (c) => holdRoute(c),
    holdDelete: (c) => holdRoute(c),
    chat: async ({ req, reader, s, stores, match }) => {
      if (!reader.owner) return forbidden();
      if (!s.chat) return notFound();
      const item = itemOf(match[1]!);
      if (item === null) return bad();
      const body = await readBody(req);
      if (body === null) return bad();
      const text = textOf(body.text, CHAT_MAX);
      if (text === null) return bad();
      const p = await project(s, stores);
      if (p === null || !p.chatItems.has(item)) return notFound();
      if (screenText(text) !== null) return json(422, { error: 'text holds an email address or phone number' });
      const id = newId();
      await stores.store.addMessage({ project: p.id, item, from: reader.label, text }, id, iso());
      await bumpOf(stores, p.id, 'both');
      return json(201, { id });
    },
  };

  async function holdRoute({ req, reader, s, stores, match }: ReaderCall): Promise<Response> {
    if (!reader.owner) return forbidden();
    if (!s.chat) return notFound();
    const item = itemOf(match[1]!);
    if (item === null) return bad();
    const p = await project(s, stores);
    const known = req.method === 'PUT' ? p?.liveItems.has(item) : p?.liveItems.has(item) || p?.decided.has(item);
    if (p === null || !known) return notFound();
    if (req.method === 'PUT') await stores.store.setHold(p.id, item, iso());
    else await stores.store.liftHold(p.id, item);
    await bumpOf(stores, p.id, 'page');
    return empty(204);
  }

  async function readerRoute(req: Request, path: string, caller: Extract<Caller, { kind: 'reader' }>, s: Settings, ans: Ans, stores: Stores, gated: boolean): Promise<Response> {
    const { reader } = caller;
    const row = inlineRouteOf('reader', req.method, path);
    const handler = row === null ? undefined : READER_HANDLERS[row.name];
    if (row !== null && handler !== undefined) return handler({ req, path, reader, s, ans, stores, gated, match: row.match });
    if (path.startsWith('/api/')) {
      const route = slotRouteOf('reader', req, path);
      if (route !== null) return runSlot(route, req, s, ans, stores, reader.owner);
      return notFound();
    }
    if (req.method !== 'GET') return notFound();
    // The list page belongs to the list form alone.
    if (isListPath(path)) return notFound();
    return assets.fetch(req);
  }

  async function modeOf(s: Settings, ans: Ans): Promise<{ mode: 'on' | 'off'; switchFrom: string | null; switchAt: string | null }> {
    if (ans === null || s.answers === null || !s.checkOff || s.project === null) return OFF_MODE;
    const m = await ans.modeStore().currentMode(s.project);
    return { mode: m.mode === 'off' ? 'off' : 'on', switchFrom: m.switch?.from ?? null, switchAt: m.switch?.usedAt ?? null };
  }

  async function liveOf(s: Settings, ans: Ans): Promise<{ item: string; at: string }[]> {
    if (ans === null || s.answers === null || s.project === null) return [];
    const rows = await ans.store.yours(s.project, YOURS_MAX);
    const seen = new Set<string>();
    const out: { item: string; at: string }[] = [];
    for (const r of rows) {
      if (r.receipt !== null && r.receipt.state === 'not-recorded') continue;
      if (seen.has(r.item)) continue;
      seen.add(r.item);
      out.push({ item: r.item, at: r.at });
    }
    for (const r of await boundYoursPast(ans.store, s.project, YOURS_MAX)) {
      if (r.notRecorded || seen.has(r.item)) continue;
      seen.add(r.item);
      out.push({ item: r.item, at: r.at });
    }
    return out;
  }

  // The answers "Your answers" lists: those whose wait is over (by the clock, or the Mac has them) and those let go,
  // asked only where one is not over.
  async function shownAnswers(s: Settings, ans: Ans, waitS: number): ReturnType<typeof yourAnswersOf> {
    const all = await yourAnswersOf(ans?.store ?? null, s.project);
    const over = (y: (typeof all)[number]): boolean => y.receipt !== null || Date.parse(y.at) <= now() - waitS * 1000;
    if (ans === null || s.project === null || all.every(over)) return all;
    const letGo = await ans.store.releasedOf(s.project, all.filter((y) => !over(y)).map((y) => y.id));
    return all.filter((y) => over(y) || letGo.has(y.id));
  }

  // With no answering deps, every answering setting counts as off.
  const withoutAnswering = (checked: Settings): Settings => {
    if (deps.answering !== undefined) return checked;
    const { live: _live, sendNow: _sendNow, ...rest } = checked;
    return { ...rest, registration: false, answers: null, checkOff: false };
  };

  async function handle(req: Request, env: Record<string, unknown>): Promise<Response> {
    const form = await readSiteForm(env, webcryptoSha256);
    if (form.form === 'off') return notSetUp();
    const url = new URL(req.url);
    if (form.form === 'list') return listRoute(req, url, form);
    const settings = withoutAnswering(form.settings);
    if (settings.core === null) return notSetUp();
    const caller = await identify(req, settings, keys, now);
    return serve(req, url, url.pathname, url.pathname + url.search, settings, caller, unboundStores(deps));
  }

  // The list form: every route is under a project's prefix, and the caller is read against that project's own settings.
  async function listRoute(req: Request, url: URL, form: Extract<SiteForm, { form: 'list' }>): Promise<Response> {
    const path = url.pathname;
    if (path === '/api/projects' && req.method === 'GET') {
      const caller = await identify(req, withoutAnswering(unknownView(form)), keys, now);
      if (caller.kind !== 'reader' || !caller.reader.owner) return forbidden();
      const label = caller.reader.label;
      return json(200, { projects: form.entries.filter((e) => e.readers.includes(label)).map((e) => e.id) });
    }
    const m = PREFIXED_RE.exec(path);
    if (m === null) {
      if (/^\/(api|mac)(\/|$)/.test(path)) return notFound();
      // Not a project's route: signed in and checked as the single form does, with no store opened.
      // A project's page takes the step of its own API: the caller is read against that project's view, once.
      const page = req.method === 'GET' ? PAGE_RE.exec(path) : null;
      if (page !== null) {
        const id = page[1]!;
        const known = viewOf(form, id);
        const caller = await identify(req, withoutAnswering(known ?? unknownView(form)), keys, now);
        const entry = form.entries.find((e) => e.id === id);
        if (known === null || entry === undefined || caller.kind !== 'reader' || !entry.readers.includes(caller.reader.label)) return forbidden();
        return assets.fetch(new Request(new URL('/', url), { method: 'GET', headers: req.headers }));
      }
      const caller = await identify(req, withoutAnswering(unknownView(form)), keys, now);
      if (caller.kind !== 'reader') return forbidden();
      if (req.method !== 'GET') return originAndType(req, url) ?? notFound();
      // As readerRoute does: the table's reader rows (robots.txt) first, then the assets. No store is opened.
      const row = inlineRouteOf('reader', req.method, path);
      if (row !== null && row.name === 'robots') return robotsText();
      if (path === '/') return assets.fetch(new Request(new URL('/list/', url), { method: 'GET', headers: req.headers }));
      return assets.fetch(req);
    }
    const [, kind, id, tail] = m as unknown as [string, 'api' | 'mac', string, string];
    const known = viewOf(form, id);
    const view = withoutAnswering(known ?? unknownView(form));
    const caller = await identify(req, view, keys, now);
    const entry = form.entries.find((e) => e.id === id);
    const allowed =
      known !== null &&
      entry !== undefined &&
      ((kind === 'mac' && caller.kind === 'mac' && view.mac !== null) ||
        (kind === 'api' && caller.kind === 'reader' && entry.readers.includes(caller.reader.label)));
    if (!allowed) return forbidden();
    return serve(req, url, `/${kind}${tail}`, url.pathname + url.search, view, caller, storeFor(id, deps));
  }

  async function serve(req: Request, url: URL, path: string, signedPath: string, settings: Settings, caller: Caller, stores: Stores): Promise<Response> {
    const budget = signatureBudget();
    const ans = answeringOf(settings, stores, budget);

    if (path === '/mac' || path.startsWith('/mac/')) {
      if (caller.kind !== 'mac' || settings.mac === null) return forbidden();
      return macRoute(req, path, settings, ans, stores);
    }

    if (caller.kind !== 'reader') return forbidden();
    if (req.method !== 'GET') {
      const refused = originAndType(req, url);
      if (refused !== null) return refused;
    }
    // A browser cannot put the lock's header on a WebSocket, so the phone's line proves the lock by its ticket.
    const byTicket = settings.live === true && req.method === 'GET' && path === '/api/live';
    const gated = path.startsWith('/api/') && !byTicket && deps.unlockedForTests !== true;
    if (gated) {
      const a = deps.answering;
      const lockDeps = { now, verifyRaw: a?.verifyRaw ?? (async () => false), sha256: a?.sha256 ?? webcryptoSha256, budget };
      const r = await lockGate(req, url, caller, settings, ans, lockDeps, path, signedPath);
      if (r !== null) return r;
    }
    return readerRoute(req, path, caller, settings, ans, stores, gated);
  }

  return async (req, env) => {
    try {
      return withHeaders(await handle(req, env));
    } catch (error) {
      console.error('request failed', error instanceof Error ? error.name : 'unknown');
      return withHeaders(json(500, { error: 'Something went wrong' }));
    }
  };
}
