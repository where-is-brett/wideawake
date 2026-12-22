import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { isKeyPath, realProbe, type ProbeIo } from './probe.ts';
import { memoryProbe } from './memory-probe.ts';

const HOME = '/home-of/you';

function errno(code: string, message: string): NodeJS.ErrnoException {
  const e = new Error(message) as NodeJS.ErrnoException;
  e.code = code;
  return e;
}

function spies(over: Partial<Record<keyof ProbeIo, unknown>> = {}) {
  const io = {
    lstatSync: vi.fn(),
    readdirSync: vi.fn(),
    readFileSync: vi.fn(),
    spawnSync: vi.fn(),
    // Every path is its own real path unless a test says otherwise.
    realpathSync: vi.fn((p: string) => p),
    ...over,
  };
  return io as unknown as ProbeIo & {
    realpathSync: ReturnType<typeof vi.fn>;
    lstatSync: ReturnType<typeof vi.fn>;
    readdirSync: ReturnType<typeof vi.fn>;
    readFileSync: ReturnType<typeof vi.fn>;
    spawnSync: ReturnType<typeof vi.fn>;
  };
}

describe('isKeyPath', () => {
  it('is true for key places and names', () => {
    for (const p of [
      `${HOME}/.ssh`,
      `${HOME}/.ssh/config`,
      `${HOME}/Library/Keychains/login.keychain-db`,
      `${HOME}/Library/Keychains`,
      '/x/id_ed25519',
      '/x/server.pem',
      '/x/a.key',
      '/x/a.p12',
      '/x/a.keychain',
      '/x/a.keychain-db',
    ]) {
      expect(isKeyPath(p, HOME), p).toBe(true);
    }
  });
  it('is false for near misses', () => {
    for (const p of [`${HOME}/.sshx`, '/x/keys.md', '/x/monkey', `${HOME}/Library/KeychainsX`]) {
      expect(isKeyPath(p, HOME), p).toBe(false);
    }
  });
  it('ignores case in the path and the home', () => {
    for (const p of [
      `${HOME}/.SSH/config`,
      `${HOME}/.Ssh`,
      '/HOME-OF/YOU/.ssh/config',
      `${HOME}/library/keychains/login.keychain-db`,
      '/x/ID_ED25519',
      '/x/a.PEM',
      '/x/a.Key',
      '/x/a.KEYCHAIN-DB',
    ]) {
      expect(isKeyPath(p, HOME), p).toBe(true);
    }
    expect(isKeyPath('/x/a', '/HOME-OF/YOU')).toBe(false);
    expect(isKeyPath(`${HOME}/.ssh/x`, '/HOME-OF/YOU')).toBe(true);
  });
});

