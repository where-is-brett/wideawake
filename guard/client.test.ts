import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { GUARD_PIN_DIR, guardInstalled, requestSignature, verifyLine } from './client.mjs';
import { P256_N, signBytes, testKeyPair } from './sign.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';

afterEach(cleanTmp);

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const pem = (k: ReturnType<typeof testKeyPair>) => k.publicKey.export({ type: 'spki', format: 'pem' }) as string;

function world() {
  const dir = makeTmp('client');
  const inbox = join(dir, 'inbox');
  const outbox = join(dir, 'outbox');
  mkdirSync(inbox);
  mkdirSync(outbox);
  const bundlePath = join(dir, 'x.bundle');
  writeFileSync(bundlePath, 'bundle-bytes');
  const keys = testKeyPair();
  const args = { inbox, outbox, pubPem: pem(keys), project: 'acme-shop', old: OLD, new: NEW, bundlePath, timeoutMs: 400, pollMs: 10 };
  return { dir, inbox, outbox, keys, args };
}

const put = (outbox: string, name: string, key: ReturnType<typeof testKeyPair>['privateKey'], line: unknown[]) =>
  writeFileSync(join(outbox, name), JSON.stringify({ line, sig: signBytes(key, line) }));
const signedLine = (seq = 3, old = OLD, nw = NEW, project = 'acme-shop') => ['guard-signed', project, seq, old, nw];
const refusedLine = (reason: string, old = OLD, nw = NEW, project = 'acme-shop') => ['guard-refused', project, old, nw, reason];

describe('guardInstalled', () => {
  test('the pin folder path is under /Library/Wideawake', () => {
    expect(GUARD_PIN_DIR('acme-shop')).toBe('/Library/Wideawake/acme-shop/pins');
  });
  test('is false on a missing folder, true on a present one', () => {
    const dir = makeTmp('client-pins');
    expect(guardInstalled(join(dir, 'nope'))).toBe(false);
    expect(guardInstalled(dir)).toBe(true);
  });
  test('throws on EACCES', () => {
    const dir = makeTmp('client-pins');
    mkdirSync(join(dir, 'locked', 'pins'), { recursive: true });
    chmodSync(join(dir, 'locked'), 0o000);
    try {
      expect(() => guardInstalled(join(dir, 'locked', 'pins'))).toThrow();
    } finally {
      chmodSync(join(dir, 'locked'), 0o755);
    }
  });
});

describe('verifyLine', () => {
  test('accepts what signBytes makes, rejects a flipped bit and a high-S twin', () => {
    const k = testKeyPair();
    const line = signedLine();
    const sig = signBytes(k.privateKey, line);
    expect(verifyLine(pem(k), { line, sig })).toBe(true);
    const raw = Buffer.from(sig, 'base64url');
    const flipped = Buffer.from(raw);
    flipped[5] = flipped[5]! ^ 1;
    expect(verifyLine(pem(k), { line, sig: flipped.toString('base64url') })).toBe(false);
    const s = BigInt('0x' + raw.subarray(32).toString('hex'));
    const twin = Buffer.concat([raw.subarray(0, 32), Buffer.from((P256_N - s).toString(16).padStart(64, '0'), 'hex')]);
    expect(verifyLine(pem(k), { line, sig: twin.toString('base64url') })).toBe(false);
    expect(verifyLine(pem(k), { line: signedLine(4), sig })).toBe(false);
    expect(verifyLine(pem(testKeyPair()), { line, sig })).toBe(false);
    expect(verifyLine(pem(k), null)).toBe(false);
    expect(verifyLine('not a key', { line, sig })).toBe(false);
  });
});

