// The site's heavy routes, over the in-memory world with a made-up passkey: display, id, approve, Undo, the Mac's two
// routes, the waiting body and its held wait, the pulse bumps, and the gates. Every /api call is signed by the session
// key, as the lock requires. Pause and Resume were dropped: no route exists, and the store's pause is dormant.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resumeText, parseApproval } from '../../heavy/proof.js';
import { ORIGIN, entryOf, hashOf, heavyWorld, idOf, HOST, P, START } from './heavy-world.ts';
import type { HeavyWorld } from './heavy-world.ts';

const SEC = 1000;
const MIN = 60 * SEC;
const COURIER = { 'Wideawake-Courier': '2' };
const HEAVY_ASKED = { 'Wideawake-Courier': '2', 'Wideawake-Heavy': '1' };
const TODAY = '{"messages":0,"answers":0,"pendingKey":0}';
const FINAL_STEP_QUERIES = 8;
const MAC_QUERY_CAP = 40;
const APPROVAL_KEYS = ['action', 'authenticatorData', 'clientDataJSON', 'from', 'id', 'params', 'project', 'signature', 'text', 'textHash'];

type J = Record<string, unknown>;
const json = async (r: Response): Promise<J> => (await r.json()) as J;
const tick = (ms: number): void => {
  vi.setSystemTime(Date.now() + ms);
};
const iso = (ms: number): string => new Date(Date.parse(START) + ms).toISOString();

interface HeavyBlock {
  items: { key: string }[];
  records: { id: string; key: string; state: string; withdrawnBy: string | null; deliveredAt: string | null; handedAt: string | null }[];
  pausedSince: string | null;
}
const heavyBlock = async (w: HeavyWorld): Promise<HeavyBlock> => (await w.state()).heavy as HeavyBlock;
const approvedCount = (w: HeavyWorld): unknown => w.one('SELECT COUNT(*) AS n FROM heavy_approvals WHERE approved_at IS NOT NULL');
const handed = async (w: HeavyWorld): Promise<J[]> => ((await json(await w.mac('GET', '/mac/heavy'))).approvals as J[]);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(START));
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the setting and the gates', () => {
  const API: [string, string, unknown][] = [
    ['POST', '/api/heavy/ids', { key: 'a'.repeat(64) }],
    ['POST', '/api/heavy/approve', {}],
    ['POST', '/api/heavy/withdraw', { id: idOf(7) }],
  ];
  const MAC: [string, string, unknown][] = [
    ['GET', '/mac/heavy', undefined],
    ['POST', '/mac/heavy-receipts', { ids: [] }],
  ];

  // The convention of the other settings: only the text `on` switches a setting on.
  it.each([undefined, 'On', 'ON', 'true', '1', 'yes', 'off', ''])('HEAVY=%s: every heavy route gives 404 to a correctly signed request', async (value) => {
    const w = await heavyWorld({ env: { HEAVY: value } });
    for (const [method, path, body] of API) expect((await w.api(method, path, body)).status, `${method} ${path}`).toBe(404);
    for (const [method, path, body] of MAC) expect((await w.mac(method, path, body)).status, `${method} ${path}`).toBe(404);
  });

  it('HEAVY on with ANSWERS off: the /api routes give 401 locked, the /mac routes 404, a display with heavy 422', async () => {
    const w = await heavyWorld({ env: { ANSWERS: undefined } });
    for (const [method, path, body] of API) {
      const res = await w.api(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(401);
      expect(await json(res)).toEqual({ refused: 'locked', reason: 'none' });
    }
    for (const [method, path, body] of MAC) expect((await w.mac(method, path, body)).status, `${method} ${path}`).toBe(404);
    const e = await entryOf();
    const res = await w.putDisplay([e]);
    expect(res.status).toBe(422);
    expect(await json(res)).toEqual({ error: 'heavy-off' });
  });

  it('with HEAVY and ANSWERS on, a signed POST to /api/pause, /api/resume/ids and /api/resume each gives 404', async () => {
    const w = await heavyWorld();
    for (const path of ['/api/pause', '/api/resume/ids', '/api/resume']) {
      expect((await w.api('POST', path, {})).status, path).toBe(404);
    }
  });

  it('the Mac routes sit behind the Mac caller: a reader and no sign-in are refused', async () => {
    const w = await heavyWorld();
    for (const [method, path, body] of MAC) {
      expect((await w.as('owner', method, path, body)).status, `owner ${method} ${path}`).toBe(403);
      expect((await w.as('sam', method, path, body)).status, `sam ${method} ${path}`).toBe(403);
    }
    expect((await w.as('mac', 'POST', '/api/heavy/ids', { key: 'a'.repeat(64) })).status).toBe(403);
    const e = await entryOf();
    await w.putDisplay([e]);
    const res = await w.api('POST', '/api/heavy/ids', { key: e.key }, {}, 'sam');
    expect(res.status).toBe(403);
  });

  // With HEAVY off every caller gets what an unknown path gives. Behind the lock a second reader is refused before any route.
  it.each([undefined, 'off'])('HEAVY=%s: the second reader gets what an unknown /api path gives, and the Mac what an unknown /mac path gives', async (value) => {
    const w = await heavyWorld({ env: { HEAVY: value } });
    const unknown = await w.api('POST', '/api/nothing-here', { key: 'a'.repeat(64) }, {}, 'sam');
    const heavy = await w.api('POST', '/api/heavy/ids', { key: 'a'.repeat(64) }, {}, 'sam');
    expect(unknown.status).toBe(403);
    expect(await json(unknown.clone())).toEqual({ refused: 'owner-only' });
    expect(heavy.status).toBe(unknown.status);
    expect(await heavy.text()).toBe(await unknown.text());
    const macUnknown = await w.mac('GET', '/mac/nothing-here');
    const macHeavy = await w.mac('GET', '/mac/heavy');
    expect(macHeavy.status).toBe(macUnknown.status);
    expect(await macHeavy.text()).toBe(await macUnknown.text());
    const owner = await w.api('POST', '/api/heavy/ids', { key: 'a'.repeat(64) });
    expect(owner.status).toBe(404);
  });

  it('an unsigned /api heavy call is refused by the lock before the route', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const res = await w.as('owner', 'POST', '/api/heavy/ids', { key: e.key }, { Origin: ORIGIN });
    expect(res.status).toBe(401);
    expect(await json(res)).toEqual({ refused: 'locked', reason: 'none' });
  });
});