describe('realProbe home', () => {
  it('takes home from the login record, not from the HOME setting', () => {
    vi.stubEnv('HOME', '/nowhere-else');
    try {
      expect(realProbe(spies()).user().home).toBe(os.userInfo().homedir);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

function statOf(kind: 'file' | 'folder' | 'link' | 'other', size = 10) {
  return {
    uid: 501,
    gid: 20,
    mode: 0o100644,
    size,
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'folder',
    isSymbolicLink: () => kind === 'link',
  };
}

describe('realProbe never follows a link and reads only small regular files', () => {
  it('refuses to read a link, without reading', () => {
    const io = spies({ lstatSync: vi.fn(() => statOf('link')), readFileSync: vi.fn(() => 'key text') });
    expect(realProbe(io).readText('/x/settings.json')).toEqual({ ok: false, why: 'denied', reason: 'a link, not followed' });
    expect(io.readFileSync).not.toHaveBeenCalled();
  });

  it('refuses to list a link, without listing', () => {
    const io = spies({ lstatSync: vi.fn(() => statOf('link')), readdirSync: vi.fn(() => ['a']) });
    expect(realProbe(io).list('/x/d')).toEqual({ ok: false, why: 'denied', reason: 'a link, not followed' });
    expect(io.readdirSync).not.toHaveBeenCalled();
  });

  it('refuses to read anything but a regular file', () => {
    for (const kind of ['other', 'folder'] as const) {
      const io = spies({ lstatSync: vi.fn(() => statOf(kind)), readFileSync: vi.fn(() => 'x') });
      expect(realProbe(io).readText('/x/f'), kind).toEqual({ ok: false, why: 'denied', reason: 'not a regular file' });
      expect(io.readFileSync).not.toHaveBeenCalled();
    }
  });

  it('refuses a file larger than 1 MiB and reads one of exactly 1 MiB', () => {
    const big = spies({ lstatSync: vi.fn(() => statOf('file', 1024 * 1024 + 1)), readFileSync: vi.fn(() => 'x') });
    expect(realProbe(big).readText('/x/f')).toEqual({ ok: false, why: 'denied', reason: 'larger than 1 MiB, not read' });
    expect(big.readFileSync).not.toHaveBeenCalled();
    const edge = spies({ lstatSync: vi.fn(() => statOf('file', 1024 * 1024)), readFileSync: vi.fn(() => 'x') });
    expect(realProbe(edge).readText('/x/f')).toEqual({ ok: true, value: 'x' });
  });

  it('reads with the no-follow flag, so a link swapped in after the look is refused too', () => {
    const io = spies({ lstatSync: vi.fn(() => statOf('file')), readFileSync: vi.fn(() => 'x') });
    realProbe(io).readText('/x/f');
    const opts = io.readFileSync.mock.calls[0][1] as { flag: number };
    expect(opts.flag & fs.constants.O_NOFOLLOW).toBe(fs.constants.O_NOFOLLOW);
  });

  it('refuses a key path through a link-free check before any call, whatever its case', () => {
    const io = spies();
    const probe = realProbe(io);
    const p = `${probe.user().home}/.SSH/ID_RSA`;
    expect(probe.readText(p)).toMatchObject({ ok: false, why: 'key file' });
    expect(io.lstatSync).not.toHaveBeenCalled();
  });
});

describe('realProbe refusals', () => {
  it('refuses a key path without touching fs', () => {
    const io = spies();
    const probe = realProbe(io);
    const path = `${probe.user().home}/.ssh/id_rsa`;
    const refused = { ok: false, why: 'key file' };
    expect(probe.readText(path)).toMatchObject(refused);
    expect(probe.stat(path)).toMatchObject(refused);
    expect(probe.list(path)).toMatchObject(refused);
    for (const spy of [io.lstatSync, io.readdirSync, io.readFileSync, io.spawnSync]) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('EPERM and EACCES become denied with the message; ENOENT becomes absent', () => {
    // list and read now look first, so the look answers for the folder and the file.
    const io = spies({
      lstatSync: vi.fn((p: string) => {
        if (p === '/' || p === '/x') return statOf('folder');
        if (p === '/x/d') return statOf('folder');
        if (p === '/x/f') return statOf('file');
        throw errno('EPERM', 'operation not permitted');
      }),
      readdirSync: vi.fn(() => {
        throw errno('EACCES', 'permission denied');
      }),
      readFileSync: vi.fn(() => {
        throw errno('ENOENT', 'no such file');
      }),
    });
    const probe = realProbe(io);
    expect(probe.stat('/x/a')).toEqual({ ok: false, why: 'denied', reason: 'operation not permitted' });
    expect(probe.list('/x/d')).toEqual({ ok: false, why: 'denied', reason: 'permission denied' });
    expect(probe.readText('/x/f')).toEqual({ ok: false, why: 'absent' });
  });

  it('ENOTDIR is absent; other errors are denied with code and message', () => {
    const io = spies({
      lstatSync: vi.fn((p: string) => {
        if (p === '/' || p === '/x') return statOf('folder');
        if (p === '/x/a') return statOf('file');
        throw errno('ENOTDIR', 'not a directory');
      }),
      readFileSync: vi.fn(() => {
        throw errno('EIO', 'disk trouble');
      }),
    });
    const probe = realProbe(io);
    expect(probe.stat('/x/a/b')).toEqual({ ok: false, why: 'absent' });
    const r = probe.readText('/x/a');
    expect(r).toMatchObject({ ok: false, why: 'denied' });
    expect((r as { reason: string }).reason).toContain('EIO');
    expect((r as { reason: string }).reason).toContain('disk trouble');
  });
});

describe('realProbe reads', () => {
  it('maps lstat to kind and mode', () => {
    const mk = (kind: string, mode: number) => ({
      uid: 501,
      gid: 20,
      mode,
      isFile: () => kind === 'file',
      isDirectory: () => kind === 'folder',
      isSymbolicLink: () => kind === 'link',
    });
    const table: Record<string, ReturnType<typeof mk>> = {
      '/x/f': mk('file', 0o100644),
      '/x/d': mk('folder', 0o40755),
      '/x/l': mk('link', 0o120777),
      '/x/o': mk('other', 0o10600),
    };
    const probe = realProbe(spies({ lstatSync: vi.fn((p: string) => table[p]) }));
    expect(probe.stat('/x/f')).toEqual({ ok: true, value: { kind: 'file', uid: 501, gid: 20, mode: 0o644 } });
    expect(probe.stat('/x/d')).toMatchObject({ value: { kind: 'folder', mode: 0o755 } });
    expect(probe.stat('/x/l')).toMatchObject({ value: { kind: 'link' } });
    expect(probe.stat('/x/o')).toMatchObject({ value: { kind: 'other', mode: 0o600 } });
  });

  it('lists and reads', () => {
    const probe = realProbe(
      spies({
        lstatSync: vi.fn((p: string) => statOf(p === '/x/d' ? 'folder' : 'file')),
        readdirSync: vi.fn(() => ['a', 'b']),
        readFileSync: vi.fn(() => 'text'),
      }),
    );
    expect(probe.list('/x/d')).toEqual({ ok: true, value: ['a', 'b'] });
    expect(probe.readText('/x/f')).toEqual({ ok: true, value: 'text' });
  });
});

describe('realProbe never reads through a link higher up', () => {
  const home = os.userInfo().homedir;
  const folderOf = (uid: number) => ({ ...statOf('folder'), uid });
  const linkOf = (uid: number) => ({ ...statOf('link'), uid });

  it('refuses a read under a link the user owns, with no read and no realpath', () => {
    const io = spies({
      lstatSync: vi.fn((p: string) => (p === '/tmp-of/l' ? linkOf(501) : p === '/tmp-of/l/config' ? statOf('file') : folderOf(0))),
      realpathSync: vi.fn(() => `${home}/.ssh/config`),
      readFileSync: vi.fn(() => 'key text'),
      readdirSync: vi.fn(() => ['config']),
    });
    const probe = realProbe(io);
    expect(probe.readText('/tmp-of/l/config')).toEqual({ ok: false, why: 'denied', reason: 'a link, not followed' });
    expect(probe.list('/tmp-of/l/sub')).toEqual({ ok: false, why: 'denied', reason: 'a link, not followed' });
    expect(io.readFileSync).not.toHaveBeenCalled();
    expect(io.readdirSync).not.toHaveBeenCalled();
  });

  it('refuses a read whose real path is a key path, even through a link root owns', () => {
    const io = spies({
      lstatSync: vi.fn((p: string) => (p === '/tmp-of/l' ? linkOf(0) : p === '/tmp-of/l/config' ? statOf('file') : folderOf(0))),
      realpathSync: vi.fn(() => `${home}/.ssh/config`),
      readFileSync: vi.fn(() => 'key text'),
    });
    expect(realProbe(io).readText('/tmp-of/l/config')).toMatchObject({ ok: false, why: 'key file' });
    expect(io.readFileSync).not.toHaveBeenCalled();
  });

  it('reads through a link root owns to a plain folder', () => {
    const io = spies({
      lstatSync: vi.fn((p: string) => (p === '/tmp-of' ? linkOf(0) : p === '/tmp-of/f' ? statOf('file') : folderOf(0))),
      realpathSync: vi.fn(() => '/private/tmp-of/f'),
      readFileSync: vi.fn(() => 'text'),
    });
    expect(realProbe(io).readText('/tmp-of/f')).toEqual({ ok: true, value: 'text' });
  });

  it('answers realpath, refusing a key path as given', () => {
    const io = spies({ realpathSync: vi.fn(() => '/private/tmp-of/x') });
    const probe = realProbe(io);
    expect(probe.realpath('/tmp-of/x')).toEqual({ ok: true, value: '/private/tmp-of/x' });
    expect(probe.realpath(`${home}/.ssh`)).toMatchObject({ ok: false, why: 'key file' });
  });

  it('refuses on disk: a link the user made, to a folder in the temp folder', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
    fs.mkdirSync(path.join(base, 'real'));
    fs.writeFileSync(path.join(base, 'real', 'config'), 'text');
    fs.symlinkSync(path.join(base, 'real'), path.join(base, 'l'));
    const r = realProbe().readText(path.join(base, 'l', 'config'));
    expect(r).toEqual({ ok: false, why: 'denied', reason: 'a link, not followed' });
    expect(realProbe().readText(path.join(base, 'real', 'config'))).toMatchObject({ ok: true, value: 'text' });
  });
});

describe('memoryProbe links', () => {
  const st = (kind: 'file' | 'folder' | 'link', uid = 0) => ({ kind, uid, gid: 0, mode: kind === 'file' ? 0o644 : 0o755 });
  it('resolves a link through ancestors and reads through a root-owned one', () => {
    const probe = memoryProbe(
      {
        '/tmp': { stat: st('link') },
        '/private/tmp': { stat: st('folder') },
        '/private/tmp/x': { stat: st('folder') },
        '/private/tmp/x/f': { stat: st('file'), text: 'hello' },
      },
      { links: { '/tmp': '/private/tmp' } },
    );
    expect(probe.realpath('/tmp/x/f')).toEqual({ ok: true, value: '/private/tmp/x/f' });
    expect(probe.realpath('/tmp/nothing')).toEqual({ ok: false, why: 'absent' });
    expect(probe.readText('/tmp/x/f')).toEqual({ ok: true, value: 'hello' });
  });
  it('refuses a read under a link not owned by root, and one whose real path is a key path', () => {
    const probe = memoryProbe(
      {
        '/w/l': { stat: st('link', 501) },
        '/w/k': { stat: st('link') },
        '/home-of/you/.ssh/config': { stat: st('file'), text: 'key' },
        '/w/real/f': { stat: st('file'), text: 'x' },
      },
      { links: { '/w/l': '/w/real', '/w/k': '/home-of/you/.ssh' } },
    );
    expect(probe.readText('/w/l/f')).toEqual({ ok: false, why: 'denied', reason: 'a link, not followed' });
    expect(probe.readText('/w/k/config')).toMatchObject({ ok: false, why: 'key file' });
  });
});

describe('system error text is escaped like a listed name', () => {
  it('escapes an error message holding a line break', () => {
    const io = spies({
      lstatSync: vi.fn(() => {
        throw errno('EACCES', "permission denied, lstat '/x/a\npresent     Rules page'");
      }),
    });
    const r = realProbe(io).stat('/x/a');
    expect(r).toEqual({
      ok: false,
      why: 'denied',
      reason: JSON.stringify("permission denied, lstat '/x/a\npresent     Rules page'"),
    });
  });
  it('escapes an odd error code and message together', () => {
    const io = spies({
      lstatSync: vi.fn(() => {
        throw errno('EIO', 'disk\u001b trouble');
      }),
    });
    const r = realProbe(io).stat('/x/a') as { reason: string };
    expect(r.reason).toBe(JSON.stringify('EIO: disk\u001b trouble'));
  });
  it('keeps a plain message as it is', () => {
    const io = spies({
      lstatSync: vi.fn(() => {
        throw errno('EPERM', 'operation not permitted');
      }),
    });
    expect(realProbe(io).stat('/x/a')).toEqual({ ok: false, why: 'denied', reason: 'operation not permitted' });
  });
  it('escapes what launchctl says', () => {
    const io = spies({ spawnSync: vi.fn(() => ({ status: 1, stdout: '', stderr: 'bad\u0007 domain' })) });
    expect(realProbe(io).launchJob('gui/501', 'example.runner')).toEqual({
      state: 'cannot tell',
      reason: JSON.stringify('bad\u0007 domain'),
    });
    const io2 = spies({
      spawnSync: vi.fn(() => ({ status: null, error: new Error('spawn\nfailed'), stdout: '', stderr: '' })),
    });
    expect(realProbe(io2).launchJob('gui/501', 'example.runner')).toEqual({
      state: 'cannot tell',
      reason: JSON.stringify('spawn\nfailed'),
    });
  });
});

describe('launchJob', () => {
  const calls = (io: ReturnType<typeof spies>) => io.spawnSync.mock.calls;

  it('stops at a non-zero domain call with the first output line', () => {
    const io = spies({
      spawnSync: vi.fn(() => ({ status: 1, stdout: '', stderr: '\nnot allowed here\nmore\n' })),
    });
    const r = realProbe(io).launchJob('gui/501', 'example.runner');
    expect(r).toEqual({ state: 'cannot tell', reason: 'not allowed here' });
    expect(calls(io)).toHaveLength(1);
    expect(calls(io)[0][0]).toBe('/bin/launchctl');
    expect(calls(io)[0][1]).toEqual(['print', 'gui/501']);
  });

  it('a spawn error is cannot tell, with no second call', () => {
    const io = spies({
      spawnSync: vi.fn(() => ({ status: null, error: new Error('spawn failed'), stdout: '', stderr: '' })),
    });
    const r = realProbe(io).launchJob('gui/501', 'example.runner');
    expect(r).toEqual({ state: 'cannot tell', reason: 'spawn failed' });
    expect(calls(io)).toHaveLength(1);
  });

  it('loaded on status 0', () => {
    const io = spies({ spawnSync: vi.fn(() => ({ status: 0, stdout: 'ok', stderr: '' })) });
    expect(realProbe(io).launchJob('gui/501', 'example.runner')).toEqual({ state: 'loaded' });
    expect(calls(io).map((c) => c[1])).toEqual([
      ['print', 'gui/501'],
      ['print', 'gui/501/example.runner'],
    ]);
  });

  it('not loaded when the service cannot be found', () => {
    const spawnSync = vi
      .fn()
      .mockReturnValueOnce({ status: 0, stdout: 'ok', stderr: '' })
      .mockReturnValueOnce({ status: 113, stdout: '', stderr: 'Could not find service "x" in domain' });
    const io = spies({ spawnSync });
    expect(realProbe(io).launchJob('gui/501', 'example.runner')).toEqual({ state: 'not loaded' });
  });

  it('anything else is cannot tell', () => {
    const spawnSync = vi
      .fn()
      .mockReturnValueOnce({ status: 0, stdout: 'ok', stderr: '' })
      .mockReturnValueOnce({ status: 1, stdout: '', stderr: 'weird' });
    const r = realProbe(spies({ spawnSync })).launchJob('gui/501', 'example.runner');
    expect(r.state).toBe('cannot tell');
  });

  it('never passes shell', () => {
    const io = spies({ spawnSync: vi.fn(() => ({ status: 0, stdout: 'ok', stderr: '' })) });
    realProbe(io).launchJob('gui/501', 'example.runner');
    for (const c of calls(io)) {
      expect(c[0]).toBe('/bin/launchctl');
      expect(Object.keys(c[2] ?? {})).not.toContain('shell');
    }
  });
});

describe('memoryProbe', () => {
  const st = { kind: 'file' as const, uid: 501, gid: 20, mode: 0o644 };
  const probe = memoryProbe(
    {
      '/home-of/you/a': { stat: st, text: 'hello' },
      '/home-of/you/d': { stat: { ...st, kind: 'folder' }, children: ['a'] },
      '/home-of/you/no': 'denied',
    },
    { jobs: { 'gui/501/example.runner': { state: 'loaded' } } },
  );
  it('answers entries, absent and denied', () => {
    expect(probe.stat('/home-of/you/a')).toEqual({ ok: true, value: st });
    expect(probe.readText('/home-of/you/a')).toEqual({ ok: true, value: 'hello' });
    expect(probe.list('/home-of/you/d')).toEqual({ ok: true, value: ['a'] });
    expect(probe.stat('/nowhere')).toEqual({ ok: false, why: 'absent' });
    expect(probe.stat('/home-of/you/no')).toEqual({ ok: false, why: 'denied', reason: 'denied by test' });
    expect(probe.list('/home-of/you/no')).toMatchObject({ why: 'denied' });
  });
  it('applies the key refusal', () => {
    expect(probe.readText('/home-of/you/.ssh/config')).toMatchObject({ ok: false, why: 'key file' });
  });
  it('has the default user and jobs', () => {
    expect(probe.user()).toEqual({ uid: 501, gids: [20], home: '/home-of/you', login: 'you' });
    expect(probe.launchJob('gui/501', 'example.runner')).toEqual({ state: 'loaded' });
    expect(probe.launchJob('gui/501', 'example.wake')).toEqual({ state: 'not loaded' });
  });
});
