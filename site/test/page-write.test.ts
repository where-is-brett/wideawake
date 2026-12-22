// @vitest-environment happy-dom
import { makeActions, failureText, WRITE_TIMEOUT_MS } from '../public/app/write.js';

type Call = { url: string; init: any };

function fake(answer: number | 'throw' | 'hang') {
  const calls: Call[] = [];
  const fetcher = (url: string, init?: any) => {
    calls.push({ url, init });
    if (answer === 'throw') return Promise.reject(new TypeError('network'));
    if (answer === 'hang') {
      return new Promise<any>((_, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    return Promise.resolve({ ok: answer < 300, status: answer, json: async () => ({}) });
  };
  return { calls, fetcher };
}

describe('page writes', () => {
  it('holds, lifts and sends with JSON type, same-origin, and the right method and path', async () => {
    const { calls, fetcher } = fake(204);
    const act = makeActions(fetcher, async () => {});
    await act.hold('q 1');
    await act.lift('q 1');
    await act.send('q-1', ' hi ');
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ['PUT', '/api/holds/q%201'],
      ['DELETE', '/api/holds/q%201'],
      ['POST', '/api/chat/q-1'],
    ]);
    expect(calls[2].init.body).toBe('{"text":" hi "}');
    for (const c of calls) {
      expect(c.init.credentials).toBe('same-origin');
      expect(c.init.mode).toBe('same-origin');
      expect(c.init.headers['Content-Type']).toBe('application/json');
      expect(c.init.signal).toBeTruthy();
      expect(Object.keys(c.init.headers).map((k) => k.toLowerCase())).not.toContain('origin');
    }
    expect(calls[1].init.headers['Content-Type']).toBe('application/json');
  });

  it('calls after() once on success and on a 404, and never on another failure', async () => {
    for (const [status, once] of [[201, true], [204, true], [404, true], [422, false], [403, false], [500, false]] as const) {
      const { fetcher } = fake(status);
      const after = vi.fn(async () => {});
      const r = await makeActions(fetcher, after).send('q-1', 'x');
      await new Promise((res) => setTimeout(res, 0));
      expect(after).toHaveBeenCalledTimes(once ? 1 : 0);
      if (status === 404) expect(r).toEqual({ ok: false, reason: 'gone' });
    }
    const thrown = fake('throw');
    const a1 = vi.fn(async () => {});
    await makeActions(thrown.fetcher, a1).hold('q-1');
    await new Promise((res) => setTimeout(res, 0));
    expect(a1).not.toHaveBeenCalled();
    vi.useFakeTimers();
    try {
      const hang = fake('hang');
      const a2 = vi.fn(async () => {});
      const p = makeActions(hang.fetcher, a2).hold('q-1');
      await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
      await p;
      await vi.advanceTimersByTimeAsync(1);
      expect(a2).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the result before the refresh starts, and a failing refresh leaves it ok', async () => {
    const order: string[] = [];
    const after = vi.fn(async () => {
      order.push('refresh');
      throw new Error('refresh failed');
    });
    const p = makeActions(fake(201).fetcher, after).send('q-1', 'x');
    void p.then(() => order.push('result'));
    const r = await p;
    expect(r).toEqual({ ok: true });
    expect(after).not.toHaveBeenCalled();
    await new Promise((res) => setTimeout(res, 0));
    expect(after).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['result', 'refresh']);
  });

  it('maps 422, 404, 403 and 500 to screened, gone, refused, failed', async () => {
    const reasons: Record<number, string> = { 422: 'screened', 404: 'gone', 403: 'refused', 500: 'failed' };
    for (const [status, reason] of Object.entries(reasons)) {
      const { fetcher } = fake(Number(status));
      expect(await makeActions(fetcher, async () => {}).send('q-1', 'x')).toEqual({ ok: false, reason });
    }
    expect(await makeActions(fake(201).fetcher, async () => {}).send('q-1', 'x')).toEqual({ ok: true });
  });

  it('maps a thrown fetch to the try-again line and a 403 to the reload advice', async () => {
    const r = await makeActions(fake('throw').fetcher, async () => {}).send('q-1', 'x');
    expect(r).toEqual({ ok: false, reason: 'failed' });
    expect(failureText('send', 'failed')).not.toMatch(/reload|sign in/i);
    expect(failureText('send', 'refused')).toContain('Reload the page');
  });

  it('times out after 15 s', async () => {
    vi.useFakeTimers();
    try {
      const { fetcher, calls } = fake('hang');
      const p = makeActions(fetcher, async () => {}).send('q-1', 'x');
      await vi.advanceTimersByTimeAsync(14999);
      let settled = false;
      void p.then(() => { settled = true; });
      await Promise.resolve();
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toEqual({ ok: false, reason: 'failed' });
      expect(calls[0].init.signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the exact failure lines', () => {
    expect(failureText('send', 'screened')).toBe('Not sent: it looks like it holds an email address or a phone number. Take that out and send it again.');
    expect(failureText('send', 'gone')).toBe('Not sent: this decision is no longer on the dashboard.');
    expect(failureText('send', 'refused')).toBe('Not sent: the dashboard turned it away. Reload the page to sign in again, then send it.');
    expect(failureText('send', 'failed')).toBe("Not sent: couldn't reach the dashboard. Your message is still here. Try again.");
    for (const kind of ['hold', 'lift'] as const) {
      expect(failureText(kind, 'gone')).toBe('This decision is no longer on the dashboard.');
      expect(failureText(kind, 'refused')).toBe('The dashboard turned it away. Reload the page to sign in again.');
      expect(failureText(kind, 'failed')).toBe("Couldn't reach the dashboard. Try again.");
      expect(failureText(kind, 'screened')).toBe(failureText(kind, 'failed'));
    }
  });
});

describe('the write origin', () => {
  const ORIGIN_SEND = 'Not sent: the dashboard turned this request away (origin check). Your sign-in is fine. Copy your message.';
  const TYPE_SEND = 'Not sent: the dashboard turned this request away (type check). Your sign-in is fine. Copy your message.';
  const ORIGIN_HOLD = 'The dashboard turned this request away (origin check). Your sign-in is fine.';
  const TYPE_HOLD = 'The dashboard turned this request away (type check). Your sign-in is fine.';
  const answers = (status: number, body: string | null, extra: object = {}) => async () => ({
    ok: false,
    status,
    json: async () => {
      if (body === null) throw new SyntaxError('Unexpected end of JSON input');
      return JSON.parse(body);
    },
    ...extra,
  });
  const run = (fetcher: any) => {
    const act = makeActions(fetcher, async () => {});
    return { send: act.send('q-1', 'x'), hold: act.hold('q-1'), lift: act.lift('q-1') };
  };

  it('every write asks for referrerPolicy same-origin', async () => {
    const { calls, fetcher } = fake(204);
    const act = makeActions(fetcher, async () => {});
    await act.hold('q-1');
    await act.lift('q-1');
    await act.send('q-1', 'x');
    expect(calls).toHaveLength(3);
    for (const c of calls) expect(c.init.referrerPolicy).toBe('same-origin');
  });

  it('a 403 with an exact named body gives that reason, and the named lines', async () => {
    for (const [check, sendLine, holdLine] of [['origin', ORIGIN_SEND, ORIGIN_HOLD], ['type', TYPE_SEND, TYPE_HOLD]] as const) {
      const r = run(answers(403, `{"refused":"${check}"}`));
      for (const p of [r.send, r.hold, r.lift]) expect(await p).toEqual({ ok: false, reason: check });
      expect(failureText('send', check)).toBe(sendLine);
      expect(failureText('hold', check)).toBe(holdLine);
      expect(failureText('lift', check)).toBe(holdLine);
    }
  });

  it('a bare 403, a 401, an opaque redirect, {"refused":"other"} and broken JSON keep the refused line', async () => {
    const cases = [
      answers(403, '{}'),
      answers(403, null),
      answers(403, '{"refused":"other"}'),
      answers(403, '{"refused":"origin","x":1}'),
      answers(403, '"origin"'),
      answers(403, '{"refused":["origin"]}'),
      answers(401, '{"refused":"origin"}'),
      answers(0, '{"refused":"origin"}', { type: 'opaqueredirect' }),
    ];
    for (const c of cases) {
      const r = run(c);
      for (const p of [r.send, r.hold, r.lift]) expect(await p).toEqual({ ok: false, reason: 'refused' });
    }
    expect(failureText('send', 'refused')).toBe('Not sent: the dashboard turned it away. Reload the page to sign in again, then send it.');
    expect(failureText('hold', 'refused')).toBe('The dashboard turned it away. Reload the page to sign in again.');
  });

  it('a body that cannot be read in time does not hold the result', async () => {
    const fetcher = async () => ({ ok: false, status: 403, json: () => new Promise<never>(() => {}) });
    vi.useFakeTimers();
    try {
      const p = makeActions(fetcher as any, async () => {}).send('q-1', 'x');
      await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS + 1);
      expect(await p).toEqual({ ok: false, reason: 'refused' });
    } finally {
      vi.useRealTimers();
    }
  });
});
