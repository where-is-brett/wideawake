// @vitest-environment happy-dom
// The page's heavy logic with no screens: approve (the text drawn is what is hashed and signed), withdraw, and the
// grouping of entries into one card each. Made-up values only.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { base64urlEncode } from '../../format/contract.js';
import { VisitKey, pageSha256 } from '../public/app/visit-key.js';

// The real VisitKey is frozen, so it cannot be spied on in place: the module is given an unfrozen copy whose
// `sign` and `signRequest` are spies over the real ones.
vi.mock('../public/app/visit-key.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../public/app/visit-key.js')>();
  return { ...real, VisitKey: { ...real.VisitKey, sign: vi.fn(real.VisitKey.sign), signRequest: vi.fn(real.VisitKey.signRequest) } };
});
const here = (p: string) => resolve(process.cwd(), p);
import { approveHeavy, heavyGroups, withdrawHeavy } from '../public/app/heavy.js';

const ID = '01HZ0000000000000000000ABC';
const FROM = '2026-12-09T10:00:00.000Z';
const NOW = Date.parse(FROM);
const RP = 'site.example.test';
const KEY = 'a'.repeat(64);
const MIN = 60_000;

const entry = {
  key: KEY,
  project: 'proj-a',
  action: 'approve-it',
  group: 'grp-1',
  params: { n: '1' },
  title: 'Decision: option 1',
  text: ['Pick one.', 'Option one: go left.'],
};

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
// The proof's canonical text, written again here: keys sorted, no spaces. Independent of the code under test.
const canonical = (v: unknown): string => {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (typeof v === 'object' && v !== null) {
    const o = v as Record<string, unknown>;
    return '{' + Object.keys(o).sort().map((k) => JSON.stringify(k) + ':' + canonical(o[k])).join(',') + '}';
  }
  return JSON.stringify(v);
};
type Tuple = { project: string; action: string; params: Record<string, string> };
const hashOf = (text: string[], e: Tuple = entry) => sha(canonical(['heavy', e.project, e.action, e.params, text]));
const approvalOf = (hash: string, from = FROM, e: Tuple = entry) => canonical(['approve', ID, e.project, e.action, hash, from]);
const challengeOf = (hash: string, e: Tuple = entry) => createHash('sha256').update(approvalOf(hash, FROM, e), 'utf8').digest();

const bytes = (...n: number[]) => Uint8Array.from(n);
const AUTH = bytes(1, 2, 3, 250);
const CLIENT = bytes(4, 5, 6, 251);
const SIG = bytes(7, 8, 9, 252);
const assertion = () => ({ response: { authenticatorData: AUTH.buffer.slice(0), clientDataJSON: CLIENT.buffer.slice(0), signature: SIG.buffer.slice(0) } });

type Reply = { status: number; body: unknown };
type Script = { ids?: Reply; approve?: Reply; withdraw?: Reply };

function world(script: Script = {}, opts: { assertion?: () => unknown; offsetMs?: number; onIds?: () => void } = {}) {
  const posts: { url: string; body: any }[] = [];
  const gets: any[] = [];
  const post = vi.fn(async (url: string, body: object): Promise<Reply> => {
    posts.push({ url, body });
    if (url === '/api/heavy/ids') opts.onIds?.();
    if (url === '/api/heavy/ids') return script.ids ?? { status: 201, body: { id: ID, from: FROM, rpId: RP } };
    if (url === '/api/heavy/approve') return script.approve ?? { status: 201, body: { id: ID, holdUntil: '2026-12-09T10:01:00.000Z' } };
    if (url === '/api/heavy/withdraw') return script.withdraw ?? { status: 204, body: null };
    throw new Error('unexpected ' + url);
  });
  const credentials = {
    get: vi.fn(async (o: unknown) => {
      gets.push(o);
      return (opts.assertion ?? assertion)();
    }),
  };
  const deps = { post, sha256: pageSha256, credentials, now: () => NOW + (opts.offsetMs ?? 0) };
  return { deps, posts, gets, post, credentials };
}