describe('the display', () => {
  it('stores the entries; the state shows them, an empty record and no pause', async () => {
    const w = await heavyWorld();
    const a = await entryOf();
    const b = await entryOf({ params: { round: 'r-2', rev: 'r1', option: '2' }, group: 'round-2' });
    expect((await w.putDisplay([a, b])).status).toBe(204);
    const h = await heavyBlock(w);
    expect(h.items.map((i) => i.key).sort()).toEqual([a.key, b.key].sort());
    expect(h.records).toEqual([]);
    expect(h.pausedSince).toBe(null);
    expect((await w.putDisplay([a])).status).toBe(204);
    expect((await heavyBlock(w)).items.map((i) => i.key)).toEqual([a.key]);
  });

  it('the state has no heavy block while HEAVY is off', async () => {
    const w = await heavyWorld({ env: { HEAVY: undefined } });
    const s = await w.state();
    expect('heavy' in s).toBe(false);
    expect((await w.putDisplay([])).status).toBe(204);
  });

  it('the state block pausedSince is the constant null: the store is never asked, even when it is paused', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    expect(await w.heavy.pause(P)).toBe('ok');
    expect((await heavyBlock(w)).pausedSince).toBe(null);
    w.log.length = 0;
    await w.state();
    expect(w.log.filter((sql) => /\bpaused\b/.test(sql))).toEqual([]);
  });

  it('Review Focus 4: a display with heavy at a site with HEAVY off is refused, and the old display stays up', async () => {
    const w = await heavyWorld({ env: { HEAVY: undefined } });
    const before = await w.state();
    const e = await entryOf();
    const res = await w.putDisplay([e]);
    expect(res.status).toBe(422);
    expect(await json(res)).toEqual({ error: 'heavy-off' });
    const after = await w.state();
    expect(after.display).toEqual(before.display);
    expect(after.receivedAt).toEqual(before.receivedAt);
    expect((after.display as J).heavy).toBeUndefined();
  });

  it('an entry whose key is not the one the site computes is refused (heavy-key), and nothing is stored', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    const before = await w.state();
    const res = await w.putDisplay([{ ...e, key: 'f'.repeat(64) }]);
    expect(res.status).toBe(422);
    expect(await json(res)).toEqual({ error: 'heavy-key' });
    expect(await w.state()).toEqual(before);
    expect(w.one('SELECT COUNT(*) AS n FROM heavy_items')).toEqual({ n: 0 });
  });

  it('a text of 16 385 bytes is refused at the display, and 16 384 passes', async () => {
    const w = await heavyWorld();
    const before = await w.state();
    const big = await entryOf({ text: ['a'.repeat(8000), 'a'.repeat(8000), 'a'.repeat(385)] });
    const res = await w.putDisplay([big]);
    expect(res.status).toBe(422);
    expect(String((await json(res)).error)).toMatch(/text-size/);
    expect((await w.state()).display).toEqual(before.display);
    const ok = await entryOf({ text: ['a'.repeat(8000), 'a'.repeat(8000), 'a'.repeat(384)] });
    expect((await w.putDisplay([ok])).status).toBe(204);
  });
});

