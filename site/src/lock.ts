import {
  LOCK_BODY_MAX,
  LOCK_HEADER,
  LOCK_HEADER_RE,
  REQUEST_SKEW_MS,
  base64urlEncode,
  isOpenRoute,
  requestMessage,
  verifyRawSignature,
} from '../../format/contract.js';
import type { Sha256, VerifyRaw } from '../../format/contract.js';
import type { Caller } from './access.ts';
import type { AnswerStore, Reverify, SignatureBudget } from './answers-store.ts';
import { sessionVerdict } from './session-check.ts';
import type { Settings } from './settings.ts';

/** The answering helpers of one request, as routes.ts builds them. */
export interface Answering {
  store: AnswerStore;
  keys: Reverify;
  modeStore: () => AnswerStore;
}

export interface LockState {
  answering: 'on' | 'off-at-site';
  mode: 'on' | 'off';
  offOffered: boolean;
  switchFrom: string | null;
  switchAt: string | null;
  project: string | null;
  rpId: string | null;
  registration: boolean;
  trustedKey: { fingerprint: string; from: string } | null;
}

export interface LockDeps {
  now: () => number;
  verifyRaw: VerifyRaw;
  sha256: Sha256;
  /** The request's signature budget, shared with its reverifiers; absent, the request verify is unbounded. */
  budget?: SignatureBudget;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const locked = (reason: 'none' | 'ended' | 'expired'): Response => json(401, { refused: 'locked', reason });

/** The body's raw bytes from a copy of the request, read in chunks up to the cap; null past the cap. */
async function cappedBody(req: Request): Promise<Uint8Array | null> {
  const body = req.clone().body;
  if (body === null) return new Uint8Array(0);
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LOCK_BODY_MAX) {
      // Not awaited: a tee's branch settles its cancel only once the other branch is cancelled too.
      reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/**
 * The lock in front of a reader's /api route. Null lets the route run; otherwise the refusal.
 *
 * Order note: the session is read with `sessionVerdict` first (its guard and row are the gate's two queries), and
 * the request signature is verified after it, under that row's key. No verdict is ever answered before a good
 * signature: on a failed verdict the row is read again only for its key, and `ended`/`expired` is given only if the
 * signature verifies; otherwise `none`. So the session's chain is checked before the request's signature, and a row
 * whose chain no longer holds, or that never started, answers `none`.
 */
export async function lockGate(
  req: Request,
  url: URL,
  caller: Extract<Caller, { kind: 'reader' }>,
  s: Settings,
  ans: Answering | null,
  deps: LockDeps,
  openPath: string = url.pathname,
  signedPath: string = url.pathname + url.search,
): Promise<Response | null> {
  if (!caller.reader.owner) return json(403, { refused: 'owner-only' });
  if (isOpenRoute(req.method, openPath)) return null;
  if (ans === null || s.answers === null || s.project === null) return locked('none');
  const project = s.project;

  const m = LOCK_HEADER_RE.exec(req.headers.get(LOCK_HEADER) ?? '');
  if (m === null) return locked('none');
  const [, session, t, sig] = m as unknown as [string, string, string, string];
  const time = Number(t);
  const now = deps.now();
  if (!Number.isSafeInteger(time) || Math.abs(time - now) > REQUEST_SKEW_MS) return locked('none');

  const bytes = await cappedBody(req);
  if (bytes === null) return json(413, { error: 'too-large' });
  const bodyHash = bytes.length === 0 ? '-' : base64urlEncode(await deps.sha256(bytes));
  const message = requestMessage(session, t, req.method, signedPath, bodyHash);
  // The request verify is one signature of the request's budget; one that does not fit gives `none`, never a verdict.
  const signedBy = async (publicKey: string | null): Promise<boolean> =>
    publicKey !== null && (deps.budget?.take(1) ?? true) && (await verifyRawSignature(publicKey, sig, message, deps.verifyRaw));

  const store = ans.modeStore();
  const verdict = await sessionVerdict(store, s, project, session, now);
  if (verdict.ok) return (await signedBy(verdict.row.publicKey)) ? null : locked('none');
  const row = (await store.sessionOf(project, session)) ?? (await store.begunSession(project, session));
  if (row === null || !(await signedBy(row.publicKey))) return locked('none');
  return locked(verdict.reason);
}

/** The body of GET /api/lock. With answering off at the site: the fixed values, and nothing read. */
export async function lockState(s: Settings, ans: Answering | null): Promise<LockState> {
  const rpId = s.registration || s.answers !== null ? s.siteHost : null;
  if (s.answers === null) {
    return { answering: 'off-at-site', mode: 'on', offOffered: false, switchFrom: null, switchAt: null, project: s.project, rpId, registration: s.registration, trustedKey: null };
  }
  let mode: 'on' | 'off' = 'on';
  let switchFrom: string | null = null;
  let switchAt: string | null = null;
  if (ans !== null && s.checkOff && s.project !== null) {
    const cur = await ans.modeStore().currentMode(s.project);
    mode = cur.mode === 'off' ? 'off' : 'on';
    switchFrom = cur.switch?.from ?? null;
    switchAt = cur.switch?.usedAt ?? null;
  }
  return {
    answering: 'on',
    mode,
    offOffered: s.checkOff,
    switchFrom,
    switchAt,
    project: s.project,
    rpId,
    registration: s.registration,
    trustedKey: { fingerprint: s.answers.key.fingerprint, from: s.answers.key.from },
  };
}