describe('approveHeavy: the happy path', () => {
  it('signs the exact approval text over the hash of the drawn lines, and posts the three fields', async () => {
    const w = world();
    const r = await approveHeavy(entry, [...entry.text], w.deps);
    expect(r).toEqual({ ok: true, id: ID, holdUntil: '2026-12-09T10:01:00.000Z' });
    expect(w.posts[0]).toEqual({ url: '/api/heavy/ids', body: { key: KEY } });
    expect(w.gets).toHaveLength(1);
    const opt = w.gets[0].publicKey;
    const expected = createHash('sha256').update(approvalOf(hashOf(entry.text)), 'utf8').digest();
    expect(Buffer.from(opt.challenge).equals(expected)).toBe(true);
    expect(opt.userVerification).toBe('required');
    expect(opt.rpId).toBe(RP);
    expect(opt.timeout).toBe(60_000);
    expect(w.posts[1]).toEqual({
      url: '/api/heavy/approve',
      body: {
        id: ID,
        key: KEY,
        text: entry.text,
        textHash: hashOf(entry.text),
        authenticatorData: base64urlEncode(AUTH),
        clientDataJSON: base64urlEncode(CLIENT),
        signature: base64urlEncode(SIG),
      },
    });
  });

  it('goes on with a from 4 minutes off, either way', async () => {
    for (const offsetMs of [4 * MIN, -4 * MIN]) {
      const w = world({}, { offsetMs });
      expect((await approveHeavy(entry, [...entry.text], w.deps)).ok).toBe(true);
      expect(w.credentials.get).toHaveBeenCalledTimes(1);
    }
  });
});

describe('approveHeavy: the drawn text', () => {
  const cases: [string, string[]][] = [
    ['one character different', ['Pick one.', 'Option one: go lefT.']],
    ['an extra line', [...entry.text, 'More.']],
    ['a missing line', [entry.text[0]]],
    ['the lines in another order', [entry.text[1], entry.text[0]]],
    ['not strings', [entry.text[0], 5 as unknown as string]],
  ];
  for (const [name, drawn] of cases) {
    it(`refuses ${name} before any request`, async () => {
      const w = world();
      expect(await approveHeavy(entry, drawn, w.deps)).toEqual({ ok: false, reason: 'drawn' });
      expect(w.post).not.toHaveBeenCalled();
      expect(w.credentials.get).not.toHaveBeenCalled();
    });
  }

  it('refuses a drawn that is not an array', async () => {
    const w = world();
    expect(await approveHeavy(entry, 'Pick one.' as unknown as string[], w.deps)).toEqual({ ok: false, reason: 'drawn' });
    expect(w.post).not.toHaveBeenCalled();
  });

  // The lines drawn are what is hashed, signed and sent: not the entry's text read again later.
  const signedOver = (w: ReturnType<typeof world>, lines: string[], e: Tuple = entry) => {
    expect(w.gets).toHaveLength(1);
    expect(Buffer.from(w.gets[0].publicKey.challenge).equals(challengeOf(hashOf(lines, e), e))).toBe(true);
    expect(w.posts[1].body.textHash).toBe(hashOf(lines, e));
    expect(w.posts[1].body.text).toEqual(lines);
  };

  it('signs the drawn lines when the entry text changes after the drawn check', async () => {
    const original = [...entry.text];
    const shown = { ...entry, text: [...entry.text] };
    const w = world({}, { onIds: () => void (shown.text[1] = 'Option one: go right.') });
    expect((await approveHeavy(shown, [...original], w.deps)).ok).toBe(true);
    signedOver(w, original);
  });

  it('signs the lines as drawn when the drawn array is the entry text and is changed in place', async () => {
    const original = [...entry.text];
    const shown = { ...entry, text: [...entry.text] };
    const w = world({}, { onIds: () => void (shown.text[0] = 'Pick another.') });
    expect((await approveHeavy(shown, shown.text, w.deps)).ok).toBe(true);
    signedOver(w, original);
  });

  it('signs the tuple it was given when the entry key, project, action and params change after', async () => {
    const shown = { ...entry, params: { ...entry.params } as Record<string, string> };
    const w = world({}, {
      onIds: () => {
        shown.key = 'b'.repeat(64);
        shown.project = 'proj-b';
        shown.action = 'other-act';
        shown.params.n = '2';
        shown.params.extra = '3';
      },
    });
    expect((await approveHeavy(shown, [...entry.text], w.deps)).ok).toBe(true);
    signedOver(w, entry.text);
    expect(w.posts[0].body).toEqual({ key: KEY });
    expect(w.posts[1].body.key).toBe(KEY);
  });

  it('hashes a params object whose keys are given in reverse order by the sorted-key text', async () => {
    const e = { ...entry, params: { zed: '2', alpha: '1' } };
    const w = world();
    expect((await approveHeavy(e, [...e.text], w.deps)).ok).toBe(true);
    signedOver(w, e.text, e);
    expect(canonical(e.params)).toBe('{"alpha":"1","zed":"2"}');
  });

  it('refuses a text the proof would refuse, before any request: a line over 8000 characters, a barred character, an empty line', async () => {
    const texts = [['Pick one.', 'x'.repeat(8001)], ['Pick one.', 'Bad ' + String.fromCharCode(0x202e) + ' line'], ['Pick one.', ''], []];
    for (const text of texts) {
      const w = world();
      expect(await approveHeavy({ ...entry, text }, [...text], w.deps)).toEqual({ ok: false, reason: 'drawn' });
      expect(w.post).not.toHaveBeenCalled();
      expect(w.credentials.get).not.toHaveBeenCalled();
    }
  });
});