describe('the full path', () => {
  it('display, id, approve, the hold, the hand-over until a receipt, then never', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    expect((await w.putDisplay([e])).status).toBe(204);

    const issued = await w.issueId(e.key);
    expect(issued.status).toBe(201);
    const got = await json(issued);
    expect(got).toEqual({ id: expect.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/), from: START, rpId: HOST });

    const a = await w.approveId(got.id as string, got.from as string, e);
    expect(a.res.status).toBe(201);
    expect(await json(a.res)).toEqual({ id: got.id, holdUntil: iso(MIN) });

    tick(MIN - 1);
    expect(await handed(w)).toEqual([]);
    tick(1);
    const first = await handed(w);
    expect(first).toHaveLength(1);
    expect(Object.keys(first[0]!).sort()).toEqual(APPROVAL_KEYS);
    expect(first[0]).toEqual({
      id: got.id,
      project: P,
      action: e.action,
      params: e.params,
      text: e.text,
      textHash: await hashOf(e),
      from: START,
      authenticatorData: a.body.authenticatorData,
      clientDataJSON: a.body.clientDataJSON,
      signature: a.body.signature,
    });
    expect(parseApproval(first[0])).not.toBe(null);

    // A read does not deliver: it is handed again, and the record is not Delivered.
    tick(5 * SEC);
    expect(await handed(w)).toHaveLength(1);
    let rec = (await heavyBlock(w)).records[0]!;
    expect(rec).toMatchObject({ id: got.id, state: 'approved', deliveredAt: null });
    expect(rec.handedAt).not.toBe(null);

    const receipt = await w.mac('POST', '/mac/heavy-receipts', { ids: [got.id] });
    expect(receipt.status).toBe(204);
    expect(await handed(w)).toEqual([]);
    tick(MIN);
    expect(await handed(w)).toEqual([]);
    rec = (await heavyBlock(w)).records[0]!;
    expect(rec.state).toBe('delivered');
    expect(rec.deliveredAt).not.toBe(null);
  });

  it('an item gone after its approval is still handed over, with its stored text', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const a = await w.approve(e);
    expect(a.res.status).toBe(201);
    expect((await w.putDisplay([])).status).toBe(204);
    expect((await heavyBlock(w)).items).toEqual([]);
    tick(MIN + SEC);
    const got = await handed(w);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ id: a.id, action: e.action, text: e.text });
  });

  it('two approvals of two groups are both handed over after their holds', async () => {
    const w = await heavyWorld();
    const a = await entryOf();
    const b = await entryOf({ params: { round: 'r-2', rev: 'r1', option: '2' }, group: 'round-2' });
    await w.putDisplay([a, b]);
    expect((await w.approve(a)).res.status).toBe(201);
    tick(10 * SEC);
    expect((await w.approve(b)).res.status).toBe(201);
    tick(MIN - 10 * SEC);
    expect(await handed(w)).toHaveLength(1);
    tick(10 * SEC);
    expect(await handed(w)).toHaveLength(2);
  });

  it('Undo inside the hold withdraws it; late it is 409; an unknown id is 404', async () => {
    const w = await heavyWorld();
    const a = await entryOf();
    const b = await entryOf({ params: { round: 'r-2', rev: 'r1', option: '2' }, group: 'round-2' });
    await w.putDisplay([a, b]);
    const first = await w.approve(a);
    tick(30 * SEC);
    const undo = await w.api('POST', '/api/heavy/withdraw', { id: first.id });
    expect(undo.status).toBe(204);
    expect((await w.api('POST', '/api/heavy/withdraw', { id: first.id })).status).toBe(404);
    expect((await w.api('POST', '/api/heavy/withdraw', { id: idOf(9999) })).status).toBe(404);
    expect((await heavyBlock(w)).records[0]).toMatchObject({ id: first.id, state: 'withdrawn', withdrawnBy: 'undo' });
    tick(MIN);
    expect(await handed(w)).toEqual([]);

    const second = await w.approve(b);
    tick(61 * SEC);
    const late = await w.api('POST', '/api/heavy/withdraw', { id: second.id });
    expect(late.status).toBe(409);
    expect(await json(late)).toEqual({ error: 'late' });
  });

  it('an approve body of the largest text passes the lock gate and is approved', async () => {
    const w = await heavyWorld();
    // 16 384 bytes of quotes: each is two bytes in the body, so the body is well over 32 000 bytes.
    const e = await entryOf({ text: ['"'.repeat(8000), '"'.repeat(8000), '"'.repeat(384)] });
    expect((await w.putDisplay([e])).status).toBe(204);
    const a = await w.approve(e);
    expect(a.bytes).toBeGreaterThan(32_768);
    expect(a.bytes).toBeLessThanOrEqual(65_536);
    expect(a.res.status).toBe(201);
  });

  // 18 is what fits the route's 40 queries: the ready read is 2, and each handed item is 2 more (its guard read and its row).
  it('the Mac hands over at most 18 in one request of at most 40 queries; the rest come on the next fetch; a receipt for an id never handed over changes nothing', async () => {
    const w = await heavyWorld();
    const entries = await Promise.all(
      Array.from({ length: 21 }, (_, i) => entryOf({ params: { round: `r-${i}`, rev: 'r1', option: '2' }, group: `round-${i}` })),
    );
    await w.putDisplay(entries);
    for (const [i, e] of entries.entries()) {
      const id = idOf(2000 + i);
      expect(await w.heavy.issue(P, e.key, id)).toEqual({ from: iso(i * SEC) });
      expect(await w.heavy.approve(P, id, await hashOf(e), { authenticatorData: 'a'.repeat(60), clientDataJSON: 'c'.repeat(20), signature: 's'.repeat(20) })).toBe('ok');
      tick(SEC);
    }
    tick(MIN);
    const got = await handed(w);
    expect(got).toHaveLength(18);
    expect(w.queries()).toBeLessThanOrEqual(40);
    // The nineteenth was never handed over: its receipt is accepted and does nothing.
    const last = idOf(2020);
    expect((await w.mac('POST', '/mac/heavy-receipts', { ids: [last] })).status).toBe(204);
    expect((await heavyBlock(w)).records.find((r) => r.id === last)).toMatchObject({ state: 'approved', deliveredAt: null });
    expect((await w.mac('POST', '/mac/heavy-receipts', { ids: got.map((x) => x.id) })).status).toBe(204);
    expect((await handed(w)).map((x) => x.id)).toEqual([idOf(2018), idOf(2019), last]);
  });

  it('a receipt body is at most 20 ids of text', async () => {
    const w = await heavyWorld();
    const ids = Array.from({ length: 21 }, (_, i) => idOf(3000 + i));
    expect((await w.mac('POST', '/mac/heavy-receipts', { ids })).status).toBe(400);
    expect((await w.mac('POST', '/mac/heavy-receipts', { ids: [1] })).status).toBe(400);
    expect((await w.mac('POST', '/mac/heavy-receipts', {})).status).toBe(400);
    expect((await w.mac('POST', '/mac/heavy-receipts', { ids: ids.slice(0, 20) })).status).toBe(204);
  });

  it('with CHECK_OFF on and the mode off, an id is refused (check-off)', async () => {
    const w = await heavyWorld({ mode: 'off' });
    const e = await entryOf();
    expect((await w.putDisplay([e])).status).toBe(204);
    const res = await w.issueId(e.key);
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: 'check-off' });
  });

  it('an id is refused for an unknown or gone key (404) and a malformed body (400)', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    expect((await w.issueId('b'.repeat(64))).status).toBe(404);
    expect((await w.api('POST', '/api/heavy/ids', { key: 'short' })).status).toBe(400);
    expect((await w.api('POST', '/api/heavy/ids', {})).status).toBe(400);
    expect((await w.api('POST', '/api/heavy/ids', { key: e.key, extra: 1 })).status).toBe(400);
    await w.putDisplay([]);
    expect((await w.issueId(e.key)).status).toBe(404);
  });

  it('the id route does not read the pause: it is given while the store is paused', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    expect(await w.heavy.pause(P)).toBe('ok');
    expect((await w.issueId(e.key)).status).toBe(201);
  });
});

