import { BASE, FIRST, SECOND, flush, madeUpToken, manualClock, noValueIn } from './net-world.ts';
import { siteClient } from './site.ts';
import type { SiteClient } from './site.ts';
import type { Reply } from './desk-ports.ts';

const LIMIT = 60_000;
const KB = 1024;
/** What every made-up answer holds, so that a look through the log finds an answer's text. */
const ANSWER_WORDS = 'MADEUPANSWER';
const ID = `01${'0'.repeat(24)}`;
const REPLY: Reply = { id: ID, chat: 'v2-tap', text: 'It is on.', answers: [ID], card: null };
const WAITING = { chats: [], others: [], cards: [], sessions: [], more: false };

interface Asked { url: string; init: RequestInit }
type Answer = (asked: Asked) => Response | Promise<Response>;

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const raw = (status: number, body: string): Response => new Response(body, { status });
const never = <T>(): Promise<T> => new Promise<T>(() => {});

/** A body that gives `first` and then never ends, or breaks. */
const broken = (status: number, first: string, then: 'never' | 'breaks', signal?: AbortSignal | null): Response =>
  new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode(first));
        signal?.addEventListener('abort', () => c.error(signal.reason));
      },
      pull(c) {
        if (then === 'breaks') c.error(new Error(`${ANSWER_WORDS}: cut`));
      },
    }),
    { status },
  );

let written: unknown[] = [];
let clients: SiteClient[] = [];
afterEach(() => {
  for (const c of clients.splice(0)) c.close();
  noValueIn(written);
  for (const w of written) expect(String(w)).not.toContain(ANSWER_WORDS);
  written = [];
});

function setUp(answer: Answer = () => json(200, {}), base = BASE) {
  const clock = manualClock();
  const tok = madeUpToken();
  const log: string[] = [];
  const asked: Asked[] = [];
  const h = { clock, tok, log, asked, answer, site: null as unknown as SiteClient };
  const fetching = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const a = { url: String(url), init };
    asked.push(a);
    return h.answer(a);
  }) as typeof fetch;
  h.site = siteClient({ base, token: tok, fetch: fetching, after: clock.after, log: (l) => (log.push(l), written.push(l)) });
  clients.push(h.site);
  return h;
}
type World =ReturnType<typeof setUp>;

/** The error a call fails with; it is kept for the look through what was written. */
async function failureOf(call: Promise<unknown>): Promise<Error> {
  const e = await call.then(
    () => {
      throw new Error('the call did not fail');
    },
    (error: Error) => error,
  );
  written.push(e.message, String(e.stack), String(e.cause));
  return e;
}

/** How a call ended, for a look before and after time has passed. */
function watch<T>(call: Promise<T>) {
  const h = { done: false, value: undefined as T | undefined, error: undefined as Error | undefined };
  void call.then(
    (value) => Object.assign(h, { done: true, value }),
    (error: Error) => {
      written.push(error.message, String(error.stack), String(error.cause));
      Object.assign(h, { done: true, error });
    },
  );
  return h;
}

const SENDS = [
  ['reply', (s: World) => s.site.reply(REPLY), { id: ID }],
  ['stopped', (s: World) => s.site.stopped([{ id: ID, again: null }], 'time'), { marked: 1 }],
] as const;
const ASKS = [
  ['waiting', (s: World) => s.site.waiting(), WAITING],
  ['read', (s: World) => s.site.read([ID]), { read: [ID], stopped: [] }],
] as const;
const ALL = [...ASKS, ...SENDS];

describe('the address', () => {
  const BAD = ['http://site.example.test/mac', 'https://who@site.example.test/mac', 'https://who:word@site.example.test/mac', 'https://site.example.test/mac?a=1', 'https://site.example.test/mac#a', 'not an address'];
  for (const base of BAD) {
    test(`${base} is refused at once`, () => {
      expect(() => setUp(undefined, base)).toThrow(/address/);
    });
  }
});