describe('approveHeavy: the clock', () => {
  for (const [name, offsetMs] of [['6 minutes ahead', -6 * MIN], ['6 minutes behind', 6 * MIN]] as const) {
    it(`refuses a from ${name} before credentials.get`, async () => {
      const w = world({}, { offsetMs });
      expect(await approveHeavy(entry, [...entry.text], w.deps)).toEqual({ ok: false, reason: 'clock' });
      expect(w.credentials.get).not.toHaveBeenCalled();
      expect(w.posts.map((p) => p.url)).toEqual(['/api/heavy/ids']);
    });
  }
});

describe('approveHeavy: the ids reply', () => {
  const bad: [string, Reply, string][] = [
    ['a non-201', { status: 500, body: null }, 'site'],
    ['a non-201 with a reason', { status: 409, body: { reason: 'busy' } }, 'busy'],
    ['a non-201 with an error word', { status: 422, body: { error: 'gone' } }, 'gone'],
    ['a body that is not an object', { status: 201, body: 'x' }, 'site'],
    ['no id', { status: 201, body: { from: FROM, rpId: RP } }, 'site'],
    ['a malformed id', { status: 201, body: { id: 'nope', from: FROM, rpId: RP } }, 'site'],
    ['an id that is not a string', { status: 201, body: { id: 5, from: FROM, rpId: RP } }, 'site'],
    ['no from', { status: 201, body: { id: ID, rpId: RP } }, 'site'],
    ['a from that is not a date', { status: 201, body: { id: ID, from: 'soon', rpId: RP } }, 'site'],
    ['a from that is a date but not canonical (no milliseconds)', { status: 201, body: { id: ID, from: '2026-12-09T10:00:00Z', rpId: RP } }, 'site'],
    ['a from that is a date but not canonical (a space)', { status: 201, body: { id: ID, from: '2026-12-09 10:00:00.000Z', rpId: RP } }, 'site'],
    ['a from with an offset', { status: 201, body: { id: ID, from: '2026-12-09T10:00:00.000+00:00', rpId: RP } }, 'site'],
    ['no rpId', { status: 201, body: { id: ID, from: FROM } }, 'site'],
    ['an empty rpId', { status: 201, body: { id: ID, from: FROM, rpId: '' } }, 'site'],
    ['an rpId that is not a string', { status: 201, body: { id: ID, from: FROM, rpId: 7 } }, 'site'],
  ];
  for (const [name, ids, reason] of bad) {
    it(`gives ${reason} for ${name}, with no passkey prompt`, async () => {
      const w = world({ ids });
      expect(await approveHeavy(entry, [...entry.text], w.deps)).toEqual({ ok: false, reason });
      expect(w.credentials.get).not.toHaveBeenCalled();
      expect(w.posts).toHaveLength(1);
    });
  }
});

