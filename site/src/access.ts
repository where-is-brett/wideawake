import { base64urlDecode } from '../../format/contract.js';
import type { Reader, Settings } from './settings.ts';

export type Caller = { kind: 'reader'; reader: Reader } | { kind: 'mac' } | { kind: 'none'; why: string };

export interface KeySource {
  keys(teamDomain: string, kid: string): Promise<JsonWebKey | null>;
}

const CACHE_MS = 10 * 60 * 1000;
const NBF_SKEW_S = 60;

interface Cached {
  at: number;
  byKid: Map<string, JsonWebKey>;
}

export function jwksKeySource(fetcher: typeof fetch, now: () => number): KeySource {
  const cache = new Map<string, Cached>();

  async function load(teamDomain: string): Promise<Cached> {
    const res = await fetcher(`https://${teamDomain}/cdn-cgi/access/certs`);
    if (!res.ok) throw new Error('key fetch failed');
    const body: unknown = await res.json();
    const list = isRecord(body) && Array.isArray(body.keys) ? body.keys : null;
    if (list === null) throw new Error('key fetch malformed');
    const byKid = new Map<string, JsonWebKey>();
    for (const k of list) {
      if (isRecord(k) && typeof k.kid === 'string') byKid.set(k.kid, k as JsonWebKey);
    }
    const entry = { at: now(), byKid };
    cache.set(teamDomain, entry);
    return entry;
  }

  return {
    async keys(teamDomain, kid) {
      let entry = cache.get(teamDomain);
      let fresh = false;
      if (entry === undefined || now() - entry.at >= CACHE_MS) {
        entry = await load(teamDomain);
        fresh = true;
      }
      const hit = entry.byKid.get(kid);
      if (hit !== undefined) return hit;
      if (!fresh) {
        entry = await load(teamDomain);
        return entry.byKid.get(kid) ?? null;
      }
      return null;
    },
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function decodeBase64Url(input: string): Uint8Array<ArrayBuffer> | null {
  if (input.length % 4 === 1) return null;
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of input) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return null;
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
      buffer &= (1 << bits) - 1;
    }
  }
  return Uint8Array.from(out);
}

function decodeJson(part: string): Record<string, unknown> | null {
  const bytes = decodeBase64Url(part);
  if (bytes === null) return null;
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function hasAud(aud: unknown, wanted: string): boolean {
  if (typeof aud === 'string') return aud === wanted;
  if (Array.isArray(aud)) return aud.some((a) => a === wanted);
  return false;
}

/** When the caller's token ends, in milliseconds; null where it says none. Nothing is verified: `identify` does that. */
export function accessExp(req: Request): number | null {
  const payload = (req.headers.get('Cf-Access-Jwt-Assertion') ?? '').split('.')[1];
  const bytes = payload === undefined ? null : base64urlDecode(payload);
  if (bytes === null) return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as { exp?: unknown };
    return typeof claims.exp === 'number' && Number.isFinite(claims.exp) ? claims.exp * 1000 : null;
  } catch {
    return null;
  }
}

const none = (why: string): Caller => ({ kind: 'none', why });

export async function identify(req: Request, s: Settings, keys: KeySource, now: () => number): Promise<Caller> {
  const core = s.core;
  if (core === null) return none('not set up');
  const token = req.headers.get('Cf-Access-Jwt-Assertion');
  if (token === null || token === '') return none('no token');

  const parts = token.split('.');
  if (parts.length !== 3) return none('malformed token');
  const [h, p, sg] = parts as [string, string, string];
  const header = decodeJson(h);
  if (header === null) return none('bad header');
  if (header.alg !== 'RS256') return none('bad alg');
  if (typeof header.kid !== 'string' || header.kid === '') return none('no kid');
  const signature = decodeBase64Url(sg);
  if (signature === null || signature.length === 0) return none('bad signature');

  let jwk: JsonWebKey | null;
  try {
    jwk = await keys.keys(core.teamDomain, header.kid);
  } catch {
    return none('keys unavailable');
  }
  if (jwk === null) return none('unknown kid');

  try {
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, new TextEncoder().encode(`${h}.${p}`));
    if (!ok) return none('signature mismatch');
  } catch {
    return none('signature error');
  }

  const claims = decodeJson(p);
  if (claims === null) return none('bad claims');
  const nowS = now() / 1000;
  if (claims.iss !== `https://${core.teamDomain}`) return none('wrong issuer');
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || !(claims.exp > nowS)) return none('expired');
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf) || claims.nbf > nowS + NBF_SKEW_S) {
      return none('not yet valid');
    }
  }

  if (hasAud(claims.aud, core.audSite)) {
    if (typeof claims.sub !== 'string' || claims.sub === '') return none('no subject');
    if (typeof claims.email !== 'string') return none('no email');
    const email = claims.email.toLowerCase();
    const reader = core.readers.find((r) => r.address === email);
    if (reader === undefined) return none('not a reader');
    return { kind: 'reader', reader };
  }

  if (s.mac !== null && hasAud(claims.aud, s.mac.audMac)) {
    if (claims.sub !== '') return none('mac subject');
    if (claims.email !== undefined) return none('mac has email');
    if (claims.common_name !== s.mac.keyId) return none('mac key id');
    return { kind: 'mac' };
  }

  return none('wrong audience');
}