describe('each request', () => {
  const EXPECTED = [
    ['waiting', 'GET', '/live/waiting', undefined],
    ['read', 'POST', '/live/read', { messages: [ID] }],
    ['reply', 'POST', '/live/replies', REPLY],
    ['stopped', 'POST', '/live/stopped', { messages: [{ id: ID, again: null }], reason: 'time' }],
  ] as const;
  for (const [name, method, path, body] of EXPECTED) {
    test(`${name}: the route, the token in its headers, no redirect followed, a signal`, async () => {
      const [, call, good] = ALL.find((c) => c[0] === name)!;
      const h = setUp(() => json(200, good));
      await call(h);
      expect(h.asked).toHaveLength(1);
      const { url, init } = h.asked[0]!;
      expect([url, init.method ?? 'GET', init.redirect]).toEqual([BASE + path, method, 'manual']);
      expect(init.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(init.headers);
      expect([headers.get('CF-Access-Client-Id'), headers.get('CF-Access-Client-Secret')]).toEqual([FIRST.id, FIRST.secret]);
      expect(init.body === undefined ? undefined : JSON.parse(String(init.body))).toEqual(body);
      if (body !== undefined) expect(headers.get('Content-Type')).toBe('application/json');
      expect(h.clock.timers()).toBe(0);
    });
  }

  test('the address of one project of several', async () => {
    const h = setUp(() => json(200, WAITING), 'https://site.example.test/mac/p/demo');
    await h.site.waiting();
    expect(h.asked[0]!.url).toBe('https://site.example.test/mac/p/demo/live/waiting');
  });

  test('the token is asked for each time, so that a new one is used', async () => {
    const h = setUp(() => json(200, WAITING));
    await h.site.waiting();
    h.tok.pair = SECOND;
    await h.site.waiting();
    expect(new Headers(h.asked[1]!.init.headers).get('CF-Access-Client-Secret')).toBe(SECOND.secret);
  });
});

describe('what an answer means', () => {
  for (const [name, call, good] of SENDS) {
    for (const status of [200, 201]) {
      test(`${name}: ${status} with the route's body is taken`, async () => {
        const h = setUp(() => json(status, good));
        expect(await call(h)).toBe('taken');
      });
    }
    for (const [what, answer] of [['another body', () => json(200, { ok: true })], ['a page', () => raw(200, `<p>${ANSWER_WORDS}</p>`)], ['no body', () => raw(201, '')]] as const) {
      test(`${name}: 200 or 201 with ${what} is later`, async () => {
        expect(await call(setUp(answer))).toBe('later');
      });
    }
    test(`${name}: 409 is refused`, async () => {
      expect(await call(setUp(() => json(409, { error: ANSWER_WORDS })))).toBe('refused');
    });
    test(`${name}: 422 is refused, and later where its body says guard`, async () => {
      expect(await call(setUp(() => json(422, { error: 'text' })))).toBe('refused');
      expect(await call(setUp(() => raw(422, ANSWER_WORDS)))).toBe('refused');
      expect(await call(setUp(() => json(422, { error: 'guard' })))).toBe('later');
    });
    test(`${name}: a 422 whose body breaks off or is too long is later, since it may say guard`, async () => {
      expect(await call(setUp(() => broken(422, '{"error":"gu', 'breaks')))).toBe('later');
      expect(await call(setUp(() => raw(422, 'x'.repeat(64 * KB + 1))))).toBe('later');
    });
    for (const status of [204, 400, 404, 413, 429, 500, 502, 503]) {
      test(`${name}: ${status} is later`, async () => {
        expect(await call(setUp(() => new Response(status === 204 ? null : ANSWER_WORDS, { status })))).toBe('later');
      });
    }
    test(`${name}: no answer at all is later`, async () => {
      const h = setUp(() => {
        throw new TypeError(`${ANSWER_WORDS} ${FIRST.secret}`);
      });
      expect(await call(h)).toBe('later');
    });
  }

  for (const [name, call, good] of ASKS) {
    test(`${name}: the body of the route's shape`, async () => {
      expect(await call(setUp(() => json(200, good)))).toEqual(good);
    });
    for (const status of [201, 204, 404, 409, 422, 500, 503]) {
      test(`${name}: ${status} fails the call, with the status and nothing of the answer`, async () => {
        const h = setUp(() => new Response(status === 204 ? null : JSON.stringify({ error: ANSWER_WORDS }), { status }));
        expect((await failureOf(call(h))).message).toContain(String(status));
      });
    }
    test(`${name}: no answer at all fails the call`, async () => {
      const h = setUp(() => {
        throw new TypeError(`${ANSWER_WORDS} ${FIRST.secret}`);
      });
      await failureOf(call(h));
    });
    test(`${name}: a body cut in the middle, or no JSON, fails the call`, async () => {
      await failureOf(call(setUp(() => broken(200, JSON.stringify(good).slice(0, 9), 'breaks'))));
      await failureOf(call(setUp(() => raw(200, JSON.stringify(good).slice(0, 9)))));
      await failureOf(call(setUp(() => raw(200, `<p>${ANSWER_WORDS}</p>`))));
    });
  }

  const NOT_WAITING: [string, unknown][] = [
    ['a list', []], ['null', null], ['a number', 1],
    ['chats that are no list', { ...WAITING, chats: {} }],
    ['a chat of another shape', { ...WAITING, chats: [{ chat: 'v2-tap' }] }],
    ...Object.keys(WAITING).map((k): [string, unknown] => [`no ${k}`, Object.fromEntries(Object.entries(WAITING).filter(([key]) => key !== k))]),
  ];
  for (const [name, body] of NOT_WAITING) {
    test(`waiting: ${name} is no list of what waits`, async () => {
      await failureOf(setUp(() => json(200, body)).site.waiting());
    });
  }

  for (const body of [[], { read: [] }, { stopped: [] }, { read: ID, stopped: [] }, { read: [1], stopped: [] }]) {
    test(`read: ${JSON.stringify(body)} is not two lists of ids`, async () => {
      await failureOf(setUp(() => json(200, body)).site.read([ID]));
    });
  }
});

describe('how long a body may be', () => {
  /** The body with blanks after it, `size` bytes in all. */
  const padded = (body: unknown, size: number): Response => raw(200, JSON.stringify(body).padEnd(size));

  test('what waits: 4 MB, and no byte more', async () => {
    expect(await setUp(() => padded(WAITING, 4 * KB * KB)).site.waiting()).toEqual(WAITING);
    await failureOf(setUp(() => padded(WAITING, 4 * KB * KB + 1)).site.waiting());
  });

  test('all else: 64 KB, and no byte more', async () => {
    const good = { read: [], stopped: [] };
    expect(await setUp(() => padded(good, 64 * KB)).site.read([ID])).toEqual(good);
    await failureOf(setUp(() => padded(good, 64 * KB + 1)).site.read([ID]));
    expect(await setUp(() => padded({ id: ID }, 64 * KB + 1)).site.reply(REPLY)).toBe('later');
  });

  test('a body that goes on for ever is left at the size', async () => {
    let pulled = 0;
    let cancelled = false;
    const h = setUp(() => new Response(new ReadableStream({ pull: (c) => (pulled++, c.enqueue(new Uint8Array(KB).fill(32))), cancel: () => void (cancelled = true) }), { status: 200 }));
    await failureOf(h.site.read([ID]));
    await flush();
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(80);
  });
});

describe('every call ends within 60 seconds', () => {
  for (const [name, call, good] of ALL) {
    const sends = name === 'reply' || name === 'stopped';
    const ends = (w: ReturnType<typeof watch>): unknown => (sends ? w.value : w.error !== undefined);
    const want = sends ? 'later' : true;

    test(`${name}: no answer`, async () => {
      // This fetch does not heed its signal: the call ends all the same.
      const h = setUp(() => never<Response>());
      const w = watch<unknown>(call(h));
      await h.clock.pass(LIMIT - 1);
      expect(w.done).toBe(false);
      await h.clock.pass(1);
      expect([w.done, ends(w)]).toEqual([true, want]);
      expect([h.asked[0]!.init.signal!.aborted, h.clock.timers()]).toEqual([true, 0]);
    });

    test(`${name}: a body that never ends`, async () => {
      const h = setUp((a) => broken(200, '{', 'never', a.init.signal));
      const w = watch<unknown>(call(h));
      await h.clock.pass(LIMIT);
      expect([w.done, ends(w), h.clock.timers()]).toEqual([true, want, 0]);
    });

    test(`${name}: an answer that comes after the limit changes nothing`, async () => {
      let answer!: (r: Response) => void;
      const h = setUp(() => new Promise<Response>((r) => (answer = r)));
      const w = watch<unknown>(call(h));
      await h.clock.pass(LIMIT);
      const before = [w.value, w.error, h.log.length, h.tok.refusals];
      answer(json(403, good));
      await flush();
      expect([w.value, w.error, h.log.length, h.tok.refusals]).toEqual(before);
    });
  }

  test('the computer slept: the call ends at the first look', async () => {
    const h = setUp(() => never<Response>());
    const w = watch(h.site.reply(REPLY));
    await flush();
    await h.clock.jump(10 * LIMIT);
    expect(w.value).toBe('later');
  });

  test('a body that does not heed the signal is let go at the limit', async () => {
    let cancelled = false;
    const h = setUp(() => new Response(new ReadableStream({ cancel: () => void (cancelled = true) }), { status: 200 }));
    const w = watch(h.site.read([ID]));
    await h.clock.pass(LIMIT);
    expect([w.done, cancelled]).toEqual([true, true]);
  });

  test('a token that comes after the limit makes no request', async () => {
    const h = setUp();
    let give!: () => void;
    h.tok.get = () => new Promise((r) => (give = () => r(FIRST)));
    const w = watch(h.site.reply(REPLY));
    await h.clock.pass(LIMIT);
    give();
    await flush();
    expect([w.value, h.asked.length]).toEqual(['later', 0]);
  });

  test('two calls at once each have their own limit', async () => {
    const h = setUp(() => never<Response>());
    const first = watch(h.site.reply(REPLY));
    await h.clock.pass(LIMIT / 2);
    const second = watch(h.site.reply(REPLY));
    await h.clock.pass(LIMIT / 2);
    expect([first.done, second.done]).toEqual([true, false]);
    await h.clock.pass(LIMIT / 2);
    expect(second.done).toBe(true);
  });

  test('close ends the calls under way, and no call after it asks the site', async () => {
    const h = setUp(() => never<Response>());
    const asked = watch(h.site.waiting());
    const sent = watch(h.site.reply(REPLY));
    await flush();
    h.site.close();
    await flush();
    expect([asked.error !== undefined, sent.value, h.clock.timers()]).toEqual([true, 'later', 0]);
    expect(h.asked.every((a) => a.init.signal!.aborted)).toBe(true);
    await failureOf(h.site.read([ID]));
    expect(await h.site.stopped([{ id: ID, again: null }], 'time')).toBe('later');
    expect(h.asked).toHaveLength(2);
  });
});

describe('a token the site does not take', () => {
  const REFUSALS: [string, Answer][] = [
    ['401', () => json(401, { error: ANSWER_WORDS })],
    ['403', () => raw(403, ANSWER_WORDS)],
    ...[301, 302, 303, 307, 308].map((s): [string, Answer] => [String(s), () => new Response(null, { status: s, headers: { Location: `https://elsewhere.example.test/${ANSWER_WORDS}` } })]),
    // What a fetch gives that hides where a redirect goes: no status at all.
    ['a hidden redirect', () => ({ type: 'opaqueredirect', status: 0, ok: false, headers: new Headers(), body: null }) as unknown as Response],
    // A redirect to a page that says 200: whoever follows it takes the page for a yes.
    ['a redirect to a page that says 200', (a) => (a.init.redirect === 'manual' ? new Response(null, { status: 302, headers: { Location: '/sign-in' } }) : json(200, { id: ID, marked: 1 }))],
  ];
  for (const [name, answer] of REFUSALS) {
    for (const [call, run] of ALL) {
      test(`${call}: ${name} is a refusal of the token`, async () => {
        const h = setUp(answer);
        if (call === 'reply' || call === 'stopped') expect(await run(h)).toBe('later');
        else await failureOf(run(h));
        expect([h.tok.refusals, h.log.length, h.asked.length]).toEqual([1, 1, 1]);
      });
    }
  }

  test('said once, however often, and said again after it has worked in between', async () => {
    const h = setUp(() => json(403, {}));
    for (let i = 0; i < 5; i++) await h.site.reply(REPLY);
    expect([h.log.length, h.tok.refusals]).toEqual([1, 5]);
    h.answer = () => json(201, { id: ID });
    await h.site.reply(REPLY);
    h.answer = () => json(403, {});
    await h.site.reply(REPLY);
    expect(h.log.filter((l) => l === h.log[0])).toHaveLength(2);
  });

  test('with no token there is no request', async () => {
    const h = setUp();
    h.tok.pair = null;
    await failureOf(h.site.waiting());
    await failureOf(h.site.read([ID]));
    expect(await h.site.reply(REPLY)).toBe('later');
    expect(await h.site.stopped([{ id: ID, again: null }], 'time')).toBe('later');
    expect([h.asked.length, h.clock.timers()]).toEqual([0, 0]);
  });
});

describe('at its edges', () => {
  test('a reply is taken only where the answer names that reply', async () => {
    for (const id of [`02${'0'.repeat(24)}`, '', 5, null]) {
      for (const status of [200, 201]) expect(await setUp(() => json(status, { id })).site.reply(REPLY)).toBe('later');
    }
  });

  test('marked is a whole number', async () => {
    for (const marked of ['1', 1.5, null, true]) {
      expect(await setUp(() => json(200, { marked })).site.stopped([{ id: ID, again: null }], 'time')).toBe('later');
    }
  });

  const WORDS: [number, string][] = [
    [401, 'the site did not take the token: status 401'],
    [302, 'the site did not take the token: status 302'],
    // The site also answers so where its routes for the Mac are off.
    [403, 'the site did not take the token, or its routes for the Mac are off: status 403'],
  ];
  for (const [status, words] of WORDS) {
    test(`what the log says of a ${status}`, async () => {
      const h = setUp(() => new Response(null, { status }));
      await h.site.reply(REPLY);
      expect(h.log).toEqual([words]);
    });
  }

  test('the body of a refusal is let go unread', async () => {
    let cancelled = false;
    const h = setUp(() => new Response(new ReadableStream({ cancel: () => void (cancelled = true) }), { status: 403 }));
    expect(await h.site.reply(REPLY)).toBe('later');
    await flush();
    expect(cancelled).toBe(true);
  });

  test('a slash at the end of the address is not doubled', async () => {
    const h = setUp(() => json(200, WAITING), `${BASE}/`);
    await h.site.waiting();
    expect(h.asked[0]!.url).toBe(`${BASE}/live/waiting`);
  });

  test('a call that is over is kept no longer: close does not reach it', async () => {
    const h = setUp(() => json(200, WAITING));
    for (let i = 0; i < 3; i++) await h.site.waiting();
    h.answer = () => {
      throw new TypeError('made up');
    };
    await failureOf(h.site.waiting());
    h.site.close();
    expect(h.asked.map((a) => a.init.signal!.aborted)).toEqual([false, false, false, false]);
  });
});
