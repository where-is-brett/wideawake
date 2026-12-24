// The desk's calls to the project's own site. Nothing of an answer's text, and nothing of the token, goes into a log
// line or an error: a fixed word and the status.
import { fetchedOf } from './checked.ts';
import type { Sent, SitePort } from './desk-ports.ts';
import { Fixed } from './fixed.ts';
import type { After, Token } from './token.ts';

export interface SiteParts {
  /** Where the site's routes for the Mac stand: `https://<host>/mac`, or with `/p/<project>` after it. */
  base: string;
  token: Token;
  fetch: typeof fetch;
  after: After;
  log(line: string): void;
}

export interface SiteClient extends SitePort {
  /** Ends every call under way; no further request is made. */
  close(): void;
}

const LIMIT_MS = 60_000;
const WAITING_MAX = 4 * 1024 * 1024;
const BODY_MAX = 64 * 1024;

const NO_ANSWER = 'the site gave no answer';
const UNREAD = 'the answer of the site could not be read';

/** The address as it is used, or an error that does not repeat it. */
export function siteAddress(base: string): string {
  const url = URL.canParse(base) ? new URL(base) : null;
  if (url === null || url.protocol !== 'https:' || url.username !== '' || url.password !== '' || /[?#]/.test(base)) {
    throw new Fixed('the site address is not a plain https address');
  }
  return base.replace(/\/+$/, '');
}

/** `text`: the body, where it was asked for and came whole within the size. */
interface Got { status: number; text: string | null }

const refusesToken = (res: Response): boolean => res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect';

function parsed(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const field = (body: unknown, key: string): unknown => (typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined);
const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.every((id) => typeof id === 'string');

async function bodyOf(res: Response, max: number, signal: AbortSignal): Promise<string | null> {
  // A status whose body is read always has one.
  const reader = res.body!.getReader();
  const cancel = (): void => void reader.cancel().catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks).toString('utf8');
      size += value.byteLength;
      if (size > max) {
        cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
}

export function siteClient(p: SiteParts): SiteClient {
  const base = siteAddress(p.base);
  const underWay = new Set<AbortController>();
  let closed = false;
  let refused = false;

  async function request(path: string, sent: unknown, max: number, signal: AbortSignal): Promise<Got & { refuses: boolean }> {
    const pair = await p.token.get();
    if (pair === null || signal.aborted) throw new Error();
    const headers: Record<string, string> = { 'CF-Access-Client-Id': pair.id, 'CF-Access-Client-Secret': pair.secret };
    if (sent !== undefined) headers['Content-Type'] = 'application/json';
    const res = await p.fetch(base + path, {
      method: sent === undefined ? 'GET' : 'POST',
      headers,
      body: sent === undefined ? undefined : JSON.stringify(sent),
      // Following one would carry the token elsewhere, and take a page there for a yes.
      redirect: 'manual',
      signal,
    });
    const refuses = refusesToken(res);
    if (res.status === 200 || res.status === 201 || res.status === 422) return { status: res.status, refuses, text: await bodyOf(res, max, signal) };
    void res.body?.cancel().catch(() => {});
    return { status: res.status, refuses, text: null };
  }

  /** One call, the token's reading and the body's included, ends within the limit. It throws where there is no answer. */
  async function call(path: string, sent?: unknown, max: number = BODY_MAX): Promise<Got> {
    if (closed) throw new Error(NO_ANSWER);
    const end = new AbortController();
    underWay.add(end);
    const stop = p.after(LIMIT_MS, () => end.abort());
    // A `fetch` that does not heed its signal is not waited for either.
    const over = new Promise<never>((_, reject) => end.signal.addEventListener('abort', () => reject(new Error())));
    let got: Got & { refuses: boolean };
    try {
      got = await Promise.race([request(path, sent, max, end.signal), over]);
    } catch {
      // Not the error itself: it may hold what was sent.
      throw new Error(NO_ANSWER);
    } finally {
      stop();
      underWay.delete(end);
    }
    if (got.refuses) {
      p.token.refused();
      // 403 is also what the site says where its routes for the Mac are off.
      const why = got.status === 403 ? ', or its routes for the Mac are off' : '';
      if (!refused) p.log(`the site did not take the token${why}: status ${got.status}`);
    }
    refused = got.refuses;
    return got;
  }

  /** The body of a call that asks for something. */
  async function asked(path: string, sent?: unknown, max?: number): Promise<unknown> {
    const got = await call(path, sent, max);
    if (got.status !== 200) throw new Error(`the site answered ${got.status}`);
    const body = parsed(got.text);
    if (body === undefined) throw new Error(UNREAD);
    return body;
  }

  async function send(path: string, sent: unknown, yes: (body: unknown) => boolean): Promise<Sent> {
    let got: Got;
    try {
      got = await call(path, sent);
    } catch {
      return 'later';
    }
    if (got.status === 200 || got.status === 201) return yes(parsed(got.text)) ? 'taken' : 'later';
    if (got.status === 409) return 'refused';
    // 422 with `guard` is a write that failed at the site. A body that did not come whole may have said so.
    if (got.status === 422) return got.text === null || field(parsed(got.text), 'error') === 'guard' ? 'later' : 'refused';
    return 'later';
  }

  return {
    async waiting() {
      const read = fetchedOf(await asked('/live/waiting', undefined, WAITING_MAX));
      if (read === null) throw new Error(UNREAD);
      return read;
    },
    async read(ids) {
      const body = await asked('/live/read', { messages: ids });
      const [read, stopped] = [field(body, 'read'), field(body, 'stopped')];
      if (!isIds(read) || !isIds(stopped)) throw new Error(UNREAD);
      return { read, stopped };
    },
    reply: (r) => send('/live/replies', r, (body) => field(body, 'id') === r.id),
    stopped: (messages, reason) => send('/live/stopped', { messages, reason }, (body) => Number.isSafeInteger(field(body, 'marked'))),
    close() {
      closed = true;
      for (const end of underWay) end.abort();
    },
  };
}