describe('requestSignature', () => {
  test('writes the bundle and the request into the inbox, and leaves no dot file', async () => {
    const w = world();
    await requestSignature({ ...w.args, timeoutMs: 50 });
    expect(readdirSync(w.inbox).sort()).toEqual([`${NEW}.bundle`, `${NEW}.json`]);
    expect(readFileSync(join(w.inbox, `${NEW}.bundle`), 'utf8')).toBe('bundle-bytes');
    expect(JSON.parse(readFileSync(join(w.inbox, `${NEW}.json`), 'utf8'))).toEqual({ kind: 'landing', old: OLD, new: NEW });
  });

  test('resolves ok on a valid signature file', async () => {
    const w = world();
    const p = requestSignature({ ...w.args, timeoutMs: 5000 });
    setTimeout(() => put(w.outbox, `signed-${NEW}.json`, w.keys.privateKey, signedLine(7)), 40);
    expect(await p).toEqual({ ok: true, seq: 7 });
  });

  test('prefers the signature when both files stand', async () => {
    const w = world();
    put(w.outbox, `refused-${NEW}.json`, w.keys.privateKey, refusedLine('io'));
    put(w.outbox, `signed-${NEW}.json`, w.keys.privateKey, signedLine(2));
    expect(await requestSignature(w.args)).toEqual({ ok: true, seq: 2 });
  });

  test('resolves the reason on a refusal file', async () => {
    const w = world();
    const p = requestSignature({ ...w.args, timeoutMs: 5000 });
    setTimeout(() => put(w.outbox, `refused-${NEW}.json`, w.keys.privateKey, refusedLine('not-head')), 40);
    expect(await p).toEqual({ ok: false, reason: 'not-head' });
  });

  test('ignores a refusal standing from before the request, but takes a fresh one', async () => {
    const w = world();
    put(w.outbox, `refused-${NEW}.json`, w.keys.privateKey, refusedLine('io'));
    const p = requestSignature({ ...w.args, timeoutMs: 5000 });
    setTimeout(() => put(w.outbox, `refused-${NEW}.json`, w.keys.privateKey, refusedLine('bad-bundle')), 60);
    expect(await p).toEqual({ ok: false, reason: 'bad-bundle' });
  });

  test('times out when nothing comes', async () => {
    const w = world();
    expect(await requestSignature({ ...w.args, timeoutMs: 80 })).toEqual({ ok: false, reason: 'timeout' });
  });

  test('refuses a signature file signed by another key', async () => {
    const w = world();
    put(w.outbox, `signed-${NEW}.json`, testKeyPair().privateKey, signedLine());
    expect(await requestSignature({ ...w.args, timeoutMs: 80 })).toEqual({ ok: false, reason: 'timeout' });
  });

  test('keeps waiting on a file for another project, another old or another new, and on a refusal of another old', async () => {
    const w = world();
    put(w.outbox, `signed-${NEW}.json`, w.keys.privateKey, signedLine(1, OLD, NEW, 'other-shop'));
    put(w.outbox, `refused-${NEW}.json`, w.keys.privateKey, refusedLine('not-head', 'c'.repeat(40)));
    expect(await requestSignature({ ...w.args, timeoutMs: 80 })).toEqual({ ok: false, reason: 'timeout' });
    put(w.outbox, `signed-${NEW}.json`, w.keys.privateKey, signedLine(1, 'c'.repeat(40), NEW));
    expect(await requestSignature({ ...w.args, timeoutMs: 80 })).toEqual({ ok: false, reason: 'timeout' });
    put(w.outbox, `signed-${NEW}.json`, w.keys.privateKey, signedLine(1, OLD, 'c'.repeat(40)));
    expect(await requestSignature({ ...w.args, timeoutMs: 80 })).toEqual({ ok: false, reason: 'timeout' });
  });

  test('keeps waiting on a file that is not JSON', async () => {
    const w = world();
    writeFileSync(join(w.outbox, `signed-${NEW}.json`), 'not json');
    expect(await requestSignature({ ...w.args, timeoutMs: 80 })).toEqual({ ok: false, reason: 'timeout' });
  });

  test('refuses names that are not commit ids without touching the inbox', async () => {
    const w = world();
    expect(await requestSignature({ ...w.args, new: '../x' })).toEqual({ ok: false, reason: 'bad-request' });
    expect(readdirSync(w.inbox)).toEqual([]);
  });
});