describe('approveHeavy: the passkey', () => {
  it('gives cancelled when credentials.get throws', async () => {
    const w = world();
    w.credentials.get.mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
    expect(await approveHeavy(entry, [...entry.text], w.deps)).toEqual({ ok: false, reason: 'cancelled' });
    expect(w.posts.map((p) => p.url)).toEqual(['/api/heavy/ids']);
  });

  it('gives cancelled when credentials.get throws at once', async () => {
    const w = world();
    w.credentials.get.mockImplementationOnce(() => {
      throw new Error('sync');
    });
    expect(await approveHeavy(entry, [...entry.text], w.deps)).toEqual({ ok: false, reason: 'cancelled' });
  });

  const malformed: [string, unknown][] = [
    ['null', null],
    ['no response', {}],
    ['a response of the wrong kind', { response: 'x' }],
    ['no signature', { response: { authenticatorData: AUTH.buffer, clientDataJSON: CLIENT.buffer } }],
    ['a field that is not bytes', { response: { authenticatorData: 'x', clientDataJSON: CLIENT.buffer, signature: SIG.buffer } }],
  ];
  for (const [name, value] of malformed) {
    it(`gives cancelled for an assertion of ${name}, and posts nothing more`, async () => {
      const w = world({}, { assertion: () => value });
      expect(await approveHeavy(entry, [...entry.text], w.deps)).toEqual({ ok: false, reason: 'cancelled' });
      expect(w.posts.map((p) => p.url)).toEqual(['/api/heavy/ids']);
    });
  }
});

describe('approveHeavy: the approve reply', () => {
  it('passes a 422 reason through, else site', async () => {
    expect(await approveHeavy(entry, [...entry.text], world({ approve: { status: 422, body: { reason: 'text' } } }).deps)).toEqual({ ok: false, reason: 'text' });
    expect(await approveHeavy(entry, [...entry.text], world({ approve: { status: 422, body: {} } }).deps)).toEqual({ ok: false, reason: 'site' });
    expect(await approveHeavy(entry, [...entry.text], world({ approve: { status: 422, body: { reason: 5 } } }).deps)).toEqual({ ok: false, reason: 'site' });
    expect(await approveHeavy(entry, [...entry.text], world({ approve: { status: 422, body: null } }).deps)).toEqual({ ok: false, reason: 'site' });
  });

  const bad: [string, Reply, string][] = [
    ['a 500', { status: 500, body: null }, 'site'],
    ['a 409 with a reason', { status: 409, body: { reason: 'used' } }, 'used'],
    ['a 201 of another id', { status: 201, body: { id: '01HZ0000000000000000000XYZ', holdUntil: 'x' } }, 'site'],
    ['a 201 with no holdUntil', { status: 201, body: { id: ID } }, 'site'],
    ['a 201 with a holdUntil that is not a string', { status: 201, body: { id: ID, holdUntil: 5 } }, 'site'],
    ['a 201 with a body that is not an object', { status: 201, body: null }, 'site'],
  ];
  for (const [name, approve, reason] of bad) {
    it(`gives ${reason} for ${name}`, async () => {
      const w = world({ approve });
      expect(await approveHeavy(entry, [...entry.text], w.deps)).toEqual({ ok: false, reason });
    });
  }
});

describe('approveHeavy: deps of the wrong shape', () => {
  const good = () => world().deps;
  const wrong: [string, unknown][] = [
    ['none', undefined],
    ['null', null],
    ['no post', { ...good(), post: undefined }],
    ['no sha256', { ...good(), sha256: 5 }],
    ['no credentials', { ...good(), credentials: null }],
    ['credentials with no get', { ...good(), credentials: {} }],
    ['no now', { ...good(), now: undefined }],
  ];
  for (const [name, deps] of wrong) {
    it(`gives session for ${name}, before any request`, async () => {
      const spy = vi.fn();
      const d = deps === undefined || deps === null ? deps : { ...(deps as object), post: (deps as any).post === undefined ? undefined : spy };
      expect(await approveHeavy(entry, [...entry.text], d as never)).toEqual({ ok: false, reason: 'session' });
      expect(spy).not.toHaveBeenCalled();
      expect(await withdrawHeavy(ID, d as never)).toEqual({ ok: false, reason: 'session' });
    });
  }
});