describe('approve is refused', () => {
  const none = (w: HeavyWorld): void => expect(approvedCount(w)).toEqual({ n: 0 });

  it('for a text with one character changed (changed), and nothing is stored', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const a = await w.approve(e, { body: { text: ['Xine one of the decision', e.text[1]!] } });
    expect(a.res.status).toBe(422);
    expect(await json(a.res)).toEqual({ error: 'changed' });
    none(w);
  });

  it('for a textHash of another text (hash)', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const other = await hashOf({ ...e, text: ['Some other text'] });
    const a = await w.approve(e, { body: { textHash: other } });
    expect(a.res.status).toBe(422);
    expect(await json(a.res)).toEqual({ error: 'hash' });
    none(w);
  });

  it('for a signature over a `from` that is not the stored one: the assertion fails and nothing is stored', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const issued = await json(await w.issueId(e.key));
    const other = new Date(Date.parse(issued.from as string) + SEC).toISOString();
    const a = await w.approveId(issued.id as string, issued.from as string, e, { signedFrom: other });
    expect(a.res.status).toBe(422);
    // The text the site rebuilds names the stored `from`, so the challenge in the assertion is not the one wanted.
    expect(await json(a.res)).toEqual({ error: 'challenge' });
    none(w);
  });

  // The body is read as the passkey routes of slots/session.ts and slots/wait.ts read theirs: an exact key set. An extra key is 400.
  it('a `from` in the body is an extra key: 400 Bad request, as session.ts answers, and nothing is approved', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const issued = await json(await w.issueId(e.key));
    const other = new Date(Date.parse(issued.from as string) + SEC).toISOString();
    const a = await w.approveId(issued.id as string, issued.from as string, e, { signedFrom: other, body: { from: other } });
    expect(a.res.status).toBe(400);
    expect(await json(a.res)).toEqual({ error: 'Bad request' });
    none(w);
  });

  it('for a signature of the visit key in place of the passkey (signature)', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const a = await w.approve(e, { signWith: w.sessionKey });
    expect(a.res.status).toBe(422);
    expect(await json(a.res)).toEqual({ error: 'signature' });
    none(w);
  });

  it('for a resume-tagged signature: no resume text is accepted as an approval', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const issued = await json(await w.issueId(e.key));
    const a = await w.approveId(issued.id as string, issued.from as string, e, { signedText: resumeText(issued.id as string, P, issued.from as string) });
    expect(a.res.status).toBe(422);
    expect(await json(a.res)).toEqual({ error: 'challenge' });
    none(w);
  });

  it('for the same id twice (used)', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const first = await w.approve(e);
    expect(first.res.status).toBe(201);
    const again = await w.approveId(first.id, START, e);
    expect(again.res.status).toBe(422);
    expect(await json(again.res)).toEqual({ error: 'used' });
    expect(approvedCount(w)).toEqual({ n: 1 });
  });

  it('for an id of another key (changed) and an id the site never issued (changed)', async () => {
    const w = await heavyWorld();
    const a = await entryOf();
    const b = await entryOf({ params: { round: 'r-2', rev: 'r1', option: '2' }, group: 'round-2' });
    await w.putDisplay([a, b]);
    const issued = await json(await w.issueId(a.key));
    const wrong = await w.approveId(issued.id as string, issued.from as string, b);
    expect(wrong.res.status).toBe(422);
    expect(await json(wrong.res)).toEqual({ error: 'changed' });
    const unknown = await w.approveId(idOf(4242), START, a);
    expect(unknown.res.status).toBe(422);
    expect(await json(unknown.res)).toEqual({ error: 'changed' });
    none(w);
  });

  it('for an id past its ten minutes (expired)', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const issued = await json(await w.issueId(e.key));
    tick(11 * MIN);
    const a = await w.approveId(issued.id as string, issued.from as string, e);
    expect(a.res.status).toBe(422);
    expect(await json(a.res)).toEqual({ error: 'expired' });
    none(w);
  });

  it('while the store is paused (paused): the dormant state, set through the store only', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const issued = await json(await w.issueId(e.key));
    expect(await w.heavy.pause(P)).toBe('ok');
    const a = await w.approveId(issued.id as string, issued.from as string, e);
    expect(a.res.status).toBe(422);
    expect(await json(a.res)).toEqual({ error: 'paused' });
    none(w);
  });

  it('while CHECK_OFF is on and the mode is off (check-off), as an id is, before any signature', async () => {
    const w = await heavyWorld({ env: { CHECK_OFF: 'on' } });
    const e = await entryOf();
    await w.putDisplay([e]);
    const issued = await json(await w.issueId(e.key));
    await w.switchToOff();
    const a = await w.approveId(issued.id as string, issued.from as string, e);
    expect(a.res.status).toBe(409);
    expect(await json(a.res)).toEqual({ error: 'check-off' });
    none(w);
    // Refused before a signature is looked at: a bad signature gives the same answer.
    const bad = await w.approveId(issued.id as string, issued.from as string, e, { signWith: w.sessionKey });
    expect(bad.res.status).toBe(409);
  });

  it('for a malformed body (400): a missing key, an extra key, a wrong type', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const issued = await json(await w.issueId(e.key));
    const good = await w.approveId(issued.id as string, issued.from as string, e, { body: { id: 5 } });
    expect(good.res.status).toBe(400);
    const noSig = await w.approveId(issued.id as string, issued.from as string, e, { body: { signature: undefined } });
    expect(noSig.res.status).toBe(400);
    const textString = await w.approveId(issued.id as string, issued.from as string, e, { body: { text: 'Line one' } });
    expect(textString.res.status).toBe(400);
    none(w);
  });
});

