import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadPins } from './pins.ts';
import { cleanTmp, makeTmp } from './test-tmp.ts';

let root: string;
let dir: string;
const me = process.getuid!();
const good = () => ({
  project: 'acme-shop',
  repo: '/srv/acme-shop',
  repoDev: 16777232,
  repoIno: 1001,
  gitDev: 16777232,
  gitIno: 1002,
  inbox: '/var/guard/acme-shop/inbox',
  inboxDev: 16777232,
  inboxIno: 1003,
  outbox: '/var/guard/acme-shop/outbox',
  work: '/var/guard/acme-shop/work',
  target: { url: 'https://example.invalid/acme-shop.git', mainRef: 'refs/heads/main', ledgerRef: 'refs/heads/guard/ledger', appId: '123', installationId: '456' },
  configBaseline: ['[core]', '\trepositoryformatversion = 0'],
});
const pem = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({ type: 'spki', format: 'pem' }) as string;
const put = (pins: unknown = good(), key: string = pem()) => {
  writeFileSync(join(dir, 'pins.json'), JSON.stringify(pins));
  writeFileSync(join(dir, 'guard-pub.pem'), key);
};
const lax = { strict: false };

beforeEach(() => {
  root = realpathSync(makeTmp('pins'));
  dir = join(root, 'pins');
  mkdirSync(dir);
});
afterEach(() => {
  if (existsSync(dir)) chmodSync(dir, 0o755);
  cleanTmp();
});

