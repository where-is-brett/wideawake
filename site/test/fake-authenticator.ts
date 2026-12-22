// Test helper only: a made-up passkey, held in memory. Never imported by code that ships.
import { base64urlEncode } from '../../format/contract.js';
import { formOf, rawToDer, signRaw } from '../../format/test-p256.ts';
import type { MadeUpKey, SignForm } from '../../format/test-p256.ts';

export type FakeOptions = {
  hostname: string;
  origin: string;
  key: MadeUpKey;
  userVerified?: boolean;
  userPresent?: boolean;
  crossOrigin?: boolean;
  topOrigin?: string;
  type?: string;
  signatureForm?: SignForm;
  /** A challenge put into the client data in place of the one asked for. */
  challengeOverride?: Uint8Array;
  withholdPublicKey?: boolean;
};
export type FakeCall = { method: 'create' | 'get'; sync: boolean };

let inClick = false;

/**
 * Runs a handler as a click on the target: calls made before the handler returns are recorded as sync.
 * The click bubbles, so a page that listens on an ancestor sees it. A listener that throws does not
 * throw out of `click`: it surfaces as an uncaught error, which fails the test run.
 */
export function click(target: EventTarget, handler: (ev: Event) => unknown): void {
  const listener = (ev: Event) => {
    handler(ev);
  };
  target.addEventListener('click', listener);
  inClick = true;
  try {
    target.dispatchEvent(new Event('click', { bubbles: true }));
  } finally {
    inClick = false;
    target.removeEventListener('click', listener);
  }
}

const bs = (b: Uint8Array) => b as BufferSource;
const utf8 = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', bs(b)));
const exact = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
type Source = ArrayBuffer | ArrayBufferView;
const bytesOf = (v: Source): Uint8Array => (v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength));

type GetOptions = { publicKey: { challenge: Source; rpId?: string } };
type CreateOptions = { publicKey: { challenge?: Source; rp?: { id?: string } } };

export function fakeCredentials(o: FakeOptions) {
  const calls: FakeCall[] = [];
  const rawId = crypto.getRandomValues(new Uint8Array(16));

  const clientData = (type: string, challenge: Uint8Array) => {
    const obj: Record<string, unknown> = {
      type: o.type ?? type,
      challenge: base64urlEncode(o.challengeOverride ?? challenge),
      origin: o.origin,
      crossOrigin: o.crossOrigin ?? false,
    };
    if (o.topOrigin !== undefined) obj.topOrigin = o.topOrigin;
    return utf8(JSON.stringify(obj));
  };
  const flags = (extra: number) => (o.userPresent === false ? 0 : 0x01) | (o.userVerified === false ? 0 : 0x04) | extra;
  const refuseOtherRp = (rpId: string | undefined) => {
    if (rpId !== undefined && rpId !== o.hostname) throw new DOMException('The relying party ID is not a registrable domain suffix of the origin', 'SecurityError');
  };

  async function get(opts: GetOptions) {
    calls.push({ method: 'get', sync: inClick });
    refuseOtherRp(opts.publicKey.rpId);
    const authData = cat(await sha256(utf8(opts.publicKey.rpId ?? o.hostname)), [flags(0)], [0, 0, 0, 0]);
    const json = clientData('webauthn.get', bytesOf(opts.publicKey.challenge));
    const message = cat(authData, await sha256(json));
    let der = rawToDer(await signRaw(o.key, message));
    if (o.signatureForm !== undefined) {
      let tries = 0;
      // WebCrypto's ECDSA is randomised: sign the same bytes again until the form is the asked one.
      while (!formOf(der, o.signatureForm)) {
        if (++tries >= 5000) throw new Error(`no signature of form ${o.signatureForm} in 5000 tries`);
        der = rawToDer(await signRaw(o.key, message));
      }
    }
    return {
      rawId: exact(rawId),
      response: { authenticatorData: exact(authData), clientDataJSON: exact(json), signature: exact(der), userHandle: null },
    };
  }

  async function create(opts: CreateOptions) {
    calls.push({ method: 'create', sync: inClick });
    refuseOtherRp(opts.publicKey.rp?.id);
    const x = o.key.raw65.subarray(1, 33);
    const y = o.key.raw65.subarray(33, 65);
    const cose = cat([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20], x, [0x22, 0x58, 0x20], y);
    const authData = cat(await sha256(utf8(o.hostname)), [flags(0x40)], [0, 0, 0, 0], new Uint8Array(16), [0, rawId.length], rawId, cose);
    // The one fixed shape: a map of fmt "none", attStmt {} and authData, in canonical key order.
    const attestation = cat([0xa3, 0x63], utf8('fmt'), [0x64], utf8('none'), [0x67], utf8('attStmt'), [0xa0], [0x68], utf8('authData'), [0x58, authData.length], authData);
    const json = clientData('webauthn.create', bytesOf(opts.publicKey.challenge ?? new Uint8Array(32)));
    const response: { attestationObject: ArrayBuffer; clientDataJSON: ArrayBuffer; getPublicKey?: () => ArrayBuffer } = { attestationObject: exact(attestation), clientDataJSON: exact(json) };
    if (o.withholdPublicKey !== true) response.getPublicKey = () => exact(o.key.spki);
    return { rawId: exact(rawId), response };
  }

  return { create, get, calls };
}