describe('Review Focus 1: two options of one group', () => {
  const two = async () => {
    const w = await heavyWorld();
    const o2 = await entryOf({ params: { round: 'r-1', rev: 'r1', option: '2' }, group: 'round-1' });
    const o3 = await entryOf({ params: { round: 'r-1', rev: 'r1', option: '3' }, group: 'round-1' });
    await w.putDisplay([o2, o3]);
    return { w, o2, o3 };
  };

  it('option 3 after option 2 inside the hold replaces it: only option 3 is handed over, and option 2 is replaced', async () => {
    const { w, o2, o3 } = await two();
    const a2 = await w.approve(o2);
    tick(20 * SEC);
    const a3 = await w.approve(o3);
    expect(a3.res.status).toBe(201);
    tick(MIN + SEC);
    const got = await handed(w);
    expect(got.map((x) => x.id)).toEqual([a3.id]);
    const recs = (await heavyBlock(w)).records;
    expect(recs.find((r) => r.id === a2.id)).toMatchObject({ state: 'withdrawn', withdrawnBy: 'replaced' });
    expect(recs.find((r) => r.id === a3.id)).toMatchObject({ state: 'approved' });
  });

  it('option 3 after option 2 has passed its hold is refused (decided)', async () => {
    const { w, o2, o3 } = await two();
    await w.approve(o2);
    tick(MIN + SEC);
    const a3 = await w.approve(o3);
    expect(a3.res.status).toBe(422);
    expect(await json(a3.res)).toEqual({ error: 'decided' });
    expect(approvedCount(w)).toEqual({ n: 1 });
  });
});