describe('withdrawHeavy', () => {
  it('gives ok on a 204', async () => {
    const w = world();
    expect(await withdrawHeavy(ID, w.deps)).toEqual({ ok: true });
    expect(w.posts).toEqual([{ url: '/api/heavy/withdraw', body: { id: ID } }]);
  });

  it('gives late on a 409 late', async () => {
    const w = world({ withdraw: { status: 409, body: { reason: 'late' } } });
    expect(await withdrawHeavy(ID, w.deps)).toEqual({ ok: false, reason: 'late' });
  });

  it('gives other refusals as the ids route does', async () => {
    expect(await withdrawHeavy(ID, world({ withdraw: { status: 500, body: null } }).deps)).toEqual({ ok: false, reason: 'site' });
    expect(await withdrawHeavy(ID, world({ withdraw: { status: 409, body: { reason: 'gone' } } }).deps)).toEqual({ ok: false, reason: 'gone' });
    expect(await withdrawHeavy(ID, world({ withdraw: { status: 200, body: null } }).deps)).toEqual({ ok: false, reason: 'site' });
    expect(await withdrawHeavy(ID, world({ withdraw: { status: 422, body: { error: 'barred' } } }).deps)).toEqual({ ok: false, reason: 'barred' });
    expect(await withdrawHeavy(ID, world({ withdraw: { status: 500, body: { reason: 'busy' } } }).deps)).toEqual({ ok: false, reason: 'busy' });
    expect(await withdrawHeavy(ID, world({ withdraw: { status: 500, body: { reason: 5 } } }).deps)).toEqual({ ok: false, reason: 'site' });
  });

  it('refuses a bad id with no request', async () => {
    for (const bad of ['nope', '', 5, null, undefined]) {
      const w = world();
      expect(await withdrawHeavy(bad as never, w.deps)).toEqual({ ok: false, reason: 'session' });
      expect(w.post).not.toHaveBeenCalled();
    }
  });
});

describe('the visit key', () => {
  it('the heavy logic never calls the visit key', async () => {
    const sign = vi.mocked(VisitKey.sign);
    const signRequest = vi.mocked(VisitKey.signRequest);
    sign.mockClear();
    signRequest.mockClear();
    try {
      await approveHeavy(entry, [...entry.text], world().deps);
      await withdrawHeavy(ID, world().deps);
    } catch {
      // the spies are the test
    }
    expect(sign).not.toHaveBeenCalled();
    expect(signRequest).not.toHaveBeenCalled();
  });

  it('is not named in the source of heavy.js', () => {
    const source = readFileSync(here('site/public/app/heavy.js'), 'utf8');
    expect(source).not.toMatch(/VisitKey/);
    expect(source).not.toMatch(/\bsignRequest\b/);
    expect(source).not.toMatch(/\.sign\b/);
    expect(source).not.toMatch(/\bresumeText\b/);
  });
});

const item = (key: string, group: string, title: string, text: string[]) => ({ ...entry, key, group, title, text });

