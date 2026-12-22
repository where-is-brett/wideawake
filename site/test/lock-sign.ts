// Test helper only: a signed request's init, made with a made-up session key.
import { LOCK_HEADER, base64urlEncode, requestMessage } from '../../format/contract.js';
import { signRaw } from '../../format/test-p256.ts';
import type { MadeUpKey } from '../../format/test-p256.ts';

const bytesOf = (body: string | Uint8Array | undefined): Uint8Array =>
  body === undefined ? new Uint8Array(0) : typeof body === 'string' ? new TextEncoder().encode(body) : body;

/** Base64url SHA-256 of the bytes, or `-` for none. */
export async function bodyHashOf(body?: string | Uint8Array): Promise<string> {
  const bytes = bytesOf(body);
  if (bytes.length === 0) return '-';
  return base64urlEncode(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)));
}

/** The header's value for a request; `url` is a path with its query, or a whole URL. */
export async function lockHeader(key: MadeUpKey, session: string, method: string, url: string, body?: string | Uint8Array, t: number | string = Date.now()): Promise<string> {
  const u = new URL(url, 'https://signer.example.test');
  const time = String(t);
  const message = requestMessage(session, time, method, u.pathname + u.search, await bodyHashOf(body));
  const sig = base64urlEncode(await signRaw(key, new TextEncoder().encode(message)));
  return `${session}.${time}.${sig}`;
}

/** A request's init: its method, its body if any, and the signed header. */
export async function signedInit(key: MadeUpKey, session: string, method: string, url: string, body?: string | Uint8Array, t?: number | string): Promise<RequestInit> {
  const init: RequestInit = { method, headers: { [LOCK_HEADER]: await lockHeader(key, session, method, url, body, t) } };
  if (body !== undefined) init.body = body as BodyInit;
  return init;
}
