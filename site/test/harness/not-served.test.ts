import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeWorld } from './world.ts';

const SITE = new URL('../../', import.meta.url).pathname;

function files(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) files(p, out);
    else out.push(p);
  }
  return out;
}

describe('the made-up authenticator is not part of what ships', () => {
  it('no file under site/public or site/src names it', () => {
    const banned = ['fake-authenticator', 'fakeCredentials', '__harness', 'harness/'];
    for (const f of [...files(join(SITE, 'public')), ...files(join(SITE, 'src'))]) {
      const text = readFileSync(f, 'latin1');
      for (const b of banned) expect(text.includes(b), `${f} contains ${b}`).toBe(false);
    }
  });

  it('the Worker does not serve the harness paths', async () => {
    const world = await makeWorld({ answering: true });
    for (const p of ['/__harness/', '/__harness/key', '/__harness/passkey.js']) {
      const res = await world.handle(new Request(`http://127.0.0.1${p}`));
      expect(res.status, p).not.toBe(200);
      const text = await res.text();
      expect(text).not.toContain(world.key.privateJwk.d ?? 'no-d');
      expect(text).not.toContain('"jwk"');
    }
  });
});
