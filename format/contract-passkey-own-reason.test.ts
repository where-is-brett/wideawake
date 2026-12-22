import { base64urlEncode, verifyPasskeyOver } from './contract.js';
import { webcryptoSha256, webcryptoVerifyDer } from '../site/src/passkey.ts';
import { fakeCredentials } from '../site/test/fake-authenticator.ts';
import { madeUpKey } from './test-p256.ts';

const HOST = 'dash.example.test';
const ORIGIN = 'https://dash.example.test';
const CH = Uint8Array.from({ length: 32 }, (_, i) => i);
const b64 = (b: ArrayBuffer | Uint8Array) => base64urlEncode(new Uint8Array(b));

describe('verifyPasskeyOver', () => {
  test('an inherited reason refuses nothing', async () => {
    const key = await madeUpKey();
    const cred = await fakeCredentials({ hostname: HOST, origin: ORIGIN, key }).get({ publicKey: { challenge: CH, rpId: HOST } });
    const a = { authenticatorData: b64(cred.response.authenticatorData), clientDataJSON: b64(cred.response.clientDataJSON), signature: b64(cred.response.signature) };
    const proto = Object.prototype as unknown as Record<string, unknown>;
    try {
      proto.reason = 'polluted';
      const got = await verifyPasskeyOver(a, { hostname: HOST, challenge: CH, spki: key.spki }, { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer });
      expect(got).toEqual({ ok: true });
    } finally {
      delete proto.reason;
    }
  });
});