describe('loadPins', () => {
  it('loads a complete pins folder in test mode', () => {
    put();
    const p = loadPins(dir, lax);
    expect(p.project).toBe('acme-shop');
    expect(p.repoIno).toBe(1001);
    expect(p.target.mainRef).toBe('refs/heads/main');
    expect(p.configBaseline).toEqual(['[core]', '\trepositoryformatversion = 0']);
    expect(p.guardPub.type).toBe('public');
  });

  it('refuses a pins file missing a field', () => {
    for (const k of Object.keys(good())) {
      const g = good() as Record<string, unknown>;
      delete g[k];
      put(g);
      expect(() => loadPins(dir, lax), k).toThrow(/missing field/);
    }
    const g = good();
    delete (g.target as Record<string, unknown>).appId;
    put(g);
    expect(() => loadPins(dir, lax)).toThrow(/missing field appId/);
  });

  it('refuses an unknown field, a wrong type, a wrong ref and a bad baseline', () => {
    put({ ...good(), extra: 1 });
    expect(() => loadPins(dir, lax)).toThrow(/unknown field/);
    put({ ...good(), repoDev: '1' });
    expect(() => loadPins(dir, lax)).toThrow(/repoDev/);
    put({ ...good(), target: { ...good().target, mainRef: 'refs/heads/other' } });
    expect(() => loadPins(dir, lax)).toThrow(/mainRef/);
    put({ ...good(), configBaseline: [1] });
    expect(() => loadPins(dir, lax)).toThrow(/configBaseline/);
  });

  it('refuses relative paths, a bad project name, non-digit ids', () => {
    for (const k of ['repo', 'inbox', 'outbox', 'work']) {
      put({ ...good(), [k]: 'relative/path' });
      expect(() => loadPins(dir, lax), k).toThrow(new RegExp(`${k} must be an absolute path`));
    }
    put({ ...good(), project: 'Acme Shop' });
    expect(() => loadPins(dir, lax)).toThrow(/project is not a valid/);
    put({ ...good(), target: { ...good().target, appId: '12a' } });
    expect(() => loadPins(dir, lax)).toThrow(/appId must be digits/);
    put({ ...good(), target: { ...good().target, installationId: '' } });
    expect(() => loadPins(dir, lax)).toThrow(/installationId/);
  });

  it('refuses a url with a username, password, query or fragment', () => {
    for (const u of ['https://user@example.invalid/x.git', 'https://user:pw@example.invalid/x.git', 'https://example.invalid/x.git?a=b', 'https://example.invalid/x.git#f', 'https://example.invalid/x.git?']) {
      put({ ...good(), target: { ...good().target, url: u } });
      expect(() => loadPins(dir, lax), u).toThrow(/username|query|fragment/);
    }
  });

  it('accepts only https urls, and file urls only when not strict', () => {
    put({ ...good(), target: { ...good().target, url: 'http://example.invalid/x.git' } });
    expect(() => loadPins(dir, lax)).toThrow(/must be https/);
    put({ ...good(), target: { ...good().target, url: 'file:///tmp/x.git' } });
    expect(loadPins(dir, lax).target.url).toBe('file:///tmp/x.git');
    chmodSync(join(dir, 'pins.json'), 0o444);
    chmodSync(join(dir, 'guard-pub.pem'), 0o444);
    chmodSync(dir, 0o555);
    expect(() => loadPins(dir, { strict: true, rootUid: me })).toThrow(/must be https/);
  });

  it('refuses a key that is not a P-256 public key', () => {
    put(good(), 'not a key');
    expect(() => loadPins(dir, lax)).toThrow(/exactly one PUBLIC KEY block/);
    put(good(), generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey.export({ type: 'spki', format: 'pem' }) as string);
    expect(() => loadPins(dir, lax)).toThrow(/P-256/);
  });

  it('refuses a private key in either PEM form, and two blocks', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    put(good(), privateKey.export({ type: 'pkcs8', format: 'pem' }) as string);
    expect(() => loadPins(dir, lax)).toThrow(/exactly one PUBLIC KEY block/);
    put(good(), privateKey.export({ type: 'sec1', format: 'pem' }) as string);
    expect(() => loadPins(dir, lax)).toThrow(/exactly one PUBLIC KEY block/);
    const one = publicKey.export({ type: 'spki', format: 'pem' }) as string;
    put(good(), one + one);
    expect(() => loadPins(dir, lax)).toThrow(/exactly one PUBLIC KEY block/);
  });

  describe('strict mode', () => {
    const lock = (pinsMode: number, dirMode: number) => {
      chmodSync(join(dir, 'pins.json'), pinsMode);
      chmodSync(join(dir, 'guard-pub.pem'), 0o444);
      chmodSync(dir, dirMode);
    };

    it('refuses a pins.json that is mode 644', () => {
      put();
      lock(0o644, 0o555);
      expect(() => loadPins(dir, { strict: true, rootUid: me })).toThrow(/pins\.json must be mode 444/);
    });

    it('refuses a guard-pub.pem that is mode 644', () => {
      put();
      lock(0o444, 0o555);
      chmodSync(join(dir, 'guard-pub.pem'), 0o644);
      expect(() => loadPins(dir, { strict: true, rootUid: me })).toThrow(/guard-pub\.pem must be mode 444/);
    });

    it('refuses a folder that is not mode 555', () => {
      put();
      lock(0o444, 0o755);
      expect(() => loadPins(dir, { strict: true, rootUid: me })).toThrow(/must be mode 555/);
    });

    it('refuses files not owned by root', () => {
      put();
      lock(0o444, 0o555);
      expect(() => loadPins(dir, { strict: true, rootUid: me + 1 })).toThrow(/not owned by root/);
    });

    it('loads when the owner and the modes are right', () => {
      put();
      lock(0o444, 0o555);
      expect(loadPins(dir, { strict: true, rootUid: me }).project).toBe('acme-shop');
    });
  });

  describe('the pinned public keys', () => {
    const fpOf = (k: { export: (o: { type: 'spki'; format: 'der' }) => Buffer }) => k.export({ type: 'spki', format: 'der' }).toString('hex');
    const pemFp = (p: string) => fpOf(createPublicKey(p));

    it('returns the install key alone when no other key is pinned', () => {
      put();
      const p = loadPins(dir, lax);
      expect(p.guardPubs).toHaveLength(1);
      expect(fpOf(p.guardPubs[0]!)).toBe(fpOf(p.guardPub));
    });

    it('returns guard-pub.pem, then guard-pub-2.pem, guard-pub-3.pem, in order', () => {
      const k1 = pem();
      const k2 = pem();
      const k3 = pem();
      put(good(), k1);
      writeFileSync(join(dir, 'guard-pub-3.pem'), k3);
      writeFileSync(join(dir, 'guard-pub-2.pem'), k2);
      const p = loadPins(dir, lax);
      expect(p.guardPubs.map(fpOf)).toEqual([pemFp(k1), pemFp(k2), pemFp(k3)]);
      expect(fpOf(p.guardPub)).toBe(pemFp(k1));
    });

    it('refuses a gap, a number with a leading zero, a 1, and the same key twice', () => {
      put();
      writeFileSync(join(dir, 'guard-pub-3.pem'), pem());
      expect(() => loadPins(dir, lax)).toThrow(/guard-pub-2\.pem/);
      rmSync(join(dir, 'guard-pub-3.pem'));
      for (const bad of ['guard-pub-02.pem', 'guard-pub-1.pem', 'guard-pub-x.pem', 'guard-pub-2.pem.bak']) {
        writeFileSync(join(dir, bad), pem());
        expect(() => loadPins(dir, lax), bad).toThrow(/unknown key file/);
        rmSync(join(dir, bad));
      }
      const k = pem();
      put(good(), k);
      writeFileSync(join(dir, 'guard-pub-2.pem'), k);
      expect(() => loadPins(dir, lax)).toThrow(/pinned twice/);
    });

    it('refuses a later key that is not a P-256 public key, or is a symlink', () => {
      put();
      writeFileSync(join(dir, 'guard-pub-2.pem'), generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string);
      expect(() => loadPins(dir, lax)).toThrow(/guard-pub-2\.pem must hold exactly one PUBLIC KEY block/);
      rmSync(join(dir, 'guard-pub-2.pem'));
      writeFileSync(join(root, 'k.pem'), pem());
      symlinkSync(join(root, 'k.pem'), join(dir, 'guard-pub-2.pem'));
      expect(() => loadPins(dir, lax)).toThrow(/a symlink/);
    });

    it('in strict mode a later key must be root-owned and mode 444', () => {
      put();
      writeFileSync(join(dir, 'guard-pub-2.pem'), pem());
      chmodSync(join(dir, 'pins.json'), 0o444);
      chmodSync(join(dir, 'guard-pub.pem'), 0o444);
      chmodSync(join(dir, 'guard-pub-2.pem'), 0o644);
      chmodSync(dir, 0o555);
      expect(() => loadPins(dir, { strict: true, rootUid: me })).toThrow(/guard-pub-2\.pem must be mode 444/);
      chmodSync(dir, 0o755);
      chmodSync(join(dir, 'guard-pub-2.pem'), 0o444);
      chmodSync(dir, 0o555);
      expect(loadPins(dir, { strict: true, rootUid: me }).guardPubs).toHaveLength(2);
    });
  });

  it('even in test mode refuses a symlinked pins file or folder', () => {
    put();
    const real = join(root, 'real.json');
    writeFileSync(real, JSON.stringify(good()));
    rmSync(join(dir, 'pins.json'));
    symlinkSync(real, join(dir, 'pins.json'));
    expect(() => loadPins(dir, lax)).toThrow(/a symlink/);
    const link = join(root, 'link');
    symlinkSync(dir, link);
    expect(() => loadPins(link, lax)).toThrow(/symlink in path/);
  });
});
