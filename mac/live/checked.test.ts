import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Certificate } from '../../format/certificate.js';
import { base64urlEncode, certJson, challengeOfJson, fingerprint, switchJson } from '../../format/contract.js';
import { againMessage, sayMessage } from '../../format/live-message.js';
import type { Again, Say as SignedSay } from '../../format/live-message.js';
import { madeUpKey, rawToDer, signRaw } from '../../format/test-p256.ts';
import type { MadeUpKey } from '../../format/test-p256.ts';
import { liveWorld } from '../../site/test/live-world.ts';
import { HOST as SITE_HOST, P as SITE_PROJECT } from '../../site/test/answer-chains.ts';
import { certificateHolds } from '../certificates.ts';
import type { CertificateRecords } from '../certificates.ts';
import { checkedOf, fetchedOf } from './checked.ts';
import type { Fetched, Row } from './checked.ts';
import { openRecord, replyHash } from './record.ts';
import type { OwnRecord } from './record.ts';

// What is the principal's and what is not, on messages, keys and certificates made up here. Every key is held in memory alone.
const PROJECT = 'made-up-orchard';
const HOST = 'orchard.example.test';
const ZONE = 'Pacific/Honolulu';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** When the first session begins. */
const BASE = Date.parse('2031-03-15T05:00:00Z');
/** When a message is written, unless a test says another time, and when it is looked at. */
const WRITTEN = BASE + HOUR;
const NOW = WRITTEN + MINUTE;

/** Every text of a message that may be refused holds this, so that a look through the answer finds it. */
const MARK = 'MADEUPMARKER';
const WORDS = `${MARK}: the kettle is on.`;

const utf8 = (s: string) => new TextEncoder().encode(s);
const b64 = (b: Uint8Array) => base64urlEncode(b);
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));
const time = (ms: number): string => new Date(ms).toISOString();
const certTime = (ms: number): string => time(ms).replace(/\.\d{3}Z$/, 'Z');
const id = (n: number): string => `M${String(n).padStart(25, '0')}`;

// --- sessions

interface Session { certificate: Certificate; key: MadeUpKey }

let passkey: MadeUpKey;
let where: CertificateRecords['where'];
/** The first session, a later one ten days on, and one made with the check switched off. */
let early: Session;
let late: Session;
let off: Session;

async function assertionOver(text: string) {
  const challenge = await challengeOfJson(text, sha256);
  const authData = Uint8Array.from([...(await sha256(utf8(HOST))), 0x05, 0, 0, 0, 0]);
  const client = utf8(`{"type":"webauthn.get","challenge":"${b64(challenge)}","origin":"https://${HOST}","crossOrigin":false}`);
  const raw = await signRaw(passkey, Uint8Array.from([...authData, ...(await sha256(client))]));
  return { authenticatorData: b64(authData), clientDataJSON: b64(client), signature: b64(rawToDer(raw)) };
}

async function session(n: number, from: number): Promise<Session> {
  const key = await madeUpKey();
  const head = { id: id(n), mode: 'on' as const, publicKey: b64(key.raw65), from: certTime(from), until: certTime(from + 12 * HOUR) };
  const a = await assertionOver(certJson({ session: head.id, project: PROJECT, mode: 'on', publicKey: head.publicKey, from: head.from, until: head.until }));
  const certificate: Certificate = { ...head, key: await fingerprint(passkey.spki, sha256), ...a, deviceKey: null, deviceSignature: null, switch: null, switchFrom: null };
  return { certificate, key };
}

async function offSession(n: number, from: number): Promise<Session> {
  const key = await madeUpKey();
  const device = await madeUpKey();
  const publicKey = b64(key.raw65);
  const deviceKey = b64(device.raw65);
  const switchId = id(n + 1);
  const switchFrom = certTime(from - 10 * MINUTE);
  const a = await assertionOver(switchJson({ switch: switchId, project: PROJECT, to: 'off', deviceKey, from: switchFrom }));
  const deviceSignature = b64(await signRaw(device, utf8(certJson({ session: id(n), project: PROJECT, mode: 'off', publicKey, from: certTime(from), until: '-' }))));
  const certificate: Certificate = {
    id: id(n), mode: 'off', key: await fingerprint(passkey.spki, sha256), publicKey, from: certTime(from), until: '-',
    ...a, deviceKey, deviceSignature, switch: switchId, switchFrom,
  };
  return { certificate, key };
}

beforeAll(async () => {
  passkey = await madeUpKey();
  where = { project: PROJECT, hostname: HOST, keys: [{ spki: b64(passkey.spki), from: '2030-01-01', until: null }], timeZone: ZONE };
  early = await session(900, BASE);
  late = await session(901, BASE + 10 * DAY);
  off = await offSession(902, BASE);
});

// --- rows

let seq = 0;
const bare = (n: number, chat: string): Row => ({
  seq: ++seq, id: id(n), chat, kind: 'say', author: 'owner', text: '', names: [], at: time(WRITTEN), receivedAt: time(WRITTEN),
  session: null, signature: null, model: null, effort: null, state: 'waiting', reason: null, readAt: null, tries: 0, reply: null, again: null,
});

interface Make {
  chat?: string;
  at?: number;
  under?: Session;
  /** Laid over what the signature covers, and not over the row. */
  signed?: Record<string, unknown>;
  /** Laid over the row after signing. */
  row?: Partial<Row>;
}

const sign = async (s: Session, text: string): Promise<string> => b64(await signRaw(s.key, utf8(text)));