describe('Review Focus 2: the record moves under an open card', () => {
  it('an id issued, a display with a new rev, then the old key: changed, and nothing is approved', async () => {
    const w = await heavyWorld();
    const old = await entryOf({ params: { round: 'r-1', rev: 'r1', option: '2' } });
    await w.putDisplay([old]);
    const issued = await json(await w.issueId(old.key));
    const moved = await entryOf({ params: { round: 'r-1', rev: 'r2', option: '2' } });
    expect(moved.key).not.toBe(old.key);
    expect((await w.putDisplay([moved])).status).toBe(204);
    const a = await w.approveId(issued.id as string, issued.from as string, old);
    expect(a.res.status).toBe(422);
    expect(await json(a.res)).toEqual({ error: 'changed' });
    expect(approvedCount(w)).toEqual({ n: 0 });
    const h = await heavyBlock(w);
    expect(h.items.map((i) => i.key)).toEqual([moved.key]);
    expect(h.records).toEqual([]);
  });
});

describe('the waiting body', () => {
  const approvedAndPast = async (w: HeavyWorld) => {
    const e = await entryOf();
    await w.putDisplay([e]);
    expect((await w.approve(e)).res.status).toBe(201);
    return e;
  };

  it('with Wideawake-Courier and Wideawake-Heavy it adds heavy last before seq, and counts an approval only once its hold has ended', async () => {
    const w = await heavyWorld();
    await approvedAndPast(w);
    expect(await (await w.waiting(HEAVY_ASKED)).text()).toBe('{"messages":0,"answers":0,"pendingKey":0,"heavy":0}');
    tick(MIN - 1);
    expect(await (await w.waiting(HEAVY_ASKED)).text()).toBe('{"messages":0,"answers":0,"pendingKey":0,"heavy":0}');
    tick(1);
    expect(await (await w.waiting(HEAVY_ASKED)).text()).toBe('{"messages":0,"answers":0,"pendingKey":0,"heavy":1}');
  });

  it('without Wideawake-Heavy the body is exactly today\'s, and the heavy tables are not read', async () => {
    const w = await heavyWorld();
    await approvedAndPast(w);
    tick(2 * MIN);
    w.log.length = 0;
    expect(await (await w.waiting(COURIER)).text()).toBe(TODAY);
    expect(await (await w.waiting()).text()).toBe('{"messages":0}');
    expect(w.log.filter((sql) => /heavy_|paused/.test(sql))).toEqual([]);
  });

  it('Wideawake-Heavy without Wideawake-Courier: 2 adds nothing', async () => {
    const w = await heavyWorld();
    await approvedAndPast(w);
    tick(2 * MIN);
    expect(await (await w.waiting({ 'Wideawake-Heavy': '1' })).text()).toBe('{"messages":0}');
    expect(await (await w.waiting({ 'Wideawake-Courier': '2', 'Wideawake-Heavy': '2' })).text()).toBe(TODAY);
  });

  it('with HEAVY off, Wideawake-Heavy adds nothing', async () => {
    const w = await heavyWorld({ env: { HEAVY: undefined } });
    expect(await (await w.waiting(HEAVY_ASKED)).text()).toBe(TODAY);
  });

  it('with ANSWERS off, Wideawake-Heavy adds nothing', async () => {
    const w = await heavyWorld({ env: { ANSWERS: undefined } });
    expect(await (await w.waiting(HEAVY_ASKED)).text()).toBe('{"messages":0,"answers":0,"pendingKey":0}');
  });

  it('a held /mac/waiting asked for heavy ends at the hold end; without Wideawake-Heavy it runs to its cap', async () => {
    const w = await heavyWorld();
    await approvedAndPast(w);
    tick(30 * SEC);

    const since = w.pulse().mac;
    const t0 = Date.now();
    const res = await w.waiting({ ...HEAVY_ASKED, 'Wideawake-Hold': '45', 'Wideawake-Since': String(since) });
    // The hold ends 30 s on; a second more (the answers' slack) is waited, and no more.
    expect(Date.now() - t0).toBe(31 * SEC);
    expect(await res.text()).toBe(`{"messages":0,"answers":0,"pendingKey":0,"heavy":1,"seq":${since}}`);

    // The same wait without Wideawake-Heavy knows nothing of the hold's end: it runs on to its own cap, as today.
    const e2 = await entryOf({ params: { round: 'r-9', rev: 'r1', option: '2' }, group: 'round-9' });
    await w.putDisplay([e2]);
    expect((await w.approve(e2)).res.status).toBe(201);
    const since2 = w.pulse().mac;
    const t1 = Date.now();
    const plain = await w.waiting({ ...COURIER, 'Wideawake-Hold': '45', 'Wideawake-Since': String(since2) });
    expect(Date.now() - t1).toBeGreaterThanOrEqual(44 * SEC);
    expect(await plain.text()).toBe(`{"messages":0,"answers":0,"pendingKey":0,"seq":${since2}}`);
  });

  it('a wait running when an approval is made ends at once, and the next one folds in the new hold\'s edge', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const since = w.pulse().mac;
    w.hooks.onSleep = async (count) => {
      if (count === 1) expect((await w.approve(e)).res.status).toBe(201);
    };
    const res = await w.waiting({ ...HEAVY_ASKED, 'Wideawake-Hold': '45', 'Wideawake-Since': String(since) });
    w.hooks.onSleep = null;
    const body = await json(res);
    expect(w.sleeps).toHaveLength(1);
    expect(body.heavy).toBe(0);
    expect(body.seq).toBe(since + 1);

    tick(28 * SEC);
    const next = w.pulse().mac;
    const t0 = Date.now();
    const again = await w.waiting({ ...HEAVY_ASKED, 'Wideawake-Hold': '45', 'Wideawake-Since': String(next) });
    expect(Date.now() - t0).toBe(31 * SEC);
    expect(await json(again)).toMatchObject({ heavy: 1, seq: next });
  });
});