describe('heavyGroups', () => {
  it('gives one group per group key, options in item order, with the question and the words', () => {
    const groups = heavyGroups([
      item('k1', 'g1', 'Decision: option 1', ['Which way?', 'Pick one.', 'Go left.']),
      item('k2', 'g1', 'Decision: option 2', ['Which way?', 'Pick one.', 'Go right.']),
      item('k3', 'g1', 'Decision: option 3', ['Which way?', 'Pick one.', 'Stay.', 'And wait.']),
    ]);
    expect(groups).toEqual([
      {
        groupKey: 'g1',
        title: 'Decision',
        question: ['Which way?', 'Pick one.'],
        options: [
          { key: 'k1', words: ['Go left.'] },
          { key: 'k2', words: ['Go right.'] },
          { key: 'k3', words: ['Stay.', 'And wait.'] },
        ],
      },
    ]);
  });

  it('keeps two interleaved groups apart, in first-seen order', () => {
    const groups = heavyGroups([
      item('a1', 'ga', 'Alpha: one', ['Q-a', 'a-one']),
      item('b1', 'gb', 'Beta: one', ['Q-b', 'b-one']),
      item('a2', 'ga', 'Alpha: two', ['Q-a', 'a-two']),
      item('b2', 'gb', 'Beta: two', ['Q-b', 'b-two']),
    ]);
    expect(groups.map((g) => g.groupKey)).toEqual(['ga', 'gb']);
    expect(groups[0].options.map((o) => o.key)).toEqual(['a1', 'a2']);
    expect(groups[1].options.map((o) => o.key)).toEqual(['b1', 'b2']);
    expect(groups[0].question).toEqual(['Q-a']);
    expect(groups[1].title).toBe('Beta');
  });

  it('cuts the title at the last colon of the common start, trimmed', () => {
    const g = heavyGroups([item('k1', 'g', 'Plan: stage: left', ['Q', 'x']), item('k2', 'g', 'Plan: stage: right', ['Q', 'y'])]);
    expect(g[0].title).toBe('Plan: stage');
    const spaced = heavyGroups([item('k1', 'g', 'Choose  : one', ['Q', 'x']), item('k2', 'g', 'Choose  : two', ['Q', 'y'])]);
    expect(spaced[0].title).toBe('Choose');
  });

  it('takes the first title when the common start has no colon', () => {
    const g = heavyGroups([item('k1', 'g', 'Left door', ['Q', 'x']), item('k2', 'g', 'Right door', ['Q', 'y'])]);
    expect(g[0].title).toBe('Left door');
  });

  it('gives a lone entry its whole text as the question and no words, its title cut as the rule says', () => {
    const g = heavyGroups([item('k1', 'g', 'Run: it', ['One.', 'Two.'])]);
    expect(g).toEqual([{ groupKey: 'g', title: 'Run', question: ['One.', 'Two.'], options: [{ key: 'k1', words: [] }] }]);
  });

  it('gives no question when the entries share no leading line', () => {
    const g = heavyGroups([item('k1', 'g', 'T: a', ['x']), item('k2', 'g', 'T: b', ['y'])]);
    expect(g[0].question).toEqual([]);
    expect(g[0].options).toEqual([{ key: 'k1', words: ['x'] }, { key: 'k2', words: ['y'] }]);
  });

  it('never reads params or the action', () => {
    const a = { ...item('k1', 'g', 'T: a', ['Q', 'x']), action: 'one-thing', params: { z: '9' } };
    const b = { ...item('k2', 'g', 'T: b', ['Q', 'y']), action: 'another-thing', params: { z: '8' } };
    expect(heavyGroups([a, b])).toEqual(heavyGroups([item('k1', 'g', 'T: a', ['Q', 'x']), item('k2', 'g', 'T: b', ['Q', 'y'])]));
  });

  it('leaves out what is malformed', () => {
    const ok = item('k1', 'g', 'T: a', ['Q', 'x']);
    const junk: unknown[] = [
      null,
      5,
      'x',
      [],
      { ...ok, key: 5 },
      { ...ok, group: undefined },
      { ...ok, title: null },
      { ...ok, text: 'Q' },
      { ...ok, text: ['Q', 5] },
      { ...ok, text: undefined },
    ];
    const g = heavyGroups([junk[0], ok, ...junk.slice(1)] as never);
    expect(g).toHaveLength(1);
    expect(g[0].options).toEqual([{ key: 'k1', words: [] }]);
    expect(g[0].question).toEqual(['Q', 'x']);
    expect(heavyGroups('nope' as never)).toEqual([]);
    expect(heavyGroups(null as never)).toEqual([]);
    expect(heavyGroups([])).toEqual([]);
  });
});

describe('the served copy of the proof', () => {
  it('is heavy/proof.js with its one import line rewritten to ./contract.js, byte for byte', () => {
    const made = readFileSync(here('heavy/proof.js'), 'utf8');
    const served = readFileSync(here('site/public/app/heavy-proof.js'), 'utf8');
    const line = " from '../format/contract.js';";
    expect(made.split(line).length).toBe(2);
    expect(made.replace(line, " from './contract.js';")).toBe(served);
  });
});
