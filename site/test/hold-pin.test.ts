// @vitest-environment happy-dom
// The pin (P15): the first send's request body and the record stored at hold time are byte for byte what they were
// before the Your answers task. The literals below were recorded from the code as it stood before that task.
import { heldList, useIdbFactory } from '../public/app/device-key.js';
import { holdAnswer, resetHoldState, useHold } from '../public/app/answer.js';
import { fakeIdb } from './fake-idb.ts';
import { HOLD, ID, MODES, fakeFetch, fakeVisitKey, itemById, signedFor } from './fake-hold.ts';
import { setVisibility } from './fake-answering.ts';


const NOW = new Date('2026-12-02T12:00:00Z');
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

describe('the hold pin', () => {
  let idb: ReturnType<typeof fakeIdb>;
  let net: ReturnType<typeof fakeFetch>;
  const m = MODES[0]!;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
    idb = fakeIdb();
    net = fakeFetch();
    resetHoldState();
    useIdbFactory(idb.factory);
    useHold({ fetcher: net.fetcher, visitKey: fakeVisitKey(m), answeringChanged: () => {} });
  });
  afterEach(() => {
    setVisibility('visible');
    resetHoldState();
    useHold(null);
    useIdbFactory(null);
    vi.useRealTimers();
  });

  const REV = 'a'.repeat(64);
  const SIG = 'A'.repeat(86);
  const CASES: [string, string, string, string, string][] = [
    [
      'a tap answer',
      'v2-tap',
      'proposed',
      '[{"id":"AAAAAAAAAAAAAAAAAAAA000001","item":"v2-tap","choice":"proposed","text":"No, email only.","at":1796212800000,"state":"held"}]',
      `{"answer":{"id":"AAAAAAAAAAAAAAAAAAAA000001","item":"v2-tap","kind":"tap","choice":"proposed","text":"No, email only.","rev":"${REV}","session":"AAAAAAAAAAAAAAAAAAAA000900","signature":"${SIG}"}}`,
    ],
    [
      'an option answer',
      'v2-confirm',
      'option-1',
      '[{"id":"AAAAAAAAAAAAAAAAAAAA000001","item":"v2-confirm","choice":"option","text":"Blue","at":1796212800000,"state":"held"}]',
      `{"answer":{"id":"AAAAAAAAAAAAAAAAAAAA000001","item":"v2-confirm","kind":"confirmed","choice":"option","text":"Blue","rev":"${REV}","session":"AAAAAAAAAAAAAAAAAAAA000900","signature":"${SIG}"}}`,
    ],
  ];

  it.each(CASES)("the send's request body is byte for byte today's, and the stored record is today's field for field (%s)", async (_name, item, key, record, body) => {
    // Confirmed on a hidden page, which claims nothing: the record is exactly as the Confirm writes it.
    setVisibility('hidden');
    net.answers[0] = HOLD;
    expect(await holdAnswer(signedFor(itemById(item), key, m, 1))).toEqual({ ok: true });
    await flush();
    // The record the hold stored, as the store holds it: today's fields, and the outbox's own (the body to send, the
    // tries made, the claim and its time, the reason of a refusal). The old list reads no outbox record.
    expect(JSON.stringify(await heldList())).toBe('[]');
    expect(JSON.parse(JSON.stringify(idb.dump('held')))).toEqual([
      { ...JSON.parse(record)[0], state: 'held', body, tries: 0, claim: null, claimAt: null, reason: null },
    ]);
    expect((idb.dump('held')[0] as { body: unknown }).body).toBe(body);
    expect(net.calls).toHaveLength(0);
    // Shown 5 s later: the claim is taken then, the record is today's field for field in state sending under this
    // page's claim (a token the page makes), taken at the show, with no try counted yet, and its send is in flight.
    await vi.advanceTimersByTimeAsync(5_000);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    await flush();
    expect(JSON.parse(JSON.stringify(idb.dump('held')))).toEqual([
      { ...JSON.parse(record)[0], state: 'sending', body, tries: 0, claim: expect.stringMatching(/^p\d+-[0-9a-z]+-[0-9a-z]+$/), claimAt: NOW.getTime() + 5_000, reason: null },
    ]);
    expect(net.calls).toHaveLength(1);
    net.release(0);
    await vi.advanceTimersByTimeAsync(60_000);
    await flush();
    const sent = net.calls.filter((c) => c.url === '/api/answers');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.init.body).toBe(body);
    expect(ID(1)).toHaveLength(26);
  });
});