describe('the queries the heavy additions make', () => {
  const setup = async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    expect((await w.approve(e)).res.status).toBe(201);
    return w;
  };

  it('the final step with heavy asked stays inside FINAL_STEP_QUERIES, and heavy adds at most two to it', async () => {
    const w = await setup();
    tick(2 * MIN);
    await w.waiting(COURIER);
    const without = w.queries();
    await w.waiting(HEAVY_ASKED);
    const withHeavy = w.queries();
    // The final step is the seq re-read and the waiting body.
    // Measured: today's body is 5 queries, with heavy 7 (the schema guard read and the count); with the seq re-read, 8.
    expect(without).toBe(5);
    expect(withHeavy).toBe(7);
    expect(withHeavy + 1).toBeLessThanOrEqual(FINAL_STEP_QUERIES);
  });

  it('a held wait with heavy asked adds at most four queries (the edge read at its start, the count at its end), and stays under the cap', async () => {
    const w = await setup();
    const held = async (headers: Record<string, string>): Promise<number> => {
      const since = w.pulse().mac;
      w.sleeps.length = 0;
      w.hooks.onSleep = (count) => {
        if (count === 1) w.raw.exec('UPDATE pulse SET mac_seq = mac_seq + 1');
      };
      const res = await w.waiting({ ...headers, 'Wideawake-Hold': '45', 'Wideawake-Since': String(since) });
      w.hooks.onSleep = null;
      expect((await json(res)).seq).toBe(since + 1);
      return w.queries();
    };
    const without = await held(COURIER);
    const withHeavy = await held(HEAVY_ASKED);
    // Measured: the edge read at the start (guard and read) and the count in the final step (guard and count) are 4 more.
    expect(withHeavy - without).toBe(4);
    expect(withHeavy).toBeLessThanOrEqual(MAC_QUERY_CAP);
  });
});

