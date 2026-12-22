// Loaded by the harness page only, before the app runs. Replaces the browser's passkeys with the
// made-up authenticator, so the page can be driven with no device. The key comes from the harness.

/** @param {string} s */
function fromBase64url(s) {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

/** @param {Uint8Array[]} parts */
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function loadKey() {
  const res = await fetch('/__harness/key', { cache: 'no-store' });
  if (!res.ok) throw new Error('harness key not available');
  /** @type {{ jwk: JsonWebKey, spki: string, hostname: string, origin: string }} */
  const body = await res.json();
  const jwk = body.jwk;
  const alg = { name: 'ECDSA', namedCurve: 'P-256' };
  const privateKey = await crypto.subtle.importKey('jwk', jwk, alg, true, ['sign']);
  const { d: _d, key_ops: _ops, ...pub } = jwk;
  const publicKey = await crypto.subtle.importKey('jwk', { ...pub, key_ops: ['verify'] }, alg, true, ['verify']);
  const raw65 = concat(Uint8Array.of(4), fromBase64url(String(jwk.x)), fromBase64url(String(jwk.y)));
  return { key: { privateKey, publicKey, raw65, spki: fromBase64url(body.spki) }, hostname: body.hostname, origin: body.origin };
}

// A variable, so type checking does not look for a file the page only finds at run time.
const AUTHENTICATOR = '/__harness/src/site/test/fake-authenticator.ts';

/** @type {Promise<any> | undefined} */
let made;
function authenticator() {
  made ??= (async () => {
    const [{ fakeCredentials }, { key, hostname, origin }] = await Promise.all([
      import(AUTHENTICATOR),
      loadKey(),
    ]);
    return fakeCredentials({ hostname, origin, key });
  })();
  return made;
}

const credentials = {
  /** @param {unknown} options */
  async get(options) {
    return (await authenticator()).get(options);
  },
  /** @param {unknown} options */
  async create(options) {
    return (await authenticator()).create(options);
  },
};

Object.defineProperty(navigator, 'credentials', { value: credentials, configurable: true });