/** A signed message as the site gives it. */
async function said(n: number, o: Make & { text?: string; model?: string | null; effort?: string | null; again?: string } = {}): Promise<Row> {
  const s = o.under ?? early;
  const row: Row = {
    ...bare(n, o.chat ?? 'kettle'), text: o.text ?? WORDS, at: time(o.at ?? WRITTEN), model: o.model ?? null, effort: o.effort ?? null,
    session: s.certificate.id, again: o.again ?? null,
  };
  const covered = { id: row.id, project: PROJECT, chat: row.chat, text: row.text, model: row.model, effort: row.effort, at: row.at, ...o.signed } as SignedSay;
  return { ...row, signature: await sign(s, sayMessage(s.certificate.id, covered)), ...o.row };
}

/** A signed "ask again" of these messages. */
async function askedAgain(n: number, messages: string[], o: Make = {}): Promise<Row> {
  const s = o.under ?? early;
  const row: Row = { ...bare(n, o.chat ?? 'kettle'), kind: 'again', names: messages, at: time(o.at ?? WRITTEN), state: 'kept', session: s.certificate.id };
  const covered = { id: row.id, project: PROJECT, chat: row.chat, messages: row.names, at: row.at, ...o.signed } as Again;
  return { ...row, signature: await sign(s, againMessage(s.certificate.id, covered)), ...o.row };
}

const replied = (n: number, o: { chat?: string; text?: string; answers?: string[]; at?: number } = {}): Row => ({
  ...bare(n, o.chat ?? 'kettle'), kind: 'reply', author: 'copy', text: o.text ?? `${MARK}: it has boiled.`, names: o.answers ?? [id(1)],
  at: time(o.at ?? WRITTEN + SECOND), state: 'kept',
});

// --- the check