describe('the queries of /api/state', () => {
  it('HEAVY on adds exactly four to the state (two guard reads, the live items, the records), and the total is well under 40', async () => {
    const off = await heavyWorld({ env: { HEAVY: undefined } });
    await off.state();
    const without = off.queries();
    const on = await heavyWorld();
    const e = await entryOf();
    await on.putDisplay([e]);
    await on.approve(e);
    await on.state();
    const withHeavy = on.queries();
    expect(withHeavy - without).toBe(4);
    // Measured: 13 without heavy, 17 with it, against the route's 40.
    expect([without, withHeavy]).toEqual([13, 17]);
  });
});

describe('the pulse bumps', () => {
  it('an approval gives both counters; a refused one gives none', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const before = w.pulse();
    const issued = await w.issueId(e.key);
    expect(w.pulse()).toEqual(before);
    const got = await json(issued);
    const refused = await w.approveId(got.id as string, got.from as string, e, { signWith: w.sessionKey });
    expect(refused.res.status).toBe(422);
    expect(w.pulse()).toEqual(before);
    const ok = await w.approveId(got.id as string, got.from as string, e);
    expect(ok.res.status).toBe(201);
    expect(w.pulse()).toEqual({ mac: before.mac + 1, page: before.page + 1 });
  });

  it('a withdrawal gives the page counter only', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const a = await w.approve(e);
    const before = w.pulse();
    expect((await w.api('POST', '/api/heavy/withdraw', { id: a.id })).status).toBe(204);
    expect(w.pulse()).toEqual({ mac: before.mac, page: before.page + 1 });
    const late = w.pulse();
    expect((await w.api('POST', '/api/heavy/withdraw', { id: idOf(9999) })).status).toBe(404);
    expect(w.pulse()).toEqual(late);
  });

  it('the display gives the page counter only, as it does today', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    const before = w.pulse();
    expect((await w.putDisplay([e])).status).toBe(204);
    expect(w.pulse()).toEqual({ mac: before.mac, page: before.page + 1 });
  });

  it('a receipt gives the page counter only', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    const a = await w.approve(e);
    tick(MIN + SEC);
    expect(await handed(w)).toHaveLength(1);
    const before = w.pulse();
    expect((await w.mac('POST', '/mac/heavy-receipts', { ids: [a.id] })).status).toBe(204);
    expect(w.pulse()).toEqual({ mac: before.mac, page: before.page + 1 });
  });

  it('reading /mac/heavy bumps nothing', async () => {
    const w = await heavyWorld();
    const e = await entryOf();
    await w.putDisplay([e]);
    await w.approve(e);
    tick(MIN + SEC);
    const before = w.pulse();
    expect(await handed(w)).toHaveLength(1);
    expect(w.pulse()).toEqual(before);
  });
});

describe('the state block', () => {
  it('lists the live items and the record of approvals, newest first', async () => {
    const w = await heavyWorld();
    const a = await entryOf();
    const b = await entryOf({ params: { round: 'r-2', rev: 'r1', option: '2' }, group: 'round-2' });
    await w.putDisplay([a, b]);
    const first = await w.approve(a);
    tick(SEC);
    const second = await w.approve(b);
    const h = await heavyBlock(w);
    expect(h.items).toHaveLength(2);
    expect(h.records.map((r) => r.id)).toEqual([second.id, first.id]);
    expect(h.records[0]).toMatchObject({ key: b.key, state: 'approved', withdrawnBy: null });
    expect(h.pausedSince).toBe(null);
  });
});
