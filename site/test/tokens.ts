export const TEAM = 'example-team.cloudflareaccess.com';
export const AUD_SITE = '3f9a1c07d2b84e65a0c13b7e9d4f2a68b5c0e1d7f3a94b26c8d05e71a2f3b49c';
export const AUD_MAC = '7b2e4d90c1a35f68e9d07a3b14c6f825d0e3a9b7c4f16d28e5a0b3c97d4f1e62';
export const KEY_ID = '0123456789abcdef0123456789abcdef.access';

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}
function text(value: unknown): string {
  return b64url(new TextEncoder().encode(JSON.stringify(value)));
}

export async function makeTeam(): Promise<{
  jwks: { keys: JsonWebKey[] };
  sign(claims: object, opts?: { kid?: string; alg?: string }): Promise<string>;
}> {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const jwks = { keys: [{ ...pub, kid: KEY_ID, alg: 'RS256', use: 'sig' } as JsonWebKey] };
  return {
    jwks,
    async sign(claims, opts = {}) {
      const alg = opts.alg ?? 'RS256';
      const head = text({ alg, kid: opts.kid ?? KEY_ID, typ: 'JWT' });
      const input = `${head}.${text(claims)}`;
      if (alg === 'none') return `${input}.`;
      if (alg !== 'RS256') return `${input}.${b64url(new Uint8Array(32).fill(7))}`;
      const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(input));
      return `${input}.${b64url(new Uint8Array(sig))}`;
    },
  };
}