const made: string[] = [];
const held: OwnRecord[] = [];
function newRecord(): OwnRecord {
  const d = mkdtempSync(join(tmpdir(), 'live-checked-'));
  made.push(d);
  const r = openRecord(join(d, 'live-record'), BASE);
  held.push(r);
  return r;
}
let record: OwnRecord;
beforeEach(() => {
  record = newRecord();
});
afterEach(() => {
  for (const r of held.splice(0)) r.close();
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The reply is one this Mac sent. */
const sent = (r: Row): void => record.add({ t: 'reply', id: r.id, hash: replyHash({ id: r.id, chat: r.chat, answers: r.names, text: r.text }), day: '2031-03-15' });

const certificates = (another: (c: Certificate) => boolean = () => false): CertificateRecords => ({ where, another });
const sessions = (): Certificate[] => [early.certificate, late.certificate, off.certificate];
const chatOf = (soFar: Row[], waiting: Row[] = [], chat = 'kettle') => ({ chat, waiting: waiting.map((r) => r.id), soFar: [...soFar, ...waiting] });
const answerOf = (chats: ReturnType<typeof chatOf>[], o: { others?: Row[]; sessions?: unknown[] } = {}) => ({
  chats, others: o.others ?? [], cards: [], sessions: o.sessions ?? sessions(), more: false,
});

interface Where { records?: CertificateRecords; record?: OwnRecord; since?: number; now?: number }
const settings = (o: Where = {}) => ({ project: PROJECT, records: o.records ?? certificates(), record: o.record ?? record, since: o.since ?? BASE, now: o.now ?? NOW });

/** As the program has it: the site's answer, through `fetchedOf`. */
function fetched(body: unknown): Fetched {
  const f = fetchedOf(JSON.parse(JSON.stringify(body)));
  expect(f, 'the frame holds').not.toBeNull();
  return f!;
}
const check = (body: unknown, o: Where = {}) => checkedOf(fetched(body), settings(o));

/** One chat with these rows waiting, and these beside them. */
const one = async (waiting: Row[], beside: Row[] = [], o: Where & { sessions?: unknown[] } = {}) => {
  const out = await check(answerOf([chatOf(beside, waiting)], { sessions: o.sessions }), o);
  expect(out.chats).toHaveLength(1);
  return out.chats[0]!;
};

/** The one waiting message is not answered but stopped, and nothing given back holds its text. */
async function refused(m: Row, reason: 'check' | 'old', beside: Row[] = [], o: Where & { sessions?: unknown[] } = {}): Promise<void> {
  const out = await check(answerOf([chatOf(beside, [m])], { sessions: o.sessions }), o);
  expect(out.chats).toEqual([{ chat: 'kettle', answer: [], stop: [{ id: m.id, again: m.again, reason }], soFar: [] }]);
  expect(out.others).toEqual([]);
  expect(JSON.stringify(out)).not.toContain(MARK);
}

const sayOf = (m: Row) => ({ id: m.id, again: m.again, text: m.text, model: m.model, effort: m.effort, at: m.at });
const toldOf = (m: Row) => ({ from: m.kind === 'reply' ? 'copy' : 'principal', chat: m.chat, text: m.text, at: m.at });
const stops = (chats: { stop: { id: string; again: string | null; reason: string }[] }[]) => chats.flatMap((c) => c.stop).sort((a, b) => a.id.localeCompare(b.id));

describe('the made-up sessions', () => {
  test('all three hold, the one with the check off too, so that what refuses it is what stands here', async () => {
    for (const s of [early, late, off]) expect(await certificateHolds(certificates(), s.certificate), s.certificate.mode).toBe(true);
  });
});

describe('a good message', () => {
  test('is answered, with the values the signature covers and no more', async () => {
    const m = await said(1, { model: 'm-1', effort: 'high' });
    expect(await one([m])).toEqual({ chat: 'kettle', answer: [sayOf(m)], stop: [], soFar: [] });
  });

  test('to the running session itself, and in a chat whose name an object already has', async () => {
    for (const chat of ['~lead', 'constructor']) {
      const m = await said(1, { chat });
      const out = await check(answerOf([chatOf([], [m], chat)]));
      expect(out.chats, chat).toEqual([{ chat, answer: [sayOf(m)], stop: [], soFar: [] }]);
    }
  });

  test('asked again, is answered under that again', async () => {
    const m = await said(1, { again: id(50) });
    const a = await askedAgain(50, [m.id]);
    expect(await one([m], [a])).toEqual({ chat: 'kettle', answer: [sayOf(m)], stop: [], soFar: [] });
  });

  test('several are answered oldest first by their signed time, whatever order the site gives', async () => {
    const first = await said(3, { at: WRITTEN - 2 * MINUTE });
    const second = await said(1, { at: WRITTEN - MINUTE });
    const third = await said(2);
    const body = answerOf([{ chat: 'kettle', waiting: [third.id, first.id, second.id], soFar: [third, first, second] }]);
    expect((await check(body)).chats[0]!.answer).toEqual([sayOf(first), sayOf(second), sayOf(third)]);
  });

  test('every chat given is given back, in its order, with nothing in it where nothing is', async () => {
    const m = await said(1, { chat: 'toaster' });
    const out = await check(answerOf([chatOf([], [], 'kettle'), chatOf([], [m], 'toaster')]));
    expect(out.chats).toEqual([
      { chat: 'kettle', answer: [], stop: [], soFar: [] },
      { chat: 'toaster', answer: [sayOf(m)], stop: [], soFar: [] },
    ]);
  });
});

describe('a part changed after signing', () => {
  const changes: [string, Make & { text?: string; model?: string | null }][] = [
    ['the text', { row: { text: `${MARK}: the kettle is off.` } }],
    ['the chat it was signed for', { signed: { chat: 'toaster' } }],
    ['the running chat in place of an item', { signed: { chat: '~lead' } }],
    ['the project it was signed for', { signed: { project: 'made-up-meadow' } }],
    ['the model', { model: 'm-1', row: { model: 'm-2' } }],
    ['the model taken away', { model: 'm-1', row: { model: null } }],
    ['the effort', { row: { effort: 'high' } }],
    ['the time', { row: { at: time(WRITTEN + SECOND) } }],
    ['the id', { row: { id: id(2) } }],
    ['the signature', { row: { signature: 'A'.repeat(86) } }],
    ['no signature', { row: { signature: null } }],
    ['a signature of no form', { row: { signature: MARK } }],
  ];
  for (const [name, o] of changes) {
    test(name, async () => refused(await said(1, o), 'check'));
  }

  test('the session: another good one, one that is not given, none, and names an object already has', async () => {
    for (const other of [late.certificate.id, id(899), null, '__proto__', 'constructor', MARK]) {
      await refused(await said(1, { row: { session: other } }), 'check');
    }
  });

  test('a shape or a text the shared check refuses, though it was signed so', async () => {
    const texts = ['', '   ', `${MARK}${'x'.repeat(2000)}`, `${MARK}${String.fromCharCode(0)}`, `${MARK}${String.fromCharCode(0x202e)}`];
    for (const text of texts) await refused(await said(1, { text }), 'check');
    await refused(await said(1, { model: 'Not A Model' }), 'check');
    await refused(await said(1, { effort: 'x'.repeat(41) }), 'check');
    await refused(await said(1, { row: { at: '2031-03-15T06:00:00Z' }, signed: { at: '2031-03-15T06:00:00Z' } }), 'check');
  });

  test('a row in this chat that says it is another chat\'s, though it was signed for that one', async () => {
    await refused(await said(1, { chat: 'toaster' }), 'check');
  });

  test('a row that says another chat than the list it stands in, though it was signed for this one', async () => {
    await refused(await said(1, { row: { chat: 'toaster' } }), 'check');
  });

  test('a row that is no message, named as waiting', async () => {
    const m = await said(1);
    await refused({ ...m, kind: 'reply' }, 'check');
    await refused({ ...m, kind: 'again' }, 'check');
  });

  test('one bad message stops no other', async () => {
    const good = await said(1, { text: 'A good one.' });
    const bad = await said(2, { row: { text: MARK } });
    const out = await one([bad, good]);
    expect(out.answer).toEqual([sayOf(good)]);
    expect(out.stop).toEqual([{ id: bad.id, again: null, reason: 'check' }]);
    expect(out.soFar).toEqual([]);
    expect(JSON.stringify(out)).not.toContain(MARK);
  });
});

describe('the certificate', () => {
  test('that does not hold', async () => {
    const c = early.certificate;
    const changed: Partial<Certificate>[] = [{ until: certTime(BASE + 11 * HOUR) }, { publicKey: late.certificate.publicKey }, { key: 'x' }, { signature: late.certificate.signature }];
    for (const over of changed) await refused(await said(1), 'check', [], { sessions: [{ ...c, ...over }] });
  });

  test('with the site\'s own key put into it, and the message signed with that key', async () => {
    const key = await madeUpKey();
    const certificate = { ...early.certificate, publicKey: b64(key.raw65) };
    await refused(await said(1, { under: { certificate, key } }), 'check', [], { sessions: [certificate] });
  });

  test('under an id the project\'s main holds another under', async () => {
    await refused(await said(1), 'check', [], { records: certificates(() => true) });
  });

  test('records that throw refuse the message and reject nothing', async () => {
    await refused(await said(1), 'check', [], {
      records: certificates(() => {
        throw new Error('made up');
      }),
    });
  });

  test('made with the check switched off', async () => {
    await refused(await said(1, { under: off }), 'check');
  });

  test('two under one id: neither counts, and a message of another session is untouched', async () => {
    const twice = [early.certificate, { ...early.certificate }, late.certificate];
    await refused(await said(1), 'check', [], { sessions: twice });
    const other = await said(2, { under: late, at: BASE + 10 * DAY });
    const at = { now: BASE + 10 * DAY + MINUTE, sessions: twice };
    expect((await one([other], [], at)).answer).toEqual([sayOf(other)]);
  });
});

describe('the time', () => {
  test('7 days counts, and a second more is old', async () => {
    const m = await said(1);
    expect((await one([m], [], { now: WRITTEN + 7 * DAY })).answer).toEqual([sayOf(m)]);
    await refused(m, 'old', [], { now: WRITTEN + 7 * DAY + SECOND });
  });

  test('a phone 5 minutes ahead counts, and 6 minutes does not', async () => {
    const m = await said(1);
    expect((await one([m], [], { now: WRITTEN - 5 * MINUTE })).answer).toEqual([sayOf(m)]);
    const out = await check(answerOf([chatOf([], [m])]), { now: WRITTEN - 6 * MINUTE });
    expect(out).toEqual({ chats: [{ chat: 'kettle', answer: [], stop: [], soFar: [] }], others: [], ahead: true });
  });

  test('6 minutes ahead with a signature that does not hold is `check`, and no sign of the clock', async () => {
    const m = await said(1, { row: { signature: 'A'.repeat(86) } });
    await refused(m, 'check', [], { now: WRITTEN - 6 * MINUTE });
    expect((await check(answerOf([chatOf([], [m])]), { now: WRITTEN - 6 * MINUTE })).ahead).toBe(false);
  });

  test('outside its session', async () => {
    for (const at of [BASE - 6 * MINUTE, BASE + 12 * HOUR + 6 * MINUTE]) {
      await refused(await said(1, { at }), 'check', [], { now: at + MINUTE, since: BASE - DAY });
    }
  });

  test('from before `since` is old; at `since` it counts', async () => {
    const m = await said(1);
    expect((await one([m], [], { since: WRITTEN })).answer).toEqual([sayOf(m)]);
    await refused(m, 'old', [], { since: WRITTEN + 1 });
  });

  test('a `since` that is no number lets nothing through', async () => {
    await refused(await said(1), 'old', [], { since: Number.NaN });
    const m = await said(1, { again: id(50) });
    await refused(m, 'old', [await askedAgain(50, [m.id])], { since: Number.NaN });
  });

  test('`since` is the caller\'s: when the record was begun is not looked at again', async () => {
    const m = await said(1, { at: BASE - MINUTE });
    expect(record.begun).toBe(BASE);
    expect((await one([m], [], { since: BASE - HOUR })).answer).toEqual([sayOf(m)]);
  });

  test('from before `since` and already answered is old: `since` is looked at first', async () => {
    const m = await said(1);
    record.add({ t: 'done', id: m.id, again: null, how: 'answered' });
    await refused(m, 'old', [], { since: WRITTEN + 1 });
  });
});

describe('asked again', () => {
  /** A message of the first session, asked again ten days later under the later one. */
  const later = BASE + 10 * DAY + HOUR;
  const at = { now: later + MINUTE, since: BASE + 10 * DAY };
  const both = async (m: Make = {}, a: Make = {}) => ({
    m: await said(1, { again: id(50), ...m }),
    a: await askedAgain(50, [id(1)], { under: late, at: later, ...a }),
  });

  test('the again\'s time counts in place of the message\'s: a message from before `since` and over 7 days old is answered', async () => {
    const { m, a } = await both();
    await refused({ ...m, again: null }, 'old', [], at);
    expect((await one([m], [a], at)).answer).toEqual([sayOf(m)]);
  });

  test('an again of 7 days and a second, and one from before `since`, are old', async () => {
    const { m, a } = await both();
    expect((await one([m], [a], { ...at, now: later + 7 * DAY })).answer).toEqual([sayOf(m)]);
    await refused(m, 'old', [a], { ...at, now: later + 7 * DAY + SECOND });
    await refused(m, 'old', [a], { ...at, since: later + 1 });
  });

  test('an again from a phone 6 minutes ahead', async () => {
    const { m, a } = await both();
    const out = await check(answerOf([chatOf([a], [m])]), { ...at, now: later - 6 * MINUTE });
    expect(out.ahead).toBe(true);
    expect(out.chats.map((c) => [c.answer, c.stop])).toEqual([[[], []]]);
  });

  test('a message ahead of the clock whose again does not hold is `check`', async () => {
    const { m, a } = await both({}, { row: { signature: 'A'.repeat(86) } });
    await refused(m, 'check', [a], { now: BASE, since: BASE - DAY });
  });

  test('the message\'s own time must still be inside its own session', async () => {
    const { m, a } = await both({ at: BASE + 13 * HOUR });
    await refused(m, 'check', [a], at);
  });

  const bad: [string, Make][] = [
    ['that does not name it', { signed: { messages: [id(2)] }, row: { names: [id(2)] } }],
    ['with a name added after signing', { row: { names: [id(1), id(2)] } }],
    ['that names nothing', { signed: { messages: [] }, row: { names: [] } }],
    ['that names it twice, though it was signed so', { signed: { messages: [id(1), id(1)] }, row: { names: [id(1), id(1)] } }],
    ['signed for another chat', { signed: { chat: 'toaster' } }],
    ['of another chat', { chat: 'toaster' }],
    ['signed for another project', { signed: { project: 'made-up-meadow' } }],
    ['with its time changed', { row: { at: time(later - SECOND) } }],
    ['with a broken signature', { row: { signature: 'A'.repeat(86) } }],
    ['under a session that is not given', { row: { session: id(899) } }],
    ['that is no again', { row: { kind: 'say' } }],
  ];
  for (const [name, a] of bad) {
    test(`with an again ${name}`, async () => {
      const made = await both({}, a);
      await refused(made.m, 'check', [made.a], at);
    });
  }

  test('one again that names two messages, both waiting under it, opens both', async () => {
    const first = await said(1, { again: id(50), at: WRITTEN - MINUTE });
    const second = await said(2, { again: id(50) });
    for (const m of [first, second]) record.add({ t: 'done', id: m.id, again: null, how: 'stopped' });
    const a = await askedAgain(50, [first.id, second.id]);
    expect(await one([first, second], [a])).toEqual({ chat: 'kettle', answer: [sayOf(first), sayOf(second)], stop: [], soFar: [] });
  });

  test('with an again under a session with the check off', async () => {
    const m = await said(1, { again: id(50) });
    await refused(m, 'check', [await askedAgain(50, [m.id], { under: off })]);
  });

  test('with no row of the again it names', async () => {
    const { m } = await both();
    await refused(m, 'check', [], at);
  });

  test('a good again does not mend a changed message', async () => {
    const { m, a } = await both({ row: { text: `${MARK}: changed.` } });
    await refused(m, 'check', [a], at);
  });
});

describe('what was done before', () => {
  test('a repeat after "answered", asked again or not', async () => {
    const m = await said(1);
    record.add({ t: 'done', id: m.id, again: null, how: 'answered' });
    await refused(m, 'check');
    await refused({ ...m, again: id(50) }, 'check', [await askedAgain(50, [m.id])]);
  });

  test('stopped: not again by itself, but once asked again', async () => {
    const m = await said(1);
    record.add({ t: 'done', id: m.id, again: null, how: 'stopped' });
    await refused(m, 'check');
    const asked = { ...m, again: id(50) };
    expect((await one([asked], [await askedAgain(50, [m.id])])).answer).toEqual([sayOf(asked)]);
  });

  test('an again used twice; another one opens it', async () => {
    const m = await said(1);
    record.add({ t: 'done', id: m.id, again: id(50), how: 'stopped' });
    await refused({ ...m, again: id(50) }, 'check', [await askedAgain(50, [m.id])]);
    const asked = { ...m, again: id(51) };
    expect((await one([asked], [await askedAgain(51, [m.id])])).answer).toEqual([sayOf(asked)]);
  });
});

describe('the chat so far, and the other chats', () => {
  test('what holds is told, oldest first as the site numbers it; the 7 days and `since` do not count there', async () => {
    const m = await said(1);
    const answer = replied(2, { answers: [m.id] });
    sent(answer);
    const next = await said(3, { at: WRITTEN + 2 * SECOND, text: 'And after it.' });
    const body = answerOf([chatOf([next, m, answer])]);
    const out = await check(body, { now: WRITTEN + 30 * DAY, since: WRITTEN + DAY });
    expect(out.chats[0]!.soFar).toEqual([toldOf(m), toldOf(answer), toldOf(next)]);
  });

  test('the others are checked the same way, each under its own chat', async () => {
    const m = await said(1, { chat: 'toaster' });
    const answer = replied(2, { chat: 'toaster', answers: [m.id] });
    sent(answer);
    const lead = await said(3, { chat: '~lead', text: 'To the lead.' });
    const bad = await said(4, { chat: 'toaster', row: { text: `${MARK}: changed.` } });
    const stranger = replied(5, { chat: 'toaster', text: `${MARK}: never sent.` });
    const again = await askedAgain(6, [m.id], { chat: 'toaster' });
    const out = await check(answerOf([], { others: [bad, lead, again, m, stranger, answer] }));
    expect(out).toEqual({ chats: [], others: [toldOf(m), toldOf(answer), toldOf(lead)], ahead: false });
  });

  test('what fails there is left out, and nothing is stopped for it', async () => {
    const good = await said(1, { text: 'A good one.' });
    const bad = [
      await said(2, { row: { text: `${MARK}: changed.` } }),
      await said(3, { under: off }),
      await said(4, { chat: 'toaster' }),
      await said(5, { row: { session: id(899) } }),
      await said(6, { at: BASE + 13 * HOUR }),
    ];
    const ahead = await said(7, { at: NOW + 6 * MINUTE });
    const out = await one([], [good, ...bad, ahead]);
    expect(out).toEqual({ chat: 'kettle', answer: [], stop: [], soFar: [toldOf(good)] });
  });

  const spoiled: [string, (r: Row) => Row][] = [
    ['one character changed', (r) => ({ ...r, text: r.text.replace('boiled', 'spoiled') })],
    ['moved to another chat', (r) => ({ ...r, chat: 'toaster' })],
    ['with other answers', (r) => ({ ...r, names: [id(9)] })],
    ['with an answer more', (r) => ({ ...r, names: [...r.names, id(9)] })],
    ['under another id', (r) => ({ ...r, id: id(9) })],
  ];
  for (const [name, spoil] of spoiled) {
    test(`a reply with ${name} is not told`, async () => {
      const answer = replied(2);
      sent(answer);
      expect((await one([], [answer])).soFar).toEqual([toldOf(answer)]);
      expect((await one([], [spoil(answer)])).soFar).toEqual([]);
      expect((await check(answerOf([], { others: [spoil(answer)] }))).others).toEqual([]);
    });
  }

  // A reply's time is not in what the Mac recorded of it, so the site can put anything there.
  const noTimes: [string, string][] = [
    ['words', `${MARK}: and paint the door.`],
    ['another form of time', '2031-03-15T06:00:01Z'],
    ['a time that is none', '2031-02-30T06:00:01.000Z'],
    ['a time with words behind it', `${time(WRITTEN)} ${MARK}`],
    ['nothing', ''],
  ];
  for (const [name, at] of noTimes) {
    test(`a genuine reply with ${name} for its time is not told`, async () => {
      const answer = replied(2);
      sent(answer);
      const spoiled = { ...answer, at };
      for (const body of [answerOf([chatOf([spoiled])]), answerOf([], { others: [spoiled] })]) {
        const out = await check(body);
        expect([...out.chats.flatMap((c) => c.soFar), ...out.others]).toEqual([]);
        expect(JSON.stringify(out)).not.toContain(MARK);
      }
    });
  }

  test('a reply this Mac sent for one chat is not told in another\'s list', async () => {
    const answer = replied(2, { chat: 'toaster' });
    sent(answer);
    expect((await one([], [answer])).soFar).toEqual([]);
  });

  test('a waiting message is not told beside itself, in its chat or the others, refused or not', async () => {
    const good = await said(1, { text: 'A good one.' });
    const old = await said(2);
    record.add({ t: 'done', id: old.id, again: null, how: 'answered' });
    const out = await check(answerOf([chatOf([], [good, old]), chatOf([], [], 'toaster')]));
    expect(out.chats.map((c) => c.soFar)).toEqual([[], []]);
    expect(out.others).toEqual([]);
    expect(JSON.stringify(out)).not.toContain(MARK);
  });
});

describe('what a site should never send', () => {
  test('two rows under one id: neither is answered or told, and the others are', async () => {
    const good = await said(1, { text: 'A good one.' });
    const m = await said(2);
    const out = await one([m, good], [{ ...m, text: `${MARK}: another.` }]);
    expect(out.answer).toEqual([sayOf(good)]);
    expect(out.stop).toEqual([{ id: m.id, again: null, reason: 'check' }]);
    expect(out.soFar).toEqual([]);
    expect(JSON.stringify(out)).not.toContain(MARK);
  });

  test('the same row twice, or once more among the others', async () => {
    const m = await said(1);
    await refused(m, 'check', [m]);
    const out = await check(answerOf([chatOf([], [m])], { others: [m] }));
    expect(out.chats[0]!.answer).toEqual([]);
    expect(stops(out.chats)).toEqual([{ id: m.id, again: null, reason: 'check' }]);
    expect(out.others).toEqual([]);
  });

  test('two rows of one again', async () => {
    const m = await said(1, { again: id(50) });
    const a = await askedAgain(50, [m.id]);
    await refused(m, 'check', [a, a]);
  });

  test('a message that waits in two chats is answered in neither, and stopped once', async () => {
    const m = await said(1);
    const out = await check(answerOf([chatOf([], [m]), chatOf([], [{ ...m, chat: 'toaster' }], 'toaster')]));
    expect(out.chats.flatMap((c) => c.answer)).toEqual([]);
    expect(stops(out.chats)).toEqual([{ id: m.id, again: null, reason: 'check' }]);
    expect(JSON.stringify(out)).not.toContain(MARK);
  });

  test('an id that waits in two chats with one row is answered in neither', async () => {
    const m = await said(1);
    const out = await check(answerOf([chatOf([], [m]), { chat: 'toaster', waiting: [m.id], soFar: [] }]));
    expect(out.chats.flatMap((c) => c.answer)).toEqual([]);
    expect(stops(out.chats)).toEqual([{ id: m.id, again: null, reason: 'check' }]);
  });

  test('two rows under one id in a chat so far, or among the others: neither is told', async () => {
    const good = await said(1, { text: 'A good one.' });
    const twins = [await said(2), await said(2, { text: `${MARK}: another, signed too.` })];
    expect((await one([], [good, ...twins])).soFar).toEqual([toldOf(good)]);
    expect((await check(answerOf([], { others: [good, ...twins] }))).others).toEqual([toldOf(good)]);
  });

  test('an id named twice as waiting is answered once', async () => {
    const m = await said(1);
    const out = await check(answerOf([{ chat: 'kettle', waiting: [m.id, m.id], soFar: [m] }]));
    expect(out.chats[0]!.answer).toEqual([sayOf(m)]);
    expect(out.chats[0]!.stop).toEqual([]);
  });

  test('an id named as waiting with no row is stopped under no again', async () => {
    const out = await check(answerOf([{ chat: 'kettle', waiting: [id(1)], soFar: [] }]));
    expect(out.chats[0]).toEqual({ chat: 'kettle', answer: [], stop: [{ id: id(1), again: null, reason: 'check' }], soFar: [] });
  });
});

describe('what was checked is what is handed on', () => {
  test('a value that changes on a second reading', async () => {
    for (const key of ['text', 'id', 'model', 'at'] as const) {
      const m = await said(1, { model: 'm-1' });
      const f = fetched(answerOf([chatOf([], [m])]));
      let reads = 0;
      const first = f.chats[0]!.soFar[0]![key];
      Object.defineProperty(f.chats[0]!.soFar[0], key, { enumerable: true, get: () => (reads++ === 0 ? first : 'swapped') });
      const out = await checkedOf(f, settings());
      expect(out.chats[0], key).toEqual({ chat: 'kettle', answer: [sayOf(m)], stop: [], soFar: [] });
    }
  });

  test('a row changed while it is being checked', async () => {
    const m = await said(1);
    const answer = replied(2);
    sent(answer);
    const f = fetched(answerOf([chatOf([answer], [m])]));
    const running = checkedOf(f, settings());
    for (const row of f.chats[0]!.soFar) Object.assign(row, { text: 'swapped', chat: 'toaster', id: id(9) });
    const out = await running;
    expect(out.chats[0]!.answer).toEqual([sayOf(m)]);
    expect(out.chats[0]!.soFar).toEqual([toldOf(answer)]);
  });
});

describe('a record that fails is the desk\'s: it rejects', () => {
  const failing = (of: 'isNew' | 'knowsReply'): OwnRecord => ({
    ...record,
    [of]: () => {
      throw new Error('made up');
    },
  });

  test('when it cannot say whether a message is new', async () => {
    const body = answerOf([chatOf([], [await said(1)])]);
    await expect(checkedOf(fetched(body), settings({ record: failing('isNew') }))).rejects.toThrow('made up');
  });

  test('when it cannot say whether a reply is its own', async () => {
    const body = answerOf([chatOf([replied(2)])]);
    await expect(checkedOf(fetched(body), settings({ record: failing('knowsReply') }))).rejects.toThrow('made up');
  });
});

describe('fetchedOf: the frame', () => {
  const card = () => ({
    seq: 1, id: id(70), chat: 'kettle', reply: id(2), words: 'Paint it green.', settles: ['It is green.'], why: 'Chosen here.', replaces: { card: id(71) },
    item: null, state: 'sent', line: null, at: time(WRITTEN), session: early.certificate.id, signature: 'A'.repeat(86), sentAt: time(WRITTEN), hadAt: null, doneAt: null,
  });
  const good = async () => ({
    chats: [{ chat: 'kettle', waiting: [id(1)], soFar: [await said(1)] }],
    others: [replied(2, { chat: 'toaster' })],
    cards: [card()],
    sessions: [early.certificate, off.certificate],
    more: true,
  });
  type Body = Awaited<ReturnType<typeof good>>;
  const parts: [string, (b: Body) => Record<string, unknown>][] = [
    ['the answer', (b) => b],
    ['a chat', (b) => b.chats[0]!],
    ['a row of a chat', (b) => b.chats[0]!.soFar[0]! as unknown as Record<string, unknown>],
    ['a row of the others', (b) => b.others[0]! as unknown as Record<string, unknown>],
    ['a card', (b) => b.cards[0]!],
    ['a session', (b) => b.sessions[0]! as unknown as Record<string, unknown>],
  ];
  /** A copy of its own for each change. */
  const copy = (b: Body): Body => structuredClone(b);

  test('a good answer is given back whole, as a copy of its own', async () => {
    const body = await good();
    const f = fetchedOf(body)!;
    expect(f).toEqual(body);
    body.chats[0]!.soFar[0]!.text = 'swapped';
    body.chats[0]!.waiting[0] = id(9);
    body.sessions[0]!.publicKey = 'swapped';
    body.cards[0]!.settles[0] = 'swapped';
    expect(JSON.stringify(f)).not.toContain('swapped');
    expect(f.chats[0]!.waiting).toEqual([id(1)]);
  });

  test('what is no answer', () => {
    for (const body of [null, undefined, 5, 'text', [], {}, true]) expect(fetchedOf(body), String(body)).toBeNull();
  });

  for (const [name, part] of parts) {
    test(`${name}: a key less, a key more, an accessor, another prototype`, async () => {
      const body = await good();
      for (const key of Object.keys(part(body))) {
        const less = copy(body);
        delete part(less)[key];
        expect(fetchedOf(less), `without ${key}`).toBeNull();
        const got = copy(body);
        const value = part(got)[key];
        let reads = 0;
        Object.defineProperty(part(got), key, { enumerable: true, get: () => (reads++, value) });
        expect(fetchedOf(got), `${key} as an accessor`).toBeNull();
        expect(reads, `${key} is not called`).toBe(0);
      }
      const more = copy(body);
      part(more).extra = 1;
      expect(fetchedOf(more), 'a key more').toBeNull();
      const proto = copy(body);
      Object.defineProperty(part(proto), '__proto__', { enumerable: true, value: {} });
      expect(fetchedOf(proto), 'a key named __proto__').toBeNull();
      const other = copy(body);
      Object.setPrototypeOf(part(other), { more: 1 });
      expect(fetchedOf(other), 'another prototype').toBeNull();
    });
  }

  const wrong: [string, (b: Body) => void][] = [
    ['chats that are no list', (b) => Object.assign(b, { chats: {} })],
    ['others that are no list', (b) => Object.assign(b, { others: null })],
    ['cards that are no list', (b) => Object.assign(b, { cards: 'x' })],
    ['sessions that are no list', (b) => Object.assign(b, { sessions: {} })],
    ['more that is no yes or no', (b) => Object.assign(b, { more: 1 })],
    ['a hole among the rows', (b) => (b.others.length = 3)],
    ['an accessor in a list', (b) => Object.defineProperty(b.others, 0, { enumerable: true, get: () => null })],
    ['a chat that is none', (b) => (b.chats[0]!.chat = 'Not A Chat')],
    ['a chat named __proto__', (b) => (b.chats[0]!.chat = '__proto__')],
    ['one chat twice', (b) => b.chats.push(structuredClone(b.chats[0]!))],
    ['a waiting id that is none', (b) => (b.chats[0]!.waiting[0] = MARK)],
    ['a waiting id named __proto__', (b) => (b.chats[0]!.waiting[0] = '__proto__')],
    ['a row id that is none', (b) => (b.chats[0]!.soFar[0]!.id = MARK)],
    ['a row\'s again that is no id', (b) => (b.chats[0]!.soFar[0]!.again = MARK)],
    ['a row of no chat', (b) => (b.others[0]!.chat = '__proto__')],
    ['names that are no ids', (b) => (b.others[0]!.names = [MARK])],
    ['a kind that is none', (b) => Object.assign(b.others[0]!, { kind: 'note' })],
    ['a text that is no text', (b) => Object.assign(b.others[0]!, { text: 5 })],
    ['a time that is no text', (b) => Object.assign(b.others[0]!, { at: 5 })],
    ['a signature that is neither text nor nothing', (b) => Object.assign(b.others[0]!, { signature: 5 })],
    ['a session of a row that is neither', (b) => Object.assign(b.others[0]!, { session: {} })],
    ['a model that is neither', (b) => Object.assign(b.others[0]!, { model: 5 })],
    ['a number of a row that is none', (b) => Object.assign(b.others[0]!, { seq: '1' })],
    ['a line of a card that is no text', (b) => Object.assign(b.cards[0]!, { settles: [5] })],
    ['a card that replaces something else', (b) => Object.assign(b.cards[0]!, { replaces: { other: id(1) } })],
    ['a value of a session that is neither text nor nothing', (b) => Object.assign(b.sessions[0]!, { from: 5 })],
  ];
  for (const [name, change] of wrong) {
    test(name, async () => {
      const body = copy(await good());
      change(body);
      expect(fetchedOf(body)).toBeNull();
    });
  }

  test('what is only one message\'s or one session\'s fault is not the frame\'s', async () => {
    const body = await good();
    Object.assign(body.chats[0]!.soFar[0]!, { text: '', at: 'never', model: 'No Model', signature: 'x', session: '__proto__' });
    Object.assign(body.sessions[0]!, { publicKey: 'x', until: 'never', mode: 'other' });
    expect(fetchedOf(body)).not.toBeNull();
  });
});

describe('the answer of the site\'s own route', () => {
  test('goes through `fetchedOf`, and what the principal signed there is answered and told', async () => {
    const w = await liveWorld();
    const asked = await w.seed('v2-tap', 'seeded');
    await w.live.stop(SITE_PROJECT, [{ id: asked, again: null }], 'stop', w.now());
    expect((await w.say('Please make it green.', { model: 'm-1', effort: 'high' })).status).toBe(201);
    const card = await w.offer('v2-bare');
    expect((await w.tapCard(card)).status).toBe(204);
    const res = await w.mac('GET', '/live/waiting');
    expect(res.status).toBe(200);
    const body = await res.json();
    const f = fetchedOf(body)!;
    expect(f).toEqual(body);
    expect(f.cards).toHaveLength(1);
    expect(f.sessions).toHaveLength(1);

    const records: CertificateRecords = {
      where: { project: SITE_PROJECT, hostname: SITE_HOST, keys: JSON.parse(w.chains.answerKeyText()) as unknown[], timeZone: 'UTC' },
      another: () => false,
    };
    const now = Date.parse(w.now());
    const out = await checkedOf(f, { project: SITE_PROJECT, records, record, since: now - HOUR, now });
    expect(out.chats.flatMap((c) => c.answer)).toEqual([expect.objectContaining({ text: 'Please make it green.', model: 'm-1', effort: 'high', again: null })]);
    expect(out.chats.flatMap((c) => c.stop)).toEqual([]);

    // A message asked again, through the routes.
    const first = await w.say('Ask me twice.', { chat: 'v2-bare' });
    const { id: said } = (await first.json()) as { id: string };
    await w.live.stop(SITE_PROJECT, [{ id: said, again: null }], 'stop', w.now());
    expect((await w.again([said], { chat: 'v2-bare' })).status).toBe(201);
    const next = fetchedOf(await (await w.mac('GET', '/live/waiting')).json())!;
    const after = await checkedOf(next, { project: SITE_PROJECT, records, record, since: now - HOUR, now });
    expect(after.chats.find((c) => c.chat === 'v2-bare')!.answer).toEqual([expect.objectContaining({ id: said, text: 'Ask me twice.' })]);
  });

  test('of a world with the check off has the same frame', async () => {
    const w = await liveWorld({ mode: 'off' });
    await w.seed('v2-tap');
    const body = await (await w.mac('GET', '/live/waiting')).json();
    const f = fetchedOf(body)!;
    expect(f).toEqual(body);
    expect(f.sessions.map((s) => s.mode)).toEqual(['off']);
  });
});
